import type {
  EnvironmentId,
  OrchestrationV2QueryThreadSessionsResult,
  OrchestrationV2SessionTimeRange,
  OrchestrationV2ThreadSessionCounts,
  OrchestrationV2ThreadSessionsCursor,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { resolveThreadAttentionPriorityRank } from "./threadAttentionBadge.ts";

export type SessionTimeRange = OrchestrationV2SessionTimeRange;

export const DEFAULT_SESSION_TIME_RANGE: SessionTimeRange = "3d";
export const DEFAULT_SESSION_PAGE_SIZE = 25;

export const SESSION_TIME_RANGE_OPTIONS: ReadonlyArray<{
  readonly value: SessionTimeRange;
  readonly days: number | null;
}> = [
  { value: "1d", days: 1 },
  { value: "3d", days: 3 },
  { value: "7d", days: 7 },
  { value: "all", days: null },
];

export function resolveSessionTimeRange(saved: unknown): SessionTimeRange {
  if (saved === "1d" || saved === "3d" || saved === "7d" || saved === "all") {
    return saved;
  }
  return DEFAULT_SESSION_TIME_RANGE;
}

export function sessionTimeRangeDays(range: SessionTimeRange): number | null {
  switch (range) {
    case "1d":
      return 1;
    case "3d":
      return 3;
    case "7d":
      return 7;
    case "all":
      return null;
  }
}

export function presentQueriedThreadSessions(
  environmentId: EnvironmentId,
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  return shells.map((shell) => presentThreadShell(environmentId, shell));
}

export interface EnvironmentSessionPageEntry {
  readonly environmentId: EnvironmentId;
  readonly result: OrchestrationV2QueryThreadSessionsResult;
}

export interface CombinedSessionPages {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly counts: OrchestrationV2ThreadSessionCounts;
  readonly totalCount: number;
  readonly hiddenOlderCount: number;
  readonly hasMore: boolean;
  readonly nextCursorByEnv: Readonly<Record<string, OrchestrationV2ThreadSessionsCursor | null>>;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sessionSortMs(thread: EnvironmentThreadShell): number {
  return Math.max(
    parseMs(thread.latestRun?.completedAt),
    parseMs(thread.latestRun?.requestedAt),
    parseMs(thread.updatedAt),
    parseMs(thread.createdAt),
  );
}

/**
 * Combines one page of `queryThreadSessions` results across one or more connected environments.
 * Preserves per-environment keyset cursors for server-driven Load More pagination.
 */
export function combineEnvironmentSessionPages(
  entries: ReadonlyArray<EnvironmentSessionPageEntry>,
): CombinedSessionPages {
  const threads: EnvironmentThreadShell[] = [];
  let activeCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;
  let totalCount = 0;
  let hiddenOlderCount = 0;
  let hasMore = false;
  const nextCursorByEnv: Record<string, OrchestrationV2ThreadSessionsCursor | null> = {};

  for (const entry of entries) {
    const presented = presentQueriedThreadSessions(entry.environmentId, entry.result.threads);
    for (const thread of presented) {
      threads.push(thread);
    }
    activeCount += entry.result.counts.activeCount;
    abnormalCount += entry.result.counts.abnormalCount;
    unreadCount += entry.result.counts.unreadCount;
    totalCount += entry.result.totalCount;
    hiddenOlderCount += entry.result.hiddenOlderCount;
    if (entry.result.hasMore) hasMore = true;
    nextCursorByEnv[entry.environmentId] = entry.result.nextCursor;
  }

  if (entries.length > 1) {
    const rankByThread = new Map(
      threads.map((thread) => [thread, resolveThreadAttentionPriorityRank(thread)] as const),
    );
    threads.sort((left, right) => {
      const leftPinned = left.pinnedAt !== null;
      const rightPinned = right.pinnedAt !== null;
      if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
      const rankDiff = (rankByThread.get(left) ?? 3) - (rankByThread.get(right) ?? 3);
      if (rankDiff !== 0) return rankDiff;
      const delta = sessionSortMs(right) - sessionSortMs(left);
      if (delta !== 0) return delta;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
  }

  return {
    threads,
    counts: { activeCount, abnormalCount, unreadCount },
    totalCount,
    hiddenOlderCount,
    hasMore,
    nextCursorByEnv,
  };
}

/**
 * Appends a new server page onto previously loaded pages without duplicating rows.
 */
export function appendSessionQueryPage(
  existing: ReadonlyArray<EnvironmentThreadShell>,
  incoming: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (existing.length === 0) return incoming;
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((thread) => `${thread.environmentId}:${thread.id}`));
  const merged = [...existing];
  for (const thread of incoming) {
    const key = `${thread.environmentId}:${thread.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(thread);
  }
  return merged;
}

/**
 * Overlays fresher live shell state (streaming status, visit updates, archive/delete) onto
 * rows fetched from `queryThreadSessions` so lists stay reactive between server page reads.
 */
export function overlayLiveSessionShells(
  queried: ReadonlyArray<EnvironmentThreadShell>,
  liveByKey: ReadonlyMap<string, EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  if (queried.length === 0 || liveByKey.size === 0) return queried;
  let changed = false;
  const next: EnvironmentThreadShell[] = [];
  for (const thread of queried) {
    const live = liveByKey.get(`${thread.environmentId}:${thread.id}`);
    if (live === undefined) {
      next.push(thread);
      continue;
    }
    if (live.archivedAt !== null || live.deletedAt !== null) {
      changed = true;
      continue;
    }
    if (live !== thread) {
      changed = true;
      next.push(live);
    } else {
      next.push(thread);
    }
  }
  return changed ? next : queried;
}

/**
 * Keeps every `alwaysVisible` thread (running, abnormal, unread, active/selected)
 * while capping remaining project preview rows at `previewLimit`.
 */
export function partitionProjectPreviewThreads<T>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly alwaysVisible: (thread: T) => boolean;
  readonly showAll?: boolean;
  readonly previewLimit: number;
}): {
  readonly visibleThreads: ReadonlyArray<T>;
  readonly hiddenCount: number;
} {
  if (input.showAll) {
    return { visibleThreads: input.threads, hiddenCount: 0 };
  }
  const limit = Math.max(0, input.previewLimit);
  const visibleThreads = input.threads.filter(
    (thread, index) => index < limit || input.alwaysVisible(thread),
  );
  return {
    visibleThreads,
    hiddenCount: Math.max(0, input.threads.length - visibleThreads.length),
  };
}
