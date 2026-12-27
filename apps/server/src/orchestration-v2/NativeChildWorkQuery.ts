import {
  isProviderNativeSubagentThread,
  OrchestrationV2GetNativeChildWorkError,
  type OrchestrationV2GetNativeChildWorkInput,
  type OrchestrationV2GetNativeChildWorkResult,
  type OrchestrationV2GetSwarmStateInput,
  type OrchestrationV2GetSwarmStateResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { readAntigravityChildWork } from "../provider/acp/AntigravityChildWork.ts";
import { readAntigravitySwarmState } from "../provider/acp/AntigravitySwarmState.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** Reads what a provider-native subagent's children did, on demand. Other providers stream real child sessions. */
export class NativeChildWorkQuery extends Context.Service<
  NativeChildWorkQuery,
  {
    readonly getNativeChildWork: (
      input: OrchestrationV2GetNativeChildWorkInput,
    ) => Effect.Effect<
      OrchestrationV2GetNativeChildWorkResult,
      OrchestrationV2GetNativeChildWorkError
    >;
    readonly getSwarmState: (
      input: OrchestrationV2GetSwarmStateInput,
    ) => Effect.Effect<OrchestrationV2GetSwarmStateResult, OrchestrationV2GetNativeChildWorkError>;
  }
>()("t3/orchestration-v2/NativeChildWorkQuery") {}

const NO_CHILDREN: OrchestrationV2GetNativeChildWorkResult = { children: [] };
const NO_SWARM: OrchestrationV2GetSwarmStateResult = { swarm: null };

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const homeDirectory = yield* Effect.serviceOption(HostProcess.HomeDirectory);

  const getNativeChildWork = Effect.fn("NativeChildWorkQuery.getNativeChildWork")(
    function* (input: OrchestrationV2GetNativeChildWorkInput) {
      const { thread } = yield* threads.getThreadRecords(input.threadId, []);
      const parentThreadId = thread.lineage.parentThreadId;
      if (
        !isProviderNativeSubagentThread(thread) ||
        parentThreadId === null ||
        thread.forkedFrom?.type !== "node"
      ) {
        return NO_CHILDREN;
      }
      const subagentId = thread.forkedFrom.nodeId;
      const { subagents } = yield* threads.getThreadRecords(parentThreadId, ["subagents"]);
      const subagent = subagents.find(
        (candidate) => candidate.id === subagentId && candidate.childThreadId === thread.id,
      );
      const nativeTaskId = subagent?.nativeTaskRef?.nativeId;
      if (
        subagent?.driver !== "antigravity" ||
        subagent.origin !== "provider_native" ||
        subagent.runId === null ||
        !nativeTaskId
      ) {
        return NO_CHILDREN;
      }
      const others = subagents.filter(
        (candidate) =>
          candidate.id !== subagent.id &&
          candidate.driver === "antigravity" &&
          candidate.origin === "provider_native" &&
          candidate.providerInstanceId === subagent.providerInstanceId,
      );
      const { runs, providerThreads } = yield* threads.getThreadRecords(
        parentThreadId,
        ["runs", "providerThreads"],
        { runIds: [subagent.runId, ...others.flatMap((other) => other.runId ?? [])] },
      );
      const { attempts } = yield* threads.getThreadRecords(parentThreadId, ["attempts"], {
        attemptIds: runs.flatMap((run) => run.activeAttemptId ?? []),
      });
      const providerThreadOf = (runId: string | null) => {
        const providerThreadId = runs.find((run) => run.id === runId)?.providerThreadId;
        return providerThreads.find((candidate) => candidate.id === providerThreadId);
      };
      // Rollback moves the provider thread to a fresh session; a batch's records stay where it ran.
      const sessionOf = (runId: string | null) => {
        const attemptId = runs.find((run) => run.id === runId)?.activeAttemptId;
        return (
          attempts.find((attempt) => attempt.id === attemptId)?.nativeThreadId ??
          providerThreadOf(runId)?.nativeThreadRef?.nativeId
        );
      };
      const providerThread = providerThreadOf(subagent.runId);
      const rootSessionId = sessionOf(subagent.runId);
      if (!rootSessionId || providerThread?.providerInstanceId !== subagent.providerInstanceId) {
        return NO_CHILDREN;
      }
      const directories = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        subagent.providerInstanceId,
      ).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));
      const children = yield* readAntigravityChildWork({
        profileDirectory: directories.profile,
        rootSessionId,
        nativeTaskId,
        launch: { title: subagent.title, prompt: subagent.prompt },
        // Only batches from the same agent session can share its records.
        siblings: others.flatMap((other) => {
          const id = other.nativeTaskRef?.nativeId;
          return id && sessionOf(other.runId) === rootSessionId
            ? [{ nativeTaskId: id, title: other.title, prompt: other.prompt }]
            : [];
        }),
      });
      return { children };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetNativeChildWorkError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  const getSwarmState = Effect.fn("NativeChildWorkQuery.getSwarmState")(
    function* (input: OrchestrationV2GetSwarmStateInput) {
      const { thread, providerThreads, runs } = yield* threads.getThreadRecords(input.threadId, [
        "providerThreads",
        "runs",
      ]);
      const antigravityProviderThread =
        providerThreads.find(
          (candidate) =>
            candidate.id === thread.activeProviderThreadId && candidate.driver === "antigravity",
        ) ?? [...providerThreads].reverse().find((candidate) => candidate.driver === "antigravity");
      if (!antigravityProviderThread) {
        return NO_SWARM;
      }

      const relevantRuns = runs.filter(
        (run) => run.providerThreadId === antigravityProviderThread.id,
      );
      const attemptIds = relevantRuns.flatMap((run) => run.activeAttemptId ?? []);
      const { attempts } =
        attemptIds.length > 0
          ? yield* threads.getThreadRecords(input.threadId, ["attempts"], { attemptIds })
          : { attempts: [] };

      const sessionIds = new Set<string>();
      for (const attempt of [...attempts].reverse()) {
        if (attempt.nativeThreadId) sessionIds.add(attempt.nativeThreadId);
      }
      if (antigravityProviderThread.nativeThreadRef?.nativeId) {
        sessionIds.add(antigravityProviderThread.nativeThreadRef.nativeId);
      }
      if (sessionIds.size === 0) {
        return NO_SWARM;
      }

      const directories = yield* resolveAntigravityInstanceDirectories(
        stateDir,
        antigravityProviderThread.providerInstanceId,
      ).pipe(Effect.provideService(Digest.Digest, digest), Effect.provideService(Path.Path, path));

      const profileDirectories = new Set<string>();
      if (Option.isSome(serverSettings)) {
        const settings = yield* serverSettings.value.getSettings;
        const instanceEntry =
          settings.providerInstances[antigravityProviderThread.providerInstanceId];
        const rawConfig = instanceEntry?.config;
        const rawHomePath =
          rawConfig && typeof rawConfig === "object" && "homePath" in rawConfig
            ? (rawConfig as { readonly homePath?: unknown }).homePath
            : undefined;
        if (typeof rawHomePath === "string" && rawHomePath.trim().length > 0) {
          const home = Option.getOrElse(homeDirectory, () => "");
          profileDirectories.add(path.resolve(expandHomePath(rawHomePath.trim(), home)));
        }
      }
      profileDirectories.add(directories.profile);
      if (Option.isSome(homeDirectory) && homeDirectory.value.length > 0) {
        profileDirectories.add(path.resolve(homeDirectory.value, ".gemini"));
      }

      for (const profileDirectory of profileDirectories) {
        for (const rootSessionId of sessionIds) {
          const swarm = yield* readAntigravitySwarmState({
            profileDirectory,
            rootSessionId,
          });
          if (swarm !== null) {
            return { swarm };
          }
        }
      }
      return NO_SWARM;
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetNativeChildWorkError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return NativeChildWorkQuery.of({ getNativeChildWork, getSwarmState });
});

export const layer = Layer.effect(NativeChildWorkQuery, make);
