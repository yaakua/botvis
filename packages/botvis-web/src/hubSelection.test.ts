import { describe, expect, it } from "vite-plus/test";
import type { Conversation } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";
import {
  buildBotEditorSyncKey,
  buildConversationActivityMap,
  DEFAULT_BOT_ID,
  DEFAULT_CONVERSATION_ID,
  getVisibleBotConversations,
  isScheduleChildConversationId,
  pickConversationForBot,
  resolveHubSelection,
  sortBotConversations,
} from "./hubSelection.ts";

function makeBot(id: string, name: string): BotRosterItem {
  return {
    id,
    name,
    enabled: true,
    unread: 0,
    needsAction: 0,
    approvals: 0,
    running: 0,
    waiting: 0,
    lastRunStatus: null,
  };
}

function makeConv(
  id: string,
  botId: string | null,
  title = id,
  createdAt = "2026-12-04T00:00:00Z",
  updatedAt = createdAt,
): Conversation {
  return {
    id,
    botId,
    title,
    scope: "bot",
    projectId: null,
    createdAt,
    updatedAt,
  };
}

describe("resolveHubSelection", () => {
  it("auto-selects bot-default and conv-default on fresh install", () => {
    const bots = [makeBot("bot-alpha", "Alpha"), makeBot(DEFAULT_BOT_ID, "Botvis")];
    const convs = [
      makeConv("conv-alpha", "bot-alpha", "Alpha Chat"),
      makeConv(DEFAULT_CONVERSATION_ID, DEFAULT_BOT_ID, "Botvis Chat"),
    ];

    expect(resolveHubSelection(bots, convs, { botId: null, conversationId: null })).toEqual({
      botId: DEFAULT_BOT_ID,
      conversationId: DEFAULT_CONVERSATION_ID,
    });
  });

  it("keeps current selection across refreshes when valid and scopes conversation to the active bot", () => {
    const bots = [makeBot("bot-alpha", "Alpha"), makeBot(DEFAULT_BOT_ID, "Botvis")];
    const convs = [
      makeConv("conv-alpha-1", "bot-alpha"),
      makeConv("conv-alpha-2", "bot-alpha"),
      makeConv(DEFAULT_CONVERSATION_ID, DEFAULT_BOT_ID),
    ];

    expect(
      resolveHubSelection(bots, convs, { botId: "bot-alpha", conversationId: "conv-alpha-2" }),
    ).toEqual({
      botId: "bot-alpha",
      conversationId: "conv-alpha-2",
    });

    // If previous conversation belonged to a different bot, switch to active bot's latest tab
    expect(pickConversationForBot(convs, "bot-alpha", DEFAULT_CONVERSATION_ID)).toBe(
      "conv-alpha-2",
    );
  });

  it("falls back to remaining bot when bot-default is deleted, and resolves to null when 0 bots remain", () => {
    const remaining = [makeBot("bot-ops", "OpsAgent")];
    const convs = [
      makeConv(DEFAULT_CONVERSATION_ID, DEFAULT_BOT_ID),
      makeConv("conv-ops", "bot-ops"),
    ];

    expect(
      resolveHubSelection(remaining, convs, {
        botId: DEFAULT_BOT_ID,
        conversationId: DEFAULT_CONVERSATION_ID,
      }),
    ).toEqual({
      botId: "bot-ops",
      conversationId: "conv-ops",
    });

    expect(
      resolveHubSelection([], convs, {
        botId: DEFAULT_BOT_ID,
        conversationId: DEFAULT_CONVERSATION_ID,
      }),
    ).toEqual({
      botId: null,
      conversationId: null,
    });
  });

  it("places spawned newer conversations after the main conversation and allows closing secondary tabs only", () => {
    // Backend returns conversations ordered by updatedAt DESC (spawned task session first).
    const convs = [
      makeConv("conv-task-2", "bot-ops", "Task 2", "2026-12-05T17:00:00Z", "2026-12-05T17:30:00Z"),
      makeConv("conv-task-1", "bot-ops", "Task 1", "2026-12-05T16:53:00Z", "2026-12-05T17:10:00Z"),
      makeConv(
        "conv-main",
        "bot-ops",
        "网站统一运维",
        "2026-12-04T10:00:00Z",
        "2026-12-05T16:52:00Z",
      ),
    ];

    const sorted = sortBotConversations(convs, "bot-ops", "网站统一运维");
    expect(sorted.map((c) => c.id)).toEqual(["conv-main", "conv-task-1", "conv-task-2"]);

    // Main tab (index 0) cannot be hidden even if present in closedIds; secondary tabs can.
    const closed = new Set(["conv-main", "conv-task-1"]);
    const visible = getVisibleBotConversations(sorted, closed);
    expect(visible.map((c) => c.id)).toEqual(["conv-main", "conv-task-2"]);

    // Default selection picks the most recently active / newest visible tab.
    expect(pickConversationForBot(convs, "bot-ops", null, { botName: "网站统一运维" })).toBe(
      "conv-task-2",
    );
    // If preferred tab was closed, falls back to the remaining most recently active visible tab.
    expect(
      pickConversationForBot(convs, "bot-ops", "conv-task-1", {
        botName: "网站统一运维",
        closedConversationIds: closed,
      }),
    ).toBe("conv-task-2");
    // Live thread activity overrides stale conversation.updatedAt so the tab with the latest message wins.
    const activityMap = buildConversationActivityMap([
      {
        id: "botvis:conv:conv-main",
        latestUserMessageAt: "2026-12-05T18:00:00Z",
        updatedAt: "2026-12-05T18:00:05Z",
      },
      {
        id: "botvis:conv:conv-task-2",
        latestUserMessageAt: "2026-12-05T17:30:00Z",
        updatedAt: "2026-12-05T17:30:00Z",
      },
    ]);
    expect(
      pickConversationForBot(convs, "bot-ops", null, {
        botName: "网站统一运维",
        latestActivityAtByConversationId: activityMap,
      }),
    ).toBe("conv-main");
  });

  it("hides schedule child conversations by default and opens them only when requested", () => {
    const convs = [
      // Even if a schedule child conversation has an earlier createdAt, main chat stays pinned first.
      makeConv(
        "conv_sched_task-1",
        "bot-ops",
        "Reddit 晚间轮 · 12-07 22:23",
        "2026-12-03T10:00:00Z",
        "2026-12-07T22:25:00Z",
      ),
      makeConv(
        "conv-main",
        "bot-ops",
        "reddit养号",
        "2026-12-04T10:00:00Z",
        "2026-12-07T08:00:00Z",
      ),
    ];

    expect(isScheduleChildConversationId("conv_sched_task-1")).toBe(true);
    expect(isScheduleChildConversationId("conv-main")).toBe(false);

    const sorted = sortBotConversations(convs, "bot-ops", "reddit养号");
    expect(sorted.map((c) => c.id)).toEqual(["conv-main", "conv_sched_task-1"]);

    // Hidden from top tab bar by default.
    expect(getVisibleBotConversations(sorted, new Set()).map((c) => c.id)).toEqual(["conv-main"]);
    expect(
      pickConversationForBot(convs, "bot-ops", "conv_sched_task-1", { botName: "reddit养号" }),
    ).toBe("conv-main");

    // Visible and selectable once opened by clicking "Open Session".
    const opened = new Set(["conv_sched_task-1"]);
    expect(getVisibleBotConversations(sorted, new Set(), opened).map((c) => c.id)).toEqual([
      "conv-main",
      "conv_sched_task-1",
    ]);
    expect(
      pickConversationForBot(convs, "bot-ops", "conv_sched_task-1", {
        botName: "reddit养号",
        openedChildConversationIds: opened,
      }),
    ).toBe("conv_sched_task-1");
  });

  it("updates BotEditorForm sync key when persisted Bot fields change or manual refresh increments, while ignoring unrelated runtime counters", () => {
    const base: BotRosterItem = {
      ...makeBot("bot-srv", "服务器监控"),
      description: "Linux 服务器与 CDN/SSL 巡检",
      instructions: "旧职责说明",
      defaultProvider: "codex",
      defaultModel: "gpt-6.2-sol",
    };

    const initialKey = buildBotEditorSyncKey(base, 0);
    // Unrelated runtime counters (unread/running) should not reset unsaved edits.
    const withCounters: BotRosterItem = { ...base, unread: 3, running: 1 };
    expect(buildBotEditorSyncKey(withCounters, 0)).toBe(initialKey);
    // Persisted field changes (even without an updatedAt bump) immediately invalidate the key.
    const withNewInstructions: BotRosterItem = { ...base, instructions: "新职责说明" };
    expect(buildBotEditorSyncKey(withNewInstructions, 0)).not.toBe(initialKey);
    // Explicit manual refresh forces a fresh key.
    expect(buildBotEditorSyncKey(base, 1)).not.toBe(initialKey);
  });
});
