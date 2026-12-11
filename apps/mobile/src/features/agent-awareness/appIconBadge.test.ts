import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it, vi } from "vite-plus/test";

import { createAppIconBadgeSynchronizer, type AppIconBadgeDriver } from "./appIconBadge.logic";

const NOW = "2026-12-10T12:00:00.000Z";

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: id as EnvironmentThreadShell["id"],
    environmentId: "env-1" as EnvironmentThreadShell["environmentId"],
    projectId: "proj-1" as EnvironmentThreadShell["projectId"],
    title: `Thread ${id}`,
    branch: null,
    createdAt: "2026-12-10T09:00:00.000Z",
    updatedAt: "2026-12-10T11:30:00.000Z",
    archivedAt: null,
    deletedAt: null,
    sidebarHidden: false,
    pinnedAt: null,
    activeOrderKey: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAt: null,
    lastVisitedAt: "2026-12-10T11:00:00.000Z",
    interactionMode: "default",
    providerInstanceId: "codex-default" as EnvironmentThreadShell["providerInstanceId"],
    providerInstanceHistory: [],
    modelSelection: null,
    runtime: null,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    blockedOnThreadWait: false,
    latestUserAuthoredMessageAt: null,
    linkedProjectIds: [],
    lineage: {
      rootThreadId: id as EnvironmentThreadShell["id"],
      parentThreadId: null,
      parentTurnId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    source: {
      latestVisibleMessage: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

function makeDriver(overrides: Partial<AppIconBadgeDriver> = {}) {
  const setBadgeCount = vi.fn(async () => undefined);
  const requestBadgePermission = vi.fn(async () => true);
  const getBadgePermissionGranted = vi.fn(async () => ({
    granted: true,
    canAskAgain: true,
  }));
  const driver: AppIconBadgeDriver = {
    isSupportedPlatform: () => true,
    getBadgePermissionGranted,
    requestBadgePermission,
    setBadgeCount,
    subscribeAppState: () => () => {},
    ...overrides,
  };
  return {
    driver,
    setBadgeCount: driver.setBadgeCount,
    requestBadgePermission: driver.requestBadgePermission,
    getBadgePermissionGranted: driver.getBadgePermissionGranted,
  };
}

describe("appIconBadge", () => {
  it("sets badge to attention + unread count and decrements when read on another client", async () => {
    const { driver, setBadgeCount } = makeDriver();
    const sync = createAppIconBadgeSynchronizer(driver, { now: () => NOW });

    const pendingApproval = makeThread("t-approval", { hasPendingApprovals: true });
    const unreadCompleted = makeThread("t-unread", {
      latestRun: {
        runId: "run-1",
        status: "completed",
        requestedAt: "2026-12-10T11:10:00.000Z",
        startedAt: "2026-12-10T11:10:01.000Z",
        completedAt: "2026-12-10T11:20:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-10T11:00:00.000Z",
    });

    await sync.syncThreads([pendingApproval, unreadCompleted]);
    expect(setBadgeCount).toHaveBeenCalledTimes(1);
    expect(setBadgeCount).toHaveBeenLastCalledWith(2);

    // Same count does not re-emit.
    await sync.syncThreads([pendingApproval, unreadCompleted]);
    expect(setBadgeCount).toHaveBeenCalledTimes(1);

    // Marked read on another client (desktop/web) advances lastVisitedAt.
    const readOnDesktop = makeThread("t-unread", {
      latestRun: unreadCompleted.latestRun,
      lastVisitedAt: "2026-12-10T11:25:00.000Z",
    });
    await sync.syncThreads([pendingApproval, readOnDesktop]);
    expect(setBadgeCount).toHaveBeenLastCalledWith(1);

    // Approval resolved clears the badge to 0.
    const resolvedApproval = makeThread("t-approval", { hasPendingApprovals: false });
    await sync.syncThreads([resolvedApproval, readOnDesktop]);
    expect(setBadgeCount).toHaveBeenLastCalledWith(0);
  });

  it("requests badge permission once when count > 0 and does not prompt again if denied", async () => {
    const { driver, setBadgeCount, requestBadgePermission } = makeDriver({
      getBadgePermissionGranted: vi.fn(async () => ({ granted: false, canAskAgain: true })),
      requestBadgePermission: vi.fn(async () => false),
    });
    const sync = createAppIconBadgeSynchronizer(driver, { now: () => NOW });

    // No prompt when count is 0.
    await sync.syncThreads([]);
    expect(requestBadgePermission).not.toHaveBeenCalled();
    expect(setBadgeCount).not.toHaveBeenCalled();

    const unread = makeThread("t-approval", { hasPendingApprovals: true });
    await sync.syncThreads([unread]);
    expect(requestBadgePermission).toHaveBeenCalledTimes(1);
    expect(setBadgeCount).not.toHaveBeenCalled();

    // Subsequent updates do not re-prompt after denial.
    const secondUnread = makeThread("t-input", { hasPendingUserInput: true });
    await sync.syncThreads([unread, secondUnread]);
    expect(requestBadgePermission).toHaveBeenCalledTimes(1);
    expect(setBadgeCount).not.toHaveBeenCalled();
  });
});
