import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";

import { isHostThreadProtected } from "./conversationMaintenance.ts";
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
    expect(
      formatBotMessagePreview(
        '平台：抖音\n<botvis_form_submission> {"formId":"video","fields":[]} </botvis_form_submission>',
      ),
    ).toBe("平台：抖音");
    expect(formatBotMessagePreview('请选择\n```botvis-form\n{"id":"platform"}\n```')).toBe(
      "请选择",
    );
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
  it("tracks streaming conversations in running, queued/pending in waiting, and interactive cards in pendingConfirmations", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-ops", name: "网站统一运维", enabled: true });
    store.saveBot({ id: "bot-qa", name: "QA Bot", enabled: true });
    store.saveBot({ id: "bot-proj", name: "项目派发助手", enabled: true });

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

    const convChoice = store.inbox.createConversation({
      id: "conv-wait",
      botId: "bot-ops",
      title: "确认发布",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: convChoice.id,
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

    const convProjectConfirm = store.inbox.createConversation({
      id: "conv-proj-confirm",
      botId: "bot-proj",
      title: "多项目改造",
      scope: "bot",
    });
    const confirmMsg = store.inbox.addConversationMessage({
      conversationId: convProjectConfirm.id,
      senderType: "bot",
      senderId: "bot-proj",
      content: "请确认要操作的项目。",
      metadata: {
        status: "completed",
        projectAction: {
          title: "批量检查",
          taskPrompt: "检查依赖",
          selectionMode: "multiple",
          executionMode: "per_project",
          suggestedProjectIds: ["proj-a", "proj-b"],
          status: "pending",
        },
      },
    });

    const roster = buildBotRoster(store, orchestrator);
    const ops = roster.find((b) => b.id === "bot-ops");
    const qa = roster.find((b) => b.id === "bot-qa");
    const proj = roster.find((b) => b.id === "bot-proj");

    expect(ops?.running).toBe(1);
    expect(ops?.waiting).toBe(0);
    expect(ops?.pendingConfirmations).toBe(1);
    expect(ops?.pendingConfirmationConversationIds).toEqual(["conv-wait"]);
    expect(qa?.running).toBe(0);
    expect(qa?.waiting).toBe(1);
    expect(qa?.pendingConfirmations).toBe(0);
    // Skips empty pending placeholder and falls back to the latest suitable message.
    expect(qa?.lastMessagePreview).toBe("跑一遍登录回归");
    expect(proj?.running).toBe(0);
    expect(proj?.waiting).toBe(0);
    expect(proj?.pendingConfirmations).toBe(1);
    expect(proj?.pendingConfirmationConversationIds).toEqual(["conv-proj-confirm"]);
    expect(proj?.hasUnreadCompletion).toBe(false);

    // Once resolved, pendingConfirmations clears and unread completion can resume normally.
    store.inbox.updateConversationMessage(confirmMsg.id, {
      metadata: {
        projectAction: {
          title: "批量检查",
          taskPrompt: "检查依赖",
          selectionMode: "multiple",
          executionMode: "per_project",
          suggestedProjectIds: ["proj-a", "proj-b"],
          status: "confirmed",
        },
      },
    });
    const afterResolve = buildBotRoster(store, orchestrator).find((b) => b.id === "bot-proj");
    expect(afterResolve?.pendingConfirmations).toBe(0);
    expect(afterResolve?.pendingConfirmationConversationIds).toBeUndefined();
    expect(afterResolve?.hasUnreadCompletion).toBe(true);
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

  it("ignores orphaned streaming messages superseded by newer completed replies or archived conversations", () => {
    const { store, orchestrator } = createTestStore();
    store.saveBot({ id: "bot-video", name: "视频制作", enabled: true });

    const activeConv = store.inbox.createConversation({
      id: "conv_sched_video-1",
      botId: "bot-video",
      title: "历史视频重做",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: activeConv.id,
      senderType: "bot",
      senderId: "bot-video",
      content: "",
      metadata: { status: "streaming" },
    });
    store.inbox.addConversationMessage({
      conversationId: activeConv.id,
      senderType: "user",
      senderId: "local-user",
      content: "YouTube b站视频也要这么做",
    });
    store.inbox.addConversationMessage({
      conversationId: activeConv.id,
      senderType: "bot",
      senderId: "bot-video",
      content: "已更新全局指令 allChats。",
      metadata: { status: "completed" },
    });

    const archivedConv = store.inbox.createConversation({
      id: "conv-video-archived",
      botId: "bot-video",
      title: "已归档会话",
      scope: "bot",
    });
    store.inbox.addConversationMessage({
      conversationId: archivedConv.id,
      senderType: "bot",
      senderId: "bot-video",
      content: "",
      metadata: { status: "streaming" },
    });
    store.inbox.archiveConversation(archivedConv.id);

    const roster = buildBotRoster(store, orchestrator);
    const bot = roster.find((b) => b.id === "bot-video");
    expect(bot?.running).toBe(0);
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

  it("allows auto-archiving silent or expired-unread scheduled host threads while protecting active and unread user threads", () => {
    const makeShell = (
      id: string,
      overrides: Partial<OrchestrationV2ThreadShell> = {},
    ): OrchestrationV2ThreadShell =>
      ({
        id,
        status: "completed",
        activeRunId: null,
        deletedAt: null,
        archivedAt: null,
        pendingRuntimeRequest: null,
        hasActionableProposedPlan: false,
        pendingGuestMessageCount: 0,
        lastVisitedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
        latestRunCompletedAt: DateTime.makeUnsafe("2026-12-01T00:01:00.000Z"),
        updatedAt: DateTime.makeUnsafe("2026-12-01T00:01:00.000Z"),
        ...overrides,
      }) as unknown as OrchestrationV2ThreadShell;

    const silentSet = new Set(["conv_sched_silent_1"]);
    const cutoffMs = Date.parse("2026-12-08T00:00:00.000Z");

    // Silent completed schedule run is not unread-protected even when latestRunCompletedAt > lastVisitedAt.
    expect(
      isHostThreadProtected(makeShell("botvis:conv:conv_sched_silent_1"), {
        silentScheduleConvIds: silentSet,
        scheduleUnreadCutoffMs: cutoffMs,
      }),
    ).toBe(false);

    // Non-silent schedule run older than 7-day unread window is no longer blocked by initial lastVisitedAt.
    expect(
      isHostThreadProtected(makeShell("botvis:conv:conv_sched_old_report"), {
        silentScheduleConvIds: silentSet,
        scheduleUnreadCutoffMs: cutoffMs,
      }),
    ).toBe(false);

    // Recent non-silent schedule run within 7-day unread window stays protected until visited or expired.
    expect(
      isHostThreadProtected(
        makeShell("botvis:conv:conv_sched_recent_report", {
          lastVisitedAt: DateTime.makeUnsafe("2026-12-10T00:00:00.000Z"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-10T00:02:00.000Z"),
        }),
        {
          silentScheduleConvIds: silentSet,
          scheduleUnreadCutoffMs: cutoffMs,
        },
      ),
    ).toBe(true);

    // Regular user Bot conversation with unread completion stays protected regardless of schedule cutoff.
    expect(
      isHostThreadProtected(makeShell("botvis:conv:conv_user_chat"), {
        silentScheduleConvIds: silentSet,
        scheduleUnreadCutoffMs: cutoffMs,
      }),
    ).toBe(true);
  });

  it("strips process.steps from previewOnly roster queries and message card queries while preserving card metadata and completedAt", () => {
    const { store, orchestrator } = createTestStore({
      now: () => new Date("2026-12-20T01:00:00.000Z"),
    });
    store.saveBot({ id: "bot-heavy", name: "Heavy Bot", enabled: true });
    const conv = store.inbox.createConversation({
      id: "conv-heavy",
      botId: "bot-heavy",
      title: "Heavy Report",
      scope: "bot",
    });
    const longReport = `巡检完成：共检测 24 个站点全部健康。${"详细指标 ".repeat(800)}`;
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-heavy",
      content: "普通过程消息无卡片",
      metadata: {
        status: "completed",
        process: {
          steps: [{ id: "plain-1", type: "tool", status: "completed", title: "noop" }],
        },
      },
    });
    store.inbox.addConversationMessage({
      conversationId: conv.id,
      senderType: "bot",
      senderId: "bot-heavy",
      content: longReport,
      metadata: {
        status: "completed",
        hostMessageId: "host-msg-1",
        projectAction: { status: "pending", action: "dispatch", projectIds: ["p1"] },
        process: {
          startedAt: "2026-12-20T01:00:00.000Z",
          completedAt: "2026-12-20T01:02:30.000Z",
          steps: Array.from({ length: 30 }, (_, idx) => ({
            id: `step-${idx}`,
            type: "command",
            status: "completed",
            title: `curl -s https://site-${idx}.example.com`,
          })),
        },
      },
    });

    const cards = store.inbox.listRecentConversationMessageCards(conv.id, 100);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.metadata?.hostMessageId).toBe("host-msg-1");
    expect(cards[0]?.metadata?.projectAction).toEqual({
      status: "pending",
      action: "dispatch",
      projectIds: ["p1"],
    });
    expect(cards[0]?.metadata?.process).toBeUndefined();

    const roster = buildBotRoster(store, orchestrator);
    const bot = roster.find((b) => b.id === "bot-heavy");
    expect(bot?.lastMessagePreview?.startsWith("巡检完成：共检测 24 个站点全部健康。")).toBe(true);
    expect(bot?.lastCompletedAt).toBe("2026-12-20T01:02:30.000Z");
    expect(bot?.pendingConfirmations).toBe(1);
  });
});

describe("botSidebarPreferences appearance sync", () => {
  it("persists, merges partial patches, and normalizes appearance preferences", () => {
    const { cp } = createTestStore();
    const initial = cp.getBotSidebarPreferences();
    expect(initial.appearance).toBeNull();

    const first = cp.updateBotSidebarPreferences({
      appearance: {
        botLayout: "cards",
        recentSessionsEnabled: false,
        hiddenViewModes: ["tasks", "tasks", "bogus" as never],
      },
    });
    expect(first.appearance).toEqual({
      botLayout: "cards",
      sessionCenterMode: "hidden",
      recentSessionsEnabled: false,
      hostSwitcherEnabled: false,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["tasks"],
    });

    // Updating pinned bots alone preserves existing appearance.
    const afterPin = cp.updateBotSidebarPreferences({
      pinnedBotIds: ["bot-default", "bot-ops"],
    });
    expect(afterPin.appearance).toEqual(first.appearance);

    // Partial appearance patch merges onto stored appearance.
    const second = cp.updateBotSidebarPreferences({
      appearance: {
        sessionCenterMode: "inline",
        hostSwitcherEnabled: true,
        viewSwitcherEnabled: false,
      },
    });
    expect(second.appearance).toEqual({
      botLayout: "cards",
      sessionCenterMode: "inline",
      recentSessionsEnabled: true,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["tasks"],
    });
    expect(cp.getBotSidebarPreferences().appearance).toEqual(second.appearance);
  });
});

it("returns reading changes since the cursor and rejects stale bookmark resurrection", () => {
  const { cp } = createTestStore();
  const entry = { kind: "bookmark" as const, threadId: "one", at: 100, value: { title: "test" } };
  const first = cp.syncReadLater({ since: 0, changes: [entry] });
  expect(first.changes).toHaveLength(1);
  const removed = { ...entry, at: 101, value: null };
  cp.syncReadLater({ since: first.revision, changes: [removed] });
  const result = cp.syncReadLater({ since: first.revision, changes: [entry] });
  expect(result.changes).toEqual([removed]);
  expect(cp.syncReadLater({ since: result.revision, changes: [] }).changes).toEqual([]);
});
