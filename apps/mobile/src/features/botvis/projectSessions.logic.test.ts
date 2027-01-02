import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SESSION_TIME_RANGE,
  applyLocalThreadVisits,
  buildMarkUnreadThreadsReadPlan,
  buildProjectInlineSessionsSummary,
  classifyProjectSession,
  collectPendingBatchTargets,
  filterThreadsBySessionStatus,
  filterThreadsBySessionTimeRange,
  filterUnifiedSessionThreads,
  resolveProjectSessionDotClassName,
  resolveProjectSessionStatusTone,
  resolveProjectSessionTitlePresentation,
  resolveSessionTimeRange,
  resolveSessionsViewMode,
  resolveThreadBotBadge,
  resolveUnifiedThreadDisplayTitle,
  summarizePendingBatchSelection,
  summarizeSessionStatusCounts,
  toggleSessionStatusFilter,
} from "./projectSessions.logic";
import {
  resolveThreadRowTitlePresentation,
  shouldRecedeThreadRow,
} from "../threads/thread-row-emphasis";

const NOW = "2026-12-09T12:00:00.000Z";

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: id as EnvironmentThreadShell["id"],
    environmentId: "env-1" as EnvironmentThreadShell["environmentId"],
    projectId: "proj-1" as EnvironmentThreadShell["projectId"],
    title: `Session ${id}`,
    branch: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    activeOrderKey: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAt: null,
    lastVisitedAt: "2026-12-09T11:00:00.000Z",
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
      relationshipToParent: null,
      sideChat: false,
    },
    source: {
      latestVisibleMessage: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("projectSessions.logic", () => {
  it("classifies running, abnormal, unread, and idle sessions", () => {
    const running = makeThread("running", {
      runtime: {
        status: "running",
        activeRunId: "run-1",
        providerInstanceId: "codex-default",
        providerName: "codex",
        lastError: null,
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
    });
    const failed = makeThread("failed", {
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: "codex-default",
        providerName: "codex",
        lastError: "boom",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-fail",
        status: "failed",
        requestedAt: "2026-12-09T11:20:00.000Z",
        startedAt: "2026-12-09T11:20:01.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const approval = makeThread("approval", {
      hasPendingApprovals: true,
    });
    const unread = makeThread("unread", {
      latestRun: {
        runId: "run-done",
        status: "completed",
        requestedAt: "2026-12-09T11:10:00.000Z",
        startedAt: "2026-12-09T11:10:01.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const idle = makeThread("idle", {
      latestRun: {
        runId: "run-old",
        status: "completed",
        requestedAt: "2026-12-09T10:10:00.000Z",
        startedAt: "2026-12-09T10:10:01.000Z",
        completedAt: "2026-12-09T10:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });

    expect(classifyProjectSession(running, { now: NOW })).toBe("running");
    expect(classifyProjectSession(failed, { now: NOW })).toBe("abnormal");
    expect(classifyProjectSession(approval, { now: NOW })).toBe("abnormal");
    expect(classifyProjectSession(unread, { now: NOW })).toBe("unread");
    expect(classifyProjectSession(idle, { now: NOW })).toBe("idle");
  });

  it("shows every running, abnormal, and unread session inline stably ordered by createdAt descending", () => {
    const threads = [
      makeThread("idle-1", {
        createdAt: "2026-12-09T11:59:00.000Z",
        updatedAt: "2026-12-09T11:59:00.000Z",
      }),
      makeThread("unread-1", {
        createdAt: "2026-12-09T09:10:00.000Z",
        updatedAt: "2026-12-09T11:50:00.000Z",
        latestRun: {
          runId: "r-u1",
          status: "completed",
          completedAt: "2026-12-09T11:50:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("unread-2", {
        createdAt: "2026-12-09T09:50:00.000Z",
        updatedAt: "2026-12-09T11:55:00.000Z",
        latestRun: {
          runId: "r-u2",
          status: "completed",
          completedAt: "2026-12-09T11:55:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("abnormal-1", {
        createdAt: "2026-12-09T09:20:00.000Z",
        updatedAt: "2026-12-09T11:40:00.000Z",
        hasPendingApprovals: true,
      }),
      makeThread("abnormal-2", {
        createdAt: "2026-12-09T09:40:00.000Z",
        updatedAt: "2026-12-09T11:45:00.000Z",
        hasPendingUserInput: true,
      }),
      makeThread("running-1", {
        createdAt: "2026-12-09T09:30:00.000Z",
        updatedAt: "2026-12-09T11:58:00.000Z",
        runtime: { status: "running", activeRunId: "r1" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("running-2", {
        createdAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T11:20:00.000Z",
        runtime: { status: "running", activeRunId: "r2" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const summary = buildProjectInlineSessionsSummary(threads, { now: NOW });

    expect(summary.activeCount).toBe(2);
    expect(summary.abnormalCount).toBe(2);
    expect(summary.unreadCount).toBe(2);
    expect(summary.priorityCount).toBe(6);
    expect(summary.hasMoreSessions).toBe(true);
    expect(summary.inlineThreads.map((t) => t.id)).toEqual([
      "running-2",
      "unread-2",
      "abnormal-2",
      "running-1",
      "abnormal-1",
      "unread-1",
    ]);
    expect(summary.sortedThreads.at(-1)?.id).toBe("idle-1");
  });

  it("sets hasMoreSessions to false when all project threads are shown inline", () => {
    const running = makeThread("running-only", {
      runtime: { status: "running", activeRunId: "r1" } as EnvironmentThreadShell["runtime"],
    });
    const summary = buildProjectInlineSessionsSummary([running], { now: NOW });
    expect(summary.inlineThreads.map((t) => t.id)).toEqual(["running-only"]);
    expect(summary.hasMoreSessions).toBe(false);
  });

  it("resolves distinct status tones and semantic dot classes", () => {
    const t = (_en: string, zh: string) => zh;
    const running = makeThread("running", {
      runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
    });
    const approval = makeThread("approval", { hasPendingApprovals: true });
    const input = makeThread("input", { hasPendingUserInput: true });
    const failed = makeThread("failed", {
      runtime: {
        status: "failed",
        activeRunId: null,
        lastError: "boom",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "r-f",
        status: "failed",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const unread = makeThread("unread", {
      latestRun: {
        runId: "r-u",
        status: "completed",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });

    expect(resolveProjectSessionStatusTone(running, t, { now: NOW })).toMatchObject({
      label: "运行中",
      textClassName: "text-adaptive-sky-700-300",
      dotClassName: "bg-adaptive-sky-600-400",
      breathing: true,
    });
    expect(resolveProjectSessionStatusTone(approval, t, { now: NOW })).toMatchObject({
      label: "待审批",
      textClassName: "text-adaptive-amber-700-300",
      dotClassName: "bg-adaptive-amber-700-400",
    });
    expect(resolveProjectSessionStatusTone(input, t, { now: NOW })).toMatchObject({
      label: "待输入",
      textClassName: "text-adaptive-indigo-600-300",
      dotClassName: "bg-adaptive-indigo-600-300",
    });
    expect(resolveProjectSessionStatusTone(failed, t, { now: NOW })).toMatchObject({
      label: "失败",
      textClassName: "text-adaptive-red-700-300",
      dotClassName: "bg-adaptive-red-700-300",
    });
    expect(resolveProjectSessionStatusTone(unread, t, { now: NOW })).toMatchObject({
      label: "未读",
      textClassName: "text-adaptive-emerald-700-300",
      dotClassName: "bg-adaptive-emerald-600-400",
    });

    expect(resolveProjectSessionDotClassName(running, { now: NOW })).toBe(
      "bg-adaptive-sky-600-400",
    );
    expect(resolveProjectSessionDotClassName(approval, { now: NOW })).toBe(
      "bg-adaptive-amber-700-400",
    );
    expect(resolveProjectSessionDotClassName(input, { now: NOW })).toBe(
      "bg-adaptive-indigo-600-300",
    );
    expect(resolveProjectSessionDotClassName(failed, { now: NOW })).toBe("bg-adaptive-red-700-300");
    expect(resolveProjectSessionDotClassName(unread, { now: NOW })).toBe(
      "bg-adaptive-emerald-600-400",
    );

    expect(
      summarizeSessionStatusCounts([running, approval, unread, makeThread("idle")], { now: NOW }),
    ).toEqual({
      activeCount: 1,
      abnormalCount: 1,
      unreadCount: 1,
    });
    expect(shouldRecedeThreadRow({ status: "working", selected: false })).toBe(false);
    expect(shouldRecedeThreadRow({ status: "waiting", selected: false })).toBe(false);
    expect(resolveSessionsViewMode(undefined)).toBe("sessions");
    expect(resolveSessionsViewMode("projects")).toBe("projects");
    expect(resolveSessionsViewMode("sessions")).toBe("sessions");
  });

  it("toggles and filters sessions by status pill", () => {
    const running = makeThread("running", {
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: "codex" as never,
        providerName: "Codex",
        lastError: null,
        updatedAt: NOW,
      },
    });
    const approval = makeThread("approval", { hasPendingApprovals: true });
    const unread = makeThread("unread", {
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
      latestRun: {
        runId: "r-1" as never,
        status: "completed",
        requestedAt: "2026-12-09T11:09:00.000Z",
        startedAt: "2026-12-09T11:10:00.000Z",
        completedAt: "2026-12-09T11:20:00.000Z",
        assistantMessageId: null,
      },
    });
    const idle = makeThread("idle");
    const all = [running, approval, unread, idle];

    expect(toggleSessionStatusFilter(null, "running")).toBe("running");
    expect(toggleSessionStatusFilter("running", "running")).toBeNull();
    expect(toggleSessionStatusFilter("running", "unread")).toBe("unread");

    expect(filterThreadsBySessionStatus(all, null, { now: NOW }).map((item) => item.id)).toEqual([
      "running",
      "approval",
      "unread",
      "idle",
    ]);
    expect(
      filterThreadsBySessionStatus(all, "running", { now: NOW }).map((item) => item.id),
    ).toEqual(["running"]);
    expect(
      filterThreadsBySessionStatus(all, "abnormal", { now: NOW }).map((item) => item.id),
    ).toEqual(["approval"]);
    expect(
      filterThreadsBySessionStatus(all, "unread", { now: NOW }).map((item) => item.id),
    ).toEqual(["unread"]);
  });

  it("maps mobile thread title colors and weight by session status", () => {
    const base = {
      foregroundClassName: "text-foreground",
      mutedForegroundClassName: "text-foreground-muted",
      selectedForegroundClassName: "text-thread-selected-foreground",
    };

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "ready",
        isActive: false,
        isUnread: false,
      }),
    ).toEqual({
      colorClassName: "text-foreground-muted",
      bold: false,
    });

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "ready",
        isActive: false,
        isUnread: true,
      }),
    ).toEqual({
      colorClassName: "text-foreground",
      bold: true,
    });

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "working",
        isActive: true,
        isUnread: false,
      }),
    ).toEqual({
      colorClassName: "text-foreground",
      bold: true,
    });

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "failed",
        isActive: false,
        isUnread: false,
      }),
    ).toEqual({
      colorClassName: "text-adaptive-red-700-300",
      bold: true,
    });

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "approval",
        isActive: false,
        isUnread: false,
      }),
    ).toEqual({
      colorClassName: "text-adaptive-amber-700-300",
      bold: true,
    });

    expect(
      resolveThreadRowTitlePresentation({
        ...base,
        status: "input",
        isActive: false,
        isUnread: false,
      }),
    ).toEqual({
      colorClassName: "text-adaptive-indigo-600-300",
      bold: true,
    });

    expect(resolveProjectSessionTitlePresentation(makeThread("idle"), { now: NOW })).toMatchObject({
      colorClassName: "text-foreground-muted",
      bold: false,
    });
  });

  it("filters sessions by time range while preserving running, pinned, and search bypass", () => {
    expect(DEFAULT_SESSION_TIME_RANGE).toBe("3d");
    expect(resolveSessionTimeRange(undefined)).toBe("3d");
    expect(resolveSessionTimeRange("1d")).toBe("1d");
    expect(resolveSessionTimeRange("7d")).toBe("7d");
    expect(resolveSessionTimeRange("all")).toBe("all");
    expect(resolveSessionTimeRange("invalid")).toBe("3d");

    const recentUnread = makeThread("recent-unread", {
      updatedAt: "2026-12-08T12:00:00.000Z",
      lastVisitedAt: "2026-12-08T11:00:00.000Z",
      latestRun: {
        runId: "r-recent" as never,
        status: "completed",
        requestedAt: "2026-12-08T11:50:00.000Z",
        startedAt: "2026-12-08T11:51:00.000Z",
        completedAt: "2026-12-08T12:00:00.000Z",
        assistantMessageId: null,
      },
    });
    const oldUnread = makeThread("old-unread", {
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      lastVisitedAt: "2026-12-01T09:30:00.000Z",
      latestRun: {
        runId: "r-old" as never,
        status: "completed",
        requestedAt: "2026-12-01T09:50:00.000Z",
        startedAt: "2026-12-01T09:51:00.000Z",
        completedAt: "2026-12-01T10:00:00.000Z",
        assistantMessageId: null,
      },
    });
    const oldRunning = makeThread("old-running", {
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      runtime: { status: "running", activeRunId: "r-active" } as EnvironmentThreadShell["runtime"],
    });
    const oldPinned = makeThread("old-pinned", {
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      pinnedAt: "2026-12-01T10:05:00.000Z",
    });

    const all = [recentUnread, oldUnread, oldRunning, oldPinned];
    const filtered3d = filterThreadsBySessionTimeRange(all, "3d", { now: NOW });
    expect(filtered3d.threads.map((item) => item.id)).toEqual([
      "recent-unread",
      "old-running",
      "old-pinned",
    ]);
    expect(filtered3d.hiddenOlderCount).toBe(1);

    const filtered1d = filterThreadsBySessionTimeRange(all, "1d", { now: NOW });
    expect(filtered1d.threads.map((item) => item.id)).toEqual([
      "recent-unread",
      "old-running",
      "old-pinned",
    ]);
    expect(filtered1d.hiddenOlderCount).toBe(1);

    const filteredAll = filterThreadsBySessionTimeRange(all, "all", { now: NOW });
    expect(filteredAll.threads.map((item) => item.id)).toEqual([
      "recent-unread",
      "old-unread",
      "old-running",
      "old-pinned",
    ]);
    expect(filteredAll.hiddenOlderCount).toBe(0);

    const bypassed = filterThreadsBySessionTimeRange(all, "1d", { now: NOW, bypass: true });
    expect(bypassed.threads).toHaveLength(4);
    expect(bypassed.hiddenOlderCount).toBe(0);
  });

  it("builds mark-all-unread plans and applies optimistic local thread visits", () => {
    const unread = makeThread("u-1", {
      updatedAt: "2026-12-09T11:40:00.000Z",
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
      latestRun: {
        runId: "r-u1" as never,
        status: "completed",
        requestedAt: "2026-12-09T11:20:00.000Z",
        startedAt: "2026-12-09T11:21:00.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
        assistantMessageId: null,
      },
    });
    const approval = makeThread("a-1", { hasPendingApprovals: true });
    const settledUnread = makeThread("settled-1", {
      settledOverride: "settled",
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
      latestRun: {
        runId: "r-s1" as never,
        status: "completed",
        requestedAt: "2026-12-09T11:20:00.000Z",
        startedAt: "2026-12-09T11:21:00.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
        assistantMessageId: null,
      },
    });

    const plan = buildMarkUnreadThreadsReadPlan([unread, approval, settledUnread], { now: NOW });
    expect(plan).toEqual([
      {
        environmentId: "env-1",
        threadId: "u-1",
        visitedAt: NOW,
      },
    ]);

    const overlaid = applyLocalThreadVisits([unread, approval], {
      "env-1:u-1": NOW,
    });
    expect(summarizeSessionStatusCounts(overlaid, { now: NOW })).toEqual({
      activeCount: 0,
      abnormalCount: 1,
      unreadCount: 0,
    });
  });

  it("collects and summarizes pending sessions for batch actions", () => {
    const approval = makeThread("t-approval", {
      updatedAt: "2026-12-09T11:55:00.000Z",
      hasPendingApprovals: true,
    });
    const input = makeThread("t-input", {
      updatedAt: "2026-12-09T11:50:00.000Z",
      hasPendingUserInput: true,
    });
    const failed = makeThread("t-failed", {
      updatedAt: "2026-12-09T11:45:00.000Z",
      runtime: {
        status: "failed",
        activeRunId: null,
        lastError: "boom",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "r-f1" as never,
        status: "failed",
        requestedAt: "2026-12-09T11:40:00.000Z",
        startedAt: "2026-12-09T11:41:00.000Z",
        completedAt: "2026-12-09T11:45:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const settledFailed = makeThread("t-settled-failed", {
      settledOverride: "settled",
      runtime: {
        status: "failed",
        activeRunId: null,
        lastError: "old",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "r-f2" as never,
        status: "failed",
        requestedAt: "2026-12-09T11:35:00.000Z",
        startedAt: "2026-12-09T11:36:00.000Z",
        completedAt: "2026-12-09T11:40:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });

    const targets = collectPendingBatchTargets([approval, input, failed, settledFailed], {
      now: NOW,
    });
    expect(targets.map((item) => `${item.thread.id}:${item.kind}`)).toEqual([
      "t-approval:approval",
      "t-input:input",
      "t-failed:failed",
    ]);

    const summary = summarizePendingBatchSelection(
      targets,
      new Set(targets.map((item) => item.key)),
    );
    expect(summary).toMatchObject({
      approvalCount: 1,
      dismissInputCount: 1,
      markSeenCount: 1,
      settleCount: 1,
      archiveCount: 3,
      deleteCount: 3,
      kindCounts: {
        approval: 1,
        input: 1,
        request: 0,
        failed: 1,
        limited: 0,
      },
    });
  });

  it("filters internal/silent Bot sessions and resolves clean Bot display titles in unified feed", () => {
    const botThread = makeThread("botvis:conv:conv-1", {
      projectId: "botvis-chat-project" as never,
      title: "botvis:conv:conv-1",
    });
    const silentThread = makeThread("botvis:conv:conv-silent", {
      projectId: "botvis-chat-project" as never,
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const internalTaskThread = makeThread("botvis:task:task-1", {
      projectId: "botvis-chat-project" as never,
    });
    const projectThread = makeThread("proj-thread-1", {
      projectId: "proj-1" as never,
      title: "Fix mobile tabs",
    });

    const schedBotThread = makeThread("botvis:conv:conv_sched_monitor_1", {
      projectId: "botvis-chat-project" as EnvironmentThreadShell["projectId"],
    });
    const hostSchedThread = makeThread("host-sched-1", {
      projectId: "proj-1" as EnvironmentThreadShell["projectId"],
    });
    const filtered = filterUnifiedSessionThreads(
      [botThread, silentThread, schedBotThread, hostSchedThread, internalTaskThread, projectThread],
      {
        silentConversationIds: new Set(["conv-silent"]),
        scheduledTaskThreadKeys: new Set(["env-1:host-sched-1"]),
      },
    );
    expect(filtered.map((item) => item.id)).toEqual(["botvis:conv:conv-1", "proj-thread-1"]);

    const botBadge = resolveThreadBotBadge({
      thread: botThread,
      project: null,
      bots: [{ id: "bot-1", name: "Botvis", avatar: null } as never],
      conversations: [{ id: "conv-1", botId: "bot-1", title: "根据你对我的所有了解" }],
    });
    const indexedBotBadge = resolveThreadBotBadge({
      thread: botThread,
      project: null,
      bots: [],
      conversations: [],
      botById: new Map([["bot-1", { id: "bot-1", name: "Botvis", avatar: null } as never]]),
      conversationById: new Map([
        ["conv-1", { id: "conv-1", botId: "bot-1", title: "根据你对我的所有了解" }],
      ]),
    });
    expect(indexedBotBadge).toEqual(botBadge);
    expect(botBadge?.conversationTitle).toBe("根据你对我的所有了解");
    expect(resolveUnifiedThreadDisplayTitle(botThread.title, botBadge)).toBe(
      "根据你对我的所有了解",
    );
    expect(resolveUnifiedThreadDisplayTitle("Fix mobile tabs", null)).toBe("Fix mobile tabs");
  });
});
