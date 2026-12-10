import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { describe, expect, it } from "vite-plus/test";

import {
  MAX_INLINE_PROJECT_SESSIONS,
  buildProjectInlineSessionsSummary,
  classifyProjectSession,
  resolveProjectSessionDotClassName,
  resolveProjectSessionStatusTone,
  resolveSessionsViewMode,
  summarizeSessionStatusCounts,
} from "./projectSessions.logic";
import { shouldRecedeThreadRow } from "../threads/thread-row-emphasis";

const NOW = "2026-12-09T12:00:00.000Z";

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: id as EnvironmentThreadShell["id"],
    environmentId: "env-1" as EnvironmentThreadShell["environmentId"],
    projectId: "proj-1" as EnvironmentThreadShell["projectId"],
    title: `Session ${id}`,
    branch: null,
    createdAt: "2026-12-09T09:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    pinnedAt: null,
    activeOrderKey: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAt: null,
    lastVisitedAt: "2026-12-09T11:00:00.000Z",
    interactionMode: "default",
    providerInstanceId: "codex-default" as EnvironmentThreadShell["providerInstanceId"],
    providerInstanceHistory: [],
    modelSelection: null,
    runtime: null,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    blockedOnThreadWait: false,
    latestUserAuthoredMessageAt: null,
    linkedProjectIds: [],
    source: {
      latestVisibleMessage: null,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("projectSessions.logic", () => {
  it("classifies running, abnormal, unread, and idle sessions", () => {
    const running = makeThread("running", {
      runtime: {
        status: "running",
        activeRunId: "run-1",
        providerInstanceId: "codex-default",
        providerName: "codex",
        lastError: null,
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
    });
    const failed = makeThread("failed", {
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: "codex-default",
        providerName: "codex",
        lastError: "boom",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-fail",
        status: "failed",
        requestedAt: "2026-12-09T11:20:00.000Z",
        startedAt: "2026-12-09T11:20:01.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const approval = makeThread("approval", {
      hasPendingApprovals: true,
    });
    const unread = makeThread("unread", {
      latestRun: {
        runId: "run-done",
        status: "completed",
        requestedAt: "2026-12-09T11:10:00.000Z",
        startedAt: "2026-12-09T11:10:01.000Z",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const idle = makeThread("idle", {
      latestRun: {
        runId: "run-old",
        status: "completed",
        requestedAt: "2026-12-09T10:10:00.000Z",
        startedAt: "2026-12-09T10:10:01.000Z",
        completedAt: "2026-12-09T10:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });

    expect(classifyProjectSession(running, { now: NOW })).toBe("running");
    expect(classifyProjectSession(failed, { now: NOW })).toBe("abnormal");
    expect(classifyProjectSession(approval, { now: NOW })).toBe("abnormal");
    expect(classifyProjectSession(unread, { now: NOW })).toBe("unread");
    expect(classifyProjectSession(idle, { now: NOW })).toBe("idle");
  });

  it("caps inline priority sessions at 5 and orders running -> abnormal -> unread", () => {
    const threads = [
      makeThread("idle-1", { updatedAt: "2026-12-09T11:59:00.000Z" }),
      makeThread("unread-1", {
        updatedAt: "2026-12-09T11:50:00.000Z",
        latestRun: {
          runId: "r-u1",
          status: "completed",
          completedAt: "2026-12-09T11:50:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("unread-2", {
        updatedAt: "2026-12-09T11:55:00.000Z",
        latestRun: {
          runId: "r-u2",
          status: "completed",
          completedAt: "2026-12-09T11:55:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("abnormal-1", {
        updatedAt: "2026-12-09T11:40:00.000Z",
        hasPendingApprovals: true,
      }),
      makeThread("abnormal-2", {
        updatedAt: "2026-12-09T11:45:00.000Z",
        hasPendingUserInput: true,
      }),
      makeThread("running-1", {
        updatedAt: "2026-12-09T11:20:00.000Z",
        runtime: { status: "running", activeRunId: "r1" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("running-2", {
        updatedAt: "2026-12-09T11:30:00.000Z",
        runtime: { status: "running", activeRunId: "r2" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const summary = buildProjectInlineSessionsSummary(threads, { now: NOW });

    expect(MAX_INLINE_PROJECT_SESSIONS).toBe(5);
    expect(summary.activeCount).toBe(2);
    expect(summary.abnormalCount).toBe(2);
    expect(summary.unreadCount).toBe(2);
    expect(summary.priorityCount).toBe(6);
    expect(summary.hiddenPriorityCount).toBe(1);
    expect(summary.hasMoreSessions).toBe(true);
    expect(summary.inlineThreads.map((t) => t.id)).toEqual([
      "running-2",
      "running-1",
      "abnormal-2",
      "abnormal-1",
      "unread-2",
    ]);
    expect(summary.sortedThreads.at(-1)?.id).toBe("idle-1");
  });

  it("sets hasMoreSessions to false when all project threads are shown inline", () => {
    const running = makeThread("running-only", {
      runtime: { status: "running", activeRunId: "r1" } as EnvironmentThreadShell["runtime"],
    });
    const summary = buildProjectInlineSessionsSummary([running], { now: NOW });
    expect(summary.inlineThreads.map((t) => t.id)).toEqual(["running-only"]);
    expect(summary.hasMoreSessions).toBe(false);
    expect(summary.hiddenPriorityCount).toBe(0);
  });

  it("resolves distinct status tones and semantic dot classes", () => {
    const t = (_en: string, zh: string) => zh;
    const running = makeThread("running", {
      runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
    });
    const approval = makeThread("approval", { hasPendingApprovals: true });
    const input = makeThread("input", { hasPendingUserInput: true });
    const failed = makeThread("failed", {
      runtime: {
        status: "failed",
        activeRunId: null,
        lastError: "boom",
        updatedAt: NOW,
      } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "r-f",
        status: "failed",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });
    const unread = makeThread("unread", {
      latestRun: {
        runId: "r-u",
        status: "completed",
        completedAt: "2026-12-09T11:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
      lastVisitedAt: "2026-12-09T11:00:00.000Z",
    });

    expect(resolveProjectSessionStatusTone(running, t, { now: NOW })).toMatchObject({
      label: "运行中",
      textClassName: "text-adaptive-sky-700-300",
      dotClassName: "bg-adaptive-sky-600-400",
    });
    expect(resolveProjectSessionStatusTone(approval, t, { now: NOW })).toMatchObject({
      label: "待审批",
      textClassName: "text-adaptive-amber-700-300",
      dotClassName: "bg-adaptive-amber-700-400",
    });
    expect(resolveProjectSessionStatusTone(input, t, { now: NOW })).toMatchObject({
      label: "待输入",
      textClassName: "text-adaptive-indigo-600-300",
      dotClassName: "bg-adaptive-indigo-600-300",
    });
    expect(resolveProjectSessionStatusTone(failed, t, { now: NOW })).toMatchObject({
      label: "失败",
      textClassName: "text-adaptive-red-700-300",
      dotClassName: "bg-adaptive-red-700-300",
    });
    expect(resolveProjectSessionStatusTone(unread, t, { now: NOW })).toMatchObject({
      label: "未读",
      textClassName: "text-adaptive-emerald-700-300",
      dotClassName: "bg-adaptive-emerald-600-400",
    });

    expect(resolveProjectSessionDotClassName(running, { now: NOW })).toBe(
      "bg-adaptive-sky-600-400",
    );
    expect(resolveProjectSessionDotClassName(approval, { now: NOW })).toBe(
      "bg-adaptive-amber-700-400",
    );
    expect(resolveProjectSessionDotClassName(input, { now: NOW })).toBe(
      "bg-adaptive-indigo-600-300",
    );
    expect(resolveProjectSessionDotClassName(failed, { now: NOW })).toBe("bg-adaptive-red-700-300");
    expect(resolveProjectSessionDotClassName(unread, { now: NOW })).toBe(
      "bg-adaptive-emerald-600-400",
    );

    expect(
      summarizeSessionStatusCounts([running, approval, unread, makeThread("idle")], { now: NOW }),
    ).toEqual({
      activeCount: 1,
      abnormalCount: 1,
      unreadCount: 1,
    });
    expect(shouldRecedeThreadRow({ status: "working", selected: false })).toBe(false);
    expect(shouldRecedeThreadRow({ status: "waiting", selected: false })).toBe(false);
    expect(resolveSessionsViewMode(undefined)).toBe("sessions");
    expect(resolveSessionsViewMode("projects")).toBe("projects");
    expect(resolveSessionsViewMode("sessions")).toBe("sessions");
  });
});
