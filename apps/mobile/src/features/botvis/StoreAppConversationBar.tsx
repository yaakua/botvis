import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  canDirectApplyBotPackUpdate,
  getBotStoreUpdateInfo,
  isBotStoreAuthRequiredError,
  refreshStoreUpdates,
  resolveStoreAppBarModel,
  subscribeStoreUpdates,
} from "@t3tools/client-runtime/bot-store";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import { isBotvisDemoEnvironmentId } from "./demoWorkspace";
import { useBotvisMobileText } from "./i18n";
import { bumpBotvisMobileRefresh } from "./state";
import { StoreAppDetailsSheet } from "./StoreAppAvatar";
import type { BotRosterItem } from "./types";

export interface StoreAppConversationBarProps {
  readonly environmentId: EnvironmentId;
  readonly bot: BotRosterItem;
}

export function StoreAppConversationBar({ environmentId, bot }: StoreAppConversationBarProps) {
  const t = useBotvisMobileText();
  const isStoreApp = isStoreInstalledAiApp(bot);
  const isDemo = isBotvisDemoEnvironmentId(environmentId);

  const cachedUpdate = useSyncExternalStore(
    subscribeStoreUpdates,
    () => getBotStoreUpdateInfo(environmentId, bot.id),
    () => null,
  );

  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStoreSnapshot = useCallback(
    () =>
      Promise.all([
        botvisMobileApi.listCloudBotStoreListings(environmentId),
        botvisMobileApi.listInstalledBotPacks(environmentId),
      ] as const),
    [environmentId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate shared store update cache when opening a store app thread
  useEffect(() => {
    if (!isStoreApp || isDemo) return;
    void refreshStoreUpdates(environmentId, loadStoreSnapshot);
  }, [environmentId, isDemo, isStoreApp, loadStoreSnapshot]);

  if (!isStoreApp) return null;

  const model = resolveStoreAppBarModel({
    bot,
    cachedUpdate,
  });

  const handleCheckUpdate = async () => {
    if (isDemo || checking || updating) return;
    void Haptics.selectionAsync();
    setChecking(true);
    setError(null);
    setNotice(null);
    try {
      const ok = await refreshStoreUpdates(environmentId, loadStoreSnapshot, { force: true });
      if (!ok) {
        setError(t("Could not check for updates.", "检查更新失败，请稍后重试。"));
        return;
      }
      const next = getBotStoreUpdateInfo(environmentId, bot.id);
      const nextModel = resolveStoreAppBarModel({ bot, cachedUpdate: next });
      if (nextModel.updateState === "available" && nextModel.latestVersion) {
        setNotice(
          t(
            `New version ${nextModel.latestVersion} available`,
            `发现新版本 ${nextModel.latestVersion}`,
          ),
        );
      } else if (nextModel.updateState === "detached") {
        setNotice(t("Store updates are off", "已停止商店更新"));
      } else if (nextModel.updateState === "current") {
        setNotice(t("Up to date", "已是最新版本"));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Could not check for updates.", "检查更新失败。"),
      );
    } finally {
      setChecking(false);
    }
  };

  const handleUpdate = async () => {
    if (isDemo || updating) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setUpdating(true);
    setError(null);
    setNotice(null);
    try {
      const packs = await botvisMobileApi.listInstalledBotPacks(environmentId);
      const matchedPack =
        (model.packInstanceId
          ? packs.find((pack) => pack.packInstanceId === model.packInstanceId)
          : undefined) ??
        packs.find(
          (pack) =>
            pack.installChannel !== "dev_local" &&
            !pack.detached &&
            Object.values(pack.memberMap).some(
              (member) => !member.upstreamRemoved && member.botId === bot.id,
            ),
        ) ??
        (model.slug
          ? packs.find(
              (pack) =>
                pack.installChannel !== "dev_local" && !pack.detached && pack.slug === model.slug,
            )
          : undefined);

      if (matchedPack) {
        const plan = await botvisMobileApi.planBotPackUpdate(
          environmentId,
          matchedPack.packInstanceId,
          { cloudSlug: matchedPack.slug },
        );
        if (!canDirectApplyBotPackUpdate(plan)) {
          setError(
            t(
              "This update has new permissions or changes to review in the Store.",
              "该版本有新的权限或内容变更，请前往应用商店确认后更新。",
            ),
          );
          return;
        }
        const applied = await botvisMobileApi.applyBotPackUpdate(
          environmentId,
          matchedPack.packInstanceId,
          {
            cloudSlug: matchedPack.slug,
            confirmStructuralChanges: true,
            resolutions: [],
          },
        );
        bumpBotvisMobileRefresh();
        await refreshStoreUpdates(environmentId, loadStoreSnapshot, { force: true });
        setNotice(t(`Updated to v${applied.pack.version}`, `已更新至 v${applied.pack.version}`));
        return;
      }

      if (model.slug) {
        const pulled = await botvisMobileApi.pullCloudBotStoreListing(environmentId, model.slug, {
          updateExistingBotId: bot.id,
        });
        bumpBotvisMobileRefresh();
        await refreshStoreUpdates(environmentId, loadStoreSnapshot, { force: true });
        setNotice(
          t(`Updated to v${pulled.installedVersion}`, `已更新至 v${pulled.installedVersion}`),
        );
      }
    } catch (err) {
      if (isBotStoreAuthRequiredError(err)) {
        setError(
          t(
            "Sign in to your Botvis account on the connected host before updating.",
            "请先在已连接主机上登录 Botvis 账号后再更新。",
          ),
        );
      } else {
        setError(err instanceof Error ? err.message : t("Failed to update app", "更新应用失败"));
      }
    } finally {
      setUpdating(false);
    }
  };

  const hasUpdate = model.updateState === "available";

  return (
    <>
      <View
        className={cn(
          "border-b px-3 py-2",
          hasUpdate ? "border-amber-500/30 bg-amber-500/10" : "border-border-subtle bg-subtle/60",
        )}
      >
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            <View className="flex-row items-center gap-1 rounded-md border border-border-subtle bg-card px-1.5 py-0.5">
              <SymbolView name="storefront" size={11} tintColorClassName="accent-icon-muted" />
              <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
                {model.publisherType === "official"
                  ? t("Official", "商店官方")
                  : t("From Store", "来自商店")}
              </Text>
            </View>

            {model.installedVersion ? (
              <View className="rounded-md border border-border-subtle bg-card px-1.5 py-0.5">
                <Text textRole="micro" className="font-t3-medium tabular-nums text-foreground">
                  {model.installedVersion}
                </Text>
              </View>
            ) : null}

            {hasUpdate ? (
              <Text
                textRole="micro"
                numberOfLines={1}
                className="font-t3-semibold tabular-nums text-adaptive-amber-700-300"
              >
                {model.latestVersion
                  ? t(`Update ${model.latestVersion}`, `可更新 ${model.latestVersion}`)
                  : t("Update available", "有更新")}
              </Text>
            ) : model.updateState === "current" ? (
              <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                {t("Up to date", "已是最新")}
              </Text>
            ) : model.updateState === "detached" ? (
              <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                {t("Updates off", "已停止更新")}
              </Text>
            ) : null}
          </View>

          <View className="shrink-0 flex-row items-center gap-1.5">
            {hasUpdate && model.canUpdate && !isDemo ? (
              <Pressable
                accessibilityRole="button"
                disabled={updating || checking}
                onPress={() => void handleUpdate()}
                className="min-h-7 flex-row items-center gap-1 rounded-full bg-primary px-2.5 py-1 active:opacity-80"
              >
                {updating ? (
                  <AppActivityIndicator size="small" />
                ) : (
                  <SymbolView
                    name="arrow.up.circle"
                    size={12}
                    tintColorClassName="accent-primary-foreground"
                  />
                )}
                <Text textRole="micro" className="font-t3-semibold text-primary-foreground">
                  {updating ? t("Updating...", "更新中...") : t("Update", "更新")}
                </Text>
              </Pressable>
            ) : null}

            {model.updateState !== "detached" && !isDemo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Check Updates", "检查更新")}
                disabled={checking || updating}
                onPress={() => void handleCheckUpdate()}
                className="min-h-7 min-w-7 items-center justify-center rounded-full border border-border-subtle bg-card px-1.5 active:opacity-70"
              >
                {checking ? (
                  <AppActivityIndicator size="small" />
                ) : (
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-icon-muted"
                  />
                )}
              </Pressable>
            ) : null}

            {model.storeAppRef ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.selectionAsync();
                  setDetailsOpen(true);
                }}
                className="min-h-7 flex-row items-center gap-1 rounded-full border border-border-subtle bg-card px-2 py-1 active:opacity-70"
              >
                <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
                  {t("Details", "详情")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {notice ? (
          <Text textRole="micro" className="mt-1 text-adaptive-emerald-700-300">
            {notice}
          </Text>
        ) : null}
        {error ? (
          <Text textRole="micro" className="mt-1 text-destructive">
            {error}
          </Text>
        ) : null}
      </View>

      {detailsOpen && model.storeAppRef ? (
        <StoreAppDetailsSheet
          key={`${environmentId}:${bot.id}:${model.storeAppRef.listingId || model.storeAppRef.slug}:${model.storeAppRef.version}`}
          app={model.storeAppRef}
          name={bot.name}
          environmentId={environmentId}
          onClose={() => setDetailsOpen(false)}
          onTriggerUpdate={model.canUpdate && !isDemo ? handleUpdate : undefined}
          updating={updating}
        />
      ) : null}
    </>
  );
}
