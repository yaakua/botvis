import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  buildSessionQuickSwitchQueue,
  getSkippedQuickSwitchActivityByKey,
  resolveQuickSwitchMarkVisitedAt,
  subscribeQuickSwitchSkips,
  type QuickSwitchQueueModel,
  type QuickSwitchSessionEntry,
} from "@t3tools/client-runtime/state/session-quick-switch";
import { isScheduleChildConversationId } from "@t3tools/client-runtime/state/workspace-badges";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMemo } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useExternalStoreWhileVisible } from "../../lib/useExternalStoreWhileVisible";
import { environmentProjects } from "../../state/projects";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  useAllMobileThreadLastVisitedAt,
  useBotvisUnifiedSessionsSyncState,
  useBotvisWorkspaceSnapshotView,
} from "./state";
import type { BotRosterItem, Conversation } from "./types";

const RAW_INTERNAL_THREAD_TITLE_RE = /^(?:thread\s+)?botvis:conv:/i;

export interface MobileQuickSwitchItem {
  readonly entry: QuickSwitchSessionEntry;
  readonly ownerName: string;
  readonly title: string;
  readonly bot: BotRosterItem | null;
  readonly project: EnvironmentProject | null;
  readonly conversation: Conversation | null;
  readonly updatedAtIso: string;
}

export interface MobileQuickSwitchModel {
  readonly queue: QuickSwitchQueueModel;
  readonly allItems: ReadonlyArray<MobileQuickSwitchItem>;
  readonly pendingApprovalItems: ReadonlyArray<MobileQuickSwitchItem>;
  readonly unreadItems: ReadonlyArray<MobileQuickSwitchItem>;
  readonly runningItems: ReadonlyArray<MobileQuickSwitchItem>;
  readonly recentReadItems: ReadonlyArray<MobileQuickSwitchItem>;
  readonly nextAttention: MobileQuickSwitchItem | null;
  readonly remainingAttentionCount: number;
  readonly activeOtherCount: number;
}

function cleanSessionTitle(rawTitle: string | null | undefined, fallback: string): string {
  const trimmed = rawTitle?.trim() ?? "";
  if (trimmed.length === 0 || RAW_INTERNAL_THREAD_TITLE_RE.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function resolveDisplayItem(
  entry: QuickSwitchSessionEntry,
  context: {
    readonly botById: ReadonlyMap<string, BotRosterItem>;
    readonly conversationById: ReadonlyMap<string, Conversation>;
    readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  },
): MobileQuickSwitchItem {
  const thread = entry.thread;
  const project =
    context.projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
  const conversation =
    entry.conversationId !== null
      ? (context.conversationById.get(entry.conversationId) ?? null)
      : null;
  const botId = conversation?.botId ?? null;
  const bot = botId !== null ? (context.botById.get(botId) ?? null) : null;

  const ownerName =
    entry.sourceKind === "bot" ? (bot?.name ?? "Bot") : (project?.title ?? "Project");

  const title = cleanSessionTitle(conversation?.title ?? thread.title, ownerName);

  const updatedAtIso =
    thread.latestRun?.completedAt ??
    thread.latestRun?.startedAt ??
    thread.updatedAt ??
    thread.createdAt;

  return {
    entry,
    ownerName,
    title,
    bot,
    project: entry.sourceKind === "project" ? project : null,
    conversation,
    updatedAtIso,
  };
}

const EMPTY_QUICK_SWITCH_QUEUE: QuickSwitchQueueModel = {
  pendingApprovalItems: [],
  unreadItems: [],
  runningItems: [],
  recentReadItems: [],
  attentionItems: [],
  allItems: [],
  nextAttention: null,
  remainingAttentionCount: 0,
  activeOtherCount: 0,
};

const EMPTY_QUICK_SWITCH_MODEL: MobileQuickSwitchModel = {
  queue: EMPTY_QUICK_SWITCH_QUEUE,
  allItems: [],
  pendingApprovalItems: [],
  unreadItems: [],
  runningItems: [],
  recentReadItems: [],
  nextAttention: null,
  remainingAttentionCount: 0,
  activeOtherCount: 0,
};

export function useMobileSessionQuickSwitch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly allEnvironments?: boolean | undefined;
  readonly currentThreadId: ThreadId | null;
  readonly skippedThreadKeys?: ReadonlySet<string> | undefined;
  readonly enabled?: boolean | undefined;
  readonly subscribeLiveTasks?: boolean | undefined;
}): MobileQuickSwitchModel {
  const enabled =
    input.enabled !== false && (input.allEnvironments === true || input.environmentId !== null);
  const threads = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, enabled);
  const projects = useAtomValueWhileVisible(environmentProjects.projectsAtom, enabled);
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt(enabled);
  const unifiedSync = useBotvisUnifiedSessionsSyncState({
    active: enabled,
    subscribeLiveTasks: input.subscribeLiveTasks,
  });
  const skippedThreadActivityByKey = useExternalStoreWhileVisible(
    subscribeQuickSwitchSkips,
    getSkippedQuickSwitchActivityByKey,
    enabled,
  );
  const snapshot = useBotvisWorkspaceSnapshotView(enabled ? input.environmentId : null, {
    active: enabled,
    deferInitialFetch: true,
  });
  const minuteKey = useExternalStoreWhileVisible(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    enabled,
  );
  const nowMs = Date.parse(`${minuteKey}Z`);

  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    if (!enabled) return map;
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [enabled, projects]);

  const botById = useMemo(
    () => (enabled ? new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)) : new Map()),
    [enabled, snapshot.bots],
  );
  const conversationById = useMemo(
    () =>
      enabled ? new Map(snapshot.conversations.map((conv) => [conv.id, conv] as const)) : new Map(),
    [enabled, snapshot.conversations],
  );
  // Keep Bot quick-switch rows aligned with Session Center by skipping orphan, archived,
  // disabled-bot, and schedule-child threads once the environment snapshot has conversations.
  const activeBotConversationIds = useMemo(() => {
    if (!enabled || snapshot.conversations.length === 0) return undefined;
    const enabledBotById = snapshot.bots.length > 0 ? botById : null;
    const ids = new Set<string>();
    for (const conv of snapshot.conversations) {
      if (!conv.botId || conv.archivedAt) continue;
      if (isScheduleChildConversationId(conv.id)) continue;
      if (enabledBotById) {
        const bot = enabledBotById.get(conv.botId);
        if (!bot || bot.enabled === false) continue;
      }
      ids.add(conv.id);
    }
    return ids;
  }, [botById, enabled, snapshot.bots.length, snapshot.conversations]);

  const currentThreadKey =
    input.environmentId !== null && input.currentThreadId !== null
      ? scopedThreadKey(input.environmentId, input.currentThreadId)
      : null;

  const queue = useMemo(
    () =>
      enabled
        ? buildSessionQuickSwitchQueue({
            environmentId: input.allEnvironments ? null : input.environmentId,
            currentThreadKey,
            projects,
            threads,
            threadLastVisitedAtById: localVisitedAtByKey,
            botReadAtByConversationId: unifiedSync.botReadAtByConversationId,
            botUnreadByConversationId: unifiedSync.botUnreadByConversationId,
            activeBotConversationIds,
            silentConversationIds: unifiedSync.silentConversationIds,
            disabledConversationIds: unifiedSync.disabledConversationIds,
            scheduledTaskThreadKeys: unifiedSync.scheduledTaskThreadKeys,
            skippedThreadKeys: input.skippedThreadKeys,
            skippedThreadActivityByKey,
            nowMs,
          })
        : EMPTY_QUICK_SWITCH_QUEUE,
    [
      activeBotConversationIds,
      currentThreadKey,
      enabled,
      input.allEnvironments,
      input.environmentId,
      input.skippedThreadKeys,
      localVisitedAtByKey,
      nowMs,
      projects,
      skippedThreadActivityByKey,
      threads,
      unifiedSync.botReadAtByConversationId,
      unifiedSync.botUnreadByConversationId,
      unifiedSync.disabledConversationIds,
      unifiedSync.scheduledTaskThreadKeys,
      unifiedSync.silentConversationIds,
    ],
  );

  return useMemo(() => {
    if (!enabled) return EMPTY_QUICK_SWITCH_MODEL;
    const ctx = { botById, conversationById, projectByKey };
    const mapList = (entries: ReadonlyArray<QuickSwitchSessionEntry>) =>
      entries.map((entry) => resolveDisplayItem(entry, ctx));

    const pendingApprovalItems = mapList(queue.pendingApprovalItems);
    const unreadItems = mapList(queue.unreadItems);
    const runningItems = mapList(queue.runningItems);
    const recentReadItems = mapList(queue.recentReadItems);
    const allItems = [...pendingApprovalItems, ...unreadItems, ...runningItems, ...recentReadItems];
    const nextAttention =
      queue.nextAttention !== null ? resolveDisplayItem(queue.nextAttention, ctx) : null;

    return {
      queue,
      allItems,
      pendingApprovalItems,
      unreadItems,
      runningItems,
      recentReadItems,
      nextAttention,
      remainingAttentionCount: queue.remainingAttentionCount,
      activeOtherCount: queue.activeOtherCount,
    };
  }, [botById, conversationById, enabled, projectByKey, queue]);
}

export function resolveThreadMarkVisitedTimestamp(thread: EnvironmentThreadShell): string {
  return resolveQuickSwitchMarkVisitedAt(thread);
}
