import type { ReadLaterSyncInput, ReadLaterSyncResult } from "@t3tools/contracts";
import { normalizeStoreAppRef } from "@t3tools/client-runtime/bot-store";
import type { ChatAttachment } from "@t3tools/contracts";
import {
  sanitizeBotCapabilityModelOverrides,
  type AccountLease,
  AgentAccount,
  ApprovalRequest,
  AssetHubAsset,
  AssetHubAssetCategory,
  AssetHubAssetStatus,
  AssetHubContentPackage,
  AssetHubMediaType,
  AssetHubPackageAssetRole,
  AssetHubPackageStatus,
  AssetHubPlatform,
  AssetHubProject,
  AssetHubProjectType,
  AssetHubPublishRecord,
  AssetHubReviewDecision,
  AssetHubScope,
  DistributionAccountBinding,
  DistributionAnalyticsGrant,
  DistributionDashboardSummary,
  DistributionFlagsMap,
  DistributionMetricSnapshot,
  DistributionOperationsDigest,
  DistributionPlan,
  DistributionPlatform,
  DistributionPlatformFlags,
  AssembledBotContext,
  AuditRecord,
  BackupBundle,
  BatchTaskAction,
  BatchTaskResult,
  BotAssetCreateInput,
  BotAssetListFilter,
  BotAssetRecord,
  BotAssetRelayInput,
  BotAssetRelayResult,
  BotAssetUpdatePatch,
  BotAppInstallChannel,
  BotChoiceSelectionMode,
  ChatGptDotBindingWithRuntime,
  ChatGptDotMessagesResponse,
  ChatGptDotStatusResponse,
  CreateChatGptDotBindingInput,
  ForwardToChatGptDotInput,
  ForwardToChatGptDotResult,
  SendChatGptDotMessageInput,
  UpdateChatGptDotBindingInput,
  BotFormCard,
  BotvisModelPricingTable,
  BotPackCapabilitySlotProbe,
  BotPackCapabilitySlotSpec,
  BotPackFileBundle,
  BotPackInstallInput,
  BotPackInstallResult,
  BotPackLockRecord,
  BotPackManifestV2,
  BotPackPreflightReport,
  BotPackPreviewResult,
  BotPackSanitizePreviewInput,
  BotPackSanitizePreviewResult,
  BotPackSmokeTestResult,
  BotPackUninstallInput,
  BotPackUninstallPlan,
  BotPackUninstallResult,
  BotPackUpdateApplyInput,
  BotPackUpdateApplyResult,
  BotPackUpdatePlan,
  BotvisBridgeAction,
  BotvisBridgeResponseMessage,
  BusinessDatabaseBackupRecord,
  BusinessDatabaseStatus,
  ManagedSystem,
  ManagedSystemLogEntry,
  ManagedSystemMcpAccessPolicy,
  ManagedSystemMcpTool,
  ManagedSystemReleaseMetadata,
  ManagedSystemReleaseResult,
  ManagedSystemRepoDiff,
  ManagedSystemRepoDirtyStatus,
  ManagedSystemStack,
  ManagedSystemStandaloneExportResult,
  ManagedSystemSyncUpstreamResult,
  ManagedSystemUpgradeDecisionChoice,
  ManagedSystemUpgradeSession,
  OsBotPackInstallResult,
  RunStreamEvent,
  RunStreamResumeSnapshot,
  UiBundleState,
  CloudBotStoreListResult,
  CloudBotStoreListing,
  CloudBotStorePublishInput,
  CloudBotStorePullResult,
  CloudBotStoreUpdateInput,
  CloudBotStoreVersion,
  FeishuConnectorConfig,
  FeishuConnectorConfigPatch,
  FeishuSyncAssetResult,
  BotvisAccountState,
  BotvisAccountUsageQuery,
  BotvisAccountUsageResponse,
  BotvisBillingCatalog,
  BotvisBillingCheckoutInput,
  BotvisBillingCheckoutResult,
  BotvisBillingOrderStatus,
  BotvisByokSlotConfig,
  BotvisCapabilityCatalog,
  BotvisCapabilityChannelMode,
  BotvisCapabilityCode,
  BotvisCapabilityConfigMap,
  BotvisCapabilityInvokeRequest,
  BotvisCapabilityInvokeResponse,
  BotvisCliCredentialsResult,
  BotvisFeedbackCreateInput,
  BotvisFeedbackItem,
  BotvisFeedbackListResult,
  BotvisFeedbackReply,
  BotvisOAuthStartResponse,
  BotvisOfficialClaudeSetupResult,
  BotvisOfficialClaudeStatus,
  BotvisOfficialCodexSetupResult,
  BotvisOfficialCodexStatus,
  BotvisOnboardingState,
  BotvisWechatQrPollResponse,
  BotvisWechatQrStartResponse,
  GetTokenConfigureInput,
  GetTokenConfigureResult,
  GetTokenIntegrationStatus,
  GetTokenTestInput,
  GetTokenTestResult,
  BotMemoryCategory,
  BotMemoryEntry,
  BotMemoryPolicy,
  BotMemoryRecallMode,
  BotMemoryScope,
  BotMemoryStatus,
  BotProfile,
  BotProjectExecutionMode,
  BotProjectScope,
  BotSidebarAppearancePatch,
  BotSidebarLayout,
  BotSidebarPreferences,
  BotSkill,
  BotStarterPrompt,
  BotTemplate,
  BotTemplateDependencyCheckResult,
  BotTemplateDependencyInstallResult,
  BotTemplateInstallResult,
  ConflictResolutionChoice,
  CodexAudioGenStatus,
  ContextConflict,
  Conversation,
  ConversationMaintenanceReport,
  ConversationMaintenanceStatus,
  ConversationMessage,
  ConversationScope,
  CreateCustomMcpConnectorInput,
  DomainEvent,
  DynamicExecutorSpec,
  ExternalDataDirStatus,
  LocalAssetHubStatus,
  ManagedConnectorAction,
  ManagedMcpConnectorSummary,
  McpConnectorItem,
  McpConnectorSourceActionResult,
  McpConnectorSourceTarget,
  McpConnectorsInventoryResponse,
  McpConnectorsOrganizeApplyResult,
  McpConnectorsOrganizePlan,
  McpConnectorsRepairSettings,
  McpMigrationApplyItemInput,
  McpMigrationApplyResponse,
  McpMigrationPreviewResponse,
  McpOrganizeOperation,
  UpdateCodexAudioGenSettingsInput,
  UpdateCustomMcpConnectorInput,
  UpdateLocalAssetHubSettingsInput,
  HandoffRecord,
  InboxTask,
  InboxTaskPriority,
  ResolveInboxProposalInput,
  ResolveInboxProposalResponse,
  MemoryEntityLink,
  MemoryEntityLinkRole,
  MemoryHistoryOptimizationStatus,
  MemoryProposal,
  MemoryProposalAction,
  MemoryProposalStatus,
  MemoryProposalTargetScope,
  MigrationAssetBundle,
  MigrationImportReport,
  OntologyEntity,
  OntologyEntityDetail,
  OntologyEntityKind,
  OntologyEntityRefType,
  OntologyGraphSnapshot,
  OntologyOrigin,
  OntologyRelation,
  OntologyRelationType,
  PermissionMode,
  ProactiveAssistantConfigPatch,
  ProactiveAssistantSnapshot,
  ProactiveCategory,
  ProactiveOpenLoop,
  ProactiveOpenLoopCreateInput,
  ProactiveOpenLoopKind,
  ProactiveOpenLoopStatus,
  ProactiveOpenLoopUpdatePatch,
  ProactiveSuggestion,
  ProactiveSuggestionStatus,
  ResolveProactiveSuggestionInput,
  RunProactiveAnalysisInput,
  RunProactiveAnalysisResult,
  ProjectCandidate,
  ProjectHealthObservation,
  ProjectInstance,
  ProjectKind,
  ProjectRootGroup,
  ProjectStatus,
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandProposalItem,
  QuickCommandProposalStatus,
  QuickCommandRun,
  QuickCommandScope,
  QuickCommandSource,
  QuotaSnapshot,
  RestoreReport,
  RoutePlan,
  Run,
  KeychainDiscoverResult,
  KeychainImportInput,
  ScanCheckpoint,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleNotifyPolicy,
  ScheduleOccurrence,
  ScheduleProjectScopeMode,
  SecretAccessLog,
  SecretKind,
  SecretMetadata,
  SecretScope,
  SessionBackgroundRun,
  SessionBackgroundTriggeredBy,
  Task,
  TaskProjectLink,
  TaskStatus,
  ThreadBotvisContextResponse,
  ThreadTurnEnrichment,
  TimelineEntry,
  VaultExportEnvelope,
  VaultImportFormat,
  VaultImportPreview,
  VaultImportResult,
  AppAnalyticsRange,
  AppDiagnosticIncidentSummary,
  AppDiagnosticPreviewSnapshot,
  AppDiagnosticReceiptRecord,
  AppErrorSource,
  AppIssueSeverity,
  AppIssueStatus,
  AppTelemetryPrivacyState,
  DeveloperAppAnalyticsResponse,
  DeveloperAppVersionsResponse,
  DeveloperAppWorkspaceStatus,
  DeveloperErrorReportSample,
  DeveloperIssueDetailResponse,
  DeveloperIssuePatchInput,
  DeveloperIssuesListResponse,
  DeveloperOverviewResponse,
  DeveloperWorkspaceBundlePreview,
  DeveloperWorkspaceCheckoutInput,
  DeveloperWorkspaceCheckoutResult,
  DeveloperWorkspaceRelinkInput,
  DeveloperWorkspaceRelinkResult,
  DeveloperWorkspaceSyncInput,
  DeveloperWorkspaceSyncResult,
  InstallLocalDevAppInput,
  InstallLocalDevAppResult,
  SandboxEnvironmentInstance,
  SandboxRuntimeBannerInfo,
  SideloadSandboxAppInput,
  SideloadSandboxAppResult,
  StartSandboxEnvironmentInput,
  UninstallLocalDevAppResult,
  VaultImportStrategy,
} from "@botvis/contracts";

export type {
  BotCapabilityModelOverrides,
  BotPackCapabilitySlotProbe,
  BotvisAccountState,
  BotvisAccountUsageQuery,
  BotvisAccountUsageResponse,
  BotvisBillingCatalog,
  BotvisCapabilityCatalog,
  BotvisCapabilityConfigMap,
  McpConfigAutoRepairRecord,
  McpConfigRepairIssue,
  McpConnectorSourceActionResult,
  McpConnectorSourceTarget,
  McpConnectorsInventoryResponse,
  McpConnectorsOrganizeApplyResult,
  McpConnectorsOrganizePlan,
  McpConnectorsRepairSettings,
  McpOrganizeOperation,
} from "@botvis/contracts";

import { BOTVIS_HTTP_BASE_PATH, BOTVIS_HTTP_ROUTES } from "./contracts.ts";

import { validateCredentialRef } from "./security.ts";
import { sortInboxTasks } from "./sorting.ts";

export const BOTVIS_EVENTS_STREAM_PATH = `${BOTVIS_HTTP_BASE_PATH}/events/stream` as const;

export type BotvisSseStatus = "connected" | "connecting" | "offline";

export interface BotvisSseSubscription {
  readonly close: () => void;
}

export interface BotvisApiError extends Error {
  status?: number | undefined;
  isOffline?: boolean | undefined;
  code?: string | undefined;
}

export interface BotRosterItem extends BotProfile {
  readonly unread: number;
  readonly needsAction: number;
  readonly approvals: number;
  readonly pendingConfirmations?: number | undefined;
  readonly pendingConfirmationConversationIds?: ReadonlyArray<string> | undefined;
  readonly running: number;
  readonly waiting: number;
  readonly lastRunStatus: string | null;
  readonly lastMessagePreview?: string | null | undefined;
  readonly lastMessageAt?: string | null | undefined;
  readonly lastCompletedAt?: string | null | undefined;
  readonly lastReadAt?: string | null | undefined;
  readonly hasUnreadCompletion?: boolean | undefined;
}

export interface BotActivityResponse {
  readonly bot: BotRosterItem | null;
  readonly tasks: Task[];
  readonly runs: Run[];
  readonly approvals: ApprovalRequest[];
  readonly conversations: Conversation[];
  readonly memories: BotMemoryEntry[];
  readonly skills: BotSkill[];
  readonly proposals: MemoryProposal[];
  readonly schedules: Schedule[];
  readonly managedProjects: ProjectInstance[];
}

export interface BotProjectsResponse {
  readonly botId: string;
  readonly projectScope: BotProjectScope;
  readonly projects: ProjectInstance[];
}

export interface BotUpsertInput {
  readonly name: string;
  readonly description?: string | undefined;
  readonly instructions?: string | undefined;
  readonly localOverride?: string | undefined;
  readonly enabledConnectorSlots?: string[] | undefined;
  readonly connectorBindings?: BotProfile["connectorBindings"] | undefined;
  readonly capabilityModelOverrides?: BotProfile["capabilityModelOverrides"] | undefined;
  readonly chatIntro?: string | null | undefined;
  readonly starterPrompts?: BotStarterPrompt[] | undefined;
  readonly customRoleLabel?: string | null | undefined;
  readonly avatar?: string | null | undefined;
  readonly enabled?: boolean | undefined;
  readonly role?: BotProfile["role"] | undefined;
  readonly projectScope?: BotProjectScope | undefined;
  readonly skillIds?: string[] | undefined;
  readonly memoryPolicy?: BotMemoryPolicy | undefined;
  readonly defaultInstanceId?: string | null | undefined;
  readonly defaultProvider?: string | null | undefined;
  readonly defaultModel?: string | null | undefined;
  readonly defaultModelOptions?: BotProfile["defaultModelOptions"];
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly permissionMode?: PermissionMode | "" | null | undefined;
  readonly toolWhitelist?: string[] | undefined;
  readonly tags?: string[] | undefined;
  readonly capabilities?: string[] | undefined;
  readonly tapFirstInteractive?: boolean | undefined;
  readonly autoOnboard?: boolean | undefined;
  readonly locale?: "zh" | "en" | undefined;
}

export interface ResolveMemoryProposalRequest {
  readonly decision: "accept" | "reject" | "edit";
  readonly editedContent?: string | undefined;
  readonly editedSummary?: string | undefined;
  readonly editedSkillName?: string | undefined;
  readonly editedCategory?: BotMemoryCategory | undefined;
  readonly editedRecallMode?: BotMemoryRecallMode | undefined;
  readonly editedTargetScope?: MemoryProposalTargetScope | undefined;
  readonly editedTargetProjectId?: string | null | undefined;
}

export interface ResolveMemoryProposalResponse {
  readonly proposal: MemoryProposal;
  readonly memory: BotMemoryEntry | null;
  readonly skill: BotSkill | null;
}

export interface GlobalMemoriesResponse {
  readonly memories: BotMemoryEntry[];
  readonly proposals: MemoryProposal[];
}

export interface PromoteMemoryResponse {
  readonly memory: BotMemoryEntry | null;
  readonly proposal: MemoryProposal | null;
}

export interface OntologyDiscoverResponse {
  readonly synced?:
    | { readonly entitiesSynced: number; readonly relationsSynced: number }
    | undefined;
  readonly discoveredEntities?: number | undefined;
  readonly discoveredRelations?: number | undefined;
  readonly graph: OntologyGraphSnapshot;
}

export interface OntologySessionLinkInput {
  readonly sourceConversationId?: string | undefined;
  readonly targetConversationId?: string | undefined;
  readonly relationType?: "continues" | "supersedes" | "references" | undefined;
  readonly label?: string | undefined;
  readonly sourceRef?: string | null | undefined;
  readonly conversationId?: string | undefined;
  readonly botId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly continuesConversationId?: string | null | undefined;
  readonly memoryId?: string | null | undefined;
}

export interface OntologySessionLinkResponse {
  readonly relation?: OntologyRelation | undefined;
  readonly conversationEntity?: OntologyEntity | undefined;
  readonly decisionEntity?: OntologyEntity | undefined;
  readonly relations?: OntologyRelation[] | undefined;
}

export interface ResolveConflictResponse {
  readonly ok: boolean;
  readonly choice: ConflictResolutionChoice;
  readonly updatedMemory: BotMemoryEntry | null;
  readonly updatedSkill: BotSkill | null;
}

export interface ScheduleTriggerResponse {
  readonly occurrence?: ScheduleOccurrence | undefined;
  readonly task?: Task | undefined;
  readonly rootTask?: Task | undefined;
  readonly childTasks?: Task[] | undefined;
  readonly resolvedProjectIds?: string[] | undefined;
  readonly contextSummary?: string | null | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly skipped?: boolean | undefined;
}

export interface ScheduleAiRefinePatch {
  readonly name?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly promptTemplate?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface ScheduleAiRefineResponse {
  readonly reply: string;
  readonly summary: string | null;
  readonly patch: ScheduleAiRefinePatch;
  readonly modelLabel?: string | null | undefined;
}

export interface VaultExportResponse {
  readonly filename: string;
  readonly envelope: VaultExportEnvelope;
}

export interface MigrationExportResponse {
  readonly filename: string;
  readonly bundle: MigrationAssetBundle;
}

export interface BotvisProviderInfo {
  readonly id: string;
  readonly name: string;
  readonly kind?: string;
  readonly available: boolean;
  readonly authenticated?: boolean;
  readonly installed?: boolean;
  readonly models: string[];
  readonly capabilities?: string[];
  readonly source?: "upcomputer" | "botvis";
  readonly detail?: string | null;
}

export interface ProjectDetailResponse {
  readonly project: ProjectInstance;
  readonly healthObservations: ProjectHealthObservation[];
  readonly tasks: InboxTask[];
  readonly sessions: ProjectSessionRecord[];
}

export interface ProjectSessionRecord {
  readonly id: string;
  readonly title: string;
  readonly scope: ConversationScope;
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly updatedAt: string;
  readonly createdAt?: string;
  readonly messageCount?: number;
  readonly taskCount?: number;
}

export interface TaskDetailResponse {
  readonly task: InboxTask;
  readonly parentTask: Task | null;
  readonly childTasks: Task[];
  readonly linkedProjects: Array<TaskProjectLink & { readonly project?: ProjectInstance | null }>;
  readonly runs: Run[];
  readonly handoffs: HandoffRecord[];
  readonly approvals: ApprovalRequest[];
  readonly timeline: TimelineEntry[];
}

export interface ConversationMessageResult {
  readonly message: ConversationMessage;
  readonly reply?: ConversationMessage | null;
  readonly replies?: ConversationMessage[];
  readonly routePlan?: RoutePlan | null;
  readonly task?: Task | null;
  readonly childTasks?: Task[];
  readonly run?: Run | null;
  readonly autoRecordedMemories?: BotMemoryEntry[];
  readonly memoryProposals?: MemoryProposal[];
  readonly conflicts?: ContextConflict[];
  readonly timeline?: ConversationMessage[];
}

export interface UsageSummaryResponse {
  readonly totalRuns: number;
  readonly activeLeasesCount: number;
  readonly estimatedCostTotal: number;
  readonly accounts: AgentAccount[];
  readonly leases: AccountLease[];
  readonly quotaSnapshots: QuotaSnapshot[];
  readonly byProvider: Array<{
    readonly provider: string;
    readonly accountCount: number;
    readonly activeLeases: number;
    readonly runCount: number;
  }>;
}

export interface ProjectionsRebuildResponse {
  readonly ok: boolean;
  readonly replayedEvents: number;
  readonly message?: string;
  readonly counts?: Record<string, unknown>;
}

export interface BotvisNotificationItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly message: string;
  readonly taskId?: string | null;
  readonly approvalId?: string | null;
  readonly createdAt: string;
  readonly read?: boolean;
}

export interface ListQuickCommandsFilter {
  readonly scope?: QuickCommandScope | undefined;
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly botId?: string | undefined;
  readonly query?: string | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly runningOnly?: boolean | undefined;
}

export interface ListQuickCommandsResponse {
  readonly commands: QuickCommand[];
  readonly activeRuns: QuickCommandRun[];
}

export interface CreateQuickCommandInput {
  readonly scope: QuickCommandScope;
  readonly projectId?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly command: string;
  readonly cwd?: string | null | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly longRunning?: boolean | undefined;
  readonly confirmBeforeRun?: boolean | undefined;
  readonly source?: QuickCommandSource | undefined;
  readonly sourceConversationId?: string | null | undefined;
  readonly sourceThreadId?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly sortOrder?: number | undefined;
}

export interface UpdateQuickCommandInput {
  readonly projectId?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly command?: string | undefined;
  readonly cwd?: string | null | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly longRunning?: boolean | undefined;
  readonly confirmBeforeRun?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly sortOrder?: number | undefined;
}

export interface RunQuickCommandResponse {
  readonly run: QuickCommandRun;
  readonly command: QuickCommand;
}

export interface QuickCommandRunLogsResponse {
  readonly run: QuickCommandRun;
  readonly runId: string;
  readonly content: string;
  readonly offset: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly hasMore: boolean;
}

export interface ListQuickCommandProposalsFilter {
  readonly scope?: QuickCommandScope | undefined;
  readonly botId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly status?: QuickCommandProposalStatus | undefined;
}

export interface ResolveQuickCommandProposalInput {
  readonly decision: "confirm" | "dismiss";
  readonly selectedIndexes?: ReadonlyArray<number> | undefined;
  readonly items?: ReadonlyArray<QuickCommandProposalItem> | undefined;
}

export interface ResolveQuickCommandProposalResponse {
  readonly proposal: QuickCommandProposal;
  readonly commands: QuickCommand[];
  readonly message?: ConversationMessage | null | undefined;
}

export interface QuickCommandStreamSnapshotEvent {
  readonly type: "snapshot";
  readonly run: QuickCommandRun;
  readonly content: string;
  readonly offset: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface QuickCommandStreamChunkEvent {
  readonly type: "chunk";
  readonly seq?: number | undefined;
  readonly text: string;
  readonly offset: number;
}

export interface QuickCommandStreamExitEvent {
  readonly type: "exit";
  readonly run: QuickCommandRun;
}

export interface StreamQuickCommandRunLogsHandlers {
  readonly onSnapshot?: ((event: QuickCommandStreamSnapshotEvent) => void) | undefined;
  readonly onChunk?: ((event: QuickCommandStreamChunkEvent) => void) | undefined;
  readonly onExit?: ((event: QuickCommandStreamExitEvent) => void) | undefined;
  readonly onError?: ((error: BotvisApiError) => void) | undefined;
}

export interface EnsureConversationThreadResponse {
  readonly conversation?: Conversation | undefined;
  readonly conversationId: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly created: boolean;
}

export interface DispatchThreadMentionInput {
  readonly targetType?: "bot" | "project" | undefined;
  readonly botId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly title?: string | undefined;
  readonly prompt: string;
  readonly executionMode?: BotProjectExecutionMode | undefined;
  readonly requireConfirmation?: boolean | undefined;
}

export interface DispatchThreadMentionBotResponse {
  readonly kind: "bot";
  readonly ok: true;
  readonly taskId: string;
  readonly botId: string;
  readonly botName: string;
  readonly conversationId: string;
  readonly threadId: string;
  readonly projectIds: string[];
  readonly launched: boolean;
}

export interface DispatchThreadMentionProjectConfirmationResponse {
  readonly kind: "project";
  readonly ok: true;
  readonly awaitingConfirmation: true;
  readonly conversationId: string | null;
  readonly threadId?: string | undefined;
  readonly messageId: string;
  readonly executionMode: BotProjectExecutionMode;
  readonly selectionMode: BotChoiceSelectionMode;
  readonly projects: Array<{ readonly id: string; readonly name: string }>;
  readonly note: string;
}

export interface DispatchThreadMentionProjectLaunchedResponse {
  readonly kind: "project";
  readonly ok: true;
  readonly awaitingConfirmation: false;
  readonly taskId: string;
  readonly childTaskIds: string[];
  readonly executionMode: BotProjectExecutionMode;
  readonly projects: Array<{ readonly id: string; readonly name: string }>;
  readonly launchedCount: number;
}

export type DispatchThreadMentionResponse =
  | DispatchThreadMentionBotResponse
  | DispatchThreadMentionProjectConfirmationResponse
  | DispatchThreadMentionProjectLaunchedResponse;

export interface ResolveThreadProjectActionInput {
  readonly messageId: string;
  readonly decision: "confirm" | "cancel";
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly executionMode?: BotProjectExecutionMode | undefined;
}

export interface ResolveThreadProjectActionResponse {
  readonly message?: ConversationMessage | undefined;
  readonly enrichment: ThreadTurnEnrichment;
  readonly task: Task | null;
  readonly childTasks: Task[];
  readonly targetConversation: Conversation | null;
}

export interface ListBackgroundRunsFilter {
  readonly scope?: QuickCommandScope | undefined;
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly botId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly threadId?: string | undefined;
}

export interface StartBackgroundRunInput {
  readonly label?: string | null | undefined;
  readonly scope: QuickCommandScope;
  readonly projectId?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly command: string;
  readonly cwd?: string | null | undefined;
  readonly triggeredBy?: SessionBackgroundTriggeredBy | undefined;
}

export interface BackgroundRunLogsResponse {
  readonly run: SessionBackgroundRun;
  readonly runId: string;
  readonly content: string;
  readonly offset: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly hasMore: boolean;
}

export interface BackgroundRunStreamSnapshotEvent {
  readonly type: "snapshot";
  readonly run: SessionBackgroundRun;
  readonly content: string;
  readonly offset: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface BackgroundRunStreamExitEvent {
  readonly type: "exit";
  readonly run: SessionBackgroundRun;
}

export interface StreamBackgroundRunLogsHandlers {
  readonly onSnapshot?: ((event: BackgroundRunStreamSnapshotEvent) => void) | undefined;
  readonly onChunk?: ((event: QuickCommandStreamChunkEvent) => void) | undefined;
  readonly onExit?: ((event: BackgroundRunStreamExitEvent) => void) | undefined;
  readonly onError?: ((error: BotvisApiError) => void) | undefined;
}

export interface BotvisApiClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly idempotencyKeyFactory?: () => string;
  readonly headers?: () => Record<string, string>;
  readonly mediaAuthToken?: string | null | undefined;
}

export function fillRoute(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/:([A-Za-z0-9_]+)/g, (_match, key: string) => {
    const value = params[key];
    if (value === undefined) {
      throw new Error(`Missing route param ':${key}' for '${template}'`);
    }
    return encodeURIComponent(value);
  });
}

function defaultIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    // @effect-diagnostics-next-line cryptoRandomUUID:off
    return crypto.randomUUID();
  }
  return `botvis-idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createApiError(message: string, status?: number, isOffline = false): BotvisApiError {
  const err = new Error(message) as BotvisApiError;
  err.status = status;
  err.isOffline = isOffline;
  return err;
}

function toQueryString(
  params?: Readonly<Record<string, string | number | boolean | null | undefined>>,
): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

function unwrapArray<T>(raw: unknown, ...keys: string[]): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
    }
    if (Array.isArray(record.items)) return record.items as T[];
    if (Array.isArray(record.data)) return record.data as T[];
  }
  return [];
}

const DEFAULT_MEMORY_POLICY: BotMemoryPolicy = {
  autoRecordRoutineFacts: true,
  confirmOnConflictUpdate: false,
  confirmOnForget: true,
  confirmOnCrossProjectPromote: true,
  inheritGlobalMemory: true,
  shareProjectMemory: true,
};

function normalizeProjectScope(raw: unknown): BotProjectScope {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const mode =
      obj.mode === "all" || obj.mode === "filter" || obj.mode === "explicit" ? obj.mode : "all";
    return {
      mode,
      rootGroupIds: Array.isArray(obj.rootGroupIds) ? obj.rootGroupIds.map(String) : undefined,
      tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
      projectIds: Array.isArray(obj.projectIds) ? obj.projectIds.map(String) : undefined,
      excludeProjectIds: Array.isArray(obj.excludeProjectIds)
        ? obj.excludeProjectIds.map(String)
        : undefined,
    };
  }
  return { mode: "all" };
}

function normalizeMemoryPolicy(raw: unknown): BotMemoryPolicy {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    return {
      autoRecordRoutineFacts:
        obj.autoRecordRoutineFacts === undefined ? true : Boolean(obj.autoRecordRoutineFacts),
      confirmOnConflictUpdate:
        obj.confirmOnConflictUpdate === undefined ? false : Boolean(obj.confirmOnConflictUpdate),
      confirmOnForget: obj.confirmOnForget === undefined ? true : Boolean(obj.confirmOnForget),
      confirmOnCrossProjectPromote:
        obj.confirmOnCrossProjectPromote === undefined
          ? true
          : Boolean(obj.confirmOnCrossProjectPromote),
      inheritGlobalMemory:
        obj.inheritGlobalMemory === undefined ? true : Boolean(obj.inheritGlobalMemory),
      shareProjectMemory:
        obj.shareProjectMemory === undefined ? true : Boolean(obj.shareProjectMemory),
    };
  }
  return { ...DEFAULT_MEMORY_POLICY };
}

function normalizeBotStarterPrompts(raw: unknown): BotStarterPrompt[] {
  if (!Array.isArray(raw)) return [];
  const prompts: BotStarterPrompt[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
    if (!label || !prompt) continue;
    prompts.push({ label, prompt });
    if (prompts.length >= 4) break;
  }
  return prompts;
}

function normalizeBotRosterItem(raw: Record<string, unknown>, idx = 0): BotRosterItem {
  const roleCandidate = typeof raw.role === "string" ? raw.role : undefined;
  const role: BotProfile["role"] =
    roleCandidate === "supervisor" ||
    roleCandidate === "domain" ||
    roleCandidate === "worker" ||
    roleCandidate === "reviewer" ||
    roleCandidate === "observer"
      ? roleCandidate
      : undefined;

  const defaultInstanceId =
    typeof raw.defaultInstanceId === "string" && raw.defaultInstanceId.trim()
      ? raw.defaultInstanceId.trim()
      : null;
  const defaultProvider =
    typeof raw.defaultProvider === "string" && raw.defaultProvider.trim()
      ? raw.defaultProvider.trim()
      : typeof raw.provider === "string" && raw.provider.trim()
        ? raw.provider.trim()
        : undefined;
  const defaultModel =
    typeof raw.defaultModel === "string" && raw.defaultModel.trim()
      ? raw.defaultModel.trim()
      : typeof raw.model === "string" && raw.model.trim()
        ? raw.model.trim()
        : undefined;
  const defaultModelOptions = Array.isArray(raw.defaultModelOptions)
    ? raw.defaultModelOptions.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const record = item as { id?: unknown; value?: unknown };
        const id = typeof record.id === "string" ? record.id.trim() : "";
        const value = record.value;
        if (!id || (typeof value !== "string" && typeof value !== "boolean")) return [];
        return [{ id, value }];
      })
    : undefined;

  return {
    id: String(raw.id ?? `bot-${idx}`),
    name: String(raw.name ?? raw.id ?? "Bot"),
    role,
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    avatar: typeof raw.avatar === "string" ? raw.avatar : null,
    description: typeof raw.description === "string" ? raw.description : undefined,
    instructions: typeof raw.instructions === "string" ? raw.instructions : undefined,
    localOverride: typeof raw.localOverride === "string" ? raw.localOverride : undefined,
    storeApp: normalizeStoreAppRef(raw.storeApp),
    ...(raw.uiSurface && typeof raw.uiSurface === "object" && !Array.isArray(raw.uiSurface)
      ? { uiSurface: raw.uiSurface as NonNullable<BotProfile["uiSurface"]> }
      : {}),
    packInstanceId: typeof raw.packInstanceId === "string" ? raw.packInstanceId : null,
    packLogicalKey: typeof raw.packLogicalKey === "string" ? raw.packLogicalKey : null,
    packUpstreamRemoved: Boolean(raw.packUpstreamRemoved),
    protectionMode: raw.protectionMode === "store_protected" ? "store_protected" : "local_share",
    ...(raw.appInstallChannel === "store_prod" || raw.appInstallChannel === "dev_local"
      ? { appInstallChannel: raw.appInstallChannel as BotAppInstallChannel }
      : {}),
    ...(typeof raw.devSourceSlug === "string" && raw.devSourceSlug.trim()
      ? { devSourceSlug: raw.devSourceSlug.trim() }
      : {}),
    ...(typeof raw.devBuildVersion === "string" && raw.devBuildVersion.trim()
      ? { devBuildVersion: raw.devBuildVersion.trim() }
      : {}),
    publisherType:
      raw.publisherType === "official" || raw.publisherType === "developer"
        ? raw.publisherType
        : null,
    licenseType: typeof raw.licenseType === "string" ? raw.licenseType : null,
    ...(Array.isArray(raw.enabledConnectorSlots)
      ? { enabledConnectorSlots: raw.enabledConnectorSlots.map(String) }
      : {}),
    ...(raw.connectorBindings &&
    typeof raw.connectorBindings === "object" &&
    !Array.isArray(raw.connectorBindings)
      ? {
          connectorBindings: raw.connectorBindings as NonNullable<BotProfile["connectorBindings"]>,
        }
      : {}),
    ...(sanitizeBotCapabilityModelOverrides(raw.capabilityModelOverrides)
      ? {
          capabilityModelOverrides: sanitizeBotCapabilityModelOverrides(
            raw.capabilityModelOverrides,
          ),
        }
      : {}),
    chatIntro:
      typeof raw.chatIntro === "string" && raw.chatIntro.trim() ? raw.chatIntro.trim() : null,
    starterPrompts: normalizeBotStarterPrompts(raw.starterPrompts),
    customRoleLabel: typeof raw.customRoleLabel === "string" ? raw.customRoleLabel : null,
    projectScope: normalizeProjectScope(raw.projectScope),
    skillIds: Array.isArray(raw.skillIds) ? raw.skillIds.map(String) : [],
    memoryPolicy: normalizeMemoryPolicy(raw.memoryPolicy),
    defaultInstanceId,
    defaultProvider,
    defaultModel,
    ...(defaultModelOptions && defaultModelOptions.length > 0 ? { defaultModelOptions } : {}),
    provider: defaultProvider,
    model: defaultModel,
    toolWhitelist: Array.isArray(raw.toolWhitelist) ? raw.toolWhitelist.map(String) : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.map(String) : undefined,
    permissionMode:
      typeof raw.permissionMode === "string"
        ? (raw.permissionMode as BotProfile["permissionMode"])
        : undefined,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    unread: Number(raw.unread ?? raw.unreadCount ?? 0),
    needsAction: Number(raw.needsAction ?? raw.needsActionCount ?? 0),
    approvals: Number(raw.approvals ?? raw.approvalCount ?? 0),
    pendingConfirmations: Number(raw.pendingConfirmations ?? raw.pendingConfirmationCount ?? 0),
    ...(Array.isArray(raw.pendingConfirmationConversationIds)
      ? {
          pendingConfirmationConversationIds: raw.pendingConfirmationConversationIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          ),
        }
      : {}),
    running: Number(raw.running ?? raw.runningCount ?? 0),
    waiting: Number(raw.waiting ?? raw.waitingCount ?? 0),
    lastRunStatus: typeof raw.lastRunStatus === "string" ? raw.lastRunStatus : null,
    lastMessagePreview: typeof raw.lastMessagePreview === "string" ? raw.lastMessagePreview : null,
    lastMessageAt: typeof raw.lastMessageAt === "string" ? raw.lastMessageAt : null,
    lastCompletedAt: typeof raw.lastCompletedAt === "string" ? raw.lastCompletedAt : null,
    lastReadAt: typeof raw.lastReadAt === "string" ? raw.lastReadAt : null,
    hasUnreadCompletion:
      typeof raw.hasUnreadCompletion === "boolean" ? raw.hasUnreadCompletion : false,
  };
}

function normalizeInboxTask(raw: Record<string, unknown>): InboxTask {
  const status = (raw.status as TaskStatus) ?? "queued";
  const readAt = typeof raw.readAt === "string" ? raw.readAt : null;
  const isRead =
    typeof raw.isRead === "boolean"
      ? raw.isRead
      : typeof raw.unread === "boolean"
        ? !raw.unread
        : readAt !== null;
  return {
    id: String(raw.id ?? ""),
    title: String(raw.title ?? "Untitled Task"),
    description: String(raw.description ?? ""),
    scope: (raw.scope as ConversationScope) ?? "global",
    primaryProjectId:
      typeof raw.primaryProjectId === "string"
        ? raw.primaryProjectId
        : typeof raw.projectId === "string"
          ? raw.projectId
          : null,
    parentTaskId: typeof raw.parentTaskId === "string" ? raw.parentTaskId : null,
    sourceConversationId:
      typeof raw.sourceConversationId === "string" ? raw.sourceConversationId : null,
    scheduleId: typeof raw.scheduleId === "string" ? raw.scheduleId : null,
    occurrenceId: typeof raw.occurrenceId === "string" ? raw.occurrenceId : null,
    assignedBotId:
      typeof raw.assignedBotId === "string"
        ? raw.assignedBotId
        : typeof raw.botId === "string"
          ? raw.botId
          : null,
    source: (raw.source as Task["source"]) ?? "chat",
    status,
    needsAction:
      typeof raw.needsAction === "boolean"
        ? raw.needsAction
        : status === "needs_user" ||
          status === "approval" ||
          status === "blocked" ||
          status === "failed",
    priority: (raw.priority as InboxTaskPriority) ?? "normal",
    archivedAt: typeof raw.archivedAt === "string" ? raw.archivedAt : null,
    metadata:
      raw.metadata && typeof raw.metadata === "object"
        ? (raw.metadata as Record<string, unknown>)
        : undefined,
    createdAt: String(raw.createdAt ?? raw.updatedAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? raw.createdAt ?? new Date().toISOString()),
    completedAt: typeof raw.completedAt === "string" ? raw.completedAt : null,
    isRead,
    readAt,
    linkedProjectIds: Array.isArray(raw.linkedProjectIds) ? raw.linkedProjectIds.map(String) : [],
    childCount: Number(raw.childCount ?? 0),
    activeRunCount: Number(raw.activeRunCount ?? 0),
    pendingApprovalCount: Number(raw.pendingApprovalCount ?? 0),
  };
}

export function createBotvisApiClient(options: BotvisApiClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const nextIdempotencyKey = options.idempotencyKeyFactory ?? defaultIdempotencyKey;
  const mediaAuthToken = options.mediaAuthToken?.trim() || null;

  function appendMediaAuthQuery(
    url: string,
    extraParams?: Readonly<Record<string, string>>,
  ): string {
    const hashIdx = url.indexOf("#");
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : "";
    const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const queryIdx = withoutHash.indexOf("?");
    const pathname = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
    const params = new URLSearchParams(queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : "");
    if (extraParams) {
      for (const [key, value] of Object.entries(extraParams)) {
        params.set(key, value);
      }
    }
    if (mediaAuthToken && !params.has("token") && !params.has("access_token")) {
      params.set("token", mediaAuthToken);
    }
    const qs = params.toString();
    return `${pathname}${qs ? `?${qs}` : ""}${hash}`;
  }

  async function request<T>(
    path: string,
    init?: {
      readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly body?: unknown;
      readonly idempotencyKey?: string;
    },
  ): Promise<T> {
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(options.headers ? options.headers() : {}),
    };
    if (init?.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (method === "POST" || method === "PATCH" || method === "DELETE") {
      headers["Idempotency-Key"] = init?.idempotencyKey ?? nextIdempotencyKey();
    }

    const url = `${baseUrl}${path}`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (err) {
      throw createApiError(
        err instanceof Error ? err.message : "Failed to reach Botvis control plane",
        undefined,
        true,
      );
    }

    if (!response.ok) {
      let detail = `Botvis API ${response.status}`;
      try {
        const payload = (await response.json()) as { error?: string; message?: string };
        if (typeof payload.error === "string" && payload.error.trim()) detail = payload.error;
        else if (typeof payload.message === "string" && payload.message.trim())
          detail = payload.message;
      } catch {
        // Keep HTTP status detail.
      }
      throw createApiError(detail, response.status, false);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    const text = await response.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  function streamRunLogsByUrl<TRun>(
    routePath: string,
    handlers: {
      readonly onSnapshot?:
        | ((event: {
            readonly type: "snapshot";
            readonly run: TRun;
            readonly content: string;
            readonly offset: number;
            readonly nextOffset: number;
            readonly totalBytes: number;
            readonly truncated: boolean;
          }) => void)
        | undefined;
      readonly onChunk?: ((event: QuickCommandStreamChunkEvent) => void) | undefined;
      readonly onExit?:
        | ((event: { readonly type: "exit"; readonly run: TRun }) => void)
        | undefined;
      readonly onError?: ((error: BotvisApiError) => void) | undefined;
    },
    fallbackErrorMessage: string,
  ): BotvisSseSubscription {
    const controller = new AbortController();
    let closed = false;
    const url = `${baseUrl}${routePath}`;
    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      ...(options.headers ? options.headers() : {}),
    };

    const dispatchFrame = (frame: string) => {
      if (!frame.trim() || closed) return;
      const dataLines: string[] = [];
      for (const rawLine of frame.split(/\r?\n/)) {
        if (rawLine.startsWith(":")) continue;
        if (rawLine.startsWith("data:")) {
          dataLines.push(rawLine.slice(5).replace(/^ /, ""));
        }
      }
      if (dataLines.length === 0) return;
      const payload = dataLines.join("\n").trim();
      if (!payload || payload === "[DONE]") return;
      try {
        const parsed = JSON.parse(payload) as
          | {
              readonly type: "snapshot";
              readonly run: TRun;
              readonly content: string;
              readonly offset: number;
              readonly nextOffset: number;
              readonly totalBytes: number;
              readonly truncated: boolean;
            }
          | QuickCommandStreamChunkEvent
          | { readonly type: "exit"; readonly run: TRun };
        if (parsed.type === "snapshot") {
          handlers.onSnapshot?.(parsed);
        } else if (parsed.type === "chunk") {
          handlers.onChunk?.(parsed);
        } else if (parsed.type === "exit") {
          handlers.onExit?.(parsed);
        }
      } catch {
        // Ignore malformed / heartbeat frames.
      }
    };

    const runStream = async () => {
      try {
        const response = await fetchImpl(url, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        if (closed) return;
        if (!response.ok) {
          let detail = `Botvis API ${response.status}`;
          try {
            const payload = (await response.json()) as { error?: string; message?: string };
            if (typeof payload.error === "string" && payload.error.trim()) detail = payload.error;
            else if (typeof payload.message === "string" && payload.message.trim()) {
              detail = payload.message;
            }
          } catch {
            // Keep HTTP status detail.
          }
          handlers.onError?.(createApiError(detail, response.status, false));
          return;
        }

        if (!response.body) {
          const fullText = await response.text();
          for (const frame of fullText.split(/\r?\n\r?\n/)) {
            if (closed) return;
            dispatchFrame(frame);
          }
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          if (closed) break;
          const { value, done } = await reader.read();
          if (done || closed) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (closed) break;
            dispatchFrame(frame);
          }
        }
        buffer += decoder.decode();
        if (!closed && buffer.trim()) {
          for (const frame of buffer.split(/\r?\n\r?\n/)) {
            if (closed) break;
            dispatchFrame(frame);
          }
        }
      } catch (err) {
        if (closed || controller.signal.aborted) return;
        if (err instanceof Error && err.name === "AbortError") return;
        handlers.onError?.(
          createApiError(
            err instanceof Error ? err.message : fallbackErrorMessage,
            undefined,
            true,
          ),
        );
      }
    };

    void runStream();

    return {
      close: () => {
        closed = true;
        controller.abort();
      },
    };
  }

  return {
    baseUrl,

    async listRootGroups(): Promise<ProjectRootGroup[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.rootGroups);
      return unwrapArray<ProjectRootGroup>(raw, "rootGroups");
    },

    async createRootGroup(
      input: {
        readonly name: string;
        readonly path: string;
        readonly maxDepth?: number;
        readonly includePatterns?: string[];
        readonly excludePatterns?: string[];
      },
      idempotencyKey?: string,
    ): Promise<ProjectRootGroup> {
      const maxDepth = Math.max(1, Math.min(3, Math.trunc(input.maxDepth ?? 3)));
      return request<ProjectRootGroup>(BOTVIS_HTTP_ROUTES.rootGroups, {
        method: "POST",
        body: { ...input, maxDepth },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async triggerRootGroupScan(
      rootGroupId: string,
      idempotencyKey?: string,
    ): Promise<{ checkpoint?: ScanCheckpoint; candidates?: ProjectCandidate[] }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.rootGroupScan, { id: rootGroupId }), {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async cancelRootGroupScan(
      rootGroupId: string,
      idempotencyKey?: string,
    ): Promise<{ ok?: boolean; checkpoint?: ScanCheckpoint }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.rootGroupScan, { id: rootGroupId }), {
        method: "DELETE",
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async listRootGroupCandidates(
      rootGroupId: string,
      reviewState?: string,
    ): Promise<ProjectCandidate[]> {
      const qs = toQueryString({ reviewState });
      const raw = await request<unknown>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.rootGroupCandidates, { id: rootGroupId })}${qs}`,
      );
      return unwrapArray<ProjectCandidate>(raw, "candidates");
    },

    async confirmCandidate(
      candidateId: string,
      input: {
        readonly decision: "confirmed_project" | "confirmed_folder";
        readonly name?: string | undefined;
        readonly userTags?: string[] | undefined;
        readonly aliases?: string[] | undefined;
        readonly userLogoRef?: string | null | undefined;
      },
      idempotencyKey?: string,
    ): Promise<{ candidate?: ProjectCandidate; project?: ProjectInstance | null }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.candidateConfirm, { id: candidateId }), {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async ignoreCandidate(
      candidateId: string,
      idempotencyKey?: string,
    ): Promise<{ candidate?: ProjectCandidate }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.candidateIgnore, { id: candidateId }), {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async searchProjects(filter?: {
      readonly q?: string;
      readonly tag?: string;
      readonly kind?: ProjectKind | "";
      readonly status?: ProjectStatus | "";
      readonly rootGroupId?: string;
    }): Promise<ProjectInstance[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.projectsSearch}${qs}`);
      return unwrapArray<ProjectInstance>(raw, "projects");
    },

    async syncWorkspaceProjects(
      projects: ReadonlyArray<{
        readonly name?: string;
        readonly path: string;
        readonly defaultBranch?: string | null;
      }>,
    ): Promise<{ syncedCount: number; projects: ProjectInstance[] }> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.projectsSync, {
        method: "POST",
        body: { projects },
      });
      return {
        syncedCount: typeof raw.syncedCount === "number" ? raw.syncedCount : 0,
        projects: unwrapArray<ProjectInstance>(raw, "projects"),
      };
    },

    async getProject(projectId: string): Promise<ProjectDetailResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.projectById, { projectId }),
      );
      const project = (raw.project ?? raw) as ProjectInstance;
      const healthObservations = unwrapArray<ProjectHealthObservation>(
        raw.healthObservations ?? raw.health ?? [],
        "healthObservations",
      );
      const tasks = unwrapArray<Record<string, unknown>>(raw.tasks ?? [], "tasks").map(
        normalizeInboxTask,
      );
      const sessions = unwrapArray<ProjectSessionRecord>(raw.sessions ?? [], "sessions");
      return { project, healthObservations, tasks, sessions };
    },

    async updateProject(
      projectId: string,
      patch: {
        readonly name?: string | undefined;
        readonly userTags?: string[] | undefined;
        readonly aliases?: string[] | undefined;
        readonly userLogoRef?: string | null | undefined;
        readonly resetAutoDetection?: boolean | undefined;
      },
      idempotencyKey?: string,
    ): Promise<ProjectInstance> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.projectById, { projectId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.project ?? raw) as ProjectInstance;
    },

    async getProjectSessions(
      projectId: string,
      filter?: { readonly q?: string; readonly botId?: string },
    ): Promise<{ sessions: ProjectSessionRecord[]; tasks: InboxTask[] }> {
      const qs = toQueryString(filter);
      const raw = await request<Record<string, unknown>>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.projectSessions, { projectId })}${qs}`,
      );
      return {
        sessions: unwrapArray<ProjectSessionRecord>(raw, "sessions", "conversations"),
        tasks: unwrapArray<Record<string, unknown>>(raw.tasks ?? [], "tasks").map(
          normalizeInboxTask,
        ),
      };
    },

    async getProjectHealth(projectId: string): Promise<ProjectHealthObservation[]> {
      const raw = await request<unknown>(
        fillRoute(BOTVIS_HTTP_ROUTES.projectHealth, { projectId }),
      );
      return unwrapArray<ProjectHealthObservation>(raw, "observations", "healthObservations");
    },

    async checkProjectHealth(
      projectId: string,
      idempotencyKey?: string,
    ): Promise<ProjectHealthObservation> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.projectHealth, { projectId }),
        {
          method: "POST",
          body: {},
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.observation ?? raw) as ProjectHealthObservation;
    },

    async listBots(): Promise<BotRosterItem[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.bots);
      return unwrapArray<Record<string, unknown>>(raw, "bots").map(normalizeBotRosterItem);
    },

    async listBotTemplates(): Promise<BotTemplate[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.botTemplates);
      return unwrapArray<BotTemplate>(raw, "templates");
    },

    async checkBotTemplateDependencies(
      templateId: string,
    ): Promise<BotTemplateDependencyCheckResult> {
      return request<BotTemplateDependencyCheckResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.botTemplateDependenciesCheck, { templateId }),
        { method: "POST", body: {} },
      );
    },

    async installBotTemplateDependency(
      templateId: string,
      dependencyId: string,
    ): Promise<BotTemplateDependencyInstallResult> {
      return request<BotTemplateDependencyInstallResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.botTemplateDependencyInstall, { templateId, dependencyId }),
        { method: "POST", body: {} },
      );
    },

    async installBotTemplate(
      templateId: string,
      input?: { readonly locale?: "zh" | "en"; readonly reuseExisting?: boolean },
    ): Promise<BotTemplateInstallResult> {
      return request<BotTemplateInstallResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.botTemplateInstall, { templateId }),
        { method: "POST", body: input ?? {} },
      );
    },

    async listCloudBotStoreListings(opts?: {
      readonly query?: string;
      readonly category?: string;
      readonly limit?: number;
    }): Promise<CloudBotStoreListResult> {
      const params = new URLSearchParams();
      if (opts?.query?.trim()) params.set("query", opts.query.trim());
      if (opts?.category?.trim() && opts.category !== "all") {
        params.set("category", opts.category.trim());
      }
      if (opts?.limit) params.set("limit", String(opts.limit));
      const qs = params.toString();
      return request<CloudBotStoreListResult>(
        `${BOTVIS_HTTP_ROUTES.botStoreCloudListings}${qs ? `?${qs}` : ""}`,
      );
    },

    async getCloudBotStoreListing(slugOrId: string): Promise<{
      readonly listing: CloudBotStoreListing;
      readonly versions: CloudBotStoreVersion[];
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botStoreCloudListingById, { slugOrId }));
    },

    async publishBotToCloudStore(input: CloudBotStorePublishInput): Promise<{
      readonly listing: CloudBotStoreListing;
      readonly version: CloudBotStoreVersion;
    }> {
      return request(BOTVIS_HTTP_ROUTES.botStoreCloudPublish, {
        method: "POST",
        body: input,
      });
    },

    async updateCloudBotStoreListing(
      slugOrId: string,
      input: CloudBotStoreUpdateInput,
    ): Promise<{
      readonly listing: CloudBotStoreListing;
      readonly version: CloudBotStoreVersion;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botStoreCloudListingById, { slugOrId }), {
        method: "PUT",
        body: input,
      });
    },

    async deleteCloudBotStoreListing(slugOrId: string): Promise<{ readonly ok: true }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botStoreCloudListingById, { slugOrId }), {
        method: "DELETE",
      });
    },

    async pullCloudBotStoreListing(
      slugOrId: string,
      input?: { readonly updateExistingBotId?: string },
    ): Promise<CloudBotStorePullResult> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botStoreCloudPull, { slugOrId }), {
        method: "POST",
        body: input ?? {},
      });
    },

    // Bot Pack v2 Engine (B1-B5)
    async listInstalledBotPacks(): Promise<BotPackLockRecord[]> {
      const raw = await request<{ packs?: BotPackLockRecord[] }>(BOTVIS_HTTP_ROUTES.botPacks);
      return Array.isArray(raw.packs) ? raw.packs : [];
    },

    async preflightBotPack(input: {
      readonly manifest?: BotPackManifestV2 | undefined;
      readonly templateId?: string | undefined;
      readonly cloudSlug?: string | undefined;
    }): Promise<BotPackPreflightReport> {
      const raw = await request<{ report: BotPackPreflightReport }>(
        BOTVIS_HTTP_ROUTES.botPackPreflight,
        { method: "POST", body: input },
      );
      return raw.report;
    },

    async installBotPack(input: BotPackInstallInput): Promise<BotPackInstallResult> {
      return request<BotPackInstallResult>(BOTVIS_HTTP_ROUTES.botPackInstall, {
        method: "POST",
        body: input,
      });
    },

    async planBotPackUpdate(
      packInstanceId: string,
      input?: { readonly targetManifest?: BotPackManifestV2; readonly cloudSlug?: string },
    ): Promise<BotPackUpdatePlan> {
      const raw = await request<{ plan: BotPackUpdatePlan }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackUpdatePlan, { packInstanceId }),
        { method: "POST", body: input ?? {} },
      );
      return raw.plan;
    },

    async applyBotPackUpdate(
      packInstanceId: string,
      input?: BotPackUpdateApplyInput,
    ): Promise<BotPackUpdateApplyResult> {
      return request<BotPackUpdateApplyResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackUpdateApply, { packInstanceId }),
        { method: "POST", body: input ?? {} },
      );
    },

    async rollbackBotPackUpdate(
      packInstanceId: string,
      snapshotId?: string,
    ): Promise<{ readonly pack: BotPackLockRecord; readonly restoredBotIds: string[] }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botPackRollback, { packInstanceId }), {
        method: "POST",
        body: snapshotId ? { snapshotId } : {},
      });
    },

    async detachBotPack(packInstanceId: string): Promise<BotPackLockRecord> {
      const raw = await request<{ pack: BotPackLockRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackDetach, { packInstanceId }),
        { method: "POST", body: {} },
      );
      return raw.pack;
    },

    async runBotPackSmokeTest(packInstanceId: string): Promise<BotPackSmokeTestResult> {
      const raw = await request<{ result: BotPackSmokeTestResult }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackSmokeTest, { packInstanceId }),
        { method: "POST", body: {} },
      );
      return raw.result;
    },

    async planBotPackUninstall(packInstanceId: string): Promise<BotPackUninstallPlan> {
      const raw = await request<{ plan: BotPackUninstallPlan }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackUninstallPlan, { packInstanceId }),
      );
      return raw.plan;
    },

    async uninstallBotPack(
      packInstanceId: string,
      input: BotPackUninstallInput,
    ): Promise<BotPackUninstallResult> {
      const raw = await request<{ result: BotPackUninstallResult }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botPackUninstall, { packInstanceId }),
        { method: "POST", body: input },
      );
      return raw.result;
    },

    async previewSanitizedBotPack(
      input: BotPackSanitizePreviewInput,
    ): Promise<BotPackSanitizePreviewResult> {
      return request<BotPackSanitizePreviewResult>(BOTVIS_HTTP_ROUTES.botPackSanitizePreview, {
        method: "POST",
        body: input,
      });
    },

    async exportBotPackBundle(
      input: Partial<BotPackSanitizePreviewInput> & { readonly manifest?: BotPackManifestV2 },
    ): Promise<{ readonly bundle: BotPackFileBundle; readonly filename: string }> {
      return request(BOTVIS_HTTP_ROUTES.botPackExport, {
        method: "POST",
        body: input,
      });
    },

    async previewImportBotPack(input: {
      readonly bundle?: unknown;
      readonly rawJson?: string;
    }): Promise<{ readonly manifest: BotPackManifestV2; readonly report: BotPackPreflightReport }> {
      return request(BOTVIS_HTTP_ROUTES.botPackImportPreview, {
        method: "POST",
        body: input,
      });
    },

    async publishBotPackToCloudStore(
      input: Partial<BotPackSanitizePreviewInput> & { readonly manifest?: BotPackManifestV2 },
    ): Promise<{
      readonly listing: CloudBotStoreListing;
      readonly version: CloudBotStoreVersion;
    }> {
      return request(BOTVIS_HTTP_ROUTES.botPackPublish, {
        method: "POST",
        body: input,
      });
    },

    async probeConnectorSlots(
      slots: ReadonlyArray<BotPackCapabilitySlotSpec>,
    ): Promise<BotPackCapabilitySlotProbe[]> {
      const raw = await request<{ slots?: BotPackCapabilitySlotProbe[] }>(
        BOTVIS_HTTP_ROUTES.connectorSlotProbe,
        { method: "POST", body: { slots } },
      );
      return Array.isArray(raw.slots) ? raw.slots : [];
    },

    // B6: Feishu Connector
    async getFeishuConnectorConfig(): Promise<FeishuConnectorConfig> {
      const raw = await request<{ config: FeishuConnectorConfig }>(
        BOTVIS_HTTP_ROUTES.feishuConnectorConfig,
      );
      return raw.config;
    },

    async updateFeishuConnectorConfig(
      patch: FeishuConnectorConfigPatch,
    ): Promise<FeishuConnectorConfig> {
      const raw = await request<{ config: FeishuConnectorConfig }>(
        BOTVIS_HTTP_ROUTES.feishuConnectorConfig,
        { method: "PUT", body: patch },
      );
      return raw.config;
    },

    async startFeishuOAuth(redirectUri?: string): Promise<{
      readonly authorizeUrl: string;
      readonly state: string;
      readonly redirectUri: string;
    }> {
      return request(BOTVIS_HTTP_ROUTES.feishuConnectorOAuthStart, {
        method: "POST",
        body: redirectUri ? { redirectUri } : {},
      });
    },

    async completeFeishuOAuth(input: {
      readonly accessToken?: string;
      readonly callbackUrl?: string;
    }): Promise<FeishuConnectorConfig> {
      const raw = await request<{ config: FeishuConnectorConfig }>(
        BOTVIS_HTTP_ROUTES.feishuConnectorOAuthComplete,
        { method: "POST", body: input },
      );
      return raw.config;
    },

    async createBot(input: BotUpsertInput, idempotencyKey?: string): Promise<BotRosterItem> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.bots, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return normalizeBotRosterItem((raw.bot ?? raw) as Record<string, unknown>);
    },

    async updateBot(
      botId: string,
      patch: Partial<BotUpsertInput>,
      idempotencyKey?: string,
    ): Promise<BotRosterItem> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botById, { botId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return normalizeBotRosterItem((raw.bot ?? raw) as Record<string, unknown>);
    },

    async deleteBot(
      botId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botById, { botId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async getBotProjects(botId: string): Promise<BotProjectsResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botProjects, { botId }),
      );
      return {
        botId: String(raw.botId ?? botId),
        projectScope: normalizeProjectScope(raw.projectScope),
        projects: unwrapArray<ProjectInstance>(raw.projects ?? [], "projects"),
      };
    },

    async ensureBotChatProfile(
      botId: string,
      options?: {
        readonly locale?: "zh" | "en" | undefined;
        readonly force?: boolean | undefined;
        readonly preview?: boolean | undefined;
        readonly draft?:
          | {
              readonly name?: string | undefined;
              readonly description?: string | undefined;
              readonly instructions?: string | undefined;
              readonly customRoleLabel?: string | null | undefined;
            }
          | undefined;
      },
    ): Promise<{ readonly bot: BotRosterItem; readonly generated: boolean }> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botChatProfile, { botId }),
        {
          method: "POST",
          body: {
            ...(options?.locale ? { locale: options.locale } : {}),
            ...(options?.force ? { force: true } : {}),
            ...(options?.preview ? { preview: true } : {}),
            ...(options?.draft ? { draft: options.draft } : {}),
          },
        },
      );
      return {
        bot: normalizeBotRosterItem((raw.bot ?? raw) as Record<string, unknown>),
        generated: Boolean(raw.generated),
      };
    },

    async syncReadLater(input: ReadLaterSyncInput) {
      return request<ReadLaterSyncResult>(BOTVIS_HTTP_ROUTES.readLaterSync, {
        method: "POST",
        body: input,
      });
    },

    async getBotSidebarPreferences(): Promise<BotSidebarPreferences> {
      return request<BotSidebarPreferences>(BOTVIS_HTTP_ROUTES.botSidebarPreferences);
    },

    async updateBotSidebarPreferences(input: {
      readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
      readonly layout?: BotSidebarLayout | undefined;
      readonly appearance?: BotSidebarAppearancePatch | undefined;
    }): Promise<BotSidebarPreferences> {
      return request<BotSidebarPreferences>(BOTVIS_HTTP_ROUTES.botSidebarPreferences, {
        method: "PUT",
        body: {
          ...(input.pinnedBotIds !== undefined ? { pinnedBotIds: input.pinnedBotIds } : {}),
          ...(input.layout !== undefined ? { layout: input.layout } : {}),
          ...(input.appearance !== undefined ? { appearance: input.appearance } : {}),
        },
      });
    },

    async markBotRead(
      botId: string,
      input?: {
        readonly readAt?: string | undefined;
        readonly unread?: boolean | undefined;
        readonly conversationId?: string | null | undefined;
        readonly syncThreads?: boolean | undefined;
      },
    ): Promise<{
      readonly botId: string;
      readonly lastReadAt: string | null;
      readonly hasUnreadCompletion: boolean;
    }> {
      return request<{
        readonly botId: string;
        readonly lastReadAt: string | null;
        readonly hasUnreadCompletion: boolean;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.botRead, { botId }), {
        method: "POST",
        body: {
          ...(input?.readAt ? { readAt: input.readAt } : {}),
          ...(input?.unread ? { unread: true } : {}),
          ...(input?.conversationId ? { conversationId: input.conversationId } : {}),
          ...(input?.syncThreads !== undefined ? { syncThreads: input.syncThreads } : {}),
        },
      });
    },

    async getBotActivity(botId: string): Promise<BotActivityResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botActivity, { botId }),
      );
      return {
        bot:
          raw.bot && typeof raw.bot === "object"
            ? normalizeBotRosterItem(raw.bot as Record<string, unknown>)
            : null,
        tasks: unwrapArray<Task>(raw.tasks ?? [], "tasks"),
        runs: unwrapArray<Run>(raw.runs ?? [], "runs"),
        approvals: unwrapArray<ApprovalRequest>(raw.approvals ?? [], "approvals"),
        conversations: unwrapArray<Conversation>(raw.conversations ?? [], "conversations"),
        memories: unwrapArray<BotMemoryEntry>(raw.memories ?? [], "memories"),
        skills: unwrapArray<BotSkill>(raw.skills ?? [], "skills"),
        proposals: unwrapArray<MemoryProposal>(raw.proposals ?? [], "proposals"),
        schedules: unwrapArray<Schedule>(raw.schedules ?? [], "schedules"),
        managedProjects: unwrapArray<ProjectInstance>(
          raw.managedProjects ?? raw.projects ?? [],
          "managedProjects",
          "projects",
        ),
      };
    },

    async listBotMemories(
      botId: string,
      filter?: {
        readonly scope?: BotMemoryScope | "" | undefined;
        readonly projectId?: string | undefined;
        readonly conversationId?: string | undefined;
        readonly taskId?: string | undefined;
        readonly status?: BotMemoryStatus | "" | undefined;
        readonly includeGlobal?: boolean | undefined;
        readonly sharedProject?: boolean | undefined;
      },
    ): Promise<BotMemoryEntry[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId })}${qs}`,
      );
      return unwrapArray<BotMemoryEntry>(raw, "memories");
    },

    async createBotMemory(
      botId: string,
      input: {
        readonly scope: BotMemoryScope;
        readonly content: string;
        readonly summary?: string | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly recallMode?: BotMemoryRecallMode | undefined;
        readonly topics?: string[] | undefined;
        readonly projectId?: string | null | undefined;
        readonly conversationId?: string | null | undefined;
        readonly taskId?: string | null | undefined;
        readonly sourceRef?: string | undefined;
        readonly contentRef?: string | undefined;
        readonly userLocked?: boolean | undefined;
        readonly createdBy?: string | undefined;
        readonly untrustedInput?: boolean | undefined;
        readonly linkedEntityIds?: string[] | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotMemoryEntry> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botMemories, { botId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.memory ?? raw) as BotMemoryEntry;
    },

    async updateBotMemory(
      botId: string,
      memoryId: string,
      patch: {
        readonly content?: string | undefined;
        readonly summary?: string | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly recallMode?: BotMemoryRecallMode | undefined;
        readonly topics?: string[] | undefined;
        readonly linkedEntityIds?: string[] | undefined;
        readonly userLocked?: boolean | undefined;
        readonly status?: BotMemoryStatus | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotMemoryEntry> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botMemoryById, { botId, memoryId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.memory ?? raw) as BotMemoryEntry;
    },

    async deleteBotMemory(
      botId: string,
      memoryId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botMemoryById, { botId, memoryId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async listBotMemoryProposals(
      botId: string,
      status?: MemoryProposalStatus | "",
    ): Promise<MemoryProposal[]> {
      const qs = toQueryString({ status });
      const raw = await request<unknown>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.botMemoryProposals, { botId })}${qs}`,
      );
      return unwrapArray<MemoryProposal>(raw, "proposals");
    },

    async createBotMemoryProposal(
      botId: string,
      input: {
        readonly action: MemoryProposalAction;
        readonly targetScope: MemoryProposalTargetScope;
        readonly targetProjectId?: string | null | undefined;
        readonly targetMemoryId?: string | null | undefined;
        readonly targetSkillId?: string | null | undefined;
        readonly proposedContent: string;
        readonly proposedSummary?: string | null | undefined;
        readonly proposedSkillName?: string | null | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly reason: string;
        readonly conversationId?: string | null | undefined;
        readonly taskId?: string | null | undefined;
      },
      idempotencyKey?: string,
    ): Promise<MemoryProposal> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botMemoryProposals, { botId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.proposal ?? raw) as MemoryProposal;
    },

    async resolveBotMemoryProposal(
      botId: string,
      proposalId: string,
      input: ResolveMemoryProposalRequest,
      idempotencyKey?: string,
    ): Promise<ResolveMemoryProposalResponse> {
      return request<ResolveMemoryProposalResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.botMemoryProposalResolve, { botId, proposalId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async listBotSkills(botId: string): Promise<BotSkill[]> {
      const raw = await request<unknown>(fillRoute(BOTVIS_HTTP_ROUTES.botSkills, { botId }));
      return unwrapArray<BotSkill>(raw, "skills");
    },

    async createBotSkill(
      botId: string,
      input: {
        readonly name: string;
        readonly description?: string | undefined;
        readonly version?: string | undefined;
        readonly triggers?: string[] | undefined;
        readonly content: string;
        readonly contentRef?: string | undefined;
        readonly parameters?: Record<string, string> | undefined;
        readonly secretRefs?: string[] | undefined;
        readonly enabled?: boolean | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotSkill> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botSkills, { botId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.skill ?? raw) as BotSkill;
    },

    async updateBotSkill(
      botId: string,
      skillId: string,
      patch: Partial<
        Pick<
          BotSkill,
          | "name"
          | "description"
          | "version"
          | "triggers"
          | "content"
          | "contentRef"
          | "parameters"
          | "secretRefs"
          | "enabled"
        >
      >,
      idempotencyKey?: string,
    ): Promise<BotSkill> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botSkillById, { botId, skillId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.skill ?? raw) as BotSkill;
    },

    async deleteBotSkill(
      botId: string,
      skillId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botSkillById, { botId, skillId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async previewBotContext(
      botId: string,
      input?: {
        readonly projectId?: string | null | undefined;
        readonly conversationId?: string | null | undefined;
        readonly taskId?: string | null | undefined;
        readonly userMessage?: string | undefined;
      },
      idempotencyKey?: string,
    ): Promise<AssembledBotContext> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botContextPreview, { botId }),
        {
          method: "POST",
          body: input ?? {},
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.context ?? raw) as AssembledBotContext;
    },

    async resolveBotConflict(
      botId: string,
      input: {
        readonly choice: ConflictResolutionChoice;
        readonly memoryId?: string | null | undefined;
        readonly skillId?: string | null | undefined;
        readonly conversationId?: string | null | undefined;
        readonly taskId?: string | null | undefined;
        readonly note?: string | undefined;
      },
      idempotencyKey?: string,
    ): Promise<ResolveConflictResponse> {
      return request<ResolveConflictResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.botConflictsResolve, { botId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async listConversations(filter?: {
      readonly botId?: string;
      readonly projectId?: string;
      readonly includeArchived?: boolean;
      readonly archived?: "only";
      readonly excludeSilent?: boolean;
      readonly summary?: boolean;
      readonly q?: string;
      readonly limit?: number;
    }): Promise<Conversation[]> {
      const qs = toQueryString({
        ...(filter?.botId ? { botId: filter.botId } : {}),
        ...(filter?.projectId ? { projectId: filter.projectId } : {}),
        ...(filter?.includeArchived ? { includeArchived: "true" } : {}),
        ...(filter?.archived ? { archived: filter.archived } : {}),
        ...(filter?.excludeSilent ? { excludeSilent: "true" } : {}),
        ...(filter?.summary ? { summary: "true" } : {}),
        ...(filter?.q ? { q: filter.q } : {}),
        ...(filter?.limit ? { limit: String(filter.limit) } : {}),
      });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.conversations}${qs}`);
      return unwrapArray<Conversation>(raw, "conversations");
    },

    async listConversationsWithMeta(filter?: {
      readonly botId?: string;
      readonly projectId?: string;
      readonly includeArchived?: boolean;
      readonly archived?: "only";
      readonly excludeSilent?: boolean;
      readonly summary?: boolean;
      readonly q?: string;
      readonly limit?: number;
    }): Promise<{
      readonly conversations: Conversation[];
      readonly archivedCount: number;
      readonly archivedCountByBot: Record<string, number>;
    }> {
      const qs = toQueryString({
        ...(filter?.botId ? { botId: filter.botId } : {}),
        ...(filter?.projectId ? { projectId: filter.projectId } : {}),
        ...(filter?.includeArchived ? { includeArchived: "true" } : {}),
        ...(filter?.archived ? { archived: filter.archived } : {}),
        ...(filter?.excludeSilent ? { excludeSilent: "true" } : {}),
        ...(filter?.summary ? { summary: "true" } : {}),
        ...(filter?.q ? { q: filter.q } : {}),
        ...(filter?.limit ? { limit: String(filter.limit) } : {}),
      });
      const raw = await request<Record<string, unknown>>(
        `${BOTVIS_HTTP_ROUTES.conversations}${qs}`,
      );
      const rawByBot =
        raw.archivedCountByBot && typeof raw.archivedCountByBot === "object"
          ? (raw.archivedCountByBot as Record<string, unknown>)
          : {};
      const archivedCountByBot: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawByBot)) {
        if (typeof v === "number") archivedCountByBot[k] = v;
      }
      return {
        conversations: unwrapArray<Conversation>(raw, "conversations"),
        archivedCount: typeof raw.archivedCount === "number" ? raw.archivedCount : 0,
        archivedCountByBot,
      };
    },

    async getConversation(conversationId: string): Promise<Conversation> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationById, { conversationId }),
      );
      return (raw.conversation ?? raw) as Conversation;
    },

    async archiveConversation(conversationId: string): Promise<Conversation> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationArchive, { conversationId }),
        { method: "POST" },
      );
      return (raw.conversation ?? raw) as Conversation;
    },

    async unarchiveConversation(conversationId: string): Promise<Conversation> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationUnarchive, { conversationId }),
        { method: "POST" },
      );
      return (raw.conversation ?? raw) as Conversation;
    },

    async bulkArchiveConversations(input: {
      readonly conversationIds?: ReadonlyArray<string>;
      readonly botId?: string;
      readonly scope?: "read_idle" | "schedule_read_idle";
      readonly excludeConversationIds?: ReadonlyArray<string>;
    }): Promise<{
      readonly archivedCount: number;
      readonly archivedIds: string[];
      readonly conversations: Conversation[];
    }> {
      return request<{
        readonly archivedCount: number;
        readonly archivedIds: string[];
        readonly conversations: Conversation[];
      }>(BOTVIS_HTTP_ROUTES.conversationsBulkArchive, {
        method: "POST",
        body: input,
      });
    },

    async getConversationMaintenanceStatus(): Promise<ConversationMaintenanceStatus> {
      return request<ConversationMaintenanceStatus>(BOTVIS_HTTP_ROUTES.conversationsMaintenance);
    },

    async runConversationMaintenance(): Promise<{
      readonly report: ConversationMaintenanceReport;
      readonly status: ConversationMaintenanceStatus;
    }> {
      return request<{
        readonly report: ConversationMaintenanceReport;
        readonly status: ConversationMaintenanceStatus;
      }>(BOTVIS_HTTP_ROUTES.conversationsMaintenance, {
        method: "POST",
      });
    },

    async createConversation(
      input: {
        readonly title: string;
        readonly botId?: string | null;
        readonly scope?: ConversationScope;
        readonly projectId?: string | null;
      },
      idempotencyKey?: string,
    ): Promise<Conversation> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.conversations, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.conversation ?? raw) as Conversation;
    },

    async sendConversationMessage(
      conversationId: string,
      input: {
        readonly content: string;
        readonly senderId?: string;
        readonly targetBotId?: string | null;
        readonly projectId?: string | null;
        readonly forceFanout?: boolean;
        readonly executorSpec?: DynamicExecutorSpec | null;
        readonly attachments?: ReadonlyArray<ChatAttachment>;
        readonly dispatchMode?: "auto" | "steer" | "queue" | "restart";
        readonly freshContext?: boolean;
        readonly interactionMode?: "default" | "plan";
      },
      idempotencyKey?: string,
    ): Promise<ConversationMessageResult> {
      return request<ConversationMessageResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationMessages, { conversationId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async resolveProjectAction(
      conversationId: string,
      messageId: string,
      input: {
        readonly decision: "confirm" | "cancel";
        readonly projectIds?: ReadonlyArray<string> | undefined;
        readonly executionMode?: "single_session" | "per_project" | undefined;
      },
    ): Promise<{
      readonly message: ConversationMessage;
      readonly task: InboxTask | null;
      readonly childTasks: InboxTask[];
      readonly targetConversation?: Conversation | null | undefined;
    }> {
      return request<{
        readonly message: ConversationMessage;
        readonly task: InboxTask | null;
        readonly childTasks: InboxTask[];
        readonly targetConversation?: Conversation | null | undefined;
      }>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationMessageProjectAction, {
          conversationId,
          messageId,
        }),
        {
          method: "POST",
          body: input,
        },
      );
    },

    async cancelConversationMessage(
      conversationId: string,
      messageId: string,
    ): Promise<{
      readonly message: ConversationMessage;
      readonly timeline: ConversationMessage[];
    }> {
      return request<{
        readonly message: ConversationMessage;
        readonly timeline: ConversationMessage[];
      }>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationMessageCancel, {
          conversationId,
          messageId,
        }),
        { method: "POST" },
      );
    },

    async retryConversationMessage(
      conversationId: string,
      messageId: string,
    ): Promise<{
      readonly message: ConversationMessage;
      readonly timeline: ConversationMessage[];
    }> {
      return request<{
        readonly message: ConversationMessage;
        readonly timeline: ConversationMessage[];
      }>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationMessageRetry, {
          conversationId,
          messageId,
        }),
        { method: "POST" },
      );
    },

    async getConversationTimeline(conversationId: string): Promise<ConversationMessage[]> {
      const raw = await request<unknown>(
        fillRoute(BOTVIS_HTTP_ROUTES.conversationTimeline, { conversationId }),
      );
      return unwrapArray<ConversationMessage>(raw, "timeline", "messages");
    },

    async ensureConversationThread(
      conversationId: string,
    ): Promise<EnsureConversationThreadResponse> {
      const raw = await request<{
        projectId: string;
        threadId: string;
        created: boolean;
        conversation?: Conversation;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.conversationEnsureThread, { conversationId }), {
        method: "POST",
        body: {},
      });
      return {
        conversationId,
        conversation: raw.conversation,
        projectId: raw.projectId,
        threadId: raw.threadId,
        created: Boolean(raw.created),
      };
    },

    async getThreadContext(
      threadId: string,
      projectId?: string | null,
      view?: "timeline",
    ): Promise<ThreadBotvisContextResponse> {
      const basePath = fillRoute(BOTVIS_HTTP_ROUTES.threadContext, { threadId });
      const trimmedProjectId = projectId?.trim();
      const query = trimmedProjectId ? `?projectId=${encodeURIComponent(trimmedProjectId)}` : "";
      const suffix = view ? `${query ? "&" : "?"}view=${view}` : "";
      return request<ThreadBotvisContextResponse>(`${basePath}${query}${suffix}`);
    },

    async dispatchThreadMention(
      threadId: string,
      input: DispatchThreadMentionInput,
    ): Promise<DispatchThreadMentionResponse> {
      return request<DispatchThreadMentionResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.threadDispatchMention, { threadId }),
        {
          method: "POST",
          body: {
            ...(input.targetType !== undefined ? { targetType: input.targetType } : {}),
            ...(input.botId !== undefined ? { botId: input.botId } : {}),
            ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
            ...(input.projectIds !== undefined ? { projectIds: input.projectIds } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            prompt: input.prompt,
            ...(input.executionMode !== undefined ? { executionMode: input.executionMode } : {}),
            ...(input.requireConfirmation !== undefined
              ? { requireConfirmation: input.requireConfirmation }
              : {}),
          },
        },
      );
    },

    async resolveThreadProjectAction(
      threadId: string,
      input: ResolveThreadProjectActionInput,
    ): Promise<ResolveThreadProjectActionResponse> {
      const raw = await request<ResolveThreadProjectActionResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.threadProjectAction, { threadId }),
        {
          method: "POST",
          body: {
            messageId: input.messageId,
            decision: input.decision,
            ...(input.projectIds !== undefined ? { projectIds: input.projectIds } : {}),
            ...(input.executionMode !== undefined ? { executionMode: input.executionMode } : {}),
          },
        },
      );
      return {
        ...(raw.message ? { message: raw.message } : {}),
        enrichment: raw.enrichment,
        task: raw.task ?? null,
        childTasks: Array.isArray(raw.childTasks) ? raw.childTasks : [],
        targetConversation: raw.targetConversation ?? null,
      };
    },

    async listInboxTasks(filter?: {
      readonly filter?: "all" | "unread" | "needs_action" | undefined;
      readonly status?: TaskStatus | "" | undefined;
      readonly projectId?: string | undefined;
      readonly botId?: string | undefined;
      readonly q?: string | undefined;
      readonly limit?: number | undefined;
    }): Promise<InboxTask[]> {
      const qs = toQueryString({
        unreadOnly: filter?.filter === "unread" ? true : undefined,
        needsActionOnly: filter?.filter === "needs_action" ? true : undefined,
        status: filter?.status || undefined,
        projectId: filter?.projectId || undefined,
        botId: filter?.botId || undefined,
        q: filter?.q || undefined,
        limit:
          typeof filter?.limit === "number" && Number.isFinite(filter.limit) && filter.limit > 0
            ? String(Math.floor(filter.limit))
            : undefined,
      });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.taskInbox}${qs}`);
      const tasks = unwrapArray<Record<string, unknown>>(raw, "tasks", "inbox").map(
        normalizeInboxTask,
      );
      return sortInboxTasks(tasks);
    },

    async listTasks(filter?: {
      readonly projectId?: string;
      readonly botId?: string;
      readonly status?: TaskStatus | "";
    }): Promise<InboxTask[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.tasks}${qs}`);
      return sortInboxTasks(
        unwrapArray<Record<string, unknown>>(raw, "tasks").map(normalizeInboxTask),
      );
    },

    async createTask(
      input: {
        readonly title: string;
        readonly description?: string | undefined;
        readonly scope?: ConversationScope | undefined;
        readonly primaryProjectId?: string | null | undefined;
        readonly assignedBotId?: string | null | undefined;
        readonly priority?: InboxTaskPriority | undefined;
      },
      idempotencyKey?: string,
    ): Promise<InboxTask> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.tasks, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return normalizeInboxTask((raw.task ?? raw) as Record<string, unknown>);
    },

    async createChildTask(
      parentTaskId: string,
      input: {
        readonly title: string;
        readonly description?: string;
        readonly primaryProjectId?: string | null;
        readonly assignedBotId?: string | null;
        readonly priority?: InboxTaskPriority;
      },
      idempotencyKey?: string,
    ): Promise<InboxTask> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.taskChildren, { taskId: parentTaskId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return normalizeInboxTask((raw.task ?? raw) as Record<string, unknown>);
    },

    async routeTask(
      taskId: string,
      input: {
        readonly projectId: string;
        readonly botId?: string | null;
        readonly confirmed?: boolean;
      },
      idempotencyKey?: string,
    ): Promise<{ task?: InboxTask; routePlan?: RoutePlan }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.taskRoute, { taskId }), {
        method: "POST",
        body: { ...input, confirmed: input.confirmed ?? true },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async markTasksRead(
      taskIds: ReadonlyArray<string>,
      userId = "local-user",
      idempotencyKey?: string,
    ): Promise<{ ok?: boolean; count?: number }> {
      return request(BOTVIS_HTTP_ROUTES.taskReadReceipts, {
        method: "POST",
        body: { taskIds: [...taskIds], userId },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async batchTaskAction(
      action: BatchTaskAction,
      taskIds: ReadonlyArray<string>,
      idempotencyKey?: string,
      reason?: string,
    ): Promise<BatchTaskResult> {
      return request<BatchTaskResult>(BOTVIS_HTTP_ROUTES.taskBatch, {
        method: "POST",
        body: {
          action,
          taskIds: [...taskIds],
          ...(reason ? { reason } : {}),
        },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async resolveInboxProposal(
      taskId: string,
      input: ResolveInboxProposalInput,
    ): Promise<ResolveInboxProposalResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.taskProposalResolve, { taskId }),
        {
          method: "POST",
          body: input,
        },
      );
      return {
        task: normalizeInboxTask((raw.task as Record<string, unknown>) ?? { id: taskId }),
        decision: (raw.decision as ResolveInboxProposalResponse["decision"]) ?? input.decision,
        dispatchedTaskId: typeof raw.dispatchedTaskId === "string" ? raw.dispatchedTaskId : null,
        dispatchedConversationId:
          typeof raw.dispatchedConversationId === "string" ? raw.dispatchedConversationId : null,
        dispatchedThreadId:
          typeof raw.dispatchedThreadId === "string" ? raw.dispatchedThreadId : null,
      };
    },

    async getTaskDetail(taskId: string): Promise<TaskDetailResponse> {
      const [timelineRaw, handoffs] = await Promise.all([
        request<Record<string, unknown>>(fillRoute(BOTVIS_HTTP_ROUTES.taskTimeline, { taskId })),
        this.listTaskHandoffs(taskId).catch(() => [] as HandoffRecord[]),
      ]);
      const taskRecord = (timelineRaw.task ?? {}) as Record<string, unknown>;
      return {
        task: normalizeInboxTask({ id: taskId, ...taskRecord }),
        parentTask: (timelineRaw.parentTask as Task | null) ?? null,
        childTasks: unwrapArray<Task>(
          timelineRaw.childTasks ?? timelineRaw.children ?? [],
          "childTasks",
        ),
        linkedProjects: unwrapArray<TaskProjectLink & { project?: ProjectInstance | null }>(
          timelineRaw.linkedProjects ?? timelineRaw.projectLinks ?? [],
          "linkedProjects",
        ),
        runs: unwrapArray<Run>(timelineRaw.runs ?? [], "runs"),
        handoffs:
          handoffs.length > 0
            ? handoffs
            : unwrapArray<HandoffRecord>(timelineRaw.handoffs ?? [], "handoffs"),
        approvals: unwrapArray<ApprovalRequest>(timelineRaw.approvals ?? [], "approvals"),
        timeline: unwrapArray<TimelineEntry>(
          timelineRaw.timeline ?? timelineRaw.events ?? [],
          "timeline",
        ),
      };
    },

    async listTaskHandoffs(taskId: string): Promise<HandoffRecord[]> {
      const raw = await request<unknown>(fillRoute(BOTVIS_HTTP_ROUTES.taskHandoffs, { taskId }));
      return unwrapArray<HandoffRecord>(raw, "handoffs");
    },

    async createTaskHandoff(
      taskId: string,
      input: {
        readonly sourceRunId?: string | null | undefined;
        readonly targetProvider: string;
        readonly targetAccountId?: string | null | undefined;
        readonly targetModel?: string | null | undefined;
        readonly reason?: string | undefined;
        readonly goal?: string | undefined;
        readonly nextActions?: string[] | undefined;
        readonly permissionMode?: string | undefined;
      },
      idempotencyKey?: string,
    ): Promise<HandoffRecord> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.taskHandoffs, { taskId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.handoff ?? raw) as HandoffRecord;
    },

    async pauseRun(runId: string, idempotencyKey?: string): Promise<Run> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.runPause, { runId }),
        { method: "POST", body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) },
      );
      return (raw.run ?? raw) as Run;
    },

    async resumeRun(runId: string, idempotencyKey?: string): Promise<Run> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.runResume, { runId }),
        { method: "POST", body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) },
      );
      return (raw.run ?? raw) as Run;
    },

    async cancelRun(runId: string, idempotencyKey?: string): Promise<Run> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.runCancel, { runId }),
        { method: "POST", body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) },
      );
      return (raw.run ?? raw) as Run;
    },

    async listSchedules(): Promise<Schedule[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.schedules);
      return unwrapArray<Schedule>(raw, "schedules");
    },

    async listBotSchedules(botId: string): Promise<Schedule[]> {
      const raw = await request<unknown>(fillRoute(BOTVIS_HTTP_ROUTES.botSchedules, { botId }));
      return unwrapArray<Schedule>(raw, "schedules");
    },

    async createBotSchedule(
      botId: string,
      input: {
        readonly name: string;
        readonly promptTemplate: string;
        readonly cron: string;
        readonly timezone: string;
        readonly targetScope?: ConversationScope | undefined;
        readonly projectScopeMode?: ScheduleProjectScopeMode | undefined;
        readonly filterTags?: string[] | undefined;
        readonly targetProjectIds?: string[] | undefined;
        readonly inheritBotMemory?: boolean | undefined;
        readonly inheritBotSkills?: boolean | undefined;
        readonly executorOverride?: DynamicExecutorSpec | null | undefined;
        readonly reportConversationId?: string | null | undefined;
        readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
        readonly concurrencyPolicy?: ScheduleConcurrencyPolicy | undefined;
        readonly misfirePolicy?: ScheduleMisfirePolicy | undefined;
        readonly maxActiveOccurrences?: number | undefined;
        readonly enabled?: boolean | undefined;
      },
      idempotencyKey?: string,
    ): Promise<Schedule> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botSchedules, { botId }),
        {
          method: "POST",
          body: {
            ...input,
            botId,
            projectScopeMode: input.projectScopeMode ?? "none",
            inheritBotMemory: input.inheritBotMemory ?? true,
            inheritBotSkills: input.inheritBotSkills ?? true,
            targetScope:
              input.targetScope ??
              ((input.projectScopeMode ?? "none") === "none" ? "bot" : "portfolio"),
            targetProjectIds: input.targetProjectIds ?? [],
            notifyPolicy: input.notifyPolicy ?? "always",
            concurrencyPolicy: input.concurrencyPolicy ?? "skip",
            misfirePolicy: input.misfirePolicy ?? "run_once",
            maxActiveOccurrences: input.maxActiveOccurrences ?? 1,
          },
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.schedule ?? raw) as Schedule;
    },

    async createSchedule(
      input: {
        readonly name: string;
        readonly promptTemplate: string;
        readonly cron: string;
        readonly timezone: string;
        readonly botId: string;
        readonly targetScope: ConversationScope;
        readonly projectScopeMode?: ScheduleProjectScopeMode | undefined;
        readonly filterTags?: string[] | undefined;
        readonly targetProjectIds: string[];
        readonly inheritBotMemory?: boolean | undefined;
        readonly inheritBotSkills?: boolean | undefined;
        readonly executorOverride?: DynamicExecutorSpec | null | undefined;
        readonly reportConversationId?: string | null | undefined;
        readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
        readonly concurrencyPolicy: ScheduleConcurrencyPolicy;
        readonly misfirePolicy: ScheduleMisfirePolicy;
        readonly maxActiveOccurrences: number;
        readonly enabled?: boolean | undefined;
      },
      idempotencyKey?: string,
    ): Promise<Schedule> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.schedules, {
        method: "POST",
        body: {
          ...input,
          projectScopeMode: input.projectScopeMode ?? "none",
          inheritBotMemory: input.inheritBotMemory ?? true,
          inheritBotSkills: input.inheritBotSkills ?? true,
          notifyPolicy: input.notifyPolicy ?? "always",
        },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.schedule ?? raw) as Schedule;
    },

    async updateSchedule(
      scheduleId: string,
      patch: Partial<
        Pick<
          Schedule,
          | "name"
          | "botId"
          | "promptTemplate"
          | "cron"
          | "timezone"
          | "enabled"
          | "targetScope"
          | "projectScopeMode"
          | "filterTags"
          | "targetProjectIds"
          | "inheritBotMemory"
          | "inheritBotSkills"
          | "executorOverride"
          | "reportConversationId"
          | "notifyPolicy"
          | "concurrencyPolicy"
          | "misfirePolicy"
          | "maxActiveOccurrences"
        >
      >,
      idempotencyKey?: string,
    ): Promise<Schedule> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.scheduleById, { scheduleId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.schedule ?? raw) as Schedule;
    },

    async deleteSchedule(
      scheduleId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.scheduleById, { scheduleId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async triggerSchedule(
      scheduleId: string,
      optionsOrIdempotencyKey?:
        | string
        | {
            readonly idempotencyKey?: string | undefined;
            readonly occurrenceId?: string | undefined;
            readonly conversationId?: string | undefined;
          },
    ): Promise<ScheduleTriggerResponse> {
      const options =
        typeof optionsOrIdempotencyKey === "string"
          ? { idempotencyKey: optionsOrIdempotencyKey }
          : optionsOrIdempotencyKey;
      const body: Record<string, string> = {};
      if (options?.occurrenceId) body.occurrenceId = options.occurrenceId;
      if (options?.conversationId) body.conversationId = options.conversationId;
      return request<ScheduleTriggerResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.scheduleTrigger, { scheduleId }),
        {
          method: "POST",
          body,
          ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        },
      );
    },

    async listScheduleOccurrences(scheduleId: string): Promise<ScheduleOccurrence[]> {
      const raw = await request<unknown>(
        fillRoute(BOTVIS_HTTP_ROUTES.scheduleOccurrences, { scheduleId }),
      );
      return unwrapArray<ScheduleOccurrence>(raw, "occurrences");
    },

    async listAllScheduleOccurrences(options?: {
      readonly scheduleId?: string | undefined;
      readonly botId?: string | undefined;
      readonly limit?: number | undefined;
      readonly fallbackSchedules?: ReadonlyArray<Pick<Schedule, "id">> | undefined;
    }): Promise<ScheduleOccurrence[]> {
      const params = new URLSearchParams();
      if (options?.scheduleId) params.set("scheduleId", options.scheduleId);
      if (options?.botId) params.set("botId", options.botId);
      if (options?.limit) params.set("limit", String(options.limit));
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      try {
        const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.scheduleOccurrencesAll}${suffix}`);
        return unwrapArray<ScheduleOccurrence>(raw, "occurrences");
      } catch (err) {
        const errStatus =
          typeof err === "object" && err !== null && "status" in err
            ? (err as { status?: unknown }).status
            : undefined;
        if (errStatus === 404) {
          const schedules: ReadonlyArray<Pick<Schedule, "id">> =
            options?.fallbackSchedules ??
            (await request<unknown>(BOTVIS_HTTP_ROUTES.schedules).then((raw) =>
              unwrapArray<Schedule>(raw, "schedules"),
            ));
          const filteredSchedules = options?.scheduleId
            ? schedules.filter((item) => item.id === options.scheduleId)
            : schedules;
          const settled = await Promise.allSettled(
            filteredSchedules.map((item) =>
              request<unknown>(
                fillRoute(BOTVIS_HTTP_ROUTES.scheduleOccurrences, { scheduleId: item.id }),
              ).then((raw) => unwrapArray<ScheduleOccurrence>(raw, "occurrences")),
            ),
          );
          const merged = settled.flatMap((entry) =>
            entry.status === "fulfilled" ? entry.value : [],
          );
          const scoped = options?.botId
            ? merged.filter((occ) => occ.botId === options.botId)
            : merged;
          return scoped
            .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
            .slice(0, options?.limit ?? 300);
        }
        throw err;
      }
    },

    async updateScheduleOccurrence(
      occurrenceId: string,
      input: {
        readonly status: "completed" | "failed" | "skipped";
        readonly error?: string | null | undefined;
      },
    ): Promise<ScheduleOccurrence> {
      const res = await request<{ readonly occurrence: ScheduleOccurrence }>(
        fillRoute(BOTVIS_HTTP_ROUTES.scheduleOccurrenceById, { occurrenceId }),
        {
          method: "PATCH",
          body: input,
        },
      );
      return res.occurrence;
    },

    async deleteScheduleOccurrence(occurrenceId: string): Promise<{
      readonly deleted: boolean;
      readonly occurrenceId: string;
    }> {
      return request<{
        readonly deleted: boolean;
        readonly occurrenceId: string;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.scheduleOccurrenceById, { occurrenceId }), {
        method: "DELETE",
      });
    },

    async ensureScheduleOccurrenceSession(occurrenceId: string): Promise<{
      readonly conversation: Conversation;
      readonly botId: string;
      readonly threadId: string;
      readonly created: boolean;
    }> {
      return request<{
        readonly conversation: Conversation;
        readonly botId: string;
        readonly threadId: string;
        readonly created: boolean;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.scheduleOccurrenceSession, { occurrenceId }), {
        method: "POST",
        body: {},
      });
    },

    async refineScheduleWithAi(input: {
      readonly kind: "botvis" | "host";
      readonly scheduleId?: string | undefined;
      readonly botId?: string | undefined;
      readonly instruction: string;
      readonly draft: {
        readonly name?: string | undefined;
        readonly cron?: string | undefined;
        readonly timezone?: string | undefined;
        readonly promptTemplate?: string | undefined;
        readonly enabled?: boolean | undefined;
        readonly projectScopeMode?: string | undefined;
        readonly concurrencyPolicy?: string | undefined;
        readonly misfirePolicy?: string | undefined;
      };
      readonly history?: ReadonlyArray<{
        readonly role: "user" | "assistant";
        readonly content: string;
      }>;
      readonly locale?: "zh" | "en" | undefined;
    }): Promise<ScheduleAiRefineResponse> {
      return request<ScheduleAiRefineResponse>(BOTVIS_HTTP_ROUTES.scheduleAiRefine, {
        method: "POST",
        body: input,
      });
    },

    async listProviders(): Promise<BotvisProviderInfo[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.providers);
      return unwrapArray<BotvisProviderInfo>(raw, "providers");
    },

    async listAccounts(provider?: string): Promise<AgentAccount[]> {
      const qs = toQueryString({ provider });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.accounts}${qs}`);
      return unwrapArray<AgentAccount>(raw, "accounts");
    },

    async createAccount(
      input: {
        readonly provider: string;
        readonly displayName: string;
        readonly credentialRef: string;
        readonly hostId?: string;
        readonly maxConcurrentRuns?: number;
        readonly enabled?: boolean;
      },
      idempotencyKey?: string,
    ): Promise<AgentAccount> {
      const validation = validateCredentialRef(input.credentialRef);
      if (!validation.ok) {
        throw createApiError(validation.reason ?? "Invalid credentialRef", 400, false);
      }
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.accounts, {
        method: "POST",
        body: {
          ...input,
          credentialRef: input.credentialRef.trim(),
          maxConcurrentRuns: Math.max(1, Math.trunc(input.maxConcurrentRuns ?? 2)),
          enabled: input.enabled ?? true,
        },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.account ?? raw) as AgentAccount;
    },

    async checkAccountHealth(
      accountId: string,
      idempotencyKey?: string,
    ): Promise<{ account?: AgentAccount; quotaSnapshot?: QuotaSnapshot | null }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.accountHealthCheck, { accountId }), {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async getUsageSummary(): Promise<UsageSummaryResponse> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.usage);
      const accounts = unwrapArray<AgentAccount>(raw.accounts ?? [], "accounts");
      const leases = unwrapArray<AccountLease>(raw.leases ?? raw.activeLeases ?? [], "leases");
      const quotaSnapshots = unwrapArray<QuotaSnapshot>(
        raw.quotaSnapshots ?? raw.quotas ?? [],
        "quotaSnapshots",
      );
      const byProvider = unwrapArray<UsageSummaryResponse["byProvider"][number]>(
        raw.byProvider ?? [],
        "byProvider",
      );
      return {
        totalRuns: Number(raw.totalRuns ?? 0),
        activeLeasesCount: Number(
          raw.activeLeasesCount ?? leases.filter((l) => !l.releasedAt).length,
        ),
        estimatedCostTotal: Number(raw.estimatedCostTotal ?? 0),
        accounts,
        leases,
        quotaSnapshots,
        byProvider,
      };
    },

    async getAccountUsage(accountId: string): Promise<{
      account: AgentAccount | null;
      quotaSnapshots: QuotaSnapshot[];
      leases: AccountLease[];
    }> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.usageByAccount, { accountId }),
      );
      return {
        account: (raw.account as AgentAccount | null) ?? null,
        quotaSnapshots: unwrapArray<QuotaSnapshot>(raw.quotaSnapshots ?? [], "quotaSnapshots"),
        leases: unwrapArray<AccountLease>(raw.leases ?? [], "leases"),
      };
    },

    async createRunLease(
      runId: string,
      input: { readonly accountId: string; readonly estimatedCost?: number | null },
      idempotencyKey?: string,
    ): Promise<AccountLease> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.runLeases, { runId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.lease ?? raw) as AccountLease;
    },

    async releaseRunLease(
      runId: string,
      leaseId: string,
      idempotencyKey?: string,
    ): Promise<{ ok?: boolean }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.runLeaseById, { runId, leaseId }), {
        method: "DELETE",
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async listApprovals(status?: string): Promise<ApprovalRequest[]> {
      const qs = toQueryString({ status });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.approvals}${qs}`);
      return unwrapArray<ApprovalRequest>(raw, "approvals");
    },

    async decideApproval(
      approvalId: string,
      input: {
        readonly decision: "approved" | "rejected";
        readonly note?: string;
        readonly decidedBy?: string;
      },
      idempotencyKey?: string,
    ): Promise<ApprovalRequest> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.approvalDecide, { approvalId }),
        {
          method: "POST",
          body: {
            decision: input.decision,
            decisionNote: input.note ?? "",
            note: input.note ?? "",
            decidedBy: input.decidedBy ?? "local-user",
          },
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.approval ?? raw) as ApprovalRequest;
    },

    async listAuditRecords(filter?: {
      readonly actor?: string;
      readonly action?: string;
      readonly projectId?: string;
      readonly limit?: number;
    }): Promise<AuditRecord[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.audit}${qs}`);
      return unwrapArray<AuditRecord>(raw, "records", "audit", "auditRecords");
    },

    async listMemories(filter?: {
      readonly botId?: string | undefined;
      readonly scope?: BotMemoryScope | "" | undefined;
      readonly projectId?: string | undefined;
    }): Promise<BotMemoryEntry[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.memories}${qs}`);
      return unwrapArray<BotMemoryEntry>(raw, "memories");
    },

    async saveMemory(
      input: {
        readonly botId: string;
        readonly scope: BotMemoryScope;
        readonly projectId?: string | null | undefined;
        readonly taskId?: string | null | undefined;
        readonly sourceRef?: string | undefined;
        readonly contentRef: string;
        readonly content?: string | undefined;
        readonly summary?: string | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly recallMode?: BotMemoryRecallMode | undefined;
        readonly topics?: string[] | undefined;
        readonly linkedEntityIds?: string[] | undefined;
        readonly userLocked?: boolean | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotMemoryEntry> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.memories, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.memory ?? raw) as BotMemoryEntry;
    },

    async getMemoryHistoryOptimization(): Promise<MemoryHistoryOptimizationStatus | null> {
      try {
        return await request<MemoryHistoryOptimizationStatus>(
          BOTVIS_HTTP_ROUTES.memoryHistoryOptimization,
        );
      } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 404) return null;
        throw error;
      }
    },

    async updateMemoryHistoryOptimization(action: "rollback" | "resume") {
      return request<MemoryHistoryOptimizationStatus>(
        BOTVIS_HTTP_ROUTES.memoryHistoryOptimization,
        {
          method: "POST",
          body: { action },
        },
      );
    },

    async listGlobalMemories(status?: BotMemoryStatus | ""): Promise<GlobalMemoriesResponse> {
      const qs = toQueryString({ status });
      const raw = await request<Record<string, unknown>>(
        `${BOTVIS_HTTP_ROUTES.globalMemories}${qs}`,
      );
      return {
        memories: unwrapArray<BotMemoryEntry>(raw.memories ?? raw, "memories"),
        proposals: unwrapArray<MemoryProposal>(raw.proposals ?? [], "proposals"),
      };
    },

    async createGlobalMemory(
      input: {
        readonly content: string;
        readonly summary?: string | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly recallMode?: BotMemoryRecallMode | undefined;
        readonly topics?: string[] | undefined;
        readonly sourceBotId?: string | null | undefined;
        readonly sourceRef?: string | undefined;
        readonly userLocked?: boolean | undefined;
        readonly createdBy?: string | undefined;
        readonly linkedEntityIds?: string[] | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotMemoryEntry> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.globalMemories, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.memory ?? raw) as BotMemoryEntry;
    },

    async updateMemory(
      memoryId: string,
      patch: {
        readonly content?: string | undefined;
        readonly summary?: string | undefined;
        readonly category?: BotMemoryCategory | undefined;
        readonly recallMode?: BotMemoryRecallMode | undefined;
        readonly topics?: string[] | undefined;
        readonly userLocked?: boolean | undefined;
        readonly status?: BotMemoryStatus | undefined;
        readonly linkedEntityIds?: string[] | undefined;
      },
      idempotencyKey?: string,
    ): Promise<BotMemoryEntry> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.memory ?? raw) as BotMemoryEntry;
    },

    async deleteMemory(
      memoryId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.memoryById, { memoryId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async revertMemory(
      memoryId: string,
      idempotencyKey?: string,
    ): Promise<{
      readonly revertedMemory: BotMemoryEntry;
      readonly restoredMemory: BotMemoryEntry | null;
    }> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.memoryRevert, { memoryId }),
        {
          method: "POST",
          body: {},
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return {
        revertedMemory: raw.revertedMemory as BotMemoryEntry,
        restoredMemory: (raw.restoredMemory as BotMemoryEntry | null) ?? null,
      };
    },

    async promoteMemory(
      memoryId: string,
      input: {
        readonly targetScope: "global" | "project";
        readonly targetProjectId?: string | null | undefined;
        readonly createProposal?: boolean | undefined;
        readonly botId?: string | null | undefined;
        readonly reason?: string | undefined;
      },
      idempotencyKey?: string,
    ): Promise<PromoteMemoryResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.memoryPromote, { memoryId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return {
        memory: (raw.memory as BotMemoryEntry | null) ?? null,
        proposal: (raw.proposal as MemoryProposal | null) ?? null,
      };
    },

    async listAllMemoryProposals(filter?: {
      readonly status?: MemoryProposalStatus | "" | undefined;
      readonly targetScope?: MemoryProposalTargetScope | "" | undefined;
    }): Promise<MemoryProposal[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.memoryProposalsAll}${qs}`);
      return unwrapArray<MemoryProposal>(raw, "proposals");
    },

    async resolveGlobalMemoryProposal(
      proposalId: string,
      input: ResolveMemoryProposalRequest,
      idempotencyKey?: string,
    ): Promise<ResolveMemoryProposalResponse> {
      return request<ResolveMemoryProposalResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.memoryProposalResolveGlobal, { proposalId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async getOntologyGraph(filter?: {
      readonly kind?: OntologyEntityKind | "" | undefined;
      readonly projectId?: string | undefined;
      readonly botId?: string | undefined;
      readonly q?: string | undefined;
    }): Promise<OntologyGraphSnapshot> {
      const qs = toQueryString(filter);
      const raw = await request<Record<string, unknown>>(
        `${BOTVIS_HTTP_ROUTES.ontologyGraph}${qs}`,
      );
      const graph = (raw.graph ?? raw) as Partial<OntologyGraphSnapshot>;
      const entities = Array.isArray(graph.entities) ? graph.entities : [];
      const relations = Array.isArray(graph.relations) ? graph.relations : [];
      const memoryLinks = Array.isArray(graph.memoryLinks) ? graph.memoryLinks : [];
      const memories = Array.isArray(graph.memories) ? graph.memories : [];
      const stats = graph.stats ?? {
        entityCount: entities.length,
        relationCount: relations.length,
        globalMemoryCount: memories.filter((m) => m.scope === "global").length,
        sharedProjectMemoryCount: memories.filter((m) => m.scope === "project").length,
        linkedMemoryCount: new Set(memoryLinks.map((l) => l.memoryId)).size,
      };
      return { entities, relations, memoryLinks, memories, stats };
    },

    async discoverOntology(idempotencyKey?: string): Promise<OntologyDiscoverResponse> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.ontologyDiscover, {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      const graphRaw = (raw.graph ?? {}) as Partial<OntologyGraphSnapshot>;
      const entities = Array.isArray(graphRaw.entities) ? graphRaw.entities : [];
      const relations = Array.isArray(graphRaw.relations) ? graphRaw.relations : [];
      const memoryLinks = Array.isArray(graphRaw.memoryLinks) ? graphRaw.memoryLinks : [];
      const memories = Array.isArray(graphRaw.memories) ? graphRaw.memories : [];
      return {
        synced: raw.synced as OntologyDiscoverResponse["synced"],
        discoveredEntities:
          typeof raw.discoveredEntities === "number" ? raw.discoveredEntities : undefined,
        discoveredRelations:
          typeof raw.discoveredRelations === "number" ? raw.discoveredRelations : undefined,
        graph: {
          entities,
          relations,
          memoryLinks,
          memories,
          stats: graphRaw.stats ?? {
            entityCount: entities.length,
            relationCount: relations.length,
            globalMemoryCount: memories.filter((m) => m.scope === "global").length,
            sharedProjectMemoryCount: memories.filter((m) => m.scope === "project").length,
            linkedMemoryCount: new Set(memoryLinks.map((l) => l.memoryId)).size,
          },
        },
      };
    },

    async listOntologyEntities(filter?: {
      readonly kind?: OntologyEntityKind | "" | undefined;
      readonly q?: string | undefined;
    }): Promise<OntologyEntity[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.ontologyEntities}${qs}`);
      return unwrapArray<OntologyEntity>(raw, "entities");
    },

    async createOntologyEntity(
      input: {
        readonly id?: string | undefined;
        readonly kind: OntologyEntityKind;
        readonly name: string;
        readonly summary?: string | undefined;
        readonly tags?: string[] | undefined;
        readonly refType?: OntologyEntityRefType | null | undefined;
        readonly refId?: string | null | undefined;
        readonly origin?: OntologyOrigin | undefined;
        readonly metadata?: Record<string, unknown> | undefined;
      },
      idempotencyKey?: string,
    ): Promise<OntologyEntity> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.ontologyEntities, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.entity ?? raw) as OntologyEntity;
    },

    async updateOntologyEntity(
      entityId: string,
      patch: {
        readonly name?: string | undefined;
        readonly summary?: string | undefined;
        readonly tags?: string[] | undefined;
        readonly status?: "active" | "archived" | undefined;
        readonly metadata?: Record<string, unknown> | undefined;
      },
      idempotencyKey?: string,
    ): Promise<OntologyEntity> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.entity ?? raw) as OntologyEntity;
    },

    async deleteOntologyEntity(
      entityId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityById, { entityId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async getOntologyEntityDetail(entityId: string): Promise<OntologyEntityDetail> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.ontologyEntityDetail, { entityId }),
      );
      const detail = (raw.detail ?? raw) as Partial<OntologyEntityDetail>;
      return {
        entity: detail.entity as OntologyEntity,
        outgoingRelations: Array.isArray(detail.outgoingRelations) ? detail.outgoingRelations : [],
        incomingRelations: Array.isArray(detail.incomingRelations) ? detail.incomingRelations : [],
        memories: Array.isArray(detail.memories) ? detail.memories : [],
        linkedSessions: Array.isArray(detail.linkedSessions) ? detail.linkedSessions : [],
      };
    },

    async createOntologyRelation(
      input: {
        readonly sourceEntityId: string;
        readonly targetEntityId: string;
        readonly relationType: OntologyRelationType;
        readonly label?: string | undefined;
        readonly confidence?: number | undefined;
        readonly origin?: OntologyOrigin | undefined;
        readonly sourceRef?: string | null | undefined;
        readonly metadata?: Record<string, unknown> | undefined;
      },
      idempotencyKey?: string,
    ): Promise<OntologyRelation> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.ontologyRelations, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.relation ?? raw) as OntologyRelation;
    },

    async deleteOntologyRelation(
      relationId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.ontologyRelationById, { relationId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async linkMemoryToEntity(
      memoryId: string,
      entityId: string,
      role: MemoryEntityLinkRole = "subject",
      idempotencyKey?: string,
    ): Promise<MemoryEntityLink> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.ontologyMemoryLinks, {
        method: "POST",
        body: { memoryId, entityId, role },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.link ?? raw) as MemoryEntityLink;
    },

    async unlinkMemoryFromEntity(
      memoryId: string,
      entityId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean }> {
      const qs = toQueryString({ memoryId, entityId });
      return request<{ ok: boolean }>(`${BOTVIS_HTTP_ROUTES.ontologyMemoryLinks}${qs}`, {
        method: "DELETE",
        body: { memoryId, entityId },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async linkOntologySessions(
      input: OntologySessionLinkInput,
      idempotencyKey?: string,
    ): Promise<OntologySessionLinkResponse> {
      return request<OntologySessionLinkResponse>(BOTVIS_HTTP_ROUTES.ontologySessionsLink, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async listEvents(sinceSeq?: number): Promise<DomainEvent[]> {
      const qs = toQueryString({ since: sinceSeq });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.events}${qs}`);
      return unwrapArray<DomainEvent>(raw, "events");
    },

    async listNotifications(): Promise<BotvisNotificationItem[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.notifications);
      return unwrapArray<BotvisNotificationItem>(raw, "notifications");
    },

    async rebuildProjections(idempotencyKey?: string): Promise<ProjectionsRebuildResponse> {
      return request<ProjectionsRebuildResponse>(BOTVIS_HTTP_ROUTES.projectionsRebuild, {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async exportBackup(idempotencyKey?: string): Promise<BackupBundle> {
      return request<BackupBundle>(BOTVIS_HTTP_ROUTES.backupExport, {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async restoreBackup(bundle: BackupBundle, idempotencyKey?: string): Promise<RestoreReport> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.backupRestore, {
        method: "POST",
        body: { bundle },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.report ?? raw) as RestoreReport;
    },

    async listSecrets(filter?: {
      readonly scope?: SecretScope | "" | undefined;
      readonly botId?: string | undefined;
      readonly projectId?: string | undefined;
    }): Promise<SecretMetadata[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.secrets}${qs}`);
      return unwrapArray<SecretMetadata>(raw, "secrets");
    },

    async createSecret(
      input: {
        readonly key: string;
        readonly label?: string | undefined;
        readonly value: string;
        readonly kind?: SecretKind | undefined;
        readonly scope?: SecretScope | undefined;
        readonly botId?: string | null | undefined;
        readonly projectId?: string | null | undefined;
        readonly allowedBotIds?: string[] | undefined;
        readonly allowedSkillIds?: string[] | undefined;
        readonly requireApproval?: boolean | undefined;
        readonly expiresAt?: string | null | undefined;
        readonly expiresInDays?: number | null | undefined;
      },
      idempotencyKey?: string,
    ): Promise<SecretMetadata> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.secrets, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.secret ?? raw) as SecretMetadata;
    },

    async updateSecret(
      secretId: string,
      patch: {
        readonly label?: string | undefined;
        readonly value?: string | undefined;
        readonly kind?: SecretKind | undefined;
        readonly scope?: SecretScope | undefined;
        readonly botId?: string | null | undefined;
        readonly projectId?: string | null | undefined;
        readonly allowedBotIds?: string[] | undefined;
        readonly allowedSkillIds?: string[] | undefined;
        readonly requireApproval?: boolean | undefined;
        readonly expiresAt?: string | null | undefined;
        readonly expiresInDays?: number | null | undefined;
      },
      idempotencyKey?: string,
    ): Promise<SecretMetadata> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.secretById, { secretId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.secret ?? raw) as SecretMetadata;
    },

    async deleteSecret(
      secretId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.secretById, { secretId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async listSecretAccessLogs(secretId?: string, limit?: number): Promise<SecretAccessLog[]> {
      const qs = toQueryString({ limit });
      const path = secretId
        ? `${fillRoute(BOTVIS_HTTP_ROUTES.secretAccessLogs, { secretId })}${qs}`
        : `${BOTVIS_HTTP_ROUTES.secretsAllAccessLogs}${qs}`;
      const raw = await request<unknown>(path);
      return unwrapArray<SecretAccessLog>(raw, "logs");
    },

    async exportSecretsVault(
      passphrase: string,
      idempotencyKey?: string,
    ): Promise<VaultExportResponse> {
      return request<VaultExportResponse>(BOTVIS_HTTP_ROUTES.secretsExport, {
        method: "POST",
        body: { passphrase },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async previewSecretsImport(
      input: {
        readonly format: VaultImportFormat;
        readonly payload: string;
        readonly passphrase?: string | undefined;
        readonly strategy?: VaultImportStrategy | undefined;
      },
      idempotencyKey?: string,
    ): Promise<VaultImportPreview> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.secretsImportPreview, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.preview ?? raw) as VaultImportPreview;
    },

    async importSecretsVault(
      input: {
        readonly format: VaultImportFormat;
        readonly payload: string;
        readonly passphrase?: string | undefined;
        readonly strategy: VaultImportStrategy;
      },
      idempotencyKey?: string,
    ): Promise<VaultImportResult> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.secretsImport, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.result ?? raw) as VaultImportResult;
    },

    async discoverKeychainSecrets(options?: {
      readonly includeSystem?: boolean | undefined;
      readonly query?: string | undefined;
    }): Promise<KeychainDiscoverResult> {
      const qs = toQueryString({
        includeSystem: options?.includeSystem ? "true" : undefined,
        query: options?.query?.trim() || undefined,
      });
      const raw = await request<Record<string, unknown>>(
        `${BOTVIS_HTTP_ROUTES.secretsKeychainDiscover}${qs}`,
      );
      return (raw.discovery ?? raw) as KeychainDiscoverResult;
    },

    async importKeychainSecrets(
      input: KeychainImportInput,
      idempotencyKey?: string,
    ): Promise<VaultImportResult> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.secretsKeychainImport, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.result ?? raw) as VaultImportResult;
    },

    async getSystemDataDir(): Promise<ExternalDataDirStatus> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.systemDataDir);
      return (raw.dataDir ?? raw) as ExternalDataDirStatus;
    },

    async exportMigrationBundle(idempotencyKey?: string): Promise<MigrationExportResponse> {
      return request<MigrationExportResponse>(BOTVIS_HTTP_ROUTES.migrationExport, {
        method: "POST",
        body: {},
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    async callDataHub(action: string, input: Record<string, unknown>): Promise<unknown> {
      return request<unknown>(BOTVIS_HTTP_ROUTES.dataHub, {
        method: "POST",
        body: { action, input },
      });
    },
    async getAssetHubStatus(): Promise<LocalAssetHubStatus> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.assetHubStatus);
      return (raw.status ?? raw) as LocalAssetHubStatus;
    },

    async updateAssetHubSettings(
      patch: UpdateLocalAssetHubSettingsInput,
    ): Promise<LocalAssetHubStatus> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.assetHubSettings, {
        method: "PATCH",
        body: patch,
      });
      return (raw.status ?? raw) as LocalAssetHubStatus;
    },

    async listAssetHubPlatforms(includeInactive = false): Promise<AssetHubPlatform[]> {
      const qs = toQueryString({ includeInactive: includeInactive ? "true" : undefined });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.assetHubPlatforms}${qs}`);
      return unwrapArray<AssetHubPlatform>(raw, "platforms");
    },

    async listAssetHubProjects(options?: {
      readonly includeInactive?: boolean | undefined;
      readonly query?: string | undefined;
    }): Promise<AssetHubProject[]> {
      const qs = toQueryString({
        includeInactive: options?.includeInactive ? "true" : undefined,
        query: options?.query?.trim() || undefined,
      });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.assetHubProjects}${qs}`);
      return unwrapArray<AssetHubProject>(raw, "projects");
    },

    async createAssetHubProject(input: {
      readonly name: string;
      readonly slug?: string | undefined;
      readonly project_type?: AssetHubProjectType | undefined;
      readonly category?: string | null | undefined;
      readonly description?: string | null | undefined;
      readonly logo_url?: string | null | undefined;
    }): Promise<AssetHubProject> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.assetHubProjects, {
        method: "POST",
        body: input,
      });
      return (raw.project ?? raw) as AssetHubProject;
    },

    async syncBotvisProjectsToAssetHub(): Promise<{
      createdCount: number;
      projects: AssetHubProject[];
    }> {
      return request<{ createdCount: number; projects: AssetHubProject[] }>(
        BOTVIS_HTTP_ROUTES.assetHubProjectSync,
        { method: "POST", body: {} },
      );
    },

    async updateAssetHubProject(
      projectId: string,
      patch: {
        readonly name?: string | undefined;
        readonly project_type?: AssetHubProjectType | undefined;
        readonly category?: string | null | undefined;
        readonly description?: string | null | undefined;
        readonly is_active?: boolean | undefined;
      },
    ): Promise<AssetHubProject> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubProjectById, { projectId }),
        { method: "PATCH", body: patch },
      );
      return (raw.project ?? raw) as AssetHubProject;
    },

    async deleteAssetHubProject(projectId: string): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubProjectById, { projectId }),
        { method: "DELETE" },
      );
    },

    async listAssetHubAssets(options?: {
      readonly projectId?: string | undefined;
      readonly scope?: AssetHubScope | "all" | undefined;
      readonly mediaType?: AssetHubMediaType | undefined;
      readonly category?: AssetHubAssetCategory | undefined;
      readonly status?: AssetHubAssetStatus | undefined;
      readonly query?: string | undefined;
      readonly limit?: number | undefined;
    }): Promise<AssetHubAsset[]> {
      const qs = toQueryString({
        projectId: options?.projectId,
        scope: options?.scope,
        mediaType: options?.mediaType,
        category: options?.category,
        status: options?.status,
        query: options?.query?.trim() || undefined,
        limit: options?.limit,
      });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.assetHubAssets}${qs}`);
      return unwrapArray<AssetHubAsset>(raw, "assets");
    },

    async createAssetHubAsset(input: {
      readonly project_id?: string | null | undefined;
      readonly scope?: AssetHubScope | undefined;
      readonly title: string;
      readonly description?: string | null | undefined;
      readonly asset_category?: AssetHubAssetCategory | undefined;
      readonly media_type?: AssetHubMediaType | undefined;
      readonly mime_type?: string | null | undefined;
      readonly original_filename?: string | null | undefined;
      readonly source_file_path?: string | undefined;
      readonly content_base64?: string | undefined;
      readonly content_text?: string | undefined;
      readonly tags?: string[] | undefined;
      readonly status?: AssetHubAssetStatus | undefined;
      readonly is_public_shared?: boolean | undefined;
    }): Promise<AssetHubAsset> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.assetHubAssets, {
        method: "POST",
        body: input,
      });
      return (raw.asset ?? raw) as AssetHubAsset;
    },

    async updateAssetHubAsset(
      assetId: string,
      patch: {
        readonly project_id?: string | null | undefined;
        readonly scope?: AssetHubScope | undefined;
        readonly title?: string | undefined;
        readonly description?: string | null | undefined;
        readonly asset_category?: AssetHubAssetCategory | undefined;
        readonly tags?: string[] | undefined;
        readonly status?: AssetHubAssetStatus | undefined;
        readonly is_public_shared?: boolean | undefined;
      },
    ): Promise<AssetHubAsset> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubAssetById, { assetId }),
        { method: "PATCH", body: patch },
      );
      return (raw.asset ?? raw) as AssetHubAsset;
    },

    async deleteAssetHubAsset(assetId: string): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubAssetById, { assetId }),
        { method: "DELETE" },
      );
    },

    async listAssetHubPackages(options?: {
      readonly projectId?: string | undefined;
      readonly platform?: string | undefined;
      readonly status?: string | undefined;
      readonly query?: string | undefined;
      readonly limit?: number | undefined;
    }): Promise<AssetHubContentPackage[]> {
      const qs = toQueryString({
        projectId: options?.projectId,
        platform: options?.platform,
        status: options?.status,
        query: options?.query?.trim() || undefined,
        limit: options?.limit,
      });
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.assetHubPackages}${qs}`);
      return unwrapArray<AssetHubContentPackage>(raw, "packages");
    },

    async createAssetHubPackage(input: {
      readonly project_id?: string | undefined;
      readonly platform: string;
      readonly target_platforms?: string[] | undefined;
      readonly title?: string | null | undefined;
      readonly body_text?: string | undefined;
      readonly first_comment?: string | null | undefined;
      readonly hashtags?: string[] | undefined;
      readonly status?: AssetHubPackageStatus | undefined;
      readonly attached_assets?:
        | ReadonlyArray<{
            readonly asset_id: string;
            readonly role_in_package?: AssetHubPackageAssetRole | undefined;
            readonly sort_order?: number | undefined;
          }>
        | undefined;
    }): Promise<AssetHubContentPackage> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.assetHubPackages, {
        method: "POST",
        body: input,
      });
      return (raw.package ?? raw) as AssetHubContentPackage;
    },

    async updateAssetHubPackage(
      packageId: string,
      patch: {
        readonly project_id?: string | undefined;
        readonly platform?: string | undefined;
        readonly target_platforms?: string[] | undefined;
        readonly title?: string | null | undefined;
        readonly body_text?: string | undefined;
        readonly first_comment?: string | null | undefined;
        readonly hashtags?: string[] | undefined;
        readonly status?: AssetHubPackageStatus | undefined;
        readonly attached_assets?:
          | ReadonlyArray<{
              readonly asset_id: string;
              readonly role_in_package?: AssetHubPackageAssetRole | undefined;
              readonly sort_order?: number | undefined;
            }>
          | undefined;
      },
    ): Promise<AssetHubContentPackage> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubPackageById, { packageId }),
        { method: "PATCH", body: patch },
      );
      return (raw.package ?? raw) as AssetHubContentPackage;
    },

    async reviewAssetHubPackage(
      packageId: string,
      decision: AssetHubReviewDecision,
      feedback = "",
    ): Promise<{ package: AssetHubContentPackage; queued_task_id?: string }> {
      return request<{ package: AssetHubContentPackage; queued_task_id?: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubPackageReview, { packageId }),
        { method: "POST", body: { decision, feedback } },
      );
    },

    async deleteAssetHubPackage(packageId: string): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubPackageById, { packageId }),
        { method: "DELETE" },
      );
    },

    async createAssetHubPublishRecord(input: {
      readonly package_id: string;
      readonly platform?: string | undefined;
      readonly post_url?: string | null | undefined;
      readonly published_at?: string | undefined;
      readonly status?: "published" | "failed" | "captcha_blocked" | undefined;
    }): Promise<AssetHubPublishRecord> {
      const raw = await request<Record<string, unknown>>(
        BOTVIS_HTTP_ROUTES.assetHubPublishRecords,
        { method: "POST", body: input },
      );
      return (raw.publish_record ?? raw) as AssetHubPublishRecord;
    },

    async deleteAssetHubPublishRecord(
      recordId: string,
    ): Promise<{ ok: boolean; deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetHubPublishRecordById, { recordId }),
        { method: "DELETE" },
      );
    },

    async getDistSummary(projectId?: string): Promise<{
      plans: DistributionPlan[];
      summary: DistributionDashboardSummary | null;
    }> {
      const qs = toQueryString({ projectId });
      return request(`${BOTVIS_HTTP_ROUTES.assetHubDistPlans}${qs}`);
    },

    async updateDistFlags(
      flags: Partial<Record<DistributionPlatform, Partial<DistributionPlatformFlags>>>,
    ): Promise<{ flags: DistributionFlagsMap }> {
      return request(BOTVIS_HTTP_ROUTES.assetHubDistFlags, {
        method: "PATCH",
        body: { flags },
      });
    },

    async createDistPairingCode(): Promise<{ pairing_code: string; expires_at: string }> {
      return request(BOTVIS_HTTP_ROUTES.assetHubDistPairingCode, { method: "POST" });
    },

    async controlDistTarget(body: Record<string, unknown>): Promise<Record<string, unknown>> {
      return request(BOTVIS_HTTP_ROUTES.assetHubDistControl, { method: "POST", body });
    },

    async getDistAccounts(projectId?: string): Promise<{ accounts: DistributionAccountBinding[] }> {
      const qs = toQueryString({ projectId });
      return request(`${BOTVIS_HTTP_ROUTES.assetHubDistAccounts}${qs}`);
    },

    async getDistAnalytics(params: {
      projectId: string;
      platform?: string;
      windowType?: "daily_delta" | "cumulative";
      metricScope?: "work" | "account";
      periodDays?: number;
    }): Promise<{
      grants: DistributionAnalyticsGrant[];
      snapshots: DistributionMetricSnapshot[];
      digest: DistributionOperationsDigest;
    }> {
      const qs = toQueryString(params);
      return request(`${BOTVIS_HTTP_ROUTES.assetHubDistAnalytics}${qs}`);
    },

    async mutateDistAnalytics(body: Record<string, unknown>): Promise<Record<string, unknown>> {
      return request(BOTVIS_HTTP_ROUTES.assetHubDistAnalytics, { method: "POST", body });
    },

    async getDistYoutubeStatus(): Promise<{
      youtube: {
        oauth_configured: boolean;
        missing_secret_keys: string[];
        audit_status: string;
        auto_submit_flag: boolean;
        ready_for_auto_submit: boolean;
        reason: string;
      };
    }> {
      return request(BOTVIS_HTTP_ROUTES.assetHubDistYoutubeStatus);
    },

    async listFeedback(options?: { readonly sync?: boolean }): Promise<BotvisFeedbackListResult> {
      const qs = toQueryString({
        sync: options?.sync === false ? "0" : undefined,
      });
      return request<BotvisFeedbackListResult>(`${BOTVIS_HTTP_ROUTES.feedbackList}${qs}`);
    },

    async getBotStorePrivacy(): Promise<AppTelemetryPrivacyState> {
      return request<AppTelemetryPrivacyState>(BOTVIS_HTTP_ROUTES.botStorePrivacy);
    },

    async updateBotStoreListingPrivacy(
      listingId: string,
      input: { readonly enabled: boolean; readonly expectedConsentEpoch?: number | undefined },
    ): Promise<AppTelemetryPrivacyState> {
      return request<AppTelemetryPrivacyState>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStorePrivacyByListing, { listingId }),
        { method: "PATCH", body: input },
      );
    },

    async resolveBotStoreIncident(query: {
      readonly incidentRef?: string | undefined;
      readonly threadId?: string | undefined;
      readonly systemId?: string | undefined;
      readonly packInstanceId?: string | undefined;
      readonly listingId?: string | undefined;
    }): Promise<AppDiagnosticIncidentSummary> {
      const qs = toQueryString({
        incidentRef: query.incidentRef,
        threadId: query.threadId,
        systemId: query.systemId,
        packInstanceId: query.packInstanceId,
        listingId: query.listingId,
      });
      const res = await request<{ incident: AppDiagnosticIncidentSummary }>(
        `${BOTVIS_HTTP_ROUTES.botStoreIncidentsResolve}${qs}`,
      );
      return res.incident;
    },

    async createDiagnosticPreview(input: {
      readonly incidentRef: string;
      readonly includeLogs?: boolean | undefined;
      readonly includeDependencies?: boolean | undefined;
      readonly userNote?: string | undefined;
    }): Promise<AppDiagnosticPreviewSnapshot> {
      const res = await request<{ snapshot: AppDiagnosticPreviewSnapshot }>(
        BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreview,
        { method: "POST", body: input },
      );
      return res.snapshot;
    },

    async confirmDiagnosticPreview(snapshotId: string): Promise<AppDiagnosticReceiptRecord> {
      const res = await request<{ receipt: AppDiagnosticReceiptRecord }>(
        BOTVIS_HTTP_ROUTES.botStoreDiagnosticsConfirm,
        { method: "POST", body: { snapshotId } },
      );
      return res.receipt;
    },

    async cancelDiagnosticPreview(snapshotId: string): Promise<void> {
      await request<void>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreDiagnosticsPreviewById, { snapshotId }),
        { method: "DELETE" },
      );
    },

    async listDiagnosticReceipts(): Promise<AppDiagnosticReceiptRecord[]> {
      const res = await request<{ receipts: AppDiagnosticReceiptRecord[] }>(
        BOTVIS_HTTP_ROUTES.botStoreReports,
      );
      return res.receipts ?? [];
    },

    async refreshDiagnosticReceipt(receiptRef: string): Promise<AppDiagnosticReceiptRecord> {
      const res = await request<{ receipt: AppDiagnosticReceiptRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreReportByRef, { receiptRef }),
      );
      return res.receipt;
    },

    async withdrawDiagnosticReceipt(receiptRef: string): Promise<AppDiagnosticReceiptRecord> {
      const res = await request<{ receipt: AppDiagnosticReceiptRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreReportByRef, { receiptRef }),
        { method: "DELETE" },
      );
      return res.receipt;
    },

    async getDeveloperOverview(
      range: AppAnalyticsRange = "30d",
    ): Promise<DeveloperOverviewResponse> {
      const qs = toQueryString({ range });
      return request<DeveloperOverviewResponse>(
        `${BOTVIS_HTTP_ROUTES.botStoreDeveloperOverview}${qs}`,
      );
    },

    async getDeveloperAppAnalytics(
      listingId: string,
      range: AppAnalyticsRange = "30d",
    ): Promise<DeveloperAppAnalyticsResponse> {
      const qs = toQueryString({ range });
      return request<DeveloperAppAnalyticsResponse>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppAnalytics, { listingId })}${qs}`,
      );
    },

    async listDeveloperAppIssues(
      listingId: string,
      query?: {
        readonly range?: AppAnalyticsRange | undefined;
        readonly status?: AppIssueStatus | undefined;
        readonly source?: AppErrorSource | undefined;
        readonly severity?: AppIssueSeverity | undefined;
        readonly version?: string | undefined;
        readonly cursor?: string | undefined;
        readonly limit?: number | undefined;
      },
    ): Promise<DeveloperIssuesListResponse> {
      const qs = toQueryString({
        range: query?.range,
        status: query?.status,
        source: query?.source,
        severity: query?.severity,
        version: query?.version,
        cursor: query?.cursor,
        limit: query?.limit,
      });
      return request<DeveloperIssuesListResponse>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssues, { listingId })}${qs}`,
      );
    },

    async getDeveloperAppIssueDetail(
      listingId: string,
      groupId: string,
    ): Promise<DeveloperIssueDetailResponse> {
      return request<DeveloperIssueDetailResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueDetail, { listingId, groupId }),
      );
    },

    async getDeveloperIssueReportSample(
      listingId: string,
      groupId: string,
      reportId: string,
    ): Promise<DeveloperErrorReportSample> {
      const res = await request<{ sample: DeveloperErrorReportSample }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueReportSample, {
          listingId,
          groupId,
          reportId,
        }),
      );
      return res.sample;
    },

    async updateDeveloperAppIssueStatus(
      listingId: string,
      groupId: string,
      patch: DeveloperIssuePatchInput,
    ): Promise<DeveloperIssueDetailResponse["issue"]> {
      const res = await request<{ issue: DeveloperIssueDetailResponse["issue"] }>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppIssueDetail, { listingId, groupId }),
        { method: "PATCH", body: patch },
      );
      return res.issue;
    },

    async listDeveloperAppVersions(listingId: string): Promise<DeveloperAppVersionsResponse> {
      return request<DeveloperAppVersionsResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.botStoreDeveloperAppVersions, { listingId }),
      );
    },

    async listDeveloperWorkspaces(): Promise<DeveloperAppWorkspaceStatus[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.developerWorkspaces);
      return unwrapArray<DeveloperAppWorkspaceStatus>(raw, "workspaces");
    },

    async getDeveloperWorkspace(slug: string): Promise<DeveloperAppWorkspaceStatus> {
      const raw = await request<
        { workspace?: DeveloperAppWorkspaceStatus } & Record<string, unknown>
      >(fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceBySlug, { slug }));
      return (raw.workspace ?? raw) as DeveloperAppWorkspaceStatus;
    },

    async syncDeveloperWorkspace(
      slug: string,
      input?: DeveloperWorkspaceSyncInput,
    ): Promise<DeveloperWorkspaceSyncResult> {
      return request<DeveloperWorkspaceSyncResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceSync, { slug }),
        { method: "POST", body: input ?? {} },
      );
    },

    async relinkDeveloperWorkspace(
      slug: string,
      input: Omit<DeveloperWorkspaceRelinkInput, "slug"> & { readonly slug?: string | undefined },
    ): Promise<DeveloperWorkspaceRelinkResult> {
      return request<DeveloperWorkspaceRelinkResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceRelink, { slug }),
        { method: "POST", body: { ...input, slug: input.slug ?? slug } },
      );
    },

    async checkoutDeveloperWorkspace(
      slug: string,
      input: Omit<DeveloperWorkspaceCheckoutInput, "slug"> & { readonly slug?: string | undefined },
    ): Promise<DeveloperWorkspaceCheckoutResult> {
      return request<DeveloperWorkspaceCheckoutResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceCheckout, { slug }),
        { method: "POST", body: { ...input, slug: input.slug ?? slug } },
      );
    },

    async previewDeveloperWorkspaceBundles(
      slug: string,
      version?: string,
    ): Promise<DeveloperWorkspaceBundlePreview> {
      const raw = await request<
        { preview?: DeveloperWorkspaceBundlePreview } & Record<string, unknown>
      >(fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceBundlePreview, { slug }), {
        method: "POST",
        body: version ? { version } : {},
      });
      return (raw.preview ?? raw) as DeveloperWorkspaceBundlePreview;
    },

    async retryDeveloperWorkspaceArtifacts(slug: string): Promise<{
      readonly ok: boolean;
      readonly workspace?: DeveloperAppWorkspaceStatus | undefined;
      readonly error?: string | undefined;
      readonly pendingRetry?: boolean | undefined;
      readonly secretFindings?: DeveloperWorkspaceBundlePreview["secretFindings"] | undefined;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceRetryArtifacts, { slug }), {
        method: "POST",
        body: {},
      });
    },

    async installDeveloperWorkspaceDevApp(
      slug: string,
      input?: InstallLocalDevAppInput,
    ): Promise<InstallLocalDevAppResult> {
      return request<InstallLocalDevAppResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceInstallDev, { slug }),
        { method: "POST", body: input ?? {} },
      );
    },

    async uninstallDeveloperWorkspaceDevApp(slug: string): Promise<UninstallLocalDevAppResult> {
      return request<UninstallLocalDevAppResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerWorkspaceInstallDev, { slug }),
        { method: "DELETE" },
      );
    },

    async listDeveloperSandboxes(): Promise<SandboxEnvironmentInstance[]> {
      const raw = await request<unknown>(BOTVIS_HTTP_ROUTES.developerSandboxes);
      return unwrapArray<SandboxEnvironmentInstance>(raw, "sandboxes");
    },

    async startDeveloperSandbox(
      input: StartSandboxEnvironmentInput,
    ): Promise<SandboxEnvironmentInstance> {
      const raw = await request<{ sandbox?: SandboxEnvironmentInstance } & Record<string, unknown>>(
        BOTVIS_HTTP_ROUTES.developerSandboxes,
        { method: "POST", body: input },
      );
      return (raw.sandbox ?? raw) as SandboxEnvironmentInstance;
    },

    async stopDeveloperSandbox(sandboxId: string): Promise<SandboxEnvironmentInstance> {
      const raw = await request<{ sandbox?: SandboxEnvironmentInstance } & Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerSandboxStop, { sandboxId }),
        { method: "POST", body: {} },
      );
      return (raw.sandbox ?? raw) as SandboxEnvironmentInstance;
    },

    async resetDeveloperSandbox(sandboxId: string): Promise<SandboxEnvironmentInstance> {
      const raw = await request<{ sandbox?: SandboxEnvironmentInstance } & Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerSandboxReset, { sandboxId }),
        { method: "POST", body: {} },
      );
      return (raw.sandbox ?? raw) as SandboxEnvironmentInstance;
    },

    async destroyDeveloperSandbox(sandboxId: string): Promise<{ readonly ok: boolean }> {
      return request<{ readonly ok: boolean }>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerSandboxById, { sandboxId }),
        { method: "DELETE" },
      );
    },

    async issueDeveloperSandboxOpenUrl(
      sandboxId: string,
    ): Promise<{ readonly url: string; readonly expiresAt?: string | null | undefined }> {
      return request<{ readonly url: string; readonly expiresAt?: string | null | undefined }>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerSandboxOpenUrl, { sandboxId }),
        { method: "POST", body: {} },
      );
    },

    async sideloadDeveloperSandboxApp(
      sandboxId: string,
      input: SideloadSandboxAppInput,
    ): Promise<SideloadSandboxAppResult> {
      return request<SideloadSandboxAppResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.developerSandboxSideload, { sandboxId }),
        { method: "POST", body: input },
      );
    },

    async getSandboxRuntimeInfo(): Promise<SandboxRuntimeBannerInfo> {
      return request<SandboxRuntimeBannerInfo>(BOTVIS_HTTP_ROUTES.developerSandboxRuntimeInfo);
    },

    async submitFeedback(input: BotvisFeedbackCreateInput): Promise<BotvisFeedbackItem> {
      const raw = await request<{ ok?: boolean; feedback?: BotvisFeedbackItem }>(
        BOTVIS_HTTP_ROUTES.feedbackList,
        {
          method: "POST",
          body: input,
        },
      );
      return raw.feedback as BotvisFeedbackItem;
    },

    async replyToFeedback(
      feedbackId: string,
      message: string,
    ): Promise<{ readonly feedback: BotvisFeedbackItem; readonly reply: BotvisFeedbackReply }> {
      const raw = await request<{
        ok?: boolean;
        feedback: BotvisFeedbackItem;
        reply: BotvisFeedbackReply;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.feedbackReply, { feedbackId }), {
        method: "POST",
        body: { message },
      });
      return { feedback: raw.feedback, reply: raw.reply };
    },

    async markFeedbackRead(feedbackId: string): Promise<BotvisFeedbackListResult> {
      return request<BotvisFeedbackListResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.feedbackMarkRead, { feedbackId }),
        {
          method: "POST",
          body: {},
        },
      );
    },

    resolveAssetHubMediaUrl(r2Key: string): string {
      const encoded = r2Key
        .replace(/^\/+/, "")
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const prefix = BOTVIS_HTTP_ROUTES.assetHubMedia.replace(/\*$/, "");
      return appendMediaAuthQuery(`${baseUrl}${prefix}${encoded}`);
    },

    async importMigrationBundle(
      bundle: MigrationAssetBundle,
      validatePaths = true,
      idempotencyKey?: string,
    ): Promise<MigrationImportReport> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.migrationImport, {
        method: "POST",
        body: { bundle, validatePaths },
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.report ?? raw) as MigrationImportReport;
    },

    async listQuickCommands(filter?: ListQuickCommandsFilter): Promise<ListQuickCommandsResponse> {
      const qs = toQueryString(filter ? { ...filter } : undefined);
      const raw = await request<Record<string, unknown>>(
        `${BOTVIS_HTTP_ROUTES.quickCommands}${qs}`,
      );
      return {
        commands: unwrapArray<QuickCommand>(raw.commands ?? raw, "commands"),
        activeRuns: unwrapArray<QuickCommandRun>(raw.activeRuns ?? [], "activeRuns"),
      };
    },

    async createQuickCommand(
      input: CreateQuickCommandInput,
      idempotencyKey?: string,
    ): Promise<QuickCommand> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.quickCommands, {
        method: "POST",
        body: input,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return (raw.command ?? raw) as QuickCommand;
    },

    async updateQuickCommand(
      commandId: string,
      patch: UpdateQuickCommandInput,
      idempotencyKey?: string,
    ): Promise<QuickCommand> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandById, { commandId }),
        {
          method: "PATCH",
          body: patch,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.command ?? raw) as QuickCommand;
    },

    async deleteQuickCommand(
      commandId: string,
      idempotencyKey?: string,
    ): Promise<{ ok: boolean; id: string }> {
      return request<{ ok: boolean; id: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandById, { commandId }),
        {
          method: "DELETE",
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
    },

    async runQuickCommand(
      commandId: string,
      input?: { readonly triggeredBy?: "user" | "bot_ui" | "project_ui" | undefined },
      idempotencyKey?: string,
    ): Promise<RunQuickCommandResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRun, { commandId }),
        {
          method: "POST",
          body: input ?? {},
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return {
        run: raw.run as QuickCommandRun,
        command: raw.command as QuickCommand,
      };
    },

    async stopQuickCommandRun(runId: string, idempotencyKey?: string): Promise<QuickCommandRun> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunStop, { runId }),
        {
          method: "POST",
          body: {},
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return (raw.run ?? raw) as QuickCommandRun;
    },

    async listQuickCommandRuns(commandId: string, limit?: number): Promise<QuickCommandRun[]> {
      const qs = toQueryString({ limit });
      const raw = await request<unknown>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRuns, { commandId })}${qs}`,
      );
      return unwrapArray<QuickCommandRun>(raw, "runs");
    },

    async getQuickCommandRun(runId: string): Promise<QuickCommandRun> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunById, { runId }),
      );
      return (raw.run ?? raw) as QuickCommandRun;
    },

    async getQuickCommandRunLogs(
      runId: string,
      params?: { readonly offset?: number | undefined; readonly limit?: number | undefined },
    ): Promise<QuickCommandRunLogsResponse> {
      const qs = toQueryString(params);
      return request<QuickCommandRunLogsResponse>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunLogs, { runId })}${qs}`,
      );
    },

    async listQuickCommandProposals(
      filter?: ListQuickCommandProposalsFilter,
    ): Promise<QuickCommandProposal[]> {
      const qs = toQueryString(filter ? { ...filter } : undefined);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.quickCommandProposals}${qs}`);
      return unwrapArray<QuickCommandProposal>(raw, "proposals");
    },

    async resolveQuickCommandProposal(
      proposalId: string,
      input: ResolveQuickCommandProposalInput,
      idempotencyKey?: string,
    ): Promise<ResolveQuickCommandProposalResponse> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandProposalResolve, { proposalId }),
        {
          method: "POST",
          body: input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      );
      return {
        proposal: raw.proposal as QuickCommandProposal,
        commands: unwrapArray<QuickCommand>(raw.commands ?? [], "commands"),
        message: (raw.message as ConversationMessage | null | undefined) ?? null,
      };
    },

    streamQuickCommandRunLogs(
      runId: string,
      handlers: StreamQuickCommandRunLogsHandlers,
    ): BotvisSseSubscription {
      return streamRunLogsByUrl<QuickCommandRun>(
        fillRoute(BOTVIS_HTTP_ROUTES.quickCommandRunStream, { runId }),
        handlers,
        "Failed to stream quick command logs",
      );
    },

    async listBackgroundRuns(filter?: ListBackgroundRunsFilter): Promise<SessionBackgroundRun[]> {
      const qs = toQueryString(filter ? { ...filter } : undefined);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.backgroundRuns}${qs}`);
      return unwrapArray<SessionBackgroundRun>(raw, "runs");
    },

    async startBackgroundRun(input: StartBackgroundRunInput): Promise<SessionBackgroundRun> {
      const raw = await request<Record<string, unknown>>(BOTVIS_HTTP_ROUTES.backgroundRuns, {
        method: "POST",
        body: input,
      });
      return (raw.run ?? raw) as SessionBackgroundRun;
    },

    async getBackgroundRun(runId: string): Promise<SessionBackgroundRun> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunById, { runId }),
      );
      return (raw.run ?? raw) as SessionBackgroundRun;
    },

    async stopBackgroundRun(runId: string): Promise<SessionBackgroundRun> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunStop, { runId }),
        {
          method: "POST",
          body: {},
        },
      );
      return (raw.run ?? raw) as SessionBackgroundRun;
    },

    async restartBackgroundRun(
      runId: string,
      triggeredBy?: SessionBackgroundTriggeredBy,
    ): Promise<SessionBackgroundRun> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunRestart, { runId }),
        {
          method: "POST",
          body: triggeredBy ? { triggeredBy } : {},
        },
      );
      return (raw.run ?? raw) as SessionBackgroundRun;
    },

    async getBackgroundRunLogs(
      runId: string,
      opts?: { readonly offset?: number; readonly limit?: number },
    ): Promise<BackgroundRunLogsResponse> {
      const qs = toQueryString(opts ? { ...opts } : undefined);
      return request<BackgroundRunLogsResponse>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunLogs, { runId })}${qs}`,
      );
    },

    subscribeBackgroundRunStream(
      runId: string,
      handlers: StreamBackgroundRunLogsHandlers,
    ): BotvisSseSubscription {
      return streamRunLogsByUrl<SessionBackgroundRun>(
        fillRoute(BOTVIS_HTTP_ROUTES.backgroundRunStream, { runId }),
        handlers,
        "Failed to stream session background logs",
      );
    },

    async getAccountState(): Promise<BotvisAccountState> {
      const raw = await request<{ account: BotvisAccountState }>(BOTVIS_HTTP_ROUTES.accountState);
      return raw.account;
    },

    async getOnboardingState(): Promise<BotvisOnboardingState> {
      const raw = await request<{ onboarding: BotvisOnboardingState }>(
        BOTVIS_HTTP_ROUTES.accountOnboarding,
      );
      return raw.onboarding;
    },

    async updateOnboardingState(
      patch: Partial<BotvisOnboardingState>,
    ): Promise<BotvisOnboardingState> {
      const raw = await request<{ onboarding: BotvisOnboardingState }>(
        BOTVIS_HTTP_ROUTES.accountOnboarding,
        { method: "PUT", body: patch },
      );
      return raw.onboarding;
    },

    async startDesktopOAuth(input?: {
      readonly redirectUri?: string | undefined;
      readonly useLoopbackServer?: boolean | undefined;
      readonly locale?: string | undefined;
      readonly preferredMethod?: "wechat" | "phone" | "google" | "auto" | undefined;
    }): Promise<BotvisOAuthStartResponse> {
      return request<BotvisOAuthStartResponse>(BOTVIS_HTTP_ROUTES.accountOAuthStart, {
        method: "POST",
        body: input ?? {},
      });
    },

    async completeDesktopOAuth(input: {
      readonly code?: string | undefined;
      readonly state?: string | undefined;
      readonly callbackUrl?: string | undefined;
      readonly deviceName?: string | undefined;
    }): Promise<BotvisAccountState> {
      const raw = await request<{ account: BotvisAccountState }>(
        BOTVIS_HTTP_ROUTES.accountOAuthComplete,
        { method: "POST", body: input },
      );
      return raw.account;
    },

    async startWechatQrLogin(input?: {
      readonly locale?: string | undefined;
      readonly colorScheme?: "light" | "dark" | undefined;
    }): Promise<BotvisWechatQrStartResponse> {
      return request<BotvisWechatQrStartResponse>(BOTVIS_HTTP_ROUTES.accountWechatQrStart, {
        method: "POST",
        body: input ?? {},
      });
    },

    async pollWechatQrLogin(attemptId: string): Promise<BotvisWechatQrPollResponse> {
      return request<BotvisWechatQrPollResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.accountWechatQrPoll, { attemptId }),
      );
    },

    async completeWechatQrLogin(input: {
      readonly attemptId: string;
      readonly loginToken?: string | undefined;
    }): Promise<BotvisWechatQrPollResponse> {
      return request<BotvisWechatQrPollResponse>(BOTVIS_HTTP_ROUTES.accountWechatQrComplete, {
        method: "POST",
        body: input,
      });
    },

    async connectAccountApiKey(apiKey: string): Promise<BotvisAccountState> {
      const raw = await request<{ account: BotvisAccountState }>(
        BOTVIS_HTTP_ROUTES.accountApiKeyConnect,
        { method: "POST", body: { apiKey } },
      );
      return raw.account;
    },

    async refreshAccountWallet(): Promise<BotvisAccountState> {
      const raw = await request<{ account: BotvisAccountState }>(
        BOTVIS_HTTP_ROUTES.accountWalletRefresh,
        { method: "POST", body: {} },
      );
      return raw.account;
    },

    async getCreditUsageHistory(
      query?: BotvisAccountUsageQuery,
    ): Promise<BotvisAccountUsageResponse> {
      const sp = new URLSearchParams();
      if (query?.days !== undefined) sp.set("days", String(query.days));
      if (query?.page !== undefined) sp.set("page", String(query.page));
      if (query?.pageSize !== undefined) sp.set("pageSize", String(query.pageSize));
      if (query?.category !== undefined) sp.set("category", query.category);
      const qs = sp.toString();
      const raw = await request<{ usage: BotvisAccountUsageResponse }>(
        `${BOTVIS_HTTP_ROUTES.accountUsage}${qs ? `?${qs}` : ""}`,
      );
      return raw.usage;
    },

    async provisionCliCredentials(input?: {
      readonly forceRotate?: boolean | undefined;
      readonly deviceName?: string | undefined;
    }): Promise<BotvisCliCredentialsResult> {
      const raw = await request<{ credentials: BotvisCliCredentialsResult }>(
        BOTVIS_HTTP_ROUTES.accountCliCredentials,
        { method: "POST", body: input ?? {} },
      );
      return raw.credentials;
    },

    async logoutAccount(): Promise<BotvisAccountState> {
      const raw = await request<{ account: BotvisAccountState }>(BOTVIS_HTTP_ROUTES.accountLogout, {
        method: "POST",
        body: {},
      });
      return raw.account;
    },

    async getBillingCatalog(options?: {
      readonly refresh?: boolean | undefined;
    }): Promise<BotvisBillingCatalog> {
      const raw = await request<{ catalog: BotvisBillingCatalog }>(
        `${BOTVIS_HTTP_ROUTES.billingCatalog}${options?.refresh ? "?refresh=true" : ""}`,
      );
      return raw.catalog;
    },

    async createBillingCheckout(
      input: BotvisBillingCheckoutInput,
    ): Promise<BotvisBillingCheckoutResult> {
      const raw = await request<{ order: BotvisBillingCheckoutResult }>(
        BOTVIS_HTTP_ROUTES.billingCheckout,
        { method: "POST", body: input },
      );
      return raw.order;
    },

    async getBillingOrderStatus(orderId: string): Promise<{
      readonly order: BotvisBillingOrderStatus;
      readonly account: BotvisAccountState;
    }> {
      return request<{
        readonly order: BotvisBillingOrderStatus;
        readonly account: BotvisAccountState;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.billingOrderStatus, { orderId }));
    },

    async getOfficialCodexStatus(): Promise<BotvisOfficialCodexStatus> {
      const raw = await request<{ status: BotvisOfficialCodexStatus }>(
        BOTVIS_HTTP_ROUTES.officialCodexStatus,
      );
      return raw.status;
    },

    async setupOfficialCodex(input?: {
      readonly autoInstall?: boolean | undefined;
      readonly setAsDefault?: boolean | undefined;
      readonly displayName?: string | undefined;
      readonly defaultModel?: string | undefined;
    }): Promise<BotvisOfficialCodexSetupResult> {
      return request<BotvisOfficialCodexSetupResult>(BOTVIS_HTTP_ROUTES.officialCodexSetup, {
        method: "POST",
        body: input ?? {},
      });
    },

    async startOfficialCodexInstall(): Promise<BotvisOfficialCodexStatus> {
      const raw = await request<{ status: BotvisOfficialCodexStatus }>(
        BOTVIS_HTTP_ROUTES.officialCodexInstallStart,
        { method: "POST", body: {} },
      );
      return raw.status;
    },

    async getOfficialClaudeStatus(): Promise<BotvisOfficialClaudeStatus> {
      const raw = await request<{ status: BotvisOfficialClaudeStatus }>(
        BOTVIS_HTTP_ROUTES.officialClaudeStatus,
      );
      return raw.status;
    },

    async setupOfficialClaude(input?: {
      readonly autoInstall?: boolean | undefined;
      readonly displayName?: string | undefined;
    }): Promise<BotvisOfficialClaudeSetupResult> {
      return request<BotvisOfficialClaudeSetupResult>(BOTVIS_HTTP_ROUTES.officialClaudeSetup, {
        method: "POST",
        body: input ?? {},
      });
    },

    async startOfficialClaudeInstall(): Promise<BotvisOfficialClaudeStatus> {
      const raw = await request<{ status: BotvisOfficialClaudeStatus }>(
        BOTVIS_HTTP_ROUTES.officialClaudeInstallStart,
        { method: "POST", body: {} },
      );
      return raw.status;
    },

    async getCapabilitiesCatalog(options?: { readonly refresh?: boolean | undefined }): Promise<{
      readonly catalog: BotvisCapabilityCatalog;
      readonly config: BotvisCapabilityConfigMap;
    }> {
      return request<{
        readonly catalog: BotvisCapabilityCatalog;
        readonly config: BotvisCapabilityConfigMap;
      }>(`${BOTVIS_HTTP_ROUTES.capabilitiesCatalog}${options?.refresh ? "?refresh=true" : ""}`);
    },

    async getModelPricingTable(options?: {
      readonly refresh?: boolean | undefined;
    }): Promise<BotvisModelPricingTable> {
      const raw = await request<{ table: BotvisModelPricingTable }>(
        `${BOTVIS_HTTP_ROUTES.modelPricingCatalog}${options?.refresh ? "?refresh=true" : ""}`,
      );
      return raw.table;
    },

    async getCapabilitiesConfig(): Promise<BotvisCapabilityConfigMap> {
      const raw = await request<{ config: BotvisCapabilityConfigMap }>(
        BOTVIS_HTTP_ROUTES.capabilitiesConfig,
      );
      return raw.config;
    },

    async updateCapabilitySlotConfig(input: {
      readonly capability: BotvisCapabilityCode;
      readonly mode?: BotvisCapabilityChannelMode | undefined;
      readonly gatewayModel?: string | null | undefined;
      readonly gatewayResolution?: string | null | undefined;
      readonly gatewayDuration?: number | null | undefined;
      readonly byok?:
        | (Partial<BotvisByokSlotConfig> & {
            readonly apiKey?: string | undefined;
            readonly clearApiKey?: boolean | undefined;
          })
        | undefined;
    }): Promise<BotvisCapabilityConfigMap> {
      const raw = await request<{ config: BotvisCapabilityConfigMap }>(
        BOTVIS_HTTP_ROUTES.capabilitiesConfig,
        { method: "PUT", body: input },
      );
      return raw.config;
    },

    async invokeCapability(
      input: BotvisCapabilityInvokeRequest,
    ): Promise<BotvisCapabilityInvokeResponse> {
      return request<BotvisCapabilityInvokeResponse>(BOTVIS_HTTP_ROUTES.capabilitiesInvoke, {
        method: "POST",
        body: input,
      });
    },

    async listMcpConnectors(): Promise<McpConnectorsInventoryResponse> {
      return request<McpConnectorsInventoryResponse>(BOTVIS_HTTP_ROUTES.mcpConnectors);
    },

    async getCodexAudioGenStatus(): Promise<CodexAudioGenStatus> {
      const raw = await request<{ status: CodexAudioGenStatus }>(
        BOTVIS_HTTP_ROUTES.codexAudioGenStatus,
      );
      return raw.status;
    },

    async updateCodexAudioGenSettings(
      input: UpdateCodexAudioGenSettingsInput,
    ): Promise<CodexAudioGenStatus> {
      const raw = await request<{ status: CodexAudioGenStatus }>(
        BOTVIS_HTTP_ROUTES.codexAudioGenSettings,
        {
          method: "PATCH",
          body: input,
        },
      );
      return raw.status;
    },

    async createCustomMcpConnector(
      input: CreateCustomMcpConnectorInput,
    ): Promise<McpConnectorItem> {
      const raw = await request<{ connector: McpConnectorItem }>(BOTVIS_HTTP_ROUTES.mcpConnectors, {
        method: "POST",
        body: input,
      });
      return raw.connector;
    },

    async updateCustomMcpConnector(
      connectorId: string,
      patch: UpdateCustomMcpConnectorInput,
    ): Promise<McpConnectorItem> {
      const raw = await request<{ connector: McpConnectorItem }>(
        fillRoute(BOTVIS_HTTP_ROUTES.mcpConnectorById, { connectorId }),
        {
          method: "PATCH",
          body: patch,
        },
      );
      return raw.connector;
    },

    async deleteCustomMcpConnector(connectorId: string): Promise<{ ok: boolean }> {
      return request<{ ok: boolean }>(
        fillRoute(BOTVIS_HTTP_ROUTES.mcpConnectorById, { connectorId }),
        {
          method: "DELETE",
        },
      );
    },

    async toggleMcpConnectorSources(
      sources: ReadonlyArray<McpConnectorSourceTarget>,
      enabled: boolean,
    ): Promise<McpConnectorSourceActionResult> {
      return request<McpConnectorSourceActionResult>(BOTVIS_HTTP_ROUTES.mcpConnectorSourcesToggle, {
        method: "POST",
        body: { sources, enabled },
      });
    },

    async deleteMcpConnectorSources(
      sources: ReadonlyArray<McpConnectorSourceTarget>,
    ): Promise<McpConnectorSourceActionResult> {
      return request<McpConnectorSourceActionResult>(BOTVIS_HTTP_ROUTES.mcpConnectorSourcesDelete, {
        method: "POST",
        body: { sources },
      });
    },

    async getMcpConnectorsOrganizePlan(): Promise<McpConnectorsOrganizePlan> {
      return request<McpConnectorsOrganizePlan>(BOTVIS_HTTP_ROUTES.mcpConnectorsOrganizePlan);
    },

    async applyMcpConnectorsOrganize(
      operations: ReadonlyArray<McpOrganizeOperation>,
    ): Promise<McpConnectorsOrganizeApplyResult> {
      return request<McpConnectorsOrganizeApplyResult>(
        BOTVIS_HTTP_ROUTES.mcpConnectorsOrganizeApply,
        {
          method: "POST",
          body: { operations },
        },
      );
    },

    async updateMcpConnectorsRepairSettings(
      settings: McpConnectorsRepairSettings,
    ): Promise<{ settings: McpConnectorsRepairSettings }> {
      return request<{ settings: McpConnectorsRepairSettings }>(
        BOTVIS_HTTP_ROUTES.mcpConnectorsRepairSettings,
        {
          method: "PATCH",
          body: settings,
        },
      );
    },

    async previewMcpConnectorsMigration(): Promise<McpMigrationPreviewResponse> {
      return request<McpMigrationPreviewResponse>(BOTVIS_HTTP_ROUTES.mcpConnectorsMigratePreview);
    },

    async applyMcpConnectorsMigration(
      items: ReadonlyArray<McpMigrationApplyItemInput>,
    ): Promise<McpMigrationApplyResponse> {
      return request<McpMigrationApplyResponse>(BOTVIS_HTTP_ROUTES.mcpConnectorsMigrateApply, {
        method: "POST",
        body: { items },
      });
    },

    async refreshManagedMcpConnector(connectorId: string): Promise<{
      ok: boolean;
      connectorId: string;
      lifecycleState: string;
      indexedToolCount: number;
      code?: string;
      error?: string;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.mcpConnectorRefresh, { connectorId }), {
        method: "POST",
      });
    },

    async runManagedMcpConnectorAction(
      connectorId: string,
      action: ManagedConnectorAction,
    ): Promise<{
      ok: boolean;
      connector?: ManagedMcpConnectorSummary | null;
      code?: string;
      error?: string;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.mcpConnectorAction, { connectorId }), {
        method: "POST",
        body: { action },
      });
    },

    async clearBotToolAffinity(botId: string): Promise<{ ok: boolean; cleared: number }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.botToolAffinityClear, { botId }), {
        method: "POST",
      });
    },

    // Optional ChatGPT Dot web companion relay
    async getChatGptDotStatus(): Promise<ChatGptDotStatusResponse> {
      return request<ChatGptDotStatusResponse>(BOTVIS_HTTP_ROUTES.chatGptDotStatus);
    },

    async listChatGptDotBindings(): Promise<ChatGptDotBindingWithRuntime[]> {
      const raw = await request<{ bindings: ChatGptDotBindingWithRuntime[] }>(
        BOTVIS_HTTP_ROUTES.chatGptDotBindings,
      );
      return unwrapArray<ChatGptDotBindingWithRuntime>(raw.bindings, "bindings");
    },

    async createChatGptDotBinding(
      input: CreateChatGptDotBindingInput,
    ): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        BOTVIS_HTTP_ROUTES.chatGptDotBindings,
        { method: "POST", body: input },
      );
      return raw.binding;
    },

    async updateChatGptDotBinding(
      bindingId: string,
      patch: UpdateChatGptDotBindingInput,
    ): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingById, { bindingId }),
        { method: "PATCH", body: patch },
      );
      return raw.binding;
    },

    async deleteChatGptDotBinding(
      bindingId: string,
      options?: { readonly clearProfile?: boolean },
    ): Promise<{ ok: true; deletedId: string }> {
      const query = options?.clearProfile ? "?clearProfile=1" : "";
      return request<{ ok: true; deletedId: string }>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingById, { bindingId })}${query}`,
        { method: "DELETE" },
      );
    },

    async prepareChatGptDotLogin(bindingId: string): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingPrepare, { bindingId }),
        { method: "POST" },
      );
      return raw.binding;
    },

    async verifyChatGptDotBinding(bindingId: string): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingVerify, { bindingId }),
        { method: "POST" },
      );
      return raw.binding;
    },

    async toggleChatGptDotBinding(
      bindingId: string,
      enabled: boolean,
    ): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingToggle, { bindingId }),
        { method: "POST", body: { enabled } },
      );
      return raw.binding;
    },

    async syncChatGptDotBinding(bindingId: string): Promise<ChatGptDotMessagesResponse> {
      return request<ChatGptDotMessagesResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingSync, { bindingId }),
        { method: "POST" },
      );
    },

    async listChatGptDotMessages(bindingId: string): Promise<ChatGptDotMessagesResponse> {
      return request<ChatGptDotMessagesResponse>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingMessages, { bindingId }),
      );
    },

    async sendChatGptDotMessage(
      bindingId: string,
      input: SendChatGptDotMessageInput,
    ): Promise<{
      binding: ChatGptDotBindingWithRuntime;
      message: ChatGptDotMessagesResponse["messages"][number];
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingMessages, { bindingId }), {
        method: "POST",
        body: input,
      });
    },

    async clearChatGptDotLocalHistory(bindingId: string): Promise<ChatGptDotBindingWithRuntime> {
      const raw = await request<{ binding: ChatGptDotBindingWithRuntime }>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingClearLocal, { bindingId }),
        { method: "POST" },
      );
      return raw.binding;
    },

    async forwardToChatGptDot(
      bindingId: string,
      input: ForwardToChatGptDotInput,
    ): Promise<ForwardToChatGptDotResult> {
      return request<ForwardToChatGptDotResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingForward, { bindingId }),
        { method: "POST", body: input },
      );
    },

    getChatGptDotImageUrl(bindingId: string, imageName: string): string {
      return `${baseUrl}${fillRoute(BOTVIS_HTTP_ROUTES.chatGptDotBindingImage, { bindingId, imageName })}`;
    },

    async getGetTokenStatus(): Promise<GetTokenIntegrationStatus> {
      const raw = await request<{ status: GetTokenIntegrationStatus }>(
        BOTVIS_HTTP_ROUTES.getTokenStatus,
      );
      return raw.status;
    },

    async exchangeGetTokenPortalLogin(input: {
      readonly loginToken: string;
      readonly deviceName?: string | undefined;
      readonly webOrigin?: string | undefined;
    }): Promise<{
      readonly user: {
        readonly id: string | number;
        readonly name: string;
        readonly email: string | null;
      };
      readonly apiKey: string;
      readonly baseUrl: string;
      readonly defaultModel: string | null;
    }> {
      const raw = await request<{
        exchanged: {
          user: { id: string | number; name: string; email: string | null };
          apiKey: string;
          baseUrl: string;
          defaultModel: string | null;
        };
      }>(BOTVIS_HTTP_ROUTES.getTokenPortalLogin, { method: "POST", body: input });
      return raw.exchanged;
    },

    async testGetTokenConnectivity(input: GetTokenTestInput): Promise<GetTokenTestResult> {
      const raw = await request<{ result: GetTokenTestResult }>(BOTVIS_HTTP_ROUTES.getTokenTest, {
        method: "POST",
        body: input,
      });
      return raw.result;
    },

    async configureGetTokenProviders(
      input: GetTokenConfigureInput,
    ): Promise<GetTokenConfigureResult> {
      return request<GetTokenConfigureResult>(BOTVIS_HTTP_ROUTES.getTokenConfigure, {
        method: "POST",
        body: input,
      });
    },

    async listAssets(filter?: BotAssetListFilter): Promise<BotAssetRecord[]> {
      const qs = toQueryString(filter ? { ...filter } : undefined);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.assets}${qs}`);
      return unwrapArray<BotAssetRecord>(raw, "assets");
    },

    async createAsset(
      input: BotAssetCreateInput & { readonly base64Data?: string | null | undefined },
    ): Promise<BotAssetRecord> {
      const raw = await request<{ asset: BotAssetRecord }>(BOTVIS_HTTP_ROUTES.assets, {
        method: "POST",
        body: input,
      });
      return raw.asset;
    },

    async getAsset(assetId: string): Promise<BotAssetRecord> {
      const raw = await request<{ asset: BotAssetRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetById, { assetId }),
      );
      return raw.asset;
    },

    async updateAsset(assetId: string, patch: BotAssetUpdatePatch): Promise<BotAssetRecord> {
      const raw = await request<{ asset: BotAssetRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetById, { assetId }),
        { method: "PATCH", body: patch },
      );
      return raw.asset;
    },

    async saveAssetToPermanent(
      assetId: string,
      input?: { readonly title?: string | undefined },
    ): Promise<BotAssetRecord> {
      const raw = await request<{ asset: BotAssetRecord }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetSave, { assetId }),
        { method: "POST", body: input ?? {} },
      );
      return raw.asset;
    },

    async batchSaveAssets(
      assetIds: ReadonlyArray<string>,
    ): Promise<{ readonly assets: BotAssetRecord[]; readonly savedCount: number }> {
      return request<{ assets: BotAssetRecord[]; savedCount: number }>(
        BOTVIS_HTTP_ROUTES.assetsBatchSave,
        { method: "POST", body: { assetIds } },
      );
    },

    async purgeStagingAssets(input?: {
      readonly mode?: "expired" | "all" | undefined;
      readonly botId?: string | undefined;
    }): Promise<{
      readonly ok: boolean;
      readonly purgedCount: number;
      readonly purgedIds: string[];
      readonly reclaimedBytes: number;
    }> {
      return request<{
        ok: boolean;
        purgedCount: number;
        purgedIds: string[];
        reclaimedBytes: number;
      }>(BOTVIS_HTTP_ROUTES.assetsPurgeStaging, {
        method: "POST",
        body: input ?? { mode: "expired" },
      });
    },

    async deleteAsset(
      assetId: string,
    ): Promise<{ readonly ok: boolean; readonly deletedId: string }> {
      return request<{ ok: boolean; deletedId: string }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetById, { assetId }),
        { method: "DELETE" },
      );
    },

    assetContentUrl(assetId: string, download = false): string {
      const route = fillRoute(BOTVIS_HTTP_ROUTES.assetContent, { assetId });
      return appendMediaAuthQuery(`${baseUrl}${route}`, download ? { download: "1" } : undefined);
    },

    async fetchMediaBlob(url: string, signal?: AbortSignal): Promise<Blob> {
      const headers: Record<string, string> = {
        ...(options.headers ? options.headers() : {}),
      };
      const res = await fetchImpl(url, {
        method: "GET",
        headers,
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        throw createApiError(`Media request failed (HTTP ${res.status})`, res.status, false);
      }
      return res.blob();
    },

    async fetchMediaText(url: string, signal?: AbortSignal): Promise<string> {
      const headers: Record<string, string> = {
        ...(options.headers ? options.headers() : {}),
      };
      const res = await fetchImpl(url, {
        method: "GET",
        headers,
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        throw createApiError(`Media request failed (HTTP ${res.status})`, res.status, false);
      }
      return res.text();
    },

    async downloadAssetsBundle(assetIds: ReadonlyArray<string>): Promise<Blob> {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(options.headers ? options.headers() : {}),
      };
      const res = await fetchImpl(`${baseUrl}${BOTVIS_HTTP_ROUTES.assetsBundle}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ assetIds }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Bundle download failed (HTTP ${res.status})`);
      }
      return res.blob();
    },

    async relayAssetToBot(
      assetId: string,
      input: BotAssetRelayInput,
    ): Promise<BotAssetRelayResult> {
      return request<BotAssetRelayResult>(fillRoute(BOTVIS_HTTP_ROUTES.assetRelay, { assetId }), {
        method: "POST",
        body: input,
      });
    },

    async requestAssetFeishuSync(
      assetId: string,
      input?: {
        readonly appToken?: string | undefined;
        readonly tableId?: string | undefined;
        readonly docToken?: string | undefined;
        readonly targetType?: "bitable" | "docx" | undefined;
        readonly targetUrl?: string | undefined;
        readonly note?: string | undefined;
      },
    ): Promise<BotAssetRecord> {
      const raw = await request<{ asset: BotAssetRecord; syncResult?: FeishuSyncAssetResult }>(
        fillRoute(BOTVIS_HTTP_ROUTES.assetFeishuSync, { assetId }),
        { method: "POST", body: input ?? {} },
      );
      return raw.asset;
    },

    // Botvis OS Phase 1 & Phase 2: Forms, UI Bundles, Resumable Run Streams, Business DB & Managed Systems
    async submitThreadForm(
      threadId: string,
      input: {
        readonly messageId?: string | undefined;
        readonly formId?: string | undefined;
        readonly values: Record<string, unknown>;
        readonly card?: BotFormCard | undefined;
      },
    ): Promise<{
      readonly ok: boolean;
      readonly formCard: BotFormCard;
      readonly mcpResult?: unknown;
      readonly summary?: string | undefined;
    }> {
      return request<{
        ok: boolean;
        formCard: BotFormCard;
        mcpResult?: unknown;
        summary?: string;
      }>(fillRoute(BOTVIS_HTTP_ROUTES.threadFormSubmit, { threadId }), {
        method: "POST",
        body: input,
      });
    },

    async getUiBundlesState(): Promise<UiBundleState> {
      const raw = await request<{ state: UiBundleState }>(BOTVIS_HTTP_ROUTES.uiBundles);
      return raw.state;
    },

    async installUiBundle(input: {
      readonly version: string;
      readonly sourceDir?: string | undefined;
      readonly files?: Record<string, string> | undefined;
      readonly activate?: boolean | undefined;
      readonly metadata?: Record<string, unknown> | undefined;
    }): Promise<UiBundleState> {
      const raw = await request<{ state: UiBundleState }>(BOTVIS_HTTP_ROUTES.uiBundleInstall, {
        method: "POST",
        body: input,
      });
      return raw.state;
    },

    async activateUiBundle(version: string): Promise<UiBundleState> {
      const raw = await request<{ state: UiBundleState }>(BOTVIS_HTTP_ROUTES.uiBundleActivate, {
        method: "POST",
        body: { version },
      });
      return raw.state;
    },

    async reloadUiBundles(): Promise<UiBundleState> {
      const raw = await request<{ state: UiBundleState }>(BOTVIS_HTTP_ROUTES.uiBundleReload, {
        method: "POST",
      });
      return raw.state;
    },

    async getRunEvents(runId: string, afterSeq = 0): Promise<RunStreamResumeSnapshot> {
      const qs = toQueryString({ afterSeq });
      return request<RunStreamResumeSnapshot>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.runEvents, { runId })}${qs}`,
      );
    },

    subscribeRunEvents(
      runId: string,
      afterSeq: number,
      handlers: {
        readonly onEvent: (event: RunStreamEvent) => void;
        readonly onStatus?: (status: BotvisSseStatus) => void;
      },
    ): BotvisSseSubscription {
      const qs = toQueryString({ afterSeq: Math.max(0, Math.floor(afterSeq)) });
      const streamUrl = `${baseUrl}${fillRoute(BOTVIS_HTTP_ROUTES.runEventsStream, { runId })}${qs}`;
      const useFetchStream = options.fetchImpl !== undefined || options.headers !== undefined;

      if (useFetchStream) {
        let closed = false;
        let activeController: AbortController | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let latestSeq = Math.max(0, Math.floor(afterSeq));
        let attempt = 0;

        const scheduleReconnect = () => {
          if (closed) return;
          handlers.onStatus?.("offline");
          const delayMs = Math.min(10_000, 1_000 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void connectFetch();
          }, delayMs);
        };

        const dispatchFrame = (frame: string) => {
          if (!frame.trim() || closed) return;
          const dataLines: string[] = [];
          for (const rawLine of frame.split(/\r?\n/)) {
            if (rawLine.startsWith(":")) continue;
            if (rawLine.startsWith("data:")) {
              dataLines.push(rawLine.slice(5).replace(/^ /, ""));
            }
          }
          if (dataLines.length === 0) return;
          const payload = dataLines.join("\n").trim();
          if (!payload) return;
          try {
            const parsed = JSON.parse(payload) as RunStreamEvent;
            if (typeof parsed.eventSeq === "number") {
              latestSeq = Math.max(latestSeq, parsed.eventSeq);
            }
            handlers.onEvent(parsed);
          } catch {
            // Ignore non-JSON heartbeat frames.
          }
        };

        const connectFetch = async () => {
          if (closed) return;
          handlers.onStatus?.("connecting");
          const controller = new AbortController();
          activeController = controller;
          const headers: Record<string, string> = {
            Accept: "text/event-stream",
            ...(options.headers ? options.headers() : {}),
          };
          const url = `${baseUrl}${fillRoute(BOTVIS_HTTP_ROUTES.runEventsStream, { runId })}${toQueryString({ afterSeq: latestSeq })}`;
          try {
            const response = await fetchImpl(url, {
              method: "GET",
              headers,
              signal: controller.signal,
            });
            if (closed || controller.signal.aborted) return;
            if (!response.ok) {
              scheduleReconnect();
              return;
            }
            attempt = 0;
            handlers.onStatus?.("connected");

            if (!response.body) {
              const fullText = await response.text();
              for (const frame of fullText.split(/\r?\n\r?\n/)) {
                if (closed) return;
                dispatchFrame(frame);
              }
              scheduleReconnect();
              return;
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            for (;;) {
              if (closed) break;
              const { value, done } = await reader.read();
              if (done || closed) break;
              buffer += decoder.decode(value, { stream: true });
              const frames = buffer.split(/\r?\n\r?\n/);
              buffer = frames.pop() ?? "";
              for (const frame of frames) {
                if (closed) break;
                dispatchFrame(frame);
              }
            }
            buffer += decoder.decode();
            if (!closed && buffer.trim()) {
              for (const frame of buffer.split(/\r?\n\r?\n/)) {
                if (closed) break;
                dispatchFrame(frame);
              }
            }
            if (!closed) {
              scheduleReconnect();
            }
          } catch {
            if (closed || controller.signal.aborted) return;
            scheduleReconnect();
          }
        };

        void connectFetch();
        return {
          close: () => {
            closed = true;
            if (reconnectTimer !== null) {
              clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
            activeController?.abort();
            activeController = null;
          },
        };
      }

      if (typeof EventSource === "undefined") {
        handlers.onStatus?.("offline");
        return { close: () => {} };
      }

      let closed = false;
      let source: EventSource | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let latestSeq = Math.max(0, Math.floor(afterSeq));
      let attempt = 0;

      const handleRawData = (raw: string) => {
        if (!raw || closed) return;
        try {
          const parsed = JSON.parse(raw) as RunStreamEvent;
          if (typeof parsed.eventSeq === "number") {
            latestSeq = Math.max(latestSeq, parsed.eventSeq);
          }
          handlers.onEvent(parsed);
        } catch {
          // Ignore malformed frame.
        }
      };

      const connect = () => {
        if (closed) return;
        handlers.onStatus?.("connecting");
        const url =
          latestSeq === Math.max(0, Math.floor(afterSeq))
            ? streamUrl
            : `${baseUrl}${fillRoute(BOTVIS_HTTP_ROUTES.runEventsStream, { runId })}${toQueryString({ afterSeq: latestSeq })}`;
        try {
          source = new EventSource(url);
        } catch {
          handlers.onStatus?.("offline");
          return;
        }
        source.onopen = () => {
          attempt = 0;
          handlers.onStatus?.("connected");
        };
        source.onmessage = (message) => handleRawData(String(message.data ?? ""));
        for (const eventName of [
          "run.started",
          "run.progress",
          "run.updated",
          "run.completed",
          "run.failed",
          "run.cancelled",
        ]) {
          source.addEventListener(eventName, (ev) => {
            handleRawData(String((ev as MessageEvent).data ?? ""));
          });
        }
        source.onerror = () => {
          source?.close();
          source = null;
          if (closed) return;
          handlers.onStatus?.("offline");
          const delayMs = Math.min(10_000, 1_000 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connect, delayMs);
        };
      };

      connect();
      return {
        close: () => {
          closed = true;
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          source?.close();
          source = null;
        },
      };
    },

    async getBusinessDbStatus(): Promise<BusinessDatabaseStatus> {
      const raw = await request<{ status: BusinessDatabaseStatus }>(
        BOTVIS_HTTP_ROUTES.businessDbStatus,
      );
      return raw.status;
    },

    async createBusinessDbBackup(input: {
      readonly scope?: "schema" | "full" | undefined;
      readonly slug?: string | undefined;
    }): Promise<BusinessDatabaseBackupRecord> {
      const raw = await request<{ backup: BusinessDatabaseBackupRecord }>(
        BOTVIS_HTTP_ROUTES.businessDbBackup,
        { method: "POST", body: input },
      );
      return raw.backup;
    },

    async restoreBusinessDbBackup(
      backupId: string,
      targetSlug?: string,
    ): Promise<{
      readonly backup: BusinessDatabaseBackupRecord;
      readonly restoredSchema: string | null;
      readonly restoredRows: number;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.businessDbRestore, { backupId }), {
        method: "POST",
        body: targetSlug ? { targetSlug } : {},
      });
    },

    async listManagedSystems(botId?: string): Promise<ManagedSystem[]> {
      const qs = toQueryString(botId ? { botId } : undefined);
      const raw = await request<{ systems: ManagedSystem[] }>(
        `${BOTVIS_HTTP_ROUTES.managedSystems}${qs}`,
      );
      return unwrapArray<ManagedSystem>(raw, "systems");
    },

    async createManagedSystem(input: {
      readonly botId: string;
      readonly slug: string;
      readonly name: string;
      readonly description?: string | null | undefined;
      readonly stack?: ManagedSystemStack | undefined;
      readonly confirmCustomStack?: boolean | undefined;
      readonly rootDir?: string | undefined;
      readonly buildCommand?: string | undefined;
      readonly startCommand?: string | undefined;
      readonly healthPath?: string | undefined;
      readonly mcpPath?: string | undefined;
      readonly embeddable?: boolean | undefined;
      readonly autoStart?: boolean | undefined;
      readonly lanExposed?: boolean | undefined;
      readonly lanPasscode?: string | null | undefined;
      readonly mcpAccessPolicy?: ManagedSystemMcpAccessPolicy | undefined;
      readonly mcpAllowedBotIds?: ReadonlyArray<string> | undefined;
      readonly scaffold?: boolean | undefined;
      readonly autoStartNow?: boolean | undefined;
    }): Promise<{ readonly system: ManagedSystem }> {
      return request<{ system: ManagedSystem }>(BOTVIS_HTTP_ROUTES.managedSystems, {
        method: "POST",
        body: input,
      });
    },

    async updateManagedSystem(
      systemId: string,
      patch: Partial<{
        readonly name: string;
        readonly description: string | null;
        readonly autoStart: boolean;
        readonly lanExposed: boolean;
        readonly lanPasscode: string | null;
        readonly embeddable: boolean;
        readonly mcpAccessPolicy: ManagedSystemMcpAccessPolicy;
        readonly mcpAllowedBotIds: ReadonlyArray<string>;
      }>,
    ): Promise<ManagedSystem> {
      const raw = await request<{ system: ManagedSystem }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemById, { systemId }),
        { method: "PATCH", body: patch },
      );
      return raw.system;
    },

    async deleteManagedSystem(systemId: string, removeFiles = false): Promise<boolean> {
      const qs = removeFiles ? "?removeFiles=true" : "";
      const raw = await request<{ ok: boolean }>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.managedSystemById, { systemId })}${qs}`,
        { method: "DELETE" },
      );
      return Boolean(raw.ok);
    },

    async startManagedSystem(systemId: string): Promise<ManagedSystem> {
      const raw = await request<{ system: ManagedSystem }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemStart, { systemId }),
        { method: "POST" },
      );
      return raw.system;
    },

    async stopManagedSystem(systemId: string): Promise<ManagedSystem> {
      const raw = await request<{ system: ManagedSystem }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemStop, { systemId }),
        { method: "POST" },
      );
      return raw.system;
    },

    async restartManagedSystem(systemId: string): Promise<ManagedSystem> {
      const raw = await request<{ system: ManagedSystem }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemRestart, { systemId }),
        { method: "POST" },
      );
      return raw.system;
    },

    async getManagedSystemLogs(systemId: string, tail = 200): Promise<ManagedSystemLogEntry[]> {
      const qs = toQueryString({ tail });
      const raw = await request<{ logs: ManagedSystemLogEntry[] }>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.managedSystemLogs, { systemId })}${qs}`,
      );
      return unwrapArray<ManagedSystemLogEntry>(raw, "logs");
    },

    async listManagedSystemTools(
      systemId: string,
      refresh = false,
    ): Promise<ManagedSystemMcpTool[]> {
      const qs = refresh ? "?refresh=true" : "";
      const raw = await request<{ tools: ManagedSystemMcpTool[] }>(
        `${fillRoute(BOTVIS_HTTP_ROUTES.managedSystemTools, { systemId })}${qs}`,
      );
      return unwrapArray<ManagedSystemMcpTool>(raw, "tools");
    },

    async invokeManagedSystemTool(
      systemId: string,
      toolName: string,
      args: Record<string, unknown>,
      callerBotId?: string,
    ): Promise<unknown> {
      const raw = await request<{ result: unknown }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemInvokeTool, { systemId, toolName }),
        {
          method: "POST",
          body: { arguments: args, ...(callerBotId ? { callerBotId } : {}) },
        },
      );
      return raw.result;
    },

    async releaseManagedSystem(
      systemId: string,
      input?: { readonly commitMessage?: string | undefined; readonly skipBuild?: boolean },
    ): Promise<ManagedSystemReleaseResult> {
      return request<ManagedSystemReleaseResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemRelease, { systemId }),
        {
          method: "POST",
          body: input ?? {},
        },
      );
    },

    async getManagedSystemDiff(systemId: string): Promise<ManagedSystemRepoDiff> {
      const raw = await request<{ diff: ManagedSystemRepoDiff }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemDiff, { systemId }),
      );
      return raw.diff;
    },

    async revertManagedSystemRepo(systemId: string): Promise<ManagedSystemRepoDirtyStatus> {
      const raw = await request<{ status: ManagedSystemRepoDirtyStatus }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemRevert, { systemId }),
        { method: "POST", body: {} },
      );
      return raw.status;
    },

    async rollbackManagedSystemRelease(
      systemId: string,
      targetReleaseId?: string,
      opts?: { readonly restoreSchema?: boolean; readonly revertGit?: boolean },
    ): Promise<ManagedSystemReleaseResult> {
      return request<ManagedSystemReleaseResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemRollback, { systemId }),
        {
          method: "POST",
          body: {
            ...(targetReleaseId ? { targetReleaseId } : {}),
            ...(opts?.restoreSchema !== undefined ? { restoreSchema: opts.restoreSchema } : {}),
            ...(opts?.revertGit !== undefined ? { revertGit: opts.revertGit } : {}),
          },
        },
      );
    },

    async listManagedSystemReleases(systemId: string): Promise<ManagedSystemReleaseMetadata[]> {
      const raw = await request<{ releases: ManagedSystemReleaseMetadata[] }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemReleases, { systemId }),
      );
      return unwrapArray<ManagedSystemReleaseMetadata>(raw, "releases");
    },

    async callManagedSystemBridge(
      systemId: string,
      input: {
        readonly requestId: string;
        readonly appSlug: string;
        readonly action: BotvisBridgeAction;
        readonly payload?: Record<string, unknown> | undefined;
      },
    ): Promise<BotvisBridgeResponseMessage> {
      return request<BotvisBridgeResponseMessage>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemBridge, { systemId }),
        {
          method: "POST",
          body: {
            type: "botvis:bridge-request",
            ...input,
          },
        },
      );
    },

    async syncManagedSystemUpstream(
      systemId: string,
      input: {
        readonly targetVersion: string;
        readonly distFiles?: Record<string, string> | undefined;
        readonly repoFiles?: Record<string, string> | undefined;
        readonly migrations?: Record<string, string> | undefined;
        readonly packArchiveBase64?: string | undefined;
        readonly allowDestructiveDdl?: boolean | undefined;
      },
    ): Promise<ManagedSystemSyncUpstreamResult> {
      return request<ManagedSystemSyncUpstreamResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemSyncUpstream, { systemId }),
        { method: "POST", body: input },
      );
    },

    async listManagedSystemUpgradeSessions(
      systemId: string,
    ): Promise<ManagedSystemUpgradeSession[]> {
      const raw = await request<{ sessions: ManagedSystemUpgradeSession[] }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemUpgradeSessions, { systemId }),
      );
      return unwrapArray<ManagedSystemUpgradeSession>(raw, "sessions");
    },

    async resolveManagedSystemUpgradeSession(
      systemId: string,
      sessionId: string,
      input: {
        readonly choice: ManagedSystemUpgradeDecisionChoice;
        readonly resolutions?: Record<string, string> | undefined;
        readonly detach?: boolean | undefined;
        readonly allowDestructiveDdl?: boolean | undefined;
      },
    ): Promise<ManagedSystemSyncUpstreamResult> {
      return request<ManagedSystemSyncUpstreamResult>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemUpgradeResolve, { systemId, sessionId }),
        { method: "POST", body: input },
      );
    },

    async exportManagedSystemStandalone(
      systemId: string,
      input?: {
        readonly format?: "zip" | "directory" | undefined;
        readonly download?: boolean | undefined;
      },
    ): Promise<ManagedSystemStandaloneExportResult | Blob> {
      if (input?.download) {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...(options.headers ? options.headers() : {}),
        };
        const res = await fetchImpl(
          `${baseUrl}${fillRoute(BOTVIS_HTTP_ROUTES.managedSystemExportStandalone, { systemId })}?download=1`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ format: "zip" }),
          },
        );
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(text || `Standalone export failed (HTTP ${res.status})`);
        }
        return res.blob();
      }
      const raw = await request<{ export: ManagedSystemStandaloneExportResult }>(
        fillRoute(BOTVIS_HTTP_ROUTES.managedSystemExportStandalone, { systemId }),
        { method: "POST", body: input ?? { format: "zip" } },
      );
      return raw.export;
    },

    async exportBotPack(input: {
      readonly botId: string;
      readonly version?: string | undefined;
      readonly includeSource?: boolean | undefined;
      readonly systemSlugs?: ReadonlyArray<string> | undefined;
    }): Promise<{
      readonly archiveBase64: string;
      readonly fileName: string;
      readonly byteSize: number;
      readonly manifest: BotPackPreviewResult["manifest"];
    }> {
      return request<{
        readonly archiveBase64: string;
        readonly fileName: string;
        readonly byteSize: number;
        readonly manifest: BotPackPreviewResult["manifest"];
      }>(BOTVIS_HTTP_ROUTES.osBotPackExport, { method: "POST", body: input });
    },

    async previewBotPack(archiveBase64: string): Promise<BotPackPreviewResult> {
      return request<BotPackPreviewResult>(BOTVIS_HTTP_ROUTES.osBotPackPreview, {
        method: "POST",
        body: { archiveBase64 },
      });
    },

    async installOsBotPack(input: {
      readonly archiveBase64: string;
      readonly confirmedPermissions: boolean;
      readonly autoStartNow?: boolean | undefined;
    }): Promise<OsBotPackInstallResult> {
      return request<OsBotPackInstallResult>(BOTVIS_HTTP_ROUTES.osBotPackInstall, {
        method: "POST",
        body: input,
      });
    },

    async getProactiveSnapshot(botId?: string): Promise<ProactiveAssistantSnapshot> {
      const qs = botId ? `?${new URLSearchParams({ botId }).toString()}` : "";
      return request<ProactiveAssistantSnapshot>(`${BOTVIS_HTTP_ROUTES.proactiveSnapshot}${qs}`);
    },

    async updateProactiveConfig(
      input: ProactiveAssistantConfigPatch & {
        readonly botId?: string;
        readonly resetFeedbackCategory?: ProactiveCategory | "all";
      },
    ): Promise<{
      readonly config: ProactiveAssistantSnapshot["config"];
      readonly snapshot: ProactiveAssistantSnapshot;
    }> {
      return request(BOTVIS_HTTP_ROUTES.proactiveConfig, {
        method: "PATCH",
        body: input,
      });
    },

    async listProactiveOpenLoops(filter?: {
      readonly botId?: string;
      readonly kind?: ProactiveOpenLoopKind;
      readonly category?: ProactiveCategory;
      readonly status?: ProactiveOpenLoopStatus | ReadonlyArray<ProactiveOpenLoopStatus>;
      readonly projectId?: string;
      readonly q?: string;
      readonly limit?: number;
    }): Promise<{ readonly items: ProactiveOpenLoop[] }> {
      const params = new URLSearchParams();
      if (filter?.botId) params.set("botId", filter.botId);
      if (filter?.kind) params.set("kind", filter.kind);
      if (filter?.category) params.set("category", filter.category);
      if (filter?.status) {
        params.set(
          "status",
          Array.isArray(filter.status) ? filter.status.join(",") : String(filter.status),
        );
      }
      if (filter?.projectId) params.set("projectId", filter.projectId);
      if (filter?.q) params.set("q", filter.q);
      if (filter?.limit !== undefined) params.set("limit", String(filter.limit));
      const qs = params.toString();
      return request(`${BOTVIS_HTTP_ROUTES.proactiveOpenLoops}${qs ? `?${qs}` : ""}`);
    },

    async createProactiveOpenLoop(
      input: ProactiveOpenLoopCreateInput,
    ): Promise<{ readonly item: ProactiveOpenLoop }> {
      return request(BOTVIS_HTTP_ROUTES.proactiveOpenLoops, {
        method: "POST",
        body: input,
      });
    },

    async updateProactiveOpenLoop(
      loopId: string,
      patch: ProactiveOpenLoopUpdatePatch,
    ): Promise<{ readonly item: ProactiveOpenLoop }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.proactiveOpenLoopById, { loopId }), {
        method: "PATCH",
        body: patch,
      });
    },

    async deleteProactiveOpenLoop(
      loopId: string,
    ): Promise<{ readonly ok: true; readonly id: string }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.proactiveOpenLoopById, { loopId }), {
        method: "DELETE",
      });
    },

    async listProactiveSuggestions(filter?: {
      readonly botId?: string;
      readonly category?: ProactiveCategory;
      readonly status?: ProactiveSuggestionStatus | ReadonlyArray<ProactiveSuggestionStatus>;
      readonly conversationId?: string;
      readonly limit?: number;
    }): Promise<{ readonly items: ProactiveSuggestion[] }> {
      const params = new URLSearchParams();
      if (filter?.botId) params.set("botId", filter.botId);
      if (filter?.category) params.set("category", filter.category);
      if (filter?.status) {
        params.set(
          "status",
          Array.isArray(filter.status) ? filter.status.join(",") : String(filter.status),
        );
      }
      if (filter?.conversationId) params.set("conversationId", filter.conversationId);
      if (filter?.limit !== undefined) params.set("limit", String(filter.limit));
      const qs = params.toString();
      return request(`${BOTVIS_HTTP_ROUTES.proactiveSuggestions}${qs ? `?${qs}` : ""}`);
    },

    async resolveProactiveSuggestion(
      suggestionId: string,
      input: ResolveProactiveSuggestionInput,
    ): Promise<{
      readonly suggestion: ProactiveSuggestion;
      readonly snapshot: ProactiveAssistantSnapshot;
    }> {
      return request(fillRoute(BOTVIS_HTTP_ROUTES.proactiveSuggestionResolve, { suggestionId }), {
        method: "POST",
        body: input,
      });
    },

    async runProactiveAnalysis(
      input?: RunProactiveAnalysisInput,
    ): Promise<RunProactiveAnalysisResult> {
      return request(BOTVIS_HTTP_ROUTES.proactiveAnalyze, {
        method: "POST",
        body: input ?? {},
      });
    },

    async clearProactiveHistory(input?: {
      readonly botId?: string;
      readonly keepConfig?: boolean;
      readonly keepLongTermGoals?: boolean;
    }): Promise<{
      readonly deletedOpenLoops: number;
      readonly deletedSuggestions: number;
      readonly deletedRuns: number;
      readonly snapshot: ProactiveAssistantSnapshot;
    }> {
      return request(BOTVIS_HTTP_ROUTES.proactiveClear, {
        method: "POST",
        body: input ?? {},
      });
    },

    subscribeEvents(handlers: {
      readonly onEvent: (event: DomainEvent) => void;
      readonly onStatus?: (status: BotvisSseStatus) => void;
    }): BotvisSseSubscription {
      const useFetchStream = options.fetchImpl !== undefined || options.headers !== undefined;

      if (useFetchStream) {
        let closed = false;
        let activeController: AbortController | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;

        const scheduleReconnect = () => {
          if (closed) return;
          handlers.onStatus?.("offline");
          const delayMs = Math.min(15_000, 1_500 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void connectFetch();
          }, delayMs);
        };

        const dispatchFrame = (frame: string) => {
          if (!frame.trim() || closed) return;
          const dataLines: string[] = [];
          for (const rawLine of frame.split(/\r?\n/)) {
            if (rawLine.startsWith(":")) continue;
            if (rawLine.startsWith("data:")) {
              dataLines.push(rawLine.slice(5).replace(/^ /, ""));
            }
          }
          if (dataLines.length === 0) return;
          const payload = dataLines.join("\n").trim();
          if (!payload || payload === "[DONE]") return;
          try {
            const parsed = JSON.parse(payload) as DomainEvent;
            handlers.onEvent(parsed);
          } catch {
            // Ignore heartbeat / non-JSON comment frames.
          }
        };

        const connectFetch = async () => {
          if (closed) return;
          handlers.onStatus?.("connecting");
          const controller = new AbortController();
          activeController = controller;
          const headers: Record<string, string> = {
            Accept: "text/event-stream",
            ...(options.headers ? options.headers() : {}),
          };
          try {
            const response = await fetchImpl(`${baseUrl}${BOTVIS_EVENTS_STREAM_PATH}`, {
              method: "GET",
              headers,
              signal: controller.signal,
            });
            if (closed || controller.signal.aborted) return;
            if (!response.ok) {
              scheduleReconnect();
              return;
            }
            attempt = 0;
            handlers.onStatus?.("connected");

            if (!response.body) {
              const fullText = await response.text();
              for (const frame of fullText.split(/\r?\n\r?\n/)) {
                if (closed) return;
                dispatchFrame(frame);
              }
              scheduleReconnect();
              return;
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            for (;;) {
              if (closed) break;
              const { value, done } = await reader.read();
              if (done || closed) break;
              buffer += decoder.decode(value, { stream: true });
              const frames = buffer.split(/\r?\n\r?\n/);
              buffer = frames.pop() ?? "";
              for (const frame of frames) {
                if (closed) break;
                dispatchFrame(frame);
              }
            }
            buffer += decoder.decode();
            if (!closed && buffer.trim()) {
              for (const frame of buffer.split(/\r?\n\r?\n/)) {
                if (closed) break;
                dispatchFrame(frame);
              }
            }
            if (!closed) {
              scheduleReconnect();
            }
          } catch {
            if (closed || controller.signal.aborted) return;
            scheduleReconnect();
          }
        };

        void connectFetch();

        return {
          close: () => {
            closed = true;
            if (reconnectTimer !== null) {
              clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
            activeController?.abort();
            activeController = null;
          },
        };
      }

      if (typeof EventSource === "undefined") {
        handlers.onStatus?.("offline");
        return { close: () => {} };
      }

      let closed = false;
      let source: EventSource | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let attempt = 0;

      const connect = () => {
        if (closed) return;
        handlers.onStatus?.("connecting");
        try {
          source = new EventSource(`${baseUrl}${BOTVIS_EVENTS_STREAM_PATH}`);
        } catch {
          handlers.onStatus?.("offline");
          return;
        }

        source.onopen = () => {
          attempt = 0;
          handlers.onStatus?.("connected");
        };

        source.onmessage = (message) => {
          if (!message.data) return;
          try {
            const parsed = JSON.parse(message.data) as DomainEvent;
            handlers.onEvent(parsed);
          } catch {
            // Ignore heartbeat / non-JSON comment frames.
          }
        };

        source.onerror = () => {
          source?.close();
          source = null;
          if (closed) return;
          handlers.onStatus?.("offline");
          const delayMs = Math.min(15_000, 1_500 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connect, delayMs);
        };
      };

      connect();

      return {
        close: () => {
          closed = true;
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          source?.close();
          source = null;
        },
      };
    },
  };
}

export type BotvisApiClient = ReturnType<typeof createBotvisApiClient>;
