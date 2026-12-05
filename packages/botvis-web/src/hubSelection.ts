import type { Conversation } from "@botvis/contracts";

import type { BotRosterItem } from "./api.ts";

export interface BotHubSelection {
  readonly botId: string | null;
  readonly conversationId: string | null;
}

export const DEFAULT_BOT_ID = "bot-default";
export const DEFAULT_CONVERSATION_ID = "conv-default";

export function pickConversationForBot(
  conversations: ReadonlyArray<Conversation>,
  botId: string,
  preferredConversationId: string | null,
): string | null {
  if (
    preferredConversationId &&
    conversations.some((c) => c.id === preferredConversationId && c.botId === botId)
  ) {
    return preferredConversationId;
  }
  const defaultConv = conversations.find(
    (c) => c.id === DEFAULT_CONVERSATION_ID && c.botId === botId,
  );
  if (defaultConv) return defaultConv.id;
  return conversations.find((c) => c.botId === botId)?.id ?? null;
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
