import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SIDEBAR_VIEW_MODE,
  getSidebarViewMode,
  resetSidebarViewModeForTest,
  setSidebarViewMode,
  toggleSidebarViewMode,
} from "./sidebarViewMode";

describe("sidebarViewMode", () => {
  it("defaults to bots and toggles cleanly between bots and projects", () => {
    resetSidebarViewModeForTest();
    expect(getSidebarViewMode()).toBe(DEFAULT_SIDEBAR_VIEW_MODE);
    expect(getSidebarViewMode()).toBe("bots");

    toggleSidebarViewMode();
    expect(getSidebarViewMode()).toBe("projects");

    toggleSidebarViewMode();
    expect(getSidebarViewMode()).toBe("bots");

    setSidebarViewMode("projects");
    expect(getSidebarViewMode()).toBe("projects");
    resetSidebarViewModeForTest();
  });
});
