import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { SandboxEnvironmentInstance, SandboxEnvironmentMode } from "@botvis/contracts";
import type {
  DeveloperSidebarAppEntry,
  DeveloperSidebarTree,
} from "@t3tools/client-runtime/developer-center";
import {
  AlertCircleIcon,
  BarChart3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudDownloadIcon,
  Code2Icon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  Link2Icon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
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
import { bumpBotvisEventVersion, useBotvisApi } from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { closeReservedPopup, openExternalUrl, reserveBrowserPopup } from "../openExternalUrl.ts";
import {
  buildStartSandboxInput,
  filterRelinkableBots,
  sandboxModeLabel,
  sandboxStatusLabel,
} from "../views/developerCenter.logic.ts";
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
  readonly onOpenBot: (botId: string) => void;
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
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const lang: "zh" | "en" = locale === "zh" ? "zh" : "en";

  const [collapsed, setCollapsed] = useState<CollapsedState>(() => readCollapsedState());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Unlinked cloud app quick dialog (checkout or relink)
  const [unlinkedApp, setUnlinkedApp] = useState<DeveloperSidebarAppEntry<BotRosterItem> | null>(
    null,
  );
  const [relinkBotIds, setRelinkBotIds] = useState<string[]>([]);
  const [relinkMode, setRelinkMode] = useState(false);

  // Launch verification sandbox dialog
  const [launchOpen, setLaunchOpen] = useState(false);
  const [launchMode, setLaunchMode] = useState<SandboxEnvironmentMode>("persistent");
  const [launchInheritHostMcp, setLaunchInheritHostMcp] = useState(true);
  const [launchSideloadSlug, setLaunchSideloadSlug] = useState<string>("");

  const relinkableBots = useMemo(() => filterRelinkableBots(allBots), [allBots]);
  const linkedDevApps = useMemo(() => tree.devApps.filter((app) => app.linked), [tree.devApps]);
  const persistentSandbox = useMemo(
    () => tree.testSandboxes.find((sbx) => sbx.mode === "persistent") ?? null,
    [tree.testSandboxes],
  );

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

  const openLaunchDialog = (presetMode: SandboxEnvironmentMode = "persistent", slug?: string) => {
    setActionError(null);
    setLaunchMode(presetMode);
    setLaunchInheritHostMcp(true);
    setLaunchSideloadSlug(slug ?? linkedDevApps[0]?.slug ?? "");
    setLaunchOpen(true);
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

  const handleStartSandbox = async () => {
    if (busyKey) return;
    setBusyKey("sandbox:start");
    setActionError(null);
    try {
      const input = buildStartSandboxInput({
        mode: launchMode,
        inheritHostMcp: launchInheritHostMcp,
        autoSideload: Boolean(launchSideloadSlug),
        slug: launchSideloadSlug || undefined,
      });
      const started = await api.startDeveloperSandbox(input);
      setLaunchOpen(false);
      await onRefresh();
      if (started.status === "running") {
        const { url } = await api.issueDeveloperSandboxOpenUrl(started.id);
        await openExternalUrl(url);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Failed to launch sandbox", "启动测试环境失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenSandbox = async (sandboxId: string) => {
    if (busyKey) return;
    setBusyKey(`sandbox:open:${sandboxId}`);
    setActionError(null);
    const pendingWindow = reserveBrowserPopup();
    try {
      const { url } = await api.issueDeveloperSandboxOpenUrl(sandboxId);
      await openExternalUrl(url, { pendingWindow });
    } catch (err) {
      closeReservedPopup(pendingWindow);
      setActionError(
        err instanceof Error ? err.message : t("Failed to open sandbox", "打开测试环境失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSandboxAction = async (
    sbx: SandboxEnvironmentInstance,
    action: "start" | "stop" | "reset",
  ) => {
    if (busyKey) return;
    setBusyKey(`sandbox:${action}:${sbx.id}`);
    setActionError(null);
    try {
      if (action === "start") {
        const started = await api.startDeveloperSandbox({
          mode: sbx.mode,
          profileId: sbx.profileId,
          label: sbx.label,
          inheritHostMcp: sbx.inheritHostMcp,
        });
        await onRefresh();
        if (started.status === "running") {
          const { url } = await api.issueDeveloperSandboxOpenUrl(started.id);
          await openExternalUrl(url);
        }
        return;
      }
      if (action === "stop") {
        await api.stopDeveloperSandbox(sbx.id);
      } else {
        await api.resetDeveloperSandbox(sbx.id);
      }
      await onRefresh();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t("Sandbox action failed", "测试环境操作失败"),
      );
    } finally {
      setBusyKey(null);
    }
  };

  const testTotalCount = tree.testSandboxes.length + tree.testBots.length;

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
          {tree.runningSandboxCount > 0 ? (
            <span
              aria-label={t(
                `${tree.runningSandboxCount} test environment(s) running`,
                `${tree.runningSandboxCount} 个测试环境运行中`,
              )}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300"
            >
              <span className="size-1.5 rounded-full bg-emerald-500" />
              {tree.runningSandboxCount}
            </span>
          ) : null}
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

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label={t("Test in sandbox", "在测试环境验证")}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openLaunchDialog("persistent", app.linked ? app.slug : undefined);
                                }}
                                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 transition-opacity group-hover/dev-app:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100"
                              >
                                <FlaskConicalIcon className="size-3" />
                              </button>
                            }
                          />
                          <TooltipPopup side="right">
                            {t("Verify in Test Env", "启动测试环境验证")}
                          </TooltipPopup>
                        </Tooltip>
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

              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Launch test environment", "启动测试环境")}
                      data-testid="sidebar-test-env-launch-btn"
                      onClick={() => openLaunchDialog("persistent")}
                      className="inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <PlusIcon className="size-3" />
                    </button>
                  }
                />
                <TooltipPopup side="right">
                  {t("Launch Test Environment", "启动本机测试环境")}
                </TooltipPopup>
              </Tooltip>
            </div>

            {!collapsed.test ? (
              <div className="ml-2 flex flex-col gap-1 border-l border-sidebar-border/40 pl-1.5">
                {/* Test / Store installed copies of developer apps in current runtime */}
                {tree.testBots.map((entry) => {
                  const active = isOnBotWorkspace && activeBotId === entry.bot.id;
                  const isDevChannel = entry.channel === "dev_local";
                  return (
                    <button
                      key={entry.bot.id}
                      type="button"
                      data-testid={`sidebar-test-bot-${entry.bot.id}`}
                      onClick={() => onOpenBot(entry.bot.id)}
                      className={`flex w-full cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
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
                  );
                })}

                {/* Isolated Verification Sandboxes */}
                {tree.testSandboxes.map((sbx) => {
                  const isRunning = sbx.status === "running";
                  const isStarting = sbx.status === "starting";
                  return (
                    <div
                      key={sbx.id}
                      data-testid={`sidebar-sandbox-row-${sbx.id}`}
                      className="flex flex-col gap-1 rounded-lg border border-sidebar-border/60 bg-background/50 px-2 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={
                              isRunning
                                ? "size-1.5 shrink-0 rounded-full bg-emerald-500"
                                : isStarting
                                  ? "size-1.5 shrink-0 animate-pulse rounded-full bg-amber-500"
                                  : "size-1.5 shrink-0 rounded-full bg-muted-foreground/45"
                            }
                          />
                          <span className="truncate font-medium text-sidebar-foreground">
                            {sbx.label}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-sidebar-muted-foreground">
                          {sandboxModeLabel(sbx.mode, lang)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="truncate text-[10px] text-sidebar-muted-foreground">
                          {sandboxStatusLabel(sbx.status, lang)}
                          {sbx.sideloadedSlugs.length > 0
                            ? ` · DEV: ${sbx.sideloadedSlugs.join(", ")}`
                            : ""}
                        </span>

                        <div className="flex shrink-0 items-center gap-1">
                          {isRunning ? (
                            <>
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void handleOpenSandbox(sbx.id)}
                                className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                              >
                                <ExternalLinkIcon className="size-2.5" />
                                {t("Open", "打开")}
                              </button>
                              <button
                                type="button"
                                aria-label={t("Stop", "停止")}
                                disabled={busyKey !== null}
                                onClick={() => void handleSandboxAction(sbx, "stop")}
                                className="inline-flex cursor-pointer items-center rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:opacity-50"
                              >
                                <SquareIcon className="size-2.5" />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey !== null || isStarting}
                              onClick={() => void handleSandboxAction(sbx, "start")}
                              className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                            >
                              <PlayIcon className="size-2.5" />
                              {t("Start", "启动")}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Quick Launch Sandbox action bar */}
                <div className="flex flex-wrap gap-1 pt-0.5">
                  <button
                    type="button"
                    data-testid="sidebar-launch-persistent-sandbox"
                    onClick={() => openLaunchDialog("persistent")}
                    className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-md border border-dashed border-sidebar-border/80 px-2 py-1 text-[10.5px] text-sidebar-muted-foreground transition-colors hover:border-primary/40 hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground"
                  >
                    <FlaskConicalIcon className="size-3" />
                    <span className="truncate">{t("Dev / Live Test", "启动测试环境")}</span>
                  </button>
                </div>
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

      {/* Launch Local Verification Sandbox Dialog */}
      <Dialog open={launchOpen} onOpenChange={setLaunchOpen}>
        <DialogPopup className="max-w-lg" data-testid="sidebar-launch-sandbox-dialog">
          <DialogHeader>
            <DialogTitle>{t("Launch Test Environment", "启动本机测试环境")}</DialogTitle>
            <DialogDescription>
              {t(
                "Runs an isolated Botvis environment with its own Data Hub and DB so you can test DEV builds and Store live versions side-by-side.",
                "启动完全物理隔离的 Botvis 测试环境（独立数据中心与业务数据库），支持同时验证本机开发版（DEV）与商店线上正式版。",
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-3 text-xs">
            {actionError ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
                {actionError}
              </div>
            ) : null}

            <div className="space-y-2">
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3 hover:bg-muted/40">
                <input
                  type="radio"
                  name="sidebar-sandbox-mode"
                  value="persistent"
                  checked={launchMode === "persistent"}
                  onChange={() => setLaunchMode("persistent")}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {t("Persistent Test Environment", "复用已有测试环境")}
                    </span>
                    {persistentSandbox ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyKey !== null}
                        onClick={(event) => {
                          event.preventDefault();
                          void handleSandboxAction(persistentSandbox, "reset");
                        }}
                      >
                        <RotateCcwIcon className="size-3" />
                        <span>{t("Reset", "重置")}</span>
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "Keeps login session and test configs across restarts for fast DEV regression checks.",
                      "保留登录态与测试配置，适合修改代码/提示词后高频回归验证。",
                    )}
                  </p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/20 p-3 hover:bg-muted/40">
                <input
                  type="radio"
                  name="sidebar-sandbox-mode"
                  value="fresh"
                  checked={launchMode === "fresh"}
                  onChange={() => setLaunchMode("fresh")}
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <span className="font-semibold text-foreground">
                    {t("Fresh Clean Environment", "全新空白环境（模拟新用户线上安装）")}
                  </span>
                  <p className="text-[11px] text-muted-foreground">
                    {t(
                      "Zero login or history. Sign in with a test account to verify real Store installation and first-run flow.",
                      "零登录、零历史记录起步，可用测试小号完整走一遍商店线上安装与首跑验证。",
                    )}
                  </p>
                </div>
              </label>
            </div>

            {linkedDevApps.length > 0 ? (
              <label className="block space-y-1">
                <span className="font-medium text-foreground">
                  {t("Auto-sideload DEV build (optional)", "启动后自动侧载开发版（可选）")}
                </span>
                <select
                  value={launchSideloadSlug}
                  onChange={(event) => setLaunchSideloadSlug(event.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                >
                  <option value="">
                    {t("None (test Store live version only)", "不侧载（仅验证线上版）")}
                  </option>
                  {linkedDevApps.map((app) => (
                    <option key={app.slug} value={app.slug}>
                      {app.name} ({app.slug})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="flex cursor-pointer items-start gap-2 border-t border-border/70 pt-2.5">
              <input
                type="checkbox"
                checked={launchInheritHostMcp}
                onChange={(event) => setLaunchInheritHostMcp(event.target.checked)}
                className="mt-0.5"
              />
              <span>
                {t(
                  "Reuse host MCP capabilities (read-only; never modifies host config)",
                  "复用宿主机 MCP 能力（只读继承，不改动主环境配置）",
                )}
              </span>
            </label>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>
              {t("Cancel", "取消")}
            </DialogClose>
            <Button size="sm" disabled={busyKey !== null} onClick={() => void handleStartSandbox()}>
              {busyKey === "sandbox:start" ? (
                <RefreshCwIcon className="size-3.5 animate-spin" />
              ) : (
                <FlaskConicalIcon className="size-3.5" />
              )}
              <span>
                {busyKey === "sandbox:start"
                  ? t("Starting...", "启动中...")
                  : t("Launch & Open", "启动并打开")}
              </span>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
