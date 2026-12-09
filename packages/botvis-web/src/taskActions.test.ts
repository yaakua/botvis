import { describe, expect, it, vi } from "vite-plus/test";

import {
  abandonTask,
  canAbandonTask,
  canDismissTaskAttention,
  canRetryTask,
  dismissTasksAttention,
  retryTask,
  type AbandonTaskApi,
  type RetryTaskApi,
} from "./taskActions.ts";

describe("canAbandonTask", () => {
  it("allows abandoning pending, failed, queued, idea, to_verify, and idle in_progress tasks", () => {
    expect(canAbandonTask({ status: "needs_user" })).toBe(true);
    expect(canAbandonTask({ status: "failed" })).toBe(true);
    expect(canAbandonTask({ status: "queued" })).toBe(true);
    expect(canAbandonTask({ status: "idea" })).toBe(true);
    expect(canAbandonTask({ status: "to_verify" })).toBe(true);
    expect(canAbandonTask({ status: "in_progress", activeRunCount: 0 })).toBe(true);
  });

  it("blocks terminal, approval, blocked, and actively running tasks", () => {
    expect(canAbandonTask({ status: "done" })).toBe(false);
    expect(canAbandonTask({ status: "cancelled" })).toBe(false);
    expect(canAbandonTask({ status: "approval" })).toBe(false);
    expect(canAbandonTask({ status: "blocked" })).toBe(false);
    expect(canAbandonTask({ status: "in_progress", activeRunCount: 1 })).toBe(false);
  });
});

describe("abandonTask", () => {
  it("cancels the task and marks it read so it leaves the attention list", async () => {
    const batchTaskAction = vi.fn<AbandonTaskApi["batchTaskAction"]>().mockResolvedValue({
      action: "cancel",
      idempotencyKey: null,
      total: 1,
      succeeded: 1,
      skipped: 0,
      failed: 0,
      items: [{ taskId: "task_1", status: "succeeded", taskStatus: "cancelled" }],
    });
    const markTasksRead = vi
      .fn<AbandonTaskApi["markTasksRead"]>()
      .mockResolvedValue({ ok: true, count: 1 });

    await abandonTask({ batchTaskAction, markTasksRead }, "task_1");

    expect(batchTaskAction).toHaveBeenCalledWith("cancel", ["task_1"], undefined, "user_abandoned");
    expect(markTasksRead).toHaveBeenCalledWith(["task_1"]);
  });

  it("throws the backend reason and skips markTasksRead when cancel is rejected", async () => {
    const batchTaskAction = vi.fn<AbandonTaskApi["batchTaskAction"]>().mockResolvedValue({
      action: "cancel",
      idempotencyKey: null,
      total: 1,
      succeeded: 0,
      skipped: 0,
      failed: 1,
      items: [
        {
          taskId: "task_2",
          status: "invalid_state",
          reason: "Cannot cancel task while a run holds an active lease",
          taskStatus: "in_progress",
        },
      ],
    });
    const markTasksRead = vi.fn<AbandonTaskApi["markTasksRead"]>();

    await expect(abandonTask({ batchTaskAction, markTasksRead }, "task_2")).rejects.toThrow(
      "Cannot cancel task while a run holds an active lease",
    );
    expect(markTasksRead).not.toHaveBeenCalled();
  });
});

describe("canRetryTask", () => {
  it("allows retrying failed and cancelled tasks without active runs", () => {
    expect(canRetryTask({ status: "failed" })).toBe(true);
    expect(canRetryTask({ status: "cancelled" })).toBe(true);
    expect(canRetryTask({ status: "failed", activeRunCount: 0 })).toBe(true);
  });

  it("blocks active, pending, completed, and running tasks", () => {
    expect(canRetryTask({ status: "in_progress" })).toBe(false);
    expect(canRetryTask({ status: "queued" })).toBe(false);
    expect(canRetryTask({ status: "done" })).toBe(false);
    expect(canRetryTask({ status: "approval" })).toBe(false);
    expect(canRetryTask({ status: "failed", activeRunCount: 1 })).toBe(false);
  });
});

describe("dismissTasksAttention", () => {
  it("identifies dismissible reminders and excludes approvals and blocked tasks", () => {
    expect(canDismissTaskAttention({ status: "failed", needsAction: true })).toBe(true);
    expect(canDismissTaskAttention({ status: "needs_user", needsAction: true })).toBe(true);
    expect(canDismissTaskAttention({ status: "failed", needsAction: false })).toBe(false);
    expect(canDismissTaskAttention({ status: "approval", needsAction: true })).toBe(false);
    expect(canDismissTaskAttention({ status: "blocked", needsAction: true })).toBe(false);
  });

  it("dispatches dismiss_attention with deduplicated task IDs", async () => {
    const batchTaskAction = vi.fn<AbandonTaskApi["batchTaskAction"]>().mockResolvedValue({
      action: "dismiss_attention",
      idempotencyKey: null,
      total: 1,
      succeeded: 1,
      skipped: 0,
      failed: 0,
      items: [{ taskId: "task_failed", status: "succeeded", taskStatus: "failed" }],
    });

    await dismissTasksAttention({ batchTaskAction }, ["task_failed", "task_failed"]);

    expect(batchTaskAction).toHaveBeenCalledWith(
      "dismiss_attention",
      ["task_failed"],
      undefined,
      "user_dismissed_attention",
    );
  });
});

describe("retryTask", () => {
  it("dispatches a retry batch action for the task", async () => {
    const batchTaskAction = vi.fn<RetryTaskApi["batchTaskAction"]>().mockResolvedValue({
      action: "retry",
      idempotencyKey: null,
      total: 1,
      succeeded: 1,
      skipped: 0,
      failed: 0,
      items: [{ taskId: "task_1", status: "succeeded", taskStatus: "queued" }],
    });

    await retryTask({ batchTaskAction }, "task_1");

    expect(batchTaskAction).toHaveBeenCalledWith("retry", ["task_1"], undefined, "user_retried");
  });

  it("throws the backend reason when retry is rejected", async () => {
    const batchTaskAction = vi.fn<RetryTaskApi["batchTaskAction"]>().mockResolvedValue({
      action: "retry",
      idempotencyKey: null,
      total: 1,
      succeeded: 0,
      skipped: 0,
      failed: 1,
      items: [
        {
          taskId: "task_2",
          status: "invalid_state",
          reason: "Task already has an active run or lease",
          taskStatus: "in_progress",
        },
      ],
    });

    await expect(retryTask({ batchTaskAction }, "task_2")).rejects.toThrow(
      "Task already has an active run or lease",
    );
  });
});
