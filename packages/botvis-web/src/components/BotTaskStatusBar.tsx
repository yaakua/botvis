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
  ListTodoIcon,
  Loader2Icon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  ShieldAlertIcon,
  XCircleIcon,
} from "lucide-react";
import type { InboxTask, ProjectInstance, Schedule, ScheduleOccurrence } from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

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
import { BotvisProjectIdentity } from "./BotvisProjectIdentity.tsx";
import type { PendingThreadProjectAction } from "./BotvisThreadIntegration.logic.ts";
import { ScheduleExecutorBadge, useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import {
  executorSpecToSelection,
  hostModelSelectionToSelection,
} from "./scheduleExecutor.logic.ts";
import { OccurrenceStatusBadge, resolveTaskStatusBadge } from "./StatusBadges.tsx";
import { BotComposerToolsMenu } from "./BotComposerToolsMenu.tsx";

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

export {
  BotComposerToolsMenu,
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
            {t("No scheduled tasks linked to this AI App.", "该 AI 应用暂无关联定时任务。")}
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
