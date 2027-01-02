import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import {
  classifySidebarThreadFilterState,
  computeSidebarProjectStatusCounts,
  filterSidebarThreads,
  resolveAttentionBadgeTone,
  sortSidebarProjectFolders,
  sortSidebarProjectThreads,
} from "./sidebarThreadFilter.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("project-1");

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    codexThreadId: null,
    projectId: PROJECT_ID,
    title: `Thread ${id}`,
    modelSelection: { provider: "codex", model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    session: null,
    error: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
    lastVisitedAt: "2026-12-01T10:05:00.000Z",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    pinnedAt: null,
    pinOrderKey: null,
    settledOverride: null,
    snoozedUntil: null,
    wokeAt: null,
    autoSettleDisabledAt: null,
    titleRegeneration: null,
    lineage: { kind: "root" },
    latestUserMessageAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

const keyOf = (id: string) => scopedThreadKey(scopeThreadRef(ENV_ID, ThreadId.make(id)));

describe("sidebarThreadFilter.logic", () => {
  it("classifies running, attention, unread, and idle threads", () => {
    const running = makeThread("running", {
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
    });
    const approval = makeThread("approval", { hasPendingApprovals: true });
    const unread = makeThread("unread", {
      lastVisitedAt: "2026-12-01T10:00:00.000Z",
      latestRun: {
        runId: "run-1",
        status: "completed",
        completedAt: "2026-12-01T10:02:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const idle = makeThread("idle");

    expect(classifySidebarThreadFilterState(running, undefined)).toMatchObject({
      isRunning: true,
      needsAttention: false,
    });
    expect(classifySidebarThreadFilterState(approval, undefined)).toMatchObject({
      isRunning: false,
      needsAttention: true,
    });
    expect(classifySidebarThreadFilterState(unread, undefined)).toMatchObject({
      isRunning: false,
      needsAttention: true,
      isUnread: true,
    });
    expect(classifySidebarThreadFilterState(idle, undefined)).toMatchObject({
      isRunning: false,
      needsAttention: false,
      isUnread: false,
    });
  });

  it("clears failed and rate-limited attention once the user visits the thread", () => {
    const failed = makeThread("failed", {
      lastVisitedAt: null,
      runtime: {
        status: "failed",
        lastErrorClass: null,
      } as unknown as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-fail",
        status: "failed",
        completedAt: "2026-12-01T10:02:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });

    // Unvisited or visited before the failure still needs attention.
    expect(classifySidebarThreadFilterState(failed, undefined).needsAttention).toBe(true);
    expect(
      classifySidebarThreadFilterState(
        { ...failed, lastVisitedAt: "2026-12-01T10:01:00.000Z" },
        undefined,
      ).needsAttention,
    ).toBe(true);

    // Visited at or after the failure clears the attention badge.
    expect(
      classifySidebarThreadFilterState(
        { ...failed, lastVisitedAt: "2026-12-01T10:02:00.000Z" },
        undefined,
      ).needsAttention,
    ).toBe(false);
    expect(
      classifySidebarThreadFilterState(
        { ...failed, lastVisitedAt: "2026-12-01T10:05:00.000Z" },
        undefined,
      ).needsAttention,
    ).toBe(false);

    // Error without latestRun.completedAt also clears once visited.
    const failedNoRun = makeThread("failed-no-run", {
      lastVisitedAt: null,
      runtime: {
        status: "failed",
        lastErrorClass: null,
      } as unknown as EnvironmentThreadShell["runtime"],
    });
    expect(classifySidebarThreadFilterState(failedNoRun, undefined).needsAttention).toBe(true);
    expect(
      classifySidebarThreadFilterState(
        { ...failedNoRun, lastVisitedAt: "2026-12-01T10:05:00.000Z" },
        undefined,
      ).needsAttention,
    ).toBe(false);
  });

  it("focus mode keeps running, needs-attention, pinned, recent N, and hides older idle threads", () => {
    const threads = [
      makeThread("idle-1"),
      makeThread("idle-2"),
      makeThread("idle-3"),
      makeThread("idle-4"),
      makeThread("running-late", {
        runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("approval-late", { hasPendingApprovals: true }),
      makeThread("pinned-late", { pinnedAt: "2026-12-01T09:00:00.000Z" }),
    ];

    const result = filterSidebarThreads({
      threads,
      mode: "focus",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
      recentLimit: 2,
    });

    expect(result.threads.map((t) => t.id)).toEqual([
      "pinned-late",
      "approval-late",
      "running-late",
      "idle-1",
      "idle-2",
    ]);
    expect(result.hiddenCount).toBe(2);
    expect(result.counts).toEqual({
      total: 7,
      running: 1,
      attention: 1,
      awaitingAction: 1,
      unread: 0,
    });
  });

  it("focus mode budgets recent idle threads per project independently", () => {
    const projectA = ProjectId.make("project-a");
    const projectB = ProjectId.make("project-b");
    const projectBLinked = ProjectId.make("project-b-linked");
    const threads = [
      makeThread("a-1", { projectId: projectA }),
      makeThread("a-2", { projectId: projectA }),
      makeThread("a-3", { projectId: projectA }),
      makeThread("b-1", { projectId: projectB }),
      makeThread("b-2", { projectId: projectB }),
      makeThread("b-3", { projectId: projectBLinked }),
    ];

    const perPhysicalProject = filterSidebarThreads({
      threads,
      mode: "focus",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
      recentLimit: 2,
    });

    expect(perPhysicalProject.threads.map((t) => t.id)).toEqual([
      "a-1",
      "a-2",
      "b-1",
      "b-2",
      "b-3",
    ]);
    expect(perPhysicalProject.hiddenCount).toBe(1);

    const perLogicalProject = filterSidebarThreads({
      threads,
      mode: "focus",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
      recentLimit: 2,
      resolveProjectKey: (thread) =>
        thread.projectId === projectBLinked
          ? `${thread.environmentId}:${projectB}`
          : `${thread.environmentId}:${thread.projectId}`,
    });

    expect(perLogicalProject.threads.map((t) => t.id)).toEqual(["a-1", "a-2", "b-1", "b-2"]);
    expect(perLogicalProject.hiddenCount).toBe(2);
  });

  it("keeps threads viewed or handled during the current filter session visible instead of vanishing", () => {
    const handledThread = makeThread("handled-1");
    const otherIdle = makeThread("idle-2");
    const stillPending = makeThread("pending-3", { hasPendingUserInput: true });

    const result = filterSidebarThreads({
      threads: [handledThread, otherIdle, stillPending],
      mode: "attention",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set([keyOf("handled-1")]),
      selectedThreadKeys: new Set(),
    });

    expect(result.threads.map((t) => t.id)).toEqual(["pending-3", "handled-1"]);
    expect(result.hiddenCount).toBe(1);
    expect(result.counts).toEqual({
      total: 3,
      running: 0,
      attention: 1,
      awaitingAction: 1,
      unread: 0,
    });
  });

  it("keeps multi-selected threads and active route thread visible in every filter mode", () => {
    const threads = [makeThread("a"), makeThread("b"), makeThread("c")];

    const result = filterSidebarThreads({
      threads,
      mode: "running",
      localLastVisitedAtById: {},
      routeRowThreadKey: keyOf("a"),
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set([keyOf("c")]),
    });

    expect(result.threads.map((t) => t.id)).toEqual(["a", "c"]);
    expect(result.hiddenCount).toBe(1);
  });

  it("all mode returns every thread with hiddenCount 0", () => {
    const threads = [makeThread("a"), makeThread("b")];
    const result = filterSidebarThreads({
      threads,
      mode: "all",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(result.threads.map((t) => t.id)).toEqual(["a", "b"]);
    expect(result.hiddenCount).toBe(0);
  });

  it("sorts threads by status, created time, and title", () => {
    const idleNewest = makeThread("idle-new", {
      title: "Zeta task",
      createdAt: "2026-12-03T10:00:00.000Z",
    });
    const attention = makeThread("attention", {
      title: "Alpha task",
      createdAt: "2026-12-02T10:00:00.000Z",
      hasPendingApprovals: true,
    });
    const running = makeThread("running", {
      title: "Beta task",
      createdAt: "2026-12-01T10:00:00.000Z",
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
    });
    const threads = [idleNewest, attention, running];

    const byStatus = filterSidebarThreads({
      threads,
      mode: "all",
      sortMode: "status",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(byStatus.threads.map((t) => t.id)).toEqual(["attention", "running", "idle-new"]);

    const byCreated = filterSidebarThreads({
      threads: [running, attention, idleNewest],
      mode: "all",
      sortMode: "created",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(byCreated.threads.map((t) => t.id)).toEqual(["idle-new", "attention", "running"]);

    const byTitle = filterSidebarThreads({
      threads,
      mode: "all",
      sortMode: "title",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(byTitle.threads.map((t) => t.id)).toEqual(["attention", "running", "idle-new"]);
  });

  it("sorts project folders by name, status, and newest thread created time", () => {
    const folders = [
      {
        group: {
          displayName: "fresh-empty-project",
          archived: false,
          createdAt: "2026-12-01T13:00:00.000Z",
        },
        threads: [],
      },
      {
        group: {
          displayName: "yinziai-v3-web",
          archived: false,
          createdAt: "2026-12-01T09:00:00.000Z",
        },
        threads: [makeThread("t-idle", { createdAt: "2026-12-01T10:00:00.000Z" })],
      },
      {
        group: {
          displayName: "getproxy-dev",
          archived: false,
          createdAt: "2026-12-01T08:00:00.000Z",
        },
        threads: [
          makeThread("t-attention", {
            hasPendingApprovals: true,
            createdAt: "2026-12-01T12:00:00.000Z",
          }),
        ],
      },
      {
        group: {
          displayName: "plausible-analytics",
          archived: false,
          createdAt: "2026-12-01T07:00:00.000Z",
        },
        threads: [
          makeThread("t-running", {
            runtime: {
              status: "running",
              lastErrorClass: null,
            } as EnvironmentThreadShell["runtime"],
            createdAt: "2026-12-01T11:00:00.000Z",
          }),
        ],
      },
      {
        group: {
          displayName: "alpha-archived",
          archived: true,
          createdAt: "2026-12-01T14:00:00.000Z",
        },
        threads: [],
      },
    ];

    expect(sortSidebarProjectFolders(folders, "title", {}).map((f) => f.group.displayName)).toEqual(
      [
        "fresh-empty-project",
        "getproxy-dev",
        "plausible-analytics",
        "yinziai-v3-web",
        "alpha-archived",
      ],
    );

    expect(
      sortSidebarProjectFolders(folders, "status", {}).map((f) => f.group.displayName),
    ).toEqual([
      "getproxy-dev",
      "plausible-analytics",
      "fresh-empty-project",
      "yinziai-v3-web",
      "alpha-archived",
    ]);

    expect(
      sortSidebarProjectFolders(folders, "created", {}).map((f) => f.group.displayName),
    ).toEqual([
      "fresh-empty-project",
      "getproxy-dev",
      "plausible-analytics",
      "yinziai-v3-web",
      "alpha-archived",
    ]);

    expect(
      sortSidebarProjectFolders(folders, "recent", {}).map((f) => f.group.displayName),
    ).toEqual([
      "getproxy-dev",
      "plausible-analytics",
      "fresh-empty-project",
      "yinziai-v3-web",
      "alpha-archived",
    ]);

    // Active projects (running, unread, awaiting action) stay stably ordered by project name
    // regardless of input/activity order or status transitions among those states.
    const activeOrderFolders = [
      {
        group: { projectKey: "env:z", displayName: "zeta-attention", archived: false },
        threads: [makeThread("t-z", { hasPendingApprovals: true })],
      },
      {
        group: { projectKey: "env:m", displayName: "mid-unread", archived: false },
        threads: [
          makeThread("t-m", {
            lastVisitedAt: "2026-12-01T09:00:00.000Z",
            latestRun: {
              runId: "r-m",
              status: "completed",
              completedAt: "2026-12-01T10:00:00.000Z",
            } as unknown as EnvironmentThreadShell["latestRun"],
          }),
        ],
      },
      {
        group: { projectKey: "env:a", displayName: "alpha-running", archived: false },
        threads: [
          makeThread("t-a", {
            runtime: {
              status: "running",
              lastErrorClass: null,
            } as EnvironmentThreadShell["runtime"],
          }),
        ],
      },
      {
        group: { projectKey: "env:idle", displayName: "aaa-idle", archived: false },
        threads: [makeThread("t-idle-only")],
      },
    ];
    expect(
      sortSidebarProjectFolders(activeOrderFolders, "recent", {}).map((f) => f.group.displayName),
    ).toEqual(["alpha-running", "mid-unread", "zeta-attention", "aaa-idle"]);
    expect(
      sortSidebarProjectFolders(activeOrderFolders, "status", {}).map((f) => f.group.displayName),
    ).toEqual(["alpha-running", "mid-unread", "zeta-attention", "aaa-idle"]);
  });

  it("sorts threads within a project with active/unread/attention first, stably ordered by createdAt descending", () => {
    const readOld = makeThread("read-old", {
      createdAt: "2026-12-01T08:00:00.000Z",
    });
    const readNew = makeThread("read-new", {
      createdAt: "2026-12-01T14:00:00.000Z",
    });
    const unreadOld = makeThread("unread-old", {
      createdAt: "2026-12-01T09:00:00.000Z",
      lastVisitedAt: "2026-12-01T09:05:00.000Z",
      latestRun: {
        runId: "run-u1",
        status: "completed",
        completedAt: "2026-12-01T09:10:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const unreadNew = makeThread("unread-new", {
      createdAt: "2026-12-01T13:00:00.000Z",
      lastVisitedAt: "2026-12-01T13:05:00.000Z",
      latestRun: {
        runId: "run-u2",
        status: "completed",
        completedAt: "2026-12-01T13:10:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const runningOld = makeThread("running-old", {
      createdAt: "2026-12-01T10:00:00.000Z",
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
    });
    const runningNew = makeThread("running-new", {
      createdAt: "2026-12-01T12:00:00.000Z",
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
    });
    const approvalOld = makeThread("approval-old", {
      createdAt: "2026-12-01T07:00:00.000Z",
      hasPendingApprovals: true,
    });
    const inputNew = makeThread("input-new", {
      createdAt: "2026-12-01T11:00:00.000Z",
      hasPendingUserInput: true,
    });

    const sorted = sortSidebarProjectThreads(
      [readOld, unreadOld, runningOld, approvalOld, readNew, unreadNew, runningNew, inputNew],
      {},
    );

    expect(sorted.map((t) => t.id)).toEqual([
      "unread-new",
      "running-new",
      "input-new",
      "running-old",
      "unread-old",
      "approval-old",
      "read-new",
      "read-old",
    ]);
  });

  it("uses success tone for the attention badge when only completed unread threads need attention", () => {
    const unread = makeThread("unread-done", {
      lastVisitedAt: "2026-12-01T10:00:00.000Z",
      latestRun: {
        runId: "run-1",
        status: "completed",
        completedAt: "2026-12-01T10:05:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const approval = makeThread("pending-approval", { hasPendingApprovals: true });

    const unreadOnly = filterSidebarThreads({
      threads: [unread],
      mode: "attention",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(unreadOnly.counts).toEqual({
      total: 1,
      running: 0,
      attention: 1,
      awaitingAction: 0,
      unread: 1,
    });
    expect(resolveAttentionBadgeTone(unreadOnly.counts)).toBe("success");

    const mixed = filterSidebarThreads({
      threads: [unread, approval],
      mode: "attention",
      localLastVisitedAtById: {},
      routeRowThreadKey: null,
      retainedThreadKeys: new Set(),
      selectedThreadKeys: new Set(),
    });
    expect(mixed.counts).toEqual({
      total: 2,
      running: 0,
      attention: 2,
      awaitingAction: 1,
      unread: 1,
    });
    expect(resolveAttentionBadgeTone(mixed.counts)).toBe("warning");
    expect(resolveAttentionBadgeTone({ awaitingAction: 0, unread: 0 })).toBe("warning");
  });

  it("counts project folder status badges under mutually exclusive attention > running > unread priority", () => {
    const runningAndUnread = makeThread("running-unread", {
      lastVisitedAt: "2026-12-01T10:00:00.000Z",
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
      latestRun: {
        runId: "run-1",
        status: "completed",
        completedAt: "2026-12-01T10:05:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const approvalAndRunning = makeThread("approval-running", {
      hasPendingApprovals: true,
      runtime: { status: "running", lastErrorClass: null } as EnvironmentThreadShell["runtime"],
    });
    const unread = makeThread("unread-only", {
      lastVisitedAt: "2026-12-01T10:00:00.000Z",
      latestRun: {
        runId: "run-2",
        status: "completed",
        completedAt: "2026-12-01T10:05:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const visitedLocally = makeThread("visited-locally", {
      lastVisitedAt: undefined as unknown as null,
      latestRun: {
        runId: "run-3",
        status: "completed",
        completedAt: "2026-12-01T10:05:00.000Z",
      } as unknown as EnvironmentThreadShell["latestRun"],
    });
    const idle = makeThread("idle");

    expect(
      computeSidebarProjectStatusCounts(
        [runningAndUnread, approvalAndRunning, unread, visitedLocally, idle],
        { [keyOf("visited-locally")]: "2026-12-01T10:06:00.000Z" },
      ),
    ).toEqual({
      attentionCount: 1,
      runningCount: 1,
      unreadCount: 1,
    });
  });
});
