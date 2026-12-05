import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AccountAutoSwitchService from "./AccountAutoSwitchService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const NOW_ISO = "2026-12-04T12:00:00.000Z";
const NOW = DateTime.makeUnsafe(NOW_ISO);
const THREAD_ID = ThreadId.make("thread:auto-switch");
const PROJECT_ID = ProjectId.make("project:auto-switch");
const ROOT_NODE_ID = NodeId.make("node:root");

function makeProvider(
  overrides: Omit<Partial<ServerProvider>, "instanceId"> & { instanceId: string },
): ServerProvider {
  const { instanceId, ...rest } = overrides;
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW_ISO,
    models: [
      { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: {} },
    ],
    slashCommands: [],
    skills: [],
    ...rest,
  };
}

function makeFailedRun(input: {
  id: string;
  ordinal: number;
  instanceId: string;
  manualContinuationOfRunId?: RunId;
}): OrchestrationV2Run {
  return {
    id: RunId.make(input.id),
    threadId: THREAD_ID,
    ordinal: input.ordinal,
    providerInstanceId: ProviderInstanceId.make(input.instanceId),
    modelSelection: {
      instanceId: ProviderInstanceId.make(input.instanceId),
      model: "gpt-5.4",
    },
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${input.id}`),
    rootNodeId: ROOT_NODE_ID,
    activeAttemptId: null,
    status: "failed",
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: NOW,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.manualContinuationOfRunId !== undefined
      ? { manualContinuationOfRunId: input.manualContinuationOfRunId }
      : {}),
  };
}

function makeErrorItem(
  runId: RunId,
  failureClass: "usage_limit" | "provider_error",
): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(`err:${runId}`),
    threadId: THREAD_ID,
    runId,
    nodeId: ROOT_NODE_ID,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    type: "error",
    title: "Limit reached",
    status: "failed",
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
    failure: {
      class: failureClass,
      code: null,
      message: "Usage limit reached",
      retryable: true,
      resetAt: "2026-12-04T15:00:00.000Z",
    },
  };
}

describe("AccountAutoSwitchService", () => {
  it.effect(
    "dispatches continuation on the healthiest sibling account after a usage_limit failure",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const run1 = makeFailedRun({ id: "run:1", ordinal: 1, instanceId: "codex" });
        const providers = [
          makeProvider({ instanceId: "codex" }),
          makeProvider({
            instanceId: "codex_b",
            usageLimits: {
              checkedAt: NOW_ISO,
              windows: [
                {
                  id: "primary",
                  kind: "session",
                  label: "5h",
                  usedPercent: 75,
                  resetsAt: "2026-12-04T15:00:00.000Z",
                },
              ],
            },
          }),
          makeProvider({
            instanceId: "codex_c",
            usageLimits: {
              checkedAt: NOW_ISO,
              windows: [
                {
                  id: "primary",
                  kind: "session",
                  label: "5h",
                  usedPercent: 10,
                  resetsAt: "2026-12-04T15:00:00.000Z",
                },
              ],
            },
          }),
        ];

        const layer = Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.empty,
            dispatch: (command) => {
              dispatched.push(command);
              return Effect.succeed({} as never);
            },
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: THREAD_ID,
                  projectId: PROJECT_ID,
                  archivedAt: null,
                  deletedAt: null,
                  settledOverride: null,
                  modelSelection: run1.modelSelection,
                },
                runs: [run1],
                turnItems: [makeErrorItem(run1.id, "usage_limit")],
                runtimeRequests: [],
              } as never),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              autoSwitchProviderAccounts: true,
              providerInstances: {
                [ProviderInstanceId.make("codex_b")]: {
                  driver: ProviderDriverKind.make("codex"),
                  enabled: true,
                },
                [ProviderInstanceId.make("codex_c")]: {
                  driver: ProviderDriverKind.make("codex"),
                  enabled: true,
                },
              },
            }),
            streamChanges: Stream.never,
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed(providers),
            refreshInstance: () => Effect.succeed(providers),
          }),
        );

        yield* Effect.gen(function* () {
          const service = yield* AccountAutoSwitchService.make;
          yield* service.handleFailedRun(THREAD_ID, run1.id);
        }).pipe(Effect.provide(layer));

        assert.equal(dispatched.length, 1);
        const command = dispatched[0];
        assert.equal(command?.type, "message.dispatch");
        if (command?.type === "message.dispatch") {
          assert.equal(command.manualContinuationOfRunId, undefined);
          assert.equal(command.modelSelection?.instanceId, ProviderInstanceId.make("codex_c"));
          assert.equal(command.modelSelection?.model, "gpt-5.4");
        }
      }),
  );

  it.effect("does not loop back to already-failed accounts in the continuation chain", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(NOW_ISO));
      const dispatched: Array<OrchestrationV2ServerCommand> = [];
      const run1 = makeFailedRun({ id: "run:1", ordinal: 1, instanceId: "codex" });
      const run2 = makeFailedRun({
        id: "run:2",
        ordinal: 2,
        instanceId: "codex_b",
        manualContinuationOfRunId: run1.id,
      });
      const providers = [
        makeProvider({ instanceId: "codex" }),
        makeProvider({ instanceId: "codex_b" }),
      ];

      const layer = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.empty,
          dispatch: (command) => {
            dispatched.push(command);
            return Effect.succeed({} as never);
          },
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: THREAD_ID,
                projectId: PROJECT_ID,
                archivedAt: null,
                deletedAt: null,
                settledOverride: null,
                modelSelection: run2.modelSelection,
              },
              runs: [run1, run2],
              turnItems: [
                makeErrorItem(run1.id, "usage_limit"),
                makeErrorItem(run2.id, "usage_limit"),
              ],
              runtimeRequests: [],
            } as never),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            autoSwitchProviderAccounts: true,
            providerInstances: {
              [ProviderInstanceId.make("codex_b")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
              },
            },
          }),
          streamChanges: Stream.never,
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(providers),
          refreshInstance: () => Effect.succeed(providers),
        }),
      );

      yield* Effect.gen(function* () {
        const service = yield* AccountAutoSwitchService.make;
        yield* service.handleFailedRun(THREAD_ID, run2.id);
      }).pipe(Effect.provide(layer));

      assert.equal(dispatched.length, 0);
    }),
  );

  it.effect(
    "does nothing when autoSwitchProviderAccounts is disabled or error is not usage_limit",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(NOW_ISO));
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const run1 = makeFailedRun({ id: "run:1", ordinal: 1, instanceId: "codex" });
        const providers = [
          makeProvider({ instanceId: "codex" }),
          makeProvider({ instanceId: "codex_b" }),
        ];

        const runCase = (autoSwitch: boolean, failureClass: "usage_limit" | "provider_error") =>
          Effect.gen(function* () {
            const service = yield* AccountAutoSwitchService.make;
            yield* service.handleFailedRun(THREAD_ID, run1.id);
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.mock(Orchestrator.OrchestratorV2)({
                  streamDomainEvents: Stream.empty,
                  dispatch: (command) => {
                    dispatched.push(command);
                    return Effect.succeed({} as never);
                  },
                }),
                Layer.mock(ProjectionStore.ProjectionStoreV2)({
                  getThreadRecords: () =>
                    Effect.succeed({
                      thread: {
                        id: THREAD_ID,
                        projectId: PROJECT_ID,
                        archivedAt: null,
                        deletedAt: null,
                        settledOverride: null,
                        modelSelection: run1.modelSelection,
                      },
                      runs: [run1],
                      turnItems: [makeErrorItem(run1.id, failureClass)],
                      runtimeRequests: [],
                    } as never),
                }),
                Layer.mock(ServerSettings.ServerSettingsService)({
                  getSettings: Effect.succeed({
                    ...DEFAULT_SERVER_SETTINGS,
                    autoSwitchProviderAccounts: autoSwitch,
                    providerInstances: {
                      [ProviderInstanceId.make("codex_b")]: {
                        driver: ProviderDriverKind.make("codex"),
                        enabled: true,
                      },
                    },
                  }),
                  streamChanges: Stream.never,
                }),
                Layer.mock(ProviderRegistry.ProviderRegistry)({
                  getProviders: Effect.succeed(providers),
                  refreshInstance: () => Effect.succeed(providers),
                }),
              ),
            ),
          );

        yield* runCase(false, "usage_limit");
        yield* runCase(true, "provider_error");
        assert.equal(dispatched.length, 0);
      }),
  );
});
