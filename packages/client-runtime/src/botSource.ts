export const DEFAULT_BOT_PROFILE_ID = "bot-default" as const;

export type BotOriginKind = "builtin" | "store_app" | "local_bot";

export interface BotOriginLike {
  readonly id?: string | null | undefined;
  readonly packInstanceId?: string | null | undefined;
  readonly protectionMode?: string | null | undefined;
  readonly publisherType?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | null | undefined;
}

const STORE_TAG_PREFIXES = ["store:", "pack:", "pack-instance:"] as const;

function hasStoreTag(tags: ReadonlyArray<string> | null | undefined): boolean {
  if (!Array.isArray(tags) || tags.length === 0) {
    return false;
  }
  for (const rawTag of tags) {
    if (typeof rawTag !== "string") continue;
    const normalized = rawTag.trim().toLowerCase();
    if (!normalized) continue;
    for (const prefix of STORE_TAG_PREFIXES) {
      if (normalized.startsWith(prefix) && normalized.length > prefix.length) {
        return true;
      }
    }
  }
  return false;
}

/** Classifies a Bot as built-in Botvis, Store-installed AI App, or local Bot. */
export function resolveBotOriginKind(bot: BotOriginLike | null | undefined): BotOriginKind {
  if (!bot) {
    return "local_bot";
  }
  const normalizedId = typeof bot.id === "string" ? bot.id.trim() : "";
  if (normalizedId === DEFAULT_BOT_PROFILE_ID) {
    return "builtin";
  }
  if (typeof bot.packInstanceId === "string" && bot.packInstanceId.trim().length > 0) {
    return "store_app";
  }
  if (bot.protectionMode === "store_protected") {
    return "store_app";
  }
  if (bot.publisherType === "official" || bot.publisherType === "developer") {
    return "store_app";
  }
  if (hasStoreTag(bot.tags)) {
    return "store_app";
  }
  return "local_bot";
}

/**
 * Returns true only for AI Apps installed from the Store (excluding the built-in
 * default Botvis Bot and user-created local Bots).
 */
export function isStoreInstalledAiApp(bot: BotOriginLike | null | undefined): boolean {
  return resolveBotOriginKind(bot) === "store_app";
}
