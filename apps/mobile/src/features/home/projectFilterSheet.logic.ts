import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { classifyProjectSession } from "../botvis/projectSessions.logic";
import type { HomeListFilterMenuProject } from "./home-list-filter-menu";
import type { HomeProjectScope } from "./homeThreadList";

export function buildProjectFilterOptions(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly scratchRootsByEnv?: ReadonlyMap<string, string | undefined>;
  readonly now?: string;
}): ReadonlyArray<HomeListFilterMenuProject> {
  const scopeKeyByProjectKey = new Map<string, string>();
  for (const scope of input.scopes) {
    for (const ref of scope.projectRefs) {
      scopeKeyByProjectKey.set(scopedProjectKey(ref.environmentId, ref.projectId), scope.key);
    }
  }

  const countsByScopeKey = new Map<
    string,
    { sessionCount: number; activeCount: number; abnormalCount: number; unreadCount: number }
  >();

  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (thread.lineage?.relationshipToParent === "subagent" || thread.lineage?.sideChat === true) {
      continue;
    }
    const scopeKey = scopeKeyByProjectKey.get(
      scopedProjectKey(thread.environmentId, thread.projectId),
    );
    if (!scopeKey) continue;

    let counts = countsByScopeKey.get(scopeKey);
    if (!counts) {
      counts = { sessionCount: 0, activeCount: 0, abnormalCount: 0, unreadCount: 0 };
      countsByScopeKey.set(scopeKey, counts);
    }
    counts.sessionCount += 1;
    const category = classifyProjectSession(thread, { now: input.now });
    if (category === "running") {
      counts.activeCount += 1;
    } else if (category === "abnormal") {
      counts.abnormalCount += 1;
    } else if (category === "unread") {
      counts.unreadCount += 1;
    }
  }

  return input.scopes.map((scope) => {
    const counts = countsByScopeKey.get(scope.key);
    const scratchRoot = input.scratchRootsByEnv?.get(String(scope.representative.environmentId));
    return {
      key: scope.key,
      label: scope.title,
      representative: scope.representative,
      isScratch: isScratchProject(scope.representative, scratchRoot),
      sessionCount: counts?.sessionCount ?? 0,
      activeCount: counts?.activeCount ?? 0,
      abnormalCount: counts?.abnormalCount ?? 0,
      unreadCount: counts?.unreadCount ?? 0,
    };
  });
}

export function filterProjectFilterOptions(
  projects: ReadonlyArray<HomeListFilterMenuProject>,
  query: string,
): ReadonlyArray<HomeListFilterMenuProject> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return projects;
  }
  return projects.filter((project) => {
    if (project.label.toLowerCase().includes(normalized)) {
      return true;
    }
    if (!project.isScratch) {
      const root = project.representative?.workspaceRoot;
      if (root && root.toLowerCase().includes(normalized)) {
        return true;
      }
    }
    return false;
  });
}
