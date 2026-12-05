import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import {
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
  type SidebarThreadStatus,
} from "../components/Sidebar.logic";

export type SidebarThreadFilterMode = "focus" | "running" | "attention" | "all";

export const DEFAULT_SIDEBAR_THREAD_FILTER_MODE: SidebarThreadFilterMode = "focus";

export const SIDEBAR_THREAD_FILTER_STORAGE_KEY = "botvis:sidebar-thread-filter";

export type SidebarThreadListMode = "projects" | "sessions";

export const DEFAULT_SIDEBAR_THREAD_LIST_MODE: SidebarThreadListMode = "projects";

export const SIDEBAR_THREAD_LIST_MODE_STORAGE_KEY = "botvis:sidebar-thread-list-mode";

export type SidebarThreadSortMode = "recent" | "status" | "created" | "title";

export const DEFAULT_SIDEBAR_THREAD_SORT_MODE: SidebarThreadSortMode = "recent";

export const SIDEBAR_THREAD_SORT_MODE_STORAGE_KEY = "botvis:sidebar-thread-sort-mode";

/** How many recent idle threads stay visible by default in Focus mode. */
export const FOCUS_RECENT_THREAD_LIMIT = 8;

export interface SidebarThreadFilterClassification {
  readonly status: SidebarThreadStatus;
  readonly isRunning: boolean;
  readonly needsAttention: boolean;
  readonly isUnread: boolean;
}

export interface SidebarThreadFilterCounts {
  readonly total: number;
  readonly running: number;
  readonly attention: number;
}

export function classifySidebarThreadFilterState(
  thread: Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "pendingGuestMessageCount"
    | "runtime"
    | "blockedOnThreadWait"
    | "lastVisitedAt"
    | "latestRun"
    | "interactionMode"
    | "hasActionableProposedPlan"
  >,
  localLastVisitedAt: string | undefined,
): SidebarThreadFilterClassification {
  const status = resolveSidebarThreadStatus(thread);
  const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);
  const isUnread = hasUnseenCompletion({ ...thread, lastVisitedAt });
  const isRunning = status === "preparing" || status === "working" || status === "waiting";
  const needsAttention =
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited" ||
    isUnread;
  return { status, isRunning, needsAttention, isUnread };
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function statusSortRank(classification: SidebarThreadFilterClassification): number {
  if (classification.isRunning) return 0;
  if (classification.needsAttention) return 1;
  return 2;
}

export function sortSidebarThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  sortMode: SidebarThreadSortMode,
  classifications: ReadonlyMap<string, SidebarThreadFilterClassification>,
): ReadonlyArray<T> {
  if (sortMode === "recent" || threads.length <= 1) return threads;
  return [...threads].sort((left, right) => {
    if (sortMode === "status") {
      const leftKey = scopedThreadKey(scopeThreadRef(left.environmentId, left.id));
      const rightKey = scopedThreadKey(scopeThreadRef(right.environmentId, right.id));
      const leftRank = statusSortRank(classifications.get(leftKey)!);
      const rightRank = statusSortRank(classifications.get(rightKey)!);
      return leftRank - rightRank;
    }
    if (sortMode === "created") {
      return parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    }
    return left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  });
}

export function filterSidebarThreads<T extends EnvironmentThreadShell>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly mode: SidebarThreadFilterMode;
  readonly sortMode?: SidebarThreadSortMode;
  readonly localLastVisitedAtById: Readonly<Record<string, string | undefined>>;
  readonly routeRowThreadKey: string | null;
  readonly retainedThreadKeys: ReadonlySet<string>;
  readonly selectedThreadKeys: ReadonlySet<string>;
  readonly recentLimit?: number;
}): {
  readonly threads: ReadonlyArray<T>;
  readonly hiddenCount: number;
  readonly counts: SidebarThreadFilterCounts;
} {
  const recentLimit = input.recentLimit ?? FOCUS_RECENT_THREAD_LIMIT;
  const sortMode = input.sortMode ?? DEFAULT_SIDEBAR_THREAD_SORT_MODE;
  let running = 0;
  let attention = 0;
  const classifications = new Map<string, SidebarThreadFilterClassification>();

  for (const thread of input.threads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const classified = classifySidebarThreadFilterState(thread, input.localLastVisitedAtById[key]);
    classifications.set(key, classified);
    if (classified.isRunning) running += 1;
    if (classified.needsAttention) attention += 1;
  }

  const counts: SidebarThreadFilterCounts = {
    total: input.threads.length,
    running,
    attention,
  };

  if (input.mode === "all") {
    return {
      threads: sortSidebarThreads(input.threads, sortMode, classifications),
      hiddenCount: 0,
      counts,
    };
  }

  let recentBudget = recentLimit;
  const filtered: T[] = [];

  for (const thread of input.threads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const classified = classifications.get(key)!;
    const isSticky =
      key === input.routeRowThreadKey ||
      input.retainedThreadKeys.has(key) ||
      input.selectedThreadKeys.has(key);

    if (input.mode === "running") {
      if (classified.isRunning || isSticky) filtered.push(thread);
      continue;
    }

    if (input.mode === "attention") {
      if (classified.needsAttention || isSticky) filtered.push(thread);
      continue;
    }

    // Focus mode: running, needs attention, pinned, sticky viewed/handled, plus top N recent.
    if (classified.isRunning || classified.needsAttention || thread.pinnedAt != null || isSticky) {
      filtered.push(thread);
      continue;
    }
    if (recentBudget > 0) {
      recentBudget -= 1;
      filtered.push(thread);
    }
  }

  return {
    threads: sortSidebarThreads(filtered, sortMode, classifications),
    hiddenCount: Math.max(0, input.threads.length - filtered.length),
    counts,
  };
}
