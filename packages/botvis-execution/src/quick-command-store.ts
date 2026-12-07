// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import { parseJson, type BotvisDatabase } from "./projection-db.ts";

export type QuickCommandScope = "project" | "bot";

export type QuickCommandCategory = "dev" | "test" | "build" | "lint" | "deploy" | "ops" | "custom";

export type QuickCommandSource = "ai_confirmed" | "manual" | "imported_t3_json";

export type QuickCommandRunStatus = "running" | "succeeded" | "failed" | "stopped";

export type QuickCommandTriggeredBy = "user" | "bot_ui" | "project_ui";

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
  triggeredBy: QuickCommandTriggeredBy;
}

export interface ListQuickCommandsFilter {
  scope?: QuickCommandScope | undefined;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  botId?: string | null | undefined;
  managedProjectIds?: readonly string[] | undefined;
  query?: string | null | undefined;
  category?: QuickCommandCategory | null | undefined;
  runningOnly?: boolean | undefined;
}

export interface CreateQuickCommandInput {
  id?: string | undefined;
  scope: QuickCommandScope;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  botId?: string | null | undefined;
  name: string;
  description?: string | null | undefined;
  command: string;
  cwd?: string | null | undefined;
  category?: QuickCommandCategory | undefined;
  longRunning?: boolean | undefined;
  confirmBeforeRun?: boolean | undefined;
  source?: QuickCommandSource | undefined;
  sourceConversationId?: string | null | undefined;
  sourceThreadId?: string | null | undefined;
  pinned?: boolean | undefined;
  sortOrder?: number | undefined;
}

export type UpdateQuickCommandPatch = Partial<
  Pick<
    QuickCommand,
    | "projectId"
    | "workspaceRoot"
    | "botId"
    | "name"
    | "description"
    | "command"
    | "cwd"
    | "category"
    | "longRunning"
    | "confirmBeforeRun"
    | "source"
    | "sourceConversationId"
    | "sourceThreadId"
    | "pinned"
    | "sortOrder"
  >
>;

export interface CreateQuickCommandProposalInput {
  id?: string | undefined;
  scope: QuickCommandScope;
  botId?: string | null | undefined;
  conversationId?: string | null | undefined;
  threadId?: string | null | undefined;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  messageId?: string | null | undefined;
  reason?: string | null | undefined;
  items: readonly QuickCommandProposalItem[];
}

export interface ListQuickCommandProposalsFilter {
  scope?: QuickCommandScope | undefined;
  botId?: string | null | undefined;
  conversationId?: string | null | undefined;
  threadId?: string | null | undefined;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  status?: QuickCommandProposalStatus | undefined;
}

export interface ResolveQuickCommandProposalResult {
  proposal: QuickCommandProposal;
  commands: QuickCommand[];
}

export interface CreateQuickCommandRunInput {
  id?: string | undefined;
  commandId: string;
  commandName: string;
  scope: QuickCommandScope;
  projectId?: string | null | undefined;
  botId?: string | null | undefined;
  commandSnapshot: string;
  cwd: string;
  status?: QuickCommandRunStatus | undefined;
  pid?: number | null | undefined;
  exitCode?: number | null | undefined;
  startedAt?: string | undefined;
  finishedAt?: string | null | undefined;
  durationMs?: number | null | undefined;
  logPath: string;
  summaryTail?: string | null | undefined;
  triggeredBy: QuickCommandTriggeredBy;
}

export type UpdateQuickCommandRunPatch = Partial<
  Pick<QuickCommandRun, "status" | "pid" | "exitCode" | "finishedAt" | "durationMs" | "summaryTail">
>;

export interface ResolveSafeCommandCwdInput {
  scope: QuickCommandScope;
  projectRoot?: string | null | undefined;
  requestedCwd?: string | null | undefined;
  fallbackBotCwd?: string | null | undefined;
}

const HIGH_RISK_COMMAND_PATTERNS: readonly RegExp[] = [
  /(?:^|\s|;|&|\|)rm\s+(?:-[A-Za-z]*[rRf][A-Za-z]*\b|--recursive\b|--force\b)/i,
  /(?:^|\s|;|&|\|)(?:sudo|doas)\s+/i,
  /(?:^|\s|;|&|\|)(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs|shred)\b/i,
  /\bdd\s+if=/i,
  /(?:^|\s|;|&|\|)(?:shutdown|reboot|poweroff|halt)\b/i,
  /(?:^|\s|;|&|\|)chmod\s+(?:-R\s+)?777\b/i,
  /(?:^|\s|;|&|\|)chown\s+-R\b/i,
  /\bgit\s+push\b[^\n;|&]*(?:--force(?:-with-lease)?|\s-f\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[A-Za-z]*f/i,
  /\bgit\s+branch\s+-D\b/,
  /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i,
  /\bprisma\s+(?:migrate\s+reset|db\s+push\s+--force-reset)\b/i,
  /\b(?:terraform\s+destroy|kubectl\s+delete|helm\s+(?:uninstall|delete))\b/i,
  /\bdocker(?:\s+compose|-compose)?\s+(?:system\s+prune|volume\s+rm|down\s+-v)\b/i,
  /\b(?:npm|pnpm|yarn|bun|cargo)\s+publish\b/i,
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh)\b/i,
  /(?:^|\s|;|&|\|)(?:killall|pkill|kill\s+-9)\b/i,
  /\brsync\b[^\n;|&]*--delete\b/i,
];

export function isHighRiskCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return HIGH_RISK_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function normalizeWorkspacePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Workspace path cannot be empty");
  }
  const resolved = NodePath.resolve(trimmed);
  const root = NodePath.parse(resolved).root;
  if (resolved === root) return resolved;
  return resolved.replace(/[\\/]+$/, "") || root;
}

function isPathWithinRoot(rootPath: string, candidatePath: string): boolean {
  const rel = NodePath.relative(rootPath, candidatePath);
  if (rel === "") return true;
  if (NodePath.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\");
}

export function resolveSafeCommandCwd(input: ResolveSafeCommandCwdInput): string {
  const requested = input.requestedCwd?.trim() || "";

  if (input.scope === "project") {
    const rawRoot = input.projectRoot?.trim();
    if (!rawRoot) {
      throw new Error("Project quick command requires a projectRoot");
    }
    const root = normalizeWorkspacePath(rawRoot);
    const rootExists = NodeFS.existsSync(root);
    if (rootExists && !NodeFS.statSync(root).isDirectory()) {
      throw new Error(`Project root is not a directory: ${root}`);
    }

    const candidate =
      !requested || requested === "."
        ? root
        : normalizeWorkspacePath(NodePath.resolve(root, requested));

    if (!isPathWithinRoot(root, candidate)) {
      throw new Error(`Requested cwd "${requested}" escapes project root "${root}"`);
    }

    if (NodeFS.existsSync(candidate)) {
      if (!NodeFS.statSync(candidate).isDirectory()) {
        throw new Error(`Requested cwd is not a directory: ${candidate}`);
      }
      if (rootExists) {
        const realRoot = NodeFS.realpathSync(root);
        const realCandidate = NodeFS.realpathSync(candidate);
        if (!isPathWithinRoot(realRoot, realCandidate)) {
          throw new Error(`Requested cwd "${requested}" resolves outside project root "${root}"`);
        }
      }
    }

    return candidate;
  }

  if (requested) {
    const resolved = normalizeWorkspacePath(requested);
    if (!NodeFS.existsSync(resolved) || !NodeFS.statSync(resolved).isDirectory()) {
      throw new Error(`Bot quick command cwd does not exist or is not a directory: ${resolved}`);
    }
    return resolved;
  }

  const rawFallback = input.fallbackBotCwd?.trim();
  if (!rawFallback) {
    throw new Error("Bot quick command requires requestedCwd or fallbackBotCwd");
  }
  const fallback = normalizeWorkspacePath(rawFallback);
  NodeFS.mkdirSync(fallback, { recursive: true });
  if (!NodeFS.statSync(fallback).isDirectory()) {
    throw new Error(`Bot fallback cwd is not a directory: ${fallback}`);
  }
  return fallback;
}

function rowToCommand(row: Record<string, unknown>): QuickCommand {
  return {
    id: String(row.id),
    scope: String(row.scope) as QuickCommandScope,
    projectId: row.project_id ? String(row.project_id) : null,
    workspaceRoot: row.workspace_root ? String(row.workspace_root) : null,
    botId: row.bot_id ? String(row.bot_id) : null,
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    command: String(row.command),
    cwd: row.cwd ? String(row.cwd) : null,
    category: (row.category ? String(row.category) : "custom") as QuickCommandCategory,
    longRunning: Boolean(row.long_running),
    confirmBeforeRun: Boolean(row.confirm_before_run),
    source: (row.source ? String(row.source) : "manual") as QuickCommandSource,
    sourceConversationId: row.source_conversation_id ? String(row.source_conversation_id) : null,
    sourceThreadId: row.source_thread_id ? String(row.source_thread_id) : null,
    pinned: Boolean(row.pinned),
    sortOrder: Number(row.sort_order ?? 0),
    lastRunId: row.last_run_id ? String(row.last_run_id) : null,
    lastRunStatus: row.last_run_status
      ? (String(row.last_run_status) as QuickCommandRunStatus)
      : null,
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToProposal(row: Record<string, unknown>): QuickCommandProposal {
  const createdIds = parseJson<string[]>(row.created_command_ids_json, []);
  return {
    id: String(row.id),
    scope: String(row.scope) as QuickCommandScope,
    botId: row.bot_id ? String(row.bot_id) : null,
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    threadId: row.thread_id ? String(row.thread_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    workspaceRoot: row.workspace_root ? String(row.workspace_root) : null,
    messageId: row.message_id ? String(row.message_id) : null,
    reason: row.reason ? String(row.reason) : null,
    items: parseJson<QuickCommandProposalItem[]>(row.items_json, []),
    status: String(row.status) as QuickCommandProposalStatus,
    ...(createdIds.length > 0 ? { createdCommandIds: createdIds } : {}),
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

function rowToRun(row: Record<string, unknown>): QuickCommandRun {
  return {
    id: String(row.id),
    commandId: String(row.command_id),
    commandName: String(row.command_name),
    scope: String(row.scope) as QuickCommandScope,
    projectId: row.project_id ? String(row.project_id) : null,
    botId: row.bot_id ? String(row.bot_id) : null,
    commandSnapshot: String(row.command_snapshot),
    cwd: String(row.cwd),
    status: String(row.status) as QuickCommandRunStatus,
    pid: row.pid === null || row.pid === undefined ? null : Number(row.pid),
    exitCode: row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    durationMs:
      row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    logPath: String(row.log_path),
    summaryTail: row.summary_tail ? String(row.summary_tail) : null,
    triggeredBy: String(row.triggered_by) as QuickCommandTriggeredBy,
  };
}

function normalizeOptionalWorkspaceRoot(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  return trimmed ? normalizeWorkspacePath(trimmed) : null;
}

function normalizeProposalItems(
  items: readonly QuickCommandProposalItem[],
): QuickCommandProposalItem[] {
  return items.map((item) => ({
    ...item,
    ...(item.workspaceRoot !== undefined
      ? { workspaceRoot: normalizeOptionalWorkspaceRoot(item.workspaceRoot) }
      : {}),
  }));
}

export class QuickCommandStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly now: () => Date;

  constructor(database: BotvisDatabase, now: () => Date = () => new Date()) {
    this.database = database;
    this.db = database.handle;
    this.now = now;
  }

  listCommands(filter: ListQuickCommandsFilter = {}): QuickCommand[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];

    const projectId = filter.projectId?.trim() || null;
    const workspaceRoot = normalizeOptionalWorkspaceRoot(filter.workspaceRoot);
    const botId = filter.botId?.trim() || null;

    if (projectId || workspaceRoot) {
      // Project chat mode must stay strictly isolated to matching project-scoped commands.
      if (filter.scope === "bot") {
        return [];
      }
      clauses.push("scope = 'project'");
      const matchParts: string[] = [];
      if (projectId) {
        matchParts.push("project_id = ?");
        params.push(projectId);
      }
      if (workspaceRoot) {
        matchParts.push("workspace_root = ?");
        params.push(workspaceRoot);
      }
      clauses.push(`(${matchParts.join(" OR ")})`);
    } else if (botId) {
      const managedIds = (filter.managedProjectIds ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      if (filter.scope === "bot") {
        clauses.push("scope = 'bot' AND bot_id = ?");
        params.push(botId);
      } else if (filter.scope === "project") {
        if (managedIds.length === 0) {
          return [];
        }
        const placeholders = managedIds.map(() => "?").join(", ");
        clauses.push(`scope = 'project' AND project_id IN (${placeholders})`);
        params.push(...managedIds);
      } else if (managedIds.length > 0) {
        const placeholders = managedIds.map(() => "?").join(", ");
        clauses.push(
          `((scope = 'bot' AND bot_id = ?) OR (scope = 'project' AND project_id IN (${placeholders})))`,
        );
        params.push(botId, ...managedIds);
      } else {
        clauses.push("scope = 'bot' AND bot_id = ?");
        params.push(botId);
      }
    } else if (filter.scope) {
      clauses.push("scope = ?");
      params.push(filter.scope);
    }

    if (filter.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }

    if (filter.runningOnly) {
      clauses.push("last_run_status = 'running'");
    }

    if (filter.query && filter.query.trim().length > 0) {
      const escaped = filter.query
        .trim()
        .toLowerCase()
        .replace(/[\\%_]/g, "\\$&");
      const pattern = `%${escaped}%`;
      clauses.push(
        "(LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\' OR LOWER(command) LIKE ? ESCAPE '\\' OR LOWER(category) LIKE ? ESCAPE '\\')",
      );
      params.push(pattern, pattern, pattern, pattern);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM quick_commands ${where} ORDER BY pinned DESC, sort_order ASC, updated_at DESC, rowid DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToCommand);
  }

  getCommand(commandId: string): QuickCommand | null {
    const row = this.db.prepare("SELECT * FROM quick_commands WHERE id = ?").get(commandId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToCommand(row) : null;
  }

  createCommand(input: CreateQuickCommandInput): QuickCommand {
    const name = input.name.trim();
    if (!name) throw new Error("Quick command name is required");
    const command = input.command.trim();
    if (!command) throw new Error("Quick command command string is required");

    const projectId = input.projectId?.trim() || null;
    const workspaceRoot = normalizeOptionalWorkspaceRoot(input.workspaceRoot);
    const botId = input.botId?.trim() || null;

    if (input.scope === "project" && !projectId && !workspaceRoot) {
      throw new Error("Project quick command requires projectId or workspaceRoot");
    }
    if (input.scope === "bot" && !botId) {
      throw new Error("Bot quick command requires botId");
    }

    const nowIso = this.now().toISOString();
    const record: QuickCommand = {
      id: input.id ?? id("qcmd"),
      scope: input.scope,
      projectId,
      workspaceRoot,
      botId,
      name,
      description: input.description?.trim() || null,
      command,
      cwd: input.cwd?.trim() || null,
      category: input.category ?? "custom",
      longRunning: input.longRunning ?? false,
      confirmBeforeRun: input.confirmBeforeRun ?? isHighRiskCommand(command),
      source: input.source ?? "manual",
      sourceConversationId: input.sourceConversationId ?? null,
      sourceThreadId: input.sourceThreadId ?? null,
      pinned: input.pinned ?? false,
      sortOrder: input.sortOrder ?? 0,
      lastRunId: null,
      lastRunStatus: null,
      lastRunAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.db
      .prepare(
        `INSERT INTO quick_commands
          (id, scope, project_id, workspace_root, bot_id, name, description, command, cwd, category,
           long_running, confirm_before_run, source, source_conversation_id, source_thread_id,
           pinned, sort_order, last_run_id, last_run_status, last_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.scope,
        record.projectId,
        record.workspaceRoot,
        record.botId,
        record.name,
        record.description,
        record.command,
        record.cwd,
        record.category,
        record.longRunning ? 1 : 0,
        record.confirmBeforeRun ? 1 : 0,
        record.source,
        record.sourceConversationId,
        record.sourceThreadId,
        record.pinned ? 1 : 0,
        record.sortOrder,
        record.lastRunId,
        record.lastRunStatus,
        record.lastRunAt,
        record.createdAt,
        record.updatedAt,
      );

    return record;
  }

  updateCommand(commandId: string, patch: UpdateQuickCommandPatch): QuickCommand {
    const current = this.getCommand(commandId);
    if (!current) {
      throw new Error(`Quick command ${commandId} not found`);
    }

    const name = patch.name !== undefined ? patch.name.trim() : current.name;
    if (!name) throw new Error("Quick command name is required");
    const command = patch.command !== undefined ? patch.command.trim() : current.command;
    if (!command) throw new Error("Quick command command string is required");

    const updated: QuickCommand = {
      ...current,
      projectId: patch.projectId !== undefined ? patch.projectId : current.projectId,
      workspaceRoot:
        patch.workspaceRoot !== undefined
          ? normalizeOptionalWorkspaceRoot(patch.workspaceRoot)
          : current.workspaceRoot,
      botId: patch.botId !== undefined ? patch.botId : current.botId,
      name,
      description:
        patch.description !== undefined ? patch.description?.trim() || null : current.description,
      command,
      cwd: patch.cwd !== undefined ? patch.cwd?.trim() || null : current.cwd,
      category: patch.category ?? current.category,
      longRunning: patch.longRunning ?? current.longRunning,
      confirmBeforeRun: patch.confirmBeforeRun ?? current.confirmBeforeRun,
      source: patch.source ?? current.source,
      sourceConversationId:
        patch.sourceConversationId !== undefined
          ? patch.sourceConversationId
          : current.sourceConversationId,
      sourceThreadId:
        patch.sourceThreadId !== undefined ? patch.sourceThreadId : current.sourceThreadId,
      pinned: patch.pinned ?? current.pinned,
      sortOrder: patch.sortOrder ?? current.sortOrder,
      updatedAt: this.now().toISOString(),
    };

    this.db
      .prepare(
        `UPDATE quick_commands SET
          project_id = ?, workspace_root = ?, bot_id = ?, name = ?, description = ?, command = ?,
          cwd = ?, category = ?, long_running = ?, confirm_before_run = ?, source = ?,
          source_conversation_id = ?, source_thread_id = ?, pinned = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updated.projectId,
        updated.workspaceRoot,
        updated.botId,
        updated.name,
        updated.description,
        updated.command,
        updated.cwd,
        updated.category,
        updated.longRunning ? 1 : 0,
        updated.confirmBeforeRun ? 1 : 0,
        updated.source,
        updated.sourceConversationId,
        updated.sourceThreadId,
        updated.pinned ? 1 : 0,
        updated.sortOrder,
        updated.updatedAt,
        commandId,
      );

    return updated;
  }

  deleteCommand(commandId: string): boolean {
    const res = this.db.prepare("DELETE FROM quick_commands WHERE id = ?").run(commandId);
    return Number(res.changes ?? 0) > 0;
  }

  createProposal(input: CreateQuickCommandProposalInput): QuickCommandProposal {
    if (input.items.length === 0) {
      throw new Error("Quick command proposal requires at least one item");
    }
    const items = normalizeProposalItems(input.items);
    const nowIso = this.now().toISOString();
    const proposal: QuickCommandProposal = {
      id: input.id ?? id("qcprop"),
      scope: input.scope,
      botId: input.botId ?? null,
      conversationId: input.conversationId ?? null,
      threadId: input.threadId ?? null,
      projectId: input.projectId ?? null,
      workspaceRoot: normalizeOptionalWorkspaceRoot(input.workspaceRoot),
      messageId: input.messageId ?? null,
      reason: input.reason ?? null,
      items,
      status: "pending",
      createdAt: nowIso,
      resolvedAt: null,
    };

    this.db
      .prepare(
        `INSERT INTO quick_command_proposals
          (id, scope, bot_id, conversation_id, thread_id, project_id, workspace_root, message_id,
           reason, items_json, status, created_command_ids_json, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, NULL)`,
      )
      .run(
        proposal.id,
        proposal.scope,
        proposal.botId,
        proposal.conversationId,
        proposal.threadId,
        proposal.projectId,
        proposal.workspaceRoot,
        proposal.messageId,
        proposal.reason,
        JSON.stringify(proposal.items),
        proposal.status,
        proposal.createdAt,
      );

    return proposal;
  }

  getProposal(proposalId: string): QuickCommandProposal | null {
    const row = this.db
      .prepare("SELECT * FROM quick_command_proposals WHERE id = ?")
      .get(proposalId) as Record<string, unknown> | undefined;
    return row ? rowToProposal(row) : null;
  }

  listProposals(filter: ListQuickCommandProposalsFilter = {}): QuickCommandProposal[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];

    if (filter.scope) {
      clauses.push("scope = ?");
      params.push(filter.scope);
    }
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(filter.conversationId);
    }
    if (filter.threadId) {
      clauses.push("thread_id = ?");
      params.push(filter.threadId);
    }
    if (filter.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    const normalizedRoot = normalizeOptionalWorkspaceRoot(filter.workspaceRoot);
    if (normalizedRoot) {
      clauses.push("workspace_root = ?");
      params.push(normalizedRoot);
    }
    if (filter.status) {
      clauses.push("status = ?");
      params.push(filter.status);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM quick_command_proposals ${where} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToProposal);
  }

  /**
   * Resolves a pending QuickCommandProposal. Confirm applies all items or the subset selected by
   * index/override items, sets source="ai_confirmed", and records created/updated command IDs.
   */
  resolveProposal(
    proposalId: string,
    decision: "confirm" | "dismiss",
    selectedItems?: readonly number[] | readonly QuickCommandProposalItem[],
  ): ResolveQuickCommandProposalResult {
    return this.database.transaction(() => {
      const current = this.getProposal(proposalId);
      if (!current) {
        throw new Error(`Quick command proposal ${proposalId} not found`);
      }
      if (current.status !== "pending") {
        throw new Error(`Quick command proposal ${proposalId} is already ${current.status}`);
      }

      const nowIso = this.now().toISOString();
      if (decision === "dismiss") {
        this.db
          .prepare(
            "UPDATE quick_command_proposals SET status = 'dismissed', created_command_ids_json = '[]', resolved_at = ? WHERE id = ?",
          )
          .run(nowIso, proposalId);
        return {
          proposal: { ...current, status: "dismissed", resolvedAt: nowIso },
          commands: [],
        };
      }

      const itemsToApply = this.pickProposalItems(current.items, selectedItems);
      const status: QuickCommandProposalStatus =
        selectedItems !== undefined && itemsToApply.length < current.items.length
          ? "partially_confirmed"
          : "confirmed";

      const commands: QuickCommand[] = [];
      for (const item of itemsToApply) {
        const scope = item.scope ?? current.scope;
        const projectId = item.projectId !== undefined ? item.projectId : current.projectId;
        const workspaceRoot =
          item.workspaceRoot !== undefined
            ? normalizeOptionalWorkspaceRoot(item.workspaceRoot)
            : current.workspaceRoot;
        const botId =
          item.botId !== undefined ? item.botId : scope === "bot" ? current.botId : null;

        const existing =
          item.action === "update" && item.targetCommandId
            ? this.getCommand(item.targetCommandId)
            : null;

        if (existing) {
          const updated = this.updateCommand(existing.id, {
            projectId: projectId ?? existing.projectId,
            workspaceRoot: workspaceRoot ?? existing.workspaceRoot,
            botId: botId ?? existing.botId,
            name: item.name,
            description: item.description !== undefined ? item.description : existing.description,
            command: item.command,
            cwd: item.cwd !== undefined ? item.cwd : existing.cwd,
            category: item.category,
            longRunning: item.longRunning ?? existing.longRunning,
            confirmBeforeRun:
              item.confirmBeforeRun ??
              (item.command !== existing.command
                ? isHighRiskCommand(item.command)
                : existing.confirmBeforeRun),
            source: "ai_confirmed",
            sourceConversationId: current.conversationId ?? existing.sourceConversationId,
            sourceThreadId: current.threadId ?? existing.sourceThreadId,
          });
          commands.push(updated);
        } else {
          const created = this.createCommand({
            scope,
            projectId,
            workspaceRoot,
            botId,
            name: item.name,
            description: item.description ?? null,
            command: item.command,
            cwd: item.cwd ?? null,
            category: item.category,
            longRunning: item.longRunning ?? false,
            confirmBeforeRun: item.confirmBeforeRun ?? isHighRiskCommand(item.command),
            source: "ai_confirmed",
            sourceConversationId: current.conversationId,
            sourceThreadId: current.threadId,
          });
          commands.push(created);
        }
      }

      const createdCommandIds = commands.map((cmd) => cmd.id);
      this.db
        .prepare(
          "UPDATE quick_command_proposals SET status = ?, created_command_ids_json = ?, resolved_at = ? WHERE id = ?",
        )
        .run(status, JSON.stringify(createdCommandIds), nowIso, proposalId);

      return {
        proposal: {
          ...current,
          status,
          createdCommandIds,
          resolvedAt: nowIso,
        },
        commands,
      };
    });
  }

  private pickProposalItems(
    allItems: readonly QuickCommandProposalItem[],
    selectedItems?: readonly number[] | readonly QuickCommandProposalItem[],
  ): QuickCommandProposalItem[] {
    if (selectedItems === undefined) {
      return [...allItems];
    }
    if (selectedItems.length === 0) {
      throw new Error("At least one item must be selected to confirm a quick command proposal");
    }
    if (typeof selectedItems[0] === "number") {
      const seen = new Set<number>();
      const chosen: QuickCommandProposalItem[] = [];
      for (const rawIndex of selectedItems as readonly number[]) {
        if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= allItems.length) {
          throw new Error(`Invalid proposal item index: ${String(rawIndex)}`);
        }
        if (seen.has(rawIndex)) continue;
        seen.add(rawIndex);
        const item = allItems[rawIndex];
        if (item) chosen.push(item);
      }
      return chosen;
    }
    return normalizeProposalItems(selectedItems as readonly QuickCommandProposalItem[]);
  }

  createRun(input: CreateQuickCommandRunInput): QuickCommandRun {
    const startedAt = input.startedAt ?? this.now().toISOString();
    const run: QuickCommandRun = {
      id: input.id ?? id("qcrun"),
      commandId: input.commandId,
      commandName: input.commandName,
      scope: input.scope,
      projectId: input.projectId ?? null,
      botId: input.botId ?? null,
      commandSnapshot: input.commandSnapshot,
      cwd: input.cwd,
      status: input.status ?? "running",
      pid: input.pid ?? null,
      exitCode: input.exitCode ?? null,
      startedAt,
      finishedAt: input.finishedAt ?? null,
      durationMs: input.durationMs ?? null,
      logPath: input.logPath,
      summaryTail: input.summaryTail ?? null,
      triggeredBy: input.triggeredBy,
    };

    return this.database.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO quick_command_runs
            (id, command_id, command_name, scope, project_id, bot_id, command_snapshot, cwd, status,
             pid, exit_code, started_at, finished_at, duration_ms, log_path, summary_tail, triggered_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.id,
          run.commandId,
          run.commandName,
          run.scope,
          run.projectId,
          run.botId,
          run.commandSnapshot,
          run.cwd,
          run.status,
          run.pid,
          run.exitCode,
          run.startedAt,
          run.finishedAt,
          run.durationMs,
          run.logPath,
          run.summaryTail,
          run.triggeredBy,
        );

      this.db
        .prepare(
          "UPDATE quick_commands SET last_run_id = ?, last_run_status = ?, last_run_at = ? WHERE id = ?",
        )
        .run(run.id, run.status, run.startedAt, run.commandId);

      return run;
    });
  }

  getRun(runId: string): QuickCommandRun | null {
    const row = this.db.prepare("SELECT * FROM quick_command_runs WHERE id = ?").get(runId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToRun(row) : null;
  }

  listRuns(commandId: string, limit = 20): QuickCommandRun[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare(
        "SELECT * FROM quick_command_runs WHERE command_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?",
      )
      .all(commandId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map(rowToRun);
  }

  listActiveRuns(): QuickCommandRun[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM quick_command_runs WHERE status = 'running' ORDER BY started_at DESC, rowid DESC",
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(rowToRun);
  }

  updateRun(runId: string, patch: UpdateQuickCommandRunPatch): QuickCommandRun {
    return this.database.transaction(() => {
      const current = this.getRun(runId);
      if (!current) {
        throw new Error(`Quick command run ${runId} not found`);
      }

      const updated: QuickCommandRun = {
        ...current,
        status: patch.status ?? current.status,
        pid: patch.pid !== undefined ? patch.pid : current.pid,
        exitCode: patch.exitCode !== undefined ? patch.exitCode : current.exitCode,
        finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : current.finishedAt,
        durationMs: patch.durationMs !== undefined ? patch.durationMs : current.durationMs,
        summaryTail: patch.summaryTail !== undefined ? patch.summaryTail : current.summaryTail,
      };

      this.db
        .prepare(
          `UPDATE quick_command_runs SET
            status = ?, pid = ?, exit_code = ?, finished_at = ?, duration_ms = ?, summary_tail = ?
           WHERE id = ?`,
        )
        .run(
          updated.status,
          updated.pid,
          updated.exitCode,
          updated.finishedAt,
          updated.durationMs,
          updated.summaryTail,
          runId,
        );

      if (patch.status !== undefined) {
        const lastRunAt = updated.finishedAt ?? updated.startedAt;
        this.db
          .prepare(
            "UPDATE quick_commands SET last_run_status = ?, last_run_at = ? WHERE id = ? AND (last_run_id = ? OR last_run_id IS NULL)",
          )
          .run(updated.status, lastRunAt, updated.commandId, updated.id);
      }

      return updated;
    });
  }

  markStaleRunsStopped(): QuickCommandRun[] {
    return this.database.transaction(() => {
      const active = this.listActiveRuns();
      if (active.length === 0) return [];
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const updatedRuns: QuickCommandRun[] = [];

      for (const run of active) {
        const startedMs = Date.parse(run.startedAt);
        const durationMs =
          run.durationMs ??
          (Number.isFinite(startedMs) ? Math.max(0, nowDate.getTime() - startedMs) : 0);
        updatedRuns.push(
          this.updateRun(run.id, {
            status: "stopped",
            finishedAt: run.finishedAt ?? nowIso,
            durationMs,
          }),
        );
      }

      return updatedRuns;
    });
  }
}
