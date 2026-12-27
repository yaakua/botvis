import { describe, expect, it } from "vite-plus/test";

import {
  canDismissBotTaskAttention,
  canRetryBotTask,
  collectDismissibleBotTaskIds,
  computePendingBannerMaxListHeight,
  extractBotTaskSessionTarget,
  extractProposalDispatchedSessionTarget,
  filterNeedsActionTasksForBot,
  filterPendingApprovalsForBot,
  formatApprovalPayloadPreview,
  isPendingBotInboxProposal,
  readBotInboxProposal,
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

  it("parses inbox proposals and detects pending finding/proposed_task items", () => {
    const findingTask = makeTask({
      status: "idea",
      needsAction: true,
      metadata: {
        inboxProposal: {
          kind: "finding",
          recommendation: "Bind an active YouTube channel before publishing.",
          evidence: ["package:5da9a358", "  ", "package:538d947f"],
          sourceLabel: "YouTube 运营",
          resolution: null,
        },
      },
    });
    const proposal = readBotInboxProposal(findingTask);
    expect(proposal).toEqual({
      kind: "finding",
      recommendation: "Bind an active YouTube channel before publishing.",
      evidence: ["package:5da9a358", "package:538d947f"],
      targetBotId: null,
      executionPrompt: null,
      sourceLabel: "YouTube 运营",
      dedupeKey: null,
      resolution: null,
      resolvedAt: null,
      resolvedNote: null,
      dispatchedTaskId: null,
      dispatchedConversationId: null,
      dispatchedThreadId: null,
    });
    expect(isPendingBotInboxProposal(findingTask)).toBe(true);

    const resolvedTask = makeTask({
      status: "idea",
      needsAction: true,
      metadata: {
        inboxProposal: {
          kind: "proposed_task",
          resolution: "accepted",
          dispatchedConversationId: "conv-dispatched",
        },
      },
    });
    expect(isPendingBotInboxProposal(resolvedTask)).toBe(false);
    expect(extractProposalDispatchedSessionTarget(readBotInboxProposal(resolvedTask))).toEqual({
      kind: "conversation",
      conversationId: "conv-dispatched",
    });

    expect(readBotInboxProposal(makeTask({ metadata: {} }))).toBeNull();
    expect(isPendingBotInboxProposal(makeTask({ status: "needs_user" }))).toBe(false);
  });

  it("formats approval payload previews safely with truncation", () => {
    expect(formatApprovalPayloadPreview(undefined)).toEqual([]);
    expect(
      formatApprovalPayloadPreview(
        {
          command: "git push origin main",
          empty: "   ",
          ignored: null,
          retries: 2,
          nested: { branch: "main" },
          longText: "x".repeat(30),
        },
        4,
        10,
      ),
    ).toEqual([
      { key: "command", value: "git push …" },
      { key: "retries", value: "2" },
      { key: "nested", value: '{"branch"…' },
      { key: "longText", value: "xxxxxxxxx…" },
    ]);
  });

  it("collects unique dismissible task IDs and bounds pending banner list height", () => {
    expect(
      collectDismissibleBotTaskIds([
        makeTask({ id: "t-1", status: "idea", needsAction: true }),
        makeTask({ id: "t-2", status: "approval", needsAction: true }),
        makeTask({ id: "t-3", status: "blocked", needsAction: true }),
        makeTask({ id: "t-4", status: "failed", needsAction: true }),
        makeTask({ id: "t-1", status: "idea", needsAction: true }),
        makeTask({ id: "t-5", status: "failed", needsAction: false }),
      ]),
    ).toEqual(["t-1", "t-4"]);

    expect(computePendingBannerMaxListHeight(0)).toBe(240);
    expect(computePendingBannerMaxListHeight(400)).toBe(180);
    expect(computePendingBannerMaxListHeight(800)).toBe(288);
    expect(computePendingBannerMaxListHeight(1200)).toBe(340);
  });
});
