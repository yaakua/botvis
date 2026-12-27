// @effect-diagnostics globalDate:off - Pure local-day retention window and read-timestamp helpers shared by web and mobile outside an Effect runtime.
import type { SidebarViewCategoryBadgeCounts } from "./workspaceBadges.ts";

export interface TaskRunBadgeItem {
  readonly key: string;
  readonly status: string;
  readonly needsApproval: boolean;
  readonly needsInput: boolean;
  readonly silent?: boolean | undefined;
  readonly scheduledAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly threadId: string | null;
  readonly threadLastVisitedAt: string | null;
  readonly threadUpdatedAt?: string | null | undefined;
  readonly threadLatestRunCompletedAt?: string | null | undefined;
  readonly environmentId: string | null;
}

/**
 * Returns true when a scheduled run is marked silent and has no failure or
 * pending human action (approval / input) that must override silence.
 */
export function isTaskRunSilenced(
  run: Pick<TaskRunBadgeItem, "silent" | "status" | "needsApproval" | "needsInput">,
): boolean {
  return run.silent === true && run.status !== "failed" && !run.needsApproval && !run.needsInput;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
let silentScheduleConversationIds: ReadonlySet<string> = EMPTY_STRING_SET;
let silentScheduleThreadKeys: ReadonlySet<string> = EMPTY_STRING_SET;
let silentScheduleTaskIds: ReadonlySet<string> = EMPTY_STRING_SET;
let silentScheduleOccurrenceIds: ReadonlySet<string> = EMPTY_STRING_SET;
let scheduledTaskThreadKeys: ReadonlySet<string> = EMPTY_STRING_SET;
const silentScheduleListeners = new Set<() => void>();

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function setSilentScheduleTargets(input: {
  readonly conversationIds: ReadonlySet<string>;
  readonly threadKeys: ReadonlySet<string>;
  readonly taskIds?: ReadonlySet<string> | undefined;
  readonly occurrenceIds?: ReadonlySet<string> | undefined;
  readonly scheduledTaskThreadKeys?: ReadonlySet<string> | undefined;
}): void {
  const nextTaskIds = input.taskIds ?? EMPTY_STRING_SET;
  const nextOccurrenceIds = input.occurrenceIds ?? EMPTY_STRING_SET;
  const nextScheduledThreadKeys = input.scheduledTaskThreadKeys ?? EMPTY_STRING_SET;
  const convChanged = !setsEqual(silentScheduleConversationIds, input.conversationIds);
  const threadChanged = !setsEqual(silentScheduleThreadKeys, input.threadKeys);
  const taskChanged = !setsEqual(silentScheduleTaskIds, nextTaskIds);
  const occChanged = !setsEqual(silentScheduleOccurrenceIds, nextOccurrenceIds);
  const scheduledThreadsChanged = !setsEqual(scheduledTaskThreadKeys, nextScheduledThreadKeys);
  if (!convChanged && !threadChanged && !taskChanged && !occChanged && !scheduledThreadsChanged)
    return;
  silentScheduleConversationIds =
    input.conversationIds.size === 0 ? EMPTY_STRING_SET : new Set(input.conversationIds);
  silentScheduleThreadKeys =
    input.threadKeys.size === 0 ? EMPTY_STRING_SET : new Set(input.threadKeys);
  silentScheduleTaskIds = nextTaskIds.size === 0 ? EMPTY_STRING_SET : new Set(nextTaskIds);
  silentScheduleOccurrenceIds =
    nextOccurrenceIds.size === 0 ? EMPTY_STRING_SET : new Set(nextOccurrenceIds);
  scheduledTaskThreadKeys =
    nextScheduledThreadKeys.size === 0 ? EMPTY_STRING_SET : new Set(nextScheduledThreadKeys);
  for (const listener of silentScheduleListeners) {
    listener();
  }
}

export function getSilentScheduleConversationIds(): ReadonlySet<string> {
  return silentScheduleConversationIds;
}

export function getScheduledTaskThreadKeys(): ReadonlySet<string> {
  return scheduledTaskThreadKeys;
}

export function getSilentScheduleTaskIds(): ReadonlySet<string> {
  return silentScheduleTaskIds;
}

export function getSilentScheduleOccurrenceIds(): ReadonlySet<string> {
  return silentScheduleOccurrenceIds;
}

export function isSilentScheduleThreadKey(threadKey: string): boolean {
  return silentScheduleThreadKeys.has(threadKey);
}

export function isSilentScheduleTask(
  task: {
    readonly id: string;
    readonly status: string;
    readonly needsAction?: boolean | undefined;
    readonly occurrenceId?: string | null | undefined;
  },
  silentTaskIds: ReadonlySet<string>,
  silentOccurrenceIds?: ReadonlySet<string> | undefined,
): boolean {
  if (
    task.status === "failed" ||
    task.status === "needs_user" ||
    task.status === "approval" ||
    task.needsAction === true
  ) {
    return false;
  }
  if (silentTaskIds.has(task.id)) return true;
  if (task.occurrenceId && silentOccurrenceIds?.has(task.occurrenceId)) return true;
  return false;
}

export function subscribeSilentScheduleTargets(listener: () => void): () => void {
  silentScheduleListeners.add(listener);
  return () => {
    silentScheduleListeners.delete(listener);
  };
}

export type TaskRunLocalReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | {
      readonly mode: "unread";
      readonly targetActivityAt: string;
      readonly markedAt?: string | undefined;
    };

export const TASK_RUN_RETENTION_DAYS = 7;

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function getTaskRunRetentionCutoffMs(
  now: Date = new Date(),
  retentionDays: number = TASK_RUN_RETENTION_DAYS,
): number {
  const safeDays = Math.max(1, Math.floor(retentionDays));
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (safeDays - 1)).getTime();
}

export function isTaskRunWithinRetentionWindow(
  run: Pick<
    TaskRunBadgeItem,
    "status" | "needsApproval" | "needsInput" | "scheduledAt" | "startedAt" | "completedAt"
  >,
  now: Date = new Date(),
  retentionDays: number = TASK_RUN_RETENTION_DAYS,
): boolean {
  if (run.needsApproval || run.needsInput || run.status === "running" || run.status === "pending") {
    return true;
  }
  const runTimeMs = Math.max(
    parseIsoMs(run.completedAt),
    parseIsoMs(run.startedAt),
    parseIsoMs(run.scheduledAt),
  );
  if (runTimeMs <= 0) return false;
  return runTimeMs >= getTaskRunRetentionCutoffMs(now, retentionDays);
}

export function getTaskRunActivityAt(
  run: Pick<TaskRunBadgeItem, "completedAt" | "startedAt" | "scheduledAt">,
): string {
  return run.completedAt ?? run.startedAt ?? run.scheduledAt;
}

export function isTaskRunUnread(
  run: Pick<
    TaskRunBadgeItem,
    | "status"
    | "silent"
    | "completedAt"
    | "startedAt"
    | "scheduledAt"
    | "threadLastVisitedAt"
    | "threadUpdatedAt"
    | "threadLatestRunCompletedAt"
  > & {
    readonly needsApproval?: boolean | undefined;
    readonly needsInput?: boolean | undefined;
  },
  options?: {
    readonly localOverride?: TaskRunLocalReadOverride | null | undefined;
    readonly localThreadLastVisitedAt?: string | null | undefined;
  },
): boolean {
  if (
    isTaskRunSilenced({
      silent: run.silent,
      status: run.status,
      needsApproval: run.needsApproval ?? false,
      needsInput: run.needsInput ?? false,
    })
  ) {
    return false;
  }
  if (run.status === "running" || run.status === "pending" || run.status === "skipped") {
    return false;
  }
  const activityAt = getTaskRunActivityAt(run);
  const activityMs = Date.parse(activityAt);
  if (Number.isNaN(activityMs)) {
    return false;
  }
  const candidates = [run.threadLastVisitedAt, options?.localThreadLastVisitedAt];
  let latestVisitedMs = -Infinity;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms) && ms > latestVisitedMs) {
      latestVisitedMs = ms;
    }
  }
  const localOverride = options?.localOverride ?? null;
  if (localOverride) {
    if (localOverride.mode === "unread") {
      if (localOverride.targetActivityAt === activityAt) {
        if (localOverride.markedAt) {
          const markedMs = Date.parse(localOverride.markedAt);
          if (!Number.isNaN(markedMs) && latestVisitedMs > markedMs) {
            return false;
          }
        }
        return true;
      }
    } else {
      const overrideMs = Date.parse(localOverride.readAt);
      if (!Number.isNaN(overrideMs) && overrideMs >= activityMs) {
        return false;
      }
    }
  }
  if (latestVisitedMs !== -Infinity) {
    if (latestVisitedMs >= activityMs) {
      return false;
    }
    // Reading a scheduled conversation inside Bot View records thread.lastVisitedAt
    // at the thread's own updatedAt, while ScheduleOccurrence.completedAt is persisted
    // slightly afterwards. Once the visit watermark catches up to the thread's latest
    // activity at or after this run started, the run has been read.
    const threadActivityMs = Math.max(
      parseIsoMs(run.threadUpdatedAt),
      parseIsoMs(run.threadLatestRunCompletedAt),
    );
    const runStartMs = parseIsoMs(run.startedAt) || parseIsoMs(run.scheduledAt);
    if (
      threadActivityMs > 0 &&
      latestVisitedMs >= threadActivityMs &&
      (runStartMs <= 0 || latestVisitedMs >= runStartMs)
    ) {
      return false;
    }
    return true;
  }
  return true;
}

export function countTaskRunBadgeCounts(
  runs: readonly TaskRunBadgeItem[],
  options?: {
    readonly localRunReadState: Readonly<Record<string, TaskRunLocalReadOverride>>;
    readonly threadLastVisitedAtById?: Readonly<Record<string, string>>;
  },
): SidebarViewCategoryBadgeCounts {
  let pendingApproval = 0;
  let running = 0;
  let unread = 0;
  for (const run of runs) {
    if (run.needsApproval || run.needsInput) {
      pendingApproval += 1;
      continue;
    }
    if (isTaskRunSilenced(run)) {
      continue;
    }
    if (run.status === "running" || run.status === "pending") {
      running += 1;
      continue;
    }
    const localThreadLastVisitedAt =
      run.threadId && run.environmentId
        ? options?.threadLastVisitedAtById?.[`${run.environmentId}:${run.threadId}`]
        : undefined;
    if (
      isTaskRunUnread(run, {
        localOverride: options?.localRunReadState[run.key],
        localThreadLastVisitedAt,
      })
    ) {
      unread += 1;
    }
  }
  return { pendingApproval, running, unread };
}

export function collectClearableUnreadTaskRuns<T extends TaskRunBadgeItem>(
  runs: readonly T[],
  options?: {
    readonly localRunReadState?: Readonly<Record<string, TaskRunLocalReadOverride>> | undefined;
    readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  },
): T[] {
  const clearable: T[] = [];
  for (const run of runs) {
    if (run.needsApproval || run.needsInput) continue;
    const localThreadLastVisitedAt =
      run.threadId && run.environmentId
        ? options?.threadLastVisitedAtById?.[`${run.environmentId}:${run.threadId}`]
        : undefined;
    if (
      isTaskRunUnread(run, {
        localOverride: options?.localRunReadState?.[run.key],
        localThreadLastVisitedAt,
      })
    ) {
      clearable.push(run);
    }
  }
  return clearable;
}

export interface TaskRunThreadVisit {
  readonly environmentId: string;
  readonly threadId: string;
  readonly visitedAt: string;
}

export interface TaskRunThreadUnreadRevert {
  readonly environmentId: string;
  readonly threadId: string;
  readonly activityAt: string;
}

export function buildTaskRunsReadBatch(
  runs: readonly Pick<
    TaskRunBadgeItem,
    "key" | "completedAt" | "startedAt" | "scheduledAt" | "threadId" | "environmentId"
  >[],
  nowMs: number = Date.now(),
): {
  readonly readOverrides: Readonly<Record<string, TaskRunLocalReadOverride>>;
  readonly threadVisits: ReadonlyArray<TaskRunThreadVisit>;
} {
  const readOverrides: Record<string, TaskRunLocalReadOverride> = {};
  const threadVisitsByKey = new Map<string, TaskRunThreadVisit>();

  for (const run of runs) {
    const activityAt = getTaskRunActivityAt(run);
    const activityMs = Date.parse(activityAt);
    const readAtIso = new Date(
      !Number.isNaN(activityMs) ? Math.max(nowMs, activityMs) : nowMs,
    ).toISOString();
    readOverrides[run.key] = { mode: "read", readAt: readAtIso };

    if (run.threadId && run.environmentId) {
      const scopedKey = `${run.environmentId}:${run.threadId}`;
      const existing = threadVisitsByKey.get(scopedKey);
      if (!existing || Date.parse(readAtIso) > Date.parse(existing.visitedAt)) {
        threadVisitsByKey.set(scopedKey, {
          environmentId: run.environmentId,
          threadId: run.threadId,
          visitedAt: readAtIso,
        });
      }
    }
  }

  return {
    readOverrides,
    threadVisits: [...threadVisitsByKey.values()],
  };
}

export function buildUndoClearTaskRunsBatch(
  clearedRuns: readonly Pick<
    TaskRunBadgeItem,
    "key" | "completedAt" | "startedAt" | "scheduledAt" | "threadId" | "environmentId"
  >[],
  previousOverrides: Readonly<Record<string, TaskRunLocalReadOverride | undefined>>,
  undoAtMs: number = Date.now(),
): {
  readonly restoredOverrides: Readonly<Record<string, TaskRunLocalReadOverride | undefined>>;
  readonly threadUnreads: ReadonlyArray<TaskRunThreadUnreadRevert>;
} {
  const restoredOverrides: Record<string, TaskRunLocalReadOverride | undefined> = {};
  const threadUnreadsByKey = new Map<string, TaskRunThreadUnreadRevert>();
  const maxThreadActivityMs = new Map<string, number>();

  for (const run of clearedRuns) {
    if (!run.threadId || !run.environmentId) continue;
    const scopedKey = `${run.environmentId}:${run.threadId}`;
    const activityMs = Date.parse(getTaskRunActivityAt(run));
    if (!Number.isNaN(activityMs)) {
      const prev = maxThreadActivityMs.get(scopedKey) ?? -Infinity;
      if (activityMs > prev) {
        maxThreadActivityMs.set(scopedKey, activityMs);
      }
    }
  }

  for (const run of clearedRuns) {
    const activityAt = getTaskRunActivityAt(run);
    if (run.threadId && run.environmentId) {
      const scopedKey = `${run.environmentId}:${run.threadId}`;
      const activityMs = Date.parse(activityAt);
      const threadMaxMs = maxThreadActivityMs.get(scopedKey) ?? -Infinity;
      const markedMs = Math.max(
        undoAtMs,
        Number.isNaN(activityMs) ? -Infinity : activityMs,
        threadMaxMs,
      );
      restoredOverrides[run.key] = {
        mode: "unread",
        targetActivityAt: activityAt,
        markedAt: new Date(markedMs).toISOString(),
      };
      const existing = threadUnreadsByKey.get(scopedKey);
      if (!existing || Date.parse(activityAt) > Date.parse(existing.activityAt)) {
        threadUnreadsByKey.set(scopedKey, {
          environmentId: run.environmentId,
          threadId: run.threadId,
          activityAt,
        });
      }
    } else {
      restoredOverrides[run.key] = previousOverrides[run.key];
    }
  }

  return {
    restoredOverrides,
    threadUnreads: [...threadUnreadsByKey.values()],
  };
}
