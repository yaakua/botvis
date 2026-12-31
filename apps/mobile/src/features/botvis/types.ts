import type { ProactiveChatItem } from "@t3tools/shared/botvisProactive";
import type { BotFormCard } from "@t3tools/client-runtime/bot-form-card";

export type {
  BotFormCard,
  BotFormCsvImportValue,
  BotFormField,
  BotFormFieldType,
  BotFormOption,
  BotFormPreset,
  BotFormSubmitTarget,
  BotFormTableColumn,
  BotFormTableRow,
  BotFormUploadedFileValue,
} from "@t3tools/client-runtime/bot-form-card";

export type ProjectKind =
  | "web"
  | "app"
  | "desktop"
  | "backend"
  | "infra"
  | "library"
  | "container"
  | "unknown";

export type ProjectStatus = "active" | "missing" | "unavailable" | "ignored";

export type ProjectHealthSource =
  | "git"
  | "cnb"
  | "ci"
  | "deployment"
  | "webhook"
  | "observer"
  | "schedule";

export type ProjectHealthStatus = "healthy" | "warning" | "failing" | "unknown";

export interface ProjectInstance {
  id: string;
  rootGroupId: string;
  hostId: string;
  stableKey?: string | undefined;
  name: string;
  realPath: string;
  workspaceRoot: string;
  gitCommonDir: string | null;
  remoteUrl: string | null;
  defaultBranch: string | null;
  scanFingerprint: string;
  kind: ProjectKind;
  derivedTags: string[];
  userTags: string[];
  aliases: string[];
  logoRef: string | null;
  userLogoRef: string | null;
  logoArtifactId?: string | null | undefined;
  status: ProjectStatus;
  healthStatus?: ProjectHealthStatus | undefined;
  healthSource?: ProjectHealthSource | null | undefined;
  healthSummary?: string | null | undefined;
  healthObservedAt?: string | null | undefined;
  lastSeenAt: string | null;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export type BotvisBotRole = "supervisor" | "domain" | "worker" | "reviewer" | "observer";

export type PermissionMode = "read_only" | "workspace_write" | "approval_required" | "full";

export type ConversationScope = "bot" | "global" | "portfolio" | "project";

export type BotProjectScopeMode = "all" | "filter" | "explicit";

export interface BotProjectScope {
  mode: BotProjectScopeMode;
  rootGroupIds?: string[] | undefined;
  tags?: string[] | undefined;
  projectIds?: string[] | undefined;
  excludeProjectIds?: string[] | undefined;
}

export interface BotMemoryPolicy {
  autoRecordRoutineFacts: boolean;
  confirmOnConflictUpdate: boolean;
  confirmOnForget: boolean;
  confirmOnCrossProjectPromote: boolean;
  inheritGlobalMemory?: boolean | undefined;
  shareProjectMemory?: boolean | undefined;
}

export type BotvisRuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

export type TaskStatus =
  | "idea"
  | "queued"
  | "in_progress"
  | "needs_user"
  | "approval"
  | "blocked"
  | "failed"
  | "to_verify"
  | "done"
  | "cancelled";

export interface DynamicExecutorSpec {
  roleHint?: string | undefined;
  instructionsOverride?: string | undefined;
  provider?: string | undefined;
  instanceId?: string | undefined;
  model?: string | undefined;
  modelOptions?:
    | ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
    | undefined;
  runtimeMode?: BotvisRuntimeMode | undefined;
  permissionMode?: PermissionMode | undefined;
  skillIds?: string[] | undefined;
}

export interface BotStarterPrompt {
  label: string;
  prompt: string;
}

export interface BotProfile {
  readonly storeApp?: import("@t3tools/client-runtime/bot-store").StoreAppRef | undefined;
  id: string;
  name: string;
  enabled: boolean;
  avatar?: string | null | undefined;
  description?: string | undefined;
  instructions?: string | undefined;
  packInstanceId?: string | null | undefined;
  protectionMode?: "local_share" | "store_protected" | undefined;
  publisherType?: "official" | "developer" | null | undefined;
  chatIntro?: string | null | undefined;
  starterPrompts?: BotStarterPrompt[] | undefined;
  uiSurface?:
    | {
        readonly kind?: string | null | undefined;
        readonly embeddedAppSlug?: string | null | undefined;
        readonly declarativeSchema?:
          | { readonly tabs?: ReadonlyArray<unknown> | null | undefined }
          | null
          | undefined;
      }
    | null
    | undefined;
  customRoleLabel?: string | null | undefined;
  role?: BotvisBotRole | undefined;
  projectScope?: BotProjectScope | undefined;
  skillIds?: string[] | undefined;
  memoryPolicy?: BotMemoryPolicy | undefined;
  defaultInstanceId?: string | null | undefined;
  defaultProvider?: string | undefined;
  defaultModel?: string | undefined;
  defaultModelOptions?:
    | ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>
    | undefined;
  policyRef?: string | null | undefined;
  tags?: string[] | undefined;
  capabilities?: string[] | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  allowedRootGroupIds?: string[] | undefined;
  allowedTags?: string[] | undefined;
  toolWhitelist?: string[] | undefined;
  skills?: string[] | undefined;
  permissionMode?: PermissionMode | undefined;
  triggerStatuses?: TaskStatus[] | undefined;
  fallbackBotId?: string | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface BotRosterItem extends BotProfile {
  readonly unread: number;
  readonly needsAction: number;
  readonly approvals: number;
  readonly running: number;
  readonly waiting: number;
  readonly lastRunStatus: string | null;
  readonly lastMessagePreview?: string | null | undefined;
  readonly lastMessageAt?: string | null | undefined;
  readonly lastCompletedAt?: string | null | undefined;
  readonly lastReadAt?: string | null | undefined;
  readonly hasUnreadCompletion?: boolean | undefined;
  readonly pendingConfirmations?: number | undefined;
  readonly pendingConfirmationConversationIds?: ReadonlyArray<string> | undefined;
}

export interface BotSidebarGroup {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly collapsed: boolean;
}

export interface BotSidebarLayout {
  readonly groups: ReadonlyArray<BotSidebarGroup>;
  readonly botGroupById: Readonly<Record<string, string>>;
  readonly botOrder: ReadonlyArray<string>;
}

export type BotSidebarBotLayoutMode = "hybrid" | "list" | "cards";
export type BotSidebarSessionCenterMode = "status_bar" | "inline" | "hidden";
export type BotSidebarViewTab = "bots" | "projects" | "tasks";

export interface BotSidebarAppearancePreferences {
  readonly botLayout: BotSidebarBotLayoutMode;
  readonly sessionCenterMode?: BotSidebarSessionCenterMode | undefined;
  readonly recentSessionsEnabled: boolean;
  readonly hostSwitcherEnabled: boolean;
  readonly viewSwitcherEnabled: boolean;
  readonly hiddenViewModes: ReadonlyArray<BotSidebarViewTab>;
}

export interface BotSidebarAppearancePatch {
  readonly botLayout?: BotSidebarBotLayoutMode | undefined;
  readonly sessionCenterMode?: BotSidebarSessionCenterMode | undefined;
  readonly recentSessionsEnabled?: boolean | undefined;
  readonly hostSwitcherEnabled?: boolean | undefined;
  readonly viewSwitcherEnabled?: boolean | undefined;
  readonly hiddenViewModes?: ReadonlyArray<BotSidebarViewTab> | undefined;
}

export interface BotSidebarPreferences {
  readonly pinnedBotIds: ReadonlyArray<string>;
  readonly layout: BotSidebarLayout;
  readonly appearance?: BotSidebarAppearancePreferences | null | undefined;
  readonly updatedAt: string | null;
}

export interface BotProjectsResponse {
  readonly botId: string;
  readonly projectScope: BotProjectScope;
  readonly projects: ProjectInstance[];
}

export interface Conversation {
  id: string;
  botId: string | null;
  title: string;
  scope: ConversationScope;
  projectId: string | null;
  lastMessagePreview?: string | null | undefined;
  lastMessageRole?: "assistant" | "user" | "system" | null | undefined;
  lastMessageAt?: string | null | undefined;
  archivedAt?: string | null | undefined;
  silent?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface EnsureConversationThreadResponse {
  readonly conversationId: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly created: boolean;
}

export type ScheduleConcurrencyPolicy = "allow" | "queue" | "skip";
export type ScheduleMisfirePolicy = "skip" | "run_once" | "catch_up";
export type ScheduleProjectScopeMode = "none" | "inherit_bot" | "filter" | "explicit";

export interface SchedulePolicy {
  concurrencyPolicy: ScheduleConcurrencyPolicy;
  misfirePolicy: ScheduleMisfirePolicy;
  maxActiveOccurrences: number;
}

export interface Schedule extends SchedulePolicy {
  id: string;
  name: string;
  promptTemplate: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  targetScope: ConversationScope;
  projectScopeMode?: ScheduleProjectScopeMode | undefined;
  filterTags?: string[] | undefined;
  targetProjectIds: string[];
  botId: string;
  inheritBotMemory?: boolean | undefined;
  inheritBotSkills?: boolean | undefined;
  executorOverride?: DynamicExecutorSpec | null | undefined;
  reportConversationId?: string | null | undefined;
  notifyPolicy?: "always" | "on_report" | "on_failure" | undefined;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ScheduleOccurrenceStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface ScheduleOccurrence {
  id: string;
  scheduleId: string;
  botId?: string | undefined;
  dedupeKey: string;
  rootTaskId: string;
  resolvedProjectIds?: string[] | undefined;
  contextSummary?: string | null | undefined;
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  status: ScheduleOccurrenceStatus;
  error?: string | null | undefined;
  silent?: boolean | undefined;
}

export type BotInboxProposalKind = "finding" | "proposed_task";

export type BotInboxProposalResolution = "accepted" | "acknowledged" | "dismissed";

export type BotInboxProposalDecision = "accept" | "acknowledge" | "dismiss" | "reopen";

export interface BotInboxProposalPayload {
  readonly kind: BotInboxProposalKind;
  readonly evidence?: ReadonlyArray<string> | undefined;
  readonly recommendation?: string | null | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly targetBotId?: string | null | undefined;
  readonly executionPrompt?: string | null | undefined;
  readonly sourceLabel?: string | null | undefined;
  readonly dedupeKey?: string | null | undefined;
  readonly resolution?: BotInboxProposalResolution | null | undefined;
  readonly resolvedAt?: string | null | undefined;
  readonly resolvedNote?: string | null | undefined;
  readonly dispatchedTaskId?: string | null | undefined;
  readonly dispatchedConversationId?: string | null | undefined;
  readonly dispatchedThreadId?: string | null | undefined;
}

export interface BotInboxTask {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly status: TaskStatus;
  readonly needsAction: boolean;
  readonly isRead?: boolean | undefined;
  readonly assignedBotId: string | null;
  readonly primaryProjectId: string | null;
  readonly scope?: string | undefined;
  readonly priority?: string | undefined;
  readonly updatedAt: string;
  readonly createdAt?: string | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly parentTaskId?: string | null | undefined;
  readonly sourceConversationId?: string | null | undefined;
  readonly linkedProjectIds?: ReadonlyArray<string> | undefined;
  readonly scheduleId?: string | null | undefined;
  readonly childCount?: number | undefined;
  readonly activeRunCount?: number | undefined;
  readonly pendingApprovalCount?: number | undefined;
  readonly readAt?: string | null | undefined;
}

export type BotBatchTaskAction = "mark_read" | "retry" | "cancel" | "dismiss_attention";

export interface BotApprovalRequest {
  readonly id: string;
  readonly taskId: string;
  readonly botId?: string | null | undefined;
  readonly action: string;
  readonly summary: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly riskLevel?: string | undefined;
  readonly actor?: string | undefined;
  readonly provider?: string | null | undefined;
  readonly model?: string | null | undefined;
  readonly decisionNote?: string | null | undefined;
  readonly decidedAt?: string | null | undefined;
  readonly requestPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly createdAt: string;
}

export interface BotTaskLinkedProject {
  readonly taskId: string;
  readonly projectId: string;
  readonly relation: string;
  readonly project?:
    | {
        readonly id: string;
        readonly name: string;
        readonly realPath?: string | undefined;
      }
    | null
    | undefined;
}

export interface BotTaskRun {
  readonly id: string;
  readonly taskId: string;
  readonly status: string;
  readonly provider: string;
  readonly model: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt?: string | undefined;
  readonly error?: string | null | undefined;
}

export interface BotTaskTimelineEntry {
  readonly id: string;
  readonly kind: string;
  readonly occurredAt: string;
  readonly summary: string;
}

export interface BotTaskDetail {
  readonly task: BotInboxTask;
  readonly parentTask: BotInboxTask | null;
  readonly childTasks: ReadonlyArray<BotInboxTask>;
  readonly linkedProjects: ReadonlyArray<BotTaskLinkedProject>;
  readonly runs: ReadonlyArray<BotTaskRun>;
  readonly approvals: ReadonlyArray<BotApprovalRequest>;
  readonly timeline: ReadonlyArray<BotTaskTimelineEntry>;
}

export interface BotResolveInboxProposalResponse {
  readonly task: BotInboxTask;
  readonly decision: BotInboxProposalDecision;
  readonly dispatchedTaskId: string | null;
  readonly dispatchedConversationId: string | null;
  readonly dispatchedThreadId: string | null;
}

export type BotProjectExecutionMode = "per_project" | "single_session";

export interface BotProjectActionProposal {
  readonly title: string;
  readonly reason?: string | undefined;
  readonly taskPrompt: string;
  readonly selectionMode: "single" | "multiple";
  readonly executionMode: BotProjectExecutionMode;
  readonly suggestedProjectIds: ReadonlyArray<string>;
  readonly status: "pending" | "confirmed" | "cancelled";
  readonly confirmedProjectIds?: ReadonlyArray<string> | undefined;
  readonly createdTaskId?: string | undefined;
}

export type BotChoiceSelectionMode = "single" | "multiple";

export interface BotChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface BotChoiceCard {
  readonly question: string;
  readonly selectionMode: BotChoiceSelectionMode;
  readonly options: ReadonlyArray<BotChoiceOption>;
  readonly allowCustomInput?: boolean | undefined;
  readonly customInputPlaceholder?: string | undefined;
  readonly submitLabel?: string | undefined;
}

export type BotMemoryProposalTargetScope = "global" | "project" | "bot" | "skill";
export type BotMemoryProposalStatus = "pending" | "accepted" | "rejected";

export interface BotMemoryProposal {
  readonly id: string;
  readonly botId: string | null;
  readonly targetScope: BotMemoryProposalTargetScope;
  readonly action: string;
  readonly proposedSummary?: string | null | undefined;
  readonly proposedContent: string;
  readonly status: BotMemoryProposalStatus;
  readonly createdAt: string;
  readonly updatedAt?: string | undefined;
}

export type BotQuickCommandScope = "project" | "bot";
export type BotQuickCommandProposalStatus = "pending" | "accepted" | "rejected";

export interface BotQuickCommandProposalItem {
  readonly name: string;
  readonly command: string;
  readonly cwd?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly category?: string | undefined;
  readonly confirmBeforeRun?: boolean | undefined;
}

export interface BotQuickCommandProposal {
  readonly id: string;
  readonly scope: BotQuickCommandScope;
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly title: string;
  readonly reason?: string | null | undefined;
  readonly items: ReadonlyArray<BotQuickCommandProposalItem>;
  readonly status: BotQuickCommandProposalStatus;
  readonly createdCommandIds?: ReadonlyArray<string> | undefined;
  readonly createdAt: string;
  readonly updatedAt?: string | undefined;
}

export interface BotConversationMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly senderType: string;
  readonly runId?: string | null | undefined;
  readonly content?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly createdAt?: string | undefined;
}

export interface BotAutoMemoryEntry {
  readonly id: string;
  readonly scope: "global" | "bot" | "project" | "conversation" | "task";
  readonly summary?: string | null | undefined;
  readonly content?: string | null | undefined;
  readonly status?: "active" | "superseded" | "forgotten" | undefined;
  readonly recallMode?: "auto" | "always" | "on_demand" | undefined;
  readonly sourceRef?: string | null | undefined;
  readonly createdBy?: string | null | undefined;
  readonly supersedesMemoryId?: string | null | undefined;
  readonly userLocked?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface BotThreadTurnEnrichment {
  readonly threadId: string;
  readonly messageId: string;
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly choiceCard?: BotChoiceCard | null | undefined;
  readonly formCard?: BotFormCard | null | undefined;
  readonly projectAction?: BotProjectActionProposal | null | undefined;
  readonly quickCommandProposal?: BotQuickCommandProposal | null | undefined;
  readonly memoryProposalIds?: ReadonlyArray<string> | undefined;
  readonly autoRecordedMemoryIds?: ReadonlyArray<string> | undefined;
  readonly dispatchedTaskIds?: ReadonlyArray<string> | undefined;
  readonly quickCommandProposalIds?: ReadonlyArray<string> | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotThreadContextResponse {
  readonly proactiveItems?: readonly ProactiveChatItem[] | undefined;
  readonly mode: "bot" | "project";
  readonly bot: BotProfile | null;
  readonly project: ProjectInstance | null;
  readonly conversationId: string | null;
  readonly tasks: ReadonlyArray<BotInboxTask>;
  readonly approvals: ReadonlyArray<BotApprovalRequest>;
  readonly memoryProposals: ReadonlyArray<BotMemoryProposal>;
  readonly autoRecordedMemories?: ReadonlyArray<BotAutoMemoryEntry> | undefined;
  readonly quickCommandProposals: ReadonlyArray<BotQuickCommandProposal>;
  readonly turnEnrichments: ReadonlyArray<BotThreadTurnEnrichment>;
  readonly legacyMessages: ReadonlyArray<BotConversationMessage>;
}

export interface ResolveThreadProjectActionInput {
  readonly messageId: string;
  readonly decision: "confirm" | "cancel";
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly executionMode?: BotProjectExecutionMode | undefined;
}

export interface ResolveThreadProjectActionResponse {
  readonly enrichment?: BotThreadTurnEnrichment | null | undefined;
  readonly task: BotInboxTask | null;
  readonly childTasks: ReadonlyArray<BotInboxTask>;
}

export interface SubmitThreadFormInput {
  readonly messageId?: string | undefined;
  readonly formId?: string | undefined;
  readonly values: Record<string, unknown>;
  readonly card?: BotFormCard | undefined;
}

export interface SubmitThreadFormResponse {
  readonly ok: boolean;
  readonly formCard: BotFormCard | null;
  readonly mcpResult?: unknown;
  readonly summary?: string | undefined;
}
