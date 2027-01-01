import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderThread,
  ProviderDriverKind,
  ProviderInstanceId,
  RemoteSource,
  RemoteTurn,
  ServerProvider,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Adapter from "@t3tools/provider-core/server/ProviderAdapter";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as RemoteTransport from "./RemoteTransport.ts";
import { makeTurn } from "./driverTurn.ts";

function capabilities(tools: boolean): OrchestrationV2ProviderCapabilities {
  return {
    sessions: {
      supportsMultipleProviderThreadsPerSession: false,
      supportsModelSwitchInSession: true,
      supportsProviderSwitchingViaHandoff: true,
      supportsRuntimeModeSwitchInSession: true,
      pendingRequestsSurviveRestart: false,
    },
    threads: {
      canCreateEmptyThread: true,
      canReadThreadSnapshot: false,
      canRollbackThread: false,
      canForkThread: false,
      canForkFromTurn: false,
      canForkFromSubagentThread: false,
      exposesNativeThreadId: false,
    },
    turns: {
      exposesNativeTurnId: false,
      emitsTurnStarted: true,
      emitsTurnCompleted: true,
      supportsInterrupt: true,
      supportsActiveSteering: false,
      supportsSteeringByInterruptRestart: false,
      supportsQueuedMessages: true,
      terminalStatusQuality: "strong",
    },
    streaming: {
      streamsAssistantText: true,
      streamsReasoning: false,
      streamsToolOutput: false,
      streamsPlanText: false,
      emitsMessageCompleted: true,
    },
    tools: {
      exposesToolItemIds: tools,
      emitsToolStarted: tools,
      emitsToolCompleted: tools,
      emitsToolOutput: tools,
      supportsMcpTools: false,
      supportsDynamicToolCallbacks: false,
    },
    approvals: {
      supportsCommandApproval: tools,
      supportsFileReadApproval: tools,
      supportsFileChangeApproval: tools,
      supportsApplyPatchApproval: false,
      approvalsHaveNativeRequestIds: false,
      approvalCallbacksAreLiveOnly: true,
      approvalsCanOriginateFromSubagents: false,
    },
    planning: {
      emitsPlanUpdated: false,
      emitsTodoList: false,
      emitsProposedPlan: false,
      supportsStructuredQuestions: false,
      planDeltasHaveItemIds: false,
    },
    subagents: {
      supportsSubagents: false,
      exposesSubagentThreadIds: false,
      emitsSubagentLifecycle: false,
      canWaitForSubagents: false,
      canCloseSubagents: false,
      canForkSubagentThread: false,
    },
    context: {
      acceptsSystemContext: false,
      acceptsDeveloperContext: false,
      acceptsSyntheticUserContext: true,
      canGenerateSummaries: false,
      canConsumeHandoffSummaries: true,
      supportsDeltaHandoff: true,
      supportsFullThreadHandoff: true,
      maxRecommendedHandoffChars: 32_000,
    },
    checkpointing: {
      appCanCheckpointFilesystem: true,
      supportsNestedCheckpointScopes: false,
      providerCanRollbackConversation: false,
      providerRollbackReturnsSnapshot: false,
      providerCanReadConversationSnapshot: false,
    },
    identity: {
      nativeThreadIds: "weak",
      nativeTurnIds: "weak",
      nativeItemIds: "weak",
      nativeRequestIds: "none",
    },
    runtimePolicy: { enforcement: "client-boundary" },
  };
}

// User messages can predate run assignment. Join through the visible items to include them,
// while excluding reasoning, other provider instances, rolled-back history and queued prompts.
const readHistory = Effect.fn("RemoteDriver.readHistory")(function* (
  sql: SqlClient.SqlClient,
  input: Adapter.ProviderAdapterV2TurnInput,
) {
  const rows = yield* sql<RemoteTurn["history"][number]>`
    SELECT m.role, substr(json_extract(m.payload_json, '$.text'), 1, 16000) AS text
    FROM orchestration_v2_projection_runs AS r
    JOIN orchestration_v2_projection_turn_items AS i ON i.run_id = r.run_id AND i.thread_id = r.thread_id
    JOIN orchestration_v2_projection_messages AS m ON m.message_id = json_extract(i.payload_json, '$.messageId')
      AND m.thread_id = r.thread_id
    WHERE r.thread_id = ${input.threadId} AND r.provider_instance_id = ${input.modelSelection.instanceId}
      AND r.provider_thread_id = ${input.providerThread.id} AND r.ordinal < ${input.runOrdinal}
      AND i.type IN ('user_message', 'assistant_message') AND m.role IN ('user', 'assistant')
      AND m.streaming = 0 AND json_type(m.payload_json, '$.text') = 'text'
    ORDER BY r.ordinal DESC, i.ordinal DESC LIMIT 32
  `;
  const history: Array<RemoteTurn["history"][number]> = [];
  let remaining = 48_000;
  for (const { role, text } of rows) {
    if (remaining <= 0) break;
    history.push({ role, text: text.slice(0, remaining) });
    remaining -= text.length;
  }
  return history.reverse();
});

export const makeAdapter = Effect.fn("RemoteDriver.makeAdapter")(function* ({
  driver,
  instanceId,
  connectionId,
  source,
  getSnapshot,
}: {
  driver: ProviderDriverKind;
  instanceId: ProviderInstanceId;
  connectionId: string;
  source: RemoteSource;
  getSnapshot: Effect.Effect<ServerProvider>;
}) {
  const transport = yield* RemoteTransport.RemoteTransport;
  const sql = yield* SqlClient.SqlClient;
  const { derive } = yield* IdAllocator.IdAllocatorV2;
  const platform = yield* HostProcess.Platform;
  const clock = yield* Clock.Clock;
  const now = () => DateTime.makeUnsafe(clock.currentTimeMillisUnsafe());
  const supported = capabilities(source.mode === "tools");
  return Adapter.ProviderAdapterV2.of({
    instanceId,
    driver,
    getCapabilities: Effect.fn("RemoteDriver.getCapabilities")(() => Effect.succeed(supported)),
    planSelectionTransition: Effect.fn("RemoteDriver.planSelectionTransition")(() =>
      Effect.succeed(turnScopedSelectionTransition()),
    ),
    openSession: Effect.fn("RemoteDriver.openSession")(function* (session) {
      const { providerSessionId } = session;
      const scope = yield* Effect.scope;
      const queue = yield* Queue.unbounded<Adapter.ProviderAdapterV2Event>();
      yield* Effect.addFinalizer(() => Queue.shutdown(queue));
      let active: ReturnType<typeof makeTurn> | undefined;
      const createdAt = now();
      const providerSession = {
        id: providerSessionId,
        driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: session.runtimePolicy.cwd || ".",
        model: session.modelSelection.model,
        capabilities: supported,
        createdAt,
        updatedAt: createdAt,
        lastError: null,
      } as const;
      return {
        instanceId,
        driver,
        providerSessionId,
        providerSession,
        events: Stream.fromQueue(queue),
        ensureThread: Effect.fn("RemoteDriver.ensureThread")(function* (input) {
          const previous = input.existingProviderThread;
          const nativeThreadId = yield* randomUuidV4;
          const updatedAt = now();
          const nativeThreadRef = { driver, nativeId: nativeThreadId, strength: "weak" } as const;
          if (previous)
            return {
              ...previous,
              providerSessionId,
              updatedAt,
              nativeThreadRef: input.forceNewNativeThread
                ? nativeThreadRef
                : (previous.nativeThreadRef ?? nativeThreadRef),
            };
          return {
            id: derive.providerThread({ driver, nativeThreadId, providerInstanceId: instanceId }),
            driver,
            providerInstanceId: instanceId,
            providerSessionId,
            appThreadId: input.threadId,
            ownerNodeId: null,
            nativeThreadRef,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: updatedAt,
            updatedAt,
          } satisfies OrchestrationV2ProviderThread;
        }),
        resumeThread: ({ providerThread }) =>
          Effect.succeed({ ...providerThread, providerSessionId }),
        startTurn: Effect.fn("RemoteDriver.startTurn")(function* (input) {
          const { threadId, providerThread, modelSelection } = input;
          const fail = (cause?: unknown) =>
            new Adapter.ProviderAdapterTurnStartError({
              driver,
              threadId,
              providerThreadId: providerThread.id,
              runId: input.runId,
              cause,
            });
          if (input.message.attachments.length > 0) {
            return yield* new Adapter.ProviderAdapterProtocolError({
              driver,
              detail: "Remote providers accept text only",
              reason: "attachment_unreadable",
            });
          }
          const snapshot = yield* getSnapshot;
          if (
            threadId !== session.threadId ||
            providerThread.appThreadId !== threadId ||
            providerThread.providerInstanceId !== instanceId ||
            modelSelection.instanceId !== instanceId ||
            snapshot.status !== "ready" ||
            !snapshot.models.some((model) => model.slug === modelSelection.model)
          ) {
            return yield* fail();
          }
          const history = yield* readHistory(sql, input).pipe(Effect.mapError(fail));
          const nativeTurnId = yield* randomUuidV4;
          if (active)
            return yield* new Adapter.ProviderAdapterProtocolError({
              driver,
              detail: "Previous turn still running",
              reason: "previous_turn_active",
            });
          const turn = makeTurn({
            driver,
            input,
            nativeTurnId,
            providerSession,
            derive,
            now,
            source,
            emit: (event) => Queue.offerUnsafe(queue, event),
            onEnd: () => {
              active = undefined;
            },
          });
          active = turn;
          yield* turn
            .run((onDelta, onTool, signal) =>
              transport.run(
                connectionId,
                {
                  sourceId: source.id,
                  model: modelSelection.model,
                  platform,
                  prompt: [input.turnInstructions, input.message.text].filter(Boolean).join("\n\n"),
                  history,
                },
                onDelta,
                onTool,
                signal,
              ),
            )
            .pipe(Effect.forkIn(scope, { startImmediately: true }));
        }),
        interruptTurn: ({ providerTurnId }) =>
          Effect.sync(() => {
            if (active?.id === providerTurnId) active.interrupt();
          }),
        respondToRuntimeRequest: Effect.fn("RemoteDriver.respond")(function* ({
          requestId,
          decision,
        }) {
          if (!decision || !active?.respond(requestId, decision)) {
            return yield* new Adapter.ProviderAdapterRuntimeRequestResponseError({
              driver,
              requestId,
            });
          }
        }),
        steerTurn: ({ providerThread }) =>
          Effect.fail(
            new Adapter.ProviderAdapterSteerRunUnsupportedError({
              driver,
              providerThreadId: providerThread.id,
            }),
          ),
        readThreadSnapshot: ({ providerThread }) =>
          Effect.fail(
            new Adapter.ProviderAdapterReadThreadSnapshotError({
              driver,
              providerThreadId: providerThread.id,
            }),
          ),
        rollbackThread: ({ providerThread }) =>
          Effect.fail(
            new Adapter.ProviderAdapterRollbackThreadError({
              driver,
              providerThreadId: providerThread.id,
            }),
          ),
        forkThread: ({ sourceProviderThread }) =>
          Effect.fail(
            new Adapter.ProviderAdapterForkThreadError({
              driver,
              providerThreadId: sourceProviderThread.id,
            }),
          ),
      } satisfies Adapter.ProviderAdapterV2SessionRuntime;
    }),
  });
});
