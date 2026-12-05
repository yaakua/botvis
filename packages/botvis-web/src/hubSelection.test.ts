import { describe, expect, it } from "vite-plus/test";
import type { Conversation } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";
import {
  DEFAULT_BOT_ID,
  DEFAULT_CONVERSATION_ID,
  pickConversationForBot,
  resolveHubSelection,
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

function makeConv(id: string, botId: string | null, title = id): Conversation {
  return {
    id,
    botId,
    title,
    scope: "bot",
    projectId: null,
    createdAt: "2026-12-04T00:00:00Z",
    updatedAt: "2026-12-04T00:00:00Z",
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

    // If previous conversation belonged to a different bot, switch to active bot's conversation
    expect(pickConversationForBot(convs, "bot-alpha", DEFAULT_CONVERSATION_ID)).toBe(
      "conv-alpha-1",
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
});
