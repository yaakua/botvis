import {
  ArrowRightIcon,
  BotIcon,
  CalendarClockIcon,
  ChartNoAxesColumnIcon,
  CheckIcon,
  ChevronRightIcon,
  CoinsIcon,
  FolderIcon,
  GiftIcon,
  ImagesIcon,
  KeyRoundIcon,
  LaptopIcon,
  MessageSquareHeartIcon,
  MessagesSquareIcon,
  PlugIcon,
  RefreshCwIcon,
  SettingsIcon,
  StoreIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { SidebarViewStatusBadge } from "~/sidebarViewMode/SidebarViewStatusBadge";
import {
  type SidebarViewMode,
  useSidebarFeedbackUnreadCount,
  useSidebarViewMode,
  useSidebarViewUnreadCounts,
} from "~/sidebarViewMode/sidebarViewMode";
import {
  BOTVIS_BALANCE_POLL_INTERVAL_MS,
  useBotvisAccountBalance,
} from "~/state/botvisAccountBalance";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { IssueGlyph } from "../issue/issuePresentation";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface BotvisSidebarMoreMenuProps {
  readonly close: () => void;
  readonly pullRequestsSupported: boolean;
  readonly issuesSupported: boolean;
  readonly assetHubEnabled?: boolean;
  /** Sidebar view tabs hidden from the footer switcher, surfaced here so they remain reachable. */
  readonly moreMenuViewModes?: ReadonlyArray<SidebarViewMode>;
  readonly showRecentSessionsEntry?: boolean;
  readonly showSessionCenterEntry?: boolean;
  readonly showHostSwitcherEntry?: boolean;
  readonly hostSwitcherSection?: ReactNode;
  readonly onSelectViewMode?: (mode: SidebarViewMode) => void;
  readonly onOpenRecentSessions?: () => void;
  readonly onOpenSessionCenter?: () => void;
  readonly onNavigateEnvironments?: () => void;
  readonly onNavigateAccount: () => void;
  readonly onSignIn?: () => void;
  readonly onNavigateSettings: () => void;
  readonly onNavigateAgentSettings: () => void;
  readonly onNavigateAssets: () => void;
  readonly onNavigateLocalAssetHub?: () => void;
  readonly onNavigateBotStore: () => void;
  readonly onNavigateConnectors: () => void;
  readonly onNavigateSchedules: () => void;
  readonly onNavigateVault: () => void;
  readonly onNavigateUsage: () => void;
  readonly onNavigateFeedback?: () => void;
  readonly onNavigatePullRequests: () => void;
  readonly onNavigateIssues: () => void;
}

export function BotvisSidebarMoreMenu({
  close,
  pullRequestsSupported,
  issuesSupported,
  assetHubEnabled: _assetHubEnabled = false,
  moreMenuViewModes = [],
  showRecentSessionsEntry = false,
  showSessionCenterEntry = false,
  showHostSwitcherEntry = false,
  hostSwitcherSection,
  onSelectViewMode,
  onOpenRecentSessions,
  onOpenSessionCenter,
  onNavigateEnvironments,
  onNavigateAccount,
  onSignIn,
  onNavigateSettings,
  onNavigateAgentSettings,
  onNavigateAssets,
  onNavigateLocalAssetHub: _onNavigateLocalAssetHub,
  onNavigateBotStore,
  onNavigateConnectors,
  onNavigateSchedules,
  onNavigateVault,
  onNavigateUsage,
  onNavigateFeedback,
  onNavigatePullRequests,
  onNavigateIssues,
}: BotvisSidebarMoreMenuProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const unreadFeedbackCount = useSidebarFeedbackUnreadCount();
  const [currentViewMode, setViewMode] = useSidebarViewMode();
  const viewUnreadCounts = useSidebarViewUnreadCounts();
  const { account, refreshing, refresh } = useBotvisAccountBalance(primaryEnvironmentId, {
    pollIntervalMs: BOTVIS_BALANCE_POLL_INTERVAL_MS,
  });

  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  const viewModeLabels: Record<SidebarViewMode, string> = {
    bots: gt("Bot", { $context: "sidebar view mode toggle" }),
    projects: gt("Projects"),
    tasks: gt("Tasks", { $context: "sidebar view mode toggle" }),
  };
  const viewModeIcons: Record<SidebarViewMode, typeof BotIcon> = {
    bots: BotIcon,
    projects: FolderIcon,
    tasks: CalendarClockIcon,
  };
  const handleSelectViewMode = (mode: SidebarViewMode) => {
    close();
    if (onSelectViewMode) {
      onSelectViewMode(mode);
    } else {
      setViewMode(mode);
    }
  };

  const avatarUrl = account?.user?.avatarUrl?.trim() || null;
  const showAvatarImage = avatarUrl !== null && failedAvatarUrl !== avatarUrl;
  const userInitial = (account?.user?.name?.trim()?.[0] ?? "B").toUpperCase();
  const balanceCredits = account?.wallet?.balanceCredits ?? null;
  const isLowBalance = balanceCredits !== null && balanceCredits <= 0;

  return (
    <div data-botvis-sidebar-more-menu="" className="flex flex-col gap-2.5 py-0.5">
      {/* 1. User Account & Credits Summary Card */}
      {account?.connected ? (
        <div className="overflow-hidden rounded-lg border border-border/70 bg-muted/35 transition-colors hover:border-primary/35">
          <button
            type="button"
            data-track="sidebar.more.account"
            onClick={() => {
              close();
              onNavigateAccount();
            }}
            className="group flex w-full cursor-pointer items-center gap-2.5 p-2.5 text-left transition-colors outline-none hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {showAvatarImage ? (
              <img
                src={avatarUrl}
                alt={account.user?.name ?? gt("Botvis Account")}
                referrerPolicy="no-referrer"
                onError={() => setFailedAvatarUrl(avatarUrl)}
                className="size-8 shrink-0 rounded-full border border-border object-cover"
              />
            ) : (
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold text-primary">
                {userInitial}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-foreground">
                {account.user?.name ?? gt("Botvis Account")}
              </div>
              <p className="mt-0.5 truncate text-2xs text-muted-foreground">
                {account.user?.email ?? gt("Official credits ready")}
              </p>
            </div>
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
            />
          </button>

          <div
            data-botvis-more-credits=""
            className="flex items-center justify-between gap-1.5 border-t border-border/60 bg-background/55 px-2.5 py-1.5"
          >
            <button
              type="button"
              data-track="sidebar.more.credits"
              onClick={() => {
                close();
                onNavigateAccount();
              }}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <CoinsIcon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0",
                  isLowBalance ? "text-destructive" : "text-warning",
                )}
              />
              <span className="truncate text-2xs text-muted-foreground">
                <T>Available credits</T>
              </span>
              {balanceCredits !== null ? (
                <span
                  data-botvis-more-credits-value=""
                  className={cn(
                    "ml-auto shrink-0 font-mono text-xs font-semibold tabular-nums",
                    isLowBalance ? "text-destructive" : "text-foreground",
                  )}
                >
                  {balanceCredits.toLocaleString()}
                </span>
              ) : (
                <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                  <T>Syncing…</T>
                </span>
              )}
            </button>

            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-botvis-more-credits-refresh=""
                    disabled={refreshing}
                    aria-busy={refreshing}
                    aria-label={gt("Refresh credits")}
                    onClick={() => void refresh()}
                    className="flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
                  >
                    <RefreshCwIcon
                      aria-hidden
                      className={cn("size-3", refreshing && "animate-spin")}
                    />
                  </button>
                }
              />
              <TooltipPopup side="top" align="end">
                {gt("Refresh credits")}
              </TooltipPopup>
            </Tooltip>
          </div>
        </div>
      ) : (
        <button
          type="button"
          data-botvis-more-signin-card=""
          data-track="sidebar.more.account"
          onClick={() => {
            close();
            if (onSignIn) {
              onSignIn();
            } else {
              onNavigateAccount();
            }
          }}
          className="group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-primary/30 bg-gradient-to-br from-primary/10 via-warning/10 to-background/95 p-2.5 text-left shadow-2xs transition-all outline-none hover:border-primary/50 hover:from-primary/15 hover:via-warning/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className="pointer-events-none absolute -top-6 -right-6 size-20 rounded-full bg-primary/12 blur-2xl transition-opacity group-hover:bg-primary/18"
          />

          <div className="relative flex w-full items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/55" />
              <T>Not signed in</T>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/35 bg-warning-surface px-2 py-0.5 text-3xs font-semibold text-warning-foreground">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
              <T>Unclaimed · ¥5 value</T>
            </span>
          </div>

          <div className="relative mt-2 flex items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-warning text-primary-foreground shadow-xs">
              <GiftIcon aria-hidden className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm leading-tight font-semibold text-foreground">
                <T>Get 500 free credits</T>
              </div>
              <p className="mt-0.5 text-2xs leading-snug text-muted-foreground">
                <T>Built-in AI models, zero setup</T>
              </p>
            </div>
          </div>

          <span className="relative mt-2.5 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground shadow-2xs transition-colors group-hover:bg-primary/90">
            <T>Sign in &amp; claim</T>
            <ArrowRightIcon
              aria-hidden
              className="size-3.5 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5"
            />
          </span>
        </button>
      )}

      {/* 1.5 Relocated Sidebar Views (when bottom view tabs are hidden) */}
      {moreMenuViewModes.length > 0 ? (
        <div
          data-botvis-more-views=""
          className="flex flex-col gap-1.5 rounded-lg border border-border/65 bg-muted/25 p-1.5"
        >
          <div className="px-1 text-3xs font-medium tracking-wide text-muted-foreground">
            <T>Sidebar views</T>
          </div>
          {moreMenuViewModes.length > 1 ? (
            <div className="grid grid-cols-3 gap-1">
              {moreMenuViewModes.map((mode) => {
                const Icon = viewModeIcons[mode];
                const active = currentViewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`sidebar-more-view-mode-${mode}`}
                    data-track={`sidebar.more.view_mode.${mode}`}
                    aria-pressed={active}
                    onClick={() => handleSelectViewMode(mode)}
                    className={cn(
                      "flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      active
                        ? "bg-background font-semibold text-foreground shadow-2xs ring-1 ring-border/70"
                        : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                  >
                    <Icon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", active && "text-primary")}
                    />
                    <span className="truncate">{viewModeLabels[mode]}</span>
                    <SidebarViewStatusBadge
                      category={mode}
                      counts={viewUnreadCounts[mode]}
                      prominent
                      testIdPrefix="sidebar-more-view-mode"
                    />
                  </button>
                );
              })}
            </div>
          ) : (
            moreMenuViewModes.map((mode) => {
              const Icon = viewModeIcons[mode];
              const active = currentViewMode === mode;
              const counts = viewUnreadCounts[mode];
              const hasAttention = counts.pendingApproval > 0;
              const hasUnread = counts.unread > 0;
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`sidebar-more-view-mode-${mode}`}
                  data-track={`sidebar.more.view_mode.${mode}`}
                  aria-pressed={active}
                  onClick={() => handleSelectViewMode(mode)}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "bg-background font-semibold text-foreground shadow-2xs ring-1 ring-border/70"
                      : hasAttention
                        ? "bg-warning/[0.08] font-medium text-foreground hover:bg-warning/[0.14]"
                        : hasUnread
                          ? "bg-success/[0.06] font-medium text-foreground hover:bg-success/[0.11]"
                          : "font-medium text-foreground hover:bg-muted/70",
                  )}
                >
                  <Icon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0",
                      active
                        ? "text-primary"
                        : hasAttention
                          ? "text-warning-foreground"
                          : hasUnread
                            ? "text-success-foreground"
                            : "text-muted-foreground",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{viewModeLabels[mode]}</span>
                  <SidebarViewStatusBadge
                    category={mode}
                    counts={counts}
                    prominent
                    testIdPrefix="sidebar-more-view-mode"
                  />
                  {active ? (
                    <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      ) : null}

      {/* 2. Featured Primary Entry (Bot Store) */}
      <button
        type="button"
        data-track="sidebar.more.bot_store"
        onClick={() => {
          close();
          onNavigateBotStore();
        }}
        className="group flex w-full cursor-pointer items-center gap-2.5 rounded-lg border border-primary/25 bg-primary/[0.04] px-2.5 py-2 text-left transition-colors outline-none hover:border-primary/40 hover:bg-primary/[0.08] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
          <StoreIcon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-foreground">
            <T>Bot Store</T>
          </div>
          <div className="truncate text-2xs text-muted-foreground">
            <T>Starter Templates</T>
          </div>
        </div>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
        />
      </button>

      {/* 3. Primary Workspace Grid (Model Setup, Data Hub, Usage, Connectors) */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-track="sidebar.more.agent_settings"
          onClick={() => {
            close();
            onNavigateAgentSettings();
          }}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-left transition-colors outline-none hover:border-border hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <BotIcon aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              <T>Model Setup</T>
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              <T>Claude, Codex &amp; APIs</T>
            </div>
          </div>
        </button>

        <button
          type="button"
          data-track="sidebar.more.assets"
          onClick={() => {
            close();
            onNavigateAssets();
          }}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-left transition-colors outline-none hover:border-border hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <ImagesIcon aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              <T>Data Hub</T>
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              <T>Files &amp; Tables</T>
            </div>
          </div>
        </button>

        <button
          type="button"
          data-track="sidebar.more.usage"
          onClick={() => {
            close();
            onNavigateUsage();
          }}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-left transition-colors outline-none hover:border-border hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <ChartNoAxesColumnIcon aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              <T>Usage</T>
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              <T>Credits &amp; Stats</T>
            </div>
          </div>
        </button>

        <button
          type="button"
          data-track="sidebar.more.connectors"
          onClick={() => {
            close();
            onNavigateConnectors();
          }}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-left transition-colors outline-none hover:border-border hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <PlugIcon aria-hidden className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              <T>Connectors</T>
            </div>
            <div className="truncate text-2xs text-muted-foreground">
              <T>MCP Servers &amp; Built-ins</T>
            </div>
          </div>
        </button>
      </div>

      {/* 4. Secondary Tools List */}
      <div className="flex flex-col gap-0.5">
        {showSessionCenterEntry && onOpenSessionCenter ? (
          <button
            type="button"
            data-testid="sidebar-more-session-center"
            data-track="sidebar.more.session_center"
            onClick={() => {
              close();
              onOpenSessionCenter();
            }}
            className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <T>Session Center</T>
            </span>
          </button>
        ) : null}
        {showRecentSessionsEntry && onOpenRecentSessions ? (
          <button
            type="button"
            data-testid="sidebar-more-recent-sessions"
            data-track="sidebar.more.recent_sessions"
            onClick={() => {
              close();
              onOpenRecentSessions();
            }}
            className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <T>All Sessions</T>
            </span>
          </button>
        ) : null}
        {showHostSwitcherEntry
          ? (hostSwitcherSection ??
            (onNavigateEnvironments ? (
              <button
                type="button"
                data-testid="sidebar-more-environments"
                data-track="sidebar.more.environments"
                onClick={() => {
                  close();
                  onNavigateEnvironments();
                }}
                className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <LaptopIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  <T>Environments</T>
                </span>
              </button>
            ) : null))
          : null}
        <button
          type="button"
          data-track="sidebar.more.settings"
          onClick={() => {
            close();
            onNavigateSettings();
          }}
          className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <SettingsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>Settings</T>
          </span>
        </button>
        <button
          type="button"
          data-track="sidebar.more.schedules"
          onClick={() => {
            close();
            onNavigateSchedules();
          }}
          className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <CalendarClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>Scheduled tasks</T>
          </span>
        </button>
        <button
          type="button"
          data-track="sidebar.more.vault"
          onClick={() => {
            close();
            onNavigateVault();
          }}
          className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <KeyRoundIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            <T>Secret Vault</T>
          </span>
        </button>
        {onNavigateFeedback ? (
          <button
            type="button"
            data-track="sidebar.more.feedback"
            onClick={() => {
              close();
              onNavigateFeedback();
            }}
            className={cn(
              "flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              unreadFeedbackCount > 0 && "bg-success/[0.06] hover:bg-success/[0.11]",
            )}
          >
            <MessageSquareHeartIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                unreadFeedbackCount > 0 ? "text-success-foreground" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate">
              <T>Feedback &amp; Support</T>
            </span>
            {unreadFeedbackCount > 0 ? (
              <span
                data-testid="sidebar-more-feedback-badge"
                className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-success/15 px-1.5 font-mono text-3xs leading-none font-semibold tabular-nums text-success-foreground"
              >
                {unreadFeedbackCount > 99 ? "99+" : unreadFeedbackCount}
              </span>
            ) : null}
          </button>
        ) : null}
        {pullRequestsSupported ? (
          <button
            type="button"
            data-track="sidebar.more.pull_requests"
            onClick={() => {
              close();
              onNavigatePullRequests();
            }}
            className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <PullRequestGlyph.pullRequest className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <T>Pull requests</T>
            </span>
          </button>
        ) : null}
        {issuesSupported ? (
          <button
            type="button"
            data-track="sidebar.more.issues"
            onClick={() => {
              close();
              onNavigateIssues();
            }}
            className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground transition-colors outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <IssueGlyph.issue className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {gt("Issues", { $context: "sidebar link to the list of issues" })}
            </span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
