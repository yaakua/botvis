import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  encodeThreadHistoryCursorBeforeRow,
  encodeWorkHistoryCursorThroughRow,
} from "@t3tools/shared/threadHistoryCursor";

import type { ThreadHistoryMeta } from "./threadHistoryMerge.ts";

export interface ThreadWindowBudget {
  readonly maxRows: number;
  readonly maxBytes: number;
}

export interface ThreadOpenWindowPolicy {
  readonly trimAbove: ThreadWindowBudget;
  readonly keep: ThreadWindowBudget;
}

export interface BoundedThreadSnapshotWindowOptions {
  readonly maxUserTurns?: number | undefined;
  readonly maxTurnItems?: number | undefined;
  readonly maxEncodedBytes?: number | undefined;
}

/**
 * An open thread keeps everything it streams. Past either limit, a settled run trims it back to
 * `keep`, so a thread followed for days stays bounded and trims rarely; older rows page back in.
 */
export const OPEN_THREAD_WINDOW: ThreadOpenWindowPolicy = {
  trimAbove: { maxRows: 1_000, maxBytes: 2 * 1024 * 1024 },
  keep: { maxRows: 600, maxBytes: 1_200_000 },
} as const;

/**
 * Tighter window for threads kept alive in the background with no mounted view (such as
 * running tabs switched away from). Trimming on settled runs keeps background heap bounded
 * while older turns page back in seamlessly when the user returns.
 */
export const BACKGROUND_OPEN_THREAD_WINDOW: ThreadOpenWindowPolicy = {
  trimAbove: { maxRows: 400, maxBytes: 1024 * 1024 },
  keep: { maxRows: 200, maxBytes: 512 * 1024 },
} as const;

/** The tail the thread cache saves: small enough to write after every settled run. */
export const CACHED_THREAD_WINDOW: ThreadWindowBudget = { maxRows: 300, maxBytes: 1024 * 1024 };

/**
 * Tighter defaults for mobile clients: load the most recent turns first so long threads open
 * quickly over mobile networks while still keeping a typical active turn (with its user prompt
 * and tool outputs) intact without cutting off mid-turn.
 */
export const MOBILE_BOUNDED_SNAPSHOT_WINDOW: BoundedThreadSnapshotWindowOptions = {
  maxUserTurns: 4,
  maxTurnItems: 80,
  maxEncodedBytes: 384 * 1024,
} as const;

export const MOBILE_CACHED_THREAD_WINDOW: ThreadWindowBudget = {
  maxRows: 60,
  maxBytes: 256 * 1024,
};

export const MOBILE_OPEN_THREAD_WINDOW: ThreadOpenWindowPolicy = {
  trimAbove: { maxRows: 300, maxBytes: 768 * 1024 },
  keep: { maxRows: 120, maxBytes: 384 * 1024 },
} as const;

const UNFINISHED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

// Thread views report here whether they show the live end with find closed ("following") or
// older rows the user may be reading. Keyed by `threadKey`; shared by every view in the app.
const threadWindowViews = new Map<string, { following: number; reading: number }>();

/** Registers a view of the thread at `key`; returns its release. */
export function holdThreadWindowView(key: string, following: boolean): () => void {
  const views = threadWindowViews.get(key) ?? { following: 0, reading: 0 };
  threadWindowViews.set(key, views);
  const field = following ? "following" : "reading";
  views[field] += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    views[field] -= 1;
    if (views.following === 0 && views.reading === 0) threadWindowViews.delete(key);
  };
}

/** Returns true when at least one UI view is currently mounted on the thread at `key`. */
export function threadWindowHasMountedView(key: string): boolean {
  return threadWindowViews.has(key);
}

/** A trim waits until a view follows the live end and no view shows older rows. */
export function threadWindowViewsAllowTrim(key: string): boolean {
  const views = threadWindowViews.get(key);
  return views !== undefined && views.following > 0 && views.reading === 0;
}

export function isSettledRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return !UNFINISHED_RUN_STATUSES.has(status);
}

/** About the JSON size of a value: string lengths plus a little per field. Cheap, no allocation. */
function estimateBytes(value: unknown, depth = 0): number {
  if (typeof value === "string") return value.length + 2;
  if (value === null || typeof value !== "object") return 8;
  if (depth > 4) return 16;
  let total = 2;
  if (Array.isArray(value)) {
    for (const entry of value) total += estimateBytes(entry, depth + 1) + 1;
    return total;
  }
  for (const key in value) {
    total += key.length + 4 + estimateBytes((value as Record<string, unknown>)[key], depth + 1);
  }
  return total;
}

// A kept window starts at a turn, as the server's own windows do (`threadHistoryTurnStarts`): a
// user message that opens one, or a notification that is its run's first input.
function turnStarts(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  threadId: OrchestrationV2ThreadProjection["thread"]["id"],
): ReadonlyArray<boolean> {
  const startedRuns = new Set<string>();
  return rows.map(({ item, visibility, sourceThreadId }) => {
    if (visibility !== "local" || sourceThreadId !== threadId) return false;
    if (item.type !== "user_message" && item.type !== "notification") return false;
    const firstInput = item.runId !== null && !startedRuns.has(item.runId);
    if (item.runId !== null) startedRuns.add(item.runId);
    if (item.type === "notification") return firstInput;
    return item.inputIntent !== "steer" && item.inputIntent !== "promoted_queued_to_steer";
  });
}

export function exceedsThreadWindow(
  projection: OrchestrationV2ThreadProjection,
  budget: ThreadWindowBudget,
): boolean {
  const rows = projection.visibleTurnItems;
  if (rows.length > budget.maxRows) return true;
  let bytes = 0;
  for (const row of rows) {
    bytes += estimateBytes(row.item);
    if (bytes > budget.maxBytes) return true;
  }
  return false;
}

/**
 * Drops the oldest whole turns beyond `budget` and their messages, as a bounded snapshot leaves
 * them out, and points the history cursor at the first kept row so loading earlier activity
 * refills them. Null when the thread fits or cannot be cut.
 */
export function trimThreadWindow(
  projection: OrchestrationV2ThreadProjection,
  history: ThreadHistoryMeta,
  budget: ThreadWindowBudget,
): {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly history: ThreadHistoryMeta;
} | null {
  const rows = projection.visibleTurnItems;
  const threadId = projection.thread.id;
  // The newest rows that fit the budget; the first one kept is `fits`.
  let fits = rows.length;
  let bytes = 0;
  while (fits > 0 && rows.length - fits < budget.maxRows) {
    bytes += estimateBytes(rows[fits - 1]!.item);
    if (bytes > budget.maxBytes) break;
    fits -= 1;
  }
  if (fits === 0) return null;
  const starts = turnStarts(rows, threadId);
  // Cut at the first turn inside the budget, else at the newest turn before it.
  let cut = starts.findIndex((start, index) => index >= fits && start);
  if (cut === -1) cut = starts.findLastIndex((start, index) => index < fits && start);
  if (cut <= 0) return null;

  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const finished = (runId: OrchestrationV2TurnItem["runId"]) => {
    if (runId === null) return true;
    const run = runs.get(runId);
    return run === undefined || !UNFINISHED_RUN_STATUSES.has(run.status);
  };
  for (let index = 0; index < cut; index += 1) {
    const row = rows[index]!;
    if (row.sourceThreadId === threadId && !finished(row.item.runId)) return null;
  }

  const cutRow = rows[cut]!;
  const cutOrdinal = cutRow.item.ordinal;
  const keptItems: OrchestrationV2TurnItem[] = [];
  const keptRunIds = new Set<string>();
  const droppedRunIds = new Set<string>();
  for (const item of projection.turnItems) {
    if (item.ordinal < cutOrdinal && finished(item.runId)) {
      if (item.runId !== null) droppedRunIds.add(item.runId);
      continue;
    }
    keptItems.push(item);
    if (item.runId !== null) keptRunIds.add(item.runId);
  }
  for (const runId of keptRunIds) droppedRunIds.delete(runId);

  // Runs, attempts, nodes, checkpoints and provider turns stay: history pages bring back only
  // rows, so these are kept as the server's bounded snapshot keeps them.
  return {
    projection: {
      ...projection,
      messages: projection.messages.filter(
        (message) =>
          message.runId === null ||
          !droppedRunIds.has(message.runId) ||
          message.delegatedCompletion !== undefined ||
          message.workflowScript === true,
      ),
      turnItems: keptItems,
      visibleTurnItems: rows
        .slice(cut)
        .map((row, position) => (row.position === position ? row : { ...row, position })),
    },
    history: {
      ...history,
      historyCursor: encodeThreadHistoryCursorBeforeRow({
        sourceThreadId: cutRow.sourceThreadId,
        sourceItemId: cutRow.sourceItemId,
        position: cutRow.position,
      }),
      hasMoreHistory: true,
      latestLocalTurnOrdinal:
        history.latestLocalTurnOrdinal ??
        keptItems.reduce((latest, item) => Math.max(latest, item.ordinal), cutOrdinal),
    },
  };
}

// Use the same inclusive work cursors as server-folded snapshots. Freeze each page once:
// a load may already be in flight when another batch arrives. Leave recent work inline.
const WORK_PAGE_SIZE = 100;
const RECENT_WORK = 80;

export function pageLiveWork(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  const rows = projection.visibleTurnItems;
  if (rows.length < WORK_PAGE_SIZE + RECENT_WORK) return projection;
  // Match the attempt join in ProjectionStore. Individual tools have distinct node IDs.
  const roots = new Map(projection.nodes.map((node) => [node.id, node.rootNodeId]));
  const root = (item: OrchestrationV2TurnItem) =>
    item.nodeId === null ? null : (roots.get(item.nodeId) ?? item.nodeId);
  const groups = new Map<string, OrchestrationV2ProjectedTurnItem[]>();
  const anchors = new Map<string, OrchestrationV2TurnItem>();
  const omitted = new Set<string>();
  for (const row of rows) {
    const item = row.item;
    if (
      row.visibility !== "local" ||
      row.sourceThreadId !== projection.thread.id ||
      item.runId === null
    )
      continue;
    // Never span steers, already paged ranges, or different execution attempts.
    if (item.type === "user_message" || item.deferredWork) {
      groups.delete(item.runId);
      continue;
    }
    // Dynamic tools may carry persistent cards that the work endpoint excludes.
    if (
      item.status !== "completed" ||
      !(
        item.type === "command_execution" ||
        item.type === "file_search" ||
        item.type === "web_search" ||
        item.type === "reasoning" ||
        item.type === "file_change"
      )
    )
      continue;
    if (item.type === "command_execution" && item.exitCode != null && item.exitCode !== 0) continue;
    let group = groups.get(item.runId);
    const previous = group?.at(-1);
    if (
      !group ||
      !previous ||
      root(previous.item) !== root(item) ||
      previous.item.ordinal >= item.ordinal
    ) {
      group = [];
      groups.set(item.runId, group);
    }
    group.push(row);
    if (group.length < WORK_PAGE_SIZE + RECENT_WORK) continue;
    const page = group.splice(0, WORK_PAGE_SIZE);
    const first = page[0]!;
    const last = page.at(-1)!;
    anchors.set(first.item.id, {
      ...first.item,
      deferredWork: {
        cursor: encodeWorkHistoryCursorThroughRow({ ...last, position: last.item.ordinal }),
        itemCount: page.length,
        lastOrdinal: last.item.ordinal,
      },
    });
    for (let i = 1; i < page.length; i++) omitted.add(page[i]!.item.id);
  }
  if (anchors.size === 0) return projection;
  return {
    ...projection,
    turnItems: projection.turnItems
      .filter((item) => !omitted.has(item.id))
      .map((item) => anchors.get(item.id) ?? item),
    visibleTurnItems: rows
      .filter((row) => !omitted.has(row.item.id))
      .map((row, position) => {
        const item = anchors.get(row.item.id) ?? row.item;
        return row.position === position && item === row.item ? row : { ...row, position, item };
      }),
  };
}
