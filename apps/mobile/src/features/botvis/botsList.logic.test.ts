import { describe, expect, it } from "vite-plus/test";

import {
  isBotCompletionUnread,
  resolveBotRowStatus,
  resolveMarkReadTimestamp,
} from "./botsList.logic";
import type { BotRosterItem } from "./types";

function makeBot(overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id: "bot-1",
    name: "Research Bot",
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
    lastCompletedAt: "2026-04-01T10:00:00.000Z",
    lastReadAt: null,
    hasUnreadCompletion: false,
    ...overrides,
  };
}

describe("isBotCompletionUnread", () => {
  it("returns false when PC already marked read even if legacy bot.unread inbox count is positive", () => {
    const bot = makeBot({
      unread: 5,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:05:00.000Z",
      hasUnreadCompletion: false,
    });
    expect(isBotCompletionUnread(bot)).toBe(false);
  });

  it("returns true when server reports hasUnreadCompletion: true", () => {
    const bot = makeBot({
      unread: 0,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(isBotCompletionUnread(bot)).toBe(true);
  });

  it("falls back to comparing lastCompletedAt vs lastReadAt when hasUnreadCompletion is omitted", () => {
    const unreadBot = makeBot({
      hasUnreadCompletion: undefined,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:59:59.000Z",
    });
    const readBot = makeBot({
      hasUnreadCompletion: undefined,
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:00:00.000Z",
    });
    expect(isBotCompletionUnread(unreadBot)).toBe(true);
    expect(isBotCompletionUnread(readBot)).toBe(false);
  });

  it("returns false while bot is running or waiting, or has no lastCompletedAt", () => {
    expect(isBotCompletionUnread(makeBot({ running: 1, hasUnreadCompletion: true }))).toBe(false);
    expect(isBotCompletionUnread(makeBot({ waiting: 1, hasUnreadCompletion: true }))).toBe(false);
    expect(
      isBotCompletionUnread(makeBot({ lastCompletedAt: null, hasUnreadCompletion: true })),
    ).toBe(false);
  });

  it("honors local optimistic read and unread overrides", () => {
    const unreadBot = makeBot({
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(
      isBotCompletionUnread(unreadBot, {
        mode: "read",
        readAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(false);

    // Newer completion after local read override becomes unread again
    const newerCompletionBot = makeBot({
      lastCompletedAt: "2026-04-01T10:05:00.000Z",
      lastReadAt: "2026-04-01T09:00:00.000Z",
      hasUnreadCompletion: true,
    });
    expect(
      isBotCompletionUnread(newerCompletionBot, {
        mode: "read",
        readAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(true);

    // Local mark-as-unread override applies to the matching completion
    const readBot = makeBot({
      lastCompletedAt: "2026-04-01T10:00:00.000Z",
      lastReadAt: "2026-04-01T10:05:00.000Z",
      hasUnreadCompletion: false,
    });
    expect(
      isBotCompletionUnread(readBot, {
        mode: "unread",
        targetCompletedAt: "2026-04-01T10:00:00.000Z",
      }),
    ).toBe(true);
    // Stale unread override for an older completion does not force unread
    expect(
      isBotCompletionUnread(readBot, {
        mode: "unread",
        targetCompletedAt: "2026-04-01T08:00:00.000Z",
      }),
    ).toBe(false);
  });
});

describe("resolveMarkReadTimestamp", () => {
  it("preserves a future lastCompletedAt so clock skew never leaves a bot unread", () => {
    const futureIso = "2099-01-01T00:00:00.000Z";
    expect(resolveMarkReadTimestamp(futureIso)).toBe(futureIso);
  });

  it("returns a valid ISO timestamp when lastCompletedAt is missing or in the past", () => {
    const pastIso = "2020-01-01T00:00:00.000Z";
    const resolved = resolveMarkReadTimestamp(pastIso);
    expect(Number.isNaN(Date.parse(resolved))).toBe(false);
    expect(Date.parse(resolved)).toBeGreaterThan(Date.parse(pastIso));
  });
});

describe("resolveBotRowStatus", () => {
  it("follows running > waiting > attention > unread > idle precedence", () => {
    const busyBot = makeBot({
      running: 1,
      waiting: 2,
      approvals: 1,
      needsAction: 2,
      hasUnreadCompletion: true,
    });
    expect(resolveBotRowStatus(busyBot, { running: 2 }, true)).toEqual({
      kind: "running",
      count: 2,
      characterState: "working",
    });

    expect(
      resolveBotRowStatus(
        makeBot({ waiting: 1, approvals: 1, needsAction: 1, hasUnreadCompletion: true }),
        { waiting: 3 },
        true,
      ),
    ).toEqual({
      kind: "waiting",
      count: 3,
      characterState: "waiting",
    });

    expect(
      resolveBotRowStatus(
        makeBot({ approvals: 1, needsAction: 2, hasUnreadCompletion: true }),
        undefined,
        true,
      ),
    ).toEqual({
      kind: "attention",
      count: 3,
      characterState: "attention",
    });

    expect(resolveBotRowStatus(makeBot({ hasUnreadCompletion: true }), undefined, true)).toEqual({
      kind: "unread",
      count: 1,
      characterState: "idle",
    });

    expect(resolveBotRowStatus(makeBot({ hasUnreadCompletion: false }), undefined, false)).toEqual({
      kind: "idle",
      count: 0,
      characterState: "idle",
    });
  });

  it("uses live thread counts even when server snapshot counts are still zero", () => {
    const idleServerBot = makeBot({ running: 0, waiting: 0, hasUnreadCompletion: true });
    expect(resolveBotRowStatus(idleServerBot, { running: 1 }, true)).toEqual({
      kind: "running",
      count: 1,
      characterState: "working",
    });
    expect(resolveBotRowStatus(idleServerBot, { waiting: 1 }, true)).toEqual({
      kind: "waiting",
      count: 1,
      characterState: "waiting",
    });
  });
});
