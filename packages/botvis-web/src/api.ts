import type { ChatAttachment } from "@t3tools/contracts";
import type {
  AccountLease,
  AgentAccount,
  ApprovalRequest,
  AssembledBotContext,
  AuditRecord,
  BackupBundle,
  BatchTaskAction,
  BatchTaskResult,
  BotChoiceSelectionMode,
  BotMemoryCategory,
  BotMemoryEntry,
  BotMemoryPolicy,
  BotMemoryRecallMode,
  BotMemoryScope,
  BotMemoryStatus,
  BotProfile,
  BotProjectExecutionMode,
  BotProjectScope,
  BotSidebarLayout,
  BotSidebarPreferences,
  BotSkill,
  BotStarterPrompt,
  BotTemplate,
  ConflictResolutionChoice,
  ContextConflict,
  Conversation,
  ConversationMessage,
  ConversationScope,
  DomainEvent,
  DynamicExecutorSpec,
  ExternalDataDirStatus,
  HandoffRecord,
  InboxTask,
  InboxTaskPriority,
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
  ScanCheckpoint,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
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
  VaultImportStrategy,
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
  readonly autoOnboard?: boolean | undefined;
  readonly locale?: "zh" | "en" | undefined;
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
  readonly conversationId?: string | undefined;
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
  confirmOnConflictUpdate: true,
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
        obj.confirmOnConflictUpdate === undefined ? true : Boolean(obj.confirmOnConflictUpdate),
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
      options?: { readonly locale?: "zh" | "en" | undefined; readonly force?: boolean | undefined },
    ): Promise<{ readonly bot: BotRosterItem; readonly generated: boolean }> {
      const raw = await request<Record<string, unknown>>(
        fillRoute(BOTVIS_HTTP_ROUTES.botChatProfile, { botId }),
        {
          method: "POST",
          body: {
            ...(options?.locale ? { locale: options.locale } : {}),
            ...(options?.force ? { force: true } : {}),
          },
        },
      );
      return {
        bot: normalizeBotRosterItem((raw.bot ?? raw) as Record<string, unknown>),
        generated: Boolean(raw.generated),
      };
    },

    async getBotSidebarPreferences(): Promise<BotSidebarPreferences> {
      return request<BotSidebarPreferences>(BOTVIS_HTTP_ROUTES.botSidebarPreferences);
    },

    async updateBotSidebarPreferences(input: {
      readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
      readonly layout?: BotSidebarLayout | undefined;
    }): Promise<BotSidebarPreferences> {
      return request<BotSidebarPreferences>(BOTVIS_HTTP_ROUTES.botSidebarPreferences, {
        method: "PUT",
        body: {
          ...(input.pinnedBotIds !== undefined ? { pinnedBotIds: input.pinnedBotIds } : {}),
          ...(input.layout !== undefined ? { layout: input.layout } : {}),
        },
      });
    },

    async markBotRead(
      botId: string,
      input?: { readonly readAt?: string | undefined; readonly unread?: boolean | undefined },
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
      input: {
        readonly decision: "accept" | "reject" | "edit";
        readonly editedContent?: string | undefined;
        readonly editedSummary?: string | undefined;
        readonly editedSkillName?: string | undefined;
      },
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
    }): Promise<Conversation[]> {
      const qs = toQueryString(filter);
      const raw = await request<unknown>(`${BOTVIS_HTTP_ROUTES.conversations}${qs}`);
      return unwrapArray<Conversation>(raw, "conversations");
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
      }>(fillRoute(BOTVIS_HTTP_ROUTES.conversationEnsureThread, { conversationId }), {
        method: "POST",
        body: {},
      });
      return {
        conversationId,
        projectId: raw.projectId,
        threadId: raw.threadId,
        created: Boolean(raw.created),
      };
    },

    async getThreadContext(
      threadId: string,
      projectId?: string | null,
    ): Promise<ThreadBotvisContextResponse> {
      const basePath = fillRoute(BOTVIS_HTTP_ROUTES.threadContext, { threadId });
      const trimmedProjectId = projectId?.trim();
      const query = trimmedProjectId ? `?projectId=${encodeURIComponent(trimmedProjectId)}` : "";
      return request<ThreadBotvisContextResponse>(`${basePath}${query}`);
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
            ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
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
    }): Promise<InboxTask[]> {
      const qs = toQueryString({
        unreadOnly: filter?.filter === "unread" ? true : undefined,
        needsActionOnly: filter?.filter === "needs_action" ? true : undefined,
        status: filter?.status || undefined,
        projectId: filter?.projectId || undefined,
        botId: filter?.botId || undefined,
        q: filter?.q || undefined,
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
      input: {
        readonly decision: "accept" | "reject" | "edit";
        readonly editedContent?: string | undefined;
        readonly editedSummary?: string | undefined;
        readonly editedSkillName?: string | undefined;
      },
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
