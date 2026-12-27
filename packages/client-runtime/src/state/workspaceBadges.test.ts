import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  countAllSessionBadges,
  countBotBadges,
  countProjectBadges,
  isScheduledTaskExecutionThread,
  resolveHiddenViewsMoreMenuBadge,
  resolveProjectThreadBadge,
} from "./workspaceBadges.ts";

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId: (overrides.environmentId ?? "env-1") as EnvironmentId,
    id: (overrides.id ?? "proj-1") as ProjectId,
    title: overrides.title ?? "botvis",
    workspaceRoot: overrides.workspaceRoot ?? "/workspace/botvis",
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    archivedAt: null,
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

describe("workspaceBadges", () => {
  it("counts active Bot sessions across bots instead of Bot entity count", () => {
    const bots = [
      { id: "botvis", running: 2, waiting: 0, approvals: 0, needsAction: 0, unread: false },
      { id: "ops", running: 1, waiting: 0, approvals: 0, needsAction: 0, unread: false },
      { id: "ideas", running: 1, waiting: 1, approvals: 0, needsAction: 0, unread: false },
      { id: "approval", running: 1, waiting: 0, approvals: 2, needsAction: 0, unread: false },
      { id: "unread", running: 0, waiting: 0, approvals: 0, needsAction: 0, unread: true },
      {
        id: "disabled",
        enabled: false,
        running: 4,
        waiting: 0,
        approvals: 1,
        needsAction: 0,
        unread: true,
      },
    ];

    expect(countBotBadges(bots, (bot) => bot.unread)).toEqual({
      pendingApproval: 2,
      running: 5,
      unread: 1,
    });
  });

  it("counts unified Bot and project sessions while respecting silent schedules and Bot read watermarks", () => {
    const projects = [
      makeProject({ id: "proj-1" as ProjectId }),
      makeProject({ id: "proj-archived" as ProjectId, archivedAt: "2026-04-01T00:00:00.000Z" }),
    ];

    const threads = [
      // 4 running Bot sessions across 3 Bots
      makeThread({
        id: "botvis:conv:botvis-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:botvis-2" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:ops-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:ideas-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Silent scheduled Bot session (running) should be ignored unless failed/attention
      makeThread({
        id: "botvis:conv:conv_sched_silent" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Disabled Bot session should be ignored
      makeThread({
        id: "botvis:conv:conv-disabled" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Completed Bot session cleared by bot-level read watermark
      makeThread({
        id: "botvis:conv:conv-read-by-bot" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        lastVisitedAt: "2026-04-02T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T09:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Completed Bot session still unread
      makeThread({
        id: "botvis:conv:conv-unread" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        lastVisitedAt: "2026-04-02T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T09:30:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Internal non-conversation task thread in botvis-chat-project should be excluded
      makeThread({
        id: "botvis:task:task-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // 3 running project sessions
      makeThread({
        id: "proj-run-1" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "proj-run-2" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "proj-run-3" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Project session awaiting approval
      makeThread({
        id: "proj-approval" as ThreadId,
        projectId: "proj-1" as ProjectId,
        hasPendingApprovals: true,
      }),
      // Archived project thread excluded
      makeThread({
        id: "proj-archived-run" as ThreadId,
        projectId: "proj-archived" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const counts = countAllSessionBadges({
      environmentId: "env-1",
      projects,
      threads,
      silentConversationIds: new Set(["conv_sched_silent"]),
      disabledConversationIds: new Set(["conv-disabled"]),
      botReadAtByConversationId: new Map([["conv-read-by-bot", "2026-04-02T10:00:00.000Z"]]),
      nowMs: Date.parse("2026-04-02T10:05:00.000Z"),
    });

    expect(counts).toEqual({
      pendingApproval: 1,
      running: 7,
      unread: 1,
    });
  });

  it("handles run-suffixed and forked Bot threads, settled failures, and cutoffMs time windows", () => {
    const projects = [makeProject({ id: "proj-1" as ProjectId })];
    const nowMs = Date.parse("2026-04-10T12:00:00.000Z");
    const cutoff3dMs = nowMs - 3 * 24 * 60 * 60 * 1000;

    const threads = [
      // Run-suffixed silent schedule thread should match silentConversationIds by base convId
      makeThread({
        id: "botvis:conv:conv_sched_silent:r9" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Forked Bot conversation (UUID in botvis-chat-project) should be included
      makeThread({
        id: "11111111-2222-4333-8444-555555555555" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      // Unread project thread older than 3d should be excluded when cutoffMs is set
      makeThread({
        id: "proj-old-unread" as ThreadId,
        projectId: "proj-1" as ProjectId,
        updatedAt: "2026-04-01T10:00:00.000Z",
        lastVisitedAt: "2026-04-01T09:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-01T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Unread project thread within 3d should be counted
      makeThread({
        id: "proj-recent-unread" as ThreadId,
        projectId: "proj-1" as ProjectId,
        updatedAt: "2026-04-09T10:00:00.000Z",
        lastVisitedAt: "2026-04-09T09:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-09T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Settled failed thread should not inflate unread count
      makeThread({
        id: "proj-settled-failed" as ThreadId,
        projectId: "proj-1" as ProjectId,
        settledOverride: "settled",
        runtime: { status: "failed" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    expect(
      countAllSessionBadges({
        environmentId: "env-1",
        projects,
        threads,
        silentConversationIds: new Set(["conv_sched_silent"]),
        cutoffMs: cutoff3dMs,
        nowMs,
      }),
    ).toEqual({
      pendingApproval: 0,
      running: 1,
      unread: 1,
    });
  });

  it("treats waiting/background-idle threads as running and clears seen, snoozed, or auto-resuming usage_limit failures", () => {
    const nowMs = Date.parse("2026-04-10T12:00:00.000Z");

    const waitingOnBg = makeThread({
      runtime: { status: "idle" } as EnvironmentThreadShell["runtime"],
      lastVisitedAt: "2026-04-10T10:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-04-10T11:00:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });
    expect(resolveProjectThreadBadge(waitingOnBg, nowMs)).toBe("running");

    const unseenLimit = makeThread({
      runtime: {
        status: "failed",
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-04-10T16:00:00.000Z",
        updatedAt: "2026-04-10T11:00:00.000Z",
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-limit" as never,
        status: "failed",
        requestedAt: "2026-04-10T10:55:00.000Z",
        startedAt: "2026-04-10T10:55:01.000Z",
        completedAt: "2026-04-10T11:00:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-04-10T10:00:00.000Z",
    });
    expect(resolveProjectThreadBadge(unseenLimit, nowMs)).toBe("pending_approval");
    expect(
      resolveProjectThreadBadge(
        { ...unseenLimit, lastVisitedAt: "2026-04-10T11:05:00.000Z" },
        nowMs,
      ),
    ).toBeNull();
    expect(
      resolveProjectThreadBadge(
        {
          ...unseenLimit,
          snoozedAt: "2026-04-10T11:05:00.000Z",
          snoozedUntil: "2026-04-10T16:00:00.000Z",
        },
        nowMs,
      ),
    ).toBeNull();
    expect(
      resolveProjectThreadBadge(
        {
          ...unseenLimit,
          limitRecovery: {
            runId: "run-limit" as never,
            resetAt: "2026-04-10T16:00:00.000Z",
            autoResume: true,
            snooze: false,
          },
        },
        nowMs,
      ),
    ).toBeNull();
  });

  it("excludes scheduled task execution threads from countAllSessionBadges and countProjectBadges", () => {
    const projects = [makeProject({ id: "proj-1" as ProjectId })];
    const nowMs = Date.parse("2026-04-10T12:00:00.000Z");
    const threads = [
      // Bot scheduled child conversation (unread)
      makeThread({
        id: "botvis:conv:conv_sched_monitor_1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        lastVisitedAt: "2026-04-10T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-10T09:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Host scheduled task thread identified by scheduledTaskThreadKeys (unread)
      makeThread({
        id: "host-sched-thread-1" as ThreadId,
        projectId: "proj-1" as ProjectId,
        lastVisitedAt: "2026-04-10T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-10T09:05:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Regular unread Bot conversation
      makeThread({
        id: "botvis:conv:conv-regular-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        lastVisitedAt: "2026-04-10T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-10T09:10:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      // Regular unread Project thread
      makeThread({
        id: "proj-regular-1" as ThreadId,
        projectId: "proj-1" as ProjectId,
        lastVisitedAt: "2026-04-10T08:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-10T09:15:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
    ];

    const scheduledTaskThreadKeys = new Set(["env-1:host-sched-thread-1"]);
    expect(isScheduledTaskExecutionThread(threads[0]!, scheduledTaskThreadKeys)).toBe(true);
    expect(isScheduledTaskExecutionThread(threads[1]!, scheduledTaskThreadKeys)).toBe(true);
    expect(isScheduledTaskExecutionThread(threads[2]!, scheduledTaskThreadKeys)).toBe(false);

    expect(
      countAllSessionBadges({
        environmentId: "env-1",
        projects,
        threads,
        scheduledTaskThreadKeys,
        nowMs,
      }),
    ).toEqual({
      pendingApproval: 0,
      running: 0,
      unread: 2,
    });

    expect(
      countProjectBadges({
        environmentId: "env-1",
        projects,
        threads,
        scheduledTaskThreadKeys,
        nowMs,
      }),
    ).toEqual({
      pendingApproval: 0,
      running: 0,
      unread: 1,
    });
  });

  it("aggregates hidden sidebar view badges and extra unread count for the More menu icon", () => {
    expect(
      resolveHiddenViewsMoreMenuBadge({
        hiddenViewCounts: [],
        extraUnreadCount: 0,
      }),
    ).toBeNull();

    expect(
      resolveHiddenViewsMoreMenuBadge({
        hiddenViewCounts: [{ pendingApproval: 0, running: 2, unread: 12 }],
        extraUnreadCount: 3,
      }),
    ).toEqual({
      tone: "unread",
      count: 15,
      text: "15",
      pendingApproval: 0,
      running: 2,
      unread: 15,
    });

    expect(
      resolveHiddenViewsMoreMenuBadge({
        hiddenViewCounts: [{ pendingApproval: 2, running: 1, unread: 5 }],
      }),
    ).toEqual({
      tone: "pending_approval",
      count: 7,
      text: "7",
      pendingApproval: 2,
      running: 1,
      unread: 5,
    });

    expect(
      resolveHiddenViewsMoreMenuBadge({
        hiddenViewCounts: [{ pendingApproval: 0, running: 4, unread: 0 }],
      }),
    ).toEqual({
      tone: "running",
      count: 4,
      text: "4",
      pendingApproval: 0,
      running: 4,
      unread: 0,
    });

    expect(
      resolveHiddenViewsMoreMenuBadge({
        hiddenViewCounts: [{ pendingApproval: 0, running: 0, unread: 120 }],
      })?.text,
    ).toBe("99+");
  });
});
