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

export interface ProjectRootGroup {
  id: string;
  name: string;
  hostId: string;
  path: string;
  maxDepth: number;
  includePatterns: string[];
  excludePatterns: string[];
  scanMode: "manual_review_then_incremental";
  status: "idle" | "scanning" | "needs_review" | "error";
  lastScanAt: string | null;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface ScanCheckpoint {
  rootGroupId: string;
  status: "running" | "paused" | "cancelled" | "completed" | "error";
  cursor: string | null;
  queue: { path: string; depth: number }[];
  processedDirectories: number;
  lastCandidateId: string | null;
  errors: { path: string; message: string }[];
  updatedAt: string;
}

export interface DetectionEvidence {
  signal: string;
  sourcePath: string;
  weight: number;
  detail: string;
}

export interface LogoCandidate {
  priority: 1 | 2 | 3 | 4 | 5 | 6;
  source: "user" | "config" | "root" | "public_assets" | "mobile_icon" | "readme";
  path: string;
  artifactId?: string | null | undefined;
}

export type CandidateKind = "project" | "container" | "ordinary_folder" | "unknown";
export type ReviewState = "pending" | "confirmed_project" | "confirmed_folder" | "ignored";

export interface ProjectCandidate {
  id: string;
  rootGroupId: string;
  realPath: string;
  workspaceRoot: string;
  kind: CandidateKind;
  projectKind: ProjectKind;
  confidence: number;
  evidence: DetectionEvidence[];
  derivedTags: string[];
  reviewState: ReviewState;
  fingerprint: string;
  gitCommonDir?: string | null | undefined;
  remoteUrl: string | null;
  defaultBranch: string | null;
  logoRef?: string | null | undefined;
  logoCandidates?: LogoCandidate[] | undefined;
  name?: string | undefined;
  discoveredAt: string;
}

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

export interface ProjectHealthObservation {
  id?: string | undefined;
  projectId: string;
  source: ProjectHealthSource;
  healthStatus: ProjectHealthStatus;
  observedAt: string;
  lastError: string | null;
  detailsRef: string | null;
  summary?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface ProjectHealthAdapter {
  readonly source: ProjectHealthSource;
  canObserve(project: ProjectInstance): boolean;
  observe(project: ProjectInstance): Promise<ProjectHealthObservation>;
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
  permissionMode?: PermissionMode | null | undefined;
  /** When true on a schedule, follow the Bot's permissionMode / system default instead of defaulting to unattended full-access. */
  inheritBotPermission?: boolean | undefined;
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
  permissionMode?: PermissionMode | null | undefined;
  triggerStatuses?: TaskStatus[] | undefined;
  fallbackBotId?: string | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface BotTemplate {
  id: string;
  name: string;
  customRoleLabel: string;
  avatar: string;
  description: string;
  instructions: string;
  projectScope: BotProjectScope;
  defaultProvider: string;
  defaultModel: string;
  permissionMode: PermissionMode;
  memoryPolicy: BotMemoryPolicy;
  toolWhitelist: string[];
  suggestedTags?: string[] | undefined;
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

export type BotChoiceSelectionMode = "single" | "multiple";

export interface BotChoiceOption {
  id: string;
  label: string;
  description?: string | undefined;
}

export interface BotChoiceCard {
  question: string;
  selectionMode: BotChoiceSelectionMode;
  options: BotChoiceOption[];
  allowCustomInput?: boolean | undefined;
  customInputPlaceholder?: string | undefined;
  submitLabel?: string | undefined;
}

export type BotProjectExecutionMode = "single_session" | "per_project";

export interface BotProjectActionProposal {
  title: string;
  reason?: string | undefined;
  taskPrompt: string;
  selectionMode: BotChoiceSelectionMode;
  executionMode?: BotProjectExecutionMode | undefined;
  suggestedProjectIds: string[];
  status?: "pending" | "confirmed" | "cancelled" | undefined;
  confirmedProjectIds?: string[] | undefined;
  createdTaskId?: string | undefined;
}

export type ConversationMessageKind =
  | "text"
  | "tool_call"
  | "task_card"
  | "approval_card"
  | "memory_proposal"
  | "conflict_resolution"
  | "handoff_event"
  | "status"
  | "route_confirmation"
  | "project_card";

export interface ConversationMessage {
  id: string;
  conversationId: string;
  senderType: "user" | "bot" | "agent" | "system";
  senderId: string;
  targetBotId: string | null;
  sourceConversationId: string | null;
  linkedSubconversationId: string | null;
  taskId: string | null;
  runId: string | null;
  handoffId?: string | null | undefined;
  approvalId?: string | null | undefined;
  kind: ConversationMessageKind;
  contentRef: string;
  content?: string | undefined;
  sequence?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
  createdAt: string;
}

export interface TimelineEntry {
  id: string;
  sequence: number;
  kind: "message" | "event" | "handoff" | "approval" | "run";
  occurredAt: string;
  conversationId: string | null;
  taskId: string | null;
  runId: string | null;
  handoffId?: string | null | undefined;
  approvalId?: string | null | undefined;
  summary: string;
  payload: Record<string, unknown>;
}

export interface ParsedMentions {
  bot: string | null;
  project: string | null;
  path: string | null;
  url?: string | null | undefined;
  tokens: string[];
  botTokens?: string[] | undefined;
  projectTokens?: string[] | undefined;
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

export interface RouteInput {
  text: string;
  projects: ProjectInstance[];
  bots: BotProfile[];
  currentProjectId?: string | null | undefined;
  currentBotId?: string | null | undefined;
  conversationScope?: ConversationScope | undefined;
  recentProjectIds?: string[] | undefined;
  projectHealth?: Record<string, ProjectHealthObservation> | undefined;
  confirmThreshold?: number | undefined;
}

export interface RouteCandidate {
  project: ProjectInstance;
  score: number;
  confidence: number;
  reasons: string[];
}

export type RouteIntentKind = "bot_chat" | "single_project" | "portfolio_fanout";

export interface RoutePlan {
  status: "ready" | "needs_confirmation" | "no_match";
  intentKind?: RouteIntentKind | undefined;
  bot: BotProfile | null;
  workerBot?: BotProfile | null | undefined;
  project: ProjectInstance | null;
  targetProjects?: ProjectInstance[] | undefined;
  executorSpec?: DynamicExecutorSpec | null | undefined;
  candidates: RouteCandidate[];
  taskScope: ConversationScope;
  workerRole: BotvisBotRole;
  reasons: string[];
  explicitMentions?: ParsedMentions | undefined;
  inferredTags?: string[] | undefined;
  inferredCapabilities?: string[] | undefined;
  requiresConfirmation?: boolean | undefined;
}

export const BOT_TOOL_NAMES = [
  "project_search",
  "project_get",
  "project_health",
  "project_sessions",
  "task_route",
  "task_create_child",
  "executor_spawn",
  "bot_delegate",
  "memory_query",
  "memory_propose",
  "skill_load",
  "schedule_manage",
  "run_status",
  "usage_summary",
] as const;

export type BotToolName = (typeof BOT_TOOL_NAMES)[number];

export const SUPERVISOR_TOOL_NAMES = [
  "project_search",
  "project_get",
  "project_health",
  "project_sessions",
  "task_route",
  "task_create_child",
  "bot_delegate",
  "run_status",
  "usage_summary",
] as const;

export type SupervisorToolName = (typeof SUPERVISOR_TOOL_NAMES)[number];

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

export type TaskTransitionCommand =
  | "queue"
  | "dispatch"
  | "ask_user"
  | "request_approval"
  | "run_completed"
  | "run_failed"
  | "dependency_blocked"
  | "user_replied"
  | "approved"
  | "rejected"
  | "retry"
  | "unblock"
  | "verified"
  | "verification_failed"
  | "cancel";

export type TaskSource = "chat" | "schedule" | "webhook" | "manual" | "system";

export type InboxTaskPriority = "low" | "normal" | "high" | "urgent";

export const INBOX_STATUS_RANK: Readonly<Record<TaskStatus, number>> = {
  needs_user: 0,
  approval: 1,
  blocked: 2,
  failed: 3,
  in_progress: 4,
  to_verify: 5,
  queued: 6,
  idea: 7,
  done: 8,
  cancelled: 9,
};

export interface Task {
  id: string;
  title: string;
  description: string;
  scope: ConversationScope;
  primaryProjectId: string | null;
  parentTaskId: string | null;
  sourceConversationId: string | null;
  scheduleId: string | null;
  occurrenceId?: string | null | undefined;
  assignedBotId?: string | null | undefined;
  source: TaskSource;
  status: TaskStatus;
  needsAction: boolean;
  priority: InboxTaskPriority;
  archivedAt?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface InboxTask extends Task {
  isRead: boolean;
  readAt: string | null;
  linkedProjectIds: string[];
  childCount: number;
  activeRunCount: number;
  pendingApprovalCount: number;
}

export type TaskProjectRelation = "primary" | "child" | "observed" | "reviewed";

export interface TaskProjectLink {
  taskId: string;
  projectId: string;
  relation: TaskProjectRelation;
  displayOrder: number;
}

export interface TaskReadReceipt {
  taskId: string;
  userId: string;
  readAt: string;
}

export type BatchTaskAction =
  | "mark_read"
  | "dismiss_attention"
  | "archive"
  | "cancel"
  | "retry"
  | "delete";

export type BatchTaskItemStatus =
  | "succeeded"
  | "skipped"
  | "forbidden"
  | "invalid_state"
  | "retryable_error"
  | "not_found";

export interface BatchTaskItemResult {
  taskId: string;
  status: BatchTaskItemStatus;
  reason?: string | undefined;
  taskStatus?: TaskStatus | undefined;
}

export interface BatchTaskResult {
  action: BatchTaskAction;
  idempotencyKey: string | null;
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
  items: BatchTaskItemResult[];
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

export type RunStatus =
  | "queued"
  | "running"
  | "checkpointing"
  | "handoff"
  | "paused"
  | "failed"
  | "completed"
  | "cancelled";

export interface Run {
  id: string;
  taskId: string;
  conversationId: string | null;
  provider: string;
  accountId: string;
  model: string;
  nativeSessionId: string | null;
  worktreeId: string | null;
  status: RunStatus;
  continuesRunId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  error?: string | null | undefined;
  executorSpec?: DynamicExecutorSpec | null | undefined;
  metrics?: Record<string, unknown> | undefined;
}

export interface HandoffContext {
  schemaVersion: number;
  conversationId: string;
  taskId: string;
  sourceRunId: string;
  goal: string;
  acceptanceCriteria: string[];
  userConstraints: string[];
  decisions: string[];
  projectId: string;
  worktreeId: string | null;
  baseCommit: string | null;
  diffArtifactId: string | null;
  testArtifactId: string | null;
  recentSummary: string;
  openQuestions: string[];
  nextActions: string[];
  permissionMode: string;
  riskFlags: string[];
  excludedSecrets: string[];
}

export type HandoffStatus =
  | "checkpointing"
  | "pending"
  | "handoff_pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface HandoffRecord {
  id: string;
  taskId: string;
  conversationId: string | null;
  sourceRunId: string;
  targetRunId: string | null;
  handoffRequestId: string | null;
  status: HandoffStatus;
  reason: string | null;
  contextArtifactId: string | null;
  context: HandoffContext;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export type AgentAccountHealth = "healthy" | "degraded" | "expired" | "disabled";

export interface AgentAccount {
  id: string;
  provider: string;
  displayName: string;
  credentialRef: string;
  hostId: string;
  enabled: boolean;
  health: AgentAccountHealth;
  maxConcurrentRuns: number;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export type QuotaWindow = "session" | "5h" | "daily" | "weekly" | "monthly";
export type QuotaConfidence = "reported" | "estimated" | "stale";

export interface QuotaSnapshot {
  id?: string | undefined;
  accountId: string;
  provider: string;
  model: string | null;
  window: QuotaWindow;
  remaining: number | null;
  resetAt: string | null;
  observedAt: string;
  confidence: QuotaConfidence;
}

export interface AccountLease {
  id: string;
  accountId: string;
  runId: string;
  reservedAt: string;
  expiresAt: string;
  releasedAt: string | null;
  estimatedCost: number | null;
}

export type RiskAction =
  | "read_metadata"
  | "read_code"
  | "create_analysis_task"
  | "modify_code"
  | "git_commit"
  | "git_push"
  | "create_pr"
  | "deploy"
  | "delete_resource"
  | "outbound_message"
  | "high_cost_account"
  | "policy_change"
  | "memory_write";

export type RiskLevel = "low" | "medium" | "high" | "critical";
export type ApprovalDecision = "pending" | "approved" | "rejected" | "expired";

export interface ApprovalPolicyDecision {
  action: RiskAction;
  riskLevel: RiskLevel;
  decision: "allow" | "require_approval" | "deny";
  reason: string;
  untrustedInputBlocked: boolean;
}

export interface ApprovalRequest {
  id: string;
  taskId: string;
  runId: string | null;
  conversationId: string | null;
  projectId: string | null;
  worktreeId: string | null;
  botId: string | null;
  provider: string | null;
  accountId: string | null;
  model: string | null;
  actor: string;
  action: RiskAction;
  riskLevel: RiskLevel;
  status: ApprovalDecision;
  summary: string;
  requestPayload: Record<string, unknown>;
  untrustedSource: boolean;
  decidedBy: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditRecord {
  id: string;
  actor: string;
  botId: string | null;
  agent: string | null;
  projectId: string | null;
  worktreeId: string | null;
  provider: string | null;
  accountId: string | null;
  model: string | null;
  action: string;
  originalRequest: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  toolCalls: string[];
  result: string | null;
  error: string | null;
  taskId: string | null;
  runId: string | null;
  handoffId: string | null;
  approvalId: string | null;
  createdAt: string;
}

export type BotMemoryScope = "bot" | "global" | "project" | "task" | "conversation";

export type BotMemoryCategory = "preference" | "fact" | "constraint" | "lesson";

export type BotMemoryRecallMode = "auto" | "always" | "on_demand";

export function resolveMemoryRecallMode(memory: {
  readonly category?: BotMemoryCategory | undefined;
  readonly userLocked?: boolean | undefined;
  readonly recallMode?: BotMemoryRecallMode | undefined;
}): Exclude<BotMemoryRecallMode, "auto"> {
  if (memory.userLocked && memory.category === "constraint") return "always";
  if (memory.recallMode === "on_demand" || memory.recallMode === "always") return memory.recallMode;
  return memory.userLocked || memory.category === "constraint" || memory.category === "preference"
    ? "always"
    : "on_demand";
}

export type BotMemoryStatus = "active" | "superseded" | "forgotten";

export interface BotMemoryEntry {
  recallReason?: string | undefined;
  id: string;
  botId: string | null;
  sourceBotId?: string | null | undefined;
  ownerId?: string | undefined;
  scope: BotMemoryScope;
  recallMode?: BotMemoryRecallMode | undefined;
  projectId: string | null;
  taskId: string | null;
  conversationId?: string | null | undefined;
  category?: BotMemoryCategory | undefined;
  summary?: string | undefined;
  sourceRef: string;
  contentRef: string;
  content?: string | undefined;
  createdBy?: string | undefined;
  userLocked: boolean;
  status?: BotMemoryStatus | undefined;
  supersedesMemoryId?: string | null | undefined;
  linkedEntityIds?: string[] | undefined;
  topics?: string[] | undefined;
  createdAt: string;
  updatedAt: string;
}

export type MemoryProposalAction =
  | "add"
  | "update"
  | "forget"
  | "promote_memory"
  | "promote_to_skill";

export type MemoryProposalTargetScope = "global" | "bot" | "project" | "conversation" | "skill";

export type MemoryProposalStatus = "pending" | "accepted" | "rejected" | "edited";

export interface MemoryProposal {
  sourceRef?: string | null | undefined;
  linkedEntityIds?: string[] | undefined;
  id: string;
  botId: string;
  conversationId: string | null;
  taskId: string | null;
  action: MemoryProposalAction;
  targetScope: MemoryProposalTargetScope;
  targetProjectId: string | null;
  targetMemoryId: string | null;
  targetSkillId: string | null;
  proposedContent: string;
  proposedSummary?: string | null | undefined;
  proposedSkillName?: string | null | undefined;
  category?: BotMemoryCategory | undefined;
  reason: string;
  status: MemoryProposalStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface BotSkill {
  id: string;
  botId: string;
  name: string;
  description: string;
  version: string;
  triggers: string[];
  contentRef: string;
  content: string;
  parameters?: Record<string, string> | undefined;
  secretRefs?: string[] | undefined;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ContextPrecedenceLevel =
  | "guardrails"
  | "current_turn_and_conversation"
  | "project_memory"
  | "related_project_memory"
  | "skill"
  | "bot_memory"
  | "global_memory";

export type ConflictTier = "local_override" | "soft_conflict" | "high_risk_conflict";

export type ConflictResolutionChoice =
  | "prefer_memory_update_skill"
  | "prefer_skill_update_memory"
  | "keep_both_once";

export interface ContextConflict {
  id: string;
  tier: ConflictTier;
  topic: string;
  summary: string;
  memoryId: string | null;
  memoryScope: BotMemoryScope | null;
  memoryContent: string | null;
  memoryUpdatedAt: string | null;
  skillId: string | null;
  skillName: string | null;
  skillExcerpt: string | null;
  skillUpdatedAt: string | null;
  requiresApproval: boolean;
  blocking: boolean;
  autoAppliedNote?: string | null | undefined;
  status: "auto_resolved" | "pending" | "resolved";
  resolution?: ConflictResolutionChoice | null | undefined;
}

export type OntologyEntityKind =
  | "project"
  | "product_line"
  | "environment"
  | "conversation"
  | "decision"
  | "bot"
  | "concept";

export type OntologyRelationType =
  | "depends_on"
  | "belongs_to"
  | "deploys_to"
  | "consumes_api"
  | "shares_infra"
  | "replaces"
  | "continues"
  | "discusses"
  | "decided_in"
  | "supersedes"
  | "references"
  | "manages"
  | "related_to";

export type OntologyOrigin = "discovered" | "inferred" | "manual";

export type OntologyEntityRefType = "project" | "bot" | "conversation" | "task";

export type MemoryEntityLinkRole = "subject" | "context" | "decision" | "constraint";

export interface OntologyEntity {
  id: string;
  ownerId: string;
  kind: OntologyEntityKind;
  refType: OntologyEntityRefType | null;
  refId: string | null;
  name: string;
  summary: string;
  tags: string[];
  metadata: Record<string, unknown>;
  origin: OntologyOrigin;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface OntologyRelation {
  id: string;
  ownerId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: OntologyRelationType;
  label: string;
  confidence: number;
  origin: OntologyOrigin;
  sourceRef: string | null;
  metadata: Record<string, unknown>;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface MemoryEntityLink {
  memoryId: string;
  entityId: string;
  role: MemoryEntityLinkRole;
  createdAt: string;
}

export interface OntologyContextHighlight {
  entityId: string;
  entityKind: OntologyEntityKind;
  entityName: string;
  relationType: OntologyRelationType | "anchor";
  hop: 0 | 1 | 2;
  summary: string;
}

export interface RelatedProjectMemoryEntry extends BotMemoryEntry {
  viaRelation: OntologyRelationType;
  sourceProjectId: string | null;
  sourceProjectName: string;
}

export interface OntologyGraphSnapshot {
  entities: OntologyEntity[];
  relations: OntologyRelation[];
  memoryLinks: MemoryEntityLink[];
  memories: BotMemoryEntry[];
  stats: {
    entityCount: number;
    relationCount: number;
    globalMemoryCount: number;
    sharedProjectMemoryCount: number;
    linkedMemoryCount: number;
  };
}

export interface OntologyEntityDetail {
  entity: OntologyEntity;
  outgoingRelations: Array<OntologyRelation & { readonly targetEntity: OntologyEntity | null }>;
  incomingRelations: Array<OntologyRelation & { readonly sourceEntity: OntologyEntity | null }>;
  memories: BotMemoryEntry[];
  linkedSessions: OntologyEntity[];
}

export interface AssembledBotContext {
  botId: string;
  projectId: string | null;
  conversationId: string | null;
  taskId: string | null;
  precedenceOrder: ContextPrecedenceLevel[];
  instructions: string;
  globalMemories: BotMemoryEntry[];
  botMemories: BotMemoryEntry[];
  projectMemories: BotMemoryEntry[];
  relatedProjectMemories: RelatedProjectMemoryEntry[];
  conversationMemories: BotMemoryEntry[];
  taskMemories: BotMemoryEntry[];
  ontologyHighlights: OntologyContextHighlight[];
  renderedContextPrompt?: string | undefined;
  skills: BotSkill[];
  autoOverrideNotes: string[];
  conflicts: ContextConflict[];
  blockedByHighRiskConflict: boolean;
}

export type SecretKind = "api_key" | "password" | "token" | "ssh_key" | "env_bundle" | "other";

export type SecretScope = "global" | "bot" | "project";

export interface SecretMetadata {
  id: string;
  key: string;
  secretRef: string;
  label: string;
  kind: SecretKind;
  scope: SecretScope;
  botId: string | null;
  projectId: string | null;
  allowedBotIds: string[];
  allowedSkillIds: string[];
  requireApproval: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export type SecretAccessAction =
  | "create"
  | "update"
  | "delete"
  | "resolve"
  | "deny"
  | "export"
  | "import";

export interface SecretAccessLog {
  id: string;
  secretId: string;
  secretKey: string;
  action: SecretAccessAction;
  botId: string | null;
  skillId: string | null;
  projectId: string | null;
  taskId: string | null;
  runId: string | null;
  actor: string;
  allowed: boolean;
  reason: string | null;
  createdAt: string;
}

export type VaultImportStrategy = "skip" | "overwrite" | "rename";
export type VaultImportFormat = "botvis_vault" | "dotenv";

export interface VaultImportPreviewItem {
  key: string;
  label: string;
  kind: SecretKind;
  scope: SecretScope;
  conflict: boolean;
  existingSecretId: string | null;
  resolvedKey: string;
  action: "create" | "skip" | "overwrite" | "rename";
}

export interface VaultImportPreview {
  format: VaultImportFormat;
  total: number;
  newCount: number;
  conflictCount: number;
  items: VaultImportPreviewItem[];
  warnings: string[];
}

export interface VaultImportResult {
  format: VaultImportFormat;
  strategy: VaultImportStrategy;
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  items: VaultImportPreviewItem[];
  warnings: string[];
}

export interface VaultExportEnvelope {
  format: "botvis-vault-enc-v1";
  kdf: "scrypt";
  kdfParams: { N: number; r: number; p: number; keyLen: number };
  saltBase64: string;
  ivBase64: string;
  authTagBase64: string;
  ciphertextBase64: string;
  exportedAt: string;
  secretCount: number;
}

export interface ExternalDataDirStatus {
  dataDir: string;
  source: "cli_arg" | "env" | "default";
  stateDbPath: string;
  assetsDir: string;
  vaultFilePath: string;
  artifactsDir: string;
  backupsDir: string;
  upgradeSafe: boolean;
  schemaVersion: number;
  vaultInitialized: boolean;
  secretCount: number;
  backupCount: number;
}

export interface MemoryLinkArchive {
  memoryHistoryKeys?: string[] | undefined;
  memoryEntities?: OntologyEntity[] | undefined;
  memoryEntityLinks?: MemoryEntityLink[] | undefined;
}

export interface MigrationAssetBundle extends MemoryLinkArchive {
  format: "botvis-migration-v1";
  schemaVersion: number;
  exportedAt: string;
  dataDir: string;
  bots: BotProfile[];
  skills: BotSkill[];
  memories: BotMemoryEntry[];
  memoryProposals: MemoryProposal[];
  schedules: Schedule[];
  rootGroups: ProjectRootGroup[];
  projects: ProjectInstance[];
  secretRefs: Array<{
    key: string;
    secretRef: string;
    scope: SecretScope;
    label: string;
  }>;
  excludedPlaintextSecrets: boolean;
}

export interface MigrationImportReport {
  importedAt: string;
  botsImported: number;
  skillsImported: number;
  memoriesImported: number;
  schedulesImported: number;
  rootGroupsImported: number;
  projectsImported: number;
  missingProjects: string[];
  missingSecretRefs: string[];
  warnings: string[];
}

export interface DomainEvent {
  id: string;
  globalSeq?: number | undefined;
  aggregateType: string;
  aggregateId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface IdempotencyRecord {
  key: string;
  operation: string;
  statusCode: number;
  response: unknown;
  resourceType: string | null;
  resourceId: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export type ArtifactKind =
  | "diff"
  | "test_output"
  | "handoff_context"
  | "logo_thumbnail"
  | "log"
  | "health_details"
  | "memory"
  | "other";

export interface ArtifactRecord {
  id: string;
  kind: ArtifactKind;
  mimeType: string;
  relativePath: string;
  byteSize: number;
  sha256: string;
  metadata?: Record<string, unknown> | undefined;
  createdAt: string;
}

export interface BackupBundle extends MemoryLinkArchive {
  schemaVersion: number;
  exportedAt: string;
  format: "botvis-backup-v1";
  sqliteBackupPath?: string | null | undefined;
  rootGroups: ProjectRootGroup[];
  candidates: ProjectCandidate[];
  projects: ProjectInstance[];
  projectHealth: ProjectHealthObservation[];
  bots: BotProfile[];
  conversations: Conversation[];
  conversationMessages: ConversationMessage[];
  tasks: Task[];
  taskProjectLinks: TaskProjectLink[];
  readReceipts: TaskReadReceipt[];
  runs: Run[];
  handoffs: HandoffRecord[];
  schedules: Schedule[];
  scheduleOccurrences: ScheduleOccurrence[];
  approvals: ApprovalRequest[];
  auditRecords: AuditRecord[];
  botMemories: BotMemoryEntry[];
  events: DomainEvent[];
  accounts: AgentAccount[];
  quotaSnapshots: QuotaSnapshot[];
  artifacts: ArtifactRecord[];
  excludedSecrets: string[];
}

export interface RestoreReport {
  restoredAt: string;
  restoredRootGroups: number;
  restoredProjects: number;
  missingProjects: string[];
  validProjects: string[];
  restoredBots: number;
  restoredTasks: number;
  restoredSchedules: number;
  restoredEvents: number;
  suspendedHighRiskRuns: string[];
  warnings: string[];
}

export interface SupervisorProjectListFilter {
  rootGroupId?: string | undefined;
  q?: string | undefined;
  tag?: string | undefined;
  kind?: ProjectKind | undefined;
  status?: ProjectStatus | undefined;
}

export interface SupervisorTaskListFilter {
  projectId?: string | undefined;
  botId?: string | undefined;
  status?: TaskStatus | undefined;
  limit?: number | undefined;
}

export interface SupervisorConversationListFilter {
  projectId?: string | undefined;
  botId?: string | undefined;
}

export interface SupervisorCreateChildTaskInput {
  title: string;
  description?: string | undefined;
  scope?: ConversationScope | undefined;
  primaryProjectId?: string | null | undefined;
  assignedBotId?: string | null | undefined;
  priority?: InboxTaskPriority | undefined;
  source?: TaskSource | undefined;
}

export interface SupervisorAddMessageInput {
  conversationId: string;
  senderType: ConversationMessage["senderType"];
  senderId: string;
  targetBotId?: string | null | undefined;
  taskId?: string | null | undefined;
  kind: ConversationMessageKind;
  content?: string | undefined;
  contentRef?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface SupervisorDataStore {
  listProjects(filter?: SupervisorProjectListFilter): Promise<ProjectInstance[]>;
  getProject(projectId: string): Promise<ProjectInstance | null>;
  getLatestProjectHealth(projectId: string): Promise<ProjectHealthObservation | null>;
  listProjectHealth(projectId?: string, limit?: number): Promise<ProjectHealthObservation[]>;
  listTasks(filter?: SupervisorTaskListFilter): Promise<Task[]>;
  getTask(taskId: string): Promise<Task | null>;
  createChildTask(parentTaskId: string, input: SupervisorCreateChildTaskInput): Promise<Task>;
  listConversations(filter?: SupervisorConversationListFilter): Promise<Conversation[]>;
  getConversation(conversationId: string): Promise<Conversation | null>;
  addConversationMessage(input: SupervisorAddMessageInput): Promise<ConversationMessage>;
  listBots(): Promise<BotProfile[]>;
  getBot(botId: string): Promise<BotProfile | null>;
  listRuns(taskId?: string): Promise<Run[]>;
  getRun(runId: string): Promise<Run | null>;
  listAccounts(provider?: string): Promise<AgentAccount[]>;
  listQuotaSnapshots(accountId?: string, limit?: number): Promise<QuotaSnapshot[]>;
  listAccountLeases(accountId?: string, activeOnly?: boolean): Promise<AccountLease[]>;
  appendEvent(
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<DomainEvent>;
}

export type QuickCommandScope = "project" | "bot";

export type QuickCommandCategory = "dev" | "test" | "build" | "lint" | "deploy" | "ops" | "custom";

export type QuickCommandSource = "ai_confirmed" | "manual" | "imported_t3_json";

export type QuickCommandRunStatus = "running" | "succeeded" | "failed" | "stopped";

export interface QuickCommand {
  id: string;
  scope: QuickCommandScope;
  projectId: string | null;
  workspaceRoot: string | null;
  botId: string | null;
  name: string;
  description: string | null;
  command: string;
  cwd: string | null;
  category: QuickCommandCategory;
  longRunning: boolean;
  confirmBeforeRun: boolean;
  source: QuickCommandSource;
  sourceConversationId: string | null;
  sourceThreadId: string | null;
  pinned: boolean;
  sortOrder: number;
  lastRunId: string | null;
  lastRunStatus: QuickCommandRunStatus | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuickCommandProposalItem {
  action: "create" | "update";
  targetCommandId?: string | null | undefined;
  scope: QuickCommandScope;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  botId?: string | null | undefined;
  name: string;
  description?: string | null | undefined;
  command: string;
  cwd?: string | null | undefined;
  category: QuickCommandCategory;
  longRunning?: boolean | undefined;
  confirmBeforeRun?: boolean | undefined;
}

export type QuickCommandProposalStatus =
  | "pending"
  | "confirmed"
  | "partially_confirmed"
  | "dismissed";

export interface QuickCommandProposal {
  id: string;
  scope: QuickCommandScope;
  botId: string | null;
  conversationId: string | null;
  threadId: string | null;
  projectId: string | null;
  workspaceRoot: string | null;
  messageId: string | null;
  reason: string | null;
  items: QuickCommandProposalItem[];
  status: QuickCommandProposalStatus;
  createdCommandIds?: string[] | undefined;
  createdAt: string;
  resolvedAt: string | null;
}

export interface QuickCommandRun {
  id: string;
  commandId: string;
  commandName: string;
  scope: QuickCommandScope;
  projectId: string | null;
  botId: string | null;
  commandSnapshot: string;
  cwd: string;
  status: QuickCommandRunStatus;
  pid: number | null;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  logPath: string;
  summaryTail: string | null;
  triggeredBy: "user" | "bot_ui" | "project_ui";
}

export type SessionBackgroundTriggeredBy = "user" | "bot_ui" | "project_ui" | "session_ai";

export interface SessionBackgroundRun {
  id: string;
  label: string;
  scope: QuickCommandScope;
  projectId: string | null;
  botId: string | null;
  conversationId: string | null;
  threadId: string | null;
  command: string;
  cwd: string;
  status: QuickCommandRunStatus;
  pid: number | null;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summaryTail: string | null;
  triggeredBy: SessionBackgroundTriggeredBy;
}

export interface ThreadMemoryCitation {
  recallReason?: string | undefined;
  topics?: string[] | undefined;
  id: string;
  scope: BotMemoryScope;
  category?: BotMemoryCategory | undefined;
  summary?: string | null | undefined;
  content: string;
  projectId?: string | null | undefined;
}

export interface ThreadProjectHint {
  id: string;
  name: string;
  workspaceRoot?: string | null | undefined;
}

export interface ThreadTurnEnrichmentPayload {
  choiceCard?: BotChoiceCard | null | undefined;
  projectAction?: BotProjectActionProposal | null | undefined;
  quickCommandProposal?: QuickCommandProposal | null | undefined;
  quickCommandProposalIds?: string[] | undefined;
  memoryProposalIds?: string[] | undefined;
  autoRecordedMemoryIds?: string[] | undefined;
  dispatchedTaskIds?: string[] | undefined;
  citations?: ThreadMemoryCitation[] | undefined;
  projectHints?: ThreadProjectHint[] | undefined;
  referencedProjectIds?: string[] | undefined;
  ontologyHighlights?: OntologyContextHighlight[] | undefined;
  proposedPlanMarkdown?: string | null | undefined;
}

export interface ThreadTurnEnrichment extends ThreadTurnEnrichmentPayload {
  threadId: string;
  messageId: string;
  botId: string | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadBotvisContextResponse {
  mode: "bot" | "project";
  bot: BotProfile | null;
  project: ProjectInstance | null;
  conversationId: string | null;
  tasks: Task[];
  approvals: ApprovalRequest[];
  memoryProposals: MemoryProposal[];
  quickCommandProposals: QuickCommandProposal[];
  turnEnrichments: ThreadTurnEnrichment[];
  legacyMessages: ConversationMessage[];
}

export interface BotvisSshHost {
  id: string;
  label: string;
  alias: string;
  hostname: string;
  username: string | null;
  port: number | null;
  description: string | null;
  tags: string[];
  os: string | null;
  arch: string | null;
  hasBotvisServer: boolean | null;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BotvisSshExecResult {
  hostId: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}
