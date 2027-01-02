export const DEFAULT_BOT_PROFILE_ID = "bot-default" as const;

export type BotOriginKind = "builtin" | "store_app" | "local_bot";

export interface BotOriginLike {
  readonly storeApp?: { readonly role: string } | undefined;
  readonly id?: string | null | undefined;
  readonly appInstallChannel?: string | null | undefined;
  readonly packInstanceId?: string | null | undefined;
  readonly protectionMode?: string | null | undefined;
  readonly publisherType?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | null | undefined;
}

const STORE_TAG_PREFIXES = ["store:", "pack:", "pack-instance:"] as const;
const DEV_LOCAL_CHANNEL_TAG = "channel:dev_local" as const;

function hasDevLocalTag(tags: ReadonlyArray<string> | null | undefined): boolean {
  if (!Array.isArray(tags) || tags.length === 0) {
    return false;
  }
  for (const rawTag of tags) {
    if (typeof rawTag !== "string") continue;
    if (rawTag.trim().toLowerCase() === DEV_LOCAL_CHANNEL_TAG) {
      return true;
    }
  }
  return false;
}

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
 * Returns true for locally sideloaded development builds of AI Apps
 * (excluding the built-in default Botvis Bot).
 */
export function isDevLocalAiApp(bot: BotOriginLike | null | undefined): boolean {
  if (!bot) {
    return false;
  }
  const normalizedId = typeof bot.id === "string" ? bot.id.trim() : "";
  if (normalizedId === DEFAULT_BOT_PROFILE_ID) {
    return false;
  }
  if (bot.appInstallChannel === "dev_local") {
    return true;
  }
  if (typeof bot.packInstanceId === "string" && bot.packInstanceId.trim().startsWith("dev:")) {
    return true;
  }
  return hasDevLocalTag(bot.tags);
}

/**
 * Returns true only for AI Apps installed from the Store (excluding the built-in
 * default Botvis Bot, locally sideloaded DEV apps, and user-created local Bots).
 */
export function isStoreInstalledAiApp(bot: BotOriginLike | null | undefined): boolean {
  if (isDevLocalAiApp(bot) || bot?.id?.trim() === DEFAULT_BOT_PROFILE_ID) {
    return false;
  }
  return bot?.storeApp
    ? bot.storeApp.role === "installed"
    : resolveBotOriginKind(bot) === "store_app";
}
