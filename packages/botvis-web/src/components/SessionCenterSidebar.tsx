import { ProjectFavicon } from "~/components/ProjectFavicon";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { isDevLocalAiApp, isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  capSessionCenterBucketItems,
  compressBreadcrumbPath,
  computeSessionCenterCounts,
  filterSessionCenterEntitiesForEnvironment,
  filterSessionCenterItems,
  formatSessionCenterCountsSummary,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  isSessionCenterNodeExpanded,
  resolveSessionCenterBotDefaultExpanded,
  resolveSessionCenterProjectDefaultExpanded,
  resolveSessionCenterProjectExpandKey,
  resolveSessionCenterStatusBreakdownDisplay,
  resolveSessionCenterTabBadgeDisplay,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
  type SessionCenterBotBucket,
  type SessionCenterBotGroupNode,
  sessionCenterGroups,
  sessionCenterLabels,
  type SessionCenterItem,
  type SessionCenterSourceFilter,
  type SessionCenterStatusBadgeTone,
  type SessionCenterStickyLabel,
} from "@t3tools/client-runtime/state/session-center";
import {
  clipSearchMatchSnippet,
  hasNewerReplyThanBookmark,
  normalizeReplyExcerptText,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BookmarkIcon,
  BotIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  FolderCogIcon,
  FolderIcon,
  FolderPlusIcon,
  HistoryIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";

import { requestLocateThreadMessage } from "~/components/chat/threadMessageLocate";
import { ProjectListTargetContext } from "~/components/sidebar/projectListTarget";
import { useSidebarViewMode } from "~/sidebarViewMode/sidebarViewMode";
import { BotvisTasksSidebarSection } from "./BotvisTasksSidebarSection.tsx";
import { useSidebar } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { lockResizeCursor } from "~/lib/resizeCursor";
import { cn } from "~/lib/utils";
import { registerSessionCenterProjectLocateHandler } from "~/sidebarViewMode/sidebarViewMode";
import { useClientSettings } from "~/hooks/useSettings";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { useThreadSearch } from "~/state/queries";
import {
  closeQuickPreview,
  getQuickPreviewState,
  syncQuickPreviewQueue,
  toggleQuickPreview,
  useQuickPreviewState,
  type QuickPreviewTarget,
} from "~/state/quickPreviewStore";
import { useReadLaterSnapshot } from "~/state/readLaterStore";
import { registerSessionCenterFilterOpener } from "~/state/sessionCenterBridge";
import { resolveSidebarViewModePlacement } from "~/sidebarViewMode/sidebarViewVisibility";

import { openBotvisAllSessionsPage } from "../context/BotvisContext.tsx";
import type { BotvisAllSessionsPreset } from "../views/allSessionsRoute.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import {
  clearFocusedSessionCenterProject,
  closeSessionCenter,
  DEFAULT_SESSION_CENTER_WIDTH,
  locateProjectInSessionCenter,
  MAX_SESSION_CENTER_WIDTH,
  MIN_SESSION_CENTER_WIDTH,
  openSessionCenter,
  setSessionCenterActiveShelf,
  setSessionCenterExpandedRead,
  setSessionCenterGroupingMode,
  setSessionCenterOnlyCurrentBot,
  setSessionCenterScrollTop,
  setSessionCenterSearchQuery,
  setSessionCenterShowEmptyProjects,
  setSessionCenterSourceFilter,
  setSessionCenterStatusFilter,
  setSessionCenterWidth,
  togglePinSessionCenter,
  toggleSessionCenterBotExpanded,
  toggleSessionCenterProjectExpanded,
  useSessionCenterState,
} from "./sessionCenterStore.ts";
import { SessionQuickPreviewPane } from "./SessionQuickPreviewPane.tsx";
import {
  BreathingStatusDot,
  SESSION_CENTER_TAB_BADGE_TONE_CLASS,
  SidebarStatusPill,
} from "./StatusBadges.tsx";

const PROJECT_STATUS_COUNT_PILL_CLASS: Readonly<Record<SessionCenterStatusBadgeTone, string>> = {
  attention: "bg-amber-500/12 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
  running: "bg-sky-500/12 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
  unread: "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-400",
};

const PROJECT_STATUS_COUNT_DOT_CLASS: Readonly<Record<SessionCenterStatusBadgeTone, string>> = {
  attention: "bg-amber-500",
  running: "bg-sky-500",
  unread: "bg-emerald-500",
};
import { useSessionCenterModel, type SessionCenterProjectEntry } from "./useSessionCenterModel.ts";

function subscribeViewport(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  if (typeof window === "undefined") return 1440;
  return window.innerWidth;
}

function formatStartClock(iso: string | null | undefined, locale: "en" | "zh"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function resolveItemThreadKey(item: SessionCenterItem): string {
  if (item.environmentId && item.threadId) {
    return `${item.environmentId}:${item.threadId}`;
  }
  return item.id;
}

function itemToQuickPreviewTarget(
  item: SessionCenterItem,
  options?: {
    readonly savedBookmark?: SavedReplyBookmark | null | undefined;
    readonly searchQuery?: string | undefined;
    readonly fallbackSubtitle?: string | null | undefined;
  },
): QuickPreviewTarget {
  return {
    itemId: item.id,
    threadKey: resolveItemThreadKey(item),
    environmentId: item.environmentId,
    threadId: item.threadId,
    conversationId: item.conversationId,
    taskId: item.taskId,
    scheduleId: item.scheduleId,
    occurrenceId: item.occurrenceId,
    title: item.title,
    botId: item.botId,
    botName: item.botName,
    projectId: item.projectId,
    projectName: item.projectName,
    status: item.status,
    subtitle: options?.fallbackSubtitle ?? item.previewText ?? item.subtitle ?? null,
    lastActivityAt: item.lastActivityAt,
    savedBookmark: options?.savedBookmark ?? null,
    searchQuery: options?.searchQuery,
  };
}

function HighlightedSnippet({
  text,
  query,
  clip = false,
}: {
  readonly text: string;
  readonly query: string;
  readonly clip?: boolean;
}) {
  const term = query.trim();
  if (!term) return <>{text}</>;
  const hit = clipSearchMatchSnippet(text, term, clip ? 120 : Math.max(text.length, 240));
  if (!hit) return <>{text}</>;
  return (
    <>
      {hit.prefixEllipsis ? "…" : ""}
      {hit.before}
      <mark className="rounded-xs bg-amber-500/25 px-0.5 text-amber-900 dark:text-amber-200">
        {hit.match}
      </mark>
      {hit.after}
    </>
  );
}

function moveSidebarRowFocus(current: HTMLElement, delta: -1 | 1): void {
  const container = current.closest("[data-botvis-session-center-sidebar]");
  if (!container) return;
  const rows = Array.from(
    container.querySelectorAll<HTMLButtonElement>("button[data-session-center-item]"),
  );
  const idx = rows.indexOf(current as HTMLButtonElement);
  const next = rows[idx + delta];
  if (next) {
    next.focus();
    next.scrollIntoView({ block: "nearest" });
  }
}

function SessionRowItem({
  item,
  identityFor,
  locale,
  t,
  onSelect,
  onTogglePreview,
  compact = false,
  isSaved = false,
  isPeeked = false,
  snippetOverride,
  twoLineSnippet = false,
  searchQuery = "",
  extraTag,
}: {
  readonly item: SessionCenterItem;
  readonly identityFor: ReturnType<typeof useSessionCenterModel>["identityFor"];
  readonly locale: "en" | "zh";
  readonly t: (en: string, zh: string) => string;
  readonly onSelect: (item: SessionCenterItem) => void;
  readonly onTogglePreview?: (item: SessionCenterItem) => void;
  readonly compact?: boolean | undefined;
  readonly isSaved?: boolean | undefined;
  readonly isPeeked?: boolean | undefined;
  readonly snippetOverride?: string | null | undefined;
  readonly twoLineSnippet?: boolean | undefined;
  readonly searchQuery?: string | undefined;
  readonly extraTag?: string | null | undefined;
}) {
  const startClock = item.sourceKind === "schedule" ? formatStartClock(item.startedAt, locale) : "";
  const timeText = formatLocalizedRelativeTime(item.lastActivityAt, locale);

  const badge = (() => {
    if (item.stickySettledLabel === "completed") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Done", "已完成")}
        </span>
      );
    }
    if (item.stickySettledLabel === "read") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Read", "已读")}
        </span>
      );
    }
    if (item.status === "attention") {
      const label =
        item.pendingActionCount > 1
          ? t(`${item.pendingActionCount} actions`, `${item.pendingActionCount} 项确认`)
          : t("Needs action", "待处理");
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/14 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
          <span className="tabular-nums">{label}</span>
        </span>
      );
    }
    if (item.status === "running") {
      return <SidebarStatusPill kind="running" label={t("Running", "处理中")} />;
    }
    if (item.status === "unread") {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/14 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:text-emerald-200">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
          <span>{t("Unread", "未读")}</span>
        </span>
      );
    }
    if (item.status === "waiting") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Queued", "排队中")}
        </span>
      );
    }
    return timeText ? (
      <span className="shrink-0 text-[10px] text-muted-foreground/80 tabular-nums">{timeText}</span>
    ) : null;
  })();

  const identity = identityFor(item);
  const metaParts: string[] = [];
  if (item.sourceKind === "task") {
    metaParts.push(t("Task", "任务"));
  } else if (item.sourceKind === "schedule") {
    metaParts.push(
      startClock ? t(`Schedule ${startClock}`, `定时 ${startClock}`) : t("Schedule", "定时"),
    );
  }
  if (!compact) {
    if (item.isCrossProject) {
      metaParts.push(t("Cross-project", "跨项目"));
    } else if (item.projectName) {
      metaParts.push(item.projectName);
    }
    if (item.botName) {
      metaParts.push(item.botName);
    } else if (item.sourceKind === "chat" && item.projectName) {
      metaParts.push(t("Direct", "直接创建"));
    }
  } else {
    if (item.botName) {
      metaParts.push(item.botName);
    } else if (item.sourceKind === "chat") {
      metaParts.push(t("Direct", "直接创建"));
    }
  }
  if (!item.hasChatSession && item.sourceKind !== "chat") {
    metaParts.push(t("Run record", "执行记录"));
  }

  const snippetText = normalizeReplyExcerptText(
    snippetOverride ?? item.previewText ?? item.subtitle ?? "",
    240,
  );
  const canPreview = Boolean(
    onTogglePreview && item.environmentId && (item.threadId || item.conversationId),
  );

  return (
    <div
      data-session-center-row={item.id}
      data-peeked={isPeeked ? "true" : undefined}
      className={cn(
        "group/sc-row relative flex w-full items-center gap-0.5 rounded-lg pr-0.5 transition-colors",
        isPeeked
          ? "bg-primary/10 text-sidebar-foreground ring-1 ring-inset ring-primary/40"
          : item.isCurrent
            ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
            : "hover:bg-sidebar-row-hover",
      )}
    >
      <button
        type="button"
        data-session-center-item={item.id}
        data-session-source={item.sourceKind}
        data-session-status={item.status}
        aria-current={item.isCurrent ? "page" : undefined}
        onClick={() => onSelect(item)}
        onKeyDown={(event) => {
          if (event.key === " " && canPreview && !event.repeat) {
            event.preventDefault();
            onTogglePreview?.(item);
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (getQuickPreviewState().target !== null) return;
            event.preventDefault();
            moveSidebarRowFocus(event.currentTarget, event.key === "ArrowDown" ? 1 : -1);
          }
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {compact ? (
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded bg-muted/70 text-muted-foreground">
            {identity?.project?.rawEnvironmentProject ? (
              <ProjectFavicon
                project={identity.project.rawEnvironmentProject}
                className="size-3.5"
              />
            ) : identity?.bot ? (
              <BotvisBotAvatar
                botId={identity.bot.id}
                avatar={identity.bot.avatar}
                state="idle"
                size={16}
                decorative
                devApp={isDevLocalAiApp(identity.bot)}
                storeApp={isStoreInstalledAiApp(identity.bot)}
              />
            ) : item.sourceKind === "schedule" ? (
              <CalendarClockIcon className="size-3" />
            ) : item.sourceKind === "task" ? (
              <ListTodoIcon className="size-3" />
            ) : item.projectName && !item.botId ? (
              <FolderIcon className="size-3" />
            ) : (
              <MessagesSquareIcon className="size-3" />
            )}
          </span>
        ) : (
          <span className="relative mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground">
            {identity?.bot ? (
              <BotvisBotAvatar
                botId={identity.bot.id}
                avatar={identity.bot.avatar}
                state="idle"
                size={20}
                decorative
                devApp={isDevLocalAiApp(identity.bot)}
                storeApp={isStoreInstalledAiApp(identity.bot)}
              />
            ) : identity?.project?.rawEnvironmentProject ? (
              <ProjectFavicon project={identity.project.rawEnvironmentProject} className="size-4" />
            ) : item.sourceKind === "schedule" ? (
              <CalendarClockIcon className="size-3" />
            ) : item.sourceKind === "task" ? (
              <ListTodoIcon className="size-3" />
            ) : item.projectName && !item.botId ? (
              <FolderIcon className="size-3" />
            ) : (
              <MessagesSquareIcon className="size-3" />
            )}
            {identity?.bot && identity.project?.rawEnvironmentProject ? (
              <span className="absolute -right-1 -bottom-1 flex size-3 items-center justify-center rounded-[3px] border border-sidebar bg-background">
                <ProjectFavicon
                  project={identity.project.rawEnvironmentProject}
                  className="size-2.5"
                />
              </span>
            ) : null}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-1.5">
            <span
              className={cn(
                "truncate text-[12.5px] leading-snug",
                item.status === "unread" || item.status === "attention" || item.isCurrent
                  ? "font-semibold text-sidebar-foreground"
                  : "font-medium text-sidebar-foreground/90",
              )}
            >
              <HighlightedSnippet text={item.title} query={searchQuery} />
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {isSaved ? (
                <BookmarkIcon
                  aria-label={t("Saved for later", "稍后看")}
                  className="size-3 fill-primary/20 text-primary"
                />
              ) : null}
              {badge}
            </span>
          </span>
          {snippetText ? (
            <span
              className={cn(
                "mt-0.5 block text-[11px] leading-snug text-sidebar-muted-foreground/95",
                twoLineSnippet ? "line-clamp-2 break-words" : "truncate",
              )}
            >
              <HighlightedSnippet
                text={snippetText}
                query={searchQuery}
                clip={Boolean(searchQuery)}
              />
            </span>
          ) : null}
          {(!compact && metaParts.length > 0) || extraTag ? (
            <span className="mt-0.5 block truncate text-[10.5px] text-sidebar-muted-foreground">
              {extraTag ? <span className="font-medium text-primary">{extraTag}</span> : null}
              {extraTag && !compact && metaParts.length > 0 ? " · " : null}
              {!compact ? metaParts.join(" · ") : null}
            </span>
          ) : null}
        </span>
      </button>
      {canPreview ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-testid={`session-center-preview-${item.id}`}
                aria-label={
                  isPeeked
                    ? t(`Close preview for ${item.title}`, `关闭预览 · ${item.title}`)
                    : t(`Quick preview ${item.title}`, `预览 · ${item.title}`)
                }
                aria-pressed={isPeeked}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePreview?.(item);
                }}
                className={cn(
                  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-opacity",
                  isPeeked
                    ? "bg-primary/15 text-primary opacity-100"
                    : "text-sidebar-muted-foreground/75 opacity-60 hover:bg-foreground/10 hover:text-primary hover:opacity-100 group-hover/sc-row:opacity-100 group-focus-within/sc-row:opacity-100",
                )}
              >
                <EyeIcon className="size-3.5" />
              </button>
            }
          />
          <TooltipPopup side="right">
            {isPeeked
              ? t("Close preview (Space)", "关闭预览（空格）")
              : t("Quick preview (Space)", "快速预览（空格）")}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

function BucketFooterRow({
  canExpandMoreInPlace,
  hiddenCount,
  showViewAll,
  viewAllLabel,
  viewAllTestId,
  onExpandMore,
  onViewAll,
  t,
}: {
  readonly canExpandMoreInPlace: boolean;
  readonly hiddenCount: number;
  readonly showViewAll: boolean;
  readonly viewAllLabel: string;
  readonly viewAllTestId?: string | undefined;
  readonly onExpandMore: () => void;
  readonly onViewAll: () => void;
  readonly t: (en: string, zh: string) => string;
}) {
  if (!canExpandMoreInPlace && !showViewAll) return null;
  return (
    <div className="flex items-center justify-between gap-2 pt-0.5">
      {canExpandMoreInPlace ? (
        <button
          type="button"
          onClick={onExpandMore}
          className="cursor-pointer rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        >
          {showViewAll
            ? t("Show more", "展开更多")
            : t(`Show more (${hiddenCount} left)`, `展开更多（还有 ${hiddenCount} 条）`)}
        </button>
      ) : (
        <span />
      )}
      {showViewAll ? (
        <button
          type="button"
          data-testid={viewAllTestId}
          onClick={onViewAll}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
        >
          <span>{viewAllLabel}</span>
          <ArrowUpRightIcon className="size-3 shrink-0" />
        </button>
      ) : null}
    </div>
  );
}

interface ResizeDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
  readonly target: HTMLDivElement;
  readonly releaseCursor: () => void;
  readonly onBlur: () => void;
}

export function SessionCenterSidebar() {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const { isMobile } = useSidebar();
  const state = useSessionCenterState();
  const [primaryView] = useSidebarViewMode();
  const setProjectListTarget = useContext(ProjectListTargetContext);
  const labels = sessionCenterLabels(t);
  const usesDirectProjectList = !isMobile && primaryView === "bots" && !state.focusedProjectKey;
  const showProjectList =
    state.activeShelf === null &&
    state.searchQuery.trim().length === 0 &&
    state.groupingMode === "project" &&
    usesDirectProjectList;
  const showTasks = state.activeShelf === null && state.groupingMode === "tasks";
  const showFilters =
    state.groupingMode !== "recent" && !showProjectList && !showTasks && state.activeShelf === null;
  const model = useSessionCenterModel();
  const readLater = useReadLaterSnapshot();
  const quickPreview = useQuickPreviewState();
  const connectedEnvIds = useConnectedEnvironmentIds();
  const searchEnvIds = useMemo(
    () =>
      model.activeEnvironmentId
        ? connectedEnvIds.filter((id) => id === model.activeEnvironmentId)
        : connectedEnvIds,
    [connectedEnvIds, model.activeEnvironmentId],
  );
  const threadSearch = useThreadSearch(
    searchEnvIds,
    state.searchQuery.trim().length > 0 ? state.searchQuery : "",
    {},
  );

  // Dismiss Quick Preview if the user switched to a different host environment.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes stale cross-environment quick preview when switching active host
  useEffect(() => {
    const activeTarget = getQuickPreviewState().target;
    if (
      activeTarget &&
      model.activeEnvironmentId &&
      activeTarget.environmentId &&
      activeTarget.environmentId !== model.activeEnvironmentId
    ) {
      closeQuickPreview();
    }
  }, [model.activeEnvironmentId]);
  const recentBadge = resolveSessionCenterTabBadgeDisplay(model.counts);
  const viewportWidth = useSyncExternalStore(
    subscribeViewport,
    readViewportWidth,
    readViewportWidth,
  );
  const sidebarViewSwitcherEnabled = useClientSettings((s) => s.sidebarViewSwitcherEnabled);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ResizeDrag | null>(null);
  const [resizing, setResizing] = useState(false);
  const [expandedBucketKeys, setExpandedBucketKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const toggleBucketExpanded = useCallback((bucketKey: string) => {
    setExpandedBucketKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bucketKey)) next.delete(bucketKey);
      else next.add(bucketKey);
      return next;
    });
  }, []);

  // Register smart project locate so locating a project opens Session Center when Projects tab is hidden.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a global project-locate interceptor while the secondary sidebar is mounted
  useEffect(() => {
    return registerSessionCenterProjectLocateHandler((target) => {
      const placement = resolveSidebarViewModePlacement({
        viewSwitcherEnabled: sidebarViewSwitcherEnabled,
      });
      const projectsTabHidden = !placement.bottomModes.includes("projects");
      if (!projectsTabHidden && !state.open) {
        return false;
      }
      locateProjectInSessionCenter(`${target.environmentId}:${target.projectId}`);
      return true;
    });
  }, [sidebarViewSwitcherEnabled, state.open]);

  // Register chat bottom-bar unread/running filter opener.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a global filter opener for ChatView's bottom status bar
  useEffect(() => {
    return registerSessionCenterFilterOpener((filter) => {
      openSessionCenter({
        groupingMode: "recent",
        statusFilter: filter,
        activeShelf: null,
      });
    });
  }, []);

  // Escape lets Quick Preview dismiss first, then clears search/shelf, then closes an unpinned panel.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Escape dismissal for the Session Center panel
  useEffect(() => {
    if (!state.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (getQuickPreviewState().target !== null) return;
      if (document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]')) {
        return;
      }
      if (state.searchQuery.trim().length > 0) {
        event.preventDefault();
        setSessionCenterSearchQuery("");
        return;
      }
      if (state.activeShelf !== null) {
        event.preventDefault();
        setSessionCenterActiveShelf(null);
        return;
      }
      if (!state.pinned) {
        event.preventDefault();
        closeSessionCenter();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.activeShelf, state.open, state.pinned, state.searchQuery]);

  // Restore scroll position & scroll focused project into view.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved scroll offset and scrolls focused project into view
  useEffect(() => {
    if (!state.open) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (state.focusedProjectKey) {
      const targetEl = container.querySelector<HTMLElement>(
        `[data-session-center-project="${CSS.escape(state.focusedProjectKey)}"]`,
      );
      if (targetEl) {
        targetEl.scrollIntoView({ block: "nearest" });
        clearFocusedSessionCenterProject();
        return;
      }
    }
    if (state.scrollTop > 0 && container.scrollTop !== state.scrollTop) {
      container.scrollTop = state.scrollTop;
    }
  }, [state.focusedProjectKey, state.open, state.scrollTop]);

  const handleCopyPath = useCallback(
    async (path: string | null | undefined) => {
      if (!path) return;
      try {
        await navigator.clipboard.writeText(path);
        toastManager.add({
          type: "success",
          title: t("Path copied", "路径已复制"),
          description: path,
        });
      } catch {
        toastManager.add({
          type: "error",
          title: t("Could not copy path", "复制路径失败"),
        });
      }
    },
    [t],
  );

  const retainedLabels = useMemo(
    () => new Map<string, SessionCenterStickyLabel>(Object.entries(state.retainedLabels)),
    [state.retainedLabels],
  );
  const hasActiveFilter =
    state.statusFilter !== "all" ||
    state.sourceFilter !== "all" ||
    state.onlyCurrentBot ||
    state.searchQuery.trim().length > 0;

  const filteredItems = useMemo(() => {
    const base = filterSessionCenterItems(model.items, {
      groupingMode: state.groupingMode,
      statusFilter: state.statusFilter,
      sourceFilter: state.sourceFilter,
      query: state.searchQuery,
      onlyBotId: state.onlyCurrentBot ? model.selectedBotId : null,
      includeArchived: false,
    });
    return applyStickyReadRetention({
      filteredItems: base,
      allItemsById: model.itemsById,
      retainedIds: retainedLabels,
      statusFilter: state.statusFilter,
    });
  }, [
    model.items,
    model.itemsById,
    model.selectedBotId,
    retainedLabels,
    state.groupingMode,
    state.onlyCurrentBot,
    state.searchQuery,
    state.sourceFilter,
    state.statusFilter,
  ]);

  const recentSections = useMemo(
    () =>
      buildRecentSessionCenterSections(filteredItems, {
        readLimit: SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
        maxReadLimit: SESSION_CENTER_RECENT_READ_MAX_LIMIT,
        expandedRead: state.expandedRead,
      }),
    [filteredItems, state.expandedRead],
  );

  const projectGrouping = useMemo(
    () =>
      groupSessionCenterByProject({
        items: filteredItems,
        projects: model.projects,
        hasActiveFilter: state.statusFilter !== "all" || state.sourceFilter !== "all",
        query: state.searchQuery,
      }),
    [filteredItems, model.projects, state.searchQuery, state.sourceFilter, state.statusFilter],
  );

  const botGrouping = useMemo(
    () =>
      groupSessionCenterByBot({
        items: filteredItems,
        bots: model.bots,
        botLayout: model.botLayout,
        pinnedBotIds: model.pinnedBotIds,
        projects: model.projects,
        hasActiveFilter: state.statusFilter !== "all" || state.sourceFilter !== "all",
        query: state.searchQuery,
      }),
    [
      filteredItems,
      model.botLayout,
      model.bots,
      model.pinnedBotIds,
      model.projects,
      state.searchQuery,
      state.sourceFilter,
      state.statusFilter,
    ],
  );

  const stopResize = useCallback((pointerId?: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (pointerId !== undefined && drag.pointerId !== pointerId) return;
    dragRef.current = null;
    window.removeEventListener("blur", drag.onBlur);
    drag.releaseCursor();
    setResizing(false);
    try {
      if (drag.target.hasPointerCapture(drag.pointerId)) {
        drag.target.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
  }, []);

  // Release any active resize drag if the panel closes or unmounts mid-drag.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up window blur listener and global cursor lock when closing or unmounting
  useEffect(() => {
    if (!state.open) {
      stopResize();
    }
    return () => {
      stopResize();
    };
  }, [state.open, stopResize]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stopResize();
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      const onBlur = () => stopResize(pointerId);
      window.addEventListener("blur", onBlur);
      const releaseCursor = lockResizeCursor("col-resize");
      dragRef.current = {
        pointerId,
        startX: event.clientX,
        startWidth: state.width,
        target,
        releaseCursor,
        onBlur,
      };
      setResizing(true);
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Synthetic events may lack pointer capture support.
      }
    },
    [state.width, stopResize],
  );

  const handleResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setSessionCenterWidth(drag.startWidth + (event.clientX - drag.startX));
  }, []);

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      stopResize(event.pointerId);
    },
    [stopResize],
  );

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Home") {
        event.preventDefault();
        setSessionCenterWidth(DEFAULT_SESSION_CENTER_WIDTH);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSessionCenterWidth(state.width + 16);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSessionCenterWidth(state.width - 16);
      }
    },
    [state.width],
  );

  const isOverlayMode = isMobile || viewportWidth < 260 + state.width + 460;
  const openAllSessions = useCallback(
    (preset?: BotvisAllSessionsPreset) => {
      if (isOverlayMode || !state.pinned) {
        closeSessionCenter();
      }
      openBotvisAllSessionsPage(preset);
    },
    [isOverlayMode, state.pinned],
  );

  // Build synthetic items for saved bookmarks, recently viewed replies, and merged search results.
  const searchQueryLower = state.searchQuery.trim().toLowerCase();
  const isSearchMode = state.activeShelf === null && searchQueryLower.length > 0;

  const scopedBookmarks = useMemo(
    () => filterSessionCenterEntitiesForEnvironment(readLater.bookmarks, model.activeEnvironmentId),
    [model.activeEnvironmentId, readLater.bookmarks],
  );
  const scopedRecentlyViewed = useMemo(
    () =>
      filterSessionCenterEntitiesForEnvironment(
        readLater.recentlyViewed,
        model.activeEnvironmentId,
      ),
    [model.activeEnvironmentId, readLater.recentlyViewed],
  );

  const savedEntries = useMemo(() => {
    return scopedBookmarks.map((bookmark) => {
      const matchedItem = model.items.find(
        (item) =>
          item.environmentId === bookmark.environmentId &&
          (item.threadId === bookmark.threadId ||
            (bookmark.conversationId !== null && item.conversationId === bookmark.conversationId)),
      );
      const hasNewer = hasNewerReplyThanBookmark(bookmark, {
        lastCompletedAt: matchedItem?.lastActivityAt ?? null,
      });
      const synthetic: SessionCenterItem = matchedItem
        ? {
            ...matchedItem,
            id: matchedItem.id,
            title: bookmark.title || matchedItem.title,
            previewText: bookmark.replyText,
          }
        : {
            id: `saved:${bookmark.threadKey}`,
            sourceKind: bookmark.conversationId ? "chat" : "chat",
            ownerKind: bookmark.botId ? "bot" : "project",
            title: bookmark.title,
            subtitle: bookmark.replyText,
            status: "idle",
            pendingActionCount: 0,
            hasChatSession: true,
            environmentId: bookmark.environmentId,
            environmentLabel: null,
            projectId: bookmark.projectId,
            projectKey:
              bookmark.projectId && bookmark.environmentId
                ? `${bookmark.environmentId}:${bookmark.projectId}`
                : null,
            projectName: bookmark.projectName,
            projectPath: null,
            linkedProjectKeys: [],
            isCrossProject: false,
            botId: bookmark.botId,
            botName: bookmark.botName,
            conversationId: bookmark.conversationId,
            threadId: bookmark.threadId,
            taskId: null,
            parentTaskId: null,
            scheduleId: null,
            scheduleName: null,
            occurrenceId: null,
            startedAt: null,
            scheduledAt: null,
            lastActivityAt: bookmark.savedAt,
            lastVisitedAt: null,
            isCurrent: false,
            isSilent: false,
            isArchived: false,
            isOffline: false,
            previewText: bookmark.replyText,
          };
      return { bookmark, item: synthetic, hasNewer, matchedItem };
    });
  }, [model.items, scopedBookmarks]);

  const pastEntries = useMemo(() => {
    const out: Array<{
      readonly item: SessionCenterItem;
      readonly snippet: string;
      readonly messageId: string | null;
    }> = [];
    const seenKeys = new Set<string>();
    for (const entry of scopedRecentlyViewed) {
      const matched = model.items.find(
        (item) =>
          item.environmentId === entry.environmentId &&
          (item.threadId === entry.threadId ||
            (entry.conversationId !== null && item.conversationId === entry.conversationId)),
      );
      const item: SessionCenterItem = matched
        ? {
            ...matched,
            previewText: entry.replyText || matched.previewText,
          }
        : {
            id: `past:${entry.threadKey}`,
            sourceKind: "chat",
            ownerKind: entry.botId ? "bot" : "project",
            title: entry.title,
            subtitle: entry.replyText,
            status: "idle",
            pendingActionCount: 0,
            hasChatSession: true,
            environmentId: entry.environmentId,
            environmentLabel: null,
            projectId: entry.projectId,
            projectKey:
              entry.projectId && entry.environmentId
                ? `${entry.environmentId}:${entry.projectId}`
                : null,
            projectName: entry.projectName,
            projectPath: null,
            linkedProjectKeys: [],
            isCrossProject: false,
            botId: entry.botId,
            botName: entry.botName,
            conversationId: entry.conversationId,
            threadId: entry.threadId,
            taskId: null,
            parentTaskId: null,
            scheduleId: null,
            scheduleName: null,
            occurrenceId: null,
            startedAt: null,
            scheduledAt: null,
            lastActivityAt: entry.viewedAt,
            lastVisitedAt: entry.viewedAt,
            isCurrent: false,
            isSilent: false,
            isArchived: false,
            isOffline: false,
            previewText: entry.replyText,
          };
      const key = resolveItemThreadKey(item);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      out.push({
        item,
        snippet: entry.replyText || matched?.previewText || "",
        messageId: entry.messageId,
      });
    }
    for (const item of recentSections.recentRead) {
      const key = resolveItemThreadKey(item);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const cached = readLater.previewByThreadKey[key];
      out.push({
        item,
        snippet: cached?.replyText || item.previewText || "",
        messageId: cached?.messageId ?? null,
      });
    }
    return out;
  }, [model.items, readLater.previewByThreadKey, recentSections.recentRead, scopedRecentlyViewed]);

  const searchEntries = useMemo(() => {
    if (!isSearchMode) return [];
    const results: Array<{
      readonly item: SessionCenterItem;
      readonly snippet: string;
      readonly messageId: string | null;
    }> = [];
    const seenKeys = new Set<string>();

    const matchesText = (value: string | null | undefined) =>
      typeof value === "string" && value.toLowerCase().includes(searchQueryLower);

    // 1. Server FTS5 message search hits first (finds replies even from older turns).
    for (const hit of threadSearch.matches) {
      const key = `${hit.environmentId}:${hit.threadId}`;
      if (seenKeys.has(key)) continue;
      const matched = model.items.find(
        (item) => item.environmentId === hit.environmentId && item.threadId === hit.threadId,
      );
      if (!matched) continue;
      seenKeys.add(key);
      results.push({
        item: matched,
        snippet: normalizeReplyExcerptText(hit.snippet, 260),
        messageId: hit.messageId ?? null,
      });
    }

    // 2. Local matching across metadata, cached reply excerpts, bookmarks, and recently viewed.
    for (const item of model.items) {
      const key = resolveItemThreadKey(item);
      if (seenKeys.has(key)) continue;
      const cached = readLater.previewByThreadKey[key];
      const viewed = readLater.recentlyViewedByThreadKey[key];
      const bookmark = readLater.bookmarksByThreadKey[key];
      const candidateReply =
        cached?.replyText || viewed?.replyText || bookmark?.replyText || item.previewText || "";
      if (
        matchesText(item.title) ||
        matchesText(item.botName) ||
        matchesText(item.projectName) ||
        matchesText(candidateReply) ||
        matchesText(bookmark?.replyText) ||
        matchesText(viewed?.replyText)
      ) {
        seenKeys.add(key);
        results.push({
          item,
          snippet:
            matchesText(bookmark?.replyText) && bookmark ? bookmark.replyText : candidateReply,
          messageId:
            matchesText(bookmark?.replyText) && bookmark?.messageId
              ? bookmark.messageId
              : (viewed?.messageId ?? cached?.messageId ?? null),
        });
      }
    }

    return results;
  }, [
    isSearchMode,
    model.items,
    readLater.bookmarksByThreadKey,
    readLater.previewByThreadKey,
    readLater.recentlyViewedByThreadKey,
    searchQueryLower,
    threadSearch.matches,
  ]);

  const visiblePreviewTargets = useMemo<ReadonlyArray<QuickPreviewTarget>>(() => {
    if (state.activeShelf === "saved") {
      return savedEntries.map(({ item, bookmark }) =>
        itemToQuickPreviewTarget(item, { savedBookmark: bookmark }),
      );
    }
    if (state.activeShelf === "past") {
      return pastEntries.map(({ item, snippet }) =>
        itemToQuickPreviewTarget(item, { fallbackSubtitle: snippet }),
      );
    }
    if (isSearchMode) {
      return searchEntries.map(({ item, snippet }) =>
        itemToQuickPreviewTarget(item, {
          fallbackSubtitle: snippet,
          searchQuery: state.searchQuery,
        }),
      );
    }
    return [
      ...recentSections.attention,
      ...recentSections.running,
      ...recentSections.unread,
      ...recentSections.waiting,
      ...recentSections.recentRead,
    ].map((item) => {
      const key = resolveItemThreadKey(item);
      const cached = readLater.previewByThreadKey[key];
      return itemToQuickPreviewTarget(item, {
        fallbackSubtitle: cached?.replyText || item.previewText || item.subtitle || null,
      });
    });
  }, [
    isSearchMode,
    pastEntries,
    readLater.previewByThreadKey,
    recentSections.attention,
    recentSections.recentRead,
    recentSections.running,
    recentSections.unread,
    recentSections.waiting,
    savedEntries,
    searchEntries,
    state.activeShelf,
    state.searchQuery,
  ]);

  // Keep Quick Preview's ↑/↓ queue aligned with the visible list.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs keyboard step queue with rendered sidebar rows
  useEffect(() => {
    syncQuickPreviewQueue(visiblePreviewTargets);
  }, [visiblePreviewTargets]);

  const handleTogglePreview = useCallback(
    (
      item: SessionCenterItem,
      extra?: {
        readonly savedBookmark?: SavedReplyBookmark | null;
        readonly searchQuery?: string;
        readonly fallbackSubtitle?: string | null;
      },
    ) => {
      const key = resolveItemThreadKey(item);
      const cached = readLater.previewByThreadKey[key];
      const target = itemToQuickPreviewTarget(item, {
        savedBookmark: extra?.savedBookmark ?? null,
        searchQuery: extra?.searchQuery,
        fallbackSubtitle: extra?.fallbackSubtitle ?? cached?.replyText ?? item.previewText ?? null,
      });
      toggleQuickPreview(target, visiblePreviewTargets);
    },
    [readLater.previewByThreadKey, visiblePreviewTargets],
  );

  const restoreFocusToRow = useCallback((itemId: string) => {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-session-center-item="${CSS.escape(itemId)}"]`,
      );
      el?.focus({ preventScroll: true });
    });
  }, []);

  const quickPreviewElement = (
    <SessionQuickPreviewPane
      onOpenTarget={(target) => void model.openQuickPreviewTarget(target)}
      onRestoreFocusToRow={restoreFocusToRow}
    />
  );

  if (!state.open) {
    return quickPreview.target ? quickPreviewElement : null;
  }
  const activeBotName = model.selectedBotId
    ? (model.bots.find((b) => b.id === model.selectedBotId)?.name ?? null)
    : null;

  const renderProjectRow = (
    project: SessionCenterProjectEntry,
    projectItems: ReadonlyArray<SessionCenterItem>,
    options?: {
      readonly isDuplicateTitle?: boolean;
      readonly ownerBotId?: string | null;
      readonly totalProjectSessionCount?: number;
      readonly compactPath?: boolean;
    },
  ) => {
    const bucketKey = `${options?.ownerBotId ?? "all"}:${project.projectKey}`;
    const projectExpandKey = resolveSessionCenterProjectExpandKey(
      project.projectKey,
      options?.ownerBotId,
    );
    const defaultExpanded = resolveSessionCenterProjectDefaultExpanded({
      items: projectItems,
      hasActiveFilter,
    });
    const expanded = isSessionCenterNodeExpanded({
      key: projectExpandKey,
      defaultExpanded,
      expandedKeys: state.expandedProjectKeys,
      collapsedKeys: state.collapsedProjectKeys,
    });
    const capped = capSessionCenterBucketItems(projectItems, {
      expanded: expandedBucketKeys.has(bucketKey),
    });
    const showAllLink =
      capped.cappedCount > 0 ||
      (!capped.canExpandMoreInPlace && capped.hiddenCount > 0) ||
      (options?.ownerBotId != null &&
        (options.totalProjectSessionCount ?? 0) > projectItems.length);
    const allCountForLink =
      options?.ownerBotId != null
        ? Math.max(projectItems.length, options.totalProjectSessionCount ?? 0)
        : projectItems.length;
    const sublabelParts: string[] = [];
    if (options?.isDuplicateTitle) {
      if (project.environmentLabel) sublabelParts.push(project.environmentLabel);
      if (project.path) sublabelParts.push(compressBreadcrumbPath(project.path, 3));
    } else if (options?.compactPath && project.path) {
      sublabelParts.push(compressBreadcrumbPath(project.path, 2));
    }
    const sublabel = sublabelParts.join(" · ");
    const projectCounts = computeSessionCenterCounts(projectItems);
    const statusBreakdown = resolveSessionCenterStatusBreakdownDisplay(projectCounts);
    const statusSummary = statusBreakdown
      ? formatSessionCenterCountsSummary(statusBreakdown.counts, t)
      : null;

    return (
      <div key={bucketKey} data-session-center-project={project.projectKey} className="rounded-lg">
        <div className="group/sc-proj flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-sidebar-row-hover">
          <Tooltip disabled={!statusSummary}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-description={statusSummary ?? undefined}
                  onClick={() =>
                    toggleSessionCenterProjectExpanded(projectExpandKey, defaultExpanded)
                  }
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {expanded ? (
                    <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                  )}
                  {project.rawEnvironmentProject ? (
                    <ProjectFavicon
                      project={project.rawEnvironmentProject}
                      className="size-4 shrink-0"
                    />
                  ) : (
                    <FolderIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1">
                      <span className="truncate text-[12.5px] font-medium text-sidebar-foreground">
                        {project.name}
                      </span>
                      {project.offline ? (
                        <WifiOffIcon
                          aria-label={t("Environment offline", "环境离线")}
                          className="size-3 shrink-0 text-amber-500"
                        />
                      ) : null}
                    </span>
                    {sublabel ? (
                      <span className="block truncate text-[10px] text-sidebar-muted-foreground">
                        {sublabel}
                      </span>
                    ) : null}
                  </span>
                  {statusBreakdown ? (
                    <span
                      data-testid="session-center-project-status-counts"
                      data-badge-tone={statusBreakdown.tone}
                      data-attention={statusBreakdown.counts.attentionCount}
                      data-running={statusBreakdown.counts.runningCount}
                      data-unread={statusBreakdown.counts.unreadCount}
                      className="inline-flex shrink-0 items-center gap-1"
                    >
                      {statusBreakdown.segments.map((segment) => (
                        <span
                          key={segment.tone}
                          data-status-tone={segment.tone}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold tabular-nums",
                            PROJECT_STATUS_COUNT_PILL_CLASS[segment.tone],
                          )}
                        >
                          {segment.tone === "running" ? (
                            <BreathingStatusDot
                              className="size-1.5"
                              dotClassName="bg-sky-500"
                              haloClassName="bg-sky-500/45"
                            />
                          ) : (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                PROJECT_STATUS_COUNT_DOT_CLASS[segment.tone],
                              )}
                            />
                          )}
                          <span>{segment.text}</span>
                        </span>
                      ))}
                    </span>
                  ) : projectItems.length > 0 ? (
                    <span className="shrink-0 font-mono text-[10px] text-sidebar-muted-foreground tabular-nums">
                      {projectItems.length}
                    </span>
                  ) : null}
                </button>
              }
            />
            {statusSummary ? <TooltipPopup side="top">{statusSummary}</TooltipPopup> : null}
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t(
                    `New project session in ${project.name}`,
                    `在 ${project.name} 新建项目会话`,
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    void model.newProjectSession(project);
                  }}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="top">
              {t(`New project session in ${project.name}`, `在 ${project.name} 新建项目会话`)}
            </TooltipPopup>
          </Tooltip>

          {options?.ownerBotId ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={t(`More actions for ${project.name}`, `${project.name} 更多操作`)}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <MoreHorizontalIcon className="size-3.5" />
                  </button>
                }
              />
              <MenuPopup side="bottom" align="end">
                <MenuItem onClick={() => model.letBotHandleProject(options.ownerBotId!, project)}>
                  <MessagesSquareIcon className="size-3.5" />
                  <span>{t("Let this Bot handle project", "让这个 Bot 处理该项目")}</span>
                </MenuItem>
                <MenuItem onClick={() => void model.newProjectSession(project)}>
                  <PlusIcon className="size-3.5" />
                  <span>{t("New project session", "新建项目会话")}</span>
                </MenuItem>
                <MenuItem onClick={() => model.openProjectSettings(project)}>
                  <SettingsIcon className="size-3.5" />
                  <span>{t("Project settings", "项目设置")}</span>
                </MenuItem>
                <MenuItem onClick={() => void handleCopyPath(project.path)}>
                  <CopyIcon className="size-3.5" />
                  <span>{t("Copy path", "复制路径")}</span>
                </MenuItem>
                <MenuItem onClick={model.manageProjects}>
                  <FolderCogIcon className="size-3.5" />
                  <span>{t("Manage projects", "管理项目")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>

        {expanded ? (
          <div className="ml-3.5 space-y-0.5 border-l border-sidebar-border/60 pl-2">
            {projectItems.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-sidebar-muted-foreground">
                {t("No matching sessions yet", "暂无匹配会话")}
              </div>
            ) : (
              capped.visibleItems.map((item) => {
                const key = resolveItemThreadKey(item);
                return (
                  <SessionRowItem
                    identityFor={model.identityFor}
                    key={item.id}
                    item={item}
                    locale={locale}
                    t={t}
                    compact
                    isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                    isPeeked={quickPreview.target?.itemId === item.id}
                    snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                    onSelect={(target) => void model.selectItem(target)}
                    onTogglePreview={(target) => handleTogglePreview(target)}
                  />
                );
              })
            )}
            <BucketFooterRow
              canExpandMoreInPlace={capped.canExpandMoreInPlace}
              hiddenCount={capped.hiddenCount}
              showViewAll={showAllLink}
              viewAllLabel={t(`View all ${allCountForLink}`, `查看全部 ${allCountForLink} 条`)}
              onExpandMore={() => toggleBucketExpanded(bucketKey)}
              onViewAll={() =>
                openAllSessions({
                  projectKey: project.projectKey,
                  ...(options?.ownerBotId &&
                  (options.totalProjectSessionCount ?? 0) <= projectItems.length
                    ? { botId: options.ownerBotId }
                    : {}),
                })
              }
              t={t}
            />
          </div>
        ) : null}
      </div>
    );
  };

  const renderBotBucket = (
    bucket: SessionCenterBotBucket<(typeof model.bots)[number], SessionCenterProjectEntry>,
  ) => {
    const defaultExpanded = resolveSessionCenterBotDefaultExpanded({
      directItems: bucket.directItems,
      crossProjectItems: bucket.crossProjectItems,
      scopedProjects: bucket.scopedProjects,
      hasActiveFilter,
    });
    const expanded = isSessionCenterNodeExpanded({
      key: bucket.botId,
      defaultExpanded,
      expandedKeys: state.expandedBotIds,
      collapsedKeys: state.collapsedBotIds,
    });

    return (
      <div key={bucket.botId} className="rounded-lg">
        <div className="flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-sidebar-row-hover">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => toggleSessionCenterBotExpanded(bucket.botId, defaultExpanded)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            )}
            <BotvisBotAvatar
              botId={bucket.botId}
              avatar={bucket.bot.avatar}
              state="idle"
              size={20}
              decorative
              devApp={isDevLocalAiApp(bucket.bot)}
              storeApp={isStoreInstalledAiApp(bucket.bot)}
            />
            <span className="truncate text-[12.5px] font-semibold text-sidebar-foreground">
              {bucket.bot.name}
            </span>
            {bucket.totalMatchedCount > 0 ? (
              <span className="ml-auto shrink-0 font-mono text-[10px] text-sidebar-muted-foreground tabular-nums">
                {bucket.totalMatchedCount}
              </span>
            ) : null}
          </button>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t(
                    `New Bot session with ${bucket.bot.name}`,
                    `在 ${bucket.bot.name} 新建 Bot 会话`,
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    model.newBotSession(bucket.botId);
                  }}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="top">
              {t(`New Bot session with ${bucket.bot.name}`, `在 ${bucket.bot.name} 新建 Bot 会话`)}
            </TooltipPopup>
          </Tooltip>
        </div>

        {expanded ? (
          <div className="ml-3.5 space-y-1 border-l border-sidebar-border/60 pl-2">
            {bucket.directItems.length > 0
              ? (() => {
                  const directKey = `bot-direct:${bucket.botId}`;
                  const cappedDirect = capSessionCenterBucketItems(bucket.directItems, {
                    expanded: expandedBucketKeys.has(directKey),
                  });
                  return (
                    <div className="space-y-0.5">
                      <div className="px-2 pt-0.5 text-[10px] font-medium text-sidebar-muted-foreground">
                        {t("Direct sessions", "直接会话")}
                      </div>
                      {cappedDirect.visibleItems.map((item) => {
                        const key = resolveItemThreadKey(item);
                        return (
                          <SessionRowItem
                            identityFor={model.identityFor}
                            key={item.id}
                            item={item}
                            locale={locale}
                            t={t}
                            compact
                            isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                            isPeeked={quickPreview.target?.itemId === item.id}
                            snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                            onSelect={(target) => void model.selectItem(target)}
                            onTogglePreview={(target) => handleTogglePreview(target)}
                          />
                        );
                      })}
                      <BucketFooterRow
                        canExpandMoreInPlace={cappedDirect.canExpandMoreInPlace}
                        hiddenCount={cappedDirect.hiddenCount}
                        showViewAll={
                          cappedDirect.cappedCount > 0 ||
                          (!cappedDirect.canExpandMoreInPlace && cappedDirect.hiddenCount > 0)
                        }
                        viewAllLabel={t(
                          `View all ${cappedDirect.totalCount}`,
                          `查看全部 ${cappedDirect.totalCount} 条`,
                        )}
                        onExpandMore={() => toggleBucketExpanded(directKey)}
                        onViewAll={() => openAllSessions({ botId: bucket.botId })}
                        t={t}
                      />
                    </div>
                  );
                })()
              : null}

            {bucket.crossProjectItems.length > 0
              ? (() => {
                  const crossKey = `bot-cross:${bucket.botId}`;
                  const cappedCross = capSessionCenterBucketItems(bucket.crossProjectItems, {
                    expanded: expandedBucketKeys.has(crossKey),
                  });
                  return (
                    <div className="space-y-0.5">
                      <div className="px-2 pt-0.5 text-[10px] font-medium text-sidebar-muted-foreground">
                        {t("Cross-project", "跨项目")}
                      </div>
                      {cappedCross.visibleItems.map((item) => {
                        const key = resolveItemThreadKey(item);
                        return (
                          <SessionRowItem
                            identityFor={model.identityFor}
                            key={item.id}
                            item={item}
                            locale={locale}
                            t={t}
                            compact
                            isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                            isPeeked={quickPreview.target?.itemId === item.id}
                            snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                            onSelect={(target) => void model.selectItem(target)}
                            onTogglePreview={(target) => handleTogglePreview(target)}
                          />
                        );
                      })}
                      <BucketFooterRow
                        canExpandMoreInPlace={cappedCross.canExpandMoreInPlace}
                        hiddenCount={cappedCross.hiddenCount}
                        showViewAll={
                          cappedCross.cappedCount > 0 ||
                          (!cappedCross.canExpandMoreInPlace && cappedCross.hiddenCount > 0)
                        }
                        viewAllLabel={t(
                          `View all ${cappedCross.totalCount}`,
                          `查看全部 ${cappedCross.totalCount} 条`,
                        )}
                        onExpandMore={() => toggleBucketExpanded(crossKey)}
                        onViewAll={() =>
                          openAllSessions({ botId: bucket.botId, projectScope: "cross" })
                        }
                        t={t}
                      />
                    </div>
                  );
                })()
              : null}

            {bucket.scopedProjects.map((scoped) =>
              renderProjectRow(scoped.project, scoped.items, {
                isDuplicateTitle: scoped.isDuplicateTitle,
                ownerBotId: bucket.botId,
                totalProjectSessionCount: scoped.totalProjectSessionCount,
                compactPath: true,
              }),
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const renderBotGroupNode = (
    node: SessionCenterBotGroupNode<(typeof model.bots)[number], SessionCenterProjectEntry>,
  ) => (
    <div key={node.group.id} className="space-y-1">
      <div className="flex items-center justify-between px-2 pt-1.5 text-[11px] font-semibold text-sidebar-muted-foreground">
        <span className="truncate">{node.group.name}</span>
        {node.totalMatchedCount > 0 ? (
          <span className="font-mono text-[10px] tabular-nums">{node.totalMatchedCount}</span>
        ) : null}
      </div>
      <div className={cn("space-y-1", node.depth === 1 && "pl-1")}>
        {node.bots.map(renderBotBucket)}
        {node.children.map(renderBotGroupNode)}
      </div>
    </div>
  );

  const renderRecentGroup = (
    key: "attention" | "running" | "unread" | "waiting" | "read",
    title: string,
    dotClassName: string,
    groupItems: ReadonlyArray<SessionCenterItem>,
    extraFooter?: React.ReactNode,
    countLabel?: string,
  ) => {
    if (groupItems.length === 0) return null;
    const grouped = groupActiveTasksWithParents(groupItems, model.parentTaskMetaById);
    const heading = (
      <>
        <span aria-hidden="true" className={cn("size-1.5 rounded-full", dotClassName)} />
        <span>{title}</span>
        <span className="font-mono text-[10px] tabular-nums opacity-75">
          {countLabel ?? groupItems.length}
        </span>
      </>
    );
    const headingClass =
      "flex items-center gap-1.5 px-2 pt-1 text-[11px] font-semibold text-sidebar-muted-foreground";
    return (
      <section key={key} className="space-y-1">
        {key === "waiting" || key === "read" || state.statusFilter !== "all" ? (
          <div className={headingClass}>{heading}</div>
        ) : (
          <button
            type="button"
            className={cn(headingClass, "cursor-pointer hover:text-sidebar-foreground")}
            data-testid={`session-center-recent-${key}`}
            onClick={() => setSessionCenterStatusFilter(key)}
          >
            {heading}
          </button>
        )}
        <div className="space-y-0.5">
          {grouped.map((entry) => {
            if (entry.kind === "item") {
              const key = resolveItemThreadKey(entry.item);
              return (
                <SessionRowItem
                  identityFor={model.identityFor}
                  key={entry.item.id}
                  item={entry.item}
                  locale={locale}
                  t={t}
                  isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                  isPeeked={quickPreview.target?.itemId === entry.item.id}
                  snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                  onSelect={(target) => void model.selectItem(target)}
                  onTogglePreview={(target) => handleTogglePreview(target)}
                />
              );
            }
            const summaryParts: string[] = [];
            if (entry.runningCount > 0) {
              summaryParts.push(t(`Running ${entry.runningCount}`, `运行 ${entry.runningCount}`));
            }
            if (entry.attentionCount > 0) {
              summaryParts.push(
                t(`Pending ${entry.attentionCount}`, `待处理 ${entry.attentionCount}`),
              );
            }
            if (entry.waitingCount > 0) {
              summaryParts.push(t(`Queued ${entry.waitingCount}`, `排队 ${entry.waitingCount}`));
            }
            return (
              <div
                key={`parent:${entry.parentTaskId}`}
                className="space-y-0.5 rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/30 p-1.5"
              >
                <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
                  <span className="truncate font-semibold text-sidebar-foreground">
                    {entry.title}
                  </span>
                  <span className="shrink-0 text-[10px] text-sidebar-muted-foreground tabular-nums">
                    {summaryParts.join(" · ")}
                  </span>
                </div>
                {entry.independentParentItem ? (
                  <SessionRowItem
                    identityFor={model.identityFor}
                    item={entry.independentParentItem}
                    locale={locale}
                    t={t}
                    isSaved={Boolean(
                      readLater.bookmarksByThreadKey[
                        resolveItemThreadKey(entry.independentParentItem)
                      ],
                    )}
                    isPeeked={quickPreview.target?.itemId === entry.independentParentItem.id}
                    snippetOverride={
                      readLater.previewByThreadKey[
                        resolveItemThreadKey(entry.independentParentItem)
                      ]?.replyText
                    }
                    onSelect={(target) => void model.selectItem(target)}
                    onTogglePreview={(target) => handleTogglePreview(target)}
                  />
                ) : null}
                {entry.children.map((child) => {
                  const key = resolveItemThreadKey(child);
                  return (
                    <SessionRowItem
                      identityFor={model.identityFor}
                      key={child.id}
                      item={child}
                      locale={locale}
                      t={t}
                      isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                      isPeeked={quickPreview.target?.itemId === child.id}
                      snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                      onSelect={(target) => void model.selectItem(target)}
                      onTogglePreview={(target) => handleTogglePreview(target)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
        {extraFooter}
      </section>
    );
  };

  const statusFilterPills = [
    {
      id: "attention",
      label: t(`Action ${model.counts.attentionCount}`, `待我处理 ${model.counts.attentionCount}`),
    },
    {
      id: "running",
      label: t(`Running ${model.counts.runningCount}`, `运行中 ${model.counts.runningCount}`),
    },
    {
      id: "unread",
      label: t(`Unread ${model.counts.unreadCount}`, `未读 ${model.counts.unreadCount}`),
    },
  ] as const;

  const activeStatusPill = statusFilterPills.find((pill) => pill.id === state.statusFilter) ?? null;

  const panelBody = (
    <aside
      data-botvis-session-center-sidebar=""
      data-pinned={state.pinned ? "true" : "false"}
      data-grouping={state.groupingMode}
      data-status-filter={state.statusFilter}
      data-overlay={isOverlayMode ? "true" : "false"}
      aria-label={t("Session Center", "会话中心")}
      style={isOverlayMode ? undefined : { width: `${state.width}px` }}
      className={cn(
        "relative flex h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        !resizing && "motion-safe:transition-[width,transform] motion-safe:duration-150",
        isOverlayMode && "fixed inset-y-0 left-0 z-40 w-[min(100vw,340px)] shadow-2xl",
      )}
    >
      {/* Header */}
      <div className="flex h-[var(--workspace-topbar-height,48px)] shrink-0 items-center justify-between gap-2 border-b border-sidebar-border/70 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {isOverlayMode ? (
            <button
              type="button"
              aria-label={t("Back", "返回")}
              onClick={closeSessionCenter}
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <ArrowLeftIcon className="size-4" />
            </button>
          ) : (
            <MessagesSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
          )}
          <span className="truncate text-[13.5px] font-semibold">
            {t("Session Center", "会话中心")}
          </span>
          {model.isOffline ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
                    <WifiOffIcon className="size-2.5" />
                    <span>{t("Offline", "离线")}</span>
                  </span>
                }
              />
              <TooltipPopup>
                {model.lastUpdatedAt
                  ? t(
                      `Offline · Updated ${formatLocalizedRelativeTime(model.lastUpdatedAt, locale)}`,
                      `已离线 · 更新于 ${formatLocalizedRelativeTime(model.lastUpdatedAt, locale)}`,
                    )
                  : t("Offline", "已离线")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {model.counts.unreadCount > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-testid="session-center-mark-all-read"
                    aria-label={t(
                      `Mark ${model.counts.unreadCount} unread as read`,
                      `一键已读（${model.counts.unreadCount} 条未读）`,
                    )}
                    onClick={() => void model.markAllUnreadRead()}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/12 dark:text-emerald-300 dark:hover:bg-emerald-500/18"
                  >
                    <CheckCheckIcon className="size-3.5 shrink-0" />
                    <span>{t("Mark read", "一键已读")}</span>
                  </button>
                }
              />
              <TooltipPopup side="bottom">
                {t("Mark unread as read", "一键已读（保留待确认项）")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-pin"
                  aria-label={
                    state.pinned ? t("Unpin panel", "取消固定") : t("Pin panel", "固定面板")
                  }
                  aria-pressed={state.pinned}
                  onClick={togglePinSessionCenter}
                  className={cn(
                    "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors",
                    state.pinned
                      ? "bg-primary/12 text-primary"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <PinIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {state.pinned ? t("Unpin panel", "取消固定") : t("Pin panel", "固定面板")}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-close"
                  aria-label={t("Close Session Center", "关闭会话中心")}
                  onClick={closeSessionCenter}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">{t("Close", "关闭")}</TooltipPopup>
          </Tooltip>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="shrink-0 space-y-2 border-b border-sidebar-border/60 px-2.5 pt-2.5 pb-2">
        <div
          role="tablist"
          aria-label={t("Group sessions by", "会话分组方式")}
          className="grid grid-cols-4 gap-0.5 rounded-lg bg-sidebar-control-surface/80 p-0.5"
        >
          {sessionCenterGroups.map((id) => {
            const active = state.groupingMode === id;
            const badge = id === "recent" ? recentBadge : null;
            const summary = badge ? formatSessionCenterCountsSummary(badge.counts, t) : null;
            return (
              <Tooltip key={id} disabled={!summary}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={summary ? `${labels[id]}, ${summary}` : undefined}
                      data-testid={`session-center-grouping-${id}`}
                      onClick={() => setSessionCenterGroupingMode(id)}
                      className={cn(
                        "relative h-7 cursor-pointer rounded-md text-[11.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "bg-background font-semibold text-sidebar-foreground shadow-2xs"
                          : "font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground",
                      )}
                    >
                      <span>{labels[id]}</span>
                      {badge ? (
                        <span
                          aria-hidden="true"
                          data-testid={`session-center-grouping-${id}-badge`}
                          data-badge-tone={badge.tone}
                          data-attention={badge.counts.attentionCount}
                          data-running={badge.counts.runningCount}
                          data-unread={badge.counts.unreadCount}
                          data-waiting={badge.counts.waitingCount}
                          className={cn(
                            "pointer-events-none absolute -top-1.5 -right-0.5 z-10 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px] leading-none font-semibold tabular-nums",
                            SESSION_CENTER_TAB_BADGE_TONE_CLASS[badge.tone],
                          )}
                        >
                          {badge.text}
                        </span>
                      ) : null}
                    </button>
                  }
                />
                {summary ? <TooltipPopup side="bottom">{summary}</TooltipPopup> : null}
              </Tooltip>
            );
          })}
        </div>

        {!showTasks ? (
          <div className="space-y-1.5">
            {!showProjectList ? (
              /* Always-visible search input for session titles and reply text */
              <div className="relative">
                <SearchIcon
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-sidebar-muted-foreground"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  data-testid="session-center-search-input"
                  value={state.searchQuery}
                  onChange={(event) => {
                    if (state.activeShelf !== null && event.target.value.length > 0) {
                      setSessionCenterActiveShelf(null);
                    }
                    setSessionCenterSearchQuery(event.target.value);
                  }}
                  placeholder={t("Search sessions or reply text", "搜会话或回复原文")}
                  aria-label={t("Search sessions or reply text", "搜会话或回复原文")}
                  className="h-8 w-full rounded-lg border border-sidebar-border/80 bg-background/70 pr-7 pl-8 text-xs text-foreground placeholder:text-sidebar-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
                />
                {state.searchQuery.length > 0 ? (
                  <button
                    type="button"
                    aria-label={t("Clear search", "清空搜索")}
                    onClick={() => setSessionCenterSearchQuery("")}
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-sidebar-muted-foreground hover:text-sidebar-foreground"
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </div>
            ) : null}
            {/* Read Later & Recently Viewed shelves */}
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                aria-pressed={state.activeShelf === "saved"}
                data-testid="session-center-shelf-saved"
                onClick={() =>
                  setSessionCenterActiveShelf(state.activeShelf === "saved" ? null : "saved")
                }
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[11.5px] font-medium transition-colors",
                  state.activeShelf === "saved"
                    ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/30"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <BookmarkIcon
                  className={cn("size-3.5 shrink-0", scopedBookmarks.length > 0 && "text-primary")}
                />
                <span>{t("Read later", "稍后看")}</span>
                <span className="font-mono text-[10.5px] tabular-nums opacity-80">
                  {scopedBookmarks.length}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={state.activeShelf === "past"}
                data-testid="session-center-shelf-past"
                onClick={() =>
                  setSessionCenterActiveShelf(state.activeShelf === "past" ? null : "past")
                }
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[11.5px] font-medium transition-colors",
                  state.activeShelf === "past"
                    ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/30"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <HistoryIcon className="size-3.5 shrink-0" />
                <span>{t("Recently viewed", "最近看过")}</span>
              </button>
            </div>
          </div>
        ) : null}

        {showFilters ? (
          <>
            {/* Status Filter Pills */}
            <div className="flex flex-wrap items-center gap-1">
              {statusFilterPills.map((pill) => {
                const active = state.statusFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`session-center-filter-${pill.id}`}
                    onClick={() => setSessionCenterStatusFilter(active ? "all" : pill.id)}
                    className={cn(
                      "cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors",
                      active
                        ? "bg-foreground text-background"
                        : "bg-sidebar-row-hover/70 text-sidebar-muted-foreground hover:text-sidebar-foreground",
                    )}
                  >
                    {pill.label}
                  </button>
                );
              })}
              {state.pinned && activeBotName ? (
                <button
                  type="button"
                  aria-pressed={state.onlyCurrentBot}
                  onClick={() => setSessionCenterOnlyCurrentBot(!state.onlyCurrentBot)}
                  className={cn(
                    "cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                    state.onlyCurrentBot
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/10 text-primary hover:bg-primary/18",
                  )}
                >
                  {t(`Only ${activeBotName}`, `只看 ${activeBotName}`)}
                </button>
              ) : null}
            </div>
            {/* Source Filter Chips */}
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: t("All", "全部") },
                  { id: "chat", label: t("Chats", "对话") },
                  { id: "task", label: t("Tasks", "任务") },
                  { id: "schedule", label: t("Schedules", "定时") },
                ] as const
              ).map((source) => {
                const active = state.sourceFilter === source.id;
                return (
                  <button
                    key={source.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`session-center-source-${source.id}`}
                    onClick={() =>
                      setSessionCenterSourceFilter(source.id as SessionCenterSourceFilter)
                    }
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                      active
                        ? "bg-primary/14 text-primary"
                        : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                    )}
                  >
                    {source.label}
                  </button>
                );
              })}
            </div>
          </>
        ) : state.groupingMode === "recent" && activeStatusPill ? (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed
              data-testid={`session-center-filter-${activeStatusPill.id}`}
              onClick={() => setSessionCenterStatusFilter("all")}
              className="cursor-pointer rounded-full bg-foreground px-2 py-0.5 text-[11px] font-medium text-background tabular-nums transition-colors"
            >
              {activeStatusPill.label}
            </button>
          </div>
        ) : null}
      </div>

      {showTasks ? (
        <BotvisTasksSidebarSection embedded />
      ) : showProjectList ? (
        <div
          ref={setProjectListTarget}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-session-center-project-list=""
        />
      ) : (
        <>
          <div
            ref={scrollContainerRef}
            onScroll={(event) => setSessionCenterScrollTop(event.currentTarget.scrollTop)}
            className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-2 py-2"
          >
            {state.activeShelf === "saved" ? (
              <section className="space-y-1" data-testid="session-center-saved-list">
                <div className="flex items-center justify-between px-2 pt-1 text-[11px] font-semibold text-sidebar-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <BookmarkIcon className="size-3.5 text-primary" />
                    <span>{t("Read later", "稍后看")}</span>
                    <span className="font-mono text-[10px] tabular-nums">
                      {savedEntries.length}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSessionCenterActiveShelf(null)}
                    className="cursor-pointer text-[11px] font-medium text-primary hover:underline"
                  >
                    {t("Back", "返回")}
                  </button>
                </div>
                {savedEntries.length === 0 ? (
                  <div className="space-y-2 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                    <p>{t("No saved replies yet.", "没有待回看的回复。")}</p>
                    <p>
                      {t("Click Read later in preview or chat.", "在预览或聊天里点「稍后看」。")}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {savedEntries.map(({ bookmark, item, hasNewer, matchedItem }) => (
                      <SessionRowItem
                        key={bookmark.id}
                        identityFor={model.identityFor}
                        item={item}
                        locale={locale}
                        t={t}
                        isSaved
                        isPeeked={quickPreview.target?.itemId === item.id}
                        snippetOverride={bookmark.replyText}
                        twoLineSnippet
                        extraTag={
                          hasNewer
                            ? matchedItem?.status === "unread"
                              ? t("New reply available", "另有新回复")
                              : t("Earlier reply", "之前的回复")
                            : null
                        }
                        onSelect={() => void model.selectSavedBookmark(bookmark)}
                        onTogglePreview={() =>
                          handleTogglePreview(item, {
                            savedBookmark: bookmark,
                            fallbackSubtitle: bookmark.replyText,
                          })
                        }
                      />
                    ))}
                  </div>
                )}
              </section>
            ) : state.activeShelf === "past" ? (
              <section className="space-y-1" data-testid="session-center-past-list">
                <div className="flex items-center justify-between px-2 pt-1 text-[11px] font-semibold text-sidebar-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <HistoryIcon className="size-3.5" />
                    <span>{t("Recently viewed", "最近看过")}</span>
                    <span className="font-mono text-[10px] tabular-nums">{pastEntries.length}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSessionCenterActiveShelf(null)}
                    className="cursor-pointer text-[11px] font-medium text-primary hover:underline"
                  >
                    {t("Back", "返回")}
                  </button>
                </div>
                {pastEntries.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                    {t("No recently viewed replies yet.", "暂时没有浏览记录。")}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {pastEntries.map(({ item, snippet, messageId }) => {
                      const key = resolveItemThreadKey(item);
                      return (
                        <SessionRowItem
                          key={item.id}
                          identityFor={model.identityFor}
                          item={item}
                          locale={locale}
                          t={t}
                          isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                          isPeeked={quickPreview.target?.itemId === item.id}
                          snippetOverride={snippet}
                          twoLineSnippet
                          onSelect={() => {
                            void model.selectItem(item).then((ok) => {
                              if (ok && messageId && item.environmentId && item.threadId) {
                                requestLocateThreadMessage(
                                  {
                                    environmentId: EnvironmentId.make(item.environmentId),
                                    threadId: ThreadId.make(item.threadId),
                                  },
                                  messageId,
                                );
                              }
                            });
                          }}
                          onTogglePreview={() =>
                            handleTogglePreview(item, { fallbackSubtitle: snippet })
                          }
                        />
                      );
                    })}
                  </div>
                )}
              </section>
            ) : isSearchMode ? (
              <section className="space-y-1" data-testid="session-center-search-results">
                <div className="flex items-center justify-between px-2 pt-1 text-[11px] font-semibold text-sidebar-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <SearchIcon className="size-3.5" />
                    <span>
                      {threadSearch.isPending
                        ? t("Searching replies...", "正在搜索回复...")
                        : t("Search results", "搜索结果")}
                    </span>
                    <span className="font-mono text-[10px] tabular-nums">
                      {searchEntries.length}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSessionCenterSearchQuery("")}
                    className="cursor-pointer text-[11px] font-medium text-primary hover:underline"
                  >
                    {t("Back", "返回")}
                  </button>
                </div>
                {searchEntries.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                    {t("No matching sessions or replies.", "没有找到匹配的会话或回复。")}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {searchEntries.map(({ item, snippet, messageId }) => {
                      const key = resolveItemThreadKey(item);
                      return (
                        <SessionRowItem
                          key={item.id}
                          identityFor={model.identityFor}
                          item={item}
                          locale={locale}
                          t={t}
                          isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                          isPeeked={quickPreview.target?.itemId === item.id}
                          snippetOverride={snippet}
                          twoLineSnippet
                          searchQuery={state.searchQuery}
                          onSelect={() => {
                            void model.selectItem(item).then((ok) => {
                              if (ok && messageId && item.environmentId && item.threadId) {
                                requestLocateThreadMessage(
                                  {
                                    environmentId: EnvironmentId.make(item.environmentId),
                                    threadId: ThreadId.make(item.threadId),
                                  },
                                  messageId,
                                );
                              }
                            });
                          }}
                          onTogglePreview={() =>
                            handleTogglePreview(item, {
                              fallbackSubtitle: snippet,
                              searchQuery: state.searchQuery,
                            })
                          }
                        />
                      );
                    })}
                  </div>
                )}
              </section>
            ) : state.groupingMode === "recent" ? (
              <>
                {renderRecentGroup(
                  "attention",
                  t("Needs action", "待我处理"),
                  "bg-amber-500",
                  recentSections.attention,
                )}
                {renderRecentGroup(
                  "running",
                  t("Running", "运行中"),
                  "bg-sky-500",
                  recentSections.running,
                  undefined,
                  String(
                    recentSections.running.filter((item) => item.stickySettledLabel !== "completed")
                      .length,
                  ),
                )}
                {renderRecentGroup(
                  "unread",
                  t("Unread", "未读"),
                  "bg-emerald-500",
                  recentSections.unread,
                  undefined,
                  String(
                    recentSections.unread.filter((item) => item.stickySettledLabel !== "read")
                      .length,
                  ),
                )}
                {renderRecentGroup(
                  "waiting",
                  t("Queued", "排队中"),
                  "bg-muted-foreground",
                  recentSections.waiting,
                )}
                {renderRecentGroup(
                  "read",
                  t("Recently viewed", "最近看过"),
                  "bg-muted-foreground/50",
                  recentSections.recentRead,
                  recentSections.hiddenReadCount > 0 ? (
                    <BucketFooterRow
                      canExpandMoreInPlace={recentSections.canExpandMoreInPlace}
                      hiddenCount={recentSections.hiddenReadCount}
                      showViewAll={
                        !recentSections.canExpandMoreInPlace ||
                        recentSections.totalReadCount > SESSION_CENTER_RECENT_READ_MAX_LIMIT
                      }
                      viewAllLabel={t(
                        `View all ${recentSections.totalReadCount}`,
                        `查看全部 ${recentSections.totalReadCount} 条`,
                      )}
                      viewAllTestId="session-center-recent-view-all"
                      onExpandMore={() => setSessionCenterExpandedRead(true)}
                      onViewAll={() => openAllSessions()}
                      t={t}
                    />
                  ) : null,
                  recentSections.totalReadCount > recentSections.recentRead.length
                    ? `${recentSections.recentRead.length} / ${recentSections.totalReadCount}`
                    : String(recentSections.recentRead.length),
                )}
                {filteredItems.length === 0 ? (
                  <div className="space-y-2 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                    <p>
                      {state.statusFilter !== "all"
                        ? t(
                            "No sessions match the current filters.",
                            "没有符合当前筛选条件的会话。",
                          )
                        : t("No active sessions right now.", "当前暂无活跃会话。")}
                    </p>
                  </div>
                ) : null}
              </>
            ) : state.groupingMode === "project" ? (
              <div className="space-y-1.5">
                {projectGrouping.projectBuckets.map((bucket) =>
                  renderProjectRow(bucket.project, bucket.items, {
                    isDuplicateTitle: bucket.isDuplicateTitle,
                  }),
                )}

                {projectGrouping.crossProjectItems.length > 0
                  ? (() => {
                      const cappedCross = capSessionCenterBucketItems(
                        projectGrouping.crossProjectItems,
                        { expanded: expandedBucketKeys.has("proj-cross") },
                      );
                      return (
                        <div className="space-y-0.5 pt-1">
                          <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                            {t("Cross-project", "跨项目")} ·{" "}
                            {projectGrouping.crossProjectItems.length}
                          </div>
                          {cappedCross.visibleItems.map((item) => {
                            const key = resolveItemThreadKey(item);
                            return (
                              <SessionRowItem
                                identityFor={model.identityFor}
                                key={item.id}
                                item={item}
                                locale={locale}
                                t={t}
                                isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                                isPeeked={quickPreview.target?.itemId === item.id}
                                snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                                onSelect={(target) => void model.selectItem(target)}
                                onTogglePreview={(target) => handleTogglePreview(target)}
                              />
                            );
                          })}
                          <BucketFooterRow
                            canExpandMoreInPlace={cappedCross.canExpandMoreInPlace}
                            hiddenCount={cappedCross.hiddenCount}
                            showViewAll={
                              cappedCross.cappedCount > 0 ||
                              (!cappedCross.canExpandMoreInPlace && cappedCross.hiddenCount > 0)
                            }
                            viewAllLabel={t(
                              `View all ${cappedCross.totalCount}`,
                              `查看全部 ${cappedCross.totalCount} 条`,
                            )}
                            onExpandMore={() => toggleBucketExpanded("proj-cross")}
                            onViewAll={() => openAllSessions({ projectScope: "cross" })}
                            t={t}
                          />
                        </div>
                      );
                    })()
                  : null}

                {projectGrouping.noProjectItems.length > 0
                  ? (() => {
                      const cappedNoProj = capSessionCenterBucketItems(
                        projectGrouping.noProjectItems,
                        { expanded: expandedBucketKeys.has("proj-none") },
                      );
                      return (
                        <div className="space-y-0.5 pt-1">
                          <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                            {t("Sessions without project", "无项目会话")} ·{" "}
                            {projectGrouping.noProjectItems.length}
                          </div>
                          {cappedNoProj.visibleItems.map((item) => {
                            const key = resolveItemThreadKey(item);
                            return (
                              <SessionRowItem
                                identityFor={model.identityFor}
                                key={item.id}
                                item={item}
                                locale={locale}
                                t={t}
                                isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                                isPeeked={quickPreview.target?.itemId === item.id}
                                snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                                onSelect={(target) => void model.selectItem(target)}
                                onTogglePreview={(target) => handleTogglePreview(target)}
                              />
                            );
                          })}
                          <BucketFooterRow
                            canExpandMoreInPlace={cappedNoProj.canExpandMoreInPlace}
                            hiddenCount={cappedNoProj.hiddenCount}
                            showViewAll={
                              cappedNoProj.cappedCount > 0 ||
                              (!cappedNoProj.canExpandMoreInPlace && cappedNoProj.hiddenCount > 0)
                            }
                            viewAllLabel={t(
                              `View all ${cappedNoProj.totalCount}`,
                              `查看全部 ${cappedNoProj.totalCount} 条`,
                            )}
                            onExpandMore={() => toggleBucketExpanded("proj-none")}
                            onViewAll={() => openAllSessions({ projectScope: "none" })}
                            t={t}
                          />
                        </div>
                      );
                    })()
                  : null}

                {projectGrouping.emptyProjects.length > 0 ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      data-testid="session-center-toggle-empty-projects"
                      onClick={() => setSessionCenterShowEmptyProjects(!state.showEmptyProjects)}
                      className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      {state.showEmptyProjects ? (
                        <ChevronDownIcon className="size-3.5" />
                      ) : (
                        <ChevronRightIcon className="size-3.5" />
                      )}
                      <span>
                        {t(
                          `Projects without sessions (${projectGrouping.emptyProjects.length})`,
                          `暂无会话的项目（${projectGrouping.emptyProjects.length}）`,
                        )}
                      </span>
                    </button>
                    {state.showEmptyProjects ? (
                      <div className="mt-1 space-y-1">
                        {projectGrouping.emptyProjects.map((project) =>
                          renderProjectRow(project, [], {
                            isDuplicateTitle: projectGrouping.duplicateTitleKeys.has(
                              project.projectKey,
                            ),
                          }),
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {projectGrouping.unlinkedBotItems.length > 0 ? (
                  <button
                    type="button"
                    data-testid="session-center-unlinked-bot-link"
                    onClick={() => setSessionCenterGroupingMode("bot")}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-sidebar-border/70 bg-background/50 px-2.5 py-2 text-left transition-colors hover:bg-sidebar-row-hover"
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground">
                      <BotIcon className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11.5px] font-semibold text-sidebar-foreground">
                        {t(
                          `Bot sessions without project (${projectGrouping.unlinkedBotItems.length})`,
                          `未关联项目的 Bot 会话（${projectGrouping.unlinkedBotItems.length}）`,
                        )}
                      </span>
                      <span className="block truncate text-[10px] text-sidebar-muted-foreground">
                        {t(
                          "Organized by Bot in the By Bot tab",
                          "已按 Bot 归类，前往「按 Bot」查看",
                        )}
                      </span>
                    </span>
                    <ChevronRightIcon className="size-3.5 shrink-0 text-primary" />
                  </button>
                ) : null}

                <div className="flex flex-wrap gap-1.5 border-t border-sidebar-border/60 pt-2">
                  <button
                    type="button"
                    onClick={() => void model.newScratchSession()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2 py-1 text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="size-3" />
                    <span>{t("New without project", "不关联项目新建")}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {botGrouping.pinnedBots.map(renderBotBucket)}
                {botGrouping.groupNodes.map(renderBotGroupNode)}
                {botGrouping.ungroupedBots.map(renderBotBucket)}

                {botGrouping.directProjectGroups.length > 0 ? (
                  <div className="space-y-1 border-t border-sidebar-border/60 pt-2">
                    <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                      {t("Direct project sessions", "直接项目会话")}
                    </div>
                    {botGrouping.directProjectGroups.map((group) =>
                      group.project
                        ? renderProjectRow(group.project, group.items, {
                            isDuplicateTitle: group.isDuplicateTitle,
                          })
                        : (() => {
                            const cappedDirectNoProj = capSessionCenterBucketItems(group.items, {
                              expanded: expandedBucketKeys.has("bot-direct-no-proj"),
                            });
                            return (
                              <div key="direct:no-project" className="space-y-0.5">
                                {cappedDirectNoProj.visibleItems.map((item) => {
                                  const key = resolveItemThreadKey(item);
                                  return (
                                    <SessionRowItem
                                      identityFor={model.identityFor}
                                      key={item.id}
                                      item={item}
                                      locale={locale}
                                      t={t}
                                      isSaved={Boolean(readLater.bookmarksByThreadKey[key])}
                                      isPeeked={quickPreview.target?.itemId === item.id}
                                      snippetOverride={readLater.previewByThreadKey[key]?.replyText}
                                      onSelect={(target) => void model.selectItem(target)}
                                      onTogglePreview={(target) => handleTogglePreview(target)}
                                    />
                                  );
                                })}
                                <BucketFooterRow
                                  canExpandMoreInPlace={cappedDirectNoProj.canExpandMoreInPlace}
                                  hiddenCount={cappedDirectNoProj.hiddenCount}
                                  showViewAll={
                                    cappedDirectNoProj.cappedCount > 0 ||
                                    (!cappedDirectNoProj.canExpandMoreInPlace &&
                                      cappedDirectNoProj.hiddenCount > 0)
                                  }
                                  viewAllLabel={t(
                                    `View all ${cappedDirectNoProj.totalCount}`,
                                    `查看全部 ${cappedDirectNoProj.totalCount} 条`,
                                  )}
                                  onExpandMore={() => toggleBucketExpanded("bot-direct-no-proj")}
                                  onViewAll={() =>
                                    openAllSessions({ owner: "project", projectScope: "none" })
                                  }
                                  t={t}
                                />
                              </div>
                            );
                          })(),
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </>
      )}
      {!showTasks ? (
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-sidebar-border/70 px-2.5 py-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-all-sessions"
                  onClick={() => openAllSessions()}
                  className="inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-background/60 px-2 py-1.5 text-[11.5px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                >
                  <HistoryIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{t("All Sessions", "所有会话")}</span>
                </button>
              }
            />
            <TooltipPopup side="top">{t("All Sessions", "所有会话")}</TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-manage-projects"
                  aria-label={t("Manage Projects", "管理项目")}
                  onClick={model.manageProjects}
                  className="inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-background/60 px-2 py-1.5 text-[11.5px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                >
                  <FolderCogIcon className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {state.groupingMode === "project"
                      ? t("Manage", "管理项目")
                      : t("Manage Projects", "管理项目")}
                  </span>
                </button>
              }
            />
            <TooltipPopup side="top">{t("Manage Projects", "管理项目")}</TooltipPopup>
          </Tooltip>
          {state.groupingMode === "project" ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-testid="session-center-add-project"
                    aria-label={t("Add Project", "新增项目")}
                    onClick={model.addProject}
                    className="inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-background/60 px-2 py-1.5 text-[11.5px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                  >
                    <FolderPlusIcon className="size-3.5 shrink-0" />
                    <span className="truncate">{t("Add Project", "新增项目")}</span>
                  </button>
                }
              />
              <TooltipPopup side="top">
                {t(
                  "Add project: open folder, scan root directory, or clone",
                  "新增项目：打开文件夹、扫描目录或克隆",
                )}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      {!showTasks && !isOverlayMode && !quickPreview.target ? (
        <div className="shrink-0 border-t border-sidebar-border/50 px-2.5 py-1.5 text-center text-[10.5px] text-sidebar-muted-foreground">
          {t("Space preview · ↑↓ switch · Enter open", "空格 预览 · ↑↓ 切换 · ↵ 打开")}
        </div>
      ) : null}
      {/* Resize Handle (side-by-side mode only) */}
      {!isOverlayMode ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Resize Session Center width", "拖动调整会话中心宽度")}
          aria-valuemin={MIN_SESSION_CENTER_WIDTH}
          aria-valuemax={MAX_SESSION_CENTER_WIDTH}
          aria-valuenow={state.width}
          tabIndex={0}
          data-session-center-resize=""
          data-resizing={resizing ? "true" : undefined}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          onLostPointerCapture={handleResizePointerEnd}
          onDoubleClick={() => setSessionCenterWidth(DEFAULT_SESSION_CENTER_WIDTH)}
          onKeyDown={handleResizeKeyDown}
          className="group/sc-resize absolute inset-y-0 -right-1.5 z-30 w-3 cursor-col-resize touch-none select-none outline-none [-webkit-app-region:no-drag]"
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors duration-150",
              resizing
                ? "bg-primary/65"
                : "bg-transparent group-hover/sc-resize:bg-primary/40 group-focus-visible/sc-resize:bg-primary/65",
            )}
          />
        </div>
      ) : null}
    </aside>
  );

  if (isOverlayMode) {
    return (
      <>
        <div
          aria-hidden="true"
          onClick={closeSessionCenter}
          className="fixed inset-0 z-30 bg-black/25"
        />
        {panelBody}
        {quickPreviewElement}
      </>
    );
  }

  return (
    <>
      {panelBody}
      {quickPreviewElement}
    </>
  );
}
