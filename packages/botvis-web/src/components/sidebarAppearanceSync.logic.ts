import type {
  BotSidebarAppearancePreferences,
  BotSidebarBotLayoutMode,
  BotSidebarViewTab,
} from "@botvis/contracts";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";

const VALID_BOT_LAYOUT_MODES = new Set<BotSidebarBotLayoutMode>(["hybrid", "list", "cards"]);
const VALID_VIEW_TABS = new Set<BotSidebarViewTab>(["bots", "projects", "tasks"]);

export const DEFAULT_SYNCED_SIDEBAR_APPEARANCE: BotSidebarAppearancePreferences = {
  botLayout: DEFAULT_CLIENT_SETTINGS.sidebarBotLayout,
  recentSessionsEnabled: DEFAULT_CLIENT_SETTINGS.sidebarRecentSessionsEnabled,
  hostSwitcherEnabled: DEFAULT_CLIENT_SETTINGS.sidebarHostSwitcherEnabled,
  viewSwitcherEnabled: DEFAULT_CLIENT_SETTINGS.sidebarViewSwitcherEnabled,
  hiddenViewModes: [...DEFAULT_CLIENT_SETTINGS.sidebarHiddenViewModes],
};

function normalizeHiddenViewModes(
  modes: ReadonlyArray<string> | undefined | null,
): BotSidebarViewTab[] {
  if (!Array.isArray(modes)) return [];
  const seen = new Set<BotSidebarViewTab>();
  const out: BotSidebarViewTab[] = [];
  for (const mode of modes) {
    if (
      typeof mode === "string" &&
      VALID_VIEW_TABS.has(mode as BotSidebarViewTab) &&
      !seen.has(mode as BotSidebarViewTab)
    ) {
      seen.add(mode as BotSidebarViewTab);
      out.push(mode as BotSidebarViewTab);
    }
  }
  return out;
}

export function normalizeSidebarAppearance(
  raw: Partial<BotSidebarAppearancePreferences> | null | undefined,
): BotSidebarAppearancePreferences {
  if (!raw) return DEFAULT_SYNCED_SIDEBAR_APPEARANCE;
  return {
    botLayout:
      raw.botLayout && VALID_BOT_LAYOUT_MODES.has(raw.botLayout)
        ? raw.botLayout
        : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.botLayout,
    recentSessionsEnabled:
      typeof raw.recentSessionsEnabled === "boolean"
        ? raw.recentSessionsEnabled
        : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.recentSessionsEnabled,
    hostSwitcherEnabled:
      typeof raw.hostSwitcherEnabled === "boolean"
        ? raw.hostSwitcherEnabled
        : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.hostSwitcherEnabled,
    viewSwitcherEnabled:
      typeof raw.viewSwitcherEnabled === "boolean"
        ? raw.viewSwitcherEnabled
        : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.viewSwitcherEnabled,
    hiddenViewModes: normalizeHiddenViewModes(raw.hiddenViewModes),
  };
}

export function extractSidebarAppearanceFromClientSettings(
  settings: Pick<
    ClientSettings,
    | "sidebarBotLayout"
    | "sidebarRecentSessionsEnabled"
    | "sidebarHostSwitcherEnabled"
    | "sidebarViewSwitcherEnabled"
    | "sidebarHiddenViewModes"
  >,
): BotSidebarAppearancePreferences {
  return normalizeSidebarAppearance({
    botLayout: settings.sidebarBotLayout,
    recentSessionsEnabled: settings.sidebarRecentSessionsEnabled,
    hostSwitcherEnabled: settings.sidebarHostSwitcherEnabled,
    viewSwitcherEnabled: settings.sidebarViewSwitcherEnabled,
    hiddenViewModes: settings.sidebarHiddenViewModes,
  });
}

export function sidebarAppearanceToClientSettingsPatch(
  appearance: BotSidebarAppearancePreferences,
): ClientSettingsPatch {
  const normalized = normalizeSidebarAppearance(appearance);
  return {
    sidebarBotLayout: normalized.botLayout,
    sidebarRecentSessionsEnabled: normalized.recentSessionsEnabled,
    sidebarHostSwitcherEnabled: normalized.hostSwitcherEnabled,
    sidebarViewSwitcherEnabled: normalized.viewSwitcherEnabled,
    sidebarHiddenViewModes: normalized.hiddenViewModes,
  };
}

export function areSidebarAppearancesEqual(
  a: BotSidebarAppearancePreferences | null | undefined,
  b: BotSidebarAppearancePreferences | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.botLayout !== b.botLayout ||
    a.recentSessionsEnabled !== b.recentSessionsEnabled ||
    a.hostSwitcherEnabled !== b.hostSwitcherEnabled ||
    a.viewSwitcherEnabled !== b.viewSwitcherEnabled ||
    a.hiddenViewModes.length !== b.hiddenViewModes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.hiddenViewModes.length; i += 1) {
    if (a.hiddenViewModes[i] !== b.hiddenViewModes[i]) return false;
  }
  return true;
}

export function hasCustomSidebarAppearance(appearance: BotSidebarAppearancePreferences): boolean {
  return !areSidebarAppearancesEqual(appearance, DEFAULT_SYNCED_SIDEBAR_APPEARANCE);
}
