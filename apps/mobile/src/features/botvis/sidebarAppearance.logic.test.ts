import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_SIDEBAR_APPEARANCE,
  isMobileRequiredPcViewTab,
  mergeBotSidebarAppearancePatch,
  normalizeBotSidebarAppearance,
  resolveMobileDrawerWorkspaceTabs,
  resolveMobileSidebarViewPlacement,
  toggleMobileHiddenViewMode,
} from "./sidebarAppearance.logic";

describe("sidebarAppearance.logic", () => {
  it("normalizes missing or invalid appearance fields to PC-aligned defaults", () => {
    expect(normalizeBotSidebarAppearance(null)).toEqual(DEFAULT_BOT_SIDEBAR_APPEARANCE);
    expect(
      normalizeBotSidebarAppearance({
        botLayout: "bogus",
        recentSessionsEnabled: false,
        hiddenViewModes: ["tasks", "unknown", "tasks"],
      }),
    ).toEqual({
      botLayout: "hybrid",
      sessionCenterMode: "hidden",
      recentSessionsEnabled: false,
      hostSwitcherEnabled: false,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["tasks"],
    });
  });

  it("merges partial patches onto existing appearance", () => {
    const first = mergeBotSidebarAppearancePatch(null, {
      botLayout: "cards",
      hostSwitcherEnabled: true,
    });
    expect(first).toEqual({
      botLayout: "cards",
      sessionCenterMode: "status_bar",
      recentSessionsEnabled: true,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: false,
      hiddenViewModes: [],
    });

    const second = mergeBotSidebarAppearancePatch(first, {
      sessionCenterMode: "inline",
      hiddenViewModes: ["projects"],
    });
    expect(second).toEqual({
      botLayout: "cards",
      sessionCenterMode: "inline",
      recentSessionsEnabled: true,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["projects"],
    });
  });

  it("always keeps Bots and Sessions in the mobile bottom bar even when PC hides them or disables the switcher", () => {
    expect(isMobileRequiredPcViewTab("bots")).toBe(true);
    expect(isMobileRequiredPcViewTab("projects")).toBe(true);
    expect(isMobileRequiredPcViewTab("tasks")).toBe(false);

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: [],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads", "schedules"],
      drawerTabs: [],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["tasks"],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads"],
      drawerTabs: ["schedules"],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["bots", "projects"],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads", "schedules"],
      drawerTabs: [],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["bots", "projects", "tasks"],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads"],
      drawerTabs: ["schedules"],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["projects", "tasks"],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads"],
      drawerTabs: ["schedules"],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: false,
        hiddenViewModes: [],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads"],
      drawerTabs: ["schedules"],
      showBottomBar: true,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: false,
        hiddenViewModes: ["bots", "projects", "tasks"],
      }),
    ).toEqual({
      bottomTabs: ["bots", "threads"],
      drawerTabs: ["schedules"],
      showBottomBar: true,
    });
  });

  it("prevents mobile toggles from hiding Bots or Sessions while toggling optional views", () => {
    expect(toggleMobileHiddenViewMode([], "bots")).toEqual([]);
    expect(toggleMobileHiddenViewMode([], "projects")).toEqual([]);
    expect(toggleMobileHiddenViewMode(["bots"], "bots")).toEqual(["bots"]);
    expect(toggleMobileHiddenViewMode([], "tasks")).toEqual(["tasks"]);
    expect(toggleMobileHiddenViewMode(["bots", "tasks"], "tasks")).toEqual(["bots"]);
  });

  it("exposes all views in the drawer when currently viewing a drawer-only tab", () => {
    const placement = resolveMobileSidebarViewPlacement({
      viewSwitcherEnabled: true,
      hiddenViewModes: ["tasks"],
    });
    expect(resolveMobileDrawerWorkspaceTabs(placement, "bots")).toEqual(["schedules"]);
    expect(resolveMobileDrawerWorkspaceTabs(placement, "threads")).toEqual(["schedules"]);
    expect(resolveMobileDrawerWorkspaceTabs(placement, "schedules")).toEqual([
      "bots",
      "threads",
      "schedules",
    ]);
    expect(
      resolveMobileDrawerWorkspaceTabs(
        resolveMobileSidebarViewPlacement({
          viewSwitcherEnabled: true,
          hiddenViewModes: [],
        }),
        "bots",
      ),
    ).toEqual([]);
  });
});
