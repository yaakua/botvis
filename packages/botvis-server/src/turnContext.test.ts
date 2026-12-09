// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it as effectIt } from "@effect/vitest";
import type { DomainEvent } from "@botvis/contracts";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect } from "vite-plus/test";
import {
  turnContextFor,
  type TurnContextInput,
} from "../../../apps/server/src/orchestration-v2/TurnContext.ts";
import {
  BotvisTurnContextLive,
  isBotvisTurnContextRegistered,
  resolveBotvisTurnContext,
  type TurnContextProjectStoreLike,
  type TurnContextThreadsLike,
} from "./turnContext.ts";
import { BotvisControlPlane, makeBotvisControlPlaneLayer } from "./runtime.ts";

function setupHarness() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-turn-ctx-"));
  const cp = new BotvisControlPlane({ dataDir: tmpDir });
  const alphaPath = NodePath.join(tmpDir, "alpha-web");
  const betaPath = NodePath.join(tmpDir, "beta-api");
  NodeFS.mkdirSync(alphaPath, { recursive: true });
  NodeFS.mkdirSync(betaPath, { recursive: true });
  cp.syncWorkspaceProjects([
    { name: "alpha-web", path: alphaPath },
    { name: "beta-api", path: betaPath },
  ]);
  const projects = cp.store.listProjects();
  const alpha = projects.find((p) => p.name === "alpha-web")!;
  const beta = projects.find((p) => p.name === "beta-api")!;
  return { tmpDir, cp, alpha, beta };
}

function makeTurnInput(
  overrides: {
    readonly [K in keyof TurnContextInput]?: TurnContextInput[K] | undefined;
  } = {},
): TurnContextInput {
  return {
    threadId: overrides.threadId ?? ThreadId.make("thread-1"),
    projectId: overrides.projectId ?? ProjectId.make("proj-1"),
    messageId: overrides.messageId ?? MessageId.make("msg-1"),
    text: overrides.text ?? "Check status",
    createdBy: overrides.createdBy ?? "user",
    ...(overrides.interactionMode !== undefined
      ? { interactionMode: overrides.interactionMode }
      : {}),
    ...(overrides.deliveredMarker !== undefined
      ? { deliveredMarker: overrides.deliveredMarker }
      : {}),
  };
}

describe("BotvisTurnContextLive & resolveBotvisTurnContext", () => {
  effectIt.effect(
    "registers and unregisters BotvisTurnContextLive cleanly through TurnContext",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-turn-live-"));
        try {
          expect(isBotvisTurnContextRegistered()).toBe(false);
          const cpLayer = makeBotvisControlPlaneLayer({ dataDir: tmpDir });
          const fullLayer = Layer.mergeAll(
            cpLayer,
            BotvisTurnContextLive.pipe(Layer.provide(cpLayer)),
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Layer.build(fullLayer);
              expect(isBotvisTurnContextRegistered()).toBe(true);
              const emptyRes = yield* turnContextFor(
                makeTurnInput({ threadId: ThreadId.make("botvis:task:t1") }),
              );
              expect(emptyRes).toEqual({ text: "" });
            }),
          );

          expect(isBotvisTurnContextRegistered()).toBe(false);
        } finally {
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "assembles Bot thread context, detects global memory intent, persists enrichments, and emits deltas",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupHarness();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          const bot = cp.store.saveBot({
            id: "bot-ops",
            name: "Ops Bot",
            enabled: true,
            instructions: "Coordinate deployments and verify CI.",
            projectScope: { mode: "all" },
            tags: ["host-thread:bot-chat:ops-host"],
          });

          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "global",
            category: "constraint",
            summary: "Never force push main",
            sourceRef: "seed:1",
            contentRef: "inline:1",
            content: "Never force push to main.",
            userLocked: true,
          });
          cp.store.governance.saveBotMemory({
            botId: bot.id,
            scope: "bot",
            category: "preference",
            summary: "Prefer Canary",
            sourceRef: "seed:2",
            contentRef: "inline:2",
            content: "Prefer Canary rollouts before production.",
          });

          const conv = cp.store.inbox.createConversation({
            id: "conv-ops-1",
            botId: bot.id,
            title: "Ops Session",
          });

          // First turn: @beta-api mention + explicit global memory intent
          const first = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-1"),
              text: "全局记住: Always run smoke tests after deployment @beta-api",
            }),
          );

          expect(first.text).toContain("[Role: Ops Bot]");
          expect(first.text).toContain("Coordinate deployments and verify CI.");
          expect(first.text).toContain("Never force push to main.");
          expect(first.text).toContain("Prefer Canary rollouts before production.");
          expect(first.text).toContain(`beta-api (${beta.id}`);
          expect(first.marker).toBeTruthy();
          expect(first.update).toBeUndefined();

          const proposals = cp.store.governance.listMemoryProposals({
            botId: bot.id,
            status: "pending",
          });
          expect(proposals).toHaveLength(1);
          expect(proposals[0]?.targetScope).toBe("global");
          expect(proposals[0]?.proposedContent).toContain(
            "Always run smoke tests after deployment",
          );

          const enrichments = cp.store.inbox.listThreadTurnContexts(`botvis:conv:${conv.id}`);
          expect(enrichments).toHaveLength(1);
          expect(enrichments[0]?.messageId).toBe("user-msg-1");
          expect(enrichments[0]?.botId).toBe(bot.id);
          expect(enrichments[0]?.citations?.length).toBeGreaterThanOrEqual(2);
          expect(enrichments[0]?.projectHints?.map((h) => h.id)).toEqual([beta.id]);
          expect(enrichments[0]?.memoryProposalIds).toEqual([proposals[0]!.id]);

          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);
          expect(events.some((e) => e.type === "memory_proposal.created")).toBe(true);

          // Unchanged follow-up turn returns update: ""
          const second = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-2"),
              text: "全局记住: Always run smoke tests after deployment @beta-api",
              deliveredMarker: first.marker,
            }),
          );
          expect(second.update).toBe("");

          // Changing @Project hint emits dynamic delta without repeating [Role: ...]
          const third = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${conv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-3"),
              text: `Also inspect @${alpha.name}`,
              deliveredMarker: first.marker,
            }),
          );
          expect(third.update).toBeDefined();
          expect(third.update).not.toContain("[Role: Ops Bot]");
          expect(third.update).toContain(alpha.name);

          // Host-thread tag on bot also resolves cleanly as a Bot thread
          const hostRes = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make("bot-chat:ops-host"),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("user-msg-host"),
              text: "Status check",
            }),
          );
          expect(hostRes.text).toContain("[Role: Ops Bot]");
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  effectIt.effect(
    "assembles Project View context with botId=null, matches by normalized workspaceRoot, emits hash marker & update='' on unchanged follow-ups",
    () =>
      Effect.gen(function* () {
        const { tmpDir, cp, alpha, beta } = setupHarness();
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          // Seed global, project, ontology-related, and unrelated bot-private memories
          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "global",
            category: "constraint",
            summary: "Run vp lint",
            sourceRef: "seed:g1",
            contentRef: "inline:g1",
            content: "Always run vp lint before finishing.",
          });
          cp.store.governance.saveBotMemory({
            botId: null,
            scope: "project",
            projectId: alpha.id,
            category: "fact",
            summary: "Alpha uses Astro",
            sourceRef: "seed:p1",
            contentRef: "inline:p1",
            content: "alpha-web is built with Astro and Vite.",
          });
          cp.store.governance.saveBotMemory({
            botId: "bot-private",
            scope: "bot",
            category: "preference",
            summary: "Secret bot preference",
            sourceRef: "seed:b1",
            contentRef: "inline:b1",
            content: "Private bot-only instruction should not leak into Project View.",
          });

          const externalProjectId = ProjectId.make("t3-proj-external");
          const threadId = ThreadId.make("proj-thread-1");

          const projectStoreOpt: Option.Option<TurnContextProjectStoreLike> = Option.some({
            get: (projectId) =>
              Effect.succeed(
                projectId === externalProjectId
                  ? Option.some({ workspaceRoot: `${alpha.realPath}/`, title: "Alpha Web" })
                  : Option.none(),
              ),
          });
          const threadsOpt: Option.Option<TurnContextThreadsLike> = Option.some({
            getThreadShell: (id) =>
              Effect.succeed(
                id === threadId ? { id, projectId: externalProjectId, worktreePath: null } : null,
              ),
          });

          const first = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-1"),
              text: `remember globally: use pnpm test when checking @${beta.name}`,
            }),
            projectStoreOpt,
            threadsOpt,
          );

          expect(first.text).toContain(
            "[Botvis Project Memory, Ontology & Cross-Project Dispatch]",
          );
          expect(first.text).toContain(`Project: alpha-web (${alpha.id}`);
          expect(first.text).toContain("botvis_list_projects");
          expect(first.text).toContain("botvis_list_bots");
          expect(first.text).toContain("botvis_dispatch_project_task");
          expect(first.text).toContain("botvis_dispatch_bot_task");
          expect(first.text).toContain("botvis_list_quick_commands");
          expect(first.text).toContain("botvis_propose_quick_commands");
          expect(first.text).toContain("Always run vp lint before finishing.");
          expect(first.text).toContain("alpha-web is built with Astro and Vite.");
          expect(first.text).toContain(beta.name);
          expect(first.text).not.toContain("Private bot-only instruction");
          expect(first.marker).toBeTruthy();
          expect(first.update).toBeUndefined();

          const enrichments = cp.store.inbox.listThreadTurnContexts(String(threadId));
          expect(enrichments).toHaveLength(1);
          expect(enrichments[0]?.botId).toBeNull();
          expect(enrichments[0]?.projectId).toBe(alpha.id);
          expect(enrichments[0]?.memoryProposalIds).toHaveLength(1);
          expect(enrichments[0]?.projectHints?.map((p) => p.id)).toEqual([beta.id]);
          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);

          // Unchanged follow-up turn yields deterministic hash marker match and update: ""
          const second = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-2"),
              text: `follow up @${beta.name}`,
              deliveredMarker: first.marker,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(second.marker).toBe(first.marker);
          expect(second.update).toBe("");

          // Mentioning an enabled Bot injects [Mentioned Bot Context] so the active agent decides whether to sync/delegate
          const seoBot = cp.createBot({
            id: "bot-seo-sync",
            name: "关键词和网站分析助手",
            description: "负责关键词调研与站点评估",
            enabled: true,
          });
          const withBotMention = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId,
              projectId: externalProjectId,
              messageId: MessageId.make("proj-msg-3"),
              text: `把这些评审点记录下来，@${seoBot.name} 也同步记一下`,
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(withBotMention.text).toContain("[Mentioned Bot Context]");
          expect(withBotMention.text).toContain(seoBot.name);
          expect(withBotMention.text).toContain(seoBot.id);
          expect(withBotMention.text).toContain("botvis_dispatch_bot_task");

          // Mentioning a scheduled task managed by the active Bot injects [Mentioned Schedule Context]
          const botConv = cp.store.inbox.createConversation({
            title: "服务器监控对话",
            botId: seoBot.id,
            scope: "bot",
            projectId: null,
          });
          const botSchedule = cp.store.schedules.createSchedule({
            name: "服务器监控 · 每月 CDN/SSL 核对",
            promptTemplate: "先运行 ./check_certificates.py，然后核对 CDN 与 SSL 证书。",
            cron: "0 10 1 * *",
            timezone: "Asia/Shanghai",
            botId: seoBot.id,
            enabled: false,
          });
          const withScheduleMention = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make(`botvis:conv:${botConv.id}`),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("bot-msg-sched-1"),
              text: '帮我把 @"服务器监控 · 每月 CDN/SSL 核对" 改成每月 15 号早上 9 点执行并启用',
            }),
            projectStoreOpt,
            threadsOpt,
          );
          expect(withScheduleMention.text).toContain("[Mentioned Schedule Context]");
          expect(withScheduleMention.text).toContain(botSchedule.id);
          expect(withScheduleMention.text).toContain(botSchedule.name);
          expect(withScheduleMention.text).toContain("0 10 1 * *");
          expect(withScheduleMention.text).toContain("./check_certificates.py");
          expect(withScheduleMention.text).toContain("botvis_update_schedule");

          // Synthetic bot host project without matching bot/conversation returns empty
          const orphanHost = yield* resolveBotvisTurnContext(
            cp,
            makeTurnInput({
              threadId: ThreadId.make("unknown-host-thread"),
              projectId: ProjectId.make("botvis-chat-project"),
              messageId: MessageId.make("proj-msg-3"),
              text: "Hello",
            }),
          );
          expect(orphanHost).toEqual({ text: "" });
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
