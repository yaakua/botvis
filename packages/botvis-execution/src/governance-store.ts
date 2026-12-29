// @effect-diagnostics globalDate:off extendsNativeError:off
import type * as NodeSqlite from "node:sqlite";
import { normalizeMemoryTopics } from "@botvis/contracts/memory-topics";
import { id } from "./id.ts";
import type { InboxStore } from "./inbox-store.ts";
import { containsPlaintextSecret, PlaintextSecretError } from "./keychain.ts";
import { normalizedMemoryText } from "./memory-history.ts";
import { inferMemoryEntityIds } from "./memory-organizer.ts";
import { parseJson, type BotvisDatabase, type EventLogStore } from "./projection-db.ts";
import {
  RISK_ACTIONS,
  type ApprovalDecision,
  type ApprovalPolicyDecision,
  type ApprovalRequest,
  type AuditRecord,
  type BotMemoryCategory,
  type BotMemoryEntry,
  type BotMemoryPolicy,
  type BotMemoryRecallMode,
  type BotMemoryScope,
  type BotMemoryStatus,
  type BotProfile,
  type BotSkill,
  type MemoryEntityLink,
  type MemoryProposal,
  type MemoryProposalAction,
  type MemoryProposalDiagnostic,
  type MemoryProposalStatus,
  type MemoryProposalTargetScope,
  type RiskAction,
  type RiskLevel,
  type Task,
} from "./types.ts";

const VALID_RISK_ACTION_SET = new Set<string>(RISK_ACTIONS);

const UNTRUSTED_MUTATING_ACTIONS = new Set<RiskAction>([
  "modify_code",
  "git_commit",
  "git_push",
  "create_pr",
  "deploy",
  "delete_resource",
  "outbound_message",
  "high_cost_account",
  "memory_write",
]);

export class InvalidRiskActionError extends Error {
  readonly code = "INVALID_RISK_ACTION";
  readonly action: unknown;

  constructor(action: unknown) {
    super(`Invalid RiskAction "${String(action)}". Valid actions: ${RISK_ACTIONS.join(", ")}`);
    this.name = "InvalidRiskActionError";
    this.action = action;
  }
}

export function isValidRiskAction(action: unknown): action is RiskAction {
  return typeof action === "string" && VALID_RISK_ACTION_SET.has(action);
}

/**
 * Evaluates risk & approval policy with strict RiskAction enum validation
 * and untrusted-input privilege escalation protection.
 */
export function evaluateApprovalPolicy(input: {
  action: RiskAction;
  bot?: BotProfile | null | undefined;
  untrustedInput?: boolean | undefined;
  estimatedCostUsd?: number | undefined;
  budgetThresholdUsd?: number | undefined;
}): ApprovalPolicyDecision {
  if (!isValidRiskAction(input.action)) {
    throw new InvalidRiskActionError(input.action);
  }

  const untrusted = Boolean(input.untrustedInput);
  const mode = input.bot?.permissionMode ?? (input.bot?.role === "observer" ? "read_only" : "full");

  if (untrusted) {
    if (input.action === "policy_change") {
      return {
        action: input.action,
        riskLevel: "critical",
        decision: "deny",
        reason: "Untrusted input cannot modify permission or approval policies",
        untrustedInputBlocked: true,
      };
    }
    if (UNTRUSTED_MUTATING_ACTIONS.has(input.action)) {
      return {
        action: input.action,
        riskLevel:
          input.action === "deploy" || input.action === "delete_resource" ? "critical" : "high",
        decision: "require_approval",
        reason: "Action originated from untrusted content and requires explicit user approval",
        untrustedInputBlocked: true,
      };
    }
  }

  switch (input.action) {
    case "read_metadata":
    case "read_code":
    case "create_analysis_task":
      return {
        action: input.action,
        riskLevel: "low",
        decision: "allow",
        reason: "Read-only or analysis action allowed automatically",
        untrustedInputBlocked: false,
      };
    case "modify_code":
      if (mode === "read_only") {
        return {
          action: input.action,
          riskLevel: "medium",
          decision: "deny",
          reason: "Bot is configured with read_only permission mode",
          untrustedInputBlocked: false,
        };
      }
      if (mode === "workspace_write" || mode === "full") {
        return {
          action: input.action,
          riskLevel: "medium",
          decision: "allow",
          reason: "Bot permission mode allows workspace code modifications",
          untrustedInputBlocked: false,
        };
      }
      return {
        action: input.action,
        riskLevel: "medium",
        decision: "require_approval",
        reason: "Code modification requires approval under current bot policy",
        untrustedInputBlocked: false,
      };
    case "git_commit":
      if (mode === "full" || mode === "workspace_write") {
        return {
          action: input.action,
          riskLevel: "medium",
          decision: "allow",
          reason: "Bot policy permits local git commits",
          untrustedInputBlocked: false,
        };
      }
      return {
        action: input.action,
        riskLevel: "medium",
        decision: "require_approval",
        reason: "Git commit requires policy approval",
        untrustedInputBlocked: false,
      };
    case "git_push":
    case "create_pr":
      return {
        action: input.action,
        riskLevel: "high",
        decision: "require_approval",
        reason: "Remote repository write (push/PR) requires approval",
        untrustedInputBlocked: false,
      };
    case "deploy":
      return {
        action: input.action,
        riskLevel: "critical",
        decision: "require_approval",
        reason: "Deployment always requires explicit approval",
        untrustedInputBlocked: false,
      };
    case "delete_resource":
      return {
        action: input.action,
        riskLevel: "critical",
        decision: "require_approval",
        reason: "Resource deletion always requires explicit approval",
        untrustedInputBlocked: false,
      };
    case "outbound_message":
      return {
        action: input.action,
        riskLevel: "high",
        decision: "require_approval",
        reason: "Outbound messages require explicit user approval",
        untrustedInputBlocked: false,
      };
    case "high_cost_account": {
      const est = input.estimatedCostUsd ?? 0;
      const threshold = input.budgetThresholdUsd ?? 5;
      if (est >= threshold) {
        return {
          action: input.action,
          riskLevel: "high",
          decision: "require_approval",
          reason: `Estimated cost ($${est.toFixed(2)}) meets or exceeds budget threshold ($${threshold.toFixed(2)})`,
          untrustedInputBlocked: false,
        };
      }
      return {
        action: input.action,
        riskLevel: "low",
        decision: "allow",
        reason: "Estimated cost is within budget threshold",
        untrustedInputBlocked: false,
      };
    }
    case "policy_change":
      return {
        action: input.action,
        riskLevel: "critical",
        decision: "require_approval",
        reason: "Changing permission policies requires explicit approval",
        untrustedInputBlocked: false,
      };
    case "memory_write":
      return {
        action: input.action,
        riskLevel: "low",
        decision: "allow",
        reason: "Trusted memory write permitted subject to scope and secret filters",
        untrustedInputBlocked: false,
      };
  }
}

export interface CreateApprovalInput {
  id?: string | undefined;
  taskId: string;
  runId?: string | null | undefined;
  conversationId?: string | null | undefined;
  projectId?: string | null | undefined;
  worktreeId?: string | null | undefined;
  botId?: string | null | undefined;
  provider?: string | null | undefined;
  accountId?: string | null | undefined;
  model?: string | null | undefined;
  actor: string;
  action: RiskAction;
  riskLevel?: RiskLevel | undefined;
  summary: string;
  requestPayload?: Record<string, unknown> | undefined;
  untrustedSource?: boolean | undefined;
}

export interface RecordAuditInput {
  id?: string | undefined;
  actor: string;
  botId?: string | null | undefined;
  agent?: string | null | undefined;
  projectId?: string | null | undefined;
  worktreeId?: string | null | undefined;
  provider?: string | null | undefined;
  accountId?: string | null | undefined;
  model?: string | null | undefined;
  action: string;
  originalRequest?: string | null | undefined;
  approvedBy?: string | null | undefined;
  approvedAt?: string | null | undefined;
  toolCalls?: string[] | undefined;
  result?: string | null | undefined;
  error?: string | null | undefined;
  taskId?: string | null | undefined;
  runId?: string | null | undefined;
  handoffId?: string | null | undefined;
  approvalId?: string | null | undefined;
}

export interface SaveBotMemoryInput {
  id?: string | undefined;
  botId?: string | null | undefined;
  sourceBotId?: string | null | undefined;
  ownerId?: string | undefined;
  scope: BotMemoryScope;
  projectId?: string | null | undefined;
  taskId?: string | null | undefined;
  conversationId?: string | null | undefined;
  category?: BotMemoryCategory | undefined;
  recallMode?: BotMemoryRecallMode | undefined;
  summary?: string | undefined;
  sourceRef: string;
  contentRef: string;
  content?: string | undefined;
  createdBy?: string | undefined;
  userLocked?: boolean | undefined;
  status?: BotMemoryStatus | undefined;
  supersedesMemoryId?: string | null | undefined;
  topics?: string[] | undefined;
  linkedEntityIds?: string[] | undefined;
  untrustedInput?: boolean | undefined;
}

export interface UpdateBotMemoryInput {
  content?: string | undefined;
  summary?: string | undefined;
  category?: BotMemoryCategory | undefined;
  recallMode?: BotMemoryRecallMode | undefined;
  userLocked?: boolean | undefined;
  status?: BotMemoryStatus | undefined;
  supersedesMemoryId?: string | null | undefined;
  topics?: string[] | undefined;
  linkedEntityIds?: string[] | undefined;
}

export interface PromoteBotMemoryInput {
  targetScope: "global" | "project";
  targetProjectId?: string | null | undefined;
  actor?: string | undefined;
  createProposal?: boolean | undefined;
  botId?: string | null | undefined;
  reason?: string | undefined;
}

export interface SaveBotSkillInput {
  id?: string | undefined;
  botId: string;
  name: string;
  description?: string | undefined;
  version?: string | undefined;
  triggers?: string[] | undefined;
  contentRef?: string | undefined;
  content: string;
  parameters?: Record<string, string> | undefined;
  secretRefs?: string[] | undefined;
  enabled?: boolean | undefined;
}

export interface CreateMemoryProposalInput {
  id?: string | undefined;
  sourceRef?: string | null | undefined;
  linkedEntityIds?: string[] | undefined;
  botId: string;
  conversationId?: string | null | undefined;
  taskId?: string | null | undefined;
  action: MemoryProposalAction;
  targetScope: MemoryProposalTargetScope;
  targetProjectId?: string | null | undefined;
  targetMemoryId?: string | null | undefined;
  targetSkillId?: string | null | undefined;
  proposedContent: string;
  proposedSummary?: string | null | undefined;
  proposedSkillName?: string | null | undefined;
  proposedRecallMode?: BotMemoryRecallMode | null | undefined;
  diagnostic?: MemoryProposalDiagnostic | null | undefined;
  category?: BotMemoryCategory | undefined;
  reason?: string | undefined;
}

export interface ResolveMemoryProposalInput {
  decision: "accept" | "reject" | "edit";
  editedContent?: string | undefined;
  editedSummary?: string | undefined;
  editedSkillName?: string | undefined;
  editedCategory?: BotMemoryCategory | undefined;
  editedRecallMode?: BotMemoryRecallMode | undefined;
  editedTargetScope?: MemoryProposalTargetScope | undefined;
  editedTargetProjectId?: string | null | undefined;
  actor?: string | undefined;
}

function rowToApproval(row: Record<string, unknown>): ApprovalRequest {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: row.run_id ? String(row.run_id) : null,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    worktreeId: row.worktree_id ? String(row.worktree_id) : null,
    botId: row.bot_id ? String(row.bot_id) : null,
    provider: row.provider ? String(row.provider) : null,
    accountId: row.account_id ? String(row.account_id) : null,
    model: row.model ? String(row.model) : null,
    actor: String(row.actor),
    action: String(row.action) as RiskAction,
    riskLevel: String(row.risk_level) as RiskLevel,
    status: String(row.status) as ApprovalDecision,
    summary: String(row.summary),
    requestPayload: parseJson<Record<string, unknown>>(row.request_payload, {}),
    untrustedSource: Boolean(row.untrusted_source),
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    decisionNote: row.decision_note ? String(row.decision_note) : null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToAudit(row: Record<string, unknown>): AuditRecord {
  return {
    id: String(row.id),
    actor: String(row.actor),
    botId: row.bot_id ? String(row.bot_id) : null,
    agent: row.agent ? String(row.agent) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    worktreeId: row.worktree_id ? String(row.worktree_id) : null,
    provider: row.provider ? String(row.provider) : null,
    accountId: row.account_id ? String(row.account_id) : null,
    model: row.model ? String(row.model) : null,
    action: String(row.action),
    originalRequest: row.original_request ? String(row.original_request) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    toolCalls: parseJson<string[]>(row.tool_calls, []),
    result: row.result ? String(row.result) : null,
    error: row.error ? String(row.error) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    runId: row.run_id ? String(row.run_id) : null,
    handoffId: row.handoff_id ? String(row.handoff_id) : null,
    approvalId: row.approval_id ? String(row.approval_id) : null,
    createdAt: String(row.created_at),
  };
}

function parseMemoryRecallMode(value: unknown, fallback: BotMemoryRecallMode = "auto") {
  if (value === undefined) return fallback;
  if (value === "auto" || value === "always" || value === "on_demand") return value;
  throw new Error("Field 'recallMode' must be 'auto', 'always', or 'on_demand'");
}

// Mirror resolveMemoryRecallMode in SQL so ranking and directory reads never materialize
// every on-demand body in JavaScript.
const MEMORY_SUMMARY_COLUMNS = `
  id, bot_id, source_bot_id, owner_id, scope, project_id, task_id, conversation_id, category,
  recall_mode, summary, source_ref,
  CASE WHEN content_ref = content THEN substr(content_ref,1,96) ELSE content_ref END AS content_ref,
  created_by, user_locked, status,
  supersedes_memory_id, created_at, updated_at,
  CASE WHEN (user_locked = 1 AND category = 'constraint') OR recall_mode = 'always'
    THEN content ELSE substr(content, 1, 96) END AS content`;

function rowToMemory(row: Record<string, unknown>): BotMemoryEntry {
  return {
    id: String(row.id),
    botId: row.bot_id ? String(row.bot_id) : null,
    sourceBotId: row.source_bot_id ? String(row.source_bot_id) : null,
    ownerId: row.owner_id ? String(row.owner_id) : "local",
    scope: String(row.scope) as BotMemoryScope,
    projectId: row.project_id ? String(row.project_id) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    category: (row.category ? String(row.category) : "fact") as BotMemoryCategory,
    recallMode: parseMemoryRecallMode(row.recall_mode ?? undefined),
    summary: row.summary ? String(row.summary) : undefined,
    sourceRef: String(row.source_ref),
    contentRef: String(row.content_ref),
    content: row.content ? String(row.content) : undefined,
    createdBy: row.created_by ? String(row.created_by) : undefined,
    userLocked: Boolean(row.user_locked),
    status: (row.status ? String(row.status) : "active") as BotMemoryStatus,
    supersedesMemoryId: row.supersedes_memory_id ? String(row.supersedes_memory_id) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToSkill(row: Record<string, unknown>): BotSkill {
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    name: String(row.name),
    description: row.description ? String(row.description) : "",
    version: row.version ? String(row.version) : "1.0.0",
    triggers: parseJson<string[]>(row.triggers, []),
    contentRef: row.content_ref ? String(row.content_ref) : "",
    content: row.content ? String(row.content) : "",
    parameters: parseJson<Record<string, string>>(row.parameters, {}),
    secretRefs: parseJson<string[]>(row.secret_refs, []),
    enabled: Boolean(row.enabled),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToProposal(row: Record<string, unknown>): MemoryProposal {
  return {
    id: String(row.id),
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    linkedEntityIds: parseJson<string[]>(row.linked_entity_ids, []),
    botId: String(row.bot_id),
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    taskId: row.task_id ? String(row.task_id) : null,
    action: String(row.action) as MemoryProposalAction,
    targetScope: String(row.target_scope) as MemoryProposalTargetScope,
    targetProjectId: row.target_project_id ? String(row.target_project_id) : null,
    targetMemoryId: row.target_memory_id ? String(row.target_memory_id) : null,
    targetSkillId: row.target_skill_id ? String(row.target_skill_id) : null,
    proposedContent: String(row.proposed_content),
    proposedSummary: row.proposed_summary ? String(row.proposed_summary) : null,
    proposedSkillName: row.proposed_skill_name ? String(row.proposed_skill_name) : null,
    proposedRecallMode:
      row.proposed_recall_mode === "auto" ||
      row.proposed_recall_mode === "always" ||
      row.proposed_recall_mode === "on_demand"
        ? row.proposed_recall_mode
        : null,
    diagnostic: row.diagnostic_json
      ? parseJson<MemoryProposalDiagnostic | null>(row.diagnostic_json, null)
      : null,
    category: (row.category ? String(row.category) : "fact") as BotMemoryCategory,
    reason: row.reason ? String(row.reason) : "",
    status: String(row.status) as MemoryProposalStatus,
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

function isBotLevelScope(scope: BotMemoryScope): boolean {
  return scope === "bot" || scope === "global";
}

export { normalizedMemoryText };

function detectRoutineMemoryConflict(
  existing: BotMemoryEntry[],
  candidateText: string,
): BotMemoryEntry | null {
  const lower = candidateText.toLowerCase();
  const exclusiveGroups: ReadonlyArray<ReadonlyArray<RegExp>> = [
    [/\bpnpm\b/i, /\bnpm\b/i, /\byarn\b/i, /\bbun\b/i],
    [/\bsystemd\b/i, /\bdocker\b/i, /\bkubernetes\b|\bk8s\b/i],
    [/\bvitest\b/i, /\bjest\b/i],
    [/中文|chinese/i, /\benglish\b|英文/i],
  ];
  for (const group of exclusiveGroups) {
    const candidateIdx = group.findIndex((re) => re.test(lower));
    if (candidateIdx < 0) continue;
    for (const mem of existing) {
      if ((mem.status ?? "active") !== "active") continue;
      const memText = `${mem.summary ?? ""} ${mem.content ?? mem.contentRef}`.toLowerCase();
      const existingIdx = group.findIndex((re) => re.test(memText));
      if (existingIdx >= 0 && existingIdx !== candidateIdx) {
        return mem;
      }
    }
  }
  return null;
}

export class GovernanceStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly inbox: InboxStore;
  private readonly events: EventLogStore;
  private readonly now: () => Date;

  constructor(
    database: BotvisDatabase,
    inbox: InboxStore,
    events: EventLogStore,
    now: () => Date = () => new Date(),
  ) {
    this.database = database;
    this.db = database.handle;
    this.inbox = inbox;
    this.events = events;
    this.now = now;
  }

  upsertApprovalRow(approval: ApprovalRequest): ApprovalRequest {
    this.db
      .prepare(
        `INSERT INTO approvals
          (id, task_id, run_id, conversation_id, project_id, worktree_id, bot_id, provider, account_id, model, actor, action, risk_level, status, summary, request_payload, untrusted_source, decided_by, decision_note, decided_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          status = excluded.status, decided_by = excluded.decided_by,
          decision_note = excluded.decision_note, decided_at = excluded.decided_at, updated_at = excluded.updated_at`,
      )
      .run(
        approval.id,
        approval.taskId,
        approval.runId,
        approval.conversationId,
        approval.projectId,
        approval.worktreeId,
        approval.botId,
        approval.provider,
        approval.accountId,
        approval.model,
        approval.actor,
        approval.action,
        approval.riskLevel,
        approval.status,
        approval.summary,
        JSON.stringify(approval.requestPayload ?? {}),
        approval.untrustedSource ? 1 : 0,
        approval.decidedBy,
        approval.decisionNote,
        approval.decidedAt,
        approval.createdAt,
        approval.updatedAt,
      );
    return { ...approval };
  }

  insertAuditImmutable(record: AuditRecord): AuditRecord {
    this.db
      .prepare(
        `INSERT INTO audit_records
          (id, actor, bot_id, agent, project_id, worktree_id, provider, account_id, model, action, original_request, approved_by, approved_at, tool_calls, result, error, task_id, run_id, handoff_id, approval_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        record.id,
        record.actor,
        record.botId,
        record.agent,
        record.projectId,
        record.worktreeId,
        record.provider,
        record.accountId,
        record.model,
        record.action,
        record.originalRequest,
        record.approvedBy,
        record.approvedAt,
        JSON.stringify(record.toolCalls ?? []),
        record.result,
        record.error,
        record.taskId,
        record.runId,
        record.handoffId,
        record.approvalId,
        record.createdAt,
      );
    return { ...record };
  }

  createApprovalRequest(input: CreateApprovalInput): ApprovalRequest {
    const task = this.inbox.getTask(input.taskId);
    if (!task) throw new Error(`Task ${input.taskId} not found`);

    const policy = evaluateApprovalPolicy({
      action: input.action,
      untrustedInput: input.untrustedSource,
    });
    const nowIso = this.now().toISOString();
    if (policy.decision === "deny") {
      // Persist denial audit outside any rolled-back transaction so security rejections remain durable.
      this.insertAuditImmutable({
        id: id("audit"),
        actor: input.actor,
        botId: input.botId ?? null,
        agent: null,
        projectId: input.projectId ?? task.primaryProjectId,
        worktreeId: input.worktreeId ?? null,
        provider: input.provider ?? null,
        accountId: input.accountId ?? null,
        model: input.model ?? null,
        action: input.action,
        originalRequest: input.summary,
        approvedBy: null,
        approvedAt: null,
        toolCalls: [],
        result: "denied",
        error: policy.reason,
        taskId: input.taskId,
        runId: input.runId ?? null,
        handoffId: null,
        approvalId: null,
        createdAt: nowIso,
      });
      throw new Error(`Action "${input.action}" denied by approval policy: ${policy.reason}`);
    }

    return this.database.transaction(() => {
      const approval: ApprovalRequest = {
        id: input.id ?? id("apr"),
        taskId: input.taskId,
        runId: input.runId ?? null,
        conversationId: input.conversationId ?? task.sourceConversationId,
        projectId: input.projectId ?? task.primaryProjectId,
        worktreeId: input.worktreeId ?? null,
        botId: input.botId ?? task.assignedBotId ?? null,
        provider: input.provider ?? null,
        accountId: input.accountId ?? null,
        model: input.model ?? null,
        actor: input.actor,
        action: input.action,
        riskLevel: input.riskLevel ?? policy.riskLevel,
        status: "pending",
        summary: input.summary,
        requestPayload: input.requestPayload ?? {},
        untrustedSource: Boolean(input.untrustedSource),
        decidedBy: null,
        decisionNote: null,
        decidedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.upsertApprovalRow(approval);
      if (task.status === "queued") {
        this.inbox.updateTaskStatus(task.id, "in_progress", {
          command: "dispatch",
          reason: "preparing_approval",
        });
        this.inbox.updateTaskStatus(task.id, "approval", {
          command: "request_approval",
          needsAction: true,
          reason: input.summary,
        });
      } else if (task.status === "in_progress") {
        this.inbox.updateTaskStatus(task.id, "approval", {
          command: "request_approval",
          needsAction: true,
          reason: input.summary,
        });
      }
      this.events.append(
        "approval",
        approval.id,
        "approval.requested",
        { approval, taskId: approval.taskId },
        nowIso,
      );
      this.insertAuditImmutable({
        id: id("audit"),
        actor: approval.actor,
        botId: approval.botId,
        agent: null,
        projectId: approval.projectId,
        worktreeId: approval.worktreeId,
        provider: approval.provider,
        accountId: approval.accountId,
        model: approval.model,
        action: `approval.requested:${approval.action}`,
        originalRequest: approval.summary,
        approvedBy: null,
        approvedAt: null,
        toolCalls: [],
        result: "pending",
        error: null,
        taskId: approval.taskId,
        runId: approval.runId,
        handoffId: null,
        approvalId: approval.id,
        createdAt: nowIso,
      });
      return approval;
    });
  }

  decideApproval(
    approvalId: string,
    decision: "approved" | "rejected",
    options: { decidedBy?: string | undefined; note?: string | undefined } = {},
  ): { approval: ApprovalRequest; task: Task | null } {
    return this.database.transaction(() => {
      const current = this.getApproval(approvalId);
      if (!current) throw new Error(`Approval ${approvalId} not found`);
      if (current.status !== "pending")
        throw new Error(`Approval ${approvalId} is already ${current.status}`);

      const nowIso = this.now().toISOString();
      const decidedBy = options.decidedBy ?? "local-user";
      const updated: ApprovalRequest = {
        ...current,
        status: decision,
        decidedBy,
        decisionNote: options.note ?? null,
        decidedAt: nowIso,
        updatedAt: nowIso,
      };
      this.upsertApprovalRow(updated);
      let updatedTask = this.inbox.getTask(current.taskId);
      if (updatedTask && updatedTask.status === "approval") {
        updatedTask = this.inbox.updateTaskStatus(
          updatedTask.id,
          decision === "approved" ? "queued" : "cancelled",
          {
            command: decision,
            needsAction: false,
            reason: options.note ?? `approval_${decision}`,
          },
        );
      }
      this.events.append(
        "approval",
        updated.id,
        "approval.decided",
        {
          approval: updated,
          taskId: updated.taskId,
          decision,
          decidedBy,
          note: options.note ?? null,
        },
        nowIso,
      );
      this.insertAuditImmutable({
        id: id("audit"),
        actor: decidedBy,
        botId: updated.botId,
        agent: null,
        projectId: updated.projectId,
        worktreeId: updated.worktreeId,
        provider: updated.provider,
        accountId: updated.accountId,
        model: updated.model,
        action: `approval.${decision}:${updated.action}`,
        originalRequest: updated.summary,
        approvedBy: decision === "approved" ? decidedBy : null,
        approvedAt: decision === "approved" ? nowIso : null,
        toolCalls: [],
        result: decision,
        error: decision === "rejected" ? (options.note ?? "Rejected by user") : null,
        taskId: updated.taskId,
        runId: updated.runId,
        handoffId: null,
        approvalId: updated.id,
        createdAt: nowIso,
      });
      return { approval: updated, task: updatedTask };
    });
  }

  getApproval(approvalId: string): ApprovalRequest | null {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(approvalId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToApproval(row) : null;
  }

  listApprovals(
    filters: { status?: ApprovalDecision | undefined; taskId?: string | undefined } = {},
  ): ApprovalRequest[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    if (filters.taskId) {
      clauses.push("task_id = ?");
      params.push(filters.taskId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToApproval);
  }

  listApprovalsForContext(filters: {
    readonly taskIds?: ReadonlyArray<string> | undefined;
    readonly conversationId?: string | null | undefined;
    readonly projectId?: string | null | undefined;
  }): ApprovalRequest[] {
    const orClauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    const uniqueTaskIds = Array.from(
      new Set((filters.taskIds ?? []).filter((tid) => tid.trim().length > 0)),
    );
    if (uniqueTaskIds.length > 0) {
      // Chunk large task ID lists safely within SQLite variable limits.
      if (uniqueTaskIds.length <= 200) {
        orClauses.push(`task_id IN (${uniqueTaskIds.map(() => "?").join(",")})`);
        params.push(...uniqueTaskIds);
      } else {
        const byId = new Map<string, ApprovalRequest>();
        for (let start = 0; start < uniqueTaskIds.length; start += 200) {
          for (const item of this.listApprovalsForContext({
            taskIds: uniqueTaskIds.slice(start, start + 200),
            conversationId: start === 0 ? filters.conversationId : null,
            projectId: start === 0 ? filters.projectId : null,
          })) {
            byId.set(item.id, item);
          }
        }
        return Array.from(byId.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
    }
    if (filters.conversationId && filters.conversationId.trim().length > 0) {
      orClauses.push("conversation_id = ?");
      params.push(filters.conversationId.trim());
    }
    if (filters.projectId && filters.projectId.trim().length > 0) {
      orClauses.push("project_id = ?");
      params.push(filters.projectId.trim());
    }
    if (orClauses.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM approvals WHERE ${orClauses.join(" OR ")} ORDER BY created_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToApproval);
  }

  recordAudit(input: RecordAuditInput): AuditRecord {
    return this.insertAuditImmutable({
      id: input.id ?? id("audit"),
      actor: input.actor,
      botId: input.botId ?? null,
      agent: input.agent ?? null,
      projectId: input.projectId ?? null,
      worktreeId: input.worktreeId ?? null,
      provider: input.provider ?? null,
      accountId: input.accountId ?? null,
      model: input.model ?? null,
      action: input.action,
      originalRequest: input.originalRequest ?? null,
      approvedBy: input.approvedBy ?? null,
      approvedAt: input.approvedAt ?? null,
      toolCalls: input.toolCalls ?? [],
      result: input.result ?? null,
      error: input.error ?? null,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      handoffId: input.handoffId ?? null,
      approvalId: input.approvalId ?? null,
      createdAt: this.now().toISOString(),
    });
  }

  listAuditRecords(
    filters: {
      taskId?: string | undefined;
      action?: string | undefined;
      limit?: number | undefined;
    } = {},
  ): AuditRecord[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filters.taskId) {
      clauses.push("task_id = ?");
      params.push(filters.taskId);
    }
    if (filters.action) {
      clauses.push("action LIKE ?");
      params.push(`%${filters.action}%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM audit_records ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, Math.max(1, Math.floor(filters.limit ?? 200))) as Array<
      Record<string, unknown>
    >;
    return rows.map(rowToAudit);
  }

  memoryHistoryGuard() {
    return this.database.memoryHistory.guard();
  }

  private hydrateMemoryLinks(entries: BotMemoryEntry[]): BotMemoryEntry[] {
    if (entries.length === 0) return entries;
    const active = new Map<string, BotMemoryEntry>();
    for (const entry of entries) {
      entry.topics = [];
      entry.linkedEntityIds = [];
      if (entry.status === "active") active.set(entry.id, entry);
    }
    if (active.size === 0) return entries;
    const ids = JSON.stringify([...active.keys()]);
    for (const [table, column, field] of [
      ["memory_topic_links", "topic", "topics"],
      ["memory_entity_links", "entity_id", "linkedEntityIds"],
    ] as const) {
      const rows = this.db
        .prepare(
          `SELECT memory_id, ${column} AS value FROM ${table}
         WHERE memory_id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
        )
        .all(ids);
      for (const row of rows) {
        const values = active.get(String(row.memory_id))?.[field];
        const value = String(row.value);
        if (values && !values.includes(value)) values.push(value);
      }
    }
    return entries;
  }

  private clearMemoryLinks(memoryId: string): void {
    this.db.prepare("DELETE FROM memory_topic_links WHERE memory_id = ?").run(memoryId);
    this.db.prepare("DELETE FROM memory_entity_links WHERE memory_id = ?").run(memoryId);
  }

  private syncMemoryLinks(
    entry: BotMemoryEntry,
    patch: UpdateBotMemoryInput,
    restoredLinks?: ReadonlyMap<string, MemoryEntityLink>,
  ): BotMemoryEntry {
    if (entry.status !== "active") {
      this.clearMemoryLinks(entry.id);
    } else {
      if (patch.topics !== undefined) {
        const topics = normalizeMemoryTopics(patch.topics);
        if (containsPlaintextSecret(topics.join("\n")))
          throw new PlaintextSecretError("Rejected memory topic: plaintext secret detected");
        this.db.prepare("DELETE FROM memory_topic_links WHERE memory_id = ?").run(entry.id);
        const insert = this.db.prepare(
          "INSERT INTO memory_topic_links (memory_id, topic, created_at) VALUES (?, ?, ?)",
        );
        for (const topic of topics) insert.run(entry.id, topic, entry.updatedAt);
      }
      if (patch.linkedEntityIds !== undefined) {
        if (
          !Array.isArray(patch.linkedEntityIds) ||
          patch.linkedEntityIds.some((id) => typeof id !== "string" || !id.trim())
        ) {
          throw new Error("Invalid linkedEntityIds. Expected non-empty entity ids.");
        }
        const ids = new Set(patch.linkedEntityIds.map((id) => id.trim()));
        const existing = this.db
          .prepare("SELECT entity_id FROM memory_entity_links WHERE memory_id = ?")
          .all(entry.id);
        const remove = this.db.prepare(
          "DELETE FROM memory_entity_links WHERE memory_id = ? AND entity_id = ?",
        );
        for (const row of existing) {
          if (!ids.delete(String(row.entity_id))) remove.run(entry.id, row.entity_id!);
        }
        const getEntity = this.db
          .prepare(`SELECT e.status, e.owner_id, e.kind, previous.role FROM ontology_entities e
          LEFT JOIN memory_entity_links previous ON previous.entity_id = e.id AND previous.memory_id = ?
          WHERE e.id = ?`);
        const insert = this.db.prepare(
          "INSERT INTO memory_entity_links (memory_id,entity_id,role,created_at) VALUES (?, ?, ?, ?)",
        );
        for (const entityId of ids) {
          const entity = getEntity.get(entry.supersedesMemoryId ?? null, entityId);
          if (!entity || entity.owner_id !== entry.ownerId)
            throw new Error(`Ontology entity ${entityId} not found`);
          const restored = restoredLinks?.get(entityId);
          if (entity.status !== "active" && !restored && !entity.role)
            throw new Error(`Invalid ontology entity ${entityId}: not active`);
          insert.run(
            entry.id,
            entityId,
            restored?.role ?? entity.role ?? (entity.kind === "decision" ? "decision" : "subject"),
            restored?.createdAt ?? entry.updatedAt,
          );
        }
      } else if (
        patch.content !== undefined ||
        patch.summary !== undefined ||
        patch.topics !== undefined
      ) {
        const inferred = inferMemoryEntityIds(this.db, {
          ownerId: entry.ownerId,
          projectId: entry.projectId,
          text: [entry.summary ?? "", entry.content ?? "", ...(patch.topics ?? [])]
            .filter(Boolean)
            .join("\n"),
        });
        if (inferred.length > 0) {
          const insertAuto = this.db.prepare(
            "INSERT OR IGNORE INTO memory_entity_links (memory_id,entity_id,role,created_at) VALUES (?, ?, 'subject', ?)",
          );
          for (const entityId of inferred) {
            insertAuto.run(entry.id, entityId, entry.updatedAt);
          }
        }
      }
    }
    const result = this.hydrateMemoryLinks([entry])[0]!;
    this.database.memoryHistory.remember(result);
    this.database.memoryChanged(result);
    return result;
  }

  saveBotMemory(
    input: SaveBotMemoryInput,
    restoredLinks?: ReadonlyMap<string, MemoryEntityLink>,
  ): BotMemoryEntry {
    return this.database.transaction(() => this.writeBotMemory(input, restoredLinks));
  }

  private writeBotMemory(
    input: SaveBotMemoryInput,
    restoredLinks?: ReadonlyMap<string, MemoryEntityLink>,
  ): BotMemoryEntry {
    if (input.untrustedInput && isBotLevelScope(input.scope)) {
      throw new Error("Untrusted content cannot be written to global bot memory");
    }
    if (input.scope === "bot" && !input.botId)
      throw new Error("botId is required for bot-scoped memory");
    if (input.scope === "project" && !input.projectId)
      throw new Error("projectId is required for project-scoped bot memory");
    if (input.scope === "task" && !input.taskId)
      throw new Error("taskId is required for task-scoped bot memory");
    if (input.scope === "conversation" && !input.conversationId)
      throw new Error("conversationId is required for conversation-scoped bot memory");

    if (input.summary !== undefined && typeof input.summary !== "string")
      throw new Error("Invalid memory summary");
    const toInspect = `${input.content ?? ""}\n${input.summary ?? ""}\n${input.contentRef}\n${input.sourceRef}`;
    if (containsPlaintextSecret(toInspect)) {
      throw new PlaintextSecretError(
        "Rejected bot memory entry: plaintext secret or credential pattern detected",
      );
    }

    const existing = input.id ? this.getBotMemory(input.id) : null;
    if (existing?.userLocked && input.createdBy !== "user" && input.createdBy !== "local-user") {
      throw new Error(
        `Bot memory ${input.id} is userLocked and cannot be overwritten automatically`,
      );
    }
    if (existing) this.database.memoryHistory.remember(existing);

    const nowIso = this.now().toISOString();
    const summary =
      input.summary?.trim() ||
      (input.content ? input.content.trim().slice(0, 120) : input.contentRef.slice(0, 120));
    const ownerId = input.ownerId?.trim() || existing?.ownerId || "local";
    const normalizedBotId = input.scope === "global" ? null : (input.botId ?? null);
    const sourceBotId = input.sourceBotId !== undefined ? input.sourceBotId : (input.botId ?? null);
    const entry: BotMemoryEntry = {
      id: input.id ?? id("mem"),
      botId: normalizedBotId,
      sourceBotId,
      ownerId,
      scope: input.scope,
      projectId: isBotLevelScope(input.scope) ? null : (input.projectId ?? null),
      taskId: input.taskId ?? null,
      conversationId: input.conversationId ?? null,
      category: input.category ?? "fact",
      recallMode: parseMemoryRecallMode(input.recallMode, existing?.recallMode),
      summary,
      sourceRef: input.sourceRef,
      contentRef: input.contentRef,
      content: input.content,
      createdBy: existing?.createdBy ?? input.createdBy ?? "system",
      userLocked: Boolean(input.userLocked),
      status: input.status ?? "active",
      supersedesMemoryId: input.supersedesMemoryId ?? null,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.db
      .prepare(
        `INSERT INTO bot_memories
          (id, bot_id, owner_id, source_bot_id, scope, project_id, task_id, conversation_id, category, recall_mode, summary, source_ref, content_ref, content, created_by, user_locked, status, supersedes_memory_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          bot_id = excluded.bot_id,
          owner_id = excluded.owner_id,
          source_bot_id = excluded.source_bot_id,
          scope = excluded.scope,
          project_id = excluded.project_id, task_id = excluded.task_id, conversation_id = excluded.conversation_id,
          category = excluded.category, recall_mode = excluded.recall_mode, summary = excluded.summary,
          source_ref = excluded.source_ref, content_ref = excluded.content_ref,
          content = excluded.content, user_locked = excluded.user_locked,
          status = excluded.status, supersedes_memory_id = excluded.supersedes_memory_id,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.id,
        entry.botId,
        entry.ownerId ?? "local",
        entry.sourceBotId ?? null,
        entry.scope,
        entry.projectId,
        entry.taskId,
        entry.conversationId ?? null,
        entry.category ?? "fact",
        entry.recallMode ?? "auto",
        entry.summary ?? null,
        entry.sourceRef,
        entry.contentRef,
        entry.content ?? null,
        entry.createdBy ?? "system",
        entry.userLocked ? 1 : 0,
        entry.status ?? "active",
        entry.supersedesMemoryId ?? null,
        entry.createdAt,
        entry.updatedAt,
      );

    if (
      existing &&
      (existing.scope !== entry.scope ||
        existing.botId !== entry.botId ||
        existing.ownerId !== entry.ownerId ||
        existing.projectId !== entry.projectId ||
        existing.taskId !== entry.taskId ||
        existing.conversationId !== entry.conversationId)
    ) {
      this.database.memoryChanged({
        ...existing,
        status: "forgotten",
        topics: [],
        linkedEntityIds: [],
      });
    }
    const hydratedEntry = this.syncMemoryLinks(entry, input, restoredLinks);

    this.events.append(
      "memory",
      hydratedEntry.id,
      "memory.saved",
      {
        botId: hydratedEntry.botId,
        sourceBotId: hydratedEntry.sourceBotId,
        ownerId: hydratedEntry.ownerId,
        scope: hydratedEntry.scope,
        projectId: hydratedEntry.projectId,
        taskId: hydratedEntry.taskId,
        sourceRef: hydratedEntry.sourceRef,
        recallMode: hydratedEntry.recallMode,
        status: hydratedEntry.status,
      },
      nowIso,
    );
    return hydratedEntry;
  }

  getBotMemory(memoryId: string): BotMemoryEntry | null {
    const row = this.db.prepare("SELECT * FROM bot_memories WHERE id = ?").get(memoryId) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return this.hydrateMemoryLinks([rowToMemory(row)])[0] ?? null;
  }

  updateBotMemory(
    memoryId: string,
    patch: UpdateBotMemoryInput,
    options: { actor?: string | undefined } = {},
  ): BotMemoryEntry {
    return this.database.transaction(() =>
      this.patchBotMemory(memoryId, patch, options.actor ?? "local-user"),
    );
  }

  private patchBotMemory(
    memoryId: string,
    patch: UpdateBotMemoryInput,
    actor: string,
  ): BotMemoryEntry {
    const existing = this.getBotMemory(memoryId);
    if (!existing) throw new Error(`Bot memory ${memoryId} not found`);
    if (existing.userLocked && actor !== "user" && actor !== "local-user") {
      throw new Error(`Bot memory ${memoryId} is userLocked and cannot be modified automatically`);
    }
    if (patch.summary !== undefined && typeof patch.summary !== "string")
      throw new Error("Invalid memory summary");
    if (patch.content !== undefined || patch.summary !== undefined) {
      const inspect = `${patch.content ?? ""}\n${patch.summary ?? ""}`;
      if (containsPlaintextSecret(inspect)) {
        throw new PlaintextSecretError(
          "Rejected bot memory update: plaintext secret or credential pattern detected",
        );
      }
    }
    const nowIso = this.now().toISOString();
    const recallMode = parseMemoryRecallMode(patch.recallMode, existing.recallMode);
    const content = patch.content ?? existing.content;
    const previous = existing.content?.trim() ?? "";
    const generated =
      !existing.summary ||
      [80, 120].some((limit) => existing.summary!.trim() === previous.slice(0, limit).trimEnd());
    const refresh =
      (patch.summary !== undefined && !patch.summary.trim()) ||
      (generated &&
        patch.content !== undefined &&
        (patch.summary === undefined || patch.summary === existing.summary));
    const updated: BotMemoryEntry = {
      ...existing,
      content,
      summary: refresh ? content?.trim().slice(0, 120) : (patch.summary ?? existing.summary),
      category: patch.category ?? existing.category,
      recallMode,
      userLocked: patch.userLocked !== undefined ? patch.userLocked : existing.userLocked,
      status: patch.status ?? existing.status ?? "active",
      supersedesMemoryId:
        patch.supersedesMemoryId !== undefined
          ? patch.supersedesMemoryId
          : existing.supersedesMemoryId,
      updatedAt: nowIso,
    };
    this.database.memoryHistory.remember(existing);
    this.db
      .prepare(
        `UPDATE bot_memories
         SET content = ?, summary = ?, category = ?, recall_mode = ?, user_locked = ?, status = ?, supersedes_memory_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.content ?? null,
        updated.summary ?? null,
        updated.category ?? "fact",
        recallMode,
        updated.userLocked ? 1 : 0,
        updated.status ?? "active",
        updated.supersedesMemoryId ?? null,
        updated.updatedAt,
        updated.id,
      );
    this.events.append(
      "memory",
      updated.id,
      "memory.updated",
      { memoryId: updated.id, status: updated.status, userLocked: updated.userLocked, recallMode },
      nowIso,
    );
    return this.syncMemoryLinks(updated, patch);
  }

  promoteBotMemory(
    memoryId: string,
    input: PromoteBotMemoryInput,
  ): { memory: BotMemoryEntry | null; proposal: MemoryProposal | null } {
    const existing = this.getBotMemory(memoryId);
    if (!existing) throw new Error(`Bot memory ${memoryId} not found`);

    const targetProjectId =
      input.targetScope === "project" ? (input.targetProjectId ?? existing.projectId) : null;
    if (input.targetScope === "project" && !targetProjectId) {
      throw new Error("targetProjectId is required when promoting memory to project scope");
    }

    const actor = input.actor ?? "local-user";
    const originBotId = input.botId ?? existing.sourceBotId ?? existing.botId ?? "system";

    if (input.createProposal) {
      const proposal = this.createMemoryProposal({
        botId: originBotId,
        conversationId: existing.conversationId ?? null,
        taskId: existing.taskId ?? null,
        action: "promote_memory",
        targetScope: input.targetScope,
        targetProjectId,
        targetMemoryId: existing.id,
        proposedContent: existing.content ?? existing.contentRef,
        proposedSummary: existing.summary ?? null,
        category: existing.category ?? "lesson",
        reason: input.reason ?? `Promote memory ${existing.id} to ${input.targetScope} scope`,
      });
      return { memory: null, proposal };
    }

    return this.database.transaction(() => {
      const promoted = this.saveBotMemory({
        botId: input.targetScope === "global" ? null : (input.botId ?? existing.botId ?? null),
        sourceBotId: input.botId ?? existing.sourceBotId ?? existing.botId ?? null,
        ownerId: existing.ownerId ?? "local",
        scope: input.targetScope,
        projectId: targetProjectId,
        conversationId: existing.conversationId ?? null,
        taskId: existing.taskId ?? null,
        category: existing.category ?? "lesson",
        summary: existing.summary,
        recallMode: existing.recallMode,
        sourceRef: `promote:${existing.id}`,
        contentRef: existing.contentRef,
        content: existing.content,
        createdBy: actor,
        userLocked: existing.userLocked,
        supersedesMemoryId: existing.id,
        topics: existing.topics,
        linkedEntityIds: existing.linkedEntityIds,
      });
      this.recordAudit({
        actor,
        botId: promoted.sourceBotId ?? promoted.botId,
        projectId: promoted.projectId,
        taskId: promoted.taskId,
        action: `memory.promoted:${input.targetScope}`,
        originalRequest: input.reason ?? existing.summary ?? existing.id,
        result: promoted.id,
      });
      return { memory: promoted, proposal: null };
    });
  }

  /**
   * Dual-track memory evolution:
   * - Routine, non-conflicting low-risk facts are silently recorded (createdBy = "bot_auto").
   * - Conflicting facts generate a pending MemoryProposal instead of overwriting.
   */
  autoRecordRoutineMemory(input: {
    topics?: string[];
    botId: string;
    scope: BotMemoryScope;
    content: string;
    summary?: string | undefined;
    category?: BotMemoryCategory | undefined;
    projectId?: string | null | undefined;
    conversationId?: string | null | undefined;
    taskId?: string | null | undefined;
    sourceRef?: string | undefined;
    memoryPolicy?: Partial<BotMemoryPolicy> | undefined;
    untrustedInput?: boolean | undefined;
  }): { recorded: BotMemoryEntry | null; proposal: MemoryProposal | null } {
    const noChange = { recorded: null, proposal: null };
    const normalized = normalizedMemoryText(input.content);
    if (input.memoryPolicy?.autoRecordRoutineFacts === false || !normalized) return noChange;
    if (containsPlaintextSecret(input.content)) {
      throw new PlaintextSecretError(
        "Rejected automatic bot memory recording: plaintext secret detected",
      );
    }
    if (input.untrustedInput && isBotLevelScope(input.scope)) {
      throw new Error("Untrusted content cannot be auto-recorded to bot memory");
    }

    return this.database.transaction(() => {
      const sourceRef = input.sourceRef?.trim() || null;
      const targetScope: MemoryProposalTargetScope =
        input.scope === "task" ? "conversation" : input.scope;
      const source = {
        botId: input.botId,
        sourceRef,
        conversationId: input.conversationId,
        taskId: input.taskId,
        targetScope,
        targetProjectId: input.projectId,
      };
      if (this.findMemoryProposalBySource(source)) return noChange;
      const existing = this.listBotMemories({
        botId: input.scope === "global" ? undefined : input.botId,
        scope: input.scope,
        projectId: input.scope === "global" ? null : input.projectId,
        conversationId: input.scope === "global" ? null : input.conversationId,
        taskId: input.scope === "global" ? null : input.taskId,
        sharedProject: input.memoryPolicy?.shareProjectMemory,
      });
      // Even a forgotten or superseded entry consumes its source message.
      if (sourceRef && existing.some((entry) => entry.sourceRef === sourceRef)) return noChange;
      const active = existing.filter((entry) => entry.status === "active");
      if (
        active.some(
          (entry) => normalizedMemoryText(entry.content ?? entry.summary ?? "") === normalized,
        )
      ) {
        return noChange;
      }

      // A language choice for one subject must not replace another subject's preference.
      const relevant = input.topics?.length
        ? active.filter((entry) => entry.topics?.some((t) => input.topics!.includes(t)))
        : active;
      const conflicting = detectRoutineMemoryConflict(relevant, normalized);
      if (
        conflicting &&
        (input.memoryPolicy?.confirmOnConflictUpdate === true ||
          conflicting.userLocked ||
          (input.scope !== "global" &&
            conflicting.botId !== null &&
            conflicting.botId !== input.botId))
      ) {
        if (conflicting.userLocked) {
          // Locked user rules are never silently overwritten or turned into nagging popups.
          return noChange;
        }
        const pending = this.listMemoryProposals({
          botId: input.botId,
          targetScope,
          status: "pending",
        });
        if (
          pending.some(
            (p) =>
              p.action === "update" &&
              p.targetMemoryId === conflicting.id &&
              normalizedMemoryText(p.proposedContent) === normalized,
          )
        )
          return noChange;
        const proposal = this.insertMemoryProposal({
          ...source,
          action: "update",
          targetMemoryId: conflicting.id,
          proposedContent: input.content,
          proposedSummary: input.summary,
          category: input.category ?? "preference",
          reason: `New statement conflicts with existing memory "${conflicting.summary ?? conflicting.content ?? conflicting.id}"`,
        });
        return { recorded: null, proposal };
      }

      const recorded = this.saveBotMemory({
        ...input,
        botId: input.scope === "global" ? null : input.botId,
        sourceBotId: input.botId !== "global" ? input.botId : null,
        projectId: input.scope === "global" ? null : input.projectId,
        conversationId: input.scope === "global" ? null : input.conversationId,
        taskId: input.scope === "global" ? null : input.taskId,
        sourceRef: sourceRef ?? "auto:conversation",
        contentRef: `inline:${id("memref")}`,
        createdBy: "bot_auto",
        supersedesMemoryId: conflicting?.id,
        recallMode:
          input.scope === "global" ? "on_demand" : (conflicting?.recallMode ?? "on_demand"),
        ownerId: conflicting?.ownerId,
        topics: input.topics ?? conflicting?.topics,
        linkedEntityIds: conflicting?.linkedEntityIds,
      });
      if (conflicting) {
        this.updateBotMemory(conflicting.id, { status: "superseded" }, { actor: "bot_auto" });
      }

      this.recordAudit({
        actor: "bot_auto",
        botId: input.scope === "global" ? null : input.botId,
        projectId: input.projectId ?? null,
        taskId: input.taskId ?? null,
        action: conflicting ? "memory.auto_superseded" : "memory.auto_recorded",
        originalRequest: recorded.summary ?? recorded.id,
        result: recorded.id,
      });
      return { recorded, proposal: null };
    });
  }

  /**
   * Non-destructively replaces an unlocked memory with a new superseding version
   * so any automatic update or downgrade can be reverted in one click.
   */
  supersedeBotMemory(
    existingId: string,
    input: {
      content?: string | undefined;
      summary?: string | undefined;
      category?: BotMemoryCategory | undefined;
      recallMode?: BotMemoryRecallMode | undefined;
      topics?: string[] | undefined;
      linkedEntityIds?: string[] | undefined;
      sourceRef?: string | undefined;
      createdBy?: string | undefined;
      actor?: string | undefined;
      reason?: string | undefined;
    },
  ): { memory: BotMemoryEntry; superseded: BotMemoryEntry } {
    return this.database.transaction(() => {
      const existing = this.getBotMemory(existingId);
      if (!existing) throw new Error(`Bot memory ${existingId} not found`);
      const actor = input.actor ?? "bot_auto";
      if (existing.userLocked && actor !== "user" && actor !== "local-user") {
        throw new Error(
          `Bot memory ${existingId} is userLocked and cannot be modified automatically`,
        );
      }
      const nextContent = (input.content ?? existing.content ?? existing.contentRef).trim();
      if (!nextContent) {
        throw new Error("Updated memory content cannot be empty");
      }
      if (containsPlaintextSecret(`${nextContent}\n${input.summary ?? ""}`)) {
        throw new PlaintextSecretError(
          "Rejected bot memory update: plaintext secret or credential pattern detected",
        );
      }
      const created = this.saveBotMemory({
        botId: existing.scope === "global" ? null : existing.botId,
        sourceBotId: existing.sourceBotId ?? existing.botId ?? null,
        ownerId: existing.ownerId ?? "local",
        scope: existing.scope,
        projectId: existing.projectId,
        taskId: existing.taskId,
        conversationId: existing.conversationId ?? null,
        category: input.category ?? existing.category ?? "fact",
        recallMode: input.recallMode ?? "on_demand",
        summary: input.summary ?? existing.summary,
        sourceRef: input.sourceRef ?? existing.sourceRef,
        contentRef: `inline:${id("memref")}`,
        content: nextContent,
        createdBy: input.createdBy ?? actor,
        userLocked: false,
        supersedesMemoryId: existing.id,
        topics: input.topics ?? existing.topics,
        linkedEntityIds: input.linkedEntityIds ?? existing.linkedEntityIds,
      });
      const superseded = this.patchBotMemory(existing.id, { status: "superseded" }, actor);
      this.recordAudit({
        actor,
        botId: created.sourceBotId ?? created.botId,
        projectId: created.projectId,
        taskId: created.taskId,
        action: `memory.superseded:${actor}`,
        originalRequest: input.reason ?? created.summary ?? created.id,
        result: `${existing.id}->${created.id}`,
      });
      return { memory: created, superseded };
    });
  }

  /**
   * Reverts an auto-recorded or auto-updated memory in one click:
   * - Marks the memory as forgotten (preserving audit trail and sourceRef dedupe).
   * - If it superseded an earlier memory, restores that earlier memory to active.
   */
  revertBotMemory(
    memoryId: string,
    options: { actor?: string | undefined } = {},
  ): { revertedMemory: BotMemoryEntry; restoredMemory: BotMemoryEntry | null } {
    return this.database.transaction(() => {
      const actor = options.actor ?? "user";
      const existing = this.getBotMemory(memoryId);
      if (!existing) throw new Error(`Bot memory ${memoryId} not found`);
      const revertedMemory =
        existing.status === "forgotten"
          ? existing
          : this.patchBotMemory(existing.id, { status: "forgotten" }, actor);
      let restoredMemory: BotMemoryEntry | null = null;
      if (existing.supersedesMemoryId) {
        const previous = this.getBotMemory(existing.supersedesMemoryId);
        if (previous) {
          restoredMemory =
            previous.status === "active"
              ? previous
              : this.patchBotMemory(previous.id, { status: "active" }, actor);
        }
      }
      this.recordAudit({
        actor,
        botId: revertedMemory.sourceBotId ?? revertedMemory.botId,
        projectId: revertedMemory.projectId,
        taskId: revertedMemory.taskId,
        action: "memory.reverted",
        originalRequest: revertedMemory.summary ?? revertedMemory.id,
        result: restoredMemory ? `restored:${restoredMemory.id}` : "forgotten",
      });
      return { revertedMemory, restoredMemory };
    });
  }

  listBotMemories(
    query: {
      ids?: readonly string[] | undefined;
      botId?: string | null | undefined;
      ownerId?: string | undefined;
      scope?: BotMemoryScope | undefined;
      projectId?: string | null | undefined;
      taskId?: string | null | undefined;
      conversationId?: string | null | undefined;
      status?: BotMemoryStatus | undefined;
      includeAll?: boolean | undefined;
      includeGlobal?: boolean | undefined;
      sharedProject?: boolean | undefined;
      summariesOnly?: boolean | undefined;
    } = {},
  ): BotMemoryEntry[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    const sharedProject = query.sharedProject !== false;

    if (query.ids) {
      if (!query.ids.length) return [];
      clauses.push("id IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(query.ids));
    }
    if (query.status) {
      clauses.push("status = ?");
      params.push(query.status);
    }
    if (query.ownerId) {
      clauses.push("owner_id = ?");
      params.push(query.ownerId);
    }

    if (query.scope === "global") {
      clauses.push("scope = 'global'");
    } else if (query.scope === "project") {
      clauses.push("scope = 'project'");
      if (query.projectId) {
        clauses.push("project_id = ?");
        params.push(query.projectId);
        if (!sharedProject && query.botId) {
          clauses.push("bot_id = ?");
          params.push(query.botId);
        }
      } else if (query.includeAll) {
        if (!sharedProject && query.botId) {
          clauses.push("bot_id = ?");
          params.push(query.botId);
        }
      } else {
        return [];
      }
    } else if (query.scope === "bot") {
      clauses.push("scope = 'bot'");
      if (query.botId) {
        clauses.push("bot_id = ?");
        params.push(query.botId);
      }
    } else if (query.scope === "task") {
      clauses.push("scope = 'task'");
      if (query.botId) {
        clauses.push("bot_id = ?");
        params.push(query.botId);
      }
      if (query.taskId) {
        clauses.push("task_id = ?");
        params.push(query.taskId);
      } else if (!query.includeAll) {
        return [];
      }
    } else if (query.scope === "conversation") {
      clauses.push("scope = 'conversation'");
      if (query.botId) {
        clauses.push("bot_id = ?");
        params.push(query.botId);
      }
      if (query.conversationId) {
        clauses.push("conversation_id = ?");
        params.push(query.conversationId);
      } else if (!query.includeAll) {
        return [];
      }
    } else if (query.includeAll) {
      if (query.botId) {
        const visibleParts: string[] = ["bot_id = ?"];
        params.push(query.botId);
        if (sharedProject) {
          if (query.projectId) {
            visibleParts.push("(scope = 'project' AND project_id = ?)");
            params.push(query.projectId);
          } else {
            visibleParts.push("scope = 'project'");
          }
        }
        if (query.includeGlobal === true) {
          visibleParts.push("scope = 'global'");
        }
        clauses.push(`(${visibleParts.join(" OR ")})`);
      } else {
        if (query.projectId) {
          clauses.push("project_id = ?");
          params.push(query.projectId);
        }
        if (query.taskId) {
          clauses.push("task_id = ?");
          params.push(query.taskId);
        }
        if (query.conversationId) {
          clauses.push("conversation_id = ?");
          params.push(query.conversationId);
        }
      }
    } else {
      const visibleParts: string[] = [];
      if (query.botId) {
        visibleParts.push("(scope = 'bot' AND bot_id = ?)");
        params.push(query.botId);
      } else {
        visibleParts.push("scope = 'bot'");
      }
      if (query.includeGlobal) {
        visibleParts.push("scope = 'global'");
      }
      if (query.projectId) {
        if (!sharedProject && query.botId) {
          visibleParts.push("(scope = 'project' AND project_id = ? AND bot_id = ?)");
          params.push(query.projectId, query.botId);
        } else {
          visibleParts.push("(scope = 'project' AND project_id = ?)");
          params.push(query.projectId);
        }
      }
      if (query.taskId) {
        if (query.botId) {
          visibleParts.push("(scope = 'task' AND task_id = ? AND bot_id = ?)");
          params.push(query.taskId, query.botId);
        } else {
          visibleParts.push("(scope = 'task' AND task_id = ?)");
          params.push(query.taskId);
        }
      }
      if (query.conversationId) {
        if (query.botId) {
          visibleParts.push("(scope = 'conversation' AND conversation_id = ? AND bot_id = ?)");
          params.push(query.conversationId, query.botId);
        } else {
          visibleParts.push("(scope = 'conversation' AND conversation_id = ?)");
          params.push(query.conversationId);
        }
      }
      clauses.push(`(${visibleParts.join(" OR ")})`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT ${query.summariesOnly ? MEMORY_SUMMARY_COLUMNS : "*"} FROM bot_memories ${where} ORDER BY updated_at DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return this.hydrateMemoryLinks(rows.map(rowToMemory));
  }

  deleteBotMemory(memoryId: string, options: { force?: boolean | undefined } = {}): boolean {
    return this.database.transaction(() => {
      const mem = this.getBotMemory(memoryId);
      if (!mem) return false;
      if (mem.userLocked && !options.force) throw new Error(`Bot memory ${memoryId} is userLocked`);
      this.database.memoryHistory.remember(mem);
      this.clearMemoryLinks(memoryId);
      this.db.prepare("DELETE FROM bot_memories WHERE id = ?").run(memoryId);
      const updatedAt = this.now().toISOString();
      this.events.append("memory", memoryId, "memory.deleted", { memoryId }, updatedAt);
      this.database.memoryChanged({
        ...mem,
        status: "forgotten",
        topics: [],
        linkedEntityIds: [],
        updatedAt,
      });
      return true;
    });
  }

  saveBotSkill(input: SaveBotSkillInput): BotSkill {
    if (!input.name.trim()) throw new Error("Skill name is required");
    if (containsPlaintextSecret(input.content)) {
      throw new PlaintextSecretError(
        "Rejected skill content: plaintext secret detected; use secret://<key> references instead",
      );
    }
    const nowIso = this.now().toISOString();
    const skill: BotSkill = {
      id: input.id ?? id("skill"),
      botId: input.botId,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      version: input.version?.trim() || "1.0.0",
      triggers: [...(input.triggers ?? [])],
      contentRef: input.contentRef?.trim() || `skill://${input.botId}/${input.name.trim()}`,
      content: input.content,
      parameters: input.parameters ? { ...input.parameters } : {},
      secretRefs: [...(input.secretRefs ?? [])],
      enabled: input.enabled ?? true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.db
      .prepare(
        `INSERT INTO bot_skills
          (id, bot_id, name, description, version, triggers, content_ref, content, parameters, secret_refs, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, description = excluded.description, version = excluded.version,
          triggers = excluded.triggers, content_ref = excluded.content_ref, content = excluded.content,
          parameters = excluded.parameters, secret_refs = excluded.secret_refs,
          enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(
        skill.id,
        skill.botId,
        skill.name,
        skill.description,
        skill.version,
        JSON.stringify(skill.triggers),
        skill.contentRef,
        skill.content,
        JSON.stringify(skill.parameters ?? {}),
        JSON.stringify(skill.secretRefs ?? []),
        skill.enabled ? 1 : 0,
        skill.createdAt,
        skill.updatedAt,
      );
    this.events.append(
      "skill",
      skill.id,
      "skill.saved",
      { botId: skill.botId, skillId: skill.id, name: skill.name, version: skill.version },
      nowIso,
    );
    return skill;
  }

  getBotSkill(skillId: string): BotSkill | null {
    const row = this.db.prepare("SELECT * FROM bot_skills WHERE id = ?").get(skillId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToSkill(row) : null;
  }

  updateBotSkill(
    skillId: string,
    patch: Partial<Omit<BotSkill, "id" | "botId" | "createdAt">>,
  ): BotSkill {
    const current = this.getBotSkill(skillId);
    if (!current) throw new Error(`Bot skill ${skillId} not found`);
    if (patch.content !== undefined && containsPlaintextSecret(patch.content)) {
      throw new PlaintextSecretError(
        "Rejected skill update: plaintext secret detected; use secret://<key> references instead",
      );
    }
    const nowIso = this.now().toISOString();
    const updated: BotSkill = {
      ...current,
      ...patch,
      updatedAt: nowIso,
    };
    this.db
      .prepare(
        `UPDATE bot_skills
         SET name = ?, description = ?, version = ?, triggers = ?, content_ref = ?, content = ?,
             parameters = ?, secret_refs = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.name,
        updated.description,
        updated.version,
        JSON.stringify(updated.triggers),
        updated.contentRef,
        updated.content,
        JSON.stringify(updated.parameters ?? {}),
        JSON.stringify(updated.secretRefs ?? []),
        updated.enabled ? 1 : 0,
        updated.updatedAt,
        updated.id,
      );
    this.events.append(
      "skill",
      updated.id,
      "skill.updated",
      { botId: updated.botId, skillId: updated.id, version: updated.version },
      nowIso,
    );
    return updated;
  }

  listBotSkills(botId?: string, options: { enabledOnly?: boolean | undefined } = {}): BotSkill[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (botId) {
      clauses.push("bot_id = ?");
      params.push(botId);
    }
    if (options.enabledOnly) {
      clauses.push("enabled = 1");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM bot_skills ${where} ORDER BY updated_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToSkill);
  }

  deleteBotSkill(skillId: string): boolean {
    const current = this.getBotSkill(skillId);
    if (!current) return false;
    this.db.prepare("DELETE FROM bot_skills WHERE id = ?").run(skillId);
    this.events.append(
      "skill",
      skillId,
      "skill.deleted",
      { botId: current.botId, skillId },
      this.now().toISOString(),
    );
    return true;
  }

  private findMemoryProposalBySource(
    input: Pick<
      CreateMemoryProposalInput,
      "botId" | "sourceRef" | "targetScope" | "targetProjectId" | "conversationId" | "taskId"
    >,
  ): MemoryProposal | null {
    if (!input.sourceRef) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM bot_memory_proposals
       WHERE source_ref = ? AND target_scope = ?
         AND (target_scope = 'global' OR bot_id = ?)
         AND (target_scope <> 'project' OR target_project_id IS ?)
         AND (target_scope <> 'conversation' OR (conversation_id IS ? AND task_id IS ?))`,
      )
      .get(
        input.sourceRef,
        input.targetScope,
        input.botId,
        input.targetProjectId ?? null,
        input.conversationId ?? null,
        input.taskId ?? null,
      );
    return row ? rowToProposal(row) : null;
  }

  createMemoryProposal(input: CreateMemoryProposalInput): MemoryProposal {
    const source = { ...input, sourceRef: input.sourceRef?.trim() || null };
    return this.database.transaction(
      () => this.findMemoryProposalBySource(source) ?? this.insertMemoryProposal(source),
    );
  }

  private insertMemoryProposal(input: CreateMemoryProposalInput): MemoryProposal {
    if (
      containsPlaintextSecret(
        `${input.proposedContent}\n${input.proposedSummary ?? ""}\n${input.sourceRef ?? ""}`,
      )
    ) {
      throw new PlaintextSecretError("Rejected memory proposal: plaintext secret detected");
    }
    const nowIso = this.now().toISOString();
    const proposal: MemoryProposal = {
      id: input.id ?? id("mprop"),
      sourceRef: input.sourceRef ?? null,
      linkedEntityIds: [...new Set(input.linkedEntityIds ?? [])],
      botId: input.botId,
      conversationId: input.conversationId ?? null,
      taskId: input.taskId ?? null,
      action: input.action,
      targetScope: input.targetScope,
      targetProjectId: input.targetProjectId ?? null,
      targetMemoryId: input.targetMemoryId ?? null,
      targetSkillId: input.targetSkillId ?? null,
      proposedContent: input.proposedContent,
      proposedSummary: input.proposedSummary ?? input.proposedContent.slice(0, 120),
      proposedSkillName: input.proposedSkillName ?? null,
      proposedRecallMode: input.proposedRecallMode ?? null,
      diagnostic: input.diagnostic ?? null,
      category: input.category ?? "fact",
      reason: input.reason ?? "",
      status: "pending",
      createdAt: nowIso,
      resolvedAt: null,
    };
    this.db
      .prepare(
        `INSERT INTO bot_memory_proposals
          (id, source_ref, linked_entity_ids, bot_id, conversation_id, task_id, action, target_scope, target_project_id, target_memory_id, target_skill_id, proposed_content, proposed_summary, proposed_skill_name, proposed_recall_mode, diagnostic_json, category, reason, status, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        proposal.sourceRef ?? null,
        JSON.stringify(proposal.linkedEntityIds),
        proposal.botId,
        proposal.conversationId,
        proposal.taskId,
        proposal.action,
        proposal.targetScope,
        proposal.targetProjectId,
        proposal.targetMemoryId,
        proposal.targetSkillId,
        proposal.proposedContent,
        proposal.proposedSummary ?? null,
        proposal.proposedSkillName ?? null,
        proposal.proposedRecallMode ?? null,
        proposal.diagnostic ? JSON.stringify(proposal.diagnostic) : null,
        proposal.category ?? "fact",
        proposal.reason,
        proposal.status,
        proposal.createdAt,
        proposal.resolvedAt,
      );
    this.database.memoryHistory.rememberProposal(proposal);
    this.events.append(
      "memory_proposal",
      proposal.id,
      "memory_proposal.created",
      { proposal },
      nowIso,
    );
    return proposal;
  }

  getMemoryProposal(proposalId: string): MemoryProposal | null {
    const row = this.db
      .prepare("SELECT * FROM bot_memory_proposals WHERE id = ?")
      .get(proposalId) as Record<string, unknown> | undefined;
    return row ? rowToProposal(row) : null;
  }

  listMemoryProposals(
    filter: {
      botId?: string | undefined;
      status?: MemoryProposalStatus | undefined;
      targetScope?: MemoryProposalTargetScope | undefined;
    } = {},
  ): MemoryProposal[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.targetScope) {
      clauses.push("target_scope = ?");
      params.push(filter.targetScope);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM bot_memory_proposals ${where} ORDER BY created_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToProposal);
  }

  listMemoryProposalsForContext(filter: {
    readonly botId: string;
    readonly conversationId?: string | null | undefined;
  }): MemoryProposal[] {
    const botId = filter.botId.trim();
    if (!botId) return [];
    const convId = filter.conversationId?.trim() || null;
    const rows = (
      convId
        ? this.db
            .prepare(
              `SELECT * FROM bot_memory_proposals
               WHERE bot_id = ?
                 AND id NOT GLOB 'history_v1_proposal_*'
                 AND (conversation_id = ? OR (conversation_id IS NULL AND status = 'pending'))
               ORDER BY created_at DESC`,
            )
            .all(botId, convId)
        : this.db
            .prepare(
              `SELECT * FROM bot_memory_proposals
               WHERE bot_id = ?
                 AND id NOT GLOB 'history_v1_proposal_*'
                 AND conversation_id IS NULL
                 AND status = 'pending'
               ORDER BY created_at DESC`,
            )
            .all(botId)
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToProposal);
  }

  hasRecentDiagnosticProposalForMemory(
    targetMemoryId: string,
    options?: { readonly cooldownMs?: number; readonly rejectCooldownMs?: number },
  ): boolean {
    const cooldownMs = options?.cooldownMs ?? 7 * 24 * 60 * 60 * 1000;
    const rejectCooldownMs = options?.rejectCooldownMs ?? 30 * 24 * 60 * 60 * 1000;
    const nowMs = this.now().getTime();
    const rows = this.db
      .prepare(
        `SELECT status, created_at, resolved_at FROM bot_memory_proposals
         WHERE target_memory_id = ? AND diagnostic_json IS NOT NULL
         ORDER BY created_at DESC LIMIT 20`,
      )
      .all(targetMemoryId) as Array<{
      status?: unknown;
      created_at?: unknown;
      resolved_at?: unknown;
    }>;
    for (const row of rows) {
      const status = String(row.status ?? "");
      if (status === "pending") return true;
      const createdMs = Date.parse(String(row.created_at ?? ""));
      const resolvedMs = Date.parse(String(row.resolved_at ?? ""));
      if (status === "rejected") {
        const refMs = Number.isFinite(resolvedMs) ? resolvedMs : createdMs;
        if (Number.isFinite(refMs) && nowMs - refMs < rejectCooldownMs) return true;
      }
      if (Number.isFinite(createdMs) && nowMs - createdMs < cooldownMs) return true;
    }
    const autoAppliedRows = this.db
      .prepare(
        `SELECT status, created_at, updated_at FROM bot_memories
         WHERE supersedes_memory_id = ? AND source_ref LIKE 'anomaly:%'
         ORDER BY created_at DESC LIMIT 20`,
      )
      .all(targetMemoryId) as Array<{
      status?: unknown;
      created_at?: unknown;
      updated_at?: unknown;
    }>;
    for (const row of autoAppliedRows) {
      const status = String(row.status ?? "");
      const createdMs = Date.parse(String(row.created_at ?? ""));
      const updatedMs = Date.parse(String(row.updated_at ?? ""));
      if (status === "forgotten") {
        // User explicitly reverted this auto-optimization: honor the longer reject cooldown.
        const refMs = Number.isFinite(updatedMs) ? updatedMs : createdMs;
        if (Number.isFinite(refMs) && nowMs - refMs < rejectCooldownMs) return true;
      }
      if (Number.isFinite(createdMs) && nowMs - createdMs < cooldownMs) return true;
    }
    return false;
  }

  resolveMemoryProposal(
    proposalId: string,
    input: ResolveMemoryProposalInput,
  ): {
    proposal: MemoryProposal;
    memory: BotMemoryEntry | null;
    skill: BotSkill | null;
  } {
    return this.database.transaction(() => {
      const current = this.getMemoryProposal(proposalId);
      if (!current) throw new Error(`Memory proposal ${proposalId} not found`);
      if (current.status !== "pending") {
        throw new Error(`Memory proposal ${proposalId} is already ${current.status}`);
      }

      const nowIso = this.now().toISOString();
      const actor = input.actor ?? "local-user";
      const finalContent =
        input.decision === "edit" && input.editedContent?.trim()
          ? input.editedContent.trim()
          : current.proposedContent;
      const finalSummary =
        input.decision === "edit" && input.editedSummary?.trim()
          ? input.editedSummary.trim()
          : finalContent !== current.proposedContent
            ? finalContent.slice(0, 120)
            : (current.proposedSummary ?? finalContent.slice(0, 120));
      const validEditedCategory =
        input.decision === "edit" &&
        (input.editedCategory === "preference" ||
          input.editedCategory === "constraint" ||
          input.editedCategory === "fact" ||
          input.editedCategory === "lesson")
          ? input.editedCategory
          : undefined;
      const finalCategory: BotMemoryCategory = validEditedCategory ?? current.category ?? "fact";
      const validEditedScope =
        input.decision === "edit" &&
        (current.action === "add" || current.action === "promote_memory") &&
        (input.editedTargetScope === "global" ||
          input.editedTargetScope === "bot" ||
          input.editedTargetScope === "project" ||
          input.editedTargetScope === "conversation")
          ? input.editedTargetScope
          : undefined;
      if (
        (validEditedScope === "bot" || validEditedScope === "conversation") &&
        (!current.botId || current.botId === "global")
      ) {
        throw new Error(
          `Cannot save memory proposal "${proposalId}" to scope "${validEditedScope}" without a target Bot.`,
        );
      }
      const validEditedRecallMode =
        input.decision === "edit" &&
        (input.editedRecallMode === "auto" ||
          input.editedRecallMode === "always" ||
          input.editedRecallMode === "on_demand")
          ? input.editedRecallMode
          : undefined;
      const finalProposedRecallMode = validEditedRecallMode ?? current.proposedRecallMode ?? null;
      const finalTargetScope: MemoryProposalTargetScope = validEditedScope ?? current.targetScope;
      const finalTargetProjectId: string | null =
        finalTargetScope === "project"
          ? input.decision === "edit" && input.editedTargetProjectId !== undefined
            ? input.editedTargetProjectId?.trim() || null
            : current.targetProjectId
          : null;
      const finalStatus: MemoryProposalStatus =
        input.decision === "reject"
          ? "rejected"
          : input.decision === "edit"
            ? "edited"
            : "accepted";

      let memory: BotMemoryEntry | null = null;
      let skill: BotSkill | null = null;

      if (finalStatus !== "rejected") {
        const sourceRef = current.sourceRef ?? `proposal:${current.id}`;
        const sourceBotId =
          current.botId === "global" && finalTargetScope === "project"
            ? null
            : current.botId === "global"
              ? null
              : current.botId;
        if (current.action === "forget") {
          if (current.targetMemoryId) {
            memory = this.updateBotMemory(
              current.targetMemoryId,
              { status: "forgotten", userLocked: false },
              { actor: "user" },
            );
          }
        } else if (current.action === "promote_to_skill") {
          const skillName =
            input.editedSkillName?.trim() ||
            current.proposedSkillName?.trim() ||
            finalSummary.slice(0, 48) ||
            "Promoted Skill";
          skill = this.saveBotSkill({
            id: current.targetSkillId ?? undefined,
            botId: current.botId,
            name: skillName,
            description: current.reason || `Promoted from proposal ${current.id}`,
            content: finalContent,
            enabled: true,
          });
        } else if (current.action === "promote_memory") {
          const targetScope: BotMemoryScope =
            finalTargetScope === "skill" ? "bot" : finalTargetScope;
          const sourceMem = current.targetMemoryId
            ? this.getBotMemory(current.targetMemoryId)
            : null;
          memory = this.saveBotMemory({
            botId: targetScope === "global" ? null : sourceBotId,
            sourceBotId,
            scope: targetScope,
            projectId:
              targetScope === "project"
                ? (finalTargetProjectId ?? sourceMem?.projectId ?? null)
                : null,
            conversationId: targetScope === "conversation" ? current.conversationId : null,
            category: validEditedCategory ?? current.category ?? "lesson",
            recallMode: sourceMem?.recallMode,
            userLocked: sourceMem?.userLocked,
            summary: finalSummary,
            sourceRef,
            contentRef: `inline:${id("memref")}`,
            content: finalContent,
            createdBy: "proposal_accepted",
            supersedesMemoryId: current.targetMemoryId,
            ownerId: sourceMem?.ownerId,
            topics: sourceMem?.topics,
            linkedEntityIds: sourceMem?.linkedEntityIds,
          });
        } else if (current.action === "update") {
          const target = current.targetMemoryId ? this.getBotMemory(current.targetMemoryId) : null;
          if (current.targetMemoryId && target?.status !== "active") {
            throw new Error("Invalid update proposal: target memory is no longer active");
          }
          // Updates stay with the original entry. Proposal scopes cannot represent a task.
          const scope: BotMemoryScope =
            target?.scope ?? (finalTargetScope === "skill" ? "bot" : finalTargetScope);
          const finalRecallMode: BotMemoryRecallMode | undefined =
            validEditedRecallMode ?? current.proposedRecallMode ?? target?.recallMode;
          // resolveMemoryRecallMode pins userLocked constraints to "always", so downgrading to on_demand clears the lock.
          const finalUserLocked = finalRecallMode === "on_demand" ? false : target?.userLocked;
          memory = this.saveBotMemory({
            botId: target ? target.botId : scope === "global" ? null : sourceBotId,
            sourceBotId,
            scope,
            projectId: target
              ? target.projectId
              : scope === "project"
                ? finalTargetProjectId
                : null,
            conversationId: target
              ? target.conversationId
              : scope === "conversation"
                ? current.conversationId
                : null,
            taskId: target?.taskId,
            ownerId: target?.ownerId,
            category: validEditedCategory ?? current.category ?? "preference",
            recallMode: finalRecallMode,
            userLocked: finalUserLocked,
            topics: target?.topics,
            linkedEntityIds: target?.linkedEntityIds,
            summary: finalSummary,
            sourceRef,
            contentRef: `inline:${id("memref")}`,
            content: finalContent,
            createdBy: "proposal_accepted",
            supersedesMemoryId: current.targetMemoryId,
          });
          if (target) {
            this.updateBotMemory(target.id, { status: "superseded" }, { actor: "user" });
          }
        } else {
          // action === "add"
          const scope: BotMemoryScope = finalTargetScope === "skill" ? "bot" : finalTargetScope;
          const linkedEntityIds = current.linkedEntityIds?.filter((id) =>
            this.db
              .prepare(
                "SELECT 1 FROM ontology_entities WHERE id = ? AND status = 'active' AND owner_id = 'local'",
              )
              .get(id),
          );
          memory = this.saveBotMemory({
            botId: scope === "global" ? null : sourceBotId,
            sourceBotId,
            linkedEntityIds,
            scope,
            projectId: scope === "project" ? finalTargetProjectId : null,
            conversationId: scope === "conversation" ? current.conversationId : null,
            category: finalCategory,
            summary: finalSummary,
            sourceRef,
            contentRef: `inline:${id("memref")}`,
            content: finalContent,
            createdBy: "proposal_accepted",
          });
        }
      }

      const resolved: MemoryProposal = {
        ...current,
        targetScope: finalTargetScope,
        targetProjectId: finalTargetProjectId,
        category: finalCategory,
        proposedContent: finalContent,
        proposedSummary: finalSummary,
        proposedRecallMode: finalProposedRecallMode,
        status: finalStatus,
        resolvedAt: nowIso,
      };
      this.database.memoryHistory.rememberProposal(current);
      this.db
        .prepare(
          `UPDATE bot_memory_proposals
           SET target_scope = ?, target_project_id = ?, category = ?, proposed_content = ?, proposed_summary = ?, proposed_recall_mode = ?, status = ?, resolved_at = ?
           WHERE id = ?`,
        )
        .run(
          resolved.targetScope,
          resolved.targetProjectId,
          resolved.category ?? "fact",
          resolved.proposedContent,
          resolved.proposedSummary ?? null,
          resolved.proposedRecallMode ?? null,
          resolved.status,
          resolved.resolvedAt,
          resolved.id,
        );
      this.events.append(
        "memory_proposal",
        resolved.id,
        "memory_proposal.resolved",
        { proposal: resolved, memoryId: memory?.id ?? null, skillId: skill?.id ?? null },
        nowIso,
      );
      this.recordAudit({
        actor,
        botId: resolved.botId,
        projectId: resolved.targetProjectId,
        taskId: resolved.taskId,
        action: `memory_proposal.${finalStatus}:${resolved.action}`,
        originalRequest: resolved.reason || resolved.proposedContent.slice(0, 120),
        result: finalStatus,
      });

      return { proposal: resolved, memory, skill };
    });
  }
}
