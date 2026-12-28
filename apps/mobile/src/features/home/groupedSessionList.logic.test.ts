import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildGroupedSessionList,
  groupedSessionListItemsAreEqual,
  materializeGroupedSessionList,
  prepareGroupedSessionModel,
  type GroupedSessionGroupHeaderItem,
} from "./groupedSessionList.logic";
import type { HomeProjectScope } from "./homeThreadList";
import { BOT_SESSIONS_FILTER_KEY } from "./projectFilterSheet.logic";

const ENV_ID = "env-1" as EnvironmentId;
const NOW = "2026-12-10T12:00:00.000Z";

function makeProject(
  id: string,
  title: string,
  workspaceRoot = `/Users/dev/workspace/${id}`,
): EnvironmentProject {
  return {
    environmentId: ENV_ID,
    id: id as ProjectId,
    title,
    workspaceRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
  } as unknown as EnvironmentProject;
}

function makeScope(project: EnvironmentProject): HomeProjectScope {
  return {
    key: `${project.environmentId}:${project.id}`,
    title: project.title,
    representative: project,
    projects: [project],
    projectRefs: [{ environmentId: project.environmentId, projectId: project.id }],
    pinned: false,
    archived: false,
  };
}

function makeThread(
  id: string,
  projectId: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: id as ThreadId,
    projectId: projectId as ProjectId,
    title: `Thread ${id}`,
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-10T09:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    settledOverride: null,
    unsettledAt: null,
    snoozedAt: null,
    snoozedUntil: null,
    wokeAt: null,
    pinnedAt: null,
    lastVisitedAt: NOW,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    blockedOnThreadWait: false,
    runtime: null,
    latestRun: null,
    lineage: {
      rootThreadId: id as ThreadId,
      parentThreadId: null,
      relationshipToParent: null,
      sideChat: false,
    },
    source: { latestVisibleMessage: null },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("groupedSessionList.logic", () => {
  it("groups Bot conversations as a dynamic Bot group and sorts groups by attention > unread > running > idle", () => {
    const pRunning = makeProject("p-run", "Alpha Running");
    const pUnread = makeProject("p-unread", "Beta Unread");
    const pIdle = makeProject("p-idle", "Gamma Idle");
    const pEmpty = makeProject("p-empty", "Delta Empty");
    const scopes = [pRunning, pUnread, pIdle, pEmpty].map(makeScope);
    const projectByKey = new Map(
      [pRunning, pUnread, pIdle, pEmpty].map((p) => [`${p.environmentId}:${p.id}`, p]),
    );

    const threads = [
      makeThread("t-run", "p-run", {
        updatedAt: "2026-12-10T11:55:00.000Z",
        runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("t-unread", "p-unread", {
        updatedAt: "2026-12-10T11:30:00.000Z",
        lastVisitedAt: "2026-12-10T11:00:00.000Z",
        latestRun: {
          runId: "r-2",
          status: "completed",
          completedAt: "2026-12-10T11:30:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("t-idle", "p-idle", {
        updatedAt: "2026-12-10T11:59:00.000Z",
      }),
      makeThread("botvis:conv:c-approval", "botvis-chat-project", {
        updatedAt: "2026-12-10T11:10:00.000Z",
        hasPendingApprovals: true,
      }),
    ];

    const result = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map(),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: false,
      selectedThreadKey: null,
    });

    const headers = result.items.filter(
      (item): item is GroupedSessionGroupHeaderItem => item.type === "group-header",
    );
    expect(headers.map((h) => h.group.key)).toEqual([
      BOT_SESSIONS_FILTER_KEY,
      "env-1:p-unread",
      "env-1:p-run",
      "env-1:p-idle",
    ]);

    // Priority groups auto-expand; pure idle group collapses by default.
    expect(headers.map((h) => h.group.expanded)).toEqual([true, true, true, false]);

    // Empty project is collapsed into the empty-projects-toggle row.
    expect(result.emptyProjectCount).toBe(1);
    expect(result.items.at(-1)).toEqual({
      type: "empty-projects-toggle",
      key: "empty-projects-toggle",
      count: 1,
      expanded: false,
    });
  });

  it("places Bot group dynamically below higher-priority project groups instead of pinning it", () => {
    const pApproval = makeProject("p-approval", "Urgent Project");
    const scopes = [makeScope(pApproval)];
    const projectByKey = new Map([[`${ENV_ID}:${pApproval.id}`, pApproval]]);

    const threads = [
      makeThread("t-approval", "p-approval", {
        hasPendingApprovals: true,
        updatedAt: "2026-12-10T10:00:00.000Z",
      }),
      makeThread("botvis:conv:c-running", "botvis-chat-project", {
        updatedAt: "2026-12-10T11:50:00.000Z",
        runtime: { status: "running", activeRunId: "r-bot" } as EnvironmentThreadShell["runtime"],
      }),
    ];

    const result = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map(),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: false,
      selectedThreadKey: null,
    });

    const headers = result.items.filter(
      (item): item is GroupedSessionGroupHeaderItem => item.type === "group-header",
    );
    expect(headers.map((h) => h.group.key)).toEqual(["env-1:p-approval", BOT_SESSIONS_FILTER_KEY]);
  });

  it("sorts sessions inside a group by attention > unread > running > idle and truncates extra idle rows", () => {
    const pMain = makeProject("p-main", "Main");
    const scopes = [makeScope(pMain)];
    const projectByKey = new Map([[`${ENV_ID}:${pMain.id}`, pMain]]);

    const threads = [
      makeThread("idle-1", "p-main", { updatedAt: "2026-12-10T11:58:00.000Z" }),
      makeThread("idle-2", "p-main", { updatedAt: "2026-12-10T11:57:00.000Z" }),
      makeThread("idle-3", "p-main", { updatedAt: "2026-12-10T11:56:00.000Z" }),
      makeThread("running-1", "p-main", {
        updatedAt: "2026-12-10T11:20:00.000Z",
        runtime: { status: "running", activeRunId: "r-1" } as EnvironmentThreadShell["runtime"],
      }),
      makeThread("unread-1", "p-main", {
        updatedAt: "2026-12-10T11:10:00.000Z",
        lastVisitedAt: "2026-12-10T11:00:00.000Z",
        latestRun: {
          runId: "r-2",
          status: "completed",
          completedAt: "2026-12-10T11:10:00.000Z",
        } as EnvironmentThreadShell["latestRun"],
      }),
      makeThread("approval-1", "p-main", {
        updatedAt: "2026-12-10T11:05:00.000Z",
        hasPendingApprovals: true,
      }),
    ];

    const result = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map(),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: false,
      selectedThreadKey: null,
      previewIdleLimit: 2,
    });

    const threadItems = result.items.filter((item) => item.type === "v2-thread");
    const threadIds = threadItems.map((item) => item.item.thread.id);
    expect(threadIds).toEqual(["approval-1", "unread-1", "running-1", "idle-1", "idle-2"]);
    expect(threadItems.map((item) => item.groupedSurfacePosition)).toEqual([
      "middle",
      "middle",
      "middle",
      "middle",
      "middle",
    ]);
    expect(result.items.at(-1)).toEqual({
      type: "group-show-more",
      key: "group-show-more:env-1:p-main",
      groupKey: "env-1:p-main",
      hiddenCount: 1,
    });

    // Expanding "show more" reveals the remaining idle session.
    const expandedResult = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map(),
      expandedMoreGroupKeys: new Set(["env-1:p-main"]),
      showEmptyProjects: false,
      selectedThreadKey: null,
      previewIdleLimit: 2,
    });
    const expandedThreads = expandedResult.items.filter((item) => item.type === "v2-thread");
    expect(expandedThreads.map((item) => item.item.thread.id)).toEqual([
      "approval-1",
      "unread-1",
      "running-1",
      "idle-1",
      "idle-2",
      "idle-3",
    ]);
    expect(expandedThreads.map((item) => item.groupedSurfacePosition)).toEqual([
      "middle",
      "middle",
      "middle",
      "middle",
      "middle",
      "bottom",
    ]);
  });

  it("supports manual expand/collapse, searching project/Bot titles, and stable item equality", () => {
    const pIdle = makeProject("p-idle", "Design System");
    const pEmpty = makeProject("p-empty", "Marketing Site");
    const scopes = [pIdle, pEmpty].map(makeScope);
    const projectByKey = new Map([pIdle, pEmpty].map((p) => [`${ENV_ID}:${p.id}`, p]));
    const threads = [makeThread("t-1", "p-idle")];

    const expandedIdle = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map([["env-1:p-idle", true]]),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: true,
      selectedThreadKey: null,
    });

    expect(expandedIdle.items.map((item) => item.type)).toEqual([
      "group-header",
      "v2-thread",
      "empty-projects-toggle",
      "group-header",
    ]);

    const searchEmptyProject = buildGroupedSessionList({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "Marketing",
      statusFilterActive: false,
      now: NOW,
      expandedGroupKeys: new Map(),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: false,
      selectedThreadKey: null,
    });
    expect(
      searchEmptyProject.items
        .filter((item): item is GroupedSessionGroupHeaderItem => item.type === "group-header")
        .map((item) => item.group.key),
    ).toEqual(["env-1:p-empty"]);

    const first = expandedIdle.items[0]!;
    expect(groupedSessionListItemsAreEqual(first, first)).toBe(true);

    // Two-phase prepare + materialize yields identical rows across expand/collapse toggles.
    const prepared = prepareGroupedSessionModel({
      threads,
      pendingTasks: [],
      projectScopes: scopes,
      projectByKey,
      environmentId: null,
      searchQuery: "",
      statusFilterActive: false,
      now: NOW,
    });
    const collapsed = materializeGroupedSessionList(prepared, {
      expandedGroupKeys: new Map([["env-1:p-idle", false]]),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: false,
      selectedThreadKey: null,
    });
    expect(collapsed.items.map((item) => item.type)).toEqual([
      "group-header",
      "empty-projects-toggle",
    ]);
    const reExpanded = materializeGroupedSessionList(prepared, {
      expandedGroupKeys: new Map([["env-1:p-idle", true]]),
      expandedMoreGroupKeys: new Set(),
      showEmptyProjects: true,
      selectedThreadKey: null,
    });
    expect(reExpanded.items.map((item) => item.key)).toEqual(
      expandedIdle.items.map((item) => item.key),
    );
  });
});
