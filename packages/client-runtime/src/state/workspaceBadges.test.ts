import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { countAllSessionBadges, countBotBadges } from "./workspaceBadges.ts";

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
});
