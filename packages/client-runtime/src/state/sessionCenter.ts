import * as DateTime from "effect/DateTime";

export type SessionCenterStatusFilter = "all" | "attention" | "running" | "unread";
export const sessionCenterGroups = ["recent", "project", "tasks", "bot"] as const;
export type SessionCenterGroupingMode = (typeof sessionCenterGroups)[number];

export function sessionCenterLabels(t: (en: string, zh: string) => string) {
  return {
    recent: t("Recent", "最近"),
    project: t("Projects", "项目"),
    tasks: t("Tasks", "任务"),
    bot: t("By Bot", "按 Bot"),
  };
}

export function resolveSessionIdentity<Bot, Project>(
  item: Pick<SessionCenterItem, "botId" | "projectKey">,
  bots: ReadonlyMap<string, Bot>,
  projects: ReadonlyMap<string, Project>,
): { readonly bot?: Bot; readonly project?: Project } | null {
  const bot = item.botId ? bots.get(item.botId) : undefined;
  const project = item.projectKey ? projects.get(item.projectKey) : undefined;
  if (!bot && !project) return null;
  return {
    ...(bot ? { bot } : {}),
    ...(project ? { project } : {}),
  };
}

export function filterSessionCenterEntitiesForEnvironment<
  T extends { readonly environmentId?: string | null | undefined },
>(entries: ReadonlyArray<T>, activeEnvironmentId: string | null | undefined): ReadonlyArray<T> {
  if (!activeEnvironmentId) return entries;
  return entries.filter((entry) => entry.environmentId === activeEnvironmentId);
}

export type SessionCenterSourceFilter = "all" | "chat" | "task" | "schedule";
export type SessionCenterStatusKind = "attention" | "running" | "waiting" | "unread" | "idle";
export type SessionCenterOwnerKind = "bot" | "project" | "task" | "schedule";
export type SessionCenterStickyLabel = "read" | "completed";

export interface SessionCenterItem {
  /** Stable key (`conv:`, `thread:`, `task:`, or `sched:`); never dedupe by title, path, or timestamp. */
  readonly id: string;
  readonly sourceKind: "chat" | "task" | "schedule";
  readonly ownerKind: SessionCenterOwnerKind;
  readonly title: string;
  readonly subtitle?: string | null | undefined;
  readonly status: SessionCenterStatusKind;
  /** Number of individual confirmations/approvals waiting on this item. */
  readonly pendingActionCount: number;
  readonly hasChatSession: boolean;
  readonly environmentId: string | null;
  readonly environmentLabel: string | null;
  readonly projectId: string | null;
  readonly projectKey: string | null;
  readonly projectName: string | null;
  readonly projectPath: string | null;
  readonly linkedProjectKeys: ReadonlyArray<string>;
  readonly linkedProjectNames?: ReadonlyArray<string> | undefined;
  readonly isCrossProject: boolean;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly conversationId: string | null;
  readonly threadId: string | null;
  readonly taskId: string | null;
  readonly parentTaskId: string | null;
  readonly isParentSummaryOnly?: boolean | undefined;
  readonly scheduleId: string | null;
  readonly scheduleName: string | null;
  readonly occurrenceId: string | null;
  readonly scheduleRunKey?: string | null | undefined;
  readonly startedAt: string | null;
  readonly scheduledAt: string | null;
  readonly createdAt?: string | null | undefined;
  readonly lastActivityAt: string;
  readonly lastVisitedAt: string | null;
  readonly isCurrent: boolean;
  readonly isSilent: boolean;
  readonly isArchived: boolean;
  readonly isOffline: boolean;
  readonly stickySettledLabel?: SessionCenterStickyLabel | undefined;
  readonly previewText?: string | null | undefined;
  readonly errorText?: string | null | undefined;
}

export interface SessionCenterCounts {
  readonly attentionCount: number;
  readonly runningCount: number;
  readonly unreadCount: number;
  readonly waitingCount: number;
}

export interface SessionCenterProjectScopeLike {
  readonly mode: "all" | "filter" | "explicit";
  readonly rootGroupIds?: ReadonlyArray<string> | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly excludeProjectIds?: ReadonlyArray<string> | undefined;
}

export interface SessionCenterProjectLike {
  readonly id: string;
  readonly projectKey: string;
  readonly environmentId: string;
  readonly environmentLabel?: string | null | undefined;
  readonly name: string;
  readonly path?: string | null | undefined;
  readonly rootGroupId?: string | null | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly kind?: string | null | undefined;
  readonly archived?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly offline?: boolean | undefined;
  readonly isScratch?: boolean | undefined;
  readonly status?: string | null | undefined;
  readonly parentPath?: string | null | undefined;
}

export interface SessionCenterBotLike {
  readonly id: string;
  readonly name: string;
  readonly enabled?: boolean | undefined;
  readonly avatar?: string | null | undefined;
  readonly projectScope?: SessionCenterProjectScopeLike | null | undefined;
  readonly allowedRootGroupIds?: ReadonlyArray<string> | undefined;
  readonly allowedTags?: ReadonlyArray<string> | undefined;
}

export interface SessionCenterBotGroupLike {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly collapsed: boolean;
}

export interface SessionCenterBotLayoutLike {
  readonly groups: ReadonlyArray<SessionCenterBotGroupLike>;
  readonly botGroupById: Readonly<Record<string, string>>;
  readonly botOrder: ReadonlyArray<string>;
}

export interface SessionCenterParentTaskMeta {
  readonly id: string;
  readonly title: string;
  readonly status?: SessionCenterStatusKind | undefined;
  readonly pendingActionCount?: number | undefined;
}

const BOTVIS_CHAT_PROJECT_ID = "proj_botvis_chat";
export const SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT = 7;
export const SESSION_CENTER_RECENT_READ_MAX_LIMIT = 50;
const SESSION_CENTER_GROUP_PREVIEW_LIMIT = 5;
export const SESSION_CENTER_GROUP_MAX_LIMIT = 15;
export const ALL_SESSIONS_DEFAULT_PAGE_SIZE = 20;
export const ALL_SESSIONS_PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
const DEFAULT_READ_LIMIT = SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT;

function isInternalBotvisProject(project: SessionCenterProjectLike): boolean {
  if (project.id === BOTVIS_CHAT_PROJECT_ID) return true;
  const rawPath = (project.path ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!rawPath) return false;
  const segments = rawPath.split("/").filter(Boolean);
  const basename = segments.at(-1)?.toLowerCase();
  if (basename !== "botvis-chat") return false;
  const parent = segments.at(-2)?.toLowerCase() ?? "";
  const name = project.name.trim().toLowerCase();
  return parent === ".botvis" || parent === ".t3" || name === "botvis-chat";
}

export function resolveBotScopedProjects<TProject extends SessionCenterProjectLike>(
  bot: SessionCenterBotLike,
  projects: ReadonlyArray<TProject>,
): TProject[] {
  const eligible = projects.filter(
    (project) =>
      !project.archived &&
      !project.isScratch &&
      (project.status === undefined || project.status === null || project.status === "active") &&
      !isInternalBotvisProject(project),
  );

  let scope: SessionCenterProjectScopeLike;
  if (bot.projectScope) {
    scope = bot.projectScope;
  } else if (
    (bot.allowedRootGroupIds && bot.allowedRootGroupIds.length > 0) ||
    (bot.allowedTags && bot.allowedTags.length > 0)
  ) {
    scope = {
      mode: "filter",
      rootGroupIds: bot.allowedRootGroupIds,
      tags: bot.allowedTags,
    };
  } else {
    scope = { mode: "all" };
  }

  const excluded = new Set(scope.excludeProjectIds ?? []);
  const nonExcluded = eligible.filter((project) => !excluded.has(project.id));

  if (scope.mode === "explicit") {
    const allowedIds = new Set(scope.projectIds ?? []);
    return nonExcluded.filter((project) => allowedIds.has(project.id));
  }

  if (scope.mode === "filter") {
    const groupIds = new Set(scope.rootGroupIds ?? []);
    const tagSet = new Set(
      (scope.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean),
    );
    return nonExcluded.filter((project) => {
      if (groupIds.size > 0 && (!project.rootGroupId || !groupIds.has(project.rootGroupId))) {
        return false;
      }
      if (tagSet.size > 0) {
        const candidateTags = [
          ...(project.tags ?? []),
          ...(project.kind ? [project.kind] : []),
        ].map((tag) => tag.trim().toLowerCase());
        if (!candidateTags.some((tag) => tagSet.has(tag))) {
          return false;
        }
      }
      return true;
    });
  }

  return nonExcluded;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareIsoDesc(a: string | null | undefined, b: string | null | undefined): number {
  const aMs = parseMs(a);
  const bMs = parseMs(b);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return bMs - aMs;
  }
  if (Number.isFinite(aMs) !== Number.isFinite(bMs)) {
    return Number.isFinite(aMs) ? -1 : 1;
  }
  return 0;
}

function firstValidIso(...values: ReadonlyArray<string | null | undefined>): string | null {
  for (const value of values) {
    if (value && Number.isFinite(parseMs(value))) {
      return value;
    }
  }
  return null;
}

function latestActivityIso(
  items: ReadonlyArray<Pick<SessionCenterItem, "lastActivityAt">>,
): string | null {
  let latest: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const ms = parseMs(item.lastActivityAt);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latest = item.lastActivityAt;
    }
  }
  return latest;
}

function isSessionCenterBucketPriorityItem(
  item: Pick<SessionCenterItem, "status" | "isSilent" | "stickySettledLabel">,
): boolean {
  if (item.stickySettledLabel !== undefined) return true;
  switch (item.status) {
    case "attention":
    case "running":
    case "waiting":
      return true;
    case "unread":
      return !item.isSilent;
    case "idle":
      return false;
  }
}

export interface StableProjectOrderEntry {
  readonly hasPriority: boolean;
  readonly name: string;
  readonly key: string;
  readonly archived?: boolean | undefined;
}

/**
 * Orders non-archived active projects (running/unread/attention) above idle projects and
 * sorts active projects stably by name; returns `0` when both projects are idle.
 */
export function compareStableProjectOrder(
  left: StableProjectOrderEntry,
  right: StableProjectOrderEntry,
): number {
  const leftArchived = left.archived === true ? 1 : 0;
  const rightArchived = right.archived === true ? 1 : 0;
  if (leftArchived !== rightArchived) {
    return leftArchived - rightArchived;
  }
  if (left.hasPriority !== right.hasPriority) {
    return left.hasPriority ? -1 : 1;
  }
  if (left.hasPriority && right.hasPriority) {
    return (
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
      left.key.localeCompare(right.key)
    );
  }
  return 0;
}

export interface StableProjectSessionOrderEntry {
  readonly isPriority: boolean;
  readonly createdAt: string | null | undefined;
  readonly fallbackTimestamp?: string | null | undefined;
  readonly id: string;
}

/**
 * Orders priority sessions (running/unread/attention) above idle sessions, sorting each
 * tier stably by `createdAt` descending with an ID tiebreak.
 */
export function compareStableProjectSessionOrder(
  left: StableProjectSessionOrderEntry,
  right: StableProjectSessionOrderEntry,
): number {
  if (left.isPriority !== right.isPriority) {
    return left.isPriority ? -1 : 1;
  }
  const createdDiff = compareIsoDesc(
    firstValidIso(left.createdAt, left.fallbackTimestamp),
    firstValidIso(right.createdAt, right.fallbackTimestamp),
  );
  if (createdDiff !== 0) {
    return createdDiff;
  }
  return left.id.localeCompare(right.id);
}

function sortProjectBucketItemsStable(a: SessionCenterItem, b: SessionCenterItem): number {
  return compareStableProjectSessionOrder(
    {
      isPriority: isSessionCenterBucketPriorityItem(a),
      createdAt: a.createdAt,
      fallbackTimestamp: firstValidIso(a.startedAt, a.scheduledAt, a.lastActivityAt),
      id: a.id,
    },
    {
      isPriority: isSessionCenterBucketPriorityItem(b),
      createdAt: b.createdAt,
      fallbackTimestamp: firstValidIso(b.startedAt, b.scheduledAt, b.lastActivityAt),
      id: b.id,
    },
  );
}

function sessionCenterStatusPriorityRank(
  item: Pick<SessionCenterItem, "status" | "isSilent" | "stickySettledLabel">,
): number {
  if (item.stickySettledLabel === "completed") return 1;
  if (item.stickySettledLabel === "read") return 2;
  switch (item.status) {
    case "attention":
      return 0;
    case "running":
      return 1;
    case "unread":
      return item.isSilent ? 4 : 2;
    case "waiting":
      return 3;
    case "idle":
      return 4;
  }
}

function sortByActivityDesc(a: SessionCenterItem, b: SessionCenterItem): number {
  const diff = compareIsoDesc(a.lastActivityAt, b.lastActivityAt);
  if (diff !== 0) return diff;
  return a.id.localeCompare(b.id);
}

function sortByStatusThenActivityDesc(a: SessionCenterItem, b: SessionCenterItem): number {
  const rankDiff = sessionCenterStatusPriorityRank(a) - sessionCenterStatusPriorityRank(b);
  if (rankDiff !== 0) return rankDiff;
  return sortByActivityDesc(a, b);
}

function sortByVisitedDesc(a: SessionCenterItem, b: SessionCenterItem): number {
  const aTime = a.lastVisitedAt ?? a.lastActivityAt;
  const bTime = b.lastVisitedAt ?? b.lastActivityAt;
  const diff = compareIsoDesc(aTime, bTime);
  if (diff !== 0) return diff;
  return a.id.localeCompare(b.id);
}

function isCountableItem(item: SessionCenterItem): boolean {
  if (item.isArchived) return false;
  if (item.isParentSummaryOnly && item.pendingActionCount <= 0 && item.status !== "attention") {
    return false;
  }
  if (item.isSilent && item.status === "unread") {
    return false;
  }
  return true;
}

/**
 * Counts each visible actionable item exactly once under mutually exclusive priority:
 * attention > running > unread > waiting.
 * Summary-only parent containers, silent completed/skipped runs, and archived items are excluded.
 */
export function computeSessionCenterCounts(
  items: ReadonlyArray<SessionCenterItem>,
): SessionCenterCounts {
  let attentionCount = 0;
  let runningCount = 0;
  let unreadCount = 0;
  let waitingCount = 0;

  for (const item of items) {
    if (!isCountableItem(item)) continue;
    if (item.status === "attention") {
      attentionCount += 1;
    } else if (item.status === "running") {
      runningCount += 1;
    } else if (item.status === "unread") {
      unreadCount += 1;
    } else if (item.status === "waiting") {
      waitingCount += 1;
    }
  }

  return {
    attentionCount,
    runningCount,
    unreadCount,
    waitingCount,
  };
}

export type SessionCenterTabCounts = Readonly<
  Record<SessionCenterGroupingMode, SessionCenterCounts>
>;

export type SessionCenterTabBadgeTone = "attention" | "running" | "unread" | "waiting";
export type SessionCenterStatusBadgeTone = Exclude<SessionCenterTabBadgeTone, "waiting">;

export interface SessionCenterTabBadgeDisplay {
  readonly tone: SessionCenterTabBadgeTone;
  readonly total: number;
  readonly text: string;
  readonly counts: SessionCenterCounts;
}

export interface SessionCenterStatusCountSegment {
  readonly tone: SessionCenterStatusBadgeTone;
  readonly count: number;
  readonly text: string;
}

export interface SessionCenterStatusBreakdownDisplay {
  readonly tone: SessionCenterStatusBadgeTone;
  readonly total: number;
  readonly text: string;
  readonly segments: ReadonlyArray<SessionCenterStatusCountSegment>;
  readonly counts: SessionCenterCounts;
}

/**
 * Computes per-tab status counts (`recent`, `project`, `tasks`, `bot`) from the same
 * Session Center items so PC and mobile corner badges stay aligned with each tab's contents.
 */
export function computeSessionCenterTabCounts(input: {
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly projects?: ReadonlyArray<SessionCenterProjectLike> | undefined;
  readonly bots?: ReadonlyArray<SessionCenterBotLike> | undefined;
  /**
   * `"direct-threads"` matches the desktop portaled project list (`thread:*`), while
   * `"grouped"` matches `groupSessionCenterByProject` (project buckets, cross-project,
   * and direct projectless sessions).
   */
  readonly projectScope?: "direct-threads" | "grouped" | undefined;
}): SessionCenterTabCounts {
  const { items, projects, bots, projectScope = "grouped" } = input;
  const eligibleProjectKeys =
    projects !== undefined
      ? new Set(
          projects
            .filter(
              (project) =>
                !project.archived && !project.isScratch && !isInternalBotvisProject(project),
            )
            .map((project) => project.projectKey),
        )
      : null;
  const enabledBotIds =
    bots !== undefined
      ? new Set(bots.filter((bot) => bot.enabled !== false).map((bot) => bot.id))
      : null;

  const recentItems: SessionCenterItem[] = [];
  const projectItems: SessionCenterItem[] = [];
  const taskItems: SessionCenterItem[] = [];
  const botItems: SessionCenterItem[] = [];

  for (const item of items) {
    if (!isCountableItem(item)) continue;
    recentItems.push(item);

    if (projectScope === "direct-threads") {
      if (item.id.startsWith("thread:")) {
        projectItems.push(item);
      }
    } else if (item.isCrossProject || item.linkedProjectKeys.length > 1) {
      projectItems.push(item);
    } else {
      const targetProjectKey = item.projectKey ?? item.linkedProjectKeys[0] ?? null;
      const inEligibleProject =
        targetProjectKey !== null &&
        (eligibleProjectKeys === null || eligibleProjectKeys.has(targetProjectKey));
      if (inEligibleProject || !item.botId) {
        projectItems.push(item);
      }
    }

    if (item.sourceKind === "schedule") {
      taskItems.push(item);
    }

    if (item.botId && (enabledBotIds === null || enabledBotIds.has(item.botId))) {
      botItems.push(item);
    }
  }

  return {
    recent: computeSessionCenterCounts(recentItems),
    project: computeSessionCenterCounts(projectItems),
    tasks: computeSessionCenterCounts(taskItems),
    bot: computeSessionCenterCounts(botItems),
  };
}

function normalizeBadgeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function formatBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/**
 * Resolves the corner badge label and highest-priority tone (`attention` > `running` > `unread` > `waiting`)
 * for a Session Center tab. Returns `null` when no actionable/running/unread/waiting items exist.
 */
export function resolveSessionCenterTabBadgeDisplay(
  counts: SessionCenterCounts,
): SessionCenterTabBadgeDisplay | null {
  const attentionCount = normalizeBadgeCount(counts.attentionCount);
  const runningCount = normalizeBadgeCount(counts.runningCount);
  const unreadCount = normalizeBadgeCount(counts.unreadCount);
  const waitingCount = normalizeBadgeCount(counts.waitingCount);
  const total = attentionCount + runningCount + unreadCount + waitingCount;
  if (total <= 0) return null;

  const tone: SessionCenterTabBadgeTone =
    attentionCount > 0
      ? "attention"
      : runningCount > 0
        ? "running"
        : unreadCount > 0
          ? "unread"
          : "waiting";

  return {
    tone,
    total,
    text: formatBadgeCount(total),
    counts: {
      attentionCount,
      runningCount,
      unreadCount,
      waitingCount,
    },
  };
}

/**
 * Resolves the 3-status breakdown (`attention` / `running` / `unread`, omitting zero counts)
 * for sidebar Session Center entries where each active status number is rendered in its own color.
 */
export function resolveSessionCenterStatusBreakdownDisplay(
  counts: Pick<SessionCenterCounts, "attentionCount" | "runningCount" | "unreadCount">,
): SessionCenterStatusBreakdownDisplay | null {
  const attentionCount = normalizeBadgeCount(counts.attentionCount);
  const runningCount = normalizeBadgeCount(counts.runningCount);
  const unreadCount = normalizeBadgeCount(counts.unreadCount);
  const segments: SessionCenterStatusCountSegment[] = [];

  if (attentionCount > 0) {
    segments.push({
      tone: "attention",
      count: attentionCount,
      text: formatBadgeCount(attentionCount),
    });
  }
  if (runningCount > 0) {
    segments.push({
      tone: "running",
      count: runningCount,
      text: formatBadgeCount(runningCount),
    });
  }
  if (unreadCount > 0) {
    segments.push({
      tone: "unread",
      count: unreadCount,
      text: formatBadgeCount(unreadCount),
    });
  }

  const first = segments[0];
  if (!first) return null;

  return {
    tone: first.tone,
    total: attentionCount + runningCount + unreadCount,
    text: segments.map((segment) => segment.text).join("/"),
    segments,
    counts: {
      attentionCount,
      runningCount,
      unreadCount,
      waitingCount: 0,
    },
  };
}

/**
 * Formats a concise human-readable breakdown of non-zero counts for tooltips and screen readers.
 */
export function formatSessionCenterCountsSummary(
  counts: SessionCenterCounts,
  t: (en: string, zh: string) => string,
): string | null {
  const parts: string[] = [];
  if (counts.attentionCount > 0) {
    parts.push(t(`Needs action ${counts.attentionCount}`, `待我处理 ${counts.attentionCount}`));
  }
  if (counts.runningCount > 0) {
    parts.push(t(`Running ${counts.runningCount}`, `运行中 ${counts.runningCount}`));
  }
  if (counts.waitingCount > 0) {
    parts.push(t(`Queued ${counts.waitingCount}`, `排队中 ${counts.waitingCount}`));
  }
  if (counts.unreadCount > 0) {
    parts.push(t(`Unread ${counts.unreadCount}`, `未读 ${counts.unreadCount}`));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function matchesSessionCenterQuery(item: SessionCenterItem, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const fields = [
    item.title,
    item.subtitle,
    item.projectName,
    item.projectPath,
    item.botName,
    item.scheduleName,
    item.environmentLabel,
    item.previewText,
    ...(item.linkedProjectNames ?? []),
  ];
  for (const field of fields) {
    if (field && field.toLowerCase().includes(query)) {
      return true;
    }
  }
  return false;
}

export interface FilterSessionCenterOptions {
  readonly groupingMode?: SessionCenterGroupingMode | undefined;
  readonly statusFilter?: SessionCenterStatusFilter | undefined;
  readonly sourceFilter?: SessionCenterSourceFilter | undefined;
  readonly query?: string | undefined;
  readonly onlyBotId?: string | null | undefined;
  readonly environmentId?: string | null | undefined;
  readonly projectKey?: string | null | undefined;
  readonly includeArchived?: boolean | undefined;
}

export function filterSessionCenterItems(
  items: ReadonlyArray<SessionCenterItem>,
  options: FilterSessionCenterOptions = {},
): SessionCenterItem[] {
  const statusFilter = options.statusFilter ?? "all";
  const recent = options.groupingMode === "recent";
  const sourceFilter = recent ? "all" : (options.sourceFilter ?? "all");
  const query = recent ? "" : (options.query?.trim() ?? "");
  const onlyBotId = recent ? null : (options.onlyBotId ?? null);
  const environmentId = options.environmentId ?? null;
  const projectKey = options.projectKey ?? null;
  const includeArchived = options.includeArchived === true;

  return items.filter((item) => {
    if (!includeArchived && item.isArchived) return false;
    if (environmentId && item.environmentId !== environmentId) return false;
    if (onlyBotId && item.botId !== onlyBotId) return false;
    if (projectKey) {
      const matchesProject =
        item.projectKey === projectKey || item.linkedProjectKeys.includes(projectKey);
      if (!matchesProject) return false;
    }
    if (sourceFilter !== "all" && item.sourceKind !== sourceFilter) return false;
    if (statusFilter !== "all") {
      if (item.isParentSummaryOnly && item.status !== "attention") return false;
      if (statusFilter === "unread" && item.isSilent) return false;
      if (item.status !== statusFilter) return false;
    }
    if (query && !matchesSessionCenterQuery(item, query)) return false;
    return true;
  });
}

function isStickyLabelMap(
  value: ReadonlySet<string> | ReadonlyMap<string, SessionCenterStickyLabel>,
): value is ReadonlyMap<string, SessionCenterStickyLabel> {
  return "get" in value && typeof value.get === "function";
}

/**
 * Keeps recently opened/settled rows visible in place while counts drop immediately.
 * Works in both the default grouped view (`statusFilter === "all"`) and filtered views
 * (`"unread"` / `"running"`). Cleared whenever the user switches tabs, shelves, filters,
 * or closes/reopens the panel.
 */
export function applyStickyReadRetention(input: {
  readonly filteredItems: ReadonlyArray<SessionCenterItem>;
  readonly allItemsById: ReadonlyMap<string, SessionCenterItem>;
  readonly retainedIds: ReadonlySet<string> | ReadonlyMap<string, SessionCenterStickyLabel>;
  readonly statusFilter?: SessionCenterStatusFilter | undefined;
}): SessionCenterItem[] {
  const { filteredItems, allItemsById, retainedIds, statusFilter = "all" } = input;
  if (retainedIds.size === 0) {
    return [...filteredItems];
  }

  const labelMap = isStickyLabelMap(retainedIds) ? retainedIds : null;
  const resolveLabel = (id: string): SessionCenterStickyLabel | undefined => {
    if (labelMap !== null) {
      return labelMap.get(id);
    }
    return (retainedIds as ReadonlySet<string>).has(id)
      ? statusFilter === "running"
        ? "completed"
        : "read"
      : undefined;
  };

  const presentIds = new Set<string>();
  const result: SessionCenterItem[] = [];
  for (const item of filteredItems) {
    presentIds.add(item.id);
    const label = resolveLabel(item.id);
    if (label !== undefined && item.status === "idle") {
      result.push({
        ...item,
        stickySettledLabel: label,
      });
    } else {
      result.push(item);
    }
  }

  if (statusFilter === "all") {
    return result;
  }

  const retainedEntries: Array<readonly [string, SessionCenterStickyLabel]> =
    labelMap !== null
      ? Array.from(labelMap.entries())
      : Array.from(retainedIds as ReadonlySet<string>, (id) => [
          id,
          statusFilter === "running" ? "completed" : "read",
        ]);

  for (const [id, label] of retainedEntries) {
    if (presentIds.has(id)) continue;
    const item = allItemsById.get(id);
    if (!item || item.isArchived) continue;
    if (statusFilter === "running") {
      if (label !== "completed") continue;
      if (item.status !== "idle" && item.status !== "unread") continue;
    } else if (statusFilter === "unread") {
      if (label !== "read") continue;
      if (item.status !== "idle") continue;
    } else {
      continue;
    }
    result.push({
      ...item,
      stickySettledLabel: label,
    });
  }
  return result;
}

export interface RecentSessionCenterSections {
  readonly attention: ReadonlyArray<SessionCenterItem>;
  readonly running: ReadonlyArray<SessionCenterItem>;
  readonly unread: ReadonlyArray<SessionCenterItem>;
  readonly waiting: ReadonlyArray<SessionCenterItem>;
  readonly recentRead: ReadonlyArray<SessionCenterItem>;
  readonly totalReadCount: number;
  readonly hiddenReadCount: number;
  readonly cappedReadCount: number;
  readonly canExpandMoreInPlace: boolean;
}

export function buildRecentSessionCenterSections(
  items: ReadonlyArray<SessionCenterItem>,
  options?: {
    readonly readLimit?: number | undefined;
    readonly maxReadLimit?: number | undefined;
    readonly expandedRead?: boolean | undefined;
  },
): RecentSessionCenterSections {
  const maxReadLimit = Math.max(0, options?.maxReadLimit ?? SESSION_CENTER_RECENT_READ_MAX_LIMIT);
  const readLimit = Math.min(Math.max(0, options?.readLimit ?? DEFAULT_READ_LIMIT), maxReadLimit);
  const expandedRead = options?.expandedRead === true;

  const attention: SessionCenterItem[] = [];
  const running: SessionCenterItem[] = [];
  const unread: SessionCenterItem[] = [];
  const waiting: SessionCenterItem[] = [];
  const read: SessionCenterItem[] = [];

  for (const item of items) {
    if (item.isParentSummaryOnly && item.status !== "attention") continue;
    if (item.stickySettledLabel === "completed") {
      running.push(item);
      continue;
    }
    if (item.stickySettledLabel === "read") {
      unread.push(item);
      continue;
    }
    if (item.status === "attention") {
      attention.push(item);
    } else if (item.status === "running") {
      running.push(item);
    } else if (item.status === "unread") {
      if (!item.isSilent) {
        unread.push(item);
      } else {
        read.push(item);
      }
    } else if (item.status === "waiting") {
      waiting.push(item);
    } else {
      read.push(item);
    }
  }

  attention.sort(sortByActivityDesc);
  running.sort(sortByActivityDesc);
  unread.sort(sortByActivityDesc);
  waiting.sort(sortByActivityDesc);
  read.sort(sortByVisitedDesc);

  const visibleRead = expandedRead ? read.slice(0, maxReadLimit) : read.slice(0, readLimit);
  const hiddenReadCount = Math.max(0, read.length - visibleRead.length);
  const cappedReadCount = Math.max(0, read.length - maxReadLimit);
  const canExpandMoreInPlace =
    !expandedRead && read.length > visibleRead.length && visibleRead.length < maxReadLimit;

  return {
    attention,
    running,
    unread,
    waiting,
    recentRead: visibleRead,
    totalReadCount: read.length,
    hiddenReadCount,
    cappedReadCount,
    canExpandMoreInPlace,
  };
}

export interface CappedSessionCenterBucketResult {
  readonly visibleItems: ReadonlyArray<SessionCenterItem>;
  readonly totalCount: number;
  readonly hiddenCount: number;
  readonly cappedCount: number;
  readonly canExpandMoreInPlace: boolean;
}

function isPrioritySessionItem(item: SessionCenterItem): boolean {
  return (
    item.isCurrent ||
    item.stickySettledLabel !== undefined ||
    item.status === "attention" ||
    item.status === "running" ||
    item.status === "unread" ||
    item.status === "waiting"
  );
}

/**
 * Caps project/Bot sidebar bucket lists so huge histories never flood the sidebar DOM.
 * Always retains priority items (`attention`, `running`, `unread`, `waiting`, `isCurrent`)
 * while capping additional historical items to `previewLimit` (collapsed) or `maxLimit` (expanded).
 */
export function capSessionCenterBucketItems(
  items: ReadonlyArray<SessionCenterItem>,
  options?: {
    readonly previewLimit?: number | undefined;
    readonly maxLimit?: number | undefined;
    readonly expanded?: boolean | undefined;
  },
): CappedSessionCenterBucketResult {
  const maxLimit = Math.max(0, options?.maxLimit ?? SESSION_CENTER_GROUP_MAX_LIMIT);
  const previewLimit = Math.min(
    Math.max(0, options?.previewLimit ?? SESSION_CENTER_GROUP_PREVIEW_LIMIT),
    maxLimit,
  );
  const targetLimit = options?.expanded === true ? maxLimit : previewLimit;

  if (items.length <= targetLimit) {
    return {
      visibleItems: items,
      totalCount: items.length,
      hiddenCount: 0,
      cappedCount: Math.max(0, items.length - maxLimit),
      canExpandMoreInPlace: false,
    };
  }

  const visibleItems = items.filter(
    (item, index) => index < targetLimit || isPrioritySessionItem(item),
  );
  const maxVisibleCount = items.filter(
    (item, index) => index < maxLimit || isPrioritySessionItem(item),
  ).length;
  const hiddenCount = Math.max(0, items.length - visibleItems.length);
  const cappedCount = Math.max(0, items.length - maxVisibleCount);
  const canExpandMoreInPlace = options?.expanded !== true && visibleItems.length < maxVisibleCount;

  return {
    visibleItems,
    totalCount: items.length,
    hiddenCount,
    cappedCount,
    canExpandMoreInPlace,
  };
}

export interface SessionCenterTaskParentGroup {
  readonly kind: "parent-group";
  readonly parentTaskId: string;
  readonly title: string;
  readonly runningCount: number;
  readonly attentionCount: number;
  readonly waitingCount: number;
  readonly independentParentItem: SessionCenterItem | null;
  readonly children: ReadonlyArray<SessionCenterItem>;
}

export interface SessionCenterStandaloneTaskEntry {
  readonly kind: "item";
  readonly item: SessionCenterItem;
}

export type SessionCenterGroupedActiveEntry =
  | SessionCenterTaskParentGroup
  | SessionCenterStandaloneTaskEntry;

/**
 * Groups active child tasks under non-counted parent summary headers (`运行 N · 待处理 M`).
 * If a parent task itself has an independent confirmation/approval, it is kept countable
 * separately alongside its children.
 */
export function groupActiveTasksWithParents(
  items: ReadonlyArray<SessionCenterItem>,
  parentTaskMetaById: ReadonlyMap<string, SessionCenterParentTaskMeta>,
): SessionCenterGroupedActiveEntry[] {
  const childrenByParent = new Map<string, SessionCenterItem[]>();
  const parentItemById = new Map<string, SessionCenterItem>();
  const entries: SessionCenterGroupedActiveEntry[] = [];
  const emittedParents = new Set<string>();

  for (const item of items) {
    if (item.parentTaskId) {
      const list = childrenByParent.get(item.parentTaskId);
      if (list) {
        list.push(item);
      } else {
        childrenByParent.set(item.parentTaskId, [item]);
      }
    }
    if (item.taskId && !item.parentTaskId) {
      parentItemById.set(item.taskId, item);
    }
  }

  for (const item of items) {
    if (item.parentTaskId) {
      const parentId = item.parentTaskId;
      if (emittedParents.has(parentId)) continue;
      emittedParents.add(parentId);
      const children = childrenByParent.get(parentId) ?? [];
      const meta = parentTaskMetaById.get(parentId);
      const existingParent = parentItemById.get(parentId) ?? null;
      const hasIndependentAction =
        existingParent !== null &&
        (existingParent.status === "attention" || existingParent.pendingActionCount > 0);
      let runningCount = 0;
      let attentionCount = 0;
      let waitingCount = 0;
      for (const child of children) {
        if (child.status === "running") runningCount += 1;
        else if (child.status === "attention") attentionCount += 1;
        else if (child.status === "waiting") waitingCount += 1;
      }
      if (hasIndependentAction && existingParent) {
        attentionCount += 1;
      }
      entries.push({
        kind: "parent-group",
        parentTaskId: parentId,
        title: meta?.title ?? existingParent?.title ?? parentId,
        runningCount,
        attentionCount,
        waitingCount,
        independentParentItem: hasIndependentAction ? existingParent : null,
        children,
      });
      continue;
    }

    if (item.taskId && childrenByParent.has(item.taskId)) {
      if (emittedParents.has(item.taskId)) continue;
      const children = childrenByParent.get(item.taskId) ?? [];
      const meta = parentTaskMetaById.get(item.taskId);
      const hasIndependentAction = item.status === "attention" || item.pendingActionCount > 0;
      emittedParents.add(item.taskId);
      let runningCount = 0;
      let attentionCount = hasIndependentAction ? 1 : 0;
      let waitingCount = 0;
      for (const child of children) {
        if (child.status === "running") runningCount += 1;
        else if (child.status === "attention") attentionCount += 1;
        else if (child.status === "waiting") waitingCount += 1;
      }
      entries.push({
        kind: "parent-group",
        parentTaskId: item.taskId,
        title: meta?.title ?? item.title,
        runningCount,
        attentionCount,
        waitingCount,
        independentParentItem: hasIndependentAction ? item : null,
        children,
      });
      continue;
    }

    entries.push({ kind: "item", item });
  }

  return entries;
}

export interface SessionCenterProjectBucket<
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly kind: "project";
  readonly projectKey: string;
  readonly project: TProject;
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly isDuplicateTitle: boolean;
}

export interface SessionCenterProjectGroupingResult<
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly projectBuckets: ReadonlyArray<SessionCenterProjectBucket<TProject>>;
  readonly crossProjectItems: ReadonlyArray<SessionCenterItem>;
  /** Projectless sessions not owned by a Bot (e.g. direct scratch chats or unowned tasks). */
  readonly noProjectItems: ReadonlyArray<SessionCenterItem>;
  /** Bot-owned sessions/tasks/schedules without a linked project (belongs in the By Bot view). */
  readonly unlinkedBotItems: ReadonlyArray<SessionCenterItem>;
  readonly emptyProjects: ReadonlyArray<TProject>;
  readonly duplicateTitleKeys: ReadonlySet<string>;
}

export function hasSessionCenterAutoExpandItems(items: ReadonlyArray<SessionCenterItem>): boolean {
  return items.some(
    (item) =>
      item.isCurrent ||
      item.stickySettledLabel !== undefined ||
      item.status === "attention" ||
      item.status === "running" ||
      item.status === "waiting" ||
      (item.status === "unread" && !item.isSilent),
  );
}

export function resolveSessionCenterProjectDefaultExpanded(input: {
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly hasActiveFilter: boolean;
}): boolean {
  if (input.items.length === 0) return false;
  return input.hasActiveFilter || hasSessionCenterAutoExpandItems(input.items);
}

export function resolveSessionCenterBotDefaultExpanded(input: {
  readonly directItems: ReadonlyArray<SessionCenterItem>;
  readonly crossProjectItems: ReadonlyArray<SessionCenterItem>;
  readonly scopedProjects: ReadonlyArray<{ readonly items: ReadonlyArray<SessionCenterItem> }>;
  readonly hasActiveFilter: boolean;
}): boolean {
  const hasAnyItems =
    input.directItems.length > 0 ||
    input.crossProjectItems.length > 0 ||
    input.scopedProjects.some((project) => project.items.length > 0);
  if (!hasAnyItems) return false;
  if (input.hasActiveFilter) return true;
  return (
    hasSessionCenterAutoExpandItems(input.directItems) ||
    hasSessionCenterAutoExpandItems(input.crossProjectItems) ||
    input.scopedProjects.some((project) => hasSessionCenterAutoExpandItems(project.items))
  );
}

function compareProjectBucketPriority(
  a: {
    readonly items: ReadonlyArray<SessionCenterItem>;
    readonly project: Pick<SessionCenterProjectLike, "pinned" | "name" | "projectKey" | "archived">;
    readonly index: number;
  },
  b: {
    readonly items: ReadonlyArray<SessionCenterItem>;
    readonly project: Pick<SessionCenterProjectLike, "pinned" | "name" | "projectKey" | "archived">;
    readonly index: number;
  },
): number {
  const stableCmp = compareStableProjectOrder(
    {
      hasPriority: a.items.some(isSessionCenterBucketPriorityItem),
      name: a.project.name,
      key: a.project.projectKey,
      archived: a.project.archived,
    },
    {
      hasPriority: b.items.some(isSessionCenterBucketPriorityItem),
      name: b.project.name,
      key: b.project.projectKey,
      archived: b.project.archived,
    },
  );
  if (stableCmp !== 0) return stableCmp;

  const aTop = a.items[0];
  const bTop = b.items[0];
  if (aTop && bTop) {
    const activityDiff = compareIsoDesc(latestActivityIso(a.items), latestActivityIso(b.items));
    if (activityDiff !== 0) return activityDiff;
  } else if (aTop || bTop) {
    return aTop ? -1 : 1;
  }
  if (Boolean(a.project.pinned) !== Boolean(b.project.pinned)) {
    return a.project.pinned ? -1 : 1;
  }
  return a.index - b.index;
}

/**
 * Guarantees every item in `items` appears in exactly ONE bucket:
 * a single matching project bucket, `crossProjectItems`, `noProjectItems` (direct projectless),
 * or `unlinkedBotItems` (Bot-owned sessions with no linked project).
 */
export function groupSessionCenterByProject<TProject extends SessionCenterProjectLike>(input: {
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly projects: ReadonlyArray<TProject>;
  readonly hasActiveFilter?: boolean | undefined;
  readonly query?: string | undefined;
}): SessionCenterProjectGroupingResult<TProject> {
  const { items, projects, hasActiveFilter = false } = input;
  const normalizedQuery = (input.query ?? "").trim().toLowerCase();
  const hasQuery = normalizedQuery.length > 0;

  const eligibleProjects = projects.filter(
    (project) => !project.archived && !project.isScratch && !isInternalBotvisProject(project),
  );
  const titleCounts = new Map<string, number>();
  for (const project of eligibleProjects) {
    const key = project.name.trim().toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }
  const duplicateTitleKeys = new Set<string>();
  for (const project of eligibleProjects) {
    const key = project.name.trim().toLowerCase();
    if ((titleCounts.get(key) ?? 0) > 1) {
      duplicateTitleKeys.add(project.projectKey);
    }
  }

  const projectByKey = new Map<string, TProject>();
  for (const project of eligibleProjects) {
    projectByKey.set(project.projectKey, project);
  }

  const itemsByProjectKey = new Map<string, SessionCenterItem[]>();
  const crossProjectItems: SessionCenterItem[] = [];
  const noProjectItems: SessionCenterItem[] = [];
  const unlinkedBotItems: SessionCenterItem[] = [];

  for (const item of items) {
    if (item.isCrossProject || item.linkedProjectKeys.length > 1) {
      crossProjectItems.push(item);
      continue;
    }
    const targetProjectKey = item.projectKey ?? item.linkedProjectKeys[0] ?? null;
    if (targetProjectKey && projectByKey.has(targetProjectKey)) {
      const list = itemsByProjectKey.get(targetProjectKey);
      if (list) {
        list.push(item);
      } else {
        itemsByProjectKey.set(targetProjectKey, [item]);
      }
      continue;
    }
    if (item.botId) {
      unlinkedBotItems.push(item);
    } else {
      noProjectItems.push(item);
    }
  }

  const indexedProjectBuckets: Array<{
    readonly bucket: SessionCenterProjectBucket<TProject>;
    readonly index: number;
  }> = [];
  const emptyProjects: TProject[] = [];

  for (let index = 0; index < eligibleProjects.length; index += 1) {
    const project = eligibleProjects[index]!;
    const bucketItems = itemsByProjectKey.get(project.projectKey) ?? [];
    if (bucketItems.length > 0) {
      bucketItems.sort(sortProjectBucketItemsStable);
      indexedProjectBuckets.push({
        index,
        bucket: {
          kind: "project",
          projectKey: project.projectKey,
          project,
          items: bucketItems,
          isDuplicateTitle: duplicateTitleKeys.has(project.projectKey),
        },
      });
      continue;
    }

    const nameMatchesQuery =
      hasQuery &&
      (project.name.toLowerCase().includes(normalizedQuery) ||
        (project.path?.toLowerCase().includes(normalizedQuery) ?? false));

    if (nameMatchesQuery) {
      // Search directly surfaces matching empty projects.
      indexedProjectBuckets.push({
        index,
        bucket: {
          kind: "project",
          projectKey: project.projectKey,
          project,
          items: [],
          isDuplicateTitle: duplicateTitleKeys.has(project.projectKey),
        },
      });
    } else if (!hasActiveFilter && !hasQuery) {
      emptyProjects.push(project);
    }
  }

  indexedProjectBuckets.sort((a, b) =>
    compareProjectBucketPriority(
      { items: a.bucket.items, project: a.bucket.project, index: a.index },
      { items: b.bucket.items, project: b.bucket.project, index: b.index },
    ),
  );
  const projectBuckets = indexedProjectBuckets.map((entry) => entry.bucket);

  crossProjectItems.sort(sortProjectBucketItemsStable);
  noProjectItems.sort(sortProjectBucketItemsStable);
  unlinkedBotItems.sort(sortProjectBucketItemsStable);

  return {
    projectBuckets,
    crossProjectItems,
    noProjectItems,
    unlinkedBotItems,
    emptyProjects,
    duplicateTitleKeys,
  };
}

export interface SessionCenterBotScopedProject<
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly projectKey: string;
  readonly project: TProject;
  /** Sessions strictly owned by this Bot in this project (`item.botId === bot.id`). */
  readonly items: ReadonlyArray<SessionCenterItem>;
  /** Total sessions across all Bots + direct threads in this project. */
  readonly totalProjectSessionCount: number;
  readonly isDuplicateTitle: boolean;
}

export interface SessionCenterBotBucket<
  TBot extends SessionCenterBotLike = SessionCenterBotLike,
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly botId: string;
  readonly bot: TBot;
  readonly isPinned: boolean;
  readonly directItems: ReadonlyArray<SessionCenterItem>;
  readonly crossProjectItems: ReadonlyArray<SessionCenterItem>;
  readonly scopedProjects: ReadonlyArray<SessionCenterBotScopedProject<TProject>>;
  readonly totalMatchedCount: number;
}

export interface SessionCenterBotGroupNode<
  TBot extends SessionCenterBotLike = SessionCenterBotLike,
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly group: SessionCenterBotGroupLike;
  readonly depth: 1 | 2;
  readonly bots: ReadonlyArray<SessionCenterBotBucket<TBot, TProject>>;
  readonly children: ReadonlyArray<SessionCenterBotGroupNode<TBot, TProject>>;
  readonly totalMatchedCount: number;
}

export interface SessionCenterDirectProjectBucket<
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly projectKey: string | null;
  readonly project: TProject | null;
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly isDuplicateTitle: boolean;
}

export interface SessionCenterBotGroupingResult<
  TBot extends SessionCenterBotLike = SessionCenterBotLike,
  TProject extends SessionCenterProjectLike = SessionCenterProjectLike,
> {
  readonly pinnedBots: ReadonlyArray<SessionCenterBotBucket<TBot, TProject>>;
  readonly groupNodes: ReadonlyArray<SessionCenterBotGroupNode<TBot, TProject>>;
  readonly ungroupedBots: ReadonlyArray<SessionCenterBotBucket<TBot, TProject>>;
  readonly directProjectGroups: ReadonlyArray<SessionCenterDirectProjectBucket<TProject>>;
  readonly duplicateTitleKeys: ReadonlySet<string>;
}

/**
 * Compresses deep folder paths to keep the project name readable inside narrow sidebars.
 */
export function compressBreadcrumbPath(
  rawPath: string | null | undefined,
  maxSegments = 3,
): string {
  if (!rawPath) return "";
  const trimmed = rawPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!trimmed) return "";
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length <= maxSegments) return segments.join(" / ");
  return `${segments[0]} / … / ${segments.slice(-(maxSegments - 1)).join(" / ")}`;
}

/**
 * Guarantees every item in `items` appears in exactly ONE place across all Bots and
 * `directProjectGroups`. Projects shared by multiple Bots appear as directories under
 * each managing Bot, while each Bot only displays sessions where `item.botId === bot.id`.
 */
export function groupSessionCenterByBot<
  TBot extends SessionCenterBotLike,
  TProject extends SessionCenterProjectLike,
>(input: {
  readonly items: ReadonlyArray<SessionCenterItem>;
  readonly bots: ReadonlyArray<TBot>;
  readonly botLayout?: SessionCenterBotLayoutLike | null | undefined;
  readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
  readonly projects: ReadonlyArray<TProject>;
  readonly hasActiveFilter?: boolean | undefined;
  readonly query?: string | undefined;
}): SessionCenterBotGroupingResult<TBot, TProject> {
  const { items, bots, projects, hasActiveFilter = false } = input;
  const botLayout: SessionCenterBotLayoutLike = input.botLayout ?? {
    groups: [],
    botGroupById: {},
    botOrder: [],
  };
  const pinnedBotIds = input.pinnedBotIds ?? [];
  const pinnedSet = new Set(pinnedBotIds);
  const normalizedQuery = (input.query ?? "").trim().toLowerCase();
  const hasQuery = normalizedQuery.length > 0;
  const pruning = hasActiveFilter || hasQuery;

  const enabledBots = bots.filter((bot) => bot.enabled !== false);
  const eligibleProjects = projects.filter(
    (project) => !project.archived && !project.isScratch && !isInternalBotvisProject(project),
  );
  const projectByKey = new Map<string, TProject>();
  const titleCounts = new Map<string, number>();
  for (const project of eligibleProjects) {
    projectByKey.set(project.projectKey, project);
    const key = project.name.trim().toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }
  const duplicateTitleKeys = new Set<string>();
  for (const project of eligibleProjects) {
    const key = project.name.trim().toLowerCase();
    if ((titleCounts.get(key) ?? 0) > 1) {
      duplicateTitleKeys.add(project.projectKey);
    }
  }

  // Track total item counts per project across ALL owners for "查看该项目全部 N 条".
  const totalProjectCounts = new Map<string, number>();
  for (const item of items) {
    if (item.isCrossProject || item.linkedProjectKeys.length > 1) {
      continue;
    }
    const pk = item.projectKey ?? item.linkedProjectKeys[0] ?? null;
    if (pk) {
      totalProjectCounts.set(pk, (totalProjectCounts.get(pk) ?? 0) + 1);
    }
  }

  const botIds = new Set(enabledBots.map((bot) => bot.id));
  const itemsByBotId = new Map<string, SessionCenterItem[]>();
  const directProjectItems: SessionCenterItem[] = [];

  for (const item of items) {
    if (item.botId && botIds.has(item.botId)) {
      const list = itemsByBotId.get(item.botId);
      if (list) {
        list.push(item);
      } else {
        itemsByBotId.set(item.botId, [item]);
      }
    } else {
      directProjectItems.push(item);
    }
  }

  const buildBotBucket = (bot: TBot): SessionCenterBotBucket<TBot, TProject> | null => {
    const botItems = itemsByBotId.get(bot.id) ?? [];
    const directItems: SessionCenterItem[] = [];
    const crossProjectItems: SessionCenterItem[] = [];
    const byProject = new Map<string, SessionCenterItem[]>();

    for (const item of botItems) {
      if (item.isCrossProject || item.linkedProjectKeys.length > 1) {
        crossProjectItems.push(item);
        continue;
      }
      const pk = item.projectKey ?? item.linkedProjectKeys[0] ?? null;
      if (pk && projectByKey.has(pk)) {
        const list = byProject.get(pk);
        if (list) {
          list.push(item);
        } else {
          byProject.set(pk, [item]);
        }
        continue;
      }
      directItems.push(item);
    }

    const scopedList = resolveBotScopedProjects(bot, eligibleProjects);
    const seenProjectKeys = new Set<string>();
    const scopedProjects: SessionCenterBotScopedProject<TProject>[] = [];

    for (const project of scopedList) {
      seenProjectKeys.add(project.projectKey);
      const owned = byProject.get(project.projectKey) ?? [];
      const projectNameMatches =
        hasQuery &&
        (project.name.toLowerCase().includes(normalizedQuery) ||
          (project.path?.toLowerCase().includes(normalizedQuery) ?? false));
      if (pruning && owned.length === 0 && !projectNameMatches) {
        continue;
      }
      owned.sort(sortProjectBucketItemsStable);
      scopedProjects.push({
        projectKey: project.projectKey,
        project,
        items: owned,
        totalProjectSessionCount: totalProjectCounts.get(project.projectKey) ?? owned.length,
        isDuplicateTitle: duplicateTitleKeys.has(project.projectKey),
      });
    }

    // Include any project that has explicit Bot-owned items even if outside current scope filter.
    for (const [pk, owned] of byProject) {
      if (seenProjectKeys.has(pk)) continue;
      const project = projectByKey.get(pk);
      if (!project) continue;
      owned.sort(sortProjectBucketItemsStable);
      scopedProjects.push({
        projectKey: pk,
        project,
        items: owned,
        totalProjectSessionCount: totalProjectCounts.get(pk) ?? owned.length,
        isDuplicateTitle: duplicateTitleKeys.has(pk),
      });
    }

    const sortedScopedProjects = scopedProjects
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) =>
        compareProjectBucketPriority(
          { items: a.entry.items, project: a.entry.project, index: a.index },
          { items: b.entry.items, project: b.entry.project, index: b.index },
        ),
      )
      .map(({ entry }) => entry);

    directItems.sort(sortByStatusThenActivityDesc);
    crossProjectItems.sort(sortByStatusThenActivityDesc);
    const totalMatchedCount =
      directItems.length +
      crossProjectItems.length +
      sortedScopedProjects.reduce((sum, entry) => sum + entry.items.length, 0);

    const botNameMatches = hasQuery && bot.name.toLowerCase().includes(normalizedQuery);
    if (
      pruning &&
      totalMatchedCount === 0 &&
      !botNameMatches &&
      sortedScopedProjects.length === 0
    ) {
      return null;
    }

    return {
      botId: bot.id,
      bot,
      isPinned: pinnedSet.has(bot.id),
      directItems,
      crossProjectItems,
      scopedProjects: sortedScopedProjects,
      totalMatchedCount,
    };
  };

  const orderIndexById = new Map<string, number>();
  botLayout.botOrder.forEach((id, index) => orderIndexById.set(id, index));

  const compareBots = (a: TBot, b: TBot): number => {
    const aIdx = orderIndexById.get(a.id);
    const bIdx = orderIndexById.get(b.id);
    if (aIdx !== undefined && bIdx !== undefined) return aIdx - bIdx;
    if (aIdx !== undefined) return -1;
    if (bIdx !== undefined) return 1;
    return 0;
  };

  const pinnedBotMap = new Map<string, TBot>();
  const restBots: TBot[] = [];
  for (const bot of enabledBots) {
    if (pinnedSet.has(bot.id)) {
      pinnedBotMap.set(bot.id, bot);
    } else {
      restBots.push(bot);
    }
  }
  restBots.sort(compareBots);

  const pinnedBots: SessionCenterBotBucket<TBot, TProject>[] = [];
  for (const id of pinnedBotIds) {
    const bot = pinnedBotMap.get(id);
    if (!bot) continue;
    const bucket = buildBotBucket(bot);
    if (bucket) pinnedBots.push(bucket);
  }
  for (const [id, bot] of pinnedBotMap) {
    if (pinnedBotIds.includes(id)) continue;
    const bucket = buildBotBucket(bot);
    if (bucket) pinnedBots.push(bucket);
  }

  const validGroupIds = new Set(botLayout.groups.map((group) => group.id));
  const botsByGroupId = new Map<string, SessionCenterBotBucket<TBot, TProject>[]>();
  const ungroupedBots: SessionCenterBotBucket<TBot, TProject>[] = [];

  for (const bot of restBots) {
    const bucket = buildBotBucket(bot);
    if (!bucket) continue;
    const groupId = botLayout.botGroupById[bot.id];
    if (groupId && validGroupIds.has(groupId)) {
      const list = botsByGroupId.get(groupId);
      if (list) {
        list.push(bucket);
      } else {
        botsByGroupId.set(groupId, [bucket]);
      }
    } else {
      ungroupedBots.push(bucket);
    }
  }

  const childGroupsByParent = new Map<string, SessionCenterBotGroupLike[]>();
  const level1Groups: SessionCenterBotGroupLike[] = [];
  for (const group of botLayout.groups) {
    if (group.parentId === null) {
      level1Groups.push(group);
    } else if (validGroupIds.has(group.parentId)) {
      const list = childGroupsByParent.get(group.parentId);
      if (list) {
        list.push(group);
      } else {
        childGroupsByParent.set(group.parentId, [group]);
      }
    } else {
      level1Groups.push(group);
    }
  }

  const buildGroupNode = (
    group: SessionCenterBotGroupLike,
    depth: 1 | 2,
  ): SessionCenterBotGroupNode<TBot, TProject> | null => {
    const direct = botsByGroupId.get(group.id) ?? [];
    const children: SessionCenterBotGroupNode<TBot, TProject>[] = [];
    if (depth === 1) {
      for (const child of childGroupsByParent.get(group.id) ?? []) {
        const node = buildGroupNode(child, 2);
        if (node) children.push(node);
      }
    }
    const totalMatchedCount =
      direct.reduce((sum, bucket) => sum + bucket.totalMatchedCount, 0) +
      children.reduce((sum, child) => sum + child.totalMatchedCount, 0);
    if (pruning && direct.length === 0 && children.length === 0) {
      return null;
    }
    return {
      group,
      depth,
      bots: direct,
      children,
      totalMatchedCount,
    };
  };

  const groupNodes: SessionCenterBotGroupNode<TBot, TProject>[] = [];
  for (const group of level1Groups) {
    const node = buildGroupNode(group, 1);
    if (node) groupNodes.push(node);
  }

  // Group all botless items (`directProjectItems`) by project key.
  const directByProjectKey = new Map<string | null, SessionCenterItem[]>();
  for (const item of directProjectItems) {
    const pk =
      item.isCrossProject || item.linkedProjectKeys.length > 1
        ? null
        : (item.projectKey ?? item.linkedProjectKeys[0] ?? null);
    const key = pk && projectByKey.has(pk) ? pk : null;
    const list = directByProjectKey.get(key);
    if (list) {
      list.push(item);
    } else {
      directByProjectKey.set(key, [item]);
    }
  }

  const directProjectGroups: SessionCenterDirectProjectBucket<TProject>[] = [];
  for (const [pk, list] of directByProjectKey) {
    list.sort(sortProjectBucketItemsStable);
    const project = pk ? (projectByKey.get(pk) ?? null) : null;
    directProjectGroups.push({
      projectKey: pk,
      project,
      items: list,
      isDuplicateTitle: pk ? duplicateTitleKeys.has(pk) : false,
    });
  }
  directProjectGroups.sort((a, b) => {
    if (a.project === null && b.project !== null) return 1;
    if (a.project !== null && b.project === null) return -1;
    if (a.project !== null && b.project !== null) {
      const stableCmp = compareStableProjectOrder(
        {
          hasPriority: a.items.some(isSessionCenterBucketPriorityItem),
          name: a.project.name,
          key: a.project.projectKey,
          archived: a.project.archived,
        },
        {
          hasPriority: b.items.some(isSessionCenterBucketPriorityItem),
          name: b.project.name,
          key: b.project.projectKey,
          archived: b.project.archived,
        },
      );
      if (stableCmp !== 0) return stableCmp;
    }
    return compareIsoDesc(latestActivityIso(a.items), latestActivityIso(b.items));
  });

  return {
    pinnedBots,
    groupNodes,
    ungroupedBots,
    directProjectGroups,
    duplicateTitleKeys,
  };
}

export interface SessionCenterFoldedScheduleHistoryGroup {
  readonly kind: "schedule-history-group";
  readonly key: string;
  readonly environmentId: string | null;
  readonly scheduleId: string;
  readonly scheduleName: string;
  readonly runs: ReadonlyArray<SessionCenterItem>;
  readonly latestRun: SessionCenterItem;
  readonly runCount: number;
}

export type SessionCenterHistoryEntry =
  | { readonly kind: "item"; readonly item: SessionCenterItem }
  | SessionCenterFoldedScheduleHistoryGroup;

/**
 * Collapses multiple completed/historical runs of the same `(environmentId, scheduleId)`
 * into an expandable group while keeping active, waiting, and pending-confirmation runs
 * uncollapsed so unresolved requests are never hidden behind a newer run.
 */
export function foldScheduleRunsForHistory(
  items: ReadonlyArray<SessionCenterItem>,
): SessionCenterHistoryEntry[] {
  const foldableByKey = new Map<string, SessionCenterItem[]>();
  const standalone: SessionCenterItem[] = [];

  for (const item of items) {
    const canFold =
      item.sourceKind === "schedule" &&
      Boolean(item.scheduleId) &&
      item.status !== "attention" &&
      item.status !== "running" &&
      item.status !== "waiting" &&
      item.pendingActionCount <= 0;

    if (!canFold || !item.scheduleId) {
      standalone.push(item);
      continue;
    }

    const key = `${item.environmentId ?? ""}:${item.scheduleId}`;
    const list = foldableByKey.get(key);
    if (list) {
      list.push(item);
    } else {
      foldableByKey.set(key, [item]);
    }
  }

  const entries: SessionCenterHistoryEntry[] = standalone.map((item) => ({
    kind: "item",
    item,
  }));

  for (const [key, runs] of foldableByKey) {
    runs.sort(sortByActivityDesc);
    if (runs.length === 1) {
      entries.push({ kind: "item", item: runs[0]! });
      continue;
    }
    const latestRun = runs[0]!;
    entries.push({
      kind: "schedule-history-group",
      key: `sched-group:${key}`,
      environmentId: latestRun.environmentId,
      scheduleId: latestRun.scheduleId!,
      scheduleName: latestRun.scheduleName ?? latestRun.title,
      runs,
      latestRun,
      runCount: runs.length,
    });
  }

  entries.sort((a, b) => {
    const aIso = a.kind === "item" ? a.item.lastActivityAt : a.latestRun.lastActivityAt;
    const bIso = b.kind === "item" ? b.item.lastActivityAt : b.latestRun.lastActivityAt;
    const diff = compareIsoDesc(aIso, bIso);
    if (diff !== 0) return diff;
    const aId = a.kind === "item" ? a.item.id : a.key;
    const bId = b.kind === "item" ? b.item.id : b.key;
    return aId.localeCompare(bId);
  });

  return entries;
}

export type AllSessionsStatusFilter = "all" | SessionCenterStatusKind;
export type AllSessionsSourceFilter = SessionCenterSourceFilter;
export type AllSessionsOwnerFilter = "all" | SessionCenterOwnerKind;
export type AllSessionsProjectScope = "all" | "cross" | "none";
export type AllSessionsTimeRange = "all" | "1d" | "3d" | "7d" | "30d";
export type AllSessionsSortBy = "activity_desc" | "activity_asc" | "visited_desc" | "title_asc";
export type AllSessionsArchiveMode = "active" | "all" | "archived";

export interface AllSessionsQueryFilter {
  readonly query?: string | undefined;
  readonly status?: AllSessionsStatusFilter | undefined;
  readonly source?: AllSessionsSourceFilter | undefined;
  readonly owner?: AllSessionsOwnerFilter | undefined;
  readonly projectScope?: AllSessionsProjectScope | undefined;
  readonly environmentId?: string | null | undefined;
  readonly projectKey?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly botId?: string | null | undefined;
  readonly timeRange?: AllSessionsTimeRange | undefined;
  readonly archiveMode?: AllSessionsArchiveMode | undefined;
  readonly sortBy?: AllSessionsSortBy | undefined;
  readonly nowMs?: number | undefined;
}

export interface AllSessionsStatusCounts {
  readonly all: number;
  readonly attention: number;
  readonly running: number;
  readonly unread: number;
  readonly waiting: number;
  readonly idle: number;
}

export interface AllSessionsPageResult<TItem extends SessionCenterItem = SessionCenterItem> {
  readonly items: ReadonlyArray<TItem>;
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly hasPrevPage: boolean;
  readonly hasNextPage: boolean;
  readonly counts: AllSessionsStatusCounts;
}

function allSessionsTimeRangeDays(range: AllSessionsTimeRange | undefined): number | null {
  switch (range) {
    case "1d":
      return 1;
    case "3d":
      return 3;
    case "7d":
      return 7;
    case "30d":
      return 30;
    default:
      return null;
  }
}

function matchesAllSessionsQuery(item: SessionCenterItem, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (matchesSessionCenterQuery(item, query)) return true;
  if (item.errorText && item.errorText.toLowerCase().includes(query)) return true;
  return false;
}

function compareAllSessions(
  a: SessionCenterItem,
  b: SessionCenterItem,
  sortBy: AllSessionsSortBy,
): number {
  switch (sortBy) {
    case "activity_asc": {
      const diff = compareIsoDesc(b.lastActivityAt, a.lastActivityAt);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    }
    case "visited_desc":
      return sortByVisitedDesc(a, b);
    case "title_asc": {
      const diff = a.title.localeCompare(b.title);
      return diff !== 0 ? diff : sortByActivityDesc(a, b);
    }
    case "activity_desc":
    default:
      return sortByActivityDesc(a, b);
  }
}

/**
 * Multi-dimensional filter, sort, status-count aggregation, and pagination engine shared by
 * PC Web/Desktop (`/sessions` tab) and Mobile All Sessions views.
 */
export function queryAllSessionsPage<TItem extends SessionCenterItem>(
  items: ReadonlyArray<TItem>,
  filter: AllSessionsQueryFilter = {},
  pagination: {
    readonly page?: number | undefined;
    readonly pageSize?: number | undefined;
  } = {},
): AllSessionsPageResult<TItem> {
  const archiveMode: AllSessionsArchiveMode = filter.archiveMode ?? "active";
  const statusFilter: AllSessionsStatusFilter = filter.status ?? "all";
  const sourceFilter: AllSessionsSourceFilter = filter.source ?? "all";
  const ownerFilter: AllSessionsOwnerFilter = filter.owner ?? "all";
  const projectScope: AllSessionsProjectScope = filter.projectScope ?? "all";
  const environmentId = filter.environmentId?.trim() || null;
  const projectKey = filter.projectKey?.trim() || null;
  const projectId = filter.projectId?.trim() || null;
  const botId = filter.botId?.trim() || null;
  const query = filter.query?.trim() ?? "";
  const sortBy: AllSessionsSortBy = filter.sortBy ?? "activity_desc";
  const rangeDays = allSessionsTimeRangeDays(filter.timeRange);
  const nowMs = filter.nowMs ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
  const cutoffMs = rangeDays !== null ? nowMs - rangeDays * 24 * 60 * 60 * 1000 : null;

  const baseMatched: TItem[] = [];
  let attention = 0;
  let running = 0;
  let unread = 0;
  let waiting = 0;
  let idle = 0;

  for (const item of items) {
    if (item.isParentSummaryOnly && item.status !== "attention") continue;
    if (archiveMode === "active" && item.isArchived) continue;
    if (archiveMode === "archived" && !item.isArchived) continue;
    if (environmentId && item.environmentId !== environmentId) continue;
    if (projectScope === "cross") {
      if (!item.isCrossProject && item.linkedProjectKeys.length <= 1) continue;
    } else if (projectScope === "none") {
      if (item.isCrossProject || item.projectKey !== null || item.linkedProjectKeys.length > 0) {
        continue;
      }
    }
    if (projectKey) {
      const matchesProjectKey =
        item.projectKey === projectKey || item.linkedProjectKeys.includes(projectKey);
      if (!matchesProjectKey) continue;
    }
    if (projectId) {
      const matchesProjectId =
        item.projectId === projectId ||
        (item.projectKey !== null && item.projectKey.endsWith(`:${projectId}`)) ||
        item.linkedProjectKeys.some((key) => key.endsWith(`:${projectId}`));
      if (!matchesProjectId) continue;
    }
    if (botId && item.botId !== botId) continue;
    if (sourceFilter !== "all" && item.sourceKind !== sourceFilter) continue;
    if (ownerFilter !== "all" && item.ownerKind !== ownerFilter) continue;
    if (cutoffMs !== null) {
      const activityMs = parseMs(item.lastActivityAt);
      if (Number.isFinite(activityMs) && activityMs < cutoffMs) continue;
    }
    if (query && !matchesAllSessionsQuery(item, query)) continue;

    const effectiveStatus: SessionCenterStatusKind =
      item.status === "unread" && item.isSilent ? "idle" : item.status;
    if (effectiveStatus === "attention") attention += 1;
    else if (effectiveStatus === "running") running += 1;
    else if (effectiveStatus === "unread") unread += 1;
    else if (effectiveStatus === "waiting") waiting += 1;
    else idle += 1;

    if (statusFilter !== "all" && effectiveStatus !== statusFilter) continue;
    baseMatched.push(item);
  }

  baseMatched.sort((a, b) => compareAllSessions(a, b, sortBy));

  const pageSize = Math.max(1, Math.floor(pagination.pageSize ?? ALL_SESSIONS_DEFAULT_PAGE_SIZE));
  const totalItems = baseMatched.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const requestedPage = Math.max(1, Math.floor(pagination.page ?? 1));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;
  const pageItems = baseMatched.slice(offset, offset + pageSize);

  return {
    items: pageItems,
    page,
    pageSize,
    totalItems,
    totalPages,
    startIndex: totalItems === 0 ? 0 : offset + 1,
    endIndex: totalItems === 0 ? 0 : offset + pageItems.length,
    hasPrevPage: page > 1,
    hasNextPage: page < totalPages,
    counts: {
      all: attention + running + unread + waiting + idle,
      attention,
      running,
      unread,
      waiting,
      idle,
    },
  };
}

export type PaginationToken = number | "ellipsis-left" | "ellipsis-right";

/**
 * Generates compact page number controls with ellipses (e.g. `[1, 'ellipsis-left', 4, 5, 6, 'ellipsis-right', 20]`).
 */
export function buildPaginationRange(
  currentPage: number,
  totalPages: number,
  siblingCount = 1,
): ReadonlyArray<PaginationToken> {
  if (totalPages <= 1) return [1];
  const clamped = Math.max(1, Math.min(currentPage, totalPages));
  const maxVisible = siblingCount * 2 + 5;
  if (totalPages <= maxVisible) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const leftSibling = Math.max(clamped - siblingCount, 2);
  const rightSibling = Math.min(clamped + siblingCount, totalPages - 1);
  const showLeftEllipsis = leftSibling > 2;
  const showRightEllipsis = rightSibling < totalPages - 1;

  const tokens: PaginationToken[] = [1];
  if (showLeftEllipsis) {
    tokens.push("ellipsis-left");
  } else {
    for (let p = 2; p < leftSibling; p += 1) tokens.push(p);
  }

  for (let p = leftSibling; p <= rightSibling; p += 1) {
    tokens.push(p);
  }

  if (showRightEllipsis) {
    tokens.push("ellipsis-right");
  } else {
    for (let p = rightSibling + 1; p < totalPages; p += 1) tokens.push(p);
  }

  tokens.push(totalPages);
  return tokens;
}

export type SessionCenterBotReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | { readonly mode: "unread"; readonly targetCompletedAt: string };

/**
 * Finds the most recently active non-archived, non-silent, non-schedule conversation ID
 * per Bot so unread fallbacks for never-read Bots never inflate across historical chats.
 */
export function buildLatestBotConversationIdMap(
  conversations: ReadonlyArray<{
    readonly id: string;
    readonly botId?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
    readonly silent?: boolean | undefined;
    readonly lastMessageAt?: string | null | undefined;
    readonly updatedAt?: string | null | undefined;
    readonly createdAt?: string | null | undefined;
  }>,
  options?: {
    readonly silentConversationIds?: ReadonlySet<string> | undefined;
  },
): ReadonlyMap<string, string> {
  const bestByBotId = new Map<string, { readonly id: string; readonly ms: number }>();
  for (const conv of conversations) {
    if (!conv.botId || conv.archivedAt) continue;
    if (conv.id.startsWith("conv_sched_")) continue;
    if (conv.silent === true || options?.silentConversationIds?.has(conv.id)) continue;
    let ms = 0;
    for (const iso of [conv.lastMessageAt, conv.updatedAt, conv.createdAt]) {
      const parsed = parseMs(iso);
      if (Number.isFinite(parsed)) {
        ms = parsed;
        break;
      }
    }
    const prev = bestByBotId.get(conv.botId);
    if (!prev || ms > prev.ms) {
      bestByBotId.set(conv.botId, { id: conv.id, ms });
    }
  }
  return new Map(Array.from(bestByBotId.entries(), ([botId, entry]) => [botId, entry.id] as const));
}

/**
 * Resolves whether a non-active, non-silent Bot conversation is unread in Session Center.
 * Shared by PC and mobile so Bot-level read watermarks (`bot.lastReadAt` and local overrides)
 * stay aligned with thread-level `lastVisitedAt` and never inflate historical conversations.
 */
export function isSessionCenterBotConversationUnread(input: {
  readonly completedAt: string | null | undefined;
  readonly completedStatus?: string | null | undefined;
  readonly threadLastVisitedAt?: string | null | undefined;
  readonly localThreadVisitedAt?: string | null | undefined;
  readonly botLastReadAt?: string | null | undefined;
  readonly botLocalReadOverride?: SessionCenterBotReadOverride | null | undefined;
  readonly botCompletionUnread: boolean;
  readonly isLatestBotConversation: boolean;
}): boolean {
  const { completedAt, completedStatus, botLocalReadOverride, isLatestBotConversation } = input;
  if (!completedAt) return false;
  if (
    completedStatus === "interrupted" ||
    completedStatus === "cancelled" ||
    completedStatus === "failed"
  ) {
    return false;
  }
  const completedMs = parseMs(completedAt);
  if (!Number.isFinite(completedMs)) return false;

  if (
    botLocalReadOverride?.mode === "unread" &&
    isLatestBotConversation &&
    botLocalReadOverride.targetCompletedAt === completedAt
  ) {
    return true;
  }

  const threadReadCandidates = [input.threadLastVisitedAt, input.localThreadVisitedAt];
  let latestThreadReadMs = Number.NaN;
  for (const iso of threadReadCandidates) {
    const ms = parseMs(iso);
    if (Number.isFinite(ms) && (!Number.isFinite(latestThreadReadMs) || ms > latestThreadReadMs)) {
      latestThreadReadMs = ms;
    }
  }

  // Non-latest Bot conversations that already carry their own host-thread visit
  // watermark must track unread independently so chatting in another conversation
  // of the same Bot (which advances botLastReadAt) never wipes sibling unread items.
  // Explicit Bot-wide "Mark all read" also updates every conversation's host thread.
  if (!isLatestBotConversation && Number.isFinite(latestThreadReadMs)) {
    return completedMs > latestThreadReadMs;
  }

  const readCandidates = [
    input.threadLastVisitedAt,
    input.localThreadVisitedAt,
    input.botLastReadAt,
    botLocalReadOverride?.mode === "read" ? botLocalReadOverride.readAt : null,
  ];
  let latestReadMs = Number.NaN;
  for (const iso of readCandidates) {
    const ms = parseMs(iso);
    if (Number.isFinite(ms) && (!Number.isFinite(latestReadMs) || ms > latestReadMs)) {
      latestReadMs = ms;
    }
  }

  if (Number.isFinite(latestReadMs)) {
    return completedMs > latestReadMs;
  }

  return isLatestBotConversation && input.botCompletionUnread;
}

export interface BotUnreadCountThreadLike {
  readonly environmentId: string;
  readonly id: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly updatedAt?: string | null | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingSubagentRequest?: unknown;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly lineage?:
    | {
        readonly relationshipToParent?: string | null | undefined;
        readonly sideChat?: boolean | undefined;
      }
    | null
    | undefined;
  readonly runtime?:
    | {
        readonly status?: string | null | undefined;
      }
    | null
    | undefined;
  readonly latestRun?:
    | {
        readonly completedAt?: string | null | undefined;
        readonly status?: string | null | undefined;
      }
    | null
    | undefined;
}

export interface BotUnreadCountBotLike {
  readonly id: string;
  readonly enabled?: boolean | undefined;
  readonly running: number;
  readonly waiting: number;
  readonly pendingConfirmations?: number | undefined;
  readonly lastCompletedAt?: string | null | undefined;
  readonly lastReadAt?: string | null | undefined;
  readonly hasUnreadCompletion?: boolean | undefined;
}

export interface BotUnreadCountConversationLike {
  readonly id: string;
  readonly botId?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly silent?: boolean | undefined;
  readonly lastMessageAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly createdAt?: string | null | undefined;
}

function isBotUnreadFallbackActive(
  bot: BotUnreadCountBotLike,
  localOverride?: SessionCenterBotReadOverride | null,
): boolean {
  if (
    bot.running > 0 ||
    bot.waiting > 0 ||
    (bot.pendingConfirmations ?? 0) > 0 ||
    !bot.lastCompletedAt
  ) {
    return false;
  }
  const completedMs = parseMs(bot.lastCompletedAt);
  if (!Number.isFinite(completedMs)) return false;
  if (localOverride) {
    if (localOverride.mode === "unread") {
      if (localOverride.targetCompletedAt === bot.lastCompletedAt) {
        return true;
      }
    } else {
      const overrideMs = parseMs(localOverride.readAt);
      const serverReadMs = parseMs(bot.lastReadAt);
      const effectiveMs = Math.max(
        Number.isFinite(overrideMs) ? overrideMs : -Infinity,
        Number.isFinite(serverReadMs) ? serverReadMs : -Infinity,
      );
      if (effectiveMs === -Infinity) return true;
      return completedMs > effectiveMs;
    }
  }
  if (typeof bot.hasUnreadCompletion === "boolean") {
    return bot.hasUnreadCompletion;
  }
  if (!bot.lastReadAt) {
    return true;
  }
  const readMs = parseMs(bot.lastReadAt);
  return !Number.isFinite(readMs) ? true : completedMs > readMs;
}

function isHostThreadActiveForUnread(thread: BotUnreadCountThreadLike): boolean {
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
  ) {
    return true;
  }
  const status = thread.runtime?.status ?? null;
  return (
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "queued" ||
    status === "waiting"
  );
}

/**
 * Counts unread conversations per Bot using Session Center watermark rules, falling back to
 * Bot-level `hasUnreadCompletion` when host thread shells have not loaded yet.
 */
export function collectUnreadConversationCountByBotId<
  TThread extends BotUnreadCountThreadLike,
>(input: {
  readonly bots: ReadonlyArray<BotUnreadCountBotLike>;
  readonly conversations: ReadonlyArray<BotUnreadCountConversationLike>;
  readonly threads: ReadonlyArray<TThread>;
  readonly extractConversationId: (thread: TThread) => string | null;
  readonly localThreadVisitedAtByKey?: Readonly<Record<string, string>> | undefined;
  readonly localBotReadState?:
    | Readonly<Record<string, SessionCenterBotReadOverride | undefined>>
    | undefined;
  readonly silentConversationIds?: ReadonlySet<string> | undefined;
}): ReadonlyMap<string, number> {
  const {
    bots,
    conversations,
    threads,
    extractConversationId,
    localThreadVisitedAtByKey,
    localBotReadState,
    silentConversationIds,
  } = input;

  const unreadCountByBotId = new Map<string, number>();
  if (bots.length === 0) {
    return unreadCountByBotId;
  }

  const bestThreadByConvId = new Map<string, TThread>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.lineage?.relationshipToParent === "subagent" ||
      thread.lineage?.sideChat === true
    ) {
      continue;
    }
    const convId = extractConversationId(thread);
    if (!convId) continue;
    const prev = bestThreadByConvId.get(convId);
    if (!prev || (parseMs(thread.updatedAt) || 0) > (parseMs(prev.updatedAt) || 0)) {
      bestThreadByConvId.set(convId, thread);
    }
  }

  const latestBotConvIdByBotId = buildLatestBotConversationIdMap(conversations, {
    silentConversationIds,
  });
  const convsByBotId = new Map<string, BotUnreadCountConversationLike[]>();
  for (const conv of conversations) {
    if (!conv.botId || conv.archivedAt) continue;
    if (conv.id.startsWith("conv_sched_")) continue;
    if (conv.silent === true || silentConversationIds?.has(conv.id)) continue;
    const list = convsByBotId.get(conv.botId);
    if (list) list.push(conv);
    else convsByBotId.set(conv.botId, [conv]);
  }

  for (const bot of bots) {
    if (bot.enabled === false) continue;
    const localOverride = localBotReadState?.[bot.id] ?? null;
    const botCompletionUnread = isBotUnreadFallbackActive(bot, localOverride);
    const botConvs = convsByBotId.get(bot.id) ?? [];
    const latestConvId = latestBotConvIdByBotId.get(bot.id) ?? null;

    let unreadCount = 0;
    let hasLatestConvThreadWithCompletion = false;

    for (const conv of botConvs) {
      const thread = bestThreadByConvId.get(conv.id);
      if (!thread) continue;
      if (isHostThreadActiveForUnread(thread)) continue;
      const completedAt = thread.latestRun?.completedAt ?? null;
      const isLatest = latestConvId === conv.id;
      if (isLatest && completedAt) {
        hasLatestConvThreadWithCompletion = true;
      }
      const threadKey = `${thread.environmentId}:${thread.id}`;
      const localVisitedAt = localThreadVisitedAtByKey?.[threadKey] ?? null;
      if (
        isSessionCenterBotConversationUnread({
          completedAt,
          completedStatus: thread.latestRun?.status ?? null,
          threadLastVisitedAt: thread.lastVisitedAt ?? null,
          localThreadVisitedAt: localVisitedAt,
          botLastReadAt: bot.lastReadAt ?? null,
          botLocalReadOverride: localOverride,
          botCompletionUnread,
          isLatestBotConversation: isLatest,
        })
      ) {
        unreadCount += 1;
      }
    }

    const explicitManualUnread =
      localOverride?.mode === "unread" &&
      Boolean(bot.lastCompletedAt) &&
      localOverride.targetCompletedAt === bot.lastCompletedAt;
    if (
      unreadCount === 0 &&
      (explicitManualUnread || (!hasLatestConvThreadWithCompletion && botCompletionUnread))
    ) {
      unreadCount = 1;
    }

    if (unreadCount > 0) {
      unreadCountByBotId.set(bot.id, unreadCount);
    }
  }

  return unreadCountByBotId;
}

export interface SessionCenterMarkReadPlan {
  readonly itemIds: ReadonlyArray<string>;
  readonly readAt: string;
  readonly botReads: ReadonlyArray<{
    readonly botId: string;
    readonly readAt: string;
    readonly conversationId?: string | undefined;
  }>;
  readonly threadVisits: ReadonlyArray<{
    readonly environmentId: string;
    readonly threadId: string;
    readonly visitedAt: string;
    readonly syncServer: boolean;
  }>;
  readonly occurrenceReads: ReadonlyArray<{
    readonly occurrenceId: string;
    readonly readAt: string;
    readonly startedAt: string | null;
    readonly scheduledAt: string | null;
  }>;
  readonly scheduleRunReads: ReadonlyArray<{
    readonly key: string;
    readonly occurrenceId: string | null;
    readonly readAt: string;
    readonly startedAt: string | null;
    readonly scheduledAt: string | null;
  }>;
  readonly taskIds: ReadonlyArray<string>;
}

function resolveSessionReadAt(
  lastActivityAt: string | null | undefined,
  nowIso: string,
  nowMs: number,
): string {
  if (!lastActivityAt) return nowIso;
  const activityMs = parseMs(lastActivityAt);
  if (Number.isFinite(activityMs) && activityMs > nowMs) {
    return lastActivityAt;
  }
  return nowIso;
}

function pickLaterReadAt(a: string, b: string): string {
  const aMs = parseMs(a);
  const bMs = parseMs(b);
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs > aMs ? b : a;
  }
  return b > a ? b : a;
}

function buildSessionCenterReadPlanInternal(
  items: ReadonlyArray<SessionCenterItem>,
  options: {
    readonly now?: Date | string | undefined;
    readonly mode: "bulk_unread" | "open_item";
  },
): SessionCenterMarkReadPlan {
  const fallbackNow = DateTime.nowUnsafe();
  const nowIso =
    options.now instanceof Date
      ? options.now.toISOString()
      : typeof options.now === "string"
        ? options.now
        : DateTime.formatIso(fallbackNow);
  const parsedNowMs = parseMs(nowIso);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : DateTime.toEpochMillis(fallbackNow);

  const itemIds: string[] = [];
  let maxReadAt = nowIso;
  const botReadById = new Map<
    string,
    { readonly readAt: string; readonly conversationId?: string | undefined }
  >();
  const threadVisitByKey = new Map<
    string,
    {
      readonly environmentId: string;
      readonly threadId: string;
      readonly visitedAt: string;
      readonly syncServer: boolean;
    }
  >();
  const occurrenceReadById = new Map<
    string,
    {
      readonly occurrenceId: string;
      readonly readAt: string;
      readonly startedAt: string | null;
      readonly scheduledAt: string | null;
    }
  >();
  const scheduleRunReadByKey = new Map<
    string,
    {
      readonly key: string;
      readonly occurrenceId: string | null;
      readonly readAt: string;
      readonly startedAt: string | null;
      readonly scheduledAt: string | null;
    }
  >();
  const taskIdSet = new Set<string>();

  for (const item of items) {
    if (options.mode === "bulk_unread") {
      if (item.status !== "unread" || item.isSilent) continue;
    } else if (item.status !== "unread" && item.status !== "attention") {
      continue;
    }

    itemIds.push(item.id);
    const readAt = resolveSessionReadAt(item.lastActivityAt, nowIso, nowMs);
    maxReadAt = pickLaterReadAt(maxReadAt, readAt);

    const shouldMarkBot =
      item.botId !== null &&
      (options.mode === "bulk_unread" || item.conversationId !== null || item.ownerKind === "bot");
    if (shouldMarkBot && item.botId) {
      const prev = botReadById.get(item.botId);
      const nextReadAt = prev ? pickLaterReadAt(prev.readAt, readAt) : readAt;
      const conversationId =
        options.mode === "open_item" ? (item.conversationId ?? prev?.conversationId) : undefined;
      botReadById.set(item.botId, {
        readAt: nextReadAt,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    if (item.threadId && item.environmentId) {
      const scopedKey = `${item.environmentId}:${item.threadId}`;
      const syncServer =
        options.mode === "open_item" ||
        !item.threadId.startsWith("botvis:conv:") ||
        item.occurrenceId !== null ||
        !item.botId;
      const prev = threadVisitByKey.get(scopedKey);
      threadVisitByKey.set(scopedKey, {
        environmentId: item.environmentId,
        threadId: item.threadId,
        visitedAt: prev ? pickLaterReadAt(prev.visitedAt, readAt) : readAt,
        syncServer: prev ? prev.syncServer || syncServer : syncServer,
      });
    }

    const scheduleRunKey =
      item.scheduleRunKey ?? (item.occurrenceId ? `occ:${item.occurrenceId}` : null);
    if (scheduleRunKey) {
      const prev = scheduleRunReadByKey.get(scheduleRunKey);
      scheduleRunReadByKey.set(scheduleRunKey, {
        key: scheduleRunKey,
        occurrenceId: item.occurrenceId ?? prev?.occurrenceId ?? null,
        readAt: prev ? pickLaterReadAt(prev.readAt, readAt) : readAt,
        startedAt: item.startedAt ?? prev?.startedAt ?? null,
        scheduledAt: item.scheduledAt ?? prev?.scheduledAt ?? null,
      });
    }

    if (item.occurrenceId) {
      const prev = occurrenceReadById.get(item.occurrenceId);
      occurrenceReadById.set(item.occurrenceId, {
        occurrenceId: item.occurrenceId,
        readAt: prev ? pickLaterReadAt(prev.readAt, readAt) : readAt,
        startedAt: item.startedAt ?? prev?.startedAt ?? null,
        scheduledAt: item.scheduledAt ?? prev?.scheduledAt ?? null,
      });
    }

    if (item.taskId && (item.status === "unread" || item.sourceKind === "schedule")) {
      taskIdSet.add(item.taskId);
    }
  }

  return {
    itemIds,
    readAt: maxReadAt,
    botReads: Array.from(botReadById.entries(), ([botId, entry]) => ({
      botId,
      readAt: entry.readAt,
      ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
    })),
    threadVisits: Array.from(threadVisitByKey.values()),
    occurrenceReads: Array.from(occurrenceReadById.values()),
    scheduleRunReads: Array.from(scheduleRunReadByKey.values()),
    taskIds: Array.from(taskIdSet),
  };
}

/**
 * Builds the unified mark-all-unread-as-read plan across Bot conversations, project threads,
 * scheduled execution runs, and standalone inbox tasks. Shared by PC and mobile so both
 * clients clear identical unread sources without leaving stale task or thread badges behind.
 */
export function buildSessionCenterMarkReadPlan(
  items: ReadonlyArray<SessionCenterItem>,
  options?: { readonly now?: Date | string | undefined },
): SessionCenterMarkReadPlan {
  return buildSessionCenterReadPlanInternal(items, {
    now: options?.now,
    mode: "bulk_unread",
  });
}

/**
 * Builds the read/visit plan when a user opens a single Session Center item (unread or
 * unseen failure). Ensures project threads, Bot conversations, scheduled runs (both Bot
 * occurrences and host runs), and linked/standalone inbox tasks clear immediately and
 * persist to the server across both PC and mobile.
 */
export function buildSessionCenterOpenItemReadPlan(
  item: SessionCenterItem,
  options?: { readonly now?: Date | string | undefined },
): SessionCenterMarkReadPlan {
  return buildSessionCenterReadPlanInternal([item], {
    now: options?.now,
    mode: "open_item",
  });
}

export function resolveSessionCenterStatusFilterUpdate(
  current: {
    readonly statusFilter: SessionCenterStatusFilter;
    readonly sourceFilter: SessionCenterSourceFilter;
  },
  nextStatusFilter: SessionCenterStatusFilter,
): {
  readonly statusFilter: SessionCenterStatusFilter;
  readonly sourceFilter: SessionCenterSourceFilter;
} {
  return {
    statusFilter: nextStatusFilter,
    sourceFilter: nextStatusFilter !== "all" ? "all" : current.sourceFilter,
  };
}

export function resolveSessionCenterProjectExpandKey(
  projectKey: string,
  ownerBotId?: string | null | undefined,
): string {
  return ownerBotId ? `${ownerBotId}:${projectKey}` : projectKey;
}

export function isSessionCenterNodeExpanded(input: {
  readonly key: string;
  readonly defaultExpanded: boolean;
  readonly expandedKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlyArray<string>;
}): boolean {
  if (input.defaultExpanded) {
    return !input.collapsedKeys.includes(input.key);
  }
  return input.expandedKeys.includes(input.key);
}

export function toggleSessionCenterNodeExpansion(input: {
  readonly key: string;
  readonly defaultExpanded: boolean;
  readonly expandedKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlyArray<string>;
}): {
  readonly expandedKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlyArray<string>;
} {
  const currentlyExpanded = isSessionCenterNodeExpanded(input);
  if (currentlyExpanded) {
    const expandedKeys = input.expandedKeys.includes(input.key)
      ? input.expandedKeys.filter((k) => k !== input.key)
      : input.expandedKeys;
    const collapsedKeys =
      input.defaultExpanded && !input.collapsedKeys.includes(input.key)
        ? [...input.collapsedKeys, input.key]
        : input.collapsedKeys;
    return { expandedKeys, collapsedKeys };
  }
  const collapsedKeys = input.collapsedKeys.includes(input.key)
    ? input.collapsedKeys.filter((k) => k !== input.key)
    : input.collapsedKeys;
  const expandedKeys =
    !input.defaultExpanded && !input.expandedKeys.includes(input.key)
      ? [...input.expandedKeys, input.key]
      : input.expandedKeys;
  return { expandedKeys, collapsedKeys };
}
