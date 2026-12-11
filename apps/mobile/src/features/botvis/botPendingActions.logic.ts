import type { BotApprovalRequest, BotInboxTask } from "./types";

export type BotPendingTaskSessionTarget =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "thread"; readonly threadId: string };

export function extractBotTaskSessionTarget(
  task: Pick<BotInboxTask, "metadata">,
): BotPendingTaskSessionTarget | null {
  const convId = task.metadata?.targetConversationId;
  if (typeof convId === "string" && convId.trim().length > 0) {
    return { kind: "conversation", conversationId: convId.trim() };
  }
  const threadId = task.metadata?.threadId;
  if (typeof threadId === "string" && threadId.trim().length > 0) {
    return { kind: "thread", threadId: threadId.trim() };
  }
  return null;
}

export function canDismissBotTaskAttention(
  task: Pick<BotInboxTask, "status" | "needsAction">,
): boolean {
  if (!task.needsAction) return false;
  return task.status !== "approval" && task.status !== "blocked";
}

export function canRetryBotTask(task: Pick<BotInboxTask, "status">): boolean {
  return task.status === "failed" || task.status === "cancelled";
}

export function filterPendingApprovalsForBot(input: {
  readonly botId: string;
  readonly approvals: ReadonlyArray<BotApprovalRequest>;
  readonly botTaskIds: ReadonlySet<string>;
}): BotApprovalRequest[] {
  return input.approvals.filter(
    (approval) =>
      approval.status === "pending" &&
      (approval.botId === input.botId || input.botTaskIds.has(approval.taskId)),
  );
}

export function filterNeedsActionTasksForBot(input: {
  readonly botId: string;
  readonly tasks: ReadonlyArray<BotInboxTask>;
}): BotInboxTask[] {
  return input.tasks
    .filter(
      (task) =>
        task.needsAction && (task.assignedBotId === null || task.assignedBotId === input.botId),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
