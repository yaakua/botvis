import type { SidebarViewMode } from "./sidebarViewMode";

export const ALL_SIDEBAR_VIEW_MODES: readonly SidebarViewMode[] = ["bots", "projects", "tasks"];

export interface SidebarViewModePlacement {
  /** Tabs rendered in the bottom sidebar switcher bar. Empty when the bar is hidden. */
  readonly bottomModes: readonly SidebarViewMode[];
  /** Whether the bottom tab bar renders. */
  readonly showBottomBar: boolean;
}

export function resolveSidebarViewModePlacement(input: {
  readonly viewSwitcherEnabled: boolean;
}): SidebarViewModePlacement {
  if (!input.viewSwitcherEnabled) {
    return {
      bottomModes: [],
      showBottomBar: false,
    };
  }
  return {
    bottomModes: ALL_SIDEBAR_VIEW_MODES,
    showBottomBar: true,
  };
}
