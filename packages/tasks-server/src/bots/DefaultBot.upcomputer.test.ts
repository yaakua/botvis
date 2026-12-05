import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  DEFAULT_BOT_ID,
  DEFAULT_BOT_NAME,
  DEFAULT_BOT_THREAD_ID,
  TaskAgentId,
} from "@t3tools/tasks-contracts/v1";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  ProjectStoreV2,
  ProviderRegistry,
  runExperimentalFeatureMigrations,
  ServerSettingsService,
  ThreadManagementService,
} from "../../../../apps/server/src/extensionApi.ts";
import { TaskAgentService } from "../agents/TaskAgentService.ts";
import { InboxProject } from "../inbox/InboxProject.ts";
import { TASK_MIGRATION_CONTRIBUTION } from "../persistence/migrations/index.ts";
import { TaskRepositoryLive } from "../persistence/TaskRepositoryLive.ts";
import { BotService, DEFAULT_BOT_INSTRUCTIONS, layer as BotServiceLayer } from "./BotService.ts";

const checkedAt = IsoDateTime.make("2026-12-04T00:00:00.000Z");
const inboxId = ProjectId.make("project-inbox");
const fallbackProjectId = ProjectId.make("project-active");

interface DispatchedCommand {
  readonly type: string;
  readonly commandId?: string;
  readonly threadId?: ThreadId;
  readonly projectId?: ProjectId;
  readonly title?: string;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: string;
  readonly interactionMode?: string;
}

const makeProvider = (input: {
  readonly instanceId: string;
  readonly driver?: string;
  readonly ready?: boolean;
  readonly statusPending?: boolean;
  readonly models: ReadonlyArray<{ readonly slug: string; readonly isDefault?: boolean }>;
}): ServerProvider => {
  const ready = input.ready ?? true;
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver ?? input.instanceId),
    enabled: true,
    installed: ready,
    version: ready ? "1.0.0" : null,
    status: ready ? "ready" : "warning",
    ...(input.statusPending ? { statusPending: true } : {}),
    auth: { status: ready ? "authenticated" : "unauthenticated" },
    checkedAt,
    models: input.models.map((model) => ({
      slug: model.slug,
      name: model.slug,
      isCustom: false,
      ...(model.isDefault ? { isDefault: true } : {}),
      capabilities: null,
    })),
    slashCommands: [],
    skills: [],
  };
};

interface HarnessOptions {
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly defaultModelSelection?: ModelSelection | null;
  readonly includeInbox?: boolean;
  readonly inboxFails?: boolean;
  readonly threadBusy?: boolean;
  readonly shells?: ReadonlyArray<{ readonly id: ProjectId; readonly archivedAt: string | null }>;
}

const makeHarness = (options: HarnessOptions = {}) =>
  Effect.gen(function* () {
    const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>(options.providers ?? []);
    const settingsRef = yield* Ref.make<ServerSettings>({
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: options.defaultModelSelection ?? null,
    });
    const busyRef = yield* Ref.make(options.threadBusy ?? false);
    const receipts = new Set<string>();
    const dispatched: Array<DispatchedCommand> = [];
    const threadModels = new Map<string, ModelSelection>();
    const threadProjects = new Map<string, ProjectId>();
    const threadTitles = new Map<string, string>();

    const threads = Layer.mock(ThreadManagementService)({
      streamDomainEvents: Stream.empty,
      hasReceipt: (commandId) => Effect.succeed(receipts.has(commandId)),
      dispatch: (command) =>
        Effect.sync(() => {
          const entry = command as unknown as DispatchedCommand;
          dispatched.push(entry);
          if (entry.commandId) receipts.add(entry.commandId);
          if (entry.type === "thread.create" && entry.threadId) {
            if (entry.modelSelection) threadModels.set(entry.threadId, entry.modelSelection);
            if (entry.projectId) threadProjects.set(entry.threadId, entry.projectId);
            if (entry.title) threadTitles.set(entry.threadId, entry.title);
          }
          if (entry.type === "thread.model-selection.set" && entry.threadId && entry.modelSelection)
            threadModels.set(entry.threadId, entry.modelSelection);
          if (entry.type === "thread.metadata.update" && entry.threadId && entry.title)
            threadTitles.set(entry.threadId, entry.title);
          return {} as never;
        }),
      getThreadRecords: (threadId: ThreadId) =>
        Effect.map(
          Ref.get(busyRef),
          (busy) =>
            ({
              thread: {
                id: threadId,
                title: threadTitles.get(threadId) ?? DEFAULT_BOT_NAME,
                projectId: threadProjects.get(threadId) ?? inboxId,
                modelSelection: threadModels.get(threadId) ?? {
                  instanceId: ProviderInstanceId.make("claudeAgent"),
                  model: "claude-sonnet-4-6",
                },
                runtimeMode: "full-access",
                interactionMode: "default",
                deletedAt: null,
              },
              runs: busy ? [{ status: "running" }] : [],
              runtimeRequests: [],
            }) as never,
        ),
    });

    const shells = options.shells ?? [
      { id: inboxId, archivedAt: null },
      { id: fallbackProjectId, archivedAt: null },
    ];
    const projects = Layer.mock(ProjectStoreV2)({
      getShell: (projectId) =>
        Effect.succeed(
          shells.some((shell) => shell.id === projectId)
            ? Option.some({ id: projectId } as never)
            : Option.none(),
        ),
      listShells: () => Effect.succeed(shells as never),
    });

    const database = Layer.effectDiscard(
      runExperimentalFeatureMigrations([TASK_MIGRATION_CONTRIBUTION]),
    ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

    const optionalLayers = Layer.mergeAll(
      Layer.mock(ProviderRegistry)({ getProviders: Ref.get(providersRef) }),
      Layer.mock(ServerSettingsService)({ getSettings: Ref.get(settingsRef) }),
      ...(options.includeInbox === false
        ? []
        : [
            Layer.succeed(InboxProject, {
              ensure: options.inboxFails
                ? Effect.fail({ message: "Inbox unavailable" } as never)
                : Effect.succeed(inboxId),
            }),
          ]),
    );

    const services = BotServiceLayer.pipe(
      Layer.provideMerge(TaskRepositoryLive),
      Layer.provideMerge(database),
      Layer.provide(threads),
      Layer.provide(projects),
      Layer.provide(
        Layer.mock(TaskAgentService)({
          scheduleTaskChanged: () => Effect.void,
          scheduleAgentChanged: () => Effect.void,
        }),
      ),
      Layer.provide(optionalLayers),
      Layer.provide(
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size)),
        ),
      ),
    );

    return { providersRef, settingsRef, busyRef, dispatched, threadModels, services };
  });

it.effect(
  "ensureDefault provisions Botvis with Inbox project and permanent thread idempotently",
  () =>
    Effect.gen(function* () {
      const codex = makeProvider({
        instanceId: "codex",
        models: [{ slug: "gpt-5.3-mini" }, { slug: "gpt-5.4", isDefault: true }],
      });
      const { dispatched, services } = yield* makeHarness({ providers: [codex] });
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const [first, second] = yield* Effect.all([bots.ensureDefault, bots.ensureDefault], {
          concurrency: 2,
        });
        assert.equal(first.agent.id, DEFAULT_BOT_ID);
        assert.equal(first.agent.name, DEFAULT_BOT_NAME);
        assert.isTrue(first.isDefault);
        assert.equal(first.projectId, inboxId);
        assert.deepStrictEqual(first.allowedProjectIds, [inboxId]);
        assert.equal(first.threadId, DEFAULT_BOT_THREAD_ID);
        assert.equal(first.memoryMode, "upcomputer");
        assert.equal(first.agent.config.runtimeMode, "full-access");
        assert.equal(first.agent.config.interactionMode, "default");
        assert.equal(first.agent.config.instructions, DEFAULT_BOT_INSTRUCTIONS);
        assert.deepStrictEqual(first.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });
        assert.equal(second.agent.id, DEFAULT_BOT_ID);
        assert.equal((yield* bots.list).length, 1);
        assert.equal(dispatched.filter((command) => command.type === "thread.create").length, 1);
      }).pipe(Effect.provide(services));
    }),
);

it.effect(
  "ensureDefault prefers ready server default and skips replay and big-pickle when better models exist",
  () =>
    Effect.gen(function* () {
      const replay = makeProvider({
        instanceId: "replay",
        driver: "replay",
        models: [{ slug: "replay-default", isDefault: true }],
      });
      const opencode = makeProvider({
        instanceId: "opencode",
        driver: "opencode",
        models: [{ slug: "opencode/big-pickle", isDefault: true }],
      });
      const claude = makeProvider({
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        models: [{ slug: "claude-sonnet-4-6", isDefault: true }],
      });
      const codex = makeProvider({
        instanceId: "codex",
        driver: "codex",
        models: [{ slug: "gpt-5.4", isDefault: true }],
      });

      const preferred = yield* makeHarness({
        providers: [replay, opencode, claude, codex],
        defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      });
      yield* Effect.gen(function* () {
        const bot = yield* (yield* BotService).ensureDefault;
        assert.deepStrictEqual(bot.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });
      }).pipe(Effect.provide(preferred.services));

      const ranked = yield* makeHarness({
        providers: [replay, opencode, claude],
        defaultModelSelection: null,
      });
      yield* Effect.gen(function* () {
        const bot = yield* (yield* BotService).ensureDefault;
        assert.deepStrictEqual(bot.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        });
      }).pipe(Effect.provide(ranked.services));
    }),
);

it.effect("ensureDefault still creates Botvis on cold start when 0 providers are ready", () =>
  Effect.gen(function* () {
    const unready = makeProvider({
      instanceId: "codex",
      ready: false,
      models: [],
    });
    const { dispatched, services } = yield* makeHarness({ providers: [unready] });
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      const bot = yield* bots.ensureDefault;
      assert.equal(bot.agent.id, DEFAULT_BOT_ID);
      assert.isTrue(bot.isDefault);
      assert.equal(bot.threadId, DEFAULT_BOT_THREAD_ID);
      assert.deepStrictEqual(bot.agent.config.modelSelection, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      });
      assert.isTrue(
        dispatched.some(
          (command) =>
            command.type === "thread.create" && command.threadId === DEFAULT_BOT_THREAD_ID,
        ),
      );
    }).pipe(Effect.provide(services));
  }),
);

it.effect(
  "ensureDefault falls back to the first non-archived project when InboxProject is absent",
  () =>
    Effect.gen(function* () {
      const archived = ProjectId.make("project-archived");
      const { services } = yield* makeHarness({
        includeInbox: false,
        shells: [
          { id: archived, archivedAt: checkedAt },
          { id: fallbackProjectId, archivedAt: null },
        ],
      });
      yield* Effect.gen(function* () {
        const bot = yield* (yield* BotService).ensureDefault;
        assert.equal(bot.projectId, fallbackProjectId);
        assert.deepStrictEqual(bot.allowedProjectIds, [fallbackProjectId]);
      }).pipe(Effect.provide(services));
    }),
);

it.effect(
  "ensureDefault auto-heals unready model once a provider is ready without overriding ready picks",
  () =>
    Effect.gen(function* () {
      const { providersRef, busyRef, dispatched, threadModels, services } = yield* makeHarness({
        providers: [makeProvider({ instanceId: "claudeAgent", ready: false, models: [] })],
      });
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const cold = yield* bots.ensureDefault;
        assert.deepStrictEqual(cold.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        });

        // Codex becomes ready while Claude remains unready: Botvis and its idle thread auto-heal.
        const codexReady = makeProvider({
          instanceId: "codex",
          ready: true,
          models: [{ slug: "gpt-5.4", isDefault: true }],
        });
        yield* Ref.set(providersRef, [
          makeProvider({ instanceId: "claudeAgent", ready: false, models: [] }),
          codexReady,
        ]);
        const healed = yield* bots.ensureDefault;
        assert.deepStrictEqual(healed.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });
        assert.deepStrictEqual(threadModels.get(DEFAULT_BOT_THREAD_ID), {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });

        // User's ready provider choice is never overwritten when another provider becomes ready.
        const claudeReady = makeProvider({
          instanceId: "claudeAgent",
          ready: true,
          models: [{ slug: "claude-sonnet-4-6", isDefault: true }],
        });
        yield* Ref.set(providersRef, [claudeReady, codexReady]);
        const kept = yield* bots.ensureDefault;
        assert.deepStrictEqual(kept.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });

        // A provider whose initial status probe is still pending is not overwritten either.
        yield* Ref.set(providersRef, [
          claudeReady,
          makeProvider({ instanceId: "codex", ready: false, statusPending: true, models: [] }),
        ]);
        const pendingKept = yield* bots.ensureDefault;
        assert.deepStrictEqual(pendingKept.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });

        // When the saved provider becomes unready while the chat is busy, config updates without disrupting the active thread.
        yield* Ref.set(busyRef, true);
        yield* Ref.set(providersRef, [
          claudeReady,
          makeProvider({ instanceId: "codex", ready: false, models: [] }),
        ]);
        const dispatchesBeforeBusyHeal = dispatched.filter(
          (command) => command.type === "thread.model-selection.set",
        ).length;
        const busyHealed = yield* bots.ensureDefault;
        assert.deepStrictEqual(busyHealed.agent.config.modelSelection, {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
        });
        assert.equal(
          dispatched.filter((command) => command.type === "thread.model-selection.set").length,
          dispatchesBeforeBusyHeal,
        );
      }).pipe(Effect.provide(services));
    }),
);

it.effect(
  "remove rejects deleting Botvis with default_bot_protected while allowing other bots",
  () =>
    Effect.gen(function* () {
      const { services } = yield* makeHarness();
      yield* Effect.gen(function* () {
        const bots = yield* BotService;
        yield* bots.ensureDefault;
        const refused = yield* Effect.flip(bots.remove(DEFAULT_BOT_ID));
        assert.equal(refused.code, "default_bot_protected");
        assert.equal(refused.message, "Botvis is the built-in default bot and cannot be removed.");

        const customId = TaskAgentId.make("bot:custom");
        const custom = yield* bots.save({
          id: customId,
          projectId: inboxId,
          allowedProjectIds: [inboxId],
          name: "Custom bot",
          config: {
            role: "Custom",
            instructions: "Help with code.",
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-6",
            },
          },
        });
        assert.isFalse(custom.isDefault);
        yield* bots.remove(customId);
        assert.deepStrictEqual(
          (yield* bots.list).map((bot) => bot.agent.id),
          [DEFAULT_BOT_ID],
        );
      }).pipe(Effect.provide(services));
    }),
);

it.effect("recover provisions Botvis automatically and stays resilient when Inbox fails", () =>
  Effect.gen(function* () {
    const ready = yield* makeHarness({
      providers: [
        makeProvider({
          instanceId: "codex",
          models: [{ slug: "gpt-5.4", isDefault: true }],
        }),
      ],
    });
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      yield* bots.recover;
      const listed = yield* bots.list;
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.agent.id, DEFAULT_BOT_ID);
      assert.isTrue(listed[0]?.isDefault);
    }).pipe(Effect.provide(ready.services));

    const brokenInbox = yield* makeHarness({ inboxFails: true });
    yield* Effect.gen(function* () {
      const bots = yield* BotService;
      yield* bots.recover;
      assert.deepStrictEqual(yield* bots.list, []);
    }).pipe(Effect.provide(brokenInbox.services));
  }),
);
