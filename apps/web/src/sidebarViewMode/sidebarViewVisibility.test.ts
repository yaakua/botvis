import { describe, expect, it } from "vite-plus/test";

import { ALL_SIDEBAR_VIEW_MODES, resolveSidebarViewModePlacement } from "./sidebarViewVisibility";

describe("resolveSidebarViewModePlacement", () => {
  it("shows all three tabs in the bottom bar by default and none in More actions", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: [],
      }),
    ).toEqual({
      bottomModes: ["bots", "projects", "tasks"],
      moreMenuModes: [],
      showBottomBar: true,
    });
  });

  it("moves a single hidden tab into More actions while keeping the remaining two tabs at the bottom", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["tasks"],
      }),
    ).toEqual({
      bottomModes: ["bots", "projects"],
      moreMenuModes: ["tasks"],
      showBottomBar: true,
    });

    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["projects"],
      }),
    ).toEqual({
      bottomModes: ["bots", "tasks"],
      moreMenuModes: ["projects"],
      showBottomBar: true,
    });
  });

  it("hides the bottom bar and puts all three views into More actions when fewer than two tabs remain", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: true,
        hiddenViewModes: ["projects", "tasks"],
      }),
    ).toEqual({
      bottomModes: [],
      moreMenuModes: ALL_SIDEBAR_VIEW_MODES,
      showBottomBar: false,
    });
  });

  it("hides the bottom bar and puts all three views into More actions when the bottom switcher is disabled", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: false,
        hiddenViewModes: [],
      }),
    ).toEqual({
      bottomModes: [],
      moreMenuModes: ALL_SIDEBAR_VIEW_MODES,
      showBottomBar: false,
    });
  });
});
