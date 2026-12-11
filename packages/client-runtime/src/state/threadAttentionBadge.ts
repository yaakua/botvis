// @effect-diagnostics globalDate:off - Badge count helpers run in client atom subscriptions outside an Effect runtime.
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { hasUnseenRunFailure, isThreadWokeUnseen, threadWokeAt } from "./threadSettled.ts";

export type ThreadAttentionCategory = "attention" | "running" | "unread" | "idle";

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

function threadNeedsUserAttention(
  thread: ThreadAttentionInput,
  lastVisitedAt: string | null | undefined = thread.lastVisitedAt,
): boolean {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return true;
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return true;
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return true;
  }
  if (thread.runtime?.status === "failed") {
    if (thread.runtime.lastErrorClass === "usage_limit") {
      return true;
    }
    if (thread.latestRun?.status !== "failed") {
      return true;
    }
    return hasUnseenRunFailure({ latestRun: thread.latestRun, lastVisitedAt });
  }
  return false;
}

function threadHasUnreadCompletion(
  thread: Pick<ThreadAttentionInput, "latestRun" | "lastVisitedAt">,
  lastVisitedAt: string | null | undefined = thread.lastVisitedAt,
): boolean {
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return false;
  const status = thread.latestRun?.status;
  if (status === "interrupted" || status === "cancelled") return false;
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

function isThreadRunningForBadge(thread: ThreadAttentionInput): boolean {
  if (isThreadWorking(thread)) return true;
  if (thread.runtime !== null && ACTIVE_STATUSES.has(thread.runtime.status)) return true;
  const latestRunStatus = thread.latestRun?.status;
  return latestRunStatus !== undefined && ACTIVE_STATUSES.has(latestRunStatus);
}

/**
 * Classifies a thread for cross-client badge counting.
 * Attention states (approval, input, guest request, usage limit, unseen failure) take precedence
 * over running so a thread blocked on user input is never hidden from the badge.
 */
export function resolveThreadAttentionCategory(
  thread: ThreadAttentionInput,
  options?: {
    readonly now?: string | undefined;
    readonly lastVisitedAt?: string | null | undefined;
  },
): ThreadAttentionCategory {
  const lastVisitedAt =
    options && "lastVisitedAt" in options ? options.lastVisitedAt : thread.lastVisitedAt;
  if (threadNeedsUserAttention(thread, lastVisitedAt)) {
    return "attention";
  }
  if (isThreadRunningForBadge(thread)) {
    return "running";
  }
  if (
    threadHasUnreadCompletion(thread, lastVisitedAt) ||
    threadHasUnreadWake(thread, { now: options?.now, lastVisitedAt })
  ) {
    return "unread";
  }
  return "idle";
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
