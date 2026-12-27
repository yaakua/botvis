import { useEffect, useMemo, useState } from "react";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  computeSessionCenterCounts,
  type SessionCenterGroupingMode,
  resolveSessionIdentity,
  type SessionCenterItem,
  type SessionCenterParentTaskMeta,
  type SessionCenterProjectLike,
  type SessionCenterSourceFilter,
  type SessionCenterStatusFilter,
  type SessionCenterStatusKind,
} from "@t3tools/client-runtime/state/session-center";
import { isTaskRunSilenced, isTaskRunUnread } from "@t3tools/client-runtime/state/task-run-badges";
import {
  buildProjectLookup,
  isBotvisInternalThread,
  isListedThread,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "@t3tools/client-runtime/state/workspace-badges";
import { useNavigationThreadShells, useProjects } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { botvisMobileApi } from "./api";
import { isBotCompletionUnread, isThreadStatusRunning } from "./botsList.logic";
import { isInternalBotvisChatProject, normalizeProjectRootPath } from "./projectIdentity";
import {
  useAllMobileThreadLastVisitedAt,
  useBotvisMobileLocalReadState,
  useBotvisMobileSidebarPreferences,
  useBotvisWorkspaceSnapshot,
  useMobileScheduleRunReadState,
  usePrimaryBotvisEnvironment,
} from "./state";
import type { BotInboxTask, ProjectInstance } from "./types";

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
  readonly rawProject: ReturnType<typeof useProjects>[number] | null;
  readonly rawBotvisProject: ProjectInstance | null;
}

export interface MobileSessionCenterFilterState {
  readonly statusFilter: SessionCenterStatusFilter;
  readonly sourceFilter: SessionCenterSourceFilter;
  readonly groupingMode: SessionCenterGroupingMode;
  readonly searchQuery: string;
  readonly showEmptyProjects: boolean;
  readonly expandedProjectKeys: ReadonlyArray<string>;
  readonly expandedBotIds: ReadonlyArray<string>;
  readonly expandedRead: boolean;
  readonly includeArchived: boolean;
  readonly historyMode: boolean;
  readonly historyTimeRange: "1d" | "3d" | "7d" | "all";
  readonly scrollOffset: number;
}

const DEFAULT_FILTER_STATE: MobileSessionCenterFilterState = {
  statusFilter: "all",
  sourceFilter: "all",
  groupingMode: "recent",
  searchQuery: "",
  showEmptyProjects: false,
  expandedProjectKeys: [],
  expandedBotIds: [],
  expandedRead: false,
  includeArchived: false,
  historyMode: false,
  historyTimeRange: "all",
  scrollOffset: 0,
};

let persistedSessionCenterState: MobileSessionCenterFilterState = DEFAULT_FILTER_STATE;

export function getPersistedMobileSessionCenterState(): MobileSessionCenterFilterState {
  return persistedSessionCenterState;
}

export function setPersistedMobileSessionCenterState(next: MobileSessionCenterFilterState): void {
  persistedSessionCenterState = next;
}

export function useMobileSessionCenter() {
  const primaryEnv = usePrimaryBotvisEnvironment();
  const snapshot = useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const rawProjects = useProjects();
  const threads = useNavigationThreadShells();
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt();
  const localReadState = useBotvisMobileLocalReadState(primaryEnv.environmentId);
  const localRunReadState = useMobileScheduleRunReadState(primaryEnv.environmentId);
  const sidebarPreferences = useBotvisMobileSidebarPreferences(primaryEnv.environmentId);
  const workspaceEnvs = useWorkspaceEnvironments();

  const [inboxTasksByEnv, setInboxTasksByEnv] = useState<{
    readonly envId: string | null;
    readonly tasks: ReadonlyArray<BotInboxTask>;
  }>({ envId: null, tasks: [] });
  const inboxTasks =
    primaryEnv.environmentId &&
    primaryEnv.isConnected &&
    inboxTasksByEnv.envId === primaryEnv.environmentId
      ? inboxTasksByEnv.tasks
      : [];
  const [snapshotNowMs] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches Botvis inbox tasks when environment connects or refreshes
  useEffect(() => {
    const envId = primaryEnv.environmentId;
    if (!envId || !primaryEnv.isConnected) {
      return;
    }
    let cancelled = false;
    void botvisMobileApi
      .listInboxTasks(envId)
      .then((tasks) => {
        if (!cancelled) setInboxTasksByEnv({ envId, tasks });
      })
      .catch(() => {
        // Keep existing cached tasks when temporarily unreachable.
      });
    return () => {
      cancelled = true;
    };
  }, [primaryEnv.environmentId, primaryEnv.isConnected]);

  const envLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const env of workspaceEnvs) {
      if (env.environmentLabel?.trim()) {
        map.set(String(env.environmentId), env.environmentLabel.trim());
      }
    }
    return map;
  }, [workspaceEnvs]);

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
    for (const proj of rawProjects) {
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
    primaryEnv.environmentId,
    primaryEnv.isConnected,
    rawProjects,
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

  const { items, itemsById, identityFor, parentTaskMetaById } = useMemo(() => {
    const nowMs = snapshotNowMs;
    const botById = new Map(snapshot.bots.map((bot) => [bot.id, bot] as const));
    const lookupProjects = buildProjectLookup(rawProjects);

    const bestThreadByConvId = new Map<string, (typeof threads)[number]>();
    const botThreadKeys = new Set<string>();
    for (const thread of threads) {
      if (thread.deletedAt !== null) continue;
      const convId = extractConvIdFromThreadId(String(thread.id));
      if (!convId) continue;
      botThreadKeys.add(`${thread.environmentId}:${thread.id}`);
      const prev = bestThreadByConvId.get(convId);
      if (!prev || (parseMs(thread.updatedAt) || 0) > (parseMs(prev.updatedAt) || 0)) {
        bestThreadByConvId.set(convId, thread);
      }
    }

    const activeRunConvIds = new Set<string>();
    for (const occ of snapshot.occurrences) {
      if (occ.status === "running" || occ.status === "pending") {
        if (occ.rootTaskId) activeRunConvIds.add(`conv_sched_${occ.rootTaskId}`);
        activeRunConvIds.add(`conv_sched_occ_${occ.id}`);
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

    // 1. Bot conversations.
    for (const conv of snapshot.conversations) {
      if (!conv.botId) continue;
      const bot = botById.get(conv.botId);
      if (!bot || bot.enabled === false) continue;
      if (conv.id.startsWith("conv_sched_") && activeRunConvIds.has(conv.id)) continue;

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
        (linkedTask?.pendingApprovalCount ?? 0);

      let status: SessionCenterStatusKind = "idle";
      if (pendingActionCount > 0) {
        status = "attention";
      } else if (thread && isThreadStatusRunning(thread.runtime?.status)) {
        status = "running";
      } else if (!isSilent) {
        const completedAt = thread?.latestRun?.completedAt ?? null;
        const completedMs = parseMs(completedAt);
        const visitedMs = parseMs(visitedIso);
        const override = localReadState[bot.id];
        if (completedAt && Number.isFinite(completedMs)) {
          if (override?.mode === "unread" && override.targetCompletedAt === completedAt) {
            status = "unread";
          } else if (Number.isFinite(visitedMs)) {
            if (completedMs > visitedMs) status = "unread";
          } else if (isBotCompletionUnread(bot, override)) {
            status = "unread";
          }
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
        lastActivityAt:
          pickLaterIso(conv.lastMessageAt, conv.updatedAt) ?? thread?.updatedAt ?? conv.createdAt,
        lastVisitedAt: visitedIso,
        isCurrent: false,
        isSilent,
        isArchived: Boolean(conv.archivedAt),
        isOffline: !primaryEnv.isConnected,
        previewText: conv.lastMessagePreview ?? null,
      });
    }

    // 2. Direct project threads.
    for (const thread of threads) {
      if (thread.deletedAt !== null || thread.sidebarHidden === true || !isListedThread(thread)) {
        continue;
      }
      const threadKey = `${thread.environmentId}:${thread.id}`;
      if (botThreadKeys.has(threadKey) || extractConvIdFromThreadId(String(thread.id)) !== null) {
        continue;
      }
      if (String(thread.id).startsWith("bot-chat:")) continue;
      if (isBotvisInternalThread(thread)) continue;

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
      } else if (isThreadStatusRunning(thread.runtime?.status)) {
        status = "running";
      } else {
        const badge = resolveProjectThreadBadge(thread, nowMs, localLastVisitedAt);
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
        pickLaterIso(threadRuntimeUpdatedAt, threadLatestRunCompletedAt) ??
        thread.updatedAt ??
        thread.createdAt;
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
        lastActivityAt: task.updatedAt || task.createdAt || "",
        lastVisitedAt: task.readAt ?? null,
        isCurrent: false,
        isSilent: false,
        isArchived: Boolean(task.archivedAt),
        isOffline: !primaryEnv.isConnected,
        previewText: task.description || null,
      });
    }

    // 4. Scheduled task runs (keeping concurrent runs distinct via occurrenceId).
    const scheduleById = new Map(snapshot.schedules.map((s) => [s.id, s] as const));
    for (const occ of snapshot.occurrences) {
      const schedule = scheduleById.get(occ.scheduleId);
      const botId = occ.botId ?? schedule?.botId ?? null;
      const bot = botId ? botById.get(botId) : undefined;
      const silent = Boolean(occ.silent) && occ.status !== "failed";
      const runKey = `occ:${occ.id}`;
      const runLike = {
        key: runKey,
        status: occ.status,
        needsApproval: false,
        needsInput: false,
        silent,
        scheduledAt: occ.scheduledAt,
        startedAt: occ.startedAt ?? null,
        completedAt: occ.completedAt ?? null,
        threadLastVisitedAt: null,
        threadLatestRunCompletedAt: null,
        threadUpdatedAt: null,
      };
      let status: SessionCenterStatusKind = "idle";
      if (occ.status === "running") {
        status = "running";
      } else if (occ.status === "pending") {
        status = "waiting";
      } else if (!isTaskRunSilenced(runLike) && occ.status !== "skipped") {
        const unread = isTaskRunUnread(runLike, {
          localOverride: localRunReadState[runKey] ?? null,
        });
        if (unread) status = occ.status === "failed" ? "attention" : "unread";
      }
      if (silent && status === "idle") continue;

      const linkedKeys = (schedule?.targetProjectIds ?? [])
        .map((pid) => projectByBotvisId.get(pid)?.projectKey)
        .filter((k): k is string => Boolean(k));
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectByKey.get(linkedKeys[0]) ?? null) : null;
      const envId = primaryEnv.environmentId;
      const expectedConvId = occ.rootTaskId
        ? `conv_sched_${occ.rootTaskId}`
        : `conv_sched_occ_${occ.id}`;
      const hasConv = snapshot.conversations.some((c) => c.id === expectedConvId);

      built.push({
        id: `sched:${envId ?? "local"}:${occ.id}`,
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: schedule?.name ?? occ.scheduleId,
        subtitle: bot?.name ?? null,
        status,
        pendingActionCount: status === "attention" ? 1 : 0,
        hasChatSession: hasConv,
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
        conversationId: hasConv ? expectedConvId : null,
        threadId: null,
        taskId: occ.rootTaskId ?? null,
        parentTaskId: null,
        scheduleId: occ.scheduleId,
        scheduleName: schedule?.name ?? occ.scheduleId,
        occurrenceId: occ.id,
        startedAt: occ.startedAt ?? occ.scheduledAt,
        scheduledAt: occ.scheduledAt,
        lastActivityAt: occ.completedAt ?? occ.startedAt ?? occ.scheduledAt,
        lastVisitedAt: null,
        isCurrent: false,
        isSilent: silent,
        isArchived: false,
        isOffline: !primaryEnv.isConnected,
        previewText: occ.error ?? occ.contextSummary ?? null,
        errorText: occ.error ?? null,
      });
    }

    return {
      identityFor: (item: SessionCenterItem) => resolveSessionIdentity(item, botById, projectByKey),
      items: built,
      itemsById: new Map(built.map((item) => [item.id, item] as const)),
      parentTaskMetaById: parentMeta,
    };
  }, [
    envLabelById,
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
    snapshot.occurrences,
    snapshot.schedules,
    snapshot.silentConversationIds,
    snapshotNowMs,
    threads,
  ]);

  const counts = useMemo(() => computeSessionCenterCounts(items), [items]);

  return {
    primaryEnv,
    snapshot,
    items,
    itemsById,
    identityFor,
    counts,
    bots: snapshot.bots,
    projects: normalizedProjects,
    projectByKey,
    parentTaskMetaById,
    botLayout: sidebarPreferences.layout,
    pinnedBotIds: sidebarPreferences.pinnedBotIds,
  };
}
