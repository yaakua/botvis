import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type DiscoveredDirectoryProject,
  type DiscoveredExternalProject,
  type ExternalProjectSource,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  computeBatchDeleteSummary,
  countExternalProjectsBySource,
  defaultSelectedDirectoryCandidatePaths,
  defaultSelectedExternalProjectPaths,
  defaultSplitDirectoryCandidatePaths,
  EXTERNAL_PROJECT_SOURCE_LABELS,
  filterAndSortProjectGroups,
  filterDirectoryCandidates,
  filterExternalProjects,
  findDuplicateDirectoryCandidatePackageNames,
  formatConfidencePercent,
  getDirectoryCandidateNameOptions,
  getSelectedDirectoryCandidates,
  getThreadActivityState,
  getVisibleSelectableDirectoryCandidatePaths,
  groupThreadsByProjectGroup,
  hasPrimaryExternalSource,
  hasSeparateGitRepoSubprojects,
  isDirectoryCandidatePreselected,
  isExternalProjectPreselected,
  isPrimaryExternalSource,
  parseProjectManagementAction,
  pruneSelectionKeys,
  resolveDirectoryCandidateTitle,
  setAllDirectoryCandidatesSplitMode,
  sortDirectoryCandidates,
  threadsForProjectMembers,
  toggleAllSelectionKeys,
  toggleDirectoryCandidateSelection,
  toggleDirectoryCandidateSplitMode,
  toggleSelectionKey,
} from "./projectManagement.logic";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");

function makeMember(
  overrides: Omit<Partial<SidebarProjectGroupMember>, "id" | "workspaceRoot"> & {
    readonly id: string;
    readonly workspaceRoot: string;
  },
): SidebarProjectGroupMember {
  const { id: rawId, workspaceRoot, ...rest } = overrides;
  const environmentId = rest.environmentId ?? ENV_LOCAL;
  const id = ProjectId.make(rawId);
  return {
    id,
    environmentId,
    title: rest.title ?? rawId,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: rest.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: rest.updatedAt ?? "2026-01-01T00:00:00.000Z",
    archivedAt: rest.archivedAt ?? null,
    pinnedAt: rest.pinnedAt ?? null,
    physicalProjectKey: `${environmentId}:${id}`,
    environmentLabel: rest.environmentLabel ?? "Local",
    ...rest,
  };
}

function makeGroup(input: {
  readonly projectKey: string;
  readonly displayName: string;
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly archived?: boolean;
}): SidebarProjectSnapshot {
  const lead = input.members[0]!;
  return {
    id: lead.id,
    environmentId: lead.environmentId,
    projectKey: input.projectKey,
    title: lead.title,
    displayName: input.displayName,
    workspaceRoot: lead.workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
    archivedAt: input.archived ? "2026-02-01T00:00:00.000Z" : null,
    pinnedAt: lead.pinnedAt,
    pinned: lead.pinnedAt !== null,
    archived: input.archived ?? false,
    memberProjects: input.members,
    memberProjectRefs: input.members.map((member) => ({
      environmentId: member.environmentId,
      projectId: member.id,
    })),
    groupedProjectCount: input.members.length,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: true,
    allRemoteMembersAreWsl: false,
    remoteEnvironmentLabels: [],
  };
}

function makeThread(input: {
  readonly id: string;
  readonly projectId: string;
  readonly environmentId?: EnvironmentId;
  readonly updatedAt?: string;
  readonly createdAt?: string;
  readonly deletedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly lastVisitedAt?: string | null;
  readonly running?: boolean;
  readonly pendingApproval?: boolean;
}): Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "projectId"
  | "deletedAt"
  | "updatedAt"
  | "createdAt"
  | "archivedAt"
  | "lastVisitedAt"
  | "runtime"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
> {
  return {
    id: ThreadId.make(input.id),
    environmentId: input.environmentId ?? ENV_LOCAL,
    projectId: ProjectId.make(input.projectId),
    deletedAt: input.deletedAt ?? null,
    updatedAt: input.updatedAt ?? "2026-03-01T00:00:00.000Z",
    createdAt: input.createdAt ?? "2026-03-01T00:00:00.000Z",
    archivedAt: input.archivedAt ?? null,
    lastVisitedAt: input.lastVisitedAt ?? null,
    runtime: input.running
      ? {
          status: "running",
          activeRunId: null,
          providerInstanceId: "codex" as never,
          providerName: "Codex",
          lastError: null,
          updatedAt: input.updatedAt ?? "2026-03-01T00:00:00.000Z",
        }
      : null,
    hasPendingApprovals: input.pendingApproval ?? false,
    hasPendingUserInput: false,
  };
}

describe("projectManagement.logic", () => {
  it("filters and sorts project groups by query, environment, status, and sort mode", () => {
    const alpha = makeGroup({
      projectKey: "alpha",
      displayName: "Alpha App",
      members: [
        makeMember({ id: "p-alpha", workspaceRoot: "/work/alpha", environmentId: ENV_LOCAL }),
        makeMember({
          id: "p-alpha-remote",
          workspaceRoot: "/srv/alpha",
          environmentId: ENV_REMOTE,
          environmentLabel: "Remote",
        }),
      ],
    });
    const beta = makeGroup({
      projectKey: "beta",
      displayName: "Beta CLI",
      archived: true,
      members: [
        makeMember({
          id: "p-beta",
          workspaceRoot: "/work/beta-cli",
          environmentId: ENV_LOCAL,
          archivedAt: "2026-02-01T00:00:00.000Z",
        }),
      ],
    });
    const gamma = makeGroup({
      projectKey: "gamma",
      displayName: "Gamma Remote",
      members: [
        makeMember({
          id: "p-gamma",
          workspaceRoot: "/srv/gamma",
          environmentId: ENV_REMOTE,
          environmentLabel: "Remote",
        }),
      ],
    });

    const threadsByGroupKey = groupThreadsByProjectGroup(
      [alpha, beta, gamma],
      [
        makeThread({
          id: "t-1",
          projectId: "p-gamma",
          environmentId: ENV_REMOTE,
          updatedAt: "2026-03-05T00:00:00.000Z",
        }),
        makeThread({
          id: "t-2",
          projectId: "p-gamma",
          environmentId: ENV_REMOTE,
          updatedAt: "2026-03-04T00:00:00.000Z",
        }),
        makeThread({
          id: "t-3",
          projectId: "p-alpha",
          environmentId: ENV_LOCAL,
          updatedAt: "2026-03-02T00:00:00.000Z",
        }),
      ],
    );

    const activeAll = filterAndSortProjectGroups({
      groups: [gamma, beta, alpha],
      environmentId: null,
      status: "active",
      query: "",
      sortMode: "name",
      threadsByGroupKey,
    });
    expect(activeAll.map((entry) => entry.group.projectKey)).toEqual(["alpha", "gamma"]);

    const archivedOnly = filterAndSortProjectGroups({
      groups: [alpha, beta, gamma],
      environmentId: null,
      status: "archived",
      query: "beta",
    });
    expect(archivedOnly.map((entry) => entry.group.projectKey)).toEqual(["beta"]);

    const localOnly = filterAndSortProjectGroups({
      groups: [alpha, beta, gamma],
      environmentId: ENV_LOCAL,
      status: "all",
      query: "",
    });
    expect(localOnly.map((entry) => entry.group.projectKey)).toEqual(["alpha", "beta"]);
    expect(localOnly[0]?.members.map((member) => member.id)).toEqual([ProjectId.make("p-alpha")]);

    const byThreads = filterAndSortProjectGroups({
      groups: [alpha, gamma],
      environmentId: null,
      status: "active",
      query: "",
      sortMode: "threads",
      threadsByGroupKey,
    });
    expect(byThreads.map((entry) => entry.group.projectKey)).toEqual(["gamma", "alpha"]);

    const byRecent = filterAndSortProjectGroups({
      groups: [alpha, gamma],
      environmentId: null,
      status: "active",
      query: "",
      sortMode: "recent",
      threadsByGroupKey,
    });
    expect(byRecent.map((entry) => entry.group.projectKey)).toEqual(["gamma", "alpha"]);
  });

  it("groups threads per project excluding deleted threads and classifies thread activity", () => {
    const members = [
      { environmentId: ENV_LOCAL, id: ProjectId.make("p1") },
      { environmentId: ENV_REMOTE, id: ProjectId.make("p1-r") },
    ];
    const threads = [
      makeThread({ id: "t-old", projectId: "p1", updatedAt: "2026-03-01T00:00:00.000Z" }),
      makeThread({
        id: "t-del",
        projectId: "p1",
        updatedAt: "2026-03-10T00:00:00.000Z",
        deletedAt: "2026-03-10T01:00:00.000Z",
      }),
      makeThread({
        id: "t-new",
        projectId: "p1-r",
        environmentId: ENV_REMOTE,
        updatedAt: "2026-03-09T00:00:00.000Z",
      }),
      makeThread({ id: "t-other", projectId: "p2", updatedAt: "2026-03-11T00:00:00.000Z" }),
    ];

    const matched = threadsForProjectMembers(members, threads);
    expect(matched.map((thread) => thread.id)).toEqual([
      ThreadId.make("t-new"),
      ThreadId.make("t-old"),
    ]);

    expect(
      getThreadActivityState(makeThread({ id: "a", projectId: "p1", pendingApproval: true })),
    ).toBe("attention");
    expect(getThreadActivityState(makeThread({ id: "b", projectId: "p1", running: true }))).toBe(
      "running",
    );
    expect(
      getThreadActivityState(
        makeThread({ id: "c", projectId: "p1", archivedAt: "2026-03-02T00:00:00.000Z" }),
      ),
    ).toBe("archived");
    expect(
      getThreadActivityState(
        makeThread({
          id: "d",
          projectId: "p1",
          updatedAt: "2026-03-05T00:00:00.000Z",
          lastVisitedAt: "2026-03-04T00:00:00.000Z",
        }),
      ),
    ).toBe("unread");
    expect(getThreadActivityState(makeThread({ id: "e", projectId: "p1" }))).toBe("idle");
  });

  it("handles batch selection toggling, pruning, and delete confirmation summary", () => {
    let selected = toggleSelectionKey(new Set(), "alpha");
    expect([...selected]).toEqual(["alpha"]);
    selected = toggleAllSelectionKeys(selected, ["alpha", "beta"]);
    expect([...selected].toSorted()).toEqual(["alpha", "beta"]);
    selected = toggleAllSelectionKeys(selected, ["alpha", "beta"]);
    expect([...selected]).toEqual([]);

    const pruned = pruneSelectionKeys(new Set(["alpha", "stale"]), new Set(["alpha", "gamma"]));
    expect([...pruned]).toEqual(["alpha"]);

    const summary = computeBatchDeleteSummary({
      selectedGroups: [
        {
          group: { projectKey: "alpha" },
          members: [
            { environmentId: ENV_LOCAL, id: ProjectId.make("p1") },
            { environmentId: ENV_REMOTE, id: ProjectId.make("p2") },
          ],
        },
        {
          group: { projectKey: "beta" },
          members: [{ environmentId: ENV_LOCAL, id: ProjectId.make("p3") }],
        },
      ],
      threadsByGroupKey: new Map([
        ["alpha", [{ id: "t1" }, { id: "t2" }]],
        ["beta", [{ id: "t3" }]],
      ]),
      readUnloadedCount: () => 4,
    });
    expect(summary).toEqual({
      projectCount: 2,
      checkoutCount: 3,
      threadCount: 7,
      unloadedThreadCount: 4,
    });
  });

  it("applies directory scan pre-selection, search filtering, and confidence formatting", () => {
    const candidates: DiscoveredDirectoryProject[] = [
      {
        path: "/code/repo",
        displayPath: "~/code/repo",
        suggestedTitle: "repo",
        kind: "git",
        markers: [".git", "package.json"],
        confidence: 0.9,
        alreadyAdded: false,
      },
      {
        path: "/code/existing",
        displayPath: "~/code/existing",
        suggestedTitle: "existing",
        kind: "git",
        markers: [".git"],
        confidence: 1,
        alreadyAdded: true,
      },
      {
        path: "/code/low-pkg",
        displayPath: "~/code/low-pkg",
        suggestedTitle: "low-pkg",
        kind: "package",
        markers: ["package.json"],
        confidence: 0.45,
        alreadyAdded: false,
      },
      {
        path: "/code/monorepo",
        displayPath: "~/code/monorepo",
        suggestedTitle: "monorepo",
        kind: "monorepo",
        markers: ["pnpm-workspace.yaml"],
        confidence: 0.5,
        alreadyAdded: false,
      },
    ];

    expect(isDirectoryCandidatePreselected(candidates[0]!)).toBe(true);
    expect(isDirectoryCandidatePreselected(candidates[1]!)).toBe(false);
    expect(isDirectoryCandidatePreselected(candidates[2]!)).toBe(false);
    expect(isDirectoryCandidatePreselected(candidates[3]!)).toBe(true);
    expect([...defaultSelectedDirectoryCandidatePaths(candidates)]).toEqual([
      "/code/repo",
      "/code/monorepo",
    ]);

    expect(
      filterDirectoryCandidates(candidates, "pnpm-workspace").map((item) => item.path),
    ).toEqual(["/code/monorepo"]);
    expect(formatConfidencePercent(0.846)).toBe(85);
    expect(formatConfidencePercent(1.4)).toBe(100);
  });

  it("resolves directory-first name options, duplicate package names, sorting, and title overrides", () => {
    const candidates: DiscoveredDirectoryProject[] = [
      {
        path: "/workspace/outlinedraw",
        displayPath: "~/workspace/outlinedraw",
        suggestedTitle: "outlinedraw",
        directoryName: "outlinedraw",
        packageName: "geraimagem-platform",
        kind: "monorepo",
        markers: ["git", "node"],
        confidence: 1,
        alreadyAdded: false,
      },
      {
        path: "/workspace/geraimagem",
        displayPath: "~/workspace/geraimagem",
        suggestedTitle: "geraimagem",
        directoryName: "geraimagem",
        packageName: "geraimagem-platform",
        kind: "monorepo",
        markers: ["git", "node"],
        confidence: 1,
        alreadyAdded: false,
      },
      {
        path: "/workspace/freevocalremover",
        displayPath: "~/workspace/freevocalremover",
        suggestedTitle: "freevocalremover",
        directoryName: "freevocalremover",
        packageName: "freevocalremover-platform",
        kind: "monorepo",
        markers: ["git", "node"],
        confidence: 1,
        alreadyAdded: false,
      },
      {
        path: "/workspace/harudown",
        displayPath: "~/workspace/harudown",
        suggestedTitle: "harudown",
        directoryName: "harudown",
        packageName: "harudown",
        kind: "git",
        markers: ["git", "node"],
        confidence: 1,
        alreadyAdded: false,
      },
    ];

    const sorted = sortDirectoryCandidates(candidates);
    expect(sorted.map((item) => item.directoryName)).toEqual([
      "freevocalremover",
      "geraimagem",
      "harudown",
      "outlinedraw",
    ]);

    const duplicates = findDuplicateDirectoryCandidatePackageNames(sorted);
    expect([...duplicates]).toEqual(["geraimagem-platform"]);

    expect(getDirectoryCandidateNameOptions(sorted[0]!, duplicates)).toEqual([
      { source: "directory", value: "freevocalremover", isDuplicate: false },
      { source: "package", value: "freevocalremover-platform", isDuplicate: false },
    ]);
    expect(getDirectoryCandidateNameOptions(sorted[1]!, duplicates)).toEqual([
      { source: "directory", value: "geraimagem", isDuplicate: false },
      { source: "package", value: "geraimagem-platform", isDuplicate: true },
    ]);
    expect(getDirectoryCandidateNameOptions(sorted[2]!, duplicates)).toEqual([
      { source: "directory", value: "harudown", isDuplicate: false },
    ]);

    const overrides = new Map<string, string>([
      ["/workspace/freevocalremover", "freevocalremover-platform"],
    ]);
    expect(resolveDirectoryCandidateTitle(sorted[0]!, overrides)).toBe("freevocalremover-platform");
    expect(resolveDirectoryCandidateTitle(sorted[3]!, overrides)).toBe("outlinedraw");
    expect(
      filterDirectoryCandidates(sorted, "geraimagem-platform", overrides).map((item) => item.path),
    ).toEqual(["/workspace/geraimagem", "/workspace/outlinedraw"]);
  });

  it("handles multi-platform split/merge selection, mutual exclusion, qualified titles, and separate-git hints", () => {
    const candidates: DiscoveredDirectoryProject[] = [
      {
        path: "/workspace/mobile-apps/chimewhim",
        displayPath: "~/workspace/mobile-apps/chimewhim",
        suggestedTitle: "chimewhim",
        directoryName: "chimewhim",
        kind: "multi-platform",
        markers: ["android", "ios", "gradle", "xcode"],
        confidence: 1,
        alreadyAdded: false,
        subprojects: [
          {
            path: "/workspace/mobile-apps/chimewhim/android",
            displayPath: "~/workspace/mobile-apps/chimewhim/android",
            suggestedTitle: "chimewhim / android",
            directoryName: "android",
            kind: "git",
            markers: ["git", "gradle"],
            confidence: 1,
            alreadyAdded: false,
          },
          {
            path: "/workspace/mobile-apps/chimewhim/ios",
            displayPath: "~/workspace/mobile-apps/chimewhim/ios",
            suggestedTitle: "chimewhim / ios",
            directoryName: "ios",
            kind: "git",
            markers: ["git", "xcode"],
            confidence: 1,
            alreadyAdded: false,
          },
        ],
      },
      {
        path: "/workspace/mobile-apps/cladnook",
        displayPath: "~/workspace/mobile-apps/cladnook",
        suggestedTitle: "cladnook",
        directoryName: "cladnook",
        kind: "git",
        markers: ["git", "expo"],
        confidence: 1,
        alreadyAdded: false,
        subprojects: [
          {
            path: "/workspace/mobile-apps/cladnook/android",
            displayPath: "~/workspace/mobile-apps/cladnook/android",
            suggestedTitle: "cladnook / android",
            directoryName: "android",
            kind: "project",
            markers: ["gradle"],
            confidence: 0.9,
            alreadyAdded: true,
          },
          {
            path: "/workspace/mobile-apps/cladnook/ios",
            displayPath: "~/workspace/mobile-apps/cladnook/ios",
            suggestedTitle: "cladnook / ios",
            directoryName: "ios",
            kind: "project",
            markers: ["xcode"],
            confidence: 0.9,
            alreadyAdded: false,
          },
        ],
      },
    ];

    expect(hasSeparateGitRepoSubprojects(candidates[0]!)).toBe(true);
    expect(hasSeparateGitRepoSubprojects(candidates[1]!)).toBe(false);

    // cladnook auto-splits because one of its subprojects is already added
    const initialSplit = defaultSplitDirectoryCandidatePaths(candidates);
    expect([...initialSplit]).toEqual(["/workspace/mobile-apps/cladnook"]);

    const initialSelected = defaultSelectedDirectoryCandidatePaths(candidates, initialSplit);
    expect([...initialSelected]).toEqual([
      "/workspace/mobile-apps/chimewhim",
      "/workspace/mobile-apps/cladnook/ios",
    ]);

    // Splitting chimewhim transfers selection from parent to its selectable subprojects
    const afterSplit = toggleDirectoryCandidateSplitMode({
      candidate: candidates[0]!,
      splitParentPaths: initialSplit,
      selectedPaths: initialSelected,
    });
    expect(afterSplit.splitParentPaths.has("/workspace/mobile-apps/chimewhim")).toBe(true);
    expect([...afterSplit.selectedPaths]).toEqual([
      "/workspace/mobile-apps/cladnook/ios",
      "/workspace/mobile-apps/chimewhim/android",
      "/workspace/mobile-apps/chimewhim/ios",
    ]);
    expect(
      getVisibleSelectableDirectoryCandidatePaths(candidates, afterSplit.splitParentPaths),
    ).toEqual([
      "/workspace/mobile-apps/chimewhim/android",
      "/workspace/mobile-apps/chimewhim/ios",
      "/workspace/mobile-apps/cladnook/ios",
    ]);

    // Global merge folds both groups back to parents
    const afterMergeAll = setAllDirectoryCandidatesSplitMode({
      candidates,
      split: false,
      splitParentPaths: afterSplit.splitParentPaths,
      selectedPaths: afterSplit.selectedPaths,
    });
    expect([...afterMergeAll.splitParentPaths]).toEqual([]);
    expect(
      getSelectedDirectoryCandidates(candidates, afterMergeAll.selectedPaths).map((c) => c.path),
    ).toEqual(["/workspace/mobile-apps/chimewhim", "/workspace/mobile-apps/cladnook"]);

    // Selecting a child enforces parent-child mutual exclusion
    const afterChildToggle = toggleDirectoryCandidateSelection({
      targetPath: "/workspace/mobile-apps/chimewhim/ios",
      candidates,
      selectedPaths: afterMergeAll.selectedPaths,
    });
    expect(afterChildToggle.has("/workspace/mobile-apps/chimewhim")).toBe(false);
    expect(afterChildToggle.has("/workspace/mobile-apps/chimewhim/ios")).toBe(true);

    // Subproject name options default to qualified "Parent / Folder" with "Folder" fallback
    const androidSub = candidates[0]!.subprojects![0]!;
    expect(resolveDirectoryCandidateTitle(androidSub)).toBe("chimewhim / android");
    expect(getDirectoryCandidateNameOptions(androidSub, new Set())).toEqual([
      { source: "qualified", value: "chimewhim / android", isDuplicate: false },
      { source: "directory", value: "android", isDuplicate: false },
    ]);

    // Search matches subproject paths/markers even when parent is merged
    expect(filterDirectoryCandidates(candidates, "cladnook/ios").map((c) => c.path)).toEqual([
      "/workspace/mobile-apps/cladnook",
    ]);
  });

  it("classifies external project sources, counts, pre-selection, and filtering", () => {
    const allSources: ExternalProjectSource[] = [
      "t3code",
      "upcomputer",
      "paseo",
      "orca",
      "codex",
      "claudeCode",
      "opencode",
      "botvais",
      "vscode",
      "cursor",
    ];
    for (const source of allSources) {
      expect(EXTERNAL_PROJECT_SOURCE_LABELS[source].length).toBeGreaterThan(0);
    }
    expect(isPrimaryExternalSource("codex")).toBe(true);
    expect(isPrimaryExternalSource("vscode")).toBe(false);
    expect(isPrimaryExternalSource("cursor")).toBe(false);
    expect(hasPrimaryExternalSource(["vscode", "cursor"])).toBe(false);
    expect(hasPrimaryExternalSource(["vscode", "orca"])).toBe(true);

    const projects: DiscoveredExternalProject[] = [
      {
        path: "/code/app-a",
        displayPath: "~/code/app-a",
        suggestedTitle: "app-a",
        sources: ["codex", "vscode"],
        existsOnDisk: true,
        isGitRepo: true,
        alreadyAdded: false,
      },
      {
        path: "/code/editor-only",
        displayPath: "~/code/editor-only",
        suggestedTitle: "editor-only",
        sources: ["cursor"],
        existsOnDisk: true,
        isGitRepo: true,
        alreadyAdded: false,
      },
      {
        path: "/code/missing",
        displayPath: "~/code/missing",
        suggestedTitle: "missing",
        sources: ["claudeCode"],
        existsOnDisk: false,
        isGitRepo: false,
        alreadyAdded: false,
      },
      {
        path: "/code/already",
        displayPath: "~/code/already",
        suggestedTitle: "already",
        sources: ["paseo"],
        existsOnDisk: true,
        isGitRepo: true,
        alreadyAdded: true,
      },
    ];

    expect(isExternalProjectPreselected(projects[0]!)).toBe(true);
    expect(isExternalProjectPreselected(projects[1]!)).toBe(false);
    expect(isExternalProjectPreselected(projects[2]!)).toBe(false);
    expect(isExternalProjectPreselected(projects[3]!)).toBe(false);
    expect([...defaultSelectedExternalProjectPaths(projects)]).toEqual(["/code/app-a"]);

    const counts = countExternalProjectsBySource(projects, {
      onlyExisting: true,
      hideAlreadyAdded: false,
    });
    expect(counts.get("codex")).toBe(1);
    expect(counts.get("vscode")).toBe(1);
    expect(counts.get("cursor")).toBe(1);
    expect(counts.get("claudeCode")).toBeUndefined();
    expect(counts.get("paseo")).toBe(1);

    const filtered = filterExternalProjects(projects, {
      source: "cursor",
      query: "editor",
      onlyExisting: true,
      hideAlreadyAdded: true,
    });
    expect(filtered.map((item) => item.path)).toEqual(["/code/editor-only"]);

    expect(parseProjectManagementAction("scan")).toBe("scan");
    expect(parseProjectManagementAction("import")).toBe("import");
    expect(parseProjectManagementAction("add")).toBe("add");
    expect(parseProjectManagementAction("other")).toBeUndefined();
  });
});
