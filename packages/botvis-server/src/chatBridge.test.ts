// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  ScheduledTaskId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  ProviderRegistry,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { ServerSettingsService } from "../../../apps/server/src/serverSettings.ts";
import type { DomainEvent } from "@botvis/contracts";
import {
  beginConversationTaskSync,
  buildScheduleChildConversationId,
  cancelBotvisChatTurn,
  ensureBotvisConversationThread,
  isSilentScheduleReply,
  launchBotvisChatTurn,
  resolveBotRuntimeMode,
  resolveDispatchedRuntimeMode,
  resolveScheduleRuntimeMode,
  launchBotvisScheduleOccurrence,
  makeBotWebhookHandler,
  launchBotvisTaskSession,
  reconcileScheduleOccurrencesForHost,
  safeTransitionTaskStatus,
  reconcileBotvisTaskStatus,
  reconcileBotvisTasksForConversation,
  reconcileStaleBotvisChatMessages,
  resolveHostModelSelection,
  retryBotvisChatMessage,
  retryBotvisTaskSession,
  shouldAdvanceBotReadWatermarkForConversation,
  syncBotReadWatermarkToHostThreads,
  createWatchedHostThreadState,
  watchBotvisHostThreads,
  watchBotvisRestartContinuations,
} from "./chatBridge.ts";
import { botvisPublishingModels } from "../../shared/src/botModel.ts";
import { requirePublishingModel } from "./publishingModels.ts";
import { BotvisControlPlane, BotvisControlPlaneService } from "./runtime.ts";
import { BotvisTurnContextLive, resolveBotvisThreadTarget } from "./turnContext.ts";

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
  it("limits publishing to selectable chat models from Botvis", () => {
    const choices = botvisPublishingModels([
      makeFakeProvider("codex", "codex", [{ slug: "personal", name: "Personal" }]),
      makeFakeProvider("codex_botvis_official", "codex", [
        { slug: "gpt-image-2", name: "Image" },
        { slug: "glm-*", name: "Wildcard" },
        { slug: "gpt-6.3-astra", name: "Astra" },
      ]),
    ]);
    expect([...choices.keys()]).toEqual(["gpt-6.3-astra"]);
    expect(requirePublishingModel(choices, "gpt-6.3-astra")).toBe("gpt-6.3-astra");
    expect(() => requirePublishingModel(choices, "personal")).toThrow();
    expect(() => requirePublishingModel(choices, undefined)).toThrow();
  });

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

  it("uses systemDefaultSelection when bot follows system default and executorSpec has no explicit provider/model", () => {
    const providers = [
      makeFakeProvider("claudeAgent", "claudeAgent", [
        { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      ]),
      makeFakeProvider("codex-main", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
    ];

    const resolved = resolveHostModelSelection(
      providers,
      {},
      {
        id: "bot-default",
        name: "Botvis",
        enabled: true,
      },
      {
        instanceId: ProviderInstanceId.make("codex-main"),
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    );

    expect(resolved).not.toBeNull();
    expect(resolved?.providerId).toBe("codex");
    expect(resolved?.instanceId).toBe("codex-main");
    expect(resolved?.model).toBe("gpt-5.4");
    expect(resolved?.modelSelection.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
  });

  it("uses bot custom defaultInstanceId, model, and defaultModelOptions when configured", () => {
    const providers = [
      makeFakeProvider("claudeAgent", "claudeAgent", [
        { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      ]),
      makeFakeProvider("codex-main", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
    ];

    const resolved = resolveHostModelSelection(
      providers,
      {},
      {
        id: "bot-custom",
        name: "Custom Bot",
        enabled: true,
        defaultInstanceId: "claudeAgent",
        defaultProvider: "claude",
        defaultModel: "claude-sonnet-4-5",
        defaultModelOptions: [{ id: "effort", value: "max" }],
      },
      {
        instanceId: ProviderInstanceId.make("codex-main"),
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    );

    expect(resolved).not.toBeNull();
    expect(resolved?.providerId).toBe("claude");
    expect(resolved?.instanceId).toBe("claudeAgent");
    expect(resolved?.model).toBe("claude-sonnet-4-5");
    expect(resolved?.modelSelection.options).toEqual([{ id: "effort", value: "max" }]);
  });

  it("keeps a legacy Bot instance with its model and replaces both on provider fallback", () => {
    const codex = makeFakeProvider("codex", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]);
    const gemini = makeFakeProvider("antigravity-custom", "antigravity", [
      { slug: "gemini-4-neon", name: "Gemini" },
    ]);
    const bot = {
      id: "topic-allocator",
      name: "Allocator",
      enabled: true,
      defaultProvider: "antigravity-custom",
      defaultModel: "gemini-4-neon",
      defaultModelOptions: [{ id: "effort", value: "medium" }],
    };
    const system = {
      instanceId: codex.instanceId,
      model: "gpt-6.3-astra",
      options: [{ id: "reasoningEffort", value: "high" }],
    };

    expect(resolveHostModelSelection([codex, gemini], {}, bot, system)?.modelSelection).toEqual({
      instanceId: gemini.instanceId,
      model: bot.defaultModel,
      options: bot.defaultModelOptions,
    });
    expect(resolveHostModelSelection([codex], {}, bot, system)?.modelSelection).toEqual(system);
    expect(
      resolveHostModelSelection(
        [codex],
        {
          instanceId: gemini.instanceId,
          provider: "antigravity",
          model: bot.defaultModel,
          modelOptions: bot.defaultModelOptions,
        },
        null,
      )?.modelSelection,
    ).toEqual({ instanceId: codex.instanceId, model: "gpt-5.4" });
  });

  it("falls back to the latest healthy systemDefaultSelection when a previous provider becomes unavailable", () => {
    const deadProvider = {
      ...makeFakeProvider("antigravity-old", "antigravity", [
        { slug: "gemini-old", name: "Gemini Old" },
      ]),
      enabled: false,
      status: "error",
    } as unknown as ServerProvider;
    const claude = makeFakeProvider("claudeAgent", "claudeAgent", [
      { slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    ]);
    const botWithDeadDefault = {
      id: "bot-1",
      name: "Bot 1",
      enabled: true,
      defaultInstanceId: "antigravity-old",
      defaultProvider: "antigravity",
      defaultModel: "gemini-old",
    };
    const newSystemDefault = {
      instanceId: claude.instanceId,
      model: "claude-sonnet-4-6",
    };

    // Unhealthy bot default falls back to the new healthy system default.
    expect(
      resolveHostModelSelection([deadProvider, claude], {}, botWithDeadDefault, newSystemDefault)
        ?.modelSelection,
    ).toEqual(newSystemDefault);

    // Unhealthy system default falls back to a healthy provider.
    expect(
      resolveHostModelSelection([deadProvider, claude], {}, null, {
        instanceId: deadProvider.instanceId,
        model: "gemini-old",
      })?.modelSelection,
    ).toEqual({ instanceId: claude.instanceId, model: "claude-sonnet-4-6" });
  });

  it("prefers a non-exhausted healthy sibling account when provider is set without a pinned instanceId", () => {
    const exhaustedPrimary = {
      ...makeFakeProvider("codex", "codex", [{ slug: "gpt-6.3-astra", name: "6.3 Astra" }]),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
      },
    } as unknown as ServerProvider;
    const healthyBackup = {
      ...makeFakeProvider("codex_backup", "codex", [{ slug: "gpt-6.3-astra", name: "6.3 Astra" }]),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 20 }],
      },
    } as unknown as ServerProvider;

    const official = makeFakeProvider("codex_botvis_official", "codex", [
      { slug: "flash", name: "Flash" },
      { slug: "gpt-6.3-astra", name: "Astra" },
    ]);
    const app = {
      id: "app",
      name: "App",
      enabled: true,
      defaultInstanceId: official.instanceId,
      defaultModel: "gpt-6.3-astra",
    };
    const system = { instanceId: exhaustedPrimary.instanceId, model: "flash" };
    expect(resolveHostModelSelection([official, healthyBackup], {}, app, system)?.instanceId).toBe(
      healthyBackup.instanceId,
    );
    expect(
      resolveHostModelSelection(
        [exhaustedPrimary, official],
        {},
        { ...app, defaultInstanceId: exhaustedPrimary.instanceId },
        system,
      )?.instanceId,
    ).toBe(official.instanceId);
    expect(
      resolveHostModelSelection(
        [official, healthyBackup],
        {},
        { ...app, defaultModel: "missing" },
        system,
      )?.model,
    ).toBe("gpt-6.3-astra");

    const splitAccounts = ["agy_a", "agy_b"].map((id, index): ServerProvider => ({
      ...makeFakeProvider(id, "antigravity", [
        { slug: "gemini-4-neon", name: "Gemini" },
        { slug: "claude-opus-5-5", name: "Claude" },
      ]),
      usageLimits: {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [
          { id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: index ? 100 : 20 },
          { id: "3p-5h", kind: "session", label: "Claude", usedPercent: index ? 30 : 100 },
        ],
      },
    }));
    expect(
      resolveHostModelSelection(
        splitAccounts,
        { provider: "antigravity", model: "claude-opus-5-5" },
        null,
      )?.instanceId,
    ).toBe("agy_b");

    const autoResolved = resolveHostModelSelection(
      [exhaustedPrimary, healthyBackup],
      { provider: "codex", model: "gpt-6.3-astra" },
      null,
      null,
      Date.parse("2026-12-04T12:00:00.000Z"),
    );
    expect(autoResolved?.instanceId).toBe("codex_backup");
    expect(autoResolved?.model).toBe("gpt-6.3-astra");

    // When a specific instanceId is pinned, keep that exact instance.
    const pinnedResolved = resolveHostModelSelection(
      [exhaustedPrimary, healthyBackup],
      { instanceId: "codex", provider: "codex", model: "gpt-6.3-astra" },
      null,
      null,
      Date.parse("2026-12-04T12:00:00.000Z"),
    );
    expect(pinnedResolved?.instanceId).toBe("codex");

    // Explicit model alone matches the provider offering that model by slug or display name.
    const claude = makeFakeProvider("claudeAgent", "claudeAgent", [
      { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
    ]);
    const bySlug = resolveHostModelSelection(
      [exhaustedPrimary, healthyBackup, claude],
      { model: "claude-opus-4-6" },
      null,
      { instanceId: healthyBackup.instanceId, model: "gpt-6.3-astra" },
      Date.parse("2026-12-04T12:00:00.000Z"),
    );
    expect(bySlug?.instanceId).toBe("claudeAgent");
    expect(bySlug?.model).toBe("claude-opus-4-6");

    const byName = resolveHostModelSelection(
      [exhaustedPrimary, healthyBackup, claude],
      { model: "Claude Opus 4.6" },
      null,
      { instanceId: healthyBackup.instanceId, model: "gpt-6.3-astra" },
      Date.parse("2026-12-04T12:00:00.000Z"),
    );
    expect(byName?.instanceId).toBe("claudeAgent");
    expect(byName?.model).toBe("claude-opus-4-6");

    // Fallback without system default skips exhausted providers when a healthy one is available.
    const fallbackResolved = resolveHostModelSelection(
      [exhaustedPrimary, healthyBackup],
      {},
      null,
      null,
      Date.parse("2026-12-04T12:00:00.000Z"),
    );
    expect(fallbackResolved?.instanceId).toBe("codex_backup");
  });

  it.effect(
    "launchBotvisTaskSession and retryBotvisTaskSession use system default model unless explicitly overridden",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-task-model-default-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const projDir = NodePath.join(tmpDir, "yinziai-v3");
          NodeFS.mkdirSync(projDir, { recursive: true });
          cp.syncWorkspaceProjects([{ name: "yinziai-v3", path: projDir }]);
          const proj = cp.store.listProjects()[0]!;

          const opsBot = cp.updateBot("bot-default", {
            defaultInstanceId: "codex-personal",
            defaultProvider: "codex",
            defaultModel: "gpt-6.2-sol",
          });

          const systemDefault: ModelSelection = {
            instanceId: ProviderInstanceId.make("antigravity-main"),
            model: "gemini-4-neon",
            options: [{ id: "effort", value: "high" }],
          };
          const settingsLayer = ServerSettingsService.layerTest({
            defaultModelSelection: systemDefault,
          });
          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("codex-personal", "codex", [
                { slug: "gpt-6.2-sol", name: "6.2 Sol" },
              ]),
              makeFakeProvider("antigravity-main", "antigravity", [
                { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
              ]),
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
              ]),
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: (input) =>
              Effect.succeed({
                project: { id: input.projectId } as never,
                created: false,
              }),
          });

          const sentSelections: ModelSelection[] = [];
          const runId = RunId.make("run:model-default");
          const fakeThreads = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: (input) => {
              if (input.modelSelection) sentSelections.push(input.modelSelection);
              return Effect.succeed({ run: { id: runId, status: "running" } } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              Effect.succeed({
                threadId: input.threadId,
                run: { id: runId, status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:model-default"),
                    role: "assistant",
                    runId,
                    text: "Done.",
                    streaming: false,
                  },
                ],
                runs: [{ id: runId, status: "completed" }],
                turnItems: [],
              } as never),
          });
          const runtime = Layer.mergeAll(settingsLayer, fakeProviders, fakeProjects, fakeThreads);

          // 1. Default dispatched project task uses systemDefault instead of opsBot's codex model.
          const defaultTask = cp.store.inbox.createTask({
            title: "Fix backend extract-text",
            description: "Investigate extract-text failures",
            scope: "project",
            primaryProjectId: proj.id,
            assignedBotId: opsBot.id,
            source: "chat",
            status: "queued",
          });
          const defaultDone = yield* Deferred.make<void>();
          const launchedDefault = yield* launchBotvisTaskSession({
            cp,
            task: defaultTask,
            bot: opsBot,
            targetProjects: [proj],
            onComplete: () => Deferred.succeed(defaultDone, undefined).pipe(Effect.asVoid),
          }).pipe(Effect.provide(runtime));
          expect(launchedDefault).toBe(true);
          yield* Deferred.await(defaultDone);
          expect(sentSelections[0]).toEqual(systemDefault);
          expect(cp.store.inbox.getTask(defaultTask.id)?.metadata?.model).toBe("gemini-4-neon");

          // 2. Explicit model override is honored by launchBotvisTaskSession and preserved on retry.
          const overrideTask = cp.store.inbox.createTask({
            title: "Audit with Claude Opus",
            description: "Run deep audit",
            scope: "project",
            primaryProjectId: proj.id,
            assignedBotId: opsBot.id,
            source: "chat",
            status: "queued",
            metadata: {
              requestedExecutorSpec: { model: "claude-opus-4-6" },
            },
          });
          const overrideDone = yield* Deferred.make<void>();
          const launchedOverride = yield* launchBotvisTaskSession({
            cp,
            task: overrideTask,
            bot: opsBot,
            targetProjects: [proj],
            executorSpec: { model: "claude-opus-4-6" },
            onComplete: () => Deferred.succeed(overrideDone, undefined).pipe(Effect.asVoid),
          }).pipe(Effect.provide(runtime));
          expect(launchedOverride).toBe(true);
          yield* Deferred.await(overrideDone);
          expect(sentSelections[1]).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          });

          // 3. Retrying a task without requestedExecutorSpec uses systemDefault, while
          //    retrying one with requestedExecutorSpec preserves the requested model.
          const retryDefaultDone = yield* Deferred.make<void>();
          const retryOverrideDone = yield* Deferred.make<void>();
          const unsub = cp.subscribe((ev) => {
            if (ev.type !== "task.updated") return;
            const t = (ev.payload as { task?: { id?: string; status?: string } })?.task;
            if (t?.id === defaultTask.id && t.status === "done") {
              Deferred.doneUnsafe(retryDefaultDone, Effect.void);
            }
            if (t?.id === overrideTask.id && t.status === "done") {
              Deferred.doneUnsafe(retryOverrideDone, Effect.void);
            }
          });
          try {
            safeTransitionTaskStatus(cp, defaultTask.id, "failed", "rate limit");
            const retriedDefault = yield* retryBotvisTaskSession(cp, defaultTask.id).pipe(
              Effect.provide(runtime),
            );
            expect(retriedDefault).toBe(true);
            yield* Deferred.await(retryDefaultDone);
            expect(sentSelections[2]).toEqual(systemDefault);

            safeTransitionTaskStatus(cp, overrideTask.id, "failed", "transient");
            const retriedOverride = yield* retryBotvisTaskSession(cp, overrideTask.id).pipe(
              Effect.provide(runtime),
            );
            expect(retriedOverride).toBe(true);
            yield* Deferred.await(retryOverrideDone);
            expect(sentSelections[3]).toEqual({
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-opus-4-6",
            });
          } finally {
            unsub();
          }
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "dispatches a real provider turn and writes the assistant reply back to the message",
    () =>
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
            if (ev.type === "conversation.message_updated" && ev.payload?.status === "completed") {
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

  it.live(
    "launches real project task sessions, updates status to done without posting chat summary",
    () =>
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
            if (
              ev.type === "task.updated" &&
              taskPayload?.id === parentTask.id &&
              taskPayload.status === "done"
            ) {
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
          const callbackDone = yield* Deferred.make<{
            readonly status: string;
            readonly text: string;
          }>();
          const launched = yield* launchBotvisTaskSession({
            cp,
            task: childTask,
            bot: cp.store.getBot("bot-default"),
            targetProjects: [proj],
            onComplete: (outcome) => Deferred.succeed(callbackDone, outcome).pipe(Effect.asVoid),
          }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads)));

          expect(launched).toBe(true);
          yield* Effect.promise(() => donePromise);
          const callbackOutcome = yield* Deferred.await(callbackDone);
          expect(callbackOutcome).toEqual({
            status: "completed",
            text: "Completed SEO audit with 0 broken links.",
          });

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

  it.effect(
    "runs combined multi-project task in a dedicated Bot conversation instead of first project",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-combo-"),
        );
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

  it.effect(
    "streams turn-item reasoning and tool steps with timing into message metadata.process",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-chatbridge-proc-"),
        );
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
                payload: {
                  ...reasoningItem,
                  status: "running",
                  streaming: true,
                  completedAt: null,
                },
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

  it.effect(
    "reconciles stale in-flight messages on startup (recovers completed, fails orphaned)",
    () =>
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

  it.effect(
    "reconciles an in_progress task to done when its targetConversation session already completed",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-task-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const mainConv = cp.store.inbox.createConversation({
            title: "Main Bot",
            botId: "bot-default",
            scope: "bot",
          });
          const targetConv = cp.store.inbox.createConversation({
            title: "Multi-project summary",
            botId: "bot-default",
            scope: "bot",
          });
          const task = cp.store.inbox.createTask({
            title: "Multi-project summary",
            description: "Summarize 30 projects",
            scope: "portfolio",
            sourceConversationId: mainConv.id,
            assignedBotId: "bot-default",
            source: "chat",
            status: "in_progress",
            metadata: {
              targetConversationId: targetConv.id,
              executionMode: "single_session",
              targetCount: 30,
            },
          });
          cp.store.inbox.addConversationMessage({
            conversationId: targetConv.id,
            senderType: "bot",
            senderId: "bot-default",
            taskId: task.id,
            kind: "text",
            content: "Completed summary across all 30 projects.",
            metadata: { status: "completed" },
          });

          const result = yield* reconcileBotvisTaskStatus(cp, task.id);
          expect(result.reconciled).toBe(true);
          expect(result.task?.status).toBe("done");
          expect(result.task?.metadata?.resultSummary).toBe(
            "Completed summary across all 30 projects.",
          );

          // Second call is a no-op once already terminal.
          const second = yield* reconcileBotvisTaskStatus(cp, task.id);
          expect(second.reconciled).toBe(false);
          expect(second.task?.status).toBe("done");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "reconciles an in_progress task from a completed host thread when viewing details or conversation",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-thread-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const mainConv = cp.store.inbox.createConversation({
            title: "Main Bot",
            botId: "bot-default",
            scope: "bot",
          });
          const threadId = ThreadId.make("botvis:task:stale-1");
          const runId = RunId.make("run:stale-1");
          const task = cp.store.inbox.createTask({
            title: "Audit repo",
            scope: "project",
            sourceConversationId: mainConv.id,
            assignedBotId: "bot-default",
            source: "chat",
            status: "in_progress",
            metadata: {
              threadId: String(threadId),
              runId: String(runId),
            },
          });

          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:stale-1"),
                    role: "assistant",
                    runId,
                    text: "Audit finished cleanly.",
                    streaming: false,
                  },
                ],
                runs: [{ id: runId, status: "completed" }],
                turnItems: [],
              } as never),
          });

          const count = yield* reconcileBotvisTasksForConversation(cp, mainConv.id).pipe(
            Effect.provide(fakeThreads),
          );
          expect(count).toBe(1);

          const updated = cp.store.inbox.getTask(task.id);
          expect(updated?.status).toBe("done");
          expect(updated?.metadata?.resultSummary).toBe("Audit finished cleanly.");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "follows multi-hop restartContinuationOfRunId chain to recover both streaming and previously interrupted messages",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-chain-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Botvis",
            botId: "bot-default",
            scope: "bot",
          });
          const dStreaming = cp.sendConversationMessage(conv.id, {
            content: "第一次重启前的提问",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });
          const dPreviouslyFailed = cp.sendConversationMessage(conv.id, {
            content: "继续重试一下，给你权限了",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });

          const thread1 = ThreadId.make(`botvis:conv:${conv.id}:chain-1`);
          const run1a = RunId.make("run:orig-1");
          const run1b = RunId.make("run:cont-1-hop1");
          const run1c = RunId.make("run:cont-1-hop2");

          const thread2 = ThreadId.make(`botvis:conv:${conv.id}:chain-2`);
          const run2a = RunId.make("run:orig-2");
          const run2b = RunId.make("run:cont-2-hop1");

          cp.store.inbox.updateConversationMessage(dStreaming.reply.id, {
            runId: String(run1a),
            metadata: { status: "streaming", threadId: String(thread1), runId: String(run1a) },
          });
          cp.store.inbox.updateConversationMessage(dPreviouslyFailed.reply.id, {
            runId: String(run2a),
            metadata: {
              status: "failed",
              error: "interrupted_by_restart",
              threadId: String(thread2),
              runId: String(run2a),
            },
          });

          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: (tid) => {
              if (tid === thread1) {
                return Effect.succeed({
                  messages: [
                    {
                      id: MessageId.make("msg:cont-1-final"),
                      role: "assistant",
                      runId: run1c,
                      text: "两次重启后在第三跳续跑成功完成。",
                      streaming: false,
                    },
                  ],
                  runs: [
                    { id: run1a, status: "cancelled" },
                    { id: run1b, status: "cancelled", restartContinuationOfRunId: run1a },
                    { id: run1c, status: "completed", restartContinuationOfRunId: run1b },
                  ],
                  turnItems: [],
                } as never);
              }
              return Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:cont-2-final"),
                    role: "assistant",
                    runId: run2b,
                    text: "已核对服务端重启后的持久化状态：13 个新建 Bot 均已保存。",
                    streaming: false,
                  },
                ],
                runs: [
                  { id: run2a, status: "cancelled" },
                  { id: run2b, status: "completed", restartContinuationOfRunId: run2a },
                ],
                turnItems: [],
              } as never);
            },
          });

          const result = yield* reconcileStaleBotvisChatMessages(cp).pipe(
            Effect.provide(fakeThreads),
          );
          expect(result).toEqual({ recovered: 2, failed: 0 });

          const m1 = cp.store.inbox.getConversationMessage(dStreaming.reply.id);
          expect(m1?.metadata?.status).toBe("completed");
          expect(m1?.metadata?.error).toBeNull();
          expect(m1?.runId).toBe(String(run1c));
          expect(m1?.content).toBe("两次重启后在第三跳续跑成功完成。");

          const m2 = cp.store.inbox.getConversationMessage(dPreviouslyFailed.reply.id);
          expect(m2?.metadata?.status).toBe("completed");
          expect(m2?.metadata?.error).toBeNull();
          expect(m2?.runId).toBe(String(run2b));
          expect(m2?.content).toBe("已核对服务端重启后的持久化状态：13 个新建 Bot 均已保存。");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "watchBotvisRestartContinuations updates an interrupted Botvis message when the continuation run completes",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-watch-cont-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Botvis",
            botId: "bot-default",
            scope: "bot",
          });
          const dispatched = cp.sendConversationMessage(conv.id, {
            content: "继续执行",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const origRunId = RunId.make("run:orig");
          const contRunId = RunId.make("run:continued");

          cp.store.inbox.updateConversationMessage(dispatched.reply.id, {
            runId: String(origRunId),
            metadata: {
              status: "failed",
              error: "interrupted_by_restart",
              threadId: String(threadId),
              runId: String(origRunId),
            },
          });

          const fakeThreads = Layer.mock(ThreadManagementService)({
            streamDomainEvents: Stream.make({
              type: "run.updated",
              threadId,
              payload: {
                id: contRunId,
                status: "completed",
                restartContinuationOfRunId: origRunId,
              },
            } as never),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:continued-reply"),
                    role: "assistant",
                    runId: contRunId,
                    text: "续跑已完成并返回结果。",
                    streaming: false,
                  },
                ],
                runs: [
                  { id: origRunId, status: "cancelled" },
                  { id: contRunId, status: "completed", restartContinuationOfRunId: origRunId },
                ],
                turnItems: [],
              } as never),
          });

          yield* watchBotvisRestartContinuations(cp).pipe(Effect.provide(fakeThreads));

          const updated = cp.store.inbox.getConversationMessage(dispatched.reply.id);
          expect(updated?.metadata?.status).toBe("completed");
          expect(updated?.metadata?.error).toBeNull();
          expect(updated?.runId).toBe(String(contRunId));
          expect(updated?.content).toBe("续跑已完成并返回结果。");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "strips incomplete botvis-quick-command blocks during streaming and creates/preserves QuickCommandProposal on completion",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-qc-bridge-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const repoDir = NodePath.join(tmpDir, "demo-app");
          NodeFS.mkdirSync(repoDir, { recursive: true });
          cp.syncWorkspaceProjects([{ name: "demo-app", path: repoDir }]);
          const demoProj = cp.store.listProjects().find((p) => p.name === "demo-app")!;
          const bot = cp.store.getBot("bot-default")!;

          const conv = cp.store.inbox.createConversation({
            title: "Quick Command Turn",
            botId: bot.id,
            scope: "bot",
          });
          const dispatched = cp.sendConversationMessage(conv.id, {
            content: "帮我添加常用命令",
            targetBotId: bot.id,
            deferBotChatReply: true,
          });

          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const runId1 = RunId.make("run:qc-fallback-1");
          let streamedVisible = "";
          const streamWritten = yield* Deferred.make<void>();
          let resolveDone1!: () => void;
          const done1 = new Promise<void>((resolve) => {
            resolveDone1 = resolve;
          });

          const unsub1 = cp.subscribe((ev) => {
            if (ev.type !== "conversation.message_updated") return;
            if (ev.payload?.messageId !== dispatched.reply.id) return;
            if (ev.payload?.status === "streaming") {
              const current =
                cp.store.inbox.getConversationMessage(dispatched.reply.id)?.content ?? "";
              if (current.length > 0) {
                streamedVisible = current;
                Deferred.doneUnsafe(streamWritten, Effect.void);
              }
            }
            if (ev.payload?.status === "completed") {
              resolveDone1();
            }
          });

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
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

          const fakeThreads1 = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: () =>
              Effect.succeed({
                run: { id: runId1, status: "running" },
              } as never),
            streamDomainEvents: Stream.make({
              type: "message.updated",
              threadId,
              payload: {
                id: MessageId.make("msg:qc-stream-1"),
                role: "assistant",
                runId: runId1,
                text: '已识别开发命令。\n\n```botvis-quick-command\n{"items":[{"name":"Dev"',
              },
            } as never),
            waitForThread: () =>
              Deferred.await(streamWritten).pipe(
                Effect.as({
                  threadId,
                  run: { id: runId1, status: "completed" } as never,
                  timedOut: false,
                }),
              ),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:qc-final-1"),
                    role: "assistant",
                    runId: runId1,
                    text: [
                      "已为你准备快捷命令提案。",
                      "",
                      "```botvis-quick-command",
                      JSON.stringify({
                        reason: "常用项目命令",
                        items: [
                          {
                            scope: "project",
                            projectId: "demo-app",
                            name: "Start Dev",
                            command: "pnpm dev",
                            category: "dev",
                            longRunning: true,
                          },
                        ],
                      }),
                      "```",
                    ].join("\n"),
                    streaming: false,
                  },
                ],
                runs: [{ id: runId1, status: "completed" }],
                turnItems: [],
              } as never),
          });

          const launched1 = yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: dispatched.reply.id,
            bot,
            userContent: "帮我添加常用命令",
            executorSpec: { provider: "claude", model: "claude-sonnet-4-5" },
          }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads1)));

          expect(launched1).toBe(true);
          yield* Effect.promise(() => done1);
          unsub1();

          expect(streamedVisible).toBe("已识别开发命令。");
          const msg1 = cp.store.inbox.getConversationMessage(dispatched.reply.id);
          expect(msg1?.content).toBe("已为你准备快捷命令提案。");
          const fallbackProposal = msg1?.metadata?.quickCommandProposal as {
            id: string;
            status: string;
            items: Array<{ projectId?: string; name: string }>;
          };
          expect(fallbackProposal?.id).toBeTruthy();
          expect(fallbackProposal?.status).toBe("pending");
          expect(fallbackProposal?.items[0]?.projectId).toBe(demoProj.id);
          expect(cp.store.quickCommands.getProposal(fallbackProposal.id)?.messageId).toBe(
            dispatched.reply.id,
          );

          // Turn 2: preserves existingReplyMeta.quickCommandProposal created by MCP tool during the turn
          const dispatched2 = cp.sendConversationMessage(conv.id, {
            content: "再加一个磁盘检查命令",
            targetBotId: bot.id,
            deferBotChatReply: true,
          });
          const mcpProposal = cp.createQuickCommandProposal({
            scope: "bot",
            botId: bot.id,
            conversationId: conv.id,
            messageId: dispatched2.reply.id,
            reason: "MCP tool proposal",
            items: [
              {
                action: "create",
                scope: "bot",
                botId: bot.id,
                name: "Disk Usage",
                command: "df -h",
                category: "ops",
              },
            ],
          });
          cp.store.inbox.updateConversationMessage(dispatched2.reply.id, {
            metadata: { quickCommandProposal: mcpProposal },
          });

          const runId2 = RunId.make("run:qc-mcp-2");
          let resolveDone2!: () => void;
          const done2 = new Promise<void>((resolve) => {
            resolveDone2 = resolve;
          });
          const unsub2 = cp.subscribe((ev) => {
            if (
              ev.type === "conversation.message_updated" &&
              ev.payload?.messageId === dispatched2.reply.id &&
              ev.payload?.status === "completed"
            ) {
              resolveDone2();
            }
          });

          const fakeThreads2 = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: () =>
              Effect.succeed({
                run: { id: runId2, status: "running" },
              } as never),
            streamDomainEvents: Stream.empty,
            waitForThread: () =>
              Effect.succeed({
                threadId,
                run: { id: runId2, status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:qc-final-2"),
                    role: "assistant",
                    runId: runId2,
                    text: "已生成提案卡片，请点击确认。",
                    streaming: false,
                  },
                ],
                runs: [{ id: runId2, status: "completed" }],
                turnItems: [],
              } as never),
          });

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: dispatched2.reply.id,
            bot,
            userContent: "再加一个磁盘检查命令",
            executorSpec: { provider: "claude", model: "claude-sonnet-4-5" },
          }).pipe(Effect.provide(Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads2)));

          yield* Effect.promise(() => done2);
          unsub2();

          const msg2 = cp.store.inbox.getConversationMessage(dispatched2.reply.id);
          expect(msg2?.content).toBe("已生成提案卡片，请点击确认。");
          expect((msg2?.metadata?.quickCommandProposal as { id?: string })?.id).toBe(
            mcpProposal.id,
          );
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "runs scheduled occurrences in an isolated child conversation and posts concise summary reminders to the main conversation",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-sched-iso-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.updateBot("bot-default", {
            defaultProvider: "antigravity-custom",
            defaultModel: "gemini-4-neon",
            defaultModelOptions: [{ id: "effort", value: "medium" }],
          });
          const systemSelection = {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-6.3-astra",
            options: [{ id: "reasoningEffort", value: "high" }],
          };
          const settings = ServerSettingsService.layerTest({
            defaultModelSelection: systemSelection,
          });
          const sentSelections: ModelSelection[] = [];
          const mainConv = cp.store.inbox.createConversation({
            title: bot.name,
            botId: bot.id,
            scope: "bot",
          });
          const schedule = cp.store.schedules.createSchedule({
            name: "Daily Digest",
            botId: bot.id,
            executorOverride: { inheritBotPermission: true },
            cron: "0 22 * * *",
            promptTemplate: "Run full evening check and summarize karma.",
            reportConversationId: mainConv.id,
          });
          const triggered = cp.store.schedules.triggerSchedule(schedule.id, {
            scheduledAt: "2026-12-07T14:23:00.000Z",
          });
          const rootTask = triggered.rootTask!;
          const expectedChildConvId = buildScheduleChildConversationId(rootTask.id);
          const expectedThreadId = ThreadId.make(`botvis:conv:${expectedChildConvId}`);
          const runId = RunId.make("run:sched-iso-1");
          let activeThreadId: string | null = null;

          const taskDone = yield* Deferred.make<void>();
          const unsub = cp.subscribe((ev) => {
            if (ev.type !== "task.updated") return;
            const task = (ev.payload as { task?: { id?: string; status?: string } })?.task;
            if (task?.id === rootTask.id && (task.status === "done" || task.status === "failed")) {
              Deferred.doneUnsafe(taskDone, Effect.void);
            }
          });

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("antigravity-custom", "antigravity", [
                { slug: "gemini-4-neon", name: "Gemini" },
              ]),
              makeFakeProvider("codex", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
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
            getThreadShell: (id) =>
              Effect.succeed(id === activeThreadId ? ({ id, activeRunId: runId } as never) : null),
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: (input) => {
              if (input.scheduledTaskId) {
                expect(input.scheduledTaskId).toBe("scheduled-task:alerts");
                expect(input.messageId).toMatch(/^webhook-delivery:/);
              }
              if (input.modelSelection) sentSelections.push(input.modelSelection);
              return Effect.succeed({
                run: { id: runId, status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: () =>
              Effect.succeed({
                threadId: expectedThreadId,
                run: { id: runId, status: "completed" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:sched-iso-1"),
                    role: "assistant",
                    runId,
                    text: "Evening check complete: karma +12, account healthy.",
                    streaming: false,
                  },
                ],
                runs: [{ id: runId, status: "completed" }],
                turnItems: [],
              } as never),
          });

          const runtime = Layer.mergeAll(settings, fakeProviders, fakeProjects, fakeThreads);
          const reconcile = reconcileScheduleOccurrencesForHost(cp, schedule.id).pipe(
            Effect.provide(runtime),
          );
          expect(yield* reconcile).toEqual([]);
          const launched = yield* launchBotvisScheduleOccurrence({
            cp,
            schedule,
            occurrence: triggered.occurrence,
            rootTask,
            childTasks: triggered.childTasks,
          }).pipe(Effect.provide(runtime));

          expect(launched).toBe(true);
          yield* Deferred.await(taskDone);
          unsub();
          expect(sentSelections).toEqual([systemSelection]);

          // Child conversation holds the full prompt and bot reply.
          const childConv = cp.store.inbox
            .listConversations()
            .find((c) => c.id === expectedChildConvId);
          expect(childConv?.botId).toBe(bot.id);
          const childMessages = cp.store.inbox.listConversationMessages(expectedChildConvId);
          expect(
            childMessages.some(
              (m) => m.senderType === "user" && m.content?.includes("Run full evening check"),
            ),
          ).toBe(true);
          expect(
            childMessages.some(
              (m) =>
                m.senderType === "bot" &&
                m.content?.includes("Evening check complete: karma +12, account healthy."),
            ),
          ).toBe(true);

          // Main conversation only has concise task_card summaries (trigger + completion reminder).
          const mainMessages = cp.store.inbox.listConversationMessages(mainConv.id);
          expect(mainMessages.every((m) => m.kind === "task_card")).toBe(true);
          expect(mainMessages.length).toBe(2);
          expect(mainMessages[0]?.content).toContain('Schedule "Daily Digest" triggered.');
          expect(mainMessages[1]?.content).toContain('Schedule "Daily Digest" completed.');
          expect(mainMessages[1]?.content).toContain("Evening check complete: karma +12");
          expect(mainMessages[1]?.metadata?.targetConversationId).toBe(expectedChildConvId);

          // Task metadata points to the isolated child conversation.
          const updatedTask = cp.store.inbox.getTask(rootTask.id);
          expect(updatedTask?.status).toBe("done");
          expect(updatedTask?.metadata?.targetConversationId).toBe(expectedChildConvId);
          expect(updatedTask?.metadata?.reportConversationId).toBe(mainConv.id);

          const handler = makeBotWebhookHandler(cp);
          const hook = {
            id: ScheduledTaskId.make("scheduled-task:alerts"),
            title: "Alerts",
            enabled: true,
            prompt: "Review {{body.domain}}",
            schedule: { type: "webhook", signature: null },
            projectId: ProjectId.make("botvis-chat-project"),
            threadId: null,
            workspaceStrategy: { type: "root" },
            modelSelection: systemSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            createdBy: "user",
            creationSource: "web",
            createdAt: schedule.createdAt,
            updatedAt: schedule.createdAt,
            lastRunAt: null,
            lastRunError: null,
            lastRunStatus: "never",
            nextRunAt: null,
            runCount: 0,
          } as const;
          const runHook = (deliveryId: string) =>
            handler
              .launch({
                task: hook,
                messageId: MessageId.make("webhook-" + deliveryId),
                target: { id: bot.id, concurrency: "queue", useBotModel: true },
                prompt: "Review example.com",
                deliveryId,
                startedAt: schedule.createdAt,
              })
              .pipe(
                Effect.provide(Layer.mergeAll(settings, fakeProviders, fakeProjects, fakeThreads)),
              );
          const first = yield* runHook("delivery:1");
          expect(yield* runHook("delivery:1")).toBe(first);
          const second = yield* runHook("delivery:2");
          expect(second).not.toBe(first);
          expect(sentSelections).toHaveLength(3);
          expect(sentSelections[1]?.model).toBe("gemini-4-neon");
          const hookTasks = cp.store.inbox
            .listTasks({ botId: bot.id })
            .filter((t) => t.source === "webhook");
          expect(hookTasks).toHaveLength(2);
          expect(hookTasks.map((t) => [t.status, t.description, t.metadata?.error])).toEqual([
            ["done", "Review example.com", undefined],
            ["done", "Review example.com", undefined],
          ]);
          expect(cp.store.inbox.listConversationMessages(mainConv.id).at(-1)?.content).toContain(
            'Webhook "Alerts" completed.',
          );
          const stale = cp.store.schedules.triggerSchedule(schedule.id, {
            scheduledAt: "2020-01-01T00:00:00.000Z",
            now: new Date("2020-01-01T00:00:00.000Z"),
            manual: true,
          });
          expect(stale.skipped).toBe(false);
          const staleTask = stale.rootTask!;
          cp.store.inbox.upsertTaskRow({
            ...staleTask,
            metadata: { ...staleTask.metadata, scheduleOwnerPid: process.ppid },
          });
          expect(yield* reconcile).toEqual([]);
          cp.store.inbox.upsertTaskRow(staleTask);
          const staleChildConvId = buildScheduleChildConversationId(staleTask.id);
          cp.store.inbox.createConversation({
            id: staleChildConvId,
            title: "Stale schedule run",
            scope: "bot",
            botId: bot.id,
          });
          const staleStreamingMsg = cp.store.inbox.addConversationMessage({
            conversationId: staleChildConvId,
            senderType: "bot",
            senderId: bot.id,
            taskId: staleTask.id,
            kind: "text",
            content: "Checking active projects...",
            metadata: { status: "streaming" },
          });
          activeThreadId = `botvis:conv:${staleChildConvId}`;
          expect(yield* reconcile).toEqual([]);
          activeThreadId = null;
          expect(yield* reconcile).toMatchObject([{ id: stale.occurrence.id, status: "failed" }]);
          const reconciledMsg = cp.store.inbox
            .listConversationMessages(staleChildConvId)
            .find((m) => m.id === staleStreamingMsg.id);
          expect(reconciledMsg?.metadata?.status).toBe("failed");

          safeTransitionTaskStatus(cp, staleTask.id, "done");
          expect(cp.store.schedules.getScheduleOccurrence(stale.occurrence.id)).toMatchObject({
            status: "completed",
            error: null,
          });
          cp.updateBot(bot.id, { enabled: false });
          expect(yield* Effect.isFailure(runHook("delivery:3"))).toBe(true);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "marks a follow-up reply as steered instead of mirroring the active run when steer_active occurs",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chat-steer-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Google Adsense管理",
            botId: "bot-default",
            scope: "bot",
          });
          const sharedRunId = RunId.make("run-shared-1");
          const releaseRun = yield* Deferred.make<void>();
          const firstStarted = yield* Deferred.make<void>();
          const secondSteered = yield* Deferred.make<void>();
          const firstCompleted = yield* Deferred.make<void>();
          let sendCount = 0;

          const first = cp.sendConversationMessage(conv.id, {
            content: "先检查 papikost-hub",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });
          const second = cp.sendConversationMessage(conv.id, {
            content: "顺便也检查一下账号归属",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });

          const onEvent = (ev: { type?: string; payload?: Record<string, unknown> }) => {
            if (ev.type !== "conversation.message_updated") return;
            const messageId = ev.payload?.messageId;
            const status = ev.payload?.status;
            if (messageId === first.reply.id && status === "streaming") {
              const current = cp.store.inbox.getConversationMessage(first.reply.id);
              if (current?.runId === String(sharedRunId)) {
                Deferred.doneUnsafe(firstStarted, Effect.void);
              }
            }
            if (messageId === second.reply.id && status === "steered") {
              Deferred.doneUnsafe(secondSteered, Effect.void);
            }
            if (messageId === first.reply.id && status === "completed") {
              Deferred.doneUnsafe(firstCompleted, Effect.void);
            }
          };
          cp.emitter.on("event", onEvent);

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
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
            sendToThread: () =>
              Effect.sync(() => {
                sendCount += 1;
                return {
                  delivery: sendCount === 1 ? "started" : "steered",
                  run: { id: sharedRunId, status: "running" },
                } as never;
              }),
            streamDomainEvents: Stream.empty,
            waitForThread: () =>
              Deferred.await(releaseRun).pipe(
                Effect.as({
                  timedOut: false,
                  run: { id: sharedRunId, status: "completed" },
                } as never),
              ),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("m-final"),
                    role: "assistant",
                    runId: sharedRunId,
                    text: "已合并两项检查并完成。",
                    streaming: false,
                  },
                ],
                runs: [{ id: sharedRunId, status: "completed" }],
                turnItems: [],
              } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: first.reply.id,
            bot: first.routePlan.bot ?? null,
            userContent: "先检查 papikost-hub",
            executorSpec: {},
          }).pipe(Effect.provide(layer));
          yield* Deferred.await(firstStarted);

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: second.reply.id,
            bot: second.routePlan.bot ?? null,
            userContent: "顺便也检查一下账号归属",
            executorSpec: {},
          }).pipe(Effect.provide(layer));
          yield* Deferred.await(secondSteered);

          const steeredReply = cp.store.inbox.getConversationMessage(second.reply.id);
          expect(steeredReply?.metadata?.status).toBe("steered");
          expect(steeredReply?.metadata?.steeredIntoMessageId).toBe(first.reply.id);
          expect(steeredReply?.metadata?.process).toBeUndefined();
          expect(steeredReply?.content).toBe("");

          yield* Deferred.succeed(releaseRun, undefined);
          yield* Deferred.await(firstCompleted);
          cp.emitter.off("event", onEvent);

          const primaryReply = cp.store.inbox.getConversationMessage(first.reply.id);
          expect(primaryReply?.metadata?.status).toBe("completed");
          expect(primaryReply?.content).toBe("已合并两项检查并完成。");
          // Second reply remains steered and does not duplicate the primary reply's text.
          const steeredAfter = cp.store.inbox.getConversationMessage(second.reply.id);
          expect(steeredAfter?.metadata?.status).toBe("steered");
          expect(steeredAfter?.content).toBe("");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "tracks queued delivery lifecycle and persists proposedPlanMarkdown on completion",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chat-queue-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Queued Conversation",
            botId: "bot-default",
            scope: "bot",
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const queuedRunId = RunId.make("run-queued-1");
          const eventQueue = yield* Queue.unbounded<unknown>();
          const releaseWait = yield* Deferred.make<void>();
          const markedQueued = yield* Deferred.make<void>();
          const becameStreaming = yield* Deferred.make<void>();
          const completed = yield* Deferred.make<void>();
          const recordedSendInputs: Array<{ mode?: unknown; freshContext?: unknown }> = [];

          const dispatched = cp.sendConversationMessage(conv.id, {
            content: "排队任务测试",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });

          const onEvent = (ev: { type?: string; payload?: Record<string, unknown> }) => {
            if (ev.type !== "conversation.message_updated") return;
            if (ev.payload?.messageId !== dispatched.reply.id) return;
            const status = ev.payload?.status;
            if (status === "queued") Deferred.doneUnsafe(markedQueued, Effect.void);
            if (status === "streaming") {
              const current = cp.store.inbox.getConversationMessage(dispatched.reply.id);
              if (
                current?.runId === String(queuedRunId) &&
                current.metadata?.status === "streaming"
              ) {
                Deferred.doneUnsafe(becameStreaming, Effect.void);
              }
            }
            if (status === "completed") Deferred.doneUnsafe(completed, Effect.void);
          };
          cp.emitter.on("event", onEvent);

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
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
            sendToThread: (input) =>
              Effect.sync(() => {
                recordedSendInputs.push({ mode: input.mode, freshContext: input.freshContext });
                return {
                  delivery: "queued",
                  run: { id: queuedRunId, status: "queued" },
                } as never;
              }),
            streamDomainEvents: Stream.fromQueue(eventQueue) as never,
            waitForThread: () =>
              Deferred.await(releaseWait).pipe(
                Effect.as({
                  timedOut: false,
                  run: { id: queuedRunId, status: "completed" },
                } as never),
              ),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:queued-final"),
                    role: "assistant",
                    runId: queuedRunId,
                    text: "排队任务已完成。",
                    streaming: false,
                  },
                ],
                runs: [{ id: queuedRunId, status: "completed" }],
                turnItems: [
                  {
                    id: "plan-1",
                    threadId,
                    runId: queuedRunId,
                    ordinal: 1,
                    type: "proposed_plan",
                    planId: "plan-id-1",
                    markdown: "# Rollout Plan\n1. Verify migrations\n2. Deploy",
                    streaming: false,
                    status: "completed",
                  },
                ],
              } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: dispatched.reply.id,
            bot: dispatched.routePlan.bot ?? null,
            userContent: "排队任务测试",
            dispatchMode: "queue",
            executorSpec: {},
          }).pipe(Effect.provide(layer));

          yield* Deferred.await(markedQueued);
          expect(recordedSendInputs).toEqual([{ mode: "queue", freshContext: undefined }]);
          expect(cp.store.inbox.getConversationMessage(dispatched.reply.id)?.metadata?.status).toBe(
            "queued",
          );

          yield* Queue.offer(eventQueue, {
            type: "run.updated",
            threadId,
            payload: { id: queuedRunId, status: "running" },
          });
          yield* Deferred.await(becameStreaming);
          expect(cp.store.inbox.getConversationMessage(dispatched.reply.id)?.metadata?.status).toBe(
            "streaming",
          );

          yield* Deferred.succeed(releaseWait, undefined);
          yield* Deferred.await(completed);
          cp.emitter.off("event", onEvent);

          const finished = cp.store.inbox.getConversationMessage(dispatched.reply.id);
          expect(finished?.metadata?.status).toBe("completed");
          expect(finished?.content).toBe("排队任务已完成。");
          expect(finished?.metadata?.proposedPlanMarkdown).toBe(
            "# Rollout Plan\n1. Verify migrations\n2. Deploy",
          );
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "cancels active turn on restart delivery and forwards freshContext and interactionMode",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-chat-restart-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const conv = cp.store.inbox.createConversation({
            title: "Restart Conversation",
            botId: "bot-default",
            scope: "bot",
          });
          const firstRunId = RunId.make("run-first-1");
          const restartRunId = RunId.make("run-restart-2");
          const firstStarted = yield* Deferred.make<void>();
          const firstCancelled = yield* Deferred.make<void>();
          const restartCompleted = yield* Deferred.make<void>();
          const releaseSecond = yield* Deferred.make<void>();
          const neverEnds = yield* Deferred.make<void>();
          const dispatchedCommands: Array<{ type: string; interactionMode?: unknown }> = [];
          const sendCalls: Array<{ mode?: unknown; freshContext?: unknown }> = [];
          let callIdx = 0;

          const first = cp.sendConversationMessage(conv.id, {
            content: "旧任务",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });
          const second = cp.sendConversationMessage(conv.id, {
            content: "打断重来",
            targetBotId: "bot-default",
            deferBotChatReply: true,
          });

          const onEvent = (ev: { type?: string; payload?: Record<string, unknown> }) => {
            if (ev.type !== "conversation.message_updated") return;
            if (ev.payload?.messageId === first.reply.id) {
              if (ev.payload?.status === "streaming") {
                const msg = cp.store.inbox.getConversationMessage(first.reply.id);
                if (msg?.runId === String(firstRunId))
                  Deferred.doneUnsafe(firstStarted, Effect.void);
              } else if (ev.payload?.status === "cancelled") {
                Deferred.doneUnsafe(firstCancelled, Effect.void);
              }
            }
            if (ev.payload?.messageId === second.reply.id && ev.payload?.status === "completed") {
              Deferred.doneUnsafe(restartCompleted, Effect.void);
            }
          };
          cp.emitter.on("event", onEvent);

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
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
            hasReceipt: (cmdId) =>
              Effect.succeed(String(cmdId).includes("botvis:thread:create:") && callIdx > 0),
            dispatch: (cmd) =>
              Effect.sync(() => {
                dispatchedCommands.push({
                  type: cmd.type,
                  interactionMode: "interactionMode" in cmd ? cmd.interactionMode : undefined,
                });
                return { sequence: dispatchedCommands.length } as never;
              }),
            sendToThread: (input) =>
              Effect.sync(() => {
                callIdx += 1;
                sendCalls.push({ mode: input.mode, freshContext: input.freshContext });
                return callIdx === 1
                  ? ({ delivery: "started", run: { id: firstRunId, status: "running" } } as never)
                  : ({
                      delivery: "restarted",
                      run: { id: restartRunId, status: "running" },
                    } as never);
              }),
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              input.runId === firstRunId
                ? Deferred.await(neverEnds).pipe(
                    Effect.as({
                      timedOut: false,
                      run: { id: firstRunId, status: "cancelled" },
                    } as never),
                  )
                : Deferred.await(releaseSecond).pipe(
                    Effect.as({
                      timedOut: false,
                      run: { id: restartRunId, status: "completed" },
                    } as never),
                  ),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:restart-final"),
                    role: "assistant",
                    runId: restartRunId,
                    text: "已重启并完成新请求。",
                    streaming: false,
                  },
                ],
                runs: [{ id: restartRunId, status: "completed" }],
                turnItems: [],
              } as never),
          });
          const layer = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: first.reply.id,
            bot: first.routePlan.bot ?? null,
            userContent: "旧任务",
            executorSpec: {},
          }).pipe(Effect.provide(layer));
          yield* Deferred.await(firstStarted);

          yield* launchBotvisChatTurn({
            cp,
            conversationId: conv.id,
            replyMessageId: second.reply.id,
            bot: second.routePlan.bot ?? null,
            userContent: "打断重来",
            dispatchMode: "restart",
            freshContext: true,
            interactionMode: "plan",
            executorSpec: {},
          }).pipe(Effect.provide(layer));
          yield* Deferred.await(firstCancelled);

          const cancelledFirst = cp.store.inbox.getConversationMessage(first.reply.id);
          expect(cancelledFirst?.metadata?.status).toBe("cancelled");
          expect(cancelledFirst?.metadata?.error).toBe("cancelled_by_restart");
          expect(sendCalls[1]).toEqual({ mode: "restart", freshContext: true });
          expect(dispatchedCommands).toContainEqual({
            type: "thread.interaction-mode.set",
            interactionMode: "plan",
          });

          yield* Deferred.succeed(releaseSecond, undefined);
          yield* Deferred.await(restartCompleted);
          cp.emitter.off("event", onEvent);

          const finishedSecond = cp.store.inbox.getConversationMessage(second.reply.id);
          expect(finishedSecond?.metadata?.status).toBe("completed");
          expect(finishedSecond?.content).toBe("已重启并完成新请求。");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it("maps Bot permission modes and falls back to system defaultRuntimeMode", () => {
    expect(resolveBotRuntimeMode("full", "approval-required")).toBe("full-access");
    expect(resolveBotRuntimeMode("workspace_write", "full-access")).toBe("auto-accept-edits");
    expect(resolveBotRuntimeMode("approval_required", "full-access")).toBe("approval-required");
    expect(resolveBotRuntimeMode("read_only", "full-access")).toBe("approval-required");
    expect(resolveBotRuntimeMode(undefined, "auto")).toBe("auto");
    expect(resolveBotRuntimeMode(null, "approval-required")).toBe("approval-required");
  });

  it("resolves dispatched runtime modes from caller choice, Bot override, and system default without escalating", () => {
    // Target Bot follows default -> inherits caller's full-access even if system default is narrower.
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: undefined,
        callerRuntimeMode: "full-access",
        systemDefaultRuntimeMode: "approval-required",
      }),
    ).toBe("full-access");
    // Target Bot explicitly set to full + caller is full-access -> full-access.
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: "full",
        callerRuntimeMode: "full-access",
        systemDefaultRuntimeMode: "approval-required",
      }),
    ).toBe("full-access");
    // Target Bot explicitly restricted -> keeps restriction even when caller is full-access.
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: "approval_required",
        callerRuntimeMode: "full-access",
        systemDefaultRuntimeMode: "full-access",
      }),
    ).toBe("approval-required");
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: "workspace_write",
        callerRuntimeMode: "full-access",
        systemDefaultRuntimeMode: "full-access",
      }),
    ).toBe("auto-accept-edits");
    // Caller chose a narrower permission -> never escalates even if target Bot is full.
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: "full",
        callerRuntimeMode: "approval-required",
        systemDefaultRuntimeMode: "full-access",
      }),
    ).toBe("approval-required");
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: undefined,
        callerRuntimeMode: "auto-accept-edits",
        systemDefaultRuntimeMode: "full-access",
      }),
    ).toBe("auto-accept-edits");
    // No caller thread -> falls back to target Bot / system default.
    expect(
      resolveDispatchedRuntimeMode({
        botPermissionMode: undefined,
        callerRuntimeMode: null,
        systemDefaultRuntimeMode: "full-access",
      }),
    ).toBe("full-access");
  });

  it("defaults scheduled runs to full-access unless inheritBotPermission or explicit mode is set", () => {
    expect(resolveScheduleRuntimeMode(null, "workspace_write", "approval-required")).toBe(
      "full-access",
    );
    expect(resolveScheduleRuntimeMode({}, "approval_required", "approval-required")).toBe(
      "full-access",
    );
    expect(
      resolveScheduleRuntimeMode(
        { inheritBotPermission: true },
        "workspace_write",
        "approval-required",
      ),
    ).toBe("auto-accept-edits");
    expect(
      resolveScheduleRuntimeMode({ inheritBotPermission: true }, null, "approval-required"),
    ).toBe("approval-required");
    expect(
      resolveScheduleRuntimeMode({ runtimeMode: "approval-required" }, "full", "full-access"),
    ).toBe("approval-required");
    expect(resolveScheduleRuntimeMode({ permissionMode: "read_only" }, "full", "full-access")).toBe(
      "approval-required",
    );
  });

  it.effect(
    "ensureBotvisConversationThread is idempotent and launchBotvisChatTurn passes clean userContent when BotvisTurnContextLive is registered",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ensure-thread-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-ensure",
            name: "Ensure Bot",
            enabled: true,
            instructions: "You are a helpful release assistant.",
            defaultProvider: "codex",
            defaultModel: "gpt-5.4",
            permissionMode: "approval_required",
          });
          const conv = cp.store.inbox.createConversation({
            title: "New Conversation",
            scope: "bot",
            botId: bot.id,
          });
          const pending = cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            kind: "text",
            content: "",
            metadata: { status: "pending" },
          });

          const dispatched: Array<{
            type: string;
            threadId?: string | undefined;
            runtimeMode?: string | undefined;
            title?: string | undefined;
          }> = [];
          const sentTexts: string[] = [];
          const createdThreads = new Set<string>();
          const turnDone = yield* Deferred.make<void>();
          const finishWait = yield* Deferred.make<void>();

          const fakeProviders = Layer.succeed(ProviderRegistry, {
            getProviders: Effect.succeed([
              makeFakeProvider("codex", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
            ]),
          } as never);
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: (input) =>
              Effect.succeed({
                project: {
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                },
                created: true,
              } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            hasReceipt: (cmdId) => Effect.succeed(createdThreads.has(String(cmdId))),
            getThreadShell: (tid) =>
              Effect.succeed(createdThreads.has(String(tid)) ? ({ id: tid } as never) : null),
            dispatch: (cmd) =>
              Effect.sync(() => {
                if (cmd.type === "thread.create") {
                  createdThreads.add(String(cmd.commandId));
                  createdThreads.add(String(cmd.threadId));
                }
                dispatched.push({
                  type: cmd.type,
                  threadId: "threadId" in cmd ? String(cmd.threadId) : undefined,
                  runtimeMode: "runtimeMode" in cmd ? String(cmd.runtimeMode) : undefined,
                  title: "title" in cmd ? String(cmd.title) : undefined,
                });
                return { sequence: dispatched.length } as never;
              }),
            sendToThread: (input) =>
              Effect.sync(() => {
                sentTexts.push(input.text);
                return {
                  delivery: "started",
                  run: { id: RunId.make("run:clean-1"), status: "running" },
                } as never;
              }),
            streamDomainEvents: Stream.empty,
            waitForThread: () =>
              Deferred.await(finishWait).pipe(
                Effect.as({
                  timedOut: false,
                  run: { id: RunId.make("run:clean-1"), status: "completed" },
                } as never),
              ),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:clean-reply"),
                    role: "assistant",
                    runId: RunId.make("run:clean-1"),
                    text: "Clean response",
                    streaming: false,
                  },
                ],
                runs: [{ id: RunId.make("run:clean-1"), status: "completed" }],
                turnItems: [],
              } as never),
          });

          const baseLayers = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);
          const firstEnsure = yield* ensureBotvisConversationThread(cp, conv.id).pipe(
            Effect.provide(baseLayers),
          );
          expect(firstEnsure).toEqual({
            projectId: "botvis-chat-project",
            threadId: `botvis:conv:${conv.id}`,
            created: true,
          });
          expect(dispatched[0]).toMatchObject({
            type: "thread.create",
            threadId: `botvis:conv:${conv.id}`,
            runtimeMode: "approval-required",
            title: "Ensure Bot",
          });

          const secondEnsure = yield* ensureBotvisConversationThread(cp, conv.id).pipe(
            Effect.provide(baseLayers),
          );
          expect(secondEnsure).toEqual({
            projectId: "botvis-chat-project",
            threadId: `botvis:conv:${conv.id}`,
            created: false,
          });
          expect(dispatched).toHaveLength(1);

          // Register BotvisTurnContextLive so launchBotvisChatTurn sends clean userContent without [Role: ...]
          const turnCtxLayer = BotvisTurnContextLive.pipe(
            Layer.provide(Layer.succeed(BotvisControlPlaneService, cp)),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Layer.build(turnCtxLayer);
              yield* launchBotvisChatTurn({
                cp,
                conversationId: conv.id,
                replyMessageId: pending.id,
                bot,
                userContent: "Check release health",
                executorSpec: {},
                onComplete: () => {
                  Deferred.doneUnsafe(turnDone, Effect.void);
                },
              }).pipe(Effect.provide(baseLayers));
              yield* Deferred.succeed(finishWait, undefined);
              yield* Deferred.await(turnDone);
            }),
          );

          expect(sentTexts[0]).toBe("Check release health");
          expect(sentTexts[0]).not.toContain("[Role:");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "ensureBotvisConversationThread recreates missing shells despite stale receipts and allocates a recovery thread when tombstoned",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-ensure-recover-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-recover",
            name: "Recover Bot",
            enabled: true,
            defaultProvider: "codex",
            defaultModel: "gpt-5.4",
          });
          const convStale = cp.store.inbox.createConversation({
            title: "Stale Receipt Conv",
            scope: "bot",
            botId: bot.id,
          });
          const convTombstone = cp.store.inbox.createConversation({
            title: "Tombstoned Conv",
            scope: "bot",
            botId: bot.id,
          });

          const receipts = new Set<string>([
            `botvis:thread:create:${convStale.id}`,
            `botvis:thread:create:${convTombstone.id}`,
          ]);
          const liveShells = new Set<string>();
          const tombstoned = new Set<string>([`botvis:conv:${convTombstone.id}`]);
          const dispatched: Array<{ commandId: string; threadId: string }> = [];

          const fakeProviders = Layer.succeed(ProviderRegistry, {
            getProviders: Effect.succeed([
              makeFakeProvider("codex", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
            ]),
          } as never);
          const restoredProjectCommands: Array<string> = [];
          let projectDeleted = true;
          const fakeProjects = Layer.mock(ProjectService)({
            getById: (id, options) => {
              if (String(id) !== "botvis-chat-project") return Effect.succeedNone;
              if (!projectDeleted) {
                return Effect.succeedSome({
                  id,
                  title: "Botvis",
                  workspaceRoot: NodePath.join(tmpDir, "botvis-chat"),
                  deletedAt: null,
                } as never);
              }
              if (options?.includeDeleted) {
                return Effect.succeedSome({
                  id,
                  title: "Botvis",
                  workspaceRoot: NodePath.join(tmpDir, "botvis-chat"),
                  deletedAt: "2026-01-01T00:00:00.000Z",
                } as never);
              }
              return Effect.succeedNone;
            },
            create: (input) => {
              restoredProjectCommands.push(String(input.commandId));
              projectDeleted = false;
              return Effect.succeed({
                id: input.projectId,
                title: input.title,
                workspaceRoot: input.workspaceRoot,
                deletedAt: null,
              } as never);
            },
            bootstrap: (input) =>
              Effect.succeed({
                project: {
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                },
                created: false,
              } as never),
          });
          const fakeThreads = Layer.mock(ThreadManagementService)({
            hasReceipt: (cmdId) => Effect.succeed(receipts.has(String(cmdId))),
            getThreadShell: (tid) =>
              Effect.succeed(liveShells.has(String(tid)) ? ({ id: tid } as never) : null),
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [...liveShells].map((id) => ({
                  id,
                  updatedAt: "2026-01-01T00:00:00.000Z",
                })),
                archivedThreads: [],
              } as never),
            dispatch: (cmd) => {
              if (cmd.type === "thread.create") {
                const tid = String(cmd.threadId);
                if (tombstoned.has(tid)) {
                  return Effect.fail({
                    _tag: "OrchestratorThreadAlreadyExistsError",
                    message: `Thread ${tid} already exists`,
                  } as never);
                }
                receipts.add(String(cmd.commandId));
                liveShells.add(tid);
                dispatched.push({ commandId: String(cmd.commandId), threadId: tid });
              }
              return Effect.succeed({ sequence: dispatched.length } as never);
            },
          });

          const baseLayers = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          // 1. Stale receipt with no live shell must restore deleted internal project and recreate with a fresh commandId.
          const recreated = yield* ensureBotvisConversationThread(cp, convStale.id).pipe(
            Effect.provide(baseLayers),
          );
          expect(restoredProjectCommands).toHaveLength(1);
          expect(restoredProjectCommands[0]).toMatch(/^botvis:project:restore:/);
          expect(recreated).toEqual({
            projectId: "botvis-chat-project",
            threadId: `botvis:conv:${convStale.id}`,
            created: true,
          });
          expect(dispatched[0]?.commandId).not.toBe(`botvis:thread:create:${convStale.id}`);
          expect(dispatched[0]?.threadId).toBe(`botvis:conv:${convStale.id}`);

          // 2. Tombstoned original thread must allocate a recovery threadId with :r<hex> suffix.
          const recovered = yield* ensureBotvisConversationThread(cp, convTombstone.id).pipe(
            Effect.provide(baseLayers),
          );
          expect(recovered.created).toBe(true);
          expect(recovered.threadId).toMatch(
            new RegExp(`^botvis:conv:${convTombstone.id}:r[0-9a-f]+$`),
          );

          // 3. Re-opening the same tombstoned conversation must reuse the active recovery thread.
          const reused = yield* ensureBotvisConversationThread(cp, convTombstone.id).pipe(
            Effect.provide(baseLayers),
          );
          expect(reused).toEqual({
            projectId: "botvis-chat-project",
            threadId: recovered.threadId,
            created: false,
          });
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "launchBotvisChatTurn recovers tombstoned and missing host threads instead of sending to stale receipts",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-launch-recover-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });

        try {
          const bot = cp.store.listBots()[0]!;
          const convTombstone = cp.store.inbox.createConversation({
            title: "Soft-deleted Bot Conv",
            scope: "bot",
            botId: bot.id,
          });
          const convMissing = cp.store.inbox.createConversation({
            title: "Hard-deleted Bot Conv",
            scope: "bot",
            botId: bot.id,
          });

          const receipts = new Set<string>([
            `botvis:thread:create:${convTombstone.id}`,
            `botvis:thread:create:${convMissing.id}`,
          ]);
          const tombstoned = new Set<string>([`botvis:conv:${convTombstone.id}`]);
          const liveShells = new Set<string>();
          const sentThreadIds: string[] = [];

          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("codex", "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
            ]),
          });
          const fakeProjects = Layer.mock(ProjectService)({
            bootstrap: (input) =>
              Effect.succeed({
                project: {
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                },
                created: false,
              } as never),
          });

          let runCounter = 0;
          const fakeThreads = Layer.mock(ThreadManagementService)({
            hasReceipt: (cmdId) => Effect.succeed(receipts.has(String(cmdId))),
            getThreadShell: (tid) =>
              Effect.succeed(liveShells.has(String(tid)) ? ({ id: tid } as never) : null),
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [...liveShells].map((id) => ({
                  id,
                  updatedAt: "2026-12-10T08:00:00.000Z",
                })),
                archivedThreads: [],
              } as never),
            dispatch: (cmd) => {
              if (cmd.type === "thread.create") {
                const tid = String(cmd.threadId);
                if (tombstoned.has(tid)) {
                  return Effect.fail({
                    _tag: "OrchestratorThreadAlreadyExistsError",
                    message: `Thread ${tid} already exists`,
                  } as never);
                }
                receipts.add(String(cmd.commandId));
                liveShells.add(tid);
              }
              return Effect.succeed({ sequence: liveShells.size } as never);
            },
            sendToThread: (input) => {
              const tid = String(input.threadId);
              if (!liveShells.has(tid)) {
                return Effect.fail(
                  new Error(`Thread ${tid} was not found in project ${input.projectId}.`) as never,
                );
              }
              sentThreadIds.push(tid);
              runCounter += 1;
              return Effect.succeed({
                delivery: "started",
                run: { id: RunId.make(`run:recover-${runCounter}`), status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              Effect.succeed({
                timedOut: false,
                run: { id: input.runId ?? RunId.make("run:recover-1"), status: "completed" },
              } as never),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:recover-reply"),
                    role: "assistant",
                    runId: RunId.make(`run:recover-${runCounter}`),
                    text: "Recovered reply",
                    streaming: false,
                  },
                ],
                runs: [{ id: RunId.make(`run:recover-${runCounter}`), status: "completed" }],
                turnItems: [],
              } as never),
          });

          const baseLayers = Layer.mergeAll(fakeProviders, fakeProjects, fakeThreads);

          const runTurn = (conversationId: string, prompt: string) =>
            Effect.gen(function* () {
              const reply = cp.store.inbox.addConversationMessage({
                conversationId,
                senderType: "bot",
                senderId: bot.id,
                kind: "text",
                content: "",
                metadata: { status: "pending" },
              });
              let resolveDone!: (outcome: {
                readonly status: string;
                readonly text: string;
                readonly error?: string | undefined;
              }) => void;
              const donePromise = new Promise<{
                readonly status: string;
                readonly text: string;
                readonly error?: string | undefined;
              }>((resolve) => {
                resolveDone = resolve;
              });
              const launched = yield* launchBotvisChatTurn({
                cp,
                conversationId,
                replyMessageId: reply.id,
                bot,
                userContent: prompt,
                executorSpec: {},
                onComplete: (outcome) => {
                  resolveDone(outcome);
                },
              }).pipe(Effect.provide(baseLayers));
              expect(launched).toBe(true);
              const outcome = yield* Effect.promise(() => donePromise);
              return { outcome, replyId: reply.id };
            });

          // 1. Tombstoned thread allocates a recovery thread and completes successfully.
          const first = yield* runTurn(convTombstone.id, "First message on tombstoned conv");
          expect(first.outcome.status).toBe("completed");
          expect(sentThreadIds[0]).toMatch(
            new RegExp(`^botvis:conv:${convTombstone.id}:r[0-9a-f]+$`),
          );

          // 2. Subsequent turn on the same conversation reuses the active recovery thread.
          const second = yield* runTurn(convTombstone.id, "Follow-up on tombstoned conv");
          expect(second.outcome.status).toBe("completed");
          expect(sentThreadIds[1]).toBe(sentThreadIds[0]);

          // 3. Hard-deleted/missing thread with stale receipt recreates the base thread and succeeds.
          const third = yield* runTurn(convMissing.id, "Message on hard-deleted conv");
          expect(third.outcome.status).toBe("completed");
          expect(sentThreadIds[2]).toBe(`botvis:conv:${convMissing.id}`);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect("restores Bot forks and links live forks to their original threads exactly once", () =>
    Effect.gen(function* () {
      const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-fork-"));
      const cp = new BotvisControlPlane({ dataDir: tmpDir });
      try {
        const bot = cp.store.saveBot({ id: "bot-fork", name: "Fork Bot", enabled: true });
        const source = cp.store.inbox.createConversation({
          title: "Source",
          scope: "project",
          projectId: "alpha",
          botId: bot.id,
        });
        const parentThreadId = ThreadId.make(`botvis:conv:${source.id}:r123`);
        const legacy = {
          id: ThreadId.make("ba731c85-3928-4afb-be54-19516df54d7b"),
          projectId: ProjectId.make("botvis-chat-project"),
          title: "Earlier fork",
          createdAt: DateTime.makeUnsafe("2026-07-01T00:00:00Z"),
          updatedAt: DateTime.makeUnsafe("2026-07-01T00:00:00Z"),
          lineage: { relationshipToParent: "fork", parentThreadId, rootThreadId: parentThreadId },
          archivedAt: null,
          deletedAt: null,
        };
        const live = {
          ...legacy,
          id: ThreadId.make("botvis:conv:conv_fork_live"),
          title: "Nested fork",
          lineage: { ...legacy.lineage, parentThreadId: legacy.id },
        };
        const skipped = [
          { ...legacy, lineage: { ...legacy.lineage, sideChat: true } },
          { ...legacy, lineage: { ...legacy.lineage, relationshipToParent: "subagent" } },
          {
            ...legacy,
            lineage: { ...legacy.lineage, parentThreadId: "other", rootThreadId: "other" },
          },
          { ...legacy, projectId: ProjectId.make("another-project") },
          { ...legacy, archivedAt: legacy.createdAt },
          { ...legacy, deletedAt: legacy.createdAt },
        ].map((thread, i) => ({ ...thread, id: ThreadId.make(`botvis:conv:conv_fork_skip_${i}`) }));
        const fakeThreads = Layer.mock(ThreadManagementService)({
          listProjectThreads: () => Effect.succeed([legacy, ...skipped] as never),
          getShellSnapshot: () =>
            Effect.succeed({ threads: [legacy, ...skipped], archivedThreads: [] } as never),
          getThreadShell: (id) =>
            Effect.succeed((id === legacy.id ? legacy : id === live.id ? live : null) as never),
          streamDomainEvents: Stream.fromIterable(
            [live, live].map((payload) => ({
              type: "thread.created",
              threadId: payload.id,
              payload,
            })),
          ) as never,
        });
        const created: string[] = [];
        cp.subscribe((event) => {
          if (event.type === "conversation.created") created.push(event.aggregateId);
        });
        const watch = watchBotvisHostThreads(cp).pipe(Effect.provide(fakeThreads));
        yield* watch;
        expect(cp.store.inbox.getConversationOwner(legacy.id)?.botId).toBe(bot.id);
        yield* watch;
        const forks = cp.store.inbox
          .listConversations()
          .filter((c) => c.botId === bot.id && c.id !== source.id);
        expect(forks).toHaveLength(2);
        expect(created).toHaveLength(2);
        for (const thread of [legacy, live]) {
          const fork = forks.find((c) => c.title === thread.title);
          expect(fork).toMatchObject({
            botId: bot.id,
            scope: "project",
            projectId: "alpha",
            createdAt: DateTime.formatIso(thread.createdAt),
          });
          const opened = yield* ensureBotvisConversationThread(cp, fork!.id).pipe(
            Effect.provide(fakeThreads),
          );
          expect(opened).toMatchObject({ threadId: thread.id, created: false });
          const target = yield* resolveBotvisThreadTarget(cp, thread.id);
          expect(target).toMatchObject({
            kind: "bot",
            bot: { id: bot.id },
            conversation: { id: fork!.id },
          });
        }
      } finally {
        cp.close();
        NodeFS.rmSync(tmpDir, { recursive: true, force: true });
      }
    }),
  );

  it.effect(
    "watchBotvisHostThreads mirrors user messages, auto-titles untitled conversations, and parses structured enrichments on completion",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-watch-host-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        const events: DomainEvent[] = [];
        const unsubscribe = cp.subscribe((evt) => events.push(evt));

        try {
          const alphaPath = NodePath.join(tmpDir, "alpha-app");
          NodeFS.mkdirSync(alphaPath, { recursive: true });
          cp.syncWorkspaceProjects([{ name: "alpha-app", path: alphaPath }]);

          const bot = cp.store.saveBot({
            id: "bot-host-watch",
            name: "Host Watch Bot",
            enabled: true,
          });
          const conv = cp.store.inbox.createConversation({
            title: "New Conversation",
            scope: "bot",
            botId: bot.id,
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const runId = RunId.make("run:host-1");
          const assistantHostMsgId = MessageId.make("msg:host-assistant-1");

          const eventQueue = yield* Queue.unbounded<Record<string, unknown>>();
          const watcherFinished = yield* Deferred.make<void>();
          const completionEventSeen = yield* Deferred.make<void>();
          const unsubCtx = cp.subscribe((evt) => {
            if (evt.type === "thread.context_updated") {
              Deferred.doneUnsafe(completionEventSeen, Effect.void);
            }
          });

          const completionResponseText = [
            "Here are the recommended quick commands and choices:",
            "经验教训：更新 uptime 脚本后需要重载监控配置。",
            "```botvis-project-action",
            JSON.stringify({ title: "Check uptime", suggestedProjectIds: ["alpha-app"] }),
            "```",
            "```botvis-quick-command",
            JSON.stringify({
              reason: "Useful scripts",
              items: [{ scope: "bot", name: "Host Check", command: "uptime", category: "ops" }],
            }),
            "```",
            "```botvis-choice",
            JSON.stringify({
              question: "Proceed with release?",
              selectionMode: "single",
              options: [
                { id: "yes", label: "Yes" },
                { id: "no", label: "No" },
              ],
            }),
            "```",
          ].join("\n\n");

          const fakeThreads = Layer.mock(ThreadManagementService)({
            listProjectThreads: () => Effect.succeed([]),
            streamDomainEvents: Stream.fromQueue(eventQueue) as never,
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: assistantHostMsgId,
                    role: "assistant",
                    runId,
                    text: completionResponseText,
                    streaming: false,
                  },
                ],
                runs: [{ id: runId, status: "completed" }],
                turnItems: [],
              } as never),
          });

          const watched = createWatchedHostThreadState();
          const watchFiber = yield* watchBotvisHostThreads(cp, watched).pipe(
            Effect.ensuring(Deferred.succeed(watcherFinished, undefined)),
            Effect.provide(fakeThreads),
            Effect.forkDetach,
          );

          const baseEvent = {
            eventId: "evt-1",
            sequence: 1,
            projectId: ProjectId.make("botvis-chat-project"),
            threadId,
            occurredAt: "2026-05-01T10:00:00.000Z",
          };

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            type: "message.updated",
            payload: {
              id: MessageId.make("msg:host-user-1"),
              threadId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "Audit uptime scripts and ask before releasing",
              attachments: [],
              streaming: false,
              createdBy: "user",
              creationSource: "web",
              createdAt: "2026-05-01T10:00:00.000Z",
              updatedAt: "2026-05-01T10:00:00.000Z",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 2,
            type: "run.created",
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              status: "running",
              createdAt: "2026-05-01T10:00:01.000Z",
              updatedAt: "2026-05-01T10:00:01.000Z",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 3,
            type: "message.updated",
            payload: {
              id: assistantHostMsgId,
              threadId,
              runId,
              nodeId: null,
              role: "assistant",
              text: "Here are the recommended quick commands and choices:\n\n```botvis-quick",
              attachments: [],
              streaming: true,
              createdBy: "agent",
              creationSource: "provider",
              createdAt: "2026-05-01T10:00:02.000Z",
              updatedAt: "2026-05-01T10:00:02.000Z",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 4,
            type: "run.updated",
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              status: "completed",
              createdAt: "2026-05-01T10:00:01.000Z",
              updatedAt: "2026-05-01T10:00:03.000Z",
            },
          });

          yield* Deferred.await(completionEventSeen);
          // A late assistant message update after completion (e.g. replayed or out-of-order)
          // must never revert the completed reply back to "streaming".
          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 5,
            type: "message.updated",
            payload: {
              id: assistantHostMsgId,
              threadId,
              runId,
              nodeId: null,
              role: "assistant",
              text: `${completionResponseText}\n`,
              attachments: [],
              streaming: false,
              createdAt: "2026-05-01T10:00:01.000Z",
              updatedAt: "2026-05-01T10:00:04.000Z",
            },
          });
          yield* Queue.shutdown(eventQueue);
          yield* Deferred.await(watcherFinished);
          void watchFiber;
          unsubCtx();

          expect(watched.mirroredRuns.size).toBe(0);
          expect(watched.latestRunByThread.size).toBe(0);
          const updatedConv = cp.store.inbox.listConversations().find((c) => c.id === conv.id);
          expect(updatedConv?.title).toBe("Audit uptime scripts and ask before releasing");

          const messages = cp.store.inbox.listConversationMessages(conv.id, 20);
          expect(messages.some((m) => m.senderType === "user")).toBe(true);
          const assistantMsg = messages.find((m) => m.senderType === "bot");
          expect(assistantMsg?.metadata?.status).toBe("completed");
          expect((assistantMsg?.metadata?.choiceCard as { question?: string })?.question).toBe(
            "Proceed with release?",
          );

          const enrichments = cp.store.inbox.listThreadTurnContexts(String(threadId));
          expect(enrichments).toHaveLength(1);
          expect(enrichments[0]?.messageId).toBe(String(assistantHostMsgId));
          expect(assistantMsg?.metadata).toMatchObject({
            hostMessageId: assistantHostMsgId,
            projectAction: { title: "Check uptime", status: "pending" },
          });
          expect(enrichments[0]?.projectAction).toBeUndefined();
          expect(enrichments[0]?.choiceCard?.question).toBe("Proceed with release?");
          expect(enrichments[0]?.quickCommandProposal?.items[0]?.name).toBe("Host Check");
          const autoSavedMemories = cp.store.governance.listBotMemories({
            botId: bot.id,
            status: "active",
          });
          expect(autoSavedMemories).toMatchObject([
            {
              status: "active",
              category: "lesson",
              recallMode: "on_demand",
              content: "更新 uptime 脚本后需要重载监控配置。",
            },
          ]);
          expect(enrichments[0]?.autoRecordedMemoryIds).toEqual([autoSavedMemories[0]!.id]);
          expect(cp.store.governance.listMemoryProposals({ botId: bot.id })).toHaveLength(0);
          expect(cp.store.quickCommands.listProposals({ threadId: String(threadId) })).toHaveLength(
            1,
          );
          expect(events.some((e) => e.type === "conversation.updated")).toBe(true);
          expect(events.some((e) => e.type === "conversation.message_updated")).toBe(true);
          expect(events.some((e) => e.type === "thread.context_updated")).toBe(true);
        } finally {
          unsubscribe();
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "watchBotvisHostThreads syncs manual retry runs in a dispatched Bot conversation back to the failed task without reopening already-done tasks",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-manual-retry-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-domains",
            name: "我的域名",
            enabled: true,
          });
          const conv = cp.store.inbox.createConversation({
            title: "我的域名",
            scope: "bot",
            botId: bot.id,
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const task = cp.store.inbox.createTask({
            title: "刷新 fanyueai.com EdgeOne 缓存",
            description: "Purge EdgeOne cache",
            scope: "bot",
            sourceConversationId: conv.id,
            assignedBotId: bot.id,
            source: "chat",
            status: "failed",
            metadata: {
              dispatchedByAi: true,
              targetBotId: bot.id,
              targetConversationId: conv.id,
              threadId: String(threadId),
              sourceThreadId: "project-thread-1",
              error: "timeout",
            },
          });

          const retryRunId = RunId.make("run:manual-retry-1");
          const followUpRunId = RunId.make("run:casual-followup-2");
          const eventQueue = yield* Queue.unbounded<Record<string, unknown>>();
          const watcherFinished = yield* Deferred.make<void>();
          const taskDoneSeen = yield* Deferred.make<void>();
          const followUpFailedSeen = yield* Deferred.make<void>();
          const statusTransitions: string[] = [];

          const unsub = cp.subscribe((evt) => {
            if (evt.type === "task.updated" && evt.aggregateId === task.id) {
              const status = (evt.payload as { task?: { status?: string } })?.task?.status;
              if (status) {
                statusTransitions.push(status);
                if (status === "done") {
                  Deferred.doneUnsafe(taskDoneSeen, Effect.void);
                }
              }
            }
            if (evt.type === "conversation.message_updated" && evt.aggregateId === conv.id) {
              const msg = cp.store.inbox
                .listConversationMessages(conv.id, 20)
                .find((m) => m.runId === String(followUpRunId));
              if (msg?.metadata?.status === "failed") {
                Deferred.doneUnsafe(followUpFailedSeen, Effect.void);
              }
            }
          });

          const fakeThreads = Layer.mock(ThreadManagementService)({
            listProjectThreads: () => Effect.succeed([]),
            streamDomainEvents: Stream.fromQueue(eventQueue) as never,
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:retry-ok"),
                    role: "assistant",
                    runId: retryRunId,
                    text: "EdgeOne cache purged successfully.",
                    streaming: false,
                  },
                ],
                runs: [{ id: retryRunId, status: "completed" }],
                turnItems: [],
              } as never),
          });

          const watchFiber = yield* watchBotvisHostThreads(cp).pipe(
            Effect.ensuring(Deferred.succeed(watcherFinished, undefined)),
            Effect.provide(fakeThreads),
            Effect.forkDetach,
          );

          const baseEvent = {
            eventId: "evt-retry",
            sequence: 1,
            projectId: ProjectId.make("botvis-chat-project"),
            threadId,
            occurredAt: "2026-05-01T10:10:00.000Z",
          };

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            type: "run.created",
            payload: {
              id: retryRunId,
              threadId,
              ordinal: 2,
              status: "running",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 2,
            type: "run.updated",
            payload: {
              id: retryRunId,
              threadId,
              ordinal: 2,
              status: "completed",
            },
          });

          yield* Deferred.await(taskDoneSeen);

          const updatedTask = cp.store.inbox.getTask(task.id);
          expect(statusTransitions).toContain("in_progress");
          expect(statusTransitions.at(-1)).toBe("done");
          expect(updatedTask?.status).toBe("done");
          expect(updatedTask?.metadata?.error).toBeNull();
          expect(updatedTask?.metadata?.resultSummary).toBe("EdgeOne cache purged successfully.");

          // A later unrelated run in the same Bot conversation that fails must NOT reopen the completed task.
          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 3,
            type: "run.created",
            payload: {
              id: followUpRunId,
              threadId,
              ordinal: 3,
              status: "running",
            },
          });
          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 4,
            type: "run.updated",
            payload: {
              id: followUpRunId,
              threadId,
              ordinal: 3,
              status: "failed",
            },
          });

          yield* Deferred.await(followUpFailedSeen);
          yield* Queue.shutdown(eventQueue);
          yield* Deferred.await(watcherFinished);
          void watchFiber;
          unsub();

          expect(cp.store.inbox.getTask(task.id)?.status).toBe("done");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "reconcileBotvisTaskStatus reconciles a failed dispatched task after a newer manual retry completes in its target conversation",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-manual-retry-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-domains-2",
            name: "我的域名",
            enabled: true,
          });
          const conv = cp.store.inbox.createConversation({
            title: "我的域名",
            scope: "bot",
            botId: bot.id,
          });
          const threadId = ThreadId.make(`botvis:conv:${conv.id}`);
          const failedRunId = RunId.make("run:initial-fail");
          const retryRunId = RunId.make("run:manual-retry-ok");

          const task = cp.store.inbox.createTask({
            title: "刷新 fanyueai.com EdgeOne 缓存",
            scope: "bot",
            sourceConversationId: conv.id,
            assignedBotId: bot.id,
            source: "chat",
            status: "failed",
            metadata: {
              targetConversationId: conv.id,
              threadId: String(threadId),
              runId: String(failedRunId),
              error: "timeout",
            },
          });

          // Initial failed reply linked to the task
          cp.store.inbox.addConversationMessage({
            conversationId: conv.id,
            senderType: "bot",
            senderId: bot.id,
            taskId: task.id,
            runId: String(failedRunId),
            kind: "text",
            content: "",
            metadata: { status: "failed", error: "timeout" },
          });

          // Later manual retry completed in the same host thread
          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:retry-ok-2"),
                    role: "assistant",
                    runId: retryRunId,
                    text: "Cache refresh succeeded on retry.",
                    streaming: false,
                  },
                ],
                runs: [
                  { id: failedRunId, status: "failed" },
                  { id: retryRunId, status: "completed" },
                ],
                turnItems: [],
              } as never),
          });

          const result = yield* reconcileBotvisTaskStatus(cp, task.id).pipe(
            Effect.provide(fakeThreads),
          );
          expect(result.reconciled).toBe(true);
          expect(result.task?.status).toBe("done");
          expect(result.task?.metadata?.error).toBeNull();
          expect(result.task?.metadata?.resultSummary).toBe("Cache refresh succeeded on retry.");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "reconcileBotvisTaskStatus promotes a failed scheduled occurrence to completed after a follow-up chat turn finishes",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-sched-followup-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-social-warmup",
            name: "社媒账号注册",
            enabled: true,
          });
          const schedule = cp.store.schedules.createSchedule({
            name: "每日全平台预热",
            promptTemplate: "执行预热脚本",
            cron: "41 16 * * *",
            botId: bot.id,
            targetScope: "global",
          });
          const triggered = cp.store.schedules.triggerSchedule(schedule.id, { manual: true });
          const rootTask = triggered.rootTask!;
          const occId = triggered.occurrence.id;
          const childConvId = `conv_sched_${rootTask.id}`;
          const threadId = ThreadId.make(`botvis:conv:${childConvId}`);
          const failedRunId = RunId.make("run:sched-initial-fail");
          const followUpRunId = RunId.make("run:sched-followup-ok");

          cp.store.inbox.createConversation({
            id: childConvId,
            title: "每日全平台预热",
            scope: "bot",
            botId: bot.id,
          });
          cp.store.inbox.upsertTaskRow({
            ...rootTask,
            status: "failed",
            metadata: {
              ...rootTask.metadata,
              targetConversationId: childConvId,
              threadId: String(threadId),
              runId: String(failedRunId),
              error: "failed",
            },
          });
          cp.store.schedules.updateOccurrenceStatus(occId, "failed", "failed");

          // Follow-up conversation turn starts -> occurrence transitions from failed to running
          const syncState = beginConversationTaskSync(cp, childConvId);
          expect(syncState.taskId).toBe(rootTask.id);
          const runningOcc = cp.store.schedules.getScheduleOccurrence(occId);
          expect(runningOcc?.status).toBe("running");
          expect(runningOcc?.error).toBeNull();

          // Simulate that the occurrence fell back to failed before reconcile checks host runs
          cp.store.inbox.upsertTaskRow({
            ...cp.store.inbox.getTask(rootTask.id)!,
            status: "failed",
            metadata: {
              targetConversationId: childConvId,
              threadId: String(threadId),
              runId: String(failedRunId),
              error: "failed",
            },
          });
          cp.store.schedules.updateOccurrenceStatus(occId, "failed", "failed");

          const fakeThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:sched-followup-ok"),
                    role: "assistant",
                    runId: followUpRunId,
                    text: "已替换完成，实测验证通过。",
                    streaming: false,
                  },
                ],
                runs: [
                  { id: failedRunId, status: "failed" },
                  { id: followUpRunId, status: "completed" },
                ],
                turnItems: [],
              } as never),
          });

          const reconciled = yield* reconcileBotvisTaskStatus(cp, rootTask.id).pipe(
            Effect.provide(fakeThreads),
          );
          expect(reconciled.reconciled).toBe(true);
          expect(reconciled.task?.status).toBe("done");
          expect(reconciled.task?.metadata?.error).toBeNull();

          const completedOcc = cp.store.schedules.getScheduleOccurrence(occId);
          expect(completedOcc?.status).toBe("completed");
          expect(completedOcc?.error).toBeNull();
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "reconcileBotvisTaskStatus heals a scheduled task falsely marked interrupted_by_restart when the same host run is still running or completed",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "botvis-reconcile-same-run-"),
        );
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({
            id: "bot-video-maker",
            name: "视频制作",
            enabled: true,
          });
          const schedule = cp.store.schedules.createSchedule({
            name: "历史视频重做",
            promptTemplate: "制作演示视频",
            cron: "0 15 * * *",
            botId: bot.id,
            targetScope: "global",
          });
          const triggered = cp.store.schedules.triggerSchedule(schedule.id, { manual: true });
          const rootTask = triggered.rootTask!;
          const occId = triggered.occurrence.id;
          const childConvId = `conv_sched_${rootTask.id}`;
          const threadId = ThreadId.make(`botvis:conv:${childConvId}`);
          const activeRunId = RunId.make("run:sched-ordinal-1");

          cp.store.inbox.createConversation({
            id: childConvId,
            title: "历史视频重做",
            scope: "bot",
            botId: bot.id,
          });
          const dispatched = cp.sendConversationMessage(childConvId, {
            content: "开始制作",
            targetBotId: bot.id,
            deferBotChatReply: true,
          });
          cp.store.inbox.updateConversationMessage(dispatched.reply.id, {
            runId: String(activeRunId),
            metadata: {
              status: "failed",
              error: "interrupted_by_restart",
              threadId: String(threadId),
              runId: String(activeRunId),
            },
          });
          cp.store.inbox.upsertTaskRow({
            ...rootTask,
            status: "failed",
            metadata: {
              ...rootTask.metadata,
              targetConversationId: childConvId,
              threadId: String(threadId),
              runId: String(activeRunId),
              error: "interrupted_by_restart",
            },
          });
          cp.store.schedules.updateOccurrenceStatus(occId, "failed", "interrupted_by_restart");

          // 1. Same host run is still running -> task, occurrence, and reply heal back to active.
          const runningThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: () =>
              Effect.succeed({
                messages: [],
                runs: [{ id: activeRunId, status: "running" }],
                turnItems: [],
              } as never),
          });
          const healedRunning = yield* reconcileBotvisTaskStatus(cp, rootTask.id).pipe(
            Effect.provide(runningThreads),
          );
          expect(healedRunning.reconciled).toBe(true);
          expect(healedRunning.task?.status).toBe("in_progress");
          expect(healedRunning.task?.metadata?.error).toBeNull();
          expect(cp.store.schedules.getScheduleOccurrence(occId)?.status).toBe("running");
          expect(cp.store.schedules.getScheduleOccurrence(occId)?.error).toBeNull();
          const healedReply = cp.store.inbox.getConversationMessage(dispatched.reply.id);
          expect(healedReply?.metadata?.status).toBe("streaming");
          expect(healedReply?.metadata?.error).toBeNull();

          // 2. If falsely marked interrupted_by_restart again after the same run completed -> heals to done.
          cp.store.inbox.updateConversationMessage(dispatched.reply.id, {
            runId: String(activeRunId),
            metadata: {
              status: "failed",
              error: "interrupted_by_restart",
              threadId: String(threadId),
              runId: String(activeRunId),
            },
          });
          cp.store.inbox.upsertTaskRow({
            ...cp.store.inbox.getTask(rootTask.id)!,
            status: "failed",
            metadata: {
              ...cp.store.inbox.getTask(rootTask.id)!.metadata,
              error: "interrupted_by_restart",
            },
          });
          cp.store.schedules.updateOccurrenceStatus(occId, "failed", "interrupted_by_restart");

          const completedThreads = Layer.mock(ThreadManagementService)({
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:sched-final"),
                    role: "assistant",
                    runId: activeRunId,
                    text: "成片已渲染并通过校验。",
                    streaming: false,
                  },
                ],
                runs: [{ id: activeRunId, status: "completed" }],
                turnItems: [],
              } as never),
          });
          const healedDone = yield* reconcileBotvisTaskStatus(cp, rootTask.id).pipe(
            Effect.provide(completedThreads),
          );
          expect(healedDone.reconciled).toBe(true);
          expect(healedDone.task?.status).toBe("done");
          expect(healedDone.task?.metadata?.error).toBeNull();
          expect(cp.store.schedules.getScheduleOccurrence(occId)?.status).toBe("completed");
          const completedReply = cp.store.inbox.getConversationMessage(dispatched.reply.id);
          expect(completedReply?.metadata?.status).toBe("completed");
          expect(completedReply?.metadata?.error).toBeNull();
          expect(completedReply?.content).toBe("成片已渲染并通过校验。");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "watchBotvisHostThreads syncs botvis:task:* run lifecycle including follow-up turns and cancellation",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-task-watch-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.saveBot({ id: "task-owner", name: "Owner", enabled: true });
          const parentTask = cp.store.inbox.createTask({
            title: "Parent portfolio task",
            scope: "portfolio",
            source: "chat",
            status: "queued",
          });
          const task = cp.store.inbox.createTask({
            title: "Dispatched project task",
            assignedBotId: bot.id,
            scope: "project",
            parentTaskId: parentTask.id,
            source: "chat",
            status: "queued",
          });
          const threadId = ThreadId.make(`botvis:task:${task.id}`);
          const run1Id = RunId.make("run:task-watch-1");
          const run2Id = RunId.make("run:task-watch-2");

          const eventQueue = yield* Queue.unbounded<Record<string, unknown>>();
          const watcherFinished = yield* Deferred.make<void>();
          const statusEvents: string[] = [];
          const run1DoneSeen = yield* Deferred.make<void>();
          const run2CancelledSeen = yield* Deferred.make<void>();

          const unsubTask = cp.subscribe((evt) => {
            if (evt.type !== "task.updated") return;
            const updated = (evt.payload as { task?: { status?: string } })?.task;
            if (evt.aggregateId === task.id && updated?.status) {
              statusEvents.push(updated.status);
              if (updated.status === "cancelled") {
                Deferred.doneUnsafe(run2CancelledSeen, Effect.void);
              }
            }
            if (evt.aggregateId === parentTask.id && updated?.status === "done") {
              Deferred.doneUnsafe(run1DoneSeen, Effect.void);
            }
          });

          const fakeThreads = Layer.mock(ThreadManagementService)({
            listProjectThreads: () => Effect.succeed([]),
            streamDomainEvents: Stream.fromQueue(eventQueue) as never,
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:task-watch-a1"),
                    role: "assistant",
                    runId: run1Id,
                    text: "Verified fact: Local caches expire after one hour.",
                    streaming: false,
                  },
                ],
                runs: [],
                turnItems: [],
              } as never),
          });

          yield* watchBotvisHostThreads(cp).pipe(
            Effect.ensuring(Deferred.succeed(watcherFinished, undefined)),
            Effect.provide(fakeThreads),
            Effect.forkDetach,
          );

          const baseEvent = {
            sequence: 1,
            eventId: "evt-task-1",
            aggregateKind: "thread" as const,
            aggregateId: threadId,
            threadId,
            projectId: ProjectId.make("proj-real"),
            occurredAt: "2026-05-01T10:00:00.000Z",
            commandId: null,
            actor: { kind: "user" as const, id: "local" },
          };

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            type: "run.created",
            payload: {
              id: run1Id,
              threadId,
              ordinal: 1,
              status: "running",
              createdAt: "2026-05-01T10:00:00.000Z",
              updatedAt: "2026-05-01T10:00:00.000Z",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 2,
            eventId: "evt-task-2",
            type: "run.updated",
            payload: {
              id: run1Id,
              threadId,
              ordinal: 1,
              status: "completed",
              createdAt: "2026-05-01T10:00:00.000Z",
              updatedAt: "2026-05-01T10:00:05.000Z",
            },
          });

          yield* Deferred.await(run1DoneSeen);
          const afterRun1 = cp.store.inbox.getTask(task.id);
          expect(afterRun1?.status).toBe("done");
          expect(afterRun1?.metadata?.resultSummary).toBe(
            "Verified fact: Local caches expire after one hour.",
          );
          expect(cp.store.inbox.getTask(parentTask.id)?.status).toBe("done");
          expect(
            cp.store.governance.listBotMemories({ botId: bot.id, status: "active" }),
          ).toMatchObject([
            {
              status: "active",
              category: "fact",
              recallMode: "on_demand",
              taskId: task.id,
              content: "Local caches expire after one hour.",
            },
          ]);
          expect(cp.store.governance.listMemoryProposals({ botId: bot.id })).toHaveLength(0);

          // Follow-up turn in Project View reopens the task and syncs cancellation
          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 3,
            eventId: "evt-task-3",
            type: "run.created",
            payload: {
              id: run2Id,
              threadId,
              ordinal: 2,
              status: "running",
              createdAt: "2026-05-01T10:01:00.000Z",
              updatedAt: "2026-05-01T10:01:00.000Z",
            },
          });

          yield* Queue.offer(eventQueue, {
            ...baseEvent,
            sequence: 4,
            eventId: "evt-task-4",
            type: "run.updated",
            payload: {
              id: run2Id,
              threadId,
              ordinal: 2,
              status: "cancelled",
              createdAt: "2026-05-01T10:01:00.000Z",
              updatedAt: "2026-05-01T10:01:02.000Z",
            },
          });

          yield* Deferred.await(run2CancelledSeen);
          unsubTask();
          yield* Queue.shutdown(eventQueue);
          yield* Deferred.await(watcherFinished);

          const afterRun2 = cp.store.inbox.getTask(task.id);
          expect(afterRun2?.status).toBe("cancelled");
          expect(afterRun2?.metadata?.runId).toBe(String(run2Id));
          expect(statusEvents).toContain("in_progress");
          expect(statusEvents).toContain("done");
          expect(statusEvents).toContain("cancelled");
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "scopes syncBotReadWatermarkToHostThreads to a single conversation when conversationId is provided",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-read-sync-"));
        let clockMs = Date.parse("2026-12-16T09:58:00.000Z");
        const cp = new BotvisControlPlane({ dataDir: tmpDir, now: () => new Date(clockMs) });
        try {
          const bot = cp.createBot({ name: "Read Scope Bot" });
          const convA = cp.store.inbox.createConversation({
            botId: bot.id,
            title: "Conv A",
            scope: "bot",
          });
          clockMs += 60_000;
          const convB = cp.store.inbox.createConversation({
            botId: bot.id,
            title: "Conv B",
            scope: "bot",
          });

          const dispatched: Array<{ type: string; threadId: string }> = [];
          const threadsLayer = Layer.succeed(ThreadManagementService, {
            dispatch: (cmd: { type: string; threadId: ThreadId }) =>
              Effect.sync(() => {
                dispatched.push({ type: cmd.type, threadId: String(cmd.threadId) });
              }),
          } as unknown as (typeof ThreadManagementService)["Service"]);

          // Single conversation scope only visits Conv A, preserving Conv B's unread state.
          expect(shouldAdvanceBotReadWatermarkForConversation(cp, bot.id, "conv_sched_run_1")).toBe(
            false,
          );
          clockMs += 60_000;
          cp.store.inbox.addConversationMessage({
            conversationId: convB.id,
            senderType: "bot",
            senderId: bot.id,
            content: "Latest reply in Conv B",
          });
          expect(shouldAdvanceBotReadWatermarkForConversation(cp, bot.id, convA.id)).toBe(false);
          expect(shouldAdvanceBotReadWatermarkForConversation(cp, bot.id, convB.id)).toBe(true);
          yield* syncBotReadWatermarkToHostThreads(cp, bot.id, {
            readAt: "2026-12-16T10:00:00.000Z",
            conversationId: convA.id,
          }).pipe(Effect.provide(threadsLayer));
          expect(dispatched).toEqual([
            { type: "thread.visit", threadId: `botvis:conv:${convA.id}` },
          ]);

          // Repeating an equal or older visit is deduplicated without re-dispatching thread.visit.
          dispatched.length = 0;
          yield* syncBotReadWatermarkToHostThreads(cp, bot.id, {
            readAt: "2026-12-16T10:00:00.000Z",
            conversationId: convA.id,
          }).pipe(Effect.provide(threadsLayer));
          expect(dispatched).toEqual([]);

          // syncThreads: false skips host thread dispatches entirely.
          dispatched.length = 0;
          yield* syncBotReadWatermarkToHostThreads(cp, bot.id, {
            readAt: "2026-12-16T10:01:00.000Z",
            syncThreads: false,
          }).pipe(Effect.provide(threadsLayer));
          expect(dispatched).toEqual([]);

          // Omitting conversationId (explicit Bot-level "Mark as read") visits all conversations.
          dispatched.length = 0;
          yield* syncBotReadWatermarkToHostThreads(cp, bot.id, {
            readAt: "2026-12-16T10:02:00.000Z",
          }).pipe(Effect.provide(threadsLayer));
          const allBotThreadIds = cp.store.inbox
            .listConversations()
            .filter((conv) => conv.botId === bot.id)
            .map((conv) => `botvis:conv:${conv.id}`)
            .toSorted();
          expect(allBotThreadIds).toContain(`botvis:conv:${convA.id}`);
          expect(allBotThreadIds).toContain(`botvis:conv:${convB.id}`);
          expect(dispatched.map((entry) => entry.threadId).toSorted()).toEqual(allBotThreadIds);
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );

  it("detects empty and sentinel replies for silent schedules", () => {
    expect(isSilentScheduleReply("")).toBe(true);
    expect(isSilentScheduleReply("   \n\t ")).toBe(true);
    expect(isSilentScheduleReply("[SILENT]")).toBe(true);
    expect(isSilentScheduleReply("\n\n[SILENT]\n")).toBe(true);
    expect(isSilentScheduleReply("`[SILENT]`")).toBe(true);
    expect(isSilentScheduleReply("**[SILENT]**")).toBe(true);
    expect(isSilentScheduleReply("NO_REPORT.")).toBe(true);
    expect(isSilentScheduleReply("[no_reply]")).toBe(true);
    expect(isSilentScheduleReply("Disk usage at 94% on srv-3")).toBe(false);
    expect(isSilentScheduleReply("Alert: [SILENT]")).toBe(false);
  });

  it.effect(
    "keeps on_report schedules silent when reply is [SILENT] and surfaces them when an issue is reported",
    () =>
      Effect.gen(function* () {
        const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-silent-sched-"));
        const cp = new BotvisControlPlane({ dataDir: tmp });
        try {
          const bot = cp.createBot({ name: "Server Monitor", role: "domain" });
          const mainConv = cp.store.inbox.createConversation({
            title: bot.name,
            botId: bot.id,
            scope: "bot",
          });
          const schedule = cp.store.schedules.createSchedule({
            name: "7-Server Check",
            botId: bot.id,
            cron: "5 * * * *",
            promptTemplate: "Check 7 servers and report only anomalies.",
            reportConversationId: mainConv.id,
            notifyPolicy: "on_report",
          });

          const systemSelection: ModelSelection = {
            instanceId: ProviderInstanceId.make("antigravity-custom"),
            model: "gemini-4-neon",
          };
          const settings = Layer.mock(ServerSettingsService)({
            getSettings: Effect.succeed({
              defaultModelSelection: systemSelection,
              defaultRuntimeMode: "full-access",
            } as never),
          });
          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("antigravity-custom", "antigravity", [
                { slug: "gemini-4-neon", name: "Gemini" },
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

          const runCase = (
            scheduledAt: string,
            runIdStr: string,
            assistantTexts: string | ReadonlyArray<string>,
          ) =>
            Effect.gen(function* () {
              const messagesText = Array.isArray(assistantTexts)
                ? assistantTexts
                : [assistantTexts];
              const triggered = cp.store.schedules.triggerSchedule(schedule.id, { scheduledAt });
              const rootTask = triggered.rootTask!;
              expect(triggered.occurrence.silent).toBe(true);
              const runId = RunId.make(runIdStr);
              const expectedThreadId = ThreadId.make(
                `botvis:conv:${buildScheduleChildConversationId(rootTask.id)}`,
              );
              const sentTexts: string[] = [];
              const taskDone = yield* Deferred.make<void>();
              const unsub = cp.subscribe((ev) => {
                if (ev.type !== "task.updated") return;
                const task = (ev.payload as { task?: { id?: string; status?: string } })?.task;
                if (
                  task?.id === rootTask.id &&
                  (task.status === "done" || task.status === "failed")
                ) {
                  Deferred.doneUnsafe(taskDone, Effect.void);
                }
              });
              const fakeThreads = Layer.mock(ThreadManagementService)({
                getThreadShell: () => Effect.succeed(null),
                hasReceipt: () => Effect.succeed(false),
                dispatch: () => Effect.succeed({ sequence: 1 } as never),
                sendToThread: (input) => {
                  sentTexts.push(input.text);
                  return Effect.succeed({ run: { id: runId, status: "running" } } as never);
                },
                streamDomainEvents: Stream.empty,
                waitForThread: () =>
                  Effect.succeed({
                    threadId: expectedThreadId,
                    run: { id: runId, status: "completed" } as never,
                    timedOut: false,
                  }),
                getThreadRecords: () =>
                  Effect.succeed({
                    messages: messagesText.map((text, idx) => ({
                      id: MessageId.make(`msg:${runIdStr}:${idx}`),
                      role: "assistant",
                      runId,
                      text,
                      streaming: false,
                    })),
                    runs: [{ id: runId, status: "completed" }],
                    turnItems: [],
                  } as never),
              });
              const runtime = Layer.mergeAll(settings, fakeProviders, fakeProjects, fakeThreads);
              const launched = yield* launchBotvisScheduleOccurrence({
                cp,
                schedule,
                occurrence: triggered.occurrence,
                rootTask,
                childTasks: triggered.childTasks,
              }).pipe(Effect.provide(runtime));
              expect(launched).toBe(true);
              yield* Deferred.await(taskDone);
              unsub();
              return { occurrenceId: triggered.occurrence.id, sentTexts };
            });

          // 1. Normal check replying [SILENT] stays silent and posts zero cards to main conversation.
          const silentRun = yield* runCase("2026-12-17T08:05:00.000Z", "run:silent-ok", "[SILENT]");
          expect(silentRun.sentTexts[0]).toContain("[Botvis Silent Schedule Protocol]");
          expect(cp.store.schedules.getScheduleOccurrence(silentRun.occurrenceId)?.silent).toBe(
            true,
          );
          expect(cp.store.inbox.listConversationMessages(mainConv.id)).toHaveLength(0);

          // 1b. Intermediate narration before final [SILENT] still stays silent.
          const multiStepSilentRun = yield* runCase(
            "2026-12-17T09:05:00.000Z",
            "run:silent-multistep",
            ["Testing is running in the background; waiting for completion.", "\n\n[SILENT]"],
          );
          expect(
            cp.store.schedules.getScheduleOccurrence(multiStepSilentRun.occurrenceId)?.silent,
          ).toBe(true);
          expect(cp.store.inbox.listConversationMessages(mainConv.id)).toHaveLength(0);

          // 2. Anomaly report un-silences the occurrence and posts an outcome reminder card using the final message.
          const alertRun = yield* runCase("2026-12-17T10:05:00.000Z", "run:silent-alert", [
            "Checking servers in the background; waiting for completion.",
            "Alert: srv-04 disk usage reached 94%.",
          ]);
          expect(cp.store.schedules.getScheduleOccurrence(alertRun.occurrenceId)?.silent).toBe(
            false,
          );
          const mainMessages = cp.store.inbox.listConversationMessages(mainConv.id);
          expect(mainMessages).toHaveLength(1);
          expect(mainMessages[0]?.content).toContain("srv-04 disk usage reached 94%");
          expect(mainMessages[0]?.content).not.toContain("Checking servers in the background");
        } finally {
          cp.close();
          NodeFS.rmSync(tmp, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "launchBotvisScheduleOccurrence automatically retries once with secondary fallback model on failure but skips retry when cancelled",
    () =>
      Effect.gen(function* () {
        const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-sched-fallback-"));
        const cp = new BotvisControlPlane({ dataDir: tmpDir });
        try {
          const bot = cp.store.getBot("bot-default")!;
          const mainConv = cp.store.inbox.createConversation({
            title: bot.name,
            botId: bot.id,
            scope: "bot",
          });
          const schedule = cp.store.schedules.createSchedule({
            name: "Nightly Health Check",
            botId: bot.id,
            cron: "0 2 * * *",
            promptTemplate: "Check all production hosts.",
            reportConversationId: mainConv.id,
          });

          const primarySelection: ModelSelection = {
            instanceId: ProviderInstanceId.make("codex-primary"),
            model: "gpt-6.2-sol",
          };
          const fallbackSelection: ModelSelection = {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
            options: [{ id: "effort", value: "high" }],
          };
          const settings = ServerSettingsService.layerTest({
            defaultModelSelection: primarySelection,
            defaultModelAccountMode: "auto",
            fallbackModelSelection: fallbackSelection,
            fallbackModelAccountMode: "auto",
          });
          const fakeProviders = Layer.mock(ProviderRegistry)({
            getProviders: Effect.succeed([
              makeFakeProvider("codex-primary", "codex", [
                { slug: "gpt-6.2-sol", name: "6.2 Sol" },
              ]),
              makeFakeProvider("claudeAgent", "claudeAgent", [
                { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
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

          // Case 1: Primary fails -> automatically retries once on fallback and succeeds.
          const trigFail = cp.store.schedules.triggerSchedule(schedule.id, {
            scheduledAt: "2026-12-19T02:00:00.000Z",
          });
          const taskFail = trigFail.rootTask!;
          const sentSelections: ModelSelection[] = [];
          let attemptCount = 0;
          const done1 = yield* Deferred.make<void>();
          const unsub1 = cp.subscribe((ev) => {
            if (ev.type !== "task.updated") return;
            const t = (ev.payload as { task?: { id?: string; status?: string } })?.task;
            if (t?.id === taskFail.id && (t.status === "done" || t.status === "failed")) {
              Deferred.doneUnsafe(done1, Effect.void);
            }
          });
          const fakeThreads1 = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: (input) => {
              attemptCount += 1;
              if (input.modelSelection) sentSelections.push(input.modelSelection);
              return Effect.succeed({
                run: { id: RunId.make(`run:fb-${attemptCount}`), status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) => {
              const isFirst = String(input.runId) === "run:fb-1";
              return Effect.succeed({
                threadId: input.threadId,
                run: { id: input.runId, status: isFirst ? "failed" : "completed" } as never,
                timedOut: false,
              });
            },
            getThreadRecords: () =>
              Effect.succeed({
                messages: [
                  {
                    id: MessageId.make("msg:fb-2"),
                    role: "assistant",
                    runId: RunId.make("run:fb-2"),
                    text: "Fallback check succeeded: all hosts healthy.",
                    streaming: false,
                  },
                ],
                runs: [
                  { id: RunId.make("run:fb-1"), status: "failed" },
                  { id: RunId.make("run:fb-2"), status: "completed" },
                ],
                turnItems: [],
              } as never),
          });
          const launched1 = yield* launchBotvisScheduleOccurrence({
            cp,
            schedule,
            occurrence: trigFail.occurrence,
            rootTask: taskFail,
            childTasks: trigFail.childTasks,
          }).pipe(
            Effect.provide(Layer.mergeAll(settings, fakeProviders, fakeProjects, fakeThreads1)),
          );
          expect(launched1).toBe(true);
          yield* Deferred.await(done1);
          unsub1();

          expect(sentSelections).toEqual([primarySelection, fallbackSelection]);
          const finished1 = cp.store.inbox.getTask(taskFail.id);
          expect(finished1?.status).toBe("done");
          expect(finished1?.metadata?.fallbackUsed).toBe(true);
          expect(finished1?.metadata?.fallbackSucceeded).toBe(true);
          expect(finished1?.metadata?.fallbackToModel).toBe("claude-opus-4-6");

          // Case 2: Cancelled primary run does NOT trigger fallback retry.
          const trigCancel = cp.store.schedules.triggerSchedule(schedule.id, {
            scheduledAt: "2026-12-19T03:00:00.000Z",
          });
          const taskCancel = trigCancel.rootTask!;
          const cancelSelections: ModelSelection[] = [];
          const done2 = yield* Deferred.make<void>();
          const unsub2 = cp.subscribe((ev) => {
            if (ev.type !== "task.updated") return;
            const t = (ev.payload as { task?: { id?: string; status?: string } })?.task;
            if (t?.id === taskCancel.id && (t.status === "done" || t.status === "failed")) {
              Deferred.doneUnsafe(done2, Effect.void);
            }
          });
          const fakeThreads2 = Layer.mock(ThreadManagementService)({
            hasReceipt: () => Effect.succeed(false),
            dispatch: () => Effect.succeed({ sequence: 1 } as never),
            sendToThread: (input) => {
              if (input.modelSelection) cancelSelections.push(input.modelSelection);
              return Effect.succeed({
                run: { id: RunId.make("run:cancel-1"), status: "running" },
              } as never);
            },
            streamDomainEvents: Stream.empty,
            waitForThread: (input) =>
              Effect.succeed({
                threadId: input.threadId,
                run: { id: input.runId, status: "cancelled" } as never,
                timedOut: false,
              }),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [],
                runs: [{ id: RunId.make("run:cancel-1"), status: "cancelled" }],
                turnItems: [],
              } as never),
          });
          const launched2 = yield* launchBotvisScheduleOccurrence({
            cp,
            schedule,
            occurrence: trigCancel.occurrence,
            rootTask: taskCancel,
            childTasks: trigCancel.childTasks,
          }).pipe(
            Effect.provide(Layer.mergeAll(settings, fakeProviders, fakeProjects, fakeThreads2)),
          );
          expect(launched2).toBe(true);
          yield* Deferred.await(done2);
          unsub2();

          expect(cancelSelections).toEqual([primarySelection]);
          expect(cp.store.inbox.getTask(taskCancel.id)?.metadata?.fallbackUsed).toBeUndefined();
        } finally {
          cp.close();
          NodeFS.rmSync(tmpDir, { recursive: true, force: true });
        }
      }),
  );
});
