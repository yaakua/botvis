import { useMemo, useState, useSyncExternalStore } from "react";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FolderOpenIcon,
  GlobeIcon,
  ListTodoIcon,
  Loader2Icon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PencilIcon,
  PlusIcon,
  ShieldAlertIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type {
  InboxTask,
  ProjectInstance,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
} from "@botvis/contracts";

import { isBrowserSettingsReadError } from "~/browser/openFileInPreview";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { Button } from "~/components/ui/button";
import { AnimatedNumber, RadialProgressRing, SlidingTabIndicator } from "~/components/ui/motion";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { readThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  bumpBotvisEventVersion,
  closeBotvisScheduleDrawer,
  closeBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { buildScheduleChildConversationId } from "./BotvisTasksSidebarSection.logic.ts";
import {
  formatHostScheduleSummary,
  sortHostScheduledTasks,
  type HostScheduledTaskLike,
  type HostScheduledTaskRunStatus,
} from "../scheduledTasksAdapter.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";
import { canAbandonTask, canDismissTaskAttention } from "../taskActions.ts";
import { BotQuickCommandsPane } from "./BotQuickCommandsPane.tsx";
import { BotvisProjectIdentity } from "./BotvisProjectIdentity.tsx";
import { ScheduleExecutorBadge, useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import {
  executorSpecToSelection,
  hostModelSelectionToSelection,
} from "./scheduleExecutor.logic.ts";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";
import { OccurrenceStatusBadge, TaskStatusBadge } from "./StatusBadges.tsx";

import {
  BOT_QUICK_COMMANDS_SURFACE_ID,
  BOT_SCHEDULES_SURFACE_ID,
  BOT_TASKS_SURFACE_ID,
  INITIAL_IN_PROGRESS_TASKS_LIMIT,
  IN_PROGRESS_TASKS_STEP,
  RECENT_FINISHED_TASKS_LIMIT,
  RECENT_SCHEDULE_OCCURRENCES_LIMIT,
  buildCollapsedRailTabItems,
  dismissScheduleAlertKeys,
  extractTaskConversationId,
  extractTaskSessionTarget,
  extractTaskThreadId,
  getBotTaskStatusBarTabs,
  getBotvisScheduleAlertKey,
  getDismissedScheduleAlertKeysSnapshot,
  getHostScheduleAlertKey,
  getUnreadBotScheduleAlertKeys,
  hasBotScheduleAlert,
  isActivityRailTargetActive,
  paginateTasks,
  partitionBotTasksForStatusBar,
  resolveActivityRailAction,
  subscribeDismissedScheduleAlertKeys,
  summarizeBotQuickCommandsStatus,
  summarizeBotSchedulesForStatusBar,
  type ActivityRailSurfaceLike,
  type BotActivityRailAction,
  type BotActivityRailTarget,
  type BotCollapsedRailTabItem,
  type BotQuickCommandsStatusSummary,
  type BotScheduleStatusItem,
  type BotTaskStatusBarFilter,
  type BotTaskStatusBarTab,
  type BotTaskStatusSummary,
  type PaginatedTaskSlice,
  type TaskSessionTarget,
} from "./BotTaskStatusBar.logic.ts";

export {
  BOT_QUICK_COMMANDS_SURFACE_ID,
  BOT_SCHEDULES_SURFACE_ID,
  BOT_TASKS_SURFACE_ID,
  INITIAL_IN_PROGRESS_TASKS_LIMIT,
  IN_PROGRESS_TASKS_STEP,
  RECENT_FINISHED_TASKS_LIMIT,
  RECENT_SCHEDULE_OCCURRENCES_LIMIT,
  buildCollapsedRailTabItems,
  dismissScheduleAlertKeys,
  extractTaskConversationId,
  extractTaskSessionTarget,
  extractTaskThreadId,
  getBotTaskStatusBarTabs,
  getBotvisScheduleAlertKey,
  getDismissedScheduleAlertKeysSnapshot,
  getHostScheduleAlertKey,
  getUnreadBotScheduleAlertKeys,
  hasBotScheduleAlert,
  isActivityRailTargetActive,
  paginateTasks,
  partitionBotTasksForStatusBar,
  resolveActivityRailAction,
  subscribeDismissedScheduleAlertKeys,
  summarizeBotQuickCommandsStatus,
  summarizeBotSchedulesForStatusBar,
  type ActivityRailSurfaceLike,
  type BotActivityRailAction,
  type BotActivityRailTarget,
  type BotCollapsedRailTabItem,
  type BotQuickCommandsStatusSummary,
  type BotScheduleStatusItem,
  type BotTaskStatusBarFilter,
  type BotTaskStatusBarTab,
  type BotTaskStatusSummary,
  type PaginatedTaskSlice,
  type TaskSessionTarget,
};

const EMPTY_SCHEDULES: ReadonlyArray<Schedule> = [];
const EMPTY_OCCURRENCES_MAP: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>> = new Map();
const EMPTY_DISMISSED_ALERT_KEYS: ReadonlySet<string> = new Set();

function useDismissedScheduleAlertKeys(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeDismissedScheduleAlertKeys,
    getDismissedScheduleAlertKeysSnapshot,
    () => EMPTY_DISMISSED_ALERT_KEYS,
  );
}
const EMPTY_HOST_TASKS: ReadonlyArray<HostScheduledTaskLike> = [];
const EMPTY_QUICK_COMMANDS: ReadonlyArray<QuickCommand> = [];
const EMPTY_QUICK_COMMAND_RUNS: ReadonlyArray<QuickCommandRun> = [];
const EMPTY_QUICK_COMMAND_PROPOSALS: ReadonlyArray<QuickCommandProposal> = [];
const EMPTY_SESSION_BG_TASKS: ReadonlyArray<SessionBackgroundTaskItem> = [];
const EMPTY_PROJECTS: ReadonlyArray<ProjectInstance> = [];

function mapHostRunStatusToBadge(
  status: HostScheduledTaskRunStatus,
): "pending" | "running" | "completed" | "failed" | "skipped" {
  switch (status) {
    case "running":
      return "running";
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

export interface BotTasksPanelContentProps {
  readonly botTasks: ReadonlyArray<InboxTask>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly currentConversationId?: string | null | undefined;
  readonly onOpenSession: (target: TaskSessionTarget) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onAbandonTask?: ((taskId: string) => void) | undefined;
  readonly abandoningTaskId?: string | null | undefined;
  readonly onDismissAttention?: ((taskIds: ReadonlyArray<string>) => void) | undefined;
  readonly dismissingAttention?: boolean | undefined;
  readonly onOpenAllTasks?: (() => void) | undefined;
  readonly showHeader?: boolean | undefined;
}

export function BotTasksPanelContent({
  botTasks,
  projectsById,
  pendingProposalCount,
  currentConversationId,
  onOpenSession,
  onOpenTaskDetail,
  onAbandonTask,
  abandoningTaskId,
  onDismissAttention,
  dismissingAttention = false,
  onOpenAllTasks,
  showHeader = false,
}: BotTasksPanelContentProps) {
  const gt = useGT();
  const t = useBotvisText();
  const [statusFilter, setStatusFilter] = useState<BotTaskStatusBarFilter>("all");
  const [inProgressLimit, setInProgressLimit] = useState(INITIAL_IN_PROGRESS_TASKS_LIMIT);

  const summary = useMemo(
    () => partitionBotTasksForStatusBar(botTasks, pendingProposalCount),
    [botTasks, pendingProposalCount],
  );

  const activeTaskSource = useMemo(() => {
    if (statusFilter === "running") return summary.runningTasks;
    if (statusFilter === "pending") return summary.pendingTasks;
    if (statusFilter === "done") return [];
    return summary.inProgressTasks;
  }, [statusFilter, summary.inProgressTasks, summary.pendingTasks, summary.runningTasks]);

  const activeTaskSlice = useMemo(
    () => paginateTasks(activeTaskSource, inProgressLimit),
    [activeTaskSource, inProgressLimit],
  );

  const dismissiblePendingTaskIds = useMemo(
    () => summary.pendingTasks.filter(canDismissTaskAttention).map((task) => task.id),
    [summary.pendingTasks],
  );

  const handleToggleFilter = (next: Exclude<BotTaskStatusBarFilter, "all">) => {
    setStatusFilter((prev) => (prev === next ? "all" : next));
    setInProgressLimit(INITIAL_IN_PROGRESS_TASKS_LIMIT);
  };

  const renderTaskCard = (task: InboxTask) => {
    const sessionTarget = extractTaskSessionTarget(task);
    const isCurrentConversation =
      sessionTarget?.kind === "conversation" &&
      Boolean(currentConversationId) &&
      sessionTarget.conversationId === currentConversationId;
    const primaryProject = task.primaryProjectId
      ? projectsById.get(task.primaryProjectId)
      : undefined;
    const rawTargetCount = task.metadata?.targetCount;
    const scopeLabel =
      primaryProject?.name ??
      (typeof rawTargetCount === "number" && rawTargetCount > 1
        ? t(`${rawTargetCount} projects`, `${rawTargetCount} 个项目`)
        : task.scope);

    return (
      <div
        key={task.id}
        className="space-y-1.5 rounded-lg border border-border/70 bg-background/80 p-2.5 text-xs"
      >
        <div className="flex items-start justify-between gap-1.5">
          <span className="line-clamp-2 min-w-0 flex-1 font-medium leading-snug text-foreground">
            {task.title}
          </span>
          <TaskStatusBadge status={task.status} />
        </div>

        <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
          {primaryProject ? (
            <BotvisProjectIdentity
              project={primaryProject}
              maxTags={2}
              iconClassName="size-3 shrink-0"
              nameClassName="text-[10.5px] text-muted-foreground"
            />
          ) : (
            <span className="truncate">{scopeLabel}</span>
          )}
          <span className="shrink-0 tabular-nums">{formatRelativeTime(task.updatedAt)}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {sessionTarget && !isCurrentConversation ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={() => {
                if (task.status === "failed" && canDismissTaskAttention(task)) {
                  onDismissAttention?.([task.id]);
                }
                onOpenSession(sessionTarget);
              }}
            >
              <ExternalLinkIcon className="size-3" />
              {gt("Open Session")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              if (task.status === "failed" && canDismissTaskAttention(task)) {
                onDismissAttention?.([task.id]);
              }
              onOpenTaskDetail(task.id);
            }}
          >
            {gt("Details")}
          </Button>
          {onAbandonTask && canAbandonTask(task) ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={abandoningTaskId === task.id}
              onClick={() => onAbandonTask(task.id)}
            >
              <XCircleIcon className="size-3" />
              {gt("Abandon")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-botvis-bot-tasks-pane="">
      <div className="shrink-0 space-y-2.5 border-b border-border/70 p-2.5">
        {showHeader ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
              <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{gt("Bot Tasks")}</span>
            </div>
            {onOpenAllTasks ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenAllTasks}>
                {gt("All Tasks")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            aria-pressed={statusFilter === "running"}
            onClick={() => handleToggleFilter("running")}
            className={`cursor-pointer rounded-lg border px-2 py-1.5 text-left transition-colors ${
              statusFilter === "running"
                ? "border-primary bg-primary/12 ring-1 ring-primary/30"
                : summary.runningCount > 0
                  ? "border-primary/35 bg-primary/8 hover:border-primary/55"
                  : "border-border/70 bg-background/60 hover:border-border"
            }`}
          >
            <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
              {summary.runningCount > 0 ? (
                <Loader2Icon className="size-2.5 animate-spin text-primary" />
              ) : null}
              <span>{gt("Running")}</span>
            </div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.runningCount}
            </div>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === "pending"}
            onClick={() => handleToggleFilter("pending")}
            className={`cursor-pointer rounded-lg border px-2 py-1.5 text-left transition-colors ${
              statusFilter === "pending"
                ? "border-warning bg-warning/20 ring-1 ring-warning/40"
                : summary.needsConfirmCount > 0
                  ? "border-warning/40 bg-warning/10 hover:border-warning/60"
                  : "border-border/70 bg-background/60 hover:border-border"
            }`}
          >
            <div className="text-[10.5px] text-muted-foreground">{gt("Pending")}</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.needsConfirmCount}
            </div>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === "done"}
            onClick={() => handleToggleFilter("done")}
            className={`cursor-pointer rounded-lg border px-2 py-1.5 text-left transition-colors ${
              statusFilter === "done"
                ? "border-foreground/40 bg-muted/70 ring-1 ring-foreground/20"
                : "border-border/70 bg-background/60 hover:border-border"
            }`}
          >
            <div className="text-[10.5px] text-muted-foreground">{gt("Done")}</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.completedCount}
            </div>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {statusFilter !== "done" && activeTaskSource.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
              <span className="truncate">
                {statusFilter === "running"
                  ? activeTaskSlice.hiddenCount > 0
                    ? t(
                        `Running (${activeTaskSlice.visible.length} / ${activeTaskSource.length})`,
                        `运行中（显示 ${activeTaskSlice.visible.length} / ${activeTaskSource.length}）`,
                      )
                    : t(
                        `Running (${activeTaskSource.length})`,
                        `运行中（${activeTaskSource.length}）`,
                      )
                  : statusFilter === "pending"
                    ? activeTaskSlice.hiddenCount > 0
                      ? t(
                          `Pending (${activeTaskSlice.visible.length} / ${activeTaskSource.length})`,
                          `待确认（显示 ${activeTaskSlice.visible.length} / ${activeTaskSource.length}）`,
                        )
                      : t(
                          `Pending (${activeTaskSource.length})`,
                          `待确认（${activeTaskSource.length}）`,
                        )
                    : activeTaskSlice.hiddenCount > 0
                      ? t(
                          `In Progress & Pending (${activeTaskSlice.visible.length} / ${activeTaskSource.length})`,
                          `处理中与待确认（显示 ${activeTaskSlice.visible.length} / ${activeTaskSource.length}）`,
                        )
                      : t(
                          `In Progress & Pending (${activeTaskSource.length})`,
                          `处理中与待确认（${activeTaskSource.length}）`,
                        )}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                {onDismissAttention &&
                statusFilter !== "running" &&
                dismissiblePendingTaskIds.length > 0 ? (
                  <button
                    type="button"
                    disabled={dismissingAttention}
                    onClick={() => onDismissAttention(dismissiblePendingTaskIds)}
                    className="shrink-0 cursor-pointer text-[11px] font-medium text-warning-foreground hover:underline disabled:opacity-50"
                  >
                    {dismissingAttention
                      ? t("Clearing...", "清除中...")
                      : t("Clear alerts", "一键消除提醒")}
                  </button>
                ) : null}
                {onOpenAllTasks ? (
                  <button
                    type="button"
                    onClick={onOpenAllTasks}
                    className="shrink-0 cursor-pointer text-[11px] text-primary hover:underline"
                  >
                    {t("Manage all", "查看全部")}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">{activeTaskSlice.visible.map(renderTaskCard)}</div>

            {activeTaskSlice.hiddenCount > 0 ||
            (inProgressLimit > INITIAL_IN_PROGRESS_TASKS_LIMIT &&
              activeTaskSource.length > INITIAL_IN_PROGRESS_TASKS_LIMIT) ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {activeTaskSlice.hiddenCount > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setInProgressLimit((prev) => prev + IN_PROGRESS_TASKS_STEP)}
                  >
                    <ChevronDownIcon className="size-3" />
                    {t(
                      `Show ${Math.min(IN_PROGRESS_TASKS_STEP, activeTaskSlice.hiddenCount)} more (${activeTaskSlice.hiddenCount} left)`,
                      `展开更多 (+${Math.min(IN_PROGRESS_TASKS_STEP, activeTaskSlice.hiddenCount)}，剩余 ${activeTaskSlice.hiddenCount})`,
                    )}
                  </Button>
                ) : null}
                {inProgressLimit > INITIAL_IN_PROGRESS_TASKS_LIMIT &&
                activeTaskSource.length > INITIAL_IN_PROGRESS_TASKS_LIMIT ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setInProgressLimit(INITIAL_IN_PROGRESS_TASKS_LIMIT)}
                  >
                    <ChevronUpIcon className="size-3" />
                    {t("Collapse", "收起")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {(statusFilter === "all" || statusFilter === "done") &&
        summary.recentFinishedTasks.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
              <span>
                {t(
                  `Recent Finished (${summary.recentFinishedTasks.length})`,
                  `最近已完成（${summary.recentFinishedTasks.length}）`,
                )}
              </span>
              {summary.hiddenFinishedCount > 0 && onOpenAllTasks ? (
                <button
                  type="button"
                  onClick={onOpenAllTasks}
                  className="cursor-pointer text-[11px] text-primary hover:underline"
                >
                  {t(
                    `All (+${summary.hiddenFinishedCount})`,
                    `全部 (+${summary.hiddenFinishedCount})`,
                  )}
                </button>
              ) : null}
            </div>
            <div className="space-y-1.5">{summary.recentFinishedTasks.map(renderTaskCard)}</div>
          </div>
        ) : null}

        {(statusFilter === "all" &&
          summary.inProgressTasks.length === 0 &&
          summary.recentFinishedTasks.length === 0) ||
        (statusFilter === "running" && summary.runningTasks.length === 0) ||
        (statusFilter === "pending" && summary.pendingTasks.length === 0) ||
        (statusFilter === "done" && summary.recentFinishedTasks.length === 0) ? (
          <div className="rounded-lg border border-dashed border-border/80 px-3 py-5 text-center text-xs leading-relaxed text-muted-foreground">
            {statusFilter !== "all"
              ? t("No tasks match this filter.", "当前筛选条件下暂无任务。")
              : pendingProposalCount > 0
                ? t(
                    "Waiting for your project confirmation in the chat.",
                    "有待确认的项目操作，确认后会在此实时显示进度。",
                  )
                : t(
                    "No linked project tasks yet. Tasks dispatched by this Bot will appear here in real time.",
                    "暂无关联项目任务。由该 Bot 派发的项目会话任务会在此实时更新。",
                  )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface BotSchedulesPanelContentProps {
  readonly botSchedules?: ReadonlyArray<Schedule> | undefined;
  readonly hostScheduledTasks?: ReadonlyArray<HostScheduledTaskLike> | undefined;
  readonly scheduleOccurrencesById?:
    | ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>
    | undefined;
  readonly onOpenScheduleDetail?: ((scheduleId: string) => void) | undefined;
  readonly onEditSchedule?: ((scheduleId: string) => void) | undefined;
  readonly onOpenHostScheduleDetail?: ((taskId: string) => void) | undefined;
  readonly onEditHostSchedule?: ((taskId: string) => void) | undefined;
  readonly onOpenAllSchedules?: (() => void) | undefined;
  readonly onOpenBotSchedules?: (() => void) | undefined;
  readonly showHeader?: boolean | undefined;
}

export function BotSchedulesPanelContent({
  botSchedules = EMPTY_SCHEDULES,
  hostScheduledTasks = EMPTY_HOST_TASKS,
  scheduleOccurrencesById = EMPTY_OCCURRENCES_MAP,
  onOpenScheduleDetail,
  onEditSchedule,
  onOpenHostScheduleDetail,
  onEditHostSchedule,
  onOpenAllSchedules,
  onOpenBotSchedules,
  showHeader = false,
}: BotSchedulesPanelContentProps) {
  const gt = useGT();
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const api = useBotvisApi();
  const executorCtx = useScheduleExecutorContext();
  const { conversations } = useBotvisStore();

  const handleOpenOccurrence = async (schedule: Schedule, occ: ScheduleOccurrence) => {
    if (occ.status === "failed") {
      dismissScheduleAlertKeys([getBotvisScheduleAlertKey(schedule.id, occ.id)]);
    }
    closeBotvisTaskDrawer();
    closeBotvisScheduleDrawer();
    const rootTaskId = occ.rootTaskId?.trim();
    if (rootTaskId) {
      const childConvId = buildScheduleChildConversationId(rootTaskId);
      const hasChildConv = conversations.some((c) => c.id === childConvId);
      if (hasChildConv && schedule.botId) {
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        setBotvisDraftConversation(schedule.botId, false);
        selectBotvisBot(schedule.botId);
        selectBotvisConversation(schedule.botId, childConvId);
        return;
      }
    }
    try {
      const ensured = await api.ensureScheduleOccurrenceSession(occ.id);
      upsertBotvisConversation(ensured.conversation);
      bumpBotvisEventVersion();
      setBotvisSettingsOpen(false);
      setBotvisWorkspaceMode("bot");
      setBotvisDraftConversation(ensured.botId, false);
      selectBotvisBot(ensured.botId);
      selectBotvisConversation(ensured.botId, ensured.conversation.id);
      return;
    } catch {
      onOpenScheduleDetail?.(schedule.id);
    }
  };

  const scheduleItems = useMemo(
    () => summarizeBotSchedulesForStatusBar(botSchedules, scheduleOccurrencesById),
    [botSchedules, scheduleOccurrencesById],
  );

  const sortedHostTasks = useMemo(
    () => sortHostScheduledTasks(hostScheduledTasks),
    [hostScheduledTasks],
  );

  const totalScheduleCount = scheduleItems.length + sortedHostTasks.length;
  const dismissedScheduleAlertKeys = useDismissedScheduleAlertKeys();
  const unreadAlertKeys = useMemo(
    () => getUnreadBotScheduleAlertKeys(scheduleItems, sortedHostTasks, dismissedScheduleAlertKeys),
    [dismissedScheduleAlertKeys, scheduleItems, sortedHostTasks],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-botvis-bot-schedules="">
      {showHeader ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
            <CalendarClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{gt("Scheduled Tasks")}</span>
          </div>
          {onOpenAllSchedules ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={gt("View all scheduled tasks across all Bots")}
              onClick={onOpenAllSchedules}
            >
              {gt("All Schedules")}
              <ArrowUpRightIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 text-foreground/90">
            <CalendarClockIcon className="size-3.5 text-muted-foreground" />
            <span>
              {totalScheduleCount > 0
                ? t(
                    `Scheduled Tasks (${totalScheduleCount})`,
                    `关联定时任务（${totalScheduleCount}）`,
                  )
                : t("Scheduled Tasks", "关联定时任务")}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {unreadAlertKeys.length > 0 ? (
              <button
                type="button"
                data-botvis-clear-schedule-alerts=""
                onClick={() => dismissScheduleAlertKeys(unreadAlertKeys)}
                className="shrink-0 cursor-pointer text-[11px] font-medium text-destructive-foreground hover:underline"
              >
                {t("Clear unread", "清空未读")}
              </button>
            ) : null}
            {onOpenBotSchedules ? (
              <button
                type="button"
                aria-label={gt("View all scheduled tasks managed by this Bot")}
                onClick={onOpenBotSchedules}
                className="shrink-0 cursor-pointer text-[11px] text-primary hover:underline"
              >
                {gt("Bot's All")}
              </button>
            ) : null}
          </div>
        </div>

        {totalScheduleCount === 0 ? (
          <div className="rounded-lg border border-dashed border-border/80 px-3 py-5 text-center text-xs leading-relaxed text-muted-foreground">
            {t("No scheduled tasks linked to this Bot.", "该 Bot 暂无关联定时任务。")}
          </div>
        ) : (
          <div className="space-y-2">
            {scheduleItems.map(({ schedule, recentOccurrences, totalOccurrenceCount }) => (
              <div
                key={`botvis:${schedule.id}`}
                className="space-y-2 rounded-lg border border-border/70 bg-background/80 p-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${
                        schedule.enabled
                          ? "bg-emerald-600 dark:bg-emerald-500"
                          : "bg-muted-foreground/45"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium text-foreground">{schedule.name}</span>
                  </div>
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">
                    {schedule.enabled ? t("On", "已启用") : t("Paused", "已暂停")}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                  <span className="truncate">{schedule.cron}</span>
                  {schedule.enabled && schedule.nextRunAt ? (
                    <span className="shrink-0 tabular-nums">
                      {t("Next", "下次")} {formatRelativeTime(schedule.nextRunAt)}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <ScheduleExecutorBadge
                    selection={executorSpecToSelection(schedule.executorOverride)}
                    entries={executorCtx.entries}
                    systemDefaultSelection={executorCtx.systemDefaultSelection}
                    fallbackEntry={executorCtx.fallbackEntry}
                    fallbackModel={executorCtx.fallbackModel}
                    compact
                  />
                </div>

                <div className="space-y-1 border-t border-border/60 pt-1.5">
                  <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                    <span>{t("Recent runs", "最近执行")}</span>
                    {totalOccurrenceCount > 0 ? (
                      <span className="font-mono tabular-nums">{totalOccurrenceCount}</span>
                    ) : null}
                  </div>
                  {recentOccurrences.length === 0 ? (
                    <div className="text-[10.5px] text-muted-foreground/80">
                      {t("No runs yet", "暂无执行记录")}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {recentOccurrences.map((occ) => (
                        <button
                          key={occ.id}
                          type="button"
                          onClick={() => void handleOpenOccurrence(schedule, occ)}
                          className="w-full cursor-pointer space-y-0.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-muted/60"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <OccurrenceStatusBadge status={occ.status} />
                            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                              {formatShortTimestamp(occ.scheduledAt)}
                            </span>
                          </div>
                          {occ.error ? (
                            <div className="truncate text-[10.5px] text-destructive-foreground">
                              {occ.error}
                            </div>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const latest = recentOccurrences[0];
                      if (latest?.status === "failed") {
                        dismissScheduleAlertKeys([
                          getBotvisScheduleAlertKey(schedule.id, latest.id),
                        ]);
                      }
                      onOpenScheduleDetail?.(schedule.id);
                    }}
                  >
                    {t("View", "查看")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      onEditSchedule
                        ? onEditSchedule(schedule.id)
                        : onOpenScheduleDetail?.(schedule.id)
                    }
                  >
                    <PencilIcon className="size-3" />
                    {t("Edit", "编辑")}
                  </Button>
                </div>
              </div>
            ))}

            {sortedHostTasks.map((task) => (
              <div
                key={`host:${task.id}`}
                className="space-y-2 rounded-lg border border-border/70 bg-background/80 p-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${
                        task.enabled
                          ? "bg-emerald-600 dark:bg-emerald-500"
                          : "bg-muted-foreground/45"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium text-foreground">{task.title}</span>
                  </div>
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">
                    {task.enabled ? t("On", "已启用") : t("Paused", "已暂停")}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-muted-foreground">
                  <span className="truncate">
                    {formatHostScheduleSummary(task.schedule, locale)}
                  </span>
                  {task.enabled && task.nextRunAt ? (
                    <span className="shrink-0 tabular-nums">
                      {t("Next", "下次")} {formatRelativeTime(task.nextRunAt)}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <ScheduleExecutorBadge
                    selection={hostModelSelectionToSelection(task.modelSelection)}
                    entries={executorCtx.entries}
                    systemDefaultSelection={executorCtx.systemDefaultSelection}
                    fallbackEntry={executorCtx.fallbackEntry}
                    fallbackModel={executorCtx.fallbackModel}
                    compact
                  />
                </div>

                <div className="space-y-1 border-t border-border/60 pt-1.5">
                  <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                    <span>{t("Recent runs", "最近执行")}</span>
                    {task.runCount > 0 ? (
                      <span className="font-mono tabular-nums">{task.runCount}</span>
                    ) : null}
                  </div>
                  {task.lastRunStatus === "never" && !task.lastRunAt ? (
                    <div className="text-[10.5px] text-muted-foreground/80">
                      {t("No runs yet", "暂无执行记录")}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <OccurrenceStatusBadge
                          status={mapHostRunStatusToBadge(task.lastRunStatus)}
                        />
                        {task.lastRunAt ? (
                          <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                            {formatShortTimestamp(task.lastRunAt)}
                          </span>
                        ) : null}
                      </div>
                      {task.lastRunError ? (
                        <div className="truncate text-[10.5px] text-destructive-foreground">
                          {task.lastRunError}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      if (task.lastRunStatus === "failed") {
                        dismissScheduleAlertKeys([getHostScheduleAlertKey(task)]);
                      }
                      onOpenHostScheduleDetail?.(task.id);
                    }}
                  >
                    {t("View", "查看")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      onEditHostSchedule
                        ? onEditHostSchedule(task.id)
                        : onOpenHostScheduleDetail?.(task.id)
                    }
                  >
                    <PencilIcon className="size-3" />
                    {t("Edit", "编辑")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const RAIL_BUTTON_BASE_CLASS =
  "relative flex size-7 cursor-pointer items-center justify-center rounded-md border transition-all duration-150 active:scale-95";
const RAIL_BUTTON_ACTIVE_CLASS =
  "border-primary/50 bg-primary/10 text-primary shadow-2xs hover:bg-primary/15";
const RAIL_BUTTON_IDLE_CLASS =
  "border-border/70 bg-background/80 text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground";
const RAIL_BUTTON_WARNING_CLASS =
  "border-warning/50 bg-background/80 text-warning-foreground hover:border-warning/70 hover:bg-accent hover:text-foreground";
const RAIL_BUTTON_DESTRUCTIVE_CLASS =
  "border-destructive/50 bg-background/80 text-destructive hover:border-destructive/70 hover:bg-accent hover:text-foreground";

interface BotTaskStatusBarProps {
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly botTasks: ReadonlyArray<InboxTask>;
  readonly botSchedules?: ReadonlyArray<Schedule> | undefined;
  readonly hostScheduledTasks?: ReadonlyArray<HostScheduledTaskLike> | undefined;
  readonly scheduleOccurrencesById?:
    | ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>
    | undefined;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly pendingApprovalCount?: number | undefined;
  readonly layout?: "sidebar" | "composer" | undefined;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly currentConversationId?: string | null | undefined;
  readonly onOpenSession: (target: TaskSessionTarget) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onOpenScheduleDetail?: ((scheduleId: string) => void) | undefined;
  readonly onEditSchedule?: ((scheduleId: string) => void) | undefined;
  readonly onOpenHostScheduleDetail?: ((taskId: string) => void) | undefined;
  readonly onEditHostSchedule?: ((taskId: string) => void) | undefined;
  readonly onOpenAllSchedules?: (() => void) | undefined;
  readonly onOpenBotSchedules?: (() => void) | undefined;
  readonly onAbandonTask?: (taskId: string) => void;
  readonly abandoningTaskId?: string | null | undefined;
  readonly onDismissAttention?: ((taskIds: ReadonlyArray<string>) => void) | undefined;
  readonly dismissingAttention?: boolean | undefined;
  readonly onOpenAllTasks?: () => void;
  readonly botId?: string | undefined;
  readonly quickCommands?: ReadonlyArray<QuickCommand> | undefined;
  readonly activeQuickCommandRuns?: ReadonlyArray<QuickCommandRun> | undefined;
  readonly pendingQuickCommandProposals?: ReadonlyArray<QuickCommandProposal> | undefined;
  readonly managedProjects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly allProjects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly onOpenQuickCommandLogs?:
    | ((commandId: string, runId?: string | null) => void)
    | undefined;
  readonly onQuickCommandsChanged?: (() => void | Promise<void>) | undefined;
  readonly sessionBackgroundTasks?: ReadonlyArray<SessionBackgroundTaskItem> | undefined;
  readonly busyBackgroundTaskId?: string | null | undefined;
  readonly onStopSessionBackgroundTask?:
    | ((task: SessionBackgroundTaskItem) => void | Promise<void>)
    | undefined;
  readonly onRestartSessionBackgroundTask?:
    | ((task: SessionBackgroundTaskItem) => void | Promise<void>)
    | undefined;
  readonly onOpenSessionBackgroundLogs?: ((task: SessionBackgroundTaskItem) => void) | undefined;
}

export function BotTaskStatusBar({
  environmentId,
  threadId,
  botTasks,
  botSchedules = EMPTY_SCHEDULES,
  hostScheduledTasks = EMPTY_HOST_TASKS,
  scheduleOccurrencesById = EMPTY_OCCURRENCES_MAP,
  projectsById,
  pendingProposalCount,
  pendingApprovalCount = 0,
  layout = "sidebar",
  onOpenChangedFiles,
  currentConversationId,
  onOpenSession,
  onOpenTaskDetail,
  onOpenScheduleDetail,
  onEditSchedule,
  onOpenHostScheduleDetail,
  onEditHostSchedule,
  onOpenAllSchedules,
  onOpenBotSchedules,
  onAbandonTask,
  abandoningTaskId,
  onDismissAttention,
  dismissingAttention = false,
  onOpenAllTasks,
  botId,
  quickCommands = EMPTY_QUICK_COMMANDS,
  activeQuickCommandRuns = EMPTY_QUICK_COMMAND_RUNS,
  pendingQuickCommandProposals = EMPTY_QUICK_COMMAND_PROPOSALS,
  managedProjects = EMPTY_PROJECTS,
  allProjects = EMPTY_PROJECTS,
  onOpenQuickCommandLogs,
  onQuickCommandsChanged,
  sessionBackgroundTasks = EMPTY_SESSION_BG_TASKS,
  busyBackgroundTaskId = null,
  onStopSessionBackgroundTask,
  onRestartSessionBackgroundTask,
  onOpenSessionBackgroundLogs,
}: BotTaskStatusBarProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(layout === "composer");
  const [activeTab, setActiveTab] = useState<BotTaskStatusBarTab>("tasks");
  const [quickCommandCreateOpen, setQuickCommandCreateOpen] = useState(false);

  const threadRef = useMemo(
    () => (environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null),
    [environmentId, threadId],
  );
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const isRightPanelOpen = rightPanelState.isOpen;
  const activeRightPanelSurface = isRightPanelOpen
    ? (rightPanelState.surfaces.find((surface) => surface.id === rightPanelState.activeSurfaceId) ??
      null)
    : null;

  const effectiveTab: BotTaskStatusBarTab =
    activeTab === "commands" && !botId ? "tasks" : activeTab;

  const qcSummary = useMemo(
    () =>
      summarizeBotQuickCommandsStatus(
        quickCommands,
        activeQuickCommandRuns,
        pendingQuickCommandProposals,
        sessionBackgroundTasks.length,
      ),
    [
      activeQuickCommandRuns,
      pendingQuickCommandProposals,
      quickCommands,
      sessionBackgroundTasks.length,
    ],
  );

  const summary = useMemo(
    () => partitionBotTasksForStatusBar(botTasks, pendingProposalCount),
    [botTasks, pendingProposalCount],
  );

  const scheduleItems = useMemo(
    () => summarizeBotSchedulesForStatusBar(botSchedules, scheduleOccurrencesById),
    [botSchedules, scheduleOccurrencesById],
  );

  const sortedHostTasks = useMemo(
    () => sortHostScheduledTasks(hostScheduledTasks),
    [hostScheduledTasks],
  );

  const totalScheduleCount = scheduleItems.length + sortedHostTasks.length;
  const dismissedScheduleAlertKeys = useDismissedScheduleAlertKeys();
  const scheduleHasAlert = useMemo(
    () => hasBotScheduleAlert(scheduleItems, sortedHostTasks, dismissedScheduleAlertKeys),
    [dismissedScheduleAlertKeys, scheduleItems, sortedHostTasks],
  );

  const expandToTab = (tab: BotTaskStatusBarTab) => {
    setActiveTab(tab);
    setCollapsed(false);
  };

  const activeRailBotTab: BotTaskStatusBarTab | null = isActivityRailTargetActive(
    "tasks",
    isRightPanelOpen,
    activeRightPanelSurface,
  )
    ? "tasks"
    : isActivityRailTargetActive("schedules", isRightPanelOpen, activeRightPanelSurface)
      ? "schedules"
      : isActivityRailTargetActive("commands", isRightPanelOpen, activeRightPanelSurface)
        ? "commands"
        : null;

  const collapsedRailItems = buildCollapsedRailTabItems({
    activeTab: layout === "sidebar" ? activeRailBotTab : effectiveTab,
    hasBot: Boolean(botId),
    taskSummary: summary,
    totalTasksCount: botTasks.length,
    totalScheduleCount,
    hasScheduleAlert: scheduleHasAlert,
    quickCommandSummary: qcSummary,
  });

  const handleRailAction = (target: BotActivityRailTarget) => {
    if (!threadRef) return;
    const action = resolveActivityRailAction(target, isRightPanelOpen, activeRightPanelSurface);
    const store = useRightPanelStore.getState();
    switch (action.kind) {
      case "close":
        store.close(threadRef);
        return;
      case "toggleVisibility":
        store.toggleVisibility(threadRef);
        return;
      case "openFiles":
        store.open(threadRef, "files");
        return;
      case "openBrowser": {
        const activeTabId = readThreadPreviewState(threadRef).activeTabId;
        if (activeTabId) {
          store.openBrowser(threadRef, activeTabId);
          return;
        }
        void addBrowserSurface({
          threadRef,
          openPreview,
        }).then((result) => {
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          if (isBrowserSettingsReadError(error)) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt("Unable to open browser"),
                description: error.message,
              }),
            );
          }
        });
        return;
      }
      case "openFeature":
        store.openFeature(threadRef, action.featureSurfaceId);
        return;
    }
  };

  // In sidebar mode (Bot view), always render the 44px Right Activity Rail directly controlling
  // ChatView's unified right panel (never a second competing 320px drawer).
  if (layout === "sidebar") {
    const filesActive = isActivityRailTargetActive(
      "files",
      isRightPanelOpen,
      activeRightPanelSurface,
    );
    const browserActive = isActivityRailTargetActive(
      "browser",
      isRightPanelOpen,
      activeRightPanelSurface,
    );
    const toggleLabel = isRightPanelOpen ? gt("Collapse right panel") : gt("Expand right panel");
    const filesLabel = gt("Files ({shortcut})", { shortcut: "F" });
    const browserLabel = gt("Browser ({shortcut})", { shortcut: "B" });

    return (
      <aside
        className="flex w-11 shrink-0 flex-col items-center gap-2 border-l border-border/70 bg-card/30 py-3"
        data-botvis-task-status-bar=""
        data-botvis-activity-rail=""
        data-layout="sidebar"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => handleRailAction("toggle")}
                aria-label={toggleLabel}
                aria-pressed={isRightPanelOpen}
                data-botvis-rail-item="toggle"
                className={`${RAIL_BUTTON_BASE_CLASS} border-transparent bg-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground`}
              />
            }
          >
            {isRightPanelOpen ? (
              <PanelRightCloseIcon className="size-3.5" />
            ) : (
              <PanelRightOpenIcon className="size-3.5" />
            )}
          </TooltipTrigger>
          <TooltipPopup side="left">{toggleLabel}</TooltipPopup>
        </Tooltip>

        <div className="h-px w-5 bg-border/70" aria-hidden="true" />

        {/* Workspace group: Files + Built-in Browser */}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => handleRailAction("files")}
                aria-label={filesLabel}
                aria-pressed={filesActive}
                data-botvis-rail-item="files"
                className={`${RAIL_BUTTON_BASE_CLASS} ${
                  filesActive ? RAIL_BUTTON_ACTIVE_CLASS : RAIL_BUTTON_IDLE_CLASS
                }`}
              />
            }
          >
            <FolderOpenIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="left">{filesLabel}</TooltipPopup>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => handleRailAction("browser")}
                aria-label={browserLabel}
                aria-pressed={browserActive}
                data-botvis-rail-item="browser"
                className={`${RAIL_BUTTON_BASE_CLASS} ${
                  browserActive ? RAIL_BUTTON_ACTIVE_CLASS : RAIL_BUTTON_IDLE_CLASS
                }`}
              />
            }
          >
            <GlobeIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="left">{browserLabel}</TooltipPopup>
        </Tooltip>

        <div className="h-px w-5 bg-border/70" aria-hidden="true" />

        {/* Bot operations group: Tasks + Schedules + Quick Commands */}
        {collapsedRailItems.map((item) => {
          const isRunningTasks = item.tab === "tasks" && summary.runningCount > 0;
          const Icon =
            item.tab === "tasks"
              ? isRunningTasks
                ? Loader2Icon
                : ListTodoIcon
              : item.tab === "schedules"
                ? CalendarClockIcon
                : TerminalIcon;
          const label =
            item.tab === "tasks"
              ? gt("Bot Tasks ({shortcut})", { shortcut: "J" })
              : item.tab === "schedules"
                ? gt("Schedules ({shortcut})", { shortcut: "C" })
                : qcSummary.sessionBackgroundCount > 0
                  ? gt("Quick Commands ({shortcut}) · {count} background tasks", {
                      shortcut: "Q",
                      count: qcSummary.sessionBackgroundCount,
                    })
                  : gt("Quick Commands ({shortcut})", { shortcut: "Q" });
          const badgeClass =
            item.badgeTone === "destructive"
              ? "bg-destructive text-white"
              : item.badgeTone === "running"
                ? "bg-sky-600 text-white dark:bg-sky-500"
                : item.badgeTone === "warning"
                  ? "bg-amber-600 text-white dark:bg-amber-500"
                  : "border border-border/70 bg-muted text-muted-foreground";
          const badgePositionClass =
            item.badgePosition === "bottom-right" ? "-bottom-1 -right-1" : "-top-1 -right-1";
          const buttonStateClass = item.active
            ? RAIL_BUTTON_ACTIVE_CLASS
            : item.badgeTone === "destructive" && item.badgeCount
              ? RAIL_BUTTON_DESTRUCTIVE_CLASS
              : item.badgeTone === "warning" && item.badgeCount
                ? RAIL_BUTTON_WARNING_CLASS
                : RAIL_BUTTON_IDLE_CLASS;

          return (
            <Tooltip key={item.tab}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => handleRailAction(item.tab)}
                    aria-label={label}
                    aria-pressed={item.active}
                    data-botvis-rail-item={item.tab}
                    data-botvis-rail-tab={item.tab}
                    {...(item.tab === "commands" ? { "data-botvis-rail-quick-commands": "" } : {})}
                    className={`${RAIL_BUTTON_BASE_CLASS} ${buttonStateClass}`}
                  />
                }
              >
                <Icon className={`size-3.5 ${isRunningTasks ? "animate-spin" : ""}`} />
                {item.badgeCount !== null ? (
                  <span
                    data-botvis-rail-badge-tone={item.badgeTone}
                    data-botvis-rail-badge-position={item.badgePosition}
                    className={`absolute ${badgePositionClass} flex min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-3.5 tabular-nums ${badgeClass}`}
                  >
                    {item.badgeCount}
                  </span>
                ) : null}
              </TooltipTrigger>
              <TooltipPopup side="left">{label}</TooltipPopup>
            </Tooltip>
          );
        })}
      </aside>
    );
  }

  // Composer layout (Project View inline bar)
  if (collapsed) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border/70 bg-card/70 px-2.5 py-1.5 text-xs"
        data-botvis-task-status-bar=""
        data-layout="composer"
        data-collapsed="true"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {collapsedRailItems.map((item) => {
            const Icon =
              item.tab === "tasks"
                ? summary.runningCount > 0
                  ? Loader2Icon
                  : ListTodoIcon
                : item.tab === "schedules"
                  ? CalendarClockIcon
                  : TerminalIcon;
            const label =
              item.tab === "tasks"
                ? gt("Tasks")
                : item.tab === "schedules"
                  ? gt("Schedules")
                  : gt("Quick Commands");
            return (
              <button
                key={item.tab}
                type="button"
                data-botvis-rail-tab={item.tab}
                {...(item.tab === "commands" ? { "data-botvis-rail-quick-commands": "" } : {})}
                onClick={() => expandToTab(item.tab)}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
              >
                <Icon
                  className={`size-3 shrink-0 ${
                    item.tab === "tasks" && summary.runningCount > 0
                      ? "animate-spin text-primary"
                      : "text-muted-foreground"
                  }`}
                />
                <span>{label}</span>
                {item.badgeCount !== null ? (
                  <span
                    className={`rounded px-1 font-mono text-[10px] tabular-nums ${
                      item.badgeTone === "destructive"
                        ? "bg-destructive/15 text-destructive-foreground"
                        : item.badgeTone === "running"
                          ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                          : item.badgeTone === "warning"
                            ? "bg-amber-500/20 text-amber-800 dark:text-amber-300"
                            : "bg-muted text-muted-foreground"
                    }`}
                  >
                    <AnimatedNumber value={item.badgeCount} />
                  </span>
                ) : null}
              </button>
            );
          })}

          {pendingApprovalCount > 0 ? (
            <button
              type="button"
              onClick={() => expandToTab("tasks")}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 text-[11px] font-medium text-warning-foreground hover:bg-warning/15"
            >
              <ShieldAlertIcon className="size-3 shrink-0" />
              <span>{gt("{count} approvals", { count: pendingApprovalCount })}</span>
            </button>
          ) : null}
        </div>

        {onOpenChangedFiles ? (
          <button
            type="button"
            onClick={onOpenChangedFiles}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
          >
            <FileDiffIcon className="size-3 shrink-0 text-muted-foreground" />
            <span>{gt("Changed files")}</span>
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="flex max-h-80 flex-col overflow-hidden rounded-xl border border-border/70 bg-card/90 shadow-xs"
      data-botvis-task-status-bar=""
      data-layout="composer"
      data-active-tab={effectiveTab}
    >
      <div className="shrink-0 space-y-2.5 border-b border-border/70 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
            {effectiveTab === "schedules" ? (
              <CalendarClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : effectiveTab === "commands" ? (
              <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : botTasks.length > 0 ? (
              <RadialProgressRing
                size={16}
                strokeWidth={2}
                progress={
                  botTasks.filter((task) => task.status === "done").length / botTasks.length
                }
                className={
                  botTasks.every((task) => task.status === "done")
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-primary"
                }
              />
            ) : (
              <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">
              {effectiveTab === "schedules"
                ? gt("Scheduled Tasks")
                : effectiveTab === "commands"
                  ? gt("Quick Commands")
                  : gt("Bot Tasks")}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {effectiveTab === "tasks" && onOpenAllTasks ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenAllTasks}>
                {gt("All Tasks")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
            {effectiveTab === "schedules" && onOpenAllSchedules ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label={gt("View all scheduled tasks across all Bots")}
                onClick={onOpenAllSchedules}
              >
                {gt("All Schedules")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
            {effectiveTab === "commands" && botId ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Add quick command")}
                data-botvis-quick-commands-add=""
                onClick={() => setQuickCommandCreateOpen(true)}
              >
                <PlusIcon className="size-3.5" />
              </Button>
            ) : null}
            {onOpenChangedFiles ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenChangedFiles}>
                <FileDiffIcon className="size-3" />
                {gt("Changed files")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Collapse bar")}
              onClick={() => setCollapsed(true)}
            >
              <ChevronDownIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label={gt("Bot right panel tabs")}
          className={`relative isolate grid gap-1 rounded-lg border border-border/70 bg-muted/40 p-0.5 ${
            botId ? "grid-cols-3" : "grid-cols-2"
          }`}
        >
          <SlidingTabIndicator variant="default" />
          <button
            type="button"
            role="tab"
            data-botvis-status-tab="tasks"
            aria-selected={effectiveTab === "tasks"}
            onClick={() => setActiveTab("tasks")}
            className={`relative z-1 flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
              effectiveTab === "tasks"
                ? "bg-background text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ListTodoIcon className="size-3 shrink-0" />
            <span className="truncate">{gt("Tasks")}</span>
            <span className="shrink-0 rounded bg-muted px-1 font-mono text-[10px] tabular-nums text-muted-foreground">
              <AnimatedNumber
                value={
                  summary.inProgressTasks.length > 0
                    ? summary.inProgressTasks.length
                    : botTasks.length
                }
              />
            </span>
          </button>

          <button
            type="button"
            role="tab"
            data-botvis-status-tab="schedules"
            aria-selected={effectiveTab === "schedules"}
            onClick={() => setActiveTab("schedules")}
            className={`relative z-1 flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
              effectiveTab === "schedules"
                ? "bg-background text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <CalendarClockIcon className="size-3 shrink-0" />
            <span className="truncate">{gt("Schedules")}</span>
            <span
              className={`shrink-0 rounded px-1 font-mono text-[10px] tabular-nums ${
                scheduleHasAlert && totalScheduleCount > 0
                  ? "bg-destructive/15 text-destructive-foreground"
                  : totalScheduleCount > 0
                    ? "bg-primary/12 text-primary"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              <AnimatedNumber value={totalScheduleCount} />
            </span>
          </button>

          {botId ? (
            <button
              type="button"
              role="tab"
              data-botvis-status-tab="commands"
              aria-selected={effectiveTab === "commands"}
              onClick={() => setActiveTab("commands")}
              className={`relative z-1 flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                effectiveTab === "commands"
                  ? "bg-background text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <TerminalIcon className="size-3 shrink-0" />
              <span className="truncate">{gt("Commands")}</span>
              <span
                data-botvis-commands-badge={
                  qcSummary.badgeCount > 0 ? qcSummary.badgeCount : qcSummary.totalCount
                }
                className={`shrink-0 rounded px-1 font-mono text-[10px] tabular-nums ${
                  qcSummary.runningCount > 0
                    ? "bg-primary/12 text-primary"
                    : qcSummary.pendingProposalCount > 0
                      ? "bg-warning/20 text-warning-foreground"
                      : "bg-muted text-muted-foreground"
                }`}
              >
                <AnimatedNumber
                  value={qcSummary.badgeCount > 0 ? qcSummary.badgeCount : qcSummary.totalCount}
                />
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {effectiveTab === "commands" && botId ? (
        <BotQuickCommandsPane
          botId={botId}
          commands={quickCommands}
          activeRuns={activeQuickCommandRuns}
          pendingProposals={pendingQuickCommandProposals}
          managedProjects={managedProjects}
          allProjects={allProjects}
          projectsById={projectsById}
          hideHeader
          createDialogOpen={quickCommandCreateOpen}
          onCreateDialogOpenChange={setQuickCommandCreateOpen}
          onOpenLogs={(commandId, runId) => onOpenQuickCommandLogs?.(commandId, runId)}
          onCommandsChanged={() => onQuickCommandsChanged?.()}
          sessionBackgroundTasks={sessionBackgroundTasks}
          busyBackgroundTaskId={busyBackgroundTaskId}
          onStopSessionBackgroundTask={onStopSessionBackgroundTask}
          onRestartSessionBackgroundTask={onRestartSessionBackgroundTask}
          onOpenSessionBackgroundLogs={onOpenSessionBackgroundLogs}
        />
      ) : effectiveTab === "tasks" ? (
        <BotTasksPanelContent
          botTasks={botTasks}
          projectsById={projectsById}
          pendingProposalCount={pendingProposalCount}
          currentConversationId={currentConversationId}
          onOpenSession={onOpenSession}
          onOpenTaskDetail={onOpenTaskDetail}
          onAbandonTask={onAbandonTask}
          abandoningTaskId={abandoningTaskId}
          onDismissAttention={onDismissAttention}
          dismissingAttention={dismissingAttention}
          onOpenAllTasks={onOpenAllTasks}
        />
      ) : (
        <BotSchedulesPanelContent
          botSchedules={botSchedules}
          hostScheduledTasks={hostScheduledTasks}
          scheduleOccurrencesById={scheduleOccurrencesById}
          onOpenScheduleDetail={onOpenScheduleDetail}
          onEditSchedule={onEditSchedule}
          onOpenHostScheduleDetail={onOpenHostScheduleDetail}
          onEditHostSchedule={onEditHostSchedule}
          onOpenAllSchedules={onOpenAllSchedules}
          onOpenBotSchedules={onOpenBotSchedules}
        />
      )}
    </div>
  );
}
