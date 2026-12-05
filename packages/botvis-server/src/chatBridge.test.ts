// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  ProviderRegistry,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import {
  cancelBotvisChatTurn,
  launchBotvisChatTurn,
  launchBotvisTaskSession,
  reconcileStaleBotvisChatMessages,
  resolveHostModelSelection,
  retryBotvisChatMessage,
} from "./chatBridge.ts";
import { BotvisControlPlane } from "./runtime.ts";

function makeFakeProvider(
  instanceId: string,
  driver: string,
  models: ReadonlyArray<{ slug: string; name: string }>,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver,
    displayName: instanceId,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: models.map((m) => ({ slug: m.slug, name: m.name })),
  } as unknown as ServerProvider;
}

describe("Botvis chatBridge", () => {
  it("resolves the user-selected instanceId, model, and options instead of bot default", () => {
    const providers = [
      makeFakeProvider("claudeAgent", "claudeAgent", [
        { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      ]),
      makeFakeProvider("antigravity-dichtlulla", "antigravity", [
        { slug: "gemini-3-pro", name: "Gemini 3 Pro" },
      ]),
    ];

    const resolved = resolveHostModelSelection(
      providers,
      {
        provider: "antigravity",
        instanceId: "antigravity-dichtlulla",
        model: "gemini-3-pro",
        modelOptions: [{ id: "effort", value: "medium" }],
      },
      {
        id: "bot-default",
        name: "Botvis",
        enabled: true,
        defaultProvider: "claude",
        defaultModel: "claude-sonnet-4-5",
      },
    );

    expect(resolved).not.toBeNull();
    expect(resolved?.providerId).toBe("antigravity");
    expect(resolved?.instanceId).toBe("antigravity-dichtlulla");
    expect(resolved?.model).toBe("gemini-3-pro");
    expect(resolved?.modelSelection.options).toEqual([{ id: "effort", value: "medium" }]);
  });

  it.effect("dispatches a real provider turn and writes the assistant reply back to the message", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const conv = cp.store.inbox.createConversation({
          title: "Direct Chat",
          botId: "bot-default",
          scope: "bot",
        });
        const dispatched = cp.sendConversationMessage(conv.id, {
          content: "你好",
          targetBotId: "bot-default",
          executorSpec: {
            provider: "antigravity",
            instanceId: "antigravity-dichtlulla",
            model: "gemini-3-pro",
            modelOptions: [{ id: "effort", value: "medium" }],
          },
          deferBotChatReply: true,
        });

        expect(dispatched.reply.content).toBe("");
        expect(dispatched.reply.metadata?.status).toBe("pending");

        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        const capturedSelections: ModelSelection[] = [];
        const runId = RunId.make("run:test-1");
        const threadId = ThreadId.make(`botvis:conv:${conv.id}`);

        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          if (
            ev.type === "conversation.message_updated" &&
            ev.payload?.status === "completed"
          ) {
            resolveDone();
          }
        });

        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-dichtlulla", "antigravity", [
              { slug: "gemini-3-pro", name: "Gemini 3 Pro" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: () =>
            Effect.succeed({
              project: { id: ProjectId.make("botvis-chat-project") } as never,
              created: false,
            }),
        });
        const fakeThreads = Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: (input) => {
            if (input.modelSelection) capturedSelections.push(input.modelSelection);
            return Effect.succeed({
              run: { id: runId, status: "running" },
            } as never);
          },
          streamDomainEvents: Stream.empty,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: runId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:assistant-1"),
                  role: "assistant",
                  runId,
                  text: "你好！我可以帮你分析代码、管理任务和回答问题。",
                  streaming: false,
                },
              ],
              runs: [{ id: runId, status: "completed" }],
            } as never),
        });

        const launched = yield* launchBotvisChatTurn({
          cp,
          conversationId: conv.id,
          replyMessageId: dispatched.reply.id,
          bot: dispatched.routePlan.bot ?? null,
          userContent: "你好",
          executorSpec: {
            provider: "antigravity",
            instanceId: "antigravity-dichtlulla",
            model: "gemini-3-pro",
            modelOptions: [{ id: "effort", value: "medium" }],
          },
        }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

        expect(launched).toBe(true);
        yield* Effect.promise(() => donePromise);

        expect(capturedSelections).toHaveLength(1);
        expect(String(capturedSelections[0]?.instanceId)).toBe("antigravity-dichtlulla");
        expect(capturedSelections[0]?.model).toBe("gemini-3-pro");

        const updated = cp.store.inbox.getConversationMessage(dispatched.reply.id);
        expect(updated?.content).toBe("你好！我可以帮你分析代码、管理任务和回答问题。");
        expect(updated?.metadata?.status).toBe("completed");
        expect(updated?.metadata?.model).toBe("gemini-3-pro");
        expect(updated?.metadata?.instanceId).toBe("antigravity-dichtlulla");
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.live("extracts botvis-choice card metadata from AI output and strips fenced JSON", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-choice-bridge-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const bot = cp.createBot({
          name: "网站运营",
          role: "worker",
          deferOnboarding: true,
        });
        const pending = cp.getPendingBotOnboarding(bot.id);
        expect(pending).not.toBeNull();

        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          if (
            ev.type === "conversation.message_updated" &&
            ev.payload?.messageId === pending?.messageId &&
            ev.payload?.status === "completed"
          ) {
            resolveDone();
          }
        });

        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-1", "antigravity", [
              { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: () =>
            Effect.succeed({
              project: { id: ProjectId.make("botvis-chat-project") } as never,
              created: false,
            }),
        });

        const threadId = ThreadId.make(`botvis:onboard:${pending!.conversationId}`);
        const runId = RunId.make("run:onboard-1");
        const fakeThreads = Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: () =>
            Effect.succeed({
              run: { id: runId, status: "running" },
            } as never),
          streamDomainEvents: Stream.empty,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: runId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:onboard-1"),
                  role: "assistant",
                  runId,
                  text: [
                    "你好！我是 **网站运营**，告诉我你最想先推进的方向。",
                    "",
                    "```botvis-choice",
                    JSON.stringify({
                      question: "希望我优先负责哪些方向？",
                      selectionMode: "multiple",
                      options: [
                        { id: "seo", label: "SEO 流量增长", description: "关键词与自然搜索优化" },
                        { id: "cro", label: "转化率优化", description: "落地页与漏斗数据分析" },
                      ],
                    }),
                    "```",
                  ].join("\n"),
                  streaming: false,
                },
              ],
              runs: [{ id: runId, status: "completed" }],
            } as never),
        });

        const launched = yield* launchBotvisChatTurn({
          cp,
          conversationId: pending!.conversationId,
          replyMessageId: pending!.messageId,
          bot,
          userContent: bot.name,
          executorSpec: { provider: "antigravity", model: "gemini-4-neon" },
          threadIdOverride: `botvis:onboard:${pending!.conversationId}`,
          promptOverride: "Generate onboarding choices",
        }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

        expect(launched).toBe(true);
        yield* Effect.promise(() => donePromise);

        const updated = cp.store.inbox.getConversationMessage(pending!.messageId);
        expect(updated?.content).toBe("你好！我是 **网站运营**，告诉我你最想先推进的方向。");
        expect(updated?.metadata?.status).toBe("completed");
        const choiceCard = updated?.metadata?.choiceCard as {
          question: string;
          selectionMode: string;
          options: Array<{ id: string; label: string }>;
        };
        expect(choiceCard?.question).toBe("希望我优先负责哪些方向？");
        expect(choiceCard?.selectionMode).toBe("multiple");
        expect(choiceCard?.options).toHaveLength(2);

        // Even when active projects exist and the selected options contain task keywords ("发布", "排查"),
        // replying to an onboarding card must save Bot instructions rather than triggering route_confirmation.
        const projADir = NodePath.join(tmpDir, "adventbuds");
        const projBDir = NodePath.join(tmpDir, "apbtweaks");
        NodeFS.mkdirSync(projADir, { recursive: true });
        NodeFS.mkdirSync(projBDir, { recursive: true });
        cp.syncWorkspaceProjects([
          { name: "adventbuds.com", path: projADir },
          { name: "apbtweaks", path: projBDir },
        ]);

        const replySubmission =
          "- 多站内容与发布协同：统一规划各站选题与上线节奏\n- 站点巡检与体验维护：定期排查死链与加载速度";
        const confirmed = cp.sendConversationMessage(pending!.conversationId, {
          content: replySubmission,
          targetBotId: bot.id,
        });

        expect(confirmed.task).toBeNull();
        expect(confirmed.reply.kind).toBe("text");
        expect(confirmed.reply.metadata?.kind).toBe("bot_onboarding_confirmed");
        expect(cp.store.getBot(bot.id)?.instructions).toBe(replySubmission);
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.live("launches real project task sessions, updates status to done without posting chat summary", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-task-session-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const projDir = NodePath.join(tmpDir, "adventbuds");
        NodeFS.mkdirSync(projDir, { recursive: true });
        cp.syncWorkspaceProjects([{ name: "adventbuds.com", path: projDir }]);
        const proj = cp.store.listProjects().find((p) => p.name === "adventbuds.com")!;
        const conv = cp.store.inbox.createConversation({
          title: "统一网站运营",
          botId: "bot-default",
          scope: "bot",
          projectId: null,
        });
        const parentTask = cp.store.inbox.createTask({
          title: "多站 SEO 巡检",
          description: "检查死链和 sitemap",
          scope: "portfolio",
          primaryProjectId: null,
          sourceConversationId: conv.id,
          assignedBotId: "bot-default",
          source: "chat",
          status: "queued",
        });
        const childTask = cp.store.inbox.createChildTask(parentTask.id, {
          title: "多站 SEO 巡检 (adventbuds.com)",
          description: "检查死链和 sitemap",
          scope: "project",
          primaryProjectId: proj.id,
          sourceConversationId: conv.id,
          assignedBotId: "bot-default",
          source: "chat",
          status: "queued",
        });

        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          const taskPayload = ev.payload?.task as { id?: string; status?: string } | undefined;
          if (ev.type === "task.updated" && taskPayload?.id === parentTask.id && taskPayload.status === "done") {
            resolveDone();
          }
        });

        const threadId = ThreadId.make(`botvis:task:${childTask.id}`);
        const runId = RunId.make("run:task-1");
        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-1", "antigravity", [
              { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: () =>
            Effect.succeed({
              project: { id: ProjectId.make(`botvis-proj-${proj.id}`) } as never,
              created: false,
            }),
        });
        const fakeThreads = Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: () => Effect.succeed({ run: { id: runId, status: "running" } } as never),
          streamDomainEvents: Stream.empty,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: runId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:task-1"),
                  role: "assistant",
                  runId,
                  text: "Completed SEO audit with 0 broken links.",
                  streaming: false,
                },
              ],
              runs: [{ id: runId, status: "completed" }],
            } as never),
        });

        const messagesBefore = cp.store.inbox.listConversationMessages(conv.id, 50).length;
        const launched = yield* launchBotvisTaskSession({
          cp,
          task: childTask,
          bot: cp.store.getBot("bot-default"),
          targetProjects: [proj],
        }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

        expect(launched).toBe(true);
        yield* Effect.promise(() => donePromise);

        const finishedChild = cp.store.inbox.getTask(childTask.id);
        const finishedParent = cp.store.inbox.getTask(parentTask.id);
        expect(finishedChild?.status).toBe("done");
        expect(finishedChild?.metadata?.threadId).toBe(String(threadId));
        expect(finishedParent?.status).toBe("done");
        // No extra summary message posted into the Bot conversation
        expect(cp.store.inbox.listConversationMessages(conv.id, 50).length).toBe(messagesBefore);
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("runs combined multi-project task in a dedicated Bot conversation instead of first project", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-combo-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const dirA = NodePath.join(tmpDir, "adventbuds");
        const dirB = NodePath.join(tmpDir, "apbtweaks");
        NodeFS.mkdirSync(dirA, { recursive: true });
        NodeFS.mkdirSync(dirB, { recursive: true });
        cp.syncWorkspaceProjects([
          { name: "adventbuds.com", path: dirA },
          { name: "apbtweaks", path: dirB },
        ]);
        const projects = cp.store.listProjects();
        const projA = projects.find((p) => p.name === "adventbuds.com")!;
        const projB = projects.find((p) => p.name === "apbtweaks")!;

        const sourceConv = cp.store.inbox.createConversation({
          title: "统一网站运营",
          botId: "bot-default",
          scope: "bot",
          projectId: null,
        });
        const targetConv = cp.store.inbox.createConversation({
          title: "梳理并总结多项目技术栈",
          botId: "bot-default",
          scope: "bot",
          projectId: null,
        });
        const combinedTask = cp.store.inbox.createTask({
          title: "梳理并总结多项目技术栈",
          description: "统一分析所有项目技术栈",
          scope: "portfolio",
          primaryProjectId: null,
          sourceConversationId: sourceConv.id,
          assignedBotId: "bot-default",
          source: "chat",
          status: "queued",
          metadata: {
            executionMode: "single_session",
            targetConversationId: targetConv.id,
            targetCount: 2,
          },
        });

        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          const taskPayload = ev.payload?.task as { id?: string; status?: string } | undefined;
          if (
            ev.type === "task.updated" &&
            taskPayload?.id === combinedTask.id &&
            taskPayload.status === "done"
          ) {
            resolveDone();
          }
        });

        const bootstrappedProjectIds: string[] = [];
        const threadId = ThreadId.make(`botvis:conv:${targetConv.id}`);
        const runId = RunId.make("run:combo-1");
        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-1", "antigravity", [
              { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: (input) => {
            bootstrappedProjectIds.push(String(input.projectId));
            return Effect.succeed({
              project: { id: input.projectId } as never,
              created: false,
            });
          },
        });
        const fakeThreads = Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: () => Effect.succeed({ run: { id: runId, status: "running" } } as never),
          streamDomainEvents: Stream.empty,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: runId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:combo-1"),
                  role: "assistant",
                  runId,
                  text: "Summary across adventbuds.com and apbtweaks.",
                  streaming: false,
                },
              ],
              runs: [{ id: runId, status: "completed" }],
              turnItems: [],
            } as never),
        });

        const launched = yield* launchBotvisTaskSession({
          cp,
          task: combinedTask,
          bot: cp.store.getBot("bot-default"),
          targetProjects: [projA, projB],
          targetConversationId: targetConv.id,
        }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

        expect(launched).toBe(true);
        yield* Effect.promise(() => donePromise);

        expect(bootstrappedProjectIds).toEqual(["botvis-chat-project"]);
        const finished = cp.store.inbox.getTask(combinedTask.id);
        expect(finished?.status).toBe("done");
        expect(finished?.metadata?.targetConversationId).toBe(targetConv.id);
        expect(finished?.metadata?.resultSummary).toContain("Summary across adventbuds.com");
        const targetMessages = cp.store.inbox.listConversationMessages(targetConv.id, 20);
        expect(targetMessages).toHaveLength(2);
        expect(targetMessages[0]?.senderType).toBe("user");
        expect(targetMessages[1]?.senderType).toBe("bot");
        expect(targetMessages[1]?.content).toContain("Summary across adventbuds.com");
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("streams turn-item reasoning and tool steps with timing into message metadata.process", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-proc-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const conv = cp.store.inbox.createConversation({
          title: "Process Chat",
          botId: "bot-default",
          scope: "bot",
        });
        const dispatched = cp.sendConversationMessage(conv.id, {
          content: "检查服务器状态",
          targetBotId: "bot-default",
          executorSpec: {
            provider: "antigravity",
            instanceId: "antigravity-1",
            model: "gemini-4-neon",
          },
          deferBotChatReply: true,
        });

        let resolveDone!: () => void;
        const donePromise = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          if (ev.type === "conversation.message_updated" && ev.payload?.status === "completed") {
            resolveDone();
          }
        });

        const runId = RunId.make("run:process-1");
        const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
        const reasoningItem = {
          id: "item:reason-1",
          threadId,
          runId,
          type: "reasoning",
          ordinal: 1,
          status: "completed",
          title: null,
          text: "**Analyze request**\nChecking the target component and server status.",
          streaming: false,
          startedAt: "2026-12-05T08:00:00.000Z",
          completedAt: "2026-12-05T08:00:05.000Z",
        };
        const commandItem = {
          id: "item:cmd-1",
          threadId,
          runId,
          type: "command_execution",
          ordinal: 2,
          status: "completed",
          title: "Search BotChatTab.tsx",
          input: "rg -n '正在思考回复' packages/botvis-web",
          output: "BotChatTab.tsx:1318",
          exitCode: 0,
          startedAt: "2026-12-05T08:00:05.000Z",
          completedAt: "2026-12-05T08:00:12.000Z",
        };

        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-1", "antigravity", [
              { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: () =>
            Effect.succeed({
              project: { id: ProjectId.make("botvis-chat-project") } as never,
              created: false,
            }),
        });
        const fakeThreads = Layer.mock(ThreadManagementService)({
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: () => Effect.succeed({ run: { id: runId, status: "running" } } as never),
          streamDomainEvents: Stream.fromIterable([
            {
              type: "turn-item.updated",
              threadId,
              payload: { ...reasoningItem, status: "running", streaming: true, completedAt: null },
            },
            {
              type: "turn-item.updated",
              threadId,
              payload: commandItem,
            },
          ]) as never,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: runId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:proc-1"),
                  role: "assistant",
                  runId,
                  text: "检查完成，一切正常。",
                  streaming: false,
                },
              ],
              runs: [{ id: runId, status: "completed" }],
              turnItems: [reasoningItem, commandItem],
            } as never),
        });

        const launched = yield* launchBotvisChatTurn({
          cp,
          conversationId: conv.id,
          replyMessageId: dispatched.reply.id,
          bot: cp.store.getBot("bot-default"),
          userContent: "检查服务器状态",
          executorSpec: {
            provider: "antigravity",
            instanceId: "antigravity-1",
            model: "gemini-4-neon",
          },
        }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

        expect(launched).toBe(true);
        yield* Effect.promise(() => donePromise);

        const updated = cp.store.inbox.getConversationMessage(dispatched.reply.id);
        expect(updated?.content).toBe("检查完成，一切正常。");
        const process = updated?.metadata?.process as {
          startedAt?: string;
          completedAt?: string;
          durationMs?: number;
          steps?: Array<{
            id: string;
            type: string;
            status: string;
            title: string;
            detail?: string;
            durationMs?: number;
          }>;
        };
        expect(process).toBeDefined();
        expect(typeof process.startedAt).toBe("string");
        expect(typeof process.completedAt).toBe("string");
        expect(typeof process.durationMs).toBe("number");
        expect(process.steps).toHaveLength(2);
        expect(process.steps?.[0]).toMatchObject({
          id: "item:reason-1",
          type: "reasoning",
          status: "completed",
          title: "Analyze request",
          durationMs: 5000,
        });
        expect(process.steps?.[1]).toMatchObject({
          id: "item:cmd-1",
          type: "command",
          status: "completed",
          title: "Search BotChatTab.tsx",
          durationMs: 7000,
        });
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("reconciles stale in-flight messages on startup (recovers completed, fails orphaned)", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const conv = cp.store.inbox.createConversation({
          title: "Restart Recovery",
          botId: "bot-default",
          scope: "bot",
        });

        const d1 = cp.sendConversationMessage(conv.id, {
          content: "第一个问题",
          targetBotId: "bot-default",
          deferBotChatReply: true,
        });
        const d2 = cp.sendConversationMessage(conv.id, {
          content: "第二个问题",
          targetBotId: "bot-default",
          deferBotChatReply: true,
        });

        const thread1 = ThreadId.make(`botvis:conv:${conv.id}:1`);
        const run1 = RunId.make("run:done-before-restart");
        const thread2 = ThreadId.make(`botvis:conv:${conv.id}:2`);
        const run2 = RunId.make("run:died-on-restart");

        cp.store.inbox.updateConversationMessage(d1.reply.id, {
          runId: String(run1),
          metadata: { status: "streaming", threadId: String(thread1), runId: String(run1) },
        });
        cp.store.inbox.updateConversationMessage(d2.reply.id, {
          runId: String(run2),
          metadata: { status: "streaming", threadId: String(thread2), runId: String(run2) },
        });

        const fakeThreads = Layer.mock(ThreadManagementService)({
          getThreadRecords: (tid) => {
            if (tid === thread1) {
              return Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:recovered"),
                    role: "assistant",
                    runId: run1,
                    text: "重启前已经生成的完整回复。",
                    streaming: false,
                  },
                ],
                runs: [{ id: run1, status: "completed" }],
                turnItems: [],
              } as never);
            }
            return Effect.succeed({
              messages: [],
              runs: [{ id: run2, status: "running" }],
              turnItems: [],
            } as never);
          },
        });

        const result = yield* reconcileStaleBotvisChatMessages(cp).pipe(
          Effect.provide(fakeThreads),
        );
        expect(result).toEqual({ recovered: 1, failed: 1 });

        const msg1 = cp.store.inbox.getConversationMessage(d1.reply.id);
        expect(msg1?.content).toBe("重启前已经生成的完整回复。");
        expect(msg1?.metadata?.status).toBe("completed");

        const msg2 = cp.store.inbox.getConversationMessage(d2.reply.id);
        expect(msg2?.metadata?.status).toBe("failed");
        expect(msg2?.metadata?.error).toBe("interrupted_by_restart");
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect("cancels an orphaned streaming message and retries it with a new attempt", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-cancel-retry-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const conv = cp.store.inbox.createConversation({
          title: "Cancel & Retry",
          botId: "bot-default",
          scope: "bot",
        });
        const dispatched = cp.sendConversationMessage(conv.id, {
          content: "总结一下我的项目",
          targetBotId: "bot-default",
          deferBotChatReply: true,
        });

        const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
        const oldRunId = RunId.make("run:stuck-1");
        const retryRunId = RunId.make("run:retry-2");
        cp.store.inbox.updateConversationMessage(dispatched.reply.id, {
          runId: String(oldRunId),
          metadata: { status: "streaming", threadId: String(threadId), runId: String(oldRunId) },
        });

        let interruptedCount = 0;
        const sentCommandIds: string[] = [];
        let resolveCompleted!: () => void;
        const completedPromise = new Promise<void>((resolve) => {
          resolveCompleted = resolve;
        });
        cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
          if (ev.type === "conversation.message_updated" && ev.payload?.status === "completed") {
            resolveCompleted();
          }
        });

        const fakeProviders = Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([
            makeFakeProvider("antigravity-1", "antigravity", [
              { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
            ]),
          ]),
        });
        const fakeProjects = Layer.mock(ProjectService)({
          bootstrap: () =>
            Effect.succeed({
              project: { id: ProjectId.make("botvis-chat-project") } as never,
              created: false,
            }),
        });
        const fakeThreads = Layer.mock(ThreadManagementService)({
          interruptThread: () => {
            interruptedCount += 1;
            return Effect.succeed({ type: "interrupt_requested" } as never);
          },
          hasReceipt: () => Effect.succeed(false),
          dispatch: () => Effect.succeed({ sequence: 1 } as never),
          sendToThread: (input) => {
            sentCommandIds.push(String(input.commandId));
            return Effect.succeed({ run: { id: retryRunId, status: "running" } } as never);
          },
          streamDomainEvents: Stream.empty,
          waitForThread: () =>
            Effect.succeed({
              threadId,
              run: { id: retryRunId, status: "completed" } as never,
              timedOut: false,
            }),
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: MessageId.make("msg:retry-ok"),
                  role: "assistant",
                  runId: retryRunId,
                  text: "重试成功，这是项目总结。",
                  streaming: false,
                },
              ],
              runs: [{ id: retryRunId, status: "completed" }],
              turnItems: [],
            } as never),
        });

        const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

        const cancelled = yield* cancelBotvisChatTurn({
          cp,
          conversationId: conv.id,
          messageId: dispatched.reply.id,
        }).pipe(Effect.provide(layer));

        expect(interruptedCount).toBe(1);
        expect(cancelled?.metadata?.status).toBe("cancelled");
        expect(cancelled?.metadata?.error).toBe("cancelled_by_user");

        const retried = yield* retryBotvisChatMessage({
          cp,
          conversationId: conv.id,
          messageId: dispatched.reply.id,
        }).pipe(Effect.provide(layer));
        expect(retried).not.toBeNull();

        yield* Effect.promise(() => completedPromise);
        expect(sentCommandIds[0]).toContain(":attempt:2");

        const finalMsg = cp.store.inbox.getConversationMessage(dispatched.reply.id);
        expect(finalMsg?.content).toBe("重试成功，这是项目总结。");
        expect(finalMsg?.metadata?.status).toBe("completed");
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect(
    "applies executorSpec.runtimeMode on thread creation and updates existing threads via thread.runtime-mode.set",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Permissions Chat",
            botId: "bot-default",
            scope: "bot",
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const dispatchedCommands: Array<{ type: string; runtimeMode?: string }> = [];
          let threadCreated = false;
          let turnIndex = 0;

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("antigravity-dichtlulla", "antigravity", [
                { slug: "gemini-3-pro", name: "Gemini 3 Pro" },
              ]),
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: () =>
              Effect.succeed({
                project: {
                  id: ProjectId.make("botvis-chat-project"),
                  title: "Botvis",
                  workspaceRoot: tmpDir,
                },
                created: false,
              } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(threadCreated),
            dispatch: (cmd: unknown) => {
              const typed = cmd as { type: string; runtimeMode?: string };
              dispatchedCommands.push({
                type: typed.type,
                ...(typed.runtimeMode !== undefined ? { runtimeMode: typed.runtimeMode } : {}),
              });
              if (typed.type === "thread.create") {
                threadCreated = true;
              }
              return Effect.succeed({ sequence: dispatchedCommands.length } as never);
            },
            sendToThread: () => {
              turnIndex += 1;
              return Effect.succeed({
                run: { id: RunId.make(`run:perm-${turnIndex}`), status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: () =>
              Effect.succeed({
                threadId,
                run: { id: RunId.make(`run:perm-${turnIndex}`), status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make(`msg:perm-${turnIndex}`),
                    role: "assistant",
                    runId: RunId.make(`run:perm-${turnIndex}`),
                    text: "ok",
                    streaming: false,
                  },
                ],
                runs: [{ id: RunId.make(`run:perm-${turnIndex}`), status: "completed" }],
                turnItems: [],
              } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          let resolveFirst!: () => void;
          const firstDone = new Promise<void>((resolve) => {
            resolveFirst = resolve;
          });
          let resolveSecond!: () => void;
          const secondDone = new Promise<void>((resolve) => {
            resolveSecond = resolve;
          });

          const first = cp.sendConversationMessage(conv.id, {
            content: "first turn",
            targetBotId: "bot-default",
            executorSpec: {
              provider: "antigravity",
              instanceId: "antigravity-dichtlulla",
              model: "gemini-3-pro",
              runtimeMode: "approval-required",
            },
            deferBotChatReply: true,
          });
          cp.emitter.on("event", (ev: { type?: string; payload?: Record<string, unknown> }) => {
            if (ev.type === "conversation.message_updated" && ev.payload?.status === "completed") {
              if (ev.payload?.messageId === first.reply.id) resolveFirst();
              else resolveSecond();
            }
          });

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: first.reply.id,
            bot: first.routePlan.bot ?? null,
            userContent: "first turn",
            executorSpec: {
              provider: "antigravity",
              instanceId: "antigravity-dichtlulla",
              model: "gemini-3-pro",
              runtimeMode: "approval-required",
            },
          }).pipe(Effect.provide(layer));
          yield* Effect.promise(() => firstDone);

          const second = cp.sendConversationMessage(conv.id, {
            content: "second turn",
            targetBotId: "bot-default",
            executorSpec: {
              provider: "antigravity",
              instanceId: "antigravity-dichtlulla",
              model: "gemini-3-pro",
              runtimeMode: "full-access",
            },
            deferBotChatReply: true,
          });
          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: second.reply.id,
            bot: second.routePlan.bot ?? null,
            userContent: "second turn",
            executorSpec: {
              provider: "antigravity",
              instanceId: "antigravity-dichtlulla",
              model: "gemini-3-pro",
              runtimeMode: "full-access",
            },
          }).pipe(Effect.provide(layer));
          yield* Effect.promise(() => secondDone);

          expect(dispatchedCommands).toEqual([
            { type: "thread.create", runtimeMode: "approval-required" },
            { type: "thread.runtime-mode.set", runtimeMode: "full-access" },
          ]);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
