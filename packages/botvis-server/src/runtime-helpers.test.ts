import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { BotvisControlPlane } from "./runtime.ts";
import { buildBotRoster, formatBotMessagePreview } from "./runtime-helpers.ts";

const cleanups: Array<() => void> = [];

function createTestStore() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-roster-test-"));
  const cp = new BotvisControlPlane({ dataDir: dir });
  cleanups.push(() => {
    cp.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
  return { store: cp.store, orchestrator: cp.orchestrator };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0, cleanups.length)) {
    cleanup();
  }
});

describe("formatBotMessagePreview", () => {
  it("strips markdown bullets, headings, choice blocks, and links", () => {
    const raw = [
      "## 巡检结果",
      "- 站点 [docs](https://example.com) 响应 **正常**",
      "```botvis-choice",
      '{"prompt":"继续？","options":["是"]}',
      "```",
    ].join("\n");
    expect(formatBotMessagePreview(raw)).toBe("巡检结果 站点 docs 响应 正常");
  });

  it("returns null for empty or placeholder responses", () => {
    expect(formatBotMessagePreview("   ")).toBeNull();
    expect(formatBotMessagePreview("(Empty response)")).toBeNull();
  });
});

describe("buildBotRoster", () => {
  it("tracks streaming conversations in running and pending/choice conversations in waiting", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-ops", name: "网站统一运维", enabled: true });
    store.saveBot({ id: "bot-qa", name: "QA Bot", enabled: true });

    const convStreaming = store.inbox.createConversation({
      id: "conv-stream",
      botId: "bot-ops",
      title: "巡检",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convStreaming.id,
      senderType: "user",
      senderId: "user",
      content: "检查生产站点健康状态",
    });
    store.inbox.addConversationMessage({
      conversationId: convStreaming.id,
      senderType: "bot",
      senderId: "bot-ops",
      content: "",
      metadata: { status: "streaming" },
    });

    const convWaiting = store.inbox.createConversation({
      id: "conv-wait",
      botId: "bot-ops",
      title: "确认发布",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convWaiting.id,
      senderType: "bot",
      senderId: "bot-ops",
      content: "是否现在执行重启？",
      metadata: { status: "completed", choiceCard: { prompt: "是否重启", options: [] } },
    });

    const convPending = store.inbox.createConversation({
      id: "conv-pending",
      botId: "bot-qa",
      title: "回归测试",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convPending.id,
      senderType: "user",
      senderId: "user",
      content: "跑一遍登录回归",
    });
    store.inbox.addConversationMessage({
      conversationId: convPending.id,
      senderType: "bot",
      senderId: "bot-qa",
      content: "",
      metadata: { status: "pending" },
    });

    const roster = buildBotRoster(store, orchestrator);
    const ops = roster.find((b) => b.id === "bot-ops");
    const qa = roster.find((b) => b.id === "bot-qa");

    expect(ops?.running).toBe(1);
    expect(ops?.waiting).toBe(1);
    expect(qa?.running).toBe(0);
    expect(qa?.waiting).toBe(1);
    // Skips empty pending placeholder and falls back to the latest suitable message.
    expect(qa?.lastMessagePreview).toBe("跑一遍登录回归");
  });

  it("reads past the first 50 messages and skips system/cancelled noise for lastMessagePreview", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-long", name: "长会话 Bot", enabled: true });
    const conv = store.inbox.createConversation({
      id: "conv-long",
      botId: "bot-long",
      title: "日常巡检",
      scope: "bot",
    });

    for (let i = 1; i <= 55; i += 1) {
      store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-long",
        content: `- 第 ${i} 条巡检记录：所有节点正常`,
        metadata: { status: "completed" },
      });
    }
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "system",
      senderId: "system",
      content: "internal system note",
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-long",
      content: "cancelled draft",
      metadata: { status: "cancelled" },
    });

    const roster = buildBotRoster(store, orchestrator);
    const bot = roster.find((b) => b.id === "bot-long");
    expect(bot?.lastMessagePreview).toBe("第 55 条巡检记录：所有节点正常");
  });
});
