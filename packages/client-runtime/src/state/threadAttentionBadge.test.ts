import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadAttentionCategory,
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
});
