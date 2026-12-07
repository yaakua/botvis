import { describe, expect, it } from "vite-plus/test";
import type {
  InboxTask,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
  TaskStatus,
} from "@botvis/contracts";
import {
  INITIAL_IN_PROGRESS_TASKS_LIMIT,
  IN_PROGRESS_TASKS_STEP,
  buildCollapsedRailTabItems,
  extractTaskSessionTarget,
  getBotTaskStatusBarTabs,
  paginateTasks,
  partitionBotTasksForStatusBar,
  summarizeBotQuickCommandsStatus,
  summarizeBotSchedulesForStatusBar,
} from "./BotTaskStatusBar.tsx";

function makeTask(id: string, status: TaskStatus, updatedAt: string): InboxTask {
  return {
    id,
    parentTaskId: null,
    title: `Task ${id}`,
    description: "",
    scope: "project",
    primaryProjectId: "proj-1",
    sourceConversationId: "conv-1",
    assignedBotId: "bot-1",
    scheduleId: null,
    source: "chat",
    status,
    needsAction: status === "needs_user" || status === "approval",
    priority: "normal",
    createdAt: updatedAt,
    updatedAt,
    completedAt: status === "done" ? updatedAt : null,
    metadata: {},
    isRead: true,
    readAt: null,
    linkedProjectIds: ["proj-1"],
    childCount: 0,
    activeRunCount: 0,
    pendingApprovalCount: 0,
  };
}

describe("BotTaskStatusBar logic", () => {
  it("shows all in-progress/pending tasks and caps finished tasks to recent entries", () => {
    const tasks: InboxTask[] = [
      ...Array.from({ length: 7 }, (_, i) =>
        makeTask(`run-${i}`, "in_progress", `2026-12-05T15:0${i}:00.000Z`),
      ),
      makeTask("need-1", "approval", "2026-12-05T15:10:00.000Z"),
      ...Array.from({ length: 8 }, (_, i) =>
        makeTask(`done-${i}`, "done", `2026-12-05T14:0${i}:00.000Z`),
      ),
    ];

    const summary = partitionBotTasksForStatusBar(tasks, 1, 5);
    expect(summary.runningCount).toBe(7);
    expect(summary.needsConfirmCount).toBe(2); // 1 approval task + 1 pending proposal
    expect(summary.completedCount).toBe(8);
    expect(summary.inProgressTasks).toHaveLength(8); // all 7 running + 1 approval
    expect(summary.recentFinishedTasks).toHaveLength(5);
    expect(summary.recentFinishedTasks[0]?.id).toBe("done-7");
    expect(summary.hiddenFinishedCount).toBe(3);
  });

  it("prefers targetConversationId over threadId when resolving session targets", () => {
    const combinedTask: InboxTask = {
      ...makeTask("combo-1", "in_progress", "2026-12-05T15:00:00.000Z"),
      scope: "portfolio",
      primaryProjectId: null,
      metadata: {
        targetConversationId: "conv-new",
        threadId: "botvis:conv:conv-new",
      },
    };
    expect(extractTaskSessionTarget(combinedTask)).toEqual({
      kind: "conversation",
      conversationId: "conv-new",
    });

    const projectTask: InboxTask = {
      ...makeTask("proj-task-1", "in_progress", "2026-12-05T15:00:00.000Z"),
      metadata: {
        threadId: "botvis:task:proj-task-1",
      },
    };
    expect(extractTaskSessionTarget(projectTask)).toEqual({
      kind: "thread",
      threadId: "botvis:task:proj-task-1",
    });

    expect(
      extractTaskSessionTarget(makeTask("none-1", "queued", "2026-12-05T15:00:00.000Z")),
    ).toBeNull();
  });

  it("orders enabled schedules first by nextRunAt and caps recent occurrences newest-first", () => {
    const makeSchedule = (
      id: string,
      enabled: boolean,
      nextRunAt: string | null,
      updatedAt: string,
    ): Schedule => ({
      id,
      name: `Schedule ${id}`,
      promptTemplate: "Run audit",
      cron: "0 9 * * *",
      timezone: "Asia/Shanghai",
      enabled,
      targetScope: "portfolio",
      targetProjectIds: [],
      botId: "bot-1",
      concurrencyPolicy: "skip",
      misfirePolicy: "run_once",
      maxActiveOccurrences: 1,
      nextRunAt,
      lastRunAt: null,
      createdAt: updatedAt,
      updatedAt,
    });

    const makeOccurrence = (
      id: string,
      scheduleId: string,
      scheduledAt: string,
    ): ScheduleOccurrence => ({
      id,
      scheduleId,
      dedupeKey: `${scheduleId}:${scheduledAt}`,
      rootTaskId: `task-${id}`,
      scheduledAt,
      startedAt: scheduledAt,
      completedAt: scheduledAt,
      status: "completed",
    });

    const schedules = [
      makeSchedule("paused-1", false, "2026-12-06T08:00:00.000Z", "2026-12-06T07:00:00.000Z"),
      makeSchedule("enabled-late", true, "2026-12-06T12:00:00.000Z", "2026-12-06T06:00:00.000Z"),
      makeSchedule("enabled-soon", true, "2026-12-06T09:00:00.000Z", "2026-12-06T05:00:00.000Z"),
    ];

    const occurrencesById = new Map<string, ReadonlyArray<ScheduleOccurrence>>([
      [
        "enabled-soon",
        [
          makeOccurrence("occ-1", "enabled-soon", "2026-12-03T09:00:00.000Z"),
          makeOccurrence("occ-4", "enabled-soon", "2026-12-06T09:00:00.000Z"),
          makeOccurrence("occ-2", "enabled-soon", "2026-12-04T09:00:00.000Z"),
          makeOccurrence("occ-3", "enabled-soon", "2026-12-05T09:00:00.000Z"),
        ],
      ],
    ]);

    const items = summarizeBotSchedulesForStatusBar(schedules, occurrencesById, 2);
    expect(items.map((item) => item.schedule.id)).toEqual([
      "enabled-soon",
      "enabled-late",
      "paused-1",
    ]);
    expect(items[0]?.totalOccurrenceCount).toBe(4);
    expect(items[0]?.recentOccurrences.map((occ) => occ.id)).toEqual(["occ-4", "occ-3"]);
    expect(items[1]?.recentOccurrences).toEqual([]);
  });

  it("prioritizes active running tasks ahead of queued tasks and paginates large task lists", () => {
    const tasks: InboxTask[] = [
      ...Array.from({ length: 50 }, (_, i) =>
        makeTask(`queued-${i}`, "queued", `2026-12-06T15:${String(i).padStart(2, "0")}:00.000Z`),
      ),
      makeTask("active-1", "in_progress", "2026-12-06T14:00:00.000Z"),
      makeTask("active-2", "blocked", "2026-12-06T14:05:00.000Z"),
      makeTask("pending-1", "needs_user", "2026-12-06T13:00:00.000Z"),
    ];

    const summary = partitionBotTasksForStatusBar(tasks);
    expect(summary.runningCount).toBe(52);
    expect(summary.activeRunningCount).toBe(2);
    expect(summary.queuedCount).toBe(50);
    expect(summary.pendingTasks.map((t) => t.id)).toEqual(["pending-1"]);
    expect(summary.inProgressTasks.slice(0, 4).map((t) => t.id)).toEqual([
      "pending-1",
      "active-2",
      "active-1",
      "queued-49",
    ]);

    const firstPage = paginateTasks(summary.inProgressTasks, INITIAL_IN_PROGRESS_TASKS_LIMIT);
    expect(firstPage.visible).toHaveLength(INITIAL_IN_PROGRESS_TASKS_LIMIT);
    expect(firstPage.hiddenCount).toBe(53 - INITIAL_IN_PROGRESS_TASKS_LIMIT);

    const expanded = paginateTasks(
      summary.inProgressTasks,
      INITIAL_IN_PROGRESS_TASKS_LIMIT + IN_PROGRESS_TASKS_STEP,
    );
    expect(expanded.visible).toHaveLength(INITIAL_IN_PROGRESS_TASKS_LIMIT + IN_PROGRESS_TASKS_STEP);
    expect(expanded.hiddenCount).toBe(
      53 - INITIAL_IN_PROGRESS_TASKS_LIMIT - IN_PROGRESS_TASKS_STEP,
    );

    const allShown = paginateTasks(summary.inProgressTasks, 100);
    expect(allShown.visible).toHaveLength(53);
    expect(allShown.hiddenCount).toBe(0);
  });

  it("summarizes quick command running and pending proposal badge counts without double counting", () => {
    const commands: QuickCommand[] = [
      {
        id: "qc-1",
        scope: "bot",
        projectId: null,
        workspaceRoot: null,
        botId: "bot-1",
        name: "Dev",
        description: null,
        command: "pnpm dev",
        cwd: null,
        category: "dev",
        longRunning: true,
        confirmBeforeRun: false,
        source: "manual",
        sourceConversationId: null,
        sourceThreadId: null,
        pinned: false,
        sortOrder: 0,
        lastRunId: "run-1",
        lastRunStatus: "running",
        lastRunAt: "2026-12-06T12:00:00Z",
        createdAt: "2026-12-06T12:00:00Z",
        updatedAt: "2026-12-06T12:00:00Z",
      },
      {
        id: "qc-2",
        scope: "project",
        projectId: "proj-1",
        workspaceRoot: "/ws/p1",
        botId: null,
        name: "Test",
        description: null,
        command: "pnpm test",
        cwd: ".",
        category: "test",
        longRunning: false,
        confirmBeforeRun: false,
        source: "manual",
        sourceConversationId: null,
        sourceThreadId: null,
        pinned: false,
        sortOrder: 0,
        lastRunId: null,
        lastRunStatus: null,
        lastRunAt: null,
        createdAt: "2026-12-06T12:00:00Z",
        updatedAt: "2026-12-06T12:00:00Z",
      },
    ];

    const activeRuns: QuickCommandRun[] = [
      {
        id: "run-1",
        commandId: "qc-1",
        commandName: "Dev",
        scope: "bot",
        projectId: null,
        botId: "bot-1",
        commandSnapshot: "pnpm dev",
        cwd: "/tmp",
        status: "running",
        pid: 100,
        exitCode: null,
        startedAt: "2026-12-06T12:00:00Z",
        finishedAt: null,
        durationMs: null,
        logPath: "/tmp/run-1.log",
        summaryTail: null,
        triggeredBy: "bot_ui",
      },
    ];

    const proposals: QuickCommandProposal[] = [
      {
        id: "prop-1",
        scope: "bot",
        botId: "bot-1",
        conversationId: "conv-1",
        threadId: null,
        projectId: null,
        workspaceRoot: null,
        messageId: "msg-1",
        reason: null,
        items: [
          { action: "create", scope: "bot", name: "Lint", command: "pnpm lint", category: "lint" },
        ],
        status: "pending",
        createdAt: "2026-12-06T12:00:00Z",
        resolvedAt: null,
      },
      {
        id: "prop-2",
        scope: "bot",
        botId: "bot-1",
        conversationId: "conv-1",
        threadId: null,
        projectId: null,
        workspaceRoot: null,
        messageId: "msg-2",
        reason: null,
        items: [
          {
            action: "create",
            scope: "bot",
            name: "Build",
            command: "pnpm build",
            category: "build",
          },
        ],
        status: "confirmed",
        createdAt: "2026-12-06T12:00:00Z",
        resolvedAt: "2026-12-06T12:01:00Z",
      },
    ];

    expect(summarizeBotQuickCommandsStatus(commands, activeRuns, proposals)).toEqual({
      totalCount: 2,
      runningCount: 1,
      sessionBackgroundCount: 0,
      pendingProposalCount: 1,
      badgeCount: 2,
    });

    const withBg = summarizeBotQuickCommandsStatus(commands, activeRuns, proposals, 2);
    expect(withBg).toEqual({
      totalCount: 2,
      runningCount: 3,
      sessionBackgroundCount: 2,
      pendingProposalCount: 1,
      badgeCount: 4,
    });
  });

  it("places Quick Commands as the 3rd tab after Schedules and exposes 3 collapsed rail shortcuts", () => {
    expect(getBotTaskStatusBarTabs(true)).toEqual(["tasks", "schedules", "commands"]);
    expect(getBotTaskStatusBarTabs(false)).toEqual(["tasks", "schedules"]);

    const taskSummary = partitionBotTasksForStatusBar(
      [makeTask("run-1", "in_progress", "2026-12-06T12:00:00Z")],
      0,
    );
    const items = buildCollapsedRailTabItems({
      activeTab: "commands",
      hasBot: true,
      taskSummary,
      totalTasksCount: 1,
      totalScheduleCount: 2,
      quickCommandSummary: {
        totalCount: 5,
        runningCount: 1,
        sessionBackgroundCount: 1,
        pendingProposalCount: 0,
        badgeCount: 1,
      },
    });

    expect(items).toEqual([
      { tab: "tasks", badgeCount: 1, badgeTone: "primary", active: false },
      { tab: "schedules", badgeCount: 2, badgeTone: "primary", active: false },
      { tab: "commands", badgeCount: 1, badgeTone: "primary", active: true },
    ]);

    const idleNoBot = buildCollapsedRailTabItems({
      activeTab: "tasks",
      hasBot: false,
      taskSummary: partitionBotTasksForStatusBar([], 0),
      totalTasksCount: 0,
      totalScheduleCount: 0,
      quickCommandSummary: {
        totalCount: 0,
        runningCount: 0,
        sessionBackgroundCount: 0,
        pendingProposalCount: 0,
        badgeCount: 0,
      },
    });
    expect(idleNoBot).toEqual([
      { tab: "tasks", badgeCount: null, badgeTone: "muted", active: true },
      { tab: "schedules", badgeCount: null, badgeTone: "muted", active: false },
    ]);
  });
});
