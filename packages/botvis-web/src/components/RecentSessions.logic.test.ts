import { describe, expect, it } from "vite-plus/test";

import type { AllBotSessionItem } from "./BotAllSessionsDialog.logic.ts";
import { buildMarkAllUnreadSessionsPlan } from "./RecentSessions.logic.ts";

function makeSessionItem(
  overrides: Partial<AllBotSessionItem> & { readonly id: string },
): AllBotSessionItem {
  return {
    sourceKind: "bot",
    conversationId: null,
    conversation: null,
    botId: null,
    bot: null,
    project: null,
    thread: null,
    taskRun: null,
    ownerName: "Owner",
    title: overrides.id,
    status: "unread",
    bucket: "unread",
    isCurrent: false,
    isScheduled: false,
    createdAt: "2026-12-22T01:00:00.000Z",
    lastActivityAt: "2026-12-22T02:00:00.000Z",
    latestReplyText: null,
    latestReplyRole: null,
    latestReplyAt: null,
    ...overrides,
  };
}

describe("RecentSessions.logic", () => {
  it("builds a read plan only for unread-only sessions and preserves attention/active items", () => {
    const nowMs = Date.parse("2026-12-22T06:00:00.000Z");
    const taskRun = {
      key: "run-1",
      source: "botvis" as const,
      status: "completed" as const,
      scheduleId: "sched-1",
      occurrenceId: "occ-1",
      rootTaskId: "task-1",
      completedAt: "2026-12-22T05:00:00.000Z",
      startedAt: "2026-12-22T04:55:00.000Z",
      scheduledAt: "2026-12-22T04:55:00.000Z",
      threadId: "t-sched",
      environmentId: "env-1",
    } as NonNullable<AllBotSessionItem["taskRun"]>;

    const plan = buildMarkAllUnreadSessionsPlan(
      [
        makeSessionItem({
          id: "attention-item",
          status: "attention",
          bucket: "unread",
          botId: "bot-attention",
          needsConfirmation: true,
        }),
        makeSessionItem({
          id: "running-item",
          status: "running",
          bucket: "processing",
          botId: "bot-running",
        }),
        makeSessionItem({
          id: "bot-older",
          status: "unread",
          botId: "bot-1",
          conversationId: "conv-1",
          lastActivityAt: "2026-12-22T03:00:00.000Z",
        }),
        makeSessionItem({
          id: "bot-future",
          status: "unread",
          botId: "bot-1",
          conversationId: "conv-2",
          lastActivityAt: "2026-12-22T07:00:00.000Z",
        }),
        makeSessionItem({
          id: "project-1",
          sourceKind: "project",
          status: "unread",
          lastActivityAt: "2026-12-22T04:00:00.000Z",
          thread: {
            environmentId: "env-1",
            id: "thread-1",
            updatedAt: "2026-12-22T04:30:00.000Z",
          } as NonNullable<AllBotSessionItem["thread"]>,
        }),
        makeSessionItem({
          id: "schedule-1",
          sourceKind: "schedule",
          status: "unread",
          isScheduled: true,
          taskRun,
        }),
      ],
      nowMs,
    );

    expect(plan.count).toBe(4);
    expect(plan.botReads).toEqual([{ botId: "bot-1", readAt: "2026-12-22T07:00:00.000Z" }]);
    expect(plan.threadVisits).toEqual([
      {
        environmentId: "env-1",
        threadId: "thread-1",
        visitedAt: "2026-12-22T06:00:00.000Z",
      },
    ]);
    expect(plan.taskRuns).toEqual([taskRun]);
  });

  it("returns an empty read plan when only attention or non-unread items are present", () => {
    const plan = buildMarkAllUnreadSessionsPlan([
      makeSessionItem({ id: "att-1", status: "attention", botId: "bot-a" }),
      makeSessionItem({ id: "wait-1", status: "waiting", bucket: "processing", botId: "bot-b" }),
      makeSessionItem({ id: "read-1", status: "idle", bucket: "read", botId: "bot-c" }),
    ]);

    expect(plan).toEqual({
      count: 0,
      botReads: [],
      threadVisits: [],
      taskRuns: [],
    });
  });
});
