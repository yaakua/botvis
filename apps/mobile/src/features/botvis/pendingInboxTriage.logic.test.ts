import { describe, expect, it } from "vite-plus/test";

import {
  buildPendingTriageQueue,
  countTotalPendingTriageForBots,
  isDelayedUndoTriageAction,
  removeTriageEntryById,
  restoreTriageEntryAtFront,
} from "./pendingInboxTriage.logic";
import type { BotApprovalRequest, BotInboxTask } from "./types";

function makeTask(overrides: Partial<BotInboxTask> & { id: string }): BotInboxTask {
  return {
    id: overrides.id,
    title: overrides.title ?? `Task ${overrides.id}`,
    description: overrides.description ?? "",
    status: overrides.status ?? "idea",
    priority: overrides.priority ?? "normal",
    assignedBotId: overrides.assignedBotId ?? "bot-1",
    primaryProjectId: overrides.primaryProjectId ?? null,
    parentTaskId: null,
    needsAction: overrides.needsAction ?? true,
    archivedAt: overrides.archivedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-30T01:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-30T02:00:00.000Z",
    metadata: overrides.metadata ?? {},
  };
}

function makeApproval(
  overrides: Partial<BotApprovalRequest> & { id: string; taskId: string },
): BotApprovalRequest {
  return {
    id: overrides.id,
    taskId: overrides.taskId,
    botId: overrides.botId ?? "bot-1",
    action: overrides.action ?? "publish",
    summary: overrides.summary ?? "Approve action",
    status: overrides.status ?? "pending",
    riskLevel: overrides.riskLevel ?? "medium",
    createdAt: overrides.createdAt ?? "2026-12-30T03:00:00.000Z",
    requestPayload: overrides.requestPayload ?? {},
  };
}

describe("pendingInboxTriage.logic", () => {
  it("prioritizes pending approvals, deduplicates approval-status tasks, and sorts newest first", () => {
    const tasks = [
      makeTask({
        id: "t-old",
        assignedBotId: "bot-a",
        updatedAt: "2026-12-30T01:00:00.000Z",
        metadata: { inboxProposal: { kind: "finding", recommendation: "Rotate keys" } },
      }),
      makeTask({
        id: "t-new",
        assignedBotId: "bot-b",
        updatedAt: "2026-12-30T04:00:00.000Z",
      }),
      makeTask({
        id: "t-covered",
        status: "approval",
        assignedBotId: "bot-a",
        updatedAt: "2026-12-30T05:00:00.000Z",
      }),
      makeTask({
        id: "t-archived",
        archivedAt: "2026-12-30T06:00:00.000Z",
      }),
    ];
    const approvals = [
      makeApproval({ id: "apr-1", taskId: "t-covered", botId: "bot-a" }),
      makeApproval({ id: "apr-done", taskId: "t-done", status: "approved" }),
    ];

    const queue = buildPendingTriageQueue({ tasks, approvals });
    expect(queue.map((entry) => entry.id)).toEqual(["approval:apr-1", "task:t-new", "task:t-old"]);
    expect(queue[2]?.summary).toBe("Rotate keys");
  });

  it("scopes queue by botId when requested and supports optimistic remove + undo restore", () => {
    const tasks = [
      makeTask({ id: "t-a", assignedBotId: "bot-a", updatedAt: "2026-12-30T02:00:00.000Z" }),
      makeTask({ id: "t-b", assignedBotId: "bot-b", updatedAt: "2026-12-30T03:00:00.000Z" }),
    ];

    const scoped = buildPendingTriageQueue({ tasks, approvals: [], botId: "bot-a" });
    expect(scoped.map((e) => e.id)).toEqual(["task:t-a"]);

    const first = scoped[0]!;
    const afterRemove = removeTriageEntryById(scoped, first.id);
    expect(afterRemove).toEqual([]);
    const restored = restoreTriageEntryAtFront(afterRemove, first);
    expect(restored.map((e) => e.id)).toEqual(["task:t-a"]);
  });

  it("marks acknowledge/dismiss actions as delayed-undo and counts enabled bots pending triage", () => {
    expect(isDelayedUndoTriageAction("acknowledge")).toBe(true);
    expect(isDelayedUndoTriageAction("dismiss")).toBe(true);
    expect(isDelayedUndoTriageAction("dismiss_attention")).toBe(true);
    expect(isDelayedUndoTriageAction("accept")).toBe(false);
    expect(isDelayedUndoTriageAction("approve")).toBe(false);

    expect(
      countTotalPendingTriageForBots([
        { enabled: true, needsAction: 2, approvals: 1 },
        { enabled: false, needsAction: 5, approvals: 2 },
        { enabled: true, needsAction: 1, approvals: 0 },
      ]),
    ).toBe(4);
  });
});
