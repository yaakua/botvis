import type {
  BotSidebarAppearancePreferences,
  BotSidebarBotLayoutMode,
  BotSidebarSessionCenterMode,
  BotSidebarViewTab,
} from "@botvis/contracts";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts/settings";

const VALID_BOT_LAYOUT_MODES = new Set<BotSidebarBotLayoutMode>(["hybrid", "list", "cards"]);
const VALID_SESSION_CENTER_MODES = new Set<BotSidebarSessionCenterMode>([
  "status_bar",
  "inline",
  "hidden",
]);
const VALID_VIEW_TABS = new Set<BotSidebarViewTab>(["bots", "projects", "tasks"]);

export const DEFAULT_SYNCED_SIDEBAR_APPEARANCE: BotSidebarAppearancePreferences = {
  botLayout: DEFAULT_CLIENT_SETTINGS.sidebarBotLayout,
  sessionCenterMode: DEFAULT_CLIENT_SETTINGS.sidebarSessionCenterMode,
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
  const hasExplicitMode =
    typeof raw.sessionCenterMode === "string" &&
    VALID_SESSION_CENTER_MODES.has(raw.sessionCenterMode);
  const hasExplicitRecent = typeof raw.recentSessionsEnabled === "boolean";
  const sessionCenterMode: BotSidebarSessionCenterMode = hasExplicitMode
    ? (raw.sessionCenterMode as BotSidebarSessionCenterMode)
    : hasExplicitRecent
      ? raw.recentSessionsEnabled
        ? "status_bar"
        : "hidden"
      : (DEFAULT_SYNCED_SIDEBAR_APPEARANCE.sessionCenterMode ?? "status_bar");
  const recentSessionsEnabled = hasExplicitMode
    ? sessionCenterMode !== "hidden"
    : hasExplicitRecent
      ? (raw.recentSessionsEnabled as boolean)
      : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.recentSessionsEnabled;
  return {
    botLayout:
      raw.botLayout && VALID_BOT_LAYOUT_MODES.has(raw.botLayout)
        ? raw.botLayout
        : DEFAULT_SYNCED_SIDEBAR_APPEARANCE.botLayout,
    sessionCenterMode,
    recentSessionsEnabled,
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
    | "sidebarSessionCenterMode"
    | "sidebarRecentSessionsEnabled"
    | "sidebarHostSwitcherEnabled"
    | "sidebarViewSwitcherEnabled"
    | "sidebarHiddenViewModes"
  >,
): BotSidebarAppearancePreferences {
  return normalizeSidebarAppearance({
    botLayout: settings.sidebarBotLayout,
    sessionCenterMode: settings.sidebarSessionCenterMode,
    recentSessionsEnabled: settings.sidebarSessionCenterMode !== "hidden",
    hostSwitcherEnabled: settings.sidebarHostSwitcherEnabled,
    viewSwitcherEnabled: settings.sidebarViewSwitcherEnabled,
    hiddenViewModes: settings.sidebarHiddenViewModes,
  });
}

export function sidebarAppearanceToClientSettingsPatch(
  appearance: BotSidebarAppearancePreferences,
): ClientSettingsPatch {
  const normalized = normalizeSidebarAppearance(appearance);
  const mode = normalized.sessionCenterMode ?? "status_bar";
  return {
    sidebarBotLayout: normalized.botLayout,
    sidebarSessionCenterMode: mode,
    sidebarRecentSessionsEnabled: mode !== "hidden",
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
    (a.sessionCenterMode ?? (a.recentSessionsEnabled ? "status_bar" : "hidden")) !==
      (b.sessionCenterMode ?? (b.recentSessionsEnabled ? "status_bar" : "hidden")) ||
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
