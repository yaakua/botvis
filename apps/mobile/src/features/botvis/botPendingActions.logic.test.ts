import { describe, expect, it } from "vite-plus/test";

import {
  canDismissBotTaskAttention,
  canRetryBotTask,
  extractBotTaskSessionTarget,
  filterNeedsActionTasksForBot,
  filterPendingApprovalsForBot,
} from "./botPendingActions.logic";
import type { BotApprovalRequest, BotInboxTask } from "./types";

function makeTask(overrides: Partial<BotInboxTask> = {}): BotInboxTask {
  return {
    id: "task-1",
    title: "Dispatch project task",
    status: "needs_user",
    needsAction: true,
    assignedBotId: "bot-xhs",
    primaryProjectId: null,
    updatedAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  };
}

describe("botPendingActions.logic", () => {
  it("extracts targetConversationId before threadId from task metadata", () => {
    expect(
      extractBotTaskSessionTarget(
        makeTask({ metadata: { targetConversationId: "conv-2", threadId: "t-1" } }),
      ),
    ).toEqual({ kind: "conversation", conversationId: "conv-2" });

    expect(extractBotTaskSessionTarget(makeTask({ metadata: { threadId: "t-9" } }))).toEqual({
      kind: "thread",
      threadId: "t-9",
    });

    expect(extractBotTaskSessionTarget(makeTask({ metadata: {} }))).toBeNull();
  });

  it("gates dismiss and retry actions by task status", () => {
    expect(canDismissBotTaskAttention(makeTask({ status: "needs_user", needsAction: true }))).toBe(
      true,
    );
    expect(canDismissBotTaskAttention(makeTask({ status: "failed", needsAction: true }))).toBe(
      true,
    );
    expect(canDismissBotTaskAttention(makeTask({ status: "approval", needsAction: true }))).toBe(
      false,
    );
    expect(canDismissBotTaskAttention(makeTask({ status: "blocked", needsAction: true }))).toBe(
      false,
    );
    expect(canDismissBotTaskAttention(makeTask({ status: "failed", needsAction: false }))).toBe(
      false,
    );

    expect(canRetryBotTask(makeTask({ status: "failed" }))).toBe(true);
    expect(canRetryBotTask(makeTask({ status: "cancelled" }))).toBe(true);
    expect(canRetryBotTask(makeTask({ status: "needs_user" }))).toBe(false);
  });

  it("filters pending approvals and needsAction tasks for the active bot", () => {
    const tasks = filterNeedsActionTasksForBot({
      botId: "bot-xhs",
      tasks: [
        makeTask({ id: "t-old", updatedAt: "2026-12-10T09:00:00.000Z" }),
        makeTask({ id: "t-new", updatedAt: "2026-12-10T11:00:00.000Z" }),
        makeTask({ id: "t-done", needsAction: false }),
        makeTask({ id: "t-other", assignedBotId: "bot-other" }),
      ],
    });
    expect(tasks.map((task) => task.id)).toEqual(["t-new", "t-old"]);

    const approvals: BotApprovalRequest[] = [
      {
        id: "apr-direct",
        taskId: "t-unrelated",
        botId: "bot-xhs",
        action: "publish",
        summary: "Publish post",
        status: "pending",
        createdAt: "2026-12-10T10:00:00.000Z",
      },
      {
        id: "apr-by-task",
        taskId: "t-new",
        botId: null,
        action: "deploy",
        summary: "Deploy update",
        status: "pending",
        createdAt: "2026-12-10T10:05:00.000Z",
      },
      {
        id: "apr-resolved",
        taskId: "t-new",
        botId: "bot-xhs",
        action: "deploy",
        summary: "Already approved",
        status: "approved",
        createdAt: "2026-12-10T08:00:00.000Z",
      },
    ];
    const matchedApprovals = filterPendingApprovalsForBot({
      botId: "bot-xhs",
      approvals,
      botTaskIds: new Set(tasks.map((task) => task.id)),
    });
    expect(matchedApprovals.map((item) => item.id)).toEqual(["apr-direct", "apr-by-task"]);
  });
});
