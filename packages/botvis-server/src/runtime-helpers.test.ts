import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { BotvisControlPlane } from "./runtime.ts";
import {
  buildBotRoster,
  extractProcessStepPreview,
  formatBotMessagePreview,
  seedBotReadWatermarkBaselineIfNeeded,
  updateBotReadWatermark,
  validateBotAvatarValue,
} from "./runtime-helpers.ts";

const cleanups: Array<() => void> = [];

function createTestStore(options?: { now?: () => Date; skipSeed?: boolean }) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-roster-test-"));
  const cp = new BotvisControlPlane({
    dataDir: dir,
    ...(options?.now ? { now: options.now } : {}),
    ...(options?.skipSeed !== undefined ? { skipSeed: options.skipSeed } : {}),
  });
  cleanups.push(() => {
    cp.close();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, cp, store: cp.store, orchestrator: cp.orchestrator };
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
      "```botvis-quick-command",
      '{"items":[{"name":"Test","command":"pnpm test"}]}',
      "```",
    ].join("\n");
    expect(formatBotMessagePreview(raw)).toBe("巡检结果 站点 docs 响应 正常");
  });

  it("returns null for empty or placeholder responses", () => {
    expect(formatBotMessagePreview("   ")).toBeNull();
    expect(formatBotMessagePreview("(Empty response)")).toBeNull();
  });
});

describe("extractProcessStepPreview", () => {
  it("prefers the latest running or pending step and falls back to completed steps or detail", () => {
    expect(
      extractProcessStepPreview({
        process: {
          steps: [
            { id: "1", type: "reasoning", status: "completed", title: "Checked default account" },
            {
              id: "2",
              type: "reasoning",
              status: "running",
              title: "Reviewing account attribution records",
            },
            { id: "3", type: "command", status: "completed", title: "curl -s https://example.com" },
          ],
        },
      }),
    ).toBe("Reviewing account attribution records");

    expect(
      extractProcessStepPreview({
        process: {
          steps: [
            {
              id: "1",
              type: "reasoning",
              status: "running",
              title: "",
              detail: "**Analyzing** logs",
            },
          ],
        },
      }),
    ).toBe("Analyzing logs");

    expect(
      extractProcessStepPreview({
        process: {
          steps: [{ id: "1", type: "command", status: "completed", title: "Executed 2 commands" }],
        },
      }),
    ).toBe("Executed 2 commands");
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

  it("counts only actively replying conversations in running without double-counting tasks or runs", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-reddit", name: "reddit养号", enabled: true });

    const conv = store.inbox.createConversation({
      id: "conv-reddit",
      botId: "bot-reddit",
      title: "reddit养号",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-reddit",
      content: "",
      metadata: { status: "streaming" },
    });

    store.inbox.createTask({
      title: "[Schedule] Reddit 每日养号",
      description: "执行每日养号",
      scope: "bot",
      sourceConversationId: conv.id,
      assignedBotId: "bot-reddit",
      source: "schedule",
      status: "in_progress",
    });
    store.inbox.createTask({
      title: "[Schedule] Reddit 排队任务",
      description: "等待执行",
      scope: "bot",
      sourceConversationId: conv.id,
      assignedBotId: "bot-reddit",
      source: "schedule",
      status: "queued",
    });

    const roster = buildBotRoster(store, orchestrator);
    const bot = roster.find((b) => b.id === "bot-reddit");
    expect(bot?.running).toBe(1);
    expect(bot?.waiting).toBe(0);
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

  it("uses active process step or streaming reply content for lastMessagePreview while running", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-adsense", name: "Google Adsense管理", enabled: true });

    const convActive = store.inbox.createConversation({
      id: "conv-adsense-active",
      botId: "bot-adsense",
      title: "Google Adsense管理",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convActive.id,
      senderType: "user",
      senderId: "user",
      content: "@papikost-hub 帮我把这个网站提交一下adsese",
    });
    const streamingReply = store.inbox.addConversationMessage({
      conversationId: convActive.id,
      senderType: "bot",
      senderId: "bot-adsense",
      content: "",
      metadata: {
        status: "streaming",
        process: {
          startedAt: "2026-12-07T09:55:00Z",
          steps: [
            {
              id: "step-1",
              type: "reasoning",
              status: "completed",
              title: "Target site is absent from default account",
            },
            {
              id: "step-2",
              type: "reasoning",
              status: "running",
              title: "Reviewing account attribution records",
            },
          ],
        },
      },
    });

    const convIdle = store.inbox.createConversation({
      id: "conv-adsense-idle",
      botId: "bot-adsense",
      title: "历史对话",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convIdle.id,
      senderType: "bot",
      senderId: "bot-adsense",
      content: "昨天的巡检已完成",
      metadata: { status: "completed" },
    });

    // While content is still empty, preview should show the live running step from the streaming conversation.
    const rosterDuringStep = buildBotRoster(store, orchestrator);
    const duringStep = rosterDuringStep.find((b) => b.id === "bot-adsense");
    expect(duringStep?.running).toBe(1);
    expect(duringStep?.lastMessagePreview).toBe("Reviewing account attribution records");

    // A steered or queued follow-up notice should not replace the primary streaming step, and queued counts toward waiting.
    store.inbox.addConversationMessage({
      conversationId: convActive.id,
      senderType: "bot",
      senderId: "bot-adsense",
      content: "",
      metadata: {
        status: "steered",
        steeredIntoMessageId: streamingReply.id,
      },
    });
    const convQueued = store.inbox.createConversation({
      id: "conv-adsense-queued",
      botId: "bot-adsense",
      title: "排队会话",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convQueued.id,
      senderType: "bot",
      senderId: "bot-adsense",
      content: "",
      metadata: {
        status: "queued",
      },
    });
    const rosterWithSteer = buildBotRoster(store, orchestrator);
    const withSteer = rosterWithSteer.find((b) => b.id === "bot-adsense");
    expect(withSteer?.running).toBe(1);
    expect(withSteer?.waiting).toBe(1);
    expect(withSteer?.lastMessagePreview).toBe("Reviewing account attribution records");

    // Once the streaming reply starts emitting text, preview should show the streamed reply text.
    store.inbox.updateConversationMessage(streamingReply.id, {
      content: "## 提交进展\n已确认账号归属，正在提交 papikost-hub",
      metadata: {
        status: "streaming",
        process: {
          startedAt: "2026-12-07T09:55:00Z",
          steps: [
            {
              id: "step-2",
              type: "reasoning",
              status: "completed",
              title: "Reviewing account attribution records",
            },
          ],
        },
      },
    });
    const rosterDuringText = buildBotRoster(store, orchestrator);
    const duringText = rosterDuringText.find((b) => b.id === "bot-adsense");
    expect(duringText?.lastMessagePreview).toBe("提交进展 已确认账号归属，正在提交 papikost-hub");
  });

  it("tracks lastCompletedAt and hasUnreadCompletion across completions, mark read, and mark unread", () => {
    let clockMs = Date.parse("2026-12-07T08:00:00.000Z");
    const { store, orchestrator } = createTestStore({
      now: () => new Date(clockMs),
    });
    store.saveBot({ id: "bot-unread", name: "巡检 Bot", enabled: true });
    const conv = store.inbox.createConversation({
      id: "conv-unread",
      botId: "bot-unread",
      title: "巡检会话",
      scope: "bot",
    });

    // User-only or streaming/cancelled messages must not trigger unread completion.
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "user",
      senderId: "local-user",
      content: "帮我巡检所有站点",
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-unread",
      content: "正在巡检中",
      metadata: { status: "streaming" },
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-unread",
      content: "已取消",
      metadata: { status: "cancelled" },
    });

    let bot = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread");
    expect(bot?.lastCompletedAt).toBeNull();
    expect(bot?.hasUnreadCompletion).toBe(false);

    // Completed assistant reply marks Bot unread once streaming finishes.
    clockMs = Date.parse("2026-12-07T08:05:00.000Z");
    const activeMsgs = store.inbox.listConversationMessages(conv.id, 20);
    const streamingMsg = activeMsgs.find((m) => m.metadata?.status === "streaming");
    expect(streamingMsg).toBeDefined();
    store.inbox.updateConversationMessage(streamingMsg!.id, {
      content: "巡检完成，全部 12 个站点正常。",
      metadata: {
        status: "completed",
        process: {
          startedAt: "2026-12-07T08:00:00.000Z",
          completedAt: "2026-12-07T08:05:00.000Z",
          steps: [],
        },
      },
    });

    bot = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread");
    expect(bot?.lastCompletedAt).toBe("2026-12-07T08:05:00.000Z");
    expect(bot?.hasUnreadCompletion).toBe(true);

    // Marking read clears unread.
    clockMs = Date.parse("2026-12-07T08:06:00.000Z");
    updateBotReadWatermark(store, "bot-unread", {
      readAt: "2026-12-07T08:06:00.000Z",
      lastCompletedAt: bot?.lastCompletedAt,
    });
    bot = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread");
    expect(bot?.lastReadAt).toBe("2026-12-07T08:06:00.000Z");
    expect(bot?.hasUnreadCompletion).toBe(false);

    // Marking unread rewinds the watermark before lastCompletedAt.
    updateBotReadWatermark(store, "bot-unread", {
      unread: true,
      lastCompletedAt: bot?.lastCompletedAt,
    });
    bot = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread");
    expect(bot?.hasUnreadCompletion).toBe(true);

    // Marking read again, then completing a newer reply makes it unread once more.
    clockMs = Date.parse("2026-12-07T08:07:00.000Z");
    updateBotReadWatermark(store, "bot-unread", {
      readAt: "2026-12-07T08:07:00.000Z",
      lastCompletedAt: bot?.lastCompletedAt,
    });
    expect(
      buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread")?.hasUnreadCompletion,
    ).toBe(false);

    clockMs = Date.parse("2026-12-07T08:10:00.000Z");
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-unread",
      content: "第二轮巡检完成",
      metadata: {
        status: "completed",
        process: {
          startedAt: "2026-12-07T08:09:00.000Z",
          completedAt: "2026-12-07T08:10:00.000Z",
          steps: [],
        },
      },
    });
    bot = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-unread");
    expect(bot?.lastCompletedAt).toBe("2026-12-07T08:10:00.000Z");
    expect(bot?.hasUnreadCompletion).toBe(true);
  });

  it("seeds baseline watermark on pre-upgrade DBs so legacy conversations stay read while post-upgrade completions mark unread", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-upgrade-watermark-"));
    try {
      // Phase 1: Simulate an older DB before the watermark key existed, with historical replies.
      let clockMs = Date.parse("2026-12-07T07:00:00.000Z");
      const legacyCp = new BotvisControlPlane({
        dataDir: dir,
        skipSeed: true,
        now: () => new Date(clockMs),
      });
      legacyCp.store.saveBot({ id: "bot-legacy", name: "Legacy Bot", enabled: true });
      const conv = legacyCp.store.inbox.createConversation({
        id: "conv-legacy",
        botId: "bot-legacy",
        title: "历史对话",
        scope: "bot",
      });
      legacyCp.store.inbox.addConversationMessage({
        conversationId: conv.id,
        senderType: "bot",
        senderId: "bot-legacy",
        content: "历史回复内容",
        metadata: { status: "completed" },
      });
      // Simulate DB before watermark feature was ever seeded.
      legacyCp.store.sqliteHandle
        .prepare("DELETE FROM app_metadata WHERE key = 'botvis:bot-read-watermarks:v1'")
        .run();
      legacyCp.close();

      // Phase 2: Re-open at a later time -> upgrade baseline seeds to now, keeping historical replies read.
      clockMs = Date.parse("2026-12-07T09:00:00.000Z");
      const upgradedCp = new BotvisControlPlane({
        dataDir: dir,
        skipSeed: true,
        now: () => new Date(clockMs),
      });
      try {
        seedBotReadWatermarkBaselineIfNeeded(upgradedCp.store);
        let entry = upgradedCp.listBotRoster().find((b) => b.id === "bot-legacy");
        expect(entry?.hasUnreadCompletion).toBe(false);

        // New completion after upgrade baseline triggers unread.
        clockMs = Date.parse("2026-12-07T09:05:00.000Z");
        upgradedCp.store.inbox.addConversationMessage({
          conversationId: conv.id,
          senderType: "bot",
          senderId: "bot-legacy",
          content: "升级后的最新完成回复",
          metadata: { status: "completed" },
        });
        entry = upgradedCp.listBotRoster().find((b) => b.id === "bot-legacy");
        expect(entry?.hasUnreadCompletion).toBe(true);
      } finally {
        upgradedCp.close();
      }
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates custom bot avatar data URLs and blocks unsafe SVGs or oversized payloads", () => {
    expect(validateBotAvatarValue(null)).toBeNull();
    expect(validateBotAvatarValue("star:orange")).toBeNull();
    expect(validateBotAvatarValue("brand:botvis")).toBeNull();
    expect(
      validateBotAvatarValue(
        "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      ),
    ).toBeNull();

    const safeSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><circle cx="64" cy="64" r="32"/></svg>`,
    ).toString("base64");
    expect(validateBotAvatarValue(`data:image/svg+xml;base64,${safeSvg}`)).toBeNull();

    const scriptSvg = Buffer.from(`<svg><script>alert(1)</script></svg>`).toString("base64");
    expect(validateBotAvatarValue(`data:image/svg+xml;base64,${scriptSvg}`)).not.toBeNull();

    const externalSvg = Buffer.from(
      `<svg><image href="https://example.com/a.png"/></svg>`,
    ).toString("base64");
    expect(validateBotAvatarValue(`data:image/svg+xml;base64,${externalSvg}`)).not.toBeNull();

    expect(validateBotAvatarValue("data:text/html;base64,PGh0bWw+PC9odG1sPg==")).not.toBeNull();
    expect(validateBotAvatarValue(`data:image/png;base64,${"A".repeat(2_400_001)}`)).not.toBeNull();
  });
});
