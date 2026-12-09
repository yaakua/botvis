import type {
  EnvironmentThreadShell,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, OrchestrationV2TurnItem } from "@t3tools/contracts";

import type { BotMobileCharacterState } from "./BotvisMobileBotAvatar";
import { extractBotConversationIdFromThreadId } from "./projectIdentity";
import type { BotRosterItem, Conversation } from "./types";

export type BotLocalReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | { readonly mode: "unread"; readonly targetCompletedAt: string };

export type BotRowStatusKind = "running" | "waiting" | "attention" | "unread" | "idle";

export interface BotRowStatusCounts {
  readonly running?: number | undefined;
  readonly waiting?: number | undefined;
  readonly approvals?: number | undefined;
  readonly needsAction?: number | undefined;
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

/**
 * Strips basic markdown syntax and collapses whitespace for single-line Bot list previews,
 * matching PC's `formatSidebarPreviewText`.
 */
export function formatBotPreviewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function formatMeaningfulConversationTitle(
  rawTitle: string | null | undefined,
  botName: string,
): string | null {
  const formatted = formatBotPreviewText(rawTitle);
  if (!formatted) return null;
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

export function extractLatestThreadMessagePreview(
  messages?:
    | ReadonlyArray<{
        readonly role: string;
        readonly text: string;
      }>
    | undefined,
): string | null {
  if (!messages || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "system") continue;
    const formatted = formatBotPreviewText(msg.text);
    if (formatted) return formatted;
  }
  return null;
}

export interface MergeBotsWithLiveThreadsInput {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Pick<Conversation, "id" | "botId" | "title">>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly livePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
  readonly cachedMessagePreviewByThreadKey?: Readonly<Record<string, string | null>> | undefined;
}

interface LiveBotThreadAggregate {
  runningCount: number;
  waitingCount: number;
  attentionCount: number;
  bestRunningPreview: string | null;
  bestRunningSortMs: number;
  bestLatestPreview: string | null;
  bestLatestMessageAt: string | null;
  bestLatestMessageMs: number;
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
  } = input;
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
        bestLatestPreview: null,
        bestLatestMessageAt: null,
        bestLatestMessageMs: -Infinity,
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
    const convId = extractBotConversationIdFromThreadId(thread.id);
    if (!convId) continue;
    const botId = botIdByConvId.get(convId);
    if (!botId) continue;

    const agg = getOrCreate(botId);
    const runtimeStatus = thread.runtime?.status ?? null;
    const running = isThreadStatusRunning(runtimeStatus);
    const waiting = !running && isThreadStatusWaiting(runtimeStatus);
    const attention = thread.hasPendingApprovals || thread.hasPendingUserInput;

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
    const cachedMessageText = formatBotPreviewText(cachedMessagePreviewByThreadKey?.[threadKey]);
    const effectiveLatestText = latestVisibleText ?? cachedMessageText;

    if (running) {
      const liveTurnPreview = formatBotPreviewText(livePreviewByThreadKey?.[threadKey]);
      const startingLabel = formatBotPreviewText(thread.latestRun?.providerStartingLabel);
      const activityStartedMs = parseTimestampMs(thread.runtime?.activityStartedAt);
      const latestVisibleIsFreshAssistant =
        latestVisibleRole === "assistant" &&
        latestVisibleText !== null &&
        (Number.isNaN(activityStartedMs) ||
          Number.isNaN(updatedMs) ||
          updatedMs >= activityStartedMs);
      const botName = botNameById.get(botId) ?? "";
      const fallbackTitle = formatMeaningfulConversationTitle(thread.title, botName);
      const candidatePreview =
        liveTurnPreview ??
        startingLabel ??
        (latestVisibleIsFreshAssistant ? latestVisibleText : null) ??
        fallbackTitle;

      if (candidatePreview && sortMs >= agg.bestRunningSortMs) {
        agg.bestRunningPreview = candidatePreview;
        agg.bestRunningSortMs = sortMs;
      }
    }

    if (effectiveLatestText && sortMs >= agg.bestLatestMessageMs) {
      agg.bestLatestPreview = effectiveLatestText;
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
        ? (live.bestRunningPreview ?? bot.lastMessagePreview ?? live.bestLatestPreview ?? null)
        : liveHasNewerMessage && live.bestLatestPreview
          ? live.bestLatestPreview
          : (bot.lastMessagePreview ?? live.bestLatestPreview ?? null);
    const nextLastMessageAt = pickLaterIso(
      bot.lastMessageAt,
      live.bestLatestMessageAt ?? live.bestLatestUpdatedAt,
    );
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

  const localizedIntro = localizeDescription
    ? localizeDescription(bot.chatIntro ?? undefined)
    : (bot.chatIntro ?? "");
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
    "running" | "waiting" | "lastCompletedAt" | "lastReadAt" | "hasUnreadCompletion"
  >,
  localOverride?: BotLocalReadOverride | null,
): boolean {
  if (bot.running > 0 || bot.waiting > 0 || !bot.lastCompletedAt) {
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
 * Resolves the highest-priority status for a bot row matching PC's precedence:
 * `running` > `waiting` > `attention` > `unread` > `idle`.
 */
export function resolveBotRowStatus(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "approvals"
    | "needsAction"
    | "lastCompletedAt"
    | "lastReadAt"
    | "hasUnreadCompletion"
  >,
  counts?: BotRowStatusCounts | null,
  isUnread?: boolean,
): BotRowStatus {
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

  const approvals = Math.max(bot.approvals, counts?.approvals ?? 0);
  const needsAction = Math.max(bot.needsAction, counts?.needsAction ?? 0);
  const attention = approvals + needsAction;
  if (attention > 0) {
    return {
      kind: "attention",
      count: attention,
      characterState: "attention",
    };
  }

  const unread = isUnread ?? isBotCompletionUnread(bot);
  if (unread) {
    return {
      kind: "unread",
      count: 1,
      characterState: "idle",
    };
  }

  return {
    kind: "idle",
    count: 0,
    characterState: "idle",
  };
}
