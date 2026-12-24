import { useMemo, useState, useSyncExternalStore } from "react";
import { useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleDotDashedIcon,
  CircleAlertIcon,
  ClockIcon,
  HistoryIcon,
  MessageSquareIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FolderOpenIcon,
  GlobeIcon,
  ListTodoIcon,
  Loader2Icon,
  NetworkIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  ServerIcon,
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
import { swarmBatches, swarmLabels } from "~/components/chat/fleet";
import { addBrowserSurface } from "~/components/preview/addBrowserSurface";
import { Button } from "~/components/ui/button";
import { AnimatedNumber, RadialProgressRing, SlidingTabIndicator } from "~/components/ui/motion";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { readThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadProjection } from "~/state/entities";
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
import { isPendingInboxProposal } from "../contracts.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { buildScheduleChildConversationId } from "./BotvisTasksSidebarSection.logic.ts";
import {
  formatHostScheduleSummary,
  sortHostScheduledTasks,
  type HostScheduledTaskLike,
  type HostScheduledTaskRunStatus,
} from "../scheduledTasksAdapter.ts";
import {
  formatLocalizedRelativeTime,
  formatRelativeTime,
  formatShortTimestamp,
} from "../sorting.ts";
import { canAbandonTask, canDismissTaskAttention } from "../taskActions.ts";
import { BotQuickCommandsPane } from "./BotQuickCommandsPane.tsx";
import { BotvisProjectIdentity } from "./BotvisProjectIdentity.tsx";
import type { PendingThreadProjectAction } from "./BotvisThreadIntegration.logic.ts";
import { ScheduleExecutorBadge, useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import {
  executorSpecToSelection,
  hostModelSelectionToSelection,
} from "./scheduleExecutor.logic.ts";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";
import { OccurrenceStatusBadge, resolveTaskStatusBadge } from "./StatusBadges.tsx";

import {
  BOT_CONNECTORS_SURFACE_ID,
  BOT_QUICK_COMMANDS_SURFACE_ID,
  BOT_SCHEDULES_SURFACE_ID,
  BOT_SYSTEMS_SURFACE_ID,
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

import {
  EMPTY_BOT_CONNECTOR_RAIL_STATUS,
  type BotConnectorRailStatusSummary,
} from "./botConnectorReadiness.logic.ts";

export {
  BOT_CONNECTORS_SURFACE_ID,
  BOT_QUICK_COMMANDS_SURFACE_ID,
  BOT_SCHEDULES_SURFACE_ID,
  BOT_SYSTEMS_SURFACE_ID,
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
const EMPTY_TOGGLING_SCHEDULE_KEYS: ReadonlySet<string> = new Set();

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

const TASK_RUNNING = { icon: CircleDotDashedIcon, color: "text-sky-700 dark:text-sky-300" };
const TASK_PENDING = { icon: ClockIcon, color: "text-amber-700 dark:text-amber-300" };
const TASK_DONE = { icon: CircleCheckIcon, color: "text-emerald-700 dark:text-emerald-300" };
const TASK_NEUTRAL = { icon: ClockIcon, color: "text-muted-foreground" };
const TASK_STATUS_STYLES = {
  active: TASK_RUNNING,
  success: TASK_DONE,
  signal: TASK_PENDING,
  warning: TASK_PENDING,
  info: { icon: CircleAlertIcon, color: TASK_RUNNING.color },
  error: { icon: CircleAlertIcon, color: "text-destructive" },
  neutral: TASK_NEUTRAL,
  role: TASK_NEUTRAL,
};

export interface BotTasksPanelContentProps {
  readonly botTasks: ReadonlyArray<InboxTask>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly pendingProjectActions?: ReadonlyArray<PendingThreadProjectAction> | undefined;
  readonly onLocatePendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly onReviewPendingProjectAction?: ((item: PendingThreadProjectAction) => void) | undefined;
  readonly onCancelPendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly cancellingProjectActionId?: string | null | undefined;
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
  pendingProjectActions,
  onLocatePendingProjectAction,
  onReviewPendingProjectAction,
  onCancelPendingProjectAction,
  cancellingProjectActionId = null,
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
  const locale = useBotvisLocale();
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

  const visibleChatProposalCount =
    statusFilter === "all" || statusFilter === "pending" ? summary.pendingProposalCount : 0;
  const activeSectionTotalCount = activeTaskSource.length + visibleChatProposalCount;
  const activeSectionVisibleCount = activeTaskSlice.visible.length + visibleChatProposalCount;

  const dismissiblePendingTaskIds = useMemo(
    () => summary.pendingTasks.filter(canDismissTaskAttention).map((task) => task.id),
    [summary.pendingTasks],
  );

  const handleToggleFilter = (next: Exclude<BotTaskStatusBarFilter, "all">) => {
    setStatusFilter((prev) => (prev === next ? "all" : next));
    setInProgressLimit(INITIAL_IN_PROGRESS_TASKS_LIMIT);
  };

  const filters = [
    {
      key: "running",
      label: gt("Running"),
      count: summary.runningCount,
      ...TASK_RUNNING,
      surface: "bg-sky-500/8 hover:bg-sky-500/14 aria-pressed:bg-sky-500/16",
    },
    {
      key: "pending",
      label: gt("Pending"),
      count: summary.needsConfirmCount,
      ...TASK_PENDING,
      surface: "bg-amber-500/9 hover:bg-amber-500/15 aria-pressed:bg-amber-500/18",
    },
    {
      key: "done",
      label: gt("Done"),
      count: summary.finishedCount,
      ...TASK_DONE,
      surface: "bg-emerald-500/8 hover:bg-emerald-500/14 aria-pressed:bg-emerald-500/16",
    },
  ] as const;

  const renderTaskCard = (task: InboxTask) => {
    const pendingProposal = isPendingInboxProposal(task);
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

    const badge = resolveTaskStatusBadge(task.status, task);
    const { color: statusColor, icon: StatusIcon } = TASK_STATUS_STYLES[badge.tone];

    return (
      <div
        key={task.id}
        className="min-w-0 space-y-1.5 px-3 py-2.5 transition-colors hover:bg-muted/35 focus-within:bg-muted/35 @lg:px-4"
      >
        <div className="flex items-start justify-between gap-3">
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-medium leading-5 text-pretty text-foreground wrap-anywhere" />
              }
            >
              {task.title}
            </TooltipTrigger>
            <TooltipPopup>{task.title}</TooltipPopup>
          </Tooltip>
          <span
            className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-medium leading-5 ${statusColor}`}
          >
            <StatusIcon aria-hidden="true" className="size-3.5" />
            {locale === "zh" ? badge.labelZh : badge.labelEn}
          </span>
        </div>

        <div className="flex flex-col gap-1.5 @lg:flex-row @lg:items-center @lg:justify-between">
          <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
            {primaryProject ? (
              <BotvisProjectIdentity
                project={primaryProject}
                className="overflow-hidden"
                maxTags={2}
                iconClassName="size-3.5 shrink-0"
                nameClassName="text-muted-foreground"
              />
            ) : (
              <span className="truncate">{scopeLabel}</span>
            )}
            <span
              aria-hidden="true"
              className="size-0.5 shrink-0 rounded-full bg-muted-foreground/60"
            />
            <time dateTime={task.updatedAt} className="shrink-0 tabular-nums">
              {formatLocalizedRelativeTime(task.updatedAt, locale)}
            </time>
          </div>

          <div className="flex flex-wrap items-center gap-1 @lg:shrink-0">
            {pendingProposal ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => onOpenTaskDetail(task.id)}
                >
                  {t("Review", "去处理")}
                </Button>
                {sessionTarget && !isCurrentConversation ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => onOpenSession(sessionTarget)}
                  >
                    <ExternalLinkIcon className="size-3" />
                    {t("Source Session", "来源会话")}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                {sessionTarget && !isCurrentConversation ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      if (task.status === "failed" && canDismissTaskAttention(task)) {
                        onDismissAttention?.([task.id]);
                      }
                      onOpenSession(sessionTarget);
                    }}
                  >
                    <MessageSquareIcon className="size-3" />
                    {gt("Open Session")}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => {
                    if (task.status === "failed" && canDismissTaskAttention(task)) {
                      onDismissAttention?.([task.id]);
                    }
                    onOpenTaskDetail(task.id);
                  }}
                >
                  {gt("Details")}
                </Button>
              </>
            )}
            {onAbandonTask && canAbandonTask(task) ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-destructive"
                disabled={abandoningTaskId === task.id}
                onClick={() => onAbandonTask(task.id)}
              >
                <XCircleIcon className="size-3" />
                {gt("Abandon")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="@container flex min-h-0 flex-1 flex-col" data-botvis-bot-tasks-pane="">
      <div className="shrink-0 space-y-2.5 px-3 pt-3 pb-2 @lg:px-4">
        {showHeader ? (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-semibold text-foreground">
              <ListTodoIcon className="size-4 shrink-0 text-primary" />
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

        <div className="grid grid-cols-3 gap-1.5 @lg:gap-2.5">
          {filters.map(({ key, label, count, icon: Icon, color, surface }) => (
            <button
              key={key}
              type="button"
              aria-pressed={statusFilter === key}
              onClick={() => handleToggleFilter(key)}
              className={`flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1.5 py-2 outline-offset-2 transition-colors focus-visible:outline-2 focus-visible:outline-ring aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-current @lg:gap-2 @lg:px-3 @lg:py-2.5 ${color} ${surface}`}
            >
              <Icon aria-hidden="true" className="hidden size-4 shrink-0 @md:block" />
              <span className="truncate text-xs font-medium">{label}</span>
              <span className="text-sm font-semibold tabular-nums @lg:ml-auto @lg:text-lg">
                {count}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 pt-2 pb-4 @lg:px-4">
        {statusFilter !== "done" && activeSectionTotalCount > 0 ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-foreground">
              <div className="flex items-center gap-1.5">
                <ActivityIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <span>
                  {statusFilter === "running"
                    ? gt("Running")
                    : statusFilter === "pending"
                      ? gt("Pending")
                      : t("In Progress & Pending", "处理中与待确认")}
                </span>
                <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium leading-4 text-muted-foreground tabular-nums">
                  {activeTaskSlice.hiddenCount > 0
                    ? `${activeSectionVisibleCount} / ${activeSectionTotalCount}`
                    : activeSectionTotalCount}
                </span>
              </div>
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
                {!showHeader && onOpenAllTasks ? (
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

            <div className="divide-y divide-border/60 overflow-clip rounded-xl border border-border/80">
              {visibleChatProposalCount > 0 ? (
                <div
                  data-botvis-pending-chat-proposals=""
                  className="space-y-2 bg-warning/10 p-3 text-xs"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium leading-snug text-foreground">
                        {t(
                          `${visibleChatProposalCount} project action${visibleChatProposalCount > 1 ? "s" : ""} awaiting confirmation in chat`,
                          `对话中有 ${visibleChatProposalCount} 项待确认的项目操作`,
                        )}
                      </div>
                      {!pendingProjectActions || pendingProjectActions.length === 0 ? (
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          {t(
                            "Review and confirm in the conversation stream to start tracking here.",
                            "请在左侧对话流中确认或取消，确认后会在此显示执行进度。",
                          )}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {pendingProjectActions && pendingProjectActions.length > 0 ? (
                    <div className="space-y-1.5">
                      {pendingProjectActions.map((item) => {
                        const busy = cancellingProjectActionId === item.messageId;
                        return (
                          <div
                            key={item.messageId}
                            className="space-y-1.5 rounded-md border border-warning/30 bg-background/85 p-2"
                          >
                            <div className="line-clamp-2 font-medium leading-snug text-foreground">
                              {item.proposal.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {onReviewPendingProjectAction ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="default"
                                  disabled={busy}
                                  onClick={() => onReviewPendingProjectAction(item)}
                                >
                                  {t("Review", "去确认")}
                                </Button>
                              ) : null}
                              {onLocatePendingProjectAction ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    onLocatePendingProjectAction(
                                      item.scrollTargetMessageId ?? item.messageId,
                                    )
                                  }
                                >
                                  {t("Locate", "定位")}
                                </Button>
                              ) : null}
                              {onCancelPendingProjectAction ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => onCancelPendingProjectAction(item.messageId)}
                                >
                                  {busy ? t("Cancelling...", "取消中...") : t("Cancel", "取消")}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {activeTaskSlice.visible.map(renderTaskCard)}
            </div>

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
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
              <div className="flex items-center gap-1.5">
                <HistoryIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                {summary.finishedCount > summary.completedCount
                  ? t("Recent Finished", "最近已结束")
                  : t("Recent Finished", "最近已完成")}
                <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium leading-4 text-muted-foreground tabular-nums">
                  {summary.recentFinishedTasks.length}
                </span>
              </div>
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
            <div className="divide-y divide-border/60 overflow-clip rounded-xl border border-border/80">
              {summary.recentFinishedTasks.map(renderTaskCard)}
            </div>
          </div>
        ) : null}

        {(statusFilter === "all" &&
          summary.inProgressTasks.length === 0 &&
          summary.pendingProposalCount === 0 &&
          summary.recentFinishedTasks.length === 0) ||
        (statusFilter === "running" && summary.runningTasks.length === 0) ||
        (statusFilter === "pending" &&
          summary.pendingTasks.length === 0 &&
          summary.pendingProposalCount === 0) ||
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

function ScheduleEnabledStatusBadge({ enabled }: { readonly enabled: boolean }) {
  const t = useBotvisText();
  return (
    <span
      data-botvis-schedule-status={enabled ? "enabled" : "paused"}
      className={
        enabled
          ? "inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium leading-4 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10.5px] font-medium leading-4 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300"
      }
    >
      {enabled ? (
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
      ) : (
        <PauseIcon className="size-2.5 shrink-0" aria-hidden="true" />
      )}
      <span>{enabled ? t("Enabled", "已启用") : t("Paused", "已暂停")}</span>
    </span>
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
  readonly onToggleSchedule?: ((schedule: Schedule) => void | Promise<void>) | undefined;
  readonly onOpenHostScheduleDetail?: ((taskId: string) => void) | undefined;
  readonly onEditHostSchedule?: ((taskId: string) => void) | undefined;
  readonly onToggleHostSchedule?:
    | ((task: HostScheduledTaskLike) => void | Promise<void>)
    | undefined;
  readonly togglingScheduleKeys?: ReadonlySet<string> | undefined;
  readonly canToggleHostSchedule?: boolean | undefined;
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
  onToggleSchedule,
  onOpenHostScheduleDetail,
  onEditHostSchedule,
  onToggleHostSchedule,
  togglingScheduleKeys = EMPTY_TOGGLING_SCHEDULE_KEYS,
  canToggleHostSchedule = true,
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
            {scheduleItems.map(({ schedule, recentOccurrences, totalOccurrenceCount }) => {
              const cardKey = `botvis:${schedule.id}`;
              const isToggling = togglingScheduleKeys.has(cardKey);
              return (
                <div
                  key={cardKey}
                  data-botvis-schedule-card={cardKey}
                  data-botvis-schedule-enabled={schedule.enabled ? "true" : "false"}
                  className={`space-y-2 rounded-lg border p-2.5 text-xs transition-colors ${
                    schedule.enabled
                      ? "border-border/75 bg-background/90"
                      : "border-dashed border-amber-500/35 bg-muted/35 dark:border-amber-400/25"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span
                        className={`block truncate font-medium ${
                          schedule.enabled ? "text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {schedule.name}
                      </span>
                    </div>
                    <ScheduleEnabledStatusBadge enabled={schedule.enabled} />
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
                    {onToggleSchedule ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isToggling}
                        aria-busy={isToggling}
                        aria-label={
                          schedule.enabled
                            ? t(`Pause ${schedule.name}`, `暂停 ${schedule.name}`)
                            : t(`Enable ${schedule.name}`, `启用 ${schedule.name}`)
                        }
                        data-botvis-schedule-toggle={cardKey}
                        className={
                          schedule.enabled
                            ? "ml-auto hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-700 dark:hover:text-amber-300"
                            : "ml-auto border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/22"
                        }
                        onClick={() => void onToggleSchedule(schedule)}
                      >
                        {isToggling ? (
                          <Loader2Icon className="size-3 animate-spin" />
                        ) : schedule.enabled ? (
                          <PauseIcon className="size-3" />
                        ) : (
                          <PlayIcon className="size-3" />
                        )}
                        {schedule.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}

            {sortedHostTasks.map((task) => {
              const cardKey = `host:${task.id}`;
              const isToggling = togglingScheduleKeys.has(cardKey);
              return (
                <div
                  key={cardKey}
                  data-botvis-schedule-card={cardKey}
                  data-botvis-schedule-enabled={task.enabled ? "true" : "false"}
                  className={`space-y-2 rounded-lg border p-2.5 text-xs transition-colors ${
                    task.enabled
                      ? "border-border/75 bg-background/90"
                      : "border-dashed border-amber-500/35 bg-muted/35 dark:border-amber-400/25"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <span
                        className={`block truncate font-medium ${
                          task.enabled ? "text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {task.title}
                      </span>
                    </div>
                    <ScheduleEnabledStatusBadge enabled={task.enabled} />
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
                    {onToggleHostSchedule ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={!canToggleHostSchedule || isToggling}
                        aria-busy={isToggling}
                        aria-label={
                          task.enabled
                            ? t(`Pause ${task.title}`, `暂停 ${task.title}`)
                            : t(`Enable ${task.title}`, `启用 ${task.title}`)
                        }
                        data-botvis-schedule-toggle={cardKey}
                        className={
                          task.enabled
                            ? "ml-auto hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-700 dark:hover:text-amber-300"
                            : "ml-auto border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/22"
                        }
                        onClick={() => void onToggleHostSchedule(task)}
                      >
                        {isToggling ? (
                          <Loader2Icon className="size-3 animate-spin" />
                        ) : task.enabled ? (
                          <PauseIcon className="size-3" />
                        ) : (
                          <PlayIcon className="size-3" />
                        )}
                        {task.enabled ? t("Pause", "暂停") : t("Enable", "启用")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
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
  readonly pendingProjectActions?: ReadonlyArray<PendingThreadProjectAction> | undefined;
  readonly onLocatePendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly onReviewPendingProjectAction?: ((item: PendingThreadProjectAction) => void) | undefined;
  readonly onCancelPendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly cancellingProjectActionId?: string | null | undefined;
  readonly pendingApprovalCount?: number | undefined;
  readonly layout?: "sidebar" | "composer" | undefined;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly currentConversationId?: string | null | undefined;
  readonly onOpenSession: (target: TaskSessionTarget) => void;
  readonly onOpenTaskDetail: (taskId: string) => void;
  readonly onOpenScheduleDetail?: ((scheduleId: string) => void) | undefined;
  readonly onEditSchedule?: ((scheduleId: string) => void) | undefined;
  readonly onToggleSchedule?: ((schedule: Schedule) => void | Promise<void>) | undefined;
  readonly onOpenHostScheduleDetail?: ((taskId: string) => void) | undefined;
  readonly onEditHostSchedule?: ((taskId: string) => void) | undefined;
  readonly onToggleHostSchedule?:
    | ((task: HostScheduledTaskLike) => void | Promise<void>)
    | undefined;
  readonly togglingScheduleKeys?: ReadonlySet<string> | undefined;
  readonly canToggleHostSchedule?: boolean | undefined;
  readonly onOpenAllSchedules?: (() => void) | undefined;
  readonly onOpenBotSchedules?: (() => void) | undefined;
  readonly onAbandonTask?: (taskId: string) => void;
  readonly abandoningTaskId?: string | null | undefined;
  readonly onDismissAttention?: ((taskIds: ReadonlyArray<string>) => void) | undefined;
  readonly dismissingAttention?: boolean | undefined;
  readonly onOpenAllTasks?: () => void;
  readonly botId?: string | undefined;
  readonly connectorStatus?: BotConnectorRailStatusSummary | undefined;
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
  pendingProjectActions,
  onLocatePendingProjectAction,
  onReviewPendingProjectAction,
  onCancelPendingProjectAction,
  cancellingProjectActionId,
  pendingApprovalCount = 0,
  layout = "sidebar",
  onOpenChangedFiles,
  currentConversationId,
  onOpenSession,
  onOpenTaskDetail,
  onOpenScheduleDetail,
  onEditSchedule,
  onToggleSchedule,
  onOpenHostScheduleDetail,
  onEditHostSchedule,
  onToggleHostSchedule,
  togglingScheduleKeys,
  canToggleHostSchedule,
  onOpenAllSchedules,
  onOpenBotSchedules,
  onAbandonTask,
  abandoningTaskId,
  onDismissAttention,
  dismissingAttention = false,
  onOpenAllTasks,
  botId,
  connectorStatus = EMPTY_BOT_CONNECTOR_RAIL_STATUS,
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
  const t = useBotvisText();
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
  const threadSubagents = useQuietThreadProjection(threadRef)?.projection.subagents;
  const fleetBatch = threadSubagents ? swarmBatches(threadSubagents)[0] : undefined;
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
      case "openFleet":
        store.open(threadRef, "fleet");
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
    const fleetActive = isActivityRailTargetActive(
      "fleet",
      isRightPanelOpen,
      activeRightPanelSurface,
    );
    const systemsActive = isActivityRailTargetActive(
      "systems",
      isRightPanelOpen,
      activeRightPanelSurface,
    );
    const connectorsActive = isActivityRailTargetActive(
      "connectors",
      isRightPanelOpen,
      activeRightPanelSurface,
    );
    const toggleLabel = isRightPanelOpen ? gt("Collapse right panel") : gt("Expand right panel");
    const filesLabel = gt("Files ({shortcut})", { shortcut: "F" });
    const browserLabel = gt("Browser ({shortcut})", { shortcut: "B" });
    const systemsLabel = t("Managed Systems (S)", "关联系统 (S)");
    const connectorsLabel =
      connectorStatus.gapCount > 0
        ? t(
            `Connectors (N) · ${connectorStatus.gapCount} unconfigured or missing`,
            `连接器 (N) · ${connectorStatus.gapCount} 项未配置或缺失`,
          )
        : connectorStatus.totalCount > 0
          ? t(
              `Connectors (N) · ${connectorStatus.totalCount} linked`,
              `连接器 (N) · 已关联 ${connectorStatus.totalCount} 项`,
            )
          : t("Connectors (N)", "连接器 (N)");
    const connectorsButtonStateClass = connectorsActive
      ? RAIL_BUTTON_ACTIVE_CLASS
      : connectorStatus.gapCount > 0
        ? RAIL_BUTTON_WARNING_CLASS
        : RAIL_BUTTON_IDLE_CLASS;
    const connectorsBadgeClass =
      connectorStatus.badgeTone === "warning"
        ? "bg-amber-600 text-white dark:bg-amber-500"
        : "border border-border/70 bg-muted text-muted-foreground";
    const connectorsBadgePositionClass =
      connectorStatus.badgePosition === "bottom-right" ? "-bottom-1 -right-1" : "-top-1 -right-1";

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

        {fleetBatch ? (
          <>
            {(() => {
              const phaseText = swarmLabels(gt)[fleetBatch.phase];
              const queuedSuffix =
                fleetBatch.queued > 0
                  ? ` · ${gt("{count} queued", { count: fleetBatch.queued })}`
                  : "";
              const fleetLabel = `${gt("Fleet Board")} (Alt+S) · ${phaseText} · ${fleetBatch.done}/${fleetBatch.count}${queuedSuffix}`;
              const fleetBadgeCount =
                fleetBatch.phase === "blocked" && fleetBatch.blocked > 0
                  ? fleetBatch.blocked
                  : fleetBatch.phase === "working" && fleetBatch.working > 0
                    ? fleetBatch.working
                    : null;
              const fleetBadgeClass =
                fleetBatch.phase === "blocked"
                  ? "bg-destructive text-white"
                  : fleetBatch.phase === "working"
                    ? "bg-sky-600 text-white dark:bg-sky-500"
                    : "";
              const fleetButtonStateClass = fleetActive
                ? RAIL_BUTTON_ACTIVE_CLASS
                : fleetBatch.phase === "blocked"
                  ? RAIL_BUTTON_DESTRUCTIVE_CLASS
                  : fleetBatch.phase === "waiting"
                    ? RAIL_BUTTON_WARNING_CLASS
                    : RAIL_BUTTON_IDLE_CLASS;
              return (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={() => handleRailAction("fleet")}
                        aria-label={fleetLabel}
                        aria-pressed={fleetActive}
                        data-botvis-rail-item="fleet"
                        className={`${RAIL_BUTTON_BASE_CLASS} ${fleetButtonStateClass}`}
                      />
                    }
                  >
                    <NetworkIcon className="size-3.5" />
                    {fleetBadgeCount !== null ? (
                      <span
                        className={`absolute -top-1 -right-1 flex min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-3.5 tabular-nums ${fleetBadgeClass}`}
                      >
                        {fleetBadgeCount}
                      </span>
                    ) : null}
                  </TooltipTrigger>
                  <TooltipPopup side="left">{fleetLabel}</TooltipPopup>
                </Tooltip>
              );
            })()}
            <div className="h-px w-5 bg-border/70" aria-hidden="true" />
          </>
        ) : null}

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

        {botId ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => handleRailAction("connectors")}
                  aria-label={connectorsLabel}
                  aria-pressed={connectorsActive}
                  data-botvis-rail-item="connectors"
                  {...(connectorStatus.gapCount > 0
                    ? { "data-botvis-connector-warning-count": connectorStatus.gapCount }
                    : {})}
                  className={`${RAIL_BUTTON_BASE_CLASS} ${connectorsButtonStateClass}`}
                />
              }
            >
              <PlugIcon className="size-3.5" />
              {connectorStatus.badgeCount !== null ? (
                <span
                  data-botvis-rail-badge-tone={connectorStatus.badgeTone}
                  data-botvis-rail-badge-position={connectorStatus.badgePosition}
                  className={`absolute ${connectorsBadgePositionClass} flex min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-3.5 tabular-nums ${connectorsBadgeClass}`}
                >
                  {connectorStatus.badgeCount}
                </span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="left">{connectorsLabel}</TooltipPopup>
          </Tooltip>
        ) : null}

        {botId ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => handleRailAction("systems")}
                  aria-label={systemsLabel}
                  aria-pressed={systemsActive}
                  data-botvis-rail-item="systems"
                  className={`${RAIL_BUTTON_BASE_CLASS} ${
                    systemsActive ? RAIL_BUTTON_ACTIVE_CLASS : RAIL_BUTTON_IDLE_CLASS
                  }`}
                />
              }
            >
              <ServerIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="left">{systemsLabel}</TooltipPopup>
          </Tooltip>
        ) : null}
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
                  summary.inProgressTasks.length + summary.pendingProposalCount > 0
                    ? summary.inProgressTasks.length + summary.pendingProposalCount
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
          pendingProjectActions={pendingProjectActions}
          onLocatePendingProjectAction={onLocatePendingProjectAction}
          onReviewPendingProjectAction={onReviewPendingProjectAction}
          onCancelPendingProjectAction={onCancelPendingProjectAction}
          cancellingProjectActionId={cancellingProjectActionId}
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
          onToggleSchedule={onToggleSchedule}
          onOpenHostScheduleDetail={onOpenHostScheduleDetail}
          onEditHostSchedule={onEditHostSchedule}
          onToggleHostSchedule={onToggleHostSchedule}
          togglingScheduleKeys={togglingScheduleKeys}
          canToggleHostSchedule={canToggleHostSchedule}
          onOpenAllSchedules={onOpenAllSchedules}
          onOpenBotSchedules={onOpenBotSchedules}
        />
      )}
    </div>
  );
}
