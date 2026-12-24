import type {
  Conversation,
  InboxTask,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
} from "@botvis/contracts";

import { isSilentScheduleTask } from "@t3tools/client-runtime/state/task-run-badges";
import { isPendingInboxProposal, readInboxProposal } from "../contracts.ts";
import type { HostScheduledTaskLike } from "../scheduledTasksAdapter.ts";

export const INITIAL_IN_PROGRESS_TASKS_LIMIT = 5;
export const IN_PROGRESS_TASKS_STEP = 10;
export const RECENT_FINISHED_TASKS_LIMIT = 5;
export const RECENT_SCHEDULE_OCCURRENCES_LIMIT = 3;

export const BOT_TASKS_SURFACE_ID = "botvis.bot-tasks";
export const BOT_SCHEDULES_SURFACE_ID = "botvis.bot-schedules";
export const BOT_QUICK_COMMANDS_SURFACE_ID = "botvis.quick-commands";
export const BOT_SYSTEMS_SURFACE_ID = "botvis.bot-systems";
export const BOT_CONNECTORS_SURFACE_ID = "botvis.bot-connectors";

export type BotTaskStatusBarTab = "tasks" | "schedules" | "commands";
export type BotTaskStatusBarFilter = "all" | "running" | "pending" | "done";
export type BotActivityRailTarget =
  | "toggle"
  | "files"
  | "browser"
  | "fleet"
  | "tasks"
  | "schedules"
  | "commands"
  | "connectors"
  | "systems";

export type BotActivityRailAction =
  | { readonly kind: "close" }
  | { readonly kind: "toggleVisibility" }
  | { readonly kind: "openFiles" }
  | { readonly kind: "openBrowser" }
  | { readonly kind: "openFleet" }
  | { readonly kind: "openFeature"; readonly featureSurfaceId: string };

export type ActivityRailSurfaceLike =
  | {
      readonly id: string;
      readonly kind: string;
      readonly featureSurfaceId?: string | undefined;
    }
  | null
  | undefined;

export function isActivityRailTargetActive(
  target: Exclude<BotActivityRailTarget, "toggle">,
  isRightPanelOpen: boolean,
  activeSurface: ActivityRailSurfaceLike,
): boolean {
  if (!isRightPanelOpen || !activeSurface) return false;
  switch (target) {
    case "files":
      return activeSurface.kind === "files" || activeSurface.kind === "file";
    case "browser":
      return activeSurface.kind === "preview";
    case "fleet":
      return activeSurface.kind === "fleet";
    case "tasks":
      return (
        activeSurface.kind === "feature" && activeSurface.featureSurfaceId === BOT_TASKS_SURFACE_ID
      );
    case "schedules":
      return (
        activeSurface.kind === "feature" &&
        activeSurface.featureSurfaceId === BOT_SCHEDULES_SURFACE_ID
      );
    case "commands":
      return (
        activeSurface.kind === "feature" &&
        activeSurface.featureSurfaceId === BOT_QUICK_COMMANDS_SURFACE_ID
      );
    case "connectors":
      return (
        activeSurface.kind === "feature" &&
        activeSurface.featureSurfaceId === BOT_CONNECTORS_SURFACE_ID
      );
    case "systems":
      return (
        activeSurface.kind === "feature" &&
        activeSurface.featureSurfaceId === BOT_SYSTEMS_SURFACE_ID
      );
  }
}

export function resolveActivityRailAction(
  target: BotActivityRailTarget,
  isRightPanelOpen: boolean,
  activeSurface: ActivityRailSurfaceLike,
): BotActivityRailAction {
  if (target === "toggle") {
    return isRightPanelOpen ? { kind: "close" } : { kind: "toggleVisibility" };
  }
  if (isActivityRailTargetActive(target, isRightPanelOpen, activeSurface)) {
    return { kind: "close" };
  }
  switch (target) {
    case "files":
      return { kind: "openFiles" };
    case "browser":
      return { kind: "openBrowser" };
    case "fleet":
      return { kind: "openFleet" };
    case "tasks":
      return { kind: "openFeature", featureSurfaceId: BOT_TASKS_SURFACE_ID };
    case "schedules":
      return { kind: "openFeature", featureSurfaceId: BOT_SCHEDULES_SURFACE_ID };
    case "commands":
      return { kind: "openFeature", featureSurfaceId: BOT_QUICK_COMMANDS_SURFACE_ID };
    case "connectors":
      return { kind: "openFeature", featureSurfaceId: BOT_CONNECTORS_SURFACE_ID };
    case "systems":
      return { kind: "openFeature", featureSurfaceId: BOT_SYSTEMS_SURFACE_ID };
  }
}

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
  | {
      readonly kind: "conversation";
      readonly conversationId: string;
      readonly botId?: string | undefined;
    }
  | { readonly kind: "thread"; readonly threadId: string };

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function extractTaskThreadId(task: InboxTask | undefined | null): string | null {
  return readNonEmptyString(task?.metadata?.threadId);
}

export function extractTaskConversationId(task: InboxTask | undefined | null): string | null {
  return readNonEmptyString(task?.metadata?.targetConversationId);
}

export function extractTaskSessionTarget(
  task: InboxTask | undefined | null,
): TaskSessionTarget | null {
  const metadataTargetBotId = readNonEmptyString(task?.metadata?.targetBotId);
  const assignedBotId = readNonEmptyString(task?.assignedBotId);

  const conversationId = extractTaskConversationId(task);
  if (conversationId) {
    const botId = metadataTargetBotId ?? assignedBotId;
    return { kind: "conversation", conversationId, ...(botId ? { botId } : {}) };
  }
  const threadId = extractTaskThreadId(task);
  if (threadId) {
    return { kind: "thread", threadId };
  }
  const proposal = readInboxProposal(task);
  if (proposal) {
    if (proposal.dispatchedConversationId) {
      const botId =
        readNonEmptyString(proposal.targetBotId) ?? metadataTargetBotId ?? assignedBotId;
      return {
        kind: "conversation",
        conversationId: proposal.dispatchedConversationId,
        ...(botId ? { botId } : {}),
      };
    }
    if (proposal.dispatchedThreadId) {
      return { kind: "thread", threadId: proposal.dispatchedThreadId };
    }
    const sourceConversationId = readNonEmptyString(task?.sourceConversationId);
    if (sourceConversationId) {
      return {
        kind: "conversation",
        conversationId: sourceConversationId,
        ...(assignedBotId ? { botId: assignedBotId } : {}),
      };
    }
    const sourceThreadId = readNonEmptyString(task?.metadata?.sourceThreadId);
    if (sourceThreadId) {
      return { kind: "thread", threadId: sourceThreadId };
    }
  }
  return null;
}

export function resolveOpenSessionBotId(input: {
  readonly target: Extract<TaskSessionTarget, { readonly kind: "conversation" }>;
  readonly currentBotId: string;
  readonly conversations?: ReadonlyArray<Pick<Conversation, "id" | "botId">> | undefined;
}): string {
  const explicit = readNonEmptyString(input.target.botId);
  if (explicit) return explicit;
  const matched = input.conversations?.find((c) => c.id === input.target.conversationId);
  const fromConversation = readNonEmptyString(matched?.botId);
  if (fromConversation) return fromConversation;
  return input.currentBotId;
}

export interface BotTaskStatusSummary {
  readonly runningCount: number;
  readonly activeRunningCount: number;
  readonly queuedCount: number;
  readonly needsConfirmCount: number;
  readonly pendingProposalCount: number;
  readonly completedCount: number;
  readonly finishedCount: number;
  readonly pendingTasks: ReadonlyArray<InboxTask>;
  readonly runningTasks: ReadonlyArray<InboxTask>;
  readonly inProgressTasks: ReadonlyArray<InboxTask>;
  readonly recentFinishedTasks: ReadonlyArray<InboxTask>;
  readonly hiddenFinishedCount: number;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export function filterVisibleBotTasks(
  tasks: ReadonlyArray<InboxTask>,
  options?: {
    readonly silentTaskIds?: ReadonlySet<string> | undefined;
    readonly silentOccurrenceIds?: ReadonlySet<string> | undefined;
    readonly scheduleOccurrencesById?:
      | ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>
      | undefined;
  },
): InboxTask[] {
  const baseTaskIds = options?.silentTaskIds ?? EMPTY_STRING_SET;
  const baseOccurrenceIds = options?.silentOccurrenceIds ?? EMPTY_STRING_SET;
  const hasLocalOccurrences = (options?.scheduleOccurrencesById?.size ?? 0) > 0;
  if (baseTaskIds.size === 0 && baseOccurrenceIds.size === 0 && !hasLocalOccurrences) {
    return [...tasks];
  }

  let effectiveTaskIds = baseTaskIds;
  let effectiveOccurrenceIds = baseOccurrenceIds;
  if (hasLocalOccurrences && options?.scheduleOccurrencesById) {
    const mergedTaskIds = new Set(baseTaskIds);
    const mergedOccurrenceIds = new Set(baseOccurrenceIds);
    for (const occList of options.scheduleOccurrencesById.values()) {
      for (const occ of occList) {
        if (occ.silent && occ.status === "completed") {
          if (occ.rootTaskId) mergedTaskIds.add(occ.rootTaskId);
          mergedOccurrenceIds.add(occ.id);
        }
      }
    }
    effectiveTaskIds = mergedTaskIds;
    effectiveOccurrenceIds = mergedOccurrenceIds;
  }

  return tasks.filter((task) => {
    if (isPendingInboxProposal(task)) return true;
    return !isSilentScheduleTask(task, effectiveTaskIds, effectiveOccurrenceIds);
  });
}

export function partitionBotTasksForStatusBar(
  tasks: ReadonlyArray<InboxTask>,
  pendingProposalCount = 0,
  recentFinishedLimit = RECENT_FINISHED_TASKS_LIMIT,
): BotTaskStatusSummary {
  const sorted = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const safePendingProposalCount = Math.max(0, pendingProposalCount);

  const needsConfirmTasks: InboxTask[] = [];
  const activeRunningTasks: InboxTask[] = [];
  const queuedTasks: InboxTask[] = [];
  const finishedTasks: InboxTask[] = [];
  let completedCount = 0;

  for (const task of sorted) {
    if (
      task.status === "needs_user" ||
      task.status === "approval" ||
      (task.status === "failed" && task.needsAction) ||
      isPendingInboxProposal(task)
    ) {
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
    needsConfirmCount: needsConfirmTasks.length + safePendingProposalCount,
    pendingProposalCount: safePendingProposalCount,
    completedCount,
    finishedCount: finishedTasks.length,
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

export const SCHEDULE_ALERT_DISMISSED_STORAGE_KEY = "botvis.schedule-alerts.dismissed.v1";
const MAX_DISMISSED_SCHEDULE_ALERTS = 500;

export function getBotvisScheduleAlertKey(scheduleId: string, occurrenceId: string): string {
  return `botvis:${scheduleId}:${occurrenceId}`;
}

export function getHostScheduleAlertKey(
  task: Pick<HostScheduledTaskLike, "id" | "lastRunAt" | "runCount">,
): string {
  return `host:${task.id}:${task.lastRunAt ?? String(task.runCount)}`;
}

export function collectBotScheduleAlertKeys(
  scheduleItems: ReadonlyArray<BotScheduleStatusItem>,
  hostTasks: ReadonlyArray<HostScheduledTaskLike>,
): ReadonlyArray<string> {
  const keys: string[] = [];
  for (const item of scheduleItems) {
    const latest = item.recentOccurrences[0];
    if (latest?.status === "failed") {
      keys.push(getBotvisScheduleAlertKey(item.schedule.id, latest.id));
    }
  }
  for (const task of hostTasks) {
    if (task.lastRunStatus === "failed") {
      keys.push(getHostScheduleAlertKey(task));
    }
  }
  return keys;
}

export function getUnreadBotScheduleAlertKeys(
  scheduleItems: ReadonlyArray<BotScheduleStatusItem>,
  hostTasks: ReadonlyArray<HostScheduledTaskLike>,
  dismissedKeys?: ReadonlySet<string> | undefined,
): ReadonlyArray<string> {
  const keys = collectBotScheduleAlertKeys(scheduleItems, hostTasks);
  if (!dismissedKeys || dismissedKeys.size === 0) {
    return keys;
  }
  return keys.filter((key) => !dismissedKeys.has(key));
}

export function hasBotScheduleAlert(
  scheduleItems: ReadonlyArray<BotScheduleStatusItem>,
  hostTasks: ReadonlyArray<HostScheduledTaskLike>,
  dismissedKeys?: ReadonlySet<string> | undefined,
): boolean {
  return getUnreadBotScheduleAlertKeys(scheduleItems, hostTasks, dismissedKeys).length > 0;
}

let cachedDismissedScheduleAlertKeys: ReadonlySet<string> | null = null;
const dismissedScheduleAlertListeners = new Set<() => void>();

function readStoredDismissedScheduleAlertKeys(): ReadonlySet<string> {
  if (typeof globalThis.localStorage === "undefined") {
    return new Set<string>();
  }
  try {
    const raw = globalThis.localStorage.getItem(SCHEDULE_ALERT_DISMISSED_STORAGE_KEY);
    if (!raw) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set<string>();
    const next = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry === "string" && entry.length > 0) {
        next.add(entry);
      }
    }
    return next;
  } catch {
    return new Set<string>();
  }
}

function writeStoredDismissedScheduleAlertKeys(keys: ReadonlySet<string>): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    const entries = [...keys];
    const trimmed =
      entries.length > MAX_DISMISSED_SCHEDULE_ALERTS
        ? entries.slice(-MAX_DISMISSED_SCHEDULE_ALERTS)
        : entries;
    globalThis.localStorage.setItem(SCHEDULE_ALERT_DISMISSED_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage write failures.
  }
}

export function getDismissedScheduleAlertKeysSnapshot(): ReadonlySet<string> {
  if (cachedDismissedScheduleAlertKeys === null) {
    cachedDismissedScheduleAlertKeys = readStoredDismissedScheduleAlertKeys();
  }
  return cachedDismissedScheduleAlertKeys;
}

export function dismissScheduleAlertKeys(keys: ReadonlyArray<string>): void {
  if (keys.length === 0) return;
  const current = getDismissedScheduleAlertKeysSnapshot();
  let changed = false;
  const next = new Set(current);
  for (const key of keys) {
    if (key.length > 0 && !next.has(key)) {
      next.add(key);
      changed = true;
    }
  }
  if (!changed) return;
  if (next.size > MAX_DISMISSED_SCHEDULE_ALERTS) {
    const trimmed = [...next].slice(-MAX_DISMISSED_SCHEDULE_ALERTS);
    cachedDismissedScheduleAlertKeys = new Set(trimmed);
  } else {
    cachedDismissedScheduleAlertKeys = next;
  }
  writeStoredDismissedScheduleAlertKeys(cachedDismissedScheduleAlertKeys);
  for (const listener of dismissedScheduleAlertListeners) {
    listener();
  }
}

export function subscribeDismissedScheduleAlertKeys(listener: () => void): () => void {
  dismissedScheduleAlertListeners.add(listener);
  return () => {
    dismissedScheduleAlertListeners.delete(listener);
  };
}

export function resetDismissedScheduleAlertKeysCache(): void {
  cachedDismissedScheduleAlertKeys = null;
  for (const listener of dismissedScheduleAlertListeners) {
    listener();
  }
}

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
  readonly badgeTone: "running" | "warning" | "destructive" | "muted";
  readonly badgePosition: "top-right" | "bottom-right";
  readonly active: boolean;
}

export function buildCollapsedRailTabItems(input: {
  readonly activeTab: BotTaskStatusBarTab | null;
  readonly hasBot: boolean;
  readonly taskSummary: BotTaskStatusSummary;
  readonly totalTasksCount: number;
  readonly totalScheduleCount: number;
  readonly hasScheduleAlert?: boolean | undefined;
  readonly quickCommandSummary: BotQuickCommandsStatusSummary;
}): ReadonlyArray<BotCollapsedRailTabItem> {
  // Tasks: show active running or pending confirmation count at top-right with status color.
  const taskBadgeCount =
    input.taskSummary.runningCount > 0
      ? input.taskSummary.runningCount
      : input.taskSummary.needsConfirmCount > 0
        ? input.taskSummary.needsConfirmCount
        : null;
  const taskBadgeTone: "running" | "warning" | "muted" =
    input.taskSummary.runningCount > 0
      ? "running"
      : input.taskSummary.needsConfirmCount > 0
        ? "warning"
        : "muted";

  // Schedules: default to a neutral gray count at bottom-right; reserve red solely for errors.
  const scheduleHasError = Boolean(input.hasScheduleAlert) && input.totalScheduleCount > 0;
  const scheduleBadgeTone: "destructive" | "muted" = scheduleHasError ? "destructive" : "muted";
  const scheduleBadgePosition: "top-right" | "bottom-right" = scheduleHasError
    ? "top-right"
    : "bottom-right";

  const items: BotCollapsedRailTabItem[] = [
    {
      tab: "tasks",
      badgeCount: taskBadgeCount,
      badgeTone: taskBadgeTone,
      badgePosition: "top-right",
      active: input.activeTab === "tasks",
    },
    {
      tab: "schedules",
      badgeCount: input.totalScheduleCount > 0 ? input.totalScheduleCount : null,
      badgeTone: scheduleBadgeTone,
      badgePosition: scheduleBadgePosition,
      active: input.activeTab === "schedules",
    },
  ];

  if (input.hasBot) {
    const qcHasActiveStatus =
      input.quickCommandSummary.runningCount > 0 ||
      input.quickCommandSummary.pendingProposalCount > 0;
    const qcBadgeCount =
      input.quickCommandSummary.runningCount > 0
        ? input.quickCommandSummary.runningCount
        : input.quickCommandSummary.pendingProposalCount > 0
          ? input.quickCommandSummary.pendingProposalCount
          : input.quickCommandSummary.totalCount > 0
            ? input.quickCommandSummary.totalCount
            : null;
    const qcBadgeTone: "running" | "warning" | "muted" =
      input.quickCommandSummary.runningCount > 0
        ? "running"
        : input.quickCommandSummary.pendingProposalCount > 0
          ? "warning"
          : "muted";
    items.push({
      tab: "commands",
      badgeCount: qcBadgeCount,
      badgeTone: qcBadgeTone,
      badgePosition: qcHasActiveStatus ? "top-right" : "bottom-right",
      active: input.activeTab === "commands",
    });
  }

  return items;
}
