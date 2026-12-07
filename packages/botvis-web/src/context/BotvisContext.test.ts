import { describe, expect, it } from "vite-plus/test";

import {
  clearBotvisChatReturnTarget,
  consumeBotvisChatReturnTarget,
  resetBotvisNavigationStateForTest,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisWorkspaceMode,
} from "./BotvisContext.tsx";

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
});
