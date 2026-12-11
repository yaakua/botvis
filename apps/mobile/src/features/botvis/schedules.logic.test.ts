import { EnvironmentId, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildMobileRunListRows,
  buildMobileScheduleRuns,
  buildScheduleChildConversationId,
  filterMobileScheduleRuns,
  filterUnifiedSchedules,
  findMatchingExecutionThreads,
  formatMobileRunDuration,
  formatScheduleRuleLabel,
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
      conversationIds: new Set([buildScheduleChildConversationId("task-1")]),
    });

    expect(allRuns.map((r) => r.key)).toEqual(["occ:occ-today", "occ:occ-yesterday"]);
    expect(allRuns[0]?.conversationId).toBe("conv_sched_task-1");
    expect(allRuns[1]?.conversationId).toBeNull();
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
    expect(rows.map((r) => r.kind)).toEqual(["date-header", "run", "date-header", "run"]);
    if (rows[0]?.kind === "date-header") {
      expect(rows[0].label).toBe("今天");
      expect(rows[0].failedCount).toBe(1);
    }
    expect(formatMobileRunDuration("2026-12-11T01:30:00Z", "2026-12-11T01:31:15Z")).toBe("1m 15s");
  });
});
