import { describe, expect, it } from "@effect/vitest";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  advanceTailHydrationState,
  computeInitialTailFeedLimit,
  EMPTY_STAGED_THREAD_FEED,
  INITIAL_TAIL_FEED_LIMIT,
  isStagedFeedPending,
  MIN_HEAVY_TAIL_FEED_LIMIT,
  MIN_TAIL_FEED_LIMIT,
  resolveStateAfterYield,
  shouldBypassInitialFeedSettling,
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

function fakeHeavyMessageFeed(count: number, textChars = 4_500): ReadonlyArray<ThreadFeedEntry> {
  const heavyBody = `${"内容推广脚本段落\n".repeat(Math.ceil(textChars / 9))}\n![cover](./cover.png)\n`;
  return Array.from({ length: count }, (_, index) => ({
    type: "message" as const,
    id: `msg-${index}`,
    createdAt: "2026-12-27T00:00:00.000Z",
    message: {
      id: `msg-${index}` as never,
      role: "assistant" as const,
      text: heavyBody,
      attachments: [],
      runId: null,
      visibility: "local" as const,
      sourceThreadId: "thread-heavy" as never,
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
      streaming: false,
    },
  }));
}

describe("threadFeedHydration.logic", () => {
  it("mounts small light feeds immediately without staging", () => {
    const feed = fakeFeed(INITIAL_TAIL_FEED_LIMIT);
    const state = stepThreadFeedHydrationState(null, {
      key: "env:t1",
      feed,
      hasJumpTarget: false,
    });
    expect(state).toEqual({ key: "env:t1", stage: "full", mountedCount: INITIAL_TAIL_FEED_LIMIT });
    expect(isStagedFeedPending(feed.length, state.stage)).toBe(false);
  });

  it("caps initial tail by render weight even when total row count is small", () => {
    const heavy = fakeHeavyMessageFeed(6);
    expect(computeInitialTailFeedLimit(heavy)).toBe(MIN_TAIL_FEED_LIMIT);

    const initial = stepThreadFeedHydrationState(null, {
      key: "env:heavy",
      feed: heavy,
      hasJumpTarget: false,
    });
    expect(initial).toEqual({ key: "env:heavy", stage: "yield", mountedCount: 0 });

    const tail = resolveStateAfterYield({
      key: "env:heavy",
      feed: heavy,
      hasJumpTarget: false,
    });
    expect(tail).toEqual({ key: "env:heavy", stage: "tail", mountedCount: MIN_TAIL_FEED_LIMIT });
    expect(sliceStagedThreadFeed(heavy, tail).map((entry) => entry.id)).toEqual(["msg-4", "msg-5"]);

    const expandedOnce = advanceTailHydrationState(tail, heavy);
    expect(expandedOnce.stage).toBe("tail");
    expect(expandedOnce.mountedCount).toBe(4);

    const expandedTwice = advanceTailHydrationState(expandedOnce, heavy);
    expect(expandedTwice).toEqual({ key: "env:heavy", stage: "full", mountedCount: 6 });
  });

  it("mounts only the single newest entry first when it contains a large table with many file links", () => {
    const tableReport = [
      "### Daily Cookie Export Report",
      "| # | Profile | File |",
      "| --- | --- | --- |",
      ...Array.from(
        { length: 15 },
        (_, idx) =>
          `| ${idx + 1} | Profile-${idx + 1} | [cookie_${idx + 1}.txt](file:///Users/yangkui/tmp/cookie_${idx + 1}.txt) |`,
      ),
      "Summary paragraph ".repeat(160),
    ].join("\n");
    const feed: ReadonlyArray<ThreadFeedEntry> = [
      ...fakeFeed(5),
      {
        type: "message",
        id: "msg-table-report",
        createdAt: "2026-12-27T00:00:00.000Z",
        message: {
          id: "msg-table-report" as never,
          role: "assistant",
          text: tableReport,
          attachments: [],
          runId: null,
          visibility: "local",
          sourceThreadId: "thread-table" as never,
          createdAt: "2026-12-27T00:00:00.000Z",
          updatedAt: "2026-12-27T00:00:00.000Z",
          streaming: false,
        },
      },
    ];

    expect(computeInitialTailFeedLimit(feed)).toBe(MIN_HEAVY_TAIL_FEED_LIMIT);
    const tail = resolveStateAfterYield({
      key: "env:table",
      feed,
      hasJumpTarget: false,
    });
    expect(tail).toEqual({
      key: "env:table",
      stage: "tail",
      mountedCount: MIN_HEAVY_TAIL_FEED_LIMIT,
    });
    expect(sliceStagedThreadFeed(feed, tail).map((entry) => entry.id)).toEqual([
      "msg-table-report",
    ]);
  });

  it("stages cold-opened feeds when transitioning from empty to populated", () => {
    const emptyState = stepThreadFeedHydrationState(null, {
      key: "env:cold",
      feed: [],
      hasJumpTarget: false,
    });
    expect(emptyState).toEqual({ key: "env:cold", stage: "full", mountedCount: 0 });

    const populated = fakeFeed(25);
    const afterLoad = stepThreadFeedHydrationState(emptyState, {
      key: "env:cold",
      feed: populated,
      hasJumpTarget: false,
    });
    expect(afterLoad).toEqual({ key: "env:cold", stage: "yield", mountedCount: 0 });
  });

  it("stages large light feeds through yield, newest tail, and progressive chunks", () => {
    const feed = fakeFeed(25);
    const initial = stepThreadFeedHydrationState(null, {
      key: "env:t1",
      feed,
      hasJumpTarget: false,
    });
    expect(initial).toEqual({ key: "env:t1", stage: "yield", mountedCount: 0 });
    expect(isStagedFeedPending(feed.length, initial.stage)).toBe(true);
    expect(sliceStagedThreadFeed(feed, initial)).toBe(EMPTY_STAGED_THREAD_FEED);

    const afterYield = resolveStateAfterYield({
      key: "env:t1",
      feed,
      hasJumpTarget: false,
    });
    expect(afterYield).toEqual({
      key: "env:t1",
      stage: "tail",
      mountedCount: INITIAL_TAIL_FEED_LIMIT,
    });
    expect(isStagedFeedPending(feed.length, afterYield.stage)).toBe(false);
    expect(sliceStagedThreadFeed(feed, afterYield).map((entry) => entry.id)).toEqual(
      feed.slice(-INITIAL_TAIL_FEED_LIMIT).map((entry) => entry.id),
    );

    const step1 = advanceTailHydrationState(afterYield, feed);
    expect(step1).toEqual({ key: "env:t1", stage: "tail", mountedCount: 18 });

    const step2 = advanceTailHydrationState(step1, feed);
    expect(step2).toEqual({ key: "env:t1", stage: "full", mountedCount: 25 });
    expect(sliceStagedThreadFeed(feed, step2)).toBe(feed);
  });

  it("promotes tail feeds immediately to full when jumping to a specific message", () => {
    const feed = fakeFeed(20);
    const state = stepThreadFeedHydrationState(
      { key: "env:t1", stage: "tail", mountedCount: INITIAL_TAIL_FEED_LIMIT },
      { key: "env:t1", feed, hasJumpTarget: true },
    );
    expect(state).toEqual({ key: "env:t1", stage: "full", mountedCount: 20 });
    expect(resolveStateAfterYield({ key: "env:t1", feed, hasJumpTarget: true })).toEqual({
      key: "env:t1",
      stage: "full",
      mountedCount: 20,
    });
  });

  it("resets staging cleanly when switching threads", () => {
    const switched = stepThreadFeedHydrationState(
      { key: "env:t1", stage: "full", mountedCount: 20 },
      { key: "env:t2", feed: fakeFeed(20), hasJumpTarget: false },
    );
    expect(switched).toEqual({ key: "env:t2", stage: "yield", mountedCount: 0 });
  });

  it("bypasses initial opacity-0 settling for ready empty threads and single newly-sent user messages", () => {
    const singleUserFeed: ReadonlyArray<ThreadFeedEntry> = [
      {
        type: "message",
        id: "msg-1",
        createdAt: "2026-12-27T00:00:00.000Z",
        message: {
          id: "msg-1" as never,
          role: "user",
          text: "Hello",
          attachments: [],
          runId: null,
          visibility: "local",
          sourceThreadId: "thread-new" as never,
          createdAt: "2026-12-27T00:00:00.000Z",
          updatedAt: "2026-12-27T00:00:00.000Z",
          streaming: false,
        },
      },
    ];
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: [],
        hasJumpTarget: false,
        hasMoreHistory: false,
      }),
    ).toBe(true);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: singleUserFeed,
        hasJumpTarget: false,
        hasMoreHistory: false,
      }),
    ).toBe(true);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "loading",
        feed: [],
        hasJumpTarget: false,
        hasMoreHistory: false,
      }),
    ).toBe(false);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: fakeHeavyMessageFeed(1, 20),
        hasJumpTarget: false,
        hasMoreHistory: false,
      }),
    ).toBe(false);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: singleUserFeed,
        hasJumpTarget: false,
        hasMoreHistory: true,
      }),
    ).toBe(false);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: singleUserFeed,
        hasJumpTarget: true,
        hasMoreHistory: false,
      }),
    ).toBe(false);
    expect(
      shouldBypassInitialFeedSettling({
        contentPresentationKind: "ready",
        feed: fakeFeed(2),
        hasJumpTarget: false,
        hasMoreHistory: false,
      }),
    ).toBe(false);
  });
});
