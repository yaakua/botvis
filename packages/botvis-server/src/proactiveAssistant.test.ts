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

            // Step 1: User states a conditional follow-up (no explicit reminder requested)
            cp.store.inbox.addConversationMessage({
              conversationId: "conv-default",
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

            // Step 2: Release completes without website update -> triggers briefing in conv-default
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

            // TurnContext injects active briefing items so natural language replies map to suggestionId
            const ctxBlock = formatActiveProactiveBriefingContext(
              cp,
              "bot-default",
              "conv-default",
            );
            expect(ctxBlock).toContain("[Active Proactive Assistant Briefing]");
            expect(ctxBlock).toContain(pass2.briefing!.items[0]!.id);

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
});
