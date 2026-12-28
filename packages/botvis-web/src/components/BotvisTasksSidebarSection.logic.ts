import {
  buildTaskRunsReadBatch,
  getTaskRunActivityAt,
  isTaskRunSilenced,
  isTaskRunUnread,
  isTaskRunWithinRetentionWindow,
  TASK_RUN_RETENTION_DAYS,
  type TaskRunLocalReadOverride,
  type TaskRunThreadVisit,
} from "@t3tools/client-runtime/state/task-run-badges";
import type {
  Conversation,
  Schedule,
  ScheduleNotifyPolicy,
  ScheduleOccurrence,
  ScheduleOccurrenceStatus,
} from "@botvis/contracts";

import type { BotRosterItem } from "../api.ts";
import { SCHEDULE_CHILD_CONVERSATION_PREFIX } from "../hubSelection.ts";
import {
  extractConversationIdFromHostThreadId,
  formatHostScheduleSummary,
  resolveHostScheduledTaskAssociation,
  type HostScheduledTaskLike,
} from "../scheduledTasksAdapter.ts";
import { isThreadStatusRunning, isThreadStatusWaiting } from "./botLiveStatus.logic.ts";
import { getBotvisScheduleAlertKey } from "./BotTaskStatusBar.logic.ts";

export {
  buildUndoClearTaskRunsBatch,
  collectClearableUnreadTaskRuns,
  countTaskRunBadgeCounts,
  getTaskRunActivityAt,
  getTaskRunRetentionCutoffMs,
  isTaskRunSilenced,
  isTaskRunUnread,
  isTaskRunWithinRetentionWindow,
  type TaskRunLocalReadOverride,
  type TaskRunThreadUnreadRevert,
  type TaskRunThreadVisit,
} from "@t3tools/client-runtime/state/task-run-badges";

export type TasksSidebarListMode = "runs" | "schedules";
export type TasksSidebarStatusFilter =
  | "all"
  | "unread"
  | "waiting_approval"
  | "running"
  | "failed"
  | "completed";

export const TASKS_SIDEBAR_LIST_MODE_STORAGE_KEY = "botvis:tasks-sidebar-list-mode";
export const TASKS_SIDEBAR_READ_STATE_STORAGE_KEY = "botvis:tasks-sidebar-read-state";
export const DEFAULT_TASKS_SIDEBAR_LIST_MODE: TasksSidebarListMode = "runs";
export const TASKS_SIDEBAR_RETENTION_DAYS = TASK_RUN_RETENTION_DAYS;

export type TaskRunIndicatorKind =
  | "approval"
  | "input"
  | "running"
  | "pending"
  | "failed"
  | "completed"
  | "skipped"
  | null;

export interface TaskRunRowStyle {
  /** Left indicator kind; `null` when settled & read (matches sidebar session list). */
  readonly indicatorKind: TaskRunIndicatorKind;
  readonly titleColorClassName: string;
  readonly titleFontWeightClassName: string;
  /** Subtle pulse for actively running tasks (matches `resolveSidebarThreadTitleStyle`). */
  readonly titlePulse: boolean;
  readonly statusColorClassName: string;
  readonly statusFontWeightClassName: string;
  readonly errorColorClassName: string;
  readonly summaryColorClassName: string;
}

export interface SidebarHostThreadLike {
  readonly id: string;
  readonly environmentId: string;
  readonly title?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingSubagentRequest?: "approval" | "user_input" | null | undefined;
  readonly runtime?:
    | {
        readonly status?: string | null | undefined;
        readonly updatedAt?: string | null | undefined;
      }
    | null
    | undefined;
  readonly latestRun?:
    | {
        readonly status?: string | null | undefined;
        readonly error?: string | null | undefined;
        readonly completedAt?: string | null | undefined;
      }
    | null
    | undefined;
}

export interface SidebarTaskRunItem {
  readonly key: string;
  readonly source: "botvis" | "host";
  readonly occurrenceId: string | null;
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly scheduleCron: string;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly botAvatar: string | null;
  readonly projectId?: string | null | undefined;
  readonly status: ScheduleOccurrenceStatus;
  readonly needsApproval: boolean;
  readonly needsInput: boolean;
  readonly silent?: boolean | undefined;
  readonly scheduledAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly error: string | null;
  readonly summary: string | null;
  readonly rootTaskId: string | null;
  readonly conversationId: string | null;
  readonly threadId: string | null;
  readonly threadLastVisitedAt: string | null;
  readonly threadUpdatedAt?: string | null | undefined;
  readonly threadLatestRunCompletedAt?: string | null | undefined;
  readonly environmentId: string | null;
  readonly hasSession: boolean;
}

export interface SidebarScheduleGroup {
  readonly webhook?: boolean;
  readonly key: string;
  readonly source: "botvis" | "host";
  readonly scheduleId: string;
  readonly name: string;
  readonly cronLabel: string;
  readonly enabled: boolean;
  readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly botAvatar: string | null;
  readonly runs: ReadonlyArray<SidebarTaskRunItem>;
  readonly latestStatus: ScheduleOccurrenceStatus | null;
  readonly approvalCount: number;
  readonly runningCount: number;
  readonly failedCount: number;
  readonly completedCount: number;
  readonly todayCount: number;
  readonly todayFailedCount: number;
  readonly environmentId: string | null;
}

export interface TaskRunDateGroup {
  readonly dateKey: string;
  readonly kind: "today" | "yesterday" | "date";
  readonly dateMs: number;
  readonly totalCount: number;
  readonly failedCount: number;
  readonly runningCount: number;
  readonly completedCount: number;
  readonly runs: ReadonlyArray<SidebarTaskRunItem>;
}

export interface TaskRunCounts {
  readonly total: number;
  readonly needsApproval: number;
  readonly running: number;
  readonly failed: number;
  readonly completed: number;
  readonly todayTotal: number;
  readonly todayFailed: number;
}

export function buildScheduleChildConversationId(rootTaskId: string): string {
  return `${SCHEDULE_CHILD_CONVERSATION_PREFIX}${rootTaskId}`;
}

export function extractRootTaskIdFromScheduleConversationId(
  conversationId: string | null | undefined,
): string | null {
  if (!conversationId || !conversationId.startsWith(SCHEDULE_CHILD_CONVERSATION_PREFIX)) {
    return null;
  }
  const rest = conversationId.slice(SCHEDULE_CHILD_CONVERSATION_PREFIX.length).trim();
  return rest.length > 0 ? rest : null;
}

export function findMatchingOccurrencesForConversation(
  conversationId: string | null | undefined,
  occurrences: ReadonlyArray<ScheduleOccurrence>,
): ScheduleOccurrence[] {
  const rawSuffix = extractRootTaskIdFromScheduleConversationId(conversationId);
  if (!rawSuffix) return [];
  const occIdFromSuffix = rawSuffix.startsWith("occ_") ? rawSuffix.slice(4) : null;
  const matched: ScheduleOccurrence[] = [];
  for (const occ of occurrences) {
    if (occIdFromSuffix && occ.id === occIdFromSuffix) {
      matched.push(occ);
      continue;
    }
    if (occ.rootTaskId?.trim() === rawSuffix) {
      matched.push(occ);
    }
  }
  return matched;
}

function toLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const isoMsCache = new Map<string, number>();
const ISO_MS_CACHE_MAX = 4096;

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const cached = isoMsCache.get(iso);
  if (cached !== undefined) return cached;
  const parsed = Date.parse(iso);
  const value = Number.isNaN(parsed) ? 0 : parsed;
  if (isoMsCache.size >= ISO_MS_CACHE_MAX) isoMsCache.clear();
  isoMsCache.set(iso, value);
  return value;
}

function resolveHostThreadOccurrenceStatus(
  thread: SidebarHostThreadLike,
): ScheduleOccurrenceStatus {
  const runtimeStatus = thread.runtime?.status ?? null;
  if (isThreadStatusRunning(runtimeStatus)) return "running";
  if (isThreadStatusWaiting(runtimeStatus)) return "pending";
  if (runtimeStatus === "error" || thread.latestRun?.status === "error") return "failed";
  if (thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled") {
    return "skipped";
  }
  return "completed";
}

function matchesStatusFilter(
  run: SidebarTaskRunItem,
  filter: TasksSidebarStatusFilter,
  isUnread?: (run: SidebarTaskRunItem) => boolean,
): boolean {
  if (filter === "all") return true;
  if (filter === "unread") {
    return !run.needsApproval && !run.needsInput && Boolean(isUnread?.(run));
  }
  if (filter === "waiting_approval") return run.needsApproval || run.needsInput;
  if (filter === "running") {
    return (
      !run.needsApproval &&
      !run.needsInput &&
      (run.status === "running" || run.status === "pending")
    );
  }
  if (filter === "failed") return run.status === "failed";
  if (filter === "completed") return run.status === "completed";
  return true;
}

export function buildSidebarTasksModel(input: {
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly threads: ReadonlyArray<SidebarHostThreadLike>;
  readonly hostTasks?: ReadonlyArray<HostScheduledTaskLike> | undefined;
  readonly environmentId?: string | null | undefined;
  readonly locale?: "zh" | "en" | undefined;
  readonly now?: Date | undefined;
  readonly retentionDays?: number | null | undefined;
}): {
  readonly allRuns: ReadonlyArray<SidebarTaskRunItem>;
  readonly scheduleGroups: ReadonlyArray<SidebarScheduleGroup>;
} {
  const now = input.now ?? new Date();
  const todayKey = toLocalDayKey(now);
  const locale = input.locale ?? "zh";
  const envId = input.environmentId ?? null;
  const retentionDays =
    input.retentionDays === undefined ? TASKS_SIDEBAR_RETENTION_DAYS : input.retentionDays;
  const keepRun = (
    run: Pick<
      SidebarTaskRunItem,
      "status" | "needsApproval" | "needsInput" | "scheduledAt" | "startedAt" | "completedAt"
    >,
  ): boolean => retentionDays === null || isTaskRunWithinRetentionWindow(run, now, retentionDays);

  const botById = new Map<string, BotRosterItem>();
  for (const bot of input.bots) {
    botById.set(bot.id, bot);
  }

  const conversationIds = new Set<string>();
  for (const conv of input.conversations) {
    conversationIds.add(conv.id);
  }

  const threadById = new Map<string, SidebarHostThreadLike>();
  const threadByConversationId = new Map<string, SidebarHostThreadLike>();
  const threadsByHostScheduleId = new Map<string, SidebarHostThreadLike[]>();
  const inactiveThreadIds = new Set<string>();
  const threadRecencyMs = (thread: SidebarHostThreadLike): number =>
    Math.max(
      parseIsoMs(thread.updatedAt),
      parseIsoMs(thread.latestRun?.completedAt),
      parseIsoMs(thread.lastVisitedAt),
    );
  for (const thread of input.threads) {
    const isInactive = thread.archivedAt != null || thread.deletedAt != null;
    if (isInactive) {
      inactiveThreadIds.add(thread.id);
    }
    threadById.set(thread.id, thread);
    const convId = extractConversationIdFromHostThreadId(thread.id);
    if (convId) {
      const existing = threadByConversationId.get(convId);
      if (!existing || threadRecencyMs(thread) >= threadRecencyMs(existing)) {
        threadByConversationId.set(convId, thread);
      }
    }
    if (thread.scheduledTaskId && !isInactive) {
      const list = threadsByHostScheduleId.get(thread.scheduledTaskId) ?? [];
      list.push(thread);
      threadsByHostScheduleId.set(thread.scheduledTaskId, list);
    }
  }

  const scheduleById = new Map<string, Schedule>();
  for (const schedule of input.schedules) {
    scheduleById.set(schedule.id, schedule);
  }

  const runsByScheduleKey = new Map<string, SidebarTaskRunItem[]>();
  const allRuns: SidebarTaskRunItem[] = [];

  for (const occ of input.occurrences) {
    const schedule = scheduleById.get(occ.scheduleId);
    const botId = occ.botId ?? schedule?.botId ?? null;
    const bot = botId ? botById.get(botId) : undefined;
    const rootTaskId = occ.rootTaskId?.trim() || null;
    const rootConvId = rootTaskId ? buildScheduleChildConversationId(rootTaskId) : null;
    const occFallbackConvId = buildScheduleChildConversationId(`occ_${occ.id}`);
    const expectedConvId = rootConvId
      ? conversationIds.has(rootConvId)
        ? rootConvId
        : conversationIds.has(occFallbackConvId) || threadByConversationId.has(occFallbackConvId)
          ? occFallbackConvId
          : rootConvId
      : conversationIds.has(occFallbackConvId) || threadByConversationId.has(occFallbackConvId)
        ? occFallbackConvId
        : null;
    const expectedHostThreadId = expectedConvId ? `botvis:conv:${expectedConvId}` : null;
    const hostThread =
      (expectedHostThreadId ? threadById.get(expectedHostThreadId) : undefined) ??
      (expectedConvId ? threadByConversationId.get(expectedConvId) : undefined);
    const hasConversation = Boolean(expectedConvId && conversationIds.has(expectedConvId));
    const hasSession = hasConversation || Boolean(hostThread);

    let effectiveStatus: ScheduleOccurrenceStatus = occ.status;
    if (
      hostThread &&
      isThreadStatusRunning(hostThread.runtime?.status) &&
      occ.status !== "completed" &&
      occ.status !== "failed"
    ) {
      effectiveStatus = "running";
    }
    const needsApproval = Boolean(
      hostThread?.hasPendingApprovals || hostThread?.pendingSubagentRequest === "approval",
    );
    const needsInput =
      !needsApproval &&
      Boolean(
        hostThread?.hasPendingUserInput || hostThread?.pendingSubagentRequest === "user_input",
      );

    const runItem: SidebarTaskRunItem = {
      key: `occ:${occ.id}`,
      source: "botvis",
      occurrenceId: occ.id,
      scheduleId: occ.scheduleId,
      scheduleName: schedule?.name ?? occ.scheduleId,
      scheduleCron: schedule?.cron ?? "",
      botId,
      botName: bot?.name ?? null,
      botAvatar: bot?.avatar ?? null,
      status: effectiveStatus,
      needsApproval,
      needsInput,
      silent: Boolean(occ.silent) && effectiveStatus !== "failed",
      scheduledAt: occ.scheduledAt,
      startedAt: occ.startedAt ?? null,
      completedAt: occ.completedAt ?? null,
      error: occ.error?.trim() || hostThread?.latestRun?.error?.trim() || null,
      summary: occ.contextSummary?.trim() || null,
      rootTaskId,
      conversationId: hasConversation ? expectedConvId : null,
      threadId: hostThread?.id ?? expectedHostThreadId,
      threadLastVisitedAt: hostThread?.lastVisitedAt ?? null,
      threadUpdatedAt: hostThread?.updatedAt ?? null,
      threadLatestRunCompletedAt: hostThread?.latestRun?.completedAt ?? null,
      environmentId: hostThread?.environmentId ?? envId,
      hasSession,
    };

    if (!keepRun(runItem)) continue;

    allRuns.push(runItem);
    const groupKey = `botvis:${occ.scheduleId}`;
    const bucket = runsByScheduleKey.get(groupKey) ?? [];
    bucket.push(runItem);
    runsByScheduleKey.set(groupKey, bucket);
  }

  const scheduleGroups: SidebarScheduleGroup[] = [];

  for (const schedule of input.schedules) {
    const groupKey = `botvis:${schedule.id}`;
    const bot = botById.get(schedule.botId);
    const runs = [...(runsByScheduleKey.get(groupKey) ?? [])].sort(
      (a, b) => parseIsoMs(b.scheduledAt) - parseIsoMs(a.scheduledAt),
    );
    scheduleGroups.push(
      buildScheduleGroupSummary({
        key: groupKey,
        source: "botvis",
        scheduleId: schedule.id,
        name: schedule.name,
        cronLabel: schedule.cron,
        enabled: schedule.enabled,
        notifyPolicy: schedule.notifyPolicy ?? "always",
        nextRunAt: schedule.nextRunAt,
        lastRunAt: schedule.lastRunAt,
        botId: schedule.botId,
        botName: bot?.name ?? null,
        botAvatar: bot?.avatar ?? null,
        runs,
        todayKey,
        environmentId: envId,
      }),
    );
  }

  // Include host-level scheduled tasks if present
  for (const hostTask of input.hostTasks ?? []) {
    const association = resolveHostScheduledTaskAssociation(hostTask, {
      bots: input.bots,
      conversations: input.conversations,
    });
    const bot = association.botId ? botById.get(association.botId) : undefined;
    const cronLabel = formatHostScheduleSummary(hostTask.schedule, locale);
    const linkedThreads = [...(threadsByHostScheduleId.get(hostTask.id) ?? [])];
    const seenThreadIds = new Set(linkedThreads.map((item) => item.id));
    if (
      hostTask.threadId &&
      !seenThreadIds.has(hostTask.threadId) &&
      !inactiveThreadIds.has(hostTask.threadId)
    ) {
      const lastThread = threadById.get(hostTask.threadId);
      if (lastThread) {
        linkedThreads.push(lastThread);
      }
    }

    const hostRuns: SidebarTaskRunItem[] = linkedThreads
      .map((thread): SidebarTaskRunItem => {
        const status = resolveHostThreadOccurrenceStatus(thread);
        const needsApproval = Boolean(
          thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval",
        );
        const needsInput =
          !needsApproval &&
          Boolean(thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input");
        const scheduledAt = thread.createdAt ?? hostTask.lastRunAt ?? hostTask.updatedAt;
        return {
          key: `host-thread:${thread.id}`,
          source: "host",
          occurrenceId: null,
          scheduleId: hostTask.id,
          scheduleName: hostTask.title,
          scheduleCron: cronLabel,
          botId: bot?.id ?? null,
          botName: bot?.name ?? null,
          botAvatar: bot?.avatar ?? null,
          projectId: hostTask.projectId ?? null,
          status,
          needsApproval,
          needsInput,
          silent: false,
          scheduledAt,
          startedAt: thread.createdAt ?? null,
          completedAt: thread.latestRun?.completedAt ?? null,
          error:
            thread.latestRun?.error?.trim() ||
            (thread.id === hostTask.threadId ? hostTask.lastRunError?.trim() || null : null),
          summary:
            thread.title?.trim() && thread.title.trim() !== hostTask.title
              ? thread.title.trim()
              : null,
          rootTaskId: null,
          conversationId:
            hostTask.schedule.type === "webhook" && hostTask.schedule.bot
              ? extractConversationIdFromHostThreadId(thread.id)
              : null,
          threadId: thread.id,
          threadLastVisitedAt: thread.lastVisitedAt ?? null,
          threadUpdatedAt: thread.updatedAt ?? null,
          threadLatestRunCompletedAt: thread.latestRun?.completedAt ?? null,
          environmentId: thread.environmentId,
          hasSession: true,
        };
      })
      .filter(keepRun);

    // If a host task has run at least once (e.g. failed before creating a thread) and has no thread record yet,
    // surface its last run so failures are never invisible. Skip when its linked thread was explicitly archived/deleted.
    if (
      linkedThreads.length === 0 &&
      !(hostTask.threadId && inactiveThreadIds.has(hostTask.threadId)) &&
      hostTask.lastRunAt &&
      hostTask.lastRunStatus !== "never"
    ) {
      const fallbackStatus: ScheduleOccurrenceStatus =
        hostTask.lastRunStatus === "running"
          ? "running"
          : hostTask.lastRunStatus === "failed"
            ? "failed"
            : "completed";
      const fallbackRun: SidebarTaskRunItem = {
        key: `host-last:${hostTask.id}:${hostTask.lastRunAt}`,
        source: "host",
        occurrenceId: null,
        scheduleId: hostTask.id,
        scheduleName: hostTask.title,
        scheduleCron: cronLabel,
        botId: bot?.id ?? null,
        botName: bot?.name ?? null,
        botAvatar: bot?.avatar ?? null,
        projectId: hostTask.projectId ?? null,
        status: fallbackStatus,
        needsApproval: false,
        needsInput: false,
        silent: false,
        scheduledAt: hostTask.lastRunAt,
        startedAt: hostTask.lastRunAt,
        completedAt: fallbackStatus === "running" ? null : hostTask.lastRunAt,
        error: hostTask.lastRunError?.trim() || null,
        summary: null,
        rootTaskId: null,
        conversationId: null,
        threadId: hostTask.threadId ?? null,
        threadLastVisitedAt: null,
        environmentId: envId,
        hasSession: Boolean(hostTask.threadId),
      };
      if (keepRun(fallbackRun)) {
        hostRuns.push(fallbackRun);
      }
    }

    hostRuns.sort((a, b) => parseIsoMs(b.scheduledAt) - parseIsoMs(a.scheduledAt));
    allRuns.push(...hostRuns);

    scheduleGroups.push(
      buildScheduleGroupSummary({
        key: `host:${hostTask.id}`,
        webhook: hostTask.schedule.type === "webhook",
        source: "host",
        scheduleId: hostTask.id,
        name: hostTask.title,
        cronLabel,
        enabled: hostTask.enabled,
        notifyPolicy: "always",
        nextRunAt: hostTask.nextRunAt ?? null,
        lastRunAt: hostTask.lastRunAt ?? null,
        botId: bot?.id ?? null,
        botName: bot?.name ?? null,
        botAvatar: bot?.avatar ?? null,
        runs: hostRuns,
        todayKey,
        environmentId: envId,
      }),
    );
  }

  allRuns.sort((a, b) => parseIsoMs(b.scheduledAt) - parseIsoMs(a.scheduledAt));

  return {
    allRuns,
    scheduleGroups: sortScheduleGroups(scheduleGroups),
  };
}

function buildScheduleGroupSummary(input: {
  readonly webhook?: boolean;
  readonly key: string;
  readonly source: "botvis" | "host";
  readonly scheduleId: string;
  readonly name: string;
  readonly cronLabel: string;
  readonly enabled: boolean;
  readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly botAvatar: string | null;
  readonly runs: ReadonlyArray<SidebarTaskRunItem>;
  readonly todayKey: string;
  readonly environmentId: string | null;
}): SidebarScheduleGroup {
  let approvalCount = 0;
  let runningCount = 0;
  let failedCount = 0;
  let completedCount = 0;
  let todayCount = 0;
  let todayFailedCount = 0;

  for (const run of input.runs) {
    const silenced = isTaskRunSilenced(run);
    if (run.needsApproval || run.needsInput) approvalCount += 1;
    else if (run.status === "failed") failedCount += 1;
    else if (!silenced && (run.status === "running" || run.status === "pending")) runningCount += 1;
    else if (run.status === "completed") completedCount += 1;

    const ms = parseIsoMs(run.scheduledAt);
    if (ms > 0 && toLocalDayKey(new Date(ms)) === input.todayKey) {
      todayCount += 1;
      if (run.status === "failed") todayFailedCount += 1;
    }
  }

  return {
    key: input.key,
    source: input.source,
    scheduleId: input.scheduleId,
    name: input.name,
    cronLabel: input.cronLabel,
    ...(input.webhook ? { webhook: true } : {}),
    enabled: input.enabled,
    notifyPolicy: input.notifyPolicy,
    nextRunAt: input.nextRunAt,
    lastRunAt: input.lastRunAt,
    botId: input.botId,
    botName: input.botName,
    botAvatar: input.botAvatar,
    runs: input.runs,
    latestStatus: input.runs[0]?.status ?? null,
    approvalCount,
    runningCount,
    failedCount,
    completedCount,
    todayCount,
    todayFailedCount,
    environmentId: input.environmentId,
  };
}

export function sortScheduleGroups(
  groups: ReadonlyArray<SidebarScheduleGroup>,
): SidebarScheduleGroup[] {
  return [...groups].sort((a, b) => {
    const aApproval = a.approvalCount > 0 ? 1 : 0;
    const bApproval = b.approvalCount > 0 ? 1 : 0;
    if (aApproval !== bApproval) return bApproval - aApproval;

    const aRunning = a.runningCount > 0 ? 1 : 0;
    const bRunning = b.runningCount > 0 ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;

    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;

    const aLatest = parseIsoMs(a.runs[0]?.scheduledAt ?? a.lastRunAt);
    const bLatest = parseIsoMs(b.runs[0]?.scheduledAt ?? b.lastRunAt);
    if (aLatest !== bLatest) return bLatest - aLatest;

    const aNext = parseIsoMs(a.nextRunAt);
    const bNext = parseIsoMs(b.nextRunAt);
    if (aNext !== bNext) {
      if (aNext === 0) return 1;
      if (bNext === 0) return -1;
      return aNext - bNext;
    }

    return a.name.localeCompare(b.name);
  });
}

export function computeTaskRunCounts(
  runs: ReadonlyArray<SidebarTaskRunItem>,
  now: Date = new Date(),
): TaskRunCounts {
  const todayKey = toLocalDayKey(now);
  let needsApproval = 0;
  let running = 0;
  let failed = 0;
  let completed = 0;
  let todayTotal = 0;
  let todayFailed = 0;

  for (const run of runs) {
    if (run.needsApproval || run.needsInput) needsApproval += 1;
    else if (run.status === "running" || run.status === "pending") running += 1;
    else if (run.status === "failed") failed += 1;
    else if (run.status === "completed") completed += 1;

    const ms = parseIsoMs(run.scheduledAt);
    if (ms > 0 && toLocalDayKey(new Date(ms)) === todayKey) {
      todayTotal += 1;
      if (run.status === "failed") todayFailed += 1;
    }
  }

  return {
    total: runs.length,
    needsApproval,
    running,
    failed,
    completed,
    todayTotal,
    todayFailed,
  };
}

function matchesSearch(query: string, fields: ReadonlyArray<string | null | undefined>): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const haystack = fields
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function filterTaskRuns(
  runs: ReadonlyArray<SidebarTaskRunItem>,
  options: {
    readonly statusFilter: TasksSidebarStatusFilter;
    readonly botIdFilter: string | null;
    readonly searchQuery: string;
    readonly isUnread?: ((run: SidebarTaskRunItem) => boolean) | undefined;
  },
): SidebarTaskRunItem[] {
  return runs.filter((run) => {
    if (!matchesStatusFilter(run, options.statusFilter, options.isUnread)) return false;
    if (options.botIdFilter && run.botId !== options.botIdFilter) return false;
    if (
      !matchesSearch(options.searchQuery, [
        run.scheduleName,
        run.botName,
        run.error,
        run.summary,
        run.scheduleCron,
      ])
    ) {
      return false;
    }
    return true;
  });
}

export function filterScheduleGroups(
  groups: ReadonlyArray<SidebarScheduleGroup>,
  options: {
    readonly statusFilter: TasksSidebarStatusFilter;
    readonly botIdFilter: string | null;
    readonly searchQuery: string;
    readonly isUnread?: ((run: SidebarTaskRunItem) => boolean) | undefined;
  },
): SidebarScheduleGroup[] {
  const hasSearch = options.searchQuery.trim().length > 0;
  const result: SidebarScheduleGroup[] = [];

  for (const group of groups) {
    if (options.botIdFilter && group.botId !== options.botIdFilter) continue;

    const groupMatchesSearch =
      !hasSearch ||
      matchesSearch(options.searchQuery, [group.name, group.botName, group.cronLabel]);

    const filteredRuns = group.runs.filter((run) => {
      if (!matchesStatusFilter(run, options.statusFilter, options.isUnread)) return false;
      if (!hasSearch || groupMatchesSearch) return true;
      return matchesSearch(options.searchQuery, [run.error, run.summary, run.scheduleName]);
    });

    if (options.statusFilter !== "all" && filteredRuns.length === 0) {
      continue;
    }
    if (hasSearch && !groupMatchesSearch && filteredRuns.length === 0) {
      continue;
    }

    result.push(
      filteredRuns.length === group.runs.length
        ? group
        : {
            ...group,
            runs: filteredRuns,
          },
    );
  }

  return result;
}

export function groupTaskRunsByDate(
  runs: ReadonlyArray<SidebarTaskRunItem>,
  now: Date = new Date(),
): TaskRunDateGroup[] {
  const todayKey = toLocalDayKey(now);
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterdayDate);

  const buckets = new Map<
    string,
    {
      dateKey: string;
      kind: "today" | "yesterday" | "date";
      dateMs: number;
      totalCount: number;
      failedCount: number;
      runningCount: number;
      completedCount: number;
      runs: SidebarTaskRunItem[];
    }
  >();

  for (const run of runs) {
    const ms = parseIsoMs(run.scheduledAt);
    const date = ms > 0 ? new Date(ms) : now;
    const dateKey = toLocalDayKey(date);
    let bucket = buckets.get(dateKey);
    if (!bucket) {
      const kind: "today" | "yesterday" | "date" =
        dateKey === todayKey ? "today" : dateKey === yesterdayKey ? "yesterday" : "date";
      const dayStartMs = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
      bucket = {
        dateKey,
        kind,
        dateMs: dayStartMs,
        totalCount: 0,
        failedCount: 0,
        runningCount: 0,
        completedCount: 0,
        runs: [],
      };
      buckets.set(dateKey, bucket);
    }
    bucket.totalCount += 1;
    if (run.status === "failed") bucket.failedCount += 1;
    else if (run.status === "running" || run.status === "pending") bucket.runningCount += 1;
    else if (run.status === "completed") bucket.completedCount += 1;
    bucket.runs.push(run);
  }

  return [...buckets.values()].sort((a, b) => b.dateMs - a.dateMs);
}

export function formatRunDuration(
  startedAt: string | null | undefined,
  completedAt: string | null | undefined,
): string | null {
  if (!startedAt || !completedAt) return null;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(completedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;
  const seconds = Math.round((endMs - startMs) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  if (minutes < 60) return remSec > 0 ? `${minutes}m ${remSec}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function formatRunTimeOnly(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(11, 16);
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatDateGroupLabel(
  group: Pick<TaskRunDateGroup, "kind" | "dateMs" | "dateKey">,
  locale: "zh" | "en",
): string {
  if (group.kind === "today") return locale === "zh" ? "今天" : "Today";
  if (group.kind === "yesterday") return locale === "zh" ? "昨天" : "Yesterday";
  const date = new Date(group.dateMs);
  if (Number.isNaN(date.getTime())) return group.dateKey;
  if (locale === "zh") {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

/**
 * Resolves the indicator and text styling for a task execution record row so
 * unread/read visual states match the session list (`resolveSidebarThreadTitleStyle`
 * and `resolveSidebarRowStatus` / `resolveSidebarV2TopStatus`).
 */
export function resolveTaskRunRowStyle(input: {
  readonly status: ScheduleOccurrenceStatus;
  readonly needsApproval?: boolean | undefined;
  readonly needsInput?: boolean | undefined;
  readonly isUnread: boolean;
  readonly isActive: boolean;
}): TaskRunRowStyle {
  if (input.needsApproval) {
    return {
      indicatorKind: "approval",
      titleColorClassName: "text-warning-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName: "text-warning-foreground",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.needsInput) {
    return {
      indicatorKind: "input",
      titleColorClassName: "text-indigo-600 dark:text-indigo-300",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName: "text-indigo-600 dark:text-indigo-300",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.status === "running") {
    return {
      indicatorKind: "running",
      titleColorClassName: "text-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: true,
      statusColorClassName: "text-info-foreground",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.status === "pending") {
    return {
      indicatorKind: "pending",
      titleColorClassName: "text-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName: "text-warning-foreground",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.status === "failed" && input.isUnread) {
    return {
      indicatorKind: "failed",
      titleColorClassName: "text-error-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName: "text-error-foreground",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.isUnread) {
    return {
      indicatorKind: input.status === "completed" ? "completed" : "skipped",
      titleColorClassName: "text-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName:
        input.status === "completed" ? "text-success-foreground" : "text-sidebar-muted-foreground",
      statusFontWeightClassName: "font-medium",
      errorColorClassName: "text-error-foreground",
      summaryColorClassName: "text-sidebar-muted-foreground/85",
    };
  }
  if (input.isActive) {
    return {
      indicatorKind: null,
      titleColorClassName: "text-foreground",
      titleFontWeightClassName: "font-medium",
      titlePulse: false,
      statusColorClassName: "text-sidebar-muted-foreground/85",
      statusFontWeightClassName: "font-normal",
      errorColorClassName: "text-sidebar-muted-foreground/85",
      summaryColorClassName: "text-sidebar-muted-foreground/75",
    };
  }
  return {
    indicatorKind: null,
    titleColorClassName:
      "text-sidebar-muted-foreground/75 group-hover/run-row:text-foreground group-focus-visible/run-row:text-foreground group-focus-within/run-row:text-foreground",
    titleFontWeightClassName: "font-normal",
    titlePulse: false,
    statusColorClassName: "text-sidebar-muted-foreground/75",
    statusFontWeightClassName: "font-normal",
    errorColorClassName: "text-sidebar-muted-foreground/75",
    summaryColorClassName: "text-sidebar-muted-foreground/65",
  };
}

export function countUnreadTaskRuns(
  runs: ReadonlyArray<
    Pick<
      SidebarTaskRunItem,
      | "key"
      | "status"
      | "silent"
      | "completedAt"
      | "startedAt"
      | "scheduledAt"
      | "threadId"
      | "environmentId"
      | "threadLastVisitedAt"
      | "threadUpdatedAt"
      | "threadLatestRunCompletedAt"
    > & {
      readonly needsApproval?: boolean | undefined;
      readonly needsInput?: boolean | undefined;
    }
  >,
  options: {
    readonly localRunReadState: Readonly<Record<string, TaskRunLocalReadOverride>>;
    readonly threadLastVisitedAtById: Readonly<Record<string, string>>;
  },
): number {
  let count = 0;
  for (const run of runs) {
    const localThreadLastVisitedAt =
      run.threadId && run.environmentId
        ? options.threadLastVisitedAtById[`${run.environmentId}:${run.threadId}`]
        : undefined;
    if (
      isTaskRunUnread(run, {
        localOverride: options.localRunReadState[run.key],
        localThreadLastVisitedAt,
      })
    ) {
      count += 1;
    }
  }
  return count;
}

export interface ViewedConversationReadPlan {
  readonly readOverrides: Readonly<Record<string, TaskRunLocalReadOverride>>;
  readonly visitAtIso: string | null;
  readonly rootTaskIds: ReadonlyArray<string>;
  readonly botvisScheduleAlertKeys: ReadonlyArray<string>;
}

/**
 * Computes the read-state updates needed when a user views a Bot conversation
 * that belongs to a scheduled task run (either a Botvis schedule occurrence
 * child conversation `conv_sched_*` or a host scheduled task thread).
 */
export function buildViewedConversationReadPlan(input: {
  readonly conversationId: string | null | undefined;
  readonly threadId: string | null | undefined;
  readonly threadLastVisitedAt?: string | null | undefined;
  readonly threadUpdatedAt?: string | null | undefined;
  readonly threadLatestRunCompletedAt?: string | null | undefined;
  readonly threadIsRunning?: boolean | undefined;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly localRunReadState: Readonly<Record<string, TaskRunLocalReadOverride>>;
  readonly clearManualUnread: boolean;
  readonly nowMs?: number | undefined;
}): ViewedConversationReadPlan {
  const nowMs = input.nowMs ?? Date.now();
  const readOverrides: Record<string, TaskRunLocalReadOverride> = {};
  const rootTaskIdSet = new Set<string>();
  const alertKeySet = new Set<string>();
  const currentVisitedMs = input.threadLastVisitedAt
    ? Date.parse(input.threadLastVisitedAt)
    : Number.NaN;
  const effectiveVisitedMs = Number.isNaN(currentVisitedMs) ? -Infinity : currentVisitedMs;
  let latestReadMs = -Infinity;

  const matchedOccurrences = findMatchingOccurrencesForConversation(
    input.conversationId,
    input.occurrences,
  );
  for (const occ of matchedOccurrences) {
    if (occ.status === "running" || occ.status === "pending") continue;
    const runKey = `occ:${occ.id}`;
    const activityAt = getTaskRunActivityAt(occ);
    const activityMs = Date.parse(activityAt);
    if (Number.isNaN(activityMs)) continue;

    const currentOverride = input.localRunReadState[runKey];
    if (currentOverride?.mode === "unread" && !input.clearManualUnread) {
      continue;
    }

    const overrideAlreadyRead =
      currentOverride?.mode === "read" && Date.parse(currentOverride.readAt) >= activityMs;
    const threadAlreadyVisitedPastActivity = effectiveVisitedMs >= activityMs;

    if (overrideAlreadyRead && threadAlreadyVisitedPastActivity) {
      continue;
    }

    const readMs = Math.max(nowMs, activityMs);
    const readAtIso = new Date(readMs).toISOString();
    if (!overrideAlreadyRead) {
      readOverrides[runKey] = { mode: "read", readAt: readAtIso };
    }
    if (
      (!threadAlreadyVisitedPastActivity || currentOverride?.mode === "unread") &&
      readMs > latestReadMs
    ) {
      latestReadMs = readMs;
    }
    const trimmedRootTaskId = occ.rootTaskId?.trim();
    if (trimmedRootTaskId) {
      rootTaskIdSet.add(trimmedRootTaskId);
    }
    if (occ.status === "failed") {
      alertKeySet.add(getBotvisScheduleAlertKey(occ.scheduleId, occ.id));
    }
  }

  if (input.threadId && !input.threadIsRunning) {
    const hostRunKey = `host-thread:${input.threadId}`;
    const hostOverride = input.localRunReadState[hostRunKey];
    if (hostOverride?.mode === "unread" && input.clearManualUnread) {
      const hostActivityMs = Math.max(
        parseIsoMs(hostOverride.targetActivityAt),
        parseIsoMs(input.threadLatestRunCompletedAt),
        parseIsoMs(input.threadUpdatedAt),
      );
      const readMs = Math.max(nowMs, hostActivityMs > 0 ? hostActivityMs : nowMs);
      readOverrides[hostRunKey] = {
        mode: "read",
        readAt: new Date(readMs).toISOString(),
      };
      if (readMs > latestReadMs) {
        latestReadMs = readMs;
      }
    }
  }

  return {
    readOverrides,
    visitAtIso: latestReadMs > -Infinity ? new Date(latestReadMs).toISOString() : null,
    rootTaskIds: [...rootTaskIdSet],
    botvisScheduleAlertKeys: [...alertKeySet],
  };
}

export interface MarkTaskRunsReadBatch {
  readonly readOverrides: Readonly<Record<string, TaskRunLocalReadOverride>>;
  readonly threadVisits: ReadonlyArray<TaskRunThreadVisit>;
  readonly rootTaskIds: ReadonlyArray<string>;
  readonly botvisScheduleAlertKeys: ReadonlyArray<string>;
}

export function buildMarkTaskRunsReadBatch(
  runs: ReadonlyArray<
    Pick<
      SidebarTaskRunItem,
      | "key"
      | "source"
      | "status"
      | "occurrenceId"
      | "scheduleId"
      | "rootTaskId"
      | "completedAt"
      | "startedAt"
      | "scheduledAt"
      | "threadId"
      | "environmentId"
    >
  >,
  nowMs: number = Date.now(),
): MarkTaskRunsReadBatch {
  const { readOverrides, threadVisits } = buildTaskRunsReadBatch(runs, nowMs);
  const rootTaskIdSet = new Set<string>();
  const botvisAlertKeySet = new Set<string>();

  for (const run of runs) {
    if (run.rootTaskId) {
      rootTaskIdSet.add(run.rootTaskId);
    }

    if (run.source === "botvis" && run.status === "failed" && run.occurrenceId) {
      botvisAlertKeySet.add(getBotvisScheduleAlertKey(run.scheduleId, run.occurrenceId));
    }
  }

  return {
    readOverrides,
    threadVisits,
    rootTaskIds: [...rootTaskIdSet],
    botvisScheduleAlertKeys: [...botvisAlertKeySet],
  };
}

export type TaskRunContextMenuActionId =
  | "open-session"
  | "mark-completed"
  | "mark-failed"
  | "mark-read"
  | "mark-unread"
  | "task-details"
  | "view-schedule"
  | "copy"
  | "copy-session-id"
  | "copy-task-id"
  | "copy-record-id"
  | "copy-error"
  | "delete-record";

export interface TaskRunContextMenuItem {
  readonly id: TaskRunContextMenuActionId;
  readonly label: string;
  readonly icon?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly children?: ReadonlyArray<TaskRunContextMenuItem>;
}

export function buildTaskRunContextMenuItems(input: {
  readonly run: Pick<
    SidebarTaskRunItem,
    "source" | "status" | "occurrenceId" | "rootTaskId" | "conversationId" | "threadId" | "error"
  >;
  readonly isUnread: boolean;
  readonly t: (en: string, zh: string) => string;
}): ReadonlyArray<TaskRunContextMenuItem> {
  const { run, isUnread, t } = input;
  const sessionId = run.threadId ?? run.conversationId;
  const canToggleRead =
    run.status !== "running" && run.status !== "pending" && run.status !== "skipped";
  const canDelete =
    (run.source === "botvis" && Boolean(run.occurrenceId)) ||
    (run.source === "host" && Boolean(run.threadId));

  const extraCopyChildren: TaskRunContextMenuItem[] = [];
  if (run.rootTaskId) {
    extraCopyChildren.push({
      id: "copy-task-id",
      label: t("Task ID", "任务 ID"),
      icon: "hash",
    });
  }
  if (run.occurrenceId) {
    extraCopyChildren.push({
      id: "copy-record-id",
      label: t("Record ID", "记录 ID"),
      icon: "hash",
    });
  }
  if (run.error) {
    extraCopyChildren.push({
      id: "copy-error",
      label: t("Error message", "错误信息"),
      icon: "copy",
    });
  }

  const items: TaskRunContextMenuItem[] = [
    {
      id: "open-session",
      label: t("Open session", "打开会话"),
      icon: "message-square",
    },
  ];

  const canMarkCompleted =
    run.source === "botvis" && Boolean(run.occurrenceId) && run.status === "failed";
  const canMarkFailed =
    run.source === "botvis" && Boolean(run.occurrenceId) && run.status === "completed";
  if (canMarkCompleted) {
    items.push({
      id: "mark-completed",
      label: t("Mark as completed", "标记为已完成"),
      icon: "circle-check",
      separatorBefore: true,
    });
  } else if (canMarkFailed) {
    items.push({
      id: "mark-failed",
      label: t("Mark as failed", "标记为失败"),
      icon: "refresh-cw",
      separatorBefore: true,
    });
  }

  if (canToggleRead) {
    items.push(
      isUnread
        ? {
            id: "mark-read",
            label: t("Mark as read", "标记为已读"),
            icon: "mail-check",
            separatorBefore: !canMarkCompleted && !canMarkFailed,
          }
        : {
            id: "mark-unread",
            label: t("Mark unread", "标记为未读"),
            icon: "mail-open",
            separatorBefore: !canMarkCompleted && !canMarkFailed,
          },
    );
  }

  if (run.rootTaskId) {
    items.push({
      id: "task-details",
      label: t("Task details", "查看任务详情"),
      icon: "file-text",
      separatorBefore: !canToggleRead,
    });
  }
  items.push({
    id: "view-schedule",
    label: t("View schedule", "查看所属定时器"),
    icon: "sliders-horizontal",
    separatorBefore: !canToggleRead && !run.rootTaskId,
  });

  if (sessionId) {
    items.push({
      id: "copy-session-id",
      label: t("Copy session ID", "复制会话 ID"),
      icon: "hash",
      separatorBefore: true,
    });
  }
  if (extraCopyChildren.length > 0) {
    items.push({
      id: "copy",
      label: t("Copy", "复制"),
      icon: "copy",
      separatorBefore: !sessionId,
      children: extraCopyChildren,
    });
  }

  items.push({
    id: "delete-record",
    label: t("Delete record", "删除记录"),
    icon: "trash",
    destructive: true,
    disabled: !canDelete,
    separatorBefore: true,
  });

  return items;
}
