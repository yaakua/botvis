import {
  ALL_SESSIONS_DEFAULT_PAGE_SIZE,
  ALL_SESSIONS_PAGE_SIZE_OPTIONS,
  type AllSessionsArchiveMode,
  type AllSessionsOwnerFilter,
  type AllSessionsProjectScope,
  type AllSessionsSortBy,
  type AllSessionsSourceFilter,
  type AllSessionsStatusFilter,
  type AllSessionsTimeRange,
} from "@t3tools/client-runtime/state/session-center";

export interface BotvisAllSessionsPreset {
  readonly query?: string | undefined;
  readonly status?: AllSessionsStatusFilter | undefined;
  readonly source?: AllSessionsSourceFilter | undefined;
  readonly owner?: AllSessionsOwnerFilter | undefined;
  readonly projectScope?: AllSessionsProjectScope | undefined;
  readonly environmentId?: string | undefined;
  readonly projectKey?: string | undefined;
  readonly projectId?: string | undefined;
  readonly botId?: string | undefined;
  readonly timeRange?: AllSessionsTimeRange | undefined;
  readonly archiveMode?: AllSessionsArchiveMode | undefined;
  readonly sortBy?: AllSessionsSortBy | undefined;
  readonly page?: number | undefined;
  readonly pageSize?: number | undefined;
}

export interface ParsedAllSessionsRouteState {
  readonly query: string;
  readonly status: AllSessionsStatusFilter;
  readonly source: AllSessionsSourceFilter;
  readonly owner: AllSessionsOwnerFilter;
  readonly projectScope: AllSessionsProjectScope;
  readonly environmentId: string;
  readonly projectKey: string;
  readonly projectId: string;
  readonly botId: string;
  readonly timeRange: AllSessionsTimeRange;
  readonly archiveMode: AllSessionsArchiveMode;
  readonly sortBy: AllSessionsSortBy;
  readonly page: number;
  readonly pageSize: number;
}

const VALID_STATUSES = new Set<AllSessionsStatusFilter>([
  "all",
  "attention",
  "running",
  "unread",
  "waiting",
  "idle",
]);
const VALID_SOURCES = new Set<AllSessionsSourceFilter>(["all", "chat", "task", "schedule"]);
const VALID_OWNERS = new Set<AllSessionsOwnerFilter>(["all", "bot", "project", "task", "schedule"]);
const VALID_PROJECT_SCOPES = new Set<AllSessionsProjectScope>(["all", "cross", "none"]);
const VALID_RANGES = new Set<AllSessionsTimeRange>(["all", "1d", "3d", "7d", "30d"]);
const VALID_ARCHIVES = new Set<AllSessionsArchiveMode>(["active", "all", "archived"]);
const VALID_SORTS = new Set<AllSessionsSortBy>([
  "activity_desc",
  "activity_asc",
  "visited_desc",
  "title_asc",
]);
const VALID_PAGE_SIZES = new Set<number>(ALL_SESSIONS_PAGE_SIZE_OPTIONS);

function unwrapSearchParam(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string" || typeof parsed === "number") {
        return String(parsed);
      }
    } catch {
      // Keep original string if not valid JSON.
    }
  }
  return trimmed;
}

export function parseAllSessionsRouteSearch(searchStr: string): ParsedAllSessionsRouteState {
  const params = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
  const record: Record<string, unknown> = {};
  for (const [key, value] of params.entries()) {
    record[key] = value;
  }
  return parseAllSessionsRouteSearchObject(record);
}

export function parseAllSessionsRouteSearchObject(
  search: Readonly<Record<string, unknown>>,
): ParsedAllSessionsRouteState {
  const rawStatus = unwrapSearchParam(search.status) as AllSessionsStatusFilter;
  const rawSource = unwrapSearchParam(search.source) as AllSessionsSourceFilter;
  const rawOwner = unwrapSearchParam(search.owner) as AllSessionsOwnerFilter;
  const rawProjectScope = unwrapSearchParam(search.projectScope) as AllSessionsProjectScope;
  const rawRange = unwrapSearchParam(search.range) as AllSessionsTimeRange;
  const rawArchive = unwrapSearchParam(search.archive) as AllSessionsArchiveMode;
  const rawSort = unwrapSearchParam(search.sort) as AllSessionsSortBy;
  const rawPage = Number(unwrapSearchParam(search.page));
  const rawPageSize = Number(unwrapSearchParam(search.pageSize));

  return {
    query: unwrapSearchParam(search.q),
    status: VALID_STATUSES.has(rawStatus) ? rawStatus : "all",
    source: VALID_SOURCES.has(rawSource) ? rawSource : "all",
    owner: VALID_OWNERS.has(rawOwner) ? rawOwner : "all",
    projectScope: VALID_PROJECT_SCOPES.has(rawProjectScope) ? rawProjectScope : "all",
    environmentId: unwrapSearchParam(search.env),
    projectKey: unwrapSearchParam(search.projectKey),
    projectId: unwrapSearchParam(search.projectId),
    botId: unwrapSearchParam(search.botId),
    timeRange: VALID_RANGES.has(rawRange) ? rawRange : "all",
    archiveMode: VALID_ARCHIVES.has(rawArchive) ? rawArchive : "active",
    sortBy: VALID_SORTS.has(rawSort) ? rawSort : "activity_desc",
    page: Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1,
    pageSize: VALID_PAGE_SIZES.has(rawPageSize) ? rawPageSize : ALL_SESSIONS_DEFAULT_PAGE_SIZE,
  };
}

export function buildAllSessionsRouteSearch(
  preset?: BotvisAllSessionsPreset | null,
): Record<string, string> {
  if (!preset) return {};
  const result: Record<string, string> = {};
  if (preset.query?.trim()) result.q = preset.query.trim();
  if (preset.status && preset.status !== "all") result.status = preset.status;
  if (preset.source && preset.source !== "all") result.source = preset.source;
  if (preset.owner && preset.owner !== "all") result.owner = preset.owner;
  if (preset.projectScope && preset.projectScope !== "all") {
    result.projectScope = preset.projectScope;
  }
  if (preset.environmentId?.trim()) result.env = preset.environmentId.trim();
  if (preset.projectKey?.trim()) result.projectKey = preset.projectKey.trim();
  if (preset.projectId?.trim()) result.projectId = preset.projectId.trim();
  if (preset.botId?.trim()) result.botId = preset.botId.trim();
  if (preset.timeRange && preset.timeRange !== "all") result.range = preset.timeRange;
  if (preset.archiveMode && preset.archiveMode !== "active") result.archive = preset.archiveMode;
  if (preset.sortBy && preset.sortBy !== "activity_desc") result.sort = preset.sortBy;
  if (preset.page && preset.page > 1) result.page = String(Math.floor(preset.page));
  if (preset.pageSize && preset.pageSize !== ALL_SESSIONS_DEFAULT_PAGE_SIZE) {
    result.pageSize = String(preset.pageSize);
  }
  return result;
}
