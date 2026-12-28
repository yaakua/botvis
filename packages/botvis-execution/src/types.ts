// @effect-diagnostics globalDate:off
import type {
  BotCapabilityModelOverride,
  BotCapabilityModelOverrides,
  BotConnectorSlotBinding,
  BotFormCard,
  BotSystemReleaseCard,
  BotUiSurfaceConfig,
  ProactiveBriefingCard,
} from "@botvis/contracts";
export type {
  BotCapabilityModelOverride,
  BotCapabilityModelOverrides,
  BotConnectorSlotBinding,
  BotUiSurfaceConfig,
};
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import type { QuickCommandProposal } from "./quick-command-store.ts";

export type RunStatus =
  | "queued"
  | "running"
  | "checkpointing"
  | "handoff"
  | "paused"
  | "failed"
  | "completed"
  | "cancelled";

export type RunErrorCode =
  | "quota_exhausted"
  | "auth_expired"
  | "rate_limited"
  | "timeout"
  | "start_failure"
  | "tool_missing"
  | "write_locked"
  | "cancelled"
  | "unknown";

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
  projectId?: string | null | undefined;
  requestId?: string | null | undefined;
  error?: string | null | undefined;
  errorCode?: RunErrorCode | null | undefined;
  estimatedCost?: number | null | undefined;
  toolCallCount?: number | undefined;
  changedFilesCount?: number | undefined;
  executorSpec?: DynamicExecutorSpec | null | undefined;
  metrics?: Record<string, unknown> | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export type RunEventType =
  | "run_queued"
  | "run_started"
  | "run_progress"
  | "message"
  | "tool_call"
  | "tool_result"
  | "artifact"
  | "diff_captured"
  | "test_result"
  | "checkpoint_started"
  | "checkpoint_completed"
  | "handoff_requested"
  | "handoff_completed"
  | "handoff_failed"
  | "run_paused"
  | "run_resumed"
  | "run_completed"
  | "run_failed"
  | "run_cancelled"
  | "usage_recorded"
  | "quota_warning";

export interface RunEvent {
  id: string;
  runId: string;
  taskId: string;
  conversationId: string | null;
  handoffId?: string | null | undefined;
  sequence: number;
  type: RunEventType;
  provider: string;
  accountId: string;
  message?: string | undefined;
  payload: Record<string, unknown>;
  occurredAt: string;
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

export type HandoffTrigger =
  | "manual"
  | "quota_exhausted"
  | "auth_expired"
  | "missing_tool"
  | "timeout"
  | "run_failed"
  | "policy"
  | "reviewer_takeover";

export type HandoffStatus =
  | "checkpointing"
  | "pending"
  | "handoff_pending"
  | "reserving_account"
  | "starting_target"
  | "running"
  | "completed"
  | "failed"
  | "rolled_back"
  | "cancelled";

export type HandoffMode = "native_resume" | "cross_provider_bundle";

export interface HandoffRecord {
  id: string;
  handoffRequestId: string;
  taskId: string;
  conversationId: string;
  sourceRunId: string;
  targetRunId: string | null;
  sourceProvider: string;
  targetProvider: string;
  sourceAccountId: string;
  targetAccountId: string | null;
  targetModel: string | null;
  mode: HandoffMode;
  trigger: HandoffTrigger;
  status: HandoffStatus;
  reason?: string | null | undefined;
  contextArtifactId?: string | null | undefined;
  context: HandoffContext;
  error: string | null;
  createdAt: string;
  updatedAt?: string | undefined;
  completedAt: string | null;
}

export type ProviderExecutionMode = "deterministic" | "cli";

export interface ProviderCapabilities {
  provider: string;
  displayName: string;
  models: string[];
  defaultModel: string;
  tools: string[];
  supportsStreaming: boolean;
  supportsPause: boolean;
  supportsNativeResume: boolean;
  supportsWorktree: boolean;
  supportsContextInjection: boolean;
  cliBinary?: string | null | undefined;
  executionModes: ProviderExecutionMode[];
}

export interface ProviderHealth {
  provider: string;
  status: "healthy" | "degraded" | "unavailable";
  cliInstalled: boolean;
  cliPath: string | null;
  cliVersion?: string | null | undefined;
  checkedAt: string;
  message?: string | undefined;
}

export interface UsageSnapshot {
  accountId: string;
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  runCount: number;
  observedAt: string;
}

export interface UsageLedgerEntry {
  id: string;
  accountId: string;
  provider: string;
  model: string | null;
  runId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  recordedAt: string;
}

export type AccountHealth = "healthy" | "degraded" | "expired" | "disabled";

export interface AgentAccount {
  id: string;
  provider: string;
  displayName: string;
  credentialRef: string;
  hostId: string;
  enabled: boolean;
  health: AccountHealth;
  maxConcurrentRuns: number;
  models?: string[] | undefined;
  priority?: number | undefined;
  lastHealthCheckAt?: string | null | undefined;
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

export type BudgetScope = "workspace" | "bot" | "project" | "global";
export type BudgetPeriod = "daily" | "weekly" | "monthly" | "total";

export interface BudgetPolicy {
  id: string;
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  spentUsd: number;
  period: BudgetPeriod;
  hardLimit: boolean;
  requireApprovalAboveUsd?: number | null | undefined;
  updatedAt: string;
}

export interface WorktreeLease {
  id: string;
  projectId: string;
  worktreeId: string;
  worktreePath: string | null;
  runId: string;
  taskId: string;
  mode: "write" | "read";
  writeBlocked: boolean;
  acquiredAt: string;
  expiresAt: string;
  releasedAt: string | null;
}

export type ExecutionArtifactKind = "diff" | "test" | "log" | "handoff_context" | "summary";

export interface ExecutionArtifact {
  id: string;
  taskId: string;
  runId: string;
  kind: ExecutionArtifactKind;
  summary: string;
  content: string;
  createdAt: string;
}

export interface StartRunInput {
  runId?: string | undefined;
  taskId: string;
  conversationId: string | null;
  projectId?: string | null | undefined;
  accountId: string;
  model?: string | undefined;
  goal: string;
  acceptanceCriteria?: string[] | undefined;
  userConstraints?: string[] | undefined;
  permissionMode?: string | undefined;
  workspacePath?: string | null | undefined;
  worktreeId?: string | null | undefined;
  handoffContext?: HandoffContext | null | undefined;
  mode?: ProviderExecutionMode | undefined;
  autoComplete?: boolean | undefined;
  simulateFailure?: RunErrorCode | null | undefined;
  knownSecrets?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface ResumeRunInput {
  runId?: string | undefined;
  taskId: string;
  conversationId: string | null;
  projectId?: string | null | undefined;
  accountId: string;
  model?: string | undefined;
  nativeSessionId: string;
  prompt?: string | undefined;
  workspacePath?: string | null | undefined;
  worktreeId?: string | null | undefined;
  handoffContext?: HandoffContext | null | undefined;
  mode?: ProviderExecutionMode | undefined;
  autoComplete?: boolean | undefined;
  simulateFailure?: RunErrorCode | null | undefined;
  knownSecrets?: string[] | undefined;
}

export interface ProviderRun {
  runId: string;
  taskId: string;
  conversationId: string | null;
  provider: string;
  accountId: string;
  model: string;
  nativeSessionId: string;
  status: RunStatus;
  startedAt: string;
  completedAt: string | null;
  error?: string | null | undefined;
  errorCode?: RunErrorCode | null | undefined;
  usage?:
    | {
        inputTokens: number;
        outputTokens: number;
        estimatedCostUsd: number;
      }
    | undefined;
  toolCallCount?: number | undefined;
  changedFilesCount?: number | undefined;
}

export interface ContextSnapshot {
  runId: string;
  provider: string;
  nativeSessionId: string | null;
  goal: string;
  acceptanceCriteria: string[];
  userConstraints: string[];
  decisions: string[];
  baseCommit: string | null;
  diffContent: string | null;
  testOutput: string | null;
  changedFiles: string[];
  recentSummary: string;
  openQuestions: string[];
  nextActions: string[];
  permissionMode: string;
  riskFlags: string[];
  excludedSecrets: string[];
  capturedAt: string;
}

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
  localOverride?: string | undefined;
  packInstanceId?: string | null | undefined;
  packLogicalKey?: string | null | undefined;
  packUpstreamRemoved?: boolean | undefined;
  protectionMode?: "local_share" | "store_protected" | undefined;
  publisherType?: "official" | "developer" | null | undefined;
  licenseType?: string | null | undefined;
  appInstallChannel?: "store_prod" | "dev_local" | undefined;
  devSourceSlug?: string | undefined;
  devBuildVersion?: string | undefined;
  enabledConnectorSlots?: string[] | undefined;
  connectorBindings?: Record<string, BotConnectorSlotBinding> | undefined;
  capabilityModelOverrides?: BotCapabilityModelOverrides | undefined;
  guardrails?:
    | {
        maxTurnsPerRun?: number | undefined;
        maxSubtasksPerRun?: number | undefined;
        scheduleConsecutiveFailureLimit?: number | undefined;
      }
    | undefined;
  chatIntro?: string | null | undefined;
  starterPrompts?: BotStarterPrompt[] | undefined;
  customRoleLabel?: string | null | undefined;
  role?: "supervisor" | "domain" | "worker" | "reviewer" | "observer" | undefined;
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
  tapFirstInteractive?: boolean | undefined;
  uiSurface?: BotUiSurfaceConfig | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export interface Conversation {
  id: string;
  botId: string | null;
  title: string;
  scope: ConversationScope;
  projectId: string | null;
  archivedAt?: string | null | undefined;
  compactedAt?: string | null | undefined;
  compactedSummary?: string | null | undefined;
  silent?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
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
  source: "chat" | "schedule" | "webhook" | "manual" | "system";
  status: TaskStatus;
  needsAction: boolean;
  priority: "low" | "normal" | "high" | "urgent";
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

export interface TaskProjectLink {
  taskId: string;
  projectId: string;
  relation: "primary" | "child" | "observed" | "reviewed";
  displayOrder: number;
}

export interface TaskReadReceipt {
  taskId: string;
  userId: string;
  readAt: string;
}

export type ScheduleConcurrencyPolicy = "allow" | "queue" | "skip";
export type ScheduleMisfirePolicy = "skip" | "run_once" | "catch_up";
export type ScheduleProjectScopeMode = "none" | "inherit_bot" | "filter" | "explicit";
export type ScheduleNotifyPolicy = "always" | "on_report" | "on_failure";

export interface Schedule {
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
  notifyPolicy?: ScheduleNotifyPolicy | undefined;
  concurrencyPolicy: ScheduleConcurrencyPolicy;
  misfirePolicy: ScheduleMisfirePolicy;
  maxActiveOccurrences: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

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
  status: "pending" | "running" | "completed" | "failed" | "skipped";
  error?: string | null | undefined;
  silent?: boolean | undefined;
}

export const RISK_ACTIONS = [
  "read_metadata",
  "read_code",
  "create_analysis_task",
  "modify_code",
  "git_commit",
  "git_push",
  "create_pr",
  "deploy",
  "delete_resource",
  "outbound_message",
  "high_cost_account",
  "policy_change",
  "memory_write",
] as const;

export type RiskAction = (typeof RISK_ACTIONS)[number];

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
export type BotMemoryStatus = "active" | "superseded" | "forgotten";

export interface BotMemoryEntry {
  topics?: string[] | undefined;
  recallReason?: string | undefined;
  id: string;
  botId: string | null;
  sourceBotId?: string | null | undefined;
  ownerId?: string | undefined;
  scope: BotMemoryScope;
  projectId: string | null;
  taskId: string | null;
  conversationId?: string | null | undefined;
  category?: BotMemoryCategory | undefined;
  recallMode?: BotMemoryRecallMode | undefined;
  summary?: string | undefined;
  sourceRef: string;
  contentRef: string;
  content?: string | undefined;
  createdBy?: string | undefined;
  userLocked: boolean;
  status?: BotMemoryStatus | undefined;
  supersedesMemoryId?: string | null | undefined;
  linkedEntityIds?: string[] | undefined;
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

export type MemoryOptimizationSuggestionKind = "downgrade_recall" | "narrow_rule" | "forget";

export interface MemoryProposalDiagnostic {
  kind: "session_anomaly";
  threadId: string;
  runId: string;
  durationMs: number;
  toolCallCount: number;
  firstAssistantTextDelayMs?: number | null | undefined;
  heavyActivities: ReadonlyArray<string>;
  signals: ReadonlyArray<string>;
  originalContent: string;
  originalRecallMode: Exclude<BotMemoryRecallMode, "auto">;
  suggestionKind: MemoryOptimizationSuggestionKind;
}

export interface MemoryProposal {
  id: string;
  sourceRef?: string | null | undefined;
  linkedEntityIds?: string[] | undefined;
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
  proposedRecallMode?: BotMemoryRecallMode | null | undefined;
  diagnostic?: MemoryProposalDiagnostic | null | undefined;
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
  protected?: boolean | undefined;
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
  hasValue?: boolean;
  expiresAt: string | null;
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
export type VaultImportFormat = "botvis_vault" | "dotenv" | "json" | "keychain";

export interface KeychainSecretCandidate {
  id: string;
  service: string;
  account: string;
  label: string;
  description: string | null;
  suggestedKey: string;
  suggestedKind: SecretKind;
  alreadyExists: boolean;
  existingSecretId: string | null;
  isSystemItem: boolean;
}

export interface KeychainDiscoverResult {
  supported: boolean;
  platform: string;
  candidates: KeychainSecretCandidate[];
  totalScanned: number;
  filteredSystemCount: number;
  warnings: string[];
}

export interface KeychainImportItem {
  service: string;
  account: string;
  key?: string | undefined;
  label?: string | undefined;
  kind?: SecretKind | undefined;
  scope?: SecretScope | undefined;
  botId?: string | null | undefined;
  projectId?: string | null | undefined;
}

export interface KeychainImportInput {
  items: KeychainImportItem[];
  strategy: VaultImportStrategy;
  defaultScope?: SecretScope | undefined;
  defaultBotId?: string | null | undefined;
  defaultProjectId?: string | null | undefined;
}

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

export type StoredArtifactKind =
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
  kind: StoredArtifactKind;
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

export interface AtomicLeaseReservationResult {
  ok: boolean;
  lease?: AccountLease | undefined;
  reason?:
    | "account_not_found"
    | "account_disabled"
    | "account_unhealthy"
    | "concurrency_limit"
    | undefined;
  activeCount?: number | undefined;
  maxConcurrentRuns?: number | undefined;
}

export interface AtomicWorktreeAcquireResult {
  ok: boolean;
  lease?: WorktreeLease | undefined;
  conflict?: WorktreeLease | undefined;
}

export interface ExecutionPersistence {
  saveAccount(account: AgentAccount): void;
  getAccount(accountId: string): AgentAccount | null;
  listAccounts(): AgentAccount[];
  deleteAccount(accountId: string): boolean;

  saveQuotaSnapshot(snapshot: QuotaSnapshot): QuotaSnapshot;
  listQuotaSnapshots(accountId?: string): QuotaSnapshot[];

  reserveAccountLeaseAtomic(input: {
    id: string;
    accountId: string;
    runId: string;
    reservedAt: string;
    expiresAt: string;
    estimatedCost: number | null;
    nowIso: string;
  }): AtomicLeaseReservationResult;
  getAccountLease(leaseId: string): AccountLease | null;
  listAccountLeases(filter?: {
    accountId?: string | undefined;
    runId?: string | undefined;
    activeOnly?: boolean | undefined;
    nowIso?: string | undefined;
  }): AccountLease[];
  updateAccountLease(lease: AccountLease): void;
  cleanupExpiredAccountLeases(nowIso: string): number;

  acquireWorktreeLeaseAtomic(input: {
    id: string;
    projectId: string;
    worktreeId: string;
    worktreePath: string | null;
    runId: string;
    taskId: string;
    mode: "write" | "read";
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): AtomicWorktreeAcquireResult;
  transferWorktreeLeaseAtomic(input: {
    projectId: string;
    worktreeId: string;
    fromRunId: string;
    toRunId: string;
    toTaskId: string;
    newLeaseId: string;
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): {
    ok: boolean;
    previousLease?: WorktreeLease | undefined;
    newLease?: WorktreeLease | undefined;
    reason?: string | undefined;
  };
  getWorktreeLease(leaseId: string): WorktreeLease | null;
  getActiveWorktreeLease(
    projectId: string,
    worktreeId: string,
    nowIso: string,
  ): WorktreeLease | null;
  listWorktreeLeases(filter?: {
    projectId?: string | undefined;
    runId?: string | undefined;
    activeOnly?: boolean | undefined;
    nowIso?: string | undefined;
  }): WorktreeLease[];
  updateWorktreeLease(lease: WorktreeLease): void;
  cleanupExpiredWorktreeLeases(nowIso: string): number;

  saveRun(run: Run): void;
  getRun(runId: string): Run | null;
  getRunByRequestId(requestId: string): Run | null;
  listRuns(filter?: {
    taskId?: string | undefined;
    conversationId?: string | undefined;
    status?: RunStatus | undefined;
    accountId?: string | undefined;
  }): Run[];
  listRunsForTasks?(
    taskIds: ReadonlyArray<string>,
  ): Array<Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">>;

  // Run events (monotonic sequences)
  nextEventSequence(taskId: string, conversationId: string | null): number;
  saveRunEvent(event: RunEvent): void;
  listRunEvents(filter?: {
    runId?: string | undefined;
    taskId?: string | undefined;
    conversationId?: string | undefined;
  }): RunEvent[];

  saveHandoff(record: HandoffRecord): void;
  getHandoff(handoffId: string): HandoffRecord | null;
  getHandoffByRequestId(handoffRequestId: string): HandoffRecord | null;
  listHandoffs(filter?: {
    taskId?: string | undefined;
    conversationId?: string | undefined;
    sourceRunId?: string | undefined;
  }): HandoffRecord[];

  saveBudget(policy: BudgetPolicy): void;
  getBudget(scope: BudgetScope, scopeId: string): BudgetPolicy | null;
  listBudgets(filter?: {
    scope?: BudgetScope | undefined;
    scopeId?: string | undefined;
  }): BudgetPolicy[];

  // Usage ledger
  saveUsageEntry(entry: UsageLedgerEntry): void;
  listUsageEntries(accountId?: string): UsageLedgerEntry[];

  saveArtifact(artifact: ExecutionArtifact): void;
  getArtifact(artifactId: string): ExecutionArtifact | null;
  listArtifacts(filter?: {
    taskId?: string | undefined;
    runId?: string | undefined;
  }): ExecutionArtifact[];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/**
 * In-memory implementation of ExecutionPersistence for fast, isolated unit testing and lightweight embedding.
 */
export class MemoryExecutionPersistence implements ExecutionPersistence {
  private readonly accounts = new Map<string, AgentAccount>();
  private readonly quotaSnapshots: QuotaSnapshot[] = [];
  private readonly accountLeases = new Map<string, AccountLease>();
  private readonly worktreeLeases = new Map<string, WorktreeLease>();
  private readonly runs = new Map<string, Run>();
  private readonly runEvents: RunEvent[] = [];
  private readonly handoffs = new Map<string, HandoffRecord>();
  private readonly handoffByRequestId = new Map<string, string>();
  private readonly budgets = new Map<string, BudgetPolicy>();
  private readonly usageEntries: UsageLedgerEntry[] = [];
  private readonly artifacts = new Map<string, ExecutionArtifact>();
  private readonly sequenceCounters = new Map<string, number>();

  saveAccount(account: AgentAccount): void {
    this.accounts.set(account.id, clone(account));
  }

  getAccount(accountId: string): AgentAccount | null {
    const found = this.accounts.get(accountId);
    return found ? clone(found) : null;
  }

  listAccounts(): AgentAccount[] {
    return Array.from(this.accounts.values()).map((a) => clone(a));
  }

  deleteAccount(accountId: string): boolean {
    const deleted = this.accounts.delete(accountId);
    if (deleted) {
      for (let i = this.quotaSnapshots.length - 1; i >= 0; i -= 1) {
        if (this.quotaSnapshots[i]?.accountId === accountId) {
          this.quotaSnapshots.splice(i, 1);
        }
      }
    }
    return deleted;
  }

  saveQuotaSnapshot(snapshot: QuotaSnapshot): QuotaSnapshot {
    const stored: QuotaSnapshot = {
      ...clone(snapshot),
      id: snapshot.id ?? id("qsnap"),
    };
    this.quotaSnapshots.push(stored);
    return clone(stored);
  }

  listQuotaSnapshots(accountId?: string): QuotaSnapshot[] {
    const list = accountId
      ? this.quotaSnapshots.filter((s) => s.accountId === accountId)
      : this.quotaSnapshots;
    return list.map((s) => clone(s));
  }

  cleanupExpiredAccountLeases(nowIso: string): number {
    let released = 0;
    for (const lease of this.accountLeases.values()) {
      if (lease.releasedAt === null && lease.expiresAt <= nowIso) {
        lease.releasedAt = nowIso;
        released += 1;
      }
    }
    return released;
  }

  reserveAccountLeaseAtomic(input: {
    id: string;
    accountId: string;
    runId: string;
    reservedAt: string;
    expiresAt: string;
    estimatedCost: number | null;
    nowIso: string;
  }): AtomicLeaseReservationResult {
    this.cleanupExpiredAccountLeases(input.nowIso);

    const account = this.accounts.get(input.accountId);
    if (!account) {
      return { ok: false, reason: "account_not_found" };
    }
    if (!account.enabled || account.health === "disabled") {
      return { ok: false, reason: "account_disabled" };
    }
    if (account.health === "expired") {
      return { ok: false, reason: "account_unhealthy" };
    }

    for (const existing of this.accountLeases.values()) {
      if (
        existing.accountId === input.accountId &&
        existing.runId === input.runId &&
        existing.releasedAt === null &&
        existing.expiresAt > input.nowIso
      ) {
        existing.expiresAt = input.expiresAt;
        return { ok: true, lease: clone(existing) };
      }
    }

    let activeCount = 0;
    for (const lease of this.accountLeases.values()) {
      if (
        lease.accountId === input.accountId &&
        lease.releasedAt === null &&
        lease.expiresAt > input.nowIso
      ) {
        activeCount += 1;
      }
    }

    if (activeCount >= account.maxConcurrentRuns) {
      return {
        ok: false,
        reason: "concurrency_limit",
        activeCount,
        maxConcurrentRuns: account.maxConcurrentRuns,
      };
    }

    const lease: AccountLease = {
      id: input.id,
      accountId: input.accountId,
      runId: input.runId,
      reservedAt: input.reservedAt,
      expiresAt: input.expiresAt,
      releasedAt: null,
      estimatedCost: input.estimatedCost,
    };
    this.accountLeases.set(lease.id, clone(lease));
    return { ok: true, lease: clone(lease) };
  }

  getAccountLease(leaseId: string): AccountLease | null {
    const found = this.accountLeases.get(leaseId);
    return found ? clone(found) : null;
  }

  listAccountLeases(
    filter: {
      accountId?: string | undefined;
      runId?: string | undefined;
      activeOnly?: boolean | undefined;
      nowIso?: string | undefined;
    } = {},
  ): AccountLease[] {
    const nowIso = filter.nowIso ?? new Date().toISOString();
    return Array.from(this.accountLeases.values())
      .filter((l) => {
        if (filter.accountId && l.accountId !== filter.accountId) return false;
        if (filter.runId && l.runId !== filter.runId) return false;
        if (filter.activeOnly && (l.releasedAt !== null || l.expiresAt <= nowIso)) return false;
        return true;
      })
      .map((l) => clone(l));
  }

  updateAccountLease(lease: AccountLease): void {
    this.accountLeases.set(lease.id, clone(lease));
  }

  cleanupExpiredWorktreeLeases(nowIso: string): number {
    let released = 0;
    for (const lease of this.worktreeLeases.values()) {
      if (lease.releasedAt === null && lease.expiresAt <= nowIso) {
        lease.releasedAt = nowIso;
        released += 1;
      }
    }
    return released;
  }

  acquireWorktreeLeaseAtomic(input: {
    id: string;
    projectId: string;
    worktreeId: string;
    worktreePath: string | null;
    runId: string;
    taskId: string;
    mode: "write" | "read";
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): AtomicWorktreeAcquireResult {
    this.cleanupExpiredWorktreeLeases(input.nowIso);

    for (const existing of this.worktreeLeases.values()) {
      if (
        existing.projectId !== input.projectId ||
        existing.worktreeId !== input.worktreeId ||
        existing.releasedAt !== null ||
        existing.expiresAt <= input.nowIso
      ) {
        continue;
      }

      if (existing.runId === input.runId) {
        existing.expiresAt = input.expiresAt;
        if (input.worktreePath) existing.worktreePath = input.worktreePath;
        return { ok: true, lease: clone(existing) };
      }

      if (input.mode === "write" || existing.mode === "write") {
        return { ok: false, conflict: clone(existing) };
      }
    }

    const lease: WorktreeLease = {
      id: input.id,
      projectId: input.projectId,
      worktreeId: input.worktreeId,
      worktreePath: input.worktreePath,
      runId: input.runId,
      taskId: input.taskId,
      mode: input.mode,
      writeBlocked: false,
      acquiredAt: input.acquiredAt,
      expiresAt: input.expiresAt,
      releasedAt: null,
    };
    this.worktreeLeases.set(lease.id, clone(lease));
    return { ok: true, lease: clone(lease) };
  }

  transferWorktreeLeaseAtomic(input: {
    projectId: string;
    worktreeId: string;
    fromRunId: string;
    toRunId: string;
    toTaskId: string;
    newLeaseId: string;
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): {
    ok: boolean;
    previousLease?: WorktreeLease | undefined;
    newLease?: WorktreeLease | undefined;
    reason?: string | undefined;
  } {
    this.cleanupExpiredWorktreeLeases(input.nowIso);

    let previous: WorktreeLease | undefined;
    for (const existing of this.worktreeLeases.values()) {
      if (
        existing.projectId === input.projectId &&
        existing.worktreeId === input.worktreeId &&
        existing.releasedAt === null &&
        existing.expiresAt > input.nowIso
      ) {
        if (existing.runId === input.fromRunId) {
          previous = existing;
        } else if (existing.mode === "write") {
          return {
            ok: false,
            reason: `Worktree (${input.projectId}, ${input.worktreeId}) is held by another run ${existing.runId}`,
          };
        }
      }
    }

    if (!previous) {
      return {
        ok: false,
        reason: `No active worktree lease held by source run ${input.fromRunId} on (${input.projectId}, ${input.worktreeId})`,
      };
    }

    previous.releasedAt = input.nowIso;
    const newLease: WorktreeLease = {
      id: input.newLeaseId,
      projectId: input.projectId,
      worktreeId: input.worktreeId,
      worktreePath: previous.worktreePath,
      runId: input.toRunId,
      taskId: input.toTaskId,
      mode: "write",
      writeBlocked: false,
      acquiredAt: input.acquiredAt,
      expiresAt: input.expiresAt,
      releasedAt: null,
    };
    this.worktreeLeases.set(newLease.id, clone(newLease));
    return { ok: true, previousLease: clone(previous), newLease: clone(newLease) };
  }

  getWorktreeLease(leaseId: string): WorktreeLease | null {
    const found = this.worktreeLeases.get(leaseId);
    return found ? clone(found) : null;
  }

  getActiveWorktreeLease(
    projectId: string,
    worktreeId: string,
    nowIso: string,
  ): WorktreeLease | null {
    this.cleanupExpiredWorktreeLeases(nowIso);
    for (const lease of this.worktreeLeases.values()) {
      if (
        lease.projectId === projectId &&
        lease.worktreeId === worktreeId &&
        lease.releasedAt === null &&
        lease.expiresAt > nowIso
      ) {
        return clone(lease);
      }
    }
    return null;
  }

  listWorktreeLeases(
    filter: {
      projectId?: string | undefined;
      runId?: string | undefined;
      activeOnly?: boolean | undefined;
      nowIso?: string | undefined;
    } = {},
  ): WorktreeLease[] {
    const nowIso = filter.nowIso ?? new Date().toISOString();
    return Array.from(this.worktreeLeases.values())
      .filter((l) => {
        if (filter.projectId && l.projectId !== filter.projectId) return false;
        if (filter.runId && l.runId !== filter.runId) return false;
        if (filter.activeOnly && (l.releasedAt !== null || l.expiresAt <= nowIso)) return false;
        return true;
      })
      .map((l) => clone(l));
  }

  updateWorktreeLease(lease: WorktreeLease): void {
    this.worktreeLeases.set(lease.id, clone(lease));
  }

  saveRun(run: Run): void {
    this.runs.set(run.id, clone(run));
  }

  getRun(runId: string): Run | null {
    const found = this.runs.get(runId);
    return found ? clone(found) : null;
  }

  getRunByRequestId(requestId: string): Run | null {
    let best: Run | null = null;
    for (const run of this.runs.values()) {
      if (run.requestId !== requestId) continue;
      if (!best) {
        best = run;
        continue;
      }
      const bestFailed = best.status === "failed";
      const runFailed = run.status === "failed";
      if (bestFailed && !runFailed) {
        best = run;
      } else if (bestFailed === runFailed) {
        const bestCreated = best.createdAt ?? "";
        const runCreated = run.createdAt ?? "";
        if (runCreated >= bestCreated) {
          best = run;
        }
      }
    }
    return best ? clone(best) : null;
  }

  listRuns(
    filter: {
      taskId?: string | undefined;
      conversationId?: string | undefined;
      status?: RunStatus | undefined;
      accountId?: string | undefined;
    } = {},
  ): Run[] {
    return Array.from(this.runs.values())
      .filter((r) => {
        if (filter.taskId && r.taskId !== filter.taskId) return false;
        if (filter.conversationId && r.conversationId !== filter.conversationId) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.accountId && r.accountId !== filter.accountId) return false;
        return true;
      })
      .map((r) => clone(r));
  }

  listRunsForTasks(
    taskIds: ReadonlyArray<string>,
  ): Array<Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">> {
    if (taskIds.length === 0) return [];
    const allowed = new Set(taskIds);
    const results: Array<
      Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">
    > = [];
    for (const r of this.runs.values()) {
      if (!allowed.has(r.taskId)) continue;
      results.push({
        id: r.id,
        taskId: r.taskId,
        status: r.status,
        startedAt: r.startedAt,
        updatedAt: r.updatedAt,
        completedAt: r.completedAt,
      });
    }
    return results;
  }

  nextEventSequence(taskId: string, conversationId: string | null): number {
    const taskKey = `task:${taskId}`;
    const convKey = conversationId ? `conv:${conversationId}` : null;
    const currentTask = this.sequenceCounters.get(taskKey) ?? 0;
    const currentConv = convKey ? (this.sequenceCounters.get(convKey) ?? 0) : 0;
    const next = Math.max(currentTask, currentConv) + 1;
    this.sequenceCounters.set(taskKey, next);
    if (convKey) this.sequenceCounters.set(convKey, next);
    return next;
  }

  saveRunEvent(event: RunEvent): void {
    const taskKey = `task:${event.taskId}`;
    const convKey = event.conversationId ? `conv:${event.conversationId}` : null;
    if ((this.sequenceCounters.get(taskKey) ?? 0) < event.sequence) {
      this.sequenceCounters.set(taskKey, event.sequence);
    }
    if (convKey && (this.sequenceCounters.get(convKey) ?? 0) < event.sequence) {
      this.sequenceCounters.set(convKey, event.sequence);
    }
    this.runEvents.push(clone(event));
  }

  listRunEvents(
    filter: {
      runId?: string | undefined;
      taskId?: string | undefined;
      conversationId?: string | undefined;
    } = {},
  ): RunEvent[] {
    return this.runEvents
      .filter((e) => {
        if (filter.runId && e.runId !== filter.runId) return false;
        if (filter.taskId && e.taskId !== filter.taskId) return false;
        if (filter.conversationId && e.conversationId !== filter.conversationId) return false;
        return true;
      })
      .sort((a, b) => a.sequence - b.sequence || a.occurredAt.localeCompare(b.occurredAt))
      .map((e) => clone(e));
  }

  saveHandoff(record: HandoffRecord): void {
    this.handoffs.set(record.id, clone(record));
    this.handoffByRequestId.set(record.handoffRequestId, record.id);
  }

  getHandoff(handoffId: string): HandoffRecord | null {
    const found = this.handoffs.get(handoffId);
    return found ? clone(found) : null;
  }

  getHandoffByRequestId(handoffRequestId: string): HandoffRecord | null {
    const hid = this.handoffByRequestId.get(handoffRequestId);
    if (!hid) return null;
    return this.getHandoff(hid);
  }

  listHandoffs(
    filter: {
      taskId?: string | undefined;
      conversationId?: string | undefined;
      sourceRunId?: string | undefined;
    } = {},
  ): HandoffRecord[] {
    return Array.from(this.handoffs.values())
      .filter((h) => {
        if (filter.taskId && h.taskId !== filter.taskId) return false;
        if (filter.conversationId && h.conversationId !== filter.conversationId) return false;
        if (filter.sourceRunId && h.sourceRunId !== filter.sourceRunId) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((h) => clone(h));
  }

  saveBudget(policy: BudgetPolicy): void {
    this.budgets.set(`${policy.scope}:${policy.scopeId}`, clone(policy));
  }

  getBudget(scope: BudgetScope, scopeId: string): BudgetPolicy | null {
    const found = this.budgets.get(`${scope}:${scopeId}`);
    return found ? clone(found) : null;
  }

  listBudgets(
    filter: { scope?: BudgetScope | undefined; scopeId?: string | undefined } = {},
  ): BudgetPolicy[] {
    return Array.from(this.budgets.values())
      .filter((b) => {
        if (filter.scope && b.scope !== filter.scope) return false;
        if (filter.scopeId && b.scopeId !== filter.scopeId) return false;
        return true;
      })
      .map((b) => clone(b));
  }

  saveUsageEntry(entry: UsageLedgerEntry): void {
    this.usageEntries.push(clone(entry));
  }

  listUsageEntries(accountId?: string): UsageLedgerEntry[] {
    const list = accountId
      ? this.usageEntries.filter((u) => u.accountId === accountId)
      : this.usageEntries;
    return list.map((u) => clone(u));
  }

  saveArtifact(artifact: ExecutionArtifact): void {
    this.artifacts.set(artifact.id, clone(artifact));
  }

  getArtifact(artifactId: string): ExecutionArtifact | null {
    const found = this.artifacts.get(artifactId);
    return found ? clone(found) : null;
  }

  listArtifacts(
    filter: { taskId?: string | undefined; runId?: string | undefined } = {},
  ): ExecutionArtifact[] {
    return Array.from(this.artifacts.values())
      .filter((a) => {
        if (filter.taskId && a.taskId !== filter.taskId) return false;
        if (filter.runId && a.runId !== filter.runId) return false;
        return true;
      })
      .map((a) => clone(a));
  }
}

/**
 * Built-in SQLite persistence adapter using Node 24 `node:sqlite` (`DatabaseSync`).
 * Creates required tables with `CREATE TABLE IF NOT EXISTS` and reconciles any missing columns
 * so it integrates seamlessly with a shared control-plane SQLite database.
 */
export class SqliteExecutionPersistence implements ExecutionPersistence {
  private readonly db: NodeSqlite.DatabaseSync;

  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
    this.ensureSchema();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!rows.some((r) => r.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        display_name TEXT NOT NULL,
        credential_ref TEXT NOT NULL,
        host_id TEXT NOT NULL DEFAULT 'local',
        enabled INTEGER NOT NULL DEFAULT 1,
        health TEXT NOT NULL DEFAULT 'healthy',
        max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
        models_json TEXT,
        priority INTEGER NOT NULL DEFAULT 0,
        last_health_check_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quota_snapshots (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        window TEXT NOT NULL,
        remaining REAL,
        reset_at TEXT,
        observed_at TEXT NOT NULL,
        confidence TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_leases (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        reserved_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        released_at TEXT,
        estimated_cost REAL
      );

      CREATE TABLE IF NOT EXISTS worktree_leases (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        worktree_id TEXT NOT NULL,
        worktree_path TEXT,
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'write',
        write_blocked INTEGER NOT NULL DEFAULT 0,
        acquired_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        released_at TEXT
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        conversation_id TEXT,
        provider TEXT NOT NULL,
        account_id TEXT NOT NULL,
        model TEXT NOT NULL,
        native_session_id TEXT,
        worktree_id TEXT,
        status TEXT NOT NULL,
        continues_run_id TEXT,
        started_at TEXT,
        completed_at TEXT,
        project_id TEXT,
        request_id TEXT,
        error TEXT,
        error_code TEXT,
        estimated_cost REAL,
        tool_call_count INTEGER DEFAULT 0,
        changed_files_count INTEGER DEFAULT 0,
        executor_spec_json TEXT,
        metrics TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        conversation_id TEXT,
        handoff_id TEXT,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        provider TEXT NOT NULL,
        account_id TEXT NOT NULL,
        message TEXT,
        payload_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS handoffs (
        id TEXT PRIMARY KEY,
        handoff_request_id TEXT NOT NULL UNIQUE,
        task_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        source_run_id TEXT NOT NULL,
        target_run_id TEXT,
        source_provider TEXT NOT NULL DEFAULT '',
        target_provider TEXT NOT NULL DEFAULT '',
        source_account_id TEXT NOT NULL DEFAULT '',
        target_account_id TEXT,
        target_model TEXT,
        mode TEXT NOT NULL DEFAULT 'cross_provider_bundle',
        trigger TEXT NOT NULL DEFAULT 'manual',
        status TEXT NOT NULL,
        reason TEXT,
        context_artifact_id TEXT,
        context TEXT NOT NULL DEFAULT '{}',
        context_json TEXT NOT NULL DEFAULT '{}',
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        limit_usd REAL NOT NULL,
        spent_usd REAL NOT NULL DEFAULT 0,
        period TEXT NOT NULL DEFAULT 'monthly',
        hard_limit INTEGER NOT NULL DEFAULT 1,
        require_approval_above_usd REAL,
        updated_at TEXT NOT NULL,
        UNIQUE(scope, scope_id)
      );

      CREATE TABLE IF NOT EXISTS execution_usage_ledger (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        run_id TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        recorded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS execution_artifacts (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    this.ensureColumn("accounts", "models_json", "TEXT");
    this.ensureColumn("accounts", "priority", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("accounts", "last_health_check_at", "TEXT");
    this.ensureColumn("accounts", "created_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("accounts", "updated_at", "TEXT NOT NULL DEFAULT ''");

    this.ensureColumn("runs", "project_id", "TEXT");
    this.ensureColumn("runs", "request_id", "TEXT");
    this.ensureColumn("runs", "error", "TEXT");
    this.ensureColumn("runs", "error_code", "TEXT");
    this.ensureColumn("runs", "estimated_cost", "REAL");
    this.ensureColumn("runs", "tool_call_count", "INTEGER DEFAULT 0");
    this.ensureColumn("runs", "changed_files_count", "INTEGER DEFAULT 0");
    this.ensureColumn("runs", "metrics", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("runs", "created_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("runs", "updated_at", "TEXT NOT NULL DEFAULT ''");

    this.ensureColumn("handoffs", "handoff_request_id", "TEXT");
    this.ensureColumn("handoffs", "conversation_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("handoffs", "source_provider", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("handoffs", "target_provider", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("handoffs", "source_account_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("handoffs", "target_account_id", "TEXT");
    this.ensureColumn("handoffs", "target_model", "TEXT");
    this.ensureColumn("handoffs", "mode", "TEXT NOT NULL DEFAULT 'cross_provider_bundle'");
    this.ensureColumn("handoffs", "trigger", "TEXT NOT NULL DEFAULT 'manual'");
    this.ensureColumn("handoffs", "reason", "TEXT");
    this.ensureColumn("handoffs", "context_artifact_id", "TEXT");
    this.ensureColumn("handoffs", "context", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("handoffs", "context_json", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("handoffs", "error", "TEXT");
    this.ensureColumn("handoffs", "updated_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("handoffs", "completed_at", "TEXT");

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_quota_snapshots_account ON quota_snapshots(account_id, observed_at);
      CREATE INDEX IF NOT EXISTS idx_quota_snapshots_observed ON quota_snapshots(observed_at);
      CREATE INDEX IF NOT EXISTS idx_account_leases_account_released ON account_leases(account_id, released_at);
      CREATE INDEX IF NOT EXISTS idx_account_leases_run ON account_leases(run_id);
      CREATE INDEX IF NOT EXISTS idx_worktree_leases_key ON worktree_leases(project_id, worktree_id, released_at);
      CREATE INDEX IF NOT EXISTS idx_worktree_leases_run ON worktree_leases(run_id);
      CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_runs_task_updated ON runs(task_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
      CREATE INDEX IF NOT EXISTS idx_runs_request ON runs(request_id);
      CREATE INDEX IF NOT EXISTS idx_run_events_task_seq ON run_events(task_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_run_events_conv_seq ON run_events(conversation_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id);
      CREATE INDEX IF NOT EXISTS idx_run_events_occurred ON run_events(occurred_at);
      CREATE INDEX IF NOT EXISTS idx_handoffs_task ON handoffs(task_id, created_at);
    `);
  }

  private withImmediateTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  private rowToAccount(row: Record<string, unknown>): AgentAccount {
    return {
      id: String(row.id),
      provider: String(row.provider),
      displayName: String(row.display_name),
      credentialRef: String(row.credential_ref),
      hostId: String(row.host_id ?? "local"),
      enabled: Number(row.enabled) === 1,
      health: String(row.health) as AccountHealth,
      maxConcurrentRuns: Number(row.max_concurrent_runs),
      models: row.models_json ? (JSON.parse(String(row.models_json)) as string[]) : undefined,
      priority: Number(row.priority ?? 0),
      lastHealthCheckAt: row.last_health_check_at ? String(row.last_health_check_at) : null,
      createdAt: row.created_at ? String(row.created_at) : undefined,
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    };
  }

  saveAccount(account: AgentAccount): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO accounts (
          id, provider, display_name, credential_ref, host_id, enabled, health,
          max_concurrent_runs, models_json, priority, last_health_check_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          provider = excluded.provider,
          display_name = excluded.display_name,
          credential_ref = excluded.credential_ref,
          host_id = excluded.host_id,
          enabled = excluded.enabled,
          health = excluded.health,
          max_concurrent_runs = excluded.max_concurrent_runs,
          models_json = excluded.models_json,
          priority = excluded.priority,
          last_health_check_at = excluded.last_health_check_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        account.id,
        account.provider,
        account.displayName,
        account.credentialRef,
        account.hostId,
        account.enabled ? 1 : 0,
        account.health,
        account.maxConcurrentRuns,
        account.models ? JSON.stringify(account.models) : null,
        account.priority ?? 0,
        account.lastHealthCheckAt ?? null,
        account.createdAt ?? now,
        account.updatedAt ?? now,
      );
  }

  getAccount(accountId: string): AgentAccount | null {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(accountId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToAccount(row) : null;
  }

  listAccounts(): AgentAccount[] {
    const rows = this.db
      .prepare("SELECT * FROM accounts ORDER BY priority DESC, created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToAccount(r));
  }

  deleteAccount(accountId: string): boolean {
    const res = this.db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId);
    if (Number(res.changes) > 0) {
      this.db.prepare("DELETE FROM quota_snapshots WHERE account_id = ?").run(accountId);
      return true;
    }
    return false;
  }

  saveQuotaSnapshot(snapshot: QuotaSnapshot): QuotaSnapshot {
    const snapId = snapshot.id ?? id("qsnap");
    const stored: QuotaSnapshot = { ...snapshot, id: snapId };
    this.db
      .prepare(
        `INSERT OR REPLACE INTO quota_snapshots (
          id, account_id, provider, model, window, remaining, reset_at, observed_at, confidence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snapId,
        stored.accountId,
        stored.provider,
        stored.model,
        stored.window,
        stored.remaining,
        stored.resetAt,
        stored.observedAt,
        stored.confidence,
      );
    return stored;
  }

  listQuotaSnapshots(accountId?: string): QuotaSnapshot[] {
    const rows = (
      accountId
        ? this.db
            .prepare("SELECT * FROM quota_snapshots WHERE account_id = ? ORDER BY observed_at ASC")
            .all(accountId)
        : this.db.prepare("SELECT * FROM quota_snapshots ORDER BY observed_at ASC").all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      provider: String(r.provider),
      model: r.model ? String(r.model) : null,
      window: String(r.window) as QuotaWindow,
      remaining: r.remaining === null || r.remaining === undefined ? null : Number(r.remaining),
      resetAt: r.reset_at ? String(r.reset_at) : null,
      observedAt: String(r.observed_at),
      confidence: String(r.confidence) as QuotaConfidence,
    }));
  }

  cleanupExpiredAccountLeases(nowIso: string): number {
    const res = this.db
      .prepare(
        "UPDATE account_leases SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
      )
      .run(nowIso, nowIso);
    return Number(res.changes);
  }

  private rowToAccountLease(row: Record<string, unknown>): AccountLease {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      runId: String(row.run_id),
      reservedAt: String(row.reserved_at),
      expiresAt: String(row.expires_at),
      releasedAt: row.released_at ? String(row.released_at) : null,
      estimatedCost:
        row.estimated_cost === null || row.estimated_cost === undefined
          ? null
          : Number(row.estimated_cost),
    };
  }

  reserveAccountLeaseAtomic(input: {
    id: string;
    accountId: string;
    runId: string;
    reservedAt: string;
    expiresAt: string;
    estimatedCost: number | null;
    nowIso: string;
  }): AtomicLeaseReservationResult {
    return this.withImmediateTx(() => {
      this.cleanupExpiredAccountLeases(input.nowIso);

      const accountRow = this.db
        .prepare("SELECT * FROM accounts WHERE id = ?")
        .get(input.accountId) as Record<string, unknown> | undefined;
      if (!accountRow) {
        return { ok: false, reason: "account_not_found" };
      }
      const account = this.rowToAccount(accountRow);
      if (!account.enabled || account.health === "disabled") {
        return { ok: false, reason: "account_disabled" };
      }
      if (account.health === "expired") {
        return { ok: false, reason: "account_unhealthy" };
      }

      const existingRow = this.db
        .prepare(
          `SELECT * FROM account_leases
           WHERE account_id = ? AND run_id = ? AND released_at IS NULL AND expires_at > ?`,
        )
        .get(input.accountId, input.runId, input.nowIso) as Record<string, unknown> | undefined;

      if (existingRow) {
        this.db
          .prepare("UPDATE account_leases SET expires_at = ? WHERE id = ?")
          .run(input.expiresAt, String(existingRow.id));
        const updated = this.rowToAccountLease({ ...existingRow, expires_at: input.expiresAt });
        return { ok: true, lease: updated };
      }

      const countRow = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM account_leases
           WHERE account_id = ? AND released_at IS NULL AND expires_at > ?`,
        )
        .get(input.accountId, input.nowIso) as { cnt: number };
      const activeCount = Number(countRow.cnt);

      if (activeCount >= account.maxConcurrentRuns) {
        return {
          ok: false,
          reason: "concurrency_limit",
          activeCount,
          maxConcurrentRuns: account.maxConcurrentRuns,
        };
      }

      this.db
        .prepare(
          `INSERT INTO account_leases (id, account_id, run_id, reserved_at, expires_at, released_at, estimated_cost)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          input.id,
          input.accountId,
          input.runId,
          input.reservedAt,
          input.expiresAt,
          input.estimatedCost,
        );

      return {
        ok: true,
        lease: {
          id: input.id,
          accountId: input.accountId,
          runId: input.runId,
          reservedAt: input.reservedAt,
          expiresAt: input.expiresAt,
          releasedAt: null,
          estimatedCost: input.estimatedCost,
        },
      };
    });
  }

  getAccountLease(leaseId: string): AccountLease | null {
    const row = this.db.prepare("SELECT * FROM account_leases WHERE id = ?").get(leaseId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToAccountLease(row) : null;
  }

  listAccountLeases(
    filter: {
      accountId?: string | undefined;
      runId?: string | undefined;
      activeOnly?: boolean | undefined;
      nowIso?: string | undefined;
    } = {},
  ): AccountLease[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.accountId) {
      clauses.push("account_id = ?");
      params.push(filter.accountId);
    }
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(filter.runId);
    }
    if (filter.activeOnly) {
      clauses.push("released_at IS NULL AND expires_at > ?");
      params.push(filter.nowIso ?? new Date().toISOString());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM account_leases ${where} ORDER BY reserved_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToAccountLease(r));
  }

  updateAccountLease(lease: AccountLease): void {
    this.db
      .prepare(
        `UPDATE account_leases
         SET expires_at = ?, released_at = ?, estimated_cost = ?
         WHERE id = ?`,
      )
      .run(lease.expiresAt, lease.releasedAt, lease.estimatedCost, lease.id);
  }

  private rowToWorktreeLease(row: Record<string, unknown>): WorktreeLease {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      worktreeId: String(row.worktree_id),
      worktreePath: row.worktree_path ? String(row.worktree_path) : null,
      runId: String(row.run_id),
      taskId: String(row.task_id),
      mode: (String(row.mode) === "read" ? "read" : "write") as "write" | "read",
      writeBlocked: Number(row.write_blocked) === 1,
      acquiredAt: String(row.acquired_at),
      expiresAt: String(row.expires_at),
      releasedAt: row.released_at ? String(row.released_at) : null,
    };
  }

  cleanupExpiredWorktreeLeases(nowIso: string): number {
    const res = this.db
      .prepare(
        "UPDATE worktree_leases SET released_at = ? WHERE released_at IS NULL AND expires_at <= ?",
      )
      .run(nowIso, nowIso);
    return Number(res.changes);
  }

  acquireWorktreeLeaseAtomic(input: {
    id: string;
    projectId: string;
    worktreeId: string;
    worktreePath: string | null;
    runId: string;
    taskId: string;
    mode: "write" | "read";
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): AtomicWorktreeAcquireResult {
    return this.withImmediateTx(() => {
      this.cleanupExpiredWorktreeLeases(input.nowIso);

      const activeRows = this.db
        .prepare(
          `SELECT * FROM worktree_leases
           WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?`,
        )
        .all(input.projectId, input.worktreeId, input.nowIso) as Array<Record<string, unknown>>;

      for (const row of activeRows) {
        const existing = this.rowToWorktreeLease(row);
        if (existing.runId === input.runId) {
          this.db
            .prepare(
              "UPDATE worktree_leases SET expires_at = ?, worktree_path = COALESCE(?, worktree_path) WHERE id = ?",
            )
            .run(input.expiresAt, input.worktreePath, existing.id);
          return {
            ok: true,
            lease: {
              ...existing,
              expiresAt: input.expiresAt,
              worktreePath: input.worktreePath ?? existing.worktreePath,
            },
          };
        }
        if (input.mode === "write" || existing.mode === "write") {
          return { ok: false, conflict: existing };
        }
      }

      this.db
        .prepare(
          `INSERT INTO worktree_leases (
            id, project_id, worktree_id, worktree_path, run_id, task_id,
            mode, write_blocked, acquired_at, expires_at, released_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
        )
        .run(
          input.id,
          input.projectId,
          input.worktreeId,
          input.worktreePath,
          input.runId,
          input.taskId,
          input.mode,
          input.acquiredAt,
          input.expiresAt,
        );

      return {
        ok: true,
        lease: {
          id: input.id,
          projectId: input.projectId,
          worktreeId: input.worktreeId,
          worktreePath: input.worktreePath,
          runId: input.runId,
          taskId: input.taskId,
          mode: input.mode,
          writeBlocked: false,
          acquiredAt: input.acquiredAt,
          expiresAt: input.expiresAt,
          releasedAt: null,
        },
      };
    });
  }

  transferWorktreeLeaseAtomic(input: {
    projectId: string;
    worktreeId: string;
    fromRunId: string;
    toRunId: string;
    toTaskId: string;
    newLeaseId: string;
    acquiredAt: string;
    expiresAt: string;
    nowIso: string;
  }): {
    ok: boolean;
    previousLease?: WorktreeLease | undefined;
    newLease?: WorktreeLease | undefined;
    reason?: string | undefined;
  } {
    return this.withImmediateTx(() => {
      this.cleanupExpiredWorktreeLeases(input.nowIso);

      const activeRows = this.db
        .prepare(
          `SELECT * FROM worktree_leases
           WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?`,
        )
        .all(input.projectId, input.worktreeId, input.nowIso) as Array<Record<string, unknown>>;

      let previous: WorktreeLease | undefined;
      for (const row of activeRows) {
        const lease = this.rowToWorktreeLease(row);
        if (lease.runId === input.fromRunId) {
          previous = lease;
        } else if (lease.mode === "write") {
          return {
            ok: false,
            reason: `Worktree (${input.projectId}, ${input.worktreeId}) is held by another run ${lease.runId}`,
          };
        }
      }

      if (!previous) {
        return {
          ok: false,
          reason: `No active worktree lease held by source run ${input.fromRunId} on (${input.projectId}, ${input.worktreeId})`,
        };
      }

      this.db
        .prepare("UPDATE worktree_leases SET released_at = ? WHERE id = ?")
        .run(input.nowIso, previous.id);

      this.db
        .prepare(
          `INSERT INTO worktree_leases (
            id, project_id, worktree_id, worktree_path, run_id, task_id,
            mode, write_blocked, acquired_at, expires_at, released_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'write', 0, ?, ?, NULL)`,
        )
        .run(
          input.newLeaseId,
          input.projectId,
          input.worktreeId,
          previous.worktreePath,
          input.toRunId,
          input.toTaskId,
          input.acquiredAt,
          input.expiresAt,
        );

      return {
        ok: true,
        previousLease: { ...previous, releasedAt: input.nowIso },
        newLease: {
          id: input.newLeaseId,
          projectId: input.projectId,
          worktreeId: input.worktreeId,
          worktreePath: previous.worktreePath,
          runId: input.toRunId,
          taskId: input.toTaskId,
          mode: "write",
          writeBlocked: false,
          acquiredAt: input.acquiredAt,
          expiresAt: input.expiresAt,
          releasedAt: null,
        },
      };
    });
  }

  getWorktreeLease(leaseId: string): WorktreeLease | null {
    const row = this.db.prepare("SELECT * FROM worktree_leases WHERE id = ?").get(leaseId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToWorktreeLease(row) : null;
  }

  getActiveWorktreeLease(
    projectId: string,
    worktreeId: string,
    nowIso: string,
  ): WorktreeLease | null {
    this.cleanupExpiredWorktreeLeases(nowIso);
    const row = this.db
      .prepare(
        `SELECT * FROM worktree_leases
         WHERE project_id = ? AND worktree_id = ? AND released_at IS NULL AND expires_at > ?
         ORDER BY acquired_at DESC LIMIT 1`,
      )
      .get(projectId, worktreeId, nowIso) as Record<string, unknown> | undefined;
    return row ? this.rowToWorktreeLease(row) : null;
  }

  listWorktreeLeases(
    filter: {
      projectId?: string | undefined;
      runId?: string | undefined;
      activeOnly?: boolean | undefined;
      nowIso?: string | undefined;
    } = {},
  ): WorktreeLease[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(filter.runId);
    }
    if (filter.activeOnly) {
      clauses.push("released_at IS NULL AND expires_at > ?");
      params.push(filter.nowIso ?? new Date().toISOString());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM worktree_leases ${where} ORDER BY acquired_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToWorktreeLease(r));
  }

  updateWorktreeLease(lease: WorktreeLease): void {
    this.db
      .prepare(
        `UPDATE worktree_leases
         SET worktree_path = ?, write_blocked = ?, expires_at = ?, released_at = ?
         WHERE id = ?`,
      )
      .run(
        lease.worktreePath,
        lease.writeBlocked ? 1 : 0,
        lease.expiresAt,
        lease.releasedAt,
        lease.id,
      );
  }

  private rowToRun(row: Record<string, unknown>): Run {
    return {
      id: String(row.id),
      taskId: String(row.task_id),
      conversationId: row.conversation_id ? String(row.conversation_id) : null,
      provider: String(row.provider),
      accountId: String(row.account_id),
      model: String(row.model),
      nativeSessionId: row.native_session_id ? String(row.native_session_id) : null,
      worktreeId: row.worktree_id ? String(row.worktree_id) : null,
      status: String(row.status) as RunStatus,
      continuesRunId: row.continues_run_id ? String(row.continues_run_id) : null,
      startedAt: row.started_at ? String(row.started_at) : null,
      completedAt: row.completed_at ? String(row.completed_at) : null,
      projectId: row.project_id ? String(row.project_id) : null,
      requestId: row.request_id ? String(row.request_id) : null,
      error: row.error ? String(row.error) : null,
      errorCode: row.error_code ? (String(row.error_code) as RunErrorCode) : null,
      estimatedCost:
        row.estimated_cost === null || row.estimated_cost === undefined
          ? null
          : Number(row.estimated_cost),
      toolCallCount: Number(row.tool_call_count ?? 0),
      changedFilesCount: Number(row.changed_files_count ?? 0),
      executorSpec: row.executor_spec_json
        ? (JSON.parse(String(row.executor_spec_json)) as DynamicExecutorSpec)
        : null,
      metrics: row.metrics ? (JSON.parse(String(row.metrics)) as Record<string, unknown>) : {},
      createdAt: row.created_at ? String(row.created_at) : undefined,
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
    };
  }

  saveRun(run: Run): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO runs (
          id, task_id, conversation_id, provider, account_id, model, native_session_id,
          worktree_id, status, continues_run_id, started_at, completed_at, project_id,
          request_id, error, error_code, estimated_cost, tool_call_count, changed_files_count,
          executor_spec_json, metrics, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          native_session_id = excluded.native_session_id,
          worktree_id = excluded.worktree_id,
          status = excluded.status,
          continues_run_id = excluded.continues_run_id,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          project_id = excluded.project_id,
          request_id = excluded.request_id,
          error = excluded.error,
          error_code = excluded.error_code,
          estimated_cost = excluded.estimated_cost,
          tool_call_count = excluded.tool_call_count,
          changed_files_count = excluded.changed_files_count,
          executor_spec_json = excluded.executor_spec_json,
          metrics = excluded.metrics,
          updated_at = excluded.updated_at`,
      )
      .run(
        run.id,
        run.taskId,
        run.conversationId,
        run.provider,
        run.accountId,
        run.model,
        run.nativeSessionId,
        run.worktreeId,
        run.status,
        run.continuesRunId,
        run.startedAt,
        run.completedAt,
        run.projectId ?? null,
        run.requestId ?? null,
        run.error ?? null,
        run.errorCode ?? null,
        run.estimatedCost ?? null,
        run.toolCallCount ?? 0,
        run.changedFilesCount ?? 0,
        run.executorSpec ? JSON.stringify(run.executorSpec) : null,
        JSON.stringify(run.metrics ?? {}),
        run.createdAt ?? now,
        run.updatedAt ?? now,
      );
  }

  getRun(runId: string): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToRun(row) : null;
  }

  getRunByRequestId(requestId: string): Run | null {
    const row = this.db
      .prepare(
        `SELECT * FROM runs
         WHERE request_id = ?
         ORDER BY CASE WHEN status = 'failed' THEN 1 ELSE 0 END ASC, created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(requestId) as Record<string, unknown> | undefined;
    return row ? this.rowToRun(row) : null;
  }

  listRuns(
    filter: {
      taskId?: string | undefined;
      conversationId?: string | undefined;
      status?: RunStatus | undefined;
      accountId?: string | undefined;
    } = {},
  ): Run[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.taskId) {
      clauses.push("task_id = ?");
      params.push(filter.taskId);
    }
    if (filter.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(filter.conversationId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.accountId) {
      clauses.push("account_id = ?");
      params.push(filter.accountId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM runs ${where} ORDER BY created_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToRun(r));
  }

  listRunsForTasks(
    taskIds: ReadonlyArray<string>,
  ): Array<Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">> {
    const uniqueIds = Array.from(new Set(taskIds.filter((tid) => tid.trim().length > 0)));
    if (uniqueIds.length === 0) return [];
    const results: Array<
      Pick<Run, "id" | "taskId" | "status" | "startedAt" | "updatedAt" | "completedAt">
    > = [];
    const chunkSize = 200;
    for (let start = 0; start < uniqueIds.length; start += chunkSize) {
      const chunk = uniqueIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT id, task_id, status, started_at, updated_at, completed_at
           FROM runs
           WHERE task_id IN (${placeholders})`,
        )
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const r of rows) {
        results.push({
          id: String(r.id),
          taskId: String(r.task_id),
          status: String(r.status) as RunStatus,
          startedAt: r.started_at ? String(r.started_at) : null,
          updatedAt: r.updated_at ? String(r.updated_at) : String(r.created_at ?? ""),
          completedAt: r.completed_at ? String(r.completed_at) : null,
        });
      }
    }
    return results;
  }

  nextEventSequence(taskId: string, conversationId: string | null): number {
    const taskMaxRow = this.db
      .prepare("SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM run_events WHERE task_id = ?")
      .get(taskId) as { max_seq: number };
    let maxSeq = Number(taskMaxRow.max_seq ?? 0);

    if (conversationId) {
      const convMaxRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM run_events WHERE conversation_id = ?",
        )
        .get(conversationId) as { max_seq: number };
      maxSeq = Math.max(maxSeq, Number(convMaxRow.max_seq ?? 0));
    }

    return maxSeq + 1;
  }

  saveRunEvent(event: RunEvent): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO run_events (
          id, run_id, task_id, conversation_id, handoff_id, sequence,
          type, provider, account_id, message, payload_json, occurred_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.runId,
        event.taskId,
        event.conversationId,
        event.handoffId ?? null,
        event.sequence,
        event.type,
        event.provider,
        event.accountId,
        event.message ?? null,
        JSON.stringify(event.payload ?? {}),
        event.occurredAt,
      );
  }

  listRunEvents(
    filter: {
      runId?: string | undefined;
      taskId?: string | undefined;
      conversationId?: string | undefined;
    } = {},
  ): RunEvent[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(filter.runId);
    }
    if (filter.taskId) {
      clauses.push("task_id = ?");
      params.push(filter.taskId);
    }
    if (filter.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(filter.conversationId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM run_events ${where} ORDER BY sequence ASC, occurred_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      taskId: String(r.task_id),
      conversationId: r.conversation_id ? String(r.conversation_id) : null,
      handoffId: r.handoff_id ? String(r.handoff_id) : null,
      sequence: Number(r.sequence),
      type: String(r.type) as RunEventType,
      provider: String(r.provider),
      accountId: String(r.account_id),
      message: r.message ? String(r.message) : undefined,
      payload: r.payload_json
        ? (JSON.parse(String(r.payload_json)) as Record<string, unknown>)
        : {},
      occurredAt: String(r.occurred_at),
    }));
  }

  private rowToHandoff(row: Record<string, unknown>): HandoffRecord {
    const rawCtx =
      row.context_json && String(row.context_json) !== "{}"
        ? String(row.context_json)
        : String(row.context ?? "{}");
    return {
      id: String(row.id),
      handoffRequestId: String(row.handoff_request_id ?? row.id),
      taskId: String(row.task_id),
      conversationId: String(row.conversation_id ?? ""),
      sourceRunId: String(row.source_run_id),
      targetRunId: row.target_run_id ? String(row.target_run_id) : null,
      sourceProvider: String(row.source_provider ?? ""),
      targetProvider: String(row.target_provider ?? ""),
      sourceAccountId: String(row.source_account_id ?? ""),
      targetAccountId: row.target_account_id ? String(row.target_account_id) : null,
      targetModel: row.target_model ? String(row.target_model) : null,
      mode: String(row.mode ?? "cross_provider_bundle") as HandoffMode,
      trigger: String(row.trigger ?? "manual") as HandoffTrigger,
      status: String(row.status) as HandoffStatus,
      reason: row.reason ? String(row.reason) : null,
      contextArtifactId: row.context_artifact_id ? String(row.context_artifact_id) : null,
      context: JSON.parse(rawCtx) as HandoffContext,
      error: row.error ? String(row.error) : null,
      createdAt: String(row.created_at),
      updatedAt: row.updated_at ? String(row.updated_at) : undefined,
      completedAt: row.completed_at ? String(row.completed_at) : null,
    };
  }

  saveHandoff(record: HandoffRecord): void {
    const ctxSerialized = JSON.stringify(record.context);
    const updatedAt = record.updatedAt ?? record.completedAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO handoffs (
          id, handoff_request_id, task_id, conversation_id, source_run_id, target_run_id,
          source_provider, target_provider, source_account_id, target_account_id, target_model,
          mode, trigger, status, reason, context_artifact_id, context, context_json, error, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          target_run_id = excluded.target_run_id,
          target_account_id = excluded.target_account_id,
          target_model = excluded.target_model,
          mode = excluded.mode,
          status = excluded.status,
          reason = excluded.reason,
          context_artifact_id = excluded.context_artifact_id,
          context = excluded.context,
          context_json = excluded.context_json,
          error = excluded.error,
          updated_at = excluded.updated_at,
          completed_at = excluded.completed_at`,
      )
      .run(
        record.id,
        record.handoffRequestId,
        record.taskId,
        record.conversationId,
        record.sourceRunId,
        record.targetRunId,
        record.sourceProvider,
        record.targetProvider,
        record.sourceAccountId,
        record.targetAccountId,
        record.targetModel,
        record.mode,
        record.trigger,
        record.status,
        record.reason ?? record.trigger,
        record.contextArtifactId ?? null,
        ctxSerialized,
        ctxSerialized,
        record.error,
        record.createdAt,
        updatedAt,
        record.completedAt,
      );
  }

  getHandoff(handoffId: string): HandoffRecord | null {
    const row = this.db.prepare("SELECT * FROM handoffs WHERE id = ?").get(handoffId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToHandoff(row) : null;
  }

  getHandoffByRequestId(handoffRequestId: string): HandoffRecord | null {
    const row = this.db
      .prepare("SELECT * FROM handoffs WHERE handoff_request_id = ?")
      .get(handoffRequestId) as Record<string, unknown> | undefined;
    return row ? this.rowToHandoff(row) : null;
  }

  listHandoffs(
    filter: {
      taskId?: string | undefined;
      conversationId?: string | undefined;
      sourceRunId?: string | undefined;
    } = {},
  ): HandoffRecord[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.taskId) {
      clauses.push("task_id = ?");
      params.push(filter.taskId);
    }
    if (filter.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(filter.conversationId);
    }
    if (filter.sourceRunId) {
      clauses.push("source_run_id = ?");
      params.push(filter.sourceRunId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM handoffs ${where} ORDER BY created_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToHandoff(r));
  }

  private rowToBudget(row: Record<string, unknown>): BudgetPolicy {
    return {
      id: String(row.id),
      scope: String(row.scope) as BudgetScope,
      scopeId: String(row.scope_id),
      limitUsd: Number(row.limit_usd),
      spentUsd: Number(row.spent_usd),
      period: String(row.period) as BudgetPeriod,
      hardLimit: Number(row.hard_limit) === 1,
      requireApprovalAboveUsd:
        row.require_approval_above_usd === null || row.require_approval_above_usd === undefined
          ? null
          : Number(row.require_approval_above_usd),
      updatedAt: String(row.updated_at),
    };
  }

  saveBudget(policy: BudgetPolicy): void {
    this.db
      .prepare(
        `INSERT INTO budgets (
          id, scope, scope_id, limit_usd, spent_usd, period, hard_limit, require_approval_above_usd, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, scope_id) DO UPDATE SET
          limit_usd = excluded.limit_usd,
          spent_usd = excluded.spent_usd,
          period = excluded.period,
          hard_limit = excluded.hard_limit,
          require_approval_above_usd = excluded.require_approval_above_usd,
          updated_at = excluded.updated_at`,
      )
      .run(
        policy.id,
        policy.scope,
        policy.scopeId,
        policy.limitUsd,
        policy.spentUsd,
        policy.period,
        policy.hardLimit ? 1 : 0,
        policy.requireApprovalAboveUsd ?? null,
        policy.updatedAt,
      );
  }

  getBudget(scope: BudgetScope, scopeId: string): BudgetPolicy | null {
    const row = this.db
      .prepare("SELECT * FROM budgets WHERE scope = ? AND scope_id = ?")
      .get(scope, scopeId) as Record<string, unknown> | undefined;
    return row ? this.rowToBudget(row) : null;
  }

  listBudgets(
    filter: { scope?: BudgetScope | undefined; scopeId?: string | undefined } = {},
  ): BudgetPolicy[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.scope) {
      clauses.push("scope = ?");
      params.push(filter.scope);
    }
    if (filter.scopeId) {
      clauses.push("scope_id = ?");
      params.push(filter.scopeId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM budgets ${where}`).all(...params) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.rowToBudget(r));
  }

  saveUsageEntry(entry: UsageLedgerEntry): void {
    this.db
      .prepare(
        `INSERT INTO execution_usage_ledger (
          id, account_id, provider, model, run_id, input_tokens, output_tokens, estimated_cost_usd, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.accountId,
        entry.provider,
        entry.model,
        entry.runId,
        entry.inputTokens,
        entry.outputTokens,
        entry.estimatedCostUsd,
        entry.recordedAt,
      );
  }

  listUsageEntries(accountId?: string): UsageLedgerEntry[] {
    const rows = (
      accountId
        ? this.db
            .prepare(
              "SELECT * FROM execution_usage_ledger WHERE account_id = ? ORDER BY recorded_at ASC",
            )
            .all(accountId)
        : this.db.prepare("SELECT * FROM execution_usage_ledger ORDER BY recorded_at ASC").all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      accountId: String(r.account_id),
      provider: String(r.provider),
      model: r.model ? String(r.model) : null,
      runId: r.run_id ? String(r.run_id) : null,
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      estimatedCostUsd: Number(r.estimated_cost_usd),
      recordedAt: String(r.recorded_at),
    }));
  }

  saveArtifact(artifact: ExecutionArtifact): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO execution_artifacts (
          id, task_id, run_id, kind, summary, content, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        artifact.id,
        artifact.taskId,
        artifact.runId,
        artifact.kind,
        artifact.summary,
        artifact.content,
        artifact.createdAt,
      );
  }

  getArtifact(artifactId: string): ExecutionArtifact | null {
    const row = this.db
      .prepare("SELECT * FROM execution_artifacts WHERE id = ?")
      .get(artifactId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      taskId: String(row.task_id),
      runId: String(row.run_id),
      kind: String(row.kind) as ExecutionArtifactKind,
      summary: String(row.summary),
      content: String(row.content),
      createdAt: String(row.created_at),
    };
  }

  listArtifacts(
    filter: { taskId?: string | undefined; runId?: string | undefined } = {},
  ): ExecutionArtifact[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.taskId) {
      clauses.push("task_id = ?");
      params.push(filter.taskId);
    }
    if (filter.runId) {
      clauses.push("run_id = ?");
      params.push(filter.runId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM execution_artifacts ${where} ORDER BY created_at ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      taskId: String(r.task_id),
      runId: String(r.run_id),
      kind: String(r.kind) as ExecutionArtifactKind,
      summary: String(r.summary),
      content: String(r.content),
      createdAt: String(r.created_at),
    }));
  }
}

export type ThreadChoiceSelectionMode = "single" | "multiple";

export interface ThreadChoiceOption {
  id: string;
  label: string;
  description?: string | undefined;
}

export interface ThreadChoiceCard {
  question: string;
  selectionMode: ThreadChoiceSelectionMode;
  options: ThreadChoiceOption[];
  allowCustomInput?: boolean | undefined;
  customInputPlaceholder?: string | undefined;
  submitLabel?: string | undefined;
}

export type ThreadProjectExecutionMode = "single_session" | "per_project";

export interface ThreadProjectActionProposal {
  title: string;
  reason?: string | undefined;
  taskPrompt: string;
  selectionMode: ThreadChoiceSelectionMode;
  executionMode?: ThreadProjectExecutionMode | undefined;
  suggestedProjectIds: string[];
  executorSpec?: DynamicExecutorSpec | undefined;
  status?: "pending" | "confirmed" | "cancelled" | undefined;
  confirmedProjectIds?: string[] | undefined;
  createdTaskId?: string | undefined;
}

export interface ThreadMemoryCitation {
  topics?: string[] | undefined;
  recallReason?: string | undefined;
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
  choiceCard?: ThreadChoiceCard | null | undefined;
  formCard?: BotFormCard | null | undefined;
  systemReleaseCard?: BotSystemReleaseCard | null | undefined;
  proactiveCard?: ProactiveBriefingCard | null | undefined;
  projectAction?: ThreadProjectActionProposal | null | undefined;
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

export interface UpsertThreadTurnContextInput {
  threadId: string;
  messageId: string;
  botId?: string | null | undefined;
  projectId?: string | null | undefined;
  patch: ThreadTurnEnrichmentPayload;
}
