import type { WorkspaceSearchTab } from "./workspace-tabs-state";

export const WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS = 380;

export function normalizeScrollToTopTab(tab: WorkspaceSearchTab): WorkspaceSearchTab {
  return tab === "projects" ? "threads" : tab;
}

export interface TabDoubleTapDetector {
  /**
   * Records a user tap on a bottom navigation tab.
   * Returns `true` when this tap completes a double-tap on the same tab within
   * the configured window, resetting the window so a third tap does not re-trigger.
   */
  readonly recordTap: (tab: WorkspaceSearchTab, nowMs?: number) => boolean;
  readonly reset: () => void;
}

export function createTabDoubleTapDetector(
  windowMs = WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS,
): TabDoubleTapDetector {
  let lastTap: { readonly tab: WorkspaceSearchTab; readonly at: number } | null = null;

  return {
    recordTap(tab, nowMs = Date.now()) {
      const normalized = normalizeScrollToTopTab(tab);
      if (
        lastTap !== null &&
        lastTap.tab === normalized &&
        nowMs >= lastTap.at &&
        nowMs - lastTap.at <= windowMs
      ) {
        lastTap = null;
        return true;
      }
      lastTap = { tab: normalized, at: nowMs };
      return false;
    },
    reset() {
      lastTap = null;
    },
  };
}
