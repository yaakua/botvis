import type { Conversation } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";

export interface BotHubSelection {
  readonly botId: string | null;
  readonly conversationId: string | null;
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
  return visible[0]?.id ?? null;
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
    | "defaultProvider"
    | "provider"
    | "defaultModel"
    | "model"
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
    bot.avatar ?? "",
    bot.description ?? "",
    bot.instructions ?? "",
    bot.customRoleLabel ?? "",
    bot.defaultProvider ?? bot.provider ?? "",
    bot.defaultModel ?? bot.model ?? "",
    bot.permissionMode ?? "",
    bot.enabled,
    bot.projectScope ?? null,
    bot.memoryPolicy ?? null,
  ]);
}
