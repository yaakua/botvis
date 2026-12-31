import { describe, expect, it } from "vite-plus/test";

import {
  PHONE_SIDEBAR_TABS,
  getPhoneSidebarTabIndex,
  markPhoneSidebarTabVisited,
  resolvePhoneSidebarActiveTab,
  resolvePhoneSidebarIndicatorGeometry,
  resolvePhoneSidebarTabDirection,
} from "./phoneSidebarTabs.logic";

describe("phoneSidebarTabs.logic", () => {
  it("resolves active tab from bots flag and grouping mode", () => {
    expect(resolvePhoneSidebarActiveTab({ bots: false, groupingMode: "recent" })).toBe("recent");
    expect(resolvePhoneSidebarActiveTab({ bots: true, groupingMode: "recent" })).toBe("bots");
    expect(resolvePhoneSidebarActiveTab({ bots: true, groupingMode: "project" })).toBe("bots");
    expect(resolvePhoneSidebarActiveTab({ bots: false, groupingMode: "project" })).toBe("project");
    expect(resolvePhoneSidebarActiveTab({ bots: false, groupingMode: "tasks" })).toBe("recent");
  });

  it("maps tab indices and transition directions", () => {
    expect(PHONE_SIDEBAR_TABS).toEqual(["recent", "bots", "project"]);
    expect(getPhoneSidebarTabIndex("recent")).toBe(0);
    expect(getPhoneSidebarTabIndex("bots")).toBe(1);
    expect(getPhoneSidebarTabIndex("project")).toBe(2);

    expect(resolvePhoneSidebarTabDirection("recent", "bots")).toBe(1);
    expect(resolvePhoneSidebarTabDirection("recent", "project")).toBe(1);
    expect(resolvePhoneSidebarTabDirection("project", "bots")).toBe(-1);
    expect(resolvePhoneSidebarTabDirection("bots", "recent")).toBe(-1);
    expect(resolvePhoneSidebarTabDirection("bots", "bots")).toBe(0);
  });

  it("marks visited tabs without reallocating when already visited", () => {
    const initial = new Set(["recent"] as const);
    expect(markPhoneSidebarTabVisited(initial, "recent")).toBe(initial);

    const afterBots = markPhoneSidebarTabVisited(initial, "bots");
    expect(afterBots).not.toBe(initial);
    expect([...afterBots]).toEqual(["recent", "bots"]);
    expect(markPhoneSidebarTabVisited(afterBots, "bots")).toBe(afterBots);
  });

  it("computes sliding indicator geometry for LTR, RTL, and zero width", () => {
    expect(resolvePhoneSidebarIndicatorGeometry({ progress: 1, tabBarWidth: 0 })).toEqual({
      translateX: 0,
      width: 0,
    });

    expect(
      resolvePhoneSidebarIndicatorGeometry({ progress: 0, tabBarWidth: 300, insetX: 14 }),
    ).toEqual({
      translateX: 14,
      width: 72,
    });

    expect(
      resolvePhoneSidebarIndicatorGeometry({ progress: 1, tabBarWidth: 300, insetX: 14 }),
    ).toEqual({
      translateX: 114,
      width: 72,
    });

    expect(
      resolvePhoneSidebarIndicatorGeometry({
        progress: 2,
        tabBarWidth: 300,
        insetX: 14,
        isRTL: true,
      }),
    ).toEqual({
      translateX: -214,
      width: 72,
    });
  });
});
