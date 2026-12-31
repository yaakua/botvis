import { formatBotPreviewText } from "@t3tools/client-runtime/bot-form-card";
import { sanitizeBotChatIntro } from "@t3tools/client-runtime/bot-welcome";
import {
  isScheduleChildConversationId,
  isThreadPendingApprovalOrInput,
} from "@t3tools/client-runtime/state/workspace-badges";
import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { BotMobileCharacterState } from "./BotvisMobileBotAvatar";
import {
  extractBotConversationIdFromThread,
  extractBotConversationIdFromThreadId,
} from "./projectIdentity";
import { normalizeBotSidebarAppearance } from "./sidebarAppearance.logic";
import type {
  BotRosterItem,
  BotSidebarGroup,
  BotSidebarLayout,
  BotSidebarPreferences,
  Conversation,
  ScheduleOccurrence,
} from "./types";

export type BotLocalReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | { readonly mode: "unread"; readonly targetCompletedAt: string };

export type BotRowStatusKind = "running" | "waiting" | "attention" | "unread" | "idle";

export interface BotRowStatusCounts {
  readonly running?: number | undefined;
  readonly waiting?: number | undefined;
  readonly approvals?: number | undefined;
  readonly needsAction?: number | undefined;
  readonly unread?: number | undefined;
}

export interface BotRowStatus {
  readonly kind: BotRowStatusKind;
  readonly count: number;
  readonly characterState: BotMobileCharacterState;
}

export type BotTextTranslator = (en: string, zh: string) => string;

const GENERIC_CONVERSATION_TITLES = new Set([
  "new conversation",
  "untitled",
  "untitled conversation",
  "新对话",
  "新建对话",
  "未命名对话",
]);

const timestampMsCache = new Map<string, number>();
const TIMESTAMP_MS_CACHE_MAX = 4096;

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const cached = timestampMsCache.get(iso);
  if (cached !== undefined) return cached;
  const parsed = Date.parse(iso);
  const value = Number.isFinite(parsed) ? parsed : Number.NaN;
  if (timestampMsCache.size >= TIMESTAMP_MS_CACHE_MAX) timestampMsCache.clear();
  timestampMsCache.set(iso, value);
  return value;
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

export function isThreadStatusRunning(status: string | null | undefined): boolean {
  return status === "preparing" || status === "starting" || status === "running";
}

export function isThreadStatusWaiting(status: string | null | undefined): boolean {
  return status === "queued" || status === "waiting";
}

function isListedBotHostThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true
  );
}

export { formatBotPreviewText };

const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

function formatMeaningfulConversationTitle(
  rawTitle: string | null | undefined,
  botName: string,
): string | null {
  const formatted = formatBotPreviewText(rawTitle);
  if (!formatted) return null;
  if (RAW_INTERNAL_THREAD_TITLE_RE.test(formatted)) return null;
  const normalized = formatted.toLowerCase();
  if (GENERIC_CONVERSATION_TITLES.has(normalized)) return null;
  if (botName.trim().length > 0 && formatted === botName.trim()) return null;
  return formatted;
}

function extractTurnItemSummary(
  item: ThreadStructureTurnItem | OrchestrationV2TurnItem,
): string | null {
  const rec = item as Record<string, unknown>;
  const type = typeof rec.type === "string" ? rec.type : "";
  switch (type) {
    case "reasoning": {
      const summary = typeof rec.summary === "string" ? formatBotPreviewText(rec.summary) : null;
      if (summary) return summary;
      const text = typeof rec.text === "string" ? formatBotPreviewText(rec.text) : null;
      return text;
    }
    case "assistant_message": {
      return typeof rec.text === "string" ? formatBotPreviewText(rec.text) : null;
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
      return formatBotPreviewText(command);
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
      return formatBotPreviewText(path);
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
      return formatBotPreviewText(query);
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
      return formatBotPreviewText(label);
    }
    default: {
      const fallback =
        typeof rec.title === "string" ? rec.title : typeof rec.text === "string" ? rec.text : null;
      return formatBotPreviewText(fallback);
    }
  }
}

/**
 * Mirrors PC's `extractLiveTurnProgressPreview` in `packages/botvis-web/src/components/botLiveStatus.logic.ts`.
 */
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
      const formatted = formatBotPreviewText(msg.text);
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

export interface CachedThreadMessagePreview {
  readonly text: string;
  readonly updatedAt?: string | null | undefined;
}

function toIsoString(value: unknown): string | null {
  if (typeof value === "string") {
    return value.length > 0 ? value : null;
  }
  if (value && typeof value === "object") {
    const rec = value as { epochMillis?: unknown; toJSON?: unknown };
    if (typeof rec.epochMillis === "number" && Number.isFinite(rec.epochMillis)) {
      return new Date(rec.epochMillis).toISOString();
    }
    if (typeof rec.toJSON === "function") {
      const json = (rec.toJSON as () => unknown)();
      if (typeof json === "string" && json.length > 0) {
        return json;
      }
    }
  }
  return null;
}

export function extractLatestThreadMessagePreviewEntry(
  messages?:
    | ReadonlyArray<{
        readonly role: string;
        readonly text: string;
        readonly updatedAt?: unknown;
        readonly createdAt?: unknown;
      }>
    | undefined,
): CachedThreadMessagePreview | null {
  if (!messages || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "system") continue;
    const formatted = formatBotPreviewText(msg.text);
    if (formatted) {
      return {
        text: formatted,
        updatedAt: toIsoString(msg.updatedAt) ?? toIsoString(msg.createdAt),
      };
    }
  }
  return null;
}

export function extractLatestThreadMessagePreview(
  messages?:
    | ReadonlyArray<{
        readonly role: string;
        readonly text: string;
      }>
    | undefined,
): string | null {
  return extractLatestThreadMessagePreviewEntry(messages)?.text ?? null;
}

export function collectSilentScheduleConversationIds(input: {
  readonly conversations?: ReadonlyArray<Pick<Conversation, "id" | "silent">> | undefined;
  readonly silentConversationIds?: Iterable<string> | undefined;
  readonly occurrences?:
    | ReadonlyArray<Pick<ScheduleOccurrence, "id" | "rootTaskId" | "status" | "silent">>
    | undefined;
}): ReadonlySet<string> {
  const ids = new Set<string>();
  if (input.silentConversationIds) {
    for (const id of input.silentConversationIds) {
      const trimmed = id.trim();
      if (trimmed) ids.add(trimmed);
    }
  }
  for (const conv of input.conversations ?? []) {
    if (conv.silent === true) {
      ids.add(conv.id);
    }
  }
  for (const occ of input.occurrences ?? []) {
    const rootTaskId = occ.rootTaskId?.trim() || "";
    const occId = occ.id?.trim() || "";
    const isSilent = occ.silent === true && occ.status !== "failed";
    if (isSilent) {
      if (rootTaskId) ids.add(`conv_sched_${rootTaskId}`);
      if (occId) ids.add(`conv_sched_occ_${occId}`);
    } else {
      // Fresh occurrence updates (un-silenced report or failure) override stale conversation flags.
      if (rootTaskId) ids.delete(`conv_sched_${rootTaskId}`);
      if (occId) ids.delete(`conv_sched_occ_${occId}`);
    }
  }
  return ids;
}

export interface MergeBotsWithLiveThreadsInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId" | "title" | "silent">>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
  readonly cachedMessagePreviewByThreadKey?:
    | Readonly<Record<string, CachedThreadMessagePreview | string | null>>
    | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
}

interface LiveBotThreadAggregate {
  runningCount: number;
  waitingCount: number;
  attentionCount: number;
  bestRunningPreview: string | null;
  bestRunningSortMs: number;
  bestRunningLatestMessage: string | null;
  bestRunningMessageAt: string | null;
  bestRunningMessageMs: number;
  bestRunningFallbackTitle: string | null;
  bestRunningFallbackSortMs: number;
  bestRunningActivityAt: string | null;
  bestLatestPreview: string | null;
  bestLatestMessageAt: string | null;
  bestLatestMessageMs: number;
  bestFallbackPreview: string | null;
  bestFallbackSortMs: number;
  bestLatestUpdatedAt: string | null;
  bestCompletedAt: string | null;
  bestCompletedStatus: "completed" | "failed" | null;
}

export function mergeBotsWithLiveThreads(
  input: MergeBotsWithLiveThreadsInput,
): ReadonlyArray<BotRosterItem> {
  const {
    bots,
    conversations,
    threads,
    environmentId,
    livePreviewByThreadKey,
    cachedMessagePreviewByThreadKey,
    silentConversationIds,
  } = input;
  if (bots.length === 0 || threads.length === 0) {
    return bots;
  }

  const botIdByConvId = new Map<string, string>();
  const convTitleByConvId = new Map<string, string>();
  const effectiveSilentIds = new Set<string>(silentConversationIds ?? []);
  for (const conv of conversations) {
    if (conv.botId) {
      botIdByConvId.set(conv.id, conv.botId);
    }
    if (conv.title) {
      convTitleByConvId.set(conv.id, conv.title);
    }
    if (conv.silent === true) {
      effectiveSilentIds.add(conv.id);
    }
  }
  if (botIdByConvId.size === 0) {
    return bots;
  }

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name.trim()] as const));
  const aggregates = new Map<string, LiveBotThreadAggregate>();
  let hasUnmatchedRunningBotThread = false;

  const getOrCreate = (botId: string): LiveBotThreadAggregate => {
    let agg = aggregates.get(botId);
    if (!agg) {
      agg = {
        runningCount: 0,
        waitingCount: 0,
        attentionCount: 0,
        bestRunningPreview: null,
        bestRunningSortMs: -Infinity,
        bestRunningLatestMessage: null,
        bestRunningMessageAt: null,
        bestRunningMessageMs: -Infinity,
        bestRunningFallbackTitle: null,
        bestRunningFallbackSortMs: -Infinity,
        bestRunningActivityAt: null,
        bestLatestPreview: null,
        bestLatestMessageAt: null,
        bestLatestMessageMs: -Infinity,
        bestFallbackPreview: null,
        bestFallbackSortMs: -Infinity,
        bestLatestUpdatedAt: null,
        bestCompletedAt: null,
        bestCompletedStatus: null,
      };
      aggregates.set(botId, agg);
    }
    return agg;
  };

  for (const thread of threads) {
    if (environmentId && thread.environmentId !== environmentId) continue;
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractBotConversationIdFromThread(thread);
    if (!convId) continue;

    const runtimeStatus = thread.runtime?.status ?? null;
    const attention = isThreadPendingApprovalOrInput(thread);
    const failed = runtimeStatus === "failed" || thread.latestRun?.status === "failed";
    const botId = botIdByConvId.get(convId);
    if (!botId) {
      if (
        !isScheduleChildConversationId(convId) &&
        !effectiveSilentIds.has(convId) &&
        !attention &&
        isThreadStatusRunning(runtimeStatus) &&
        thread.blockedOnThreadWait !== true
      ) {
        hasUnmatchedRunningBotThread = true;
      }
      continue;
    }

    if (isScheduleChildConversationId(convId)) {
      if (attention) {
        getOrCreate(botId).attentionCount += 1;
      }
      continue;
    }
    if (!attention && !failed && effectiveSilentIds.has(convId)) {
      continue;
    }

    const agg = getOrCreate(botId);
    const running =
      !attention && isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait !== true;
    const waiting =
      !attention &&
      !running &&
      (isThreadStatusWaiting(runtimeStatus) ||
        (isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait === true));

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
    agg.bestLatestUpdatedAt = pickLaterIso(agg.bestLatestUpdatedAt, thread.updatedAt);

    const latestVisibleText = formatBotPreviewText(thread.source.latestVisibleMessage?.text);
    const latestVisibleRole = thread.source.latestVisibleMessage?.role ?? null;
    const latestVisibleUpdatedAt =
      toIsoString(thread.source.latestVisibleMessage?.updatedAt) ?? thread.updatedAt;
    const rawCachedEntry = cachedMessagePreviewByThreadKey?.[threadKey] ?? null;
    const cachedMessageText = formatBotPreviewText(
      typeof rawCachedEntry === "string" ? rawCachedEntry : rawCachedEntry?.text,
    );
    const cachedMessageUpdatedAt =
      rawCachedEntry && typeof rawCachedEntry === "object"
        ? (rawCachedEntry.updatedAt ?? null)
        : null;

    if (running) {
      agg.bestRunningActivityAt = pickLaterIso(
        agg.bestRunningActivityAt,
        pickLaterIso(
          thread.runtime?.updatedAt ?? thread.runtime?.activityStartedAt,
          thread.updatedAt,
        ),
      );
      const liveTurnPreview = formatBotPreviewText(livePreviewByThreadKey?.[threadKey]);
      const startingLabel = formatBotPreviewText(thread.latestRun?.providerStartingLabel);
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

      const runningMsgText = latestVisibleText ?? cachedMessageText;
      const runningMsgAt = latestVisibleText
        ? latestVisibleUpdatedAt
        : (cachedMessageUpdatedAt ?? thread.updatedAt);
      const runningMsgMs = parseTimestampMs(runningMsgAt);
      const runningMsgSortMs = Number.isNaN(runningMsgMs) ? sortMs : runningMsgMs;
      if (runningMsgText && runningMsgSortMs >= agg.bestRunningMessageMs) {
        agg.bestRunningLatestMessage = runningMsgText;
        agg.bestRunningMessageAt = runningMsgAt;
        agg.bestRunningMessageMs = runningMsgSortMs;
      }

      const botName = botNameById.get(botId) ?? "";
      const fallbackTitle =
        formatMeaningfulConversationTitle(thread.title, botName) ??
        formatMeaningfulConversationTitle(convTitleByConvId.get(convId), botName);
      if (fallbackTitle && sortMs >= agg.bestRunningFallbackSortMs) {
        agg.bestRunningFallbackTitle = fallbackTitle;
        agg.bestRunningFallbackSortMs = sortMs;
      }
    }

    if (latestVisibleText && sortMs >= agg.bestLatestMessageMs) {
      agg.bestLatestPreview = latestVisibleText;
      agg.bestLatestMessageAt = latestVisibleUpdatedAt;
      agg.bestLatestMessageMs = sortMs;
    } else if (cachedMessageText) {
      if (cachedMessageUpdatedAt) {
        const cachedMs = parseTimestampMs(cachedMessageUpdatedAt);
        const cachedSortMs = Number.isNaN(cachedMs) ? -Infinity : cachedMs;
        if (cachedSortMs >= agg.bestLatestMessageMs) {
          agg.bestLatestPreview = cachedMessageText;
          agg.bestLatestMessageAt = cachedMessageUpdatedAt;
          agg.bestLatestMessageMs = cachedSortMs;
        }
      }
      if (sortMs >= agg.bestFallbackSortMs) {
        agg.bestFallbackPreview = cachedMessageText;
        agg.bestFallbackSortMs = sortMs;
      }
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

    // Live host thread shells are authoritative for active running sessions so a
    // stale REST roster snapshot never pins a Bot in "Running" once its threads settle,
    // unless a newly-created running Bot thread has not yet landed in `conversations`.
    const nextRunning =
      live.runningCount > 0
        ? live.runningCount
        : hasUnmatchedRunningBotThread && (bot.running ?? 0) > 0
          ? bot.running
          : 0;
    const nextWaiting = Math.max(bot.waiting ?? 0, live.waitingCount);
    const nextApprovals = Math.max(bot.approvals ?? 0, live.attentionCount);
    const liveHasNewerMessage = isLaterIso(live.bestLatestMessageAt, bot.lastMessageAt);
    const serverRunningPreviewIsFresh =
      (bot.running ?? 0) > 0 && !isLaterIso(live.bestRunningMessageAt, bot.lastMessageAt);
    const nextPreview =
      nextRunning > 0
        ? (live.bestRunningPreview ??
          (serverRunningPreviewIsFresh ? bot.lastMessagePreview : null) ??
          live.bestRunningLatestMessage ??
          live.bestRunningFallbackTitle ??
          ((bot.running ?? 0) > 0 ? bot.lastMessagePreview : null) ??
          live.bestLatestPreview ??
          live.bestFallbackPreview ??
          null)
        : liveHasNewerMessage && live.bestLatestPreview
          ? live.bestLatestPreview
          : (bot.lastMessagePreview ?? live.bestLatestPreview ?? live.bestFallbackPreview ?? null);
    const nextLastMessageAt = pickLaterIso(
      bot.lastMessageAt,
      nextRunning > 0
        ? pickLaterIso(
            live.bestRunningActivityAt,
            live.bestRunningMessageAt ?? live.bestLatestMessageAt ?? live.bestLatestUpdatedAt,
          )
        : (live.bestLatestMessageAt ?? live.bestLatestUpdatedAt),
    );
    const liveHasNewerCompletion = isLaterIso(live.bestCompletedAt, bot.lastCompletedAt);
    const nextLastCompletedAt = liveHasNewerCompletion
      ? (live.bestCompletedAt ?? null)
      : (bot.lastCompletedAt ?? null);
    const nextLastRunStatus = liveHasNewerCompletion
      ? (live.bestCompletedStatus ?? bot.lastRunStatus)
      : bot.lastRunStatus;
    const serverRunningCleared = (bot.running ?? 0) > 0 && nextRunning === 0;
    const nextHasUnreadCompletion =
      nextRunning > 0 || nextWaiting > 0 || (bot.pendingConfirmations ?? 0) > 0
        ? false
        : liveHasNewerCompletion || serverRunningCleared
          ? nextLastCompletedAt !== null && isLaterIso(nextLastCompletedAt, bot.lastReadAt)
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

export interface BotLiveConversationContext {
  readonly activeConversationTitleByBotId: ReadonlyMap<string, string>;
  readonly latestActivityIsoByBotId: ReadonlyMap<string, string>;
  readonly runningBotThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly hasUnmappedActiveBotThread: boolean;
  readonly currentThreadBotId: string | null;
}

/**
 * Resolves live per-Bot conversation context from host thread shells for the mobile
 * Bot sidebar: active conversation title, live activity timestamp, running threads to
 * subscribe to for streaming progress, unmapped-thread detection, and current-chat Bot.
 */
export function resolveBotLiveConversationContext(input: {
  readonly bots: ReadonlyArray<Pick<BotRosterItem, "id" | "name">>;
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId" | "title" | "silent">>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly currentThreadId?: string | null | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
}): BotLiveConversationContext {
  const { bots, conversations, threads, environmentId, currentThreadId, silentConversationIds } =
    input;

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name.trim()] as const));
  const botIdByConvId = new Map<string, string>();
  const convTitleByConvId = new Map<string, string>();
  const effectiveSilentIds = new Set<string>(silentConversationIds ?? []);
  for (const conv of conversations) {
    if (conv.botId) {
      botIdByConvId.set(conv.id, conv.botId);
    }
    if (conv.title) {
      convTitleByConvId.set(conv.id, conv.title);
    }
    if (conv.silent === true) {
      effectiveSilentIds.add(conv.id);
    }
  }

  let currentThreadBotId: string | null = null;
  if (currentThreadId) {
    const directConvId = extractBotConversationIdFromThreadId(currentThreadId);
    if (directConvId) {
      currentThreadBotId = botIdByConvId.get(directConvId) ?? null;
    }
  }

  const bestTitleByBotId = new Map<
    string,
    { readonly title: string; readonly priority: number; readonly sortMs: number }
  >();
  const latestActivityIsoByBotId = new Map<string, string>();
  const runningBotThreads: EnvironmentThreadShell[] = [];
  let hasUnmappedActiveBotThread = false;

  for (const thread of threads) {
    if (environmentId && thread.environmentId !== environmentId) continue;
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractBotConversationIdFromThread(thread);
    if (!convId) continue;

    const runtimeStatus = thread.runtime?.status ?? null;
    const attention = isThreadPendingApprovalOrInput(thread);
    const failed = runtimeStatus === "failed" || thread.latestRun?.status === "failed";
    const running =
      !attention && isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait !== true;
    const waiting =
      !attention &&
      !running &&
      (isThreadStatusWaiting(runtimeStatus) ||
        (isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait === true));

    const botId = botIdByConvId.get(convId);
    if (!botId) {
      if (
        !isScheduleChildConversationId(convId) &&
        !effectiveSilentIds.has(convId) &&
        (attention || running || waiting)
      ) {
        hasUnmappedActiveBotThread = true;
      }
      continue;
    }

    if (currentThreadId && String(thread.id) === currentThreadId) {
      currentThreadBotId = botId;
    }

    if (isScheduleChildConversationId(convId)) continue;
    if (!attention && !failed && effectiveSilentIds.has(convId)) continue;

    if (running) {
      runningBotThreads.push(thread);
    }

    const msgUpdatedAt = toIsoString(thread.source.latestVisibleMessage?.updatedAt);
    const threadActivityIso =
      pickLaterIso(
        pickLaterIso(thread.runtime?.updatedAt ?? thread.runtime?.activityStartedAt, msgUpdatedAt),
        pickLaterIso(thread.latestRun?.completedAt, thread.updatedAt),
      ) ?? thread.updatedAt;
    const prevActivity = latestActivityIsoByBotId.get(botId);
    const nextActivity = pickLaterIso(prevActivity, threadActivityIso);
    if (nextActivity) {
      latestActivityIsoByBotId.set(botId, nextActivity);
    }

    const botName = botNameById.get(botId) ?? "";
    const meaningfulTitle =
      formatMeaningfulConversationTitle(thread.title, botName) ??
      formatMeaningfulConversationTitle(convTitleByConvId.get(convId), botName);
    if (meaningfulTitle) {
      const priority = attention ? 3 : running ? 2 : waiting ? 1 : 0;
      const sortMs = parseTimestampMs(threadActivityIso);
      const safeSortMs = Number.isNaN(sortMs) ? 0 : sortMs;
      const prev = bestTitleByBotId.get(botId);
      if (
        !prev ||
        priority > prev.priority ||
        (priority === prev.priority && safeSortMs >= prev.sortMs)
      ) {
        bestTitleByBotId.set(botId, {
          title: meaningfulTitle,
          priority,
          sortMs: safeSortMs,
        });
      }
    }
  }

  runningBotThreads.sort((a, b) => {
    const aIsCurrent =
      currentThreadId !== null && currentThreadId !== undefined && String(a.id) === currentThreadId;
    const bIsCurrent =
      currentThreadId !== null && currentThreadId !== undefined && String(b.id) === currentThreadId;
    if (aIsCurrent !== bIsCurrent) return aIsCurrent ? -1 : 1;
    const aMs = parseTimestampMs(a.runtime?.updatedAt ?? a.updatedAt);
    const bMs = parseTimestampMs(b.runtime?.updatedAt ?? b.updatedAt);
    const safeA = Number.isNaN(aMs) ? 0 : aMs;
    const safeB = Number.isNaN(bMs) ? 0 : bMs;
    if (safeA !== safeB) return safeB - safeA;
    return String(a.id).localeCompare(String(b.id));
  });

  const activeConversationTitleByBotId = new Map<string, string>();
  for (const [botId, entry] of bestTitleByBotId) {
    activeConversationTitleByBotId.set(botId, entry.title);
  }

  return {
    activeConversationTitleByBotId,
    latestActivityIsoByBotId,
    runningBotThreads,
    hasUnmappedActiveBotThread,
    currentThreadBotId,
  };
}

export function resolveBotStatusFullLabel(
  status: BotRowStatus,
  counts: { readonly running: number; readonly waiting: number },
  t: BotTextTranslator,
): string | null {
  if (status.kind === "running") {
    if (counts.waiting > 0) {
      return t(
        `${counts.running} running · ${counts.waiting} waiting`,
        `${counts.running} 处理中 · ${counts.waiting} 等待中`,
      );
    }
    return counts.running > 1
      ? t(`${counts.running} sessions running`, `${counts.running} 个会话处理中`)
      : t("Session running", "会话处理中");
  }
  if (status.kind === "waiting") {
    return counts.waiting > 1
      ? t(`${counts.waiting} sessions waiting`, `${counts.waiting} 个会话等待中`)
      : t("Session waiting", "会话等待中");
  }
  return null;
}

/**
 * Resolves the single-line preview subtitle for a Bot row, matching PC's `BotvisSidebarSection`:
 * - While running, shows live progress / latest message preview or `"Session running"` (never `bot.description`).
 * - While waiting without a preview, shows `"Session waiting"` rather than `bot.description`.
 * - Otherwise prefers `lastMessagePreview`, then meaningful latest conversation title, then localized description / intro.
 */
export function resolveBotRowPreview(input: {
  readonly bot: Pick<
    BotRosterItem,
    "name" | "lastMessagePreview" | "description" | "chatIntro" | "customRoleLabel"
  >;
  readonly rowStatus: BotRowStatus;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly latestConversationTitle?: string | null | undefined;
  readonly localizeDescription?: ((raw: string | undefined) => string) | undefined;
  readonly t: BotTextTranslator;
}): string {
  const {
    bot,
    rowStatus,
    runningCount,
    waitingCount,
    latestConversationTitle,
    localizeDescription,
    t,
  } = input;

  const formattedMessagePreview = formatBotPreviewText(bot.lastMessagePreview);
  if (formattedMessagePreview) {
    return formattedMessagePreview;
  }

  const activeStatusLabel = resolveBotStatusFullLabel(
    rowStatus,
    { running: runningCount, waiting: waitingCount },
    t,
  );
  if (activeStatusLabel) {
    return activeStatusLabel;
  }

  const meaningfulTitle = formatMeaningfulConversationTitle(latestConversationTitle, bot.name);
  if (meaningfulTitle) {
    return meaningfulTitle;
  }

  const localizedDesc = localizeDescription
    ? localizeDescription(bot.description)
    : (bot.description ?? "");
  const formattedDesc = formatBotPreviewText(localizedDesc);
  if (formattedDesc) {
    return formattedDesc;
  }

  const cleanIntro = sanitizeBotChatIntro(bot.chatIntro);
  const localizedIntro = localizeDescription
    ? localizeDescription(cleanIntro ?? undefined)
    : (cleanIntro ?? "");
  const formattedIntro = formatBotPreviewText(localizedIntro);
  if (formattedIntro) {
    return formattedIntro;
  }

  const formattedRole = formatBotPreviewText(bot.customRoleLabel);
  if (formattedRole) {
    return formattedRole;
  }

  return t("Ready to chat...", "已就绪，点击开始对话...");
}

export function resolveMarkReadTimestamp(lastCompletedAt?: string | null): string {
  const nowIso = new Date().toISOString();
  if (!lastCompletedAt) return nowIso;
  const completedMs = Date.parse(lastCompletedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isNaN(completedMs) && completedMs > nowMs) {
    return lastCompletedAt;
  }
  return nowIso;
}

/**
 * Mirrors PC's `isBotCompletionUnread` in `packages/botvis-web/src/components/BotvisSidebarSection.logic.ts`.
 * Uses `hasUnreadCompletion` / `lastReadAt` vs `lastCompletedAt` (never `bot.unread` inbox task count).
 */
export function isBotCompletionUnread(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "pendingConfirmations"
    | "lastCompletedAt"
    | "lastReadAt"
    | "hasUnreadCompletion"
  >,
  localOverride?: BotLocalReadOverride | null,
): boolean {
  if (
    bot.running > 0 ||
    bot.waiting > 0 ||
    (bot.pendingConfirmations ?? 0) > 0 ||
    !bot.lastCompletedAt
  ) {
    return false;
  }
  const completedMs = Date.parse(bot.lastCompletedAt);
  if (Number.isNaN(completedMs)) {
    return false;
  }
  if (localOverride) {
    if (localOverride.mode === "unread") {
      if (localOverride.targetCompletedAt === bot.lastCompletedAt) {
        return true;
      }
    } else {
      const overrideMs = Date.parse(localOverride.readAt);
      const serverReadMs = bot.lastReadAt ? Date.parse(bot.lastReadAt) : Number.NaN;
      const effectiveMs = Math.max(
        Number.isNaN(overrideMs) ? -Infinity : overrideMs,
        Number.isNaN(serverReadMs) ? -Infinity : serverReadMs,
      );
      if (effectiveMs === -Infinity) return true;
      return completedMs > effectiveMs;
    }
  }
  if (typeof bot.hasUnreadCompletion === "boolean") {
    return bot.hasUnreadCompletion;
  }
  if (!bot.lastReadAt) {
    return true;
  }
  const readMs = Date.parse(bot.lastReadAt);
  return Number.isNaN(readMs) ? true : completedMs > readMs;
}

/**
 * Resolves the highest-priority status for a bot row matching PC's `resolveBotSidebarStatus`
 * and Session Center precedence: `attention` > `running` > `waiting` > `unread` > `idle`.
 */
export function resolveBotRowStatus(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "approvals"
    | "needsAction"
    | "pendingConfirmations"
    | "lastCompletedAt"
    | "lastReadAt"
    | "hasUnreadCompletion"
  >,
  counts?: BotRowStatusCounts | null,
  isUnread?: boolean,
): BotRowStatus {
  const approvals = Math.max(bot.approvals, counts?.approvals ?? 0);
  const needsAction = Math.max(bot.needsAction, counts?.needsAction ?? 0);
  const pendingConfirmations = bot.pendingConfirmations ?? 0;
  const attention = approvals + needsAction + pendingConfirmations;
  if (attention > 0) {
    return {
      kind: "attention",
      count: attention,
      characterState: "attention",
    };
  }

  const running = Math.max(bot.running, counts?.running ?? 0);
  if (running > 0) {
    return {
      kind: "running",
      count: running,
      characterState: "working",
    };
  }

  const waiting = Math.max(bot.waiting, counts?.waiting ?? 0);
  if (waiting > 0) {
    return {
      kind: "waiting",
      count: waiting,
      characterState: "waiting",
    };
  }

  const explicitUnreadCount =
    counts?.unread !== undefined ? Math.max(0, Math.floor(counts.unread)) : null;
  const unread =
    isUnread !== undefined
      ? isUnread
      : explicitUnreadCount !== null
        ? explicitUnreadCount > 0
        : isBotCompletionUnread(bot);
  if (unread) {
    return {
      kind: "unread",
      count: Math.max(1, explicitUnreadCount ?? 1),
      characterState: "idle",
    };
  }

  return {
    kind: "idle",
    count: 0,
    characterState: "idle",
  };
}

export const DEFAULT_BOT_ID = "bot-default";

export const EMPTY_BOT_SIDEBAR_LAYOUT: BotSidebarLayout = {
  groups: [],
  botGroupById: {},
  botOrder: [],
};

export const DEFAULT_BOT_SIDEBAR_PREFERENCES: BotSidebarPreferences = {
  pinnedBotIds: [DEFAULT_BOT_ID],
  layout: EMPTY_BOT_SIDEBAR_LAYOUT,
  appearance: null,
  updatedAt: null,
};

export function normalizePinnedBotIds(ids: ReadonlyArray<string>): string[] {
  const seen = new Set<string>([DEFAULT_BOT_ID]);
  const result = [DEFAULT_BOT_ID];
  for (const id of ids) {
    if (typeof id === "string") {
      const trimmed = id.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

export function getBotGroupDepth(
  groups: ReadonlyArray<BotSidebarGroup>,
  groupId: string,
): 1 | 2 | null {
  const group = groups.find((entry) => entry.id === groupId);
  if (!group) return null;
  if (group.parentId === null) return 1;
  const parent = groups.find((entry) => entry.id === group.parentId);
  if (!parent || parent.parentId !== null) return null;
  return 2;
}

export function normalizeBotSidebarLayout(raw: unknown): BotSidebarLayout {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_BOT_SIDEBAR_LAYOUT;
  }
  const obj = raw as Record<string, unknown>;
  const rawGroups = Array.isArray(obj.groups) ? obj.groups : [];
  const candidateGroups: BotSidebarGroup[] = [];
  const seenGroupIds = new Set<string>();
  for (const entry of rawGroups) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!id || !name || seenGroupIds.has(id)) continue;
    seenGroupIds.add(id);
    const parentId =
      typeof rec.parentId === "string" && rec.parentId.trim().length > 0
        ? rec.parentId.trim()
        : null;
    candidateGroups.push({
      id,
      name,
      parentId,
      collapsed: rec.collapsed === true,
    });
  }

  const level1Ids = new Set(
    candidateGroups.filter((group) => group.parentId === null).map((group) => group.id),
  );
  const validGroups: BotSidebarGroup[] = [];
  const validGroupIds = new Set<string>();
  for (const group of candidateGroups) {
    if (group.parentId === null) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    } else if (group.parentId !== group.id && level1Ids.has(group.parentId)) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    }
  }

  const botGroupById: Record<string, string> = {};
  if (
    obj.botGroupById &&
    typeof obj.botGroupById === "object" &&
    !Array.isArray(obj.botGroupById)
  ) {
    for (const [botId, groupId] of Object.entries(obj.botGroupById as Record<string, unknown>)) {
      if (botId.length > 0 && typeof groupId === "string" && validGroupIds.has(groupId)) {
        botGroupById[botId] = groupId;
      }
    }
  }

  const botOrder: string[] = [];
  const seenBotIds = new Set<string>();
  if (Array.isArray(obj.botOrder)) {
    for (const id of obj.botOrder) {
      if (typeof id === "string" && id.length > 0 && !seenBotIds.has(id)) {
        seenBotIds.add(id);
        botOrder.push(id);
      }
    }
  }

  return {
    groups: validGroups,
    botGroupById,
    botOrder,
  };
}

export function normalizeBotSidebarPreferences(
  raw: BotSidebarPreferences | null | undefined,
): BotSidebarPreferences {
  if (!raw) {
    return DEFAULT_BOT_SIDEBAR_PREFERENCES;
  }
  return {
    pinnedBotIds: normalizePinnedBotIds(raw.pinnedBotIds),
    layout: normalizeBotSidebarLayout(raw.layout),
    appearance:
      raw.appearance !== null && raw.appearance !== undefined
        ? normalizeBotSidebarAppearance(raw.appearance)
        : null,
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt.length > 0 ? raw.updatedAt : null,
  };
}

export function orderBotsStably<
  T extends { readonly bot: Pick<BotRosterItem, "id" | "name" | "createdAt"> },
>(entries: ReadonlyArray<T>, botOrder: ReadonlyArray<string>): T[] {
  const indexById = new Map<string, number>();
  for (let i = 0; i < botOrder.length; i += 1) {
    const id = botOrder[i];
    if (id !== undefined && !indexById.has(id)) {
      indexById.set(id, i);
    }
  }
  return entries
    .map((entry, fallbackIndex) => ({
      entry,
      orderIndex: indexById.get(entry.bot.id),
      createdAtMs: entry.bot.createdAt ? Date.parse(entry.bot.createdAt) : Number.NaN,
      fallbackIndex,
    }))
    .sort((a, b) => {
      if (a.orderIndex === undefined && b.orderIndex !== undefined) return -1;
      if (a.orderIndex !== undefined && b.orderIndex === undefined) return 1;
      if (a.orderIndex !== undefined && b.orderIndex !== undefined) {
        return a.orderIndex - b.orderIndex;
      }
      const aValid = !Number.isNaN(a.createdAtMs);
      const bValid = !Number.isNaN(b.createdAtMs);
      if (aValid && bValid && a.createdAtMs !== b.createdAtMs) {
        return b.createdAtMs - a.createdAtMs;
      }
      if (aValid !== bValid) {
        return aValid ? -1 : 1;
      }
      const aRaw = a.entry.bot.createdAt ?? "";
      const bRaw = b.entry.bot.createdAt ?? "";
      if (aRaw !== bRaw) {
        return bRaw.localeCompare(aRaw);
      }
      return a.fallbackIndex - b.fallbackIndex;
    })
    .map((item) => item.entry);
}

export function createBotGroup(
  layout: BotSidebarLayout,
  input: { readonly id: string; readonly name: string; readonly parentId?: string | null },
): BotSidebarLayout {
  const trimmedName = input.name.trim();
  const trimmedId = input.id.trim();
  if (!trimmedName || !trimmedId) return layout;
  if (layout.groups.some((group) => group.id === trimmedId)) return layout;

  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parentDepth = getBotGroupDepth(layout.groups, parentId);
    if (parentDepth !== 1) return layout;
  }

  const nextGroups = layout.groups.map((group) =>
    parentId !== null && group.id === parentId && group.collapsed
      ? { ...group, collapsed: false }
      : group,
  );

  return {
    ...layout,
    groups: [
      ...nextGroups,
      {
        id: trimmedId,
        name: trimmedName,
        parentId,
        collapsed: false,
      },
    ],
  };
}

export function renameBotGroup(
  layout: BotSidebarLayout,
  groupId: string,
  name: string,
): BotSidebarLayout {
  const trimmed = name.trim();
  if (!trimmed) return layout;
  let changed = false;
  const nextGroups = layout.groups.map((group) => {
    if (group.id !== groupId || group.name === trimmed) return group;
    changed = true;
    return { ...group, name: trimmed };
  });
  return changed ? { ...layout, groups: nextGroups } : layout;
}

export function toggleBotGroupCollapsed(
  layout: BotSidebarLayout,
  groupId: string,
): BotSidebarLayout {
  let changed = false;
  const nextGroups = layout.groups.map((group) => {
    if (group.id !== groupId) return group;
    changed = true;
    return { ...group, collapsed: !group.collapsed };
  });
  return changed ? { ...layout, groups: nextGroups } : layout;
}

export function deleteBotGroup(layout: BotSidebarLayout, groupId: string): BotSidebarLayout {
  const target = layout.groups.find((group) => group.id === groupId);
  if (!target) return layout;

  const removedIds = new Set<string>([groupId]);
  for (const group of layout.groups) {
    if (group.parentId === groupId) {
      removedIds.add(group.id);
    }
  }

  const nextGroups = layout.groups.filter((group) => !removedIds.has(group.id));
  const fallbackParentId = target.parentId;
  const nextBotGroupById: Record<string, string> = {};
  for (const [botId, assignedGroupId] of Object.entries(layout.botGroupById)) {
    if (removedIds.has(assignedGroupId)) {
      if (fallbackParentId !== null && !removedIds.has(fallbackParentId)) {
        nextBotGroupById[botId] = fallbackParentId;
      }
      continue;
    }
    nextBotGroupById[botId] = assignedGroupId;
  }

  return {
    ...layout,
    groups: nextGroups,
    botGroupById: nextBotGroupById,
  };
}

export function moveBotToGroup(
  layout: BotSidebarLayout,
  botId: string,
  targetGroupId: string | null,
): BotSidebarLayout {
  if (targetGroupId !== null && !layout.groups.some((group) => group.id === targetGroupId)) {
    return layout;
  }
  const currentGroupId = layout.botGroupById[botId] ?? null;
  const nextBotGroupById = { ...layout.botGroupById };
  if (targetGroupId === null) {
    delete nextBotGroupById[botId];
  } else {
    nextBotGroupById[botId] = targetGroupId;
  }
  const nextGroups =
    targetGroupId !== null
      ? layout.groups.map((group) =>
          group.id === targetGroupId && group.collapsed ? { ...group, collapsed: false } : group,
        )
      : layout.groups;

  if (currentGroupId === targetGroupId && nextGroups === layout.groups) {
    return layout;
  }

  return {
    ...layout,
    groups: nextGroups,
    botGroupById: nextBotGroupById,
  };
}

export interface PartitionedBotSidebar<T> {
  readonly pinnedEntries: ReadonlyArray<T>;
  readonly level1Groups: ReadonlyArray<BotSidebarGroup>;
  readonly childGroupsByParent: ReadonlyMap<string, ReadonlyArray<BotSidebarGroup>>;
  readonly botsByGroupId: ReadonlyMap<string, ReadonlyArray<T>>;
  readonly ungroupedEntries: ReadonlyArray<T>;
}

/**
 * Partitions mobile bot entries into pinned bots (ordered by `pinnedBotIds`),
 * up to 2 levels of directory groups, and ungrouped bots (stably ordered like PC).
 */
export function partitionBotsForSidebar<
  T extends { readonly bot: Pick<BotRosterItem, "id" | "name" | "createdAt"> },
>(
  entries: ReadonlyArray<T>,
  preferences: BotSidebarPreferences,
  showGroups = true,
): PartitionedBotSidebar<T> {
  const normalizedPinned = normalizePinnedBotIds(preferences.pinnedBotIds);
  const normalizedLayout = normalizeBotSidebarLayout(
    showGroups
      ? preferences.layout
      : { ...EMPTY_BOT_SIDEBAR_LAYOUT, botOrder: preferences.layout.botOrder },
  );
  const pinnedSet = new Set(normalizedPinned);

  const pinnedEntries: T[] = [];
  const rest: T[] = [];
  for (const entry of entries) {
    if (pinnedSet.has(entry.bot.id)) {
      pinnedEntries.push(entry);
    } else {
      rest.push(entry);
    }
  }
  pinnedEntries.sort(
    (a, b) => normalizedPinned.indexOf(a.bot.id) - normalizedPinned.indexOf(b.bot.id),
  );

  const orderedRest = orderBotsStably(rest, normalizedLayout.botOrder);
  const validGroupIds = new Set(normalizedLayout.groups.map((group) => group.id));
  const botsByGroupId = new Map<string, T[]>();
  const ungroupedEntries: T[] = [];

  for (const entry of orderedRest) {
    const assigned = normalizedLayout.botGroupById[entry.bot.id];
    if (assigned && validGroupIds.has(assigned)) {
      const bucket = botsByGroupId.get(assigned);
      if (bucket) {
        bucket.push(entry);
      } else {
        botsByGroupId.set(assigned, [entry]);
      }
    } else {
      ungroupedEntries.push(entry);
    }
  }

  const level1Groups: BotSidebarGroup[] = [];
  const childGroupsByParent = new Map<string, BotSidebarGroup[]>();
  for (const group of normalizedLayout.groups) {
    if (group.parentId === null) {
      level1Groups.push(group);
    } else {
      const bucket = childGroupsByParent.get(group.parentId);
      if (bucket) {
        bucket.push(group);
      } else {
        childGroupsByParent.set(group.parentId, [group]);
      }
    }
  }

  return {
    pinnedEntries,
    level1Groups,
    childGroupsByParent,
    botsByGroupId,
    ungroupedEntries,
  };
}

function compareThreadsForConversation(
  a: EnvironmentThreadShell,
  b: EnvironmentThreadShell,
): number {
  const aAttention = a.hasPendingApprovals || a.hasPendingUserInput ? 1 : 0;
  const bAttention = b.hasPendingApprovals || b.hasPendingUserInput ? 1 : 0;
  if (aAttention !== bAttention) return bAttention - aAttention;
  const aRunning = isThreadStatusRunning(a.runtime?.status) ? 1 : 0;
  const bRunning = isThreadStatusRunning(b.runtime?.status) ? 1 : 0;
  if (aRunning !== bRunning) return bRunning - aRunning;
  const aMs = parseTimestampMs(a.updatedAt);
  const bMs = parseTimestampMs(b.updatedAt);
  const safeA = Number.isNaN(aMs) ? 0 : aMs;
  const safeB = Number.isNaN(bMs) ? 0 : bMs;
  if (safeA !== safeB) return safeB - safeA;
  return String(b.id).localeCompare(String(a.id));
}

/**
 * Finds the best live host thread in `threads` for a given Bot conversation.
 * Prefers threads with pending approvals/user input, then running threads, then newest updatedAt.
 */
export function findCachedHostThreadForConversation(input: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: string;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}): EnvironmentThreadShell | null {
  let best: EnvironmentThreadShell | null = null;
  for (const thread of input.threads) {
    if (thread.environmentId !== input.environmentId) continue;
    if (!isListedBotHostThread(thread)) continue;
    if (extractBotConversationIdFromThread(thread) !== input.conversationId) continue;
    if (best === null || compareThreadsForConversation(thread, best) < 0) {
      best = thread;
    }
  }
  return best;
}

type BotConversationSummary = Pick<Conversation, "id" | "updatedAt" | "createdAt" | "silent">;

interface BotConversationInput<T extends BotConversationSummary> {
  readonly environmentId: EnvironmentId;
  readonly conversations: ReadonlyArray<T>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
}

function conversationActivityAt(
  conversation: BotConversationSummary,
  thread: EnvironmentThreadShell | null,
) {
  const message = thread?.source.latestVisibleMessage;
  if (message) return DateTime.formatIso(message.updatedAt);
  // Shells can omit the message preview. A title edit can also bump updatedAt after a reply.
  return (
    thread?.latestRun?.completedAt ??
    thread?.updatedAt ??
    (conversation.updatedAt || conversation.createdAt)
  );
}

export function botConversationsByActivity<T extends BotConversationSummary>(
  input: BotConversationInput<T>,
) {
  if (input.conversations.length === 0) return [];
  const threadByConvId = new Map<string, EnvironmentThreadShell>();
  for (const thread of input.threads) {
    if (thread.environmentId !== input.environmentId) continue;
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractBotConversationIdFromThread(thread);
    if (!convId) continue;
    const existing = threadByConvId.get(convId);
    if (!existing || compareThreadsForConversation(thread, existing) < 0) {
      threadByConvId.set(convId, thread);
    }
  }

  return input.conversations
    .map((conversation) => {
      const cachedThread = threadByConvId.get(conversation.id) ?? null;
      const activityAt = conversationActivityAt(conversation, cachedThread);
      return { conversation, cachedThread, activityAt };
    })
    .sort((a, b) => {
      const diff = (parseTimestampMs(b.activityAt) || 0) - (parseTimestampMs(a.activityAt) || 0);
      return diff || a.conversation.id.localeCompare(b.conversation.id);
    });
}

export function selectPreferredBotConversation<T extends BotConversationSummary>(
  input: BotConversationInput<T>,
) {
  const sorted = botConversationsByActivity(input);
  if (sorted.length === 0) return null;
  const isSilencedEntry = (entry: (typeof sorted)[number]): boolean => {
    const isSilent =
      entry.conversation.silent === true ||
      input.silentConversationIds?.has(entry.conversation.id) === true;
    if (!isSilent) return false;
    const thread = entry.cachedThread;
    if (
      thread &&
      (isThreadPendingApprovalOrInput(thread) ||
        thread.runtime?.status === "failed" ||
        thread.latestRun?.status === "failed")
    ) {
      return false;
    }
    return true;
  };
  const visible = sorted.filter((entry) => !isSilencedEntry(entry));
  const candidates = visible.length > 0 ? visible : sorted;
  const newest = candidates[0];
  if (!newest) return null;
  const thread = newest.cachedThread;
  if (
    thread?.source.latestVisibleMessage?.role === "assistant" ||
    (thread?.latestRun?.status === "completed" && thread.latestRun.completedAt)
  ) {
    return newest;
  }
  return (
    candidates.find(
      ({ cachedThread }) => cachedThread?.hasPendingApprovals || cachedThread?.hasPendingUserInput,
    ) ??
    candidates.find(({ cachedThread }) => isThreadStatusRunning(cachedThread?.runtime?.status)) ??
    newest
  );
}
