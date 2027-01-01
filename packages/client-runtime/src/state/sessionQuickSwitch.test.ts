import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  buildSessionQuickSwitchQueue,
  getSkippedQuickSwitchActivityByKey,
  markQuickSwitchThreadSkipped,
  resetQuickSwitchSkippedThreads,
  resolveQuickSwitchMarkVisitedAt,
} from "./sessionQuickSwitch.ts";

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_ID = ProjectId.make("proj-1");
const ARCHIVED_PROJECT_ID = ProjectId.make("proj-archived");

function makeProject(id: ProjectId, archivedAt: string | null = null): EnvironmentProject {
  return {
    environmentId: ENV_ID,
    id,
    title: id === PROJECT_ID ? "botvis" : "archived",
    workspaceRoot: `/workspace/${id}`,
    defaultModelSelection: null,
    scripts: [],
    archivedAt,
  } as unknown as EnvironmentProject;
}

function makeRun(
  status: "completed" | "running" | "failed",
  startedAt: string,
  completedAt: string | null,
) {
  return {
    runId: "run-1",
    status,
    requestedAt: startedAt,
    startedAt,
    completedAt,
    assistantMessageId: null,
  } as unknown as NonNullable<EnvironmentThreadShell["latestRun"]>;
}

function makeRuntime(
  status: "completed" | "idle" | "running" | "failed",
  overrides: Partial<NonNullable<EnvironmentThreadShell["runtime"]>> = {},
) {
  return {
    status,
    activeRunId: status === "running" ? "run-1" : null,
    providerInstanceId: null,
    providerName: null,
    lastError: null,
    lastErrorClass: null,
    usageLimitResetAt: null,
    updatedAt: "2026-12-27T01:00:00.000Z",
    ...overrides,
  } as unknown as EnvironmentThreadShell["runtime"];
}

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: `Thread ${id}`,
    createdAt: "2026-12-27T01:00:00.000Z",
    updatedAt: "2026-12-27T01:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    sidebarHidden: false,
    lastVisitedAt: "2026-12-27T01:00:00.000Z",
    settledOverride: null,
    snoozedUntil: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    lineage: {
      parentThreadId: null,
      rootThreadId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    runtime: makeRuntime("completed"),
    latestRun: makeRun("completed", "2026-12-27T01:00:00.000Z", "2026-12-27T01:05:00.000Z"),
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("buildSessionQuickSwitchQueue", () => {
  const nowMs = Date.parse("2026-12-27T02:00:00.000Z");
  const projects = [
    makeProject(PROJECT_ID),
    makeProject(ARCHIVED_PROJECT_ID, "2026-12-20T00:00:00.000Z"),
  ];

  it("orders pending approvals first, then unread, then running, then recent read across bots and projects", () => {
    const threads = [
      makeThread("proj-read", {
        lastVisitedAt: "2026-12-27T01:10:00.000Z",
        latestRun: makeRun("completed", "2026-12-27T01:00:00.000Z", "2026-12-27T01:05:00.000Z"),
      }),
      makeThread("botvis:conv:conv-running", {
        runtime: makeRuntime("running"),
        latestRun: makeRun("running", "2026-12-27T01:40:00.000Z", null),
      }),
      makeThread("proj-unread-old", {
        latestRun: makeRun("completed", "2026-12-27T01:10:00.000Z", "2026-12-27T01:15:00.000Z"),
      }),
      makeThread("botvis:conv:conv-unread-new", {
        latestRun: makeRun("completed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:30:00.000Z"),
      }),
      makeThread("botvis:conv:conv-approval", {
        hasPendingApprovals: true,
        latestRun: makeRun("running", "2026-12-27T01:12:00.000Z", null),
      }),
    ];

    const queue = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:botvis:conv:conv-unread-new`,
      projects,
      threads,
      nowMs,
    });

    expect(queue.allItems.map((item) => [item.threadId, item.sourceKind, item.tone])).toEqual([
      ["botvis:conv:conv-approval", "bot", "pending_approval"],
      ["botvis:conv:conv-unread-new", "bot", "unread"],
      ["proj-unread-old", "project", "unread"],
      ["botvis:conv:conv-running", "bot", "running"],
      ["proj-read", "project", "read"],
    ]);
    expect(queue.nextAttention?.threadId).toBe("botvis:conv:conv-approval");
    expect(queue.remainingAttentionCount).toBe(2);
    expect(queue.activeOtherCount).toBe(3);
  });

  it("excludes silent non-failed scheduled runs, disabled bots, and archived projects while syncing bot read timestamps", () => {
    const threads = [
      makeThread("botvis:conv:conv-silent-ok"),
      makeThread("botvis:conv:conv-silent-failed", {
        runtime: makeRuntime("failed"),
        latestRun: makeRun("failed", "2026-12-27T01:10:00.000Z", "2026-12-27T01:12:00.000Z"),
      }),
      makeThread("botvis:conv:conv-disabled"),
      makeThread("botvis:conv:conv-bot-read"),
      makeThread("proj-archived-thread", { projectId: ARCHIVED_PROJECT_ID }),
    ];

    const queue = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      projects,
      threads,
      silentConversationIds: new Set(["conv-silent-ok", "conv-silent-failed"]),
      disabledConversationIds: new Set(["conv-disabled"]),
      botReadAtByConversationId: new Map([["conv-bot-read", "2026-12-27T01:20:00.000Z"]]),
      nowMs,
    });

    expect(queue.allItems.map((item) => [item.threadId, item.tone])).toEqual([
      ["botvis:conv:conv-silent-failed", "pending_approval"],
      ["botvis:conv:conv-bot-read", "read"],
    ]);
    expect(queue.remainingAttentionCount).toBe(1);
    expect(queue.nextAttention?.threadId).toBe("botvis:conv:conv-silent-failed");
  });

  it("avoids bouncing back to skipped threads unless they are the only remaining attention items", () => {
    const threads = [
      makeThread("u1", {
        latestRun: makeRun("completed", "2026-12-27T01:30:00.000Z", "2026-12-27T01:35:00.000Z"),
      }),
      makeThread("u2", {
        latestRun: makeRun("completed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:25:00.000Z"),
      }),
    ];

    const queueWithSkip = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:other`,
      projects,
      threads,
      skippedThreadKeys: new Set([`${ENV_ID}:u1`]),
      nowMs,
    });
    expect(queueWithSkip.nextAttention?.threadId).toBe("u2");

    const queueAllSkipped = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:u2`,
      projects,
      threads,
      skippedThreadKeys: new Set([`${ENV_ID}:u1`]),
      nowMs,
    });
    expect(queueAllSkipped.nextAttention?.threadId).toBe("u1");
  });

  it("never classifies waiting (background idle), queued, seen usage_limit, snoozed, or auto-resuming threads as unread", () => {
    const waitingBgThread = makeThread("proj-waiting-bg", {
      runtime: makeRuntime("idle"),
      latestRun: makeRun("completed", "2026-12-27T01:10:00.000Z", "2026-12-27T01:20:00.000Z"),
      lastVisitedAt: "2026-12-27T01:00:00.000Z",
    });
    const unseenUsageLimit = makeThread("proj-limit-unseen", {
      runtime: makeRuntime("failed", {
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-12-27T05:00:00.000Z",
        updatedAt: "2026-12-27T01:25:00.000Z",
      }),
      latestRun: makeRun("failed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:25:00.000Z"),
      lastVisitedAt: "2026-12-27T01:00:00.000Z",
    });
    const seenUsageLimit = makeThread("proj-limit-seen", {
      runtime: makeRuntime("failed", {
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-12-27T05:00:00.000Z",
        updatedAt: "2026-12-27T01:25:00.000Z",
      }),
      latestRun: makeRun("failed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:25:00.000Z"),
      lastVisitedAt: "2026-12-27T01:26:00.000Z",
    });
    const snoozedUsageLimit = makeThread("proj-limit-snoozed", {
      runtime: makeRuntime("failed", {
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-12-27T05:00:00.000Z",
        updatedAt: "2026-12-27T01:25:00.000Z",
      }),
      latestRun: makeRun("failed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:25:00.000Z"),
      lastVisitedAt: "2026-12-27T01:00:00.000Z",
      snoozedAt: "2026-12-27T01:26:00.000Z",
      snoozedUntil: "2026-12-27T05:00:00.000Z",
    });
    const autoResumeUsageLimit = makeThread("proj-limit-autoresume", {
      runtime: makeRuntime("failed", {
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-12-27T05:00:00.000Z",
        updatedAt: "2026-12-27T01:25:00.000Z",
      }),
      latestRun: makeRun("failed", "2026-12-27T01:20:00.000Z", "2026-12-27T01:25:00.000Z"),
      lastVisitedAt: "2026-12-27T01:00:00.000Z",
      limitRecovery: {
        runId: "run-1" as never,
        resetAt: "2026-12-27T05:00:00.000Z",
        autoResume: true,
        snooze: false,
      },
    });
    const queuedUserMessage = makeThread("proj-queued-turn", {
      runtime: makeRuntime("completed"),
      latestRun: makeRun("completed", "2026-12-27T01:10:00.000Z", "2026-12-27T01:20:00.000Z"),
      latestUserMessageAt: "2026-12-27T01:59:30.000Z",
      lastVisitedAt: "2026-12-27T01:00:00.000Z",
    });

    const queue = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:other`,
      projects,
      threads: [
        waitingBgThread,
        unseenUsageLimit,
        seenUsageLimit,
        snoozedUsageLimit,
        autoResumeUsageLimit,
        queuedUserMessage,
      ],
      nowMs,
    });

    expect(queue.unreadItems).toEqual([]);
    expect(queue.pendingApprovalItems.map((item) => item.threadId)).toEqual(["proj-limit-unseen"]);
    expect(queue.runningItems.map((item) => item.threadId)).toEqual([
      "proj-queued-turn",
      "proj-waiting-bg",
    ]);
    expect(queue.nextAttention?.threadId).toBe("proj-limit-unseen");
    expect(queue.nextAttention?.tone).toBe("pending_approval");

    // Once visited via quick-switch, the usage_limit thread clears completely.
    const visitedAt = resolveQuickSwitchMarkVisitedAt(unseenUsageLimit, "2026-12-27T01:30:00.000Z");
    const afterVisit = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:other`,
      projects,
      threads: [unseenUsageLimit],
      threadLastVisitedAtById: { [`${ENV_ID}:proj-limit-unseen`]: visitedAt },
      nowMs,
    });
    expect(afterVisit.nextAttention).toBeNull();
    expect(afterVisit.remainingAttentionCount).toBe(0);
  });

  it("persists activity-scoped quick-switch skips until newer activity arrives", () => {
    resetQuickSwitchSkippedThreads();
    try {
      const a1 = makeThread("a1", {
        hasPendingApprovals: true,
        latestRun: makeRun("running", "2026-12-27T01:30:00.000Z", null),
        updatedAt: "2026-12-27T01:30:00.000Z",
      });
      const a2 = makeThread("a2", {
        hasPendingApprovals: true,
        latestRun: makeRun("running", "2026-12-27T01:20:00.000Z", null),
        updatedAt: "2026-12-27T01:20:00.000Z",
      });

      markQuickSwitchThreadSkipped(`${ENV_ID}:a1`, Date.parse("2026-12-27T01:30:00.000Z"));
      const skippedQueue = buildSessionQuickSwitchQueue({
        environmentId: ENV_ID,
        currentThreadKey: `${ENV_ID}:other`,
        projects,
        threads: [a1, a2],
        skippedThreadActivityByKey: getSkippedQuickSwitchActivityByKey(),
        nowMs,
      });
      expect(skippedQueue.nextAttention?.threadId).toBe("a2");

      // Newer activity on a1 automatically un-skips it.
      const a1Updated = makeThread("a1", {
        hasPendingApprovals: true,
        latestRun: makeRun("running", "2026-12-27T01:45:00.000Z", null),
        updatedAt: "2026-12-27T01:45:00.000Z",
      });
      const unskippedQueue = buildSessionQuickSwitchQueue({
        environmentId: ENV_ID,
        currentThreadKey: `${ENV_ID}:other`,
        projects,
        threads: [a1Updated, a2],
        skippedThreadActivityByKey: getSkippedQuickSwitchActivityByKey(),
        nowMs,
      });
      expect(unskippedQueue.nextAttention?.threadId).toBe("a1");
    } finally {
      resetQuickSwitchSkippedThreads();
    }
  });

  it("excludes scheduled task execution threads (conv_sched_* and host scheduled threads) from daily unread quick-switch", () => {
    const threads = [
      makeThread("botvis:conv:conv_sched_monitor_1", {
        latestRun: makeRun("completed", "2026-12-27T01:40:00.000Z", "2026-12-27T01:45:00.000Z"),
      }),
      makeThread("botvis:conv:conv_sched_occ_99", {
        runtime: makeRuntime("failed"),
        latestRun: makeRun("failed", "2026-12-27T01:41:00.000Z", "2026-12-27T01:42:00.000Z"),
      }),
      makeThread("host-sched-run-1", {
        latestRun: makeRun("completed", "2026-12-27T01:43:00.000Z", "2026-12-27T01:44:00.000Z"),
      }),
      makeThread("botvis:conv:conv-regular-unread", {
        latestRun: makeRun("completed", "2026-12-27T01:30:00.000Z", "2026-12-27T01:35:00.000Z"),
      }),
    ];

    const queue = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:other`,
      projects,
      threads,
      scheduledTaskThreadKeys: new Set([`${ENV_ID}:host-sched-run-1`]),
      nowMs,
    });

    expect(queue.allItems.map((item) => item.threadId)).toEqual([
      "botvis:conv:conv-regular-unread",
    ]);
    expect(queue.remainingAttentionCount).toBe(1);
    expect(queue.nextAttention?.threadId).toBe("botvis:conv:conv-regular-unread");
  });

  it("excludes bot-chat host threads and orphan Bot conversations absent from activeBotConversationIds", () => {
    const threads = [
      makeThread("bot-chat:bot-default", {
        latestRun: makeRun("completed", "2026-12-27T01:40:00.000Z", "2026-12-27T01:45:00.000Z"),
      }),
      makeThread("botvis:conv:conv-orphan", {
        latestRun: makeRun("completed", "2026-12-27T01:41:00.000Z", "2026-12-27T01:46:00.000Z"),
      }),
      makeThread("botvis:conv:conv-active", {
        latestRun: makeRun("completed", "2026-12-27T01:30:00.000Z", "2026-12-27T01:35:00.000Z"),
      }),
      makeThread("proj-regular", {
        latestRun: makeRun("completed", "2026-12-27T01:32:00.000Z", "2026-12-27T01:36:00.000Z"),
      }),
    ];

    const queue = buildSessionQuickSwitchQueue({
      environmentId: ENV_ID,
      currentThreadKey: `${ENV_ID}:other`,
      projects,
      threads,
      activeBotConversationIds: new Set(["conv-active"]),
      nowMs,
    });

    expect(queue.allItems.map((item) => item.threadId)).toEqual([
      "proj-regular",
      "botvis:conv:conv-active",
    ]);
    expect(queue.unreadItems).toHaveLength(2);
  });
});
