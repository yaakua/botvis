export type SessionCenterDisplayMode = "status_bar" | "inline" | "hidden";
export type SessionCenterStatusFilter = "all" | "attention" | "running" | "unread";
export const sessionCenterShortcuts = ["recent", "project", "tasks"] as const;
export const sessionCenterGroups = [...sessionCenterShortcuts, "bot"] as const;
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
) {
  const bot = item.botId ? bots.get(item.botId) : undefined;
  if (bot) return { bot };
  const project = item.projectKey ? projects.get(item.projectKey) : undefined;
  return project ? { project } : null;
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
  readonly startedAt: string | null;
  readonly scheduledAt: string | null;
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
const DEFAULT_READ_LIMIT = 7;

export function resolveSessionCenterDisplayMode(input: {
  readonly sessionCenterMode?: string | null | undefined;
  readonly recentSessionsEnabled?: boolean | null | undefined;
}): SessionCenterDisplayMode {
  if (
    input.sessionCenterMode === "status_bar" ||
    input.sessionCenterMode === "inline" ||
    input.sessionCenterMode === "hidden"
  ) {
    return input.sessionCenterMode;
  }
  if (input.recentSessionsEnabled === false) {
    return "hidden";
  }
  return "status_bar";
}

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

function sortByActivityDesc(a: SessionCenterItem, b: SessionCenterItem): number {
  const diff = compareIsoDesc(a.lastActivityAt, b.lastActivityAt);
  if (diff !== 0) return diff;
  return a.id.localeCompare(b.id);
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
  const sourceFilter = options.sourceFilter ?? "all";
  const query = options.query?.trim() ?? "";
  const onlyBotId = options.onlyBotId ?? null;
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

/**
 * Keeps recently opened/settled rows visible in place while top counts drop immediately.
 * Cleared whenever the user changes filters or closes the panel.
 */
export function applyStickyReadRetention(input: {
  readonly filteredItems: ReadonlyArray<SessionCenterItem>;
  readonly allItemsById: ReadonlyMap<string, SessionCenterItem>;
  readonly retainedIds: ReadonlySet<string>;
  readonly statusFilter?: SessionCenterStatusFilter | undefined;
}): SessionCenterItem[] {
  const { filteredItems, allItemsById, retainedIds, statusFilter = "all" } = input;
  if (retainedIds.size === 0 || statusFilter === "all") {
    return [...filteredItems];
  }
  const presentIds = new Set(filteredItems.map((item) => item.id));
  const result = [...filteredItems];
  for (const id of retainedIds) {
    if (presentIds.has(id)) continue;
    const item = allItemsById.get(id);
    if (!item || item.isArchived) continue;
    const label: SessionCenterStickyLabel = statusFilter === "running" ? "completed" : "read";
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
  readonly hiddenReadCount: number;
}

export function buildRecentSessionCenterSections(
  items: ReadonlyArray<SessionCenterItem>,
  options?: {
    readonly readLimit?: number | undefined;
    readonly expandedRead?: boolean | undefined;
  },
): RecentSessionCenterSections {
  const readLimit = Math.max(0, options?.readLimit ?? DEFAULT_READ_LIMIT);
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

  const visibleRead = expandedRead ? read : read.slice(0, readLimit);
  const hiddenReadCount = Math.max(0, read.length - visibleRead.length);

  return {
    attention,
    running,
    unread,
    waiting,
    recentRead: visibleRead,
    hiddenReadCount,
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
  readonly noProjectItems: ReadonlyArray<SessionCenterItem>;
  readonly emptyProjects: ReadonlyArray<TProject>;
  readonly duplicateTitleKeys: ReadonlySet<string>;
}

/**
 * Guarantees every item in `items` appears in exactly ONE bucket:
 * either a single matching project bucket, `crossProjectItems`, or `noProjectItems`.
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
    noProjectItems.push(item);
  }

  const projectBuckets: SessionCenterProjectBucket<TProject>[] = [];
  const emptyProjects: TProject[] = [];

  for (const project of eligibleProjects) {
    const bucketItems = itemsByProjectKey.get(project.projectKey) ?? [];
    if (bucketItems.length > 0) {
      bucketItems.sort(sortByActivityDesc);
      projectBuckets.push({
        kind: "project",
        projectKey: project.projectKey,
        project,
        items: bucketItems,
        isDuplicateTitle: duplicateTitleKeys.has(project.projectKey),
      });
      continue;
    }

    const nameMatchesQuery =
      hasQuery &&
      (project.name.toLowerCase().includes(normalizedQuery) ||
        (project.path?.toLowerCase().includes(normalizedQuery) ?? false));

    if (nameMatchesQuery) {
      // Search directly surfaces matching empty projects.
      projectBuckets.push({
        kind: "project",
        projectKey: project.projectKey,
        project,
        items: [],
        isDuplicateTitle: duplicateTitleKeys.has(project.projectKey),
      });
    } else if (!hasActiveFilter && !hasQuery) {
      emptyProjects.push(project);
    }
  }

  crossProjectItems.sort(sortByActivityDesc);
  noProjectItems.sort(sortByActivityDesc);

  return {
    projectBuckets,
    crossProjectItems,
    noProjectItems,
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
      owned.sort(sortByActivityDesc);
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
      owned.sort(sortByActivityDesc);
      scopedProjects.push({
        projectKey: pk,
        project,
        items: owned,
        totalProjectSessionCount: totalProjectCounts.get(pk) ?? owned.length,
        isDuplicateTitle: duplicateTitleKeys.has(pk),
      });
    }

    directItems.sort(sortByActivityDesc);
    crossProjectItems.sort(sortByActivityDesc);
    const totalMatchedCount =
      directItems.length +
      crossProjectItems.length +
      scopedProjects.reduce((sum, entry) => sum + entry.items.length, 0);

    const botNameMatches = hasQuery && bot.name.toLowerCase().includes(normalizedQuery);
    if (pruning && totalMatchedCount === 0 && !botNameMatches && scopedProjects.length === 0) {
      return null;
    }

    return {
      botId: bot.id,
      bot,
      isPinned: pinnedSet.has(bot.id),
      directItems,
      crossProjectItems,
      scopedProjects,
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
    list.sort(sortByActivityDesc);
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
    return compareIsoDesc(a.items[0]?.lastActivityAt, b.items[0]?.lastActivityAt);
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
