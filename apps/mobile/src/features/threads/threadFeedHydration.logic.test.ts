import { describe, expect, it } from "@effect/vitest";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  EMPTY_STAGED_THREAD_FEED,
  INITIAL_TAIL_FEED_LIMIT,
  isStagedFeedPending,
  resolveNextStageAfterYield,
  sliceStagedThreadFeed,
  stepThreadFeedHydrationState,
} from "./threadFeedHydration.logic";

function fakeFeed(count: number): ReadonlyArray<ThreadFeedEntry> {
  return Array.from({ length: count }, (_, index) => ({
    type: "thinking" as const,
    id: `row-${index}`,
    createdAt: "2026-12-27T00:00:00.000Z",
    runId: null,
    label: `Row ${index}`,
  }));
}

describe("threadFeedHydration.logic", () => {
  it("mounts small feeds immediately without staging", () => {
    const state = stepThreadFeedHydrationState(null, {
      key: "env:t1",
      feedLength: INITIAL_TAIL_FEED_LIMIT,
      hasJumpTarget: false,
    });
    expect(state).toEqual({ key: "env:t1", stage: "full" });
    expect(isStagedFeedPending(INITIAL_TAIL_FEED_LIMIT, state.stage)).toBe(false);
  });

  it("stages large feeds through a 1-frame yield then newest tail before full expansion", () => {
    const feed = fakeFeed(20);
    const initial = stepThreadFeedHydrationState(null, {
      key: "env:t1",
      feedLength: feed.length,
      hasJumpTarget: false,
    });
    expect(initial).toEqual({ key: "env:t1", stage: "yield" });
    expect(isStagedFeedPending(feed.length, initial.stage)).toBe(true);
    expect(sliceStagedThreadFeed(feed, "yield")).toBe(EMPTY_STAGED_THREAD_FEED);

    const afterYield = resolveNextStageAfterYield({
      feedLength: feed.length,
      hasJumpTarget: false,
    });
    expect(afterYield).toBe("tail");
    expect(isStagedFeedPending(feed.length, afterYield)).toBe(false);
    expect(sliceStagedThreadFeed(feed, "tail").map((entry) => entry.id)).toEqual(
      feed.slice(-INITIAL_TAIL_FEED_LIMIT).map((entry) => entry.id),
    );
    expect(sliceStagedThreadFeed(feed, "full")).toBe(feed);
  });

  it("promotes tail feeds immediately to full when jumping to a specific message", () => {
    const state = stepThreadFeedHydrationState(
      { key: "env:t1", stage: "tail" },
      { key: "env:t1", feedLength: 20, hasJumpTarget: true },
    );
    expect(state).toEqual({ key: "env:t1", stage: "full" });
    expect(resolveNextStageAfterYield({ feedLength: 20, hasJumpTarget: true })).toBe("full");
  });

  it("resets staging cleanly when switching threads", () => {
    const switched = stepThreadFeedHydrationState(
      { key: "env:t1", stage: "full" },
      { key: "env:t2", feedLength: 20, hasJumpTarget: false },
    );
    expect(switched).toEqual({ key: "env:t2", stage: "yield" });
  });
});
