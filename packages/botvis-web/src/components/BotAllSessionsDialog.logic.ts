import type { Conversation } from "@botvis/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  buildProjectLookup,
  isBotvisInternalThread,
  isListedThread,
  isThreadClaimed,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "@t3tools/client-runtime/state/workspace-badges";
import {
  getTaskRunActivityAt,
  isTaskRunSilenced,
  isTaskRunUnread,
  type TaskRunLocalReadOverride,
} from "@t3tools/client-runtime/state/task-run-badges";

import type { BotRosterItem } from "../api.ts";
import type { BotLocalReadOverride } from "../context/BotvisContext.tsx";
import { DEFAULT_CONVERSATION_ID, isScheduleChildConversationId } from "../hubSelection.ts";
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
import { isThreadStatusRunning, isThreadStatusWaiting } from "./botLiveStatus.logic.ts";
import {
  type BotSidebarStatusKind,
  type BotSidebarStatusSummary,
  type BotvisTextTranslator,
  formatSidebarPreviewText,
  isBotCompletionUnread,
} from "./BotvisSidebarSection.logic.ts";
import type { SidebarTaskRunItem } from "./BotvisTasksSidebarSection.logic.ts";

export const ALL_SESSIONS_READ_LIMIT = 7;
export const ALL_SESSIONS_RECENT_WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

export type AllBotSessionBucket = "unread" | "processing" | "read";
export type AllSessionSourceKind = "bot" | "project" | "schedule";

export interface AllBotSessionItem {
  readonly id: string;
  readonly sourceKind: AllSessionSourceKind;
  readonly conversationId: string | null;
  readonly conversation: Conversation | null;
  readonly botId: string | null;
  readonly bot: BotRosterItem | null;
  readonly project: EnvironmentProject | null;
  readonly thread: EnvironmentThreadShell | null;
  readonly taskRun: SidebarTaskRunItem | null;
  readonly ownerName: string;
  readonly title: string;
  readonly status: BotSidebarStatusKind;
  readonly needsConfirmation?: boolean | undefined;
  readonly bucket: AllBotSessionBucket;
  readonly isCurrent: boolean;
  readonly isScheduled: boolean;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  readonly latestReplyText: string | null;
  readonly latestReplyRole: "assistant" | "user" | "system" | null;
  readonly latestReplyAt: string | null;
}

export interface AllSessionsSourceCounts {
  readonly bot: number;
  readonly project: number;
  readonly schedule: number;
}

export interface AllBotSessionsModel {
  readonly items: ReadonlyArray<AllBotSessionItem>;
  readonly unreadItems: ReadonlyArray<AllBotSessionItem>;
  readonly processingItems: ReadonlyArray<AllBotSessionItem>;
  readonly readItems: ReadonlyArray<AllBotSessionItem>;
  readonly recentReadItems: ReadonlyArray<AllBotSessionItem>;
  readonly hiddenReadCount: number;
  readonly totalUnreadCount: number;
  readonly totalProcessingCount: number;
  readonly badgeCount: number;
  readonly attentionCount: number;
  readonly unreadOnlyCount: number;
  readonly runningCount: number;
  readonly waitingCount: number;
  readonly sourceCounts: AllSessionsSourceCounts;
}

// Keep rows stable while the pointer is inside the list (`holdNonCurrentRead`); once it
// leaves, drop non-current read rows and sort all unread/attention sessions to the top
// ahead of processing sessions and any currently viewed read row.
export function resolveRecentSessionRows(
  model: Pick<AllBotSessionsModel, "unreadItems" | "processingItems" | "recentReadItems">,
  previousIds: readonly string[],
  options?: { readonly holdNonCurrentRead?: boolean | undefined },
): AllBotSessionItem[] {
  const active = [...model.unreadItems, ...model.processingItems];
  if (previousIds.length === 0) return active;

  const holdNonCurrentRead = options?.holdNonCurrentRead === true;
  const previous = new Set(previousIds);

  if (!holdNonCurrentRead) {
    const activeIds = new Set(active.map((item) => item.id));
    const currentRead = model.recentReadItems.filter(
      (item) => previous.has(item.id) && item.isCurrent && !activeIds.has(item.id),
    );
    return [...active, ...currentRead];
  }

  const byId = new Map(active.map((item) => [item.id, item]));
  for (const item of model.recentReadItems) {
    if (previous.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  const rows: AllBotSessionItem[] = [];
  for (const id of previousIds) {
    const item = byId.get(id);
    if (item) rows.push(item);
  }
  for (const item of active) {
    if (!previous.has(item.id)) rows.push(item);
  }
  return rows;
}

export interface HydratedSessionReply {
  readonly text: string;
  readonly role: "assistant" | "user" | "system" | null;
  readonly at: string | null;
}

export interface BuildAllBotSessionsModelInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects?: ReadonlyArray<EnvironmentProject> | undefined;
  readonly claimedThreadKeys?: ReadonlySet<string> | undefined;
  readonly taskRuns?: ReadonlyArray<SidebarTaskRunItem> | undefined;
  readonly localRunReadState?: Readonly<Record<string, TaskRunLocalReadOverride>> | undefined;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
  readonly hydratedReplyByConversationId?:
    | Readonly<Record<string, HydratedSessionReply | null>>
    | undefined;
  readonly peekedReplyByThreadKey?:
    | Readonly<Record<string, HydratedSessionReply | null>>
    | undefined;
  readonly threadLastVisitedAtById?: Readonly<Record<string, string>> | undefined;
  readonly localBotReadState?: Readonly<Record<string, BotLocalReadOverride>> | undefined;
  readonly activeConversationId?: string | null | undefined;
  readonly activeThreadKey?: string | null | undefined;
  readonly nowMs?: number | undefined;
  readonly readLimit?: number | undefined;
  readonly recentWindowDays?: number | null | undefined;
}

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

function isListedBotHostThread(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true
  );
}

const THREAD_STATUS_PRIORITY: Readonly<Record<BotSidebarStatusKind, number>> = {
  idle: 0,
  unread: 1,
  waiting: 2,
  running: 3,
  attention: 4,
};

const BUCKET_ORDER: Readonly<Record<AllBotSessionBucket, number>> = {
  unread: 0,
  processing: 1,
  read: 2,
};

const STATUS_WITHIN_BUCKET_ORDER: Readonly<Record<BotSidebarStatusKind, number>> = {
  attention: 0,
  unread: 1,
  running: 0,
  waiting: 1,
  idle: 0,
};

function resolveBucket(status: BotSidebarStatusKind): AllBotSessionBucket {
  if (status === "attention" || status === "unread") return "unread";
  if (status === "running" || status === "waiting") return "processing";
  return "read";
}

function pickHigherPriorityStatus(
  a: BotSidebarStatusKind,
  b: BotSidebarStatusKind,
): BotSidebarStatusKind {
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
  readonly convId: string;
  readonly activeConversationId: string | null;
  readonly localLastVisitedAt: string | undefined;
  readonly localBotOverride: BotLocalReadOverride | undefined;
}): BotSidebarStatusKind {
  const { thread, bot, convId, activeConversationId, localLastVisitedAt, localBotOverride } = input;
  const runtimeStatus = thread.runtime?.status ?? null;

  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  ) {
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
  if (convId === activeConversationId) {
    return "idle";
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

  const effectiveVisitedMs = resolveEffectiveVisitedMs(thread, localLastVisitedAt);
  if (Number.isFinite(effectiveVisitedMs)) {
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
  readonly isCurrent: boolean;
  readonly nowMs: number;
  readonly localLastVisitedAt: string | undefined;
}): BotSidebarStatusKind {
  const { thread, isCurrent, nowMs, localLastVisitedAt } = input;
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
  if (isCurrent) {
    return "idle";
  }

  const badge = resolveProjectThreadBadge(thread, nowMs, localLastVisitedAt);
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
  readonly run: SidebarTaskRunItem;
  readonly isCurrent: boolean;
  readonly localRunReadState: Readonly<Record<string, TaskRunLocalReadOverride>> | undefined;
  readonly threadLastVisitedAtById: Readonly<Record<string, string>> | undefined;
}): BotSidebarStatusKind {
  const { run, isCurrent, localRunReadState, threadLastVisitedAtById } = input;
  if (run.needsApproval || run.needsInput) {
    return "attention";
  }
  if (run.status === "running") {
    return "running";
  }
  if (run.status === "pending") {
    return "waiting";
  }
  if (isCurrent) {
    return "idle";
  }
  const threadKey =
    run.environmentId && run.threadId ? `${run.environmentId}:${run.threadId}` : null;
  const unread = isTaskRunUnread(run, {
    localOverride: localRunReadState?.[run.key] ?? null,
    localThreadLastVisitedAt: threadKey ? (threadLastVisitedAtById?.[threadKey] ?? null) : null,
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

function resolveLatestReply(input: {
  readonly status: BotSidebarStatusKind;
  readonly thread: EnvironmentThreadShell | null;
  readonly conv: Conversation;
  readonly livePreviewByThreadKey: Readonly<Record<string, string | null>> | undefined;
  readonly hydratedReply: HydratedSessionReply | null | undefined;
  readonly peekedReply: HydratedSessionReply | null | undefined;
  readonly matchedRun: SidebarTaskRunItem | null;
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
    livePreviewByThreadKey,
    hydratedReply,
    peekedReply,
    matchedRun,
    bot,
    isMostRecentBotConv,
  } = input;
  const visibleMessage = thread?.source.latestVisibleMessage ?? null;
  const visibleText = formatSidebarPreviewText(visibleMessage?.text);
  const visibleRole = normalizeMessageRole(visibleMessage?.role);
  const visibleAt =
    typeof visibleMessage?.updatedAt === "string"
      ? visibleMessage.updatedAt
      : visibleMessage?.updatedAt != null
        ? String(visibleMessage.updatedAt)
        : null;

  if (status === "running" && thread) {
    const threadKey = `${thread.environmentId}:${thread.id}`;
    const liveStep = formatSidebarPreviewText(livePreviewByThreadKey?.[threadKey]);
    if (liveStep) {
      return {
        text: liveStep,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
    const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);
    if (startingLabel) {
      return {
        text: startingLabel,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
  }

  if (visibleText) {
    return {
      text: visibleText,
      role: visibleRole,
      at: visibleAt ?? thread?.latestRun?.completedAt ?? thread?.updatedAt ?? conv.updatedAt,
    };
  }

  const peekedText = formatSidebarPreviewText(peekedReply?.text);
  if (peekedText) {
    return {
      text: peekedText,
      role: peekedReply?.role ?? "assistant",
      at: peekedReply?.at ?? thread?.latestRun?.completedAt ?? conv.lastMessageAt ?? conv.updatedAt,
    };
  }

  const hydratedText = formatSidebarPreviewText(hydratedReply?.text);
  if (hydratedText) {
    return {
      text: hydratedText,
      role: hydratedReply?.role ?? "assistant",
      at: hydratedReply?.at ?? conv.lastMessageAt ?? conv.updatedAt,
    };
  }

  const serverConvPreview = formatSidebarPreviewText(conv.lastMessagePreview);
  if (serverConvPreview) {
    return {
      text: serverConvPreview,
      role: normalizeMessageRole(conv.lastMessageRole) ?? "assistant",
      at: conv.lastMessageAt ?? conv.updatedAt,
    };
  }

  const runPreview = formatSidebarPreviewText(matchedRun?.error ?? matchedRun?.summary);
  if (runPreview) {
    return {
      text: runPreview,
      role: "assistant",
      at: matchedRun ? getTaskRunActivityAt(matchedRun) : conv.updatedAt,
    };
  }

  const compacted = formatSidebarPreviewText(conv.compactedSummary);
  if (compacted) {
    return { text: compacted, role: "assistant", at: conv.updatedAt };
  }

  if (isMostRecentBotConv) {
    const botPreview = formatSidebarPreviewText(bot.lastMessagePreview);
    if (botPreview) {
      return { text: botPreview, role: "assistant", at: bot.lastMessageAt ?? conv.updatedAt };
    }
  }

  return { text: null, role: null, at: null };
}

function resolveProjectThreadLatestReply(input: {
  readonly status: BotSidebarStatusKind;
  readonly thread: EnvironmentThreadShell;
  readonly livePreviewByThreadKey: Readonly<Record<string, string | null>> | undefined;
  readonly peekedReply: HydratedSessionReply | null | undefined;
  readonly matchedRun: SidebarTaskRunItem | null;
}): {
  readonly text: string | null;
  readonly role: "assistant" | "user" | "system" | null;
  readonly at: string | null;
} {
  const { status, thread, livePreviewByThreadKey, peekedReply, matchedRun } = input;
  const threadKey = `${thread.environmentId}:${thread.id}`;

  if (status === "running") {
    const liveStep = formatSidebarPreviewText(livePreviewByThreadKey?.[threadKey]);
    if (liveStep) {
      return {
        text: liveStep,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
    const startingLabel = formatSidebarPreviewText(thread.latestRun?.providerStartingLabel);
    if (startingLabel) {
      return {
        text: startingLabel,
        role: "assistant",
        at: thread.runtime?.updatedAt ?? thread.updatedAt,
      };
    }
  }

  const visibleMessage = thread.source.latestVisibleMessage ?? null;
  const visibleText = formatSidebarPreviewText(visibleMessage?.text);
  if (visibleText) {
    const visibleAt =
      typeof visibleMessage?.updatedAt === "string"
        ? visibleMessage.updatedAt
        : visibleMessage?.updatedAt != null
          ? String(visibleMessage.updatedAt)
          : null;
    return {
      text: visibleText,
      role: normalizeMessageRole(visibleMessage?.role),
      at: visibleAt ?? thread.latestRun?.completedAt ?? thread.updatedAt,
    };
  }

  const peekedText = formatSidebarPreviewText(peekedReply?.text);
  if (peekedText) {
    return {
      text: peekedText,
      role: peekedReply?.role ?? "assistant",
      at: peekedReply?.at ?? thread.latestRun?.completedAt ?? thread.updatedAt,
    };
  }

  const runPreview = formatSidebarPreviewText(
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
  readonly status: BotSidebarStatusKind;
  readonly isCurrent: boolean;
  readonly bot: BotRosterItem;
  readonly botConversationCount: number;
  readonly hasMatchedRun: boolean;
}): boolean {
  const { conv, thread, status, isCurrent, bot, botConversationCount, hasMatchedRun } = input;
  if (status !== "idle" || isCurrent || hasMatchedRun) return true;
  if (thread) {
    return (
      thread.visibleItemCount > 0 ||
      thread.source.latestVisibleMessage !== null ||
      thread.latestRun !== null
    );
  }
  if (conv.compactedSummary?.trim()) return true;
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
  status: BotSidebarStatusKind,
  matchedRun: SidebarTaskRunItem | null,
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
  status: BotSidebarStatusKind,
  matchedRun: SidebarTaskRunItem | null,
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

function compareSessionsWithinBucket(a: AllBotSessionItem, b: AllBotSessionItem): number {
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

/**
 * Builds the unified "Recent Sessions" model across Bots, Projects, and Scheduled Tasks:
 * 1. Unread / needs-attention sessions first.
 * 2. Processing (running / waiting) sessions second.
 * 3. Recently read sessions last, constrained to the recent time window and capped at 7 items.
 */
export function buildAllBotSessionsModel(
  input: BuildAllBotSessionsModelInput,
): AllBotSessionsModel {
  const {
    bots,
    conversations,
    threads,
    projects = [],
    claimedThreadKeys,
    taskRuns = [],
    localRunReadState,
    livePreviewByThreadKey,
    hydratedReplyByConversationId,
    peekedReplyByThreadKey,
    threadLastVisitedAtById,
    localBotReadState,
    activeConversationId = null,
    activeThreadKey = null,
    readLimit = ALL_SESSIONS_READ_LIMIT,
    recentWindowDays = ALL_SESSIONS_RECENT_WINDOW_DAYS,
  } = input;
  const nowMs = input.nowMs ?? Date.now();

  const botById = new Map<string, BotRosterItem>();
  for (const bot of bots) {
    if (bot.enabled === false) continue;
    botById.set(bot.id, bot);
  }
  const projectsByKey = buildProjectLookup(projects);

  // Collapse recurring scheduled runs so each schedule contributes its active runs
  // plus at most its single latest finished run (preventing hundreds of historical cron
  // logs from drowning out active Bot and Project sessions).
  const activeOrLatestTaskRuns: SidebarTaskRunItem[] = [];
  const latestFinishedByScheduleKey = new Map<
    string,
    { readonly run: SidebarTaskRunItem; readonly ms: number }
  >();
  const keptTaskRunKeys = new Set<string>();
  const supersededScheduleConvIds = new Set<string>();
  const supersededScheduleThreadKeys = new Set<string>();
  const skippedScheduleConvIds = new Set<string>();
  for (const conv of conversations) {
    if (conv.silent === true) {
      skippedScheduleConvIds.add(conv.id);
    }
  }

  for (const run of taskRuns) {
    if (
      run.status === "running" ||
      run.status === "pending" ||
      run.needsApproval ||
      run.needsInput
    ) {
      if (run.conversationId) skippedScheduleConvIds.delete(run.conversationId);
      if (run.rootTaskId) skippedScheduleConvIds.delete(`conv_sched_${run.rootTaskId}`);
      if (run.occurrenceId) skippedScheduleConvIds.delete(`conv_sched_occ_${run.occurrenceId}`);
      activeOrLatestTaskRuns.push(run);
      keptTaskRunKeys.add(run.key);
      continue;
    }
    if (run.status === "skipped" || isTaskRunSilenced(run)) {
      if (run.conversationId) skippedScheduleConvIds.add(run.conversationId);
      if (run.rootTaskId) skippedScheduleConvIds.add(`conv_sched_${run.rootTaskId}`);
      if (run.occurrenceId) skippedScheduleConvIds.add(`conv_sched_occ_${run.occurrenceId}`);
      if (run.threadId && run.environmentId) {
        supersededScheduleThreadKeys.add(`${run.environmentId}:${run.threadId}`);
      }
      continue;
    }
    if (run.conversationId) skippedScheduleConvIds.delete(run.conversationId);
    if (run.rootTaskId) skippedScheduleConvIds.delete(`conv_sched_${run.rootTaskId}`);
    if (run.occurrenceId) skippedScheduleConvIds.delete(`conv_sched_occ_${run.occurrenceId}`);
    const scheduleKey = `${run.source}:${run.environmentId ?? ""}:${run.scheduleId}`;
    const activityMs = parseTimestampMs(getTaskRunActivityAt(run));
    const normalizedMs = Number.isFinite(activityMs) ? activityMs : 0;
    const prev = latestFinishedByScheduleKey.get(scheduleKey);
    if (!prev || normalizedMs > prev.ms) {
      latestFinishedByScheduleKey.set(scheduleKey, { run, ms: normalizedMs });
    }
  }
  for (const entry of latestFinishedByScheduleKey.values()) {
    activeOrLatestTaskRuns.push(entry.run);
    keptTaskRunKeys.add(entry.run.key);
  }
  for (const run of taskRuns) {
    if (run.status === "skipped" || isTaskRunSilenced(run) || keptTaskRunKeys.has(run.key)) {
      continue;
    }
    if (run.conversationId) supersededScheduleConvIds.add(run.conversationId);
    if (run.threadId && run.environmentId) {
      supersededScheduleThreadKeys.add(`${run.environmentId}:${run.threadId}`);
    }
  }

  // Index collapsed scheduled task runs by conversationId and threadKey for deduplication.
  const taskRunByConvId = new Map<string, SidebarTaskRunItem>();
  const taskRunByThreadKey = new Map<string, SidebarTaskRunItem>();
  const consumedTaskRunKeys = new Set<string>();

  const registerBestRun = (
    map: Map<string, SidebarTaskRunItem>,
    key: string,
    run: SidebarTaskRunItem,
  ) => {
    const existing = map.get(key);
    if (!existing) {
      map.set(key, run);
      return;
    }
    const existingStatus = resolveScheduleRunStatus({
      run: existing,
      isCurrent: false,
      localRunReadState,
      threadLastVisitedAtById,
    });
    const nextStatus = resolveScheduleRunStatus({
      run,
      isCurrent: false,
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

  for (const run of activeOrLatestTaskRuns) {
    if (run.conversationId) {
      registerBestRun(taskRunByConvId, run.conversationId, run);
    }
    if (run.threadId && run.environmentId) {
      registerBestRun(taskRunByThreadKey, `${run.environmentId}:${run.threadId}`, run);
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
      readonly status: BotSidebarStatusKind;
      readonly updatedMs: number;
    }
  >();

  const convById = new Map(activeConversations.map((conv) => [conv.id, conv] as const));
  const botThreadKeys = new Set<string>();

  for (const thread of threads) {
    if (!isListedBotHostThread(thread)) continue;
    const convId = conversationIdForHostThread(thread);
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
      convId,
      activeConversationId,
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

  const hasLiveStatusByBotId = new Map<string, Set<BotSidebarStatusKind>>();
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

  const unreadItems: AllBotSessionItem[] = [];
  const processingItems: AllBotSessionItem[] = [];
  const allReadItems: AllBotSessionItem[] = [];

  const pushItem = (item: AllBotSessionItem) => {
    if (item.bucket === "unread") {
      unreadItems.push(item);
    } else if (item.bucket === "processing") {
      processingItems.push(item);
    } else {
      allReadItems.push(item);
    }
  };

  // 1. Bot conversations (including Bot scheduled child conversations).
  // For recurring scheduled child conversations without a taskRun record, keep only the
  // freshest conversation per (botId, title) so historical cron children do not flood Unread.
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
    const isCurrent = activeConversationId !== null && conv.id === activeConversationId;
    const matchedRun =
      taskRunByConvId.get(conv.id) ??
      (threadKey ? taskRunByThreadKey.get(threadKey) : null) ??
      null;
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

    if (!isCurrent && !threadLiveActive && !runLiveActive) {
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
      consumedTaskRunKeys.add(matchedRun.key);
    }

    const botConversationCount = convCountByBotId.get(bot.id) ?? 1;
    const isMostRecentBotConv = latestConvIdByBotId.get(bot.id)?.id === conv.id;
    const botLiveStatuses = hasLiveStatusByBotId.get(bot.id);

    let status: BotSidebarStatusKind = matchedThread?.status ?? "idle";
    if (matchedRun) {
      const runStatus = resolveScheduleRunStatus({
        run: matchedRun,
        isCurrent,
        localRunReadState,
        threadLastVisitedAtById,
      });
      status = pickHigherPriorityStatus(status, runStatus);
    }

    const hasPendingConfirmation =
      bot.pendingConfirmationConversationIds?.includes(conv.id) === true ||
      (isMostRecentBotConv &&
        (bot.pendingConfirmations ?? 0) > 0 &&
        !(
          bot.pendingConfirmationConversationIds &&
          bot.pendingConfirmationConversationIds.length > 0
        ));
    if (hasPendingConfirmation) {
      status = pickHigherPriorityStatus(status, "attention");
    }

    if (status === "idle" && isMostRecentBotConv) {
      if (
        (bot.approvals > 0 || (bot.pendingConfirmations ?? 0) > 0) &&
        !botLiveStatuses?.has("attention")
      ) {
        status = "attention";
      } else if (bot.running > 0 && !botLiveStatuses?.has("running")) {
        status = "running";
      } else if (bot.waiting > 0 && !botLiveStatuses?.has("waiting")) {
        status = "waiting";
      } else if (
        !matchedThread &&
        !isCurrent &&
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
        isCurrent,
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
      livePreviewByThreadKey,
      hydratedReply: hydratedReplyByConversationId?.[conv.id],
      peekedReply: threadKey ? peekedReplyByThreadKey?.[threadKey] : undefined,
      matchedRun,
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

    pushItem({
      id: `bot:${conv.id}`,
      sourceKind: isScheduled ? "schedule" : "bot",
      conversationId: conv.id,
      conversation: conv,
      botId: bot.id,
      bot,
      project: null,
      thread,
      taskRun: matchedRun,
      ownerName: bot.name,
      title: matchedRun?.scheduleName || pickCleanSessionTitle(conv, thread, bot.name),
      status,
      ...(hasPendingConfirmation ? { needsConfirmation: true } : {}),
      bucket,
      isCurrent,
      isScheduled,
      createdAt,
      lastActivityAt,
      latestReplyText: latestReply.text,
      latestReplyRole: latestReply.role,
      latestReplyAt: latestReply.at,
    });
  }

  // 2. Project threads (including host scheduled task threads).
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.sidebarHidden === true ||
      !isListedThread(thread)
    ) {
      continue;
    }

    const threadKey = `${thread.environmentId}:${thread.id}`;
    if (botThreadKeys.has(threadKey) || conversationIdForHostThread(thread) !== null) {
      continue;
    }
    if (isBotvisInternalThread(thread)) {
      continue;
    }
    if (claimedThreadKeys && isThreadClaimed(claimedThreadKeys, thread.environmentId, threadKey)) {
      continue;
    }

    const project = projectsByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    if (project?.archivedAt != null) {
      continue;
    }

    const matchedRun = taskRunByThreadKey.get(threadKey) ?? null;
    if (matchedRun) {
      consumedTaskRunKeys.add(matchedRun.key);
    }

    const isCurrent = activeThreadKey !== null && activeThreadKey === threadKey;
    const localLastVisitedAt = threadLastVisitedAtById?.[threadKey];
    let status = resolveProjectThreadStatus({
      thread,
      isCurrent,
      nowMs,
      localLastVisitedAt,
    });
    if (
      supersededScheduleThreadKeys.has(threadKey) &&
      !isCurrent &&
      status !== "running" &&
      status !== "waiting" &&
      status !== "attention"
    ) {
      continue;
    }
    if (matchedRun) {
      const runStatus = resolveScheduleRunStatus({
        run: matchedRun,
        isCurrent,
        localRunReadState,
        threadLastVisitedAtById,
      });
      status = pickHigherPriorityStatus(status, runStatus);
    }

    const hasActivity =
      status !== "idle" ||
      isCurrent ||
      matchedRun !== null ||
      thread.visibleItemCount > 0 ||
      thread.latestRun !== null ||
      thread.source.latestVisibleMessage !== null;
    if (!hasActivity) {
      continue;
    }

    const latestReply = resolveProjectThreadLatestReply({
      status,
      thread,
      livePreviewByThreadKey,
      peekedReply: peekedReplyByThreadKey?.[threadKey],
      matchedRun,
    });
    const isScheduled = matchedRun !== null;
    const ownerName =
      project?.title?.trim() || matchedRun?.scheduleName || thread.title.trim() || "Project";
    const title = matchedRun?.scheduleName || thread.title.trim() || ownerName;
    const createdAt =
      thread.createdAt || matchedRun?.startedAt || matchedRun?.scheduledAt || thread.updatedAt;
    const lastActivityAt = resolveProjectThreadActivityAt(
      thread,
      latestReply.at,
      status,
      matchedRun,
    );
    const bucket = resolveBucket(status);

    pushItem({
      id: `project:${threadKey}`,
      sourceKind: isScheduled ? "schedule" : "project",
      conversationId: null,
      conversation: null,
      botId: null,
      bot: null,
      project,
      thread,
      taskRun: matchedRun,
      ownerName,
      title,
      status,
      bucket,
      isCurrent,
      isScheduled,
      createdAt,
      lastActivityAt,
      latestReplyText: latestReply.text,
      latestReplyRole: latestReply.role,
      latestReplyAt: latestReply.at,
    });
  }

  // 3. Standalone scheduled task runs (active + latest finished per schedule).
  for (const run of activeOrLatestTaskRuns) {
    if (consumedTaskRunKeys.has(run.key)) {
      continue;
    }
    const bot = run.botId ? (botById.get(run.botId) ?? null) : null;
    const status = resolveScheduleRunStatus({
      run,
      isCurrent: false,
      localRunReadState,
      threadLastVisitedAtById,
    });
    const createdAt = run.startedAt ?? run.scheduledAt;
    const lastActivityAt = getTaskRunActivityAt(run);
    const previewText = formatSidebarPreviewText(run.error ?? run.summary);
    const ownerName = bot?.name ?? run.botName ?? run.scheduleName;
    const bucket = resolveBucket(status);

    pushItem({
      id: `schedule:${run.key}`,
      sourceKind: "schedule",
      conversationId: run.conversationId,
      conversation: null,
      botId: bot?.id ?? run.botId,
      bot,
      project: null,
      thread: null,
      taskRun: run,
      ownerName,
      title: run.scheduleName,
      status,
      bucket,
      isCurrent: false,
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

  for (const item of items) {
    if (item.status === "attention") attentionCount += 1;
    else if (item.status === "unread") unreadOnlyCount += 1;
    else if (item.status === "running") runningCount += 1;
    else if (item.status === "waiting") waitingCount += 1;
  }

  const countSourceVisible = (kind: AllSessionSourceKind) =>
    unreadItems.filter((item) => item.sourceKind === kind).length +
    processingItems.filter((item) => item.sourceKind === kind).length +
    Math.min(
      normalizedReadLimit,
      recentReadItems.filter((item) => item.sourceKind === kind).length,
    );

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
      bot: countSourceVisible("bot"),
      project: countSourceVisible("project"),
      schedule: countSourceVisible("schedule"),
    },
  };
}

/**
 * Resolves the pinned sidebar tile status and count for "Recent Sessions",
 * matching the visual priority and label style of pinned Bot tiles.
 */
export function resolveAllSessionsPinnedStatus(
  model: Pick<
    AllBotSessionsModel,
    "attentionCount" | "unreadOnlyCount" | "runningCount" | "waitingCount"
  >,
  t: BotvisTextTranslator,
): BotSidebarStatusSummary {
  const parts: string[] = [];
  if (model.attentionCount > 0) {
    parts.push(t(`${model.attentionCount} pending`, `${model.attentionCount} 项待处理`));
  }
  if (model.unreadOnlyCount > 0) {
    parts.push(t(`${model.unreadOnlyCount} unread`, `${model.unreadOnlyCount} 条未读`));
  }
  if (model.runningCount > 0) {
    parts.push(t(`${model.runningCount} running`, `${model.runningCount} 个运行中`));
  }
  if (model.waitingCount > 0) {
    parts.push(t(`${model.waitingCount} waiting`, `${model.waitingCount} 个等待中`));
  }
  const fullLabel = parts.length > 0 ? parts.join(" · ") : null;

  if (model.attentionCount > 0) {
    return {
      kind: "attention",
      count: model.attentionCount,
      compactLabel: t(`${model.attentionCount} action`, `${model.attentionCount} 待处理`),
      fullLabel,
    };
  }
  if (model.unreadOnlyCount > 0) {
    return {
      kind: "unread",
      count: model.unreadOnlyCount,
      compactLabel: t(`${model.unreadOnlyCount} unread`, `${model.unreadOnlyCount} 未读`),
      fullLabel,
    };
  }
  if (model.runningCount > 0) {
    return {
      kind: "running",
      count: model.runningCount,
      compactLabel: t(`${model.runningCount} active`, `${model.runningCount} 运行中`),
      fullLabel,
    };
  }
  if (model.waitingCount > 0) {
    return {
      kind: "waiting",
      count: model.waitingCount,
      compactLabel: t(`${model.waitingCount} wait`, `${model.waitingCount} 等待中`),
      fullLabel,
    };
  }
  return {
    kind: "idle",
    count: 0,
    compactLabel: null,
    fullLabel: null,
  };
}
