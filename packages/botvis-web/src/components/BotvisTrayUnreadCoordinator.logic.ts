import type { Conversation } from "@botvis/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  DesktopTrayStatus,
  DesktopTrayUnreadItem,
  DesktopTrayUnreadState,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";

import type { BotRosterItem } from "../api.ts";
import type { BotLocalReadOverride } from "../context/BotvisContext.tsx";
import { extractConversationIdFromHostThreadId } from "../scheduledTasksAdapter.ts";
import { mergeBotsWithLiveThreads } from "./botLiveStatus.logic.ts";
import {
  formatSidebarPreviewText,
  isBotCompletionUnread,
  type BotvisTextTranslator,
} from "./BotvisSidebarSection.logic.ts";

export interface TrayUnreadBuildInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations?: ReadonlyArray<Pick<Conversation, "id" | "botId" | "title">> | undefined;
  readonly localBotReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly claimedThreadKeys: ReadonlySet<string>;
  readonly threadLastVisitedAtById: Readonly<Record<string, string>>;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
  readonly t: BotvisTextTranslator;
  readonly nowMs?: number;
}

interface SortableTrayEntry {
  readonly item: DesktopTrayUnreadItem;
  readonly sortTimeMs: number;
}

const MAX_VISIBLE_TRAY_ITEMS = 5;
const MAX_RECENT_TRAY_ITEMS = 8;
const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";

function parseSortTimeMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isBotvisInternalThread(thread: Pick<EnvironmentThreadShell, "id" | "projectId">): boolean {
  if (thread.id.startsWith("botvis:task:")) {
    return thread.projectId === BOTVIS_CHAT_PROJECT_ID;
  }
  return thread.id.startsWith("botvis:") || thread.projectId === BOTVIS_CHAT_PROJECT_ID;
}

function isListedThread(thread: EnvironmentThreadShell): boolean {
  return thread.lineage.relationshipToParent !== "subagent" && thread.lineage.sideChat !== true;
}

function isThreadClaimed(
  claimed: ReadonlySet<string>,
  environmentId: string,
  threadKey: string,
): boolean {
  return claimed.has(threadKey) || claimed.has(`${environmentId}\u0000*`);
}

function isFailedRunStatus(status: string | null | undefined): boolean {
  return status === "failed" || status === "error";
}

function formatTrayCountBadge(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? " 99+" : ` ${count}`;
}

function isThreadActiveRuntime(thread: EnvironmentThreadShell): boolean {
  const status = thread.runtime?.status;
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

function isThreadSnoozed(thread: EnvironmentThreadShell, nowMs: number): boolean {
  if (!thread.snoozedUntil) return false;
  const untilMs = Date.parse(thread.snoozedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

function resolveLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | undefined {
  if (serverLastVisitedAt === undefined) return localLastVisitedAt;
  return serverLastVisitedAt ?? undefined;
}

function threadNeedsUserAttention(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return true;
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return true;
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return true;
  }
  if (thread.runtime?.status === "failed") {
    if (thread.runtime.lastErrorClass === "usage_limit") {
      return true;
    }
    if (thread.latestRun?.status !== "failed") {
      return true;
    }
    if (!lastVisitedAt) return true;
    const failedAtMs = Date.parse(
      thread.latestRun.completedAt ??
        thread.latestRun.startedAt ??
        thread.latestRun.requestedAt ??
        "",
    );
    const visitedAtMs = Date.parse(lastVisitedAt);
    if (Number.isNaN(failedAtMs) || Number.isNaN(visitedAtMs)) return true;
    return failedAtMs > visitedAtMs;
  }
  return false;
}

function threadHasUnreadCompletion(
  thread: EnvironmentThreadShell,
  lastVisitedAt: string | undefined,
): boolean {
  if (!thread.latestRun?.completedAt) return false;
  if (thread.latestRun.status === "interrupted" || thread.latestRun.status === "cancelled") {
    return false;
  }
  const completedAt = Date.parse(thread.latestRun.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!lastVisitedAt) return false;

  const visitedAt = Date.parse(lastVisitedAt);
  if (Number.isNaN(visitedAt)) return true;
  return completedAt > visitedAt;
}

function threadHasUnreadWake(
  thread: EnvironmentThreadShell,
  options: { readonly nowMs: number; readonly lastVisitedAt: string | undefined },
): boolean {
  if (thread.lastVisitedAt === undefined || thread.settledOverride === "settled") return false;
  if (!thread.snoozedUntil) return false;
  const wokeAtMs = Date.parse(thread.snoozedUntil);
  if (!Number.isFinite(wokeAtMs) || wokeAtMs > options.nowMs) return false;
  const seenAt = [options.lastVisitedAt, thread.latestRun?.completedAt]
    .map((value) => (value ? Date.parse(value) : NaN))
    .filter((ms) => !Number.isNaN(ms));
  return seenAt.every((ms) => ms < wokeAtMs);
}

function buildProjectLookup(
  projects: ReadonlyArray<EnvironmentProject>,
): ReadonlyMap<string, EnvironmentProject> {
  const map = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    map.set(`${project.environmentId}:${project.id}`, project);
  }
  return map;
}

function sortTrayEntries(entries: SortableTrayEntry[]): DesktopTrayUnreadItem[] {
  entries.sort((a, b) => {
    if (a.sortTimeMs !== b.sortTimeMs) {
      return b.sortTimeMs - a.sortTimeMs;
    }
    return a.item.title.localeCompare(b.item.title);
  });
  return entries.map((entry) => entry.item);
}

function formatThreadTitle(
  thread: EnvironmentThreadShell,
  project: EnvironmentProject | undefined,
  fallbackTitle: string,
): string {
  const projectTitle = project?.title;
  const threadTitle = thread.title.trim();
  if (projectTitle && threadTitle && projectTitle !== threadTitle) {
    return `${projectTitle} / ${threadTitle}`;
  }
  return threadTitle || projectTitle || fallbackTitle;
}

function formatBotSessionTitle(botName: string, sessionTitle: string | null | undefined): string {
  const trimmedSession = sessionTitle?.trim() ?? "";
  if (
    trimmedSession &&
    trimmedSession !== botName.trim() &&
    trimmedSession !== "New Conversation" &&
    trimmedSession !== "Untitled"
  ) {
    return `${botName} / ${trimmedSession}`;
  }
  return botName;
}

export function buildTrayUnreadState(input: TrayUnreadBuildInput): DesktopTrayUnreadState {
  const {
    bots: rawBots,
    conversations,
    localBotReadState,
    threads,
    projects,
    claimedThreadKeys,
    threadLastVisitedAtById,
    livePreviewByThreadKey,
    t,
  } = input;
  const nowMs = input.nowMs ?? Date.now();

  const bots =
    conversations && conversations.length > 0
      ? mergeBotsWithLiveThreads({
          bots: rawBots,
          conversations,
          threads,
          livePreviewByThreadKey,
        })
      : rawBots;

  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const convById = new Map((conversations ?? []).map((conv) => [conv.id, conv] as const));
  const projectsByKey = buildProjectLookup(projects);

  const fallbackPreview = t("New completed reply", "有新的已完成回复");
  const fallbackRunningPreview = t("Processing...", "处理中...");
  const untitledThread = t("Untitled thread", "未命名会话");

  const runningEntries: SortableTrayEntry[] = [];
  const unreadEntries: SortableTrayEntry[] = [];
  const recentEntries: SortableTrayEntry[] = [];
  const runningBotIdsCoveredByThread = new Set<string>();
  const recentBotIdsCoveredByThread = new Set<string>();
  let failedCount = 0;

  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.sidebarHidden === true ||
      !isListedThread(thread)
    ) {
      continue;
    }

    const key = `${thread.environmentId}:${thread.id}`;
    const convId = extractConversationIdFromHostThreadId(thread.id);
    if (convId) {
      const conv = convById.get(convId);
      const bot = conv?.botId ? botsById.get(conv.botId) : undefined;
      if (!bot || bot.enabled === false) continue;

      const title = formatBotSessionTitle(bot.name, thread.title || conv?.title);
      const latestText = formatSidebarPreviewText(thread.source.latestVisibleMessage?.text);
      const liveStep = formatSidebarPreviewText(livePreviewByThreadKey?.[key]);
      const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);

      if (isThreadActiveRuntime(thread)) {
        runningBotIdsCoveredByThread.add(bot.id);
        runningEntries.push({
          sortTimeMs: parseSortTimeMs(thread.updatedAt ?? thread.runtime?.activityStartedAt),
          item: {
            id: `running:bot:${bot.id}:${convId}`,
            kind: "bot",
            title,
            preview: liveStep ?? startingLabel ?? latestText ?? fallbackRunningPreview,
            botId: bot.id,
            conversationId: convId,
            environmentId: thread.environmentId,
            threadId: thread.id,
          },
        });
      }

      if (latestText) {
        recentBotIdsCoveredByThread.add(bot.id);
        recentEntries.push({
          sortTimeMs: Math.max(
            parseSortTimeMs(thread.latestRun?.completedAt),
            parseSortTimeMs(thread.updatedAt),
          ),
          item: {
            id: `recent:bot:${bot.id}:${convId}`,
            kind: "bot",
            title,
            preview: latestText,
            botId: bot.id,
            conversationId: convId,
            environmentId: thread.environmentId,
            threadId: thread.id,
          },
        });
      }
      continue;
    }

    if (isBotvisInternalThread(thread)) continue;
    if (isThreadClaimed(claimedThreadKeys, thread.environmentId, key)) continue;

    const project = projectsByKey.get(`${thread.environmentId}:${thread.projectId}`);
    if (project?.archivedAt != null) continue;

    const title = formatThreadTitle(thread, project, untitledThread);
    const latestText = formatSidebarPreviewText(thread.source.latestVisibleMessage?.text);
    const lastVisitedAt = resolveLastVisitedAt(thread.lastVisitedAt, threadLastVisitedAtById[key]);
    const needsAttention = threadNeedsUserAttention(thread, lastVisitedAt);

    if (!needsAttention && isThreadActiveRuntime(thread)) {
      const liveStep = formatSidebarPreviewText(livePreviewByThreadKey?.[key]);
      const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);
      runningEntries.push({
        sortTimeMs: parseSortTimeMs(thread.updatedAt ?? thread.runtime?.activityStartedAt),
        item: {
          id: `running:thread:${key}`,
          kind: "thread",
          title,
          preview: liveStep ?? startingLabel ?? latestText ?? fallbackRunningPreview,
          environmentId: thread.environmentId,
          threadId: thread.id,
        },
      });
      if (latestText) {
        recentEntries.push({
          sortTimeMs: parseSortTimeMs(thread.updatedAt),
          item: {
            id: `recent:thread:${key}`,
            kind: "thread",
            title,
            preview: latestText,
            environmentId: thread.environmentId,
            threadId: thread.id,
          },
        });
      }
      continue;
    }

    if (latestText) {
      recentEntries.push({
        sortTimeMs: Math.max(
          parseSortTimeMs(thread.latestRun?.completedAt),
          parseSortTimeMs(thread.updatedAt),
        ),
        item: {
          id: `recent:thread:${key}`,
          kind: "thread",
          title,
          preview: latestText,
          environmentId: thread.environmentId,
          threadId: thread.id,
        },
      });
    }

    if (
      !needsAttention &&
      (thread.settledOverride === "settled" || isThreadSnoozed(thread, nowMs))
    ) {
      continue;
    }

    const isUnread =
      threadHasUnreadCompletion(thread, lastVisitedAt) ||
      threadHasUnreadWake(thread, { nowMs, lastVisitedAt });
    if (!needsAttention && !isUnread) continue;

    const sortTimeMs = parseSortTimeMs(thread.latestRun?.completedAt ?? thread.updatedAt);
    if (isFailedRunStatus(thread.latestRun?.status) || isFailedRunStatus(thread.runtime?.status)) {
      failedCount += 1;
    }
    unreadEntries.push({
      sortTimeMs,
      item: {
        id: `thread:${key}`,
        kind: "thread",
        title,
        preview: latestText ?? fallbackPreview,
        environmentId: thread.environmentId,
        threadId: thread.id,
      },
    });
  }

  for (const bot of bots) {
    if (bot.enabled === false) continue;

    const previewText = formatSidebarPreviewText(bot.lastMessagePreview);
    if (bot.running > 0 && !runningBotIdsCoveredByThread.has(bot.id)) {
      runningEntries.push({
        sortTimeMs: parseSortTimeMs(bot.lastMessageAt ?? bot.updatedAt ?? bot.createdAt),
        item: {
          id: `running:bot:${bot.id}`,
          kind: "bot",
          title: bot.name,
          preview: previewText ?? fallbackRunningPreview,
          botId: bot.id,
        },
      });
    }

    if (previewText && !recentBotIdsCoveredByThread.has(bot.id)) {
      recentEntries.push({
        sortTimeMs: parseSortTimeMs(
          bot.lastCompletedAt ?? bot.lastMessageAt ?? bot.updatedAt ?? bot.createdAt,
        ),
        item: {
          id: `recent:bot:${bot.id}`,
          kind: "bot",
          title: bot.name,
          preview: previewText,
          botId: bot.id,
        },
      });
    }

    if (!isBotCompletionUnread(bot, localBotReadState[bot.id])) continue;

    if (isFailedRunStatus(bot.lastRunStatus)) {
      failedCount += 1;
    }

    const sortTimeMs = parseSortTimeMs(
      bot.lastCompletedAt ?? bot.lastMessageAt ?? bot.updatedAt ?? bot.createdAt,
    );
    unreadEntries.push({
      sortTimeMs,
      item: {
        id: `bot:${bot.id}`,
        kind: "bot",
        title: bot.name,
        preview: previewText ?? fallbackPreview,
        botId: bot.id,
      },
    });
  }

  const runningItems = sortTrayEntries(runningEntries);
  const items = sortTrayEntries(unreadEntries);
  const recentItems = sortTrayEntries(recentEntries).slice(0, MAX_RECENT_TRAY_ITEMS);

  const runningCount = runningItems.length;
  const totalUnreadCount = items.length;
  const runningOverflow = Math.max(0, runningCount - MAX_VISIBLE_TRAY_ITEMS);
  const unreadOverflow = Math.max(0, totalUnreadCount - MAX_VISIBLE_TRAY_ITEMS);

  const status: DesktopTrayStatus =
    failedCount > 0
      ? "failed"
      : runningCount > 0
        ? "running"
        : totalUnreadCount > 0
          ? "completed"
          : "idle";

  const badgeCount =
    status === "failed"
      ? failedCount
      : status === "running"
        ? runningCount
        : status === "completed"
          ? totalUnreadCount
          : 0;
  const badgeLabel = formatTrayCountBadge(badgeCount);

  const tooltipParts: string[] = [];
  if (failedCount > 0) {
    tooltipParts.push(t(`${failedCount} failed`, `${failedCount} 个会话失败`));
  }
  if (runningCount > 0) {
    tooltipParts.push(t(`${runningCount} running`, `${runningCount} 个会话处理中`));
  }
  if (totalUnreadCount > 0) {
    tooltipParts.push(t(`${totalUnreadCount} unread`, `${totalUnreadCount} 条未读`));
  }
  const tooltip = tooltipParts.length > 0 ? `Botvis: ${tooltipParts.join(" · ")}` : "Botvis";

  return {
    totalUnreadCount,
    runningCount,
    failedCount,
    status,
    items,
    runningItems,
    recentItems,
    labels: {
      showApp: t("Show Botvis", "显示 Botvis"),
      quitApp: t("Quit Botvis", "退出 Botvis"),
      badgeLabel,
      runningHeader: t(`Running (${runningCount})`, `处理中 (${runningCount})`),
      moreRunning: t(`More running (${runningOverflow})`, `其余 ${runningOverflow} 个处理中`),
      unreadHeader: t(`Unread (${totalUnreadCount})`, `未读消息 (${totalUnreadCount})`),
      noUnread: t("No unread messages", "暂无未读消息"),
      moreUnread: t(`More unread (${unreadOverflow})`, `其余 ${unreadOverflow} 条未读`),
      recentHeader: t(`Recent Replies (${recentItems.length})`, `最近回复 (${recentItems.length})`),
      tooltip,
    },
  };
}

export function resolveTrayThreadProjectRef(
  item: Pick<DesktopTrayUnreadItem, "kind" | "environmentId" | "threadId">,
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId">>,
  projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id">>,
): { readonly environmentId: EnvironmentId; readonly projectId: ProjectId } | null {
  if (item.kind !== "thread" || !item.environmentId || !item.threadId) return null;
  const thread = threads.find(
    (entry) => entry.environmentId === item.environmentId && entry.id === item.threadId,
  );
  if (!thread?.projectId) return null;
  const project = projects.find(
    (entry) => entry.environmentId === thread.environmentId && entry.id === thread.projectId,
  );
  if (!project) return null;
  return {
    environmentId: project.environmentId,
    projectId: project.id,
  };
}

export interface SidebarUnreadCategoryCounts {
  readonly bots: number;
  readonly projects: number;
  readonly tasks: number;
}

export function countTrayUnreadByCategory(
  trayState: Pick<DesktopTrayUnreadState, "items">,
  taskUnreadCount = 0,
): SidebarUnreadCategoryCounts {
  let bots = 0;
  let projects = 0;
  for (const item of trayState.items) {
    if (item.kind === "bot") {
      bots += 1;
    } else if (item.kind === "thread") {
      projects += 1;
    }
  }
  return {
    bots,
    projects,
    tasks: Math.max(0, Math.floor(taskUnreadCount)),
  };
}
