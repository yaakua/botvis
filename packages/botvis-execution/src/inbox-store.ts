// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import {
  parseJson,
  type BotvisDatabase,
  type EventLogStore,
  type IdempotencyStore,
} from "./projection-db.ts";
import type {
  BatchTaskAction,
  BatchTaskItemResult,
  BatchTaskResult,
  Conversation,
  ConversationMessage,
  ConversationMessageKind,
  InboxTask,
  RunStatus,
  Task,
  TaskProjectLink,
  TaskReadReceipt,
  TaskStatus,
  TaskTransitionCommand,
  ThreadTurnEnrichment,
  ThreadTurnEnrichmentPayload,
  UpsertThreadTurnContextInput,
} from "./types.ts";

export const TASK_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  idea: ["queued", "done", "cancelled"],
  queued: ["in_progress", "cancelled"],
  in_progress: ["needs_user", "approval", "to_verify", "failed", "blocked", "cancelled"],
  needs_user: ["queued", "cancelled"],
  approval: ["queued", "cancelled"],
  blocked: ["queued", "cancelled"],
  failed: ["queued", "cancelled"],
  to_verify: ["done", "queued", "failed", "cancelled"],
  done: ["queued", "idea"],
  cancelled: ["queued", "idea"],
};

export const COMMAND_TO_STATUS: Record<TaskTransitionCommand, TaskStatus> = {
  queue: "queued",
  dispatch: "in_progress",
  ask_user: "needs_user",
  request_approval: "approval",
  run_completed: "to_verify",
  run_failed: "failed",
  dependency_blocked: "blocked",
  user_replied: "queued",
  approved: "queued",
  rejected: "cancelled",
  retry: "queued",
  unblock: "queued",
  verified: "done",
  verification_failed: "queued",
  cancel: "cancelled",
};

export const INBOX_STATUS_RANK: Record<TaskStatus, number> = {
  needs_user: 1,
  approval: 2,
  blocked: 3,
  failed: 4,
  in_progress: 5,
  to_verify: 6,
  queued: 7,
  idea: 7.5,
  done: 8,
  cancelled: 9,
};

const PRIORITY_RANK: Record<Task["priority"], number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const ACTIVE_RUN_STATUSES = new Set<RunStatus>(["queued", "running", "checkpointing", "handoff"]);

export interface CreateTaskInput {
  id?: string | undefined;
  title: string;
  description?: string | undefined;
  scope?: Task["scope"] | undefined;
  primaryProjectId?: string | null | undefined;
  parentTaskId?: string | null | undefined;
  sourceConversationId?: string | null | undefined;
  scheduleId?: string | null | undefined;
  occurrenceId?: string | null | undefined;
  assignedBotId?: string | null | undefined;
  source?: Task["source"] | undefined;
  status?: TaskStatus | undefined;
  priority?: Task["priority"] | undefined;
  needsAction?: boolean | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export interface ListTaskOptions {
  status?: TaskStatus | TaskStatus[] | undefined;
  projectId?: string | undefined;
  parentTaskId?: string | null | undefined;
  scheduleId?: string | undefined;
  botId?: string | undefined;
  needsAction?: boolean | undefined;
  includeArchived?: boolean | undefined;
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ListInboxOptions extends ListTaskOptions {
  filter?: "all" | "unread" | undefined;
  userId?: string | undefined;
}

export interface BatchTaskActionInput {
  action: BatchTaskAction;
  taskIds: string[];
  userId?: string | undefined;
  idempotencyKey?: string | null | undefined;
  reason?: string | undefined;
}

export interface CreateConversationInput {
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  id?: string | undefined;
  botId?: string | null | undefined;
  title: string;
  scope?: Conversation["scope"] | undefined;
  projectId?: string | null | undefined;
  archivedAt?: string | null | undefined;
  compactedAt?: string | null | undefined;
  compactedSummary?: string | null | undefined;
}

export interface ListConversationsOptions {
  readonly includeArchived?: boolean | undefined;
  readonly archivedOnly?: boolean | undefined;
  readonly botId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
  readonly excludeIds?: ReadonlySet<string> | undefined;
  readonly omitCompactedSummary?: boolean | undefined;
}

export interface RunConversationMaintenanceOptions {
  readonly trigger: "automatic" | "manual";
  readonly scheduleAutoArchiveAfterDays: number | null;
  readonly conversationAutoArchiveAfterDays: number | null;
  readonly compactAfterDays: number | null;
  readonly protectedConversationIds?: ReadonlySet<string> | undefined;
  readonly summaryByConversationId?: ReadonlyMap<string, string> | undefined;
  readonly now?: Date | undefined;
  readonly allowFullVacuum?: boolean | undefined;
}

export interface RunConversationMaintenanceResult {
  readonly archivedIds: string[];
  readonly compactedIds: string[];
  readonly purgedMessageCount: number;
  readonly purgedOccurrenceCount: number;
  readonly reclaimedBytes: number;
  readonly databaseBytes: number;
  readonly reclaimableBytes: number;
}

export interface ConversationMaintenanceStats {
  readonly totalConversations: number;
  readonly activeConversations: number;
  readonly archivedConversations: number;
  readonly compactedConversations: number;
  readonly databaseBytes: number;
  readonly reclaimableBytes: number;
}

export interface AddConversationMessageInput {
  id?: string | undefined;
  conversationId: string;
  senderType: ConversationMessage["senderType"];
  senderId: string;
  targetBotId?: string | null | undefined;
  sourceConversationId?: string | null | undefined;
  linkedSubconversationId?: string | null | undefined;
  taskId?: string | null | undefined;
  runId?: string | null | undefined;
  handoffId?: string | null | undefined;
  approvalId?: string | null | undefined;
  kind?: ConversationMessageKind | undefined;
  contentRef?: string | undefined;
  content?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export function rowToTask(row: Record<string, unknown>): Task {
  return {
    id: String(row.id),
    title: String(row.title),
    description: String(row.description ?? ""),
    scope: String(row.scope) as Task["scope"],
    primaryProjectId: row.primary_project_id ? String(row.primary_project_id) : null,
    parentTaskId: row.parent_task_id ? String(row.parent_task_id) : null,
    sourceConversationId: row.source_conversation_id ? String(row.source_conversation_id) : null,
    scheduleId: row.schedule_id ? String(row.schedule_id) : null,
    occurrenceId: row.occurrence_id ? String(row.occurrence_id) : null,
    assignedBotId: row.assigned_bot_id ? String(row.assigned_bot_id) : null,
    source: String(row.source) as Task["source"],
    status: String(row.status) as TaskStatus,
    needsAction: Boolean(row.needs_action),
    priority: String(row.priority) as Task["priority"],
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

export class InboxStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly events: EventLogStore;
  private readonly idempotency: IdempotencyStore;
  private readonly now: () => Date;

  constructor(
    database: BotvisDatabase,
    events: EventLogStore,
    idempotency: IdempotencyStore,
    now: () => Date = () => new Date(),
  ) {
    this.database = database;
    this.db = database.handle;
    this.events = events;
    this.idempotency = idempotency;
    this.now = now;
  }

  upsertTaskRow(task: Task): Task {
    this.db
      .prepare(
        `INSERT INTO tasks
          (id, title, description, scope, primary_project_id, parent_task_id, source_conversation_id, schedule_id, occurrence_id, assigned_bot_id, source, status, needs_action, priority, archived_at, metadata, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          title = excluded.title, description = excluded.description, scope = excluded.scope,
          primary_project_id = excluded.primary_project_id, parent_task_id = excluded.parent_task_id,
          source_conversation_id = excluded.source_conversation_id, schedule_id = excluded.schedule_id,
          occurrence_id = excluded.occurrence_id, assigned_bot_id = excluded.assigned_bot_id,
          source = excluded.source, status = excluded.status, needs_action = excluded.needs_action,
          priority = excluded.priority, archived_at = excluded.archived_at, metadata = excluded.metadata,
          updated_at = excluded.updated_at, completed_at = excluded.completed_at`,
      )
      .run(
        task.id,
        task.title,
        task.description,
        task.scope,
        task.primaryProjectId,
        task.parentTaskId,
        task.sourceConversationId,
        task.scheduleId,
        task.occurrenceId ?? null,
        task.assignedBotId ?? null,
        task.source,
        task.status,
        task.needsAction ? 1 : 0,
        task.priority,
        task.archivedAt ?? null,
        JSON.stringify(task.metadata ?? {}),
        task.createdAt,
        task.updatedAt,
        task.completedAt,
      );
    return { ...task };
  }

  upsertTaskProjectLinkRow(link: TaskProjectLink): void {
    this.db
      .prepare(
        `INSERT INTO task_project_links (task_id, project_id, relation, display_order)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(task_id, project_id, relation) DO UPDATE SET display_order = excluded.display_order`,
      )
      .run(link.taskId, link.projectId, link.relation, link.displayOrder);
  }

  upsertReadReceiptRow(receipt: TaskReadReceipt): void {
    this.db
      .prepare(
        `INSERT INTO read_receipts (task_id, user_id, read_at)
         VALUES (?, ?, ?)
         ON CONFLICT(task_id, user_id) DO UPDATE SET read_at = excluded.read_at`,
      )
      .run(receipt.taskId, receipt.userId, receipt.readAt);
  }

  createTask(input: CreateTaskInput): Task {
    return this.database.transaction(() => {
      const nowIso = this.now().toISOString();
      const initialStatus = input.status ?? "queued";
      const task: Task = {
        id: input.id ?? id("task"),
        title: input.title.trim(),
        description: input.description?.trim() ?? "",
        scope: input.scope ?? (input.primaryProjectId ? "project" : "global"),
        primaryProjectId: input.primaryProjectId ?? null,
        parentTaskId: input.parentTaskId ?? null,
        sourceConversationId: input.sourceConversationId ?? null,
        scheduleId: input.scheduleId ?? null,
        occurrenceId: input.occurrenceId ?? null,
        assignedBotId: input.assignedBotId ?? null,
        source: input.source ?? "manual",
        status: initialStatus,
        needsAction:
          input.needsAction ??
          ["needs_user", "approval", "blocked", "failed"].includes(initialStatus),
        priority: input.priority ?? "normal",
        archivedAt: null,
        metadata: input.metadata ?? {},
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: initialStatus === "done" || initialStatus === "cancelled" ? nowIso : null,
      };
      this.upsertTaskRow(task);
      if (task.primaryProjectId) {
        this.upsertTaskProjectLinkRow({
          taskId: task.id,
          projectId: task.primaryProjectId,
          relation: "primary",
          displayOrder: 0,
        });
      }
      this.events.append("task", task.id, "task.created", { task }, nowIso);
      return task;
    });
  }

  createChildTask(parentTaskId: string, input: Omit<CreateTaskInput, "parentTaskId">): Task {
    return this.database.transaction(() => {
      const parent = this.getTask(parentTaskId);
      if (!parent) throw new Error(`Parent task ${parentTaskId} not found`);
      const child = this.createTask({
        ...input,
        parentTaskId,
        scheduleId: input.scheduleId ?? parent.scheduleId,
        occurrenceId: input.occurrenceId ?? parent.occurrenceId,
        sourceConversationId: input.sourceConversationId ?? parent.sourceConversationId,
        scope: input.scope ?? (input.primaryProjectId ? "project" : parent.scope),
      });
      if (child.primaryProjectId) {
        const count = (
          this.db
            .prepare("SELECT COUNT(*) AS c FROM task_project_links WHERE task_id = ?")
            .get(parentTaskId) as { c: number }
        ).c;
        this.upsertTaskProjectLinkRow({
          taskId: parentTaskId,
          projectId: child.primaryProjectId,
          relation: "child",
          displayOrder: count,
        });
        this.events.append(
          "task",
          parentTaskId,
          "task.project_linked",
          {
            taskId: parentTaskId,
            projectId: child.primaryProjectId,
            relation: "child",
            displayOrder: count,
            childTaskId: child.id,
          },
          this.now().toISOString(),
        );
      }
      return child;
    });
  }

  getTask(taskId: string): Task | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToTask(row) : null;
  }

  updateTaskStatus(
    taskId: string,
    status: TaskStatus,
    options: {
      needsAction?: boolean | undefined;
      reason?: string | undefined;
      command?: TaskTransitionCommand | undefined;
    } = {},
  ): Task {
    return this.database.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw new Error(`Task ${taskId} not found`);
      if (task.status !== status && !TASK_TRANSITIONS[task.status].includes(status)) {
        throw new Error(`Invalid task transition ${task.status} -> ${status}`);
      }
      const nowIso = this.now().toISOString();
      const updated: Task = {
        ...task,
        status,
        needsAction:
          options.needsAction ?? ["needs_user", "approval", "blocked", "failed"].includes(status),
        updatedAt: nowIso,
        completedAt: status === "done" || status === "cancelled" ? nowIso : null,
      };
      this.upsertTaskRow(updated);
      this.events.append(
        "task",
        task.id,
        "task.status_changed",
        {
          from: task.status,
          to: status,
          command: options.command ?? null,
          needsAction: updated.needsAction,
          reason: options.reason ?? null,
          updatedAt: nowIso,
          completedAt: updated.completedAt,
        },
        nowIso,
      );
      return updated;
    });
  }

  transitionTask(
    taskId: string,
    command: TaskTransitionCommand,
    options: { needsAction?: boolean | undefined; reason?: string | undefined } = {},
  ): Task {
    return this.updateTaskStatus(taskId, COMMAND_TO_STATUS[command], { ...options, command });
  }

  listTasks(options: ListTaskOptions = {}): Task[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (!options.includeArchived) clauses.push("t.archived_at IS NULL");
    if (options.status) {
      const statuses = Array.isArray(options.status) ? options.status : [options.status];
      if (statuses.length > 0) {
        clauses.push(`t.status IN (${statuses.map(() => "?").join(", ")})`);
        params.push(...statuses);
      }
    }
    if (options.parentTaskId !== undefined) {
      if (options.parentTaskId === null) clauses.push("t.parent_task_id IS NULL");
      else {
        clauses.push("t.parent_task_id = ?");
        params.push(options.parentTaskId);
      }
    }
    if (options.scheduleId) {
      clauses.push("t.schedule_id = ?");
      params.push(options.scheduleId);
    }
    if (options.botId) {
      clauses.push("t.assigned_bot_id = ?");
      params.push(options.botId);
    }
    if (options.needsAction !== undefined) {
      clauses.push("t.needs_action = ?");
      params.push(options.needsAction ? 1 : 0);
    }
    if (options.projectId) {
      clauses.push(
        "(t.primary_project_id = ? OR EXISTS (SELECT 1 FROM task_project_links l WHERE l.task_id = t.id AND l.project_id = ?))",
      );
      params.push(options.projectId, options.projectId);
    }
    if (options.q) {
      const like = `%${options.q.toLowerCase()}%`;
      clauses.push("(LOWER(t.title) LIKE ? OR LOWER(t.description) LIKE ?)");
      params.push(like, like);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT t.* FROM tasks t ${where}`).all(...params) as Array<
      Record<string, unknown>
    >;
    const tasks = rows.map(rowToTask);
    tasks.sort(
      (a, b) =>
        INBOX_STATUS_RANK[a.status] - INBOX_STATUS_RANK[b.status] ||
        Number(b.needsAction) - Number(a.needsAction) ||
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    const offset = Math.max(0, options.offset ?? 0);
    return tasks.slice(offset, offset + (options.limit ?? 100));
  }

  listInbox(options: ListInboxOptions = {}): InboxTask[] {
    const userId = options.userId ?? "local-user";
    const filter = options.filter ?? "all";
    const allTasks = this.listTasks({ ...options, offset: 0, limit: 100_000 });
    if (allTasks.length === 0) return [];

    const receipts = new Map<string, string>();
    const allTaskIds = allTasks.map((t) => t.id);
    const chunkSize = 200;
    for (let start = 0; start < allTaskIds.length; start += chunkSize) {
      const chunk = allTaskIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      for (const r of this.db
        .prepare(
          `SELECT task_id, read_at FROM read_receipts WHERE user_id = ? AND task_id IN (${placeholders})`,
        )
        .all(userId, ...chunk) as Array<{ task_id: string; read_at: string }>) {
        receipts.set(r.task_id, r.read_at);
      }
    }

    const filteredTasks: Array<{ readonly task: Task; readonly readAt: string | null }> = [];
    for (const task of allTasks) {
      const readAt = receipts.get(task.id) ?? null;
      if (filter === "unread" && readAt !== null) continue;
      filteredTasks.push({ task, readAt });
    }

    const offset = Math.max(0, options.offset ?? 0);
    const pageSlice = filteredTasks.slice(offset, offset + (options.limit ?? 100));
    if (pageSlice.length === 0) return [];

    const pageTaskIds = pageSlice.map((entry) => entry.task.id);
    const linksByTask = new Map<string, string[]>();
    const childCounts = new Map<string, number>();
    const activeRuns = new Map<string, number>();
    const pendingApprovals = new Map<string, number>();

    for (let start = 0; start < pageTaskIds.length; start += chunkSize) {
      const chunk = pageTaskIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");

      for (const r of this.db
        .prepare(
          `SELECT task_id, project_id FROM task_project_links
           WHERE task_id IN (${placeholders})
           ORDER BY display_order ASC`,
        )
        .all(...chunk) as Array<{ task_id: string; project_id: string }>) {
        const arr = linksByTask.get(r.task_id) ?? [];
        if (!arr.includes(r.project_id)) arr.push(r.project_id);
        linksByTask.set(r.task_id, arr);
      }

      for (const r of this.db
        .prepare(
          `SELECT parent_task_id, COUNT(*) AS c FROM tasks
           WHERE parent_task_id IN (${placeholders})
           GROUP BY parent_task_id`,
        )
        .all(...chunk) as Array<{ parent_task_id: string; c: number }>) {
        childCounts.set(r.parent_task_id, Number(r.c));
      }

      for (const r of this.db
        .prepare(
          `SELECT task_id, COUNT(*) AS c FROM runs
           WHERE task_id IN (${placeholders})
             AND status IN ('queued','running','checkpointing','handoff')
           GROUP BY task_id`,
        )
        .all(...chunk) as Array<{ task_id: string; c: number }>) {
        activeRuns.set(r.task_id, Number(r.c));
      }

      for (const r of this.db
        .prepare(
          `SELECT task_id, COUNT(*) AS c FROM approvals
           WHERE task_id IN (${placeholders})
             AND status = 'pending'
           GROUP BY task_id`,
        )
        .all(...chunk) as Array<{ task_id: string; c: number }>) {
        pendingApprovals.set(r.task_id, Number(r.c));
      }
    }

    return pageSlice.map(({ task, readAt }) => ({
      ...task,
      isRead: readAt !== null,
      readAt,
      linkedProjectIds:
        linksByTask.get(task.id) ?? (task.primaryProjectId ? [task.primaryProjectId] : []),
      childCount: childCounts.get(task.id) ?? 0,
      activeRunCount: activeRuns.get(task.id) ?? 0,
      pendingApprovalCount: pendingApprovals.get(task.id) ?? 0,
    }));
  }

  listBotRosterTaskSummaries(userId = "local-user"): Array<{
    readonly id: string;
    readonly assignedBotId: string;
    readonly source: string;
    readonly needsAction: boolean;
    readonly isRead: boolean;
  }> {
    const rows = this.db
      .prepare(
        `SELECT
           t.id AS id,
           t.assigned_bot_id AS assigned_bot_id,
           COALESCE(t.source, '') AS source,
           t.needs_action AS needs_action,
           CASE WHEN rr.task_id IS NOT NULL THEN 1 ELSE 0 END AS is_read
         FROM tasks t
         LEFT JOIN read_receipts rr ON rr.task_id = t.id AND rr.user_id = ?
         WHERE t.archived_at IS NULL
           AND t.assigned_bot_id IS NOT NULL
           AND t.assigned_bot_id != ''`,
      )
      .all(userId) as Array<{
      id: string;
      assigned_bot_id: string;
      source: string;
      needs_action: number;
      is_read: number;
    }>;
    return rows.map((r) => ({
      id: String(r.id),
      assignedBotId: String(r.assigned_bot_id),
      source: String(r.source ?? ""),
      needsAction: Boolean(r.needs_action),
      isRead: Boolean(r.is_read),
    }));
  }

  addTaskProjectLink(link: TaskProjectLink): void {
    this.upsertTaskProjectLinkRow(link);
    this.events.append(
      "task",
      link.taskId,
      "task.project_linked",
      { ...link },
      this.now().toISOString(),
    );
  }

  listTaskProjectLinks(taskId?: string): TaskProjectLink[] {
    const rows = (
      taskId
        ? this.db
            .prepare(
              "SELECT * FROM task_project_links WHERE task_id = ? ORDER BY display_order ASC",
            )
            .all(taskId)
        : this.db.prepare("SELECT * FROM task_project_links ORDER BY display_order ASC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      taskId: String(r.task_id),
      projectId: String(r.project_id),
      relation: String(r.relation) as TaskProjectLink["relation"],
      displayOrder: Number(r.display_order),
    }));
  }

  /**
   * Independent read receipt: never alters tasks.status, needs_action, approvals, or blocked state.
   */
  markRead(taskIds: string[], userId = "local-user"): TaskReadReceipt[] {
    return this.database.transaction(() => {
      const nowIso = this.now().toISOString();
      const receipts: TaskReadReceipt[] = [];
      for (const taskId of taskIds) {
        const exists = this.db.prepare("SELECT id FROM tasks WHERE id = ?").get(taskId) as
          | { id?: string }
          | undefined;
        if (!exists?.id) continue;
        const receipt: TaskReadReceipt = { taskId, userId, readAt: nowIso };
        this.upsertReadReceiptRow(receipt);
        this.events.append(
          "task",
          taskId,
          "task.read_receipt_recorded",
          { taskId, userId, readAt: nowIso },
          nowIso,
        );
        receipts.push(receipt);
      }
      return receipts;
    });
  }

  listReadReceipts(userId?: string): TaskReadReceipt[] {
    const rows = (
      userId
        ? this.db
            .prepare("SELECT * FROM read_receipts WHERE user_id = ? ORDER BY read_at DESC")
            .all(userId)
        : this.db.prepare("SELECT * FROM read_receipts ORDER BY read_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      taskId: String(r.task_id),
      userId: String(r.user_id),
      readAt: String(r.read_at),
    }));
  }

  private hasActiveLeaseOrRun(taskId: string): { hasActiveRun: boolean; hasActiveLease: boolean } {
    const nowIso = this.now().toISOString();
    const runs = this.db
      .prepare("SELECT id, status FROM runs WHERE task_id = ?")
      .all(taskId) as Array<{ id: string; status: RunStatus }>;
    const hasActiveRun = runs.some((r) => ACTIVE_RUN_STATUSES.has(r.status));
    let hasActiveLease = false;
    for (const run of runs) {
      const acctLease = this.db
        .prepare(
          "SELECT id FROM account_leases WHERE run_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
        )
        .get(run.id, nowIso) as { id?: string } | undefined;
      const wtLease = this.db
        .prepare(
          "SELECT id FROM worktree_leases WHERE run_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
        )
        .get(run.id, nowIso) as { id?: string } | undefined;
      if (acctLease?.id || wtLease?.id) {
        hasActiveLease = true;
        break;
      }
    }
    return { hasActiveRun, hasActiveLease };
  }

  private hasPendingApproval(taskId: string): boolean {
    const row = this.db
      .prepare("SELECT id FROM approvals WHERE task_id = ? AND status = 'pending' LIMIT 1")
      .get(taskId) as { id?: string } | undefined;
    return Boolean(row?.id);
  }

  batchTaskAction(input: BatchTaskActionInput): BatchTaskResult {
    if (input.idempotencyKey) {
      const existing = this.idempotency.get(input.idempotencyKey);
      if (existing) return existing.response as BatchTaskResult;
    }

    return this.database.transaction(() => {
      const userId = input.userId ?? "local-user";
      const items: BatchTaskItemResult[] = [];
      for (const taskId of new Set(input.taskIds)) {
        const task = this.getTask(taskId);
        if (!task) {
          items.push({ taskId, status: "not_found", reason: "Task not found" });
          continue;
        }
        if (input.action === "mark_read") {
          const nowIso = this.now().toISOString();
          this.upsertReadReceiptRow({ taskId, userId, readAt: nowIso });
          this.events.append(
            "task",
            taskId,
            "task.read_receipt_recorded",
            { taskId, userId, readAt: nowIso },
            nowIso,
          );
          items.push({ taskId, status: "succeeded", taskStatus: task.status });
          continue;
        }
        const { hasActiveRun, hasActiveLease } = this.hasActiveLeaseOrRun(taskId);
        const hasPendingApproval = this.hasPendingApproval(taskId);
        if (input.action === "dismiss_attention") {
          if (task.status === "approval" || hasPendingApproval)
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Task has pending approval; approve or reject it instead",
              taskStatus: task.status,
            });
          else if (task.status === "blocked")
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot dismiss blocked task without resolving blocker",
              taskStatus: task.status,
            });
          else if (!task.needsAction) {
            const nowIso = this.now().toISOString();
            this.upsertReadReceiptRow({ taskId, userId, readAt: nowIso });
            items.push({
              taskId,
              status: "skipped",
              reason: "Task has no pending reminder",
              taskStatus: task.status,
            });
          } else {
            const nowIso = this.now().toISOString();
            const rawProposal =
              task.metadata?.inboxProposal &&
              typeof task.metadata.inboxProposal === "object" &&
              !Array.isArray(task.metadata.inboxProposal)
                ? (task.metadata.inboxProposal as Record<string, unknown>)
                : null;
            const shouldAcknowledgeProposal =
              task.status === "idea" &&
              rawProposal !== null &&
              (rawProposal.resolution === null ||
                rawProposal.resolution === undefined ||
                rawProposal.resolution === "");
            const nextStatus: TaskStatus = shouldAcknowledgeProposal ? "done" : task.status;
            const nextMetadata = shouldAcknowledgeProposal
              ? {
                  ...task.metadata,
                  inboxProposal: {
                    ...rawProposal,
                    resolution: "acknowledged",
                    resolvedAt: nowIso,
                    resolvedNote: input.reason?.trim() || null,
                  },
                }
              : task.metadata;
            this.upsertTaskRow({
              ...task,
              status: nextStatus,
              needsAction: false,
              metadata: nextMetadata,
              updatedAt: nowIso,
              completedAt: shouldAcknowledgeProposal ? nowIso : task.completedAt,
            });
            this.upsertReadReceiptRow({ taskId, userId, readAt: nowIso });
            this.events.append(
              "task",
              taskId,
              "task.status_changed",
              {
                taskId,
                from: task.status,
                to: nextStatus,
                needsAction: false,
                reason: input.reason ?? "dismiss_attention",
              },
              nowIso,
            );
            items.push({ taskId, status: "succeeded", taskStatus: nextStatus });
          }
          continue;
        }
        if (input.action === "archive") {
          if (task.archivedAt)
            items.push({
              taskId,
              status: "skipped",
              reason: "Already archived",
              taskStatus: task.status,
            });
          else if (task.status === "approval" || hasPendingApproval)
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot archive task while approval is pending",
              taskStatus: task.status,
            });
          else if (task.status === "blocked")
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot archive blocked task without resolving blocker",
              taskStatus: task.status,
            });
          else if (task.status === "in_progress" || hasActiveRun || hasActiveLease)
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot archive task with active run or lease",
              taskStatus: task.status,
            });
          else {
            const archivedAt = this.now().toISOString();
            this.upsertTaskRow({ ...task, archivedAt, updatedAt: archivedAt });
            this.events.append(
              "task",
              taskId,
              "task.archived",
              { taskId, archivedAt, reason: input.reason ?? null },
              archivedAt,
            );
            items.push({ taskId, status: "succeeded", taskStatus: task.status });
          }
          continue;
        }
        if (input.action === "cancel") {
          if (task.status === "cancelled" || task.status === "done")
            items.push({
              taskId,
              status: "skipped",
              reason: `Task is already ${task.status}`,
              taskStatus: task.status,
            });
          else if (task.status === "approval" || hasPendingApproval)
            items.push({
              taskId,
              status: "invalid_state",
              reason:
                "Task has pending approval; reject approval explicitly instead of batch cancel",
              taskStatus: task.status,
            });
          else if (task.status === "blocked")
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot silently cancel blocked task",
              taskStatus: task.status,
            });
          else if (hasActiveLease)
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot cancel task while a run holds an active lease",
              taskStatus: task.status,
            });
          else {
            const updated = this.updateTaskStatus(taskId, "cancelled", {
              reason: input.reason ?? "batch_cancel",
              command: "cancel",
            });
            items.push({ taskId, status: "succeeded", taskStatus: updated.status });
          }
          continue;
        }
        if (input.action === "delete") {
          if (hasActiveRun || hasActiveLease) {
            items.push({
              taskId,
              status: "invalid_state",
              reason: "Cannot delete task while a run or lease is active; cancel it first",
              taskStatus: task.status,
            });
          } else {
            const deletedAt = this.now().toISOString();
            this.db.prepare("DELETE FROM task_project_links WHERE task_id = ?").run(taskId);
            this.db.prepare("DELETE FROM read_receipts WHERE task_id = ?").run(taskId);
            this.db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
            this.events.append(
              "task",
              taskId,
              "task.deleted",
              { taskId, previousStatus: task.status, reason: input.reason ?? "batch_delete" },
              deletedAt,
            );
            items.push({ taskId, status: "succeeded", taskStatus: task.status });
          }
          continue;
        }
        if (hasActiveRun || hasActiveLease)
          items.push({
            taskId,
            status: "invalid_state",
            reason: "Task already has an active run or lease",
            taskStatus: task.status,
          });
        else if (task.status === "approval" || hasPendingApproval)
          items.push({
            taskId,
            status: "invalid_state",
            reason: "Cannot retry task with pending approval",
            taskStatus: task.status,
          });
        else if (task.status !== "failed" && task.status !== "cancelled")
          items.push({
            taskId,
            status: "invalid_state",
            reason: `Only failed or cancelled tasks can be retried (current status: ${task.status})`,
            taskStatus: task.status,
          });
        else {
          const updated = this.updateTaskStatus(taskId, "queued", {
            needsAction: false,
            reason: input.reason ?? "batch_retry",
            command: "retry",
          });
          items.push({ taskId, status: "succeeded", taskStatus: updated.status });
        }
      }

      const result: BatchTaskResult = {
        action: input.action,
        idempotencyKey: input.idempotencyKey ?? null,
        total: items.length,
        succeeded: items.filter((i) => i.status === "succeeded").length,
        skipped: items.filter((i) => i.status === "skipped").length,
        failed: items.filter((i) => i.status !== "succeeded" && i.status !== "skipped").length,
        items,
      };
      if (input.idempotencyKey) {
        this.idempotency.save({
          key: input.idempotencyKey,
          operation: `batch_task_${input.action}`,
          statusCode: 200,
          response: result,
          resourceType: "batch_task",
          resourceId: null,
          createdAt: this.now().toISOString(),
          expiresAt: null,
        });
      }
      return result;
    });
  }

  private rowToConversation(r: Record<string, unknown>): Conversation {
    return {
      id: String(r.id),
      botId: r.bot_id ? String(r.bot_id) : null,
      title: String(r.title),
      scope: String(r.scope) as Conversation["scope"],
      projectId: r.project_id ? String(r.project_id) : null,
      archivedAt: r.archived_at ? String(r.archived_at) : null,
      compactedAt: r.compacted_at ? String(r.compacted_at) : null,
      compactedSummary: r.compacted_summary ? String(r.compacted_summary) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  createConversation(input: CreateConversationInput): Conversation {
    const nowIso = this.now().toISOString();
    const conv: Conversation = {
      id: input.id ?? id("conv"),
      botId: input.botId ?? null,
      title: input.title.trim(),
      scope: input.scope ?? (input.projectId ? "project" : "global"),
      projectId: input.projectId ?? null,
      archivedAt: input.archivedAt ?? null,
      compactedAt: input.compactedAt ?? null,
      compactedSummary: input.compactedSummary ?? null,
      createdAt: input.createdAt ?? nowIso,
      updatedAt: input.updatedAt ?? nowIso,
    };
    this.db
      .prepare(
        `INSERT INTO conversations (id, bot_id, title, scope, project_id, archived_at, compacted_at, compacted_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           bot_id = excluded.bot_id,
           archived_at = COALESCE(excluded.archived_at, conversations.archived_at),
           compacted_at = COALESCE(excluded.compacted_at, conversations.compacted_at),
           compacted_summary = COALESCE(excluded.compacted_summary, conversations.compacted_summary),
           updated_at = excluded.updated_at`,
      )
      .run(
        conv.id,
        conv.botId,
        conv.title,
        conv.scope,
        conv.projectId,
        conv.archivedAt ?? null,
        conv.compactedAt ?? null,
        conv.compactedSummary ?? null,
        conv.createdAt,
        conv.updatedAt,
      );
    return this.getConversation(conv.id) ?? conv;
  }

  getConversation(conversationId: string): Conversation | null {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToConversation(row) : null;
  }

  listConversations(options?: ListConversationsOptions): Conversation[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (options?.archivedOnly) {
      clauses.push("archived_at IS NOT NULL");
    } else if (options?.includeArchived === false) {
      clauses.push("archived_at IS NULL");
    }
    if (options?.botId) {
      clauses.push("bot_id = ?");
      params.push(options.botId);
    }
    if (options?.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    const q = options?.q?.trim().toLowerCase() ?? "";
    if (q) {
      const like = `%${q}%`;
      clauses.push("(LOWER(title) LIKE ? OR LOWER(COALESCE(compacted_summary, '')) LIKE ?)");
      params.push(like, like);
    }
    const selectCols = options?.omitCompactedSummary
      ? "id, bot_id, title, scope, project_id, archived_at, compacted_at, NULL AS compacted_summary, created_at, updated_at"
      : "*";
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const limit =
      typeof options?.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
        ? Math.floor(options.limit)
        : null;
    const excludeIds = options?.excludeIds;
    if (excludeIds && excludeIds.size > 0) {
      const out: Conversation[] = [];
      const iter = this.db
        .prepare(`SELECT ${selectCols} FROM conversations${where} ORDER BY updated_at DESC`)
        .iterate(...params);
      for (const row of iter) {
        const idVal = String((row as Record<string, unknown>).id);
        if (excludeIds.has(idVal)) continue;
        out.push(this.rowToConversation(row as Record<string, unknown>));
        if (limit !== null && out.length >= limit) break;
      }
      return out;
    }
    const limitSql = limit !== null ? ` LIMIT ?` : "";
    if (limit !== null) params.push(limit);
    const rows = this.db
      .prepare(
        `SELECT ${selectCols} FROM conversations${where} ORDER BY updated_at DESC${limitSql}`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversation(r));
  }

  countArchivedConversationsByBot(filter?: {
    readonly botId?: string | undefined;
    readonly projectId?: string | undefined;
  }): {
    readonly archivedCount: number;
    readonly archivedCountByBot: Record<string, number>;
  } {
    const clauses = ["archived_at IS NOT NULL"];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter?.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter?.projectId) {
      clauses.push("project_id = ?");
      params.push(filter.projectId);
    }
    const rows = this.db
      .prepare(
        `SELECT COALESCE(bot_id, '') AS bot_id, COUNT(*) AS cnt
         FROM conversations
         WHERE ${clauses.join(" AND ")}
         GROUP BY COALESCE(bot_id, '')`,
      )
      .all(...params) as Array<{ bot_id: string; cnt: number }>;
    let archivedCount = 0;
    const archivedCountByBot: Record<string, number> = {};
    for (const row of rows) {
      const cnt = Number(row.cnt ?? 0);
      archivedCount += cnt;
      if (row.bot_id) {
        archivedCountByBot[row.bot_id] = cnt;
      }
    }
    return { archivedCount, archivedCountByBot };
  }

  listTopActiveConversationsByBot(options?: {
    readonly perBotLimit?: number | undefined;
    readonly excludeIds?: ReadonlySet<string> | undefined;
    readonly excludeScheduled?: boolean | undefined;
    readonly alwaysIncludeIds?: ReadonlySet<string> | undefined;
  }): Map<string, Conversation[]> {
    const perBotLimit = Math.max(1, options?.perBotLimit ?? 20);
    const excludeIds = options?.excludeIds;
    const excludeScheduled = options?.excludeScheduled === true;
    const alwaysIncludeIds = options?.alwaysIncludeIds;
    const byBot = new Map<string, Conversation[]>();
    const iter = this.db
      .prepare(
        `SELECT id, bot_id, title, scope, project_id, archived_at, compacted_at, NULL AS compacted_summary, created_at, updated_at
         FROM conversations
         WHERE archived_at IS NULL AND bot_id IS NOT NULL AND bot_id != ''
         ORDER BY updated_at DESC`,
      )
      .iterate();
    for (const rawRow of iter) {
      const row = rawRow as Record<string, unknown>;
      const convId = String(row.id);
      if (excludeIds?.has(convId)) continue;
      if (excludeScheduled && convId.startsWith("conv_sched_")) continue;
      const botId = String(row.bot_id);
      let bucket = byBot.get(botId);
      if (!bucket) {
        bucket = [];
        byBot.set(botId, bucket);
      }
      if (bucket.length < perBotLimit || alwaysIncludeIds?.has(convId)) {
        bucket.push(this.rowToConversation(row));
      }
    }
    return byBot;
  }

  countMessagesByConversationIds(conversationIds: ReadonlyArray<string>): Map<string, number> {
    const counts = new Map<string, number>();
    const uniqueIds = Array.from(new Set(conversationIds.filter((cid) => cid.trim().length > 0)));
    if (uniqueIds.length === 0) return counts;
    const chunkSize = 200;
    for (let start = 0; start < uniqueIds.length; start += chunkSize) {
      const chunk = uniqueIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      for (const row of this.db
        .prepare(
          `SELECT conversation_id, COUNT(*) AS cnt
           FROM conversation_messages
           WHERE conversation_id IN (${placeholders})
           GROUP BY conversation_id`,
        )
        .all(...chunk) as Array<{ conversation_id: string; cnt: number }>) {
        counts.set(String(row.conversation_id), Number(row.cnt ?? 0));
      }
    }
    return counts;
  }

  renameDefaultBotConversations(botId: string, previousName: string, nextName: string): number {
    const trimmedPrev = previousName.trim();
    const trimmedNext = nextName.trim();
    if (!botId.trim() || !trimmedPrev || !trimmedNext || trimmedPrev === trimmedNext) {
      return 0;
    }
    const res = this.db
      .prepare("UPDATE conversations SET title = ? WHERE bot_id = ? AND trim(title) = ?")
      .run(trimmedNext, botId, trimmedPrev);
    return Number(res.changes ?? 0);
  }

  archiveConversation(conversationId: string, archivedAt?: string): Conversation | null {
    const existing = this.getConversation(conversationId);
    if (!existing) return null;
    if (existing.archivedAt) return existing;
    const timestamp = archivedAt ?? this.now().toISOString();
    this.db
      .prepare("UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL")
      .run(timestamp, conversationId);
    return this.getConversation(conversationId);
  }

  unarchiveConversation(conversationId: string): Conversation | null {
    const existing = this.getConversation(conversationId);
    if (!existing) return null;
    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE conversations SET archived_at = NULL, updated_at = ? WHERE id = ?")
      .run(nowIso, conversationId);
    return this.getConversation(conversationId);
  }

  archiveConversations(
    conversationIds: ReadonlyArray<string>,
    archivedAt?: string,
  ): Conversation[] {
    const uniqueIds = Array.from(new Set(conversationIds.map((c) => c.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return [];
    const timestamp = archivedAt ?? this.now().toISOString();
    return this.database.transaction(() => {
      const archived: Conversation[] = [];
      const stmt = this.db.prepare(
        "UPDATE conversations SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
      );
      for (const convId of uniqueIds) {
        const res = stmt.run(timestamp, convId);
        if (Number(res.changes ?? 0) > 0) {
          const updated = this.getConversation(convId);
          if (updated) archived.push(updated);
        }
      }
      return archived;
    });
  }

  private findBusyConversationIds(): ReadonlySet<string> {
    const busy = new Set<string>();
    const pendingApprovalRows = this.db
      .prepare(
        "SELECT DISTINCT conversation_id FROM approvals WHERE status = 'pending' AND conversation_id IS NOT NULL",
      )
      .all() as Array<{ conversation_id?: string }>;
    for (const row of pendingApprovalRows) {
      if (row.conversation_id) busy.add(row.conversation_id);
    }
    const activeTaskRows = this.db
      .prepare(
        `SELECT DISTINCT t.source_conversation_id AS conv_id
         FROM tasks t
         WHERE t.source_conversation_id IS NOT NULL
           AND t.archived_at IS NULL
           AND (
             t.needs_action = 1
             OR t.status IN ('in_progress', 'needs_user', 'approval')
             OR EXISTS (
               SELECT 1 FROM runs r
               WHERE r.task_id = t.id
                 AND r.status IN ('queued', 'running', 'checkpointing', 'handoff')
             )
           )`,
      )
      .all() as Array<{ conv_id?: string }>;
    for (const row of activeTaskRows) {
      if (row.conv_id) busy.add(row.conv_id);
    }
    return busy;
  }

  private buildSummaryFromMessages(conv: Conversation): string {
    const rows = this.db
      .prepare(
        `SELECT sender_type, kind, content
         FROM conversation_messages
         WHERE conversation_id = ?
         ORDER BY sequence ASC`,
      )
      .all(conv.id) as Array<{ sender_type?: string; kind?: string; content?: string | null }>;

    const cleanSnippet = (text: string, maxLen: number): string => {
      const normalized = text.replace(/\s+/g, " ").trim();
      if (normalized.length <= maxLen) return normalized;
      return `${normalized.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
    };

    let firstUser = "";
    let lastAssistant = "";
    for (const row of rows) {
      const text = typeof row.content === "string" ? row.content.trim() : "";
      if (!text) continue;
      if (row.sender_type === "user" && !firstUser) {
        firstUser = cleanSnippet(text, 180);
      } else if (row.sender_type === "bot" || row.sender_type === "system") {
        lastAssistant = cleanSnippet(text, 360);
      }
    }

    const parts: string[] = [];
    if (firstUser) parts.push(`Request: ${firstUser}`);
    if (lastAssistant) parts.push(`Summary: ${lastAssistant}`);
    if (parts.length === 0) {
      return cleanSnippet(conv.title, 200);
    }
    return cleanSnippet(parts.join("\n"), 700);
  }

  compactConversation(
    conversationId: string,
    options?: {
      readonly summary?: string | null | undefined;
      readonly compactedAt?: string | undefined;
    },
  ): { readonly conversation: Conversation; readonly purgedMessageCount: number } | null {
    return this.database.transaction(() => {
      const existing = this.getConversation(conversationId);
      if (!existing) return null;
      const compactedAt = options?.compactedAt ?? this.now().toISOString();
      const summaryCandidate = options?.summary?.trim();
      const compactedSummary =
        summaryCandidate && summaryCandidate.length > 0
          ? summaryCandidate.slice(0, 700)
          : existing.compactedSummary?.trim() || this.buildSummaryFromMessages(existing);
      const deleted = this.db
        .prepare("DELETE FROM conversation_messages WHERE conversation_id = ?")
        .run(conversationId);
      const purgedMessageCount = Number(deleted.changes ?? 0);
      this.db
        .prepare(
          `UPDATE conversations
           SET archived_at = COALESCE(archived_at, ?),
               compacted_at = COALESCE(compacted_at, ?),
               compacted_summary = ?
           WHERE id = ?`,
        )
        .run(compactedAt, compactedAt, compactedSummary, conversationId);
      const updated = this.getConversation(conversationId);
      if (!updated) return null;
      return { conversation: updated, purgedMessageCount };
    });
  }

  listCompactionCandidateIds(options: {
    readonly scheduleAutoArchiveAfterDays: number | null;
    readonly conversationAutoArchiveAfterDays: number | null;
    readonly compactAfterDays: number | null;
    readonly protectedConversationIds?: ReadonlySet<string> | undefined;
    readonly now?: Date | undefined;
  }): string[] {
    if (options.compactAfterDays === null) return [];
    const nowMs = (options.now ?? this.now()).getTime();
    const compactCutoffIso = new Date(nowMs - options.compactAfterDays * 86_400_000).toISOString();
    const schedCutoffIso =
      options.scheduleAutoArchiveAfterDays !== null
        ? new Date(nowMs - options.scheduleAutoArchiveAfterDays * 86_400_000).toISOString()
        : null;
    const convCutoffIso =
      options.conversationAutoArchiveAfterDays !== null
        ? new Date(nowMs - options.conversationAutoArchiveAfterDays * 86_400_000).toISOString()
        : null;
    const busy = this.findBusyConversationIds();
    const protectedIds = options.protectedConversationIds;

    const rows = this.listConversations();
    const candidates: string[] = [];
    for (const conv of rows) {
      if (conv.compactedAt) continue;
      if (busy.has(conv.id) || protectedIds?.has(conv.id)) continue;
      const isSchedule = conv.id.startsWith("conv_sched_");
      const wouldBeArchived =
        Boolean(conv.archivedAt) ||
        (isSchedule && schedCutoffIso !== null && conv.updatedAt <= schedCutoffIso) ||
        (!isSchedule && convCutoffIso !== null && conv.updatedAt <= convCutoffIso);
      if (!wouldBeArchived) continue;
      if (conv.updatedAt <= compactCutoffIso) {
        candidates.push(conv.id);
      }
    }
    return candidates;
  }

  runConversationMaintenance(
    options: RunConversationMaintenanceOptions,
  ): RunConversationMaintenanceResult {
    const nowDate = options.now ?? this.now();
    const nowIso = nowDate.toISOString();
    const nowMs = nowDate.getTime();
    const schedCutoffIso =
      options.scheduleAutoArchiveAfterDays !== null
        ? new Date(nowMs - options.scheduleAutoArchiveAfterDays * 86_400_000).toISOString()
        : null;
    const convCutoffIso =
      options.conversationAutoArchiveAfterDays !== null
        ? new Date(nowMs - options.conversationAutoArchiveAfterDays * 86_400_000).toISOString()
        : null;
    const compactCutoffIso =
      options.compactAfterDays !== null
        ? new Date(nowMs - options.compactAfterDays * 86_400_000).toISOString()
        : null;

    const busy = this.findBusyConversationIds();
    const protectedIds = options.protectedConversationIds;

    const archivedIds: string[] = [];
    const compactedIds: string[] = [];
    let purgedMessageCount = 0;
    let purgedOccurrenceCount = 0;
    let prunedAuxiliaryCount = 0;

    this.database.transaction(() => {
      const conversations = this.listConversations();

      // 1. Auto-archive idle conversations past retention threshold.
      const toArchive: string[] = [];
      for (const conv of conversations) {
        if (conv.archivedAt) continue;
        if (busy.has(conv.id) || protectedIds?.has(conv.id)) continue;
        const isSchedule = conv.id.startsWith("conv_sched_");
        if (isSchedule) {
          if (schedCutoffIso !== null && conv.updatedAt <= schedCutoffIso) {
            toArchive.push(conv.id);
          }
        } else if (convCutoffIso !== null && conv.updatedAt <= convCutoffIso) {
          toArchive.push(conv.id);
        }
      }
      if (toArchive.length > 0) {
        const archived = this.archiveConversations(toArchive, nowIso);
        for (const item of archived) archivedIds.push(item.id);
      }

      // 2. Compact archived cold conversations past compaction threshold (preserve summary, drop heavy messages).
      if (compactCutoffIso !== null) {
        const refreshed = this.listConversations();
        for (const conv of refreshed) {
          if (!conv.archivedAt || conv.compactedAt) continue;
          if (busy.has(conv.id) || protectedIds?.has(conv.id)) continue;
          if (conv.updatedAt > compactCutoffIso) continue;
          const result = this.compactConversation(conv.id, {
            summary: options.summaryByConversationId?.get(conv.id),
            compactedAt: nowIso,
          });
          if (result) {
            compactedIds.push(conv.id);
            purgedMessageCount += result.purgedMessageCount;
          }
        }

        // 3. Purge old terminal schedule occurrences beyond the compaction window.
        const occRes = this.db
          .prepare(
            `DELETE FROM schedule_occurrences
             WHERE status IN ('completed', 'failed', 'skipped', 'canceled')
               AND COALESCE(completed_at, started_at, scheduled_at) <= ?`,
          )
          .run(compactCutoffIso);
        purgedOccurrenceCount = Number(occRes.changes ?? 0);
      }

      // 4. Prune unbounded auxiliary append-only tables while keeping recent history per entity.
      prunedAuxiliaryCount = this.pruneAuxiliaryHistory(nowMs);
    });

    const reclaim = this.database.reclaimSpace({
      allowFullVacuum:
        options.allowFullVacuum ||
        options.trigger === "manual" ||
        purgedMessageCount > 0 ||
        purgedOccurrenceCount > 0 ||
        prunedAuxiliaryCount > 0,
    });

    return {
      archivedIds,
      compactedIds,
      purgedMessageCount,
      purgedOccurrenceCount,
      reclaimedBytes: reclaim.reclaimedBytes,
      databaseBytes: reclaim.afterBytes,
      reclaimableBytes: reclaim.reclaimableBytes,
    };
  }

  private pruneAuxiliaryHistory(nowMs: number): number {
    const nowIso = new Date(nowMs).toISOString();
    const cutoff7d = new Date(nowMs - 7 * 86_400_000).toISOString();
    const cutoff14d = new Date(nowMs - 14 * 86_400_000).toISOString();
    const cutoff30d = new Date(nowMs - 30 * 86_400_000).toISOString();
    const cutoff90d = new Date(nowMs - 90 * 86_400_000).toISOString();
    let totalDeleted = 0;

    const del = (sql: string, ...params: Array<string | number>) => {
      const res = this.db.prepare(sql).run(...params);
      totalDeleted += Number(res.changes ?? 0);
    };

    del(
      `DELETE FROM idempotency_keys
       WHERE (expires_at IS NOT NULL AND expires_at <= ?)
          OR created_at < ?`,
      nowIso,
      cutoff7d,
    );
    del(
      `DELETE FROM events
       WHERE occurred_at < ?
         AND global_seq NOT IN (
           SELECT global_seq FROM events ORDER BY global_seq DESC LIMIT 2000
         )`,
      cutoff30d,
    );
    del(
      `DELETE FROM run_events
       WHERE occurred_at < ?
         AND run_id NOT IN (
           SELECT id FROM runs WHERE status IN ('queued', 'running', 'checkpointing', 'handoff')
         )`,
      cutoff30d,
    );
    del(
      `DELETE FROM run_stream_events
       WHERE occurred_at < ?
         AND run_id NOT IN (
           SELECT id FROM runs WHERE status IN ('queued', 'running', 'checkpointing', 'handoff')
         )`,
      cutoff30d,
    );
    del(
      `DELETE FROM project_health
       WHERE observed_at < ?
         AND id NOT IN (
           SELECT id FROM (
             SELECT id,
               ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY observed_at DESC, id DESC) AS rn
             FROM project_health
           ) WHERE rn <= 5
         )`,
      cutoff30d,
    );
    del(
      `DELETE FROM quota_snapshots
       WHERE observed_at < ?
         AND id NOT IN (
           SELECT id FROM (
             SELECT id,
               ROW_NUMBER() OVER (
                 PARTITION BY account_id, provider, COALESCE(model, ''), window
                 ORDER BY observed_at DESC, id DESC
               ) AS rn
             FROM quota_snapshots
           ) WHERE rn <= 3
         )`,
      cutoff14d,
    );
    const staleQuickCmdWhere = `status NOT IN ('running', 'queued')
       AND COALESCE(finished_at, started_at) < ?
       AND id NOT IN (
         SELECT id FROM (
           SELECT id,
             ROW_NUMBER() OVER (PARTITION BY command_id ORDER BY started_at DESC, id DESC) AS rn
           FROM quick_command_runs
         ) WHERE rn <= 20
       )`;
    const staleQuickCmdRows = this.db
      .prepare(`SELECT log_path FROM quick_command_runs WHERE ${staleQuickCmdWhere}`)
      .all(cutoff30d) as Array<{ log_path?: string | null }>;
    del(`DELETE FROM quick_command_runs WHERE ${staleQuickCmdWhere}`, cutoff30d);
    const candidateLogs = new Set<string>();
    for (const row of staleQuickCmdRows) {
      if (typeof row.log_path === "string" && row.log_path.endsWith(".log")) {
        candidateLogs.add(row.log_path);
      }
    }
    if (candidateLogs.size > 0) {
      const stillReferencedStmt = this.db.prepare(
        "SELECT 1 FROM quick_command_runs WHERE log_path = ? LIMIT 1",
      );
      for (const logPath of candidateLogs) {
        if (stillReferencedStmt.get(logPath) !== undefined) continue;
        try {
          if (NodeFS.statSync(logPath).isFile()) {
            NodeFS.unlinkSync(logPath);
          }
        } catch {
          // Best-effort cleanup of orphaned quick-command log files.
        }
      }
    }
    del("DELETE FROM secret_access_logs WHERE created_at < ?", cutoff90d);
    del("DELETE FROM audit_records WHERE created_at < ?", cutoff90d);

    return totalDeleted;
  }

  getConversationMaintenanceStats(): ConversationMaintenanceStats {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived,
           SUM(CASE WHEN compacted_at IS NOT NULL THEN 1 ELSE 0 END) AS compacted
         FROM conversations`,
      )
      .get() as
      | { total?: number; active?: number; archived?: number; compacted?: number }
      | undefined;
    const storage = this.database.inspectStorage();
    return {
      totalConversations: Number(row?.total ?? 0),
      activeConversations: Number(row?.active ?? 0),
      archivedConversations: Number(row?.archived ?? 0),
      compactedConversations: Number(row?.compacted ?? 0),
      databaseBytes: storage.databaseBytes,
      reclaimableBytes: storage.reclaimableBytes,
    };
  }

  addConversationMessage(input: AddConversationMessageInput): ConversationMessage {
    return this.database.transaction(() => {
      const seqRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM conversation_messages WHERE conversation_id = ?",
        )
        .get(input.conversationId) as { max_seq: number };
      const sequence = Number(seqRow.max_seq) + 1;
      const nowIso = this.now().toISOString();
      const msg: ConversationMessage = {
        id: input.id ?? id("msg"),
        conversationId: input.conversationId,
        senderType: input.senderType,
        senderId: input.senderId,
        targetBotId: input.targetBotId ?? null,
        sourceConversationId: input.sourceConversationId ?? null,
        linkedSubconversationId: input.linkedSubconversationId ?? null,
        taskId: input.taskId ?? null,
        runId: input.runId ?? null,
        handoffId: input.handoffId ?? null,
        approvalId: input.approvalId ?? null,
        kind: input.kind ?? "text",
        contentRef: input.contentRef ?? "",
        content: input.content,
        sequence,
        metadata: input.metadata ?? {},
        createdAt: nowIso,
      };
      this.db
        .prepare(
          `INSERT INTO conversation_messages
            (id, conversation_id, sequence, sender_type, sender_id, target_bot_id, source_conversation_id, linked_subconversation_id, task_id, run_id, handoff_id, approval_id, kind, content_ref, content, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          msg.id,
          msg.conversationId,
          sequence,
          msg.senderType,
          msg.senderId,
          msg.targetBotId,
          msg.sourceConversationId,
          msg.linkedSubconversationId,
          msg.taskId,
          msg.runId,
          msg.handoffId ?? null,
          msg.approvalId ?? null,
          msg.kind,
          msg.contentRef,
          msg.content ?? null,
          JSON.stringify(msg.metadata ?? {}),
          msg.createdAt,
        );
      this.db
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(nowIso, msg.conversationId);
      return msg;
    });
  }

  getConversationMessage(messageId: string): ConversationMessage | null {
    const r = this.db.prepare("SELECT * FROM conversation_messages WHERE id = ?").get(messageId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      conversationId: String(r.conversation_id),
      senderType: String(r.sender_type) as ConversationMessage["senderType"],
      senderId: String(r.sender_id),
      targetBotId: r.target_bot_id ? String(r.target_bot_id) : null,
      sourceConversationId: r.source_conversation_id ? String(r.source_conversation_id) : null,
      linkedSubconversationId: r.linked_subconversation_id
        ? String(r.linked_subconversation_id)
        : null,
      taskId: r.task_id ? String(r.task_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      handoffId: r.handoff_id ? String(r.handoff_id) : null,
      approvalId: r.approval_id ? String(r.approval_id) : null,
      kind: String(r.kind) as ConversationMessageKind,
      contentRef: String(r.content_ref),
      content: r.content !== null && r.content !== undefined ? String(r.content) : undefined,
      sequence: Number(r.sequence),
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      createdAt: String(r.created_at),
    };
  }

  updateConversationMessage(
    messageId: string,
    patch: {
      content?: string | undefined;
      runId?: string | null | undefined;
      metadata?: Record<string, unknown> | undefined;
    },
  ): ConversationMessage | null {
    return this.database.transaction(() => {
      const existing = this.getConversationMessage(messageId);
      if (!existing) return null;
      const nextContent = patch.content !== undefined ? patch.content : existing.content;
      const nextRunId = patch.runId !== undefined ? patch.runId : existing.runId;
      const nextMetadata =
        patch.metadata !== undefined
          ? { ...existing.metadata, ...patch.metadata }
          : (existing.metadata ?? {});
      const nowIso = this.now().toISOString();
      this.db
        .prepare(
          "UPDATE conversation_messages SET content = ?, run_id = ?, metadata = ? WHERE id = ?",
        )
        .run(nextContent ?? null, nextRunId, JSON.stringify(nextMetadata), messageId);
      this.db
        .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(nowIso, existing.conversationId);
      return {
        ...existing,
        content: nextContent,
        runId: nextRunId,
        metadata: nextMetadata,
      };
    });
  }

  getConversationOwner(id: string) {
    return this.db
      .prepare("SELECT bot_id AS botId, project_id AS projectId FROM conversations WHERE id = ?")
      .get(id) as { botId: string | null; projectId: string | null } | undefined;
  }

  listMemoryHistoryPage(input: {
    cutoff: string;
    cursor: { createdAt: string; messageId: string } | null;
    limit: number;
  }) {
    const { cutoff, cursor, limit } = input;
    const before = cursor && cursor.createdAt <= cutoff ? cursor : null;
    const rows = this.db
      .prepare(`
      SELECT id, created_at, conversation_id, sender_type, sender_id, target_bot_id,
        CASE WHEN length(content) <= 16384 THEN content END AS content,
        CASE WHEN length(metadata) <= 16384 THEN metadata END AS metadata
      FROM conversation_messages
      WHERE ${before ? "(created_at, id) < (?, ?)" : "created_at <= ?"}
        AND kind = 'text' AND task_id IS NULL AND run_id IS NULL AND handoff_id IS NULL AND approval_id IS NULL
        AND source_conversation_id IS NULL AND linked_subconversation_id IS NULL
        AND (sender_type = 'bot' OR (sender_type = 'user' AND sender_id = 'local-user'))
      ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...(before ? [before.createdAt, before.messageId] : [cutoff]), limit);
    const last = rows.at(-1);
    const messages = rows.flatMap((row) => {
      const meta = parseJson<Record<string, unknown> | null>(row.metadata, null);
      if (
        !row.content ||
        !meta ||
        meta.hostMessageId ||
        meta.runId ||
        meta.threadId ||
        meta.scheduleId ||
        meta.source === "schedule" ||
        meta.proposedPlanMarkdown ||
        meta.interactionMode === "plan" ||
        meta.sourcePlanRef ||
        (row.sender_type === "bot" && meta.status !== "completed")
      )
        return [];
      return [
        {
          messageId: String(row.id),
          createdAt: String(row.created_at),
          conversationId: String(row.conversation_id),
          botId:
            row.sender_type === "bot"
              ? String(row.sender_id)
              : row.target_bot_id
                ? String(row.target_bot_id)
                : null,
          role: row.sender_type === "user" ? ("user" as const) : ("assistant" as const),
          text: String(row.content),
        },
      ];
    });
    return {
      messages,
      nextCursor:
        last && rows.length === limit
          ? { createdAt: String(last.created_at), messageId: String(last.id) }
          : null,
    };
  }

  listConversationMessages(conversationId: string, limit = 500): ConversationMessage[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence ASC LIMIT ?",
      )
      .all(conversationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r));
  }

  findReplyForRun(conversationId: string, runId: string): ConversationMessage | null {
    const row = this.db
      .prepare(
        "SELECT * FROM conversation_messages WHERE conversation_id = ? AND run_id = ? AND sender_type <> 'user' ORDER BY sequence DESC LIMIT 1",
      )
      .get(conversationId, runId) as Record<string, unknown> | undefined;
    return row ? this.rowToConversationMessage(row) : null;
  }

  hasHostUserMessage(conversationId: string, messageId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM conversation_messages
        WHERE conversation_id = ? AND sender_type = 'user'
          AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.hostMessageId') END = ?
        LIMIT 1`,
      )
      .get(conversationId, messageId);
  }

  listRecentConversationMessages(conversationId: string, limit = 20): ConversationMessage[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?",
      )
      .all(conversationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r)).reverse();
  }

  listRecentMessagesByConversationIds(
    conversationIds: ReadonlyArray<string>,
    limitPerConv = 20,
    options?: { readonly previewOnly?: boolean | undefined },
  ): Map<string, ConversationMessage[]> {
    const result = new Map<string, ConversationMessage[]>();
    const uniqueIds = Array.from(new Set(conversationIds.filter((id) => id.trim().length > 0)));
    if (uniqueIds.length === 0 || limitPerConv <= 0) {
      return result;
    }
    const selectCols = options?.previewOnly
      ? `id, conversation_id, sequence, sender_type, sender_id, target_bot_id,
         source_conversation_id, linked_subconversation_id, task_id, run_id,
         handoff_id, approval_id, kind, content_ref,
         substr(content, 1, 2048) AS content,
         CASE
           WHEN content IS NOT NULL AND trim(content, char(9, 10, 13, 32)) != '' AND json_valid(metadata)
           THEN json_remove(metadata, '$.process.steps')
           ELSE metadata
         END AS metadata,
         created_at`
      : "*";
    const chunkSize = 200;
    for (let start = 0; start < uniqueIds.length; start += chunkSize) {
      const chunk = uniqueIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT * FROM (
             SELECT ${selectCols}, ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY sequence DESC) AS __rn
             FROM conversation_messages
             WHERE conversation_id IN (${placeholders})
           )
           WHERE __rn <= ?
           ORDER BY conversation_id, __rn DESC`,
        )
        .all(...chunk, limitPerConv) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const msg = this.rowToConversationMessage(row);
        let list = result.get(msg.conversationId);
        if (!list) {
          list = [];
          result.set(msg.conversationId, list);
        }
        list.push(msg);
      }
    }
    return result;
  }

  // The web timeline reconstructs old messages and file diffs. It renders all other
  // work from the thread stream. Decode one record at a time, keeping full history on disk.
  listRecentTimelineMessages(conversationId: string, limit: number): ConversationMessage[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?",
      )
      .iterate(conversationId, limit);
    const messages: ConversationMessage[] = [];
    for (const row of rows) {
      const message = this.rowToConversationMessage(row);
      const process = message.metadata?.process;
      if (
        process &&
        typeof process === "object" &&
        "steps" in process &&
        Array.isArray(process.steps)
      ) {
        process.steps = process.steps.filter(
          (step: unknown) =>
            step !== null &&
            typeof step === "object" &&
            "type" in step &&
            step.type === "file_change",
        );
      }
      messages.push(message);
    }
    return messages.reverse();
  }

  listRecentConversationMessageCards(conversationId: string, limit: number) {
    const rows = this.db
      .prepare(
        `SELECT
           id,
           run_id,
           CASE WHEN json_valid(metadata) THEN json_remove(metadata, '$.process') ELSE metadata END AS metadata
         FROM (
           SELECT id, run_id, metadata, sequence
           FROM conversation_messages
           WHERE conversation_id = ?
           ORDER BY sequence DESC
           LIMIT ?
         )
         WHERE metadata IS NOT NULL
           AND metadata != '{}'
           AND (
             instr(metadata, 'hostMessageId') > 0
             OR instr(metadata, 'Card') > 0
             OR instr(metadata, 'projectAction') > 0
             OR instr(metadata, 'quickCommandProposal') > 0
             OR instr(metadata, 'bot_onboarding') > 0
           )
         ORDER BY sequence DESC`,
      )
      .all(conversationId, limit);
    const cards: Pick<ConversationMessage, "id" | "runId" | "metadata">[] = [];
    for (const row of rows) {
      const meta = parseJson<Record<string, unknown> | null>(row.metadata, null);
      if (!meta) continue;
      const {
        hostMessageId,
        choiceCard,
        formCard,
        systemReleaseCard,
        proactiveCard,
        projectAction,
        quickCommandProposal,
        kind,
        suggestedDirections,
        locale,
      } = meta;
      // Host IDs can link a card in turnEnrichments even when the message has no card of its own.
      if (
        !hostMessageId &&
        !choiceCard &&
        !formCard &&
        !systemReleaseCard &&
        !proactiveCard &&
        !projectAction &&
        !quickCommandProposal &&
        kind !== "bot_onboarding"
      )
        continue;
      cards.push({
        id: String(row.id),
        runId: row.run_id ? String(row.run_id) : null,
        metadata: {
          hostMessageId,
          choiceCard,
          formCard,
          systemReleaseCard,
          proactiveCard,
          projectAction,
          quickCommandProposal,
          ...(kind === "bot_onboarding" || kind === "proactive_briefing"
            ? { kind, suggestedDirections, locale }
            : {}),
        },
      });
    }
    return cards.reverse();
  }

  /**
   * Fetches the latest visible message preview per conversation using the `(conversation_id, sequence)`
   * index without loading full message bodies or parsing JSON metadata.
   */
  getLatestConversationMessagePreviews(conversationIds: ReadonlyArray<string>): Map<
    string,
    {
      readonly preview: string;
      readonly role: "user" | "assistant" | "system";
      readonly createdAt: string;
    }
  > {
    const result = new Map<
      string,
      {
        readonly preview: string;
        readonly role: "user" | "assistant" | "system";
        readonly createdAt: string;
      }
    >();
    const uniqueIds = Array.from(new Set(conversationIds.filter((cid) => cid.trim().length > 0)));
    if (uniqueIds.length === 0) return result;
    const chunkSize = 200;
    for (let start = 0; start < uniqueIds.length; start += chunkSize) {
      const chunk = uniqueIds.slice(start, start + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT conversation_id, sender_type, content_prefix, created_at
           FROM (
             SELECT
               conversation_id,
               sender_type,
               substr(content, 1, 512) AS content_prefix,
               created_at,
               ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY sequence DESC) AS __rn
             FROM conversation_messages
             WHERE conversation_id IN (${placeholders})
               AND kind NOT IN ('status', 'handoff_event')
               AND content IS NOT NULL
               AND trim(content, char(9, 10, 13, 32)) != ''
           )
           WHERE __rn = 1`,
        )
        .all(...chunk) as Array<{
        readonly conversation_id?: unknown;
        readonly sender_type?: unknown;
        readonly content_prefix?: unknown;
        readonly created_at?: unknown;
      }>;
      for (const row of rows) {
        if (typeof row.conversation_id !== "string" || typeof row.content_prefix !== "string") {
          continue;
        }
        const text = row.content_prefix.replace(/\s+/g, " ").trim();
        if (!text) continue;
        const role =
          row.sender_type === "user"
            ? "user"
            : row.sender_type === "system"
              ? "system"
              : "assistant";
        result.set(row.conversation_id, {
          preview: text.length > 220 ? `${text.slice(0, 220)}…` : text,
          role,
          createdAt: typeof row.created_at === "string" ? row.created_at : "",
        });
      }
    }
    return result;
  }

  listInFlightConversationMessages(limit = 200): ConversationMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE sender_type != 'user'
           AND json_extract(metadata, '$.status') IN ('pending', 'streaming', 'queued')
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r));
  }

  listRestartInterruptedConversationMessages(limit = 100): ConversationMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE sender_type != 'user'
           AND json_extract(metadata, '$.status') = 'failed'
           AND json_extract(metadata, '$.error') = 'interrupted_by_restart'
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r));
  }

  listRecoverableMessagesForThread(threadId: string, limit = 20): ConversationMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE sender_type != 'user'
           AND json_extract(metadata, '$.threadId') = ?
           AND (
             json_extract(metadata, '$.status') IN ('pending', 'streaming')
             OR (
               json_extract(metadata, '$.status') = 'failed'
               AND json_extract(metadata, '$.error') = 'interrupted_by_restart'
             )
           )
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(threadId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r));
  }

  private rowToConversationMessage(r: Record<string, unknown>): ConversationMessage {
    return {
      id: String(r.id),
      conversationId: String(r.conversation_id),
      senderType: String(r.sender_type) as ConversationMessage["senderType"],
      senderId: String(r.sender_id),
      targetBotId: r.target_bot_id ? String(r.target_bot_id) : null,
      sourceConversationId: r.source_conversation_id ? String(r.source_conversation_id) : null,
      linkedSubconversationId: r.linked_subconversation_id
        ? String(r.linked_subconversation_id)
        : null,
      taskId: r.task_id ? String(r.task_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      handoffId: r.handoff_id ? String(r.handoff_id) : null,
      approvalId: r.approval_id ? String(r.approval_id) : null,
      kind: String(r.kind) as ConversationMessageKind,
      contentRef: String(r.content_ref),
      content: r.content ? String(r.content) : undefined,
      sequence: Number(r.sequence),
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      createdAt: String(r.created_at),
    };
  }

  upsertThreadTurnContext(input: UpsertThreadTurnContextInput): ThreadTurnEnrichment {
    const threadId = input.threadId.trim();
    const messageId = input.messageId.trim();
    if (!threadId || !messageId) {
      throw new Error("threadId and messageId are required");
    }

    return this.database.transaction(() => {
      const existing = this.db
        .prepare("SELECT * FROM botvis_thread_turn_context WHERE thread_id = ? AND message_id = ?")
        .get(threadId, messageId) as Record<string, unknown> | undefined;

      const existingPayload = existing
        ? parseJson<Record<string, unknown>>(existing.payload_json, {})
        : {};
      const mergedPayload = mergeThreadTurnPayload(existingPayload, input.patch);
      const botId =
        input.botId !== undefined
          ? (input.botId ?? null)
          : existing?.bot_id
            ? String(existing.bot_id)
            : null;
      const projectId =
        input.projectId !== undefined
          ? (input.projectId ?? null)
          : existing?.project_id
            ? String(existing.project_id)
            : null;
      const nowIso = this.now().toISOString();
      const createdAt = existing ? String(existing.created_at) : nowIso;
      const updatedAt = nowIso;

      this.db
        .prepare(
          `INSERT INTO botvis_thread_turn_context
            (thread_id, message_id, bot_id, project_id, payload_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(thread_id, message_id) DO UPDATE SET
            bot_id = excluded.bot_id,
            project_id = excluded.project_id,
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at`,
        )
        .run(
          threadId,
          messageId,
          botId,
          projectId,
          JSON.stringify(mergedPayload),
          createdAt,
          updatedAt,
        );

      return buildThreadTurnEnrichment({
        threadId,
        messageId,
        botId,
        projectId,
        payload: mergedPayload,
        createdAt,
        updatedAt,
      });
    });
  }

  getThreadTurnProjectId(threadId: string, messageId: string): string | null {
    const row = this.db
      .prepare(
        "SELECT project_id FROM botvis_thread_turn_context WHERE thread_id = ? AND message_id = ?",
      )
      .get(threadId, messageId);
    return typeof row?.project_id === "string" ? row.project_id : null;
  }

  listThreadTurnContexts(threadId: string, limit = 200): ThreadTurnEnrichment[] {
    const trimmedThreadId = threadId.trim();
    if (!trimmedThreadId) return [];
    const safeLimit = Math.max(1, Math.min(limit, 1000));
    const rows = this.db
      .prepare(
        `SELECT * FROM botvis_thread_turn_context
         WHERE thread_id = ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT ?`,
      )
      .all(trimmedThreadId, safeLimit) as Array<Record<string, unknown>>;
    return rows.map((row) =>
      buildThreadTurnEnrichment({
        threadId: String(row.thread_id),
        messageId: String(row.message_id),
        botId: row.bot_id ? String(row.bot_id) : null,
        projectId: row.project_id ? String(row.project_id) : null,
        payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      }),
    );
  }

  listTasksForThread(
    threadId: string,
    conversationId?: string | null,
    _projectId?: string | null,
  ): Task[] {
    const trimmedThreadId = threadId.trim();
    const trimmedConvId = conversationId?.trim() || null;
    if (!trimmedThreadId && !trimmedConvId) return [];

    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (trimmedThreadId) {
      clauses.push("json_extract(t.metadata, '$.sourceThreadId') = ?");
      params.push(trimmedThreadId);
    }
    if (trimmedConvId) {
      clauses.push("t.source_conversation_id = ?");
      params.push(trimmedConvId);
    }
    const rows = this.db
      .prepare(
        `SELECT t.* FROM tasks t
         WHERE ${clauses.join(" OR ")}
         ORDER BY t.created_at DESC, t.updated_at DESC, t.rowid DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map(rowToTask);
  }

  listReconcilableTasksForConversation(conversationId: string): Task[] {
    const trimmedConvId = conversationId.trim();
    if (!trimmedConvId) return [];
    const rows = this.db
      .prepare(
        `SELECT t.* FROM tasks t
         WHERE t.status IN ('in_progress', 'queued', 'failed', 'cancelled')
           AND (
             t.source_conversation_id = ?
             OR (json_valid(t.metadata) AND json_extract(t.metadata, '$.targetConversationId') = ?)
           )
         ORDER BY t.updated_at DESC, t.rowid DESC
         LIMIT 200`,
      )
      .all(trimmedConvId, trimmedConvId) as Array<Record<string, unknown>>;
    return rows.map(rowToTask);
  }
}

function dedupeKeyForItem(item: unknown): string {
  if (item !== null && typeof item === "object" && !Array.isArray(item)) {
    const record = item as Record<string, unknown>;
    if (typeof record.id === "string" && record.id.length > 0) {
      return `id:${record.id}`;
    }
    if (typeof record.entityId === "string" && record.entityId.length > 0) {
      return `entityId:${record.entityId}`;
    }
  }
  return `json:${JSON.stringify(item)}`;
}

function dedupeMergedArray(prev: unknown[], next: unknown[]): unknown[] {
  const byKey = new Map<string, unknown>();
  for (const item of prev) {
    byKey.set(dedupeKeyForItem(item), item);
  }
  for (const item of next) {
    byKey.set(dedupeKeyForItem(item), item);
  }
  return Array.from(byKey.values());
}

function mergeThreadTurnPayload(
  existing: Record<string, unknown>,
  patch: ThreadTurnEnrichmentPayload,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      const prev = Array.isArray(merged[key]) ? (merged[key] as unknown[]) : [];
      merged[key] = dedupeMergedArray(prev, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function buildThreadTurnEnrichment(input: {
  threadId: string;
  messageId: string;
  botId: string | null;
  projectId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}): ThreadTurnEnrichment {
  return {
    ...(input.payload as ThreadTurnEnrichmentPayload),
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  };
}
