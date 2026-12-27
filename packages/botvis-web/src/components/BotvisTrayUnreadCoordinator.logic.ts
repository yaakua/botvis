import type { Conversation } from "@botvis/contracts";
import {
  buildProjectLookup,
  countBotBadges,
  countProjectBadges,
  isBotvisInternalThread,
  isListedThread,
  isScheduleChildConversationId,
  isScheduledTaskExecutionThread,
  isThreadClaimed,
  resolveProjectThreadBadge,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";
import {
  threadRuntimeIsActive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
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
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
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
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly scheduledTaskThreadKeys?: ReadonlySet<string> | undefined;
  readonly t: BotvisTextTranslator;
  readonly nowMs?: number;
}

interface SortableTrayEntry {
  readonly item: DesktopTrayUnreadItem;
  readonly sortTimeMs: number;
}

const MAX_VISIBLE_TRAY_ITEMS = 5;
const MAX_RECENT_TRAY_ITEMS = 8;

function parseSortTimeMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isFailedRunStatus(status: string | null | undefined): boolean {
  return status === "failed" || status === "error";
}

function formatTrayCountBadge(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? " 99+" : ` ${count}`;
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
    silentConversationIds,
    scheduledTaskThreadKeys,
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
          silentConversationIds,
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
      !isListedThread(thread) ||
      isScheduledTaskExecutionThread(thread, scheduledTaskThreadKeys)
    ) {
      continue;
    }

    const key = `${thread.environmentId}:${thread.id}`;
    const convId = conversationIdForHostThread(thread);
    if (convId) {
      if (isScheduleChildConversationId(convId)) continue;
      const conv = convById.get(convId);
      const bot = conv?.botId ? botsById.get(conv.botId) : undefined;
      if (!bot || bot.enabled === false) continue;
      const needsAttention =
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        thread.pendingSubagentRequest != null;
      if (!needsAttention && silentConversationIds?.has(convId)) {
        continue;
      }

      const title = formatBotSessionTitle(bot.name, thread.title || conv?.title);
      const latestText = formatSidebarPreviewText(thread.source.latestVisibleMessage?.text);
      const liveStep = formatSidebarPreviewText(livePreviewByThreadKey?.[key]);
      const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);

      if (threadRuntimeIsActive(thread.runtime)) {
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
    const badge = resolveProjectThreadBadge(thread, nowMs, threadLastVisitedAtById[key]);
    if (badge === "running") {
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

    if (badge === null) continue;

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

export const TRAY_STRUCTURAL_DEBOUNCE_MS = 250;
export const TRAY_PREVIEW_THROTTLE_MS = 3_000;

/**
 * Stable signature covering tray badge/status/labels and item structure (IDs, titles, targets)
 * while ignoring transient streaming `preview` text churn. Used to deliver status/count changes
 * promptly while throttling preview-only updates from concurrent running sessions.
 */
export function buildTrayStructuralSignature(state: DesktopTrayUnreadState): string {
  const summarize = (items: ReadonlyArray<DesktopTrayUnreadItem> | undefined) =>
    (items ?? []).map((item) => [
      item.id,
      item.kind,
      item.title,
      item.botId ?? "",
      item.conversationId ?? "",
      item.environmentId ?? "",
      item.threadId ?? "",
    ]);
  return JSON.stringify({
    status: state.status ?? "",
    totalUnreadCount: state.totalUnreadCount,
    runningCount: state.runningCount ?? 0,
    failedCount: state.failedCount ?? 0,
    labels: state.labels ?? null,
    items: summarize(state.items),
    runningItems: summarize(state.runningItems),
    recentItems: summarize(state.recentItems),
  });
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

export type SidebarCategoryBadgeCounts = SidebarViewCategoryBadgeCounts;

export interface SidebarUnreadCategoryCounts {
  readonly bots: SidebarCategoryBadgeCounts;
  readonly projects: SidebarCategoryBadgeCounts;
  readonly tasks: SidebarCategoryBadgeCounts;
}

export function buildSidebarCategoryBadgeCounts(
  input: Omit<TrayUnreadBuildInput, "t"> & {
    readonly taskCounts?: SidebarCategoryBadgeCounts | undefined;
  },
): SidebarUnreadCategoryCounts {
  const {
    bots: rawBots,
    conversations,
    localBotReadState,
    threads,
    projects,
    claimedThreadKeys,
    threadLastVisitedAtById,
    livePreviewByThreadKey,
    silentConversationIds,
    scheduledTaskThreadKeys,
    taskCounts,
  } = input;
  const nowMs = input.nowMs ?? Date.now();

  const bots =
    conversations && conversations.length > 0
      ? mergeBotsWithLiveThreads({
          bots: rawBots,
          conversations,
          threads,
          livePreviewByThreadKey,
          silentConversationIds,
        })
      : rawBots;

  return {
    bots: countBotBadges(bots, (bot) => isBotCompletionUnread(bot, localBotReadState[bot.id])),
    projects: countProjectBadges({
      projects,
      threads,
      claimedThreadKeys,
      threadLastVisitedAtById,
      scheduledTaskThreadKeys,
      nowMs,
    }),
    tasks: {
      pendingApproval: Math.max(0, Math.floor(taskCounts?.pendingApproval ?? 0)),
      running: Math.max(0, Math.floor(taskCounts?.running ?? 0)),
      unread: Math.max(0, Math.floor(taskCounts?.unread ?? 0)),
    },
  };
}
