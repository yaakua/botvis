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

import type { BotFormCard, BotSystemReleaseCard, BotUiSurfaceConfig } from "./os-platform.ts";
import type { ProactiveBriefingCard, ProactiveSuggestion } from "./proactive.ts";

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

export type BotAppInstallChannel = "store_prod" | "dev_local";

export interface BotStoreAppRef extends Pick<
  LocalBotStoreLink,
  "role" | "listingId" | "slug" | "version"
> {
  readonly title?: string | undefined;
  readonly memberKey?: string | undefined;
  readonly detached?: boolean | undefined;
}

export interface BotProfile {
  readonly storeApp?: BotStoreAppRef | undefined;
  id: string;
  name: string;
  enabled: boolean;
  avatar?: string | null | undefined;
  description?: string | undefined;
  instructions?: string | undefined;
  /** B2: Independent local override rules kept separate from upstream pack instructions. */
  localOverride?: string | undefined;
  /** B1/B2: Installed Bot Pack linkage metadata. */
  packInstanceId?: string | null | undefined;
  packLogicalKey?: string | null | undefined;
  packUpstreamRemoved?: boolean | undefined;
  /** C1/C2: Protection mode for closed-source store packages ("store_protected" vs "local_share"). */
  protectionMode?: "local_share" | "store_protected" | undefined;
  /** Install channel distinguishing store production apps from local dev sideloads. */
  readonly appInstallChannel?: BotAppInstallChannel | undefined;
  readonly devSourceSlug?: string | undefined;
  readonly devBuildVersion?: string | undefined;
  publisherType?: "official" | "developer" | null | undefined;
  licenseType?: string | null | undefined;
  /** B5: Explicit connector/capability slots checked for this Bot (used for dynamic tool schema pruning). */
  enabledConnectorSlots?: string[] | undefined;
  /** Per-slot connector bindings (official, local MCP replacement, custom, or deferred lazy). */
  connectorBindings?: Record<string, BotConnectorSlotBinding> | undefined;
  /** Per-Bot capability model/resolution/duration overrides (takes precedence over global connector defaults). */
  capabilityModelOverrides?: BotCapabilityModelOverrides | undefined;
  /** B3: Safety guardrails (turn limits, subtask caps, schedule consecutive failure limit). */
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
  tapFirstInteractive?: boolean | undefined;
  uiSurface?: BotUiSurfaceConfig | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
}

export type BotTemplateKind = "bot" | "cluster";

export interface BotTemplateDemoChapter {
  timeLabel: string;
  title: string;
  description: string;
  capability?: BotvisCapabilityCode | undefined;
}

export interface BotTemplateDemoVideo {
  url?: string | null | undefined;
  posterUrl?: string | null | undefined;
  durationSec?: number | undefined;
  title?: string | undefined;
  summary?: string | undefined;
  chapters?: BotTemplateDemoChapter[] | undefined;
}

export interface BotTemplateClusterMember {
  templateId: string;
  name: string;
  roleLabel: string;
  avatar: string;
  responsibility: string;
  order: number;
  handoffTo?: string | undefined;
  linkedCapabilities?: BotvisCapabilityCode[] | undefined;
}

export type BotTemplateDependencyKind = "binary" | "python_package" | "npm_package";
export type BotTemplateDependencyInstallMethod = "uv" | "pip" | "npm" | "brew" | "manual";

export interface BotTemplateDependency {
  id: string;
  name: string;
  kind: BotTemplateDependencyKind;
  required: boolean;
  description: string;
  checkBinary?: string | undefined;
  checkArgs?: string[] | undefined;
  installMethod?: BotTemplateDependencyInstallMethod | undefined;
  installPackage?: string | undefined;
  installCommandPreview?: string | undefined;
  docsUrl?: string | undefined;
  isolatedRuntime?: boolean | undefined;
}

export interface BotTemplateDependencyCheckItem {
  dependencyId: string;
  name: string;
  kind: BotTemplateDependencyKind;
  required: boolean;
  description: string;
  status: "installed" | "missing" | "error";
  detectedVersion: string | null;
  detectedPath: string | null;
  installable: boolean;
  installMethod: BotTemplateDependencyInstallMethod;
  installCommandPreview: string | null;
  docsUrl: string | null;
  message: string | null;
  mirrorApplied?: string | null | undefined;
  isolatedRuntimePath?: string | null | undefined;
  checkedAt: string;
}

export interface BotTemplateDependencyCheckResult {
  templateId: string;
  allRequiredSatisfied: boolean;
  mirrorRegion?: "cn" | "global" | undefined;
  checkedAt: string;
  items: BotTemplateDependencyCheckItem[];
}

export interface BotTemplateDependencyInstallResult {
  templateId: string;
  dependencyId: string;
  ok: boolean;
  status: "installed" | "missing" | "error";
  detectedVersion: string | null;
  detectedPath: string | null;
  command: string | null;
  mirrorApplied?: string | null | undefined;
  isolatedRuntimePath?: string | null | undefined;
  logs: string;
  error: string | null;
  checkedAt: string;
}

export interface BotTemplateInstallResult {
  templateId: string;
  kind: BotTemplateKind;
  bots: BotProfile[];
  primaryBotId: string;
}

export interface BotStoreLocalizedCapabilityCopy {
  readonly label?: string | undefined;
  readonly description?: string | undefined;
}

export interface BotStoreLocalizedCopy {
  readonly name: string;
  readonly customRoleLabel?: string | undefined;
  readonly description: string;
  readonly overview?: string | undefined;
  readonly highlights?: ReadonlyArray<string> | undefined;
  readonly starterPrompts?: ReadonlyArray<string> | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly capabilityLabels?: Readonly<Record<string, BotStoreLocalizedCapabilityCopy>> | undefined;
}

export interface BotStoreI18n {
  readonly en?: BotStoreLocalizedCopy | undefined;
  readonly zh?: BotStoreLocalizedCopy | undefined;
  readonly [locale: string]: BotStoreLocalizedCopy | undefined;
}

export interface BotTemplateCapabilityDetail {
  readonly code: string;
  readonly slotKey: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
}

export interface BotTemplate {
  id: string;
  kind?: BotTemplateKind | undefined;
  name: string;
  customRoleLabel: string;
  avatar: string;
  description: string;
  overview?: string | undefined;
  highlights?: string[] | undefined;
  instructions: string;
  chatIntro?: string | undefined;
  starterPrompts?: BotStarterPrompt[] | undefined;
  uiSurface?: BotUiSurfaceConfig | null | undefined;
  category?: "general" | "engineering" | "ecommerce" | "media" | undefined;
  linkedCapabilities?: BotvisCapabilityCode[] | undefined;
  capabilityDetails?: BotTemplateCapabilityDetail[] | undefined;
  availableLocales?: ReadonlyArray<string> | undefined;
  searchKeywords?: string[] | undefined;
  demoVideo?: BotTemplateDemoVideo | undefined;
  clusterMembers?: BotTemplateClusterMember[] | undefined;
  dependencies?: BotTemplateDependency[] | undefined;
  projectScope: BotProjectScope;
  defaultProvider: string;
  defaultModel: string;
  permissionMode: PermissionMode;
  memoryPolicy: BotMemoryPolicy;
  toolWhitelist: string[];
  suggestedTags?: string[] | undefined;
  source?: "builtin" | "cloud" | undefined;
  storeListingId?: string | undefined;
  storeSlug?: string | undefined;
  version?: string | undefined;
  authorName?: string | undefined;
  isOwner?: boolean | undefined;
  installCount?: number | undefined;
  changelog?: string | undefined;
  updatedAt?: string | undefined;
  publisherType?: "official" | "developer" | undefined;
  protectionMode?: "local_share" | "store_protected" | undefined;
  licenseType?: string | undefined;
  listingStatus?: "published" | "pending_review" | "rejected" | "unlisted" | "archived" | undefined;
  reviewStatus?: "pending_review" | "approved" | "rejected" | undefined;
  reviewNote?: string | null | undefined;
  pendingVersion?: string | null | undefined;
}

export type CloudBotStoreReviewStatus = "pending_review" | "approved" | "rejected";

export interface CloudBotStoreListing {
  readonly id: string;
  readonly slug: string;
  readonly authorUserId: string;
  readonly authorName: string;
  readonly name: string;
  readonly customRoleLabel: string;
  readonly avatar: string;
  readonly category: string;
  readonly kind: "single" | "cluster";
  readonly description: string;
  readonly overview: string;
  readonly latestVersion: string;
  readonly status: "published" | "pending_review" | "rejected" | "unlisted" | "archived";
  readonly publisherType?: "official" | "developer" | undefined;
  readonly distributionMode?: string | undefined;
  readonly licenseType?: string | undefined;
  readonly protectionMode?: "local_share" | "store_protected" | undefined;
  readonly reviewStatus?: CloudBotStoreReviewStatus | undefined;
  readonly reviewNote?: string | null | undefined;
  readonly reviewedBy?: string | null | undefined;
  readonly reviewedAt?: string | null | undefined;
  readonly pendingVersion?: string | null | undefined;
  readonly latestVersionReviewStatus?: CloudBotStoreReviewStatus | undefined;
  readonly manifestVersion?: number | undefined;
  readonly manifest?: Record<string, unknown> | undefined;
  readonly os?: ReadonlyArray<string> | undefined;
  readonly recommendedModelTier?: string | undefined;
  readonly securityBadge?: string | undefined;
  readonly securityAudit?: Record<string, unknown> | undefined;
  readonly telemetryStats?: Record<string, unknown> | undefined;
  readonly templatePayload: Record<string, unknown>;
  readonly installCount: number;
  readonly isOwner: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CloudBotStoreVersion {
  readonly id: string;
  readonly listingId: string;
  readonly version: string;
  readonly changelog: string;
  readonly reviewStatus?: CloudBotStoreReviewStatus | undefined;
  readonly reviewNote?: string | null | undefined;
  readonly reviewedAt?: string | null | undefined;
  readonly templatePayload: Record<string, unknown>;
  readonly createdAt: string;
}

export interface LocalBotStoreLink {
  readonly botId: string;
  readonly role: "published" | "installed";
  readonly listingId: string;
  readonly slug: string;
  readonly version: string;
  readonly syncedAt: string;
}

export interface CloudBotStoreListResult {
  readonly items: CloudBotStoreListing[];
  readonly total: number;
  readonly localLinks: LocalBotStoreLink[];
  readonly remoteError: string | null;
}

export interface CloudBotStorePublishInput {
  readonly recommendedModelHint?: string | undefined;
  readonly botId: string;
  readonly slug?: string | undefined;
  readonly name?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly avatar?: string | undefined;
  readonly category?: string | undefined;
  readonly description?: string | undefined;
  readonly overview?: string | undefined;
  readonly version?: string | undefined;
  readonly changelog?: string | undefined;
  readonly highlights?: string[] | undefined;
  readonly linkedCapabilities?: BotvisCapabilityCode[] | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly i18n?: BotStoreI18n | undefined;
}

export interface CloudBotStoreUpdateInput {
  readonly recommendedModelHint?: string | undefined;
  readonly botId?: string | undefined;
  readonly name?: string | undefined;
  readonly customRoleLabel?: string | undefined;
  readonly avatar?: string | undefined;
  readonly category?: string | undefined;
  readonly description?: string | undefined;
  readonly overview?: string | undefined;
  readonly version?: string | undefined;
  readonly changelog?: string | undefined;
  readonly highlights?: string[] | undefined;
  readonly linkedCapabilities?: BotvisCapabilityCode[] | undefined;
  readonly demoVideo?: BotTemplateDemoVideo | undefined;
  readonly i18n?: BotStoreI18n | undefined;
}

export interface CloudBotStorePullResult {
  readonly listing: CloudBotStoreListing;
  readonly bot: BotProfile;
  readonly action: "installed" | "updated";
  readonly installedVersion: string;
}

// Older clients and MCP create raw fork IDs. Reuse those IDs so existing links keep their history.
export function isLegacyBotForkId(id: string): boolean {
  const raw = id.startsWith("mcp:") && id.endsWith(":fork") ? id.slice(4, -5) : id;
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(raw);
}

export function botConversationThreadId(id: string): string {
  return isLegacyBotForkId(id) ? id : `botvis:conv:${id}`;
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
  lastMessagePreview?: string | null | undefined;
  lastMessageRole?: "assistant" | "user" | "system" | null | undefined;
  lastMessageAt?: string | null | undefined;
  silent?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMaintenanceReport {
  trigger: "automatic" | "manual";
  ranAt: string;
  archivedCount: number;
  compactedCount: number;
  purgedMessageCount: number;
  purgedHostThreadCount: number;
  purgedOccurrenceCount: number;
  reclaimedBytes: number;
  databaseBytes: number;
  reclaimableBytes: number;
}

export interface ConversationMaintenanceStatus {
  totalConversations: number;
  activeConversations: number;
  archivedConversations: number;
  compactedConversations: number;
  databaseBytes: number;
  reclaimableBytes: number;
  lastReport: ConversationMaintenanceReport | null;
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
  executorSpec?: DynamicExecutorSpec | undefined;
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

export type InboxProposalKind = "finding" | "proposed_task";

export type InboxProposalResolution = "accepted" | "acknowledged" | "dismissed";

export type InboxProposalDecision = "accept" | "acknowledge" | "dismiss" | "reopen";

export interface InboxProposalPayload {
  readonly kind: InboxProposalKind;
  readonly evidence?: ReadonlyArray<string> | undefined;
  readonly recommendation?: string | null | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly targetBotId?: string | null | undefined;
  readonly executionPrompt?: string | null | undefined;
  readonly sourceLabel?: string | null | undefined;
  readonly dedupeKey?: string | null | undefined;
  readonly resolution?: InboxProposalResolution | null | undefined;
  readonly resolvedAt?: string | null | undefined;
  readonly resolvedNote?: string | null | undefined;
  readonly dispatchedTaskId?: string | null | undefined;
  readonly dispatchedConversationId?: string | null | undefined;
  readonly dispatchedThreadId?: string | null | undefined;
}

export interface ResolveInboxProposalInput {
  readonly decision: InboxProposalDecision;
  readonly note?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly botId?: string | null | undefined;
}

export interface ResolveInboxProposalResponse {
  readonly task: InboxTask;
  readonly decision: InboxProposalDecision;
  readonly dispatchedTaskId?: string | null | undefined;
  readonly dispatchedConversationId?: string | null | undefined;
  readonly dispatchedThreadId?: string | null | undefined;
}

export function readInboxProposal(
  task: Pick<Task, "metadata"> | null | undefined,
): InboxProposalPayload | null {
  const raw = task?.metadata?.inboxProposal;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const kind: InboxProposalKind = record.kind === "finding" ? "finding" : "proposed_task";
  const evidence = Array.isArray(record.evidence)
    ? record.evidence.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  const targetProjectIds = Array.isArray(record.targetProjectIds)
    ? record.targetProjectIds.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  const resolution: InboxProposalResolution | null =
    record.resolution === "accepted" ||
    record.resolution === "acknowledged" ||
    record.resolution === "dismissed"
      ? record.resolution
      : null;
  return {
    kind,
    ...(evidence && evidence.length > 0 ? { evidence } : {}),
    recommendation:
      typeof record.recommendation === "string" && record.recommendation.trim()
        ? record.recommendation.trim()
        : null,
    ...(targetProjectIds && targetProjectIds.length > 0 ? { targetProjectIds } : {}),
    targetBotId:
      typeof record.targetBotId === "string" && record.targetBotId.trim()
        ? record.targetBotId.trim()
        : null,
    executionPrompt:
      typeof record.executionPrompt === "string" && record.executionPrompt.trim()
        ? record.executionPrompt.trim()
        : null,
    sourceLabel:
      typeof record.sourceLabel === "string" && record.sourceLabel.trim()
        ? record.sourceLabel.trim()
        : null,
    dedupeKey:
      typeof record.dedupeKey === "string" && record.dedupeKey.trim()
        ? record.dedupeKey.trim()
        : null,
    resolution,
    resolvedAt: typeof record.resolvedAt === "string" ? record.resolvedAt : null,
    resolvedNote:
      typeof record.resolvedNote === "string" && record.resolvedNote.trim()
        ? record.resolvedNote.trim()
        : null,
    dispatchedTaskId:
      typeof record.dispatchedTaskId === "string" && record.dispatchedTaskId.trim()
        ? record.dispatchedTaskId.trim()
        : null,
    dispatchedConversationId:
      typeof record.dispatchedConversationId === "string" && record.dispatchedConversationId.trim()
        ? record.dispatchedConversationId.trim()
        : null,
    dispatchedThreadId:
      typeof record.dispatchedThreadId === "string" && record.dispatchedThreadId.trim()
        ? record.dispatchedThreadId.trim()
        : null,
  };
}

export function isPendingInboxProposal(
  task: Pick<Task, "status" | "needsAction" | "metadata" | "archivedAt"> | null | undefined,
): boolean {
  if (!task || task.archivedAt) return false;
  if (task.status !== "idea" || !task.needsAction) return false;
  const proposal = readInboxProposal(task);
  return proposal !== null && proposal.resolution === null;
}

export function isInboxDecisionTask(
  task: Pick<Task, "status" | "needsAction" | "metadata" | "archivedAt"> | null | undefined,
): boolean {
  if (!task || task.archivedAt) return false;
  if (isPendingInboxProposal(task)) return true;
  if (task.status === "needs_user" || task.status === "approval") return true;
  if ((task.status === "blocked" || task.status === "failed") && task.needsAction) return true;
  return false;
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
export type ScheduleNotifyPolicy = "always" | "on_report" | "on_failure";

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
  notifyPolicy?: ScheduleNotifyPolicy | undefined;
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
  if (memory.recallMode === "always") return "always";
  return "on_demand";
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
  expiresAt?: string | null;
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
  formCard?: BotFormCard | null | undefined;
  systemReleaseCard?: BotSystemReleaseCard | null | undefined;
  proactiveCard?: ProactiveBriefingCard | null | undefined;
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
  autoRecordedMemories?: BotMemoryEntry[] | undefined;
  quickCommandProposals: QuickCommandProposal[];
  proactiveSuggestions?: ProactiveSuggestion[] | undefined;
  turnEnrichments: ThreadTurnEnrichment[];
  legacyMessages: ConversationMessage[];
}

export interface ThreadBotvisCardContextResponse extends Omit<
  ThreadBotvisContextResponse,
  "legacyMessages"
> {
  legacyMessages: Pick<ConversationMessage, "id" | "runId" | "metadata">[];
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

export const BOTVIS_CAPABILITY_CODES = [
  "image.generate",
  "video.generate",
  "video.parse",
  "audio.vocal_separate",
  "audio.tts",
  "audio.voice_clone",
  "audio.asr",
  "audio.sfx",
  "model.standard",
  "ecommerce.white_background",
  "ecommerce.pose_change",
] as const;

export type BotvisCapabilityCode = (typeof BOTVIS_CAPABILITY_CODES)[number];

export interface BotCapabilityModelOverride {
  model?: string | null | undefined;
  resolution?: string | null | undefined;
  duration?: number | null | undefined;
}

export type BotCapabilityModelOverrides = Partial<
  Record<BotvisCapabilityCode, BotCapabilityModelOverride>
>;

export type BotvisCapabilityModelSource =
  | "request"
  | "bot_override"
  | "global_slot"
  | "gateway_default"
  | "byok";

const BOTVIS_CAPABILITY_CODE_SET = new Set<string>(BOTVIS_CAPABILITY_CODES);

export function isBotvisCapabilityCode(value: string): value is BotvisCapabilityCode {
  return BOTVIS_CAPABILITY_CODE_SET.has(value);
}

/** Sanitizes per-Bot capability model overrides, dropping empty or non-positive entries. */
export function sanitizeBotCapabilityModelOverrides(
  raw: unknown,
): BotCapabilityModelOverrides | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const cleaned: BotCapabilityModelOverrides = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!isBotvisCapabilityCode(key)) continue;
    if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) continue;
    const rec = rawValue as Record<string, unknown>;
    const model =
      typeof rec.model === "string" && rec.model.trim().length > 0 ? rec.model.trim() : undefined;
    const resolution =
      typeof rec.resolution === "string" && rec.resolution.trim().length > 0
        ? rec.resolution.trim()
        : undefined;
    const rawDuration = rec.duration;
    const parsedDuration =
      typeof rawDuration === "number"
        ? rawDuration
        : typeof rawDuration === "string" && rawDuration.trim().length > 0
          ? Number(rawDuration.trim())
          : Number.NaN;
    const duration =
      Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : undefined;
    if (model === undefined && resolution === undefined && duration === undefined) {
      continue;
    }
    const entry: BotCapabilityModelOverride = {};
    if (model !== undefined) entry.model = model;
    if (resolution !== undefined) entry.resolution = resolution;
    if (duration !== undefined) entry.duration = duration;
    cleaned[key] = entry;
    count += 1;
  }
  return count > 0 ? cleaned : undefined;
}

export type BotvisCapabilityChannelMode = "gateway" | "byok";

export type BotvisByokAuthType = "bearer" | "header" | "query" | "none";

export const BOTVIS_INTERNAL_VAULT_PREFIXES = [
  "botvis/gateway/",
  "botvis/byok/",
  "botvis/gettoken/",
  "botvis/feishu/",
  "botvis/packs/",
] as const;

/**
 * Reserved vault keys storing Botvis official credit tokens, BYOK API keys, or
 * provider credentials. Must never be exposed to LLM prompts or MCP secret tools.
 */
export function isReservedBotvisInternalSecretKey(key: string): boolean {
  const normalized = key
    .trim()
    .replace(/^secret:\/\//i, "")
    .toLowerCase();
  return BOTVIS_INTERNAL_VAULT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export type BotvisUserRole = "user" | "developer" | "admin";

export type BotvisDeveloperApplicationStatus = "none" | "pending" | "approved" | "rejected";

export interface BotvisDeveloperApplicationSummary {
  id?: string | undefined;
  status: BotvisDeveloperApplicationStatus;
  displayName?: string | null | undefined;
  reviewNote?: string | null | undefined;
  reviewedAt?: string | null | undefined;
  createdAt?: string | null | undefined;
}

export interface BotvisAccountUser {
  id: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  role?: BotvisUserRole | undefined;
  isAdmin?: boolean | undefined;
}

export interface BotvisCreditLot {
  id: string;
  sourceType: "free_trial" | "paid" | "bonus" | string;
  remainingCredits: number;
  expiresAt: string;
  grantedCredits?: number | null | undefined;
}

export interface BotvisWalletNextExpiring {
  credits: number;
  expiresAt: string;
}

export interface BotvisWalletSnapshot {
  balanceCredits: number;
  frozenCredits: number;
  lifetimeRecharged: number;
  lifetimeSpent: number;
  dailyLimitCredits: number;
  sessionDailyCreditLimit: number | null;
  spentTodayCredits: number;
  sessionSpentTodayCredits: number;
  updatedAt: string;
  nextExpiring?: BotvisWalletNextExpiring | null | undefined;
  lots?: BotvisCreditLot[] | undefined;
}

export interface BotvisBillingFreeTrial {
  credits: number;
  validityDays: number;
  valueCny: number;
}

export interface BotvisBillingPackage {
  productCode: string;
  label?: string | null | undefined;
  credits: number;
  baseCredits?: number | null | undefined;
  bonusPercent: number;
  priceCny: number;
  priceUsd: number;
  amountMinorCny?: number | null | undefined;
  amountMinorUsd?: number | null | undefined;
  validityDays: number;
  popular?: boolean | undefined;
  badge?: string | null | undefined;
}

export interface BotvisBillingCatalog {
  fixedCreditsPerCny: number;
  freeTrial: BotvisBillingFreeTrial;
  packages: BotvisBillingPackage[];
  fetchedAt: string;
  source: "remote" | "fallback";
  error?: string | null | undefined;
}

export interface BotvisBillingCheckoutInput {
  productCode: string;
  currency: "CNY" | "USD";
  locale: string;
}

export interface BotvisBillingCheckoutResult {
  orderId: string;
  checkoutUrl: string;
  creditsGranted: number;
  amountMinor: number;
  currency: "CNY" | "USD";
}

export interface BotvisBillingOrderStatus {
  orderId: string;
  status: "pending" | "paid" | "failed" | "expired" | "cancelled";
  creditsGranted: number;
  balanceCredits?: number | null | undefined;
  paidAt?: string | null | undefined;
  expiresAt?: string | null | undefined;
}

export type BotvisUsageCategory = "all" | "llm" | "image" | "video" | "other";

export type BotvisUsageItemCategory = "llm" | "image" | "video" | "other";

export interface BotvisAccountUsageQuery {
  readonly days?: number | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
  readonly category?: BotvisUsageCategory | undefined;
}

export interface BotvisAccountUsageItem {
  readonly id: number;
  readonly requestId: string;
  readonly category: BotvisUsageItemCategory;
  readonly model: string;
  readonly capabilityCode: string | null;
  readonly billingMode: string;
  readonly creditsCost: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly totalTokens: number;
  readonly imageCount: number;
  readonly imageSize: string | null;
  readonly videoCount: number;
  readonly videoResolution: string | null;
  readonly videoDurationSeconds: number | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
}

export interface BotvisAccountUsageDailyPoint {
  readonly date: string;
  readonly requests: number;
  readonly creditsSpent: number;
  readonly totalTokens: number;
}

export interface BotvisAccountUsageSummary {
  readonly days: number;
  readonly category: BotvisUsageCategory;
  readonly totalCreditsSpent: number;
  readonly totalRequests: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCacheTokens: number;
  readonly totalTokens: number;
  readonly daily: BotvisAccountUsageDailyPoint[];
}

export interface BotvisAccountUsagePagination {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly hasMore: boolean;
}

export interface BotvisAccountOrderRecord {
  readonly id: string;
  readonly productCode: string;
  readonly creditsGranted: number;
  readonly amountMinor?: number | null | undefined;
  readonly currency?: string | null | undefined;
  readonly status: string;
  readonly createdAt: string;
  readonly paidAt?: string | null | undefined;
}

export interface BotvisAccountUsageResponse {
  readonly userId: string;
  readonly since: string;
  readonly until: string;
  readonly summary: BotvisAccountUsageSummary;
  readonly items: BotvisAccountUsageItem[];
  readonly pagination: BotvisAccountUsagePagination;
  readonly orders: BotvisAccountOrderRecord[];
}

export type BotvisOnboardingStatus = "unseen" | "skipped" | "completed";

export interface BotvisOnboardingState {
  status: BotvisOnboardingStatus;
  skippedAt: string | null;
  completedAt: string | null;
  trialBonusClaimed: boolean;
  trialBonusCredits: number;
  trialBonusValidityDays: number;
  codexAutoSetupDone: boolean;
  claudeAutoSetupDone?: boolean | undefined;
}

export type BotvisOfficialCodexInstallPhase =
  | "idle"
  | "downloading"
  | "extracting"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface BotvisOfficialCodexStatus {
  codexCliInstalled: boolean;
  codexCliSource: "local" | "managed" | null;
  codexCliVersion: string | null;
  codexCliPath: string | null;
  installPhase: BotvisOfficialCodexInstallPhase;
  installDownloadedBytes: number;
  installTotalBytes: number | null;
  installMessage: string | null;
  installOperationId: string | null;
  cliMirrorBaseUrl: string | null;
  officialInstanceId: string;
  officialInstanceConfigured: boolean;
  officialInstanceIsDefault: boolean;
  officialGatewayUrl: string;
  localCodexProtected: boolean;
}

export interface BotvisOfficialCodexSetupResult {
  ok: boolean;
  action: "configured" | "installing" | "already_configured" | "auth_required";
  status: BotvisOfficialCodexStatus;
  persistedToServerSettings: boolean;
  message: string;
}

export type BotvisOfficialClaudeInstallPhase = BotvisOfficialCodexInstallPhase;

export interface BotvisOfficialClaudeStatus {
  claudeCliInstalled: boolean;
  claudeCliSource: "local" | "managed" | null;
  claudeCliVersion: string | null;
  claudeCliPath: string | null;
  installPhase: BotvisOfficialClaudeInstallPhase;
  installDownloadedBytes: number;
  installTotalBytes: number | null;
  installMessage: string | null;
  installOperationId: string | null;
  cliMirrorBaseUrl: string | null;
  officialInstanceId: string;
  officialInstanceConfigured: boolean;
  officialGatewayUrl: string;
  localClaudeProtected: boolean;
}

export interface BotvisOfficialClaudeSetupResult {
  ok: boolean;
  action: "configured" | "installing" | "already_configured" | "auth_required";
  status: BotvisOfficialClaudeStatus;
  persistedToServerSettings: boolean;
  message: string;
}

export interface BotvisAccountState {
  connected: boolean;
  authType: "desktop_oauth" | "personal_api_key" | null;
  webUrl: string;
  gatewayUrl: string;
  sessionId: string | null;
  expiresAt: string | null;
  user: BotvisAccountUser | null;
  role?: BotvisUserRole | undefined;
  developerApplication?: BotvisDeveloperApplicationSummary | null | undefined;
  developerApplyUrl?: string | undefined;
  wallet: BotvisWalletSnapshot | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  rechargeUrl: string;
  sessionsManageUrl: string;
}

export interface BotvisOAuthStartResponse {
  authorizeUrl: string;
  state: string;
  redirectUri: string;
  expiresAt: string;
}

export interface BotvisCliCredentialsModelOption {
  code: string;
  displayName: string;
  isDefault: boolean;
}

export interface BotvisCliCredentialsResult {
  apiKey: string;
  apiKeySource: "minted_cli_key" | "cached_cli_key" | "existing_personal_key";
  keySessionId: string | null;
  expiresAt: string | null;
  codexBaseUrl: string;
  claudeBaseUrl: string;
  openaiBaseUrl: string;
  balanceCredits: number | null;
  models: BotvisCliCredentialsModelOption[];
}

export interface BotvisWechatQrStartResponse {
  attemptId: string;
  qrIframeUrl: string;
  expiresAt: string;
  colorScheme: "light" | "dark";
  allowedOrigins?: string[] | undefined;
}

export interface BotvisWechatQrPollResponse {
  status: "pending" | "success" | "expired" | "failed";
  account?: BotvisAccountState | null | undefined;
  error?: string | null | undefined;
}

export interface BotvisCapabilityPricingTier {
  resolution?: string | null | undefined;
  durationSec?: number | null | undefined;
  credits: number;
  label?: string | null | undefined;
}

export interface BotvisModelPeakRate {
  enabled: boolean;
  start: string;
  end: string;
  multiplier: number;
  timezone?: string | null | undefined;
  weekdaysOnly?: boolean | undefined;
  label?: string | null | undefined;
}

export interface BotvisModelTimePricingPeriod {
  startTime: string;
  endTime: string;
  multiplier: number;
  label?: string | null | undefined;
}

export interface BotvisModelTimePricing {
  timezone?: string | null | undefined;
  weekdaysOnly?: boolean | undefined;
  periods: BotvisModelTimePricingPeriod[];
}

export interface BotvisModelContextPricingTier {
  minTokens?: number | null | undefined;
  maxTokens?: number | null | undefined;
  tierLabel?: string | null | undefined;
  inputCreditsPer1M?: number | null | undefined;
  outputCreditsPer1M?: number | null | undefined;
  cacheReadCreditsPer1M?: number | null | undefined;
  cacheWriteCreditsPer1M?: number | null | undefined;
  cacheWrite1hCreditsPer1M?: number | null | undefined;
  cacheWrite12hCreditsPer1M?: number | null | undefined;
}

export interface BotvisCapabilityModelOption {
  code: string;
  displayName: string;
  isDefault: boolean;
  supportedResolutions: string[];
  defaultResolution: string | null;
  supportedDurations: number[];
  defaultDuration: number | null;
  estimatedCredits: number;
  availableChannels: number;
  billingUnit?: string | null | undefined;
  inputCreditsPer1M?: number | null | undefined;
  outputCreditsPer1M?: number | null | undefined;
  cacheReadCreditsPer1M?: number | null | undefined;
  cacheWriteCreditsPer1M?: number | null | undefined;
  peakRate?: BotvisModelPeakRate | null | undefined;
  timePricing?: BotvisModelTimePricing | null | undefined;
  pricingTiers?: BotvisCapabilityPricingTier[] | undefined;
  pricingNotice?: string | null | undefined;
  defaultParams?: Record<string, unknown> | undefined;
}

export interface BotvisCapabilityCatalogItem {
  code: string;
  name: string;
  category: string;
  defaultModelCode: string | null;
  models: BotvisCapabilityModelOption[];
}

export interface BotvisCapabilityCatalog {
  gatewayUrl: string;
  baseCreditsPerCny: number;
  capabilities: BotvisCapabilityCatalogItem[];
  fetchedAt: string;
  error?: string | null | undefined;
}

export interface BotvisModelPriceRelation {
  relationType: "group" | "capability" | "account_platform" | string;
  code: string;
  name: string;
  platform?: string | undefined;
}

export interface BotvisModelPricingItem {
  modelCode: string;
  displayName: string;
  vendor: string;
  channelSource: "tencent_tokenhub" | "third_party" | "official" | string;
  billingMode: "token" | "per_call" | string;
  inputCreditsPer1M: number;
  outputCreditsPer1M: number;
  cacheReadCreditsPer1M?: number | null | undefined;
  cacheWriteCreditsPer1M?: number | null | undefined;
  cacheWrite1hCreditsPer1M?: number | null | undefined;
  cacheWrite12hCreditsPer1M?: number | null | undefined;
  peakRate?: BotvisModelPeakRate | null | undefined;
  timePricing?: BotvisModelTimePricing | null | undefined;
  longContextBasis?: "whole_request" | "marginal" | string | null | undefined;
  longContextTiers?: BotvisModelContextPricingTier[] | undefined;
  perCallCredits?: number | null | undefined;
  blendedCreditsPer1M: number;
  isBaseline: boolean;
  consumptionSpeed?: number | null | undefined;
  rateDescription: string;
  sortOrder: number;
  enabled: boolean;
  notes?: string | undefined;
  relations?: BotvisModelPriceRelation[] | undefined;
}

export interface BotvisModelPricingTable {
  catalogVersion: string;
  generatedAt: string;
  baseCreditsPerCny: number;
  baselineModelCode: string;
  inputWeight: number;
  outputWeight: number;
  models: BotvisModelPricingItem[];
  error?: string | null | undefined;
}

export interface BotvisByokSlotConfig {
  baseUrl: string;
  model: string;
  endpointPath?: string | null | undefined;
  authType: BotvisByokAuthType;
  authHeaderName?: string | null | undefined;
  hasApiKey: boolean;
  apiKeySecretRef?: string | null | undefined;
  defaultResolution?: string | null | undefined;
  defaultDuration?: number | null | undefined;
  extraHeaders?: Record<string, string> | undefined;
  defaultParams?: Record<string, unknown> | undefined;
}

export interface BotvisCapabilitySlotConfig {
  capability: BotvisCapabilityCode;
  mode: BotvisCapabilityChannelMode;
  gatewayModel?: string | null | undefined;
  gatewayResolution?: string | null | undefined;
  gatewayDuration?: number | null | undefined;
  byok: BotvisByokSlotConfig;
  updatedAt: string;
}

export interface BotvisCapabilityConfigMap {
  slots: Record<BotvisCapabilityCode, BotvisCapabilitySlotConfig>;
  gatewayUrl: string;
  webUrl: string;
}

export interface BotvisCapabilityInvokeRequest {
  capability: BotvisCapabilityCode;
  modeOverride?: BotvisCapabilityChannelMode | undefined;
  model?: string | undefined;
  resolution?: string | undefined;
  duration?: number | undefined;
  params?: Record<string, unknown> | undefined;
  idempotencyKey?: string | undefined;
  botId?: string | null | undefined;
  conversationId?: string | null | undefined;
  messageId?: string | null | undefined;
  runId?: string | null | undefined;
  parentAssetId?: string | null | undefined;
  autoRegisterAsset?: boolean | undefined;
}

export interface BotvisCapabilityInvokeResponse {
  ok: boolean;
  mode: BotvisCapabilityChannelMode;
  requestId: string;
  capability: BotvisCapabilityCode;
  model: string;
  modelDisplayName?: string | null | undefined;
  modelSource?: BotvisCapabilityModelSource | undefined;
  resolution: string | null;
  duration: number | null;
  channelCode: string | null;
  pricingNotice?: string | null | undefined;
  chargedCredits: number;
  remainingCredits: number | null;
  refundedCredits?: number | undefined;
  data: Record<string, unknown>;
  registeredAssets: BotAssetRecord[];
}

export type GetTokenRoutePreset = "cn" | "backup" | "global" | "custom";

export interface GetTokenIntegrationStatus {
  configuredCodexInstanceId: string | null;
  configuredClaudeInstanceId: string | null;
  detectedLocalGetTokenSwitch: {
    codex: boolean;
    claude: boolean;
    codexBaseUrl?: string | null | undefined;
    claudeBaseUrl?: string | null | undefined;
  };
  defaultCnBaseUrl: string;
  defaultGlobalBaseUrl: string;
  consoleUrl: string;
  webOrigin: string;
}

export interface GetTokenTestInput {
  apiKey: string;
  routePreset?: GetTokenRoutePreset | undefined;
  baseUrl?: string | undefined;
  claudeAuthHeader?: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | undefined;
}

export interface GetTokenTestResult {
  ok: boolean;
  baseUrl: string;
  latencyMs: number;
  codexReachable: boolean;
  claudeReachable: boolean;
  modelsCount: number;
  sampleModels: string[];
  error: string | null;
}

export interface GetTokenConfigureInput {
  apiKey: string;
  routePreset?: GetTokenRoutePreset | undefined;
  baseUrl?: string | undefined;
  configureCodex?: boolean | undefined;
  configureClaude?: boolean | undefined;
  claudeAuthHeader?: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | undefined;
  displayNamePrefix?: string | undefined;
}

export interface GetTokenConfigureResult {
  ok: boolean;
  baseUrl: string;
  codexInstanceId: string | null;
  claudeInstanceId: string | null;
  codexBaseUrl: string | null;
  claudeBaseUrl: string | null;
  codexConfig: Record<string, unknown> | null;
  claudeConfig: Record<string, unknown> | null;
  persistedToServerSettings: boolean;
}

export const BOT_ASSET_KINDS = [
  "image",
  "video",
  "audio",
  "document",
  "copy",
  "markdown",
  "file",
] as const;
export type BotAssetKind = (typeof BOT_ASSET_KINDS)[number];

export const BOT_ASSET_STATUSES = ["draft", "starred", "approved"] as const;
export type BotAssetStatus = (typeof BOT_ASSET_STATUSES)[number];

export const BOT_ASSET_LIFECYCLES = ["staging", "saved"] as const;
export type BotAssetLifecycle = (typeof BOT_ASSET_LIFECYCLES)[number];

export interface BotAssetFeishuSyncState {
  status: "idle" | "pending" | "synced" | "failed";
  targetUrl?: string | null | undefined;
  syncedAt?: string | null | undefined;
  note?: string | null | undefined;
}

export interface BotAssetRecord {
  id: string;
  title: string;
  kind: BotAssetKind;
  status: BotAssetStatus;
  lifecycle: BotAssetLifecycle;
  expiresAt: string | null;
  savedAt: string | null;
  hubAssetId: string | null;
  mimeType: string;
  botId: string | null;
  conversationId: string | null;
  messageId: string | null;
  runId: string | null;
  parentAssetId: string | null;
  capabilityCode: string | null;
  modelCode: string | null;
  sourceUrl: string | null;
  localPath: string | null;
  relativePath: string | null;
  byteSize: number;
  sha256: string | null;
  previewText: string | null;
  contentText: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  feishuSync: BotAssetFeishuSyncState;
  createdAt: string;
  updatedAt: string;
}

export interface BotAssetCreateInput {
  id?: string | undefined;
  title: string;
  kind: BotAssetKind;
  status?: BotAssetStatus | undefined;
  lifecycle?: BotAssetLifecycle | undefined;
  expiresAt?: string | null | undefined;
  savedAt?: string | null | undefined;
  hubAssetId?: string | null | undefined;
  mimeType?: string | undefined;
  botId?: string | null | undefined;
  conversationId?: string | null | undefined;
  messageId?: string | null | undefined;
  runId?: string | null | undefined;
  parentAssetId?: string | null | undefined;
  capabilityCode?: string | null | undefined;
  modelCode?: string | null | undefined;
  sourceUrl?: string | null | undefined;
  localPath?: string | null | undefined;
  relativePath?: string | null | undefined;
  byteSize?: number | undefined;
  sha256?: string | null | undefined;
  previewText?: string | null | undefined;
  contentText?: string | null | undefined;
  tags?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface BotAssetUpdatePatch {
  title?: string | undefined;
  status?: BotAssetStatus | undefined;
  lifecycle?: BotAssetLifecycle | undefined;
  expiresAt?: string | null | undefined;
  savedAt?: string | null | undefined;
  hubAssetId?: string | null | undefined;
  tags?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
  feishuSync?: BotAssetFeishuSyncState | undefined;
}

export interface BotAssetListFilter {
  botId?: string | undefined;
  conversationId?: string | undefined;
  kind?: BotAssetKind | undefined;
  status?: BotAssetStatus | undefined;
  lifecycle?: BotAssetLifecycle | "all" | undefined;
  parentAssetId?: string | undefined;
  q?: string | undefined;
  limit?: number | undefined;
}

export interface BotAssetRelayInput {
  targetBotId: string;
  prompt?: string | undefined;
  conversationId?: string | null | undefined;
  title?: string | undefined;
}

export interface BotAssetRelayResult {
  asset: BotAssetRecord;
  targetBotId: string;
  conversation: Conversation;
  message: ConversationMessage;
  threadId: string;
}

export type BotvisFeedbackCategory = "bug" | "feature" | "question" | "general";
export type BotvisFeedbackStatus = "new" | "reviewed" | "resolved" | "archived";
export type BotvisFeedbackReplyRole = "admin" | "user";

export interface BotvisFeedbackReply {
  id: string;
  feedbackId: string;
  authorRole: BotvisFeedbackReplyRole;
  authorUserId: string | null;
  authorName: string | null;
  message: string;
  createdAt: string;
}

export interface BotvisFeedbackEnvironment {
  os: string | null;
  osRelease: string | null;
  arch: string | null;
  mode: string | null;
  systemLabel: string | null;
  providers: string[];
}

export interface BotvisFeedbackItem {
  id: string;
  installId: string | null;
  title: string | null;
  userId: string | null;
  userName: string | null;
  message: string;
  contactEmail: string | null;
  category: string;
  appVersion: string | null;
  environment: BotvisFeedbackEnvironment | null;
  status: BotvisFeedbackStatus;
  lastReplyAt: string | null;
  lastReplyRole: BotvisFeedbackReplyRole | null;
  replies: BotvisFeedbackReply[];
  unreadReplyCount: number;
  hasUnreadReply: boolean;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BotvisFeedbackListResult {
  items: BotvisFeedbackItem[];
  unreadReplyCount: number;
  backendUrl: string;
  syncedAt: string | null;
  syncError: string | null;
}

export interface BotvisFeedbackCreateInput {
  category?: BotvisFeedbackCategory | undefined;
  title?: string | undefined;
  message: string;
  contact?: string | undefined;
  includeSystemInfo?: boolean | undefined;
  appVersion?: string | undefined;
  systemLabel?: string | undefined;
  providers?: string[] | undefined;
}

// MCP Connectors inventory (official built-in, locally perceived, and custom).

export type McpConnectorProviderKind = "official" | "botvis_app" | "user";

export type McpUpstreamBrandKey =
  | "botvis"
  | "yinziai"
  | "minimax"
  | "openai"
  | "feishu"
  | "tikhub"
  | "tiktok"
  | "douyin"
  | "xiaohongshu"
  | "youtube"
  | "instagram"
  | "plausible"
  | "cloudflare"
  | "github"
  | "cnb"
  | "google"
  | "anthropic"
  | "jianying"
  | "imgto"
  | "playwright"
  | "notion"
  | "custom";

export interface McpConnectorUpstreamService {
  readonly brand: McpUpstreamBrandKey;
  readonly name: string;
  readonly nameZh?: string | null | undefined;
}

export type McpCustomKeyProtocol =
  | "openai_compatible"
  | "minimax_compatible"
  | "feishu_open_api"
  | "http_custom"
  | "proprietary";

export interface McpConnectorCustomKeyPolicy {
  readonly allowCustomKey: boolean;
  readonly protocol: McpCustomKeyProtocol;
  readonly protocolLabelEn: string;
  readonly protocolLabelZh: string;
  readonly reasonEn?: string | null | undefined;
  readonly reasonZh?: string | null | undefined;
  readonly defaultEndpointPath?: string | null | undefined;
  readonly supportedAuthTypes?: ReadonlyArray<BotvisByokAuthType> | undefined;
}

export type McpConnectorDomain =
  | "audio_speech"
  | "image_design"
  | "video_media"
  | "social_content"
  | "docs_collab"
  | "data_analytics"
  | "dev_infra"
  | "ai_platform"
  | "other";

export const MCP_CONNECTOR_DOMAINS: ReadonlyArray<McpConnectorDomain> = [
  "audio_speech",
  "image_design",
  "video_media",
  "social_content",
  "docs_collab",
  "data_analytics",
  "dev_infra",
  "ai_platform",
  "other",
];

export type McpConnectorCompatibility = "exact" | "same_domain" | "cross_domain";

export interface BotConnectorSlotBinding {
  readonly slotKey: string;
  readonly mode: "reused_local" | "official_gateway" | "deferred_lazy" | "custom";
  readonly targetSource?:
    | "byok"
    | "gateway"
    | "vault"
    | "connector"
    | "local_asset_hub"
    | "mcp"
    | undefined;
  readonly targetId?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly targetDomain?: McpConnectorDomain | undefined;
  readonly targetToolNames?: ReadonlyArray<string> | undefined;
  readonly isCrossDomainOverride?: boolean | undefined;
  readonly note?: string | undefined;
  readonly boundAt?: string | undefined;
}

export interface McpConnectorBotReference {
  botId: string;
  botName: string;
  slotKey: string;
  mode: BotConnectorSlotBinding["mode"];
}

export type McpConnectorCategory = "capability" | "platform" | "managed_app" | "external_mcp";

export type McpConnectorSourceClient =
  | "botvis_official"
  | "botvis_managed_system"
  | "botvis_custom"
  | "claude"
  | "codex"
  | "cursor"
  | "gemini"
  | "antigravity"
  | "opencode"
  | "kiro";

export type McpConnectorTransport = "builtin" | "stdio" | "http" | "sse" | "streamable_http";

export type McpConnectorStatus = "ready" | "requires_auth" | "needs_config" | "disabled";

export type ManagedConnectorLifecycleState =
  | "discovered"
  | "managed_enabled"
  | "index_ready"
  | "offline_or_stale"
  | "requires_auth"
  | "disabled";

export interface ManagedMcpConnectorSummary {
  readonly id: string;
  readonly name: string;
  readonly displayName: string | null;
  readonly transport: "stdio" | "http" | "sse" | "streamable_http";
  readonly lifecycleState: ManagedConnectorLifecycleState;
  readonly enabled: boolean;
  readonly trusted: boolean;
  readonly configRevision: number;
  readonly scopeRevision: number;
  readonly activeGeneration: number;
  readonly indexedToolCount: number;
  readonly lastRefreshedAt: string | null;
  readonly expiresAt: string | null;
  readonly lastError: string | null;
  readonly accessPolicy: "workspace" | "allowlist" | "owner_only";
  readonly allowedBotIds: ReadonlyArray<string>;
  readonly ownerBotId: string | null;
  readonly sourceRef: string | null;
  readonly canRestoreDirect: boolean;
}

export interface McpMigrationPreviewItem {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: McpConnectorTransport;
  readonly endpointOrCommand: string | null;
  readonly sourceRevision: string;
  readonly eligible: boolean;
  readonly reason: string | null;
  readonly proposedSecretKeys: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
}

export interface McpMigrationPreviewResponse {
  readonly items: ReadonlyArray<McpMigrationPreviewItem>;
}

export interface McpMigrationApplyItemInput {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly expectedSourceRevision: string;
  readonly stashOriginal?: boolean | undefined;
  readonly accessPolicy?: "workspace" | "allowlist" | "owner_only" | undefined;
  readonly allowedBotIds?: ReadonlyArray<string> | undefined;
}

export interface McpMigrationApplyItemResult {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly ok: boolean;
  readonly connectorId?: string | undefined;
  readonly indexedToolCount?: number | undefined;
  readonly stashedOriginal?: boolean | undefined;
  readonly secretRefs?: ReadonlyArray<string> | undefined;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
}

export interface McpMigrationApplyResponse {
  readonly ok: boolean;
  readonly results: ReadonlyArray<McpMigrationApplyItemResult>;
}

export type ManagedConnectorAction =
  | "enable_managed"
  | "disable_managed"
  | "unmanage"
  | "restore_direct"
  | "clear_cache";

export interface McpConnectorSourceRef {
  client: McpConnectorSourceClient;
  clientLabel: string;
  scope: "builtin" | "user" | "project";
  configPath: string | null;
  projectPath: string | null;
  enabled: boolean;
  /** True when the entry is temporarily stashed by Botvis (used for clients without a native disable field, e.g. Claude Code). */
  stashed?: boolean | undefined;
  /** Per-source endpoint or command summary for comparing drifted configs across clients. */
  endpointOrCommand?: string | null | undefined;
  /** Per-source transport hint. */
  transport?: McpConnectorTransport | undefined;
  /** True when Botvis can safely toggle/remove this entry in its config file. */
  manageable?: boolean | undefined;
}

export interface CodexAudioGenAccountSummary {
  readonly instanceId: string;
  readonly displayName: string;
  readonly homeLabel: string;
  readonly pluginVersions: string[];
  readonly cooldownUntil: string | null;
}

export interface CodexAudioGenStatus {
  /** User preference toggle (defaults to true for zero-config activation). */
  readonly enabled: boolean;
  /** True only when user toggle is enabled and >= 1 eligible official non-relay Codex account is ready. */
  readonly active: boolean;
  readonly codexAvailable: boolean;
  readonly ffmpegAvailable: boolean;
  readonly readyAccountCount: number;
  readonly totalCodexInstances: number;
  readonly accounts: CodexAudioGenAccountSummary[];
  readonly reason: string | null;
  readonly updatedAt: string | null;
  readonly checkedAt: string;
}

export interface UpdateCodexAudioGenSettingsInput {
  readonly enabled: boolean;
}

export interface McpConnectorItem {
  id: string;
  name: string;
  titleEn: string | null;
  titleZh: string | null;
  descriptionEn: string | null;
  descriptionZh: string | null;
  category: McpConnectorCategory;
  domain: McpConnectorDomain;
  domains: McpConnectorDomain[];
  providerKind: McpConnectorProviderKind;
  providerLabel: string;
  transport: McpConnectorTransport;
  status: McpConnectorStatus;
  statusReason: string | null;
  endpointOrCommand: string | null;
  toolNames: string[];
  envKeys: string[];
  headerKeys: string[];
  capabilityCode: BotvisCapabilityCode | null;
  channelMode: BotvisCapabilityChannelMode | null;
  modelSummary: string | null;
  modelDisplayName?: string | null | undefined;
  estimatedCredits?: number | null | undefined;
  billingUnit?: string | null | undefined;
  pricingNotice?: string | null | undefined;
  defaultResolution?: string | null | undefined;
  defaultDuration?: number | null | undefined;
  codexAudioGen?: CodexAudioGenStatus | null | undefined;
  sources: McpConnectorSourceRef[];
  upstreamServices: McpConnectorUpstreamService[];
  customKeyPolicy: McpConnectorCustomKeyPolicy;
  referencedByBots: McpConnectorBotReference[];
  editable: boolean;
  detectedAt: string;
  managedLifecycleState?: ManagedConnectorLifecycleState | undefined;
  managedConnector?: ManagedMcpConnectorSummary | undefined;
  managedConnectorId?: string | undefined;
  indexedToolCount?: number | undefined;
  lastRefreshedAt?: string | null | undefined;
  lastError?: string | null | undefined;
  canRestoreDirect?: boolean | undefined;
}

export interface McpConnectorsSummary {
  total: number;
  officialCount: number;
  userCount: number;
  managedAppCount: number;
  readyCount: number;
  disabledCount: number;
  scannedSources: number;
  /** Count of actionable cleanup groups (same-file duplicates, alias duplicates, legacy duplicates, or drifted configs). */
  duplicateGroupCount?: number | undefined;
  /** Count of broken MCP config issues (missing executable paths, broken relative paths, stale app bundle paths). */
  repairIssueCount?: number | undefined;
  /** Count of broken MCP config issues that have a verified local replacement path and can be auto-repaired. */
  autoFixableIssueCount?: number | undefined;
  byDomain: Record<McpConnectorDomain, number>;
}

export type McpConfigHealthIssueKind =
  | "relative_command_path"
  | "stale_app_bundle_path"
  | "stale_versioned_path"
  | "missing_binary";

export interface McpConfigEnvPatch {
  readonly key: string;
  readonly currentValue: string;
  readonly suggestedValue: string;
}

export interface McpConfigRepairIssue {
  readonly id: string;
  readonly kind: McpConfigHealthIssueKind;
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly clientLabel: string;
  readonly scope: "user" | "project";
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly currentCommand: string;
  readonly currentCwd?: string | null | undefined;
  readonly autoFixable: boolean;
  readonly suggestedCommand?: string | null | undefined;
  readonly suggestedCwd?: string | null | undefined;
  readonly envPatches?: ReadonlyArray<McpConfigEnvPatch> | undefined;
  readonly titleEn: string;
  readonly titleZh: string;
  readonly summaryEn: string;
  readonly summaryZh: string;
}

export interface McpConfigAutoRepairRecord {
  readonly id: string;
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly clientLabel: string;
  readonly configPath: string;
  readonly previousCommand: string;
  readonly repairedCommand: string;
  readonly envKeysUpdated: string[];
  readonly backupFile: string | null;
  readonly repairedAt: string;
}

export interface McpConnectorsRepairSettings {
  readonly autoRepairBrokenPaths: boolean;
}

export interface McpConnectorSourceTarget {
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly configPath: string;
  readonly projectPath: string | null;
}

export interface McpConnectorSourceActionInput {
  readonly sources: ReadonlyArray<McpConnectorSourceTarget>;
  readonly enabled?: boolean | undefined;
}

export interface McpConnectorSourceActionResult {
  readonly ok: boolean;
  readonly modifiedCount: number;
  readonly skippedCount: number;
  readonly backupFiles: string[];
  readonly errors: Array<{ readonly target: string; readonly message: string }>;
}

export type McpDuplicateGroupKind =
  | "same_file_alias"
  | "same_file_endpoint"
  | "legacy_config_duplicate"
  | "config_drift"
  | "cross_client_shared";

export interface McpDuplicateEntry {
  readonly entryKey: string;
  readonly serverName: string;
  readonly client: McpConnectorSourceClient;
  readonly clientLabel: string;
  readonly scope: "user" | "project";
  readonly configPath: string;
  readonly projectPath: string | null;
  readonly transport: McpConnectorTransport;
  readonly endpointOrCommand: string | null;
  readonly enabled: boolean;
  readonly stashed?: boolean | undefined;
  readonly recommendedKeep?: boolean | undefined;
  readonly reason?: string | undefined;
}

export interface McpDuplicateGroup {
  readonly id: string;
  readonly kind: McpDuplicateGroupKind;
  readonly titleEn: string;
  readonly titleZh: string;
  readonly summaryEn: string;
  readonly summaryZh: string;
  readonly severity: "actionable" | "warning" | "info";
  readonly entries: McpDuplicateEntry[];
}

export interface McpConnectorsOrganizePlan {
  readonly scannedAt: string;
  readonly actionableCount: number;
  readonly driftCount: number;
  readonly sharedCount: number;
  readonly groups: McpDuplicateGroup[];
  readonly repairIssueCount?: number | undefined;
  readonly autoFixableCount?: number | undefined;
  readonly repairIssues?: McpConfigRepairIssue[] | undefined;
}

export type McpOrganizeOperation =
  | {
      readonly op: "disable";
      readonly serverName: string;
      readonly client: McpConnectorSourceClient;
      readonly configPath: string;
      readonly projectPath: string | null;
    }
  | {
      readonly op: "delete";
      readonly serverName: string;
      readonly client: McpConnectorSourceClient;
      readonly configPath: string;
      readonly projectPath: string | null;
    }
  | {
      readonly op: "unify_endpoint";
      readonly serverName: string;
      readonly sourceClient: McpConnectorSourceClient;
      readonly sourceConfigPath: string;
      readonly sourceProjectPath: string | null;
      readonly targetClient: McpConnectorSourceClient;
      readonly targetConfigPath: string;
      readonly targetProjectPath: string | null;
    }
  | {
      readonly op: "repair_path";
      readonly serverName: string;
      readonly client: McpConnectorSourceClient;
      readonly configPath: string;
      readonly projectPath: string | null;
      readonly newCommand: string;
      readonly newCwd?: string | null | undefined;
      readonly envUpdates?: Readonly<Record<string, string>> | undefined;
    };

export interface McpConnectorsOrganizeApplyInput {
  readonly operations: ReadonlyArray<McpOrganizeOperation>;
}

export interface McpConnectorsOrganizeApplyResult {
  readonly ok: boolean;
  readonly appliedCount: number;
  readonly backupFiles: string[];
  readonly errors: Array<{ readonly target: string; readonly message: string }>;
}

export interface McpConnectorsInventoryResponse {
  connectors: McpConnectorItem[];
  summary: McpConnectorsSummary;
  scannedAt: string;
  repairIssues?: McpConfigRepairIssue[] | undefined;
  autoRepairs?: McpConfigAutoRepairRecord[] | undefined;
  repairSettings?: McpConnectorsRepairSettings | undefined;
}

export interface CreateCustomMcpConnectorInput {
  name: string;
  description?: string | undefined;
  domain?: McpConnectorDomain | undefined;
  allowCustomKey?: boolean | undefined;
  upstreamServices?: McpConnectorUpstreamService[] | undefined;
  transport: "stdio" | "http" | "sse";
  command?: string | undefined;
  args?: string[] | undefined;
  url?: string | undefined;
  env?: Record<string, string> | undefined;
  headers?: Record<string, string> | undefined;
  enabled?: boolean | undefined;
}

export interface UpdateCustomMcpConnectorInput {
  name?: string | undefined;
  description?: string | undefined;
  domain?: McpConnectorDomain | undefined;
  allowCustomKey?: boolean | undefined;
  upstreamServices?: McpConnectorUpstreamService[] | undefined;
  transport?: "stdio" | "http" | "sse" | undefined;
  command?: string | undefined;
  args?: string[] | undefined;
  url?: string | undefined;
  env?: Record<string, string> | undefined;
  headers?: Record<string, string> | undefined;
  enabled?: boolean | undefined;
}
