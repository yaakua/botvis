import {
  isTaskRunWithinRetentionWindow,
  TASK_RUN_RETENTION_DAYS,
} from "@t3tools/client-runtime/state/task-run-badges";
import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskRunStatus,
  ScheduledTaskSchedule,
  ThreadId,
} from "@t3tools/contracts";

import type { StatusTone } from "../../components/StatusPill";
import { isThreadStatusRunning } from "./botsList.logic";
import { formatShortTime, type BotvisMobileLocale } from "./i18n";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import type {
  Schedule,
  ScheduleOccurrence,
  ScheduleOccurrenceStatus,
  ScheduleProjectScopeMode,
} from "./types";

export type UnifiedScheduleFilter = "all" | "enabled" | "failed" | "paused";

export type UnifiedScheduleStatus = "running" | "succeeded" | "failed" | "pending" | "paused";

export type BotScheduleWithLastInfo = Schedule & {
  readonly lastStatus?: ScheduleOccurrenceStatus | null | undefined;
  readonly lastOccurrence?: Pick<ScheduleOccurrence, "status" | "error"> | null | undefined;
  readonly lastError?: string | null | undefined;
};

export interface UnifiedBotScheduleItem {
  readonly kind: "bot";
  readonly key: string;
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly name: string;
  readonly promptTemplate: string;
  readonly cron: string;
  readonly timezone: string;
  readonly enabled: boolean;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastStatus: ScheduleOccurrenceStatus | null;
  readonly lastError: string | null;
  readonly projectScopeMode: ScheduleProjectScopeMode;
  readonly targetProjectIds: ReadonlyArray<string>;
  readonly reportConversationId: string | null;
  readonly updatedAt: string;
}

export interface UnifiedProjectScheduleItem {
  readonly kind: "project";
  readonly key: string;
  readonly id: ScheduledTaskId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: ScheduledTaskSchedule;
  readonly timezone: string | null;
  readonly enabled: boolean;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: ScheduledTaskRunStatus;
  readonly lastRunError: string | null;
  readonly runCount: number;
  readonly threadId: ThreadId | null;
  readonly blockedByPolicy?: string | undefined;
  readonly updatedAt: string;
}

export type UnifiedMobileScheduleItem = UnifiedBotScheduleItem | UnifiedProjectScheduleItem;

export interface ExecutionTaskMatchInput {
  readonly id: string;
  readonly environmentId?: EnvironmentId | string | undefined;
  readonly threadId: string | null;
}

export interface ExecutionThreadMatchCandidate {
  readonly id: string;
  readonly environmentId?: EnvironmentId | string | undefined;
  readonly title: string;
  readonly projectId?: string | undefined;
  readonly updatedAt: string;
  readonly createdAt?: string | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
}

const WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pickLocaleText(locale: BotvisMobileLocale, en: string, zh: string): string {
  return locale === "zh" ? zh : en;
}

function parseSortableMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function toUnifiedBotScheduleItem(input: {
  readonly environmentId: EnvironmentId;
  readonly schedule: BotScheduleWithLastInfo;
  readonly botName: string;
  readonly latestOccurrence?: Pick<ScheduleOccurrence, "status" | "error"> | null | undefined;
}): UnifiedBotScheduleItem {
  const { environmentId, schedule, botName, latestOccurrence } = input;
  const lastStatus =
    latestOccurrence?.status ?? schedule.lastOccurrence?.status ?? schedule.lastStatus ?? null;
  const lastError =
    latestOccurrence?.error ?? schedule.lastOccurrence?.error ?? schedule.lastError ?? null;
  return {
    kind: "bot",
    key: `bot:${environmentId}:${schedule.id}`,
    id: schedule.id,
    environmentId,
    botId: schedule.botId,
    botName,
    name: schedule.name,
    promptTemplate: schedule.promptTemplate,
    cron: schedule.cron,
    timezone: schedule.timezone,
    enabled: schedule.enabled,
    nextRunAt: schedule.nextRunAt,
    lastRunAt: schedule.lastRunAt,
    lastStatus,
    lastError,
    projectScopeMode: schedule.projectScopeMode ?? "none",
    targetProjectIds: schedule.targetProjectIds,
    reportConversationId: schedule.reportConversationId ?? null,
    updatedAt: schedule.updatedAt,
  };
}

export function toUnifiedProjectScheduleItem(input: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly projectName: string;
  readonly timezone?: string | null | undefined;
}): UnifiedProjectScheduleItem {
  const { environmentId, task, projectName, timezone } = input;
  return {
    kind: "project",
    key: `project:${environmentId}:${task.id}`,
    id: task.id,
    environmentId,
    projectId: task.projectId,
    projectName,
    title: task.title,
    prompt: task.prompt,
    schedule: task.schedule,
    timezone: timezone ?? null,
    enabled: task.enabled,
    nextRunAt: task.nextRunAt,
    lastRunAt: task.lastRunAt,
    lastRunStatus: task.lastRunStatus,
    lastRunError: task.lastRunError,
    runCount: task.runCount,
    threadId: task.threadId,
    blockedByPolicy: task.blockedByPolicy,
    updatedAt: task.updatedAt,
  };
}

export function isUnifiedScheduleRunning(item: UnifiedMobileScheduleItem): boolean {
  return item.kind === "bot" ? item.lastStatus === "running" : item.lastRunStatus === "running";
}

export function isUnifiedScheduleFailed(item: UnifiedMobileScheduleItem): boolean {
  return item.kind === "bot" ? item.lastStatus === "failed" : item.lastRunStatus === "failed";
}

export function resolveUnifiedScheduleStatus(
  item: UnifiedMobileScheduleItem,
): UnifiedScheduleStatus {
  if (isUnifiedScheduleRunning(item)) {
    return "running";
  }
  if (!item.enabled) {
    return "paused";
  }
  if (isUnifiedScheduleFailed(item)) {
    return "failed";
  }
  if (item.kind === "bot") {
    if (item.lastStatus === "completed" || (item.lastStatus === null && item.lastRunAt !== null)) {
      return "succeeded";
    }
    return "pending";
  }
  if (item.lastRunStatus === "succeeded") {
    return "succeeded";
  }
  return "pending";
}

export function getUnifiedScheduleTitle(item: UnifiedMobileScheduleItem): string {
  return item.kind === "bot" ? item.name : item.title;
}

export function getUnifiedSchedulePrompt(item: UnifiedMobileScheduleItem): string {
  return item.kind === "bot" ? item.promptTemplate : item.prompt;
}

export function getUnifiedScheduleLastError(item: UnifiedMobileScheduleItem): string | null {
  return item.kind === "bot" ? item.lastError : item.lastRunError;
}

export function formatScheduleRuleLabel(
  item:
    | Pick<UnifiedBotScheduleItem, "kind" | "cron">
    | Pick<UnifiedProjectScheduleItem, "kind" | "schedule">,
  locale: BotvisMobileLocale,
): string {
  if (item.kind === "bot") {
    const trimmed = item.cron.trim();
    if (!trimmed) {
      return "-";
    }
    return pickLocaleText(locale, `Cron: ${trimmed}`, `Cron: ${trimmed}`);
  }

  const { schedule } = item;
  switch (schedule.type) {
    case "webhook":
      return pickLocaleText(locale, "Webhook", "Webhook");
    case "once": {
      const formatted = formatShortTime(schedule.runAt, locale);
      return pickLocaleText(locale, `Once ${formatted}`, `单次 ${formatted}`);
    }
    case "interval": {
      const totalMinutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
      if (totalMinutes % (60 * 24) === 0) {
        const days = totalMinutes / (60 * 24);
        return pickLocaleText(locale, days === 1 ? "Every day" : `Every ${days}d`, `每 ${days} 天`);
      }
      if (totalMinutes % 60 === 0) {
        const hours = totalMinutes / 60;
        return pickLocaleText(
          locale,
          hours === 1 ? "Every hour" : `Every ${hours}h`,
          `每 ${hours} 小时`,
        );
      }
      return pickLocaleText(locale, `Every ${totalMinutes}m`, `每 ${totalMinutes} 分钟`);
    }
    case "fixed_time": {
      const weekdays = schedule.weekdays;
      if (!weekdays || weekdays.length === 0 || weekdays.length === 7) {
        return pickLocaleText(locale, `Daily ${schedule.timeOfDay}`, `每天 ${schedule.timeOfDay}`);
      }
      const sorted = [...new Set(weekdays)].sort((a, b) => a - b);
      const isWeekdays =
        sorted.length === 5 &&
        sorted[0] === 1 &&
        sorted[1] === 2 &&
        sorted[2] === 3 &&
        sorted[3] === 4 &&
        sorted[4] === 5;
      if (isWeekdays) {
        return pickLocaleText(
          locale,
          `Weekdays ${schedule.timeOfDay}`,
          `工作日 ${schedule.timeOfDay}`,
        );
      }
      const dayLabels = sorted
        .map((day) => (locale === "zh" ? WEEKDAY_ZH[day] : WEEKDAY_EN[day]))
        .filter((label): label is NonNullable<typeof label> => Boolean(label));
      if (dayLabels.length === 0) {
        return pickLocaleText(locale, `Daily ${schedule.timeOfDay}`, `每天 ${schedule.timeOfDay}`);
      }
      return locale === "zh"
        ? `${dayLabels.join("、")} ${schedule.timeOfDay}`
        : `${dayLabels.join(", ")} ${schedule.timeOfDay}`;
    }
  }
}

export function filterUnifiedSchedules<T extends UnifiedMobileScheduleItem>(
  items: ReadonlyArray<T>,
  filter: UnifiedScheduleFilter,
  query: string,
): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === "enabled" && !item.enabled) return false;
    if (filter === "paused" && item.enabled) return false;
    if (filter === "failed" && !isUnifiedScheduleFailed(item)) return false;

    if (!normalizedQuery) return true;
    const title = getUnifiedScheduleTitle(item).toLowerCase();
    const owner = (item.kind === "bot" ? item.botName : item.projectName).toLowerCase();
    const prompt = getUnifiedSchedulePrompt(item).toLowerCase();
    const ruleEn = formatScheduleRuleLabel(item, "en").toLowerCase();
    const ruleZh = formatScheduleRuleLabel(item, "zh").toLowerCase();
    const errorText = (getUnifiedScheduleLastError(item) ?? "").toLowerCase();
    return (
      title.includes(normalizedQuery) ||
      owner.includes(normalizedQuery) ||
      prompt.includes(normalizedQuery) ||
      ruleEn.includes(normalizedQuery) ||
      ruleZh.includes(normalizedQuery) ||
      errorText.includes(normalizedQuery)
    );
  });
}

function scheduleSortRank(item: UnifiedMobileScheduleItem): number {
  if (isUnifiedScheduleRunning(item)) return 0;
  if (isUnifiedScheduleFailed(item)) return 1;
  if (item.enabled) return 2;
  return 3;
}

export function sortUnifiedSchedules<T extends UnifiedMobileScheduleItem>(
  items: ReadonlyArray<T>,
): T[] {
  return [...items].sort((left, right) => {
    const rankDiff = scheduleSortRank(left) - scheduleSortRank(right);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (left.enabled && right.enabled) {
      const leftNext = parseSortableMs(left.nextRunAt);
      const rightNext = parseSortableMs(right.nextRunAt);
      if (leftNext !== null && rightNext !== null && leftNext !== rightNext) {
        return leftNext - rightNext;
      }
      if (leftNext !== null && rightNext === null) return -1;
      if (leftNext === null && rightNext !== null) return 1;
    }
    const leftRecent = parseSortableMs(left.lastRunAt) ?? parseSortableMs(left.updatedAt) ?? 0;
    const rightRecent = parseSortableMs(right.lastRunAt) ?? parseSortableMs(right.updatedAt) ?? 0;
    if (leftRecent !== rightRecent) {
      return rightRecent - leftRecent;
    }
    const titleDiff = getUnifiedScheduleTitle(left).localeCompare(getUnifiedScheduleTitle(right));
    if (titleDiff !== 0) {
      return titleDiff;
    }
    return left.key.localeCompare(right.key);
  });
}

export function summarizeUnifiedSchedules(items: ReadonlyArray<UnifiedMobileScheduleItem>): {
  readonly total: number;
  readonly enabled: number;
  readonly running: number;
  readonly failed: number;
  readonly paused: number;
} {
  let enabled = 0;
  let running = 0;
  let failed = 0;
  let paused = 0;
  for (const item of items) {
    if (item.enabled) enabled += 1;
    else paused += 1;
    if (isUnifiedScheduleRunning(item)) running += 1;
    if (isUnifiedScheduleFailed(item)) failed += 1;
  }
  return {
    total: items.length,
    enabled,
    running,
    failed,
    paused,
  };
}

export function findMatchingExecutionThreads<T extends ExecutionThreadMatchCandidate>(
  task: ExecutionTaskMatchInput,
  threads: ReadonlyArray<T>,
): T[] {
  const seen = new Set<string>();
  const matched: T[] = [];
  for (const thread of threads) {
    if (thread.deletedAt != null) continue;
    if (
      task.environmentId !== undefined &&
      thread.environmentId !== undefined &&
      String(task.environmentId) !== String(thread.environmentId)
    ) {
      continue;
    }
    const isDirectMatch = task.threadId !== null && String(thread.id) === String(task.threadId);
    const sourceScheduledTaskId = (
      thread as { readonly source?: { readonly scheduledTaskId?: string | null | undefined } }
    ).source?.scheduledTaskId;
    const isTaskTaggedMatch =
      thread.scheduledTaskId === task.id || sourceScheduledTaskId === task.id;
    if (!isDirectMatch && !isTaskTaggedMatch) {
      continue;
    }
    const dedupeKey = `${String(thread.environmentId ?? "")}:${String(thread.id)}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    matched.push(thread);
  }
  return matched.sort((left, right) => {
    const leftMs = parseSortableMs(left.updatedAt) ?? parseSortableMs(left.createdAt) ?? 0;
    const rightMs = parseSortableMs(right.updatedAt) ?? parseSortableMs(right.createdAt) ?? 0;
    if (leftMs !== rightMs) {
      return rightMs - leftMs;
    }
    return String(left.id).localeCompare(String(right.id));
  });
}

export type MobileSchedulesViewMode = "runs" | "schedules";
export type MobileRunFilter = "all" | "running" | "failed" | "completed";

export const SCHEDULE_CHILD_CONVERSATION_PREFIX = "conv_sched_";

export function buildScheduleChildConversationId(rootTaskId: string): string {
  return `${SCHEDULE_CHILD_CONVERSATION_PREFIX}${rootTaskId}`;
}

export interface MobileScheduleRunItem {
  readonly needsApproval: boolean;
  readonly needsInput: boolean;
  readonly silent?: boolean | undefined;
  readonly threadLastVisitedAt: string | null;
  readonly threadUpdatedAt?: string | null | undefined;
  readonly threadLatestRunCompletedAt?: string | null | undefined;
  readonly key: string;
  readonly kind: "bot" | "project";
  readonly occurrenceId: string | null;
  readonly environmentId: EnvironmentId;
  readonly scheduleId: string;
  readonly scheduleKey: string;
  readonly scheduleTitle: string;
  readonly ownerName: string;
  readonly botId: string | null;
  readonly botAvatar: string | null;
  readonly projectId?: string | null | undefined;
  readonly status: ScheduleOccurrenceStatus;
  readonly scheduledAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly error: string | null;
  readonly summary: string | null;
  readonly rootTaskId: string | null;
  readonly conversationId: string | null;
  readonly threadId: ThreadId | null;
}

export type MobileRunListRow =
  | {
      readonly kind: "date-header";
      readonly key: string;
      readonly dateKey: string;
      readonly isToday: boolean;
      readonly isExpanded: boolean;
      readonly label: string;
      readonly totalCount: number;
      readonly failedCount: number;
    }
  | {
      readonly kind: "run";
      readonly key: string;
      readonly run: MobileScheduleRunItem;
    };

export interface BuildMobileRunListRowsOptions {
  readonly dateExpandedOverrides?: Readonly<Record<string, boolean>> | undefined;
  readonly expandAllDates?: boolean | undefined;
}

export interface MobileScheduleRunThreadLike extends ExecutionThreadMatchCandidate {
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingSubagentRequest?: "approval" | "user_input" | null | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly runtime?:
    | {
        readonly status?: string | null | undefined;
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

function toLocalDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getLocalDayKey(date: Date = new Date()): string {
  return toLocalDayKey(date);
}

export function getLocalDayStartMs(date: Date = new Date()): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function getLocalDayStartIso(date: Date = new Date()): string {
  return new Date(getLocalDayStartMs(date)).toISOString();
}

export function mergeScheduleOccurrences(
  primary: ReadonlyArray<ScheduleOccurrence>,
  secondary: ReadonlyArray<ScheduleOccurrence>,
): ScheduleOccurrence[] {
  const byId = new Map<string, ScheduleOccurrence>();
  for (const occ of secondary) {
    byId.set(occ.id, occ);
  }
  for (const occ of primary) {
    byId.set(occ.id, occ);
  }
  return [...byId.values()].sort((left, right) => {
    const diff =
      (parseSortableMs(right.scheduledAt) ?? 0) - (parseSortableMs(left.scheduledAt) ?? 0);
    return diff !== 0 ? diff : left.id.localeCompare(right.id);
  });
}

export function hasSettledOccurrencesBefore(
  occurrences: ReadonlyArray<ScheduleOccurrence>,
  cutoffMs: number,
): boolean {
  for (const occ of occurrences) {
    if (occ.status === "running" || occ.status === "pending") continue;
    const ms = parseSortableMs(occ.scheduledAt);
    if (ms !== null && ms < cutoffMs) {
      return true;
    }
  }
  return false;
}

export function formatMobileRunTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(11, 16);
  const hh = String(parsed.getHours()).padStart(2, "0");
  const mm = String(parsed.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatMobileRunDuration(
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

function scheduleRunAttention(thread?: MobileScheduleRunThreadLike) {
  const needsApproval = Boolean(
    thread?.hasPendingApprovals || thread?.pendingSubagentRequest === "approval",
  );
  return {
    needsApproval,
    needsInput:
      !needsApproval &&
      Boolean(thread?.hasPendingUserInput || thread?.pendingSubagentRequest === "user_input"),
    threadLastVisitedAt: thread?.lastVisitedAt ?? null,
    threadUpdatedAt: thread?.updatedAt ?? null,
    threadLatestRunCompletedAt: thread?.latestRun?.completedAt ?? null,
  };
}

function resolveThreadStatus(thread: MobileScheduleRunThreadLike): ScheduleOccurrenceStatus {
  const runtimeStatus = thread.runtime?.status ?? null;
  if (isThreadStatusRunning(runtimeStatus)) return "running";
  if (
    runtimeStatus === "failed" ||
    runtimeStatus === "error" ||
    thread.latestRun?.status === "failed" ||
    thread.latestRun?.status === "error"
  ) {
    return "failed";
  }
  if (thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled") {
    return "skipped";
  }
  return "completed";
}

interface MobileScheduleRunsInput {
  readonly environmentId: EnvironmentId;
  readonly schedules: ReadonlyArray<UnifiedMobileScheduleItem>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly botAvatarById?: ReadonlyMap<string, string | null> | undefined;
  readonly conversationIds?: ReadonlySet<string> | undefined;
  readonly threads?: ReadonlyArray<MobileScheduleRunThreadLike> | undefined;
  readonly now?: Date | undefined;
  readonly retentionDays?: number | null | undefined;
}

export function collectMobileScheduleRuns(input: MobileScheduleRunsInput): MobileScheduleRunItem[] {
  const {
    environmentId,
    schedules,
    occurrences,
    botAvatarById,
    conversationIds,
    threads = [],
    now = new Date(),
  } = input;
  const retentionDays =
    input.retentionDays === undefined ? TASK_RUN_RETENTION_DAYS : input.retentionDays;
  const keepRun = (run: MobileScheduleRunItem): boolean =>
    retentionDays === null || isTaskRunWithinRetentionWindow(run, now, retentionDays);
  const botScheduleById = new Map<string, UnifiedBotScheduleItem>();
  for (const item of schedules) {
    if (item.kind === "bot") {
      botScheduleById.set(item.id, item);
    }
  }

  const threadById = new Map<string, MobileScheduleRunThreadLike>();
  for (const thread of threads) {
    threadById.set(String(thread.id), thread);
  }

  const allRuns: MobileScheduleRunItem[] = [];
  for (const occ of occurrences) {
    const schedule = botScheduleById.get(occ.scheduleId);
    const botId = schedule?.botId ?? occ.botId ?? null;
    const rootTaskId = occ.rootTaskId?.trim() || null;
    const rootConvId = rootTaskId ? buildScheduleChildConversationId(rootTaskId) : null;
    const fallbackId = buildScheduleChildConversationId(`occ_${occ.id}`);
    const fallbackThreadId = `botvis:conv:${fallbackId}`;
    const expectedConvId = rootConvId
      ? conversationIds?.has(rootConvId)
        ? rootConvId
        : conversationIds?.has(fallbackId) || threadById.has(fallbackThreadId)
          ? fallbackId
          : rootConvId
      : conversationIds?.has(fallbackId) || threadById.has(fallbackThreadId)
        ? fallbackId
        : null;
    const hasConversation = Boolean(expectedConvId && conversationIds?.has(expectedConvId));
    const expectedThreadId = expectedConvId ? (`botvis:conv:${expectedConvId}` as ThreadId) : null;
    const hostThread = expectedThreadId ? threadById.get(String(expectedThreadId)) : undefined;

    let status: ScheduleOccurrenceStatus = occ.status;
    if (
      hostThread &&
      isThreadStatusRunning(hostThread.runtime?.status) &&
      occ.status !== "completed" &&
      occ.status !== "failed"
    ) {
      status = "running";
    }

    const runItem: MobileScheduleRunItem = {
      ...scheduleRunAttention(hostThread),
      key: `occ:${occ.id}`,
      kind: "bot",
      occurrenceId: occ.id,
      environmentId,
      scheduleId: occ.scheduleId,
      scheduleKey: schedule?.key ?? `bot:${environmentId}:${occ.scheduleId}`,
      scheduleTitle: schedule?.name ?? occ.scheduleId,
      ownerName: schedule?.botName ?? botId ?? "",
      botId,
      botAvatar: botId ? (botAvatarById?.get(botId) ?? null) : null,
      status,
      silent: Boolean(occ.silent) && status !== "failed",
      scheduledAt: occ.scheduledAt,
      startedAt: occ.startedAt ?? null,
      completedAt: occ.completedAt ?? null,
      error: occ.error?.trim() || hostThread?.latestRun?.error?.trim() || null,
      summary: occ.contextSummary?.trim() || null,
      rootTaskId,
      conversationId: hasConversation ? expectedConvId : null,
      threadId: hostThread ? (hostThread.id as ThreadId) : expectedThreadId,
    };
    if (keepRun(runItem)) {
      allRuns.push(runItem);
    }
  }

  for (const item of schedules) {
    if (item.kind !== "project") continue;
    const matched = findMatchingExecutionThreads(item, threads);
    if (matched.length > 0) {
      for (const thread of matched) {
        const runItem: MobileScheduleRunItem = {
          ...scheduleRunAttention(thread),
          key: `host-thread:${thread.id}`,
          kind: "project",
          occurrenceId: null,
          environmentId: item.environmentId,
          scheduleId: item.id,
          scheduleKey: item.key,
          scheduleTitle: item.title,
          ownerName: item.projectName,
          botId: null,
          botAvatar: null,
          projectId: String(item.projectId),
          status: resolveThreadStatus(thread),
          scheduledAt: thread.createdAt ?? thread.updatedAt,
          startedAt: thread.createdAt ?? null,
          completedAt: thread.latestRun?.completedAt ?? null,
          error:
            thread.latestRun?.error?.trim() ||
            (String(thread.id) === String(item.threadId ?? "") ? item.lastRunError : null),
          summary:
            thread.title.trim() && thread.title.trim() !== item.title ? thread.title.trim() : null,
          rootTaskId: null,
          conversationId: null,
          threadId: thread.id as ThreadId,
        };
        if (keepRun(runItem)) {
          allRuns.push(runItem);
        }
      }
    } else if (item.lastRunAt && item.lastRunStatus !== "never") {
      const status: ScheduleOccurrenceStatus =
        item.lastRunStatus === "running"
          ? "running"
          : item.lastRunStatus === "failed"
            ? "failed"
            : "completed";
      const fallbackRun: MobileScheduleRunItem = {
        ...scheduleRunAttention(),
        key: `host-last:${item.id}:${item.lastRunAt}`,
        kind: "project",
        occurrenceId: null,
        environmentId: item.environmentId,
        scheduleId: item.id,
        scheduleKey: item.key,
        scheduleTitle: item.title,
        ownerName: item.projectName,
        botId: null,
        botAvatar: null,
        projectId: String(item.projectId),
        status,
        scheduledAt: item.lastRunAt,
        startedAt: item.lastRunAt,
        completedAt: status === "running" ? null : item.lastRunAt,
        error: item.lastRunError,
        summary: null,
        rootTaskId: null,
        conversationId: null,
        threadId: item.threadId,
      };
      if (keepRun(fallbackRun)) {
        allRuns.push(fallbackRun);
      }
    }
  }

  return allRuns;
}

export function buildMobileScheduleRuns(input: MobileScheduleRunsInput): {
  readonly allRuns: ReadonlyArray<MobileScheduleRunItem>;
  readonly runsByScheduleKey: ReadonlyMap<string, ReadonlyArray<MobileScheduleRunItem>>;
} {
  const allRuns = collectMobileScheduleRuns(input);
  const runsByScheduleKey = new Map<string, MobileScheduleRunItem[]>();
  const sortDesc = (left: MobileScheduleRunItem, right: MobileScheduleRunItem) => {
    const diff =
      (parseSortableMs(right.scheduledAt) ?? 0) - (parseSortableMs(left.scheduledAt) ?? 0);
    return diff !== 0 ? diff : left.key.localeCompare(right.key);
  };
  allRuns.sort(sortDesc);
  for (const run of allRuns) {
    const list = runsByScheduleKey.get(run.scheduleKey) ?? [];
    list.push(run);
    runsByScheduleKey.set(run.scheduleKey, list);
  }

  return { allRuns, runsByScheduleKey };
}

export function summarizeMobileScheduleRuns(
  runs: ReadonlyArray<MobileScheduleRunItem>,
  now: Date = new Date(),
): {
  readonly total: number;
  readonly running: number;
  readonly failed: number;
  readonly completed: number;
  readonly todayTotal: number;
  readonly todayFailed: number;
} {
  const todayKey = toLocalDayKey(now);
  let running = 0;
  let failed = 0;
  let completed = 0;
  let todayTotal = 0;
  let todayFailed = 0;

  for (const run of runs) {
    if (run.status === "running" || run.status === "pending") running += 1;
    else if (run.status === "failed") failed += 1;
    else if (run.status === "completed") completed += 1;

    const ms = parseSortableMs(run.scheduledAt);
    if (ms !== null && toLocalDayKey(new Date(ms)) === todayKey) {
      todayTotal += 1;
      if (run.status === "failed") todayFailed += 1;
    }
  }

  return {
    total: runs.length,
    running,
    failed,
    completed,
    todayTotal,
    todayFailed,
  };
}

export function filterMobileScheduleRuns(
  runs: ReadonlyArray<MobileScheduleRunItem>,
  filter: MobileRunFilter,
  query: string,
): MobileScheduleRunItem[] {
  const normalized = query.trim().toLowerCase();
  const tokens = normalized ? normalized.split(/\s+/).filter(Boolean) : [];
  return runs.filter((run) => {
    if (filter === "running" && run.status !== "running" && run.status !== "pending") return false;
    if (filter === "failed" && run.status !== "failed") return false;
    if (filter === "completed" && run.status !== "completed") return false;
    if (tokens.length > 0) {
      const haystack = [run.scheduleTitle, run.ownerName, run.error ?? "", run.summary ?? ""]
        .join(" ")
        .toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) return false;
    }
    return true;
  });
}

let enMonthDayFormatter: Intl.DateTimeFormat | null = null;

function formatEnMonthDay(date: Date): string {
  try {
    enMonthDayFormatter ??= new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
    return enMonthDayFormatter.format(date);
  } catch {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
}

export interface ExecutionThreadLookup<T extends { readonly id: string }> {
  readonly byId: ReadonlyMap<string, T>;
  readonly byConversationId: ReadonlyMap<string, T>;
}

/**
 * Indexes environment threads once for O(1) lookup by thread ID or embedded Bot
 * conversation ID, avoiding O(occurrences * threads) scans during detail renders.
 */
export function buildExecutionThreadLookup<T extends { readonly id: string }>(
  threads: ReadonlyArray<T>,
): ExecutionThreadLookup<T> {
  const byId = new Map<string, T>();
  const byConversationId = new Map<string, T>();
  for (const thread of threads) {
    const id = String(thread.id);
    if (!byId.has(id)) {
      byId.set(id, thread);
    }
    const convId = extractBotConversationIdFromThreadId(id);
    if (convId && !byConversationId.has(convId)) {
      byConversationId.set(convId, thread);
    }
  }
  return { byId, byConversationId };
}

export function findMatchedOccurrenceThread<T extends { readonly id: string }>(
  occ: Pick<ScheduleOccurrence, "rootTaskId"> & {
    readonly threadId?: string | null | undefined;
    readonly conversationId?: string | null | undefined;
  },
  lookup: ExecutionThreadLookup<T>,
): T | undefined {
  if (occ.threadId != null) {
    const direct = lookup.byId.get(occ.threadId);
    if (direct) return direct;
  }
  if (occ.rootTaskId.length > 0) {
    const byTaskThread = lookup.byId.get(`botvis:task:${occ.rootTaskId}`);
    if (byTaskThread) return byTaskThread;
    const childConvId = buildScheduleChildConversationId(occ.rootTaskId);
    const byChildConv = lookup.byConversationId.get(childConvId);
    if (byChildConv) return byChildConv;
  }
  if (occ.conversationId != null) {
    const byOccConv = lookup.byConversationId.get(occ.conversationId);
    if (byOccConv) return byOccConv;
  }
  return undefined;
}

/**
 * Returns the cached host thread ID for a Bot run if it is already present in
 * the local environment thread list, enabling instant navigation without a
 * redundant HTTP round-trip.
 */
export function resolveCachedBotRunThreadId(
  run: Pick<MobileScheduleRunItem, "kind" | "threadId">,
  envThreadIds: ReadonlySet<string>,
): ThreadId | null {
  if (run.kind !== "bot" || run.threadId === null) {
    return null;
  }
  return envThreadIds.has(String(run.threadId)) ? run.threadId : null;
}

export function buildMobileRunListRows(
  runs: ReadonlyArray<MobileScheduleRunItem>,
  locale: BotvisMobileLocale,
  now: Date = new Date(),
  options?: BuildMobileRunListRowsOptions,
): MobileRunListRow[] {
  const todayKey = toLocalDayKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterday);

  const buckets = new Map<
    string,
    {
      dateKey: string;
      dayStartMs: number;
      label: string;
      totalCount: number;
      failedCount: number;
      runs: MobileScheduleRunItem[];
    }
  >();

  for (const run of runs) {
    const ms = parseSortableMs(run.scheduledAt);
    const date = ms !== null ? new Date(ms) : now;
    const dateKey = toLocalDayKey(date);
    let bucket = buckets.get(dateKey);
    if (!bucket) {
      const label =
        dateKey === todayKey
          ? pickLocaleText(locale, "Today", "今天")
          : dateKey === yesterdayKey
            ? pickLocaleText(locale, "Yesterday", "昨天")
            : locale === "zh"
              ? `${date.getMonth() + 1}月${date.getDate()}日`
              : formatEnMonthDay(date);
      bucket = {
        dateKey,
        dayStartMs: new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
        label,
        totalCount: 0,
        failedCount: 0,
        runs: [],
      };
      buckets.set(dateKey, bucket);
    }
    bucket.totalCount += 1;
    if (run.status === "failed") bucket.failedCount += 1;
    bucket.runs.push(run);
  }

  const sortedBuckets = [...buckets.values()].sort((a, b) => b.dayStartMs - a.dayStartMs);
  const rows: MobileRunListRow[] = [];
  for (const bucket of sortedBuckets) {
    const isToday = bucket.dateKey === todayKey;
    const override = options?.dateExpandedOverrides?.[bucket.dateKey];
    const isExpanded = override !== undefined ? override : options?.expandAllDates ? true : isToday;
    rows.push({
      kind: "date-header",
      key: `date:${bucket.dateKey}`,
      dateKey: bucket.dateKey,
      isToday,
      isExpanded,
      label: bucket.label,
      totalCount: bucket.totalCount,
      failedCount: bucket.failedCount,
    });
    if (isExpanded) {
      for (const run of bucket.runs) {
        rows.push({ kind: "run", key: run.key, run });
      }
    }
  }
  return rows;
}

export type MobileTaskRunIndicatorKind =
  | "approval"
  | "input"
  | "running"
  | "pending"
  | "failed"
  | "completed"
  | "skipped"
  | null;

export interface MobileTaskRunRowPresentation {
  /** Mirrors desktop `resolveTaskRunRowStyle`: `null` when settled & read. */
  readonly indicatorKind: MobileTaskRunIndicatorKind;
  readonly statusTone: StatusTone;
  readonly titleColorClassName: string;
  readonly titleBold: boolean;
  readonly errorBoxClassName: string;
  readonly errorIconColorClassName: string;
  readonly errorTextClassName: string;
  readonly summaryColorClassName: string;
  readonly cardBorderClassName: string;
}

function getMobileTaskRunStatusLabel(
  status: ScheduleOccurrenceStatus,
  t: (en: string, zh: string) => string,
  options?: {
    readonly needsApproval?: boolean | undefined;
    readonly needsInput?: boolean | undefined;
  },
): string {
  if (options?.needsApproval) return t("Needs approval", "等待我批准");
  if (options?.needsInput) return t("Needs input", "等待我回复");
  switch (status) {
    case "running":
      return t("Running", "运行中");
    case "failed":
      return t("Failed", "失败");
    case "completed":
      return t("Done", "成功");
    case "pending":
      return t("Queued", "排队中");
    case "skipped":
      return t("Skipped", "已跳过");
  }
}

/**
 * Resolves the status pill, indicator, and text styling for a mobile task
 * execution row so unread/read and attention states match desktop
 * `resolveTaskRunRowStyle` in `BotvisTasksSidebarSection.logic.ts`.
 */
export function resolveMobileTaskRunRowPresentation(input: {
  readonly status: ScheduleOccurrenceStatus;
  readonly needsApproval?: boolean | undefined;
  readonly needsInput?: boolean | undefined;
  readonly isUnread: boolean;
  readonly t: (en: string, zh: string) => string;
}): MobileTaskRunRowPresentation {
  const { status, needsApproval, needsInput, isUnread, t } = input;
  const label = getMobileTaskRunStatusLabel(status, t, { needsApproval, needsInput });

  if (needsApproval) {
    return {
      indicatorKind: "approval",
      statusTone: {
        label,
        pillClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-300",
        dotClassName: "bg-adaptive-amber-700-400",
      },
      titleColorClassName: "text-adaptive-amber-700-300",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  if (needsInput) {
    return {
      indicatorKind: "input",
      statusTone: {
        label,
        pillClassName: "bg-adaptive-indigo-500-a12-a16",
        textClassName: "text-adaptive-indigo-600-300",
        dotClassName: "bg-adaptive-indigo-600-300",
      },
      titleColorClassName: "text-adaptive-indigo-600-300",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  if (status === "running") {
    return {
      indicatorKind: "running",
      statusTone: {
        label,
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        dotClassName: "bg-adaptive-sky-600-400",
        breathing: true,
      },
      titleColorClassName: "text-foreground",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  if (status === "pending") {
    return {
      indicatorKind: "pending",
      statusTone: {
        label,
        pillClassName: "bg-adaptive-amber-500-a12-a16",
        textClassName: "text-adaptive-amber-700-300",
        dotClassName: "bg-adaptive-amber-700-400",
      },
      titleColorClassName: "text-foreground",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  if (status === "failed" && isUnread) {
    return {
      indicatorKind: "failed",
      statusTone: {
        label,
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
        dotClassName: "bg-danger-foreground",
      },
      titleColorClassName: "text-adaptive-red-700-300",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  if (isUnread) {
    return {
      indicatorKind: status === "completed" ? "completed" : "skipped",
      statusTone:
        status === "completed"
          ? {
              label,
              pillClassName: "bg-adaptive-emerald-500-a12-a16",
              textClassName: "text-adaptive-emerald-700-300",
              dotClassName: "bg-adaptive-emerald-600-400",
            }
          : {
              label,
              pillClassName: "bg-grouped-card",
              textClassName: "text-foreground-muted",
              dotClassName: "bg-foreground-tertiary",
            },
      titleColorClassName: "text-foreground",
      titleBold: true,
      errorBoxClassName: "border-danger-border bg-danger",
      errorIconColorClassName: "accent-danger-foreground",
      errorTextClassName: "text-danger-foreground",
      summaryColorClassName: "text-foreground-muted",
      cardBorderClassName: "border-border",
    };
  }

  return {
    indicatorKind: null,
    statusTone: {
      label,
      pillClassName: "border border-border-subtle bg-grouped-card",
      textClassName: "text-foreground-muted",
      muted: true,
    },
    titleColorClassName: "text-foreground-muted",
    titleBold: false,
    errorBoxClassName: "border-border-subtle bg-grouped-card",
    errorIconColorClassName: "accent-icon-muted",
    errorTextClassName: "text-foreground-muted",
    summaryColorClassName: "text-foreground-muted opacity-75",
    cardBorderClassName: "border-border-subtle",
  };
}

export function isScheduleSubscriptionLoading(query: {
  readonly isPending: boolean;
  readonly data: { readonly tasks: ReadonlyArray<unknown> } | null;
}) {
  // Live subscriptions keep waiting for updates after the first snapshot, even when it is empty.
  return query.isPending && query.data === null;
}
