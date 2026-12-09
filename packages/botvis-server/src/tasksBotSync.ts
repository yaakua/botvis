import type { ExternalBotSnapshotEntry } from "../../../apps/server/src/extensionApi.ts";
import type { BotvisControlPlane } from "./runtime.ts";
import { DEFAULT_BOT_ID } from "./seed.ts";

export const TASKS_BOT_SOURCE_TAG = "source:tasks-bot";
export const HOST_THREAD_TAG_PREFIX = "host-thread:";

function buildSyncedTags(
  existingTags: ReadonlyArray<string> | undefined,
  threadId: string,
): string[] {
  const preserved = (existingTags ?? []).filter(
    (tag) => tag !== TASKS_BOT_SOURCE_TAG && !tag.startsWith(HOST_THREAD_TAG_PREFIX),
  );
  const next = [...preserved, TASKS_BOT_SOURCE_TAG];
  if (threadId.trim()) {
    next.push(`${HOST_THREAD_TAG_PREFIX}${threadId.trim()}`);
  }
  return next;
}

function sameStringArray(
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string>,
): boolean {
  if (!left || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export interface ExternalBotSyncSummary {
  readonly created: number;
  readonly updated: number;
  readonly deleted: number;
  readonly unchanged: number;
}

/**
 * Idempotently projects non-default tasks-server Bots into the Botvis control plane
 * so Bots created via MCP `bot_create` / `bot_update` appear immediately in the Botvis
 * Bots view and reuse their existing host thread when chatted with.
 */
export function syncExternalBotsToBotvis(
  cp: BotvisControlPlane,
  externalBots: ReadonlyArray<ExternalBotSnapshotEntry>,
): ExternalBotSyncSummary {
  let created = 0;
  let updated = 0;
  let deleted = 0;
  let unchanged = 0;

  const activeExternalIds = new Set<string>();
  const existingConversations = cp.store.inbox.listConversations();

  for (const entry of externalBots) {
    if (entry.isDefault || entry.id === DEFAULT_BOT_ID || entry.id === "botvis-default") {
      continue;
    }
    const botId = entry.id.trim();
    const botName = entry.name.trim();
    if (!botId || !botName) continue;
    activeExternalIds.add(botId);

    const existing = cp.store.getBot(botId);
    const nextTags = buildSyncedTags(existing?.tags, entry.threadId);
    const nextRoleLabel = entry.role.trim() || null;
    const nextProvider = entry.provider.trim() || existing?.defaultProvider || "claude";
    const nextModel = entry.model.trim() || existing?.defaultModel || "claude-sonnet-4-5";

    if (!existing) {
      cp.createBot({
        id: botId,
        name: botName,
        enabled: entry.enabled,
        description: nextRoleLabel ?? "",
        instructions: entry.instructions,
        customRoleLabel: nextRoleLabel,
        defaultProvider: nextProvider,
        defaultModel: nextModel,
        provider: nextProvider,
        model: nextModel,
        tags: nextTags,
        autoOnboard: false,
      });
      created += 1;

      const hasBotConversation = existingConversations.some(
        (conv) => conv.botId === botId && conv.scope === "bot",
      );
      if (!hasBotConversation) {
        const conv = cp.store.inbox.createConversation({
          title: botName,
          botId,
          scope: "bot",
          projectId: null,
        });
        existingConversations.push(conv);
        cp.publishDomainEvent("conversation", conv.id, "conversation.created", {
          conversation: conv,
        });
      }
      continue;
    }

    const needsUpdate =
      existing.name !== botName ||
      existing.enabled !== entry.enabled ||
      (existing.instructions ?? "") !== entry.instructions ||
      (existing.customRoleLabel ?? null) !== nextRoleLabel ||
      (existing.defaultProvider ?? existing.provider) !== nextProvider ||
      (existing.defaultModel ?? existing.model) !== nextModel ||
      !sameStringArray(existing.tags, nextTags);

    if (!needsUpdate) {
      unchanged += 1;
      continue;
    }

    cp.updateBot(botId, {
      name: botName,
      enabled: entry.enabled,
      instructions: entry.instructions,
      customRoleLabel: nextRoleLabel,
      defaultProvider: nextProvider,
      defaultModel: nextModel,
      provider: nextProvider,
      model: nextModel,
      tags: nextTags,
    });
    updated += 1;
  }

  const existingSyncedBots = cp.store
    .listBots()
    .filter((bot) => bot.id !== DEFAULT_BOT_ID && bot.tags?.includes(TASKS_BOT_SOURCE_TAG));
  // Guard against mass-deleting all previously synced bots when a fresh/mismatched
  // tasks-server database emits a default-only snapshot against a shared botvis.db.
  const shouldPruneMissingSyncedBots =
    activeExternalIds.size > 0 || existingSyncedBots.length <= 1;

  if (shouldPruneMissingSyncedBots) {
    for (const bot of existingSyncedBots) {
      if (activeExternalIds.has(bot.id)) continue;
      try {
        cp.deleteBot(bot.id);
        deleted += 1;
      } catch {
        // Ignore already-deleted bots.
      }
    }
  }

  return { created, updated, deleted, unchanged };
}
