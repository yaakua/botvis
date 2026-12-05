import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type {
  DiscoveredDirectoryProject,
  DiscoveredExternalProject,
  EnvironmentId,
  ExternalProjectSource,
  ProjectId,
} from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";

import { normalizeSearchText } from "../lib/utils";
import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";

export type ProjectStatusFilter = "active" | "archived" | "all";
export type ProjectSortMode = "name" | "recent" | "threads";
export type ProjectManagementAction = "add" | "scan" | "import";

export const PROJECT_MANAGEMENT_ACTIONS: ReadonlySet<ProjectManagementAction> = new Set([
  "add",
  "scan",
  "import",
]);

export function parseProjectManagementAction(value: unknown): ProjectManagementAction | undefined {
  if (typeof value !== "string") return undefined;
  return PROJECT_MANAGEMENT_ACTIONS.has(value as ProjectManagementAction)
    ? (value as ProjectManagementAction)
    : undefined;
}

export const EXTERNAL_PROJECT_SOURCE_LABELS: Readonly<Record<ExternalProjectSource, string>> = {
  t3code: "T3 Code",
  upcomputer: "Up.computer",
  paseo: "Paseo",
  orca: "Orca",
  codex: "Codex",
  claudeCode: "Claude Code",
  opencode: "OpenCode",
  botvais: "BotVais",
  vscode: "VS Code",
  cursor: "Cursor",
};

const EDITOR_EXTERNAL_SOURCES: ReadonlySet<ExternalProjectSource> = new Set(["vscode", "cursor"]);

export function isPrimaryExternalSource(source: ExternalProjectSource): boolean {
  return !EDITOR_EXTERNAL_SOURCES.has(source);
}

export function hasPrimaryExternalSource(sources: ReadonlyArray<ExternalProjectSource>): boolean {
  return sources.some(isPrimaryExternalSource);
}

export interface ProjectMemberRef {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
}

export type ThreadActivityState = "running" | "attention" | "unread" | "archived" | "idle";

export function getThreadActivityState(
  thread: Pick<
    EnvironmentThreadShell,
    | "runtime"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "archivedAt"
    | "lastVisitedAt"
    | "updatedAt"
  >,
): ThreadActivityState {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) {
    return "attention";
  }
  if (threadRuntimeIsActive(thread.runtime)) {
    return "running";
  }
  if (thread.archivedAt !== null) {
    return "archived";
  }
  if (
    typeof thread.lastVisitedAt === "string" &&
    thread.lastVisitedAt.length > 0 &&
    Date.parse(thread.updatedAt) > Date.parse(thread.lastVisitedAt)
  ) {
    return "unread";
  }
  return "idle";
}

function memberKey(member: ProjectMemberRef): string {
  return `${member.environmentId}\0${member.id}`;
}

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function threadsForProjectMembers<
  TThread extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "projectId" | "deletedAt" | "updatedAt" | "createdAt"
  >,
>(
  members: ReadonlyArray<ProjectMemberRef>,
  threads: ReadonlyArray<TThread>,
): ReadonlyArray<TThread> {
  if (members.length === 0 || threads.length === 0) return [];
  const memberKeys = new Set(members.map(memberKey));
  return threads
    .filter(
      (thread) =>
        thread.deletedAt === null && memberKeys.has(`${thread.environmentId}\0${thread.projectId}`),
    )
    .toSorted((left, right) => {
      const updatedDelta = parseTimestamp(right.updatedAt) - parseTimestamp(left.updatedAt);
      if (updatedDelta !== 0) return updatedDelta;
      return parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    });
}

export function groupThreadsByProjectGroup<
  TGroup extends Pick<SidebarProjectSnapshot, "projectKey" | "memberProjects">,
  TThread extends Pick<
    EnvironmentThreadShell,
    "environmentId" | "projectId" | "deletedAt" | "updatedAt" | "createdAt"
  >,
>(
  groups: ReadonlyArray<TGroup>,
  threads: ReadonlyArray<TThread>,
): ReadonlyMap<string, ReadonlyArray<TThread>> {
  const byMember = new Map<string, TThread[]>();
  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    const key = `${thread.environmentId}\0${thread.projectId}`;
    const bucket = byMember.get(key);
    if (bucket) bucket.push(thread);
    else byMember.set(key, [thread]);
  }

  const grouped = new Map<string, ReadonlyArray<TThread>>();
  for (const group of groups) {
    const matched: TThread[] = [];
    for (const member of group.memberProjects) {
      const bucket = byMember.get(memberKey(member));
      if (bucket) matched.push(...bucket);
    }
    matched.sort((left, right) => {
      const updatedDelta = parseTimestamp(right.updatedAt) - parseTimestamp(left.updatedAt);
      if (updatedDelta !== 0) return updatedDelta;
      return parseTimestamp(right.createdAt) - parseTimestamp(left.createdAt);
    });
    grouped.set(group.projectKey, matched);
  }
  return grouped;
}

export interface ScopedProjectManagementGroup {
  readonly group: SidebarProjectSnapshot;
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}

export function filterAndSortProjectGroups(input: {
  readonly groups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly environmentId: EnvironmentId | null;
  readonly status: ProjectStatusFilter;
  readonly query: string;
  readonly sortMode?: ProjectSortMode;
  readonly threadsByGroupKey?: ReadonlyMap<
    string,
    ReadonlyArray<Pick<EnvironmentThreadShell, "updatedAt" | "createdAt">>
  >;
}): ReadonlyArray<ScopedProjectManagementGroup> {
  const needle = normalizeSearchText(input.query);
  const sortMode = input.sortMode ?? "name";
  const matched: ScopedProjectManagementGroup[] = [];

  for (const group of input.groups) {
    const members =
      input.environmentId === null
        ? group.memberProjects
        : group.memberProjects.filter((member) => member.environmentId === input.environmentId);
    if (members.length === 0) continue;

    if (input.status === "active" && group.archived) continue;
    if (input.status === "archived" && !group.archived) continue;

    if (needle.length > 0) {
      const searchable = [
        group.displayName,
        group.title,
        group.workspaceRoot,
        ...members.flatMap((member) => [
          member.title,
          member.workspaceRoot,
          member.environmentLabel ?? "",
        ]),
      ];
      if (!searchable.some((field) => normalizeSearchText(field).includes(needle))) {
        continue;
      }
    }

    matched.push({ group, members });
  }

  const latestActivityMs = (entry: ScopedProjectManagementGroup): number => {
    const threads = input.threadsByGroupKey?.get(entry.group.projectKey);
    const firstThread = threads?.[0];
    if (firstThread) {
      return Math.max(parseTimestamp(firstThread.updatedAt), parseTimestamp(firstThread.createdAt));
    }
    let latest = 0;
    for (const member of entry.members) {
      const ts = Math.max(parseTimestamp(member.updatedAt), parseTimestamp(member.createdAt));
      if (ts > latest) latest = ts;
    }
    return latest;
  };

  matched.sort((left, right) => {
    if (sortMode === "recent") {
      const delta = latestActivityMs(right) - latestActivityMs(left);
      if (delta !== 0) return delta;
    } else if (sortMode === "threads") {
      const leftCount = input.threadsByGroupKey?.get(left.group.projectKey)?.length ?? 0;
      const rightCount = input.threadsByGroupKey?.get(right.group.projectKey)?.length ?? 0;
      if (rightCount !== leftCount) return rightCount - leftCount;
    }
    return left.group.displayName.localeCompare(right.group.displayName);
  });

  return matched;
}

export function toggleSelectionKey(
  selected: ReadonlySet<string>,
  key: string,
): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function toggleAllSelectionKeys(
  selected: ReadonlySet<string>,
  selectableKeys: ReadonlyArray<string>,
): ReadonlySet<string> {
  if (selectableKeys.length === 0) return selected;
  const allSelected = selectableKeys.every((key) => selected.has(key));
  const next = new Set(selected);
  if (allSelected) {
    for (const key of selectableKeys) next.delete(key);
  } else {
    for (const key of selectableKeys) next.add(key);
  }
  return next;
}

export function pruneSelectionKeys(
  selected: ReadonlySet<string>,
  validKeys: ReadonlySet<string>,
): ReadonlySet<string> {
  let changed = false;
  for (const key of selected) {
    if (!validKeys.has(key)) {
      changed = true;
      break;
    }
  }
  if (!changed) return selected;
  const next = new Set<string>();
  for (const key of selected) {
    if (validKeys.has(key)) next.add(key);
  }
  return next;
}

export interface BatchDeleteSummary {
  readonly projectCount: number;
  readonly checkoutCount: number;
  readonly threadCount: number;
  readonly unloadedThreadCount: number;
}

export function computeBatchDeleteSummary<TThread>(input: {
  readonly selectedGroups: ReadonlyArray<{
    readonly group: Pick<SidebarProjectSnapshot, "projectKey">;
    readonly members: ReadonlyArray<ProjectMemberRef>;
  }>;
  readonly threadsByGroupKey: ReadonlyMap<string, ReadonlyArray<TThread>>;
  readonly readUnloadedCount?: (members: ReadonlyArray<ProjectMemberRef>) => number;
}): BatchDeleteSummary {
  let checkoutCount = 0;
  let loadedThreadCount = 0;
  const allMembers: ProjectMemberRef[] = [];

  for (const entry of input.selectedGroups) {
    checkoutCount += entry.members.length;
    allMembers.push(...entry.members);
    loadedThreadCount += input.threadsByGroupKey.get(entry.group.projectKey)?.length ?? 0;
  }

  const unloadedThreadCount = input.readUnloadedCount ? input.readUnloadedCount(allMembers) : 0;

  return {
    projectCount: input.selectedGroups.length,
    checkoutCount,
    threadCount: loadedThreadCount + unloadedThreadCount,
    unloadedThreadCount,
  };
}

export function isDirectoryCandidateSelectable(candidate: DiscoveredDirectoryProject): boolean {
  return !candidate.alreadyAdded;
}

export function isDirectoryCandidatePreselected(candidate: DiscoveredDirectoryProject): boolean {
  return (
    !candidate.alreadyAdded &&
    (candidate.confidence >= 0.6 ||
      candidate.kind === "git" ||
      candidate.kind === "git-worktree" ||
      candidate.kind === "monorepo")
  );
}

export function defaultSelectedDirectoryCandidatePaths(
  candidates: ReadonlyArray<DiscoveredDirectoryProject>,
): ReadonlySet<string> {
  const selected = new Set<string>();
  for (const candidate of candidates) {
    if (isDirectoryCandidatePreselected(candidate)) {
      selected.add(candidate.path);
    }
  }
  return selected;
}

export type DirectoryCandidateNameSource = "directory" | "package";

export interface DirectoryCandidateNameOption {
  readonly source: DirectoryCandidateNameSource;
  readonly value: string;
  readonly isDuplicate: boolean;
}

function normalizeCandidateNameKey(value: string): string {
  return value.trim().toLowerCase();
}

export function resolveDirectoryCandidateDirectoryName(
  candidate: DiscoveredDirectoryProject,
): string {
  return candidate.directoryName ?? (fileBasename(candidate.path) || candidate.suggestedTitle);
}

export function findDuplicateDirectoryCandidatePackageNames(
  candidates: ReadonlyArray<DiscoveredDirectoryProject>,
): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    const pkg = candidate.packageName?.trim();
    if (!pkg) continue;
    const key = normalizeCandidateNameKey(pkg);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) duplicates.add(key);
  }
  return duplicates;
}

export function getDirectoryCandidateNameOptions(
  candidate: DiscoveredDirectoryProject,
  duplicatePackageNames: ReadonlySet<string>,
): ReadonlyArray<DirectoryCandidateNameOption> {
  const directoryName = resolveDirectoryCandidateDirectoryName(candidate);
  const packageName = candidate.packageName?.trim();
  const options: Array<DirectoryCandidateNameOption> = [
    { source: "directory", value: directoryName, isDuplicate: false },
  ];
  if (packageName && packageName !== directoryName) {
    options.push({
      source: "package",
      value: packageName,
      isDuplicate: duplicatePackageNames.has(normalizeCandidateNameKey(packageName)),
    });
  }
  return options;
}

export function resolveDirectoryCandidateTitle(
  candidate: DiscoveredDirectoryProject,
  titleOverrides?: ReadonlyMap<string, string>,
): string {
  const override = titleOverrides?.get(candidate.path)?.trim();
  if (override && override.length > 0) return override;
  return resolveDirectoryCandidateDirectoryName(candidate);
}

export function sortDirectoryCandidates(
  candidates: ReadonlyArray<DiscoveredDirectoryProject>,
): ReadonlyArray<DiscoveredDirectoryProject> {
  return [...candidates].toSorted((a, b) => {
    if (a.alreadyAdded !== b.alreadyAdded) return a.alreadyAdded ? 1 : -1;
    if (a.confidence !== b.confidence) return b.confidence - a.confidence;
    const titleDiff = resolveDirectoryCandidateDirectoryName(a).localeCompare(
      resolveDirectoryCandidateDirectoryName(b),
    );
    if (titleDiff !== 0) return titleDiff;
    return a.path.localeCompare(b.path);
  });
}

export function filterDirectoryCandidates(
  candidates: ReadonlyArray<DiscoveredDirectoryProject>,
  query: string,
  titleOverrides?: ReadonlyMap<string, string>,
): ReadonlyArray<DiscoveredDirectoryProject> {
  const needle = normalizeSearchText(query);
  if (needle.length === 0) return candidates;
  return candidates.filter((candidate) => {
    const fields = [
      resolveDirectoryCandidateTitle(candidate, titleOverrides),
      candidate.suggestedTitle,
      candidate.directoryName,
      candidate.packageName,
      candidate.displayPath,
      candidate.path,
      candidate.kind,
      ...candidate.markers,
    ].filter((field): field is string => typeof field === "string" && field.length > 0);
    return fields.some((field) => normalizeSearchText(field).includes(needle));
  });
}

export function formatConfidencePercent(confidence: number): number {
  const clamped = Math.max(0, Math.min(1, confidence));
  return Math.round(clamped * 100);
}

export function isExternalProjectSelectable(project: DiscoveredExternalProject): boolean {
  return project.existsOnDisk && !project.alreadyAdded;
}

export function isExternalProjectPreselected(project: DiscoveredExternalProject): boolean {
  return project.existsOnDisk && !project.alreadyAdded && hasPrimaryExternalSource(project.sources);
}

export function defaultSelectedExternalProjectPaths(
  projects: ReadonlyArray<DiscoveredExternalProject>,
): ReadonlySet<string> {
  const selected = new Set<string>();
  for (const project of projects) {
    if (isExternalProjectPreselected(project)) {
      selected.add(project.path);
    }
  }
  return selected;
}

export function countExternalProjectsBySource(
  projects: ReadonlyArray<DiscoveredExternalProject>,
  options: {
    readonly onlyExisting?: boolean;
    readonly hideAlreadyAdded?: boolean;
  } = {},
): ReadonlyMap<ExternalProjectSource, number> {
  const counts = new Map<ExternalProjectSource, number>();
  for (const project of projects) {
    if (options.onlyExisting && !project.existsOnDisk) continue;
    if (options.hideAlreadyAdded && project.alreadyAdded) continue;
    for (const source of project.sources) {
      counts.set(source, (counts.get(source) ?? 0) + 1);
    }
  }
  return counts;
}

export function filterExternalProjects(
  projects: ReadonlyArray<DiscoveredExternalProject>,
  options: {
    readonly source: ExternalProjectSource | "all";
    readonly query: string;
    readonly onlyExisting: boolean;
    readonly hideAlreadyAdded: boolean;
  },
): ReadonlyArray<DiscoveredExternalProject> {
  const needle = normalizeSearchText(options.query);
  return projects.filter((project) => {
    if (options.onlyExisting && !project.existsOnDisk) return false;
    if (options.hideAlreadyAdded && project.alreadyAdded) return false;
    if (options.source !== "all" && !project.sources.includes(options.source)) return false;
    if (needle.length === 0) return true;
    const fields = [
      project.suggestedTitle,
      project.displayPath,
      project.path,
      ...project.sources.map((source) => EXTERNAL_PROJECT_SOURCE_LABELS[source]),
    ];
    return fields.some((field) => normalizeSearchText(field).includes(needle));
  });
}
