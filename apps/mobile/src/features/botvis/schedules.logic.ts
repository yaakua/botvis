import type {
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskRunStatus,
  ScheduledTaskSchedule,
  ThreadId,
} from "@t3tools/contracts";

import { formatShortTime, type BotvisMobileLocale } from "./i18n";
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
