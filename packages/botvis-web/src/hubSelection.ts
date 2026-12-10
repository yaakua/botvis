import type { Conversation } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";
import { hashAvatarKey } from "./customBotAvatar.ts";
import { extractConversationIdFromHostThreadId } from "./scheduledTasksAdapter.ts";

export interface BotHubSelection {
  readonly botId: string | null;
  readonly conversationId: string | null;
}

export interface ConversationActivityThreadLike {
  readonly id: string;
  readonly updatedAt?: string | null | undefined;
  readonly latestUserMessageAt?: string | null | undefined;
  readonly runtime?: { readonly updatedAt?: string | null | undefined } | null | undefined;
  readonly latestRun?: { readonly completedAt?: string | null | undefined } | null | undefined;
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function pickLaterTimestamp(
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (aMs !== bMs) return aMs > bMs ? a : b;
  return a.localeCompare(b) >= 0 ? a : b;
}

export function buildConversationActivityMap(
  threads: ReadonlyArray<ConversationActivityThreadLike>,
): ReadonlyMap<string, string> {
  const activityByConvId = new Map<string, string>();
  for (const thread of threads) {
    const convId = extractConversationIdFromHostThreadId(thread.id);
    if (!convId) continue;
    let latest: string | null = activityByConvId.get(convId) ?? null;
    latest = pickLaterTimestamp(latest, thread.latestUserMessageAt);
    latest = pickLaterTimestamp(latest, thread.runtime?.updatedAt);
    latest = pickLaterTimestamp(latest, thread.latestRun?.completedAt);
    latest = pickLaterTimestamp(latest, thread.updatedAt);
    if (latest) {
      activityByConvId.set(convId, latest);
    }
  }
  return activityByConvId;
}

export const DEFAULT_BOT_ID = "bot-default";
export const DEFAULT_CONVERSATION_ID = "conv-default";
export const SCHEDULE_CHILD_CONVERSATION_PREFIX = "conv_sched_";

export function isScheduleChildConversationId(conversationId: string): boolean {
  return conversationId.startsWith(SCHEDULE_CHILD_CONVERSATION_PREFIX);
}

/**
 * Sorts conversations for a bot so the main conversation is always first (pinned),
 * regular secondary conversations follow in creation order, and schedule child
 * conversations never displace the pinned main tab.
 */
export function sortBotConversations(
  conversations: ReadonlyArray<Conversation>,
  botId: string,
  botName?: string | null,
): Conversation[] {
  const normalizedBotName = botName?.trim() || null;
  return conversations
    .filter((c) => c.botId === botId)
    .map((conv, index) => ({ conv, index }))
    .sort((a, b) => {
      const aChild = isScheduleChildConversationId(a.conv.id) ? 1 : 0;
      const bChild = isScheduleChildConversationId(b.conv.id) ? 1 : 0;
      if (aChild !== bChild) return aChild - bChild;

      const aDefault = a.conv.id === DEFAULT_CONVERSATION_ID ? 0 : 1;
      const bDefault = b.conv.id === DEFAULT_CONVERSATION_ID ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;

      const createdCmp = a.conv.createdAt.localeCompare(b.conv.createdAt);
      if (createdCmp !== 0) return createdCmp;

      if (normalizedBotName) {
        const aMatchesBot = a.conv.title.trim() === normalizedBotName ? 0 : 1;
        const bMatchesBot = b.conv.title.trim() === normalizedBotName ? 0 : 1;
        if (aMatchesBot !== bMatchesBot) return aMatchesBot - bMatchesBot;
      }

      return a.index - b.index;
    })
    .map((entry) => entry.conv);
}

/**
 * Filters out closed secondary conversation tabs while always keeping the main
 * conversation tab (index 0) visible and unclosable. Schedule child conversations
 * stay hidden by default until explicitly opened by the user.
 */
export function getVisibleBotConversations(
  sortedConversations: ReadonlyArray<Conversation>,
  closedConversationIds: ReadonlySet<string>,
  openedChildConversationIds?: ReadonlySet<string>,
): Conversation[] {
  return sortedConversations.filter((conv, index) => {
    if (isScheduleChildConversationId(conv.id)) {
      return Boolean(openedChildConversationIds?.has(conv.id));
    }
    return index === 0 || !closedConversationIds.has(conv.id);
  });
}

export function pickConversationForBot(
  conversations: ReadonlyArray<Conversation>,
  botId: string,
  preferredConversationId: string | null,
  options?: {
    readonly botName?: string | null | undefined;
    readonly closedConversationIds?: ReadonlySet<string> | undefined;
    readonly openedChildConversationIds?: ReadonlySet<string> | undefined;
    readonly latestActivityAtByConversationId?:
      | ReadonlyMap<string, string>
      | Readonly<Record<string, string>>
      | undefined;
  },
): string | null {
  const sorted = sortBotConversations(conversations, botId, options?.botName);
  const visible =
    options?.closedConversationIds || options?.openedChildConversationIds
      ? getVisibleBotConversations(
          sorted,
          options.closedConversationIds ?? new Set<string>(),
          options.openedChildConversationIds,
        )
      : getVisibleBotConversations(sorted, new Set<string>());
  if (preferredConversationId && visible.some((c) => c.id === preferredConversationId)) {
    return preferredConversationId;
  }
  if (visible.length === 0) return null;

  const lookupActivityAt = (convId: string): string | null => {
    const map = options?.latestActivityAtByConversationId;
    if (!map) return null;
    if (typeof (map as ReadonlyMap<string, string>).get === "function") {
      return (map as ReadonlyMap<string, string>).get(convId) ?? null;
    }
    return (map as Readonly<Record<string, string>>)[convId] ?? null;
  };

  let best = visible[0]!;
  let bestActivityMs = parseTimestampMs(
    pickLaterTimestamp(
      lookupActivityAt(best.id),
      pickLaterTimestamp(best.updatedAt, best.createdAt),
    ),
  );
  let bestCreatedMs = parseTimestampMs(best.createdAt);

  for (let i = 1; i < visible.length; i += 1) {
    const candidate = visible[i]!;
    const candidateActivityMs = parseTimestampMs(
      pickLaterTimestamp(
        lookupActivityAt(candidate.id),
        pickLaterTimestamp(candidate.updatedAt, candidate.createdAt),
      ),
    );
    const candidateCreatedMs = parseTimestampMs(candidate.createdAt);
    if (
      candidateActivityMs > bestActivityMs ||
      (candidateActivityMs === bestActivityMs && candidateCreatedMs >= bestCreatedMs)
    ) {
      best = candidate;
      bestActivityMs = candidateActivityMs;
      bestCreatedMs = candidateCreatedMs;
    }
  }

  return best.id;
}

export function resolveHubSelection(
  bots: ReadonlyArray<BotRosterItem>,
  conversations: ReadonlyArray<Conversation>,
  prev: BotHubSelection,
): BotHubSelection {
  if (bots.length === 0) {
    return { botId: null, conversationId: null };
  }

  let nextBotId: string;
  if (prev.botId && bots.some((b) => b.id === prev.botId)) {
    nextBotId = prev.botId;
  } else if (bots.some((b) => b.id === DEFAULT_BOT_ID)) {
    nextBotId = DEFAULT_BOT_ID;
  } else {
    nextBotId = bots[0]!.id;
  }

  const nextConversationId = pickConversationForBot(
    conversations,
    nextBotId,
    nextBotId === prev.botId ? prev.conversationId : null,
  );

  return { botId: nextBotId, conversationId: nextConversationId };
}

/**
 * Produces a stable React key for `BotEditorForm` that stays unchanged across unrelated
 * hub refreshes (preserving in-progress edits), yet updates immediately whenever the
 * Bot's persisted fields change in the database or the user explicitly clicks Refresh.
 */
export function buildBotEditorSyncKey(
  bot: Pick<
    BotRosterItem,
    | "id"
    | "name"
    | "avatar"
    | "description"
    | "instructions"
    | "customRoleLabel"
    | "defaultInstanceId"
    | "defaultProvider"
    | "provider"
    | "defaultModel"
    | "model"
    | "defaultModelOptions"
    | "permissionMode"
    | "projectScope"
    | "memoryPolicy"
    | "enabled"
  > & { readonly updatedAt?: string | undefined },
  manualRefreshNonce = 0,
): string {
  return JSON.stringify([
    bot.id,
    manualRefreshNonce,
    bot.updatedAt ?? "",
    bot.name,
    hashAvatarKey(bot.avatar),
    bot.description ?? "",
    bot.instructions ?? "",
    bot.customRoleLabel ?? "",
    bot.defaultInstanceId ?? "",
    bot.defaultProvider ?? bot.provider ?? "",
    bot.defaultModel ?? bot.model ?? "",
    bot.defaultModelOptions ?? [],
    bot.permissionMode ?? "",
    bot.enabled,
    bot.projectScope ?? null,
    bot.memoryPolicy ?? null,
  ]);
}
