import {
  globalIdleCompaction,
  OrchestratorMcpFailure,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { EnvironmentToolkit } from "./tools.ts";

function settingsFailure(error: ServerSettingsError): OrchestratorMcpFailure {
  if (
    error.operation === "write-managed-setting" ||
    error.operation === "use-disallowed-provider"
  ) {
    return new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
  }
  return unavailable();
}

export function preferences(settings: ServerSettings) {
  const {
    defaultModelSelection,
    fallbackModelSelection,
    textGenerationModelSelection,
    defaultRuntimeMode,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    worktreesDirectory,
    worktreeSubmodules,
    fastWorktreeCheckout,
    defaultAutoPull,
    addProjectBaseDirectory,
    ghqCloneLayout,
    responseStreamingMode,
    enableProviderUpdateChecks,
    continueThreadsAfterServerUpdate,
    promptInterruptedTasksOnRestart,
    keepAwakeWhileAgentsWork,
    wakeChatOnTaskCompletion,
    snoozeLimitedThreads,
    autoResumeLimitedThreads,
    autoSwitchProviderAccounts,
    promptSuggestionsEnabled,
    sidebarAutoSettleAfterDays,
    sidebarAutoSettleOnMerge,
    sidebarAutoSettleKeepPullRequests,
    branchNamingMode,
    branchNamePrefix,
    branchNameInstructions,
    threadTitleInstructions,
    removeAgentCreditsOnMerge,
    pullRequestMergeMethod,
    reviewGuidesEnabled,
    sourceControlWriterModelSelection,
    reviewGuideModelSelection,
    backgroundActivity,
    sourceControlWritingStyle,
  } = settings;
  const characters = Array.from(sourceControlWritingStyle.customInstructions);
  return {
    defaultModelSelection,
    fallbackModelSelection,
    textGenerationModelSelection,
    defaultRuntimeMode,
    defaultThreadEnvMode,
    newWorktreesStartFromOrigin,
    worktreesDirectory,
    worktreeSubmodules,
    fastWorktreeCheckout,
    defaultAutoPull,
    addProjectBaseDirectory,
    ghqCloneLayout,
    responseStreamingMode,
    enableProviderUpdateChecks,
    continueThreadsAfterServerUpdate,
    promptInterruptedTasksOnRestart,
    keepAwakeWhileAgentsWork,
    wakeChatOnTaskCompletion,
    idleCompaction: globalIdleCompaction(settings),
    snoozeLimitedThreads,
    autoResumeLimitedThreads,
    autoSwitchProviderAccounts,
    promptSuggestionsEnabled,
    sidebarAutoSettleAfterDays,
    sidebarAutoSettleOnMerge,
    sidebarAutoSettleKeepPullRequests,
    branchNamingMode,
    branchNamePrefix,
    branchNameInstructions,
    threadTitleInstructions,
    removeAgentCreditsOnMerge,
    pullRequestMergeMethod,
    reviewGuidesEnabled,
    sourceControlWriterModelSelection,
    reviewGuideModelSelection,
    backgroundActivity: { profile: backgroundActivity.profile },
    sourceControlWritingStyle: {
      ...sourceControlWritingStyle,
      customInstructions: characters.slice(0, 4000).join(""),
      truncated: characters.length > 4000,
    },
  };
}
const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { ...context, descriptor, settings: yield* Settings.ServerSettingsService };
});
export const layer = McpToolAccess.toLayer(EnvironmentToolkit, {
  t3_environment_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { descriptor, settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        serverVersion: descriptor.serverVersion,
        platform: descriptor.platform,
        preferences: preferences(current),
      };
    }),
  ),
  t3_environment_preferences_update: McpToolAccess.writesEnvironment((patch, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const update = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        const { settings } = yield* access;
        return preferences(
          yield* settings.updateSettings(patch).pipe(Effect.mapError(settingsFailure)),
        );
      });
      return yield* scope.thread === undefined
        ? update
        : executor.withLock(scope.thread.threadId, update);
    }),
  ),
});
