import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  partitionSidebarProjectFolders,
  partitionSidebarProjectThreads,
  searchSidebarProjects,
  SIDEBAR_PROJECT_FOLDER_PREVIEW_LIMIT,
  SIDEBAR_PROJECT_THREAD_MAX_LIMIT,
  SIDEBAR_PROJECT_THREAD_PREVIEW_LIMIT,
} from "./Sidebar.logic";

describe("searchSidebarProjects", () => {
  const projects = [
    {
      displayName: "mcskingen-mobile",
      name: "mcskingen-mobile",
      workspaceRoot: "/workspace/mcskingen-mobile",
    },
    {
      displayName: "identifythisplant",
      name: "identifythisplant",
      workspaceRoot: "/workspace/identifythisplant",
    },
    {
      displayName: "tundra.youidian.com",
      name: "tundra.youidian.com",
      workspaceRoot: "/workspace/tundra.youidian.com",
    },
    {
      displayName: "archived-mc-repo",
      name: "archived-mc-repo",
      workspaceRoot: "/workspace/archived-mc-repo",
      archived: true,
    },
    {
      displayName: "scratch-mc",
      name: "scratch-mc",
      workspaceRoot: "/tmp/scratch-mc",
      isScratch: true,
    },
  ];

  it("matches projects by prefix and excludes archived or scratch projects", () => {
    expect(searchSidebarProjects(projects, "mc").map((project) => project.displayName)).toEqual([
      "mcskingen-mobile",
    ]);
  });

  it("falls back to substring matches for mid-word queries", () => {
    expect(searchSidebarProjects(projects, "plant").map((project) => project.displayName)).toEqual([
      "identifythisplant",
    ]);
    expect(searchSidebarProjects(projects, "skin").map((project) => project.displayName)).toEqual([
      "mcskingen-mobile",
    ]);
  });

  it("returns empty for blank queries", () => {
    expect(searchSidebarProjects(projects, "   ")).toEqual([]);
  });
});

describe("partitionSidebarProjectFolders", () => {
  const envId = EnvironmentId.make("local");
  const makeFolders = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      group: { projectKey: `project-${index + 1}`, pinned: false },
      threads: [{ environmentId: envId, id: ThreadId.make(`thread-${index + 1}`) }],
    }));

  it("hides projects beyond the default preview limit while keeping pinned and active-route projects visible", () => {
    const folders = makeFolders(12);
    folders[10]!.group.pinned = true;

    const collapsed = partitionSidebarProjectFolders({
      folders,
      showAll: false,
      routeThreadKey: `${envId}:thread-12`,
    });

    expect(collapsed.visibleFolders.map((f) => f.group.projectKey)).toEqual([
      ...Array.from(
        { length: SIDEBAR_PROJECT_FOLDER_PREVIEW_LIMIT },
        (_, idx) => `project-${idx + 1}`,
      ),
      "project-11",
      "project-12",
    ]);
    expect(collapsed.hiddenCount).toBe(2);

    const expanded = partitionSidebarProjectFolders({
      folders,
      showAll: true,
      routeThreadKey: null,
    });
    expect(expanded.visibleFolders).toHaveLength(12);
    expect(expanded.hiddenCount).toBe(0);
  });
});

describe("partitionSidebarProjectThreads", () => {
  const envId = EnvironmentId.make("local");
  const makeThreads = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      environmentId: envId,
      id: ThreadId.make(`thread-${index + 1}`),
    }));

  it("hides threads beyond the preview limit while keeping alwaysVisible, active route, and selected threads visible", () => {
    const threads = makeThreads(10);

    const collapsed = partitionSidebarProjectThreads({
      threads,
      showAll: false,
      routeThreadKey: `${envId}:thread-9`,
      selectedThreadKeys: new Set([`${envId}:thread-10`]),
      alwaysVisible: (thread) => thread.id === "thread-7",
    });

    expect(collapsed.visibleThreads.map((t) => t.id)).toEqual([
      ...Array.from(
        { length: SIDEBAR_PROJECT_THREAD_PREVIEW_LIMIT },
        (_, idx) => `thread-${idx + 1}`,
      ),
      "thread-7",
      "thread-9",
      "thread-10",
    ]);
    expect(collapsed.hiddenCount).toBe(1);

    const expanded = partitionSidebarProjectThreads({
      threads,
      showAll: true,
      routeThreadKey: null,
    });
    expect(expanded.visibleThreads).toHaveLength(10);
    expect(expanded.hiddenCount).toBe(0);
  });

  it("returns all threads with zero hiddenCount when within the preview limit", () => {
    const threads = makeThreads(SIDEBAR_PROJECT_THREAD_PREVIEW_LIMIT);
    const result = partitionSidebarProjectThreads({
      threads,
      showAll: false,
      routeThreadKey: null,
    });
    expect(result.visibleThreads).toHaveLength(SIDEBAR_PROJECT_THREAD_PREVIEW_LIMIT);
    expect(result.hiddenCount).toBe(0);
  });

  it("caps expanded project threads at maxLimit while keeping priority/active threads visible", () => {
    const threads = makeThreads(30);
    const capped = partitionSidebarProjectThreads({
      threads,
      showAll: true,
      maxLimit: SIDEBAR_PROJECT_THREAD_MAX_LIMIT,
      routeThreadKey: `${envId}:thread-28`,
      alwaysVisible: (thread) => thread.id === "thread-25",
    });

    expect(capped.visibleThreads).toHaveLength(SIDEBAR_PROJECT_THREAD_MAX_LIMIT + 2);
    expect(capped.visibleThreads.map((t) => t.id)).toContain("thread-25");
    expect(capped.visibleThreads.map((t) => t.id)).toContain("thread-28");
    expect(capped.hiddenCount).toBe(30 - (SIDEBAR_PROJECT_THREAD_MAX_LIMIT + 2));
  });
});
