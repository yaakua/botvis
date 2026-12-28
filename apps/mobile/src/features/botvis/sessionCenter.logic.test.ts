import { describe, expect, it } from "vite-plus/test";

import {
  MOBILE_SESSION_CENTER_GROUPS,
  normalizeMobileSessionCenterGroupingMode,
  shouldShowSessionCenterHeaderMarkRead,
} from "./sessionCenter.logic";

describe("mobile sessionCenter.logic", () => {
  it("excludes By Bot from mobile tabs and coerces bot/empty modes to recent", () => {
    expect(MOBILE_SESSION_CENTER_GROUPS).toEqual(["recent", "project", "tasks"]);
    expect(normalizeMobileSessionCenterGroupingMode("recent")).toBe("recent");
    expect(normalizeMobileSessionCenterGroupingMode("project")).toBe("project");
    expect(normalizeMobileSessionCenterGroupingMode("tasks")).toBe("tasks");
    expect(normalizeMobileSessionCenterGroupingMode("bot")).toBe("recent");
    expect(normalizeMobileSessionCenterGroupingMode(undefined)).toBe("recent");
    expect(normalizeMobileSessionCenterGroupingMode(null)).toBe("recent");
  });

  it("auto-toggles header mark-read button based on active tab, search, and unread count", () => {
    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: false,
        historyMode: false,
        groupingMode: "recent",
        unreadCount: 3,
      }),
    ).toBe(true);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: false,
        historyMode: false,
        groupingMode: "project",
        unreadCount: 1,
      }),
    ).toBe(true);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: false,
        historyMode: false,
        groupingMode: "tasks",
        unreadCount: 5,
      }),
    ).toBe(false);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: false,
        historyMode: true,
        groupingMode: "tasks",
        unreadCount: 2,
      }),
    ).toBe(true);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: false,
        historyMode: false,
        groupingMode: "recent",
        unreadCount: 0,
      }),
    ).toBe(false);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: true,
        searching: true,
        historyMode: false,
        groupingMode: "recent",
        unreadCount: 4,
      }),
    ).toBe(false);

    expect(
      shouldShowSessionCenterHeaderMarkRead({
        showControls: false,
        searching: false,
        historyMode: false,
        groupingMode: "recent",
        unreadCount: 4,
      }),
    ).toBe(false);
  });
});
