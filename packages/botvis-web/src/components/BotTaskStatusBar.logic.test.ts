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
  BOT_CONNECTORS_SURFACE_ID,
  BOT_QUICK_COMMANDS_SURFACE_ID,
  BOT_SCHEDULES_SURFACE_ID,
  BOT_SYSTEMS_SURFACE_ID,
  BOT_TASKS_SURFACE_ID,
  INITIAL_IN_PROGRESS_TASKS_LIMIT,
  IN_PROGRESS_TASKS_STEP,
  buildCollapsedRailTabItems,
  collectBotScheduleAlertKeys,
  dismissScheduleAlertKeys,
  extractTaskSessionTarget,
  filterVisibleBotTasks,
  getBotTaskStatusBarTabs,
  getDismissedScheduleAlertKeysSnapshot,
  getUnreadBotScheduleAlertKeys,
  hasBotScheduleAlert,
  isActivityRailTargetActive,
  paginateTasks,
  partitionBotTasksForStatusBar,
  resetDismissedScheduleAlertKeysCache,
  resolveActivityRailAction,
  resolveOpenSessionBotId,
  subscribeDismissedScheduleAlertKeys,
  summarizeBotQuickCommandsStatus,
  summarizeBotSchedulesForStatusBar,
} from "./BotTaskStatusBar.logic.ts";
import {
  clearBotRightPanelBridgeState,
  getBotRightPanelBridgeState,
  setBotRightPanelBridgeState,
  subscribeBotRightPanelBridgeState,
  type BotRightPanelBridgeState,
} from "./botRightPanelBridge.ts";
import { resolveTaskStatusBadge } from "./StatusBadges.tsx";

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
    expect(summary.pendingProposalCount).toBe(1);
    expect(summary.completedCount).toBe(8);
    expect(summary.finishedCount).toBe(8);
    expect(summary.inProgressTasks).toHaveLength(8); // all 7 running + 1 approval
    expect(summary.recentFinishedTasks).toHaveLength(5);
    expect(summary.recentFinishedTasks[0]?.id).toBe("done-7");
    expect(summary.hiddenFinishedCount).toBe(3);
  });

  it("places failed tasks with needsAction into pending confirmation and keeps finishedCount aligned with recent + hidden finished tasks", () => {
    const failedPending: InboxTask = {
      ...makeTask("fail-pending", "failed", "2026-12-05T15:20:00.000Z"),
      needsAction: true,
    };
    const failedDismissed: InboxTask = {
      ...makeTask("fail-dismissed", "failed", "2026-12-05T15:10:00.000Z"),
      needsAction: false,
    };
    const cancelledTask = makeTask("cancel-1", "cancelled", "2026-12-05T15:09:00.000Z");
    const doneTasks = Array.from({ length: 5 }, (_, i) =>
      makeTask(`done-${i}`, "done", `2026-12-05T14:0${i}:00.000Z`),
    );

    const pendingFinding: InboxTask = {
      ...makeTask("finding-pending", "idea", "2026-12-05T15:25:00.000Z"),
      needsAction: true,
      metadata: {
        inboxProposal: {
          kind: "finding",
          resolution: null,
        },
      },
    };
    const pendingProposedTask: InboxTask = {
      ...makeTask("proposal-pending", "idea", "2026-12-05T15:24:00.000Z"),
      needsAction: true,
      metadata: {
        inboxProposal: {
          kind: "proposed_task",
          resolution: null,
        },
      },
    };

    const summary = partitionBotTasksForStatusBar(
      [
        pendingFinding,
        pendingProposedTask,
        failedPending,
        failedDismissed,
        cancelledTask,
        ...doneTasks,
      ],
      1,
      5,
    );
    expect(summary.needsConfirmCount).toBe(4); // 3 pending tasks + 1 chat proposal
    expect(summary.pendingProposalCount).toBe(1);
    expect(summary.pendingTasks.map((t) => t.id)).toEqual([
      "finding-pending",
      "proposal-pending",
      "fail-pending",
    ]);
    expect(summary.completedCount).toBe(5);
    expect(summary.finishedCount).toBe(7); // 5 done + 1 cancelled + 1 dismissed failed
    expect(summary.recentFinishedTasks.length + summary.hiddenFinishedCount).toBe(
      summary.finishedCount,
    );
    expect(summary.recentFinishedTasks[0]?.id).toBe("fail-dismissed");

    // Pending inbox proposals resolve to confirmation/review badges instead of raw "idea".
    expect(resolveTaskStatusBadge(pendingFinding.status, pendingFinding)).toEqual({
      tone: "info",
      labelEn: "Needs Review",
      labelZh: "待查看",
    });
    expect(resolveTaskStatusBadge(pendingProposedTask.status, pendingProposedTask)).toEqual({
      tone: "warning",
      labelEn: "Action Needed",
      labelZh: "待确认",
    });
    expect(
      resolveTaskStatusBadge("idea", makeTask("plain-idea", "idea", "2026-12-05T15:00:00.000Z")),
    ).toEqual({
      tone: "neutral",
      labelEn: "Idea",
      labelZh: "想法",
    });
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
      botId: "bot-1",
    });

    const crossBotDispatchedTask: InboxTask = {
      ...makeTask("cross-bot-1", "in_progress", "2026-12-05T15:00:00.000Z"),
      scope: "bot",
      primaryProjectId: null,
      assignedBotId: "bot-reviewer",
      sourceConversationId: "conv-reviewer-1",
      metadata: {
        dispatchedByAi: true,
        targetBotId: "bot-reviewer",
        targetConversationId: "conv-reviewer-1",
        threadId: "botvis:conv:conv-reviewer-1",
        sourceThreadId: "botvis:conv:conv-caller-1",
      },
    };
    expect(extractTaskSessionTarget(crossBotDispatchedTask)).toEqual({
      kind: "conversation",
      conversationId: "conv-reviewer-1",
      botId: "bot-reviewer",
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

    // Inbox proposals fall back to their source conversation/thread when pending,
    // and prefer their dispatched session once accepted.
    const findingFromConv: InboxTask = {
      ...makeTask("finding-conv", "idea", "2026-12-05T15:00:00.000Z"),
      sourceConversationId: "conv-sched-1",
      metadata: {
        sourceThreadId: "botvis:conv:conv-sched-1",
        inboxProposal: {
          kind: "finding",
          resolution: null,
        },
      },
    };
    expect(extractTaskSessionTarget(findingFromConv)).toEqual({
      kind: "conversation",
      conversationId: "conv-sched-1",
      botId: "bot-1",
    });

    const pendingProposalToOtherBot: InboxTask = {
      ...makeTask("proposal-pending-other", "idea", "2026-12-05T15:00:00.000Z"),
      assignedBotId: "bot-origin",
      sourceConversationId: "conv-origin-1",
      metadata: {
        inboxProposal: {
          kind: "proposed_task",
          resolution: null,
          targetBotId: "bot-other",
        },
      },
    };
    expect(extractTaskSessionTarget(pendingProposalToOtherBot)).toEqual({
      kind: "conversation",
      conversationId: "conv-origin-1",
      botId: "bot-origin",
    });

    const findingFromThreadOnly: InboxTask = {
      ...makeTask("finding-thread", "idea", "2026-12-05T15:00:00.000Z"),
      sourceConversationId: null,
      metadata: {
        sourceThreadId: "thread-origin-1",
        inboxProposal: {
          kind: "finding",
          resolution: null,
        },
      },
    };
    expect(extractTaskSessionTarget(findingFromThreadOnly)).toEqual({
      kind: "thread",
      threadId: "thread-origin-1",
    });

    const acceptedProposal: InboxTask = {
      ...makeTask("proposal-accepted", "done", "2026-12-05T15:00:00.000Z"),
      sourceConversationId: "conv-origin",
      metadata: {
        inboxProposal: {
          kind: "proposed_task",
          resolution: "accepted",
          targetBotId: "bot-target",
          dispatchedConversationId: "conv-dispatched",
        },
      },
    };
    expect(extractTaskSessionTarget(acceptedProposal)).toEqual({
      kind: "conversation",
      conversationId: "conv-dispatched",
      botId: "bot-target",
    });
  });

  it("resolves target botId when opening a conversation session from another bot's panel", () => {
    expect(
      resolveOpenSessionBotId({
        target: { kind: "conversation", conversationId: "conv-reviewer-1", botId: "bot-reviewer" },
        currentBotId: "bot-caller",
      }),
    ).toBe("bot-reviewer");

    expect(
      resolveOpenSessionBotId({
        target: { kind: "conversation", conversationId: "conv-reviewer-2" },
        currentBotId: "bot-caller",
        conversations: [
          { id: "conv-caller-1", botId: "bot-caller" },
          { id: "conv-reviewer-2", botId: "bot-reviewer" },
        ],
      }),
    ).toBe("bot-reviewer");

    expect(
      resolveOpenSessionBotId({
        target: { kind: "conversation", conversationId: "conv-unknown" },
        currentBotId: "bot-caller",
        conversations: [{ id: "conv-caller-1", botId: "bot-caller" }],
      }),
    ).toBe("bot-caller");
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
      {
        tab: "tasks",
        badgeCount: 1,
        badgeTone: "running",
        badgePosition: "top-right",
        active: false,
      },
      {
        tab: "schedules",
        badgeCount: 2,
        badgeTone: "muted",
        badgePosition: "bottom-right",
        active: false,
      },
      {
        tab: "commands",
        badgeCount: 1,
        badgeTone: "running",
        badgePosition: "top-right",
        active: true,
      },
    ]);

    const scheduleAlertItems = buildCollapsedRailTabItems({
      activeTab: null,
      hasBot: true,
      taskSummary: partitionBotTasksForStatusBar(
        [makeTask("pend-1", "approval", "2026-12-06T12:00:00Z")],
        0,
      ),
      totalTasksCount: 1,
      totalScheduleCount: 3,
      hasScheduleAlert: true,
      quickCommandSummary: {
        totalCount: 2,
        runningCount: 0,
        sessionBackgroundCount: 0,
        pendingProposalCount: 0,
        badgeCount: 0,
      },
    });
    expect(scheduleAlertItems).toEqual([
      {
        tab: "tasks",
        badgeCount: 1,
        badgeTone: "warning",
        badgePosition: "top-right",
        active: false,
      },
      {
        tab: "schedules",
        badgeCount: 3,
        badgeTone: "destructive",
        badgePosition: "top-right",
        active: false,
      },
      {
        tab: "commands",
        badgeCount: 2,
        badgeTone: "muted",
        badgePosition: "bottom-right",
        active: false,
      },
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
      {
        tab: "tasks",
        badgeCount: null,
        badgeTone: "muted",
        badgePosition: "top-right",
        active: true,
      },
      {
        tab: "schedules",
        badgeCount: null,
        badgeTone: "muted",
        badgePosition: "bottom-right",
        active: false,
      },
    ]);
  });

  it("computes IDE-style Activity Rail active state and toggle actions for workspace and Bot surfaces", () => {
    const filesSurface = { id: "files" as const, kind: "files" as const };
    const singleFileSurface = { id: "file:src/index.ts" as const, kind: "file" as const };
    const browserSurface = { id: "browser:tab-1" as const, kind: "preview" as const };
    const tasksSurface = {
      id: `feature:${BOT_TASKS_SURFACE_ID}` as const,
      kind: "feature" as const,
      featureSurfaceId: BOT_TASKS_SURFACE_ID,
    };
    const schedulesSurface = {
      id: `feature:${BOT_SCHEDULES_SURFACE_ID}` as const,
      kind: "feature" as const,
      featureSurfaceId: BOT_SCHEDULES_SURFACE_ID,
    };
    const commandsSurface = {
      id: `feature:${BOT_QUICK_COMMANDS_SURFACE_ID}` as const,
      kind: "feature" as const,
      featureSurfaceId: BOT_QUICK_COMMANDS_SURFACE_ID,
    };
    const systemsSurface = {
      id: `feature:${BOT_SYSTEMS_SURFACE_ID}` as const,
      kind: "feature" as const,
      featureSurfaceId: BOT_SYSTEMS_SURFACE_ID,
    };
    const connectorsSurface = {
      id: `feature:${BOT_CONNECTORS_SURFACE_ID}` as const,
      kind: "feature" as const,
      featureSurfaceId: BOT_CONNECTORS_SURFACE_ID,
    };

    // Panel closed: nothing active; clicking any target opens it
    expect(isActivityRailTargetActive("files", false, filesSurface)).toBe(false);
    expect(resolveActivityRailAction("toggle", false, null)).toEqual({ kind: "toggleVisibility" });
    expect(resolveActivityRailAction("files", false, null)).toEqual({ kind: "openFiles" });
    expect(resolveActivityRailAction("browser", false, null)).toEqual({ kind: "openBrowser" });
    expect(resolveActivityRailAction("tasks", false, null)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_TASKS_SURFACE_ID,
    });
    expect(resolveActivityRailAction("schedules", false, null)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_SCHEDULES_SURFACE_ID,
    });
    expect(resolveActivityRailAction("commands", false, null)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_QUICK_COMMANDS_SURFACE_ID,
    });
    expect(resolveActivityRailAction("systems", false, null)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_SYSTEMS_SURFACE_ID,
    });
    expect(resolveActivityRailAction("connectors", false, null)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_CONNECTORS_SURFACE_ID,
    });

    // Panel open on files or single file: files is active and clicking it closes panel
    expect(isActivityRailTargetActive("files", true, filesSurface)).toBe(true);
    expect(isActivityRailTargetActive("files", true, singleFileSurface)).toBe(true);
    expect(resolveActivityRailAction("files", true, singleFileSurface)).toEqual({ kind: "close" });
    expect(resolveActivityRailAction("toggle", true, filesSurface)).toEqual({ kind: "close" });

    // Panel open on files, clicking browser/tasks switches without closing
    expect(resolveActivityRailAction("browser", true, filesSurface)).toEqual({
      kind: "openBrowser",
    });
    expect(resolveActivityRailAction("tasks", true, filesSurface)).toEqual({
      kind: "openFeature",
      featureSurfaceId: BOT_TASKS_SURFACE_ID,
    });

    // Panel open on each target: clicking same target closes panel
    expect(isActivityRailTargetActive("browser", true, browserSurface)).toBe(true);
    expect(resolveActivityRailAction("browser", true, browserSurface)).toEqual({ kind: "close" });
    expect(isActivityRailTargetActive("tasks", true, tasksSurface)).toBe(true);
    expect(resolveActivityRailAction("tasks", true, tasksSurface)).toEqual({ kind: "close" });
    expect(isActivityRailTargetActive("schedules", true, schedulesSurface)).toBe(true);
    expect(resolveActivityRailAction("schedules", true, schedulesSurface)).toEqual({
      kind: "close",
    });
    expect(isActivityRailTargetActive("commands", true, commandsSurface)).toBe(true);
    expect(resolveActivityRailAction("commands", true, commandsSurface)).toEqual({
      kind: "close",
    });
    expect(isActivityRailTargetActive("systems", true, systemsSurface)).toBe(true);
    expect(resolveActivityRailAction("systems", true, systemsSurface)).toEqual({
      kind: "close",
    });
    expect(isActivityRailTargetActive("connectors", true, connectorsSurface)).toBe(true);
    expect(resolveActivityRailAction("connectors", true, connectorsSurface)).toEqual({
      kind: "close",
    });
  });

  it("flags destructive badge tone on schedules when a recent run failed", () => {
    const failedScheduleItem = {
      schedule: {
        id: "sch-1",
        name: "Nightly",
        promptTemplate: "Run",
        cron: "0 2 * * *",
        timezone: "UTC",
        enabled: true,
        targetScope: "bot" as const,
        targetProjectIds: [],
        botId: "bot-1",
        concurrencyPolicy: "skip" as const,
        misfirePolicy: "run_once" as const,
        maxActiveOccurrences: 1,
        nextRunAt: null,
        lastRunAt: "2026-12-06T02:00:00Z",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-06T02:00:00Z",
      },
      recentOccurrences: [
        {
          id: "occ-fail",
          scheduleId: "sch-1",
          dedupeKey: "sch-1:1",
          rootTaskId: "t-1",
          scheduledAt: "2026-12-06T02:00:00Z",
          startedAt: "2026-12-06T02:00:00Z",
          completedAt: "2026-12-06T02:01:00Z",
          status: "failed" as const,
        },
      ],
      totalOccurrenceCount: 1,
    };

    expect(hasBotScheduleAlert([failedScheduleItem], [])).toBe(true);
    const items = buildCollapsedRailTabItems({
      activeTab: null,
      hasBot: true,
      taskSummary: partitionBotTasksForStatusBar([], 0),
      totalTasksCount: 0,
      totalScheduleCount: 1,
      hasScheduleAlert: true,
      quickCommandSummary: {
        totalCount: 0,
        runningCount: 0,
        sessionBackgroundCount: 0,
        pendingProposalCount: 0,
        badgeCount: 0,
      },
    });
    expect(items[1]).toEqual({
      tab: "schedules",
      badgeCount: 1,
      badgeTone: "destructive",
      badgePosition: "top-right",
      active: false,
    });

    // Dismissing current failure keys clears the unread alert and returns the rail badge to muted.
    const failedHostTask = {
      id: "host-1",
      title: "Host nightly",
      prompt: "Run",
      enabled: true,
      schedule: { type: "interval" as const, everyMs: 60_000 },
      projectId: "proj-1",
      threadId: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-06T02:00:00Z",
      nextRunAt: null,
      lastRunAt: "2026-12-06T02:00:00Z",
      lastRunStatus: "failed" as const,
      lastRunError: "boom",
      runCount: 2,
    };

    const allAlertKeys = collectBotScheduleAlertKeys([failedScheduleItem], [failedHostTask]);
    expect(allAlertKeys).toEqual(["botvis:sch-1:occ-fail", "host:host-1:2026-12-06T02:00:00Z"]);

    resetDismissedScheduleAlertKeysCache();
    let notifications = 0;
    const unsubscribe = subscribeDismissedScheduleAlertKeys(() => {
      notifications += 1;
    });
    dismissScheduleAlertKeys(allAlertKeys);
    unsubscribe();
    expect(notifications).toBe(1);

    const dismissed = getDismissedScheduleAlertKeysSnapshot();
    expect(
      getUnreadBotScheduleAlertKeys([failedScheduleItem], [failedHostTask], dismissed),
    ).toEqual([]);
    expect(hasBotScheduleAlert([failedScheduleItem], [failedHostTask], dismissed)).toBe(false);

    // A subsequent new failed occurrence automatically resurfaces as unread.
    const nextFailedItem = {
      ...failedScheduleItem,
      recentOccurrences: [
        {
          ...failedScheduleItem.recentOccurrences[0]!,
          id: "occ-fail-2",
          scheduledAt: "2026-12-07T02:00:00Z",
        },
      ],
    };
    expect(getUnreadBotScheduleAlertKeys([nextFailedItem], [failedHostTask], dismissed)).toEqual([
      "botvis:sch-1:occ-fail-2",
    ]);
    expect(hasBotScheduleAlert([nextFailedItem], [failedHostTask], dismissed)).toBe(true);
    resetDismissedScheduleAlertKeysCache();
  });

  it("isolates Bot right panel bridge state by threadKey and owner symbol", () => {
    const threadKey = "env-1::botvis:conv:conv-bridge-test";
    const ownerA = Symbol("owner-a");
    const ownerB = Symbol("owner-b");
    const noop = () => {};
    const makeBridgeState = (botId: string): BotRightPanelBridgeState => ({
      botId,
      botTasks: [],
      botSchedules: [],
      hostScheduledTasks: [],
      scheduleOccurrencesById: new Map(),
      projectsById: new Map(),
      pendingProposalCount: 0,
      pendingApprovalCount: 0,
      currentConversationId: "conv-bridge-test",
      onOpenSession: noop,
      onOpenTaskDetail: noop,
      onOpenScheduleDetail: noop,
      onEditSchedule: noop,
      onOpenHostScheduleDetail: noop,
      onEditHostSchedule: noop,
      onOpenAllSchedules: noop,
      onOpenBotSchedules: noop,
      onAbandonTask: noop,
      abandoningTaskId: null,
      onOpenAllTasks: noop,
      quickCommands: [],
      activeQuickCommandRuns: [],
      pendingQuickCommandProposals: [],
      managedProjects: [],
      allProjects: [],
      onOpenQuickCommandLogs: noop,
      onQuickCommandsChanged: noop,
      sessionBackgroundTasks: [],
      busyBackgroundTaskId: null,
      onStopSessionBackgroundTask: noop,
      onRestartSessionBackgroundTask: noop,
      onOpenSessionBackgroundLogs: noop,
    });

    let notifications = 0;
    const unsubscribe = subscribeBotRightPanelBridgeState(threadKey, () => {
      notifications += 1;
    });

    setBotRightPanelBridgeState(threadKey, ownerA, makeBridgeState("bot-a"));
    expect(getBotRightPanelBridgeState(threadKey)?.botId).toBe("bot-a");
    expect(notifications).toBe(1);

    // Owner B takes over; stale unmount from owner A must not clear owner B's state.
    setBotRightPanelBridgeState(threadKey, ownerB, makeBridgeState("bot-b"));
    clearBotRightPanelBridgeState(threadKey, ownerA);
    expect(getBotRightPanelBridgeState(threadKey)?.botId).toBe("bot-b");
    expect(notifications).toBe(2);

    clearBotRightPanelBridgeState(threadKey, ownerB);
    expect(getBotRightPanelBridgeState(threadKey)).toBeNull();
    expect(notifications).toBe(3);

    unsubscribe();
  });

  it("filters silent scheduled tasks while surfacing failures, approvals, and proposals", () => {
    const silentDone: InboxTask = {
      ...makeTask("task-silent-done", "done", "2026-12-18T07:05:58.000Z"),
      scheduleId: "sched-1",
      occurrenceId: "occ-silent-done",
    };
    const silentRunning: InboxTask = {
      ...makeTask("task-silent-running", "in_progress", "2026-12-18T08:05:10.000Z"),
      scheduleId: "sched-1",
      occurrenceId: "occ-silent-running",
    };
    const silentFailed: InboxTask = {
      ...makeTask("task-silent-failed", "failed", "2026-12-18T06:05:58.000Z"),
      scheduleId: "sched-1",
      occurrenceId: "occ-silent-failed",
    };
    const silentApproval: InboxTask = {
      ...makeTask("task-silent-approval", "approval", "2026-12-18T08:05:20.000Z"),
      needsAction: true,
      scheduleId: "sched-1",
      occurrenceId: "occ-silent-approval",
    };
    const regularDone = makeTask("task-regular", "done", "2026-12-18T05:00:00.000Z");

    const localOccurrences = new Map<string, ScheduleOccurrence[]>([
      [
        "sched-1",
        [
          {
            id: "occ-silent-done",
            scheduleId: "sched-1",
            botId: "bot-ops",
            dedupeKey: "sched-1:2026-12-18T07:05",
            rootTaskId: "task-silent-done",
            scheduledAt: "2026-12-18T07:05:00.000Z",
            startedAt: "2026-12-18T07:05:01.000Z",
            completedAt: "2026-12-18T07:05:58.000Z",
            status: "completed",
            error: null,
            silent: true,
          },
        ],
      ],
    ]);

    const visible = filterVisibleBotTasks(
      [silentDone, silentRunning, silentFailed, silentApproval, regularDone],
      {
        silentTaskIds: new Set([
          "task-silent-running",
          "task-silent-failed",
          "task-silent-approval",
        ]),
        scheduleOccurrencesById: localOccurrences,
      },
    );
    expect(visible.map((task) => task.id)).toEqual([
      "task-silent-failed",
      "task-silent-approval",
      "task-regular",
    ]);
  });

  it("activates and toggles the fleet surface from the bot activity rail", () => {
    const fleetSurface = { id: "fleet", kind: "fleet" };
    expect(isActivityRailTargetActive("fleet", true, fleetSurface)).toBe(true);
    expect(isActivityRailTargetActive("fleet", false, fleetSurface)).toBe(false);
    expect(resolveActivityRailAction("fleet", false, null)).toEqual({ kind: "openFleet" });
    expect(resolveActivityRailAction("fleet", true, fleetSurface)).toEqual({ kind: "close" });
  });
});
