import { countProjectBadges } from "@t3tools/client-runtime/state/workspace-badges";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  TAB_STATUS_BADGE_COLORS,
  computeBotsTabStatusCounts,
  computeUnifiedSessionsTabStatusCounts,
  formatTabBadgeAccessibilityLabel,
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
  it("sums pending approval, running, and unread counts while keeping highest-priority tone and breakdown", () => {
    const pending = resolveWorkspaceTabStatusBadge({
      running: 3,
      pendingApproval: 2,
      unread: 5,
    });
    expect(pending.status).toBe("pending_approval");
    expect(pending.count).toBe(10);
    expect(pending.badgeText).toBe("10");
    expect(pending.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.pending_approval);
    expect(pending.counts).toEqual({ pendingApproval: 2, running: 3, unread: 5 });

    const running = resolveWorkspaceTabStatusBadge({
      running: 3,
      pendingApproval: 0,
      unread: 5,
    });
    expect(running.status).toBe("running");
    expect(running.count).toBe(8);
    expect(running.badgeText).toBe("8");
    expect(running.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.running);
    expect(running.counts).toEqual({ pendingApproval: 0, running: 3, unread: 5 });

    const unread = resolveWorkspaceTabStatusBadge({
      running: 0,
      pendingApproval: 0,
      unread: 4,
    });
    expect(unread.status).toBe("unread");
    expect(unread.count).toBe(4);
    expect(unread.badgeText).toBe("4");
    expect(unread.badgeColor).toBe(TAB_STATUS_BADGE_COLORS.unread);

    expect(
      resolveWorkspaceTabStatusBadge({
        running: 120,
        pendingApproval: 0,
        unread: 50,
      }).badgeText,
    ).toBe("99+");

    const idle = resolveWorkspaceTabStatusBadge({
      running: 0,
      pendingApproval: 0,
      unread: 0,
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
      makeBot({ id: "bot-many", running: 3, waiting: 2 }),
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
      environmentId: "env-1" as EnvironmentId,
      bots,
      conversations: [{ id: "conv-1", botId: "bot-running", title: "" }],
      threads,
      localReadState: {
        "bot-read-override": { mode: "read", readAt: "2026-04-02T11:00:00.000Z" },
      },
    });

    expect(counts).toEqual({
      running: 5,
      pendingApproval: 1,
      unread: 2,
    });
  });

  it("computes projects status counts scoped to active environment and excludes bot threads", () => {
    const projects = [
      makeProject({ id: "proj-1" as ProjectId, environmentId: "env-1" as EnvironmentId }),
      makeProject({ id: "archived" as ProjectId, archivedAt: "2026-04-01T00:00:00Z" }),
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
        id: "t-input" as ThreadId,
        pendingSubagentRequest: "user_input",
        runtime: { status: "waiting" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "t-failed" as ThreadId,
        runtime: { status: "failed" } as EnvironmentThreadShell["runtime"],
      }),
      ...[
        { sidebarHidden: true },
        { lineage: { kind: "root", sideChat: true } },
        { lineage: { kind: "root", relationshipToParent: "subagent" } },
        { projectId: "archived" },
      ].map((overrides, index) =>
        makeThread({
          id: `hidden-${index}` as ThreadId,
          hasPendingApprovals: true,
          ...(overrides as Partial<EnvironmentThreadShell>),
        }),
      ),
      makeThread({
        id: "t-other-env" as ThreadId,
        environmentId: "env-2" as EnvironmentId,
        projectId: "proj-2" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const counts = countProjectBadges({
      environmentId: "env-1" as EnvironmentId,
      projects,
      threads,

      nowMs: Date.parse("2026-04-02T10:05:00.000Z"),
    });

    expect(counts).toEqual({
      running: 1,
      pendingApproval: 3,
      unread: 1,
    });
  });

  it("builds accessibility labels summarizing active status breakdown", () => {
    const badge = resolveWorkspaceTabStatusBadge({
      running: 2,
      pendingApproval: 1,
      unread: 3,
    });
    expect(formatTabBadgeAccessibilityLabel("Projects", badge, (en) => en)).toBe(
      "Projects, 1 awaiting approval or input, 2 running, 3 unread",
    );
    expect(formatTabBadgeAccessibilityLabel("项目", badge, (_en, zh) => zh)).toBe(
      "项目, 1 待审批或输入, 2 处理中, 3 未读",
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
      environmentId: "env-1" as EnvironmentId,
      bots,
      conversations: [{ id: "conv-live", botId: "bot-1", title: "" }],
      threads,
      localReadState: {},
    });

    expect(counts).toEqual({
      running: 0,
      pendingApproval: 0,
      unread: 1,
    });
  });

  it("does not count unassociated conversations as additional bots", () => {
    const counts = computeBotsTabStatusCounts({
      bots: [makeBot({ running: 2 })],
      conversations: [],
      threads: [
        makeThread({
          id: "botvis:conv:unmapped" as ThreadId,
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
      ],
      localReadState: {},
    });
    expect(counts).toEqual({ running: 2, pendingApproval: 0, unread: 0 });
  });

  it("ignores silent scheduled conversation completions in Bots tab unread badge count", () => {
    const counts = computeBotsTabStatusCounts({
      environmentId: "env-1" as EnvironmentId,
      bots: [
        makeBot({
          id: "bot-1",
          lastReadAt: "2026-04-02T09:00:00.000Z",
          lastCompletedAt: "2026-04-02T08:00:00.000Z",
          hasUnreadCompletion: false,
        }),
      ],
      conversations: [{ id: "conv_sched_silent_1", botId: "bot-1", title: "巡检", silent: true }],
      threads: [
        makeThread({
          id: "botvis:conv:conv_sched_silent_1" as ThreadId,
          latestRun: {
            status: "completed",
            completedAt: "2026-04-02T10:00:00.000Z",
          } as EnvironmentThreadShell["latestRun"],
        }),
      ],
      localReadState: {},
    });
    expect(counts).toEqual({ running: 0, pendingApproval: 0, unread: 0 });
  });

  it("computes unified sessions tab counts merging Bot and project sessions while respecting silent schedules", () => {
    const projects = [
      makeProject({ id: "proj-1" as ProjectId, environmentId: "env-1" as EnvironmentId }),
    ];
    const bots = [
      makeBot({ id: "botvis", name: "Botvis", running: 2 }),
      makeBot({ id: "ops", name: "统一站点运维", running: 1 }),
      makeBot({ id: "ideas", name: "创意收藏夹", running: 1 }),
      makeBot({
        id: "read-bot",
        name: "Read Bot",
        lastReadAt: "2026-04-02T10:30:00.000Z",
      }),
    ];
    const conversations = [
      { id: "c-botvis-1", botId: "botvis" },
      { id: "c-botvis-2", botId: "botvis" },
      { id: "c-ops-1", botId: "ops" },
      { id: "c-ideas-1", botId: "ideas" },
      { id: "c-silent", botId: "ops" },
      { id: "c-read", botId: "read-bot" },
    ];
    const threads = [
      makeThread({
        id: "botvis:conv:c-botvis-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:c-botvis-2" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:c-ops-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:c-ideas-1" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:c-silent" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "botvis:conv:c-read" as ThreadId,
        projectId: "botvis-chat-project" as ProjectId,
        lastVisitedAt: "2026-04-02T09:00:00.000Z",
        latestRun: {
          status: "completed",
          completedAt: "2026-04-02T10:00:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread({
        id: "p-1" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "p-2" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread({
        id: "p-3" as ThreadId,
        projectId: "proj-1" as ProjectId,
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const counts = computeUnifiedSessionsTabStatusCounts({
      environmentId: "env-1" as EnvironmentId,
      projects,
      threads,
      bots,
      conversations,
      localReadState: {},
      silentConversationIds: new Set(["c-silent"]),
      nowMs: Date.parse("2026-04-02T11:00:00.000Z"),
    });

    expect(counts).toEqual({
      pendingApproval: 0,
      running: 7,
      unread: 0,
    });
  });

  it("marks only the latest conversation of an unread never-read Bot and respects timeRange", () => {
    const counts = computeUnifiedSessionsTabStatusCounts({
      environmentId: "env-1" as EnvironmentId,
      projects: [],
      threads: [
        makeThread({
          id: "botvis:conv:c-old" as ThreadId,
          projectId: "botvis-chat-project" as ProjectId,
          createdAt: "2026-03-20T08:00:00.000Z",
          updatedAt: "2026-03-20T10:00:00.000Z",
          lastVisitedAt: null,
          latestRun: {
            status: "completed",
            completedAt: "2026-03-20T10:00:00.000Z",
          } as EnvironmentThreadShell["latestRun"],
        }),
        makeThread({
          id: "botvis:conv:c-new" as ThreadId,
          projectId: "botvis-chat-project" as ProjectId,
          updatedAt: "2026-04-02T10:00:00.000Z",
          lastVisitedAt: null,
          latestRun: {
            status: "completed",
            completedAt: "2026-04-02T10:00:00.000Z",
          } as EnvironmentThreadShell["latestRun"],
        }),
        makeThread({
          id: "proj-stale-unread" as ThreadId,
          projectId: "proj-1" as ProjectId,
          createdAt: "2026-03-10T08:00:00.000Z",
          updatedAt: "2026-03-10T10:00:00.000Z",
          lastVisitedAt: "2026-03-10T09:00:00.000Z",
          latestRun: {
            status: "completed",
            completedAt: "2026-03-10T10:00:00.000Z",
          } as EnvironmentThreadShell["latestRun"],
        }),
      ],
      bots: [
        makeBot({
          id: "bot-new",
          lastReadAt: null,
          lastCompletedAt: "2026-04-02T10:00:00.000Z",
          hasUnreadCompletion: true,
        }),
      ],
      conversations: [
        { id: "c-old", botId: "bot-new", updatedAt: "2026-03-20T10:00:00.000Z" },
        { id: "c-new", botId: "bot-new", updatedAt: "2026-04-02T10:00:00.000Z" },
      ],
      localReadState: {},
      timeRange: "3d",
      nowMs: Date.parse("2026-04-02T11:00:00.000Z"),
    });

    expect(counts).toEqual({
      pendingApproval: 0,
      running: 0,
      unread: 1,
    });
  });
});
