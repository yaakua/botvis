import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { buildSessionQuickSwitchQueue } from "./sessionQuickSwitch.ts";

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

function makeRuntime(status: "idle" | "running" | "failed") {
  return {
    status,
    activeRunId: status === "running" ? "run-1" : null,
    providerInstanceId: null,
    providerName: null,
    lastError: null,
    updatedAt: "2026-12-27T01:00:00.000Z",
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
    runtime: makeRuntime("idle"),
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
      ["botvis:conv:conv-silent-failed", "unread"],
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
});
