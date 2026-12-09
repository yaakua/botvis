import type {
  Conversation,
  DynamicExecutorSpec,
  ProjectInstance,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleProjectScopeMode,
} from "@botvis/contracts";
import type { ModelSelection } from "@t3tools/contracts";

import type { BotRosterItem, ScheduleAiRefinePatch } from "../api.ts";
import {
  filterHostScheduledTasksForBot,
  type HostProjectLike,
  type HostScheduledTaskLike,
} from "../scheduledTasksAdapter.ts";

export type ScheduleStatusFilter = "all" | "enabled" | "paused";

export interface ScheduleEditDraft {
  readonly name: string;
  readonly botId: string;
  readonly cron: string;
  readonly timezone: string;
  readonly promptTemplate: string;
  readonly projectScopeMode: ScheduleProjectScopeMode;
  readonly filterTagsCsv: string;
  readonly targetProjectIds: ReadonlyArray<string>;
  readonly inheritBotMemory: boolean;
  readonly inheritBotSkills: boolean;
  readonly executorOverride: DynamicExecutorSpec | null;
  readonly concurrencyPolicy: ScheduleConcurrencyPolicy;
  readonly misfirePolicy: ScheduleMisfirePolicy;
  readonly maxActiveOccurrences: number;
  readonly enabled: boolean;
}

export interface HostTaskEditDraft {
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly modelSelection: ModelSelection | null;
}

export function createScheduleEditDraft(schedule: Schedule): ScheduleEditDraft {
  return {
    name: schedule.name,
    botId: schedule.botId,
    cron: schedule.cron,
    timezone: schedule.timezone,
    promptTemplate: schedule.promptTemplate,
    projectScopeMode: schedule.projectScopeMode ?? "none",
    filterTagsCsv: (schedule.filterTags ?? []).join(", "),
    targetProjectIds: [...schedule.targetProjectIds],
    inheritBotMemory: schedule.inheritBotMemory !== false,
    inheritBotSkills: schedule.inheritBotSkills !== false,
    executorOverride: schedule.executorOverride ?? null,
    concurrencyPolicy: schedule.concurrencyPolicy,
    misfirePolicy: schedule.misfirePolicy,
    maxActiveOccurrences: schedule.maxActiveOccurrences,
    enabled: schedule.enabled,
  };
}

export function applyAiPatchToScheduleDraft(
  draft: ScheduleEditDraft,
  patch: ScheduleAiRefinePatch,
): ScheduleEditDraft {
  return {
    ...draft,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.cron !== undefined ? { cron: patch.cron } : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.promptTemplate !== undefined ? { promptTemplate: patch.promptTemplate } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
  };
}

export function createHostTaskEditDraft(task: HostScheduledTaskLike): HostTaskEditDraft {
  return {
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    modelSelection: task.modelSelection ?? null,
  };
}

export function applyAiPatchToHostTaskDraft(
  draft: HostTaskEditDraft,
  patch: ScheduleAiRefinePatch,
): HostTaskEditDraft {
  return {
    ...draft,
    ...(patch.name !== undefined ? { title: patch.name } : {}),
    ...(patch.promptTemplate !== undefined ? { prompt: patch.promptTemplate } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
  };
}

export function hasAiRefinePatchChanges(patch: ScheduleAiRefinePatch): boolean {
  return (
    patch.name !== undefined ||
    patch.cron !== undefined ||
    patch.timezone !== undefined ||
    patch.promptTemplate !== undefined ||
    patch.enabled !== undefined
  );
}

export function matchesScheduleFilter(
  item: {
    readonly enabled: boolean;
    readonly name: string;
    readonly prompt: string;
    readonly ownerLabel: string;
    readonly scheduleText: string;
  },
  statusFilter: ScheduleStatusFilter,
  query: string,
): boolean {
  if (statusFilter === "enabled" && !item.enabled) return false;
  if (statusFilter === "paused" && item.enabled) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    item.name.toLowerCase().includes(q) ||
    item.prompt.toLowerCase().includes(q) ||
    item.ownerLabel.toLowerCase().includes(q) ||
    item.scheduleText.toLowerCase().includes(q)
  );
}

export function toggleCheckedKey(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return next;
}

export function toggleCheckAllVisibleKeys(
  current: ReadonlySet<string>,
  visibleKeys: ReadonlyArray<string>,
): Set<string> {
  if (visibleKeys.length === 0) return new Set(current);
  const allChecked = visibleKeys.every((key) => current.has(key));
  const next = new Set(current);
  if (allChecked) {
    for (const key of visibleKeys) {
      next.delete(key);
    }
  } else {
    for (const key of visibleKeys) {
      next.add(key);
    }
  }
  return next;
}

export function partitionBatchScheduleKeys(keys: Iterable<string>): {
  readonly botvisIds: string[];
  readonly hostIds: string[];
} {
  const botvisIds: string[] = [];
  const hostIds: string[] = [];
  for (const key of keys) {
    if (key.startsWith("botvis:")) {
      botvisIds.push(key.slice("botvis:".length));
    } else if (key.startsWith("host:")) {
      hostIds.push(key.slice("host:".length));
    }
  }
  return { botvisIds, hostIds };
}

export function parseSchedulesBotFilterFromSearch(searchStr: string): string | null {
  if (!searchStr) return null;
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  const raw = params.get("botId")?.trim();
  return raw ? raw : null;
}

export function filterSchedulesByBot<THostTask extends HostScheduledTaskLike>(
  schedules: ReadonlyArray<Schedule>,
  hostTasks: ReadonlyArray<THostTask>,
  botFilterId: string | null,
  context: {
    readonly bots: ReadonlyArray<BotRosterItem>;
    readonly conversations: ReadonlyArray<Conversation>;
    readonly hostProjects?: ReadonlyArray<HostProjectLike> | undefined;
    readonly botvisProjects?: ReadonlyArray<ProjectInstance> | undefined;
  },
): {
  readonly schedules: ReadonlyArray<Schedule>;
  readonly hostTasks: ReadonlyArray<THostTask>;
} {
  if (!botFilterId) {
    return { schedules, hostTasks };
  }
  const filteredSchedules = schedules.filter((schedule) => schedule.botId === botFilterId);
  const activeBot = context.bots.find((bot) => bot.id === botFilterId) ?? null;
  if (!activeBot) {
    return { schedules: filteredSchedules, hostTasks: [] };
  }
  const matchedHostTaskIds = new Set(
    filterHostScheduledTasksForBot(hostTasks, {
      bot: activeBot,
      conversations: context.conversations,
      hostProjects: context.hostProjects,
      botvisProjects: context.botvisProjects,
    }).map((task) => task.id),
  );
  return {
    schedules: filteredSchedules,
    hostTasks: hostTasks.filter((task) => matchedHostTaskIds.has(task.id)),
  };
}
