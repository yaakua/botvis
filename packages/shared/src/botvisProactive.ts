/** Only the selected reminder is copied. Opening a draft does not accept or run it. */
export interface ProactiveChatItem {
  readonly position?: number;
  readonly id: string;
  readonly title: string;
  readonly whatFound: string;
  readonly whatCanDo: string;
  readonly actionPrompt: string;
}

export function proactiveChatDraft(item: ProactiveChatItem): string {
  return [
    ...new Set(
      [item.title, item.whatFound, item.actionPrompt || item.whatCanDo]
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ].join("\n\n");
}

/** The cards endpoint also carries dismissed and historical suggestions. */
export function pendingProactiveChatItems(
  raw: unknown,
  botId: unknown,
  conversationId: unknown,
  messages: readonly {
    readonly id: string;
    readonly metadata?: Record<string, unknown> | undefined;
  }[] = [],
): ProactiveChatItem[] {
  if (!Array.isArray(raw) || typeof botId !== "string" || typeof conversationId !== "string")
    return [];
  const pending = raw.filter(
    (item): item is ProactiveChatItem =>
      item?.botId === botId &&
      item.conversationId === conversationId &&
      item.status === "pending" &&
      typeof item.messageId === "string" &&
      typeof item.id === "string" &&
      typeof item.title === "string" &&
      typeof item.whatFound === "string" &&
      typeof item.whatCanDo === "string" &&
      typeof item.actionPrompt === "string",
  );
  if (!pending.length || !messages.length) return pending;
  const byId = new Map(pending.map((item) => [item.id, item]));
  const ordered: ProactiveChatItem[] = [];
  // Cards arrive in chronological order. Preserve each card's numbering even
  // when its first item has already been handled on another client.
  for (let i = messages.length - 1; i >= 0 && byId.size; i--) {
    const card = messages[i]?.metadata?.proactiveCard as { suggestionIds?: unknown } | undefined;
    const ids = card?.suggestionIds;
    if (!Array.isArray(ids)) continue;
    for (const [index, id] of ids.entries()) {
      const item = byId.get(id);
      if (!item) continue;
      ordered.push(ids.length > 1 ? { ...item, position: index + 1 } : item);
      byId.delete(id);
    }
  }
  return [...ordered, ...byId.values()];
}
