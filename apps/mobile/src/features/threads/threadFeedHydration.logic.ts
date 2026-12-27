import type { ThreadFeedEntry } from "../../lib/threadActivity";

/**
 * Number of newest feed rows mounted first when opening a large thread on mobile.
 * 8 rows comfortably fills a phone viewport from the bottom while keeping initial
 * markdown parsing and native view creation well under one frame budget.
 */
export const INITIAL_TAIL_FEED_LIMIT = 8;

export const EMPTY_STAGED_THREAD_FEED: ReadonlyArray<ThreadFeedEntry> = Object.freeze([]);

export type ThreadFeedHydrationStage = "yield" | "tail" | "full";

export interface ThreadFeedHydrationState {
  readonly key: string;
  readonly stage: ThreadFeedHydrationStage;
}

export function resolveInitialFeedHydrationStage(input: {
  readonly feedLength: number;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationStage {
  if (
    input.feedLength === 0 ||
    (!input.hasJumpTarget && input.feedLength <= INITIAL_TAIL_FEED_LIMIT)
  ) {
    return "full";
  }
  return "yield";
}

export function resolveNextStageAfterYield(input: {
  readonly feedLength: number;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationStage {
  if (input.hasJumpTarget || input.feedLength <= INITIAL_TAIL_FEED_LIMIT) {
    return "full";
  }
  return "tail";
}

export function stepThreadFeedHydrationState(
  current: ThreadFeedHydrationState | null,
  input: {
    readonly key: string;
    readonly feedLength: number;
    readonly hasJumpTarget: boolean;
  },
): ThreadFeedHydrationState {
  if (current === null || current.key !== input.key) {
    return {
      key: input.key,
      stage: resolveInitialFeedHydrationStage(input),
    };
  }
  if (current.stage === "full") {
    return current;
  }
  if (input.hasJumpTarget && current.stage === "tail") {
    return { key: input.key, stage: "full" };
  }
  return current;
}

export function sliceStagedThreadFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  stage: ThreadFeedHydrationStage,
): ReadonlyArray<ThreadFeedEntry> {
  if (stage === "yield") {
    return EMPTY_STAGED_THREAD_FEED;
  }
  if (stage === "tail" && feed.length > INITIAL_TAIL_FEED_LIMIT) {
    return feed.slice(-INITIAL_TAIL_FEED_LIMIT);
  }
  return feed;
}

export function isStagedFeedPending(feedLength: number, stage: ThreadFeedHydrationStage): boolean {
  return feedLength > 0 && stage === "yield";
}
