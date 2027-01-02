import { useCallback, useEffect, useMemo } from "react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  ALL_SESSIONS_DEFAULT_PAGE_SIZE,
  buildLatestBotConversationIdMap,
  computeSessionCenterCounts,
  filterSessionCenterEntitiesForEnvironment,
  isSessionCenterBotConversationUnread,
  resolveSessionIdentity,
  type AllSessionsArchiveMode,
  type AllSessionsOwnerFilter,
  type AllSessionsProjectScope,
  type AllSessionsSortBy,
  type AllSessionsStatusFilter,
  type AllSessionsTimeRange,
  type SessionCenterGroupingMode,
  type SessionCenterItem,
  type SessionCenterParentTaskMeta,
  type SessionCenterProjectLike,
  type SessionCenterSourceFilter,
  type SessionCenterStatusFilter,
  type SessionCenterStatusKind,
} from "@t3tools/client-runtime/state/session-center";
import {
  getTaskRunActivityAt,
  isTaskRunSilenced,
  isTaskRunUnread,
} from "@t3tools/client-runtime/state/task-run-badges";
import {
  buildProjectLookup,
  isBotvisInternalThread,
  isListedThread,
  isScheduleChildConversationId,
  isScheduledTaskExecutionThread,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "@t3tools/client-runtime/state/workspace-badges";
import { useExternalStoreWhileVisible } from "../../lib/useExternalStoreWhileVisible";
import { environmentProjects } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { botvisMobileApi } from "./api";
import {
  isBotCompletionUnread,
  isThreadStatusRunning,
  isThreadStatusWaiting,
} from "./botsList.logic";
import { normalizeMobileSessionCenterGroupingMode } from "./sessionCenter.logic";
import { isInternalBotvisChatProject, normalizeProjectRootPath } from "./projectIdentity";
import {
  collectMobileScheduleRuns,
  toUnifiedBotScheduleItem,
  toUnifiedProjectScheduleItem,
  type UnifiedMobileScheduleItem,
} from "./schedules.logic";
import { PHONE_DRAWER_SWR_STALE_MS } from "./phoneSessionDrawer.logic";
import {
  useAllMobileThreadLastVisitedAt,
  useBotvisMobileLocalReadState,
  useBotvisMobileSidebarPreferences,
  useBotvisWorkspaceSnapshotView,
  useMobileScheduleRunReadState,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { BotInboxTask, BotRosterItem, ProjectInstance } from "./types";
import { registerBotvisWorkspaceCacheClearListener } from "./workspaceDatabaseCache";

function parseMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function pickLaterIso(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const aMs = parseMs(a);
  const bMs = parseMs(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs > aMs ? b : a;
}

function extractConvIdFromThreadId(threadId: string): string | null {
  if (threadId.startsWith("botvis:conv:")) {
    const rest = threadId.slice("botvis:conv:".length).trim();
    return rest.length > 0 ? rest : null;
  }
  return null;
}

function mapTaskStatus(task: BotInboxTask): SessionCenterStatusKind {
  const pendingApprovalCount = task.pendingApprovalCount ?? 0;
  const activeRunCount = task.activeRunCount ?? 0;
  if (
    task.status === "needs_user" ||
    task.status === "approval" ||
    pendingApprovalCount > 0 ||
    (task.status === "failed" && task.needsAction)
  ) {
    return "attention";
  }
  if (task.status === "in_progress" || activeRunCount > 0) {
    return "running";
  }
  if (task.status === "queued" || task.status === "blocked") {
    return "waiting";
  }
  if (!task.isRead && (task.status === "done" || task.status === "to_verify")) {
    return "unread";
  }
  return "idle";
}

export interface MobileSessionCenterProjectEntry extends SessionCenterProjectLike {
  readonly rawProject: EnvironmentProject | null;
  readonly rawBotvisProject: ProjectInstance | null;
}

export interface MobileSessionCenterFilterState {
  readonly statusFilter: SessionCenterStatusFilter;
  readonly sourceFilter: SessionCenterSourceFilter;
  readonly groupingMode: SessionCenterGroupingMode;
  readonly searchQuery: string;
  readonly showEmptyProjects: boolean;
  readonly expandedProjectKeys: ReadonlyArray<string>;
  readonly collapsedProjectKeys: ReadonlyArray<string>;
  readonly expandedBotIds: ReadonlyArray<string>;
  readonly collapsedBotIds: ReadonlyArray<string>;
  readonly expandedRead: boolean;
  readonly includeArchived: boolean;
  readonly historyMode: boolean;
  readonly historyStatusFilter: AllSessionsStatusFilter;
  readonly historyOwnerFilter: AllSessionsOwnerFilter;
  readonly historyProjectScope: AllSessionsProjectScope;
  readonly historyProjectKey: string;
  readonly historyBotId: string;
  readonly historyTimeRange: AllSessionsTimeRange;
  readonly historyArchiveMode: AllSessionsArchiveMode;
  readonly historySortBy: AllSessionsSortBy;
  readonly historyPage: number;
  readonly historyPageSize: number;
  readonly scrollOffset: number;
}

const DEFAULT_FILTER_STATE: MobileSessionCenterFilterState = {
  statusFilter: "all",
  sourceFilter: "all",
  groupingMode: "recent",
  searchQuery: "",
  showEmptyProjects: false,
  expandedProjectKeys: [],
  collapsedProjectKeys: [],
  expandedBotIds: [],
  collapsedBotIds: [],
  expandedRead: false,
  includeArchived: false,
  historyMode: false,
  historyStatusFilter: "all",
  historyOwnerFilter: "all",
  historyProjectScope: "all",
  historyProjectKey: "",
  historyBotId: "",
  historyTimeRange: "all",
  historyArchiveMode: "active",
  historySortBy: "activity_desc",
  historyPage: 1,
  historyPageSize: ALL_SESSIONS_DEFAULT_PAGE_SIZE,
  scrollOffset: 0,
};

let persistedSessionCenterState: MobileSessionCenterFilterState = DEFAULT_FILTER_STATE;
const sessionCenterStateListeners = new Set<(next: MobileSessionCenterFilterState) => void>();

export function getPersistedMobileSessionCenterState(): MobileSessionCenterFilterState {
  return persistedSessionCenterState;
}

export function setPersistedMobileSessionCenterState(next: MobileSessionCenterFilterState): void {
  const normalizedGroupingMode = normalizeMobileSessionCenterGroupingMode(next.groupingMode);
  const resolved =
    normalizedGroupingMode === next.groupingMode
      ? next
      : { ...next, groupingMode: normalizedGroupingMode };
  persistedSessionCenterState = resolved;
  for (const listener of sessionCenterStateListeners) {
    listener(resolved);
  }
}

export function subscribeMobileSessionCenterState(
  listener: (next: MobileSessionCenterFilterState) => void,
): () => void {
  sessionCenterStateListeners.add(listener);
  return () => {
    sessionCenterStateListeners.delete(listener);
  };
}

export function setPersistedMobileSessionCenterScrollOffset(scrollOffset: number): void {
  persistedSessionCenterState = { ...persistedSessionCenterState, scrollOffset };
}

const INBOX_TASKS_CACHE_TTL_MS = 30_000;
const EMPTY_INBOX_TASKS: ReadonlyArray<BotInboxTask> = [];
const inboxTasksCacheByEnv = new Map<
  string,
  { readonly tasks: ReadonlyArray<BotInboxTask>; readonly fetchedAt: number }
>();
const optimisticTaskReadsByEnv = new Map<string, Map<string, string>>();
const inboxTasksListeners = new Set<() => void>();

function subscribeInboxTasks(listener: () => void): () => void {
  inboxTasksListeners.add(listener);
  return () => {
    inboxTasksListeners.delete(listener);
  };
}

function notifyInboxTasksListeners(): void {
  for (const listener of inboxTasksListeners) {
    listener();
  }
}

function applyOptimisticTaskReads(
  envId: string,
  tasks: ReadonlyArray<BotInboxTask>,
): ReadonlyArray<BotInboxTask> {
  const overrides = optimisticTaskReadsByEnv.get(envId);
  if (!overrides || overrides.size === 0) return tasks;
  let changed = false;
  const next = tasks.map((task) => {
    const readAt = overrides.get(task.id);
    if (!readAt) return task;
    if (task.isRead) {
      overrides.delete(task.id);
      return task;
    }
    changed = true;
    return {
      ...task,
      isRead: true,
      readAt: task.readAt ?? readAt,
    };
  });
  if (overrides.size === 0) {
    optimisticTaskReadsByEnv.delete(envId);
  }
  return changed ? next : tasks;
}

export function markMobileInboxTasksReadOptimistic(
  envId: string,
  taskIds: ReadonlyArray<string>,
  readAt = new Date().toISOString(),
): void {
  if (!envId || taskIds.length === 0) return;
  let overrides = optimisticTaskReadsByEnv.get(envId);
  if (!overrides) {
    overrides = new Map<string, string>();
    optimisticTaskReadsByEnv.set(envId, overrides);
  }
  for (const id of taskIds) {
    overrides.set(id, readAt);
  }
  const cached = inboxTasksCacheByEnv.get(envId);
  if (cached) {
    const idSet = new Set(taskIds);
    let changed = false;
    const nextTasks = cached.tasks.map((task) => {
      if (!idSet.has(task.id) || task.isRead) return task;
      changed = true;
      return {
        ...task,
        isRead: true,
        readAt: task.readAt ?? readAt,
      };
    });
    if (changed) {
      inboxTasksCacheByEnv.set(envId, { tasks: nextTasks, fetchedAt: cached.fetchedAt });
      notifyInboxTasksListeners();
    }
  }
}

const EMPTY_SESSION_CENTER_COUNTS = computeSessionCenterCounts([]);

interface MobileSessionCenterComputedCacheKey {
  readonly primaryEnvId: string | null;
  readonly isConnected: boolean;
  readonly envLabelSignature: string;
  readonly rawProjects: unknown;
  readonly snapshotProjects: unknown;
  readonly snapshotBots: unknown;
  readonly snapshotConversations: unknown;
  readonly snapshotSchedules: unknown;
  readonly snapshotOccurrences: unknown;
  readonly snapshotSilentConversationIds: unknown;
  readonly threads: unknown;
  readonly hostTasks: unknown;
  readonly inboxTasks: unknown;
  readonly localVisitedAtByKey: unknown;
  readonly localReadState: unknown;
  readonly localRunReadState: unknown;
  readonly snapshotNowMs: number;
}

interface MobileSessionCenterComputedResult {
  readonly schedules: readonly UnifiedMobileScheduleItem[];
  readonly items: SessionCenterItem[];
  readonly itemsById: Map<string, SessionCenterItem>;
  readonly identityFor: (
    item: SessionCenterItem,
  ) => ReturnType<typeof resolveSessionIdentity<BotRosterItem, MobileSessionCenterProjectEntry>>;
  readonly parentTaskMetaById: Map<string, SessionCenterParentTaskMeta>;
  readonly counts: ReturnType<typeof computeSessionCenterCounts>;
}

interface CachedMobileSessionCenterComputed extends MobileSessionCenterComputedCacheKey {
  readonly result: MobileSessionCenterComputedResult;
}

let cachedMobileSessionCenterComputed: CachedMobileSessionCenterComputed | null = null;
const lastNonEmptyComputedByEnv = new Map<string, MobileSessionCenterComputedResult>();

registerBotvisWorkspaceCacheClearListener((environmentId) => {
  cachedMobileSessionCenterComputed = null;
  if (environmentId === undefined) {
    lastNonEmptyComputedByEnv.clear();
    inboxTasksCacheByEnv.clear();
    optimisticTaskReadsByEnv.clear();
  } else {
    lastNonEmptyComputedByEnv.delete(String(environmentId));
    inboxTasksCacheByEnv.delete(String(environmentId));
    optimisticTaskReadsByEnv.delete(String(environmentId));
  }
  notifyInboxTasksListeners();
});

function readCachedMobileSessionCenterComputed(
  key: MobileSessionCenterComputedCacheKey,
): MobileSessionCenterComputedResult | null {
  const cached = cachedMobileSessionCenterComputed;
  if (
    cached !== null &&
    cached.primaryEnvId === key.primaryEnvId &&
    cached.isConnected === key.isConnected &&
    cached.envLabelSignature === key.envLabelSignature &&
    cached.rawProjects === key.rawProjects &&
    cached.snapshotProjects === key.snapshotProjects &&
    cached.snapshotBots === key.snapshotBots &&
    cached.snapshotConversations === key.snapshotConversations &&
    cached.snapshotSchedules === key.snapshotSchedules &&
    cached.snapshotOccurrences === key.snapshotOccurrences &&
    cached.snapshotSilentConversationIds === key.snapshotSilentConversationIds &&
    cached.threads === key.threads &&
    cached.hostTasks === key.hostTasks &&
    cached.inboxTasks === key.inboxTasks &&
    cached.localVisitedAtByKey === key.localVisitedAtByKey &&
    cached.localReadState === key.localReadState &&
    cached.localRunReadState === key.localRunReadState &&
    cached.snapshotNowMs === key.snapshotNowMs
  ) {
    return cached.result;
  }
  return null;
}

function writeCachedMobileSessionCenterComputed(
  key: MobileSessionCenterComputedCacheKey,
  result: MobileSessionCenterComputedResult,
): void {
  cachedMobileSessionCenterComputed = {
    ...key,
    result,
  };
}

export function useMobileSessionCenter(options?: {
  readonly active?: boolean | undefined;
  readonly enabled?: boolean | undefined;
  readonly subscribeSnapshot?: boolean | undefined;
}) {
  const enabled = options?.enabled !== false;
  const active = enabled && options?.active !== false;
  const primaryEnv = usePrimaryBotvisEnvironment({ active });
  const snapshot = useBotvisWorkspaceSnapshotView(enabled ? primaryEnv.environmentId : null, {
    active,
    deferInitialFetch: !active,
    subscribe: options?.subscribeSnapshot === true,
  });
  const rawProjects = useAtomValueWhileVisible(environmentProjects.projectsAtom, active);
  const threads = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, active);
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt(active);
  const localReadState = useBotvisMobileLocalReadState(
    enabled ? primaryEnv.environmentId : null,
    active,
  );
  const localRunReadState = useMobileScheduleRunReadState(
    enabled ? primaryEnv.environmentId : null,
    active,
  );
  const sidebarPreferences = useBotvisMobileSidebarPreferences(
    enabled ? primaryEnv.environmentId : null,
    active,
  );
  const workspaceEnvs = useAtomValueWhileVisible(workspaceConnections.environmentsAtom, active);
  const hostTasks = useEnvironmentQuery(
    active && primaryEnv.environmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: primaryEnv.environmentId, input: {} })
      : null,
  ).data?.tasks;
  const nowIso = useThreadListNow(threads);
  const snapshotNowMs = Date.parse(nowIso);

  const inboxTasksEnvId =
    enabled && primaryEnv.environmentId && primaryEnv.isConnected ? primaryEnv.environmentId : null;
  const getInboxTasksSnapshot = useCallback(
    () =>
      inboxTasksEnvId
        ? (inboxTasksCacheByEnv.get(inboxTasksEnvId)?.tasks ?? EMPTY_INBOX_TASKS)
        : EMPTY_INBOX_TASKS,
    [inboxTasksEnvId],
  );
  const inboxTasks = useExternalStoreWhileVisible(
    subscribeInboxTasks,
    getInboxTasksSnapshot,
    active,
  );

  const fetchInboxTasks = useCallback(
    (options?: { readonly force?: boolean | undefined }) => {
      const envId = primaryEnv.environmentId;
      if (!envId || !primaryEnv.isConnected) {
        return;
      }
      const cached = inboxTasksCacheByEnv.get(envId);
      if (
        options?.force !== true &&
        cached &&
        Date.now() - cached.fetchedAt < INBOX_TASKS_CACHE_TTL_MS
      ) {
        return;
      }
      void botvisMobileApi
        .listInboxTasks(envId)
        .then((tasks) => {
          const merged = applyOptimisticTaskReads(envId, tasks);
          inboxTasksCacheByEnv.set(envId, { tasks: merged, fetchedAt: Date.now() });
          notifyInboxTasksListeners();
        })
        .catch(() => {
          // Keep existing cached tasks when temporarily unreachable.
        });
    },
    [primaryEnv.environmentId, primaryEnv.isConnected],
  );

  const { silentRefresh } = snapshot;
  const refreshOnReturn = useCallback(() => {
    void silentRefresh({ maxAgeMs: 1_500 });
    fetchInboxTasks({ force: true });
  }, [fetchInboxTasks, silentRefresh]);

  const refreshOnDrawerOpen = useCallback(() => {
    void silentRefresh({ maxAgeMs: PHONE_DRAWER_SWR_STALE_MS });
    fetchInboxTasks({ force: false });
  }, [fetchInboxTasks, silentRefresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches Botvis inbox tasks when environment connects or refreshes (with short TTL cache to avoid tab-switch churn)
  useEffect(() => {
    if (!active) {
      return;
    }
    fetchInboxTasks();
  }, [active, fetchInboxTasks]);

  // Stabilize environment labels across connection phase transitions (`offline`/`reconnecting`/`connected`)
  // so transient reconnect ticks do not invalidate normalizedProjects or the full session-center cache.
  const envLabelSignature = workspaceEnvs
    .map((env) => `${String(env.environmentId)}=${env.environmentLabel?.trim() ?? ""}`)
    .join("|");
  const envLabelById = useMemo(() => {
    const map = new Map<string, string>();
    if (!envLabelSignature) return map;
    for (const part of envLabelSignature.split("|")) {
      const sep = part.indexOf("=");
      if (sep <= 0) continue;
      const label = part.slice(sep + 1);
      if (label) {
        map.set(part.slice(0, sep), label);
      }
    }
    return map;
  }, [envLabelSignature]);

  const envProjects = useMemo(
    () => filterSessionCenterEntitiesForEnvironment(rawProjects, primaryEnv.environmentId),
    [primaryEnv.environmentId, rawProjects],
  );

  const normalizedProjects = useMemo<MobileSessionCenterProjectEntry[]>(() => {
    const botvisById = new Map<string, ProjectInstance>();
    const botvisByPath = new Map<string, ProjectInstance>();
    for (const bp of snapshot.projects) {
      if (isInternalBotvisChatProject(bp)) continue;
      botvisById.set(bp.id, bp);
      const normRoot = normalizeProjectRootPath(bp.workspaceRoot);
      if (normRoot) botvisByPath.set(normRoot, bp);
      const normReal = normalizeProjectRootPath(bp.realPath);
      if (normReal) botvisByPath.set(normReal, bp);
    }

    const entries: MobileSessionCenterProjectEntry[] = [];
    for (const proj of envProjects) {
      if (isScratchProject(proj, undefined)) continue;
      if (
        isInternalBotvisChatProject({
          id: proj.id,
          title: proj.title,
          workspaceRoot: proj.workspaceRoot,
        })
      ) {
        continue;
      }
      const envIdStr = String(proj.environmentId);
      const normPath = normalizeProjectRootPath(proj.workspaceRoot);
      const matched =
        (envIdStr === primaryEnv.environmentId ? botvisById.get(proj.id) : undefined) ??
        (normPath ? botvisByPath.get(normPath) : undefined) ??
        null;
      const tags = matched
        ? Array.from(new Set([...matched.userTags, ...matched.derivedTags]))
        : [];
      entries.push({
        id: matched?.id ?? proj.id,
        projectKey: `${envIdStr}:${proj.id}`,
        environmentId: envIdStr,
        environmentLabel: envLabelById.get(envIdStr) ?? null,
        name: proj.title.trim() || matched?.name || proj.id,
        path: proj.workspaceRoot,
        rootGroupId: matched?.rootGroupId ?? null,
        tags,
        kind: matched?.kind ?? null,
        archived: proj.archivedAt != null,
        pinned: proj.pinnedAt != null,
        offline: envIdStr === primaryEnv.environmentId && !primaryEnv.isConnected,
        isScratch: false,
        status: matched?.status ?? "active",
        rawProject: proj,
        rawBotvisProject: matched,
      });
    }
    return entries.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [
    envLabelById,
    envProjects,
    primaryEnv.environmentId,
    primaryEnv.isConnected,
    snapshot.projects,
  ]);

  const projectByKey = useMemo(
    () => new Map(normalizedProjects.map((p) => [p.projectKey, p] as const)),
    [normalizedProjects],
  );
  const projectByBotvisId = useMemo(() => {
    const map = new Map<string, MobileSessionCenterProjectEntry>();
    for (const entry of normalizedProjects) {
      if (entry.rawBotvisProject) map.set(entry.rawBotvisProject.id, entry);
      map.set(entry.id, entry);
    }
    return map;
  }, [normalizedProjects]);

  const { items, itemsById, identityFor, parentTaskMetaById, counts, schedules } = useMemo(() => {
    if (!enabled) {
      const emptyBotMap = new Map<string, (typeof snapshot.bots)[number]>();
      return {
        identityFor: (item: SessionCenterItem) =>
          resolveSessionIdentity(item, emptyBotMap, projectByKey),
        items: [] as SessionCenterItem[],
        schedules: [],
        itemsById: new Map<string, SessionCenterItem>(),
        parentTaskMetaById: new Map<string, SessionCenterParentTaskMeta>(),
        counts: EMPTY_SESSION_CENTER_COUNTS,
      };
    }
    const cacheKey: MobileSessionCenterComputedCacheKey = {
      primaryEnvId: primaryEnv.environmentId,
      isConnected: primaryEnv.isConnected,
      envLabelSignature,
      rawProjects,
      snapshotProjects: snapshot.projects,
      snapshotBots: snapshot.bots,
      snapshotConversations: snapshot.conversations,
      snapshotSchedules: snapshot.schedules,
      snapshotOccurrences: snapshot.occurrences,
      snapshotSilentConversationIds: snapshot.silentConversationIds,
      threads,
      hostTasks,
      inboxTasks,
      localVisitedAtByKey,
      localReadState,
      localRunReadState,
      snapshotNowMs,
    };
    const cached = readCachedMobileSessionCenterComputed(cacheKey);
    if (cached !== null) {
      return cached;
    }
    const nowMs = snapshotNowMs;
    const botById = new Map(snapshot.bots.map((bot) => [bot.id, bot] as const));
    const conversationIdSet = new Set(snapshot.conversations.map((conv) => conv.id));
    const lookupProjects = buildProjectLookup(envProjects);

    const envThreads = filterSessionCenterEntitiesForEnvironment(threads, primaryEnv.environmentId);
    const bestThreadByConvId = new Map<string, (typeof threads)[number]>();
    const botThreadKeys = new Set<string>();
    for (const thread of envThreads) {
      if (thread.deletedAt !== null) continue;
      const convId = extractConvIdFromThreadId(String(thread.id));
      if (!convId) continue;
      botThreadKeys.add(`${thread.environmentId}:${thread.id}`);
      const prev = bestThreadByConvId.get(convId);
      if (!prev || (parseMs(thread.updatedAt) || 0) > (parseMs(prev.updatedAt) || 0)) {
        bestThreadByConvId.set(convId, thread);
      }
    }
    const unifiedSchedules = primaryEnv.environmentId
      ? [
          ...snapshot.schedules.map((schedule) =>
            toUnifiedBotScheduleItem({
              environmentId: primaryEnv.environmentId!,
              schedule,
              botName: botById.get(schedule.botId)?.name ?? schedule.botId,
            }),
          ),
          ...(hostTasks ?? []).map((task) => {
            const proj = projectByKey.get(`${primaryEnv.environmentId}:${task.projectId}`);
            return toUnifiedProjectScheduleItem({
              environmentId: primaryEnv.environmentId!,
              task,
              projectName: proj?.name ?? task.projectId,
              timezone: null,
            });
          }),
        ]
      : [];
    const scheduleRuns = primaryEnv.environmentId
      ? collectMobileScheduleRuns({
          environmentId: primaryEnv.environmentId,
          schedules: unifiedSchedules,
          occurrences: snapshot.occurrences,
          conversationIds: conversationIdSet,
          threads: envThreads,
          now: new Date(nowMs),
        })
      : [];
    const scheduledTaskThreadKeys = new Set<string>();
    for (const run of scheduleRuns) {
      if (run.threadId && run.environmentId) {
        scheduledTaskThreadKeys.add(`${run.environmentId}:${run.threadId}`);
      }
    }
    if (primaryEnv.environmentId && hostTasks) {
      for (const task of hostTasks) {
        if (task.threadId) {
          scheduledTaskThreadKeys.add(`${primaryEnv.environmentId}:${task.threadId}`);
        }
      }
    }

    const taskByConvId = new Map<string, BotInboxTask>();
    const taskByThreadId = new Map<string, BotInboxTask>();
    const parentMeta = new Map<string, SessionCenterParentTaskMeta>();
    const childrenByParent = new Map<string, number>();

    for (const task of inboxTasks) {
      const parentTaskId = task.parentTaskId ?? null;
      if (parentTaskId) {
        childrenByParent.set(parentTaskId, (childrenByParent.get(parentTaskId) ?? 0) + 1);
      }
      parentMeta.set(task.id, {
        id: task.id,
        title: task.title,
        status: mapTaskStatus(task),
        pendingActionCount: task.pendingApprovalCount ?? 0,
      });
      const convId =
        typeof task.metadata?.conversationId === "string"
          ? task.metadata.conversationId
          : (task.sourceConversationId ?? null);
      if (convId && !taskByConvId.has(convId)) taskByConvId.set(convId, task);
      const tid = typeof task.metadata?.threadId === "string" ? task.metadata.threadId : null;
      if (tid && !taskByThreadId.has(tid)) taskByThreadId.set(tid, task);
    }

    const built: SessionCenterItem[] = [];
    const consumedTaskIds = new Set<string>();
    const silentConvSet = new Set(snapshot.silentConversationIds);
    const latestBotConvIdByBotId = buildLatestBotConversationIdMap(snapshot.conversations, {
      silentConversationIds: silentConvSet,
    });

    // 1. Bot conversations (schedule child conversations are owned exclusively by step 4).
    for (const conv of snapshot.conversations) {
      if (!conv.botId) continue;
      const bot = botById.get(conv.botId);
      if (!bot || bot.enabled === false) continue;
      if (isScheduleChildConversationId(conv.id)) continue;

      const thread = bestThreadByConvId.get(conv.id) ?? null;
      const threadKey = thread ? `${thread.environmentId}:${thread.id}` : null;
      const localVisitedAt = threadKey ? localVisitedAtByKey[threadKey] : undefined;
      const visitedIso = pickLaterIso(thread?.lastVisitedAt, localVisitedAt);
      const linkedTask = taskByConvId.get(conv.id) ?? null;
      if (linkedTask) consumedTaskIds.add(linkedTask.id);

      const isSilent = conv.silent === true || silentConvSet.has(conv.id);
      const hasPendingConfirm = bot.pendingConfirmationConversationIds?.includes(conv.id) === true;
      const pendingActionCount =
        (hasPendingConfirm ? Math.max(1, bot.pendingConfirmations ?? 1) : 0) +
        (thread?.hasPendingApprovals ? 1 : 0) +
        (thread?.hasPendingUserInput ? 1 : 0) +
        (thread?.pendingSubagentRequest != null ? 1 : 0) +
        (linkedTask?.pendingApprovalCount ?? 0);

      let status: SessionCenterStatusKind = "idle";
      if (pendingActionCount > 0) {
        status = "attention";
      } else if (
        thread &&
        isThreadStatusRunning(thread.runtime?.status) &&
        thread.blockedOnThreadWait !== true
      ) {
        status = "running";
      } else if (
        thread &&
        (isThreadStatusWaiting(thread.runtime?.status) ||
          (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true))
      ) {
        status = "waiting";
      } else if (!isSilent) {
        const override = localReadState[bot.id];
        if (
          isSessionCenterBotConversationUnread({
            completedAt: thread?.latestRun?.completedAt ?? null,
            completedStatus: thread?.latestRun?.status ?? null,
            threadLastVisitedAt: thread?.lastVisitedAt ?? null,
            localThreadVisitedAt: localVisitedAt ?? null,
            botLastReadAt: bot.lastReadAt ?? null,
            botLocalReadOverride: override,
            botCompletionUnread: isBotCompletionUnread(bot, override),
            isLatestBotConversation: latestBotConvIdByBotId.get(bot.id) === conv.id,
          })
        ) {
          status = "unread";
        }
      }

      const projectEntry = conv.projectId ? (projectByBotvisId.get(conv.projectId) ?? null) : null;
      const linkedKeys = Array.from(
        new Set([
          ...(projectEntry ? [projectEntry.projectKey] : []),
          ...(linkedTask?.linkedProjectIds ?? [])
            .map((pid) => projectByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ]),
      );
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectByKey.get(linkedKeys[0]) ?? null) : null;
      const envId = thread ? String(thread.environmentId) : primaryEnv.environmentId;
      const convRuntimeUpdatedAt = thread?.runtime?.updatedAt ?? null;
      const convLatestCompletedAt = thread?.latestRun?.completedAt ?? thread?.updatedAt ?? null;
      const convLastActivityAt =
        pickLaterIso(
          pickLaterIso(conv.lastMessageAt, conv.updatedAt),
          pickLaterIso(convRuntimeUpdatedAt, convLatestCompletedAt),
        ) ?? conv.createdAt;

      built.push({
        id: `conv:${conv.id}`,
        sourceKind: linkedTask ? "task" : conv.id.startsWith("conv_sched_") ? "schedule" : "chat",
        ownerKind: linkedTask ? "task" : "bot",
        title: conv.title.trim() || bot.name,
        subtitle: bot.name,
        status,
        pendingActionCount,
        hasChatSession: true,
        environmentId: envId,
        environmentLabel: envId ? (envLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedKeys
          .map((k) => projectByKey.get(k)?.name)
          .filter((n): n is string => Boolean(n)),
        isCrossProject,
        botId: bot.id,
        botName: bot.name,
        conversationId: conv.id,
        threadId: thread ? String(thread.id) : null,
        taskId: linkedTask?.id ?? null,
        parentTaskId: linkedTask?.parentTaskId ?? null,
        scheduleId: null,
        scheduleName: null,
        occurrenceId: null,
        startedAt: thread?.latestRun?.startedAt ?? null,
        scheduledAt: null,
        createdAt: conv.createdAt ?? null,
        lastActivityAt: convLastActivityAt,
        lastVisitedAt: visitedIso,
        isCurrent: false,
        isSilent,
        isArchived: Boolean(conv.archivedAt),
        isOffline: !primaryEnv.isConnected,
        previewText: conv.lastMessagePreview ?? null,
      });
    }

    // 2. Direct project threads.
    for (const thread of envThreads) {
      if (thread.deletedAt !== null || thread.sidebarHidden === true || !isListedThread(thread)) {
        continue;
      }
      const threadKey = `${thread.environmentId}:${thread.id}`;
      if (botThreadKeys.has(threadKey) || extractConvIdFromThreadId(String(thread.id)) !== null) {
        continue;
      }
      if (String(thread.id).startsWith("bot-chat:")) continue;
      if (isBotvisInternalThread(thread)) continue;
      if (isScheduledTaskExecutionThread(thread, scheduledTaskThreadKeys)) continue;

      const rawProject = lookupProjects.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
      if (
        rawProject &&
        isInternalBotvisChatProject({
          id: rawProject.id,
          title: rawProject.title,
          workspaceRoot: rawProject.workspaceRoot,
        })
      ) {
        continue;
      }
      const projectKey = `${thread.environmentId}:${thread.projectId}`;
      const projectEntry = projectByKey.get(projectKey) ?? null;
      const linkedTask = taskByThreadId.get(String(thread.id)) ?? null;
      if (linkedTask) consumedTaskIds.add(linkedTask.id);

      const localLastVisitedAt = localVisitedAtByKey[threadKey];
      const visitedIso = pickLaterIso(thread.lastVisitedAt, localLastVisitedAt);
      const pendingActionCount =
        (thread.hasPendingApprovals ? 1 : 0) +
        (thread.hasPendingUserInput ? 1 : 0) +
        (linkedTask?.pendingApprovalCount ?? 0);

      let status: SessionCenterStatusKind = "idle";
      if (isThreadPendingApprovalOrInput(thread) || pendingActionCount > 0) {
        status = "attention";
      } else if (
        isThreadStatusRunning(thread.runtime?.status) &&
        thread.blockedOnThreadWait !== true
      ) {
        status = "running";
      } else if (
        isThreadStatusWaiting(thread.runtime?.status) ||
        (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true)
      ) {
        status = "waiting";
      } else {
        const effectiveThread =
          visitedIso && visitedIso !== thread.lastVisitedAt
            ? { ...thread, lastVisitedAt: visitedIso }
            : thread;
        const badge = resolveProjectThreadBadge(effectiveThread, nowMs, localLastVisitedAt);
        if (badge === "pending_approval") status = "attention";
        else if (badge === "running") status = "running";
        else if (badge === "unread") {
          status = thread.runtime?.lastError || thread.source.lastError ? "attention" : "unread";
        }
      }

      const hasActivity =
        status !== "idle" ||
        thread.visibleItemCount > 0 ||
        thread.latestRun !== null ||
        thread.source.latestVisibleMessage !== null;
      if (!hasActivity) continue;

      const linkedKeys = Array.from(
        new Set([
          projectKey,
          ...(thread.linkedProjectIds ?? []).map((pid) => `${thread.environmentId}:${pid}`),
        ]),
      );
      const isCrossProject = linkedKeys.length > 1;
      const envId = String(thread.environmentId);

      const threadRuntimeUpdatedAt = thread.runtime ? thread.runtime.updatedAt : null;
      const threadLatestRunCompletedAt = thread.latestRun ? thread.latestRun.completedAt : null;
      const threadLastActivityAt =
        pickLaterIso(
          pickLaterIso(threadRuntimeUpdatedAt, threadLatestRunCompletedAt),
          thread.updatedAt,
        ) ?? thread.createdAt;
      const isProjectArchived = rawProject ? rawProject.archivedAt != null : false;
      const latestVisibleText = thread.source.latestVisibleMessage
        ? thread.source.latestVisibleMessage.text
        : null;

      built.push({
        id: `thread:${threadKey}`,
        sourceKind: linkedTask ? "task" : "chat",
        ownerKind: linkedTask ? "task" : "project",
        title: thread.title.trim() || rawProject?.title || "",
        subtitle: projectEntry?.name ?? rawProject?.title ?? null,
        status,
        pendingActionCount,
        hasChatSession: true,
        environmentId: envId,
        environmentLabel: envLabelById.get(envId) ?? null,
        projectId: isCrossProject ? null : (projectEntry?.id ?? thread.projectId),
        projectKey: isCrossProject ? null : projectKey,
        projectName: isCrossProject ? null : (projectEntry?.name ?? rawProject?.title ?? null),
        projectPath: isCrossProject
          ? null
          : (projectEntry?.path ?? rawProject?.workspaceRoot ?? null),
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedKeys
          .map((k) => projectByKey.get(k)?.name ?? (k === projectKey ? rawProject?.title : null))
          .filter((n): n is string => Boolean(n)),
        isCrossProject,
        botId: linkedTask?.assignedBotId ?? null,
        botName: linkedTask?.assignedBotId
          ? (botById.get(linkedTask.assignedBotId)?.name ?? null)
          : null,
        conversationId: null,
        threadId: String(thread.id),
        taskId: linkedTask?.id ?? null,
        parentTaskId: linkedTask?.parentTaskId ?? null,
        scheduleId: null,
        scheduleName: null,
        occurrenceId: null,
        startedAt: thread.latestRun?.startedAt ?? null,
        scheduledAt: null,
        createdAt: thread.createdAt,
        lastActivityAt: threadLastActivityAt,
        lastVisitedAt: visitedIso,
        isCurrent: false,
        isSilent: false,
        isArchived: thread.archivedAt !== null || isProjectArchived,
        isOffline: envId === primaryEnv.environmentId && !primaryEnv.isConnected,
        previewText: latestVisibleText,
      });
    }

    // 3. Standalone tasks without chat sessions.
    for (const task of inboxTasks) {
      if (consumedTaskIds.has(task.id) || task.scheduleId) continue;
      const status = mapTaskStatus(task);
      const pendingApprovalCount = task.pendingApprovalCount ?? 0;
      const childCount = childrenByParent.get(task.id) ?? task.childCount ?? 0;
      const isParentSummaryOnly =
        childCount > 0 && status !== "attention" && pendingApprovalCount === 0;
      if (status === "idle" && !task.archivedAt && !isParentSummaryOnly) continue;

      const linkedKeys = Array.from(
        new Set(
          [
            ...(task.primaryProjectId ? [task.primaryProjectId] : []),
            ...(task.linkedProjectIds ?? []),
          ]
            .map((pid) => projectByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ),
      );
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectByKey.get(linkedKeys[0]) ?? null) : null;
      const bot = task.assignedBotId ? botById.get(task.assignedBotId) : undefined;
      const envId = primaryEnv.environmentId;

      built.push({
        id: `task:${envId ?? "local"}:${task.id}`,
        sourceKind: "task",
        ownerKind: "task",
        title: task.title,
        subtitle: bot?.name ?? singleProject?.name ?? null,
        status,
        pendingActionCount: pendingApprovalCount || (status === "attention" ? 1 : 0),
        hasChatSession: false,
        environmentId: envId,
        environmentLabel: envId ? (envLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedKeys
          .map((k) => projectByKey.get(k)?.name)
          .filter((n): n is string => Boolean(n)),
        isCrossProject,
        botId: bot?.id ?? null,
        botName: bot?.name ?? null,
        conversationId: task.sourceConversationId ?? null,
        threadId: typeof task.metadata?.threadId === "string" ? task.metadata.threadId : null,
        taskId: task.id,
        parentTaskId: task.parentTaskId ?? null,
        isParentSummaryOnly,
        scheduleId: null,
        scheduleName: null,
        occurrenceId: null,
        startedAt: null,
        scheduledAt: null,
        createdAt: task.createdAt ?? null,
        lastActivityAt: task.updatedAt || task.createdAt || "",
        lastVisitedAt: task.readAt ?? null,
        isCurrent: false,
        isSilent: false,
        isArchived: Boolean(task.archivedAt),
        isOffline: !primaryEnv.isConnected,
        previewText: task.description || null,
      });
    }

    // 4. Scheduled task runs (keeping concurrent runs distinct via occurrenceId, using host thread visit watermarks and retention window matching PC).
    const scheduleById = new Map(snapshot.schedules.map((s) => [s.id, s] as const));
    for (const run of scheduleRuns) {
      const schedule = run.kind === "bot" ? scheduleById.get(run.scheduleId) : undefined;
      const bot = run.botId ? botById.get(run.botId) : undefined;
      const silent = isTaskRunSilenced(run) || run.status === "skipped";
      let status: SessionCenterStatusKind = "idle";
      if (run.needsApproval || run.needsInput) {
        status = "attention";
      } else if (run.status === "running") {
        status = "running";
      } else if (run.status === "pending") {
        status = "waiting";
      } else if (!silent) {
        const runThreadKey =
          run.threadId && run.environmentId ? `${run.environmentId}:${run.threadId}` : null;
        const unread = isTaskRunUnread(run, {
          localOverride: localRunReadState[run.key] ?? null,
          localThreadLastVisitedAt: runThreadKey
            ? (localVisitedAtByKey[runThreadKey] ?? null)
            : null,
        });
        if (unread) {
          status = run.status === "failed" ? "attention" : "unread";
        }
      }
      if (silent && status === "idle") continue;

      const envId = run.environmentId ? String(run.environmentId) : primaryEnv.environmentId;
      let hostProjectKey: string | null = null;
      if (run.projectId) {
        const scopedKey = envId ? `${envId}:${run.projectId}` : null;
        if (scopedKey && projectByKey.has(scopedKey)) {
          hostProjectKey = scopedKey;
        } else {
          hostProjectKey = projectByBotvisId.get(run.projectId)?.projectKey ?? null;
        }
      }
      const linkedKeys = Array.from(
        new Set([
          ...(hostProjectKey ? [hostProjectKey] : []),
          ...(schedule?.targetProjectIds ?? [])
            .map((pid) => projectByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ]),
      );
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectByKey.get(linkedKeys[0]) ?? null) : null;
      const occurrenceKey = run.occurrenceId ?? run.key;
      const activityAt = getTaskRunActivityAt(run);

      built.push({
        id: `sched:${envId ?? "local"}:${occurrenceKey}`,
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: run.scheduleTitle,
        subtitle: bot?.name ?? (run.ownerName || null),
        status,
        pendingActionCount:
          run.needsApproval || run.needsInput ? 1 : status === "attention" ? 1 : 0,
        hasChatSession: Boolean(run.conversationId || run.threadId),
        environmentId: envId,
        environmentLabel: envId ? (envLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedKeys
          .map((k) => projectByKey.get(k)?.name)
          .filter((n): n is string => Boolean(n)),
        isCrossProject,
        botId: bot?.id ?? run.botId,
        botName: bot?.name ?? (run.kind === "bot" ? run.ownerName || null : null),
        conversationId: run.conversationId,
        threadId: run.threadId ? String(run.threadId) : null,
        taskId: run.rootTaskId,
        parentTaskId: null,
        scheduleId: run.scheduleId,
        scheduleName: run.scheduleTitle,
        occurrenceId: run.occurrenceId,
        scheduleRunKey: run.key,
        startedAt: run.startedAt ?? run.scheduledAt,
        scheduledAt: run.scheduledAt,
        createdAt: run.scheduledAt ?? run.startedAt ?? activityAt,
        lastActivityAt: activityAt,
        lastVisitedAt: run.threadLastVisitedAt,
        isCurrent: false,
        isSilent: silent,
        isArchived: false,
        isOffline: !primaryEnv.isConnected,
        previewText: run.error ?? run.summary ?? null,
        errorText: run.error ?? null,
      });
    }

    if (built.length === 0 && primaryEnv.environmentId && snapshot.isLoading) {
      const staleFallback = lastNonEmptyComputedByEnv.get(primaryEnv.environmentId);
      if (staleFallback) {
        return staleFallback;
      }
    }

    const computed: MobileSessionCenterComputedResult = {
      identityFor: (item: SessionCenterItem) => resolveSessionIdentity(item, botById, projectByKey),
      items: built,
      schedules: unifiedSchedules,
      itemsById: new Map(built.map((item) => [item.id, item] as const)),
      parentTaskMetaById: parentMeta,
      counts: computeSessionCenterCounts(built),
    };
    if (built.length > 0 && primaryEnv.environmentId) {
      lastNonEmptyComputedByEnv.set(primaryEnv.environmentId, computed);
    }
    writeCachedMobileSessionCenterComputed(cacheKey, computed);
    return computed;
  }, [
    enabled,
    envLabelById,
    envProjects,
    hostTasks,
    inboxTasks,
    localReadState,
    localRunReadState,
    localVisitedAtByKey,
    primaryEnv.environmentId,
    primaryEnv.isConnected,
    projectByBotvisId,
    projectByKey,
    rawProjects,
    snapshot.bots,
    snapshot.conversations,
    snapshot.isLoading,
    snapshot.occurrences,
    snapshot.projects,
    snapshot.schedules,
    snapshot.silentConversationIds,
    snapshotNowMs,
    threads,
    envLabelSignature,
  ]);

  return {
    primaryEnv,
    snapshot,
    items,
    itemsById,
    identityFor,
    counts,
    bots: snapshot.bots,
    schedules,
    projects: normalizedProjects,
    projectByKey,
    parentTaskMetaById,
    botLayout: sidebarPreferences.layout,
    pinnedBotIds: sidebarPreferences.pinnedBotIds,
    refreshOnReturn,
    refreshOnDrawerOpen,
  };
}
