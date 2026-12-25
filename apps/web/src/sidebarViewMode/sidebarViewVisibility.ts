import type { SidebarViewMode } from "./sidebarViewMode";

export const ALL_SIDEBAR_VIEW_MODES: readonly SidebarViewMode[] = ["bots", "projects", "tasks"];

export interface SidebarViewModePlacement {
  /** Tabs rendered in the bottom sidebar switcher bar. Empty when the bar is hidden. */
  readonly bottomModes: readonly SidebarViewMode[];
  /** View switcher entries rendered inside More actions so no view is ever unreachable. */
  readonly moreMenuModes: readonly SidebarViewMode[];
  /** Whether the bottom tab bar renders at all (requires switcher enabled and at least 2 visible tabs). */
  readonly showBottomBar: boolean;
}

export function resolveSidebarViewModePlacement(input: {
  readonly viewSwitcherEnabled: boolean;
  readonly hiddenViewModes: readonly SidebarViewMode[];
}): SidebarViewModePlacement {
  if (!input.viewSwitcherEnabled) {
    return {
      bottomModes: [],
      moreMenuModes: ALL_SIDEBAR_VIEW_MODES,
      showBottomBar: false,
    };
  }
  const hiddenSet = new Set(input.hiddenViewModes);
  const visibleModes = ALL_SIDEBAR_VIEW_MODES.filter((mode) => !hiddenSet.has(mode));
  if (visibleModes.length < 2) {
    return {
      bottomModes: [],
      moreMenuModes: ALL_SIDEBAR_VIEW_MODES,
      showBottomBar: false,
    };
  }
  const hiddenModes = ALL_SIDEBAR_VIEW_MODES.filter((mode) => hiddenSet.has(mode));
  return {
    bottomModes: visibleModes,
    moreMenuModes: hiddenModes,
    showBottomBar: true,
  };
}
