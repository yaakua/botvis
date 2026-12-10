import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";

import {
  isBotCompletionUnread,
  mergeBotsWithLiveThreads,
  type BotLocalReadOverride,
} from "./botsList.logic";
import {
  extractBotConversationIdFromThreadId,
  isBotConversationThreadId,
  isInternalBotvisChatProject,
} from "./projectIdentity";
import {
  classifyProjectSession,
  isProjectThreadAbnormal,
  isProjectThreadActive,
} from "./projectSessions.logic";
import type { BotRosterItem, Conversation } from "./types";

export type WorkspaceTabActivityStatus = "abnormal" | "running" | "unread" | "idle";

export interface WorkspaceTabStatusCounts {
  readonly runningCount: number;
  readonly abnormalCount: number;
  readonly unreadCount: number;
}

export interface WorkspaceTabStatusBadge {
  readonly status: WorkspaceTabActivityStatus;
  readonly count: number;
  readonly badgeText: string | null;
  readonly badgeColor: string | null;
  readonly counts: WorkspaceTabStatusCounts;
}

export const TAB_STATUS_BADGE_COLORS: Readonly<
  Record<Exclude<WorkspaceTabActivityStatus, "idle">, string>
> = {
  abnormal: "#e54826",
  running: "#10b981",
  unread: "#0ea5e9",
};

export const IDLE_TAB_STATUS_BADGE: WorkspaceTabStatusBadge = {
  status: "idle",
  count: 0,
  badgeText: null,
  badgeColor: null,
  counts: {
    runningCount: 0,
    abnormalCount: 0,
    unreadCount: 0,
  },
};

function isFailedRunStatus(status: string | null | undefined): boolean {
  return status === "failed" || status === "error";
}

export function formatTabBadgeCount(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}

/**
 * Mirrors PC's tray/status-bar priority system:
 * `abnormal` (failed / needs approval / input) > `running` (active / waiting) > `unread` > `idle`.
 */
export function resolveWorkspaceTabStatusBadge(
  counts: WorkspaceTabStatusCounts,
): WorkspaceTabStatusBadge {
  const runningCount = Math.max(0, counts.runningCount);
  const abnormalCount = Math.max(0, counts.abnormalCount);
  const unreadCount = Math.max(0, counts.unreadCount);
  const normalized: WorkspaceTabStatusCounts = {
    runningCount,
    abnormalCount,
    unreadCount,
  };

  if (abnormalCount > 0) {
    return {
      status: "abnormal",
      count: abnormalCount,
      badgeText: formatTabBadgeCount(abnormalCount),
      badgeColor: TAB_STATUS_BADGE_COLORS.abnormal,
      counts: normalized,
    };
  }
  if (runningCount > 0) {
    return {
      status: "running",
      count: runningCount,
      badgeText: formatTabBadgeCount(runningCount),
      badgeColor: TAB_STATUS_BADGE_COLORS.running,
      counts: normalized,
    };
  }
  if (unreadCount > 0) {
    return {
      status: "unread",
      count: unreadCount,
      badgeText: formatTabBadgeCount(unreadCount),
      badgeColor: TAB_STATUS_BADGE_COLORS.unread,
      counts: normalized,
    };
  }
  return IDLE_TAB_STATUS_BADGE;
}

export function computeBotsTabStatusCounts(input: {
  readonly environmentId: string | null;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<
    Pick<Conversation, "id" | "botId"> & { readonly title?: string | undefined }
  >;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly localReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly now?: string;
}): WorkspaceTabStatusCounts {
  const botIdByConvId = new Map<string, string>();
  for (const conv of input.conversations) {
    if (conv.botId) {
      botIdByConvId.set(conv.id, conv.botId);
    }
  }

  const liveByBot = new Map<string, { running: number; abnormal: number }>();
  let unmappedRunning = 0;
  let unmappedAbnormal = 0;
  let unmappedUnread = 0;

  for (const thread of input.threads) {
    if (input.environmentId !== null && thread.environmentId !== input.environmentId) continue;
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (
      thread.lineage?.relationshipToParent === "subagent" ||
      thread.lineage?.sideChat === true
    ) {
      continue;
    }
    if (!isBotConversationThreadId(thread.id)) continue;

    const convId = extractBotConversationIdFromThreadId(thread.id);
    const botId = convId ? botIdByConvId.get(convId) : undefined;
    const isActive = isProjectThreadActive(thread);
    const isAbnormal =
      thread.hasPendingApprovals || thread.hasPendingUserInput || isProjectThreadAbnormal(thread);

    if (botId) {
      const current = liveByBot.get(botId) ?? { running: 0, abnormal: 0 };
      if (isActive) current.running += 1;
      if (isAbnormal) current.abnormal += 1;
      liveByBot.set(botId, current);
    } else {
      if (isActive) unmappedRunning += 1;
      else if (isAbnormal) unmappedAbnormal += 1;
      else if (classifyProjectSession(thread, { now: input.now }) === "unread") {
        unmappedUnread += 1;
      }
    }
  }

  const mergedBots = mergeBotsWithLiveThreads({
    bots: input.bots,
    conversations: input.conversations.map((conv) => ({
      id: conv.id,
      botId: conv.botId,
      title: conv.title ?? "",
    })),
    threads: input.threads,
    environmentId: (input.environmentId as EnvironmentId | null) ?? null,
  });

  let runningCount = unmappedRunning;
  let abnormalCount = unmappedAbnormal;
  let unreadCount = unmappedUnread;

  for (const bot of mergedBots) {
    if (bot.enabled === false) continue;
    const live = liveByBot.get(bot.id);
    const botRunning = Math.max(bot.running + bot.waiting, live?.running ?? 0);
    const isUnread = isBotCompletionUnread(bot, input.localReadState[bot.id]);
    const failedUnread = isUnread && isFailedRunStatus(bot.lastRunStatus) ? 1 : 0;
    const botAbnormal = Math.max(bot.approvals + bot.needsAction, live?.abnormal ?? 0, failedUnread);

    runningCount += botRunning;
    abnormalCount += botAbnormal;
    if (isUnread && botRunning === 0 && botAbnormal === 0) {
      unreadCount += 1;
    }
  }

  return {
    runningCount,
    abnormalCount,
    unreadCount,
  };
}

export function computeSessionsTabStatusCounts(input: {
  readonly environmentId: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now?: string;
}): WorkspaceTabStatusCounts {
  let runningCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;

  for (const thread of input.threads) {
    if (input.environmentId !== null && thread.environmentId !== input.environmentId) continue;
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (
      thread.lineage?.relationshipToParent === "subagent" ||
      thread.lineage?.sideChat === true
    ) {
      continue;
    }
    const category = classifyProjectSession(thread, { now: input.now });
    if (category === "running") {
      runningCount += 1;
    } else if (category === "abnormal") {
      abnormalCount += 1;
    } else if (category === "unread") {
      unreadCount += 1;
    }
  }

  return {
    runningCount,
    abnormalCount,
    unreadCount,
  };
}

export function computeProjectsTabStatusCounts(input: {
  readonly environmentId: string | null;
  readonly workspaceProjects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly scratchRootsByEnv: ReadonlyMap<string, string | undefined>;
  readonly now?: string;
}): WorkspaceTabStatusCounts {
  const visibleProjectKeys = new Set<string>();
  const visibleProjectIdsByEnv = new Map<string, Set<string>>();

  for (const project of input.workspaceProjects) {
    if (input.environmentId !== null && project.environmentId !== input.environmentId) continue;
    const scratchRoot = input.scratchRootsByEnv.get(project.environmentId);
    if (isScratchProject(project, scratchRoot)) continue;
    if (
      isInternalBotvisChatProject({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      })
    ) {
      continue;
    }
    visibleProjectKeys.add(`${project.environmentId}:${project.id}`);
    let envSet = visibleProjectIdsByEnv.get(project.environmentId);
    if (!envSet) {
      envSet = new Set<string>();
      visibleProjectIdsByEnv.set(project.environmentId, envSet);
    }
    envSet.add(project.id);
  }

  let runningCount = 0;
  let abnormalCount = 0;
  let unreadCount = 0;

  for (const thread of input.threads) {
    if (input.environmentId !== null && thread.environmentId !== input.environmentId) continue;
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (isBotConversationThreadId(thread.id)) continue;

    const envProjects = visibleProjectIdsByEnv.get(thread.environmentId);
    if (!envProjects) continue;
    const belongsToVisibleProject =
      visibleProjectKeys.has(`${thread.environmentId}:${thread.projectId}`) ||
      (thread.linkedProjectIds?.some((projectId) => envProjects.has(projectId)) ?? false);
    if (!belongsToVisibleProject) continue;

    const category = classifyProjectSession(thread, { now: input.now });
    if (category === "running") {
      runningCount += 1;
    } else if (category === "abnormal") {
      abnormalCount += 1;
    } else if (category === "unread") {
      unreadCount += 1;
    }
  }

  return {
    runningCount,
    abnormalCount,
    unreadCount,
  };
}

export function formatTabBadgeAccessibilityLabel(
  baseLabel: string,
  badge: WorkspaceTabStatusBadge,
  t: (en: string, zh: string) => string,
): string {
  const parts: string[] = [];
  if (badge.counts.abnormalCount > 0) {
    parts.push(
      t(`${badge.counts.abnormalCount} alert`, `${badge.counts.abnormalCount} 异常`),
    );
  }
  if (badge.counts.runningCount > 0) {
    parts.push(
      t(`${badge.counts.runningCount} running`, `${badge.counts.runningCount} 处理中`),
    );
  }
  if (badge.counts.unreadCount > 0) {
    parts.push(
      t(`${badge.counts.unreadCount} unread`, `${badge.counts.unreadCount} 未读`),
    );
  }
  if (parts.length === 0) return baseLabel;
  return `${baseLabel}, ${parts.join(", ")}`;
}
