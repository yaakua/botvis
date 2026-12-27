/**
 * Build-time server extension API for UpComputer product features.
 * Keep this module light: feature packages import it, so it must not pull in `server.ts` or the CLI.
 */
export * from "./product/BotSyncBridge.ts";
export * from "./product/FeatureMigrations.ts";
export * from "./product/FeatureProjects.ts";
export * from "./product/HttpRouteContribution.ts";
export * from "./product/RpcContribution.ts";
export * from "./product/ServerProduct.ts";
export type { AnyProviderDriver, ProviderDriver } from "@t3tools/provider-core/server/driver";
export type { BuiltInDriversEnv } from "./provider/builtInDrivers.ts";
export { McpInvocationContext, hiddenFromOutsideClients } from "./mcp/McpInvocationContext.ts";
export * as McpToolAccess from "./mcp/McpToolAccess.ts";
export {
  McpToolExposure,
  registerToolSearchFilter,
  tokenizeSearchQuery,
  type ExternalSearchCandidate,
  type ExternalToolDescribeResult,
  type ExternalToolGateway,
} from "./mcp/McpToolExposure.ts";
export {
  ToolResultStore,
  make as makeToolResultStore,
  MAX_PREVIEW_ENVELOPE_BYTES,
  MAX_CACHED_RESULT_BYTES,
  MAX_ENV_CACHE_BYTES,
  RESULT_TTL_MS,
  type CallerResultScope,
} from "./mcp/ToolResultStore.ts";
export { resultToolkitRegistration, toolListVisibility } from "./mcp/McpHttpServer.ts";
export { PreviewAutomationBroker } from "./mcp/PreviewAutomationBroker.ts";
export { ServerEnvironment } from "./environment/ServerEnvironment.ts";
export { ProjectStoreV2 } from "./orchestration-v2/ProjectStore.ts";
export type {
  MemoryHistoryCursor,
  MemoryHistoryMessage,
} from "./orchestration-v2/memoryHistory.ts";
export {
  isActiveRun,
  latestActiveRun,
  ThreadManagementService,
} from "./orchestration-v2/ThreadManagementService.ts";
export { ProjectionMaintenanceV2 } from "./orchestration-v2/ProjectionMaintenance.ts";
export { DatabaseStorage } from "./persistence/DatabaseStorage.ts";
export { ProviderRegistry } from "./provider/ProviderRegistry.ts";
export { CodexInstallation } from "./provider/CodexInstallation.ts";
export {
  namesOrchestrationTool,
  registerOrchestrationInstructionsResolver,
} from "@t3tools/provider-core/server/orchestrationInstructions";
export { registerToolCallHintsResolver, type ToolCallHint } from "./provider/ToolCallHints.ts";
export {
  registerRestartContinuationGate,
  type RestartContinuationGate,
} from "./orchestration-v2/RestartContinuationGate.ts";
export { ServerSettingsService } from "./serverSettings.ts";
export { AnalyticsService, type TelemetryMilestone } from "./telemetry/AnalyticsService.ts";
export { registerHeartbeatCounts } from "./telemetry/HeartbeatCounts.ts";
export { registerTurnContextResolver, TurnContextRefusal } from "./orchestration-v2/TurnContext.ts";
export { registerThreadProjectMoveGate } from "./orchestration-v2/ThreadProjectMoveGate.ts";
export { forkParked } from "./serverActivation.ts";
export {
  UPCOMPUTER_PRODUCT_FLAGS,
  UPSTREAM_PRODUCT_FLAGS,
  type ProductFlags,
} from "@t3tools/shared/productFlags";
export * as HostProcess from "@t3tools/shared/HostProcess";
export { BackgroundNotices } from "./background/BackgroundNotices.ts";
export {
  registerStaticUiBundleProvider,
  resolveDynamicStaticUiBundle,
  bumpStaticUiBundleGeneration,
  type ActiveStaticUiBundle,
} from "./uiBundleRegistry.ts";
