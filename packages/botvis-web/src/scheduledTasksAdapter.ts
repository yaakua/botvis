import type { Conversation, InboxTask, ProjectInstance } from "@botvis/contracts";
import type { ModelSelection } from "@t3tools/contracts";

import type { BotRosterItem } from "./api.ts";
import { formatShortTimestamp } from "./sorting.ts";

export type HostScheduledTaskRunStatus = "never" | "running" | "succeeded" | "failed";

export type HostScheduledTaskSchedule =
  | { readonly type: "interval"; readonly everyMs: number }
  | {
      readonly type: "fixed_time";
      readonly timeOfDay: string;
      readonly weekdays?: ReadonlyArray<number> | undefined;
    }
  | { readonly type: "once"; readonly runAt: string }
  | { readonly type: "webhook" };

export interface HostScheduledTaskLike {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule: HostScheduledTaskSchedule;
  readonly projectId: string;
  readonly threadId: string | null;
  readonly threadMode?: "new_thread" | "continue" | "fresh_session" | undefined;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly runtimeMode?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: HostScheduledTaskRunStatus;
  readonly lastRunError: string | null;
  readonly runCount: number;
  readonly blockedByPolicy?: string | undefined;
}

export interface HostProjectLike {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

const WEEKDAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export function formatHostScheduleSummary(
  schedule: HostScheduledTaskSchedule,
  locale: "en" | "zh",
): string {
  switch (schedule.type) {
    case "interval": {
      const totalMinutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
      if (totalMinutes % (60 * 24) === 0) {
        const days = totalMinutes / (60 * 24);
        return locale === "zh" ? `每 ${days} 天` : days === 1 ? "Every day" : `Every ${days}d`;
      }
      if (totalMinutes % 60 === 0) {
        const hours = totalMinutes / 60;
        return locale === "zh"
          ? `每 ${hours} 小时`
          : hours === 1
            ? "Every hour"
            : `Every ${hours}h`;
      }
      return locale === "zh" ? `每 ${totalMinutes} 分钟` : `Every ${totalMinutes}m`;
    }
    case "fixed_time": {
      const days = schedule.weekdays;
      if (!days || days.length === 0 || days.length === 7) {
        return locale === "zh" ? `每天 ${schedule.timeOfDay}` : `Daily ${schedule.timeOfDay}`;
      }
      const sorted = [...new Set(days)].sort((a, b) => a - b);
      const isWeekdays =
        sorted.length === 5 &&
        sorted[0] === 1 &&
        sorted[1] === 2 &&
        sorted[2] === 3 &&
        sorted[3] === 4 &&
        sorted[4] === 5;
      if (isWeekdays) {
        return locale === "zh" ? `工作日 ${schedule.timeOfDay}` : `Weekdays ${schedule.timeOfDay}`;
      }
      const labels: string[] = [];
      for (const day of sorted) {
        const label = locale === "zh" ? WEEKDAY_ZH[day] : WEEKDAY_EN[day];
        if (label) labels.push(label);
      }
      return locale === "zh"
        ? `${labels.join("、")} ${schedule.timeOfDay}`
        : `${labels.join(", ")} ${schedule.timeOfDay}`;
    }
    case "once": {
      const formatted = formatShortTimestamp(schedule.runAt);
      return locale === "zh" ? `单次 ${formatted}` : `Once ${formatted}`;
    }
    case "webhook":
      return "Webhook";
  }
}

export function extractConversationIdFromHostThreadId(threadId: string | null): string | null {
  if (!threadId || !threadId.startsWith("botvis:conv:")) return null;
  const rest = threadId.slice("botvis:conv:".length);
  if (!rest) return null;
  const colonIdx = rest.indexOf(":");
  return colonIdx >= 0 ? rest.slice(0, colonIdx) : rest;
}

export function extractTaskIdFromHostThreadId(threadId: string | null): string | null {
  if (!threadId || !threadId.startsWith("botvis:task:")) return null;
  const rest = threadId.slice("botvis:task:".length).trim();
  return rest.length > 0 ? rest : null;
}

function normalizePathKey(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  const trimmed = rawPath.trim().replace(/[\\/]+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

function botManagesProject(
  bot: Pick<BotRosterItem, "id" | "projectScope">,
  project: ProjectInstance,
): boolean {
  const scope = bot.projectScope;
  if (!scope) return false;
  if (scope.excludeProjectIds?.includes(project.id)) return false;
  if (scope.mode === "all") return true;
  if (scope.mode === "explicit") {
    return (scope.projectIds ?? []).includes(project.id);
  }
  if (scope.mode === "filter") {
    if (scope.rootGroupIds && scope.rootGroupIds.length > 0) {
      if (!scope.rootGroupIds.includes(project.rootGroupId)) return false;
    }
    if (scope.tags && scope.tags.length > 0) {
      const scopeTags = new Set(scope.tags.map((t) => t.toLowerCase()));
      const projectTags = [...project.derivedTags, ...project.userTags];
      return projectTags.some((tag) => scopeTags.has(tag.toLowerCase()));
    }
    return true;
  }
  return false;
}

export interface HostScheduledTaskAssociation {
  readonly botId: string | null;
  readonly botName: string | null;
  readonly projectName: string | null;
}

export function resolveHostScheduledTaskAssociation(
  task: HostScheduledTaskLike,
  context: {
    readonly bots: ReadonlyArray<BotRosterItem>;
    readonly conversations: ReadonlyArray<Conversation>;
    readonly inboxTasks?: ReadonlyArray<InboxTask> | undefined;
    readonly hostProjects?: ReadonlyArray<HostProjectLike> | undefined;
    readonly botvisProjects?: ReadonlyArray<ProjectInstance> | undefined;
  },
): HostScheduledTaskAssociation {
  const botById = new Map(context.bots.map((bot) => [bot.id, bot]));
  const hostProject = context.hostProjects?.find((p) => p.id === task.projectId) ?? null;
  const hostRoot = normalizePathKey(hostProject?.workspaceRoot);
  const matchedBotvisProject =
    context.botvisProjects?.find(
      (p) =>
        p.id === task.projectId ||
        (hostRoot !== null &&
          (normalizePathKey(p.workspaceRoot) === hostRoot ||
            normalizePathKey(p.realPath) === hostRoot)),
    ) ?? null;
  const projectName = hostProject?.title ?? matchedBotvisProject?.name ?? null;

  const convId = extractConversationIdFromHostThreadId(task.threadId);
  if (convId) {
    const conv = context.conversations.find((item) => item.id === convId);
    if (conv?.botId) {
      return {
        botId: conv.botId,
        botName: botById.get(conv.botId)?.name ?? conv.botId,
        projectName,
      };
    }
  }

  const taskId = extractTaskIdFromHostThreadId(task.threadId);
  if (taskId && context.inboxTasks) {
    const inboxTask = context.inboxTasks.find((item) => item.id === taskId);
    if (inboxTask?.assignedBotId) {
      return {
        botId: inboxTask.assignedBotId,
        botName: botById.get(inboxTask.assignedBotId)?.name ?? inboxTask.assignedBotId,
        projectName,
      };
    }
  }

  if (matchedBotvisProject) {
    const managingBots = context.bots.filter((bot) => botManagesProject(bot, matchedBotvisProject));
    if (managingBots.length === 1 && managingBots[0]) {
      return {
        botId: managingBots[0].id,
        botName: managingBots[0].name,
        projectName,
      };
    }
  }

  return {
    botId: null,
    botName: null,
    projectName,
  };
}

export function filterHostScheduledTasksForBot(
  tasks: ReadonlyArray<HostScheduledTaskLike>,
  context: {
    readonly bot: BotRosterItem;
    readonly conversations: ReadonlyArray<Conversation>;
    readonly botTasks?: ReadonlyArray<InboxTask> | undefined;
    readonly hostProjects?: ReadonlyArray<HostProjectLike> | undefined;
    readonly botvisProjects?: ReadonlyArray<ProjectInstance> | undefined;
  },
): ReadonlyArray<HostScheduledTaskLike> {
  const botConversationIds = new Set(
    context.conversations.filter((conv) => conv.botId === context.bot.id).map((conv) => conv.id),
  );
  const botTaskIds = new Set((context.botTasks ?? []).map((task) => task.id));
  const managedProjects = (context.botvisProjects ?? []).filter((proj) =>
    botManagesProject(context.bot, proj),
  );
  const managedProjectIds = new Set(managedProjects.map((proj) => proj.id));
  const managedProjectRoots = new Set(
    managedProjects
      .flatMap((proj) => [normalizePathKey(proj.workspaceRoot), normalizePathKey(proj.realPath)])
      .filter((p): p is string => p !== null),
  );
  const hostProjectById = new Map((context.hostProjects ?? []).map((p) => [p.id, p]));

  return tasks.filter((task) => {
    const convId = extractConversationIdFromHostThreadId(task.threadId);
    if (convId && botConversationIds.has(convId)) return true;

    const taskId = extractTaskIdFromHostThreadId(task.threadId);
    if (taskId && botTaskIds.has(taskId)) return true;

    if (managedProjectIds.has(task.projectId)) return true;
    const hostProj = hostProjectById.get(task.projectId);
    const hostRoot = normalizePathKey(hostProj?.workspaceRoot);
    if (hostRoot && managedProjectRoots.has(hostRoot)) return true;

    return false;
  });
}

export function sortHostScheduledTasks<T extends HostScheduledTaskLike>(
  tasks: ReadonlyArray<T>,
): T[] {
  return [...tasks].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.nextRunAt && b.nextRunAt) {
      const cmp = a.nextRunAt.localeCompare(b.nextRunAt);
      if (cmp !== 0) return cmp;
    } else if (a.nextRunAt) {
      return -1;
    } else if (b.nextRunAt) {
      return 1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}
