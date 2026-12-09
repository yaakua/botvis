import type { BatchTaskAction, BatchTaskResult, InboxTask } from "@botvis/contracts";

export interface AbandonTaskApi {
  batchTaskAction(
    action: BatchTaskAction,
    taskIds: ReadonlyArray<string>,
    idempotencyKey?: string,
    reason?: string,
  ): Promise<BatchTaskResult>;
  markTasksRead(
    taskIds: ReadonlyArray<string>,
    userId?: string,
    idempotencyKey?: string,
  ): Promise<{ ok?: boolean; count?: number }>;
}

export function canAbandonTask(
  task: Pick<InboxTask, "status"> & { readonly activeRunCount?: number | undefined },
): boolean {
  if (
    task.status === "done" ||
    task.status === "cancelled" ||
    task.status === "approval" ||
    task.status === "blocked"
  ) {
    return false;
  }
  if (task.status === "in_progress" && (task.activeRunCount ?? 0) > 0) {
    return false;
  }
  return true;
}

export interface RetryTaskApi {
  batchTaskAction(
    action: BatchTaskAction,
    taskIds: ReadonlyArray<string>,
    idempotencyKey?: string,
    reason?: string,
  ): Promise<BatchTaskResult>;
}

export function canRetryTask(
  task: Pick<InboxTask, "status"> & { readonly activeRunCount?: number | undefined },
): boolean {
  if ((task.activeRunCount ?? 0) > 0) {
    return false;
  }
  return task.status === "failed" || task.status === "cancelled";
}

export async function retryTask(
  api: RetryTaskApi,
  taskId: string,
  reason = "user_retried",
): Promise<void> {
  const result = await api.batchTaskAction("retry", [taskId], undefined, reason);
  const item = result.items.find((entry) => entry.taskId === taskId) ?? result.items[0];
  if (item) {
    if (item.status !== "succeeded") {
      throw new Error(item.reason || "Failed to retry task");
    }
  } else if (result.failed > 0) {
    throw new Error("Failed to retry task");
  }
}

export function canDismissTaskAttention(
  task: Pick<InboxTask, "status" | "needsAction">,
): boolean {
  if (!task.needsAction) return false;
  return task.status !== "approval" && task.status !== "blocked";
}

export async function dismissTasksAttention(
  api: Pick<AbandonTaskApi, "batchTaskAction">,
  taskIds: ReadonlyArray<string>,
  reason = "user_dismissed_attention",
): Promise<BatchTaskResult | null> {
  const uniqueIds = Array.from(new Set(taskIds.filter((id) => id.trim().length > 0)));
  if (uniqueIds.length === 0) return null;
  return api.batchTaskAction("dismiss_attention", uniqueIds, undefined, reason);
}

export async function abandonTask(
  api: AbandonTaskApi,
  taskId: string,
  reason = "user_abandoned",
): Promise<void> {
  const result = await api.batchTaskAction("cancel", [taskId], undefined, reason);
  const item = result.items.find((entry) => entry.taskId === taskId) ?? result.items[0];
  if (item) {
    if (item.status !== "succeeded" && item.status !== "skipped") {
      throw new Error(item.reason || "Failed to abandon task");
    }
  } else if (result.failed > 0) {
    throw new Error("Failed to abandon task");
  }
  await api.markTasksRead([taskId]).catch(() => undefined);
}
