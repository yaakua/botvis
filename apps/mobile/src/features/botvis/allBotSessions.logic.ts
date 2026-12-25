import {
  buildProjectLookup,
  isBotvisInternalThread,
  isListedThread,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "@t3tools/client-runtime/state/workspace-badges";
import {
  getTaskRunActivityAt,
  isTaskRunSilenced,
  isTaskRunUnread,
  type TaskRunLocalReadOverride,
} from "@t3tools/client-runtime/state/task-run-badges";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";

import { isScheduleChildConversationId } from "./botConversations.logic";
import {
  formatBotPreviewText,
  isBotCompletionUnread,
  isThreadStatusRunning,
  isThreadStatusWaiting,
  type BotLocalReadOverride,
  type BotRowStatus,
  type BotRowStatusKind,
  type CachedThreadMessagePreview,
} from "./botsList.logic";
import { extractBotConversationIdFromThread } from "./projectIdentity";
import type { MobileScheduleRunItem } from "./schedules.logic";
import type { BotRosterItem, Conversation } from "./types";

export const MOBILE_ALL_SESSIONS_READ_LIMIT = 7;
export const MOBILE_ALL_SESSIONS_RECENT_WINDOW_DAYS = 7;

const DEFAULT_CONVERSATION_ID = "conv-default";
const DAY_MS = 24 * 60 * 60 * 1000;
const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

export type MobileAllBotSessionBucket = "unread" | "processing" | "read";
export type MobileAllSessionSourceKind = "bot" | "project" | "schedule";

export interface MobileAllBotSessionItem {
  readonly id: string;
  readonly sourceKind: MobileAllSessionSourceKind;
  readonly conversationId: string | null;
  readonly conversation: Conversation | null;
  readonly botId: string | null;
  readonly bot: BotRosterItem | null;
  readonly project: EnvironmentProject | null;
  readonly thread: EnvironmentThreadShell | null;
  readonly scheduleRun: MobileScheduleRunItem | null;
  readonly ownerName: string;
  readonly title: string;
  readonly status: BotRowStatusKind;
  readonly bucket: MobileAllBotSessionBucket;
  readonly isScheduled: boolean;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  readonly latestReplyText: string | null;
  readonly latestReplyRole: "assistant" | "user" | "system" | null;
  readonly latestReplyAt: string | null;
}

export interface MobileAllSessionsSourceCounts {
  readonly bot: number;
  readonly project: number;
  readonly schedule: number;
}

export interface MobileAllBotSessionsModel {
  readonly items: ReadonlyArray<MobileAllBotSessionItem>;
  readonly unreadItems: ReadonlyArray<MobileAllBotSessionItem>;
  readonly processingItems: ReadonlyArray<MobileAllBotSessionItem>;
  readonly readItems: ReadonlyArray<MobileAllBotSessionItem>;
  readonly recentReadItems: ReadonlyArray<MobileAllBotSessionItem>;
  readonly hiddenReadCount: number;
  readonly totalUnreadCount: number;
  readonly totalProcessingCount: number;
  readonly badgeCount: number;
  readonly attentionCount: number;
  readonly unreadOnlyCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly sourceCounts: MobileAllSessionsSourceCounts;
}

export interface BuildMobileAllBotSessionsModelInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects?: ReadonlyArray<EnvironmentProject> | undefined;
  readonly scheduleRuns?: ReadonlyArray<MobileScheduleRunItem> | undefined;
  readonly localRunReadState?: Readonly<Record<string, TaskRunLocalReadOverride>> | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
  readonly cachedMessagePreviewByThreadKey?:
    | Readonly<Record<string, CachedThreadMessagePreview | string | null>>
    | undefined;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly localBotReadState?: Readonly<Record<string, BotLocalReadOverride>> | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
  readonly searchQuery?: string | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly nowMs?: number | undefined;
  readonly readLimit?: number | undefined;
  readonly recentWindowDays?: number | null | undefined;
}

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

function isListedBotHostThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true
  );
}

const THREAD_STATUS_PRIORITY: Readonly<Record<BotRowStatusKind, number>> = {
  idle: 0,
  unread: 1,
  waiting: 2,
  running: 3,
  attention: 4,
};

const BUCKET_ORDER: Readonly<Record<MobileAllBotSessionBucket, number>> = {
  unread: 0,
  processing: 1,
  read: 2,
};

const STATUS_WITHIN_BUCKET_ORDER: Readonly<Record<BotRowStatusKind, number>> = {
  attention: 0,
  unread: 1,
  running: 0,
  waiting: 1,
  idle: 0,
};

function resolveBucket(status: BotRowStatusKind): MobileAllBotSessionBucket {
  if (status === "attention" || status === "unread") return "unread";
  if (status === "running" || status === "waiting") return "processing";
  return "read";
}

function pickHigherPriorityStatus(a: BotRowStatusKind, b: BotRowStatusKind): BotRowStatusKind {
  return THREAD_STATUS_PRIORITY[b] > THREAD_STATUS_PRIORITY[a] ? b : a;
}

function resolveEffectiveVisitedMs(
  thread: EnvironmentThreadShell,
  localLastVisitedAt: string | undefined,
): number {
  const serverMs = parseTimestampMs(thread.lastVisitedAt);
  const localMs = parseTimestampMs(localLastVisitedAt);
  if (Number.isFinite(serverMs) && Number.isFinite(localMs)) {
    return Math.max(serverMs, localMs);
  }
  if (Number.isFinite(localMs)) return localMs;
  if (Number.isFinite(serverMs)) return serverMs;
  return Number.NaN;
}

function resolveEffectiveLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | null | undefined {
  const localMs = parseTimestampMs(localLastVisitedAt);
  if (!Number.isFinite(localMs)) {
    return serverLastVisitedAt;
  }
  const serverMs = parseTimestampMs(serverLastVisitedAt);
  if (Number.isFinite(serverMs) && serverMs >= localMs) {
    return serverLastVisitedAt;
  }
  return localLastVisitedAt;
}

function resolveEffectiveBotReadMs(
  bot: BotRosterItem,
  localOverride: BotLocalReadOverride | undefined,
): number {
  const serverReadMs = parseTimestampMs(bot.lastReadAt);
  const overrideReadMs =
    localOverride?.mode === "read" ? parseTimestampMs(localOverride.readAt) : Number.NaN;
  if (Number.isFinite(serverReadMs) && Number.isFinite(overrideReadMs)) {
    return Math.max(serverReadMs, overrideReadMs);
  }
  if (Number.isFinite(overrideReadMs)) return overrideReadMs;
  if (Number.isFinite(serverReadMs)) return serverReadMs;
  return Number.NaN;
}

function resolveThreadStatus(input: {
  readonly thread: EnvironmentThreadShell;
  readonly bot: BotRosterItem;
  readonly localLastVisitedAt: string | undefined;
  readonly localBotOverride: BotLocalReadOverride | undefined;
}): BotRowStatusKind {
  const { thread, bot, localLastVisitedAt, localBotOverride } = input;
  const runtimeStatus = thread.runtime?.status ?? null;

  if (isThreadPendingApprovalOrInput(thread)) {
    return "attention";
  }
  if (isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait !== true) {
    return "running";
  }
  if (
    isThreadStatusWaiting(runtimeStatus) ||
    (runtimeStatus === "running" && thread.blockedOnThreadWait === true)
  ) {
    return "waiting";
  }

  const completedAt = thread.latestRun?.completedAt ?? null;
  const completedStatus = thread.latestRun?.status ?? null;
  if (!completedAt || completedStatus === "interrupted" || completedStatus === "cancelled") {
    return "idle";
  }
  const completedMs = parseTimestampMs(completedAt);
  if (!Number.isFinite(completedMs)) {
    return "idle";
  }

  if (localBotOverride?.mode === "unread" && localBotOverride.targetCompletedAt === completedAt) {
    return "unread";
  }

  const visitedMs = resolveEffectiveVisitedMs(thread, localLastVisitedAt);
  if (Number.isFinite(visitedMs)) {
    const botOverrideReadMs =
      localBotOverride?.mode === "read" ? parseTimestampMs(localBotOverride.readAt) : Number.NaN;
    const effectiveVisitedMs = Number.isFinite(botOverrideReadMs)
      ? Math.max(visitedMs, botOverrideReadMs)
      : visitedMs;
    return completedMs > effectiveVisitedMs ? "unread" : "idle";
  }

  if (isBotCompletionUnread(bot, localBotOverride)) {
    const botReadMs = resolveEffectiveBotReadMs(bot, localBotOverride);
    if (!Number.isFinite(botReadMs) || completedMs > botReadMs) {
      return "unread";
    }
  }

  return "idle";
}

function resolveProjectThreadStatus(input: {
  readonly thread: EnvironmentThreadShell;
  readonly nowMs: number;
  readonly localLastVisitedAt: string | undefined;
}): BotRowStatusKind {
  const { thread, nowMs, localLastVisitedAt } = input;
  const runtimeStatus = thread.runtime?.status ?? null;

  if (isThreadPendingApprovalOrInput(thread)) {
    return "attention";
  }
  if (isThreadStatusRunning(runtimeStatus) && thread.blockedOnThreadWait !== true) {
    return "running";
  }
  if (
    isThreadStatusWaiting(runtimeStatus) ||
    (runtimeStatus === "running" && thread.blockedOnThreadWait === true)
  ) {
    return "waiting";
  }

  const effectiveLastVisitedAt = resolveEffectiveLastVisitedAt(
    thread.lastVisitedAt,
    localLastVisitedAt,
  );
  const effectiveThread =
    effectiveLastVisitedAt === thread.lastVisitedAt
      ? thread
      : { ...thread, lastVisitedAt: effectiveLastVisitedAt };
  const badge = resolveProjectThreadBadge(effectiveThread, nowMs, localLastVisitedAt);
  if (badge === "pending_approval") return "attention";
  if (badge === "running") return "running";
  if (badge === "unread") {
    const hasRunError = Boolean(thread.runtime?.lastError || thread.source.lastError);
    if (hasRunError) {
      return "attention";
    }
    return "unread";
  }
  return "idle";
}

function resolveScheduleRunStatus(input: {
  readonly run: MobileScheduleRunItem;
  readonly localRunReadState: Readonly<Record<string, TaskRunLocalReadOverride>> | undefined;
  readonly threadLastVisitedAtById: Readonly<Record<string, string>> | undefined;
}): BotRowStatusKind {
  const { run, localRunReadState, threadLastVisitedAtById } = input;
  if (run.needsApproval || run.needsInput) {
    return "attention";
  }
  if (run.status === "running") {
    return "running";
  }
  if (run.status === "pending") {
    return "waiting";
  }
  const localThreadLastVisitedAt = run.threadId
    ? threadLastVisitedAtById?.[`${run.environmentId}:${run.threadId}`]
    : undefined;
  const unread = isTaskRunUnread(run, {
    localOverride: localRunReadState?.[run.key] ?? null,
    localThreadLastVisitedAt,
  });
  if (!unread) {
    return "idle";
  }
  return run.status === "failed" ? "attention" : "unread";
}

function pickCleanSessionTitle(
  conv: Conversation,
  thread: EnvironmentThreadShell | null,
  botName: string,
): string {
  const convTitle = conv.title.trim();
  if (convTitle && !RAW_INTERNAL_THREAD_TITLE_RE.test(convTitle)) {
    return convTitle;
  }
  const threadTitle = thread?.title.trim() ?? "";
  if (threadTitle && !RAW_INTERNAL_THREAD_TITLE_RE.test(threadTitle)) {
    return threadTitle;
  }
  return botName;
}

function normalizeMessageRole(
  role: string | null | undefined,
): "assistant" | "user" | "system" | null {
  if (role === "assistant" || role === "user" || role === "system") {
    return role;
  }
  return null;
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

function resolveLatestReply(input: {
  readonly status: BotRowStatusKind;
  readonly thread: EnvironmentThreadShell | null;
  readonly conv: Conversation;
  readonly matchedRun: MobileScheduleRunItem | null;
  readonly livePreviewByThreadKey: Readonly<Record<string, string | null>> | undefined;
  readonly cachedMessagePreviewByThreadKey:
    | Readonly<Record<string, CachedThreadMessagePreview | string | null>>
    | undefined;
  readonly bot: BotRosterItem;
  readonly isMostRecentBotConv: boolean;
}): {
  readonly text: string | null;
  readonly role: "assistant" | "user" | "system" | null;
  readonly at: string | null;
} {
  const {
    status,
    thread,
    conv,
    matchedRun,
    livePreviewByThreadKey,
    cachedMessagePreviewByThreadKey,
    bot,
    isMostRecentBotConv,
  } = input;
  const threadKey = thread ? `${thread.environmentId}:${thread.id}` : null;

  if (status === "running" && thread && threadKey) {
    const liveStep = formatBotPreviewText(livePreviewByThreadKey?.[threadKey]);
    if (liveStep) {
      return {
        text: liveStep,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
    const startingLabel = formatBotPreviewText(thread.latestRun?.providerStartingLabel);
    if (startingLabel) {
      return {
        text: startingLabel,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
  }

  const visibleMessage = thread?.source.latestVisibleMessage ?? null;
  const visibleText = formatBotPreviewText(visibleMessage?.text);
  const visibleRole = normalizeMessageRole(visibleMessage?.role);
  const visibleAt = toIsoString(visibleMessage?.updatedAt);
  if (visibleText) {
    return {
      text: visibleText,
      role: visibleRole,
      at: visibleAt ?? thread?.latestRun?.completedAt ?? thread?.updatedAt ?? conv.updatedAt,
    };
  }

  if (threadKey) {
    const rawCached = cachedMessagePreviewByThreadKey?.[threadKey] ?? null;
    const cachedText = formatBotPreviewText(
      typeof rawCached === "string" ? rawCached : rawCached?.text,
    );
    const cachedAt =
      rawCached && typeof rawCached === "object" ? (rawCached.updatedAt ?? null) : null;
    if (cachedText) {
      return {
        text: cachedText,
        role: "assistant",
        at: cachedAt ?? thread?.updatedAt ?? conv.updatedAt,
      };
    }
  }

  const serverConvPreview = formatBotPreviewText(conv.lastMessagePreview);
  if (serverConvPreview) {
    return {
      text: serverConvPreview,
      role: normalizeMessageRole(conv.lastMessageRole) ?? "assistant",
      at: conv.lastMessageAt ?? conv.updatedAt,
    };
  }

  const runPreview = formatBotPreviewText(matchedRun?.error ?? matchedRun?.summary);
  if (runPreview) {
    return {
      text: runPreview,
      role: "assistant",
      at: matchedRun ? getTaskRunActivityAt(matchedRun) : conv.updatedAt,
    };
  }

  if (isMostRecentBotConv) {
    const botPreview = formatBotPreviewText(bot.lastMessagePreview);
    if (botPreview) {
      return { text: botPreview, role: "assistant", at: bot.lastMessageAt ?? conv.updatedAt };
    }
  }

  return { text: null, role: null, at: null };
}

function resolveProjectThreadLatestReply(input: {
  readonly status: BotRowStatusKind;
  readonly thread: EnvironmentThreadShell;
  readonly matchedRun: MobileScheduleRunItem | null;
  readonly livePreviewByThreadKey: Readonly<Record<string, string | null>> | undefined;
  readonly cachedMessagePreviewByThreadKey:
    | Readonly<Record<string, CachedThreadMessagePreview | string | null>>
    | undefined;
}): {
  readonly text: string | null;
  readonly role: "assistant" | "user" | "system" | null;
  readonly at: string | null;
} {
  const { status, thread, matchedRun, livePreviewByThreadKey, cachedMessagePreviewByThreadKey } =
    input;
  const threadKey = `${thread.environmentId}:${thread.id}`;

  if (status === "running") {
    const liveStep = formatBotPreviewText(livePreviewByThreadKey?.[threadKey]);
    if (liveStep) {
      return {
        text: liveStep,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
    const startingLabel = formatBotPreviewText(thread.latestRun?.providerStartingLabel);
    if (startingLabel) {
      return {
        text: startingLabel,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
  }

  const visibleMessage = thread.source.latestVisibleMessage ?? null;
  const visibleText = formatBotPreviewText(visibleMessage?.text);
  if (visibleText) {
    return {
      text: visibleText,
      role: normalizeMessageRole(visibleMessage?.role),
      at:
        toIsoString(visibleMessage?.updatedAt) ?? thread.latestRun?.completedAt ?? thread.updatedAt,
    };
  }

  const rawCached = cachedMessagePreviewByThreadKey?.[threadKey] ?? null;
  const cachedText = formatBotPreviewText(
    typeof rawCached === "string" ? rawCached : rawCached?.text,
  );
  const cachedAt =
    rawCached && typeof rawCached === "object" ? (rawCached.updatedAt ?? null) : null;
  if (cachedText) {
    return {
      text: cachedText,
      role: "assistant",
      at: cachedAt ?? thread.updatedAt,
    };
  }

  const runPreview = formatBotPreviewText(
    matchedRun?.error ??
      matchedRun?.summary ??
      thread.runtime?.lastError ??
      thread.source.lastError,
  );
  if (runPreview) {
    return {
      text: runPreview,
      role: "assistant",
      at: matchedRun
        ? getTaskRunActivityAt(matchedRun)
        : (thread.latestRun?.completedAt ?? thread.updatedAt),
    };
  }

  return { text: null, role: null, at: null };
}

function hasConversationActivity(input: {
  readonly conv: Conversation;
  readonly thread: EnvironmentThreadShell | null;
  readonly status: BotRowStatusKind;
  readonly bot: BotRosterItem;
  readonly botConversationCount: number;
  readonly hasMatchedRun: boolean;
}): boolean {
  const { conv, thread, status, bot, botConversationCount, hasMatchedRun } = input;
  if (status !== "idle" || hasMatchedRun) return true;
  if (thread) {
    return (
      thread.visibleItemCount > 0 ||
      thread.source.latestVisibleMessage !== null ||
      thread.latestRun !== null
    );
  }
  if (conv.updatedAt && conv.createdAt && conv.updatedAt !== conv.createdAt) return true;
  if (botConversationCount === 1 && (bot.lastMessagePreview?.trim() || bot.lastMessageAt)) {
    return true;
  }
  return conv.id !== DEFAULT_CONVERSATION_ID;
}

function resolveSessionActivityAt(
  conv: Conversation,
  thread: EnvironmentThreadShell | null,
  latestReplyAt: string | null,
  status: BotRowStatusKind,
  matchedRun: MobileScheduleRunItem | null,
): string {
  let latest: string | null = conv.lastMessageAt ?? null;
  latest = pickLaterIso(latest, latestReplyAt);
  latest = pickLaterIso(latest, conv.updatedAt);
  if (matchedRun) {
    latest = pickLaterIso(latest, getTaskRunActivityAt(matchedRun));
  }
  if (thread) {
    latest = pickLaterIso(latest, thread.latestUserMessageAt);
    latest = pickLaterIso(latest, thread.latestRun?.completedAt);
    if (status === "running" || status === "waiting" || status === "attention") {
      latest = pickLaterIso(latest, thread.runtime?.updatedAt);
      latest = pickLaterIso(latest, thread.updatedAt);
    } else if (!latest) {
      latest = pickLaterIso(latest, thread.updatedAt);
    }
  }
  return pickLaterIso(latest, conv.createdAt) ?? conv.createdAt;
}

function resolveProjectThreadActivityAt(
  thread: EnvironmentThreadShell,
  latestReplyAt: string | null,
  status: BotRowStatusKind,
  matchedRun: MobileScheduleRunItem | null,
): string {
  let latest: string | null = latestReplyAt;
  latest = pickLaterIso(latest, thread.latestUserMessageAt);
  latest = pickLaterIso(latest, thread.latestRun?.completedAt);
  if (matchedRun) {
    latest = pickLaterIso(latest, getTaskRunActivityAt(matchedRun));
  }
  if (status === "running" || status === "waiting" || status === "attention") {
    latest = pickLaterIso(latest, thread.runtime?.updatedAt);
    latest = pickLaterIso(latest, thread.updatedAt);
  } else if (!latest) {
    latest = pickLaterIso(latest, thread.updatedAt);
  }
  return pickLaterIso(latest, thread.createdAt) ?? thread.createdAt;
}

function compareSessionsWithinBucket(
  a: MobileAllBotSessionItem,
  b: MobileAllBotSessionItem,
): number {
  const bucketDiff = BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket];
  if (bucketDiff !== 0) return bucketDiff;

  const statusDiff = STATUS_WITHIN_BUCKET_ORDER[a.status] - STATUS_WITHIN_BUCKET_ORDER[b.status];
  if (statusDiff !== 0) return statusDiff;

  const aActivityMs = parseTimestampMs(a.lastActivityAt);
  const bActivityMs = parseTimestampMs(b.lastActivityAt);
  if (Number.isFinite(aActivityMs) && Number.isFinite(bActivityMs) && aActivityMs !== bActivityMs) {
    return bActivityMs - aActivityMs;
  }
  if (Number.isFinite(aActivityMs) !== Number.isFinite(bActivityMs)) {
    return Number.isFinite(aActivityMs) ? -1 : 1;
  }

  const aCreatedMs = parseTimestampMs(a.createdAt);
  const bCreatedMs = parseTimestampMs(b.createdAt);
  if (Number.isFinite(aCreatedMs) && Number.isFinite(bCreatedMs) && aCreatedMs !== bCreatedMs) {
    return bCreatedMs - aCreatedMs;
  }

  return a.id.localeCompare(b.id);
}

/** Builds the unified mobile All Sessions model (unread, processing, then recent 7 read). */
export function buildMobileAllBotSessionsModel(
  input: BuildMobileAllBotSessionsModelInput,
): MobileAllBotSessionsModel {
  const {
    bots,
    conversations,
    threads,
    projects = [],
    scheduleRuns = [],
    localRunReadState,
    environmentId = null,
    livePreviewByThreadKey,
    cachedMessagePreviewByThreadKey,
    threadLastVisitedAtById,
    localBotReadState,
    silentConversationIds,
    searchQuery = "",
    unreadOnly = false,
    readLimit = MOBILE_ALL_SESSIONS_READ_LIMIT,
    recentWindowDays = MOBILE_ALL_SESSIONS_RECENT_WINDOW_DAYS,
  } = input;
  const nowMs = input.nowMs ?? Date.now();
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const botById = new Map<string, BotRosterItem>();
  for (const bot of bots) {
    if (bot.enabled === false) continue;
    botById.set(bot.id, bot);
  }
  const projectsByKey = buildProjectLookup(projects);

  // Collapse recurring schedule runs: keep active runs plus at most the latest finished run per schedule.
  const activeOrLatestRuns: MobileScheduleRunItem[] = [];
  const latestFinishedByScheduleKey = new Map<
    string,
    { readonly run: MobileScheduleRunItem; readonly ms: number }
  >();
  const keptRunKeys = new Set<string>();
  const supersededScheduleConvIds = new Set<string>();
  const supersededScheduleThreadKeys = new Set<string>();
  const skippedScheduleConvIds = new Set<string>(silentConversationIds ?? []);
  for (const conv of conversations) {
    if (conv.silent === true) {
      skippedScheduleConvIds.add(conv.id);
    }
  }

  for (const run of scheduleRuns) {
    if (environmentId !== null && run.environmentId !== environmentId) continue;
    if (run.status === "skipped" || isTaskRunSilenced(run)) {
      if (run.conversationId) skippedScheduleConvIds.add(run.conversationId);
      if (run.rootTaskId) skippedScheduleConvIds.add(`conv_sched_${run.rootTaskId}`);
      if (run.occurrenceId) skippedScheduleConvIds.add(`conv_sched_occ_${run.occurrenceId}`);
      if (run.threadId) supersededScheduleThreadKeys.add(`${run.environmentId}:${run.threadId}`);
      continue;
    }
    // Fresh non-silent schedule runs (report / failure / approval / input) override stale conversation flags.
    if (run.conversationId) skippedScheduleConvIds.delete(run.conversationId);
    if (run.rootTaskId) skippedScheduleConvIds.delete(`conv_sched_${run.rootTaskId}`);
    if (run.occurrenceId) skippedScheduleConvIds.delete(`conv_sched_occ_${run.occurrenceId}`);
    if (
      run.status === "running" ||
      run.status === "pending" ||
      run.needsApproval ||
      run.needsInput
    ) {
      activeOrLatestRuns.push(run);
      keptRunKeys.add(run.key);
      continue;
    }
    const activityMs = parseTimestampMs(getTaskRunActivityAt(run));
    const normalizedMs = Number.isFinite(activityMs) ? activityMs : 0;
    const prev = latestFinishedByScheduleKey.get(run.scheduleKey);
    if (!prev || normalizedMs > prev.ms) {
      latestFinishedByScheduleKey.set(run.scheduleKey, { run, ms: normalizedMs });
    }
  }
  for (const entry of latestFinishedByScheduleKey.values()) {
    activeOrLatestRuns.push(entry.run);
    keptRunKeys.add(entry.run.key);
  }
  for (const run of scheduleRuns) {
    if (environmentId !== null && run.environmentId !== environmentId) continue;
    if (run.status === "skipped" || isTaskRunSilenced(run) || keptRunKeys.has(run.key)) continue;
    if (run.conversationId) supersededScheduleConvIds.add(run.conversationId);
    if (run.threadId) supersededScheduleThreadKeys.add(`${run.environmentId}:${run.threadId}`);
  }

  const runByConvId = new Map<string, MobileScheduleRunItem>();
  const runByThreadKey = new Map<string, MobileScheduleRunItem>();
  const consumedRunKeys = new Set<string>();

  const registerBestRun = (
    map: Map<string, MobileScheduleRunItem>,
    key: string,
    run: MobileScheduleRunItem,
  ) => {
    const existing = map.get(key);
    if (!existing) {
      map.set(key, run);
      return;
    }
    const existingStatus = resolveScheduleRunStatus({
      run: existing,
      localRunReadState,
      threadLastVisitedAtById,
    });
    const nextStatus = resolveScheduleRunStatus({
      run,
      localRunReadState,
      threadLastVisitedAtById,
    });
    if (THREAD_STATUS_PRIORITY[nextStatus] > THREAD_STATUS_PRIORITY[existingStatus]) {
      map.set(key, run);
      return;
    }
    if (
      THREAD_STATUS_PRIORITY[nextStatus] === THREAD_STATUS_PRIORITY[existingStatus] &&
      parseTimestampMs(getTaskRunActivityAt(run)) > parseTimestampMs(getTaskRunActivityAt(existing))
    ) {
      map.set(key, run);
    }
  };

  for (const run of activeOrLatestRuns) {
    if (run.conversationId) {
      registerBestRun(runByConvId, run.conversationId, run);
    }
    if (run.threadId) {
      registerBestRun(runByThreadKey, `${run.environmentId}:${run.threadId}`, run);
    }
  }

  const activeConversations = conversations.filter(
    (conv) => !conv.archivedAt && conv.botId !== null && botById.has(conv.botId),
  );

  const convCountByBotId = new Map<string, number>();
  const latestConvIdByBotId = new Map<string, { readonly id: string; readonly ms: number }>();
  for (const conv of activeConversations) {
    if (!conv.botId) continue;
    convCountByBotId.set(conv.botId, (convCountByBotId.get(conv.botId) ?? 0) + 1);
    const ms = parseTimestampMs(
      pickLaterIso(conv.lastMessageAt, pickLaterIso(conv.updatedAt, conv.createdAt)),
    );
    const normalizedMs = Number.isFinite(ms) ? ms : 0;
    const prev = latestConvIdByBotId.get(conv.botId);
    if (!prev || normalizedMs > prev.ms) {
      latestConvIdByBotId.set(conv.botId, { id: conv.id, ms: normalizedMs });
    }
  }

  const bestThreadByConvId = new Map<
    string,
    {
      readonly thread: EnvironmentThreadShell;
      readonly status: BotRowStatusKind;
      readonly updatedMs: number;
    }
  >();

  const convById = new Map(activeConversations.map((conv) => [conv.id, conv] as const));
  const botThreadKeys = new Set<string>();

  for (const thread of threads) {
    if (environmentId !== null && thread.environmentId !== environmentId) continue;
    if (!isListedBotHostThread(thread)) continue;
    const convId = extractBotConversationIdFromThread(thread);
    if (!convId) continue;
    botThreadKeys.add(`${thread.environmentId}:${thread.id}`);
    const conv = convById.get(convId);
    if (!conv || !conv.botId) continue;
    const bot = botById.get(conv.botId);
    if (!bot) continue;

    const localLastVisitedAt = threadLastVisitedAtById?.[`${thread.environmentId}:${thread.id}`];
    const status = resolveThreadStatus({
      thread,
      bot,
      localLastVisitedAt,
      localBotOverride: localBotReadState?.[bot.id],
    });
    const updatedMs = parseTimestampMs(
      pickLaterIso(thread.latestRun?.completedAt, thread.updatedAt),
    );
    const normalizedUpdatedMs = Number.isFinite(updatedMs) ? updatedMs : 0;
    const existing = bestThreadByConvId.get(convId);
    if (
      !existing ||
      THREAD_STATUS_PRIORITY[status] > THREAD_STATUS_PRIORITY[existing.status] ||
      (THREAD_STATUS_PRIORITY[status] === THREAD_STATUS_PRIORITY[existing.status] &&
        normalizedUpdatedMs > existing.updatedMs)
    ) {
      bestThreadByConvId.set(convId, { thread, status, updatedMs: normalizedUpdatedMs });
    }
  }

  const hasLiveStatusByBotId = new Map<string, Set<BotRowStatusKind>>();
  for (const [convId, entry] of bestThreadByConvId) {
    if (entry.status === "idle") continue;
    if (entry.status !== "attention" && skippedScheduleConvIds.has(convId)) continue;
    const conv = convById.get(convId);
    if (!conv?.botId) continue;
    let statuses = hasLiveStatusByBotId.get(conv.botId);
    if (!statuses) {
      statuses = new Set();
      hasLiveStatusByBotId.set(conv.botId, statuses);
    }
    statuses.add(entry.status);
  }

  const unreadItems: MobileAllBotSessionItem[] = [];
  const processingItems: MobileAllBotSessionItem[] = [];
  const allReadItems: MobileAllBotSessionItem[] = [];

  const matchesQuery = (fields: ReadonlyArray<string | null | undefined>) => {
    if (!normalizedQuery) return true;
    return fields.some(
      (field) => typeof field === "string" && field.toLowerCase().includes(normalizedQuery),
    );
  };

  const pushIfMatching = (item: MobileAllBotSessionItem) => {
    if (unreadOnly && item.bucket !== "unread") return;
    if (!matchesQuery([item.ownerName, item.title, item.latestReplyText])) return;
    if (item.bucket === "unread") {
      unreadItems.push(item);
    } else if (item.bucket === "processing") {
      processingItems.push(item);
    } else {
      allReadItems.push(item);
    }
  };

  // 1. Bot conversations.
  const latestSchedConvByBotTitle = new Map<string, { readonly id: string; readonly ms: number }>();
  for (const conv of activeConversations) {
    if (!conv.botId || !isScheduleChildConversationId(conv.id)) continue;
    if (skippedScheduleConvIds.has(conv.id) || supersededScheduleConvIds.has(conv.id)) continue;
    const key = `${conv.botId}:${conv.title.trim().toLowerCase()}`;
    const ms = parseTimestampMs(
      pickLaterIso(conv.lastMessageAt, pickLaterIso(conv.updatedAt, conv.createdAt)),
    );
    const normalizedMs = Number.isFinite(ms) ? ms : 0;
    const prev = latestSchedConvByBotTitle.get(key);
    if (!prev || normalizedMs > prev.ms) {
      latestSchedConvByBotTitle.set(key, { id: conv.id, ms: normalizedMs });
    }
  }

  for (const conv of activeConversations) {
    const bot = conv.botId ? botById.get(conv.botId) : undefined;
    if (!bot) continue;

    const matchedThread = bestThreadByConvId.get(conv.id) ?? null;
    const thread = matchedThread?.thread ?? null;
    const threadKey = thread ? `${thread.environmentId}:${thread.id}` : null;
    const matchedRun =
      runByConvId.get(conv.id) ?? (threadKey ? runByThreadKey.get(threadKey) : null) ?? null;
    const runLiveActive =
      matchedRun !== null &&
      (matchedRun.status === "running" ||
        matchedRun.status === "pending" ||
        matchedRun.needsApproval ||
        matchedRun.needsInput);
    const threadLiveActive =
      matchedThread?.status === "attention" ||
      (!skippedScheduleConvIds.has(conv.id) &&
        (matchedThread?.status === "running" || matchedThread?.status === "waiting"));

    if (!threadLiveActive && !runLiveActive) {
      if (skippedScheduleConvIds.has(conv.id) || supersededScheduleConvIds.has(conv.id)) {
        continue;
      }
      if (isScheduleChildConversationId(conv.id)) {
        const schedTitleKey = `${bot.id}:${conv.title.trim().toLowerCase()}`;
        const latestForTitle = latestSchedConvByBotTitle.get(schedTitleKey);
        if (latestForTitle && latestForTitle.id !== conv.id) {
          continue;
        }
      }
    }

    if (matchedRun) {
      consumedRunKeys.add(matchedRun.key);
    }

    const botConversationCount = convCountByBotId.get(bot.id) ?? 1;
    const isMostRecentBotConv = latestConvIdByBotId.get(bot.id)?.id === conv.id;
    const botLiveStatuses = hasLiveStatusByBotId.get(bot.id);

    let status: BotRowStatusKind = matchedThread?.status ?? "idle";
    if (matchedRun) {
      status = pickHigherPriorityStatus(
        status,
        resolveScheduleRunStatus({
          run: matchedRun,
          localRunReadState,
          threadLastVisitedAtById,
        }),
      );
    }

    if (status === "idle" && isMostRecentBotConv) {
      if (bot.approvals > 0 && !botLiveStatuses?.has("attention")) {
        status = "attention";
      } else if (bot.running > 0 && !botLiveStatuses?.has("running")) {
        status = "running";
      } else if (bot.waiting > 0 && !botLiveStatuses?.has("waiting")) {
        status = "waiting";
      } else if (
        !matchedThread &&
        !botLiveStatuses?.has("unread") &&
        isBotCompletionUnread(bot, localBotReadState?.[bot.id])
      ) {
        status = "unread";
      }
    }

    if (
      !hasConversationActivity({
        conv,
        thread,
        status,
        bot,
        botConversationCount,
        hasMatchedRun: matchedRun !== null,
      })
    ) {
      continue;
    }

    const latestReply = resolveLatestReply({
      status,
      thread,
      conv,
      matchedRun,
      livePreviewByThreadKey,
      cachedMessagePreviewByThreadKey,
      bot,
      isMostRecentBotConv,
    });
    const isScheduled = isScheduleChildConversationId(conv.id) || matchedRun !== null;
    const createdAt =
      conv.createdAt ||
      matchedRun?.startedAt ||
      matchedRun?.scheduledAt ||
      thread?.createdAt ||
      conv.updatedAt;
    const lastActivityAt = resolveSessionActivityAt(
      conv,
      thread,
      latestReply.at,
      status,
      matchedRun,
    );
    const bucket = resolveBucket(status);

    pushIfMatching({
      id: `bot:${conv.id}`,
      sourceKind: isScheduled ? "schedule" : "bot",
      conversationId: conv.id,
      conversation: conv,
      botId: bot.id,
      bot,
      project: null,
      thread,
      scheduleRun: matchedRun,
      ownerName: bot.name,
      title: matchedRun?.scheduleTitle || pickCleanSessionTitle(conv, thread, bot.name),
      status,
      bucket,
      isScheduled,
      createdAt,
      lastActivityAt,
      latestReplyText: latestReply.text,
      latestReplyRole: latestReply.role,
      latestReplyAt: latestReply.at,
    });
  }

  // 2. Project threads (and host scheduled task threads).
  for (const thread of threads) {
    if (environmentId !== null && thread.environmentId !== environmentId) continue;
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.sidebarHidden === true ||
      !isListedThread(thread)
    ) {
      continue;
    }

    const threadKey = `${thread.environmentId}:${thread.id}`;
    if (botThreadKeys.has(threadKey) || extractBotConversationIdFromThread(thread) !== null) {
      continue;
    }
    if (isBotvisInternalThread(thread)) {
      continue;
    }

    const project = projectsByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    if (project?.archivedAt != null) {
      continue;
    }

    const matchedRun = runByThreadKey.get(threadKey) ?? null;
    if (matchedRun) {
      consumedRunKeys.add(matchedRun.key);
    }

    const localLastVisitedAt = threadLastVisitedAtById?.[threadKey];
    let status = resolveProjectThreadStatus({ thread, nowMs, localLastVisitedAt });
    if (
      supersededScheduleThreadKeys.has(threadKey) &&
      status !== "running" &&
      status !== "waiting" &&
      status !== "attention"
    ) {
      continue;
    }
    if (matchedRun) {
      status = pickHigherPriorityStatus(
        status,
        resolveScheduleRunStatus({
          run: matchedRun,
          localRunReadState,
          threadLastVisitedAtById,
        }),
      );
    }

    const hasActivity =
      status !== "idle" ||
      matchedRun !== null ||
      thread.visibleItemCount > 0 ||
      thread.latestRun !== null ||
      thread.source.latestVisibleMessage !== null;
    if (!hasActivity) continue;

    const latestReply = resolveProjectThreadLatestReply({
      status,
      thread,
      matchedRun,
      livePreviewByThreadKey,
      cachedMessagePreviewByThreadKey,
    });
    const isScheduled = matchedRun !== null;
    const ownerName =
      project?.title?.trim() || matchedRun?.ownerName || thread.title.trim() || "Project";
    const title = matchedRun?.scheduleTitle || thread.title.trim() || ownerName;
    const createdAt =
      thread.createdAt || matchedRun?.startedAt || matchedRun?.scheduledAt || thread.updatedAt;
    const lastActivityAt = resolveProjectThreadActivityAt(
      thread,
      latestReply.at,
      status,
      matchedRun,
    );
    const bucket = resolveBucket(status);

    pushIfMatching({
      id: `project:${threadKey}`,
      sourceKind: isScheduled ? "schedule" : "project",
      conversationId: null,
      conversation: null,
      botId: null,
      bot: null,
      project,
      thread,
      scheduleRun: matchedRun,
      ownerName,
      title,
      status,
      bucket,
      isScheduled,
      createdAt,
      lastActivityAt,
      latestReplyText: latestReply.text,
      latestReplyRole: latestReply.role,
      latestReplyAt: latestReply.at,
    });
  }

  // 3. Standalone scheduled task runs (active + latest finished per schedule).
  for (const run of activeOrLatestRuns) {
    if (consumedRunKeys.has(run.key)) continue;

    const bot = run.botId ? (botById.get(run.botId) ?? null) : null;
    const status = resolveScheduleRunStatus({
      run,
      localRunReadState,
      threadLastVisitedAtById,
    });
    const createdAt = run.startedAt ?? run.scheduledAt;
    const lastActivityAt = getTaskRunActivityAt(run);
    const previewText = formatBotPreviewText(run.error ?? run.summary);
    const ownerName = bot?.name ?? run.ownerName ?? run.scheduleTitle;
    const bucket = resolveBucket(status);

    pushIfMatching({
      id: `schedule:${run.key}`,
      sourceKind: "schedule",
      conversationId: run.conversationId,
      conversation: null,
      botId: bot?.id ?? run.botId,
      bot,
      project: null,
      thread: null,
      scheduleRun: run,
      ownerName,
      title: run.scheduleTitle,
      status,
      bucket,
      isScheduled: true,
      createdAt,
      lastActivityAt,
      latestReplyText: previewText,
      latestReplyRole: previewText ? "assistant" : null,
      latestReplyAt: previewText ? lastActivityAt : null,
    });
  }

  unreadItems.sort(compareSessionsWithinBucket);
  processingItems.sort(compareSessionsWithinBucket);
  allReadItems.sort(compareSessionsWithinBucket);

  const cutoffMs =
    recentWindowDays !== null && recentWindowDays > 0 ? nowMs - recentWindowDays * DAY_MS : null;
  const recentReadItems =
    cutoffMs === null
      ? allReadItems
      : allReadItems.filter((item) => {
          const activityMs = parseTimestampMs(item.lastActivityAt);
          if (!Number.isFinite(activityMs)) return true;
          return activityMs >= cutoffMs;
        });

  const normalizedReadLimit = Math.max(0, readLimit);
  const visibleReadItems = recentReadItems.slice(0, normalizedReadLimit);
  const hiddenReadCount = Math.max(0, allReadItems.length - visibleReadItems.length);

  const items = [...unreadItems, ...processingItems, ...visibleReadItems];

  let attentionCount = 0;
  let unreadOnlyCount = 0;
  let runningCount = 0;
  let waitingCount = 0;
  let botSourceCount = 0;
  let projectSourceCount = 0;
  let scheduleSourceCount = 0;
  for (const item of items) {
    if (item.status === "attention") attentionCount += 1;
    else if (item.status === "unread") unreadOnlyCount += 1;
    else if (item.status === "running") runningCount += 1;
    else if (item.status === "waiting") waitingCount += 1;

    if (item.sourceKind === "bot") botSourceCount += 1;
    else if (item.sourceKind === "project") projectSourceCount += 1;
    else if (item.sourceKind === "schedule") scheduleSourceCount += 1;
  }

  return {
    items,
    unreadItems,
    processingItems,
    readItems: visibleReadItems,
    recentReadItems,
    hiddenReadCount,
    totalUnreadCount: unreadItems.length,
    totalProcessingCount: processingItems.length,
    badgeCount: unreadItems.length + processingItems.length,
    attentionCount,
    unreadOnlyCount,
    runningCount,
    waitingCount,
    sourceCounts: {
      bot: botSourceCount,
      project: projectSourceCount,
      schedule: scheduleSourceCount,
    },
  };
}

/**
 * Matches PC `RecentSessionsPanel`: the inline sidebar/header disclosure shows only
 * active sessions (unread/attention first, then processing), keeping read history in
 * the dedicated history sheet.
 */
export function resolveMobileRecentSessionRows(
  model: Pick<MobileAllBotSessionsModel, "unreadItems" | "processingItems">,
): MobileAllBotSessionItem[] {
  return [...model.unreadItems, ...model.processingItems];
}

export interface MobileMarkAllUnreadSessionsPlan {
  readonly count: number;
  readonly botReads: ReadonlyArray<{
    readonly botId: string;
    readonly readAt: string;
  }>;
  readonly threadVisits: ReadonlyArray<{
    readonly environmentId: string;
    readonly threadId: string;
    readonly visitedAt: string;
  }>;
  readonly scheduleRuns: ReadonlyArray<MobileScheduleRunItem>;
}

function resolveLaterIso(
  nowMs: number,
  ...candidates: ReadonlyArray<string | null | undefined>
): string {
  let maxMs = nowMs;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseTimestampMs(candidate);
    if (Number.isFinite(parsed) && parsed > maxMs) {
      maxMs = parsed;
    }
  }
  return new Date(maxMs).toISOString();
}

/**
 * Mirrors PC `buildMarkAllUnreadSessionsPlan`: clears only `status === "unread"` items while
 * preserving actionable `attention` (approvals/input) and active `running`/`waiting` items.
 */
export function buildMobileMarkAllUnreadSessionsPlan(
  unreadItems: ReadonlyArray<MobileAllBotSessionItem>,
  nowMs: number = Date.now(),
): MobileMarkAllUnreadSessionsPlan {
  const botReadAtById = new Map<string, string>();
  const threadVisitByKey = new Map<
    string,
    { readonly environmentId: string; readonly threadId: string; readonly visitedAt: string }
  >();
  const scheduleRunByKey = new Map<string, MobileScheduleRunItem>();
  let count = 0;

  for (const item of unreadItems) {
    if (item.status !== "unread") continue;
    count += 1;

    const readAt = resolveLaterIso(
      nowMs,
      item.lastActivityAt,
      item.bot?.lastCompletedAt,
      item.thread?.latestRun?.completedAt,
      item.thread?.updatedAt,
    );

    if (item.botId) {
      const prev = botReadAtById.get(item.botId);
      botReadAtById.set(item.botId, resolveLaterIso(nowMs, prev, readAt));
    }

    if (item.thread) {
      const key = `${item.thread.environmentId}:${item.thread.id}`;
      const prev = threadVisitByKey.get(key);
      threadVisitByKey.set(key, {
        environmentId: item.thread.environmentId,
        threadId: item.thread.id,
        visitedAt: resolveLaterIso(nowMs, prev?.visitedAt, readAt),
      });
    }

    if (item.scheduleRun && !scheduleRunByKey.has(item.scheduleRun.key)) {
      scheduleRunByKey.set(item.scheduleRun.key, item.scheduleRun);
    }
  }

  return {
    count,
    botReads: Array.from(botReadAtById, ([botId, readAt]) => ({ botId, readAt })),
    threadVisits: Array.from(threadVisitByKey.values()),
    scheduleRuns: Array.from(scheduleRunByKey.values()),
  };
}

export function resolveMobileAllSessionsPinnedStatus(
  model: Pick<
    MobileAllBotSessionsModel,
    "attentionCount" | "unreadOnlyCount" | "runningCount" | "waitingCount"
  >,
): BotRowStatus {
  if (model.attentionCount > 0) {
    return {
      kind: "attention",
      count: model.attentionCount,
      characterState: "attention",
    };
  }
  if (model.unreadOnlyCount > 0) {
    return {
      kind: "unread",
      count: model.unreadOnlyCount,
      characterState: "idle",
    };
  }
  if (model.runningCount > 0) {
    return {
      kind: "running",
      count: model.runningCount,
      characterState: "working",
    };
  }
  if (model.waitingCount > 0) {
    return {
      kind: "waiting",
      count: model.waitingCount,
      characterState: "waiting",
    };
  }
  return {
    kind: "idle",
    count: 0,
    characterState: "idle",
  };
}

/**
 * Mirrors PC `RecentSessions`: when the Mark-All-Read button is visible (with its own unread count
 * badge) and the top status is `unread`, hide the redundant unread pill and fall through to the
 * next active status (e.g. `running` / `waiting` / `idle`).
 */
export function resolveMobileRecentSessionsHeaderStatus(
  model: Pick<
    MobileAllBotSessionsModel,
    "attentionCount" | "unreadOnlyCount" | "runningCount" | "waitingCount"
  >,
  showMarkAllRead: boolean,
): BotRowStatus {
  const pinned = resolveMobileAllSessionsPinnedStatus(model);
  if (showMarkAllRead && pinned.kind === "unread") {
    return resolveMobileAllSessionsPinnedStatus({
      ...model,
      unreadOnlyCount: 0,
    });
  }
  return pinned;
}
