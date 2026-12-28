import { describe, expect, it } from "vite-plus/test";

import { ALL_SIDEBAR_VIEW_MODES, resolveSidebarViewModePlacement } from "./sidebarViewVisibility";

describe("resolveSidebarViewModePlacement", () => {
  it("shows all three tabs in the bottom bar when enabled", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: true,
      }),
    ).toEqual({
      bottomModes: ALL_SIDEBAR_VIEW_MODES,
      showBottomBar: true,
    });
  });

  it("hides the bottom bar when disabled", () => {
    expect(
      resolveSidebarViewModePlacement({
        viewSwitcherEnabled: false,
      }),
    ).toEqual({
      bottomModes: [],
      showBottomBar: false,
    });
  });
});
