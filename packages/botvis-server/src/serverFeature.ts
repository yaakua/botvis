import { semanticMemoryEnabled } from "./semanticMemory.ts";
import { BOTVIS_EXTENSION_OWNER_ID } from "@botvis/contracts";
import { ThreadId } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../../../apps/server/src/config.ts";
import * as ManagedPolicy from "../../../apps/server/src/policy/ManagedPolicy.ts";
import * as TelemetryOptOut from "../../../apps/server/src/telemetry/TelemetryOptOut.ts";
import { resolveBotvisThreadTarget } from "./turnContext.ts";
import {
  defineExperimentalServerFeature,
  eraseExperimentalServerLayer,
  forkParked,
  McpToolExposure,
  registerToolSearchFilter,
  ServerEnvironment,
  ServerSettingsService,
  ThreadManagementService,
  ToolResultStore,
} from "../../../apps/server/src/extensionApi.ts";
import { AgentAwarenessRelay } from "../../../apps/server/src/relay/AgentAwarenessRelay.ts";
import { ScheduledTaskService } from "../../../apps/server/src/scheduledTasks/ScheduledTaskService.ts";
import { migrateAllChatsToGlobalMemory } from "./allChatsMemoryMigration.ts";
import {
  makeBotWebhookHandler,
  reconcileStaleBotvisChatMessages,
  startBotvisScheduleRunner,
  watchBotvisHostThreads,
  watchBotvisRestartContinuations,
  watchCoreProjectMetadataUpdates,
} from "./chatBridge.ts";
import { watchBotvisConversationMaintenance } from "./conversationMaintenance.ts";
import { watchProactiveAssistant } from "./proactiveAssistant.ts";
import { watchSessionAnomalyDiagnostics } from "./sessionAnomalyDiagnostics.ts";
import { BOTVIS_HTTP_ROUTE_CONTRIBUTIONS } from "./httpRoutes.ts";
import * as OrchestratorMcpService from "../../../apps/server/src/mcp/OrchestratorMcpService.ts";
import { BotvisMcpToolsLive } from "./mcpTools.ts";
import { BOTVIS_RPC_CONTRIBUTION } from "./rpc.ts";
import { BotvisControlPlaneLive, BotvisControlPlaneService } from "./runtime.ts";
import { BotvisTelemetryPingLive } from "./telemetry/index.ts";
import { BotvisTurnContextLive } from "./turnContext.ts";

const BotvisTurnContextFeatureLive = BotvisTurnContextLive.pipe(
  Layer.provide(BotvisControlPlaneLive),
);

const BotvisHostThreadWatcherLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const envOpt = yield* Effect.serviceOption(ServerEnvironment);
    const policyOpt = yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy);
    const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const pathOpt = yield* Effect.serviceOption(Path.Path);
    const resultStoreOpt = yield* Effect.serviceOption(ToolResultStore);
    const exposureOpt = yield* Effect.serviceOption(McpToolExposure);
    const envId =
      envOpt._tag === "Some"
        ? String(yield* envOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => "local")))
        : "local";
    const envLabel =
      envOpt._tag === "Some"
        ? yield* envOpt.value.getDescriptor.pipe(
            Effect.map((d) => d.label),
            Effect.orElseSucceed(() => envId),
          )
        : envId;
    const runWithServices = Effect.runPromiseWith(yield* Effect.context<never>());
    cp.appTelemetry.bindRuntime({
      environmentLabel: typeof envLabel === "string" ? envLabel : envId,
      policyChecker: async () => {
        if (policyOpt._tag === "Some") {
          const denied = ManagedPolicy.deniedBy(policyOpt.value, "telemetry");
          if (denied !== undefined) {
            return {
              globalTelemetryEnabled: false,
              orgPolicyDisabled: true,
              disabledReason: "Telemetry disabled by organization policy",
            };
          }
        }
        if (serverConfigOpt._tag === "Some" && fsOpt._tag === "Some" && pathOpt._tag === "Some") {
          const optedOut = await runWithServices(
            TelemetryOptOut.load.pipe(
              Effect.provideService(FileSystem.FileSystem, fsOpt.value),
              Effect.provideService(Path.Path, pathOpt.value),
              Effect.provideService(ServerConfig.ServerConfig, serverConfigOpt.value),
              Effect.map((r) => r.optedOut),
              Effect.orElseSucceed(() => false),
            ),
          );
          if (optedOut) {
            return {
              globalTelemetryEnabled: false,
              orgPolicyDisabled: false,
              disabledReason: "Global usage statistics are turned off",
            };
          }
        }
        return {
          globalTelemetryEnabled: true,
          orgPolicyDisabled: false,
          disabledReason: null,
        };
      },
    });
    cp.mcpGateway.bindRuntime({
      environmentId: envId,
      ...(resultStoreOpt._tag === "Some" ? { resultStore: resultStoreOpt.value } : {}),
    });
    if (exposureOpt._tag === "Some") {
      yield* exposureOpt.value.registerExternalGateway(cp.mcpGateway.asExposureGateway());
    }
    yield* registerToolSearchFilter((toolName) =>
      Effect.sync(() => {
        if (toolName === "botvis_recall_memory") return semanticMemoryEnabled();
        if (toolName.startsWith("botvis_asset_hub_") || toolName.startsWith("botvis_dist_")) {
          return cp.assetHub.isEnabled();
        }
        if (toolName.startsWith("botvis_chatgpt_dot_")) {
          return cp.chatGptDot.listBindings().some((b) => b.enabled && Boolean(b.dotUrl));
        }
        if (toolName === "botvis_generate_sound") {
          return cp.codexAudioGen.isToolAvailable();
        }
        return true;
      }),
    );
    const schedules = yield* Effect.serviceOption(ScheduledTaskService);
    if (schedules._tag === "Some" && schedules.value.registerBotWebhooks) {
      const context = yield* Effect.context<never>();
      const handler = makeBotWebhookHandler(cp);
      yield* schedules.value.registerBotWebhooks({
        ...handler,
        launch: (input) => handler.launch(input).pipe(Effect.provideContext(context)),
      });
    }
    const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
    if (serverSettings._tag === "Some") {
      const initialSettings = yield* serverSettings.value.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      if (initialSettings?.providerInstances) {
        cp.codexAudioGen.updateProviderInstances(initialSettings.providerInstances);
      }
      yield* forkParked(
        Effect.tryPromise({
          try: () => cp.codexAudioGen.refreshStatus(initialSettings?.providerInstances),
          catch: (cause) => cause,
        }).pipe(Effect.ignore),
      );
      yield* forkParked(
        serverSettings.value.streamChanges.pipe(
          Stream.runForEach((nextSettings) =>
            Effect.tryPromise({
              try: () => cp.codexAudioGen.refreshStatus(nextSettings.providerInstances),
              catch: (cause) => cause,
            }).pipe(Effect.ignore),
          ),
          Effect.ignoreCause,
        ),
      );
      yield* migrateAllChatsToGlobalMemory(cp, serverSettings.value).pipe(
        Effect.tap((result) =>
          !result.skipped && result.migratedIds.length > 0
            ? Effect.logInfo(
                "Migrated Settings -> Instructions -> All chats rules into global shared memory",
                {
                  migratedCount: result.migratedIds.length,
                  retainedBlocks: result.retainedBlocks,
                },
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Botvis allChats global memory migration failed", { cause }),
        ),
      );
    }
    const awarenessRelay = yield* Effect.serviceOption(AgentAwarenessRelay);
    if (awarenessRelay._tag === "Some" && awarenessRelay.value.registerSilentThreadChecker) {
      yield* awarenessRelay.value.registerSilentThreadChecker((threadId) => {
        const raw = String(threadId);
        if (!raw.startsWith("botvis:conv:conv_sched_")) return false;
        const convId = raw.slice("botvis:conv:".length).split(":")[0];
        if (!convId) return false;
        return cp.store.schedules.listSilentOccurrenceConversationIds().has(convId);
      });
      const publishRelay = awarenessRelay.value.publishThread;
      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          cp.subscribe((event) => {
            if (event.type !== "schedule.occurrence_updated") return;
            const occ = (
              event.payload as {
                occurrence?: { id?: string; rootTaskId?: string; silent?: boolean };
              }
            )?.occurrence;
            if (!occ || occ.silent) return;
            const convId = occ.rootTaskId
              ? `conv_sched_${occ.rootTaskId}`
              : occ.id
                ? `conv_sched_occ_${occ.id}`
                : null;
            if (!convId) return;
            runFork(publishRelay(ThreadId.make(`botvis:conv:${convId}`)).pipe(Effect.ignore));
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
    }
    const threads = yield* Effect.serviceOption(ThreadManagementService);
    if (threads._tag === "Some") {
      yield* forkParked(
        cp.memoryHistory.watch((input) => threads.value.listMemoryHistoryPage(input)),
      );
    }
    yield* forkParked(
      reconcileStaleBotvisChatMessages(cp).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Botvis stale chat message reconciliation failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      watchBotvisRestartContinuations(cp).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Botvis restart continuations watcher failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      startBotvisScheduleRunner(cp).pipe(
        Effect.catchCause((cause) => Effect.logError("Botvis schedule runner failed", { cause })),
      ),
    );
    yield* forkParked(
      watchBotvisHostThreads(cp).pipe(
        Effect.catch((cause) => Effect.logError("Botvis host thread watcher failed", { cause })),
      ),
    );
    yield* forkParked(
      watchCoreProjectMetadataUpdates(cp).pipe(
        Effect.catch((cause) =>
          Effect.logError("Botvis core project metadata watcher failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      watchBotvisConversationMaintenance(cp).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Botvis conversation maintenance watcher failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      watchSessionAnomalyDiagnostics(cp).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Botvis session anomaly diagnostics watcher failed", { cause }),
        ),
      ),
    );
    if (threads._tag === "Some") {
      const threadsSvc = threads.value;
      const seenTerminalRuns = new Set<string>();
      yield* forkParked(
        threadsSvc.streamDomainEvents.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              if (event.type !== "run.updated") return;
              const run = event.payload;
              if (
                run.status !== "completed" &&
                run.status !== "failed" &&
                run.status !== "interrupted"
              ) {
                return;
              }
              const runIdStr = String(run.id);
              if (seenTerminalRuns.has(runIdStr)) return;
              seenTerminalRuns.add(runIdStr);
              if (seenTerminalRuns.size > 1000) {
                const first = seenTerminalRuns.values().next().value;
                if (first) seenTerminalRuns.delete(first);
              }
              const threadIdStr = String(event.threadId);
              const target = yield* resolveBotvisThreadTarget(cp, threadIdStr);
              const botId = target.kind === "bot" ? target.bot?.id : undefined;
              if (!botId) return;
              const isSchedule = threadIdStr.startsWith("botvis:conv:conv_sched_");
              const isWebhook = threadIdStr.startsWith("botvis:conv:conv_wh_");
              const trigger = isSchedule ? "schedule" : isWebhook ? "webhook" : "interactive";
              const outcome =
                run.status === "completed"
                  ? "ok"
                  : run.status === "interrupted"
                    ? "cancelled"
                    : "failed";
              yield* Effect.tryPromise({
                try: async () => {
                  await cp.appTelemetry.recordRunResult({
                    botId,
                    rootExecutionKey: runIdStr,
                    trigger,
                    outcome,
                    source: isSchedule ? "schedule" : isWebhook ? "webhook" : "chat_turn",
                    ...(outcome === "failed" ? { code: "EXECUTION_FAILED" as const } : {}),
                  });
                  if (outcome === "failed") {
                    cp.appDiagnostics.recordIncident({
                      threadId: threadIdStr,
                      botId,
                      source: isSchedule ? "schedule" : isWebhook ? "webhook" : "chat_turn",
                      component: "runtime",
                      category: "app",
                      code: "EXECUTION_FAILED",
                    });
                  }
                },
                catch: (cause) => cause,
              }).pipe(Effect.ignore);
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logError("Botvis app telemetry run watcher failed", { cause }),
          ),
        ),
      );
    }
    const isVitest = Option.isSome(
      yield* Config.String("VITEST").pipe(
        Config.option,
        Effect.orElseSucceed(() => Option.none<string>()),
      ),
    );
    if (!isVitest) {
      yield* forkParked(
        watchProactiveAssistant(cp).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Botvis proactive assistant watcher failed", { cause }),
          ),
        ),
      );
      const flushAppTelemetryOnce = Effect.tryPromise({
        try: () => cp.appTelemetry.flushNow(),
        catch: (cause) => cause,
      }).pipe(Effect.ignore);
      yield* forkParked(
        Effect.gen(function* () {
          yield* Effect.sleep(Duration.seconds(20));
          yield* flushAppTelemetryOnce;
          return yield* Effect.forever(
            Effect.sleep(Duration.seconds(60)).pipe(Effect.andThen(flushAppTelemetryOnce)),
            { disableYield: true },
          );
        }).pipe(Effect.ignoreCause),
      );
      const syncFeedbackOnce = Effect.tryPromise({
        try: () => cp.feedback.syncIfRelevant(),
        catch: (cause) => cause,
      }).pipe(Effect.ignore);
      yield* forkParked(
        Effect.gen(function* () {
          yield* Effect.sleep(Duration.seconds(15));
          yield* syncFeedbackOnce;
          return yield* Effect.forever(
            Effect.sleep(Duration.minutes(5)).pipe(Effect.andThen(syncFeedbackOnce)),
            { disableYield: true },
          );
        }).pipe(Effect.ignoreCause),
      );
    }
  }),
).pipe(Layer.provide(BotvisControlPlaneLive));

export const BOTVIS_SERVER_FEATURE = defineExperimentalServerFeature({
  id: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  layers: [
    {
      id: "botvis-control-plane",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisControlPlaneLive),
    },
    {
      id: "botvis-telemetry",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisTelemetryPingLive),
    },
    {
      id: "botvis-turn-context",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisTurnContextFeatureLive),
    },
    {
      id: "botvis-host-thread-watcher",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(BotvisHostThreadWatcherLive),
    },
  ],
  mcpTools: [
    {
      id: "botvis-mcp-tools",
      ownerId: BOTVIS_EXTENSION_OWNER_ID,
      version: 1,
      layer: eraseExperimentalServerLayer(
        BotvisMcpToolsLive.pipe(Layer.provide(OrchestratorMcpService.layer)),
      ),
    },
  ],
  httpRoutes: BOTVIS_HTTP_ROUTE_CONTRIBUTIONS,
  rpc: [BOTVIS_RPC_CONTRIBUTION],
});
