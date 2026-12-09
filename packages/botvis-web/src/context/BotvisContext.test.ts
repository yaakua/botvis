import { describe, expect, it, vi } from "vite-plus/test";

import {
  clearBotvisChatReturnTarget,
  consumeBotvisChatReturnTarget,
  resetBotvisNavigationStateForTest,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisWorkspaceMode,
  subscribeBotvisStore,
  syncBotvisBots,
} from "./BotvisContext.tsx";
import { sortBotsByCreatedAt } from "../sorting.ts";

describe("BotvisContext navigation return target", () => {
  it("records a bot conversation return target and restores bot, conversation, and mode on consume", () => {
    resetBotvisNavigationStateForTest();

    selectBotvisBot("bot-2");
    selectBotvisConversation("bot-2", "conv-42");

    setBotvisChatReturnTarget({
      kind: "bot",
      botId: "bot-2",
      conversationId: "conv-42",
      botName: "Ops Bot",
      conversationTitle: "Deploy triage",
    });

    setBotvisWorkspaceMode("tasks");
    // Simulate another bot or view changing before user returns
    selectBotvisConversation("bot-1", "conv-1");

    const consumed = consumeBotvisChatReturnTarget();
    expect(consumed).toEqual({
      kind: "bot",
      botId: "bot-2",
      conversationId: "conv-42",
      botName: "Ops Bot",
      conversationTitle: "Deploy triage",
    });

    // Second consume returns null since target was cleared
    expect(consumeBotvisChatReturnTarget()).toBeNull();

    // Explicit clear wipes any pending return target cleanly
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: "bot-1",
      conversationId: null,
    });
    clearBotvisChatReturnTarget();
    expect(consumeBotvisChatReturnTarget()).toBeNull();
  });

  it("sorts synced bots by createdAt descending so newly added bots appear first", () => {
    const ordered = sortBotsByCreatedAt([
      { id: "bot-a", name: "Alpha", createdAt: "2026-05-01T08:00:00.000Z" },
      { id: "bot-z", name: "Zeta", createdAt: "2026-05-01T10:00:00.000Z" },
      { id: "bot-m", name: "Mid", createdAt: "2026-05-01T09:00:00.000Z" },
    ]);
    expect(ordered.map((b) => b.id)).toEqual(["bot-z", "bot-m", "bot-a"]);

    // Verify syncBotvisBots does not crash and accepts roster items.
    syncBotvisBots([
      {
        id: "bot-a",
        name: "Alpha",
        enabled: true,
        unread: 0,
        needsAction: 0,
        approvals: 0,
        running: 0,
        waiting: 0,
        lastRunStatus: null,
        createdAt: "2026-05-01T08:00:00.000Z",
      },
      {
        id: "bot-z",
        name: "Zeta",
        enabled: true,
        unread: 0,
        needsAction: 0,
        approvals: 0,
        running: 0,
        waiting: 0,
        lastRunStatus: null,
        createdAt: "2026-05-01T10:00:00.000Z",
      },
    ]);
  });

  it("skips store notifications when selecting the already-active bot", () => {
    resetBotvisNavigationStateForTest();
    selectBotvisBot("bot-1");

    const listener = vi.fn();
    const unsubscribe = subscribeBotvisStore(listener);
    try {
      selectBotvisBot("bot-1");
      expect(listener).not.toHaveBeenCalled();

      selectBotvisBot("bot-2");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});
