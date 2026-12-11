import { describe, expect, it } from "vite-plus/test";

import {
  clearSidebarProjectLocate,
  DEFAULT_SIDEBAR_VIEW_MODE,
  getPendingSidebarProjectLocate,
  getSidebarViewMode,
  requestSidebarProjectLocate,
  resetSidebarViewModeForTest,
  setSidebarViewMode,
  toggleSidebarViewMode,
} from "./sidebarViewMode";

describe("sidebarViewMode", () => {
  it("defaults to bots and cycles cleanly across bots, projects, and tasks", () => {
    resetSidebarViewModeForTest();
    expect(getSidebarViewMode()).toBe(DEFAULT_SIDEBAR_VIEW_MODE);
    expect(getSidebarViewMode()).toBe("bots");

    toggleSidebarViewMode();
    expect(getSidebarViewMode()).toBe("projects");

    toggleSidebarViewMode();
    expect(getSidebarViewMode()).toBe("tasks");

    toggleSidebarViewMode();
    expect(getSidebarViewMode()).toBe("bots");

    setSidebarViewMode("tasks");
    expect(getSidebarViewMode()).toBe("tasks");

    setSidebarViewMode("projects");
    expect(getSidebarViewMode()).toBe("projects");
    resetSidebarViewModeForTest();
  });

  it("switches to projects mode and tracks monotonic project-locate requests", () => {
    resetSidebarViewModeForTest("bots");
    expect(getPendingSidebarProjectLocate()).toBeNull();

    requestSidebarProjectLocate({ environmentId: "env-local", projectId: "proj-1" });
    expect(getSidebarViewMode()).toBe("projects");
    const first = getPendingSidebarProjectLocate();
    expect(first).toEqual({
      environmentId: "env-local",
      projectId: "proj-1",
      nonce: expect.any(Number),
    });

    requestSidebarProjectLocate({ environmentId: "env-local", projectId: "proj-2" });
    const second = getPendingSidebarProjectLocate();
    expect(second?.projectId).toBe("proj-2");
    expect(second?.nonce).toBeGreaterThan(first?.nonce ?? 0);

    // Clearing a stale nonce keeps the latest request intact.
    clearSidebarProjectLocate(first?.nonce);
    expect(getPendingSidebarProjectLocate()).toEqual(second);

    clearSidebarProjectLocate(second?.nonce);
    expect(getPendingSidebarProjectLocate()).toBeNull();

    resetSidebarViewModeForTest();
  });
});
