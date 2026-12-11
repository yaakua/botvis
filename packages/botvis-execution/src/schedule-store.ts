// @effect-diagnostics globalDate:off
import type * as NodeSqlite from "node:sqlite";
import { id } from "./id.ts";
import type { InboxStore } from "./inbox-store.ts";
import { parseJson, type BotvisDatabase, type EventLogStore } from "./projection-db.ts";
import type {
  BotProjectScope,
  DynamicExecutorSpec,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleOccurrence,
  ScheduleProjectScopeMode,
  Task,
} from "./types.ts";

const CRON_MACROS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

function parseCronField(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const rawPart of field.split(",")) {
    const trimmed = rawPart.trim();
    if (!trimmed) continue;
    const [rangePart = "", stepPart] = trimmed.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step in field "${field}"`);
    }
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map(Number);
        if (
          a === undefined ||
          b === undefined ||
          !Number.isInteger(a) ||
          !Number.isInteger(b) ||
          a > b
        ) {
          throw new Error(`Invalid cron range in field "${field}"`);
        }
        start = a;
        end = b;
      } else {
        const val = Number(rangePart);
        if (!Number.isInteger(val)) throw new Error(`Invalid cron value "${rangePart}"`);
        start = val;
        end = stepPart ? max : val;
      }
    }
    for (let v = start; v <= end; v += step) {
      if (v >= min && v <= max) values.add(v);
    }
  }
  if (values.size === 0) throw new Error(`Empty cron field "${field}"`);
  return values;
}

function parseCron(expression: string): ParsedCron {
  const expanded = CRON_MACROS[expression.trim().toLowerCase()] ?? expression.trim();
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields: "${expression}"`);
  }
  const [f0 = "*", f1 = "*", f2 = "*", f3 = "*", f4 = "*"] = fields;
  const dowRaw = parseCronField(f4, 0, 7);
  if (dowRaw.has(7)) {
    dowRaw.delete(7);
    dowRaw.add(0);
  }
  return {
    minutes: parseCronField(f0, 0, 59),
    hours: parseCronField(f1, 0, 23),
    daysOfMonth: parseCronField(f2, 1, 31),
    months: parseCronField(f3, 1, 12),
    daysOfWeek: dowRaw,
  };
}

function getDatePartsInTimezone(
  date: Date,
  timezone: string,
): {
  minute: number;
  hour: number;
  day: number;
  month: number;
  dow: number;
} {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hour12: false,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
    const map = new Map(formatter.formatToParts(date).map((p) => [p.type, p.value]));
    const dowMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const hourVal = Number(map.get("hour") ?? "0");
    return {
      minute: Number(map.get("minute") ?? "0"),
      hour: hourVal === 24 ? 0 : hourVal,
      day: Number(map.get("day") ?? "1"),
      month: Number(map.get("month") ?? "1"),
      dow: dowMap[map.get("weekday") ?? "Sun"] ?? 0,
    };
  } catch {
    return {
      minute: date.getUTCMinutes(),
      hour: date.getUTCHours(),
      day: date.getUTCDate(),
      month: date.getUTCMonth() + 1,
      dow: date.getUTCDay(),
    };
  }
}

function matchesCron(parsed: ParsedCron, date: Date, timezone: string): boolean {
  const parts = getDatePartsInTimezone(date, timezone);
  return (
    parsed.minutes.has(parts.minute) &&
    parsed.hours.has(parts.hour) &&
    parsed.daysOfMonth.has(parts.day) &&
    parsed.months.has(parts.month) &&
    parsed.daysOfWeek.has(parts.dow)
  );
}

export function computeNextCronRun(
  cron: string,
  fromDate: Date = new Date(),
  timezone = "UTC",
): string | null {
  const parsed = parseCron(cron);
  const startMs = Math.floor(fromDate.getTime() / 60_000) * 60_000 + 60_000;
  const maxMinutes = 366 * 24 * 60;
  for (let offset = 0; offset < maxMinutes; offset += 1) {
    const candidate = new Date(startMs + offset * 60_000);
    if (matchesCron(parsed, candidate, timezone)) return candidate.toISOString();
  }
  return null;
}

export function computeDueCronRuns(
  cron: string,
  afterDate: Date,
  untilDate: Date,
  timezone = "UTC",
  maxCount = 24,
): string[] {
  const parsed = parseCron(cron);
  const results: string[] = [];
  const startMs = Math.floor(afterDate.getTime() / 60_000) * 60_000 + 60_000;
  const endMs = Math.floor(untilDate.getTime() / 60_000) * 60_000;
  if (endMs < startMs) return results;
  const cappedStartMs = Math.max(startMs, endMs - 30 * 24 * 60 * 60_000);
  for (let ms = cappedStartMs; ms <= endMs && results.length < maxCount; ms += 60_000) {
    const candidate = new Date(ms);
    if (matchesCron(parsed, candidate, timezone)) results.push(candidate.toISOString());
  }
  return results;
}

export interface CreateScheduleInput {
  id?: string | undefined;
  name: string;
  promptTemplate: string;
  cron: string;
  timezone?: string | undefined;
  enabled?: boolean | undefined;
  targetScope?: Schedule["targetScope"] | undefined;
  projectScopeMode?: ScheduleProjectScopeMode | undefined;
  filterTags?: string[] | undefined;
  targetProjectIds?: string[] | undefined;
  botId: string;
  inheritBotMemory?: boolean | undefined;
  inheritBotSkills?: boolean | undefined;
  executorOverride?: DynamicExecutorSpec | null | undefined;
  reportConversationId?: string | null | undefined;
  concurrencyPolicy?: ScheduleConcurrencyPolicy | undefined;
  misfirePolicy?: ScheduleMisfirePolicy | undefined;
  maxActiveOccurrences?: number | undefined;
}

function rowToSchedule(row: Record<string, unknown>): Schedule {
  return {
    id: String(row.id),
    name: String(row.name),
    promptTemplate: String(row.prompt_template),
    cron: String(row.cron),
    timezone: String(row.timezone),
    enabled: Boolean(row.enabled),
    targetScope: String(row.target_scope) as Schedule["targetScope"],
    projectScopeMode: (row.project_scope_mode
      ? String(row.project_scope_mode)
      : "inherit_bot") as ScheduleProjectScopeMode,
    filterTags: parseJson<string[]>(row.filter_tags, []),
    targetProjectIds: parseJson<string[]>(row.target_project_ids, []),
    botId: String(row.bot_id),
    inheritBotMemory:
      row.inherit_bot_memory === undefined || row.inherit_bot_memory === null
        ? true
        : Boolean(row.inherit_bot_memory),
    inheritBotSkills:
      row.inherit_bot_skills === undefined || row.inherit_bot_skills === null
        ? true
        : Boolean(row.inherit_bot_skills),
    executorOverride: row.executor_override_json
      ? parseJson<DynamicExecutorSpec | null>(row.executor_override_json, null)
      : null,
    reportConversationId: row.report_conversation_id ? String(row.report_conversation_id) : null,
    concurrencyPolicy: String(row.concurrency_policy) as ScheduleConcurrencyPolicy,
    misfirePolicy: String(row.misfire_policy) as ScheduleMisfirePolicy,
    maxActiveOccurrences: Number(row.max_active_occurrences),
    nextRunAt: row.next_run_at ? String(row.next_run_at) : null,
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToOccurrence(row: Record<string, unknown>): ScheduleOccurrence {
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    botId: row.bot_id ? String(row.bot_id) : undefined,
    dedupeKey: String(row.dedupe_key),
    rootTaskId: String(row.root_task_id),
    resolvedProjectIds: parseJson<string[]>(row.resolved_project_ids, []),
    contextSummary: row.context_summary ? String(row.context_summary) : null,
    scheduledAt: String(row.scheduled_at),
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    status: String(row.status) as ScheduleOccurrence["status"],
    error: row.error ? String(row.error) : null,
  };
}

function filterProjectsByBotScope(
  projects: Array<{
    id: string;
    name: string;
    rootGroupId: string;
    kind: string;
    derivedTags: string[];
    userTags: string[];
  }>,
  scope: BotProjectScope,
): string[] {
  const excluded = new Set(scope.excludeProjectIds ?? []);
  const active = projects.filter((p) => !excluded.has(p.id));
  if (scope.mode === "explicit") {
    const allowed = new Set(scope.projectIds ?? []);
    return active.filter((p) => allowed.has(p.id)).map((p) => p.id);
  }
  if (scope.mode === "filter") {
    const groupSet = new Set(scope.rootGroupIds ?? []);
    const tagSet = new Set((scope.tags ?? []).map((t) => t.toLowerCase()));
    return active
      .filter((p) => {
        if (groupSet.size > 0 && !groupSet.has(p.rootGroupId)) return false;
        if (tagSet.size > 0) {
          const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLowerCase());
          if (!allTags.some((t) => tagSet.has(t))) return false;
        }
        return true;
      })
      .map((p) => p.id);
  }
  return active.map((p) => p.id);
}

export class ScheduleStore {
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

  upsertScheduleRow(schedule: Schedule): Schedule {
    this.db
      .prepare(
        `INSERT INTO schedules
          (id, name, prompt_template, cron, timezone, enabled, target_scope, project_scope_mode, filter_tags, target_project_ids, bot_id, inherit_bot_memory, inherit_bot_skills, executor_override_json, report_conversation_id, concurrency_policy, misfire_policy, max_active_occurrences, next_run_at, last_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, prompt_template = excluded.prompt_template, cron = excluded.cron,
          timezone = excluded.timezone, enabled = excluded.enabled, target_scope = excluded.target_scope,
          project_scope_mode = excluded.project_scope_mode, filter_tags = excluded.filter_tags,
          target_project_ids = excluded.target_project_ids, bot_id = excluded.bot_id,
          inherit_bot_memory = excluded.inherit_bot_memory, inherit_bot_skills = excluded.inherit_bot_skills,
          executor_override_json = excluded.executor_override_json,
          report_conversation_id = excluded.report_conversation_id,
          concurrency_policy = excluded.concurrency_policy, misfire_policy = excluded.misfire_policy,
          max_active_occurrences = excluded.max_active_occurrences, next_run_at = excluded.next_run_at,
          last_run_at = excluded.last_run_at, updated_at = excluded.updated_at`,
      )
      .run(
        schedule.id,
        schedule.name,
        schedule.promptTemplate,
        schedule.cron,
        schedule.timezone,
        schedule.enabled ? 1 : 0,
        schedule.targetScope,
        schedule.projectScopeMode ?? "inherit_bot",
        JSON.stringify(schedule.filterTags ?? []),
        JSON.stringify(schedule.targetProjectIds ?? []),
        schedule.botId,
        schedule.inheritBotMemory === false ? 0 : 1,
        schedule.inheritBotSkills === false ? 0 : 1,
        schedule.executorOverride ? JSON.stringify(schedule.executorOverride) : null,
        schedule.reportConversationId ?? null,
        schedule.concurrencyPolicy,
        schedule.misfirePolicy,
        schedule.maxActiveOccurrences,
        schedule.nextRunAt,
        schedule.lastRunAt,
        schedule.createdAt,
        schedule.updatedAt,
      );
    return { ...schedule };
  }

  upsertOccurrenceRow(occ: ScheduleOccurrence): ScheduleOccurrence {
    this.db
      .prepare(
        `INSERT INTO schedule_occurrences
          (id, schedule_id, bot_id, dedupe_key, root_task_id, resolved_project_ids, context_summary, scheduled_at, started_at, completed_at, status, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          root_task_id = excluded.root_task_id,
          started_at = excluded.started_at, completed_at = excluded.completed_at,
          resolved_project_ids = excluded.resolved_project_ids, context_summary = excluded.context_summary,
          status = excluded.status, error = excluded.error`,
      )
      .run(
        occ.id,
        occ.scheduleId,
        occ.botId ?? null,
        occ.dedupeKey,
        occ.rootTaskId,
        JSON.stringify(occ.resolvedProjectIds ?? []),
        occ.contextSummary ?? null,
        occ.scheduledAt,
        occ.startedAt,
        occ.completedAt,
        occ.status,
        occ.error ?? null,
      );
    return { ...occ };
  }

  createSchedule(input: CreateScheduleInput): Schedule {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const timezone = input.timezone ?? "UTC";
    const enabled = input.enabled ?? true;
    const inferredMode: ScheduleProjectScopeMode =
      input.projectScopeMode ??
      (input.targetProjectIds && input.targetProjectIds.length > 0
        ? "explicit"
        : input.filterTags && input.filterTags.length > 0
          ? "filter"
          : "none");
    const schedule: Schedule = {
      id: input.id ?? id("sched"),
      name: input.name.trim(),
      promptTemplate: input.promptTemplate.trim(),
      cron: input.cron.trim(),
      timezone,
      enabled,
      targetScope:
        input.targetScope ??
        (inferredMode === "none"
          ? "bot"
          : inferredMode === "explicit" && input.targetProjectIds?.length === 1
            ? "project"
            : "portfolio"),
      projectScopeMode: inferredMode,
      filterTags: [...(input.filterTags ?? [])],
      targetProjectIds: [...(input.targetProjectIds ?? [])],
      botId: input.botId,
      inheritBotMemory: input.inheritBotMemory ?? true,
      inheritBotSkills: input.inheritBotSkills ?? true,
      executorOverride: input.executorOverride ?? null,
      reportConversationId: input.reportConversationId ?? null,
      concurrencyPolicy: input.concurrencyPolicy ?? "skip",
      misfirePolicy: input.misfirePolicy ?? "run_once",
      maxActiveOccurrences: Math.max(1, input.maxActiveOccurrences ?? 1),
      nextRunAt: enabled ? computeNextCronRun(input.cron, nowDate, timezone) : null,
      lastRunAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.upsertScheduleRow(schedule);
    this.events.append("schedule", schedule.id, "schedule.created", { schedule }, nowIso);
    return schedule;
  }

  deleteSchedule(scheduleId: string): boolean {
    const existing = this.getSchedule(scheduleId);
    if (!existing) return false;
    this.db.prepare("DELETE FROM schedules WHERE id = ?").run(scheduleId);
    this.events.append(
      "schedule",
      scheduleId,
      "schedule.deleted",
      { scheduleId, botId: existing.botId },
      this.now().toISOString(),
    );
    return true;
  }

  updateSchedule(scheduleId: string, patch: Partial<Omit<Schedule, "id" | "createdAt">>): Schedule {
    const current = this.getSchedule(scheduleId);
    if (!current) throw new Error(`Schedule ${scheduleId} not found`);
    const nowDate = this.now();
    const updated: Schedule = { ...current, ...patch, updatedAt: nowDate.toISOString() };
    if (patch.cron !== undefined || patch.timezone !== undefined || patch.enabled !== undefined) {
      updated.nextRunAt = updated.enabled
        ? computeNextCronRun(updated.cron, nowDate, updated.timezone)
        : null;
    }
    this.upsertScheduleRow(updated);
    this.events.append(
      "schedule",
      updated.id,
      "schedule.updated",
      { schedule: updated },
      updated.updatedAt,
    );
    return updated;
  }

  getSchedule(scheduleId: string): Schedule | null {
    const row = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(scheduleId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToSchedule(row) : null;
  }

  listSchedules(botId?: string): Schedule[] {
    const rows = (
      botId
        ? this.db
            .prepare("SELECT * FROM schedules WHERE bot_id = ? ORDER BY created_at DESC")
            .all(botId)
        : this.db.prepare("SELECT * FROM schedules ORDER BY created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToSchedule);
  }

  private resolveTargetProjectIds(schedule: Schedule): string[] {
    const mode = schedule.projectScopeMode ?? "none";
    if (mode === "none") {
      return [];
    }
    if (
      (schedule.targetScope === "bot" || schedule.targetScope === "global") &&
      mode !== "explicit" &&
      mode !== "filter"
    ) {
      return [];
    }
    if (mode === "explicit") {
      return [...schedule.targetProjectIds];
    }

    const activeRows = this.db
      .prepare(
        "SELECT id, name, root_group_id, kind, derived_tags, user_tags FROM projects WHERE status = 'active' ORDER BY name ASC",
      )
      .all() as Array<Record<string, unknown>>;
    const activeProjects = activeRows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      rootGroupId: String(r.root_group_id),
      kind: String(r.kind),
      derivedTags: parseJson<string[]>(r.derived_tags, []),
      userTags: parseJson<string[]>(r.user_tags, []),
    }));

    const botRow = this.db
      .prepare(
        "SELECT project_scope_json, allowed_root_group_ids, allowed_tags FROM bots WHERE id = ?",
      )
      .get(schedule.botId) as Record<string, unknown> | undefined;
    const botScope: BotProjectScope = botRow?.project_scope_json
      ? parseJson<BotProjectScope>(botRow.project_scope_json, { mode: "all" })
      : { mode: "all" };

    // Safety guard: an unrestricted Bot (mode === "all") must NOT fan out a single
    // `inherit_bot` schedule into dozens of per-repo tasks across every discovered project.
    if (mode === "inherit_bot" && botScope.mode === "all") {
      return schedule.targetProjectIds.length > 0 ? [...schedule.targetProjectIds] : [];
    }

    let managedIds = filterProjectsByBotScope(activeProjects, botScope);

    if (mode === "filter" && (schedule.filterTags?.length ?? 0) > 0) {
      const tagSet = new Set((schedule.filterTags ?? []).map((t) => t.toLowerCase()));
      const managedSet = new Set(managedIds);
      managedIds = activeProjects
        .filter((p) => {
          if (!managedSet.has(p.id)) return false;
          const allTags = [...p.userTags, ...p.derivedTags, p.kind].map((t) => t.toLowerCase());
          return allTags.some((t) => tagSet.has(t));
        })
        .map((p) => p.id);
    }

    if (managedIds.length === 0 && schedule.targetProjectIds.length > 0) {
      return [...schedule.targetProjectIds];
    }
    return managedIds;
  }

  private buildInheritedBotContextSummary(
    schedule: Schedule,
    projectIds: string[],
  ): {
    summary: string;
    botMemoryCount: number;
    projectMemoryCount: number;
    skillCount: number;
    skillNames: string[];
  } {
    const botRow = this.db
      .prepare("SELECT name, instructions FROM bots WHERE id = ?")
      .get(schedule.botId) as { name?: string; instructions?: string } | undefined;

    let botMemories: Array<{ summary?: string; content?: string }> = [];
    let projectMemories: Array<{ project_id?: string; summary?: string; content?: string }> = [];
    if (schedule.inheritBotMemory !== false) {
      botMemories = this.db
        .prepare(
          "SELECT summary, content FROM bot_memories WHERE ((bot_id = ? AND scope = 'bot') OR scope = 'global') AND (status IS NULL OR status = 'active')",
        )
        .all(schedule.botId) as Array<{ summary?: string; content?: string }>;
      if (projectIds.length > 0) {
        const placeholders = projectIds.map(() => "?").join(", ");
        projectMemories = this.db
          .prepare(
            `SELECT project_id, summary, content FROM bot_memories WHERE scope = 'project' AND project_id IN (${placeholders}) AND (status IS NULL OR status = 'active')`,
          )
          .all(...projectIds) as Array<{
          project_id?: string;
          summary?: string;
          content?: string;
        }>;
      }
    }

    let skills: Array<{ name: string }> = [];
    if (schedule.inheritBotSkills !== false) {
      skills = this.db
        .prepare("SELECT name FROM bot_skills WHERE bot_id = ? AND enabled = 1")
        .all(schedule.botId) as Array<{ name: string }>;
    }

    const parts: string[] = [];
    if (botRow?.name) parts.push(`Bot: ${botRow.name}`);
    if (botRow?.instructions) parts.push(`Instructions loaded`);
    if (schedule.inheritBotMemory !== false) {
      parts.push(`Memories: ${botMemories.length} bot, ${projectMemories.length} project`);
    }
    if (schedule.inheritBotSkills !== false) {
      parts.push(
        `Skills: ${skills.length}${skills.length > 0 ? ` (${skills.map((s) => s.name).join(", ")})` : ""}`,
      );
    }
    return {
      summary: parts.join(" | "),
      botMemoryCount: botMemories.length,
      projectMemoryCount: projectMemories.length,
      skillCount: skills.length,
      skillNames: skills.map((s) => s.name),
    };
  }

  reconcileActiveOccurrences(
    scheduleId?: string,
    options: {
      readonly isTaskActive?: ((taskId: string) => boolean) | undefined;
      readonly clearInactive?: boolean | undefined;
      readonly reason?: string | undefined;
    } = {},
  ): ScheduleOccurrence[] {
    const rows = (
      scheduleId
        ? this.db
            .prepare(
              "SELECT * FROM schedule_occurrences WHERE schedule_id = ? AND status IN ('pending', 'running')",
            )
            .all(scheduleId)
        : this.db
            .prepare("SELECT * FROM schedule_occurrences WHERE status IN ('pending', 'running')")
            .all()
    ) as Array<Record<string, unknown>>;

    const reconciled: ScheduleOccurrence[] = [];
    for (const row of rows) {
      const occ = rowToOccurrence(row);
      const rootTask = occ.rootTaskId ? this.inbox.getTask(occ.rootTaskId) : null;

      if (!rootTask) {
        reconciled.push(
          this.updateOccurrenceStatus(occ.id, "failed", "Root task no longer exists"),
        );
        continue;
      }

      if (rootTask.status === "done") {
        reconciled.push(this.updateOccurrenceStatus(occ.id, "completed"));
        continue;
      }

      if (rootTask.status === "failed" || rootTask.status === "cancelled") {
        const metaError =
          typeof rootTask.metadata?.error === "string" && rootTask.metadata.error.trim().length > 0
            ? rootTask.metadata.error.trim()
            : rootTask.status === "cancelled"
              ? "Task cancelled"
              : "Task failed";
        reconciled.push(this.updateOccurrenceStatus(occ.id, "failed", metaError));
        continue;
      }

      if (options.clearInactive || options.isTaskActive) {
        const childTasks = this.inbox.listTasks({
          parentTaskId: rootTask.id,
          includeArchived: true,
        });
        const isLive =
          !options.clearInactive &&
          options.isTaskActive !== undefined &&
          (options.isTaskActive(rootTask.id) ||
            childTasks.some((child) => options.isTaskActive?.(child.id)));
        if (!isLive) {
          const reason = options.reason ?? "Previous run was inactive or interrupted";
          const failTaskSafely = (task: Task) => {
            if (task.status === "done" || task.status === "failed" || task.status === "cancelled") {
              return;
            }
            try {
              if (task.status === "queued") {
                this.inbox.updateTaskStatus(task.id, "in_progress");
              }
              this.inbox.updateTaskStatus(task.id, "failed", { reason });
            } catch {
              // Ignore invalid transition edge cases.
            }
          };
          for (const child of childTasks) {
            failTaskSafely(child);
          }
          failTaskSafely(rootTask);
          reconciled.push(this.updateOccurrenceStatus(occ.id, "failed", reason));
        }
      }
    }

    return reconciled;
  }

  triggerSchedule(
    scheduleId: string,
    options: {
      scheduledAt?: string | undefined;
      now?: Date | undefined;
      dedupeKey?: string | undefined;
      manual?: boolean | undefined;
      occurrenceId?: string | undefined;
    } = {},
  ): {
    occurrence: ScheduleOccurrence;
    rootTask: Task | null;
    childTasks: Task[];
    deduplicated: boolean;
    skipped: boolean;
  } {
    return this.database.transaction(() => {
      const schedule = this.getSchedule(scheduleId);
      if (!schedule) throw new Error(`Schedule ${scheduleId} not found`);
      const nowDate = options.now ?? this.now();
      const nowIso = nowDate.toISOString();
      const scheduledAt = options.scheduledAt ?? nowIso;

      // Always reconcile active occurrences whose backing root task has already finished or been removed.
      this.reconcileActiveOccurrences(scheduleId);

      // In-place retry of an existing occurrence: reuse the occurrence record (and its root task
      // when present) instead of creating a new occurrence row.
      const retryOccurrenceId = options.occurrenceId?.trim();
      if (retryOccurrenceId) {
        const retryRow = this.db
          .prepare("SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?")
          .get(retryOccurrenceId, scheduleId) as Record<string, unknown> | undefined;
        if (!retryRow) {
          throw new Error(`Schedule occurrence ${retryOccurrenceId} not found`);
        }
        const existingOcc = rowToOccurrence(retryRow);
        const hintProjectIds = this.resolveTargetProjectIds(schedule);
        const inheritedContext = this.buildInheritedBotContextSummary(schedule, hintProjectIds);
        const nextRunAt = schedule.enabled
          ? computeNextCronRun(schedule.cron, nowDate, schedule.timezone)
          : null;

        let rootTask = existingOcc.rootTaskId ? this.inbox.getTask(existingOcc.rootTaskId) : null;
        if (rootTask) {
          if (rootTask.status !== "queued" && rootTask.status !== "in_progress") {
            rootTask = this.inbox.updateTaskStatus(rootTask.id, "queued", {
              needsAction: false,
              reason: "Retried schedule occurrence",
            });
          }
          const cleanedMeta: Record<string, unknown> = { ...rootTask.metadata };
          delete cleanedMeta.error;
          delete cleanedMeta.resultSummary;
          cleanedMeta.projectScopeMode = schedule.projectScopeMode ?? "inherit_bot";
          cleanedMeta.resolvedProjectIds = hintProjectIds;
          cleanedMeta.hintProjectIds = hintProjectIds;
          cleanedMeta.inheritedContext = inheritedContext;
          if (schedule.executorOverride) {
            cleanedMeta.executorSpec = schedule.executorOverride;
          }
          rootTask = {
            ...rootTask,
            metadata: cleanedMeta,
            updatedAt: nowIso,
          };
          this.inbox.upsertTaskRow(rootTask);
        } else {
          rootTask = this.inbox.createTask({
            title: `[Schedule] ${schedule.name}`,
            description: schedule.promptTemplate,
            scope: "bot",
            primaryProjectId: null,
            sourceConversationId: schedule.reportConversationId ?? null,
            scheduleId: schedule.id,
            occurrenceId: existingOcc.id,
            assignedBotId: schedule.botId,
            source: "schedule",
            status: "queued",
            metadata: {
              scheduledAt: existingOcc.scheduledAt,
              dedupeKey: existingOcc.dedupeKey,
              projectScopeMode: schedule.projectScopeMode ?? "inherit_bot",
              resolvedProjectIds: hintProjectIds,
              hintProjectIds,
              inheritedContext,
              ...(schedule.executorOverride ? { executorSpec: schedule.executorOverride } : {}),
            },
          });
          hintProjectIds.forEach((projectId, index) => {
            this.inbox.upsertTaskProjectLinkRow({
              taskId: rootTask!.id,
              projectId,
              relation: "observed",
              displayOrder: index,
            });
            this.events.append(
              "task",
              rootTask!.id,
              "task.project_linked",
              {
                taskId: rootTask!.id,
                projectId,
                relation: "observed",
                displayOrder: index,
              },
              nowIso,
            );
          });
        }

        const updatedOcc: ScheduleOccurrence = {
          ...existingOcc,
          botId: schedule.botId,
          rootTaskId: rootTask.id,
          resolvedProjectIds: hintProjectIds,
          contextSummary: inheritedContext.summary || null,
          startedAt: nowIso,
          completedAt: null,
          status: "running",
          error: null,
        };
        this.upsertOccurrenceRow(updatedOcc);
        this.upsertScheduleRow({
          ...schedule,
          lastRunAt: nowIso,
          nextRunAt,
          updatedAt: nowIso,
        });
        this.events.append(
          "schedule",
          scheduleId,
          "schedule.occurrence_updated",
          {
            occurrence: updatedOcc,
            retried: true,
            rootTaskId: rootTask.id,
          },
          nowIso,
        );
        return {
          occurrence: updatedOcc,
          rootTask,
          childTasks: [],
          deduplicated: false,
          skipped: false,
        };
      }

      const dedupeKey =
        options.dedupeKey ??
        (options.manual
          ? `manual:${schedule.id}:${nowDate.getTime()}:${id("trig")}`
          : `${schedule.id}:${scheduledAt.slice(0, 16)}`);

      const existingRow = this.db
        .prepare("SELECT * FROM schedule_occurrences WHERE dedupe_key = ?")
        .get(dedupeKey) as Record<string, unknown> | undefined;
      if (existingRow) {
        const existingOcc = rowToOccurrence(existingRow);
        const rootTask = existingOcc.rootTaskId ? this.inbox.getTask(existingOcc.rootTaskId) : null;
        const childTasks = existingOcc.rootTaskId
          ? this.inbox.listTasks({ parentTaskId: existingOcc.rootTaskId, includeArchived: true })
          : [];
        return {
          occurrence: existingOcc,
          rootTask,
          childTasks,
          deduplicated: true,
          skipped: existingOcc.status === "skipped",
        };
      }

      const activeCount = Number(
        (
          this.db
            .prepare(
              "SELECT COUNT(*) AS c FROM schedule_occurrences WHERE schedule_id = ? AND status IN ('pending', 'running')",
            )
            .get(scheduleId) as { c: number }
        ).c,
      );
      const nextRunAt = schedule.enabled
        ? computeNextCronRun(schedule.cron, nowDate, schedule.timezone)
        : null;

      if (activeCount >= schedule.maxActiveOccurrences && schedule.concurrencyPolicy === "skip") {
        const skippedOcc: ScheduleOccurrence = {
          id: id("occ"),
          scheduleId,
          dedupeKey,
          rootTaskId: "",
          scheduledAt,
          startedAt: null,
          completedAt: nowIso,
          status: "skipped",
          error: `Skipped due to concurrencyPolicy=skip (active=${activeCount}, max=${schedule.maxActiveOccurrences})`,
        };
        this.upsertOccurrenceRow(skippedOcc);
        this.upsertScheduleRow({
          ...schedule,
          lastRunAt: scheduledAt,
          nextRunAt,
          updatedAt: nowIso,
        });
        this.events.append(
          "schedule",
          scheduleId,
          "schedule.occurrence_skipped",
          { occurrence: skippedOcc },
          nowIso,
        );
        return {
          occurrence: skippedOcc,
          rootTask: null,
          childTasks: [],
          deduplicated: false,
          skipped: true,
        };
      }

      const occId = id("occ");
      const isQueued =
        activeCount >= schedule.maxActiveOccurrences && schedule.concurrencyPolicy === "queue";
      // Resolved projects are stored strictly as optional reference hints for the AI.
      // The framework never auto-splits a schedule into per-project child tasks; AI decides
      // on demand via MCP tools whether any project-scoped dispatch is actually needed.
      const hintProjectIds = this.resolveTargetProjectIds(schedule);
      const inheritedContext = this.buildInheritedBotContextSummary(schedule, hintProjectIds);

      const rootTask = this.inbox.createTask({
        title: `[Schedule] ${schedule.name}`,
        description: schedule.promptTemplate,
        scope: "bot",
        primaryProjectId: null,
        sourceConversationId: schedule.reportConversationId ?? null,
        scheduleId: schedule.id,
        occurrenceId: occId,
        assignedBotId: schedule.botId,
        source: "schedule",
        status: "queued",
        metadata: {
          scheduledAt,
          dedupeKey,
          projectScopeMode: schedule.projectScopeMode ?? "inherit_bot",
          resolvedProjectIds: hintProjectIds,
          hintProjectIds,
          inheritedContext,
          ...(schedule.executorOverride ? { executorSpec: schedule.executorOverride } : {}),
        },
      });

      const childTasks: Task[] = [];
      hintProjectIds.forEach((projectId, index) => {
        this.inbox.upsertTaskProjectLinkRow({
          taskId: rootTask.id,
          projectId,
          relation: "observed",
          displayOrder: index,
        });
        this.events.append(
          "task",
          rootTask.id,
          "task.project_linked",
          {
            taskId: rootTask.id,
            projectId,
            relation: "observed",
            displayOrder: index,
          },
          nowIso,
        );
      });

      const occ: ScheduleOccurrence = {
        id: occId,
        scheduleId,
        botId: schedule.botId,
        dedupeKey,
        rootTaskId: rootTask.id,
        resolvedProjectIds: hintProjectIds,
        contextSummary: inheritedContext.summary || null,
        scheduledAt,
        startedAt: isQueued ? null : nowIso,
        completedAt: null,
        status: isQueued ? "pending" : "running",
        error: null,
      };
      this.upsertOccurrenceRow(occ);
      this.upsertScheduleRow({ ...schedule, lastRunAt: scheduledAt, nextRunAt, updatedAt: nowIso });
      if (schedule.reportConversationId) {
        const convExists = this.db
          .prepare("SELECT id FROM conversations WHERE id = ?")
          .get(schedule.reportConversationId);
        if (convExists) {
          this.inbox.addConversationMessage({
            conversationId: schedule.reportConversationId,
            senderType: "bot",
            senderId: schedule.botId,
            taskId: rootTask.id,
            kind: "task_card",
            content: inheritedContext.summary
              ? `Schedule "${schedule.name}" triggered. ${inheritedContext.summary}`
              : `Schedule "${schedule.name}" triggered.`,
            metadata: {
              scheduleId: schedule.id,
              occurrenceId: occ.id,
              resolvedProjectIds: hintProjectIds,
              childTaskIds: [],
            },
          });
        }
      }
      this.events.append(
        "schedule",
        scheduleId,
        "schedule.triggered",
        {
          occurrence: occ,
          rootTaskId: rootTask.id,
          resolvedProjectIds: hintProjectIds,
          contextSummary: inheritedContext.summary,
          childTaskIds: [],
        },
        nowIso,
      );
      return { occurrence: occ, rootTask, childTasks, deduplicated: false, skipped: false };
    });
  }

  evaluateDueSchedules(nowDate: Date = this.now()): Array<{
    scheduleId: string;
    triggeredOccurrences: ScheduleOccurrence[];
    skippedMisfires: number;
  }> {
    const results: Array<{
      scheduleId: string;
      triggeredOccurrences: ScheduleOccurrence[];
      skippedMisfires: number;
    }> = [];
    for (const schedule of this.listSchedules()) {
      if (!schedule.enabled || !schedule.nextRunAt) continue;
      const nextDue = new Date(schedule.nextRunAt);
      if (nextDue.getTime() > nowDate.getTime()) continue;
      const anchor = schedule.lastRunAt
        ? new Date(schedule.lastRunAt)
        : new Date(nextDue.getTime() - 60_000);
      const dueTimes = computeDueCronRuns(schedule.cron, anchor, nowDate, schedule.timezone, 12);
      if (dueTimes.length === 0) continue;

      const triggeredOccurrences: ScheduleOccurrence[] = [];
      let skippedMisfires = 0;
      const latest = dueTimes[dueTimes.length - 1];
      if (!latest) continue;

      if (schedule.misfirePolicy === "skip") {
        if (nowDate.getTime() - new Date(latest).getTime() <= 60_000) {
          triggeredOccurrences.push(
            this.triggerSchedule(schedule.id, { scheduledAt: latest, now: nowDate }).occurrence,
          );
          skippedMisfires = dueTimes.length - 1;
        } else {
          skippedMisfires = dueTimes.length;
          this.updateSchedule(schedule.id, {
            nextRunAt: computeNextCronRun(schedule.cron, nowDate, schedule.timezone),
          });
        }
      } else if (schedule.misfirePolicy === "run_once") {
        triggeredOccurrences.push(
          this.triggerSchedule(schedule.id, { scheduledAt: latest, now: nowDate }).occurrence,
        );
        skippedMisfires = dueTimes.length - 1;
      } else {
        for (const dueIso of dueTimes) {
          triggeredOccurrences.push(
            this.triggerSchedule(schedule.id, { scheduledAt: dueIso, now: nowDate }).occurrence,
          );
        }
      }
      results.push({ scheduleId: schedule.id, triggeredOccurrences, skippedMisfires });
    }
    return results;
  }

  updateOccurrenceStatus(
    occurrenceId: string,
    status: ScheduleOccurrence["status"],
    error?: string | null,
  ): ScheduleOccurrence {
    const row = this.db
      .prepare("SELECT * FROM schedule_occurrences WHERE id = ?")
      .get(occurrenceId) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`Schedule occurrence ${occurrenceId} not found`);
    const current = rowToOccurrence(row);
    const nowIso = this.now().toISOString();
    const updated: ScheduleOccurrence = {
      ...current,
      status,
      startedAt: current.startedAt ?? (status === "running" ? nowIso : null),
      completedAt:
        status === "completed" || status === "failed" || status === "skipped" ? nowIso : null,
      error: error ?? current.error ?? null,
    };
    this.upsertOccurrenceRow(updated);
    this.events.append(
      "schedule",
      updated.scheduleId,
      "schedule.occurrence_updated",
      { occurrence: updated },
      nowIso,
    );
    return updated;
  }

  getScheduleOccurrence(occurrenceId: string): ScheduleOccurrence | null {
    const row = this.db
      .prepare("SELECT * FROM schedule_occurrences WHERE id = ?")
      .get(occurrenceId) as Record<string, unknown> | undefined;
    return row ? rowToOccurrence(row) : null;
  }

  deleteScheduleOccurrence(occurrenceId: string): boolean {
    const existing = this.getScheduleOccurrence(occurrenceId);
    if (!existing) return false;
    this.db.prepare("DELETE FROM schedule_occurrences WHERE id = ?").run(occurrenceId);
    this.events.append(
      "schedule",
      existing.scheduleId,
      "schedule.occurrence_deleted",
      {
        occurrenceId,
        scheduleId: existing.scheduleId,
        botId: existing.botId ?? null,
      },
      this.now().toISOString(),
    );
    return true;
  }

  listScheduleOccurrences(scheduleId?: string, limit = 100): ScheduleOccurrence[] {
    const rows = (
      scheduleId
        ? this.db
            .prepare(
              "SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY scheduled_at DESC LIMIT ?",
            )
            .all(scheduleId, limit)
        : this.db
            .prepare("SELECT * FROM schedule_occurrences ORDER BY scheduled_at DESC LIMIT ?")
            .all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map(rowToOccurrence);
  }

  getScheduleStats(scheduleId: string): {
    total: number;
    completed: number;
    failed: number;
    skipped: number;
    running: number;
    pending: number;
  } {
    const rows = this.db
      .prepare(
        "SELECT status, COUNT(*) AS c FROM schedule_occurrences WHERE schedule_id = ? GROUP BY status",
      )
      .all(scheduleId) as Array<{ status: ScheduleOccurrence["status"]; c: number }>;
    const counts = { total: 0, completed: 0, failed: 0, skipped: 0, running: 0, pending: 0 };
    for (const r of rows) {
      counts[r.status] = Number(r.c);
      counts.total += Number(r.c);
    }
    return counts;
  }
}
