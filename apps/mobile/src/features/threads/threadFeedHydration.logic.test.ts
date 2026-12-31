import { describe, expect, it } from "@effect/vitest";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  computeInitialTailFeedLimit,
  EMPTY_STAGED_THREAD_FEED,
  INITIAL_TAIL_FEED_LIMIT,
  isStagedFeedPending,
  MIN_HEAVY_TAIL_FEED_LIMIT,
  MIN_TAIL_FEED_LIMIT,
  resolveComposerOverlayInsetHeight,
  resolveStateAfterYield,
  resolveThreadFeedDrawDistance,
  shouldBypassInitialFeedSettling,
  shouldQuarantineAndroidResumeKeyboard,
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

  it("yields heavy feeds for one frame then hands the full virtualized list to LegendList without tail prepends", () => {
    const heavy = fakeHeavyMessageFeed(6);
    expect(computeInitialTailFeedLimit(heavy)).toBe(MIN_TAIL_FEED_LIMIT);

    const initial = stepThreadFeedHydrationState(null, {
      key: "env:heavy",
      feed: heavy,
      hasJumpTarget: false,
    });
    expect(initial).toEqual({ key: "env:heavy", stage: "yield", mountedCount: 0 });
    expect(sliceStagedThreadFeed(heavy, initial)).toBe(EMPTY_STAGED_THREAD_FEED);

    const afterYield = resolveStateAfterYield({
      key: "env:heavy",
      feed: heavy,
      hasJumpTarget: false,
    });
    expect(afterYield).toEqual({ key: "env:heavy", stage: "full", mountedCount: heavy.length });
    expect(sliceStagedThreadFeed(heavy, afterYield)).toBe(heavy);
  });

  it("yields when the newest entry contains a large table with many file links before handing the full list", () => {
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
          visibility: "local" as const,
          sourceThreadId: "thread-table" as never,
          createdAt: "2026-12-27T00:00:00.000Z",
          updatedAt: "2026-12-27T00:00:00.000Z",
          streaming: false,
        },
      },
    ];

    expect(computeInitialTailFeedLimit(feed)).toBe(MIN_HEAVY_TAIL_FEED_LIMIT);
    const initial = stepThreadFeedHydrationState(null, {
      key: "env:table",
      feed,
      hasJumpTarget: false,
    });
    expect(initial).toEqual({ key: "env:table", stage: "yield", mountedCount: 0 });
    const afterYield = resolveStateAfterYield({
      key: "env:table",
      feed,
      hasJumpTarget: false,
    });
    expect(afterYield).toEqual({
      key: "env:table",
      stage: "full",
      mountedCount: feed.length,
    });
    expect(sliceStagedThreadFeed(feed, afterYield)).toBe(feed);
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

  it("stages large light feeds through a single yield directly to full so index-0 prepends never fight MVCP", () => {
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
      stage: "full",
      mountedCount: 25,
    });
    expect(isStagedFeedPending(feed.length, afterYield.stage)).toBe(false);
    expect(sliceStagedThreadFeed(feed, afterYield)).toBe(feed);
  });

  it("resolves jump targets directly to full after yield", () => {
    const feed = fakeFeed(20);
    expect(resolveStateAfterYield({ key: "env:t1", feed, hasJumpTarget: true })).toEqual({
      key: "env:t1",
      stage: "full",
      mountedCount: 20,
    });
  });

  it("keeps Android post-settle drawDistance large enough to absorb keyboard and scroll motion without remounting adjacent rows", () => {
    expect(resolveThreadFeedDrawDistance({ settling: true, platform: "android" })).toBe(150);
    expect(resolveThreadFeedDrawDistance({ settling: true, platform: "ios" })).toBe(150);
    expect(resolveThreadFeedDrawDistance({ settling: false, platform: "android" })).toBe(900);
    expect(resolveThreadFeedDrawDistance({ settling: false, platform: "ios" })).toBe(400);
  });

  it("ignores sub-pixel composer overlay inset jitter while applying real height changes", () => {
    expect(resolveComposerOverlayInsetHeight(124, 124.4)).toBe(124);
    expect(resolveComposerOverlayInsetHeight(124, 124.9)).toBe(124);
    expect(resolveComposerOverlayInsetHeight(124, 123.2)).toBe(124);
    expect(resolveComposerOverlayInsetHeight(124, 126.2)).toBe(126);
    expect(resolveComposerOverlayInsetHeight(124, Number.NaN)).toBe(124);
    expect(resolveComposerOverlayInsetHeight(124, -10)).toBe(124);
  });

  it("only quarantines Android resume keyboard state when a keyboard is reported open without focused input", () => {
    expect(
      shouldQuarantineAndroidResumeKeyboard({
        ownedInputFocused: false,
        keyboardVisible: false,
        liveKeyboardHeight: 0,
      }),
    ).toBe(false);
    expect(
      shouldQuarantineAndroidResumeKeyboard({
        ownedInputFocused: true,
        keyboardVisible: true,
        liveKeyboardHeight: 320,
      }),
    ).toBe(false);
    expect(
      shouldQuarantineAndroidResumeKeyboard({
        ownedInputFocused: false,
        keyboardVisible: true,
        liveKeyboardHeight: 0,
      }),
    ).toBe(true);
    expect(
      shouldQuarantineAndroidResumeKeyboard({
        ownedInputFocused: false,
        keyboardVisible: false,
        liveKeyboardHeight: 280,
      }),
    ).toBe(true);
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
