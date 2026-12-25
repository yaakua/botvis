import { BOTVIS_EXTENSION_OWNER_ID } from "@botvis/contracts";
import { ThreadId } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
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
  watchBotvisHostThreads,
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
    const resultStoreOpt = yield* Effect.serviceOption(ToolResultStore);
    const exposureOpt = yield* Effect.serviceOption(McpToolExposure);
    const envId =
      envOpt._tag === "Some"
        ? String(yield* envOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => "local")))
        : "local";
    cp.mcpGateway.bindRuntime({
      environmentId: envId,
      ...(resultStoreOpt._tag === "Some" ? { resultStore: resultStoreOpt.value } : {}),
    });
    if (exposureOpt._tag === "Some") {
      yield* exposureOpt.value.registerExternalGateway(cp.mcpGateway.asExposureGateway());
    }
    yield* registerToolSearchFilter((toolName) =>
      Effect.sync(() => {
        if (toolName.startsWith("botvis_asset_hub_")) {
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
