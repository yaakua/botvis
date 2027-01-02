import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { InboxTask, ProjectInstance } from "@botvis/contracts";
import {
  hasNewerReplyThanBookmark,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  buildProjectLookup,
  isBotvisInternalThread,
  isListedThread,
  isScheduledTaskExecutionThread,
  isThreadClaimed,
  isThreadPendingApprovalOrInput,
  resolveProjectThreadBadge,
} from "@t3tools/client-runtime/state/workspace-badges";
import {
  buildLatestBotConversationIdMap,
  buildSessionCenterMarkReadPlan,
  buildSessionCenterOpenItemReadPlan,
  computeSessionCenterCounts,
  filterSessionCenterEntitiesForEnvironment,
  isSessionCenterBotConversationUnread,
  resolveSessionIdentity,
  type SessionCenterItem,
  type SessionCenterMarkReadPlan,
  type SessionCenterParentTaskMeta,
  type SessionCenterProjectLike,
  type SessionCenterStatusKind,
} from "@t3tools/client-runtime/state/session-center";
import {
  getTaskRunActivityAt,
  isTaskRunSilenced,
  isTaskRunUnread,
} from "@t3tools/client-runtime/state/task-run-badges";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { openCommandPalette } from "~/commandPaletteBus";
import { toastManager } from "~/components/ui/toast";
import { requestLocateThreadMessage } from "~/components/chat/threadMessageLocate";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useClaimedSidebarThreadKeys } from "~/product/sidebarThreadClaims";
import { useConnectedEnvironmentIds, useEnvironments } from "~/state/environments";
import { useProjects, useServerConfigs } from "~/state/entities";
import { closeQuickPreview, type QuickPreviewTarget } from "~/state/quickPreviewStore";
import { webReadLaterStore } from "~/state/readLaterStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";

import {
  bumpBotvisEventVersion,
  markBotvisBotReadOptimistic,
  markBotvisBotUnreadOptimistic,
  markBotvisInboxTasksReadOptimistic,
  openBotvisHostScheduleDrawer,
  openBotvisScheduleDrawer,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  startBotvisNewChat,
  startBotvisNewChatWithProject,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { isScheduleChildConversationId } from "../hubSelection.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
import { isThreadStatusRunning, isThreadStatusWaiting } from "./botLiveStatus.logic.ts";
import { isBotCompletionUnread } from "./BotvisSidebarSection.logic.ts";
import {
  buildSidebarTasksModel,
  type SidebarTaskRunItem,
} from "./BotvisTasksSidebarSection.logic.ts";
import { useBotvisSharedSnapshot } from "./BotvisThreadIntegration.tsx";
import { isInternalBotvisChatProject, normalizeProjectRootPath } from "./projectIdentity.logic.ts";
import {
  retainJustReadSession,
  retainJustReadSessions,
  syncSessionCenterEnvironment,
  unretainJustReadSessions,
} from "./sessionCenterStore.ts";
import {
  getTaskRunReadState,
  restoreTaskRunReadOverrides,
  setTaskRunReadOverride,
  useBotvisSchedulesSnapshot,
  useTaskRunReadState,
} from "./taskRunReadStateStore.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

function localDayStart(): number {
  return new Date(`${minuteTick.getSnapshot()}Z`).setHours(0, 0, 0, 0);
}

function currentMinuteMs(): number {
  return Date.parse(`${minuteTick.getSnapshot()}Z`);
}

function parseActiveThreadKey(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  const [envSegment, threadSegment] = segments;
  if (!envSegment || !threadSegment) return null;
  if (envSegment === "botvis" || envSegment === "settings") return null;
  try {
    return `${decodeURIComponent(envSegment)}:${decodeURIComponent(threadSegment)}`;
  } catch {
    return `${envSegment}:${threadSegment}`;
  }
}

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

function mapTaskStatusToSessionStatus(task: InboxTask): SessionCenterStatusKind {
  if (
    task.status === "needs_user" ||
    task.status === "approval" ||
    task.pendingApprovalCount > 0 ||
    (task.status === "failed" && task.needsAction)
  ) {
    return "attention";
  }
  if (task.status === "in_progress" || task.activeRunCount > 0) {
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

function extractTaskThreadId(task: InboxTask): string | null {
  const raw = task.metadata?.threadId;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function extractTaskConversationId(task: InboxTask): string | null {
  const raw = task.metadata?.conversationId;
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  return task.sourceConversationId?.trim() || null;
}

export interface SessionCenterProjectEntry extends SessionCenterProjectLike {
  readonly rawEnvironmentProject: ReturnType<typeof useProjects>[number] | null;
  readonly rawBotvisProject: ProjectInstance | null;
}

export function useSessionCenterModel() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const { environments } = useEnvironments();
  const connectedEnvIds = useConnectedEnvironmentIds();
  const serverConfigs = useServerConfigs();
  const newThreadHandler = useNewThreadHandler();
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const markThreadUnreadMutation = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });

  const {
    conversations,
    inboxTasks,
    localBotReadState,
    selectedBotId,
    selectedConversationByBot,
    sidebarLayout,
    sidebarPinnedBotIds,
    sseStatus,
    workspaceMode,
  } = useBotvisStore();
  const { bots, threads: activeEnvThreads, livePreviewByThreadKey } = useLiveBotRoster();
  const sharedSnapshot = useBotvisSharedSnapshot(activeEnvironmentId);
  const allProjects = useProjects();
  const rawProjects = useMemo(
    () => filterSessionCenterEntitiesForEnvironment(allProjects, activeEnvironmentId),
    [activeEnvironmentId, allProjects],
  );
  const claimedThreadKeys = useClaimedSidebarThreadKeys();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const projectOrder = useUiStateStore((state) => state.projectOrder);
  const localRunReadState = useTaskRunReadState();
  const { schedules, occurrences } = useBotvisSchedulesSnapshot(activeEnvironmentId);
  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );
  const today = useSyncExternalStore(minuteTick.subscribe, localDayStart, localDayStart);

  // Sync Session Center's per-environment view state when environment changes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores per-environment filter/scroll state when active environment changes
  useEffect(() => {
    syncSessionCenterEnvironment(activeEnvironmentId);
  }, [activeEnvironmentId]);

  const connectedEnvSet = useMemo(
    () => new Set<string>(connectedEnvIds.map(String)),
    [connectedEnvIds],
  );

  const environmentLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const env of environments) {
      const label = env.label?.trim();
      if (label) {
        map.set(String(env.environmentId), label);
      }
    }
    return map;
  }, [environments]);

  const isOffline =
    sseStatus === "offline" ||
    (activeEnvironmentId !== null &&
      connectedEnvSet.size > 0 &&
      !connectedEnvSet.has(String(activeEnvironmentId)));

  const currentNowMs = useSyncExternalStore(minuteTick.subscribe, currentMinuteMs, currentMinuteMs);

  const normalizedProjects = useMemo<SessionCenterProjectEntry[]>(() => {
    const botvisById = new Map<string, ProjectInstance>();
    const botvisByPath = new Map<string, ProjectInstance>();
    for (const bp of sharedSnapshot.projects) {
      if (isInternalBotvisChatProject(bp)) continue;
      botvisById.set(bp.id, bp);
      const normRoot = normalizeProjectRootPath(bp.workspaceRoot);
      if (normRoot) botvisByPath.set(normRoot, bp);
      const normReal = normalizeProjectRootPath(bp.realPath);
      if (normReal) botvisByPath.set(normReal, bp);
    }

    const orderIndex = new Map<string, number>();
    projectOrder.forEach((key, idx) => orderIndex.set(key, idx));

    const entries: SessionCenterProjectEntry[] = [];
    for (const proj of rawProjects) {
      const envIdStr = String(proj.environmentId);
      const scratchRoot = serverConfigs.get(proj.environmentId)?.scratchWorkspaceRoot;
      if (isScratchProject(proj, scratchRoot)) continue;
      if (
        isInternalBotvisChatProject({
          id: proj.id,
          name: proj.title,
          workspaceRoot: proj.workspaceRoot,
        })
      ) {
        continue;
      }
      const normPath = normalizeProjectRootPath(proj.workspaceRoot);
      const matched =
        (envIdStr === activeEnvironmentId ? botvisById.get(proj.id) : undefined) ??
        (normPath ? botvisByPath.get(normPath) : undefined) ??
        null;
      const projectKey = `${envIdStr}:${proj.id}`;
      const tags = matched
        ? Array.from(new Set([...matched.userTags, ...matched.derivedTags]))
        : [];
      entries.push({
        id: matched?.id ?? proj.id,
        projectKey,
        environmentId: envIdStr,
        environmentLabel: environmentLabelById.get(envIdStr) ?? null,
        name: proj.title.trim() || matched?.name || proj.id,
        path: proj.workspaceRoot,
        rootGroupId: matched?.rootGroupId ?? null,
        tags,
        kind: matched?.kind ?? null,
        archived: proj.archivedAt != null,
        pinned: proj.pinnedAt != null,
        offline: connectedEnvSet.size > 0 && !connectedEnvSet.has(envIdStr),
        isScratch: false,
        status: matched?.status ?? "active",
        rawEnvironmentProject: proj,
        rawBotvisProject: matched,
      });
    }

    entries.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const aIdx = orderIndex.get(a.projectKey) ?? orderIndex.get(a.path ?? "");
      const bIdx = orderIndex.get(b.projectKey) ?? orderIndex.get(b.path ?? "");
      if (aIdx !== undefined && bIdx !== undefined && aIdx !== bIdx) return aIdx - bIdx;
      if (aIdx !== undefined) return -1;
      if (bIdx !== undefined) return 1;
      return a.name.localeCompare(b.name);
    });
    return entries;
  }, [
    activeEnvironmentId,
    connectedEnvSet,
    environmentLabelById,
    projectOrder,
    rawProjects,
    serverConfigs,
    sharedSnapshot.projects,
  ]);

  const projectEntryByKey = useMemo(() => {
    const map = new Map<string, SessionCenterProjectEntry>();
    for (const entry of normalizedProjects) {
      map.set(entry.projectKey, entry);
    }
    return map;
  }, [normalizedProjects]);

  const projectEntryByBotvisId = useMemo(() => {
    const map = new Map<string, SessionCenterProjectEntry>();
    for (const entry of normalizedProjects) {
      if (entry.rawBotvisProject) {
        map.set(entry.rawBotvisProject.id, entry);
      }
      map.set(entry.id, entry);
    }
    return map;
  }, [normalizedProjects]);

  const liveThreads = activeEnvThreads;

  const taskRunsModel = useMemo(
    () =>
      buildSidebarTasksModel({
        schedules,
        occurrences,
        bots,
        conversations,
        threads: liveThreads,
        hostTasks: hostTasksQuery.data?.tasks,
        environmentId: activeEnvironmentId,
        locale,
        now: new Date(today),
      }),
    [
      activeEnvironmentId,
      bots,
      conversations,
      hostTasksQuery.data?.tasks,
      liveThreads,
      locale,
      occurrences,
      schedules,
      today,
    ],
  );

  const activeConversationId =
    pathname === "/botvis" && workspaceMode === "bot" && selectedBotId
      ? (selectedConversationByBot[selectedBotId] ?? null)
      : null;
  const activeThreadKey = useMemo(() => parseActiveThreadKey(pathname), [pathname]);

  const { items, itemsById, identityFor, parentTaskMetaById, allProjectsForScope } = useMemo(() => {
    const botById = new Map(bots.map((bot) => [bot.id, bot] as const));
    const projectsByKey = buildProjectLookup(rawProjects);

    const scheduledThreadKeys = new Set<string>();
    const activeRunConvIds = new Set<string>();
    const runByOccurrenceKey = new Map<string, SidebarTaskRunItem>();
    for (const run of taskRunsModel.allRuns) {
      if (run.threadId && run.environmentId) {
        scheduledThreadKeys.add(`${run.environmentId}:${run.threadId}`);
      }
      if (
        run.conversationId &&
        (run.status === "running" ||
          run.status === "pending" ||
          run.needsApproval ||
          run.needsInput)
      ) {
        activeRunConvIds.add(run.conversationId);
      }
      runByOccurrenceKey.set(run.key, run);
    }

    const bestThreadByConvId = new Map<string, (typeof liveThreads)[number]>();
    const botThreadKeys = new Set<string>();
    for (const thread of liveThreads) {
      if (thread.deletedAt !== null) continue;
      const convId = conversationIdForHostThread(thread);
      if (!convId) continue;
      botThreadKeys.add(`${thread.environmentId}:${thread.id}`);
      const prev = bestThreadByConvId.get(convId);
      if (!prev) {
        bestThreadByConvId.set(convId, thread);
      } else {
        const prevMs = parseMs(prev.updatedAt) || 0;
        const nextMs = parseMs(thread.updatedAt) || 0;
        if (nextMs > prevMs) bestThreadByConvId.set(convId, thread);
      }
    }

    // Index explicit task links so tasks backed by existing chats merge cleanly without duplicating rows.
    const taskByConvId = new Map<string, InboxTask>();
    const taskByThreadId = new Map<string, InboxTask>();
    const parentMeta = new Map<string, SessionCenterParentTaskMeta>();
    const childrenCountByParent = new Map<string, number>();

    for (const task of inboxTasks) {
      if (task.parentTaskId) {
        childrenCountByParent.set(
          task.parentTaskId,
          (childrenCountByParent.get(task.parentTaskId) ?? 0) + 1,
        );
      }
      parentMeta.set(task.id, {
        id: task.id,
        title: task.title,
        status: mapTaskStatusToSessionStatus(task),
        pendingActionCount: task.pendingApprovalCount,
      });
      const convId = extractTaskConversationId(task);
      if (convId && !taskByConvId.has(convId)) {
        taskByConvId.set(convId, task);
      }
      const tid = extractTaskThreadId(task);
      if (tid && !taskByThreadId.has(tid)) {
        taskByThreadId.set(tid, task);
      }
    }

    const built: SessionCenterItem[] = [];
    const consumedTaskIds = new Set<string>();
    const latestBotConvIdByBotId = buildLatestBotConversationIdMap(conversations);

    // 1. Bot conversations (excluding schedule child conversations owned by step 4).
    for (const conv of conversations) {
      if (!conv.botId) continue;
      const bot = botById.get(conv.botId);
      if (!bot || bot.enabled === false) continue;

      const isSchedChild = isScheduleChildConversationId(conv.id);
      if (isSchedChild) {
        // Schedule runs (active, unread, and recent) are owned exclusively by step 4.
        continue;
      }

      const thread = bestThreadByConvId.get(conv.id) ?? null;
      const threadKey = thread ? `${thread.environmentId}:${thread.id}` : null;
      const localVisitedAt = threadKey ? threadLastVisitedAtById[threadKey] : undefined;
      const visitedIso = pickLaterIso(thread?.lastVisitedAt, localVisitedAt);
      const isCurrent = activeConversationId !== null && conv.id === activeConversationId;
      const linkedTask = taskByConvId.get(conv.id) ?? null;
      if (linkedTask) consumedTaskIds.add(linkedTask.id);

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
      } else if (!isCurrent && !conv.silent) {
        const localBotOverride = localBotReadState[bot.id];
        if (
          isSessionCenterBotConversationUnread({
            completedAt: thread?.latestRun?.completedAt ?? null,
            completedStatus: thread?.latestRun?.status ?? null,
            threadLastVisitedAt: thread?.lastVisitedAt ?? null,
            localThreadVisitedAt: localVisitedAt ?? null,
            botLastReadAt: bot.lastReadAt ?? null,
            botLocalReadOverride: localBotOverride,
            botCompletionUnread: isBotCompletionUnread(bot, localBotOverride),
            isLatestBotConversation: latestBotConvIdByBotId.get(bot.id) === conv.id,
          })
        ) {
          status = "unread";
        }
      }

      if (conv.silent && status === "unread") {
        status = "idle";
      }

      const projectEntry = conv.projectId
        ? (projectEntryByBotvisId.get(conv.projectId) ?? null)
        : null;
      const linkedTaskProjectIds = linkedTask?.linkedProjectIds ?? [];
      const linkedKeys = Array.from(
        new Set([
          ...(projectEntry ? [projectEntry.projectKey] : []),
          ...linkedTaskProjectIds
            .map((pid) => projectEntryByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ]),
      );
      const linkedNames = linkedKeys
        .map((k) => projectEntryByKey.get(k)?.name)
        .filter((n): n is string => Boolean(n));
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectEntryByKey.get(linkedKeys[0]) ?? null) : null;
      const envId = thread ? String(thread.environmentId) : activeEnvironmentId;

      const lastActivityAt =
        pickLaterIso(
          pickLaterIso(conv.lastMessageAt, conv.updatedAt),
          pickLaterIso(
            thread?.runtime?.updatedAt,
            thread?.latestRun?.completedAt ?? thread?.updatedAt,
          ),
        ) ?? conv.createdAt;
      const preview =
        (status === "running" && threadKey ? livePreviewByThreadKey[threadKey] : null) ??
        conv.lastMessagePreview ??
        thread?.source.latestVisibleMessage?.text ??
        null;

      built.push({
        id: `conv:${conv.id}`,
        sourceKind: linkedTask ? "task" : isSchedChild ? "schedule" : "chat",
        ownerKind: linkedTask ? "task" : "bot",
        title: conv.title.trim() || bot.name,
        subtitle: bot.name,
        status,
        pendingActionCount,
        hasChatSession: true,
        environmentId: envId,
        environmentLabel: envId ? (environmentLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedNames,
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
        createdAt: conv.createdAt,
        lastActivityAt,
        lastVisitedAt: visitedIso,
        isCurrent,
        isSilent: conv.silent === true,
        isArchived: Boolean(conv.archivedAt),
        isOffline: envId !== null && connectedEnvSet.size > 0 && !connectedEnvSet.has(envId),
        previewText: preview,
      });
    }

    // 2. Project threads (direct threads not owned by a Bot conversation or scheduled execution).
    for (const thread of liveThreads) {
      if (thread.deletedAt !== null || thread.sidebarHidden === true || !isListedThread(thread)) {
        continue;
      }
      const threadKey = `${thread.environmentId}:${thread.id}`;
      if (botThreadKeys.has(threadKey) || conversationIdForHostThread(thread) !== null) continue;
      if (String(thread.id).startsWith("bot-chat:")) continue;
      if (isBotvisInternalThread(thread)) continue;
      if (isScheduledTaskExecutionThread(thread, scheduledThreadKeys)) continue;
      if (
        claimedThreadKeys &&
        isThreadClaimed(claimedThreadKeys, thread.environmentId, threadKey)
      ) {
        continue;
      }

      const rawProject = projectsByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
      if (
        rawProject &&
        isInternalBotvisChatProject({
          id: rawProject.id,
          name: rawProject.title,
          workspaceRoot: rawProject.workspaceRoot,
        })
      ) {
        continue;
      }
      const projectKey = `${thread.environmentId}:${thread.projectId}`;
      const projectEntry = projectEntryByKey.get(projectKey) ?? null;
      const linkedTask = taskByThreadId.get(String(thread.id)) ?? null;
      if (linkedTask) consumedTaskIds.add(linkedTask.id);

      const localLastVisitedAt = threadLastVisitedAtById[threadKey];
      const visitedIso = pickLaterIso(thread.lastVisitedAt, localLastVisitedAt);
      const isCurrent = activeThreadKey !== null && activeThreadKey === threadKey;

      const pendingActionCount =
        (thread.hasPendingApprovals ? 1 : 0) +
        (thread.hasPendingUserInput ? 1 : 0) +
        (thread.pendingSubagentRequest != null ? 1 : 0) +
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
      } else if (!isCurrent) {
        const effectiveThread =
          visitedIso && visitedIso !== thread.lastVisitedAt
            ? { ...thread, lastVisitedAt: visitedIso }
            : thread;
        const badge = resolveProjectThreadBadge(effectiveThread, currentNowMs, localLastVisitedAt);
        if (badge === "pending_approval") status = "attention";
        else if (badge === "running") status = "running";
        else if (badge === "unread") {
          status = thread.runtime?.lastError || thread.source.lastError ? "attention" : "unread";
        }
      }

      const hasActivity =
        status !== "idle" ||
        isCurrent ||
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
      const linkedNames = linkedKeys
        .map((k) => projectEntryByKey.get(k)?.name ?? (k === projectKey ? rawProject?.title : null))
        .filter((n): n is string => Boolean(n));
      const isCrossProject = linkedKeys.length > 1;
      const envId = String(thread.environmentId);
      const lastActivityAt =
        pickLaterIso(
          pickLaterIso(thread.runtime?.updatedAt, thread.latestRun?.completedAt),
          pickLaterIso(thread.latestUserMessageAt, thread.updatedAt),
        ) ?? thread.createdAt;

      built.push({
        id: `thread:${threadKey}`,
        sourceKind: linkedTask ? "task" : "chat",
        ownerKind: linkedTask ? "task" : "project",
        title: thread.title.trim() || rawProject?.title || "Project",
        subtitle: projectEntry?.name ?? rawProject?.title ?? null,
        status,
        pendingActionCount,
        hasChatSession: true,
        environmentId: envId,
        environmentLabel: environmentLabelById.get(envId) ?? null,
        projectId: isCrossProject ? null : (projectEntry?.id ?? thread.projectId),
        projectKey: isCrossProject ? null : projectKey,
        projectName: isCrossProject ? null : (projectEntry?.name ?? rawProject?.title ?? null),
        projectPath: isCrossProject
          ? null
          : (projectEntry?.path ?? rawProject?.workspaceRoot ?? null),
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedNames,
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
        lastActivityAt,
        lastVisitedAt: visitedIso,
        isCurrent,
        isSilent: false,
        isArchived: thread.archivedAt !== null || rawProject?.archivedAt != null,
        isOffline: connectedEnvSet.size > 0 && !connectedEnvSet.has(envId),
        previewText:
          (status === "running" ? livePreviewByThreadKey[threadKey] : null) ??
          thread.source.latestVisibleMessage?.text ??
          null,
        errorText: thread.runtime?.lastError ?? thread.source.lastError ?? null,
      });
    }

    // 3. Standalone tasks without an existing chat session (queued, active, actionable, or unread).
    for (const task of inboxTasks) {
      if (consumedTaskIds.has(task.id)) continue;
      if (task.scheduleId) continue;
      const status = mapTaskStatusToSessionStatus(task);
      const childCount = childrenCountByParent.get(task.id) ?? task.childCount;
      const isParentSummaryOnly =
        childCount > 0 && status !== "attention" && task.pendingApprovalCount === 0;
      if (status === "idle" && !task.archivedAt && !isParentSummaryOnly) continue;

      const linkedKeys = Array.from(
        new Set(
          [...(task.primaryProjectId ? [task.primaryProjectId] : []), ...task.linkedProjectIds]
            .map((pid) => projectEntryByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ),
      );
      const linkedNames = linkedKeys
        .map((k) => projectEntryByKey.get(k)?.name)
        .filter((n): n is string => Boolean(n));
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectEntryByKey.get(linkedKeys[0]) ?? null) : null;
      const botId = task.assignedBotId ?? null;
      const bot = botId ? botById.get(botId) : undefined;
      const envId = activeEnvironmentId;

      built.push({
        id: `task:${envId ?? "local"}:${task.id}`,
        sourceKind: "task",
        ownerKind: "task",
        title: task.title,
        subtitle: bot?.name ?? singleProject?.name ?? null,
        status,
        pendingActionCount: task.pendingApprovalCount || (status === "attention" ? 1 : 0),
        hasChatSession: false,
        environmentId: envId,
        environmentLabel: envId ? (environmentLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedNames,
        isCrossProject,
        botId: bot?.id ?? null,
        botName: bot?.name ?? null,
        conversationId: extractTaskConversationId(task),
        threadId: extractTaskThreadId(task),
        taskId: task.id,
        parentTaskId: task.parentTaskId,
        isParentSummaryOnly,
        scheduleId: null,
        scheduleName: null,
        occurrenceId: null,
        startedAt: null,
        scheduledAt: null,
        createdAt: task.createdAt,
        lastActivityAt: task.updatedAt || task.createdAt,
        lastVisitedAt: task.readAt ?? null,
        isCurrent: false,
        isSilent: false,
        isArchived: Boolean(task.archivedAt),
        isOffline: envId !== null && connectedEnvSet.size > 0 && !connectedEnvSet.has(envId),
        previewText: task.description?.trim() || null,
      });
    }

    // 4. Scheduled task runs (keeping concurrent runs distinct via occurrenceId, isolating silent logs).
    const scheduleById = new Map(schedules.map((s) => [s.id, s] as const));
    for (const run of taskRunsModel.allRuns) {
      const envId = run.environmentId ?? activeEnvironmentId;
      const schedule = run.source === "botvis" ? scheduleById.get(run.scheduleId) : undefined;
      const hostProjectKey =
        run.projectId && envId && projectEntryByKey.has(`${envId}:${run.projectId}`)
          ? `${envId}:${run.projectId}`
          : run.projectId
            ? (projectEntryByBotvisId.get(run.projectId)?.projectKey ?? null)
            : null;
      const rawProjectIds = schedule?.targetProjectIds ?? [];
      const linkedKeys = Array.from(
        new Set([
          ...(hostProjectKey ? [hostProjectKey] : []),
          ...rawProjectIds
            .map((pid) => projectEntryByBotvisId.get(pid)?.projectKey)
            .filter((k): k is string => Boolean(k)),
        ]),
      );
      const linkedNames = linkedKeys
        .map((k) => projectEntryByKey.get(k)?.name)
        .filter((n): n is string => Boolean(n));
      const isCrossProject = linkedKeys.length > 1;
      const singleProject =
        !isCrossProject && linkedKeys[0] ? (projectEntryByKey.get(linkedKeys[0]) ?? null) : null;

      const silent = isTaskRunSilenced(run) || run.status === "skipped";
      let status: SessionCenterStatusKind = "idle";
      if (run.needsApproval || run.needsInput) {
        status = "attention";
      } else if (run.status === "running") {
        status = "running";
      } else if (run.status === "pending") {
        status = "waiting";
      } else if (!silent) {
        const threadKey =
          run.environmentId && run.threadId ? `${run.environmentId}:${run.threadId}` : null;
        const unread = isTaskRunUnread(run, {
          localOverride: localRunReadState[run.key] ?? null,
          localThreadLastVisitedAt: threadKey ? (threadLastVisitedAtById[threadKey] ?? null) : null,
        });
        if (unread) {
          status = run.status === "failed" ? "attention" : "unread";
        }
      }

      // Skip silent completed runs unless currently running/pending/needs-action (they stay in history/task records).
      if (silent && status === "idle") {
        continue;
      }

      const occurrenceKey = run.occurrenceId ?? run.key;
      const activityAt = getTaskRunActivityAt(run);
      built.push({
        id: `sched:${envId ?? "local"}:${occurrenceKey}`,
        sourceKind: "schedule",
        ownerKind: "schedule",
        title: run.scheduleName,
        subtitle: run.botName ?? null,
        status,
        pendingActionCount:
          run.needsApproval || run.needsInput ? 1 : status === "attention" ? 1 : 0,
        hasChatSession: Boolean(run.conversationId || (run.threadId && run.hasSession)),
        environmentId: envId,
        environmentLabel: envId ? (environmentLabelById.get(envId) ?? null) : null,
        projectId: singleProject?.id ?? null,
        projectKey: singleProject?.projectKey ?? null,
        projectName: singleProject?.name ?? null,
        projectPath: singleProject?.path ?? null,
        linkedProjectKeys: linkedKeys,
        linkedProjectNames: linkedNames,
        isCrossProject,
        botId: run.botId,
        botName: run.botName,
        conversationId: run.conversationId,
        threadId: run.threadId,
        taskId: run.rootTaskId,
        parentTaskId: null,
        scheduleId: run.scheduleId,
        scheduleName: run.scheduleName,
        occurrenceId: run.occurrenceId,
        scheduleRunKey: run.key,
        startedAt: run.startedAt ?? run.scheduledAt,
        scheduledAt: run.scheduledAt,
        createdAt: run.scheduledAt ?? run.startedAt ?? activityAt,
        lastActivityAt: activityAt,
        lastVisitedAt: run.threadLastVisitedAt,
        isCurrent: Boolean(run.conversationId && activeConversationId === run.conversationId),
        isSilent: silent,
        isArchived: false,
        isOffline: envId !== null && connectedEnvSet.size > 0 && !connectedEnvSet.has(envId),
        previewText: run.error ?? run.summary ?? null,
        errorText: run.error ?? null,
      });
    }

    const byId = new Map(built.map((item) => [item.id, item] as const));
    return {
      identityFor: (item: SessionCenterItem) =>
        resolveSessionIdentity(item, botById, projectEntryByKey),
      items: built,
      itemsById: byId,
      parentTaskMetaById: parentMeta,
      allProjectsForScope: normalizedProjects,
    };
  }, [
    activeConversationId,
    activeEnvironmentId,
    activeThreadKey,
    bots,
    claimedThreadKeys,
    connectedEnvSet,
    conversations,
    currentNowMs,
    environmentLabelById,
    inboxTasks,
    livePreviewByThreadKey,
    liveThreads,
    localBotReadState,
    localRunReadState,
    normalizedProjects,
    projectEntryByBotvisId,
    projectEntryByKey,
    rawProjects,
    schedules,
    taskRunsModel.allRuns,
    threadLastVisitedAtById,
  ]);

  const counts = useMemo(() => computeSessionCenterCounts(items), [items]);

  const runByOccurrenceKey = useMemo(() => {
    const map = new Map<string, SidebarTaskRunItem>();
    for (const run of taskRunsModel.allRuns) {
      map.set(run.key, run);
      if (run.occurrenceId) map.set(run.occurrenceId, run);
    }
    return map;
  }, [taskRunsModel.allRuns]);

  const applySessionReadPlan = useCallback(
    (plan: SessionCenterMarkReadPlan) => {
      const uiState = useUiStateStore.getState();

      for (const visit of plan.threadVisits) {
        const scopedKey = `${visit.environmentId}:${visit.threadId}`;
        uiState.markThreadVisited(scopedKey, visit.visitedAt);
        if (visit.syncServer) {
          void visitThreadMutation({
            environmentId: visit.environmentId as EnvironmentId,
            input: {
              threadId: ThreadId.make(visit.threadId),
              visitedAt: visit.visitedAt,
            },
          });
        }
      }

      for (const runRead of plan.scheduleRunReads) {
        const run =
          runByOccurrenceKey.get(runRead.key) ??
          (runRead.occurrenceId ? runByOccurrenceKey.get(runRead.occurrenceId) : undefined);
        const key = run?.key ?? runRead.key;
        setTaskRunReadOverride(key, { mode: "read", readAt: runRead.readAt });
      }

      for (const botRead of plan.botReads) {
        if (!botRead.conversationId) {
          markBotvisBotReadOptimistic(botRead.botId, botRead.readAt);
        }
        void api
          .markBotRead(botRead.botId, {
            readAt: botRead.readAt,
            ...(botRead.conversationId ? { conversationId: botRead.conversationId } : {}),
          })
          .catch(() => {});
      }

      if (plan.taskIds.length > 0) {
        markBotvisInboxTasksReadOptimistic(plan.taskIds, plan.readAt);
        void api
          .markTasksRead(plan.taskIds)
          .then(() => {
            bumpBotvisEventVersion();
          })
          .catch(() => {});
      }
    },
    [api, runByOccurrenceKey, visitThreadMutation],
  );

  const selectItem = useCallback(
    async (item: SessionCenterItem): Promise<boolean> => {
      const openReadPlan = buildSessionCenterOpenItemReadPlan(item);
      const retainIfTracked = () => {
        if (item.status === "unread") {
          retainJustReadSession(item.id, "read");
        } else if (item.status === "running") {
          retainJustReadSession(item.id, "completed");
        }
      };

      try {
        if (item.sourceKind === "schedule" && item.occurrenceId) {
          const run = runByOccurrenceKey.get(item.occurrenceId);
          if (item.conversationId && item.botId) {
            retainIfTracked();
            applySessionReadPlan(openReadPlan);
            setBotvisDraftConversation(item.botId, false);
            selectBotvisBot(item.botId);
            selectBotvisConversation(item.botId, item.conversationId);
            setBotvisSettingsOpen(false);
            setBotvisWorkspaceMode("bot");
            if (pathname !== "/botvis") {
              await navigate({ to: "/$", params: { _splat: "botvis" } });
            }
          } else if (run?.source === "botvis") {
            const ensured = await api.ensureScheduleOccurrenceSession(item.occurrenceId);
            retainIfTracked();
            applySessionReadPlan(openReadPlan);
            upsertBotvisConversation(ensured.conversation, activeEnvironmentId);
            bumpBotvisEventVersion();
            setBotvisSettingsOpen(false);
            setBotvisWorkspaceMode("bot");
            setBotvisDraftConversation(ensured.botId, false);
            selectBotvisBot(ensured.botId);
            selectBotvisConversation(ensured.botId, ensured.conversation.id);
            if (pathname !== "/botvis") {
              await navigate({ to: "/$", params: { _splat: "botvis" } });
            }
          } else if (item.scheduleId && run?.source === "host" && item.environmentId) {
            retainIfTracked();
            applySessionReadPlan(openReadPlan);
            openBotvisHostScheduleDrawer(item.scheduleId, item.environmentId);
          } else if (item.scheduleId) {
            retainIfTracked();
            applySessionReadPlan(openReadPlan);
            openBotvisScheduleDrawer(item.scheduleId);
          } else {
            retainIfTracked();
            applySessionReadPlan(openReadPlan);
          }
          return true;
        }

        if (item.conversationId && item.botId) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan);
          setBotvisDraftConversation(item.botId, false);
          selectBotvisBot(item.botId);
          selectBotvisConversation(item.botId, item.conversationId);
          setBotvisSettingsOpen(false);
          setBotvisWorkspaceMode("bot");
          if (pathname !== "/botvis") {
            await navigate({ to: "/$", params: { _splat: "botvis" } });
          }
          return true;
        }

        if (item.threadId && item.environmentId) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan);
          await navigate({
            to: "/$environmentId/$threadId",
            params: {
              environmentId: item.environmentId,
              threadId: item.threadId,
            },
          });
          return true;
        }

        if (item.taskId) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan);
          openBotvisTaskDrawer(item.taskId);
          return true;
        }

        if (item.scheduleId) {
          retainIfTracked();
          applySessionReadPlan(openReadPlan);
          openBotvisScheduleDrawer(item.scheduleId);
          return true;
        }
        return false;
      } catch {
        toastManager.add({
          type: "error",
          title: t("Could not open session", "无法打开会话"),
          description: t(
            "Check your connection and try again. Unread status was kept.",
            "请检查连接后重试，原未读状态已保留。",
          ),
        });
        return false;
      }
    },
    [activeEnvironmentId, api, applySessionReadPlan, navigate, pathname, runByOccurrenceKey, t],
  );

  const markAllUnreadRead = useCallback((): number => {
    const plan = buildSessionCenterMarkReadPlan(items);
    if (plan.itemIds.length === 0) return 0;

    const uiState = useUiStateStore.getState();
    const prevThreadVisits = plan.threadVisits.map((visit) => {
      const scopedKey = `${visit.environmentId}:${visit.threadId}`;
      const matched = items.find(
        (item) => item.environmentId === visit.environmentId && item.threadId === visit.threadId,
      );
      return {
        visit,
        scopedKey,
        activityAt: matched?.lastActivityAt ?? visit.visitedAt,
        prevLocalVisitedAt: uiState.threadLastVisitedAtById[scopedKey],
      };
    });
    const prevBotUnreads = plan.botReads
      .filter((botRead) => !botRead.conversationId)
      .map((botRead) => {
        const bot = bots.find((b) => b.id === botRead.botId);
        return {
          botId: botRead.botId,
          completedAt: bot?.lastCompletedAt ?? botRead.readAt,
        };
      });
    const prevRunOverrides = { ...getTaskRunReadState() };

    retainJustReadSessions(plan.itemIds, "read");
    applySessionReadPlan(plan);

    const markedCount = plan.itemIds.length;
    let undone = false;
    const toastId = toastManager.add({
      type: "success",
      title: t(
        `Marked ${markedCount} unread as read`,
        `已将 ${markedCount} 条未读标为已读（保留稍后看和待我处理）`,
      ),
      actionProps: {
        children: t("Undo", "撤销"),
        onClick: () => {
          if (undone) return;
          undone = true;
          unretainJustReadSessions(plan.itemIds);
          const currentUiState = useUiStateStore.getState();
          for (const entry of prevThreadVisits) {
            currentUiState.markThreadUnread(entry.scopedKey, entry.activityAt);
            if (entry.visit.syncServer) {
              void markThreadUnreadMutation({
                environmentId: entry.visit.environmentId as EnvironmentId,
                input: { threadId: ThreadId.make(entry.visit.threadId) },
              });
            }
          }
          for (const botEntry of prevBotUnreads) {
            markBotvisBotUnreadOptimistic(botEntry.botId, botEntry.completedAt);
          }
          restoreTaskRunReadOverrides(prevRunOverrides);
          toastManager.close(toastId);
        },
      },
    });
    return markedCount;
  }, [applySessionReadPlan, bots, items, markThreadUnreadMutation, t]);

  const selectSavedBookmark = useCallback(
    async (bookmark: SavedReplyBookmark): Promise<boolean> => {
      const matchedItem = items.find(
        (item) =>
          item.environmentId === bookmark.environmentId &&
          (item.threadId === bookmark.threadId ||
            (bookmark.conversationId !== null && item.conversationId === bookmark.conversationId)),
      );
      const hasNewer = hasNewerReplyThanBookmark(bookmark, {
        lastCompletedAt: matchedItem?.lastActivityAt ?? null,
      });

      if (hasNewer) {
        webReadLaterStore.enterAnchoredSavedView(bookmark, true);
      } else {
        webReadLaterStore.exitAnchoredSavedView(bookmark.threadKey);
      }

      const ref = {
        environmentId: EnvironmentId.make(bookmark.environmentId),
        threadId: ThreadId.make(bookmark.threadId),
      };

      if (bookmark.conversationId && bookmark.botId) {
        setBotvisDraftConversation(bookmark.botId, false);
        selectBotvisBot(bookmark.botId);
        selectBotvisConversation(bookmark.botId, bookmark.conversationId);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        if (!hasNewer && matchedItem) {
          applySessionReadPlan(buildSessionCenterOpenItemReadPlan(matchedItem));
        }
        if (pathname !== "/botvis") {
          await navigate({ to: "/$", params: { _splat: "botvis" } });
        }
      } else {
        if (!hasNewer && matchedItem) {
          applySessionReadPlan(buildSessionCenterOpenItemReadPlan(matchedItem));
        }
        await navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: bookmark.environmentId,
            threadId: bookmark.threadId,
          },
        });
      }

      if (bookmark.messageId) {
        requestLocateThreadMessage(ref, bookmark.messageId);
      }
      return true;
    },
    [applySessionReadPlan, items, navigate, pathname],
  );

  const openQuickPreviewTarget = useCallback(
    async (target: QuickPreviewTarget): Promise<boolean> => {
      closeQuickPreview();
      if (target.savedBookmark) {
        return selectSavedBookmark(target.savedBookmark);
      }
      const existing = itemsById.get(target.itemId);
      if (existing) {
        return selectItem(existing);
      }
      if (target.conversationId && target.botId) {
        setBotvisDraftConversation(target.botId, false);
        selectBotvisBot(target.botId);
        selectBotvisConversation(target.botId, target.conversationId);
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        if (pathname !== "/botvis") {
          await navigate({ to: "/$", params: { _splat: "botvis" } });
        }
        return true;
      }
      if (target.environmentId && target.threadId) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: target.environmentId,
            threadId: target.threadId,
          },
        });
        return true;
      }
      return false;
    },
    [itemsById, navigate, pathname, selectItem, selectSavedBookmark],
  );

  const newProjectSession = useCallback(
    async (project: SessionCenterProjectEntry): Promise<boolean> => {
      if (project.offline) {
        toastManager.add({
          type: "error",
          title: t("Environment offline", "目标环境已离线"),
          description: t(
            `${project.environmentLabel ?? project.environmentId} is disconnected. Reconnect before creating a session in ${project.name}.`,
            `${project.environmentLabel ?? project.environmentId} 当前不可用，请重连后再于「${project.name}」新建会话（不会改投其他设备）。`,
          ),
        });
        return false;
      }
      if (!project.rawEnvironmentProject) {
        toastManager.add({
          type: "error",
          title: t("Project unavailable", "项目不可用"),
          description: t(
            "This project is not registered in the current environment.",
            "当前环境尚未注册该项目，请先检查或重新添加。",
          ),
        });
        return false;
      }
      await newThreadHandler(
        scopeProjectRef(
          project.rawEnvironmentProject.environmentId,
          project.rawEnvironmentProject.id,
        ),
      );
      return true;
    },
    [newThreadHandler, t],
  );

  const newBotSession = useCallback(
    (botId: string) => {
      startBotvisNewChat(botId);
      if (pathname !== "/botvis") {
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
    },
    [navigate, pathname],
  );

  const letBotHandleProject = useCallback(
    (botId: string, project: SessionCenterProjectEntry) => {
      startBotvisNewChatWithProject(botId, {
        id: project.rawBotvisProject?.id ?? project.id,
        name: project.name,
      });
      if (pathname !== "/botvis") {
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
    },
    [navigate, pathname],
  );

  const newScratchSession = useCallback(async () => {
    const scratch = rawProjects.find((proj) => {
      const scratchRoot = serverConfigs.get(proj.environmentId)?.scratchWorkspaceRoot;
      return isScratchProject(proj, scratchRoot) && proj.archivedAt == null;
    });
    if (scratch) {
      await newThreadHandler(scopeProjectRef(scratch.environmentId, scratch.id));
      return;
    }
    if (bots[0]) {
      newBotSession(bots[0].id);
      return;
    }
    openCommandPalette({ open: "add-project" });
  }, [bots, newBotSession, newThreadHandler, rawProjects, serverConfigs]);

  const addProject = useCallback(() => {
    openCommandPalette({ open: "add-project" });
  }, []);

  const manageProjects = useCallback(() => {
    void navigate({
      to: "/settings/projects",
      search: { project: undefined, machine: undefined, checkout: undefined },
    });
  }, [navigate]);

  const openProjectSettings = useCallback(
    (project: SessionCenterProjectEntry) => {
      void navigate({
        to: "/projects/$projectKey",
        params: { projectKey: project.projectKey },
      });
    },
    [navigate],
  );

  const lastUpdatedAt = useMemo(() => {
    let best: string | null = null;
    for (const item of items) {
      if (item.lastActivityAt && (!best || item.lastActivityAt > best)) {
        best = item.lastActivityAt;
      }
    }
    return best;
  }, [items]);

  return {
    activeEnvironmentId,
    items,
    itemsById,
    identityFor,
    counts,
    bots,
    projects: allProjectsForScope,
    projectEntryByKey,
    parentTaskMetaById,
    botLayout: sidebarLayout,
    pinnedBotIds: sidebarPinnedBotIds,
    selectedBotId,
    isOffline,
    lastUpdatedAt,
    environments,
    selectItem,
    selectSavedBookmark,
    openQuickPreviewTarget,
    markAllUnreadRead,
    newProjectSession,
    newBotSession,
    letBotHandleProject,
    newScratchSession,
    addProject,
    manageProjects,
    openProjectSettings,
  };
}
