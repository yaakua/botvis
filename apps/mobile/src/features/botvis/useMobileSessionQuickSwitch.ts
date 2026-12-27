import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  buildSessionQuickSwitchQueue,
  getSkippedQuickSwitchActivityByKey,
  resolveQuickSwitchMarkVisitedAt,
  subscribeQuickSwitchSkips,
  type QuickSwitchQueueModel,
  type QuickSwitchSessionEntry,
} from "@t3tools/client-runtime/state/session-quick-switch";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMemo, useSyncExternalStore } from "react";

import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { useNavigationThreadShells, useProjects } from "../../state/entities";
import {
  useAllMobileThreadLastVisitedAt,
  useBotvisThreadBotMap,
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
    readonly threadBotByKey: ReadonlyMap<
      string,
      { readonly id: string; readonly name: string; readonly conversationTitle?: string | null }
    >;
  },
): MobileQuickSwitchItem {
  const thread = entry.thread;
  const project =
    context.projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
  const conversation =
    entry.conversationId !== null
      ? (context.conversationById.get(entry.conversationId) ?? null)
      : null;
  const badge = context.threadBotByKey.get(entry.key) ?? null;
  const botId = conversation?.botId ?? badge?.id ?? null;
  const bot = botId !== null ? (context.botById.get(botId) ?? null) : null;

  const ownerName =
    entry.sourceKind === "bot"
      ? (bot?.name ?? badge?.name ?? "Bot")
      : (project?.title ?? "Project");

  const title = cleanSessionTitle(
    conversation?.title ?? badge?.conversationTitle ?? thread.title,
    ownerName,
  );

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

export function useMobileSessionQuickSwitch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly currentThreadId: ThreadId | null;
  readonly skippedThreadKeys?: ReadonlySet<string> | undefined;
}): MobileQuickSwitchModel {
  const threads = useNavigationThreadShells();
  const projects = useProjects();
  const localVisitedAtByKey = useAllMobileThreadLastVisitedAt();
  const unifiedSync = useBotvisUnifiedSessionsSyncState();
  const skippedThreadActivityByKey = useSyncExternalStore(
    subscribeQuickSwitchSkips,
    getSkippedQuickSwitchActivityByKey,
    getSkippedQuickSwitchActivityByKey,
  );
  const snapshot = useBotvisWorkspaceSnapshotView(input.environmentId, {
    deferInitialFetch: true,
  });
  const minuteKey = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const nowMs = Date.parse(`${minuteKey}Z`);

  const projectByKey = useMemo(() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  }, [projects]);

  const threadBotByKey = useBotvisThreadBotMap(threads, projectByKey);

  const botById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );
  const conversationById = useMemo(
    () => new Map(snapshot.conversations.map((conv) => [conv.id, conv] as const)),
    [snapshot.conversations],
  );

  const currentThreadKey =
    input.environmentId !== null && input.currentThreadId !== null
      ? scopedThreadKey(input.environmentId, input.currentThreadId)
      : null;

  const queue = useMemo(
    () =>
      buildSessionQuickSwitchQueue({
        environmentId: input.environmentId,
        currentThreadKey,
        projects,
        threads,
        threadLastVisitedAtById: localVisitedAtByKey,
        botReadAtByConversationId: unifiedSync.botReadAtByConversationId,
        botUnreadByConversationId: unifiedSync.botUnreadByConversationId,
        silentConversationIds: unifiedSync.silentConversationIds,
        disabledConversationIds: unifiedSync.disabledConversationIds,
        scheduledTaskThreadKeys: unifiedSync.scheduledTaskThreadKeys,
        skippedThreadKeys: input.skippedThreadKeys,
        skippedThreadActivityByKey,
        nowMs,
      }),
    [
      currentThreadKey,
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
    const ctx = { botById, conversationById, projectByKey, threadBotByKey };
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
  }, [botById, conversationById, projectByKey, queue, threadBotByKey]);
}

export function resolveThreadMarkVisitedTimestamp(thread: EnvironmentThreadShell): string {
  return resolveQuickSwitchMarkVisitedAt(thread);
}
