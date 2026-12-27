import type {
  BotApprovalRequest,
  BotInboxProposalKind,
  BotInboxProposalPayload,
  BotInboxProposalResolution,
  BotInboxTask,
} from "./types";

export type BotPendingTaskSessionTarget =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "thread"; readonly threadId: string };

export function readBotInboxProposal(
  task: Pick<BotInboxTask, "metadata"> | null | undefined,
): BotInboxProposalPayload | null {
  const raw = task?.metadata?.inboxProposal;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const kind: BotInboxProposalKind = record.kind === "finding" ? "finding" : "proposed_task";
  const evidence = Array.isArray(record.evidence)
    ? Array.from(
        new Set(
          record.evidence
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item) => item.trim()),
        ),
      )
    : undefined;
  const targetProjectIds = Array.isArray(record.targetProjectIds)
    ? record.targetProjectIds
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
    : undefined;
  const resolution: BotInboxProposalResolution | null =
    record.resolution === "accepted" ||
    record.resolution === "acknowledged" ||
    record.resolution === "dismissed"
      ? record.resolution
      : null;

  return {
    kind,
    ...(evidence && evidence.length > 0 ? { evidence } : {}),
    recommendation:
      typeof record.recommendation === "string" && record.recommendation.trim()
        ? record.recommendation.trim()
        : null,
    ...(targetProjectIds && targetProjectIds.length > 0 ? { targetProjectIds } : {}),
    targetBotId:
      typeof record.targetBotId === "string" && record.targetBotId.trim()
        ? record.targetBotId.trim()
        : null,
    executionPrompt:
      typeof record.executionPrompt === "string" && record.executionPrompt.trim()
        ? record.executionPrompt.trim()
        : null,
    sourceLabel:
      typeof record.sourceLabel === "string" && record.sourceLabel.trim()
        ? record.sourceLabel.trim()
        : null,
    dedupeKey:
      typeof record.dedupeKey === "string" && record.dedupeKey.trim()
        ? record.dedupeKey.trim()
        : null,
    resolution,
    resolvedAt: typeof record.resolvedAt === "string" ? record.resolvedAt : null,
    resolvedNote:
      typeof record.resolvedNote === "string" && record.resolvedNote.trim()
        ? record.resolvedNote.trim()
        : null,
    dispatchedTaskId:
      typeof record.dispatchedTaskId === "string" && record.dispatchedTaskId.trim()
        ? record.dispatchedTaskId.trim()
        : null,
    dispatchedConversationId:
      typeof record.dispatchedConversationId === "string" && record.dispatchedConversationId.trim()
        ? record.dispatchedConversationId.trim()
        : null,
    dispatchedThreadId:
      typeof record.dispatchedThreadId === "string" && record.dispatchedThreadId.trim()
        ? record.dispatchedThreadId.trim()
        : null,
  };
}

export function isPendingBotInboxProposal(
  task: Pick<BotInboxTask, "status" | "needsAction" | "metadata" | "archivedAt"> | null | undefined,
): boolean {
  if (!task || task.archivedAt) return false;
  if (task.status !== "idea" || !task.needsAction) return false;
  const proposal = readBotInboxProposal(task);
  return proposal !== null && proposal.resolution === null;
}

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

export function extractProposalDispatchedSessionTarget(
  proposal: Pick<BotInboxProposalPayload, "dispatchedConversationId" | "dispatchedThreadId"> | null,
): BotPendingTaskSessionTarget | null {
  if (!proposal) return null;
  if (proposal.dispatchedConversationId && proposal.dispatchedConversationId.trim().length > 0) {
    return { kind: "conversation", conversationId: proposal.dispatchedConversationId.trim() };
  }
  if (proposal.dispatchedThreadId && proposal.dispatchedThreadId.trim().length > 0) {
    return { kind: "thread", threadId: proposal.dispatchedThreadId.trim() };
  }
  return null;
}

export function formatApprovalPayloadPreview(
  payload: Readonly<Record<string, unknown>> | null | undefined,
  maxEntries = 8,
  maxValueLength = 240,
): ReadonlyArray<{ readonly key: string; readonly value: string }> {
  if (!payload || typeof payload !== "object") {
    return [];
  }
  const rows: Array<{ readonly key: string; readonly value: string }> = [];
  for (const [key, rawValue] of Object.entries(payload)) {
    if (rows.length >= maxEntries) break;
    if (rawValue === undefined || rawValue === null) continue;
    let formatted: string;
    if (typeof rawValue === "string") {
      formatted = rawValue.trim();
    } else if (typeof rawValue === "number" || typeof rawValue === "boolean") {
      formatted = String(rawValue);
    } else {
      try {
        formatted = JSON.stringify(rawValue);
      } catch {
        continue;
      }
    }
    if (!formatted) continue;
    if (formatted.length > maxValueLength) {
      formatted = `${formatted.slice(0, maxValueLength - 1)}…`;
    }
    rows.push({ key, value: formatted });
  }
  return rows;
}

export function canDismissBotTaskAttention(
  task: Pick<BotInboxTask, "status" | "needsAction">,
): boolean {
  if (!task.needsAction) return false;
  return task.status !== "approval" && task.status !== "blocked";
}

export function collectDismissibleBotTaskIds(
  tasks: ReadonlyArray<Pick<BotInboxTask, "id" | "status" | "needsAction">>,
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const task of tasks) {
    if (!canDismissBotTaskAttention(task)) continue;
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    ids.push(task.id);
  }
  return ids;
}

export function computePendingBannerMaxListHeight(windowHeight: number): number {
  if (!Number.isFinite(windowHeight) || windowHeight <= 0) {
    return 240;
  }
  return Math.max(180, Math.min(340, Math.round(windowHeight * 0.36)));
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
