// @effect-diagnostics globalDate:off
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
  idea: ["queued", "cancelled"],
  queued: ["in_progress", "cancelled"],
  in_progress: ["needs_user", "approval", "to_verify", "failed", "blocked", "cancelled"],
  needs_user: ["queued", "cancelled"],
  approval: ["queued", "cancelled"],
  blocked: ["queued", "cancelled"],
  failed: ["queued", "cancelled"],
  to_verify: ["done", "queued", "failed", "cancelled"],
  done: ["queued"],
  cancelled: ["queued"],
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
  id?: string | undefined;
  botId?: string | null | undefined;
  title: string;
  scope?: Conversation["scope"] | undefined;
  projectId?: string | null | undefined;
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
    const receipts = new Map(
      (
        this.db
          .prepare("SELECT task_id, read_at FROM read_receipts WHERE user_id = ?")
          .all(userId) as Array<{ task_id: string; read_at: string }>
      ).map((r) => [r.task_id, r.read_at]),
    );
    const linksByTask = new Map<string, string[]>();
    for (const r of this.db
      .prepare("SELECT task_id, project_id FROM task_project_links ORDER BY display_order ASC")
      .all() as Array<{ task_id: string; project_id: string }>) {
      const arr = linksByTask.get(r.task_id) ?? [];
      if (!arr.includes(r.project_id)) arr.push(r.project_id);
      linksByTask.set(r.task_id, arr);
    }
    const childCounts = new Map(
      (
        this.db
          .prepare(
            "SELECT parent_task_id, COUNT(*) AS c FROM tasks WHERE parent_task_id IS NOT NULL GROUP BY parent_task_id",
          )
          .all() as Array<{ parent_task_id: string; c: number }>
      ).map((r) => [r.parent_task_id, Number(r.c)]),
    );
    const activeRuns = new Map(
      (
        this.db
          .prepare(
            "SELECT task_id, COUNT(*) AS c FROM runs WHERE status IN ('queued','running','checkpointing','handoff') GROUP BY task_id",
          )
          .all() as Array<{ task_id: string; c: number }>
      ).map((r) => [r.task_id, Number(r.c)]),
    );
    const pendingApprovals = new Map(
      (
        this.db
          .prepare(
            "SELECT task_id, COUNT(*) AS c FROM approvals WHERE status = 'pending' GROUP BY task_id",
          )
          .all() as Array<{ task_id: string; c: number }>
      ).map((r) => [r.task_id, Number(r.c)]),
    );

    const enriched: InboxTask[] = [];
    for (const task of allTasks) {
      const readAt = receipts.get(task.id) ?? null;
      const isRead = readAt !== null;
      if (filter === "unread" && isRead) continue;
      enriched.push({
        ...task,
        isRead,
        readAt,
        linkedProjectIds:
          linksByTask.get(task.id) ?? (task.primaryProjectId ? [task.primaryProjectId] : []),
        childCount: childCounts.get(task.id) ?? 0,
        activeRunCount: activeRuns.get(task.id) ?? 0,
        pendingApprovalCount: pendingApprovals.get(task.id) ?? 0,
      });
    }
    const offset = Math.max(0, options.offset ?? 0);
    return enriched.slice(offset, offset + (options.limit ?? 100));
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
            this.upsertTaskRow({ ...task, needsAction: false, updatedAt: nowIso });
            this.upsertReadReceiptRow({ taskId, userId, readAt: nowIso });
            this.events.append(
              "task",
              taskId,
              "task.status_changed",
              {
                taskId,
                from: task.status,
                to: task.status,
                needsAction: false,
                reason: input.reason ?? "dismiss_attention",
              },
              nowIso,
            );
            items.push({ taskId, status: "succeeded", taskStatus: task.status });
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

  createConversation(input: CreateConversationInput): Conversation {
    const nowIso = this.now().toISOString();
    const conv: Conversation = {
      id: input.id ?? id("conv"),
      botId: input.botId ?? null,
      title: input.title.trim(),
      scope: input.scope ?? (input.projectId ? "project" : "global"),
      projectId: input.projectId ?? null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.db
      .prepare(
        `INSERT INTO conversations (id, bot_id, title, scope, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, bot_id = excluded.bot_id, updated_at = excluded.updated_at`,
      )
      .run(
        conv.id,
        conv.botId,
        conv.title,
        conv.scope,
        conv.projectId,
        conv.createdAt,
        conv.updatedAt,
      );
    return conv;
  }

  listConversations(): Conversation[] {
    const rows = this.db
      .prepare("SELECT * FROM conversations ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      botId: r.bot_id ? String(r.bot_id) : null,
      title: String(r.title),
      scope: String(r.scope) as Conversation["scope"],
      projectId: r.project_id ? String(r.project_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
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

  listRecentConversationMessages(conversationId: string, limit = 20): ConversationMessage[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY sequence DESC LIMIT ?",
      )
      .all(conversationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToConversationMessage(r)).reverse();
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
