import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

import {
  DEFAULT_SYNCED_SIDEBAR_APPEARANCE,
  areSidebarAppearancesEqual,
  extractSidebarAppearanceFromClientSettings,
  hasCustomSidebarAppearance,
  normalizeSidebarAppearance,
  sidebarAppearanceToClientSettingsPatch,
} from "./sidebarAppearanceSync.logic.ts";

describe("sidebarAppearanceSync.logic", () => {
  it("maps defaults symmetrically between ClientSettings and BotSidebarAppearancePreferences", () => {
    const extracted = extractSidebarAppearanceFromClientSettings(DEFAULT_CLIENT_SETTINGS);
    expect(extracted).toEqual(DEFAULT_SYNCED_SIDEBAR_APPEARANCE);
    expect(hasCustomSidebarAppearance(extracted)).toBe(false);

    const patch = sidebarAppearanceToClientSettingsPatch(extracted);
    expect(patch).toEqual({
      sidebarBotLayout: "hybrid",
      sidebarSessionCenterMode: "status_bar",
      sidebarRecentSessionsEnabled: true,
      sidebarHostSwitcherEnabled: false,
      sidebarViewSwitcherEnabled: false,
      sidebarHiddenViewModes: [],
    });
  });

  it("deduplicates and filters invalid hiddenViewModes and invalid botLayout", () => {
    const normalized = normalizeSidebarAppearance({
      botLayout: "invalid" as never,
      recentSessionsEnabled: false,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["tasks", "unknown" as never, "tasks", "projects"],
    });
    expect(normalized).toEqual({
      botLayout: "hybrid",
      sessionCenterMode: "hidden",
      recentSessionsEnabled: false,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: false,
      hiddenViewModes: ["tasks", "projects"],
    });
    expect(hasCustomSidebarAppearance(normalized)).toBe(true);
  });

  it("compares appearances structurally", () => {
    const a = normalizeSidebarAppearance({
      botLayout: "cards",
      recentSessionsEnabled: false,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: true,
      hiddenViewModes: ["projects"],
    });
    const b = normalizeSidebarAppearance({
      botLayout: "cards",
      recentSessionsEnabled: false,
      hostSwitcherEnabled: true,
      viewSwitcherEnabled: true,
      hiddenViewModes: ["projects"],
    });
    const c = normalizeSidebarAppearance({
      ...b,
      hiddenViewModes: ["tasks"],
    });
    expect(areSidebarAppearancesEqual(a, b)).toBe(true);
    expect(areSidebarAppearancesEqual(a, c)).toBe(false);
  });
});
