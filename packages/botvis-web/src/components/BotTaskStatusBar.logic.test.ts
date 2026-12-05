import { describe, expect, it } from "vite-plus/test";
import type { InboxTask, TaskStatus } from "@botvis/contracts";
import {
  extractTaskSessionTarget,
  partitionBotTasksForStatusBar,
} from "./BotTaskStatusBar.tsx";

function makeTask(id: string, status: TaskStatus, updatedAt: string): InboxTask {
  return {
    id,
    parentTaskId: null,
    title: `Task ${id}`,
    description: "",
    scope: "project",
    primaryProjectId: "proj-1",
    sourceConversationId: "conv-1",
    assignedBotId: "bot-1",
    scheduleId: null,
    source: "chat",
    status,
    needsAction: status === "needs_user" || status === "approval",
    priority: "normal",
    createdAt: updatedAt,
    updatedAt,
    completedAt: status === "done" ? updatedAt : null,
    metadata: {},
    isRead: true,
    readAt: null,
    linkedProjectIds: ["proj-1"],
    childCount: 0,
    activeRunCount: 0,
    pendingApprovalCount: 0,
  };
}

describe("BotTaskStatusBar logic", () => {
  it("shows all in-progress/pending tasks and caps finished tasks to recent entries", () => {
    const tasks: InboxTask[] = [
      ...Array.from({ length: 7 }, (_, i) =>
        makeTask(`run-${i}`, "in_progress", `2026-12-05T15:0${i}:00.000Z`),
      ),
      makeTask("need-1", "approval", "2026-12-05T15:10:00.000Z"),
      ...Array.from({ length: 8 }, (_, i) =>
        makeTask(`done-${i}`, "done", `2026-12-05T14:0${i}:00.000Z`),
      ),
    ];

    const summary = partitionBotTasksForStatusBar(tasks, 1, 5);
    expect(summary.runningCount).toBe(7);
    expect(summary.needsConfirmCount).toBe(2); // 1 approval task + 1 pending proposal
    expect(summary.completedCount).toBe(8);
    expect(summary.inProgressTasks).toHaveLength(8); // all 7 running + 1 approval
    expect(summary.recentFinishedTasks).toHaveLength(5);
    expect(summary.recentFinishedTasks[0]?.id).toBe("done-7");
    expect(summary.hiddenFinishedCount).toBe(3);
  });

  it("prefers targetConversationId over threadId when resolving session targets", () => {
    const combinedTask: InboxTask = {
      ...makeTask("combo-1", "in_progress", "2026-12-05T15:00:00.000Z"),
      scope: "portfolio",
      primaryProjectId: null,
      metadata: {
        targetConversationId: "conv-new",
        threadId: "botvis:conv:conv-new",
      },
    };
    expect(extractTaskSessionTarget(combinedTask)).toEqual({
      kind: "conversation",
      conversationId: "conv-new",
    });

    const projectTask: InboxTask = {
      ...makeTask("proj-task-1", "in_progress", "2026-12-05T15:00:00.000Z"),
      metadata: {
        threadId: "botvis:task:proj-task-1",
      },
    };
    expect(extractTaskSessionTarget(projectTask)).toEqual({
      kind: "thread",
      threadId: "botvis:task:proj-task-1",
    });

    expect(extractTaskSessionTarget(makeTask("none-1", "queued", "2026-12-05T15:00:00.000Z"))).toBeNull();
  });
});
