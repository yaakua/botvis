import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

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

export interface BotDeleteConfirmationTarget extends BotOriginLike {
  readonly name?: string | null | undefined;
}

export interface BotDeleteConfirmationCopy {
  readonly isStoreApp: boolean;
  readonly title: string;
  readonly description: string;
  readonly willRemoveTitle: string;
  readonly willRemoveItems: ReadonlyArray<string>;
  readonly willKeepTitle: string;
  readonly willKeepItems: ReadonlyArray<string>;
  readonly confirmLabel: string;
  readonly pendingLabel: string;
}

/**
 * Builds accurate, localized delete confirmation copy for both Store-installed AI Apps
 * and regular local Bots, keeping web/desktop and mobile surfaces aligned.
 */
export function buildBotDeleteConfirmationCopy(
  bot: BotDeleteConfirmationTarget | null | undefined,
  resolve: MFunctionType = mFallback,
): BotDeleteConfirmationCopy {
  const name = bot?.name?.trim() ?? "";
  const isStoreApp = isStoreInstalledAiApp(bot);

  if (isStoreApp) {
    return {
      isStoreApp: true,
      title: resolve(msg('Remove Store App "{name}"?'), { name }),
      description: resolve(
        msg(
          "This will not delete your user data. You can reinstall this app anytime from the AI App Store and re-grant data access.",
        ),
      ),
      willRemoveTitle: resolve(msg("Will be removed")),
      willRemoveItems: [
        resolve(msg("This app's Bot configuration and sidebar entry")),
        resolve(msg("This Bot's private memories")),
        resolve(msg("This app's Data Hub access permissions and store install link")),
      ],
      willKeepTitle: resolve(msg("Will be kept")),
      willKeepItems: [
        resolve(msg("Data Hub spaces, tables, business records, and Asset Hub files")),
        resolve(msg("Conversation history, shared project memories, and global memories")),
        resolve(msg("Local project files, Secret Vault credentials, and shared connectors")),
      ],
      confirmLabel: resolve(msg("Remove", { $context: "verb, confirms removing a store app" })),
      pendingLabel: resolve(msg("Removing...")),
    };
  }

  return {
    isStoreApp: false,
    title: resolve(msg('Delete Bot "{name}"?'), { name }),
    description: resolve(
      msg(
        "This permanently removes the Bot configuration and its private memories, and cannot be undone. Data Hub records, conversation history, shared project memories, and local files will be kept.",
      ),
    ),
    willRemoveTitle: resolve(msg("Will be removed")),
    willRemoveItems: [],
    willKeepTitle: resolve(msg("Will be kept")),
    willKeepItems: [],
    confirmLabel: resolve(msg("Delete", { $context: "verb, confirms deleting a Bot" })),
    pendingLabel: resolve(msg("Deleting...")),
  };
}

/**
 * Formats delete confirmation copy into a multi-line plain-text message for native mobile alerts.
 */
export function formatBotDeleteConfirmationMessage(copy: BotDeleteConfirmationCopy): string {
  if (!copy.isStoreApp || (copy.willRemoveItems.length === 0 && copy.willKeepItems.length === 0)) {
    return copy.description;
  }
  const sections: string[] = [copy.description];
  if (copy.willRemoveItems.length > 0) {
    sections.push(
      [copy.willRemoveTitle, ...copy.willRemoveItems.map((item) => `• ${item}`)].join("\n"),
    );
  }
  if (copy.willKeepItems.length > 0) {
    sections.push(
      [copy.willKeepTitle, ...copy.willKeepItems.map((item) => `• ${item}`)].join("\n"),
    );
  }
  return sections.join("\n\n");
}
