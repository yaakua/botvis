import { describe, expect, it } from "vite-plus/test";

import {
  getSessionCenterState,
  locateProjectInSessionCenter,
  openSessionCenter,
  resetSessionCenterStoreForTest,
  setSessionCenterSearchQuery,
  setSessionCenterSourceFilter,
  setSessionCenterStatusFilter,
  toggleSessionCenterBotExpanded,
  toggleSessionCenterProjectExpanded,
} from "./sessionCenterStore.ts";

describe("sessionCenterStore", () => {
  it("tracks manual collapse of auto-expanded projects/bots and resets collapses on filter changes", () => {
    resetSessionCenterStoreForTest();
    setSessionCenterSourceFilter("schedule");

    // While a filter is active (defaultExpanded = true), toggling records the key as collapsed.
    toggleSessionCenterProjectExpanded("bot-ops:env-mac:proj-a", true);
    toggleSessionCenterBotExpanded("bot-ops", true);
    expect(getSessionCenterState().collapsedProjectKeys).toEqual(["bot-ops:env-mac:proj-a"]);
    expect(getSessionCenterState().collapsedBotIds).toEqual(["bot-ops"]);

    // Toggling again re-expands by clearing the collapsed entry.
    toggleSessionCenterProjectExpanded("bot-ops:env-mac:proj-a", true);
    expect(getSessionCenterState().collapsedProjectKeys).toEqual([]);

    // Re-collapse, then changing any filter clears collapsed overrides so new matches auto-expand,
    // and selecting a status filter resets the lower source filter back to "all".
    toggleSessionCenterProjectExpanded("bot-ops:env-mac:proj-a", true);
    setSessionCenterStatusFilter("running");
    expect(getSessionCenterState().sourceFilter).toBe("all");
    expect(getSessionCenterState().collapsedProjectKeys).toEqual([]);
    expect(getSessionCenterState().collapsedBotIds).toEqual([]);

    // Opening with a status filter while a source filter is active also resets sourceFilter to "all".
    setSessionCenterSourceFilter("schedule");
    openSessionCenter({ groupingMode: "bot", statusFilter: "unread" });
    expect(getSessionCenterState().statusFilter).toBe("unread");
    expect(getSessionCenterState().sourceFilter).toBe("all");

    toggleSessionCenterProjectExpanded("env-mac:proj-b", true);
    setSessionCenterSearchQuery("vocal");
    expect(getSessionCenterState().collapsedProjectKeys).toEqual([]);

    // Locating a project clears any collapse override and marks it expanded.
    toggleSessionCenterProjectExpanded("env-mac:proj-c", true);
    expect(getSessionCenterState().collapsedProjectKeys).toEqual(["env-mac:proj-c"]);
    locateProjectInSessionCenter("env-mac:proj-c");
    expect(getSessionCenterState().collapsedProjectKeys).toEqual([]);
    expect(getSessionCenterState().expandedProjectKeys).toContain("env-mac:proj-c");
  });
});
