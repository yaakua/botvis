import type {
  BotSidebarAppearancePatch,
  BotSidebarAppearancePreferences,
  BotSidebarBotLayoutMode,
  BotSidebarSessionCenterMode,
  BotSidebarViewTab,
} from "./types";

export type MobileWorkspacePrimaryTab = "bots" | "threads" | "schedules";

export const ALL_PC_SIDEBAR_VIEW_TABS: readonly BotSidebarViewTab[] = ["bots", "projects", "tasks"];

export const ALL_MOBILE_PRIMARY_TABS: readonly MobileWorkspacePrimaryTab[] = [
  "bots",
  "threads",
  "schedules",
];

/** Mobile keeps Bots (`bots`) and Sessions (`threads`, synced from PC `projects`) pinned in the bottom bar. */
export const MOBILE_REQUIRED_PC_VIEW_TABS: readonly BotSidebarViewTab[] = ["bots", "projects"];

export const MOBILE_REQUIRED_PRIMARY_TABS: readonly MobileWorkspacePrimaryTab[] = [
  "bots",
  "threads",
];

const VALID_BOT_LAYOUT_MODES = new Set<BotSidebarBotLayoutMode>(["hybrid", "list", "cards"]);
const VALID_SESSION_CENTER_MODES = new Set<BotSidebarSessionCenterMode>([
  "status_bar",
  "inline",
  "hidden",
]);
const VALID_PC_VIEW_TABS = new Set<BotSidebarViewTab>(ALL_PC_SIDEBAR_VIEW_TABS);
const MOBILE_REQUIRED_PC_VIEW_TAB_SET = new Set<BotSidebarViewTab>(MOBILE_REQUIRED_PC_VIEW_TABS);

export function isMobileRequiredPcViewTab(tab: BotSidebarViewTab): boolean {
  return MOBILE_REQUIRED_PC_VIEW_TAB_SET.has(tab);
}

export function toggleMobileHiddenViewMode(
  currentHidden: ReadonlyArray<BotSidebarViewTab>,
  tab: BotSidebarViewTab,
): BotSidebarViewTab[] {
  if (isMobileRequiredPcViewTab(tab)) {
    return [...currentHidden];
  }
  return currentHidden.includes(tab)
    ? currentHidden.filter((entry) => entry !== tab)
    : [...currentHidden, tab];
}

export const DEFAULT_BOT_SIDEBAR_APPEARANCE: BotSidebarAppearancePreferences = {
  botLayout: "hybrid",
  sessionCenterMode: "status_bar",
  recentSessionsEnabled: true,
  hostSwitcherEnabled: false,
  viewSwitcherEnabled: false,
  hiddenViewModes: [],
};

export function pcViewTabToMobileTab(tab: BotSidebarViewTab): MobileWorkspacePrimaryTab {
  if (tab === "bots") return "bots";
  if (tab === "projects") return "threads";
  return "schedules";
}

export function mobileTabToPcViewTab(tab: MobileWorkspacePrimaryTab): BotSidebarViewTab {
  if (tab === "bots") return "bots";
  if (tab === "threads") return "projects";
  return "tasks";
}

export function normalizeHiddenViewModes(
  raw: unknown,
  fallback: ReadonlyArray<BotSidebarViewTab> = [],
): BotSidebarViewTab[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<BotSidebarViewTab>();
  const out: BotSidebarViewTab[] = [];
  for (const item of raw) {
    if (
      typeof item === "string" &&
      VALID_PC_VIEW_TABS.has(item as BotSidebarViewTab) &&
      !seen.has(item as BotSidebarViewTab)
    ) {
      seen.add(item as BotSidebarViewTab);
      out.push(item as BotSidebarViewTab);
    }
  }
  return out;
}

export function normalizeBotSidebarAppearance(
  raw: unknown,
  fallback: BotSidebarAppearancePreferences = DEFAULT_BOT_SIDEBAR_APPEARANCE,
): BotSidebarAppearancePreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fallback;
  }
  const obj = raw as Record<string, unknown>;
  const botLayout =
    typeof obj.botLayout === "string" &&
    VALID_BOT_LAYOUT_MODES.has(obj.botLayout as BotSidebarBotLayoutMode)
      ? (obj.botLayout as BotSidebarBotLayoutMode)
      : fallback.botLayout;
  const hasExplicitSessionCenterMode =
    typeof obj.sessionCenterMode === "string" &&
    VALID_SESSION_CENTER_MODES.has(obj.sessionCenterMode as BotSidebarSessionCenterMode);
  const hasExplicitRecentSessions = typeof obj.recentSessionsEnabled === "boolean";
  const fallbackSessionCenterMode: BotSidebarSessionCenterMode =
    fallback.sessionCenterMode && VALID_SESSION_CENTER_MODES.has(fallback.sessionCenterMode)
      ? fallback.sessionCenterMode
      : fallback.recentSessionsEnabled === false
        ? "hidden"
        : "status_bar";
  const sessionCenterMode: BotSidebarSessionCenterMode = hasExplicitSessionCenterMode
    ? (obj.sessionCenterMode as BotSidebarSessionCenterMode)
    : hasExplicitRecentSessions
      ? obj.recentSessionsEnabled
        ? fallbackSessionCenterMode === "hidden"
          ? "status_bar"
          : fallbackSessionCenterMode
        : "hidden"
      : fallbackSessionCenterMode;
  const recentSessionsEnabled = hasExplicitSessionCenterMode
    ? sessionCenterMode !== "hidden"
    : hasExplicitRecentSessions
      ? (obj.recentSessionsEnabled as boolean)
      : fallback.recentSessionsEnabled;
  const hostSwitcherEnabled =
    typeof obj.hostSwitcherEnabled === "boolean"
      ? obj.hostSwitcherEnabled
      : fallback.hostSwitcherEnabled;
  const viewSwitcherEnabled =
    typeof obj.viewSwitcherEnabled === "boolean"
      ? obj.viewSwitcherEnabled
      : fallback.viewSwitcherEnabled;
  const hiddenViewModes =
    obj.hiddenViewModes !== undefined
      ? normalizeHiddenViewModes(obj.hiddenViewModes, fallback.hiddenViewModes)
      : [...fallback.hiddenViewModes];

  return {
    botLayout,
    sessionCenterMode,
    recentSessionsEnabled,
    hostSwitcherEnabled,
    viewSwitcherEnabled,
    hiddenViewModes,
  };
}

export function mergeBotSidebarAppearancePatch(
  current: BotSidebarAppearancePreferences | null | undefined,
  patch: BotSidebarAppearancePatch | null | undefined,
): BotSidebarAppearancePreferences {
  const base = current ? normalizeBotSidebarAppearance(current) : DEFAULT_BOT_SIDEBAR_APPEARANCE;
  if (!patch) return base;
  return normalizeBotSidebarAppearance(patch, base);
}

export interface MobileSidebarViewPlacement {
  /** Tabs rendered in the mobile bottom tab bar (always keeps Bots and Sessions). */
  readonly bottomTabs: readonly MobileWorkspacePrimaryTab[];
  /** Optional tabs relocated into the Quick Settings drawer so every view remains reachable. */
  readonly drawerTabs: readonly MobileWorkspacePrimaryTab[];
  /** Whether the bottom tab bar renders (always true on mobile so Bots and Sessions stay one tap away). */
  readonly showBottomBar: boolean;
}

/** Keeps Bots and Sessions in the mobile bottom bar even when PC hides them or disables the switcher. */
export function resolveMobileSidebarViewPlacement(
  appearance: Pick<BotSidebarAppearancePreferences, "viewSwitcherEnabled" | "hiddenViewModes">,
): MobileSidebarViewPlacement {
  if (!appearance.viewSwitcherEnabled) {
    const bottomPcTabs = ALL_PC_SIDEBAR_VIEW_TABS.filter((tab) => isMobileRequiredPcViewTab(tab));
    const drawerPcTabs = ALL_PC_SIDEBAR_VIEW_TABS.filter((tab) => !isMobileRequiredPcViewTab(tab));
    return {
      bottomTabs: bottomPcTabs.map(pcViewTabToMobileTab),
      drawerTabs: drawerPcTabs.map(pcViewTabToMobileTab),
      showBottomBar: true,
    };
  }
  const hiddenSet = new Set<BotSidebarViewTab>(appearance.hiddenViewModes);
  const visiblePcTabs = ALL_PC_SIDEBAR_VIEW_TABS.filter(
    (tab) => isMobileRequiredPcViewTab(tab) || !hiddenSet.has(tab),
  );
  const hiddenPcTabs = ALL_PC_SIDEBAR_VIEW_TABS.filter(
    (tab) => !isMobileRequiredPcViewTab(tab) && hiddenSet.has(tab),
  );
  return {
    bottomTabs: visiblePcTabs.map(pcViewTabToMobileTab),
    drawerTabs: hiddenPcTabs.map(pcViewTabToMobileTab),
    showBottomBar: true,
  };
}

/** Expose all views in the drawer while viewing a drawer-only tab so iOS/Android users can return in one tap. */
export function resolveMobileDrawerWorkspaceTabs(
  placement: Pick<MobileSidebarViewPlacement, "drawerTabs">,
  activeTab: MobileWorkspacePrimaryTab,
): readonly MobileWorkspacePrimaryTab[] {
  if (placement.drawerTabs.length === 0) {
    return [];
  }
  return placement.drawerTabs.includes(activeTab) ? ALL_MOBILE_PRIMARY_TABS : placement.drawerTabs;
}
