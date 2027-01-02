import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { BotPackLockRecord, BotPackUpdatePlan } from "@botvis/contracts";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  canDirectApplyBotPackUpdate,
  getBotStoreUpdateInfo,
  isBotStoreAuthRequiredError,
  refreshStoreUpdates,
  requiresBotvisAccountLoginForStoreInstall,
  resolveStoreAppBarModel,
  subscribeStoreUpdates,
} from "@t3tools/client-runtime/bot-store";
import {
  AlertCircleIcon,
  ArrowUpCircleIcon,
  CheckCircle2Icon,
  InfoIcon,
  RefreshCwIcon,
  StoreIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { BotRosterItem } from "../api.ts";
import {
  bumpBotvisEventVersion,
  openBotvisWelcomeOnboarding,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { BotPackUpdateMergeModal } from "../views/BotPackModals.tsx";
import { StoreAppDetailsDialog } from "./StoreAppAvatar.tsx";

export interface StoreAppConversationBarProps {
  readonly activeBot: BotRosterItem;
  readonly onRefreshHub: () => void | Promise<void>;
}

export function StoreAppConversationBar({ activeBot, onRefreshHub }: StoreAppConversationBarProps) {
  const api = useBotvisApi();
  const envId = useBotvisEnvironmentId();
  const navigate = useNavigate();
  const t = useBotvisText();
  const { accountSummary } = useBotvisStore();

  const isStoreApp = isStoreInstalledAiApp(activeBot);
  const cachedUpdate = useSyncExternalStore(
    subscribeStoreUpdates,
    () => getBotStoreUpdateInfo(envId, activeBot.id),
    () => null,
  );

  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeUpdateModal, setActiveUpdateModal] = useState<{
    readonly pack: BotPackLockRecord;
    readonly plan: BotPackUpdatePlan;
  } | null>(null);

  const loadStoreSnapshot = useCallback(
    () => Promise.all([api.listCloudBotStoreListings(), api.listInstalledBotPacks()] as const),
    [api],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- populate shared store update cache on mount if sidebar has not checked yet
  useEffect(() => {
    if (!isStoreApp || !envId) return;
    void refreshStoreUpdates(envId, loadStoreSnapshot);
  }, [envId, isStoreApp, loadStoreSnapshot]);

  if (!isStoreApp) return null;

  const model = resolveStoreAppBarModel({
    bot: activeBot,
    cachedUpdate,
  });

  const handleCheckUpdate = async () => {
    if (!envId || checking || updating) return;
    setChecking(true);
    setError(null);
    setNotice(null);
    try {
      const ok = await refreshStoreUpdates(envId, loadStoreSnapshot, { force: true });
      if (!ok) {
        setError(t("Could not check for updates. Please try again.", "检查更新失败，请稍后重试。"));
        return;
      }
      const next = getBotStoreUpdateInfo(envId, activeBot.id);
      const nextModel = resolveStoreAppBarModel({ bot: activeBot, cachedUpdate: next });
      if (nextModel.updateState === "available" && nextModel.latestVersion) {
        setNotice(
          t(
            `New version ${nextModel.latestVersion} available`,
            `发现新版本 ${nextModel.latestVersion}`,
          ),
        );
      } else if (nextModel.updateState === "detached") {
        setNotice(t("Updates are disabled for this app", "当前应用已脱离商店更新"));
      } else if (nextModel.updateState === "current") {
        setNotice(t("Already up to date", "已是最新版本"));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Could not check for updates.", "检查更新失败。"),
      );
    } finally {
      setChecking(false);
    }
  };

  const refreshAfterMutation = async () => {
    bumpBotvisEventVersion();
    if (envId) {
      await refreshStoreUpdates(envId, loadStoreSnapshot, { force: true });
    }
    await Promise.resolve(onRefreshHub());
  };

  const handleUpdate = async () => {
    if (updating) return;
    if (
      accountSummary !== null &&
      requiresBotvisAccountLoginForStoreInstall({
        source: "cloud",
        storeSlug: model.slug,
        accountConnected: accountSummary.connected === true,
      })
    ) {
      setError(
        t(
          "Please sign in to your Botvis account before updating apps from the store.",
          "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
        ),
      );
      openBotvisWelcomeOnboarding();
      return;
    }

    setUpdating(true);
    setError(null);
    setNotice(null);
    try {
      const packs = await api.listInstalledBotPacks();
      const matchedPack =
        (model.packInstanceId
          ? packs.find((pack) => pack.packInstanceId === model.packInstanceId)
          : undefined) ??
        packs.find(
          (pack) =>
            pack.installChannel !== "dev_local" &&
            !pack.detached &&
            Object.values(pack.memberMap).some(
              (member) => !member.upstreamRemoved && member.botId === activeBot.id,
            ),
        ) ??
        (model.slug
          ? packs.find(
              (pack) =>
                pack.installChannel !== "dev_local" && !pack.detached && pack.slug === model.slug,
            )
          : undefined);

      if (matchedPack) {
        const plan = await api.planBotPackUpdate(matchedPack.packInstanceId, {
          cloudSlug: matchedPack.slug,
        });
        if (canDirectApplyBotPackUpdate(plan, matchedPack.dataModels)) {
          const isProtectedPack =
            plan.protectionMode === "store_protected" ||
            matchedPack.protectionMode === "store_protected";
          const applied = await api.applyBotPackUpdate(matchedPack.packInstanceId, {
            ...(isProtectedPack
              ? { cloudSlug: matchedPack.slug, targetManifest: plan.targetManifest }
              : { targetManifest: plan.targetManifest }),
            resolutions: [],
            confirmStructuralChanges: true,
          });
          await refreshAfterMutation();
          setNotice(t(`Updated to v${applied.pack.version}`, `已更新至 v${applied.pack.version}`));
          return;
        }
        setDetailsOpen(false);
        setActiveUpdateModal({ pack: matchedPack, plan });
        return;
      }

      if (model.slug) {
        const pulled = await api.pullCloudBotStoreListing(model.slug, {
          updateExistingBotId: activeBot.id,
        });
        await refreshAfterMutation();
        setNotice(
          t(`Updated to v${pulled.installedVersion}`, `已更新至 v${pulled.installedVersion}`),
        );
        return;
      }

      void navigate({ to: "/$", params: { _splat: "bot-store" } });
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Please sign in to your Botvis account before updating apps from the store.",
            "请先登录 Botvis 账号后再下载更新应用商店中的应用。",
          ),
        );
        openBotvisWelcomeOnboarding();
      } else {
        setError(err instanceof Error ? err.message : t("Failed to update app", "更新应用失败"));
      }
    } finally {
      setUpdating(false);
    }
  };

  const hasUpdate = model.updateState === "available";
  const barToneClass = hasUpdate
    ? "border-amber-500/30 bg-amber-500/[0.06]"
    : "border-border/70 bg-muted/25";

  return (
    <>
      <div
        data-botvis-store-app-bar=""
        data-update-state={model.updateState}
        className={`flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-xs ${barToneClass}`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge
            variant="outline"
            size="sm"
            className="border-border/80 bg-background/80 text-foreground/80"
          >
            <StoreIcon className="size-3" />
            <span>
              {model.publisherType === "official"
                ? t("Official Store App", "商店官方应用")
                : t("From Store", "来自商店")}
            </span>
          </Badge>

          {model.showAppTitle ? (
            <span className="max-w-[14rem] truncate font-medium text-foreground">
              {model.appTitle}
            </span>
          ) : null}

          {model.installedVersion ? (
            <span
              data-botvis-store-app-version=""
              className="inline-flex shrink-0 items-center rounded-md bg-background/75 px-1.5 py-0.5 font-mono text-[11px] leading-none font-medium tabular-nums text-foreground/85 ring-1 ring-border/70"
            >
              {model.installedVersion}
            </span>
          ) : null}

          {hasUpdate ? (
            <Badge
              variant="outline"
              size="sm"
              data-botvis-store-app-update-pill=""
              className="border-amber-500/45 bg-amber-500/12 tabular-nums text-amber-800 dark:text-amber-200"
            >
              <ArrowUpCircleIcon className="size-3" />
              <span>
                {model.latestVersion
                  ? t(`Update ${model.latestVersion} available`, `可更新至 ${model.latestVersion}`)
                  : t("Update available", "有可用更新")}
              </span>
            </Badge>
          ) : model.updateState === "current" ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              <CheckCircle2Icon className="size-3 text-emerald-600 dark:text-emerald-400" />
              <span>{t("Up to date", "已是最新")}</span>
            </span>
          ) : model.updateState === "detached" ? (
            <span className="text-[11px] text-muted-foreground">
              {t("Updates disabled", "已脱离更新")}
            </span>
          ) : checking ? (
            <span className="text-[11px] text-muted-foreground">
              {t("Checking for updates...", "正在检查更新...")}
            </span>
          ) : null}

          {notice ? (
            <span className="truncate text-[11px] text-emerald-700 dark:text-emerald-300">
              · {notice}
            </span>
          ) : null}
          {error ? (
            <span className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] text-destructive">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span className="truncate">{error}</span>
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {hasUpdate && model.canUpdate ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              data-botvis-store-app-update-btn=""
              disabled={updating || checking}
              onClick={() => void handleUpdate()}
            >
              {updating ? (
                <RefreshCwIcon className="size-3 animate-spin" />
              ) : (
                <ArrowUpCircleIcon className="size-3" />
              )}
              <span>
                {updating
                  ? t("Updating...", "更新中...")
                  : model.latestVersion
                    ? t(`Update ${model.latestVersion}`, `更新至 ${model.latestVersion}`)
                    : t("Update", "立即更新")}
              </span>
            </Button>
          ) : null}

          {model.updateState !== "detached" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-botvis-store-app-check-btn=""
              disabled={checking || updating}
              onClick={() => void handleCheckUpdate()}
            >
              <RefreshCwIcon className={`size-3 ${checking ? "animate-spin" : ""}`} />
              <span>{t("Check Updates", "检查更新")}</span>
            </Button>
          ) : null}

          {model.storeAppRef ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-botvis-store-app-details-btn=""
              onClick={() => setDetailsOpen(true)}
            >
              <InfoIcon className="size-3" />
              <span>{t("App Details", "应用详情")}</span>
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "bot-store" } });
              }}
            >
              <StoreIcon className="size-3" />
              <span>{t("Store", "应用商店")}</span>
            </Button>
          )}
        </div>
      </div>

      {model.storeAppRef ? (
        <StoreAppDetailsDialog
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          app={model.storeAppRef}
          name={activeBot.name}
          botId={activeBot.id}
          onUpdate={model.canUpdate ? handleUpdate : undefined}
          updating={updating}
          updateNotice={notice}
          updateError={error}
        />
      ) : null}

      {activeUpdateModal ? (
        <BotPackUpdateMergeModal
          pack={activeUpdateModal.pack}
          plan={activeUpdateModal.plan}
          onClose={() => setActiveUpdateModal(null)}
          onApplied={async () => {
            await refreshAfterMutation();
            setNotice(
              t(
                `Updated to v${activeUpdateModal.plan.targetVersion}`,
                `已更新至 v${activeUpdateModal.plan.targetVersion}`,
              ),
            );
          }}
          onRolledBack={async () => {
            await refreshAfterMutation();
            setNotice(t("Rolled back to previous version", "已回滚至上一版本"));
          }}
          onDetached={async () => {
            await refreshAfterMutation();
            setNotice(t("Detached from store updates", "已脱离商店更新"));
          }}
        />
      ) : null}
    </>
  );
}
