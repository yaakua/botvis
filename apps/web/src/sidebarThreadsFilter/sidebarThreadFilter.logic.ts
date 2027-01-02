import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  compareStableProjectOrder,
  compareStableProjectSessionOrder,
  type SessionCenterCounts,
} from "@t3tools/client-runtime/state/session-center";
import { threadAttentionPriorityRank } from "@t3tools/client-runtime/state/thread-attention-badge";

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

/** How many recent idle threads stay visible per project by default in Focus mode. */
export const FOCUS_RECENT_THREAD_LIMIT = 8;

export interface SidebarThreadFilterClassification {
  readonly status: SidebarThreadStatus;
  readonly isAwaitingAction: boolean;
  readonly isRunning: boolean;
  readonly needsAttention: boolean;
  readonly isUnread: boolean;
}

export interface SidebarThreadFilterCounts {
  readonly total: number;
  readonly running: number;
  readonly attention: number;
  readonly awaitingAction: number;
  readonly unread: number;
}

export type SidebarAttentionBadgeTone = "warning" | "success";

export function resolveAttentionBadgeTone(
  counts: Pick<SidebarThreadFilterCounts, "awaitingAction" | "unread">,
): SidebarAttentionBadgeTone {
  return counts.awaitingAction === 0 && counts.unread > 0 ? "success" : "warning";
}

function isFailureUnseen(
  completedAt: string | null | undefined,
  lastVisitedAt: string | undefined,
): boolean {
  if (!lastVisitedAt) return true;
  const visitedMs = Date.parse(lastVisitedAt);
  if (Number.isNaN(visitedMs)) return true;
  if (!completedAt) return false;
  const completedMs = Date.parse(completedAt);
  if (Number.isNaN(completedMs)) return false;
  return completedMs > visitedMs;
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
  const isFailureNeedingAttention =
    (status === "failed" || status === "limited") &&
    isFailureUnseen(thread.latestRun?.completedAt, lastVisitedAt);
  const isAwaitingAction =
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    isFailureNeedingAttention;
  const needsAttention = isAwaitingAction || isUnread;
  return { status, isAwaitingAction, isRunning, needsAttention, isUnread };
}

/**
 * Counts active sidebar threads under mutually exclusive priority
 * (`attention` > `running` > `unread`), matching Session Center counts.
 */
export function computeSidebarProjectStatusCounts<
  T extends Pick<
    EnvironmentThreadShell,
    | "environmentId"
    | "id"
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
>(
  threads: ReadonlyArray<T>,
  localLastVisitedAtById: Readonly<Record<string, string | undefined>>,
): Pick<SessionCenterCounts, "attentionCount" | "runningCount" | "unreadCount"> {
  let attentionCount = 0;
  let runningCount = 0;
  let unreadCount = 0;
  for (const thread of threads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const classified = classifySidebarThreadFilterState(thread, localLastVisitedAtById[key]);
    if (classified.isAwaitingAction) {
      attentionCount += 1;
    } else if (classified.isRunning) {
      runningCount += 1;
    } else if (classified.isUnread) {
      unreadCount += 1;
    }
  }
  return { attentionCount, runningCount, unreadCount };
}

function parseTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function statusSortRank(classification: SidebarThreadFilterClassification): number {
  if (classification.isAwaitingAction) return threadAttentionPriorityRank("attention");
  if (classification.isRunning) return threadAttentionPriorityRank("running");
  if (classification.isUnread) return threadAttentionPriorityRank("unread");
  return threadAttentionPriorityRank("idle");
}

function isPriorityClassification(classification: SidebarThreadFilterClassification): boolean {
  return classification.isAwaitingAction || classification.isRunning || classification.isUnread;
}

export function sortSidebarProjectThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  localLastVisitedAtById: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<T> {
  if (threads.length <= 1) return threads;
  const priorityByKey = new Map<string, boolean>();
  for (const thread of threads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    priorityByKey.set(
      key,
      isPriorityClassification(
        classifySidebarThreadFilterState(thread, localLastVisitedAtById[key]),
      ),
    );
  }
  return [...threads].sort((left, right) => {
    const leftKey = scopedThreadKey(scopeThreadRef(left.environmentId, left.id));
    const rightKey = scopedThreadKey(scopeThreadRef(right.environmentId, right.id));
    return compareStableProjectSessionOrder(
      {
        isPriority: priorityByKey.get(leftKey) === true,
        createdAt: left.createdAt,
        fallbackTimestamp: left.updatedAt,
        id: leftKey,
      },
      {
        isPriority: priorityByKey.get(rightKey) === true,
        createdAt: right.createdAt,
        fallbackTimestamp: right.updatedAt,
        id: rightKey,
      },
    );
  });
}

export function sortSidebarThreads<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  sortMode: SidebarThreadSortMode,
  classifications: ReadonlyMap<string, SidebarThreadFilterClassification>,
): ReadonlyArray<T> {
  if (threads.length <= 1) return threads;
  if (sortMode === "recent") {
    const rankOf = (thread: T): number => {
      if (thread.pinnedAt != null) return -1;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const classified = classifications.get(key);
      return classified ? statusSortRank(classified) : 3;
    };
    return threads
      .map((thread, index) => ({ thread, index, rank: rankOf(thread) }))
      .sort((left, right) => left.rank - right.rank || left.index - right.index)
      .map(({ thread }) => thread);
  }
  return [...threads].sort((left, right) => {
    if (sortMode === "status") {
      const leftKey = scopedThreadKey(scopeThreadRef(left.environmentId, left.id));
      const rightKey = scopedThreadKey(scopeThreadRef(right.environmentId, right.id));
      const leftRank = statusSortRank(classifications.get(leftKey)!);
      const rightRank = statusSortRank(classifications.get(rightKey)!);
      if (leftRank !== rightRank) return leftRank - rightRank;
      return parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    }
    if (sortMode === "created") {
      return parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    }
    return left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  });
}

export function sortSidebarProjectFolders<
  TGroup extends {
    readonly projectKey?: string | undefined;
    readonly displayName: string;
    readonly archived?: boolean;
    readonly createdAt?: string | undefined;
  },
  TThread extends EnvironmentThreadShell,
  TFolder extends {
    readonly group: TGroup;
    readonly threads: ReadonlyArray<TThread>;
  },
>(
  folders: ReadonlyArray<TFolder>,
  sortMode: SidebarThreadSortMode,
  localLastVisitedAtById: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<TFolder> {
  if (folders.length <= 1) return folders;

  const indexed = folders.map((folder, index) => {
    let hasPriority = false;
    let newestCreatedMs = parseTimestamp(folder.group.createdAt);
    for (const thread of folder.threads) {
      if (sortMode === "recent" || sortMode === "status") {
        if (!hasPriority) {
          const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
          const classified = classifySidebarThreadFilterState(thread, localLastVisitedAtById[key]);
          if (isPriorityClassification(classified)) {
            hasPriority = true;
          }
        }
      } else if (sortMode === "created") {
        const createdMs = parseTimestamp(thread.createdAt);
        if (createdMs > newestCreatedMs) newestCreatedMs = createdMs;
      }
    }
    return { folder, index, hasPriority, newestCreatedMs };
  });

  indexed.sort((left, right) => {
    const leftArchived = left.folder.group.archived === true ? 1 : 0;
    const rightArchived = right.folder.group.archived === true ? 1 : 0;
    if (leftArchived !== rightArchived) return leftArchived - rightArchived;

    if (sortMode === "title") {
      const cmp = left.folder.group.displayName.localeCompare(
        right.folder.group.displayName,
        undefined,
        { sensitivity: "base" },
      );
      return cmp !== 0 ? cmp : left.index - right.index;
    }
    if (sortMode === "recent" || sortMode === "status") {
      const stableCmp = compareStableProjectOrder(
        {
          hasPriority: left.hasPriority,
          name: left.folder.group.displayName,
          key: left.folder.group.projectKey ?? String(left.index),
          archived: left.folder.group.archived,
        },
        {
          hasPriority: right.hasPriority,
          name: right.folder.group.displayName,
          key: right.folder.group.projectKey ?? String(right.index),
          archived: right.folder.group.archived,
        },
      );
      return stableCmp !== 0 ? stableCmp : left.index - right.index;
    }
    if (left.newestCreatedMs !== right.newestCreatedMs) {
      return right.newestCreatedMs - left.newestCreatedMs;
    }
    return left.index - right.index;
  });

  return indexed.map((entry) => entry.folder);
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
  readonly resolveProjectKey?: ((thread: T) => string) | undefined;
}): {
  readonly threads: ReadonlyArray<T>;
  readonly hiddenCount: number;
  readonly counts: SidebarThreadFilterCounts;
} {
  const recentLimit = input.recentLimit ?? FOCUS_RECENT_THREAD_LIMIT;
  const sortMode = input.sortMode ?? DEFAULT_SIDEBAR_THREAD_SORT_MODE;
  let running = 0;
  let attention = 0;
  let awaitingAction = 0;
  let unread = 0;
  const classifications = new Map<string, SidebarThreadFilterClassification>();

  for (const thread of input.threads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const classified = classifySidebarThreadFilterState(thread, input.localLastVisitedAtById[key]);
    classifications.set(key, classified);
    if (classified.isRunning) running += 1;
    if (classified.isAwaitingAction) awaitingAction += 1;
    if (classified.isUnread) unread += 1;
    if (classified.needsAttention) attention += 1;
  }

  const counts: SidebarThreadFilterCounts = {
    total: input.threads.length,
    running,
    attention,
    awaitingAction,
    unread,
  };

  if (input.mode === "all") {
    return {
      threads: sortSidebarThreads(input.threads, sortMode, classifications),
      hiddenCount: 0,
      counts,
    };
  }

  const recentCountByProject = new Map<string, number>();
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

    // Focus mode: running, needs attention, pinned, sticky viewed/handled, plus top N recent per project.
    if (classified.isRunning || classified.needsAttention || thread.pinnedAt != null || isSticky) {
      filtered.push(thread);
      continue;
    }
    const projectKey = input.resolveProjectKey
      ? input.resolveProjectKey(thread)
      : `${thread.environmentId}:${thread.projectId}`;
    const recentCount = recentCountByProject.get(projectKey) ?? 0;
    if (recentCount < recentLimit) {
      recentCountByProject.set(projectKey, recentCount + 1);
      filtered.push(thread);
    }
  }

  return {
    threads: sortSidebarThreads(filtered, sortMode, classifications),
    hiddenCount: Math.max(0, input.threads.length - filtered.length),
    counts,
  };
}
