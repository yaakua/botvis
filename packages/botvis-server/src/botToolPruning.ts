import type { BotProfile } from "@botvis/contracts";

/**
 * Maps connector/capability MCP tools to their logical Capability Slot keys so that
 * per-Bot dynamic tool schema pruning (B5) only exposes tools relevant to the active Bot.
 */
export const CONNECTOR_TOOL_TO_SLOT_KEY: Readonly<Record<string, string>> = {
  botvis_generate_image: "image.generate",
  botvis_generate_video: "video.generate",
  botvis_parse_video: "video.parse",
  botvis_vocal_separate: "audio.vocal_separate",
  botvis_text_to_speech: "audio.tts",
  botvis_voice_clone: "audio.voice_clone",
  botvis_speech_to_text: "audio.asr",
  botvis_generate_sound: "audio.sfx",
  botvis_asset_hub_list_projects: "local.asset_hub",
  botvis_asset_hub_upsert_project: "local.asset_hub",
  botvis_asset_hub_save_asset: "local.asset_hub",
  botvis_asset_hub_search_assets: "local.asset_hub",
  botvis_asset_hub_save_package: "local.asset_hub",
  botvis_asset_hub_list_packages: "local.asset_hub",
  botvis_asset_hub_record_publish: "local.asset_hub",
  botvis_dist_preflight: "local.asset_hub",
  botvis_dist_save_plan: "local.asset_hub",
  botvis_dist_authorize: "local.asset_hub",
  botvis_dist_control: "local.asset_hub",
  botvis_dist_accounts: "local.asset_hub",
  botvis_dist_analytics: "local.asset_hub",
  botvis_list_ssh_hosts: "ops.ssh",
  botvis_ssh_exec: "ops.ssh",
  botvis_ssh_read_file: "ops.ssh",
  botvis_ssh_write_file: "ops.ssh",
};

/**
 * Prunes built-in connector tools when a Bot restricts `enabledConnectorSlots`,
 * replaces a slot with an external MCP, or defers it as lazy.
 */
export function shouldExposeToolForBot(
  bot:
    | Pick<BotProfile, "enabledConnectorSlots" | "connectorBindings" | "toolWhitelist">
    | null
    | undefined,
  toolName: string,
): boolean {
  if (!bot) return true;

  const slotKey = CONNECTOR_TOOL_TO_SLOT_KEY[toolName];
  if (slotKey && bot.connectorBindings) {
    const lowerSlot = slotKey.toLowerCase();
    const binding =
      bot.connectorBindings[slotKey] ??
      Object.entries(bot.connectorBindings).find(([k]) => k.toLowerCase() === lowerSlot)?.[1];
    if (binding) {
      if (binding.mode === "deferred_lazy") {
        return false;
      }
      if (binding.targetSource === "mcp" || binding.mode === "custom") {
        return false;
      }
    }
  }

  if (slotKey && Array.isArray(bot.enabledConnectorSlots)) {
    const normalized = new Set(bot.enabledConnectorSlots.map((s) => s.trim().toLowerCase()));
    if (!normalized.has(slotKey.toLowerCase()) && !normalized.has("*")) {
      return false;
    }
  }

  // If toolWhitelist explicitly lists botvis_* tools, honor it for connector tools too.
  if (
    slotKey &&
    Array.isArray(bot.toolWhitelist) &&
    bot.toolWhitelist.some((entry) => entry.startsWith("botvis_"))
  ) {
    return bot.toolWhitelist.includes(toolName);
  }

  return true;
}

/**
 * Filters a list of tool names for the active Bot and returns both exposed and pruned tool sets.
 */
export function pruneToolNamesForBot(
  bot:
    | Pick<BotProfile, "enabledConnectorSlots" | "connectorBindings" | "toolWhitelist">
    | null
    | undefined,
  toolNames: ReadonlyArray<string>,
): {
  readonly exposed: ReadonlyArray<string>;
  readonly pruned: ReadonlyArray<string>;
} {
  const exposed: string[] = [];
  const pruned: string[] = [];
  for (const name of toolNames) {
    if (shouldExposeToolForBot(bot, name)) exposed.push(name);
    else pruned.push(name);
  }
  return { exposed, pruned };
}
