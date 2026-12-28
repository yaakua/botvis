import { describe, expect, it } from "vite-plus/test";

import {
  SESSION_CENTER_PAGER_GROUPS,
  getSessionCenterGroupAtIndex,
  getSessionCenterGroupIndex,
  isSessionCenterPagerSettledAtBoundary,
  resolveSessionCenterPagerPageIndex,
  resolveSessionCenterPagerProgress,
  resolveSettledSessionCenterPagerGroup,
  shouldMountSessionCenterPagerPage,
} from "./sessionCenterPager.logic";

describe("sessionCenterPager.logic", () => {
  it("maps mobile grouping modes and clamped page indices consistently", () => {
    expect(SESSION_CENTER_PAGER_GROUPS).toEqual(["recent", "project", "tasks"]);
    expect(getSessionCenterGroupIndex("recent")).toBe(0);
    expect(getSessionCenterGroupIndex("project")).toBe(1);
    expect(getSessionCenterGroupIndex("tasks")).toBe(2);
    expect(getSessionCenterGroupIndex("bot")).toBe(0);

    expect(getSessionCenterGroupAtIndex(-1)).toBe("recent");
    expect(getSessionCenterGroupAtIndex(1)).toBe("project");
    expect(getSessionCenterGroupAtIndex(2)).toBe("tasks");
    expect(getSessionCenterGroupAtIndex(99)).toBe("tasks");
  });

  it("computes clamped progress and rounded page indices from horizontal scroll offsets", () => {
    expect(resolveSessionCenterPagerProgress({ offsetX: -40, pageWidth: 400 })).toBe(0);
    expect(resolveSessionCenterPagerProgress({ offsetX: 200, pageWidth: 400 })).toBe(0.5);
    expect(resolveSessionCenterPagerProgress({ offsetX: 1600, pageWidth: 400 })).toBe(2);
    expect(resolveSessionCenterPagerProgress({ offsetX: 200, pageWidth: 0 })).toBe(0);

    expect(resolveSessionCenterPagerPageIndex({ offsetX: 199, pageWidth: 400 })).toBe(0);
    expect(resolveSessionCenterPagerPageIndex({ offsetX: 201, pageWidth: 400 })).toBe(1);
    expect(resolveSessionCenterPagerPageIndex({ offsetX: 820, pageWidth: 400 })).toBe(2);
  });

  it("mounts active, immediate neighbor, and previously visited pages", () => {
    const visited = new Set<number>([0]);
    expect(
      shouldMountSessionCenterPagerPage({ pageIndex: 0, activeIndex: 0, visitedIndices: visited }),
    ).toBe(true);
    expect(
      shouldMountSessionCenterPagerPage({ pageIndex: 1, activeIndex: 0, visitedIndices: visited }),
    ).toBe(true);
    expect(
      shouldMountSessionCenterPagerPage({ pageIndex: 2, activeIndex: 0, visitedIndices: visited }),
    ).toBe(false);

    const visitedWithTasks = new Set<number>([0, 2]);
    expect(
      shouldMountSessionCenterPagerPage({
        pageIndex: 2,
        activeIndex: 0,
        visitedIndices: visitedWithTasks,
      }),
    ).toBe(true);
  });

  it("ignores intermediate programmatic scroll settle events and clears target on arrival", () => {
    expect(
      resolveSettledSessionCenterPagerGroup({
        offsetX: 400,
        pageWidth: 400,
        currentGroup: "tasks",
        programmaticTargetIndex: 2,
      }),
    ).toEqual({
      settledIndex: 1,
      nextGroup: null,
      clearProgrammaticTarget: false,
    });

    expect(
      resolveSettledSessionCenterPagerGroup({
        offsetX: 800,
        pageWidth: 400,
        currentGroup: "tasks",
        programmaticTargetIndex: 2,
      }),
    ).toEqual({
      settledIndex: 2,
      nextGroup: null,
      clearProgrammaticTarget: true,
    });
  });

  it("switches grouping mode when a user swipe settles on another page", () => {
    expect(
      resolveSettledSessionCenterPagerGroup({
        offsetX: 400,
        pageWidth: 400,
        currentGroup: "recent",
        programmaticTargetIndex: null,
      }),
    ).toEqual({
      settledIndex: 1,
      nextGroup: "project",
      clearProgrammaticTarget: false,
    });

    expect(
      resolveSettledSessionCenterPagerGroup({
        offsetX: 0,
        pageWidth: 400,
        currentGroup: "recent",
        programmaticTargetIndex: null,
      }),
    ).toEqual({
      settledIndex: 0,
      nextGroup: null,
      clearProgrammaticTarget: false,
    });
  });

  it("detects boundary-settled drags without momentum", () => {
    expect(
      isSessionCenterPagerSettledAtBoundary({
        offsetX: 400,
        pageWidth: 400,
        velocityX: 0,
      }),
    ).toBe(true);
    expect(
      isSessionCenterPagerSettledAtBoundary({
        offsetX: 400,
        pageWidth: 400,
        velocityX: 0.4,
      }),
    ).toBe(false);
    expect(
      isSessionCenterPagerSettledAtBoundary({
        offsetX: 260,
        pageWidth: 400,
        velocityX: 0,
      }),
    ).toBe(false);
  });
});
