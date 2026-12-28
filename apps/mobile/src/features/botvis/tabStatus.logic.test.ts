import {
  resolveSessionCenterTabBadgeDisplay,
  type SessionCenterCounts,
} from "@t3tools/client-runtime/state/session-center";
import { countProjectBadges } from "@t3tools/client-runtime/state/workspace-badges";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_WORKSPACE_TAB_STATUS_BADGE,
  TAB_STATUS_BADGE_COLORS,
  buildBotConversationSessionSyncMaps,
  formatTabBadgeAccessibilityLabel,
  resolveWorkspaceTabStatusBadge,
  resolveWorkspaceTabStatusBadgeFromSessionCenterCounts,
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

  it("matches Session Center Recent tab badge count, text, and priority tone exactly", () => {
    const cases: ReadonlyArray<{
      readonly counts: SessionCenterCounts;
      readonly expectedStatus: "idle" | "pending_approval" | "running" | "unread" | "waiting";
      readonly expectedColor: string | null;
    }> = [
      {
        counts: { attentionCount: 0, runningCount: 0, unreadCount: 0, waitingCount: 0 },
        expectedStatus: "idle",
        expectedColor: null,
      },
      {
        counts: { attentionCount: 2, runningCount: 6, unreadCount: 3, waitingCount: 1 },
        expectedStatus: "pending_approval",
        expectedColor: TAB_STATUS_BADGE_COLORS.pending_approval,
      },
      {
        counts: { attentionCount: 0, runningCount: 6, unreadCount: 0, waitingCount: 0 },
        expectedStatus: "running",
        expectedColor: TAB_STATUS_BADGE_COLORS.running,
      },
      {
        counts: { attentionCount: 0, runningCount: 0, unreadCount: 4, waitingCount: 2 },
        expectedStatus: "unread",
        expectedColor: TAB_STATUS_BADGE_COLORS.unread,
      },
      {
        counts: { attentionCount: 0, runningCount: 0, unreadCount: 0, waitingCount: 3 },
        expectedStatus: "waiting",
        expectedColor: TAB_STATUS_BADGE_COLORS.waiting,
      },
      {
        counts: { attentionCount: 0, runningCount: 80, unreadCount: 30, waitingCount: 5 },
        expectedStatus: "running",
        expectedColor: TAB_STATUS_BADGE_COLORS.running,
      },
    ];

    for (const testCase of cases) {
      const recentDisplay = resolveSessionCenterTabBadgeDisplay(testCase.counts);
      const tabBadge = resolveWorkspaceTabStatusBadgeFromSessionCenterCounts(testCase.counts);
      expect(tabBadge.status).toBe(testCase.expectedStatus);
      expect(tabBadge.badgeColor).toBe(testCase.expectedColor);
      expect(tabBadge.count).toBe(recentDisplay?.total ?? 0);
      expect(tabBadge.badgeText).toBe(recentDisplay?.text ?? null);
    }

    expect(
      resolveWorkspaceTabStatusBadgeFromSessionCenterCounts({
        attentionCount: 0,
        runningCount: 0,
        unreadCount: 0,
        waitingCount: 0,
      }),
    ).toBe(EMPTY_WORKSPACE_TAB_STATUS_BADGE);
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

  it("builds accessibility labels summarizing active status breakdown including queued sessions", () => {
    const badge = resolveWorkspaceTabStatusBadgeFromSessionCenterCounts({
      attentionCount: 1,
      runningCount: 2,
      unreadCount: 3,
      waitingCount: 4,
    });
    expect(formatTabBadgeAccessibilityLabel("Sessions", badge, (en) => en)).toBe(
      "Sessions, 1 awaiting approval or input, 2 running, 3 unread, 4 queued",
    );
    expect(formatTabBadgeAccessibilityLabel("会话", badge, (_en, zh) => zh)).toBe(
      "会话, 1 待审批或输入, 2 处理中, 3 未读, 4 排队中",
    );
    expect(
      formatTabBadgeAccessibilityLabel("Bot", EMPTY_WORKSPACE_TAB_STATUS_BADGE, (_en, zh) => zh),
    ).toBe("Bot");
  });

  it("builds bot conversation read-sync maps marking only latest conversation of never-read unread Bot", () => {
    const maps = buildBotConversationSessionSyncMaps({
      bots: [
        makeBot({
          id: "bot-new",
          lastReadAt: null,
          lastCompletedAt: "2026-04-02T10:00:00.000Z",
          hasUnreadCompletion: true,
        }),
        makeBot({
          id: "bot-disabled",
          enabled: false,
        }),
      ],
      conversations: [
        { id: "c-old", botId: "bot-new", updatedAt: "2026-03-20T10:00:00.000Z" },
        { id: "c-new", botId: "bot-new", updatedAt: "2026-04-02T10:00:00.000Z" },
        { id: "c-disabled", botId: "bot-disabled", updatedAt: "2026-04-02T10:00:00.000Z" },
      ],
      localReadState: {},
    });

    expect(maps.botReadAtByConversationId.get("c-new")).toBe("1970-01-01T00:00:00.000Z");
    expect(maps.botReadAtByConversationId.has("c-old")).toBe(false);
    expect(maps.disabledConversationIds.has("c-disabled")).toBe(true);
  });
});
