import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadAttentionCategory,
  sortThreadsByAttentionPriority,
  summarizeThreadAttentionBadge,
  type ThreadAttentionInput,
} from "./threadAttentionBadge.ts";

const NOW = "2026-12-10T12:00:00.000Z";

function makeThread(overrides: Partial<ThreadAttentionInput> = {}): ThreadAttentionInput {
  return {
    archivedAt: null,
    deletedAt: null,
    sidebarHidden: false,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    interactionMode: "default",
    runtime: null,
    latestRun: null,
    lastVisitedAt: "2026-12-10T11:00:00.000Z",
    settledOverride: null,
    snoozedAt: null,
    snoozedUntil: null,
    lineage: {
      rootThreadId: "thread-1" as never,
      parentThreadId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    ...overrides,
  };
}

describe("threadAttentionBadge", () => {
  it("counts attention (approval, input, unseen failure) plus unread completions and drops them once visited", () => {
    const runningWithApproval = makeThread({
      hasPendingApprovals: true,
      runtime: {
        status: "running",
        activeRunId: "run-1",
        providerInstanceId: "codex",
        providerName: "codex",
        lastError: null,
        updatedAt: NOW,
      } as ThreadAttentionInput["runtime"],
    });
    const unreadCompleted = makeThread({
      latestRun: {
        runId: "run-done",
        status: "completed",
        requestedAt: "2026-12-10T11:10:00.000Z",
        startedAt: "2026-12-10T11:10:01.000Z",
        completedAt: "2026-12-10T11:20:00.000Z",
      } as ThreadAttentionInput["latestRun"],
      lastVisitedAt: "2026-12-10T11:00:00.000Z",
    });
    const readOnOtherClient = makeThread({
      latestRun: {
        runId: "run-read",
        status: "completed",
        requestedAt: "2026-12-10T11:10:00.000Z",
        startedAt: "2026-12-10T11:10:01.000Z",
        completedAt: "2026-12-10T11:20:00.000Z",
      } as ThreadAttentionInput["latestRun"],
      lastVisitedAt: "2026-12-10T11:25:00.000Z",
    });
    const unseenFailure = makeThread({
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: "codex",
        providerName: "codex",
        lastError: "boom",
        updatedAt: NOW,
      } as ThreadAttentionInput["runtime"],
      latestRun: {
        runId: "run-fail",
        status: "failed",
        requestedAt: "2026-12-10T11:10:00.000Z",
        startedAt: "2026-12-10T11:10:01.000Z",
        completedAt: "2026-12-10T11:20:00.000Z",
      } as ThreadAttentionInput["latestRun"],
      lastVisitedAt: "2026-12-10T11:00:00.000Z",
    });
    const seenFailure = makeThread({
      runtime: unseenFailure.runtime,
      latestRun: unseenFailure.latestRun,
      lastVisitedAt: "2026-12-10T11:25:00.000Z",
    });

    expect(resolveThreadAttentionCategory(runningWithApproval, { now: NOW })).toBe("attention");
    expect(resolveThreadAttentionCategory(seenFailure, { now: NOW })).toBe("idle");

    const summary = summarizeThreadAttentionBadge(
      [runningWithApproval, unreadCompleted, readOnOtherClient, unseenFailure, seenFailure],
      { now: NOW },
    );

    expect(summary).toEqual({
      attentionCount: 2,
      unreadCount: 1,
      runningCount: 0,
      totalBadgeCount: 3,
    });
  });

  it("ignores archived, sidebar-hidden, and subagent threads", () => {
    const archivedUnread = makeThread({
      archivedAt: NOW,
      hasPendingApprovals: true,
    });
    const hiddenUnread = makeThread({
      sidebarHidden: true,
      hasPendingUserInput: true,
    });
    const subagentUnread = makeThread({
      hasPendingApprovals: true,
      lineage: {
        rootThreadId: "root" as never,
        parentThreadId: "root" as never,
        relationshipToParent: "subagent",
        sideChat: false,
      },
    });

    const summary = summarizeThreadAttentionBadge([archivedUnread, hiddenUnread, subagentUnread], {
      now: NOW,
    });
    expect(summary.totalBadgeCount).toBe(0);
  });

  it("sorts attention, running, and unread threads ahead of read idle threads while preserving bucket order", () => {
    const readNewest = { id: "read-new", ...makeThread() };
    const readOlder = { id: "read-old", ...makeThread() };
    const unread = {
      id: "unread",
      ...makeThread({
        latestRun: {
          runId: "run-done",
          status: "completed",
          requestedAt: "2026-12-10T11:10:00.000Z",
          startedAt: "2026-12-10T11:10:01.000Z",
          completedAt: "2026-12-10T11:20:00.000Z",
        } as ThreadAttentionInput["latestRun"],
        lastVisitedAt: "2026-12-10T11:00:00.000Z",
      }),
    };
    const running = {
      id: "running",
      ...makeThread({
        runtime: {
          status: "running",
          activeRunId: "run-1",
          providerInstanceId: "codex",
          providerName: "codex",
          lastError: null,
          updatedAt: NOW,
        } as ThreadAttentionInput["runtime"],
      }),
    };
    const limited = {
      id: "limited",
      ...makeThread({
        runtime: {
          status: "failed",
          activeRunId: null,
          providerInstanceId: "codex",
          providerName: "codex",
          lastError: "Usage limit",
          lastErrorClass: "usage_limit",
          updatedAt: NOW,
        } as ThreadAttentionInput["runtime"],
      }),
    };

    const sorted = sortThreadsByAttentionPriority(
      [readNewest, unread, readOlder, running, limited],
      { now: NOW },
    );

    expect(sorted.map((thread) => thread.id)).toEqual([
      "limited",
      "running",
      "unread",
      "read-new",
      "read-old",
    ]);

    const mobileSorted = sortThreadsByAttentionPriority(
      [readNewest, running, readOlder, unread, limited],
      { now: NOW, priorityOrder: "attention_unread_running" },
    );

    expect(mobileSorted.map((thread) => thread.id)).toEqual([
      "limited",
      "unread",
      "running",
      "read-new",
      "read-old",
    ]);
  });

  it("clears usage_limit attention once visited, snoozed, or scheduled to auto-resume", () => {
    const unseenLimit = makeThread({
      runtime: {
        status: "failed",
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2026-12-10T16:00:00.000Z",
        activeRunId: null,
        providerInstanceId: "codex",
        providerName: "codex",
        lastError: "limit reached",
        updatedAt: "2026-12-10T11:20:00.000Z",
      } as ThreadAttentionInput["runtime"],
      latestRun: {
        runId: "run-limit",
        status: "failed",
        requestedAt: "2026-12-10T11:10:00.000Z",
        startedAt: "2026-12-10T11:10:01.000Z",
        completedAt: "2026-12-10T11:20:00.000Z",
      } as ThreadAttentionInput["latestRun"],
      lastVisitedAt: "2026-12-10T11:00:00.000Z",
    });

    expect(resolveThreadAttentionCategory(unseenLimit, { now: NOW })).toBe("attention");
    expect(
      resolveThreadAttentionCategory(
        { ...unseenLimit, lastVisitedAt: "2026-12-10T11:25:00.000Z" },
        { now: NOW },
      ),
    ).toBe("idle");
    expect(
      resolveThreadAttentionCategory(
        {
          ...unseenLimit,
          snoozedAt: "2026-12-10T11:25:00.000Z",
          snoozedUntil: "2026-12-10T16:00:00.000Z",
        },
        { now: NOW },
      ),
    ).toBe("idle");
    expect(
      resolveThreadAttentionCategory(
        {
          ...unseenLimit,
          limitRecovery: {
            runId: "run-limit" as never,
            resetAt: "2026-12-10T16:00:00.000Z",
            autoResume: true,
            snooze: false,
          },
        },
        { now: NOW },
      ),
    ).toBe("idle");
  });
});
