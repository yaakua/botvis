import {
  canDismissBotTaskAttention,
  canRetryBotTask,
  extractBotTaskSessionTarget,
  isPendingBotInboxProposal,
  readBotInboxProposal,
  type BotPendingTaskSessionTarget,
} from "./botPendingActions.logic";
import type {
  BotApprovalRequest,
  BotInboxProposalPayload,
  BotInboxTask,
  BotRosterItem,
} from "./types";

export type PendingTriageActionKind =
  | "acknowledge"
  | "accept"
  | "dismiss"
  | "dismiss_attention"
  | "retry"
  | "approve"
  | "reject";

export type PendingTriageEntry =
  | {
      readonly id: string;
      readonly kind: "approval";
      readonly botId: string | null;
      readonly updatedAt: string;
      readonly title: string;
      readonly summary: string;
      readonly approval: BotApprovalRequest;
      readonly task: BotInboxTask | null;
      readonly sessionTarget: BotPendingTaskSessionTarget | null;
    }
  | {
      readonly id: string;
      readonly kind: "task";
      readonly botId: string | null;
      readonly updatedAt: string;
      readonly title: string;
      readonly summary: string;
      readonly task: BotInboxTask;
      readonly proposal: BotInboxProposalPayload | null;
      readonly isPendingProposal: boolean;
      readonly canDismiss: boolean;
      readonly canRetry: boolean;
      readonly sessionTarget: BotPendingTaskSessionTarget | null;
    };

export const TRIAGE_UNDO_WINDOW_MS = 3_200;

export function isDelayedUndoTriageAction(action: PendingTriageActionKind): boolean {
  return action === "acknowledge" || action === "dismiss" || action === "dismiss_attention";
}

function summarizeTask(task: BotInboxTask, proposal: BotInboxProposalPayload | null): string {
  const candidate = proposal?.recommendation?.trim() || task.description?.trim() || "";
  return candidate;
}

export function buildPendingTriageQueue(input: {
  readonly tasks: ReadonlyArray<BotInboxTask>;
  readonly approvals: ReadonlyArray<BotApprovalRequest>;
  readonly botId?: string | null | undefined;
}): PendingTriageEntry[] {
  const scopedBotId = input.botId ?? null;
  const tasksById = new Map<string, BotInboxTask>();
  for (const task of input.tasks) {
    tasksById.set(task.id, task);
  }

  const scopedTasks = input.tasks.filter((task) => {
    if (!task.needsAction || task.archivedAt) return false;
    if (scopedBotId === null) return true;
    return task.assignedBotId === null || task.assignedBotId === scopedBotId;
  });
  const scopedTaskIds = new Set(scopedTasks.map((task) => task.id));

  const pendingApprovals = input.approvals.filter((approval) => {
    if (approval.status !== "pending") return false;
    if (scopedBotId === null) return true;
    return approval.botId === scopedBotId || scopedTaskIds.has(approval.taskId);
  });

  const approvalTaskIds = new Set(pendingApprovals.map((approval) => approval.taskId));
  const entries: PendingTriageEntry[] = [];

  for (const approval of pendingApprovals) {
    const task = tasksById.get(approval.taskId) ?? null;
    entries.push({
      id: `approval:${approval.id}`,
      kind: "approval",
      botId: approval.botId ?? task?.assignedBotId ?? null,
      updatedAt: approval.createdAt,
      title: task?.title || approval.action,
      summary: approval.summary || task?.description || "",
      approval,
      task,
      sessionTarget: task ? extractBotTaskSessionTarget(task) : null,
    });
  }

  for (const task of scopedTasks) {
    if (task.status === "approval" && approvalTaskIds.has(task.id)) {
      continue;
    }
    const proposal = readBotInboxProposal(task);
    const pendingProposal = isPendingBotInboxProposal(task);
    entries.push({
      id: `task:${task.id}`,
      kind: "task",
      botId: task.assignedBotId,
      updatedAt: task.updatedAt,
      title: task.title,
      summary: summarizeTask(task, proposal),
      task,
      proposal,
      isPendingProposal: pendingProposal,
      canDismiss: canDismissBotTaskAttention(task),
      canRetry: canRetryBotTask(task),
      sessionTarget: extractBotTaskSessionTarget(task),
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "approval" ? -1 : 1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return entries;
}

export function removeTriageEntryById(
  queue: ReadonlyArray<PendingTriageEntry>,
  entryId: string,
): PendingTriageEntry[] {
  return queue.filter((entry) => entry.id !== entryId);
}

export function restoreTriageEntryAtFront(
  queue: ReadonlyArray<PendingTriageEntry>,
  entry: PendingTriageEntry,
): PendingTriageEntry[] {
  if (queue.some((existing) => existing.id === entry.id)) {
    return [...queue];
  }
  return [entry, ...queue];
}

export function countTotalPendingTriageForBots(
  bots: ReadonlyArray<Pick<BotRosterItem, "enabled" | "needsAction" | "approvals">>,
): number {
  let total = 0;
  for (const bot of bots) {
    if (bot.enabled === false) continue;
    total += Math.max(0, bot.needsAction) + Math.max(0, bot.approvals);
  }
  return total;
}
