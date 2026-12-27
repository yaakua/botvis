// @effect-diagnostics globalDate:off - Badge count helpers run in client atom subscriptions outside an Effect runtime.
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";
import {
  effectiveSnoozed,
  hasQueuedTurnStart,
  isThreadWokeUnseen,
  threadWokeAt,
} from "./threadSettled.ts";

export type ThreadAttentionCategory = "attention" | "running" | "unread" | "idle";

export type ThreadAttentionPriorityOrder = "attention_running_unread" | "attention_unread_running";

export interface ThreadAttentionBadgeSummary {
  readonly attentionCount: number;
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly totalBadgeCount: number;
}

export type ThreadAttentionInput = Pick<
  EnvironmentThreadShell,
  | "archivedAt"
  | "deletedAt"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "interactionMode"
  | "latestRun"
  | "pendingSubagentRequest"
  | "runtime"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "lastVisitedAt"
      | "latestUserMessageAt"
      | "limitRecovery"
      | "lineage"
      | "pendingGuestMessageCount"
      | "settledAt"
      | "settledOverride"
      | "sidebarHidden"
      | "snoozedAt"
      | "snoozedUntil"
    >
  >;

const ACTIVE_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

function isListedForAttentionBadge(thread: ThreadAttentionInput): boolean {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
  if (thread.sidebarHidden === true) return false;
  if (thread.lineage?.relationshipToParent === "subagent" || thread.lineage?.sideChat === true) {
    return false;
  }
  return true;
}

function hasScheduledLimitAutoResume(thread: ThreadAttentionInput, nowMs: number): boolean {
  if (thread.runtime?.status !== "failed" || thread.runtime.lastErrorClass !== "usage_limit") {
    return false;
  }
  const recovery = thread.limitRecovery;
  const runId = thread.latestRun?.runId;
  const resetAt = thread.runtime.usageLimitResetAt;
  if (
    recovery?.autoResume !== true ||
    !runId ||
    recovery.runId !== runId ||
    !resetAt ||
    recovery.resetAt !== resetAt
  ) {
    return false;
  }
  const resetAtMs = Date.parse(resetAt);
  return Number.isFinite(resetAtMs) && resetAtMs > nowMs;
}

function threadHasUnseenFailure(
  thread: ThreadAttentionInput,
  lastVisitedAt: string | null | undefined,
): boolean {
  if (thread.runtime?.status !== "failed") return false;
  if (!lastVisitedAt) return true;
  const visitedAtMs = Date.parse(lastVisitedAt);
  if (Number.isNaN(visitedAtMs)) return true;
  const failedAtIso =
    thread.latestRun?.status === "failed"
      ? (thread.latestRun.completedAt ??
        thread.latestRun.startedAt ??
        thread.latestRun.requestedAt ??
        thread.runtime.updatedAt)
      : thread.runtime.updatedAt;
  const failedAtMs = failedAtIso ? Date.parse(failedAtIso) : Number.NaN;
  if (Number.isNaN(failedAtMs)) return false;
  return failedAtMs > visitedAtMs;
}

function threadHasUnreadCompletion(
  thread: Pick<ThreadAttentionInput, "latestRun" | "lastVisitedAt">,
  lastVisitedAt: string | null | undefined = thread.lastVisitedAt,
): boolean {
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return false;
  if (thread.latestRun?.status !== "completed") return false;
  const completedAtMs = Date.parse(completedAt);
  if (Number.isNaN(completedAtMs)) return false;
  if (!lastVisitedAt) return false;
  const lastVisitedAtMs = Date.parse(lastVisitedAt);
  if (Number.isNaN(lastVisitedAtMs)) return true;
  return completedAtMs > lastVisitedAtMs;
}

function threadHasUnreadWake(
  thread: ThreadAttentionInput,
  options?: {
    readonly now?: string | undefined;
    readonly lastVisitedAt?: string | null | undefined;
  },
): boolean {
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") {
    return false;
  }
  const now = options?.now ?? new Date().toISOString();
  const wokeAt = threadWokeAt(thread, { now });
  if (wokeAt === null) return false;
  return isThreadWokeUnseen({
    wokeAt,
    settled: false,
    lastVisitedAt: options?.lastVisitedAt ?? thread.lastVisitedAt,
    latestRunCompletedAt: thread.latestRun?.completedAt ?? null,
  });
}

function isThreadRunningForBadge(thread: ThreadAttentionInput, now: string): boolean {
  if (isThreadWorking(thread)) return true;
  if (thread.runtime !== null && ACTIVE_STATUSES.has(thread.runtime.status)) return true;
  const latestRunStatus = thread.latestRun?.status;
  if (latestRunStatus !== undefined && ACTIVE_STATUSES.has(latestRunStatus)) return true;
  return hasQueuedTurnStart(thread, { now });
}

/**
 * Classifies a thread for cross-client badge counting.
 * Attention states (approval, input, guest request, unseen usage limit or failure) take precedence
 * over running so a thread blocked on user input is never hidden from the badge.
 */
export function resolveThreadAttentionCategory(
  thread: ThreadAttentionInput,
  options?: {
    readonly now?: string | undefined;
    readonly lastVisitedAt?: string | null | undefined;
  },
): ThreadAttentionCategory {
  const now = options?.now ?? new Date().toISOString();
  const nowMs = Date.parse(now);
  const snoozed = effectiveSnoozed(thread, { now });
  const hasPendingApprovalOrInput =
    thread.hasPendingApprovals ||
    thread.pendingSubagentRequest === "approval" ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest === "user_input";
  if (hasPendingApprovalOrInput && !snoozed) {
    return "attention";
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return "attention";
  }
  if (isThreadRunningForBadge(thread, now)) {
    return "running";
  }
  if (thread.settledOverride === "settled" || snoozed) {
    return "idle";
  }
  if (Number.isFinite(nowMs) && hasScheduledLimitAutoResume(thread, nowMs)) {
    return "idle";
  }
  const lastVisitedAt =
    options && "lastVisitedAt" in options ? options.lastVisitedAt : thread.lastVisitedAt;
  if (threadHasUnseenFailure(thread, lastVisitedAt)) {
    return "attention";
  }
  if (
    threadHasUnreadCompletion(thread, lastVisitedAt) ||
    threadHasUnreadWake(thread, { now, lastVisitedAt })
  ) {
    return "unread";
  }
  return "idle";
}

export function threadAttentionPriorityRank(
  category: ThreadAttentionCategory,
  order: ThreadAttentionPriorityOrder = "attention_running_unread",
): number {
  if (order === "attention_unread_running") {
    switch (category) {
      case "attention":
        return 0;
      case "unread":
        return 1;
      case "running":
        return 2;
      case "idle":
        return 3;
    }
  }
  switch (category) {
    case "attention":
      return 0;
    case "running":
      return 1;
    case "unread":
      return 2;
    case "idle":
      return 3;
  }
}

export function resolveThreadAttentionPriorityRank(
  thread: ThreadAttentionInput,
  options?: {
    readonly now?: string | undefined;
    readonly lastVisitedAt?: string | null | undefined;
    readonly priorityOrder?: ThreadAttentionPriorityOrder | undefined;
  },
): number {
  return threadAttentionPriorityRank(
    resolveThreadAttentionCategory(thread, options),
    options?.priorityOrder,
  );
}

/**
 * Orders threads by attention priority (default `attention` -> `running` -> `unread` -> `idle`,
 * or `attention` -> `unread` -> `running` -> `idle` when `priorityOrder: "attention_unread_running"`)
 * so read/idle threads never sit above sessions that need attention, are unread, or are running.
 */
export function sortThreadsByAttentionPriority<T extends ThreadAttentionInput>(
  threads: readonly T[],
  options?: {
    readonly now?: string | undefined;
    readonly resolveLastVisitedAt?: ((thread: T) => string | null | undefined) | undefined;
    readonly priorityOrder?: ThreadAttentionPriorityOrder | undefined;
    readonly sortBucket?: ((bucket: readonly T[]) => readonly T[]) | undefined;
  },
): T[] {
  if (threads.length < 2) return [...threads];
  const buckets: [T[], T[], T[], T[]] = [[], [], [], []];
  for (const thread of threads) {
    const rank = resolveThreadAttentionPriorityRank(
      thread,
      options?.resolveLastVisitedAt
        ? {
            now: options.now,
            lastVisitedAt: options.resolveLastVisitedAt(thread),
            priorityOrder: options.priorityOrder,
          }
        : { now: options?.now, priorityOrder: options?.priorityOrder },
    );
    buckets[rank]!.push(thread);
  }
  const sortBucket = options?.sortBucket;
  if (!sortBucket) {
    return [...buckets[0], ...buckets[1], ...buckets[2], ...buckets[3]];
  }
  return [
    ...sortBucket(buckets[0]),
    ...sortBucket(buckets[1]),
    ...sortBucket(buckets[2]),
    ...sortBucket(buckets[3]),
  ];
}

/**
 * Computes the unified cross-client badge count (`attentionCount + unreadCount`) across
 * non-archived, listed threads.
 */
export function summarizeThreadAttentionBadge<T extends ThreadAttentionInput>(
  threads: ReadonlyArray<T>,
  options?: {
    readonly now?: string | undefined;
    readonly resolveLastVisitedAt?: (thread: T) => string | null | undefined;
  },
): ThreadAttentionBadgeSummary {
  let attentionCount = 0;
  let unreadCount = 0;
  let runningCount = 0;
  const now = options?.now ?? new Date().toISOString();

  for (const thread of threads) {
    if (!isListedForAttentionBadge(thread)) continue;
    const lastVisitedAt = options?.resolveLastVisitedAt
      ? options.resolveLastVisitedAt(thread)
      : thread.lastVisitedAt;
    const category = resolveThreadAttentionCategory(thread, { now, lastVisitedAt });
    if (category === "attention") {
      attentionCount += 1;
    } else if (category === "unread") {
      unreadCount += 1;
    } else if (category === "running") {
      runningCount += 1;
    }
  }

  return {
    attentionCount,
    unreadCount,
    runningCount,
    totalBadgeCount: attentionCount + unreadCount,
  };
}
