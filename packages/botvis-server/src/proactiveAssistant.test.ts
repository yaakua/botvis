// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";
import {
  formatActiveProactiveBriefingContext,
  isWithinQuietHours,
  reconcileStaleStalledSuggestions,
  resolveProactiveSuggestion,
  runProactiveAnalysisPass,
} from "./proactiveAssistant.ts";
import { BotvisControlPlane } from "./runtime.ts";

function createTestControlPlane(nowRef: { current: Date }) {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-proactive-test-"));
  const cp = new BotvisControlPlane({
    dataDir: tmpDir,
    disableAssetHubServer: true,
    now: () => nowRef.current,
  });
  return {
    cp,
    cleanup: () => {
      cp.close();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe("ProactiveAssistant 5-layer engine", () => {
  effectIt.effect(
    "extracts conditional follow-up, delivers briefing when release occurs, and auto-closes once website updates",
    () =>
      Effect.gen(function* () {
        const nowRef = { current: new Date("2026-12-25T10:00:00.000Z") };
        const { cp, cleanup } = createTestControlPlane(nowRef);
        yield* Effect.ensuring(
          Effect.gen(function* () {
            cp.store.proactive.updateConfig("bot-default", {
              quietHours: { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
            });

            const sourceBot = cp.store.saveBot({
              id: "bot-release",
              name: "Release",
              enabled: true,
            });
            const source = cp.store.inbox.createConversation({
              botId: sourceBot.id,
              scope: "bot",
              title: "Release planning",
            });
            const alerts: string[] = [];
            cp.subscribe((event) => {
              if (event.type === "proactive.desktop_notify")
                alerts.push(String(event.payload.botId));
            });
            // Step 1: User states a conditional follow-up (no explicit reminder requested)
            cp.store.inbox.addConversationMessage({
              conversationId: source.id,
              senderType: "user",
              senderId: "local-user",
              kind: "text",
              content: "等这个版本发布完，记得把官网的介绍也更新一下。",
            });

            const pass1 = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "post_turn",
              locale: "zh",
            });
            expect(pass1.run.extractedLoops).toBeGreaterThanOrEqual(1);
            expect(pass1.deliveredChatCount).toBe(0);

            // A release elsewhere triggers the original Bot's follow-up.
            nowRef.current = new Date("2026-12-25T12:00:00.000Z");
            cp.store.inbox.addConversationMessage({
              conversationId: "conv-default",
              senderType: "user",
              senderId: "local-user",
              kind: "text",
              content: "新版本已经发布成功了！",
            });

            const pass2 = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "post_turn",
              locale: "zh",
            });
            expect(pass2.deliveredChatCount).toBe(1);
            expect(pass2.briefing?.items[0]?.category).toBe("forgotten_followup");

            const item = pass2.briefing!.items[0]!;
            expect(item.conversationId).not.toBe(source.id);
            expect(item.conversationId).not.toBe("conv-default");
            expect(cp.store.inbox.getConversation(item.conversationId!)).toMatchObject({
              botId: sourceBot.id,
              title: item.title,
              scope: "bot",
            });
            expect(alerts).toEqual([sourceBot.id]);
            expect(
              formatActiveProactiveBriefingContext(cp, "bot-default", item.conversationId!),
            ).toBeNull();
            const message = cp.store.inbox.getConversationMessage(item.messageId!);
            expect(message?.content).toContain("新建会话");
            expect(message?.content).toContain(item.whatCanDo);
            expect(
              formatActiveProactiveBriefingContext(cp, "bot-default", "conv-default"),
            ).toBeNull();

            // TurnContext injects active briefing items so natural language replies map to suggestionId
            const ctxBlock = formatActiveProactiveBriefingContext(
              cp,
              sourceBot.id,
              item.conversationId,
            );
            expect(ctxBlock).toContain("[Active Proactive Assistant Briefing]");
            expect(ctxBlock).toContain(pass2.briefing!.items[0]!.id);
            expect(ctxBlock).toContain(source.id);
            expect(ctxBlock).toContain(item.whatFound);

            // Zero-activity fast exit skips LLM completely
            let llmCalls = 0;
            const passIdle = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "periodic",
              llmAnalyzer: async () => {
                llmCalls += 1;
                return null;
              },
            });
            expect(passIdle.run.status).toBe("skipped");
            expect(passIdle.run.skipReason).toBe("no_new_activity");
            expect(llmCalls).toBe(0);

            // Step 3: Subsequent message confirms website updated -> auto-closes open loop
            nowRef.current = new Date("2026-12-25T14:00:00.000Z");
            cp.store.inbox.addConversationMessage({
              conversationId: "conv-default",
              senderType: "user",
              senderId: "local-user",
              kind: "text",
              content: "官网的介绍已经更新完成了。",
            });
            const pass3 = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "post_turn",
              locale: "zh",
            });
            expect(pass3.run.closedLoops).toBeGreaterThanOrEqual(1);
            const remaining = cp.store.proactive.listOpenLoops({
              botId: "bot-default",
              status: ["open", "reminded"],
            });
            expect(remaining).toHaveLength(0);
          }),
          Effect.sync(cleanup),
        );
      }),
  );

  effectIt.effect(
    "creates a fresh default chat for unassigned items and preserves original reply numbers",
    () =>
      Effect.gen(function* () {
        const { cp, cleanup } = createTestControlPlane({
          current: new Date("2026-12-25T10:00:00Z"),
        });
        try {
          const previous = cp.store.inbox.createConversation({
            botId: "bot-default",
            title: "Last chat",
            scope: "bot",
          });
          cp.store.inbox.addConversationMessage({
            conversationId: previous.id,
            senderType: "user",
            senderId: "local-user",
            kind: "text",
            content: "查看发布进度",
          });
          cp.store.inbox.archiveConversation("conv-default");
          const result = yield* runProactiveAnalysisPass(cp, {
            passKind: "manual",
            locale: "zh",
            llmAnalyzer: async () => ({
              suggestions: ["检查文档", "检查构建"].map((title) => ({
                title,
                category: "risk_warning" as const,
                priority: "high" as const,
                whatFound: title,
                whyNow: "已发布",
                whatCanDo: title,
                actionPrompt: title,
                confidence: 1,
              })),
              modelLabel: "fixture",
              estimatedTokens: 0,
            }),
          });
          expect(result.deliveredChatCount).toBe(2);
          const [first, second] = result.briefing!.items;
          expect(first!.conversationId).not.toBe(previous.id);
          expect(cp.store.inbox.getConversation(first!.conversationId!)?.botId).toBe("bot-default");
          expect(first!.messageId).toBe(second!.messageId);
          resolveProactiveSuggestion(cp, first!.id, { action: "complete" });
          const prompt = formatActiveProactiveBriefingContext(
            cp,
            "bot-default",
            first!.conversationId,
          );
          expect(prompt).toContain("② id=" + second!.id);
          expect(prompt).not.toContain(first!.id);
        } finally {
          cleanup();
        }
      }),
  );

  effectIt.effect("splits concurrent Bot, project and scheduled reminders by verified source", () =>
    Effect.gen(function* () {
      const now = { current: new Date("2026-12-25T10:00:00Z") };
      const { cp, cleanup } = createTestControlPlane(now);
      try {
        const bot = cp.store.saveBot({ id: "bot-editor", name: "Editor", enabled: true });
        const other = cp.store.saveBot({ id: "bot-ops", name: "Ops", enabled: true });
        const sources = [
          cp.store.inbox.createConversation({ botId: bot.id, scope: "bot", title: "更新官网介绍" }),
          cp.store.inbox.createConversation({
            botId: other.id,
            scope: "bot",
            title: "更新官网介绍",
          }),
          cp.store.inbox.createConversation({
            botId: bot.id,
            scope: "project",
            projectId: "project-1",
            title: "Project",
          }),
          cp.store.inbox.createConversation({
            botId: other.id,
            id: "conv_sched_example",
            title: "Schedule",
          }),
        ];
        cp.store.proactive.updateConfig("bot-default", {
          dailyMessageLimit: 5,
          quietHours: { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
        });
        for (const source of sources) {
          cp.store.proactive.upsertOpenLoop({
            botId: "bot-default",
            kind: "open_loop",
            category: "forgotten_followup",
            title: source.title,
            summary: source.title,
            userIntent: source.title,
            triggerType: "time_due",
            dueAt: "2026-12-25T09:00:00Z",
            importance: "high",
            confidence: 1,
            dedupeKey: "test:" + source.id,
            sourceRefs: [{ kind: "conversation", refId: source.id, conversationId: source.id }],
          });
        }
        const result = yield* runProactiveAnalysisPass(cp, { passKind: "periodic", locale: "en" });
        expect(result.deliveredChatCount).toBe(4);
        const items = cp.store.proactive.listSuggestions({ botId: "bot-default" });
        expect(new Set(items.map((item) => item.conversationId)).size).toBe(4);
        for (const [index, source] of sources.entries()) {
          const item = items.find((s) => s.evidence[0]?.conversationId === source.id)!;
          const target = index < 2 ? source.botId! : "bot-default";
          expect(item.conversationId).not.toBe(source.id);
          expect(cp.store.inbox.getConversation(item.conversationId!)?.botId).toBe(target);
          expect(cp.store.inbox.getConversationMessage(item.messageId!)?.senderId).toBe(target);
          expect(formatActiveProactiveBriefingContext(cp, target, item.conversationId)).toContain(
            item.id,
          );
        }
        const again = yield* runProactiveAnalysisPass(cp, { passKind: "periodic" });
        expect(again.deliveredChatCount).toBe(0);
        const reminder = items.find((item) => item.evidence[0]?.conversationId === sources[0]!.id)!;
        resolveProactiveSuggestion(cp, reminder.id, { action: "complete" });
        expect(
          formatActiveProactiveBriefingContext(cp, bot.id, reminder.conversationId),
        ).toBeNull();
        const resolved = cp.store.inbox.getConversationMessage(reminder.messageId!);
        expect(resolved?.metadata?.proactiveCard).toMatchObject({
          items: [{ botId: bot.id, status: "completed" }],
        });

        // Confirmation in a reminder chat must not close another Bot's identical task.
        now.current = new Date("2026-12-25T10:05:00Z");
        const confirmation = cp.store.inbox.addConversationMessage({
          conversationId: reminder.conversationId!,
          senderType: "user",
          senderId: "local-user",
          kind: "text",
          content: "官网介绍已经更新好了。",
        });
        const otherItem = items.find(
          (item) => item.evidence[0]?.conversationId === sources[1]!.id,
        )!;
        const followup = yield* runProactiveAnalysisPass(cp, {
          passKind: "post_turn",
          llmAnalyzer: async () => ({
            completions: [{ loopId: otherItem.openLoopId!, sourceMessageId: confirmation.id }],
          }),
        });
        expect(followup.run.closedLoops).toBe(0);
      } finally {
        cleanup();
      }
    }),
  );

  effectIt.effect(
    "separates equal model suggestions by cited origin and rejects unverified sources",
    () =>
      Effect.gen(function* () {
        const { cp, cleanup } = createTestControlPlane({
          current: new Date("2026-12-25T10:00:00Z"),
        });
        try {
          const messages = ["editor", "ops"].map((name) => {
            const bot = cp.store.saveBot({ id: "bot-" + name, name, enabled: true });
            const chat = cp.store.inbox.createConversation({
              botId: bot.id,
              scope: "bot",
              title: name,
            });
            return cp.store.inbox.addConversationMessage({
              conversationId: chat.id,
              senderType: "user",
              senderId: "user",
              kind: "text",
              content: "Review the draft for " + name,
            });
          });
          const result = yield* runProactiveAnalysisPass(cp, {
            passKind: "manual",
            llmAnalyzer: async () => ({
              suggestions: [messages[0]!.id, messages[1]!.id, "unknown"].map((sourceMessageId) => ({
                sourceMessageId,
                category: "risk_warning" as const,
                priority: "high" as const,
                title: "Check draft",
                whatFound: "Draft unfinished",
                whyNow: "Due",
                whatCanDo: "Review",
                actionPrompt: "Review",
                confidence: 1,
              })),
            }),
          });
          expect(result.briefings.map((card) => card.items[0]?.botId).sort()).toEqual([
            "bot-default",
            "bot-editor",
            "bot-ops",
          ]);
          expect(result.deliveredChatCount).toBe(3);
          expect(
            result.briefings.find((card) => card.items[0]?.botId === "bot-default")?.items[0]
              ?.evidence,
          ).toEqual([]);
        } finally {
          cleanup();
        }
      }),
  );

  effectIt.effect(
    "enforces quiet hours queue, flushes after quiet hours, respects daily cap, and routes efficiency items to Inbox",
    () =>
      Effect.gen(function* () {
        const nowRef = { current: new Date("2026-12-25T23:30:00.000Z") };
        const { cp, cleanup } = createTestControlPlane(nowRef);
        yield* Effect.ensuring(
          Effect.gen(function* () {
            cp.store.proactive.updateConfig("bot-default", {
              quietHours: { enabled: true, start: "22:00", end: "08:00", timezone: "UTC" },
              dailyMessageLimit: 1,
              proactivityLevel: "balanced",
            });
            expect(
              isWithinQuietHours(nowRef.current, cp.store.proactive.getConfig().quietHours),
            ).toBe(true);

            // Add an expiring secret (triggers urgent risk_warning)
            cp.vault.createSecret({
              key: "TEST_EXPIRING_API_KEY",
              label: "Expiring API Key",
              value: "super-secret-value-123456",
              expiresAt: "2026-12-24T00:00:00.000Z",
            });

            // Add 3 repeated manual workflow mentions (triggers behavior_efficiency -> Decision Inbox)
            for (let i = 0; i < 3; i += 1) {
              nowRef.current = new Date(`2026-12-25T23:3${i}:00.000Z`);
              cp.store.inbox.addConversationMessage({
                conversationId: "conv-default",
                senderType: "user",
                senderId: "local-user",
                kind: "text",
                content: "帮我做一次发布前检查，确认版本更新和构建测试。",
              });
            }

            const quietPass = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "periodic",
              locale: "zh",
            });
            expect(quietPass.deliveredChatCount).toBe(0);
            expect(quietPass.queuedQuietHoursCount).toBeGreaterThanOrEqual(1);
            expect(quietPass.deliveredInboxCount).toBeGreaterThanOrEqual(1);

            // Efficiency suggestion materialized in Decision Inbox with proactiveSuggestionId
            const inboxIdeas = cp.store.inbox.listTasks({ status: "idea" });
            const linkedIdea = inboxIdeas.find(
              (t) => typeof t.metadata?.proactiveSuggestionId === "string",
            );
            expect(linkedIdea).toBeDefined();

            // Advance past quiet hours -> queued chat alert flushes cleanly
            nowRef.current = new Date("2026-12-26T09:15:00.000Z");
            const flushPass = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "periodic",
              locale: "zh",
            });
            expect(flushPass.deliveredChatCount).toBe(1);

            // Resolve suggestion -> updates feedback weight, chat card, and supports reopen
            const sugId = flushPass.briefing!.items[0]!.id;
            const dismissed = resolveProactiveSuggestion(cp, sugId, { action: "dismiss" });
            expect(dismissed.suggestion.status).toBe("dismissed");
            const riskStat = dismissed.snapshot.feedbackStats.find(
              (s) => s.category === "risk_warning",
            );
            expect(riskStat?.weight).toBeLessThan(1.0);

            const reopened = resolveProactiveSuggestion(cp, sugId, { action: "reopen" });
            expect(reopened.suggestion.status).toBe("pending");
          }),
          Effect.sync(cleanup),
        );
      }),
  );

  effectIt.effect(
    "blocks personal_care suggestions when opt-in toggle is off and respects cross-project ontology discovery",
    () =>
      Effect.gen(function* () {
        const nowRef = { current: new Date("2026-12-25T10:00:00.000Z") };
        const { cp, cleanup } = createTestControlPlane(nowRef);
        yield* Effect.ensuring(
          Effect.gen(function* () {
            cp.store.proactive.updateConfig("bot-default", {
              quietHours: { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
              categories: { personal_care: false },
            });

            const projA = cp.store.saveProject({
              id: "proj-growth",
              rootGroupId: "rg-1",
              hostId: "local",
              name: "GrowthApp",
              realPath: "/tmp/growth-app",
              workspaceRoot: "/tmp/growth-app",
              gitCommonDir: null,
              remoteUrl: null,
              defaultBranch: null,
              scanFingerprint: "fp-growth",
              kind: "web",
              derivedTags: [],
              userTags: [],
              aliases: [],
              logoRef: null,
              userLogoRef: null,
              status: "active",
              lastSeenAt: null,
            });
            const projB = cp.store.saveProject({
              id: "proj-seo",
              rootGroupId: "rg-1",
              hostId: "local",
              name: "SeoEngine",
              realPath: "/tmp/seo-engine",
              workspaceRoot: "/tmp/seo-engine",
              gitCommonDir: null,
              remoteUrl: null,
              defaultBranch: null,
              scanFingerprint: "fp-seo",
              kind: "web",
              derivedTags: [],
              userTags: [],
              aliases: [],
              logoRef: null,
              userLogoRef: null,
              status: "active",
              lastSeenAt: null,
            });
            cp.store.governance.saveBotMemory({
              botId: "bot-default",
              scope: "project",
              projectId: projB.id,
              category: "fact",
              summary: "已验证 SEO 自动化推广流水线",
              content: "项目拥有完整的 SEO 自动化推广与批量内容生成流水线。",
              sourceRef: "manual",
              contentRef: "inline:seo",
            });
            const convA = cp.store.inbox.createConversation({
              botId: "bot-default",
              title: "GrowthApp Chat",
              scope: "project",
              projectId: projA.id,
            });
            cp.store.inbox.addConversationMessage({
              conversationId: convA.id,
              senderType: "user",
              senderId: "local-user",
              kind: "text",
              content: "这个项目最近获客和流量遇到瓶颈，有没有办法加速增长？",
            });

            const res = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "daily_deep",
              locale: "zh",
              llmAnalyzer: async () => ({
                suggestions: [
                  {
                    category: "personal_care",
                    title: "Rest reminder",
                    whatFound: "Should be filtered out",
                    whyNow: "Now",
                    whatCanDo: "None",
                    actionPrompt: "None",
                    confidence: 0.99,
                  },
                ],
                modelLabel: "mock/cheap",
                estimatedTokens: 120,
              }),
            });

            expect(res.run.estimatedTokens).toBe(120);
            const allSugs = cp.store.proactive.listSuggestions({ botId: "bot-default" });
            expect(allSugs.some((s) => s.category === "personal_care")).toBe(false);
            expect(allSugs.some((s) => s.category === "cross_project_opportunity")).toBe(true);
          }),
          Effect.sync(cleanup),
        );
      }),
  );

  effectIt.effect(
    "audits existing unlocked memories against recent user behavior, auto-heals with one-click revert, and protects userLocked memories",
    () =>
      Effect.gen(function* () {
        const nowRef = { current: new Date("2026-12-27T09:10:00.000Z") };
        const { cp, cleanup } = createTestControlPlane(nowRef);
        yield* Effect.ensuring(
          Effect.gen(function* () {
            cp.store.proactive.updateConfig("bot-default", {
              quietHours: { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
            });

            const outdatedMem = cp.store.governance.saveBotMemory({
              botId: "bot-default",
              scope: "bot",
              category: "preference",
              recallMode: "on_demand",
              summary: "使用 npm 跑脚本",
              content: "运行构建与测试脚本时默认使用 npm。",
              sourceRef: "auto:old",
              contentRef: "inline:old-npm",
            });
            const noisyAlwaysMem = cp.store.governance.saveBotMemory({
              botId: null,
              scope: "global",
              category: "preference",
              recallMode: "always",
              summary: "每次回复都附长模板",
              content: "每次回复都附上完整检查清单。",
              sourceRef: "auto:always",
              contentRef: "inline:always-checklist",
            });
            const triviaMem = cp.store.governance.saveBotMemory({
              botId: "bot-default",
              scope: "bot",
              category: "fact",
              recallMode: "on_demand",
              summary: "今天下午三点开短会",
              content: "今天下午三点开一个临时短会。",
              sourceRef: "auto:trivia",
              contentRef: "inline:trivia",
            });
            const lockedMem = cp.store.governance.saveBotMemory({
              botId: null,
              scope: "global",
              category: "constraint",
              recallMode: "always",
              summary: "严禁明文保存密钥",
              content: "严禁在代码或记忆中写入明文密钥。",
              sourceRef: "manual",
              contentRef: "inline:locked-sec",
              userLocked: true,
            });

            const conv = cp.store.inbox.createConversation({
              botId: "bot-default",
              title: "Daily Work",
              scope: "bot",
              projectId: null,
            });
            cp.store.inbox.addConversationMessage({
              conversationId: conv.id,
              senderType: "user",
              senderId: "local-user",
              kind: "text",
              content: "最近都改用 vp 跑测试了，别再用 npm，也别每次回复都附长清单。",
            });

            yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "daily_deep",
              locale: "zh",
              llmAnalyzer: async () => ({
                memoryActions: [
                  {
                    action: "update",
                    targetMemoryId: outdatedMem.id,
                    summary: "使用 vp 跑脚本",
                    content: "运行构建与测试脚本时默认使用 vp。",
                    reason: "用户近期行为已全面切换为 vp。",
                    confidence: 0.92,
                  },
                  {
                    action: "downgrade_recall",
                    targetMemoryId: noisyAlwaysMem.id,
                    reason: "用户反馈无需每次附长清单，改为按需加载。",
                    confidence: 0.88,
                  },
                  {
                    action: "forget",
                    targetMemoryId: triviaMem.id,
                    reason: "一次性临时会议信息已过期。",
                    confidence: 0.9,
                  },
                  {
                    action: "forget",
                    targetMemoryId: lockedMem.id,
                    reason: "Should never forget locked memory",
                    confidence: 0.99,
                  },
                  {
                    action: "forget",
                    targetMemoryId: outdatedMem.id,
                    reason: "Low confidence duplicate ignored",
                    confidence: 0.5,
                  },
                ],
                modelLabel: "mock/deep",
                estimatedTokens: 200,
              }),
            });

            // 1. Outdated memory was superseded non-destructively and can be reverted in one click
            expect(cp.store.governance.getBotMemory(outdatedMem.id)?.status).toBe("superseded");
            const activeBotMems = cp.store.governance.listBotMemories({
              botId: "bot-default",
              scope: "bot",
              status: "active",
            });
            const updatedMem = activeBotMems.find((m) => m.supersedesMemoryId === outdatedMem.id);
            expect(updatedMem).toBeDefined();
            expect(updatedMem?.content).toContain("vp");
            expect(updatedMem?.recallMode).toBe("on_demand");
            expect(updatedMem?.createdBy).toBe("proactive_auto");

            // 2. Over-triggering global memory was downgraded to on_demand non-destructively
            expect(cp.store.governance.getBotMemory(noisyAlwaysMem.id)?.status).toBe("superseded");
            const activeGlobals = cp.store.governance.listBotMemories({
              scope: "global",
              status: "active",
            });
            const downgradedGlobal = activeGlobals.find(
              (m) => m.supersedesMemoryId === noisyAlwaysMem.id,
            );
            expect(downgradedGlobal?.recallMode).toBe("on_demand");

            // 3. One-off trivia was forgotten (restorable)
            expect(cp.store.governance.getBotMemory(triviaMem.id)?.status).toBe("forgotten");

            // 4. userLocked memory was untouched
            expect(cp.store.governance.getBotMemory(lockedMem.id)?.status).toBe("active");

            // 5. Reverting the proactive update restores the original memory cleanly
            const reverted = cp.store.governance.revertBotMemory(updatedMem!.id);
            expect(reverted.revertedMemory.status).toBe("forgotten");
            expect(reverted.restoredMemory?.id).toBe(outdatedMem.id);
            expect(reverted.restoredMemory?.status).toBe("active");
          }),
          Effect.sync(cleanup),
        );
      }),
  );

  effectIt.effect(
    "excludes historical [Schedule] occurrences and already-alerted tasks from stalled-task suggestions, auto-clears legacy false alarms, and caps Inbox delivery",
    () =>
      Effect.gen(function* () {
        const nowRef = { current: new Date("2026-12-27T08:10:00.000Z") };
        const { cp, cleanup } = createTestControlPlane(nowRef);
        yield* Effect.ensuring(
          Effect.gen(function* () {
            cp.store.proactive.updateConfig("bot-default", {
              quietHours: { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
              dailyMessageLimit: 2,
              proactivityLevel: "balanced",
            });

            const fiveDaysAgo = "2026-12-22T08:00:00.000Z";

            // 1. Historical failed [Schedule] task should NEVER generate a stalled-task alert
            const schedTask = cp.store.inbox.createTask({
              title: "[Schedule] youtube运营 · 每日视频复盘与发布",
              description: "Daily YouTube review",
              scope: "bot",
              assignedBotId: "bot-default",
              source: "schedule",
              scheduleId: "sched-yt-1",
              status: "failed",
              needsAction: true,
            });
            cp.store.inbox.upsertTaskRow({ ...schedTask, updatedAt: fiveDaysAgo });

            // 2. Non-schedule failed task already has needsAction=true -> do NOT wrap in a duplicate proactive task
            const alreadyNeedsActionTask = cp.store.inbox.createTask({
              title: "已有待处理提醒的失败任务",
              description: "Already surfaced directly",
              scope: "bot",
              assignedBotId: "bot-default",
              source: "manual",
              status: "failed",
              needsAction: true,
            });
            cp.store.inbox.upsertTaskRow({ ...alreadyNeedsActionTask, updatedAt: fiveDaysAgo });

            // 3. Simulate a legacy false-positive proactive suggestion + inbox idea task pointing to schedTask
            const legacyLoop = cp.store.proactive.upsertOpenLoop({
              botId: "bot-default",
              kind: "open_loop",
              category: "progress_followup",
              title: schedTask.title,
              summary: schedTask.description,
              userIntent: schedTask.title,
              triggerType: "stalled_progress",
              relatedTaskIds: [schedTask.id],
              dedupeKey: `stalled:${schedTask.id}`,
            });
            const legacyIdea = cp.store.inbox.createTask({
              title: `跟进停滞任务：${schedTask.title}`,
              description: "Legacy false positive",
              scope: "bot",
              assignedBotId: "bot-default",
              source: "system",
              status: "idea",
              needsAction: true,
              metadata: {
                inboxProposal: {
                  kind: "finding",
                  dedupeKey: `sug:stalled:${schedTask.id}`,
                  resolution: null,
                },
              },
            });
            const legacySug = cp.store.proactive.createOrUpdateSuggestion({
              botId: "bot-default",
              openLoopId: legacyLoop.id,
              category: "progress_followup",
              priority: "high",
              deliveryChannel: "inbox",
              title: `跟进停滞任务：${schedTask.title}`,
              whatFound: "Legacy false positive",
              whyNow: "Legacy",
              whatCanDo: "Check",
              primaryActionLabel: "检查状态",
              actionKind: "chat_prompt",
              actionPrompt: "Check",
              evidence: [{ kind: "task", refId: schedTask.id, label: schedTask.title }],
              analysisMeta: {
                passKind: "periodic",
                modelLabel: null,
                dataScopes: ["tasks"],
                estimatedTokens: 0,
                confidence: 0.85,
                score: 0.9,
                analyzedAt: fiveDaysAgo,
              },
              inboxTaskId: legacyIdea.id,
              status: "pending",
              dedupeKey: `sug:stalled:${schedTask.id}`,
            });
            cp.store.inbox.upsertTaskRow({
              ...legacyIdea,
              metadata: { ...legacyIdea.metadata, proactiveSuggestionId: legacySug.id },
            });

            // 4. Create 4 genuinely stalled non-schedule in_progress tasks (needsAction=false, 5 days old)
            for (let i = 1; i <= 4; i += 1) {
              const stalled = cp.store.inbox.createTask({
                title: `进行中停滞任务 ${i}`,
                description: `Quietly stuck task ${i}`,
                scope: "bot",
                assignedBotId: "bot-default",
                source: "manual",
                status: "in_progress",
                needsAction: false,
              });
              cp.store.inbox.upsertTaskRow({ ...stalled, updatedAt: fiveDaysAgo });
            }

            const pass = yield* runProactiveAnalysisPass(cp, {
              botId: "bot-default",
              passKind: "periodic",
              locale: "zh",
            });

            // Legacy false-positive [Schedule] suggestion and its linked Inbox task were auto-cleared
            expect(cp.store.proactive.getSuggestion(legacySug.id)?.status).toBe("dismissed");
            expect(cp.store.proactive.getOpenLoop(legacyLoop.id)?.status).toBe("dismissed");
            const clearedIdea = cp.store.inbox.getTask(legacyIdea.id);
            expect(clearedIdea?.status).toBe("cancelled");
            expect(clearedIdea?.needsAction).toBe(false);

            // Auto-cleanup did not penalize progress_followup feedback weight
            const progressStat = cp.store.proactive
              .getFeedbackStats("bot-default")
              .find((s) => s.category === "progress_followup");
            expect(progressStat?.weight ?? 1.0).toBe(1.0);

            // Neither the schedule task nor the already-needsAction failed task generated a suggestion
            const allPending = cp.store.proactive.listSuggestions({
              botId: "bot-default",
              status: "pending",
            });
            expect(allPending.some((s) => s.title.includes("[Schedule]"))).toBe(false);
            expect(allPending.some((s) => s.title.includes("已有待处理提醒的失败任务"))).toBe(
              false,
            );

            // Inbox delivery is capped at dailyMessageLimit (2), NOT all 4 stalled tasks
            expect(pass.deliveredInboxCount).toBe(2);
            expect(allPending).toHaveLength(2);

            // Reconcile is idempotent when invoked directly
            expect(reconcileStaleStalledSuggestions(cp, "bot-default", nowRef.current, true)).toBe(
              0,
            );
          }),
          Effect.sync(cleanup),
        );
      }),
  );
});
