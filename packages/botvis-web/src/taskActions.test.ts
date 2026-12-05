import { describe, expect, it, vi } from "vite-plus/test";

import { abandonTask, canAbandonTask, type AbandonTaskApi } from "./taskActions.ts";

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
