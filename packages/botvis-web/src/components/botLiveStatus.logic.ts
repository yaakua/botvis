import type { Conversation } from "@botvis/contracts";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import type { BotRosterItem } from "../api.ts";
import { extractConversationIdFromHostThreadId } from "../scheduledTasksAdapter.ts";
import {
  type BotSidebarStatusKind,
  formatSidebarPreviewText,
} from "./BotvisSidebarSection.logic.ts";

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function pickLaterIso(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs > aMs ? b : a;
}

function isLaterIso(
  candidate: string | null | undefined,
  reference: string | null | undefined,
): boolean {
  const candidateMs = parseTimestampMs(candidate);
  if (Number.isNaN(candidateMs)) return false;
  const referenceMs = parseTimestampMs(reference);
  if (Number.isNaN(referenceMs)) return true;
  return candidateMs > referenceMs;
}

function isListedBotHostThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true
  );
}

export function isThreadStatusRunning(status: string | null | undefined): boolean {
  return status === "preparing" || status === "starting" || status === "running";
}

export function isThreadStatusWaiting(status: string | null | undefined): boolean {
  return status === "queued" || status === "waiting";
}

function extractTurnItemSummary(
  item: ThreadStructureTurnItem | OrchestrationV2TurnItem,
): string | null {
  const rec = item as Record<string, unknown>;
  const type = typeof rec.type === "string" ? rec.type : "";
  switch (type) {
    case "reasoning": {
      const summary =
        typeof rec.summary === "string" ? formatSidebarPreviewText(rec.summary) : null;
      if (summary) return summary;
      const text = typeof rec.text === "string" ? formatSidebarPreviewText(rec.text) : null;
      return text;
    }
    case "assistant_message": {
      return typeof rec.text === "string" ? formatSidebarPreviewText(rec.text) : null;
    }
    case "command_execution": {
      const command =
        typeof rec.command === "string"
          ? rec.command
          : typeof rec.input === "string"
            ? rec.input
            : typeof rec.title === "string"
              ? rec.title
              : null;
      return formatSidebarPreviewText(command);
    }
    case "file_change": {
      const path =
        typeof rec.path === "string"
          ? rec.path
          : Array.isArray(rec.paths) && typeof rec.paths[0] === "string"
            ? rec.paths[0]
            : typeof rec.title === "string"
              ? rec.title
              : null;
      return formatSidebarPreviewText(path);
    }
    case "file_search":
    case "web_search": {
      const query =
        typeof rec.query === "string"
          ? rec.query
          : typeof rec.pattern === "string"
            ? rec.pattern
            : typeof rec.title === "string"
              ? rec.title
              : null;
      return formatSidebarPreviewText(query);
    }
    case "dynamic_tool":
    case "subagent": {
      const label =
        typeof rec.title === "string"
          ? rec.title
          : typeof rec.toolName === "string"
            ? rec.toolName
            : typeof rec.name === "string"
              ? rec.name
              : null;
      return formatSidebarPreviewText(label);
    }
    default: {
      const fallback =
        typeof rec.title === "string" ? rec.title : typeof rec.text === "string" ? rec.text : null;
      return formatSidebarPreviewText(fallback);
    }
  }
}

export function extractLiveTurnProgressPreview(input: {
  readonly turnItems?: ReadonlyArray<ThreadStructureTurnItem | OrchestrationV2TurnItem> | undefined;
  readonly messages?:
    | ReadonlyArray<{
        readonly role: string;
        readonly runId?: string | null | undefined;
        readonly text: string;
      }>
    | undefined;
  readonly activeRunId?: string | null | undefined;
}): string | null {
  const { turnItems, messages, activeRunId } = input;

  if (messages && messages.length > 0 && activeRunId) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (!msg || msg.role !== "assistant") continue;
      if (msg.runId !== activeRunId) continue;
      const formatted = formatSidebarPreviewText(msg.text);
      if (formatted) return formatted;
    }
  }

  if (turnItems && turnItems.length > 0) {
    for (let i = turnItems.length - 1; i >= 0; i -= 1) {
      const item = turnItems[i];
      if (!item) continue;
      if (activeRunId && item.runId && item.runId !== activeRunId) continue;
      if (item.type === "user_message" || item.type === "checkpoint") continue;
      const summary = extractTurnItemSummary(item);
      if (summary) return summary;
    }
  }

  return null;
}

export interface MergeBotsWithLiveThreadsInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId" | "title">>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
}

const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

interface LiveBotThreadAggregate {
  runningCount: number;
  waitingCount: number;
  attentionCount: number;
  bestRunningPreview: string | null;
  bestRunningSortMs: number;
  bestRunningFallbackTitle: string | null;
  bestRunningFallbackSortMs: number;
  bestLatestPreview: string | null;
  bestLatestMessageAt: string | null;
  bestLatestMessageMs: number;
  bestCompletedAt: string | null;
  bestCompletedStatus: "completed" | "failed" | null;
}

export function mergeBotsWithLiveThreads(
  input: MergeBotsWithLiveThreadsInput,
): ReadonlyArray<BotRosterItem> {
  const { bots, conversations, threads, livePreviewByThreadKey } = input;
  if (bots.length === 0 || threads.length === 0) {
    return bots;
  }

  const botIdByConvId = new Map<string, string>();
  for (const conv of conversations) {
    if (conv.botId) {
      botIdByConvId.set(conv.id, conv.botId);
    }
  }
  if (botIdByConvId.size === 0) {
    return bots;
  }

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name.trim()] as const));
  const aggregates = new Map<string, LiveBotThreadAggregate>();

  const getOrCreate = (botId: string): LiveBotThreadAggregate => {
    let agg = aggregates.get(botId);
    if (!agg) {
      agg = {
        runningCount: 0,
        waitingCount: 0,
        attentionCount: 0,
        bestRunningPreview: null,
        bestRunningSortMs: -Infinity,
        bestRunningFallbackTitle: null,
        bestRunningFallbackSortMs: -Infinity,
        bestLatestPreview: null,
        bestLatestMessageAt: null,
        bestLatestMessageMs: -Infinity,
        bestCompletedAt: null,
        bestCompletedStatus: null,
      };
      aggregates.set(botId, agg);
    }
    return agg;
  };

  for (const thread of threads) {
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractConversationIdFromHostThreadId(thread.id);
    if (!convId) continue;
    const botId = botIdByConvId.get(convId);
    if (!botId) continue;

    const agg = getOrCreate(botId);
    const runtimeStatus = thread.runtime?.status ?? null;
    const attention =
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null;
    const running = !attention && isThreadStatusRunning(runtimeStatus);
    const waiting = !attention && !running && isThreadStatusWaiting(runtimeStatus);

    if (running) {
      agg.runningCount += 1;
    } else if (waiting) {
      agg.waitingCount += 1;
    }
    if (attention) {
      agg.attentionCount += 1;
    }

    const threadKey = `${thread.environmentId}:${thread.id}`;
    const updatedMs = parseTimestampMs(thread.updatedAt);
    const sortMs = Number.isNaN(updatedMs) ? 0 : updatedMs;

    const latestVisibleText = formatSidebarPreviewText(thread.source.latestVisibleMessage?.text);
    const latestVisibleRole = thread.source.latestVisibleMessage?.role ?? null;

    if (running) {
      const liveTurnPreview = formatSidebarPreviewText(livePreviewByThreadKey?.[threadKey]);
      const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);
      const activityStartedMs = parseTimestampMs(thread.runtime?.activityStartedAt);
      const latestVisibleIsFreshAssistant =
        latestVisibleRole === "assistant" &&
        latestVisibleText !== null &&
        (Number.isNaN(activityStartedMs) ||
          Number.isNaN(updatedMs) ||
          updatedMs >= activityStartedMs);
      const candidatePreview =
        liveTurnPreview ??
        startingLabel ??
        (latestVisibleIsFreshAssistant ? latestVisibleText : null);

      if (candidatePreview && sortMs >= agg.bestRunningSortMs) {
        agg.bestRunningPreview = candidatePreview;
        agg.bestRunningSortMs = sortMs;
      }

      const botName = botNameById.get(botId) ?? "";
      const threadTitle = formatSidebarPreviewText(thread.title);
      const fallbackTitle =
        threadTitle &&
        threadTitle !== botName &&
        threadTitle !== "New Conversation" &&
        !RAW_INTERNAL_THREAD_TITLE_RE.test(threadTitle)
          ? threadTitle
          : null;
      if (fallbackTitle && sortMs >= agg.bestRunningFallbackSortMs) {
        agg.bestRunningFallbackTitle = fallbackTitle;
        agg.bestRunningFallbackSortMs = sortMs;
      }
    }

    if (latestVisibleText && sortMs >= agg.bestLatestMessageMs) {
      agg.bestLatestPreview = latestVisibleText;
      agg.bestLatestMessageAt = thread.updatedAt;
      agg.bestLatestMessageMs = sortMs;
    }

    if (
      thread.latestRun?.completedAt &&
      (thread.latestRun.status === "completed" || thread.latestRun.status === "failed")
    ) {
      if (isLaterIso(thread.latestRun.completedAt, agg.bestCompletedAt)) {
        agg.bestCompletedAt = thread.latestRun.completedAt;
        agg.bestCompletedStatus = thread.latestRun.status;
      }
    }
  }

  if (aggregates.size === 0) {
    return bots;
  }

  return bots.map((bot) => {
    const live = aggregates.get(bot.id);
    if (!live) return bot;

    const nextRunning = Math.max(bot.running ?? 0, live.runningCount);
    const nextWaiting = Math.max(bot.waiting ?? 0, live.waitingCount);
    const nextApprovals = Math.max(bot.approvals ?? 0, live.attentionCount);
    const liveHasNewerMessage = isLaterIso(live.bestLatestMessageAt, bot.lastMessageAt);
    const nextPreview =
      nextRunning > 0
        ? (live.bestRunningPreview ??
          bot.lastMessagePreview ??
          live.bestLatestPreview ??
          live.bestRunningFallbackTitle ??
          null)
        : liveHasNewerMessage && live.bestLatestPreview
          ? live.bestLatestPreview
          : (bot.lastMessagePreview ?? live.bestLatestPreview ?? null);
    const nextLastMessageAt = pickLaterIso(bot.lastMessageAt, live.bestLatestMessageAt);
    const liveHasNewerCompletion = isLaterIso(live.bestCompletedAt, bot.lastCompletedAt);
    const nextLastCompletedAt = liveHasNewerCompletion
      ? (live.bestCompletedAt ?? null)
      : (bot.lastCompletedAt ?? null);
    const nextLastRunStatus = liveHasNewerCompletion
      ? (live.bestCompletedStatus ?? bot.lastRunStatus)
      : bot.lastRunStatus;
    const nextHasUnreadCompletion =
      nextRunning > 0 || nextWaiting > 0
        ? false
        : liveHasNewerCompletion
          ? isLaterIso(nextLastCompletedAt, bot.lastReadAt)
          : bot.hasUnreadCompletion;

    if (
      nextRunning === bot.running &&
      nextWaiting === (bot.waiting ?? 0) &&
      nextApprovals === bot.approvals &&
      nextPreview === (bot.lastMessagePreview ?? null) &&
      nextLastMessageAt === (bot.lastMessageAt ?? null) &&
      nextLastCompletedAt === (bot.lastCompletedAt ?? null) &&
      nextLastRunStatus === bot.lastRunStatus &&
      nextHasUnreadCompletion === bot.hasUnreadCompletion
    ) {
      return bot;
    }

    return {
      ...bot,
      running: nextRunning,
      waiting: nextWaiting,
      approvals: nextApprovals,
      lastRunStatus: nextLastRunStatus,
      lastMessagePreview: nextPreview,
      lastMessageAt: nextLastMessageAt,
      lastCompletedAt: nextLastCompletedAt,
      ...(nextHasUnreadCompletion !== undefined
        ? { hasUnreadCompletion: nextHasUnreadCompletion }
        : {}),
    };
  });
}

const CONVERSATION_STATUS_PRIORITY: Readonly<Record<BotSidebarStatusKind, number>> = {
  idle: 0,
  unread: 1,
  waiting: 2,
  running: 3,
  attention: 4,
};

function hasUnreadConversationThreadCompletion(
  thread: EnvironmentThreadShell,
  localLastVisitedAt: string | undefined,
): boolean {
  if (!thread.latestRun?.completedAt) return false;
  if (thread.latestRun.status === "interrupted" || thread.latestRun.status === "cancelled") {
    return false;
  }
  const completedMs = parseTimestampMs(thread.latestRun.completedAt);
  if (Number.isNaN(completedMs)) return false;

  const effectiveLastVisitedAt =
    typeof thread.lastVisitedAt === "string" && thread.lastVisitedAt.length > 0
      ? thread.lastVisitedAt
      : localLastVisitedAt;
  if (!effectiveLastVisitedAt) return false;

  const visitedMs = parseTimestampMs(effectiveLastVisitedAt);
  if (Number.isNaN(visitedMs)) return true;
  return completedMs > visitedMs;
}

export interface ResolveConversationTabStatusMapInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly activeConversationId?: string | null | undefined;
}

/**
 * Resolves live status dots for Bot conversation tabs from host thread shells,
 * using the same status taxonomy as Bot sidebar items (`attention`, `running`,
 * `waiting`, `unread`, `idle`).
 */
export function resolveConversationTabStatusMap(
  input: ResolveConversationTabStatusMapInput,
): ReadonlyMap<string, BotSidebarStatusKind> {
  const { threads, threadLastVisitedAtById, activeConversationId } = input;
  const statusByConversationId = new Map<string, BotSidebarStatusKind>();
  if (threads.length === 0) {
    return statusByConversationId;
  }

  for (const thread of threads) {
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractConversationIdFromHostThreadId(thread.id);
    if (!convId) continue;

    const runtimeStatus = thread.runtime?.status ?? null;
    let status: BotSidebarStatusKind = "idle";
    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null
    ) {
      status = "attention";
    } else if (isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait !== true) {
      status = "running";
    } else if (
      isThreadStatusWaiting(runtimeStatus) ||
      (runtimeStatus === "running" && thread.blockedOnThreadWait === true)
    ) {
      status = "waiting";
    } else if (convId !== activeConversationId) {
      const localVisitedAt = threadLastVisitedAtById?.[`${thread.environmentId}:${thread.id}`];
      if (hasUnreadConversationThreadCompletion(thread, localVisitedAt)) {
        status = "unread";
      }
    }

    if (status === "idle") continue;
    const previous = statusByConversationId.get(convId);
    if (
      !previous ||
      CONVERSATION_STATUS_PRIORITY[status] > CONVERSATION_STATUS_PRIORITY[previous]
    ) {
      statusByConversationId.set(convId, status);
    }
  }

  return statusByConversationId;
}
