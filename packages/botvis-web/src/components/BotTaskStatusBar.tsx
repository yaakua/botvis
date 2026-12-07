import { useMemo, useState } from "react";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FileDiffIcon,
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
import type {
  InboxTask,
  ProjectInstance,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  formatHostScheduleSummary,
  sortHostScheduledTasks,
  type HostScheduledTaskLike,
  type HostScheduledTaskRunStatus,
} from "../scheduledTasksAdapter.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";
import { canAbandonTask } from "../taskActions.ts";
import { BotvisProjectIdentity } from "./BotvisProjectIdentity.tsx";
import { BotQuickCommandsPane } from "./BotQuickCommandsPane.tsx";
import { ScheduleExecutorBadge, useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import {
  executorSpecToSelection,
  hostModelSelectionToSelection,
} from "./scheduleExecutor.logic.ts";
import { OccurrenceStatusBadge, TaskStatusBadge } from "./StatusBadges.tsx";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";

export const INITIAL_IN_PROGRESS_TASKS_LIMIT = 5;
export const IN_PROGRESS_TASKS_STEP = 10;
export const RECENT_FINISHED_TASKS_LIMIT = 5;
export const RECENT_SCHEDULE_OCCURRENCES_LIMIT = 3;

export type BotTaskStatusBarTab = "tasks" | "schedules" | "commands";
export type BotTaskStatusBarFilter = "all" | "running" | "pending" | "done";

export function getBotTaskStatusBarTabs(hasBot: boolean): ReadonlyArray<BotTaskStatusBarTab> {
  return hasBot ? ["tasks", "schedules", "commands"] : ["tasks", "schedules"];
}

export interface PaginatedTaskSlice<T> {
  readonly visible: ReadonlyArray<T>;
  readonly hiddenCount: number;
}

export function paginateTasks<T>(tasks: ReadonlyArray<T>, limit: number): PaginatedTaskSlice<T> {
  const safeLimit = Math.max(0, limit);
  const visible = tasks.slice(0, safeLimit);
  return {
    visible,
    hiddenCount: Math.max(0, tasks.length - visible.length),
  };
}

export type TaskSessionTarget =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "thread"; readonly threadId: string };

export function extractTaskThreadId(task: InboxTask | undefined | null): string | null {
  const raw = task?.metadata?.threadId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractTaskConversationId(task: InboxTask | undefined | null): string | null {
  const raw = task?.metadata?.targetConversationId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractTaskSessionTarget(
  task: InboxTask | undefined | null,
): TaskSessionTarget | null {
  const conversationId = extractTaskConversationId(task);
  if (conversationId) {
    return { kind: "conversation", conversationId };
  }
  const threadId = extractTaskThreadId(task);
  if (threadId) {
    return { kind: "thread", threadId };
  }
  return null;
}

export interface BotTaskStatusSummary {
  readonly runningCount: number;
  readonly activeRunningCount: number;
  readonly queuedCount: number;
  readonly needsConfirmCount: number;
  readonly completedCount: number;
  readonly pendingTasks: ReadonlyArray<InboxTask>;
  readonly runningTasks: ReadonlyArray<InboxTask>;
  readonly inProgressTasks: ReadonlyArray<InboxTask>;
  readonly recentFinishedTasks: ReadonlyArray<InboxTask>;
  readonly hiddenFinishedCount: number;
}

export function partitionBotTasksForStatusBar(
  tasks: ReadonlyArray<InboxTask>,
  pendingProposalCount = 0,
  recentFinishedLimit = RECENT_FINISHED_TASKS_LIMIT,
): BotTaskStatusSummary {
  const sorted = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const needsConfirmTasks: InboxTask[] = [];
  const activeRunningTasks: InboxTask[] = [];
  const queuedTasks: InboxTask[] = [];
  const finishedTasks: InboxTask[] = [];
  let completedCount = 0;

  for (const task of sorted) {
    if (task.status === "needs_user" || task.status === "approval") {
      needsConfirmTasks.push(task);
    } else if (
      task.status === "in_progress" ||
      task.status === "to_verify" ||
      task.status === "blocked"
    ) {
      activeRunningTasks.push(task);
    } else if (task.status === "queued") {
      queuedTasks.push(task);
    } else {
      if (task.status === "done") completedCount += 1;
      finishedTasks.push(task);
    }
  }

  const runningTasks = [...activeRunningTasks, ...queuedTasks];
  const inProgressTasks = [...needsConfirmTasks, ...runningTasks];
  const recentFinishedTasks = finishedTasks.slice(0, recentFinishedLimit);

  return {
    runningCount: runningTasks.length,
    activeRunningCount: activeRunningTasks.length,
    queuedCount: queuedTasks.length,
    needsConfirmCount: needsConfirmTasks.length + pendingProposalCount,
    completedCount,
    pendingTasks: needsConfirmTasks,
    runningTasks,
    inProgressTasks,
    recentFinishedTasks,
    hiddenFinishedCount: Math.max(0, finishedTasks.length - recentFinishedTasks.length),
  };
}

export interface BotScheduleStatusItem {
  readonly schedule: Schedule;
  readonly recentOccurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly totalOccurrenceCount: number;
}

export function summarizeBotSchedulesForStatusBar(
  schedules: ReadonlyArray<Schedule>,
  occurrencesById: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>,
  recentOccurrencesLimit = RECENT_SCHEDULE_OCCURRENCES_LIMIT,
): ReadonlyArray<BotScheduleStatusItem> {
  const sorted = [...schedules].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.nextRunAt && b.nextRunAt) {
      const cmp = a.nextRunAt.localeCompare(b.nextRunAt);
      if (cmp !== 0) return cmp;
    } else if (a.nextRunAt) {
      return -1;
    } else if (b.nextRunAt) {
      return 1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return sorted.map((schedule) => {
    const raw = occurrencesById.get(schedule.id) ?? [];
    const sortedOccurrences = [...raw].sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    return {
      schedule,
      recentOccurrences: sortedOccurrences.slice(0, recentOccurrencesLimit),
      totalOccurrenceCount: sortedOccurrences.length,
    };
  });
}

const EMPTY_SCHEDULES: ReadonlyArray<Schedule> = [];
const EMPTY_OCCURRENCES_MAP: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>> = new Map();
const EMPTY_HOST_TASKS: ReadonlyArray<HostScheduledTaskLike> = [];
const EMPTY_QUICK_COMMANDS: ReadonlyArray<QuickCommand> = [];
const EMPTY_QUICK_COMMAND_RUNS: ReadonlyArray<QuickCommandRun> = [];
const EMPTY_QUICK_COMMAND_PROPOSALS: ReadonlyArray<QuickCommandProposal> = [];
const EMPTY_SESSION_BG_TASKS: ReadonlyArray<SessionBackgroundTaskItem> = [];
const EMPTY_PROJECTS: ReadonlyArray<ProjectInstance> = [];

export interface BotQuickCommandsStatusSummary {
  readonly totalCount: number;
  readonly runningCount: number;
  readonly sessionBackgroundCount: number;
  readonly pendingProposalCount: number;
  readonly badgeCount: number;
}

export function summarizeBotQuickCommandsStatus(
  commands: ReadonlyArray<QuickCommand>,
  activeRuns: ReadonlyArray<QuickCommandRun>,
  pendingProposals: ReadonlyArray<QuickCommandProposal>,
  sessionBackgroundCount = 0,
): BotQuickCommandsStatusSummary {
  const runningIds = new Set<string>();
  for (const run of activeRuns) {
    if (run.status === "running") {
      runningIds.add(run.commandId);
    }
  }
  for (const cmd of commands) {
    if (cmd.lastRunStatus === "running") {
      runningIds.add(cmd.id);
    }
  }
  const safeBgCount = Math.max(0, sessionBackgroundCount);
  const pendingProposalCount = pendingProposals.filter((p) => p.status === "pending").length;
  const totalRunningCount = runningIds.size + safeBgCount;
  return {
    totalCount: commands.length,
    runningCount: totalRunningCount,
    sessionBackgroundCount: safeBgCount,
    pendingProposalCount,
    badgeCount: totalRunningCount + pendingProposalCount,
  };
}

export interface BotCollapsedRailTabItem {
  readonly tab: BotTaskStatusBarTab;
  readonly badgeCount: number | null;
  readonly badgeTone: "primary" | "warning" | "muted";
  readonly active: boolean;
}

export function buildCollapsedRailTabItems(input: {
  readonly activeTab: BotTaskStatusBarTab;
  readonly hasBot: boolean;
  readonly taskSummary: BotTaskStatusSummary;
  readonly totalTasksCount: number;
  readonly totalScheduleCount: number;
  readonly quickCommandSummary: BotQuickCommandsStatusSummary;
}): ReadonlyArray<BotCollapsedRailTabItem> {
  const urgentTaskCount = input.taskSummary.runningCount + input.taskSummary.needsConfirmCount;
  const taskBadgeCount =
    urgentTaskCount > 0
      ? urgentTaskCount
      : input.totalTasksCount > 0
        ? input.totalTasksCount
        : null;
  const taskBadgeTone: "primary" | "warning" | "muted" =
    input.taskSummary.runningCount > 0
      ? "primary"
      : input.taskSummary.needsConfirmCount > 0
        ? "warning"
        : "muted";

  const items: BotCollapsedRailTabItem[] = [
    {
      tab: "tasks",
      badgeCount: taskBadgeCount,
      badgeTone: taskBadgeTone,
      active: input.activeTab === "tasks",
    },
    {
      tab: "schedules",
      badgeCount: input.totalScheduleCount > 0 ? input.totalScheduleCount : null,
      badgeTone: input.totalScheduleCount > 0 ? "primary" : "muted",
      active: input.activeTab === "schedules",
    },
  ];

  if (input.hasBot) {
    const qcBadgeCount =
      input.quickCommandSummary.badgeCount > 0
        ? input.quickCommandSummary.badgeCount
        : input.quickCommandSummary.totalCount > 0
          ? input.quickCommandSummary.totalCount
          : null;
    const qcBadgeTone: "primary" | "warning" | "muted" =
      input.quickCommandSummary.runningCount > 0
        ? "primary"
        : input.quickCommandSummary.pendingProposalCount > 0
          ? "warning"
          : "muted";
    items.push({
      tab: "commands",
      badgeCount: qcBadgeCount,
      badgeTone: qcBadgeTone,
      active: input.activeTab === "commands",
    });
  }

  return items;
}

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

interface BotTaskStatusBarProps {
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
  readonly onAbandonTask?: (taskId: string) => void;
  readonly abandoningTaskId?: string | null | undefined;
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
  onAbandonTask,
  abandoningTaskId,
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
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const executorCtx = useScheduleExecutorContext();
  const [collapsed, setCollapsed] = useState(layout === "composer");
  const [activeTab, setActiveTab] = useState<BotTaskStatusBarTab>("tasks");
  const [statusFilter, setStatusFilter] = useState<BotTaskStatusBarFilter>("all");
  const [inProgressLimit, setInProgressLimit] = useState(INITIAL_IN_PROGRESS_TASKS_LIMIT);
  const [quickCommandCreateOpen, setQuickCommandCreateOpen] = useState(false);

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

  const handleToggleFilter = (next: Exclude<BotTaskStatusBarFilter, "all">) => {
    setStatusFilter((prev) => (prev === next ? "all" : next));
    setInProgressLimit(INITIAL_IN_PROGRESS_TASKS_LIMIT);
  };

  const expandToTab = (tab: BotTaskStatusBarTab) => {
    setActiveTab(tab);
    setCollapsed(false);
  };

  const collapsedRailItems = buildCollapsedRailTabItems({
    activeTab: effectiveTab,
    hasBot: Boolean(botId),
    taskSummary: summary,
    totalTasksCount: botTasks.length,
    totalScheduleCount,
    quickCommandSummary: qcSummary,
  });

  if (layout === "composer" && collapsed) {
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
                ? t("Tasks", "任务")
                : item.tab === "schedules"
                  ? t("Schedules", "定时")
                  : t("Quick Commands", "快捷命令");
            return (
              <button
                key={item.tab}
                type="button"
                data-botvis-rail-tab={item.tab}
                {...(item.tab === "commands" ? { "data-botvis-rail-quick-commands": "" } : {})}
                onClick={() => expandToTab(item.tab)}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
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
                      item.badgeTone === "primary"
                        ? "bg-primary/15 text-primary"
                        : item.badgeTone === "warning"
                          ? "bg-warning/20 text-warning-foreground"
                          : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {item.badgeCount}
                  </span>
                ) : null}
              </button>
            );
          })}

          {pendingApprovalCount > 0 ? (
            <button
              type="button"
              onClick={() => expandToTab("tasks")}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 text-[11px] font-medium text-warning-foreground hover:bg-warning/15"
            >
              <ShieldAlertIcon className="size-3 shrink-0" />
              <span>
                {t(`${pendingApprovalCount} approvals`, `${pendingApprovalCount} 待审批`)}
              </span>
            </button>
          ) : null}
        </div>

        {onOpenChangedFiles ? (
          <button
            type="button"
            onClick={onOpenChangedFiles}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
          >
            <FileDiffIcon className="size-3 shrink-0 text-muted-foreground" />
            <span>{t("Changed files", "改动文件")}</span>
          </button>
        ) : null}
      </div>
    );
  }

  if (collapsed) {
    return (
      <aside
        className="flex w-11 shrink-0 flex-col items-center gap-2.5 border-l border-border/70 bg-card/30 py-3"
        data-botvis-task-status-bar=""
        data-collapsed="true"
      >
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={t("Expand bot panel", "展开右侧面板")}
          onClick={() => setCollapsed(false)}
        >
          <PanelRightOpenIcon className="size-3.5" />
        </Button>

        <div className="h-px w-5 bg-border/70" aria-hidden="true" />

        {collapsedRailItems.map((item) => {
          const Icon =
            item.tab === "tasks"
              ? ListTodoIcon
              : item.tab === "schedules"
                ? CalendarClockIcon
                : TerminalIcon;
          const label =
            item.tab === "tasks"
              ? t("Open Tasks tab", "展开关联任务标签页")
              : item.tab === "schedules"
                ? t("Open Schedules tab", "展开定时任务标签页")
                : qcSummary.sessionBackgroundCount > 0
                  ? t(
                      `Open Quick Commands tab (${qcSummary.sessionBackgroundCount} temporary background tasks)`,
                      `展开快捷命令标签页（${qcSummary.sessionBackgroundCount} 个临时后台任务）`,
                    )
                  : t("Open Quick Commands tab", "展开快捷命令标签页");
          const badgeClass =
            item.badgeTone === "primary"
              ? "bg-primary text-primary-foreground"
              : item.badgeTone === "warning"
                ? "bg-warning text-warning-foreground"
                : "bg-muted text-muted-foreground";

          return (
            <Tooltip key={item.tab}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => expandToTab(item.tab)}
                    aria-label={label}
                    data-botvis-rail-tab={item.tab}
                    {...(item.tab === "commands" ? { "data-botvis-rail-quick-commands": "" } : {})}
                    className={`relative flex size-7 items-center justify-center rounded-md border transition-colors ${
                      item.active
                        ? "border-primary/50 bg-primary/10 text-primary"
                        : item.badgeTone === "warning" && item.badgeCount
                          ? "border-warning/50 bg-background/80 text-warning-foreground hover:text-foreground"
                          : "border-border/70 bg-background/80 text-muted-foreground hover:text-foreground"
                    }`}
                  />
                }
              >
                <Icon className="size-3.5" />
                {item.badgeCount !== null ? (
                  <span
                    className={`absolute -top-1 -right-1 flex min-w-3.5 items-center justify-center rounded-full px-1 font-mono text-[9px] font-semibold leading-3.5 tabular-nums ${badgeClass}`}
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
              onClick={() => onOpenSession(sessionTarget)}
            >
              <ExternalLinkIcon className="size-3" />
              {t("Open Session", "进入会话")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onOpenTaskDetail(task.id)}
          >
            {t("Details", "详情")}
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
              {t("Abandon", "放弃")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const ContainerTag = layout === "composer" ? "div" : "aside";
  const containerClassName =
    layout === "composer"
      ? "flex max-h-80 flex-col overflow-hidden rounded-xl border border-border/70 bg-card/90 shadow-xs"
      : "hidden w-80 shrink-0 flex-col border-l border-border/70 bg-card/30 lg:flex xl:w-[22.5rem]";

  return (
    <ContainerTag
      className={containerClassName}
      data-botvis-task-status-bar=""
      data-layout={layout}
      data-active-tab={effectiveTab}
    >
      <div className="shrink-0 space-y-2.5 border-b border-border/70 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold text-foreground">
            {effectiveTab === "schedules" ? (
              <CalendarClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : effectiveTab === "commands" ? (
              <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">
              {effectiveTab === "schedules"
                ? t("Scheduled Tasks", "定时任务")
                : effectiveTab === "commands"
                  ? t("Quick Commands", "快捷命令")
                  : t("Bot Tasks", "关联任务")}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {effectiveTab === "tasks" && onOpenAllTasks ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenAllTasks}>
                {t("All Tasks", "全部任务")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
            {effectiveTab === "schedules" && onOpenAllSchedules ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenAllSchedules}>
                {t("All Schedules", "全部定时")}
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
            {effectiveTab === "commands" && botId ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("Add quick command", "新建快捷命令")}
                data-botvis-quick-commands-add=""
                onClick={() => setQuickCommandCreateOpen(true)}
              >
                <PlusIcon className="size-3.5" />
              </Button>
            ) : null}
            {layout === "composer" && onOpenChangedFiles ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenChangedFiles}>
                <FileDiffIcon className="size-3" />
                {t("Files", "文件")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={
                layout === "composer"
                  ? t("Collapse bar", "收起状态栏")
                  : t("Collapse right panel", "收起右侧面板")
              }
              onClick={() => setCollapsed(true)}
            >
              {layout === "composer" ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <PanelRightCloseIcon className="size-3.5" />
              )}
            </Button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label={t("Bot right panel tabs", "Bot 右侧面板标签页")}
          className={`grid gap-1 rounded-lg border border-border/70 bg-muted/40 p-0.5 ${
            botId ? "grid-cols-3" : "grid-cols-2"
          }`}
        >
          <button
            type="button"
            role="tab"
            data-botvis-status-tab="tasks"
            aria-selected={effectiveTab === "tasks"}
            onClick={() => setActiveTab("tasks")}
            className={`flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
              effectiveTab === "tasks"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ListTodoIcon className="size-3 shrink-0" />
            <span className="truncate">{t("Tasks", "任务")}</span>
            <span className="shrink-0 rounded bg-muted px-1 font-mono text-[10px] tabular-nums text-muted-foreground">
              {summary.inProgressTasks.length > 0
                ? summary.inProgressTasks.length
                : botTasks.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            data-botvis-status-tab="schedules"
            aria-selected={effectiveTab === "schedules"}
            onClick={() => setActiveTab("schedules")}
            className={`flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
              effectiveTab === "schedules"
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <CalendarClockIcon className="size-3 shrink-0" />
            <span className="truncate">{t("Schedules", "定时")}</span>
            <span
              className={`shrink-0 rounded px-1 font-mono text-[10px] tabular-nums ${
                totalScheduleCount > 0
                  ? "bg-primary/12 text-primary"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              {totalScheduleCount}
            </span>
          </button>

          {botId ? (
            <button
              type="button"
              role="tab"
              data-botvis-status-tab="commands"
              aria-selected={effectiveTab === "commands"}
              onClick={() => setActiveTab("commands")}
              className={`flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                effectiveTab === "commands"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <TerminalIcon className="size-3 shrink-0" />
              <span className="truncate">{t("Commands", "命令")}</span>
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
                {qcSummary.badgeCount > 0 ? qcSummary.badgeCount : qcSummary.totalCount}
              </span>
            </button>
          ) : null}
        </div>

        {effectiveTab === "tasks" ? (
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              aria-pressed={statusFilter === "running"}
              onClick={() => handleToggleFilter("running")}
              className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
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
                <span>{t("Running", "运行中")}</span>
              </div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {summary.runningCount}
              </div>
            </button>

            <button
              type="button"
              aria-pressed={statusFilter === "pending"}
              onClick={() => handleToggleFilter("pending")}
              className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
                statusFilter === "pending"
                  ? "border-warning bg-warning/20 ring-1 ring-warning/40"
                  : summary.needsConfirmCount > 0
                    ? "border-warning/40 bg-warning/10 hover:border-warning/60"
                    : "border-border/70 bg-background/60 hover:border-border"
              }`}
            >
              <div className="text-[10.5px] text-muted-foreground">{t("Pending", "待确认")}</div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {summary.needsConfirmCount}
              </div>
            </button>

            <button
              type="button"
              aria-pressed={statusFilter === "done"}
              onClick={() => handleToggleFilter("done")}
              className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
                statusFilter === "done"
                  ? "border-foreground/40 bg-muted/70 ring-1 ring-foreground/20"
                  : "border-border/70 bg-background/60 hover:border-border"
              }`}
            >
              <div className="text-[10.5px] text-muted-foreground">{t("Done", "已完成")}</div>
              <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
                {summary.completedCount}
              </div>
            </button>
          </div>
        ) : null}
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
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
          {effectiveTab === "tasks" ? (
            <>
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
                    {onOpenAllTasks ? (
                      <button
                        type="button"
                        onClick={onOpenAllTasks}
                        className="shrink-0 text-[11px] text-primary hover:underline"
                      >
                        {t("Manage all", "查看全部")}
                      </button>
                    ) : null}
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
                          onClick={() =>
                            setInProgressLimit((prev) => prev + IN_PROGRESS_TASKS_STEP)
                          }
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
                        className="text-[11px] text-primary hover:underline"
                      >
                        {t(
                          `All (+${summary.hiddenFinishedCount})`,
                          `全部 (+${summary.hiddenFinishedCount})`,
                        )}
                      </button>
                    ) : null}
                  </div>
                  <div className="space-y-1.5">
                    {summary.recentFinishedTasks.map(renderTaskCard)}
                  </div>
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
            </>
          ) : (
            /* Dedicated Scheduled Tasks Tab */
            <div className="space-y-2.5" data-botvis-bot-schedules="">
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
                {onOpenAllSchedules ? (
                  <button
                    type="button"
                    onClick={onOpenAllSchedules}
                    className="text-[11px] text-primary hover:underline"
                  >
                    {t("All", "全部")}
                  </button>
                ) : null}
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
                          <span className="truncate font-medium text-foreground">
                            {schedule.name}
                          </span>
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
                              <div key={occ.id} className="space-y-0.5">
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
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => onOpenScheduleDetail?.(schedule.id)}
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
                          onClick={() => onOpenHostScheduleDetail?.(task.id)}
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
          )}
        </div>
      )}
    </ContainerTag>
  );
}
