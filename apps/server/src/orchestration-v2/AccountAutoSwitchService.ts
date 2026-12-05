import {
  CommandId,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { selectAutoSwitchSiblingAccount } from "@t3tools/shared/providerAccountSwitch";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export const DEFAULT_AUTO_SWITCH_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_AUTO_SWITCH_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function latestRootErrorItem(
  run: Pick<OrchestrationV2Run, "id" | "rootNodeId">,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): Extract<OrchestrationV2TurnItem, { readonly type: "error" }> | undefined {
  let latest: Extract<OrchestrationV2TurnItem, { readonly type: "error" }> | undefined;
  for (const item of turnItems) {
    if (
      item.type !== "error" ||
      item.runId !== run.id ||
      (run.rootNodeId !== null && item.nodeId !== run.rootNodeId)
    ) {
      continue;
    }
    if (
      latest === undefined ||
      DateTime.toEpochMillis(item.updatedAt) > DateTime.toEpochMillis(latest.updatedAt) ||
      (DateTime.toEpochMillis(item.updatedAt) === DateTime.toEpochMillis(latest.updatedAt) &&
        item.ordinal > latest.ordinal)
    ) {
      latest = item;
    }
  }
  return latest;
}

function collectTriedInstancesInChain(
  failedRun: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
): ReadonlySet<ProviderInstanceId> {
  const excluded = new Set<ProviderInstanceId>([failedRun.providerInstanceId]);
  const ordered = runs
    .filter((run) => run.status !== "rolled_back" && run.ordinal <= failedRun.ordinal)
    .toSorted((a, b) => b.ordinal - a.ordinal);
  for (const run of ordered) {
    if (run.status !== "failed") break;
    excluded.add(run.providerInstanceId);
  }
  return excluded;
}

function resolveCooldownUntilMs(resetAt: string | null | undefined, nowMs: number): number {
  if (resetAt) {
    const parsed = Date.parse(resetAt);
    if (Number.isFinite(parsed) && parsed > nowMs) {
      return Math.min(parsed, nowMs + MAX_AUTO_SWITCH_COOLDOWN_MS);
    }
  }
  return nowMs + DEFAULT_AUTO_SWITCH_COOLDOWN_MS;
}

/**
 * Automatically switches to another healthy account of the same provider when a run
 * fails with `usage_limit`, continuing the thread via cross-instance context handoff.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const cooldownRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, number>>(new Map());

  const handleFailedRun = Effect.fn("AccountAutoSwitchService.handleFailedRun")(
    function* (threadId: ThreadId, failedRunId: RunId) {
      const currentSettings = yield* settings.getSettings;
      if (!currentSettings.autoSwitchProviderAccounts) return;

      const records = yield* projections.getThreadRecords(
        threadId,
        ["runs", "turnItems", "runtimeRequests"],
        {
          turnItemTypes: ["error"],
          runtimeRequestStatuses: ["pending"],
        },
      );
      const { thread, runs, turnItems, runtimeRequests } = records;
      if (
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.settledOverride === "settled" ||
        runtimeRequests.length > 0
      ) {
        return;
      }

      const latestRun = runs
        .filter((candidate) => candidate.status !== "rolled_back")
        .reduce<OrchestrationV2Run | undefined>(
          (latest, candidate) =>
            latest === undefined || candidate.ordinal > latest.ordinal ? candidate : latest,
          undefined,
        );
      if (latestRun?.id !== failedRunId || latestRun.status !== "failed") return;

      const errorItem = latestRootErrorItem(latestRun, turnItems);
      if (errorItem?.failure.class !== "usage_limit") return;

      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const cooldownUntil = resolveCooldownUntilMs(errorItem.failure.resetAt, nowMs);
      const cooldownUntilByInstance = yield* Ref.updateAndGet(cooldownRef, (previous) => {
        const next = new Map<ProviderInstanceId, number>();
        for (const [instanceId, until] of previous) {
          if (until > nowMs) next.set(instanceId, until);
        }
        next.set(latestRun.providerInstanceId, cooldownUntil);
        return next;
      });

      const excludedInstanceIds = collectTriedInstancesInChain(latestRun, runs);
      const providers = yield* providerRegistry.getProviders;
      const match = selectAutoSwitchSiblingAccount({
        currentInstanceId: latestRun.providerInstanceId,
        model: latestRun.modelSelection.model,
        providers,
        now: nowMs,
        settings: currentSettings,
        projectId: thread.projectId,
        excludedInstanceIds,
        cooldownUntilByInstance,
      });

      // Refresh the exhausted instance in the background so UI quota bars stay current.
      yield* providerRegistry
        .refreshInstance(latestRun.providerInstanceId)
        .pipe(Effect.ignore, Effect.forkDetach);

      if (match === null) {
        yield* Effect.logDebug("account auto-switch found no eligible sibling", {
          threadId,
          failedRunId,
          failedInstanceId: latestRun.providerInstanceId,
        });
        return;
      }

      yield* Effect.logInfo("account auto-switch switching provider instance", {
        threadId,
        failedRunId,
        fromInstanceId: latestRun.providerInstanceId,
        toInstanceId: match.instanceId,
        model: match.model,
      });

      // Omit manualContinuationOfRunId: switching accounts starts a new provider session with
      // context handoff, and ACP providers like Antigravity do not implement native session.resumeTurn.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(
          `server:account-auto-switch:${threadId}:${failedRunId}:${match.instanceId}`,
        ),
        messageId: MessageId.make(
          `account-auto-switch:${threadId}:${failedRunId}:${match.instanceId}`,
        ),
        threadId,
        modelSelection: {
          ...latestRun.modelSelection,
          instanceId: match.instanceId,
          model: match.model,
        },
        text: "Continue and complete the previous request.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      });
    },
    (effect, threadId, failedRunId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("account auto-switch skipped", { threadId, failedRunId, cause }),
        ),
      ),
  );

  const start = Effect.fn("AccountAutoSwitchService.start")(function* () {
    const handlers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "failed"
          ? FiberMap.run(
              handlers,
              event.threadId,
              handleFailedRun(event.threadId, event.payload.id),
            )
          : Effect.void,
      ),
    );
  });

  return { start, handleFailedRun };
});
