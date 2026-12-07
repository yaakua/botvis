import type { ProjectInstance } from "@botvis/contracts";

export interface BotvisProjectPickerExtraOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface FilterProjectsByKeywordOptions {
  readonly excludeIds?: ReadonlySet<string> | undefined;
  readonly limit?: number | undefined;
}

export interface FilterProjectsByKeywordResult {
  readonly matches: ReadonlyArray<ProjectInstance>;
  readonly totalMatches: number;
}

/**
 * Extracts up to `maxSegments` trailing directory segments from a project path for compact display.
 */
export function formatProjectPathTail(rawPath: string | null | undefined, maxSegments = 2): string {
  if (!rawPath) return "";
  const trimmed = rawPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return "";
  const count = Math.max(1, maxSegments);
  return parts.slice(-count).join("/");
}

function buildSearchFields(project: ProjectInstance): ReadonlyArray<string> {
  return [
    project.name,
    ...project.aliases,
    ...project.userTags,
    ...project.derivedTags,
    project.realPath,
    project.workspaceRoot,
    project.kind,
  ].map((value) => value.toLowerCase());
}

function computeMatchRank(project: ProjectInstance, normalizedQuery: string): number {
  const nameLower = project.name.toLowerCase();
  if (nameLower === normalizedQuery) return 0;
  if (nameLower.startsWith(normalizedQuery)) return 1;
  if (nameLower.includes(normalizedQuery)) return 2;
  if (project.aliases.some((alias) => alias.toLowerCase().includes(normalizedQuery))) return 2;
  return 3;
}

/**
 * Filters and ranks projects by whitespace-separated keyword tokens across name, aliases, tags, and paths.
 */
export function filterProjectsByKeyword(
  projects: ReadonlyArray<ProjectInstance>,
  query: string,
  options: FilterProjectsByKeywordOptions = {},
): FilterProjectsByKeywordResult {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const excludeIds = options.excludeIds;
  const limit = Math.max(1, options.limit ?? 12);

  const matched = projects.filter((project) => {
    if (excludeIds?.has(project.id)) return false;
    if (tokens.length === 0) return true;
    const fields = buildSearchFields(project);
    return tokens.every((token) => fields.some((field) => field.includes(token)));
  });

  const sorted = [...matched].sort((a, b) => {
    if (normalizedQuery) {
      const rankDiff = computeMatchRank(a, normalizedQuery) - computeMatchRank(b, normalizedQuery);
      if (rankDiff !== 0) return rankDiff;
    }
    const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (nameCmp !== 0) return nameCmp;
    return a.id.localeCompare(b.id);
  });

  return {
    matches: sorted.slice(0, limit),
    totalMatches: sorted.length,
  };
}

/**
 * Filters supplemental non-project options (such as "Bot Global") by keyword tokens.
 */
export function filterExtraOptionsByKeyword(
  options: ReadonlyArray<BotvisProjectPickerExtraOption>,
  query: string,
  excludeIds?: ReadonlySet<string>,
): ReadonlyArray<BotvisProjectPickerExtraOption> {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  return options.filter((opt) => {
    if (excludeIds?.has(opt.id)) return false;
    if (tokens.length === 0) return true;
    const haystack = `${opt.label}\n${opt.description ?? ""}\n${opt.id}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function addProjectSelection(
  selectedIds: ReadonlyArray<string>,
  id: string,
  mode: "single" | "multiple",
): string[] {
  if (!id) return [...selectedIds];
  if (mode === "single") {
    return [id];
  }
  if (selectedIds.includes(id)) {
    return [...selectedIds];
  }
  return [...selectedIds, id];
}

export function removeProjectSelection(selectedIds: ReadonlyArray<string>, id: string): string[] {
  return selectedIds.filter((existing) => existing !== id);
}

export function toggleProjectSelection(
  selectedIds: ReadonlyArray<string>,
  id: string,
  mode: "single" | "multiple",
): string[] {
  if (!id) return [...selectedIds];
  if (mode === "single") {
    return [id];
  }
  if (selectedIds.includes(id)) {
    return removeProjectSelection(selectedIds, id);
  }
  return [...selectedIds, id];
}
