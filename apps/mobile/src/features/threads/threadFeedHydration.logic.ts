import type { ThreadFeedEntry } from "../../lib/threadActivity";

/**
 * Maximum number of newest feed rows mounted first when opening a thread on mobile.
 * Light chats mount up to 8 rows immediately; heavy Bot replies (long Markdown,
 * tables, images) stop early by render weight so initial paint stays responsive.
 */
export const INITIAL_TAIL_FEED_LIMIT = 8;
export const MIN_TAIL_FEED_LIMIT = 2;
export const MIN_HEAVY_TAIL_FEED_LIMIT = 1;
export const INITIAL_TAIL_WEIGHT_BUDGET = 6_000;
export const SINGLE_ENTRY_HEAVY_WEIGHT_THRESHOLD = 7_000;

export const EXPAND_CHUNK_MIN_ROWS = 2;
export const EXPAND_CHUNK_MAX_ROWS = 10;
export const EXPAND_CHUNK_WEIGHT_BUDGET = 12_000;
export const EXPAND_CHUNK_INTERVAL_MS = 140;

export const EMPTY_STAGED_THREAD_FEED: ReadonlyArray<ThreadFeedEntry> = Object.freeze([]);

export type ThreadFeedHydrationStage = "yield" | "tail" | "full";

export interface ThreadFeedHydrationState {
  readonly key: string;
  readonly stage: ThreadFeedHydrationStage;
  readonly mountedCount: number;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/**
 * Estimates relative JS + native layout cost of one feed entry so heavy Markdown/image
 * replies do not get packed together into the initial frame budget.
 */
export function estimateThreadFeedEntryRenderWeight(entry: ThreadFeedEntry): number {
  switch (entry.type) {
    case "message": {
      const text = entry.message.text;
      let weight = Math.max(250, text.length);
      if (text.includes("![")) {
        weight += countOccurrences(text, "![") * 1_500;
      }
      const attachmentCount = entry.message.attachments?.length ?? 0;
      if (attachmentCount > 0) {
        weight += attachmentCount * 1_200;
      }
      if (text.includes("\n|")) {
        const tableLines = Math.min(countOccurrences(text, "\n|"), 40);
        weight += Math.max(800, tableLines * 180);
      }
      if (text.includes("```")) {
        weight += 800;
      }
      if (text.includes("](")) {
        const linkCount = Math.min(countOccurrences(text, "]("), 40);
        weight += linkCount * 100;
      }
      return weight;
    }
    case "sent-message": {
      const text = entry.text;
      let weight = Math.max(250, text.length);
      if (text.includes("![")) {
        weight += countOccurrences(text, "![") * 1_500;
      }
      return weight;
    }
    case "html-render":
    case "mcp-app":
      return 3_000;
    case "viewed-images":
      return Math.max(400, entry.paths.length * 1_200);
    default:
      return 200;
  }
}

/**
 * Computes how many newest feed rows fit within the initial viewport render budget.
 */
export function computeInitialTailFeedLimit(feed: ReadonlyArray<ThreadFeedEntry>): number {
  if (feed.length === 0) return 0;
  const newestWeight = estimateThreadFeedEntryRenderWeight(feed[feed.length - 1]!);
  const maxRows = Math.min(feed.length, INITIAL_TAIL_FEED_LIMIT);
  const minRows = Math.min(
    feed.length,
    newestWeight >= SINGLE_ENTRY_HEAVY_WEIGHT_THRESHOLD
      ? MIN_HEAVY_TAIL_FEED_LIMIT
      : MIN_TAIL_FEED_LIMIT,
  );
  let count = 0;
  let weight = 0;
  for (let index = feed.length - 1; index >= 0 && count < maxRows; index -= 1) {
    const entryWeight = estimateThreadFeedEntryRenderWeight(feed[index]!);
    if (count >= minRows && weight + entryWeight > INITIAL_TAIL_WEIGHT_BUDGET) {
      break;
    }
    weight += entryWeight;
    count += 1;
  }
  return Math.max(minRows, count);
}

/**
 * Computes how many additional older rows to prepend in the next progressive chunk.
 */
export function computeNextExpansionChunkCount(
  feed: ReadonlyArray<ThreadFeedEntry>,
  mountedCount: number,
): number {
  const remaining = Math.max(0, feed.length - mountedCount);
  if (remaining === 0) return 0;
  const maxRows = Math.min(remaining, EXPAND_CHUNK_MAX_ROWS);
  const minRows = Math.min(remaining, EXPAND_CHUNK_MIN_ROWS);
  let added = 0;
  let weight = 0;
  for (let index = remaining - 1; index >= 0 && added < maxRows; index -= 1) {
    const entryWeight = estimateThreadFeedEntryRenderWeight(feed[index]!);
    if (added >= minRows && weight + entryWeight > EXPAND_CHUNK_WEIGHT_BUDGET) {
      break;
    }
    weight += entryWeight;
    added += 1;
  }
  return Math.max(minRows, added);
}

export function resolveInitialFeedHydrationState(input: {
  readonly key: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationState {
  if (input.feed.length === 0) {
    return { key: input.key, stage: "full", mountedCount: 0 };
  }
  const tailLimit = computeInitialTailFeedLimit(input.feed);
  if (!input.hasJumpTarget && tailLimit >= input.feed.length) {
    return { key: input.key, stage: "full", mountedCount: input.feed.length };
  }
  return { key: input.key, stage: "yield", mountedCount: 0 };
}

export function resolveStateAfterYield(input: {
  readonly key: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationState {
  if (input.feed.length === 0) {
    return { key: input.key, stage: "full", mountedCount: 0 };
  }
  const tailLimit = computeInitialTailFeedLimit(input.feed);
  if (input.hasJumpTarget || tailLimit >= input.feed.length) {
    return { key: input.key, stage: "full", mountedCount: input.feed.length };
  }
  return { key: input.key, stage: "tail", mountedCount: tailLimit };
}

export function advanceTailHydrationState(
  current: ThreadFeedHydrationState,
  feed: ReadonlyArray<ThreadFeedEntry>,
): ThreadFeedHydrationState {
  if (current.stage !== "tail") return current;
  const chunkSize = computeNextExpansionChunkCount(feed, current.mountedCount);
  const nextMountedCount = Math.min(feed.length, current.mountedCount + chunkSize);
  if (nextMountedCount >= feed.length) {
    return { key: current.key, stage: "full", mountedCount: feed.length };
  }
  return { key: current.key, stage: "tail", mountedCount: nextMountedCount };
}

export function stepThreadFeedHydrationState(
  current: ThreadFeedHydrationState | null,
  input: {
    readonly key: string;
    readonly feed: ReadonlyArray<ThreadFeedEntry>;
    readonly hasJumpTarget: boolean;
  },
): ThreadFeedHydrationState {
  if (current === null || current.key !== input.key) {
    return resolveInitialFeedHydrationState(input);
  }
  // Cold-opened threads render once with an empty feed before the snapshot arrives;
  // stage that first populated snapshot instead of mounting all rows synchronously.
  if (current.stage === "full" && current.mountedCount === 0 && input.feed.length > 0) {
    return resolveInitialFeedHydrationState(input);
  }
  if (current.stage === "full") {
    return current;
  }
  if (input.hasJumpTarget && current.stage === "tail") {
    return { key: input.key, stage: "full", mountedCount: input.feed.length };
  }
  return current;
}

export function sliceStagedThreadFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  state: Pick<ThreadFeedHydrationState, "stage" | "mountedCount">,
): ReadonlyArray<ThreadFeedEntry> {
  if (state.stage === "yield") {
    return EMPTY_STAGED_THREAD_FEED;
  }
  if (state.stage === "tail" && state.mountedCount < feed.length) {
    return feed.slice(-Math.max(MIN_HEAVY_TAIL_FEED_LIMIT, state.mountedCount));
  }
  return feed;
}

export function isStagedFeedPending(feedLength: number, stage: ThreadFeedHydrationStage): boolean {
  return feedLength > 0 && stage === "yield";
}

/**
 * Skips LegendList's opacity-0 initial scroll settling for ready empty threads and single
 * newly-sent user messages so first messages paint immediately instead of flashing hidden.
 */
export function shouldBypassInitialFeedSettling(input: {
  readonly contentPresentationKind: "ready" | "loading" | "unavailable";
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
  readonly hasMoreHistory: boolean;
}): boolean {
  if (input.contentPresentationKind !== "ready" || input.hasJumpTarget || input.hasMoreHistory) {
    return false;
  }
  if (input.feed.length === 0) {
    return true;
  }
  if (input.feed.length === 1) {
    const only = input.feed[0];
    return only?.type === "message" && only.message.role === "user";
  }
  return false;
}
