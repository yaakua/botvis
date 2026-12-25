import type {
  AgentSessionProjectCandidate,
  AgentSessionSource,
  EnvironmentId,
  ProviderDriverKind,
} from "@t3tools/contracts";

import {
  isNewOnboardingProject,
  partitionOnboardingProjects,
} from "../../onboarding/projectImport.logic";

const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const FALLBACK_DEFAULT_SELECTION_LIMIT = 5;
export const POST_SIGNIN_IMPORT_PAGE_SIZE = 20;
export const POST_SIGNIN_IMPORT_SEARCH_THRESHOLD = 5;

export type PostSignInImportFilter = "all" | "new" | "selected";

const SCANNABLE_DRIVER_TO_SOURCE: Readonly<Record<string, AgentSessionSource>> = {
  codex: "codex",
  claudeAgent: "claudeAgent",
  pi: "pi",
};

export function filterPostSignInImportCandidates(input: {
  readonly candidates: ReadonlyArray<PostSignInImportCandidate>;
  readonly query: string;
  readonly filter: PostSignInImportFilter;
  readonly selectedPaths: ReadonlySet<string>;
}): ReadonlyArray<PostSignInImportCandidate> {
  const normalizedQuery = input.query.trim().toLowerCase();
  return input.candidates.filter((item) => {
    if (input.filter === "new" && !item.isNewProject) return false;
    if (input.filter === "selected" && !input.selectedPaths.has(item.candidate.path)) return false;
    if (normalizedQuery.length === 0) return true;
    const title = item.candidate.title.toLowerCase();
    const path = item.candidate.path.toLowerCase();
    const repo = item.candidate.git?.repository?.toLowerCase() ?? "";
    return (
      title.includes(normalizedQuery) ||
      path.includes(normalizedQuery) ||
      repo.includes(normalizedQuery)
    );
  });
}

export function toAgentSessionSources(
  drivers: ReadonlyArray<ProviderDriverKind>,
): ReadonlyArray<AgentSessionSource> {
  const sources: Array<AgentSessionSource> = [];
  const seen = new Set<AgentSessionSource>();
  for (const driver of drivers) {
    const source = SCANNABLE_DRIVER_TO_SOURCE[driver];
    if (source !== undefined && !seen.has(source)) {
      seen.add(source);
      sources.push(source);
    }
  }
  return sources;
}

export interface PostSignInImportCandidate {
  readonly candidate: AgentSessionProjectCandidate;
  readonly isNewProject: boolean;
  readonly importableThreadCount: number;
}

export interface PostSignInImportSelection {
  readonly candidates: ReadonlyArray<PostSignInImportCandidate>;
  readonly defaultSelectedPaths: ReadonlyArray<string>;
  readonly totalImportableThreads: number;
}

export function selectPostSignInImportCandidates(input: {
  readonly candidates: ReadonlyArray<AgentSessionProjectCandidate>;
  readonly existingProjects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
  }>;
  readonly environmentId: EnvironmentId;
  readonly drivers: ReadonlyArray<ProviderDriverKind>;
  readonly now?: number | undefined;
}): PostSignInImportSelection {
  const sources = toAgentSessionSources(input.drivers);
  if (sources.length === 0) {
    return { candidates: [], defaultSelectedPaths: [], totalImportableThreads: 0 };
  }
  const sourceSet = new Set<AgentSessionSource>(sources);
  const isNew = isNewOnboardingProject(input.existingProjects);
  const now = input.now ?? Date.now();
  const cutoff = now - RECENT_WINDOW_MS;

  const importable: Array<PostSignInImportCandidate> = [];
  for (const candidate of input.candidates) {
    if (!candidate.sources.some((source) => sourceSet.has(source))) continue;
    const isNewProject = !candidate.alreadyImported && isNew(input.environmentId, candidate);
    const importableThreadCount = isNewProject
      ? (candidate.unimportedRecentThreadCount ?? candidate.threadCount)
      : (candidate.unimportedRecentThreadCount ?? 0);
    if (importableThreadCount <= 0) continue;
    importable.push({
      candidate,
      isNewProject,
      importableThreadCount,
    });
  }

  importable.sort((left, right) => {
    if (left.isNewProject !== right.isNewProject) return left.isNewProject ? -1 : 1;
    const leftAt = left.candidate.lastActiveAt;
    const rightAt = right.candidate.lastActiveAt;
    if (leftAt !== rightAt) {
      if (leftAt === null) return 1;
      if (rightAt === null) return -1;
      return rightAt.localeCompare(leftAt);
    }
    return left.candidate.path.localeCompare(right.candidate.path);
  });

  const newCandidates = importable
    .filter((entry) => entry.isNewProject)
    .map((entry) => entry.candidate);
  const strongRecent = partitionOnboardingProjects(newCandidates, now).recent;
  let defaultSelectedPaths: ReadonlyArray<string>;
  if (strongRecent.length > 0) {
    defaultSelectedPaths = strongRecent.map((candidate) => candidate.path);
  } else {
    defaultSelectedPaths = importable
      .filter((entry) => {
        if (entry.candidate.lastActiveAt === null) return true;
        const parsed = Date.parse(entry.candidate.lastActiveAt);
        return Number.isNaN(parsed) || (parsed >= cutoff && parsed <= now);
      })
      .slice(0, FALLBACK_DEFAULT_SELECTION_LIMIT)
      .map((entry) => entry.candidate.path);
  }

  const totalImportableThreads = importable.reduce(
    (sum, entry) => sum + entry.importableThreadCount,
    0,
  );

  return {
    candidates: importable,
    defaultSelectedPaths,
    totalImportableThreads,
  };
}
