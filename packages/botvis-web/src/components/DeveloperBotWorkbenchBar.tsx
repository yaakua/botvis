import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_BOT_PROFILE_ID, isDevLocalAiApp } from "@t3tools/client-runtime/bot-source";
import { resolveDeveloperAppForBot } from "@t3tools/client-runtime/developer-center";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  BarChart3Icon,
  DownloadIcon,
  PlayIcon,
  RefreshCwIcon,
  Trash2Icon,
  UploadCloudIcon,
  WrenchIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import type { BotRosterItem } from "../api.ts";
import {
  bumpBotvisEventVersion,
  selectBotvisBot,
  useBotvisApi,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { useDeveloperAppsDirectory } from "./useDeveloperAppsDirectory.ts";

export interface DeveloperBotWorkbenchBarProps {
  readonly activeBot: BotRosterItem;
  readonly allBots: ReadonlyArray<BotRosterItem>;
  readonly onTriggerPublishPrompt: (promptText: string) => void;
}

export function DeveloperBotWorkbenchBar({
  activeBot,
  allBots,
  onTriggerPublishPrompt,
}: DeveloperBotWorkbenchBarProps) {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const t = useBotvisText();
  const devDirectory = useDeveloperAppsDirectory(allBots);

  const isDevTestBot = isDevLocalAiApp(activeBot);

  const devApp = useMemo(
    () =>
      !isDevTestBot && devDirectory.tree.visible
        ? resolveDeveloperAppForBot({ botId: activeBot.id, tree: devDirectory.tree })
        : null,
    [activeBot.id, devDirectory.tree, isDevTestBot],
  );

  const sourceAppForDevBot = useMemo(() => {
    if (!isDevTestBot || !activeBot.devSourceSlug) return null;
    return (
      devDirectory.tree.devApps.find((entry) => entry.slug === activeBot.devSourceSlug) ?? null
    );
  }, [activeBot.devSourceSlug, devDirectory.tree.devApps, isDevTestBot]);

  const installedDevTestBot = useMemo(() => {
    if (!devApp) return null;
    return (
      devDirectory.tree.testBots.find(
        (entry) => entry.channel === "dev_local" && entry.slug === devApp.slug,
      ) ?? null
    );
  }, [devApp, devDirectory.tree.testBots]);

  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const openBotInWorkspace = (botId: string) => {
    selectBotvisBot(botId);
    void navigate({ to: "/$", params: { _splat: "botvis" } });
  };

  if (isDevTestBot) {
    const devSlug = activeBot.devSourceSlug?.trim() || null;

    const handleHotReloadCurrentDev = async () => {
      if (!devSlug || busy) return;
      setBusy("reload");
      setError(null);
      setNotice(null);
      try {
        const res = await api.installDeveloperWorkspaceDevApp(devSlug, {
          autoStartSystems: true,
        });
        bumpBotvisEventVersion();
        await devDirectory.refresh();
        setNotice(
          t(`Hot-updated DEV v${res.devBuildVersion}.`, `已热更新开发版 v${res.devBuildVersion}。`),
        );
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to hot-reload DEV build", "热更新开发版失败"),
        );
      } finally {
        setBusy(null);
      }
    };

    const handleUninstallCurrentDev = async () => {
      if (!devSlug || busy) return;
      setBusy("uninstall");
      setError(null);
      setNotice(null);
      try {
        await api.uninstallDeveloperWorkspaceDevApp(devSlug);
        bumpBotvisEventVersion();
        await devDirectory.refresh();
        openBotInWorkspace(sourceAppForDevBot?.linkedBotId ?? DEFAULT_BOT_PROFILE_ID);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("Failed to uninstall DEV build", "卸载开发版失败"),
        );
      } finally {
        setBusy(null);
      }
    };

    return (
      <div
        data-botvis-dev-app-banner=""
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-900 dark:text-amber-200"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500 px-2 py-0.5 text-[10px] leading-none font-bold tracking-tight text-white">
            {t("DEV", "开发版")}
          </span>
          <span className="font-medium">
            {activeBot.devBuildVersion
              ? t(
                  `Local dev build · v${activeBot.devBuildVersion}`,
                  `本地开发版 · v${activeBot.devBuildVersion}`,
                )
              : t("Local dev build (from source workspace)", "本地开发版（来自本机源码）")}
          </span>
          {devSlug ? <span className="font-mono text-[11px] opacity-80">{devSlug}</span> : null}
          {notice ? (
            <span className="truncate text-[11px] text-emerald-700 dark:text-emerald-300">
              · {notice}
            </span>
          ) : null}
          {error ? (
            <span className="inline-flex items-center gap-1 truncate text-[11px] text-destructive">
              <AlertCircleIcon className="size-3 shrink-0" />
              {error}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {devSlug ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleHotReloadCurrentDev()}
            >
              <RefreshCwIcon className={`size-3 ${busy === "reload" ? "animate-spin" : ""}`} />
              <span>{t("Hot-Reload DEV", "热更新开发版")}</span>
            </Button>
          ) : null}
          {sourceAppForDevBot?.linkedBotId ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => openBotInWorkspace(sourceAppForDevBot.linkedBotId!)}
            >
              <ArrowLeftIcon className="size-3" />
              <span>{t("Back to Source", "返回开发环境")}</span>
            </Button>
          ) : null}
          {devSlug ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => void handleUninstallCurrentDev()}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              <span>{t("Remove DEV", "卸载开发版")}</span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (!devApp) return null;

  const handleInstallOrHotReloadDev = async (openAfter: boolean) => {
    if (busy) return;
    setBusy(openAfter ? "install" : "reload");
    setError(null);
    setNotice(null);
    try {
      const res = await api.installDeveloperWorkspaceDevApp(devApp.slug, {
        botIds: devApp.workspace?.linkedBotIds.length
          ? devApp.workspace.linkedBotIds
          : [activeBot.id],
        autoStartSystems: true,
      });
      bumpBotvisEventVersion();
      await devDirectory.refresh();
      setNotice(
        res.updated
          ? t(
              `Hot-updated DEV v${res.devBuildVersion} in Testing.`,
              `已热更新测试环境开发版 v${res.devBuildVersion}。`,
            )
          : t(
              `Installed DEV v${res.devBuildVersion} into Testing.`,
              `已将开发版 v${res.devBuildVersion} 安装到测试环境。`,
            ),
      );
      if (openAfter && res.primaryBotId) {
        openBotInWorkspace(res.primaryBotId);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to install DEV test app", "安装开发版测试应用失败"),
      );
    } finally {
      setBusy(null);
    }
  };

  const handlePublishWithAi = () => {
    onTriggerPublishPrompt(
      t(
        `/publish-bot Prepare a new Store release for "${devApp.name}" (${devApp.slug}, current v${devApp.latestVersion ?? "1.0.0"}): sync workspace, run clean bundle & secret check, summarize changes, and let me confirm submission.`,
        `/publish-bot 请帮我为「${devApp.name}」（${devApp.slug}，当前 v${devApp.latestVersion ?? "1.0.0"}）准备新版本上架发布：同步源码工作区、执行脱敏与纯净打包预检、汇总本次改动并由我确认后提交。`,
      ),
    );
  };

  return (
    <div
      data-botvis-dev-workbench-bar=""
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-primary/20 bg-primary/[0.045] px-3 py-1.5 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge
          variant="outline"
          size="sm"
          className="border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200"
        >
          <WrenchIcon className="size-3" />
          <span>{t("Development", "开发环境")}</span>
        </Badge>
        <span className="truncate font-mono text-[11px] text-foreground">
          {devApp.slug}
          {devApp.latestVersion ? ` · v${devApp.latestVersion}` : ""}
        </span>
        {devApp.dirtyFileCount > 0 ? (
          <Badge variant="secondary" size="sm">
            {t(`${devApp.dirtyFileCount} changed`, `${devApp.dirtyFileCount} 处改动`)}
          </Badge>
        ) : null}
        {notice ? (
          <span className="truncate text-[11px] text-emerald-700 dark:text-emerald-300">
            · {notice}
          </span>
        ) : null}
        {error ? (
          <span className="inline-flex items-center gap-1 truncate text-[11px] text-destructive">
            <AlertCircleIcon className="size-3 shrink-0" />
            {error}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {installedDevTestBot ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleInstallOrHotReloadDev(false)}
            >
              <RefreshCwIcon className={`size-3 ${busy === "reload" ? "animate-spin" : ""}`} />
              <span>{t("Hot-Reload DEV", "热更新开发版")}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy !== null}
              onClick={() => openBotInWorkspace(installedDevTestBot.bot.id)}
            >
              <PlayIcon className="size-3" />
              <span>{t("Open DEV", "打开开发版")}</span>
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void handleInstallOrHotReloadDev(true)}
          >
            {busy === "install" ? (
              <RefreshCwIcon className="size-3 animate-spin" />
            ) : (
              <DownloadIcon className="size-3" />
            )}
            <span>{t("Install DEV Test", "安装开发版测试")}</span>
          </Button>
        )}

        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={busy !== null}
          onClick={handlePublishWithAi}
        >
          <UploadCloudIcon className="size-3" />
          <span>{t("Publish Update", "上架/发新版")}</span>
        </Button>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            void navigate({
              to: "/$",
              params: { _splat: "developer-center" },
              ...(devApp.listingId ? { state: { developerListingId: devApp.listingId } } : {}),
            });
          }}
        >
          <BarChart3Icon className="size-3" />
          <span className="hidden sm:inline">{t("Developer Center", "开发者中心")}</span>
        </Button>
      </div>
    </div>
  );
}
