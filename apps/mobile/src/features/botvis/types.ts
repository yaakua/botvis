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
  id: string;
  name: string;
  enabled: boolean;
  avatar?: string | null | undefined;
  description?: string | undefined;
  instructions?: string | undefined;
  chatIntro?: string | null | undefined;
  starterPrompts?: BotStarterPrompt[] | undefined;
  customRoleLabel?: string | null | undefined;
  role?: BotvisBotRole | undefined;
  projectScope?: BotProjectScope | undefined;
  skillIds?: string[] | undefined;
  memoryPolicy?: BotMemoryPolicy | undefined;
  defaultProvider?: string | undefined;
  defaultModel?: string | undefined;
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

export interface BotSidebarPreferences {
  readonly pinnedBotIds: ReadonlyArray<string>;
  readonly layout: BotSidebarLayout;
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
}

export interface BotInboxTask {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly status: TaskStatus;
  readonly needsAction: boolean;
  readonly assignedBotId: string | null;
  readonly primaryProjectId: string | null;
  readonly scope?: string | undefined;
  readonly priority?: string | undefined;
  readonly updatedAt: string;
  readonly createdAt?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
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
  readonly createdAt: string;
}
