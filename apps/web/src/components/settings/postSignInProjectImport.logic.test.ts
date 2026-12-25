import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  type AgentSessionProjectCandidate,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterPostSignInImportCandidates,
  selectPostSignInImportCandidates,
  toAgentSessionSources,
} from "./postSignInProjectImport.logic";

const ENV_ID = EnvironmentId.make("env-local");
const CODEX = ProviderDriverKind.make("codex");
const CLAUDE = ProviderDriverKind.make("claudeAgent");
const CURSOR = ProviderDriverKind.make("cursor");
const NOW = Date.parse("2026-12-25T12:00:00.000Z");

const makeCandidate = (
  overrides: Partial<AgentSessionProjectCandidate> & { readonly path: string },
): AgentSessionProjectCandidate => ({
  title: overrides.path.split("/").pop() ?? overrides.path,
  sources: ["codex"],
  threadCount: 4,
  unimportedRecentThreadCount: 4,
  lastActiveAt: "2026-12-24T10:00:00.000Z",
  alreadyImported: false,
  git: { remoteKey: `github.com/org/${overrides.path.split("/").pop()}`, repository: null },
  ...overrides,
});

describe("postSignInProjectImport.logic", () => {
  it("maps scannable provider drivers to agent session sources", () => {
    expect(toAgentSessionSources([CODEX, CLAUDE, CURSOR, CODEX])).toEqual(["codex", "claudeAgent"]);
    expect(toAgentSessionSources([CURSOR])).toEqual([]);
  });

  it("includes new projects and existing projects that still have unimported recent sessions", () => {
    const result = selectPostSignInImportCandidates({
      environmentId: ENV_ID,
      drivers: [CODEX],
      now: NOW,
      existingProjects: [
        { environmentId: ENV_ID, workspaceRoot: "/work/already-synced" },
        { environmentId: ENV_ID, workspaceRoot: "/work/existing-with-new" },
      ],
      candidates: [
        makeCandidate({
          path: "/work/new-codex-app",
          sources: ["codex"],
          threadCount: 5,
          unimportedRecentThreadCount: 5,
        }),
        makeCandidate({
          path: "/work/already-synced",
          projectId: ProjectId.make("proj-synced"),
          alreadyImported: true,
          threadCount: 6,
          unimportedRecentThreadCount: 0,
        }),
        makeCandidate({
          path: "/work/existing-with-new",
          projectId: ProjectId.make("proj-new-threads"),
          alreadyImported: true,
          threadCount: 8,
          unimportedRecentThreadCount: 2,
          lastActiveAt: "2026-12-25T11:00:00.000Z",
        }),
        makeCandidate({
          path: "/work/claude-only",
          sources: ["claudeAgent"],
          threadCount: 4,
          unimportedRecentThreadCount: 4,
        }),
      ],
    });

    expect(result.candidates.map((item) => item.candidate.path)).toEqual([
      "/work/new-codex-app",
      "/work/existing-with-new",
    ]);
    expect(result.candidates[0]?.isNewProject).toBe(true);
    expect(result.candidates[1]?.isNewProject).toBe(false);
    expect(result.defaultSelectedPaths).toEqual(["/work/new-codex-app"]);
    expect(result.totalImportableThreads).toBe(7);
  });

  it("falls back to selecting up to 5 recent projects when none meet the >=3-thread git rule", () => {
    const candidates = Array.from({ length: 7 }, (_, index) =>
      makeCandidate({
        path: `/work/small-${index + 1}`,
        threadCount: 1,
        unimportedRecentThreadCount: 1,
        git: null,
        lastActiveAt: new Date(NOW - index * 3_600_000).toISOString(),
      }),
    );

    const result = selectPostSignInImportCandidates({
      environmentId: ENV_ID,
      drivers: [CODEX, CLAUDE],
      now: NOW,
      existingProjects: [],
      candidates,
    });

    expect(result.candidates).toHaveLength(7);
    expect(result.defaultSelectedPaths).toEqual([
      "/work/small-1",
      "/work/small-2",
      "/work/small-3",
      "/work/small-4",
      "/work/small-5",
    ]);
  });

  it("filters candidates by status tab, selected state, and search query across title, path, and repo", () => {
    const selection = selectPostSignInImportCandidates({
      environmentId: ENV_ID,
      drivers: [CODEX, CLAUDE],
      now: NOW,
      existingProjects: [{ environmentId: ENV_ID, workspaceRoot: "/work/mobile-ios" }],
      candidates: [
        makeCandidate({
          path: "/work/botvis-core",
          title: "botvis-core",
          git: { remoteKey: "github.com/acme/botvis", repository: "acme/botvis" },
        }),
        makeCandidate({
          path: "/work/mobile-ios",
          title: "mobile-ios",
          projectId: ProjectId.make("proj-ios"),
          alreadyImported: true,
          unimportedRecentThreadCount: 3,
          git: { remoteKey: "github.com/acme/rentrise", repository: "acme/rentrise" },
        }),
      ],
    });
    const selectedPaths = new Set(["/work/botvis-core"]);

    expect(
      filterPostSignInImportCandidates({
        candidates: selection.candidates,
        query: "",
        filter: "new",
        selectedPaths,
      }).map((item) => item.candidate.path),
    ).toEqual(["/work/botvis-core"]);

    expect(
      filterPostSignInImportCandidates({
        candidates: selection.candidates,
        query: "",
        filter: "selected",
        selectedPaths,
      }).map((item) => item.candidate.path),
    ).toEqual(["/work/botvis-core"]);

    expect(
      filterPostSignInImportCandidates({
        candidates: selection.candidates,
        query: "rentrise",
        filter: "all",
        selectedPaths,
      }).map((item) => item.candidate.path),
    ).toEqual(["/work/mobile-ios"]);
  });
});
