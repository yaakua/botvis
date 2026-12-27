import {
  buildTaskRunsReadBatch,
  buildUndoClearTaskRunsBatch,
  collectClearableUnreadTaskRuns,
  countTaskRunBadgeCounts,
  getTaskRunRetentionCutoffMs,
} from "@t3tools/client-runtime/state/task-run-badges";
import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildExecutionThreadLookup,
  buildMobileRunListRows,
  buildMobileScheduleRuns,
  buildScheduleChildConversationId,
  filterMobileScheduleRuns,
  filterUnifiedSchedules,
  findMatchedOccurrenceThread,
  findMatchingExecutionThreads,
  formatMobileRunDuration,
  formatScheduleRuleLabel,
  hasSettledOccurrencesBefore,
  isScheduleSubscriptionLoading,
  mergeScheduleOccurrences,
  resolveCachedBotRunThreadId,
  resolveMobileTaskRunRowPresentation,
  resolveUnifiedScheduleStatus,
  sortUnifiedSchedules,
  summarizeMobileScheduleRuns,
  summarizeUnifiedSchedules,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type UnifiedBotScheduleItem,
  type UnifiedProjectScheduleItem,
} from "./schedules.logic";
import type { Schedule } from "./types";

const ENV_1 = EnvironmentId.make("env-1");
const ENV_2 = EnvironmentId.make("env-2");
const PROJ_1 = ProjectId.make("proj-1");

function makeBotSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: "sched-1",
    name: "Daily Repo Audit",
    promptTemplate: "Check repo health and recent commits.",
    cron: "0 9 * * 1-5",
    timezone: "Asia/Shanghai",
    enabled: true,
    targetScope: "portfolio",
    projectScopeMode: "inherit_bot",
    targetProjectIds: ["proj-1"],
    botId: "bot-ops",
    concurrencyPolicy: "skip",
    misfirePolicy: "run_once",
    maxActiveOccurrences: 1,
    nextRunAt: "2026-12-09T01:00:00Z",
    lastRunAt: "2026-12-08T01:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-08T01:00:00Z",
    ...overrides,
  };
}

function makeBotItem(overrides: Partial<UnifiedBotScheduleItem> = {}): UnifiedBotScheduleItem {
  const base = toUnifiedBotScheduleItem({
    environmentId: ENV_1,
    schedule: makeBotSchedule({
      id: overrides.id ?? "sched-1",
      name: overrides.name ?? "Daily Repo Audit",
      cron: overrides.cron ?? "0 9 * * 1-5",
      enabled: overrides.enabled ?? true,
      nextRunAt: overrides.nextRunAt !== undefined ? overrides.nextRunAt : "2026-12-09T01:00:00Z",
      lastRunAt: overrides.lastRunAt !== undefined ? overrides.lastRunAt : "2026-12-08T01:00:00Z",
      updatedAt: overrides.updatedAt ?? "2026-12-08T01:00:00Z",
    }),
    botName: overrides.botName ?? "Ops Bot",
  });
  return {
    ...base,
    ...overrides,
  };
}

function makeProjectItem(
  overrides: Omit<Partial<UnifiedProjectScheduleItem>, "id"> & { readonly id?: string } = {},
): UnifiedProjectScheduleItem {
  const taskId = ScheduledTaskId.make(overrides.id ?? "task-1");
  return toUnifiedProjectScheduleItem({
    environmentId: overrides.environmentId ?? ENV_1,
    projectName: overrides.projectName ?? "botvis-core",
    timezone: overrides.timezone ?? "Asia/Shanghai",
    task: {
      id: taskId,
      title: overrides.title ?? "Morning Lint Check",
      prompt: overrides.prompt ?? "Run lint and report issues.",
      enabled: overrides.enabled ?? true,
      schedule: overrides.schedule ?? { type: "fixed_time", timeOfDay: "09:00" },
      projectId: overrides.projectId ?? PROJ_1,
      threadId: overrides.threadId ?? null,
      workspaceStrategy: { type: "root" },
      modelSelection: {
        provider: "codex",
        model: "gpt-5.3-codex",
        instanceId: "default" as never,
      } as never,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "mobile",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: overrides.updatedAt ?? "2026-12-08T02:00:00Z",
      nextRunAt: overrides.nextRunAt !== undefined ? overrides.nextRunAt : "2026-12-09T01:00:00Z",
      lastRunAt: overrides.lastRunAt !== undefined ? overrides.lastRunAt : "2026-12-08T02:00:00Z",
      lastRunStatus: overrides.lastRunStatus ?? "succeeded",
      lastRunError: overrides.lastRunError !== undefined ? overrides.lastRunError : null,
      runCount: overrides.runCount ?? 3,
    },
  });
}

describe("formatScheduleRuleLabel", () => {
  it("formats fixed_time, interval, bot cron, and webhook rules cleanly", () => {
    const daily = makeProjectItem({
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    });
    expect(formatScheduleRuleLabel(daily, "zh")).toBe("每天 09:00");
    expect(formatScheduleRuleLabel(daily, "en")).toBe("Daily 09:00");

    const weekdays = makeProjectItem({
      schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] },
    });
    expect(formatScheduleRuleLabel(weekdays, "zh")).toBe("工作日 09:30");
    expect(formatScheduleRuleLabel(weekdays, "en")).toBe("Weekdays 09:30");

    const every30Min = makeProjectItem({
      schedule: { type: "interval", everyMs: 30 * 60_000 },
    });
    expect(formatScheduleRuleLabel(every30Min, "zh")).toBe("每 30 分钟");
    expect(formatScheduleRuleLabel(every30Min, "en")).toBe("Every 30m");

    const every2Hours = makeProjectItem({
      schedule: { type: "interval", everyMs: 2 * 60 * 60_000 },
    });
    expect(formatScheduleRuleLabel(every2Hours, "zh")).toBe("每 2 小时");
    expect(formatScheduleRuleLabel(every2Hours, "en")).toBe("Every 2h");

    const webhook = makeProjectItem({
      schedule: { type: "webhook", signature: null },
    });
    expect(formatScheduleRuleLabel(webhook, "zh")).toBe("Webhook");
    expect(formatScheduleRuleLabel(webhook, "en")).toBe("Webhook");

    const botCron = makeBotItem({ cron: "0 9 * * 1-5" });
    expect(formatScheduleRuleLabel(botCron, "zh")).toBe("Cron: 0 9 * * 1-5");
    expect(formatScheduleRuleLabel(botCron, "en")).toBe("Cron: 0 9 * * 1-5");
  });
});

describe("filterUnifiedSchedules and resolveUnifiedScheduleStatus", () => {
  it("filters by status and search query across bot and project schedules", () => {
    const runningBot = makeBotItem({ id: "s-run", name: "Live Watcher", lastStatus: "running" });
    const failedProject = makeProjectItem({
      id: "t-fail",
      title: "Deploy Smoke Test",
      lastRunStatus: "failed",
      lastRunError: "Connection timed out",
    });
    const pausedBot = makeBotItem({
      id: "s-paused",
      name: "Weekend Cleanup",
      enabled: false,
      lastStatus: "completed",
    });
    const pendingProject = makeProjectItem({
      id: "t-pending",
      title: "Nightly Backup",
      projectName: "infra-tools",
      lastRunStatus: "never",
      lastRunAt: null,
    });

    const items = [runningBot, failedProject, pausedBot, pendingProject];

    expect(resolveUnifiedScheduleStatus(runningBot)).toBe("running");
    expect(resolveUnifiedScheduleStatus(failedProject)).toBe("failed");
    expect(resolveUnifiedScheduleStatus(pausedBot)).toBe("paused");
    expect(resolveUnifiedScheduleStatus(pendingProject)).toBe("pending");

    expect(filterUnifiedSchedules(items, "all", "").map((item) => item.id)).toEqual([
      "s-run",
      "t-fail",
      "s-paused",
      "t-pending",
    ]);
    expect(filterUnifiedSchedules(items, "enabled", "").map((item) => item.id)).toEqual([
      "s-run",
      "t-fail",
      "t-pending",
    ]);
    expect(filterUnifiedSchedules(items, "failed", "").map((item) => item.id)).toEqual(["t-fail"]);
    expect(filterUnifiedSchedules(items, "paused", "").map((item) => item.id)).toEqual([
      "s-paused",
    ]);

    expect(filterUnifiedSchedules(items, "all", "timed out").map((item) => item.id)).toEqual([
      "t-fail",
    ]);
    expect(filterUnifiedSchedules(items, "all", "infra-tools").map((item) => item.id)).toEqual([
      "t-pending",
    ]);

    expect(summarizeUnifiedSchedules(items)).toEqual({
      total: 4,
      enabled: 3,
      running: 1,
      failed: 1,
      paused: 1,
    });
  });

  it("maps lastStatus from schedule lastOccurrence or lastStatus when building bot items", () => {
    const withLastOccurrence = toUnifiedBotScheduleItem({
      environmentId: ENV_1,
      botName: "Ops Bot",
      schedule: {
        ...makeBotSchedule(),
        lastOccurrence: { status: "failed", error: "SSH failed" },
      },
    });
    expect(withLastOccurrence.lastStatus).toBe("failed");
    expect(withLastOccurrence.lastError).toBe("SSH failed");

    const withLastStatus = toUnifiedBotScheduleItem({
      environmentId: ENV_1,
      botName: "Ops Bot",
      schedule: {
        ...makeBotSchedule(),
        lastStatus: "running",
      },
    });
    expect(withLastStatus.lastStatus).toBe("running");
  });
});

describe("sortUnifiedSchedules", () => {
  it("orders running -> failed -> enabled -> paused", () => {
    const paused = makeProjectItem({
      id: "paused",
      title: "Paused Task",
      enabled: false,
      lastRunStatus: "succeeded",
    });
    const enabledLater = makeBotItem({
      id: "enabled-later",
      name: "Later Enabled",
      enabled: true,
      lastStatus: "completed",
      nextRunAt: "2026-12-09T10:00:00Z",
    });
    const enabledEarlier = makeProjectItem({
      id: "enabled-earlier",
      title: "Earlier Enabled",
      enabled: true,
      lastRunStatus: "succeeded",
      nextRunAt: "2026-12-09T02:00:00Z",
    });
    const failed = makeBotItem({
      id: "failed",
      name: "Failed Check",
      enabled: true,
      lastStatus: "failed",
    });
    const running = makeProjectItem({
      id: "running",
      title: "Running Sync",
      enabled: true,
      lastRunStatus: "running",
    });

    const sorted = sortUnifiedSchedules([paused, enabledLater, failed, enabledEarlier, running]);
    expect(sorted.map((item) => item.id)).toEqual([
      "running",
      "failed",
      "enabled-earlier",
      "enabled-later",
      "paused",
    ]);
  });
});

describe("findMatchingExecutionThreads", () => {
  it("matches bound threadId and threads tagged with scheduledTaskId in newest-first order", () => {
    const boundThreadId = ThreadId.make("thread-bound");
    const task = {
      id: "task-nightly",
      environmentId: ENV_1,
      threadId: boundThreadId,
    };

    const threads = [
      {
        id: ThreadId.make("thread-unrelated"),
        environmentId: ENV_1,
        title: "Unrelated work",
        updatedAt: "2026-12-08T12:00:00Z",
      },
      {
        id: ThreadId.make("thread-run-1"),
        environmentId: ENV_1,
        title: "Nightly Run #1",
        updatedAt: "2026-12-08T09:00:00Z",
        scheduledTaskId: "task-nightly",
      },
      {
        id: boundThreadId,
        environmentId: ENV_1,
        title: "Bound Session",
        updatedAt: "2026-12-08T10:30:00Z",
      },
      {
        id: ThreadId.make("thread-run-2"),
        environmentId: ENV_1,
        title: "Nightly Run #2",
        updatedAt: "2026-12-08T11:30:00Z",
        source: { scheduledTaskId: "task-nightly" },
      },
      {
        id: ThreadId.make("thread-other-env"),
        environmentId: ENV_2,
        title: "Other Env Run",
        updatedAt: "2026-12-08T12:30:00Z",
        scheduledTaskId: "task-nightly",
      },
      {
        id: ThreadId.make("thread-deleted"),
        environmentId: ENV_1,
        title: "Deleted Run",
        updatedAt: "2026-12-08T13:00:00Z",
        deletedAt: "2026-12-08T13:01:00Z",
        scheduledTaskId: "task-nightly",
      },
    ];

    const matched = findMatchingExecutionThreads(task, threads);
    expect(matched.map((thread) => thread.id)).toEqual([
      "thread-run-2",
      "thread-bound",
      "thread-run-1",
    ]);
  });
});

describe("mobile schedule runs helpers", () => {
  it("counts project runs once and clears a read result until the next completion", () => {
    const { allRuns } = buildMobileScheduleRuns({
      environmentId: ENV_1,
      schedules: [
        makeProjectItem({ threadId: ThreadId.make("run-1") }),
        makeProjectItem({ id: "pending", lastRunStatus: "running" }),
        makeProjectItem({ id: "finished" }),
      ],
      threads: [
        {
          id: "run-1",
          environmentId: ENV_1,
          title: "Run",
          scheduledTaskId: "task-1",
          updatedAt: "2026-12-08T02:00:00Z",
          runtime: { status: "running" },
          hasPendingUserInput: true,
        },
      ],
      occurrences: [],
      now: new Date("2026-12-08T05:00:00Z"),
    });
    expect(countTaskRunBadgeCounts(allRuns)).toEqual({ pendingApproval: 1, running: 1, unread: 1 });
    const read = {
      localRunReadState: {
        "host-last:finished:2026-12-08T02:00:00Z": {
          mode: "read" as const,
          readAt: "2026-12-08T02:01:00Z",
        },
      },
    };
    expect(countTaskRunBadgeCounts(allRuns, read).unread).toBe(0);
    expect(
      countTaskRunBadgeCounts(
        allRuns.map((run) => ({ ...run, completedAt: "2026-12-08T03:00:00Z" })),
        read,
      ).unread,
    ).toBe(1);
  });

  it("builds grouped daily run rows, counts failures, and links child conversations", () => {
    const botSchedule = makeBotItem({
      id: "sched-xhs",
      name: "每日小红书选题雷达",
      botId: "bot-xhs",
      botName: "小红书助手",
    });
    const now = new Date("2026-12-11T04:00:00Z");
    const { allRuns, runsByScheduleKey } = buildMobileScheduleRuns({
      environmentId: ENV_1,
      schedules: [botSchedule],
      occurrences: [
        {
          id: "occ-today",
          scheduleId: "sched-xhs",
          botId: "bot-xhs",
          dedupeKey: "d-1",
          rootTaskId: "task-1",
          scheduledAt: "2026-12-11T01:30:00Z",
          startedAt: "2026-12-11T01:30:00Z",
          completedAt: "2026-12-11T01:31:15Z",
          status: "failed",
          error: "No eligible account available",
        },
        {
          id: "occ-yesterday",
          scheduleId: "sched-xhs",
          botId: "bot-xhs",
          dedupeKey: "d-2",
          rootTaskId: "task-2",
          scheduledAt: "2026-12-10T01:30:00Z",
          startedAt: "2026-12-10T01:30:00Z",
          completedAt: "2026-12-10T01:30:40Z",
          status: "completed",
          error: null,
        },
      ],
      conversationIds: new Set([
        buildScheduleChildConversationId("task-1"),
        "conv_sched_occ_occ-yesterday",
      ]),
      threads: [
        {
          id: "botvis:conv:conv_sched_task-1",
          title: "",
          updatedAt: "2026-12-11T01:31:15Z",
          pendingSubagentRequest: "approval",
        },
        {
          id: "botvis:conv:conv_sched_occ_occ-yesterday",
          title: "",
          updatedAt: "2026-12-10T01:31:15Z",
          lastVisitedAt: "2026-12-10T01:31:15Z",
        },
      ],
      now,
    });

    expect(allRuns.map((r) => r.key)).toEqual(["occ:occ-today", "occ:occ-yesterday"]);
    expect(allRuns[0]?.conversationId).toBe("conv_sched_task-1");
    expect(allRuns[1]?.conversationId).toBe("conv_sched_occ_occ-yesterday");
    expect(countTaskRunBadgeCounts(allRuns)).toEqual({ pendingApproval: 1, running: 0, unread: 0 });
    expect(allRuns[0]?.needsApproval).toBe(true);
    expect(allRuns[1]?.threadLastVisitedAt).toBe("2026-12-10T01:31:15Z");
    expect(runsByScheduleKey.get(botSchedule.key)?.length).toBe(2);

    const summary = summarizeMobileScheduleRuns(allRuns, now);
    expect(summary).toEqual({
      total: 2,
      running: 0,
      failed: 1,
      completed: 1,
      todayTotal: 1,
      todayFailed: 1,
    });

    const filtered = filterMobileScheduleRuns(allRuns, "failed", "eligible");
    expect(filtered.map((r) => r.key)).toEqual(["occ:occ-today"]);

    const rows = buildMobileRunListRows(allRuns, "zh", now);
    // By default, today is expanded and earlier dates are collapsed (matching PC).
    expect(rows.map((r) => r.kind)).toEqual(["date-header", "run", "date-header"]);
    const todayRow = rows[0];
    const yesterdayRow = rows[2];
    if (todayRow?.kind === "date-header") {
      expect(todayRow.label).toBe("今天");
      expect(todayRow.isToday).toBe(true);
      expect(todayRow.isExpanded).toBe(true);
      expect(todayRow.failedCount).toBe(1);
    }
    if (todayRow?.kind === "date-header" && yesterdayRow?.kind === "date-header") {
      expect(yesterdayRow.label).toBe("昨天");
      expect(yesterdayRow.isToday).toBe(false);
      expect(yesterdayRow.isExpanded).toBe(false);
      expect(yesterdayRow.totalCount).toBe(1);

      // Expanding yesterday and collapsing today via overrides.
      const toggledRows = buildMobileRunListRows(allRuns, "zh", now, {
        dateExpandedOverrides: {
          [todayRow.dateKey]: false,
          [yesterdayRow.dateKey]: true,
        },
      });
      expect(toggledRows.map((r) => r.kind)).toEqual(["date-header", "date-header", "run"]);
      if (toggledRows[2]?.kind === "run") {
        expect(toggledRows[2].run.key).toBe("occ:occ-yesterday");
      }
    }

    // Search mode expands all dates unless explicitly overridden to false.
    const expandedAllRows = buildMobileRunListRows(allRuns, "zh", now, { expandAllDates: true });
    expect(expandedAllRows.map((r) => r.kind)).toEqual([
      "date-header",
      "run",
      "date-header",
      "run",
    ]);

    expect(formatMobileRunDuration("2026-12-11T01:30:00Z", "2026-12-11T01:31:15Z")).toBe("1m 15s");
  });

  it("merges today and earlier schedule occurrences cleanly and detects pre-cutoff settled records", () => {
    const todayCutoffMs = Date.parse("2026-12-11T00:00:00.000Z");
    const todayRunning = {
      id: "occ-cross-day",
      scheduleId: "sched-1",
      botId: "bot-1",
      dedupeKey: "d-cross",
      rootTaskId: "task-cross",
      scheduledAt: "2026-12-10T23:50:00.000Z",
      startedAt: "2026-12-10T23:50:00.000Z",
      completedAt: null,
      status: "running" as const,
      error: null,
    };
    const todayDone = {
      id: "occ-today",
      scheduleId: "sched-1",
      botId: "bot-1",
      dedupeKey: "d-today",
      rootTaskId: "task-today",
      scheduledAt: "2026-12-11T08:00:00.000Z",
      startedAt: "2026-12-11T08:00:00.000Z",
      completedAt: "2026-12-11T08:01:00.000Z",
      status: "completed" as const,
      error: null,
    };
    const yesterdayDone = {
      id: "occ-yesterday",
      scheduleId: "sched-1",
      botId: "bot-1",
      dedupeKey: "d-yest",
      rootTaskId: "task-yest",
      scheduledAt: "2026-12-10T10:00:00.000Z",
      startedAt: "2026-12-10T10:00:00.000Z",
      completedAt: "2026-12-10T10:02:00.000Z",
      status: "completed" as const,
      error: null,
    };

    // Running occurrence from yesterday does NOT count as settled history.
    expect(hasSettledOccurrencesBefore([todayDone, todayRunning], todayCutoffMs)).toBe(false);
    expect(hasSettledOccurrencesBefore([todayDone, yesterdayDone], todayCutoffMs)).toBe(true);

    // Primary (today poll) overrides stale secondary copy on duplicate ID.
    const staleCrossDay = { ...todayRunning, status: "pending" as const };
    const merged = mergeScheduleOccurrences(
      [todayDone, todayRunning],
      [staleCrossDay, yesterdayDone],
    );
    expect(merged.map((occ) => `${occ.id}:${occ.status}`)).toEqual([
      "occ-today:completed",
      "occ-cross-day:running",
      "occ-yesterday:completed",
    ]);
  });

  it("retains only the last 7 days of settled mobile runs and supports one-click clear with undo", () => {
    const now = new Date(2026, 11, 13, 15, 0, 0);
    const cutoffMs = getTaskRunRetentionCutoffMs(now);
    const dayIso = (dayOffset: number) =>
      new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayOffset,
        10,
        0,
        0,
      ).toISOString();

    const botSchedule = makeBotItem({ id: "sched-daily", name: "每日巡检" });
    const oldFallbackProject = makeProjectItem({
      id: "proj-old",
      title: "Old Project Task",
      lastRunAt: dayIso(-10),
      lastRunStatus: "failed",
      lastRunError: "Old failure",
    });
    const recentProject = makeProjectItem({
      id: "proj-recent",
      title: "Recent Project Task",
      lastRunAt: dayIso(-1),
      lastRunStatus: "succeeded",
      threadId: ThreadId.make("thread-recent"),
    });

    const { allRuns, runsByScheduleKey } = buildMobileScheduleRuns({
      environmentId: ENV_1,
      schedules: [botSchedule, oldFallbackProject, recentProject],
      occurrences: [
        {
          id: "occ-recent",
          scheduleId: "sched-daily",
          botId: "bot-1",
          dedupeKey: "d-recent",
          rootTaskId: "task-recent",
          scheduledAt: dayIso(0),
          startedAt: dayIso(0),
          completedAt: dayIso(0),
          status: "failed",
          error: "Timeout",
        },
        {
          id: "occ-expired",
          scheduleId: "sched-daily",
          botId: "bot-1",
          dedupeKey: "d-expired",
          rootTaskId: "task-expired",
          scheduledAt: new Date(cutoffMs - 1000).toISOString(),
          startedAt: new Date(cutoffMs - 1000).toISOString(),
          completedAt: new Date(cutoffMs - 1000).toISOString(),
          status: "completed",
          error: null,
        },
        {
          id: "occ-old-running",
          scheduleId: "sched-daily",
          botId: "bot-1",
          dedupeKey: "d-running",
          rootTaskId: "task-running",
          scheduledAt: dayIso(-9),
          startedAt: dayIso(-9),
          completedAt: null,
          status: "running",
          error: null,
        },
      ],
      threads: [
        {
          id: ThreadId.make("thread-recent"),
          environmentId: ENV_1,
          title: "Recent Run",
          scheduledTaskId: "proj-recent",
          createdAt: dayIso(-1),
          updatedAt: dayIso(-1),
          latestRun: { status: "completed", completedAt: dayIso(-1) },
        },
        {
          id: ThreadId.make("thread-expired"),
          environmentId: ENV_1,
          title: "Expired Run",
          scheduledTaskId: "proj-recent",
          createdAt: dayIso(-8),
          updatedAt: dayIso(-8),
          latestRun: { status: "completed", completedAt: dayIso(-8) },
        },
      ],
      now,
    });

    expect(allRuns.map((r) => r.key)).toEqual([
      "occ:occ-recent",
      "host-thread:thread-recent",
      "occ:occ-old-running",
    ]);
    expect(runsByScheduleKey.get(oldFallbackProject.key)).toBeUndefined();

    const clearable = collectClearableUnreadTaskRuns(allRuns);
    expect(clearable.map((r) => r.key)).toEqual(["occ:occ-recent", "host-thread:thread-recent"]);

    const clearBatch = buildTaskRunsReadBatch(clearable, now.getTime());
    expect(
      countTaskRunBadgeCounts(allRuns, { localRunReadState: clearBatch.readOverrides }),
    ).toEqual({
      pendingApproval: 0,
      running: 1,
      unread: 0,
    });

    const undoBatch = buildUndoClearTaskRunsBatch(clearable, {}, now.getTime() + 1000);
    const restoredReadState = Object.fromEntries(
      Object.entries(undoBatch.restoredOverrides).filter(([, value]) => value !== undefined),
    ) as Record<string, NonNullable<(typeof undoBatch.restoredOverrides)[string]>>;
    expect(countTaskRunBadgeCounts(allRuns, { localRunReadState: restoredReadState })).toEqual({
      pendingApproval: 0,
      running: 1,
      unread: 2,
    });
  });

  it("matches desktop task run presentation for unread, read, running, and attention states", () => {
    const t = (_en: string, zh: string) => zh;

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "completed",
        isUnread: true,
        t,
      }),
    ).toMatchObject({
      indicatorKind: "completed",
      statusTone: {
        label: "成功",
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
        dotClassName: "bg-adaptive-emerald-600-400",
      },
      titleColorClassName: "text-foreground",
      titleBold: true,
    });

    // Read settled runs clear semantic green/red colors and indicators to match desktop.
    expect(
      resolveMobileTaskRunRowPresentation({
        status: "completed",
        isUnread: false,
        t,
      }),
    ).toMatchObject({
      indicatorKind: null,
      statusTone: {
        label: "成功",
        pillClassName: "border border-border-subtle bg-grouped-card",
        textClassName: "text-foreground-muted",
        muted: true,
      },
      titleColorClassName: "text-foreground-muted",
      titleBold: false,
      summaryColorClassName: "text-foreground-muted opacity-75",
    });

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "failed",
        isUnread: true,
        t,
      }),
    ).toMatchObject({
      indicatorKind: "failed",
      statusTone: {
        label: "失败",
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
        dotClassName: "bg-danger-foreground",
      },
      titleColorClassName: "text-adaptive-red-700-300",
      titleBold: true,
      errorTextClassName: "text-danger-foreground",
    });

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "failed",
        isUnread: false,
        t,
      }),
    ).toMatchObject({
      indicatorKind: null,
      statusTone: {
        label: "失败",
        pillClassName: "border border-border-subtle bg-grouped-card",
        textClassName: "text-foreground-muted",
        muted: true,
      },
      titleColorClassName: "text-foreground-muted",
      titleBold: false,
      errorBoxClassName: "border-border-subtle bg-grouped-card",
      errorTextClassName: "text-foreground-muted",
    });

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "running",
        isUnread: false,
        t,
      }),
    ).toMatchObject({
      indicatorKind: "running",
      statusTone: {
        label: "运行中",
        pillClassName: "bg-adaptive-sky-500-a12-a16",
        textClassName: "text-adaptive-sky-700-300",
        breathing: true,
      },
      titleColorClassName: "text-foreground",
      titleBold: true,
    });

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "running",
        needsApproval: true,
        isUnread: false,
        t,
      }),
    ).toMatchObject({
      indicatorKind: "approval",
      statusTone: {
        label: "等待我批准",
        textClassName: "text-adaptive-amber-700-300",
      },
      titleColorClassName: "text-adaptive-amber-700-300",
      titleBold: true,
    });

    expect(
      resolveMobileTaskRunRowPresentation({
        status: "running",
        needsInput: true,
        isUnread: false,
        t,
      }),
    ).toMatchObject({
      indicatorKind: "input",
      statusTone: {
        label: "等待我回复",
        textClassName: "text-adaptive-indigo-600-300",
      },
      titleColorClassName: "text-adaptive-indigo-600-300",
      titleBold: true,
    });
  });

  it("indexes execution threads for O(1) occurrence matching and cached bot run opens", () => {
    const directThread = { id: "thread-direct" };
    const taskThread = { id: "botvis:task:root-task-1" };
    const childConvThread = { id: "botvis:conv:conv_sched_root-task-2" };
    const customConvThread = { id: "botvis:conv:conv-custom-3" };

    const lookup = buildExecutionThreadLookup([
      directThread,
      taskThread,
      childConvThread,
      customConvThread,
    ]);

    expect(findMatchedOccurrenceThread({ rootTaskId: "", threadId: "thread-direct" }, lookup)).toBe(
      directThread,
    );
    expect(findMatchedOccurrenceThread({ rootTaskId: "root-task-1" }, lookup)).toBe(taskThread);
    expect(findMatchedOccurrenceThread({ rootTaskId: "root-task-2" }, lookup)).toBe(
      childConvThread,
    );
    expect(
      findMatchedOccurrenceThread({ rootTaskId: "", conversationId: "conv-custom-3" }, lookup),
    ).toBe(customConvThread);
    expect(findMatchedOccurrenceThread({ rootTaskId: "missing" }, lookup)).toBeUndefined();

    const envThreadIds = new Set([childConvThread.id]);
    expect(
      resolveCachedBotRunThreadId(
        { kind: "bot", threadId: ThreadId.make(childConvThread.id) },
        envThreadIds,
      ),
    ).toBe(childConvThread.id);
    expect(
      resolveCachedBotRunThreadId(
        { kind: "bot", threadId: ThreadId.make("botvis:conv:uncached") },
        envThreadIds,
      ),
    ).toBeNull();
    expect(
      resolveCachedBotRunThreadId(
        { kind: "project", threadId: ThreadId.make(childConvThread.id) },
        envThreadIds,
      ),
    ).toBeNull();
  });
});

it("distinguishes a pending first schedule snapshot from an open subscription", () => {
  expect(isScheduleSubscriptionLoading({ isPending: true, data: null })).toBe(true);
  expect(isScheduleSubscriptionLoading({ isPending: true, data: { tasks: [] } })).toBe(false);
  expect(isScheduleSubscriptionLoading({ isPending: false, data: null })).toBe(false);
});
