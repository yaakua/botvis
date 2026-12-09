import {
  BackgroundActivityProfile,
  BackgroundActivityProfileSelection,
  ExecutionEnvironmentDescriptor,
  IdleCompactionMode,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreferenceFields = {
  defaultModelSelection: ServerSettings.fields.defaultModelSelection,
  fallbackModelSelection: ServerSettings.fields.fallbackModelSelection,
  textGenerationModelSelection: ServerSettings.fields.textGenerationModelSelection,
  defaultRuntimeMode: ServerSettings.fields.defaultRuntimeMode,
  defaultThreadEnvMode: ServerSettings.fields.defaultThreadEnvMode,
  newWorktreesStartFromOrigin: ServerSettings.fields.newWorktreesStartFromOrigin,
  worktreesDirectory: ServerSettings.fields.worktreesDirectory,
  worktreeSubmodules: ServerSettings.fields.worktreeSubmodules,
  fastWorktreeCheckout: ServerSettings.fields.fastWorktreeCheckout,
  defaultAutoPull: ServerSettings.fields.defaultAutoPull,
  addProjectBaseDirectory: ServerSettings.fields.addProjectBaseDirectory,
  ghqCloneLayout: ServerSettings.fields.ghqCloneLayout,
  responseStreamingMode: ServerSettings.fields.responseStreamingMode,
  enableProviderUpdateChecks: ServerSettings.fields.enableProviderUpdateChecks,
  continueThreadsAfterServerUpdate: ServerSettings.fields.continueThreadsAfterServerUpdate,
  promptInterruptedTasksOnRestart: ServerSettings.fields.promptInterruptedTasksOnRestart,
  keepAwakeWhileAgentsWork: ServerSettings.fields.keepAwakeWhileAgentsWork,
  wakeChatOnTaskCompletion: ServerSettings.fields.wakeChatOnTaskCompletion,
  idleCompaction: IdleCompactionMode,
  snoozeLimitedThreads: ServerSettings.fields.snoozeLimitedThreads,
  autoResumeLimitedThreads: ServerSettings.fields.autoResumeLimitedThreads,
  autoSwitchProviderAccounts: ServerSettings.fields.autoSwitchProviderAccounts,
  promptSuggestionsEnabled: ServerSettings.fields.promptSuggestionsEnabled,
  sidebarAutoSettleAfterDays: ServerSettings.fields.sidebarAutoSettleAfterDays,
  sidebarAutoSettleOnMerge: ServerSettings.fields.sidebarAutoSettleOnMerge,
  sidebarAutoSettleKeepPullRequests: ServerSettings.fields.sidebarAutoSettleKeepPullRequests,
  branchNamingMode: ServerSettings.fields.branchNamingMode,
  branchNamePrefix: ServerSettings.fields.branchNamePrefix,
  branchNameInstructions: ServerSettings.fields.branchNameInstructions,
  threadTitleInstructions: ServerSettings.fields.threadTitleInstructions,
  removeAgentCreditsOnMerge: ServerSettings.fields.removeAgentCreditsOnMerge,
  pullRequestMergeMethod: ServerSettings.fields.pullRequestMergeMethod,
  reviewGuidesEnabled: ServerSettings.fields.reviewGuidesEnabled,
  sourceControlWriterModelSelection: ServerSettings.fields.sourceControlWriterModelSelection,
  reviewGuideModelSelection: ServerSettings.fields.reviewGuideModelSelection,
  backgroundActivity: Schema.Struct({ profile: BackgroundActivityProfileSelection }),
  sourceControlWritingStyle: Schema.Struct({
    mode: Schema.String,
    followChangeRequestTemplates: Schema.Boolean,
    customInstructions: Schema.String,
    truncated: Schema.Boolean,
  }),
};
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};
const EnvironmentReadTool = Tool.make("t3_environment_read", {
  ...shared,
  description:
    "Read this server's identity and software preferences. Providers and models: `t3_provider_list` or `orchestrator_capabilities`.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({
    environmentId: ExecutionEnvironmentDescriptor.fields.environmentId,
    label: Schema.String,
    serverVersion: Schema.String,
    platform: ExecutionEnvironmentDescriptor.fields.platform,
    preferences: Schema.Struct(PreferenceFields),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const EnvironmentPreferencesTool = Tool.make("t3_environment_preferences_update", {
  ...shared,
  description:
    "Update environment-wide software preferences (models, runtime/worktree defaults, git/PR defaults, background activity, auto-settle). Live full-access or default caller thread only. Omitted fields are unchanged; `customInstructions: ''` clears it.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    defaultModelSelection: ServerSettingsPatch.fields.defaultModelSelection,
    fallbackModelSelection: ServerSettingsPatch.fields.fallbackModelSelection,
    textGenerationModelSelection: ServerSettingsPatch.fields.textGenerationModelSelection,
    defaultRuntimeMode: ServerSettingsPatch.fields.defaultRuntimeMode,
    defaultThreadEnvMode: ServerSettingsPatch.fields.defaultThreadEnvMode,
    newWorktreesStartFromOrigin: ServerSettingsPatch.fields.newWorktreesStartFromOrigin,
    worktreesDirectory: ServerSettingsPatch.fields.worktreesDirectory,
    worktreeSubmodules: ServerSettingsPatch.fields.worktreeSubmodules,
    fastWorktreeCheckout: ServerSettingsPatch.fields.fastWorktreeCheckout,
    defaultAutoPull: ServerSettingsPatch.fields.defaultAutoPull,
    addProjectBaseDirectory: ServerSettingsPatch.fields.addProjectBaseDirectory,
    ghqCloneLayout: ServerSettingsPatch.fields.ghqCloneLayout,
    responseStreamingMode: ServerSettingsPatch.fields.responseStreamingMode,
    enableProviderUpdateChecks: ServerSettingsPatch.fields.enableProviderUpdateChecks,
    continueThreadsAfterServerUpdate: ServerSettingsPatch.fields.continueThreadsAfterServerUpdate,
    promptInterruptedTasksOnRestart: ServerSettingsPatch.fields.promptInterruptedTasksOnRestart,
    keepAwakeWhileAgentsWork: ServerSettingsPatch.fields.keepAwakeWhileAgentsWork,
    wakeChatOnTaskCompletion: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Whether a chat's model takes a turn when the task runs it delegated all complete. False records them as a card instead, which saves tokens; blocked, failed and interrupted runs wake the chat either way.",
      }),
    ),
    idleCompaction: ServerSettingsPatch.fields.idleCompaction,
    snoozeLimitedThreads: ServerSettingsPatch.fields.snoozeLimitedThreads,
    autoResumeLimitedThreads: ServerSettingsPatch.fields.autoResumeLimitedThreads,
    autoSwitchProviderAccounts: ServerSettingsPatch.fields.autoSwitchProviderAccounts,
    promptSuggestionsEnabled: ServerSettingsPatch.fields.promptSuggestionsEnabled,
    sidebarAutoSettleAfterDays: ServerSettingsPatch.fields.sidebarAutoSettleAfterDays,
    sidebarAutoSettleOnMerge: ServerSettingsPatch.fields.sidebarAutoSettleOnMerge,
    sidebarAutoSettleKeepPullRequests: ServerSettingsPatch.fields.sidebarAutoSettleKeepPullRequests,
    branchNamingMode: ServerSettingsPatch.fields.branchNamingMode,
    branchNamePrefix: ServerSettingsPatch.fields.branchNamePrefix,
    branchNameInstructions: ServerSettingsPatch.fields.branchNameInstructions,
    threadTitleInstructions: ServerSettingsPatch.fields.threadTitleInstructions,
    removeAgentCreditsOnMerge: ServerSettingsPatch.fields.removeAgentCreditsOnMerge,
    pullRequestMergeMethod: ServerSettingsPatch.fields.pullRequestMergeMethod,
    reviewGuidesEnabled: ServerSettingsPatch.fields.reviewGuidesEnabled,
    sourceControlWriterModelSelection: ServerSettingsPatch.fields.sourceControlWriterModelSelection,
    reviewGuideModelSelection: ServerSettingsPatch.fields.reviewGuideModelSelection,
    backgroundActivity: Schema.optionalKey(Schema.Struct({ profile: BackgroundActivityProfile })),
    sourceControlWritingStyle: ServerSettingsPatch.fields.sourceControlWritingStyle,
  }),
  success: Schema.Struct(PreferenceFields),
}).annotate(Tool.Destructive, true);
export const EnvironmentToolkit = Toolkit.make(EnvironmentReadTool, EnvironmentPreferencesTool);
