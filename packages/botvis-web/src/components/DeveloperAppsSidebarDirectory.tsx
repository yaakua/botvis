import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { SandboxEnvironmentInstance } from "@botvis/contracts";
import {
  devInstallProgress,
  loadInstalledDevBot,
  type DevInstallStep,
  type DeveloperSidebarAppEntry,
  type DeveloperSidebarTree,
} from "@t3tools/client-runtime/developer-center";
import {
  AlertCircleIcon,
  BarChart3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudDownloadIcon,
  Code2Icon,
  DownloadIcon,
  FlaskConicalIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { BotRosterItem } from "../api.ts";
import {
  bumpBotvisEventVersion,
  useBotvisApi,
  useBotvisEnvironmentId,
  getBotvisStoreSnapshot,
  readWorkspaceBots,
  syncBotvisBots,
  setBotvisDraftConversation,
} from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import { filterRelinkableBots } from "../views/developerCenter.logic.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { resolveBotCharacterState, resolveBotSidebarStatus } from "./BotvisSidebarSection.logic.ts";
import { BreathingStatusDot } from "./StatusBadges.tsx";

const DEV_DIR_STORAGE_KEY = "botvis:sidebar-dev-directory-collapsed";

interface CollapsedState {
  readonly root: boolean;
  readonly dev: boolean;
  readonly test: boolean;
}

const DEFAULT_COLLAPSED: CollapsedState = {
  root: false,
  dev: false,
  test: false,
};

function readCollapsedState(): CollapsedState {
  if (typeof window === "undefined") return DEFAULT_COLLAPSED;
  try {
    const raw = window.localStorage.getItem(DEV_DIR_STORAGE_KEY);
    if (!raw) return DEFAULT_COLLAPSED;
    const parsed = JSON.parse(raw) as Partial<CollapsedState>;
    return {
      root: Boolean(parsed.root),
      dev: Boolean(parsed.dev),
      test: Boolean(parsed.test),
    };
  } catch {
    return DEFAULT_COLLAPSED;
  }
}

function writeCollapsedState(next: CollapsedState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DEV_DIR_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
}

export interface DeveloperAppsSidebarDirectoryProps {
  readonly tree: DeveloperSidebarTree<BotRosterItem, SandboxEnvironmentInstance>;
  readonly allBots: ReadonlyArray<BotRosterItem>;
  readonly activeBotId: string | null;
  readonly isOnBotWorkspace: boolean;
  readonly unreadCountByBotId: ReadonlyMap<string, number>;
  readonly onOpenBot: (botId: string) => void | Promise<void>;
  readonly onRefresh: () => Promise<void>;
}

export function DeveloperAppsSidebarDirectory({
  tree,
  allBots,
  activeBotId,
  isOnBotWorkspace,
  unreadCountByBotId,
  onOpenBot,
  onRefresh,
}: DeveloperAppsSidebarDirectoryProps) {
  const api = useBotvisApi();
  const environmentId = useBotvisEnvironmentId();
  const navigate = useNavigate();
  const t = useBotvisText();

  const [collapsed, setCollapsed] = useState<CollapsedState>(() => readCollapsedState());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Unlinked cloud app quick dialog (checkout or relink)
  const [unlinkedApp, setUnlinkedApp] = useState<DeveloperSidebarAppEntry<BotRosterItem> | null>(
    null,
  );
  const [relinkBotIds, setRelinkBotIds] = useState<string[]>([]);
  const [relinkMode, setRelinkMode] = useState(false);

  // Install / hot-reload DEV test app picker dialog
  const [installStep, setInstallStep] = useState<DevInstallStep>("install");
  const progress = devInstallProgress(installStep, t);
  const [installDialogOpen, setInstallDialogOpen] = useState(false);

  const relinkableBots = useMemo(() => filterRelinkableBots(allBots), [allBots]);
  const linkedDevApps = useMemo(() => tree.devApps.filter((app) => app.linked), [tree.devApps]);
  const devTestBotBySlug = useMemo(() => {
    const map = new Map<string, (typeof tree.testBots)[number]>();
    for (const entry of tree.testBots) {
      if (entry.channel === "dev_local" && entry.slug) {
        map.set(entry.slug, entry);
      }
    }
    return map;
  }, [tree.testBots]);

  if (!tree.visible) return null;

  const toggleSection = (key: keyof CollapsedState) => {
    setCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeCollapsedState(next);
      return next;
    });
  };

  const openDeveloperCenter = (listingId?: string | null) => {
    void navigate({
      to: "/$",
      params: { _splat: "developer-center" },
      ...(listingId ? { state: { developerListingId: listingId } } : {}),
    });
  };

  const handleCheckoutCloudApp = async (app: DeveloperSidebarAppEntry<BotRosterItem>) => {
    if (!app.listingId || busyKey) return;
    setBusyKey(`checkout:${app.slug}`);
    setActionError(null);
    try {
      const res = await api.checkoutDeveloperWorkspace(app.slug, {
        listingId: app.listingId,
        slug: app.slug,
      });
      bumpBotvisEventVersion();
      await onRefresh();
      setUnlinkedApp(null);
      setRelinkMode(false);
      const firstRestoredBotId = res.restoredBotIds[0];
      if (firstRestoredBotId) {
        onOpenBot(firstRestoredBotId);
      }
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t("Failed to checkout source from cloud", "从云端检出源码失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleRelinkApp = async (app: DeveloperSidebarAppEntry<BotRosterItem>) => {
    if (!app.listingId || relinkBotIds.length === 0 || busyKey) return;
    setBusyKey(`relink:${app.slug}`);
    setActionError(null);
    try {
      await api.relinkDeveloperWorkspace(app.slug, {
        listingId: app.listingId,
        slug: app.slug,
        botIds: relinkBotIds,
      });
      bumpBotvisEventVersion();
      await onRefresh();
      setUnlinkedApp(null);
      setRelinkMode(false);
      if (relinkBotIds[0]) {
        onOpenBot(relinkBotIds[0]);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to link local Bot", "绑定本机 Bot 失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallDevTestApp = async (
    slug: string,
    options?: { readonly botIds?: ReadonlyArray<string> | undefined; readonly openAfter?: boolean },
  ) => {
    if (busyKey) return;
    setInstallStep("install");
    if (options?.openAfter !== false) setInstallDialogOpen(true);
    let installed = false;
    setBusyKey(`install-dev:${slug}`);
    setActionError(null);
    try {
      const result = await api.installDeveloperWorkspaceDevApp(slug, {
        ...(options?.botIds && options.botIds.length > 0 ? { botIds: options.botIds } : {}),
        autoStartSystems: true,
      });
      installed = true;
      setInstallStep("sync");
      bumpBotvisEventVersion(environmentId);
      if (options?.openAfter === false) return;
      const target = await loadInstalledDevBot(result.primaryBotId, () =>
        readWorkspaceBots(api, environmentId),
      );
      if (getBotvisStoreSnapshot().activeEnvironmentId !== environmentId) {
        setInstallDialogOpen(false);
        return;
      }
      if (!target) throw new Error(t("Bot unavailable in Testing.", "测试环境中暂未找到该 Bot。"));
      syncBotvisBots(target.bots, environmentId);
      setInstallStep("open");
      if (!result.updated) setBotvisDraftConversation(target.bot.id, true);
      await onOpenBot(target.bot.id);
      setInstallDialogOpen(false);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setActionError(
        installed
          ? t(`Installed, but could not open. ${detail}`, `已安装，但打开失败。${detail}`)
          : detail,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallDevTestApp = async (slug: string) => {
    if (busyKey) return;
    setBusyKey(`uninstall-dev:${slug}`);
    setActionError(null);
    try {
      await api.uninstallDeveloperWorkspaceDevApp(slug);
      bumpBotvisEventVersion();
      await onRefresh();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t("Failed to remove DEV test app", "移除开发版测试应用失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenInstallEntry = () => {
    setActionError(null);
    if (linkedDevApps.length === 1 && linkedDevApps[0]) {
      const single = linkedDevApps[0];
      void handleInstallDevTestApp(single.slug, {
        botIds: single.workspace?.linkedBotIds.length
          ? single.workspace.linkedBotIds
          : single.linkedBotId
            ? [single.linkedBotId]
            : undefined,
        openAfter: true,
      });
      return;
    }
    setInstallDialogOpen(true);
  };

  const testTotalCount = tree.testBots.length;

  return (
    <div
      data-botvis-developer-directory=""
      className="mb-1.5 flex flex-col gap-0.5 rounded-xl border border-sidebar-border/60 bg-sidebar-row-hover/20 p-1"
    >
      {/* Level 1: Developer Apps root folder */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="sidebar-dev-directory-toggle"
          aria-expanded={!collapsed.root}
          onClick={() => toggleSection("root")}
          className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-semibold text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover/75"
        >
          {collapsed.root ? (
            <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
          ) : (
            <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
          )}
          <Code2Icon className="size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate">{t("Developer Apps", "开发者应用")}</span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-sidebar-muted-foreground">
            {tree.devApps.length}
          </span>
        </button>

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("Open Developer Center", "打开开发者中心")}
                data-testid="sidebar-dev-directory-open-center"
                onClick={() => openDeveloperCenter()}
                className="inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                <BarChart3Icon className="size-3.5" />
              </button>
            }
          />
          <TooltipPopup side="right">{t("Developer Center", "开发者中心")}</TooltipPopup>
        </Tooltip>
      </div>

      {!collapsed.root ? (
        <div className="ml-2 flex flex-col gap-1 border-l border-sidebar-border/60 pl-1.5">
          {actionError ? (
            <div className="flex items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-[10.5px] text-destructive">
              <AlertCircleIcon className="size-3 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{actionError}</span>
            </div>
          ) : null}

          {/* Level 2A: Development Environment (开发环境) */}
          <div data-testid="sidebar-dev-env-group" className="flex flex-col gap-0.5">
            <button
              type="button"
              aria-expanded={!collapsed.dev}
              onClick={() => toggleSection("dev")}
              className="flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground"
            >
              {collapsed.dev ? (
                <ChevronRightIcon className="size-3 shrink-0 opacity-75" />
              ) : (
                <ChevronDownIcon className="size-3 shrink-0 opacity-75" />
              )}
              <WrenchIcon className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 flex-1 truncate">{t("Development", "开发环境")}</span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-70">
                {tree.devApps.length}
              </span>
            </button>

            {!collapsed.dev ? (
              <div className="ml-2 flex flex-col gap-0.5 border-l border-sidebar-border/40 pl-1.5">
                {tree.devApps.length === 0 ? (
                  <div className="px-2 py-1 text-[11px] text-sidebar-muted-foreground/75">
                    {t(
                      "No published apps yet. Publish any Bot to manage it here.",
                      "暂无开发者应用，上架后自动归集于此",
                    )}
                  </div>
                ) : (
                  tree.devApps.map((app) => {
                    const linkedBot = app.linkedBot;
                    const active =
                      isOnBotWorkspace && linkedBot !== null && activeBotId === linkedBot.id;
                    const unreadCount = linkedBot ? (unreadCountByBotId.get(linkedBot.id) ?? 0) : 0;
                    const status = linkedBot
                      ? resolveBotSidebarStatus(linkedBot, t, {
                          isUnread: unreadCount > 0,
                          unreadCount,
                        })
                      : null;
                    const hasDevTestCopy = devTestBotBySlug.has(app.slug);
                    const isInstallingThis = busyKey === `install-dev:${app.slug}`;

                    return (
                      <div
                        key={app.slug}
                        data-testid={`sidebar-dev-app-${app.slug}`}
                        className="group/dev-app flex items-center gap-1"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (linkedBot) {
                              onOpenBot(linkedBot.id);
                              return;
                            }
                            setActionError(null);
                            setRelinkMode(false);
                            setRelinkBotIds([]);
                            setUnlinkedApp(app);
                          }}
                          className={`flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                            active
                              ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
                              : "text-sidebar-foreground hover:bg-sidebar-row-hover/75"
                          }`}
                        >
                          <div className="relative flex size-7 shrink-0 items-center justify-center">
                            <BotvisBotAvatar
                              avatar={linkedBot?.avatar ?? app.avatar}
                              botId={linkedBot?.id ?? `dev-app:${app.slug}`}
                              state={linkedBot ? resolveBotCharacterState(linkedBot) : "idle"}
                              active={active}
                              size={28}
                              decorative
                            />
                            {status?.kind === "running" ? (
                              <BreathingStatusDot
                                className="absolute -top-0.5 -right-0.5 size-2"
                                dotClassName="bg-sky-500 ring-2 ring-sidebar"
                                haloClassName="bg-sky-500/45"
                              />
                            ) : status?.kind === "attention" ? (
                              <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-amber-500 ring-2 ring-sidebar" />
                            ) : status?.kind === "unread" ? (
                              <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-emerald-500 ring-2 ring-sidebar" />
                            ) : null}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              <span className="min-w-0 flex-1 truncate text-xs font-medium">
                                {app.name}
                              </span>
                              {app.linked ? (
                                app.dirtyFileCount > 0 ? (
                                  <span
                                    aria-label={t(
                                      `${app.dirtyFileCount} uncommitted changes`,
                                      `${app.dirtyFileCount} 处未提交改动`,
                                    )}
                                    className="size-1.5 shrink-0 rounded-full bg-amber-500"
                                  />
                                ) : null
                              ) : (
                                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9.5px] font-medium text-muted-foreground">
                                  {t("Cloud", "未检出")}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10.5px] text-sidebar-muted-foreground">
                              <span className="truncate font-mono">
                                {app.latestVersion ? `v${app.latestVersion}` : app.slug}
                              </span>
                              {app.linked ? (
                                <span className="truncate opacity-80">
                                  · {t("Chat to edit", "对话修改")}
                                </span>
                              ) : (
                                <span className="truncate opacity-80">
                                  · {t("Click to checkout", "点击检出")}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        {app.linked ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  aria-label={
                                    hasDevTestCopy
                                      ? t("Hot-reload DEV test app", "热更新开发版并打开")
                                      : t("Install DEV app to Testing", "安装开发版到测试环境")
                                  }
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleInstallDevTestApp(app.slug, {
                                      botIds: app.workspace?.linkedBotIds.length
                                        ? app.workspace.linkedBotIds
                                        : app.linkedBotId
                                          ? [app.linkedBotId]
                                          : undefined,
                                      openAfter: true,
                                    });
                                  }}
                                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 transition-opacity group-hover/dev-app:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 disabled:opacity-50"
                                >
                                  {isInstallingThis ? (
                                    <RefreshCwIcon className="size-3 animate-spin" />
                                  ) : (
                                    <FlaskConicalIcon className="size-3" />
                                  )}
                                </button>
                              }
                            />
                            <TooltipPopup side="right">
                              {hasDevTestCopy
                                ? t("Hot-reload DEV & Open", "热更新开发版并打开")
                                : t("Install DEV App to Testing", "安装开发版到测试环境")}
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : null}
          </div>

          {/* Level 2B: Testing / Verification Environment (测试环境) */}
          <div data-testid="sidebar-test-env-group" className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-expanded={!collapsed.test}
                onClick={() => toggleSection("test")}
                className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground"
              >
                {collapsed.test ? (
                  <ChevronRightIcon className="size-3 shrink-0 opacity-75" />
                ) : (
                  <ChevronDownIcon className="size-3 shrink-0 opacity-75" />
                )}
                <FlaskConicalIcon className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="min-w-0 flex-1 truncate">{t("Testing", "测试环境")}</span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-70">
                  {testTotalCount}
                </span>
              </button>

              {linkedDevApps.length > 0 ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        aria-label={t("Install DEV test app", "安装开发版测试应用")}
                        data-testid="sidebar-test-env-launch-btn"
                        onClick={handleOpenInstallEntry}
                        className="inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-50"
                      >
                        <PlusIcon className="size-3" />
                      </button>
                    }
                  />
                  <TooltipPopup side="right">
                    {t("Install DEV App to Testing", "安装开发版到测试环境")}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </div>

            {!collapsed.test ? (
              <div className="ml-2 flex flex-col gap-1 border-l border-sidebar-border/40 pl-1.5">
                {tree.testBots.length === 0 ? (
                  <div className="px-2 py-1 text-[11px] text-sidebar-muted-foreground/75">
                    {t(
                      "Install a DEV build below to test like an installed app.",
                      "暂无测试应用，可直接安装开发版进行验证",
                    )}
                  </div>
                ) : (
                  tree.testBots.map((entry) => {
                    const active = isOnBotWorkspace && activeBotId === entry.bot.id;
                    const isDevChannel = entry.channel === "dev_local";
                    const entrySlug = entry.slug;
                    const isUpdating = Boolean(entrySlug && busyKey === `install-dev:${entrySlug}`);
                    const isRemoving = Boolean(
                      entrySlug && busyKey === `uninstall-dev:${entrySlug}`,
                    );
                    return (
                      <div key={entry.bot.id} className="group/test-bot flex items-center gap-0.5">
                        <button
                          type="button"
                          data-testid={`sidebar-test-bot-${entry.bot.id}`}
                          onClick={() => onOpenBot(entry.bot.id)}
                          className={`flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                            active
                              ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
                              : "text-sidebar-foreground hover:bg-sidebar-row-hover/75"
                          }`}
                        >
                          <BotvisBotAvatar
                            avatar={entry.bot.avatar}
                            botId={entry.bot.id}
                            state={resolveBotCharacterState(entry.bot)}
                            active={active}
                            size={26}
                            devApp={isDevChannel}
                            storeApp={!isDevChannel}
                            storeBadgeRingClassName="ring-sidebar"
                            decorative
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              <span className="min-w-0 flex-1 truncate text-xs font-medium">
                                {entry.bot.name}
                              </span>
                              <span
                                className={
                                  isDevChannel
                                    ? "shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9.5px] font-semibold text-amber-700 dark:text-amber-300"
                                    : "shrink-0 rounded bg-sky-500/15 px-1 py-0.5 text-[9.5px] font-semibold text-sky-700 dark:text-sky-300"
                                }
                              >
                                {isDevChannel ? t("DEV", "开发版") : t("Live", "线上版")}
                              </span>
                            </div>
                            {entry.versionLabel ? (
                              <div className="truncate font-mono text-[10px] text-sidebar-muted-foreground">
                                v{entry.versionLabel}
                              </div>
                            ) : null}
                          </div>
                        </button>

                        {isDevChannel && entrySlug ? (
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/test-bot:opacity-100 focus-within:opacity-100">
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    disabled={busyKey !== null}
                                    aria-label={t("Hot-reload DEV build", "热更新开发版")}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void handleInstallDevTestApp(entrySlug, { openAfter: false });
                                    }}
                                    className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-50"
                                  >
                                    <RefreshCwIcon
                                      className={`size-3 ${isUpdating ? "animate-spin" : ""}`}
                                    />
                                  </button>
                                }
                              />
                              <TooltipPopup side="right">
                                {t("Hot-reload DEV build", "热更新开发版")}
                              </TooltipPopup>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <button
                                    type="button"
                                    disabled={busyKey !== null}
                                    aria-label={t("Remove DEV test app", "卸载开发版")}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void handleUninstallDevTestApp(entrySlug);
                                    }}
                                    className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-50"
                                  >
                                    <Trash2Icon
                                      className={`size-3 ${isRemoving ? "opacity-50" : ""}`}
                                    />
                                  </button>
                                }
                              />
                              <TooltipPopup side="right">
                                {t("Remove DEV test app", "卸载开发版")}
                              </TooltipPopup>
                            </Tooltip>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}

                {linkedDevApps.length > 0 ? (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      data-testid="sidebar-install-dev-test-app"
                      onClick={handleOpenInstallEntry}
                      className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md border border-dashed border-sidebar-border/80 px-2 py-1 text-[10.5px] text-sidebar-muted-foreground transition-colors hover:border-primary/40 hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground disabled:opacity-50"
                    >
                      <DownloadIcon className="size-3" />
                      <span className="truncate">{t("Install DEV App", "安装开发版测试")}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Unlinked Cloud App Dialog: Checkout from Cloud or Bind Local Bot */}
      <Dialog
        open={unlinkedApp !== null}
        onOpenChange={(open) => {
          if (!open) {
            setUnlinkedApp(null);
            setRelinkMode(false);
          }
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {unlinkedApp?.name}
              {unlinkedApp?.latestVersion ? ` (v${unlinkedApp.latestVersion})` : ""}
            </DialogTitle>
            <DialogDescription>
              {t(
                "This app is in your Developer Center but not yet linked to a local editable Bot. Check out its source code or bind an existing Bot to start editing via AI chat.",
                "该应用已在你的开发者中心上架，但本机尚未关联可编辑源码 Bot。检出云端源码或绑定本机已有 Bot 后，即可直接通过 AI 对话修改、验证并发布新版。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 text-xs">
            {actionError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                {actionError}
              </div>
            ) : null}

            {!relinkMode ? (
              <div className="flex flex-col gap-2">
                <Button
                  size="sm"
                  disabled={!unlinkedApp?.listingId || busyKey !== null}
                  onClick={() => unlinkedApp && void handleCheckoutCloudApp(unlinkedApp)}
                >
                  <CloudDownloadIcon className="size-3.5" />
                  <span>
                    {busyKey?.startsWith("checkout:")
                      ? t("Checking out source...", "正在检出源码...")
                      : t("Checkout Source & Open Chat", "从云端检出源码并开始修改")}
                  </span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyKey !== null}
                  onClick={() => setRelinkMode(true)}
                >
                  <Link2Icon className="size-3.5" />
                  <span>{t("Bind Existing Local Bot", "绑定本机已有 Bot")}</span>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const listingId = unlinkedApp?.listingId;
                    setUnlinkedApp(null);
                    openDeveloperCenter(listingId);
                  }}
                >
                  <BarChart3Icon className="size-3.5" />
                  <span>{t("Open in Developer Center", "在开发者中心查看")}</span>
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="font-medium text-foreground">
                  {t("Select local Bot(s) to bind", "选择要绑定的本机 Bot")}
                </div>
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {relinkableBots.length === 0 ? (
                    <div className="py-4 text-center text-muted-foreground">
                      {t("No eligible local Bots found.", "未找到可绑定的本机 Bot。")}
                    </div>
                  ) : (
                    relinkableBots.map((bot) => {
                      const checked = relinkBotIds.includes(bot.id);
                      return (
                        <label
                          key={bot.id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 px-3 py-2 hover:bg-muted/40"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) => {
                              setRelinkBotIds((prev) =>
                                event.target.checked
                                  ? [...prev, bot.id]
                                  : prev.filter((id) => id !== bot.id),
                              );
                            }}
                          />
                          <span className="truncate font-medium text-foreground">{bot.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={() => setRelinkMode(false)}>
                    {t("Back", "返回")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={relinkBotIds.length === 0 || busyKey !== null}
                    onClick={() => unlinkedApp && void handleRelinkApp(unlinkedApp)}
                  >
                    {t("Bind & Open Chat", "绑定并打开对话")}
                  </Button>
                </div>
              </div>
            )}
          </DialogPanel>
          {!relinkMode ? (
            <DialogFooter>
              <DialogClose render={<Button size="sm" variant="outline" />}>
                {t("Close", "关闭")}
              </DialogClose>
            </DialogFooter>
          ) : null}
        </DialogPopup>
      </Dialog>

      {/* Install / Hot-Reload DEV Test App Dialog */}
      <Dialog open={installDialogOpen} onOpenChange={setInstallDialogOpen}>
        <DialogPopup className="max-w-md" data-testid="sidebar-install-dev-dialog">
          <DialogHeader>
            <DialogTitle>{t("Install DEV App to Testing", "安装开发版到测试环境")}</DialogTitle>
            <DialogDescription>
              {t(
                "Installs an isolated DEV copy directly into this Botvis client (with its own DEV Data Hub space and system slot) so you can test just like an installed AI App without touching your source Bot or Store live version.",
                "直接在本机当前客户端内安装独立的开发版测试副本（隔离的数据空间与系统槽位，带 DEV 角标），像普通应用一样点开对话验证与热更新，不影响开发源码或商店线上版。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-2 text-xs">
            {actionError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                {actionError}
              </div>
            ) : null}

            {linkedDevApps.length === 0 ? (
              <div className="py-4 text-center text-muted-foreground">
                {t(
                  "No locally linked developer apps yet. Check out or bind an app in Development first.",
                  "当前没有已关联源码的开发者应用，请先在「开发环境」检出或绑定应用。",
                )}
              </div>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto">
                {linkedDevApps.map((app) => {
                  const existingDev = devTestBotBySlug.get(app.slug);
                  const isInstalling = busyKey === `install-dev:${app.slug}`;
                  return (
                    <div
                      key={app.slug}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <BotvisBotAvatar
                          avatar={app.linkedBot?.avatar ?? app.avatar}
                          botId={app.linkedBot?.id ?? `dev-app:${app.slug}`}
                          state="idle"
                          size={28}
                          devApp
                          decorative
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-foreground">{app.name}</div>
                          <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                            {app.latestVersion ? `v${app.latestVersion}` : app.slug}
                            {existingDev ? ` · ${t("DEV installed", "已装开发版")}` : ""}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="xs"
                        variant={existingDev ? "outline" : "default"}
                        disabled={busyKey !== null}
                        onClick={() =>
                          void handleInstallDevTestApp(app.slug, {
                            botIds: app.workspace?.linkedBotIds.length
                              ? app.workspace.linkedBotIds
                              : app.linkedBotId
                                ? [app.linkedBotId]
                                : undefined,
                            openAfter: true,
                          })
                        }
                      >
                        {isInstalling ? (
                          <RefreshCwIcon className="size-3 animate-spin" />
                        ) : existingDev ? (
                          <RefreshCwIcon className="size-3" />
                        ) : (
                          <DownloadIcon className="size-3" />
                        )}
                        <span>
                          {isInstalling
                            ? progress.label
                            : existingDev
                              ? t("Hot-Reload & Open", "热更新并打开")
                              : t("Install & Open", "安装并打开")}
                        </span>
                      </Button>
                      {isInstalling ? (
                        <div
                          role="progressbar"
                          aria-label={app.name}
                          aria-valuetext={progress.label}
                          aria-valuenow={progress.value}
                          aria-valuemin={0}
                          aria-valuemax={3}
                          className="h-1 w-full overflow-hidden rounded-full bg-muted"
                        >
                          <div
                            className="h-full bg-primary transition-[width] motion-reduce:transition-none"
                            style={{ width: `${(progress.value * 100) / 3}%` }}
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Close", "关闭")}
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
