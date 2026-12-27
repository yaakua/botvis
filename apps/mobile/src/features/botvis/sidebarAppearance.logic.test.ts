import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_SIDEBAR_APPEARANCE,
  mergeBotSidebarAppearancePatch,
  normalizeBotSidebarAppearance,
  resolveMobileSidebarViewPlacement,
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
      viewSwitcherEnabled: true,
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
      viewSwitcherEnabled: true,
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
      viewSwitcherEnabled: true,
      hiddenViewModes: ["projects"],
    });
  });

  it("mirrors PC view switcher placement rules on mobile tabs and drawer", () => {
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
        hiddenViewModes: ["projects", "tasks"],
      }),
    ).toEqual({
      bottomTabs: [],
      drawerTabs: ["bots", "threads", "schedules"],
      showBottomBar: false,
    });

    expect(
      resolveMobileSidebarViewPlacement({
        viewSwitcherEnabled: false,
        hiddenViewModes: [],
      }),
    ).toEqual({
      bottomTabs: [],
      drawerTabs: ["bots", "threads", "schedules"],
      showBottomBar: false,
    });
  });
});
