import {
  ModelSelection,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProviderDiscoverLocalAccountsInput,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProviderAuthStatus,
  ServerProviderState,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { PROVIDER_SIGN_IN_TOOL_NAME } from "@t3tools/shared/providerSignIn";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderSignIn from "../../../provider/ProviderSignIn.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ProviderSummaryModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});

export const ProviderSummary = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  displayName: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  status: ServerProviderState,
  authStatus: ServerProviderAuthStatus,
  statusMessage: Schema.NullOr(Schema.String),
  models: Schema.Array(ProviderSummaryModel),
  customModels: Schema.Array(Schema.String),
  disabledModels: Schema.Array(Schema.String),
});

const DiscoveredLocalProviderAccountSummary = Schema.Struct({
  driver: ProviderDriverKind,
  source: Schema.optionalKey(TrimmedNonEmptyString),
  homePath: TrimmedNonEmptyString,
  displayPath: TrimmedNonEmptyString,
  suggestedLabel: TrimmedNonEmptyString,
  suggestedInstanceId: ProviderInstanceId,
  accountEmail: Schema.optionalKey(TrimmedNonEmptyString),
  apiBaseUrl: Schema.optionalKey(TrimmedNonEmptyString),
  maskedCredential: Schema.optionalKey(TrimmedNonEmptyString),
  authKind: Schema.optionalKey(TrimmedNonEmptyString),
  plan: Schema.optionalKey(TrimmedNonEmptyString),
  isDefaultHome: Schema.Boolean,
  alreadyConfigured: Schema.Boolean,
  existingInstanceId: Schema.optionalKey(ProviderInstanceId),
});

// Small models (OpenCode's free ones) pick tools by name and first sentence, so both say only the purpose.
const ProviderSignInTool = Tool.make(PROVIDER_SIGN_IN_TOOL_NAME, {
  description:
    "Sign the user in to a coding agent such as Claude Code, Codex, Grok or Antigravity. Shows the sign-in in this chat: a terminal with the sign-in command typed in, or the app's own sign-in. Call again after the user finishes: it reports whether the agent is signed in.",
  parameters: Schema.Struct({
    provider: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)).annotate({
      description: "The agent's provider id or name, such as claudeAgent, codex or grok.",
    }),
  }),
  success: ProviderSignIn.ProviderSignInResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProviderSignIn.ProviderSignIn,
  ],
})
  .annotate(Tool.Title, "Sign in to a coding agent")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProviderListTool = Tool.make("t3_provider_list", {
  description:
    "List all configured coding agent providers with readiness, auth status, models, and the global default model.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
  }),
  success: Schema.Struct({
    providers: Schema.Array(ProviderSummary),
    defaultModelSelection: Schema.NullOr(ModelSelection),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProviderRegistry.ProviderRegistry,
    ServerSettings.ServerSettingsService,
  ],
})
  .annotate(Tool.Title, "List coding agent providers")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const ProviderDiscoverLocalAccountsTool = Tool.make("t3_provider_discover_local_accounts", {
  description:
    "Discover already-authenticated local CLI profiles (~/.claude, ~/.codex, ~/.gemini, ~/.grok, Mirasim, Paseo, sibling installs) and report which are already configured vs ready to import with `t3_provider_configure`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...ProviderDiscoverLocalAccountsInput.fields,
  }),
  success: Schema.Struct({
    accounts: Schema.Array(DiscoveredLocalProviderAccountSummary),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerSettings.ServerSettingsService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Discover local provider accounts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const ProviderConfigureTool = Tool.make("t3_provider_configure", {
  description:
    "Add, enable, disable, or update a coding agent provider instance and optionally set `defaultModelSelection`. Live full-access or default caller thread only. Omitted fields stay unchanged.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    instanceId: ProviderInstanceId,
    driver: Schema.optionalKey(
      ProviderDriverKind.annotate({
        description:
          "Provider driver (such as claudeAgent, codex, opencode, cursor, grok, antigravity, kiro). Required when creating a new instance.",
      }),
    ),
    enabled: Schema.optionalKey(Schema.Boolean),
    displayName: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
    binaryPath: Schema.optionalKey(Schema.String),
    homePath: Schema.optionalKey(Schema.String),
    customModels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    disabledModels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    setDefaultModel: Schema.optionalKey(
      Schema.NullOr(TrimmedNonEmptyString).annotate({
        description:
          "Model slug on this provider instance to set as the global defaultModelSelection, or null to clear.",
      }),
    ),
  }),
  success: Schema.Struct({
    provider: ProviderSummary,
    defaultModelSelection: Schema.NullOr(ModelSelection),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    ProviderRegistry.ProviderRegistry,
    ServerSettings.ServerSettingsService,
  ],
})
  .annotate(Tool.Title, "Configure a coding agent provider")
  .annotate(Tool.Destructive, true);

export const ProviderToolkit = Toolkit.make(
  ProviderSignInTool,
  ProviderListTool,
  ProviderDiscoverLocalAccountsTool,
  ProviderConfigureTool,
);
