import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  DEFAULT_SESSION_TIME_RANGE,
  appendSessionQueryPage,
  combineEnvironmentSessionPages,
  overlayLiveSessionShells,
  partitionProjectPreviewThreads,
  presentQueriedThreadSessions,
  resolveSessionTimeRange,
  sessionTimeRangeDays,
} from "./sessionQuery.ts";

describe("sessionQuery", () => {
  it("resolves time range values with a 3d default", () => {
    expect(DEFAULT_SESSION_TIME_RANGE).toBe("3d");
    expect(resolveSessionTimeRange(undefined)).toBe("3d");
    expect(resolveSessionTimeRange("invalid")).toBe("3d");
    expect(resolveSessionTimeRange("1d")).toBe("1d");
    expect(resolveSessionTimeRange("7d")).toBe("7d");
    expect(resolveSessionTimeRange("all")).toBe("all");
    expect(sessionTimeRangeDays("1d")).toBe(1);
    expect(sessionTimeRangeDays("3d")).toBe(3);
    expect(sessionTimeRangeDays("7d")).toBe(7);
    expect(sessionTimeRangeDays("all")).toBeNull();
  });

  it("combines multi-environment session pages, appends without duplicates, and overlays live updates", () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
    const shell1 = { ...v2ThreadShell, id: ThreadId.make("t-1") };
    const shell2 = { ...v2ThreadShell, id: ThreadId.make("t-2") };
    const shell3 = { ...v2ThreadShell, id: ThreadId.make("t-3") };

    const combined = combineEnvironmentSessionPages([
      {
        environmentId: env1,
        result: {
          snapshotSequence: 1,
          threads: [shell1],
          nextCursor: {
            pinned: false,
            sortAt: "2026-12-09T10:00:00.000Z",
            threadId: ThreadId.make("t-1"),
          },
          hasMore: true,
          totalCount: 5,
          hiddenOlderCount: 10,
          counts: { activeCount: 1, abnormalCount: 2, unreadCount: 3 },
        },
      },
      {
        environmentId: env2,
        result: {
          snapshotSequence: 2,
          threads: [shell2],
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          hiddenOlderCount: 4,
          counts: { activeCount: 0, abnormalCount: 1, unreadCount: 2 },
        },
      },
    ]);

    expect(combined.threads.map((item) => `${item.environmentId}:${item.id}`)).toEqual([
      "env-1:t-1",
      "env-2:t-2",
    ]);
    expect(combined.counts).toEqual({ activeCount: 1, abnormalCount: 3, unreadCount: 5 });
    expect(combined.totalCount).toBe(6);
    expect(combined.hiddenOlderCount).toBe(14);
    expect(combined.hasMore).toBe(true);
    expect(combined.nextCursorByEnv["env-1"]).not.toBeNull();
    expect(combined.nextCursorByEnv["env-2"]).toBeNull();

    const page2 = presentQueriedThreadSessions(env1, [shell1, shell3]);
    const appended = appendSessionQueryPage(combined.threads, page2);
    expect(appended.map((item) => `${item.environmentId}:${item.id}`)).toEqual([
      "env-1:t-1",
      "env-2:t-2",
      "env-1:t-3",
    ]);

    const liveUpdated = { ...appended[0]!, title: "Updated live title" };
    const liveArchived = { ...appended[1]!, archivedAt: "2026-12-10T00:00:00.000Z" };
    const overlaid = overlayLiveSessionShells(
      appended,
      new Map([
        ["env-1:t-1", liveUpdated],
        ["env-2:t-2", liveArchived],
      ]),
    );
    expect(overlaid.map((item) => `${item.environmentId}:${item.id}:${item.title}`)).toEqual([
      "env-1:t-1:Updated live title",
      `env-1:t-3:${appended[2]!.title}`,
    ]);
  });

  it("ranks attention, running, and unread sessions ahead of newer read sessions across environments", () => {
    const env1 = EnvironmentId.make("env-1");
    const env2 = EnvironmentId.make("env-2");
    const readNewest = {
      ...v2ThreadShell,
      id: ThreadId.make("read-new"),
      updatedAt: DateTime.makeUnsafe("2026-12-09T12:00:00.000Z"),
      createdAt: DateTime.makeUnsafe("2026-12-09T12:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-09T12:05:00.000Z"),
    };
    const runningOlder = {
      ...v2ThreadShell,
      id: ThreadId.make("running-old"),
      latestRunId: RunId.make("run-live"),
      activeRunId: RunId.make("run-live"),
      status: "running" as const,
      updatedAt: DateTime.makeUnsafe("2026-12-09T10:00:00.000Z"),
      createdAt: DateTime.makeUnsafe("2026-12-09T10:00:00.000Z"),
    };

    const combined = combineEnvironmentSessionPages([
      {
        environmentId: env1,
        result: {
          snapshotSequence: 1,
          threads: [readNewest],
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          hiddenOlderCount: 0,
          counts: { activeCount: 0, abnormalCount: 0, unreadCount: 0 },
        },
      },
      {
        environmentId: env2,
        result: {
          snapshotSequence: 2,
          threads: [runningOlder],
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          hiddenOlderCount: 0,
          counts: { activeCount: 1, abnormalCount: 0, unreadCount: 0 },
        },
      },
    ]);

    expect(combined.threads.map((item) => item.id)).toEqual(["running-old", "read-new"]);
  });

  it("never truncates alwaysVisible threads in reduced project previews", () => {
    const items = [
      { id: "r1", priority: true },
      { id: "r2", priority: true },
      { id: "u1", priority: true },
      { id: "idle-1", priority: false },
      { id: "idle-2", priority: false },
      { id: "u2", priority: true },
    ];

    const mobilePreview = partitionProjectPreviewThreads({
      threads: items,
      previewLimit: 0,
      alwaysVisible: (item) => item.priority,
    });
    expect(mobilePreview.visibleThreads.map((item) => item.id)).toEqual(["r1", "r2", "u1", "u2"]);
    expect(mobilePreview.hiddenCount).toBe(2);

    const desktopPreview = partitionProjectPreviewThreads({
      threads: items,
      previewLimit: 4,
      alwaysVisible: (item) => item.priority,
    });
    expect(desktopPreview.visibleThreads.map((item) => item.id)).toEqual([
      "r1",
      "r2",
      "u1",
      "idle-1",
      "u2",
    ]);
    expect(desktopPreview.hiddenCount).toBe(1);
  });
});
