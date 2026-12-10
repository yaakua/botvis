import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  TAB_STATUS_BADGE_COLORS,
  computeBotsTabStatusCounts,
  computeProjectsTabStatusCounts,
  computeSessionsTabStatusCounts,
  formatTabBadgeAccessibilityLabel,
  formatTabBadgeCount,
  resolveWorkspaceTabStatusBadge,
} from "./tabStatus.logic";
import type { BotRosterItem } from "./types";

function makeBot(overrides: Partial<BotRosterItem> = {}): BotRosterItem {
  return {
    id: overrides.id ?? "bot-1",
    name: overrides.name ?? "Bot One",
    enabled: overrides.enabled ?? true,
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    running: 0,
    waiting: 0,
    approvals: 0,
    needsAction: 0,
    unread: 0,
    lastRunStatus: null,
    ...overrides,
  } as BotRosterItem;
}

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId: (overrides.environmentId ?? "env-1") as EnvironmentId,
    id: (overrides.id ?? "proj-1") as ProjectId,
    title: overrides.title ?? "Botvis",
    workspaceRoot: overrides.workspaceRoot ?? "/workspace/botvis",
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    ...overrides,
  } as EnvironmentProject;
}

function makeThread(overrides: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return {
    environmentId: "env-1" as EnvironmentId,
    id: "thread-1" as ThreadId,
    projectId: "proj-1" as ProjectId,
    title: "Session",
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    latestRun: null,
    lineage: { kind: "root" },
    source: { latestVisibleMessage: null },
    ...overrides,
  } as EnvironmentThreadShell;
}

describe("tabStatus.logic", () => {
  it("formats badge counts with 99+ cap", () => {
    expect(formatTabBadgeCount(0)).toBeNull();
    expect(formatTabBadgeCount(1)).toBe("1");
    expect(formatTabBadgeCount(99)).toBe("99");
    expect(formatTabBadgeCount(100)).toBe("99+");
  });

  it("prioritizes abnormal > running > unread > idle like PC status bar", () => {
    const abnormal = resolveWorkspaceTabStatusBadge({
      runningCount: 3,
      abnormalCount: 2,
      unreadCount: 5,
    });
    expect(abnormal.status).toBe("abnormal");
    expect(abnormal.count).toBe(2);
    expect(abnormal.badgeText).toBe("2");
    expect(abnormal.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.abnormal);

    const running = resolveWorkspaceTabStatusBadge({
      runningCount: 3,
      abnormalCount: 0,
      unreadCount: 5,
    });
    expect(running.status).toBe("running");
    expect(running.count).toBe(3);
    expect(running.badgeText).toBe("3");
    expect(running.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.running);

    const unread = resolveWorkspaceTabStatusBadge({
      runningCount: 0,
      abnormalCount: 0,
      unreadCount: 4,
    });
    expect(unread.status).toBe("unread");
    expect(unread.count).toBe(4);
    expect(unread.badgeText).toBe("4");
    expect(unread.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.unread);

    const idle = resolveWorkspaceTabStatusBadge({
      runningCount: 0,
      abnormalCount: 0,
      unreadCount: 0,
    });
    expect(idle.status).toBe("idle");
    expect(idle.badgeText).toBeNull();
    expect(idle.badgeColor).toBeNull();
  });

  it("computes bots status counts from roster, local read overrides, and live bot threads", () => {
    const bots = [
      makeBot({ id: "bot-running", running: 1, waiting: 1 }),
      makeBot({
        id: "bot-unread",
        lastCompletedAt: "2026-04-02T10:00:00.000Z",
        hasUnreadCompletion: true,
      }),
      makeBot({
        id: "bot-read-override",
        lastCompletedAt: "2026-04-02T10:00:00.000Z",
        hasUnreadCompletion: true,
      }),
      makeBot({
        id: "bot-failed",
        lastCompletedAt: "2026-04-02T10:00:00.000Z",
        hasUnreadCompletion: true,
        lastRunStatus: "failed",
      }),
      makeBot({ id: "bot-disabled", enabled: false, running: 5 }),
    ];

    const threads = [
      makeThread({
        id: "botvis:conv:conv-1" as ThreadId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        hasPendingApprovals: true,
      }),
      makeThread({
        id: "botvis:conv:conv-other-env" as ThreadId,
        environmentId: "env-2" as EnvironmentId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const counts = computeBotsTabStatusCounts({
      environmentId: "env-1",
      bots,
      conversations: [{ id: "conv-1", botId: "bot-running" }],
      threads,
      localReadState: {
        "bot-read-override": { mode: "read", readAt: "2026-04-02T11:00:00.000Z" },
      },
    });

    expect(counts).toEqual({
      runningCount: 2,
      abnormalCount: 2,
      unreadCount: 1,
    });
  });

  it("computes projects status counts scoped to active environment and excludes bot threads", () => {
    const projects = [
      makeProject({ id: "proj-1" as ProjectId, environmentId: "env-1" as EnvironmentId }),
      makeProject({ id: "proj-2" as ProjectId, environmentId: "env-2" as EnvironmentId }),
    ];

    const threads = [
      makeThread({
        id: "t-running" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "t-approval" as ThreadId,
        projectId: "proj-1" as ProjectId,
        hasPendingApprovals: true,
      }),
      makeThread({
        id: "t-unread" as ThreadId,
        projectId: "proj-1" as ProjectId,
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
        lastVisitedAt: "2026-04-02T09:00:00.000Z",
      }),
      makeThread({
        id: "botvis:conv:conv-ignored" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "t-other-env" as ThreadId,
        environmentId: "env-2" as EnvironmentId,
        projectId: "proj-2" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const counts = computeProjectsTabStatusCounts({
      environmentId: "env-1",
      workspaceProjects: projects,
      threads,
      scratchRootsByEnv: new Map(),
      now: "2026-04-02T10:05:00.000Z",
    });

    expect(counts).toEqual({
      runningCount: 1,
      abnormalCount: 1,
      unreadCount: 1,
    });
  });

  it("builds accessibility labels summarizing active status breakdown", () => {
    const badge = resolveWorkspaceTabStatusBadge({
      runningCount: 2,
      abnormalCount: 1,
      unreadCount: 3,
    });
    expect(formatTabBadgeAccessibilityLabel("Projects", badge, (en) => en)).toBe(
      "Projects, 1 alert, 2 running, 3 unread",
    );
    expect(formatTabBadgeAccessibilityLabel("项目", badge, (_en, zh) => zh)).toBe(
      "项目, 1 异常, 2 处理中, 3 未读",
    );
  });

  it("reflects newly completed bot turns immediately in unread badge count before roster refresh", () => {
    const bots = [
      makeBot({
        id: "bot-1",
        lastReadAt: "2026-04-02T09:00:00.000Z",
        lastCompletedAt: "2026-04-02T08:00:00.000Z",
        hasUnreadCompletion: false,
      }),
    ];
    const threads = [
      makeThread({
        id: "botvis:conv:conv-live" as ThreadId,
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
    ];

    const counts = computeBotsTabStatusCounts({
      environmentId: "env-1",
      bots,
      conversations: [{ id: "conv-live", botId: "bot-1" }],
      threads,
      localReadState: {},
    });

    expect(counts).toEqual({
      runningCount: 0,
      abnormalCount: 0,
      unreadCount: 1,
    });
  });

  it("counts unmapped live bot completions when roster has not mounted yet and computes session counts", () => {
    const threads = [
      makeThread({
        id: "botvis:conv:conv-unmapped" as ThreadId,
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
        lastVisitedAt: "2026-04-02T09:00:00.000Z",
      }),
      makeThread({
        id: "t-proj-running" as ThreadId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    expect(
      computeBotsTabStatusCounts({
        environmentId: "env-1",
        bots: [],
        conversations: [],
        threads,
        localReadState: {},
        now: "2026-04-02T10:05:00.000Z",
      }),
    ).toEqual({
      runningCount: 0,
      abnormalCount: 0,
      unreadCount: 1,
    });

    expect(
      computeSessionsTabStatusCounts({
        environmentId: "env-1",
        threads,
        now: "2026-04-02T10:05:00.000Z",
      }),
    ).toEqual({
      runningCount: 1,
      abnormalCount: 0,
      unreadCount: 1,
    });
  });
});
