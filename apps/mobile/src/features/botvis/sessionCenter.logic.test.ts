import { describe, expect, it } from "vite-plus/test";

import {
  resolveResumeChat,
  MOBILE_SESSION_CENTER_GROUPS,
  normalizeMobileSessionCenterGroupingMode,
  shouldShowSessionCenterHeaderMarkRead,
} from "./sessionCenter.logic";
import { phoneDrawerWidth } from "./phoneSessionDrawer.context";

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

it("resumes the exact environment and falls back to an accessible recent conversation", () => {
  const last = {
    threadId: "same",
    environmentId: "A",
    lastVisitedAt: "2026-01-01",
    lastActivityAt: "2026-01-01",
    isSilent: false,
    isArchived: false,
    isOffline: false,
  };
  const recent = { ...last, environmentId: "B", lastVisitedAt: "2026-02-01" };
  expect(resolveResumeChat([recent, last], last)).toBe(last);
  expect(resolveResumeChat([{ ...last, isArchived: true }, recent], last)).toBe(recent);
  expect(
    resolveResumeChat(
      [
        { ...last, isOffline: true },
        { ...recent, isSilent: true },
      ],
      last,
    ),
  ).toBeUndefined();
});

it("reserves a visible right-side chat peek for the temporary phone drawer", () => {
  for (const screenWidth of [320, 360, 393, 412, 430]) {
    const drawerWidth = phoneDrawerWidth(screenWidth);
    expect(screenWidth - drawerWidth).toBeGreaterThanOrEqual(72);
    expect(drawerWidth).toBeGreaterThanOrEqual(220);
    expect(drawerWidth).toBeLessThanOrEqual(360);
  }
});
