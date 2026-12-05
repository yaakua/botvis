import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { DomainEvent } from "@botvis/contracts";

import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";

import {
  createBotvisApiClient,
  type BotRosterItem,
  type BotvisApiClient,
  type BotvisSseStatus,
} from "../api.ts";

export type BotvisWorkspaceMode = "bot" | "tasks" | "projects";

export interface BotvisHandoffModalTarget {
  readonly taskId: string;
  readonly sourceRunId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly defaultGoal?: string | undefined;
}

export interface BotvisBadgeCounts {
  readonly unreadTasks: number;
  readonly needsActionTasks: number;
  readonly pendingApprovals: number;
  readonly pendingCandidates: number;
  readonly runningTasks: number;
}

interface BotvisUiStoreState {
  readonly sseStatus: BotvisSseStatus;
  readonly eventVersion: number;
  readonly lastEvent: DomainEvent | null;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly botsLoaded: boolean;
  readonly selectedBotId: string | null;
  readonly workspaceMode: BotvisWorkspaceMode;
  readonly attentionDrawerOpen: boolean;
  readonly createBotDialogOpen: boolean;
  readonly badges: BotvisBadgeCounts;
  readonly activeTaskId: string | null;
  readonly handoffTarget: BotvisHandoffModalTarget | null;
}

const listeners = new Set<() => void>();
const refreshListeners = new Set<() => void>();

let storeState: BotvisUiStoreState = {
  sseStatus: "offline",
  eventVersion: 0,
  lastEvent: null,
  bots: [],
  botsLoaded: false,
  selectedBotId: null,
  workspaceMode: "bot",
  attentionDrawerOpen: false,
  createBotDialogOpen: false,
  badges: {
    unreadTasks: 0,
    needsActionTasks: 0,
    pendingApprovals: 0,
    pendingCandidates: 0,
    runningTasks: 0,
  },
  activeTaskId: null,
  handoffTarget: null,
};

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function emitRefresh() {
  for (const listener of refreshListeners) {
    listener();
  }
}

function setStoreState(updater: (prev: BotvisUiStoreState) => BotvisUiStoreState) {
  storeState = updater(storeState);
  emitChange();
}

function subscribeStore(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeBotvisRefresh(listener: () => void): () => void {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

function getStoreSnapshot(): BotvisUiStoreState {
  return storeState;
}

let activeStreamBaseUrl: string | null = null;
let activeStreamClose: (() => void) | null = null;
let streamRefCount = 0;

function retainEventStream(baseUrl: string) {
  streamRefCount += 1;
  if (activeStreamClose !== null && activeStreamBaseUrl === baseUrl) {
    return;
  }
  activeStreamClose?.();
  activeStreamBaseUrl = baseUrl;
  const api = createBotvisApiClient({ baseUrl });
  const sub = api.subscribeEvents({
    onStatus: (sseStatus) => {
      setStoreState((prev) => (prev.sseStatus === sseStatus ? prev : { ...prev, sseStatus }));
    },
    onEvent: (event) => {
      setStoreState((prev) => ({
        ...prev,
        eventVersion: prev.eventVersion + 1,
        lastEvent: event,
      }));
      emitRefresh();
    },
  });
  activeStreamClose = () => sub.close();
}

function releaseEventStream() {
  streamRefCount = Math.max(0, streamRefCount - 1);
  if (streamRefCount === 0 && activeStreamClose !== null) {
    activeStreamClose();
    activeStreamClose = null;
    activeStreamBaseUrl = null;
  }
}

export function openBotvisTaskDrawer(taskId: string) {
  setStoreState((prev) => ({ ...prev, activeTaskId: taskId }));
}

export function closeBotvisTaskDrawer() {
  setStoreState((prev) => ({ ...prev, activeTaskId: null }));
}

export function openBotvisHandoffModal(target: BotvisHandoffModalTarget) {
  setStoreState((prev) => ({ ...prev, handoffTarget: target }));
}

export function closeBotvisHandoffModal() {
  setStoreState((prev) => ({ ...prev, handoffTarget: null }));
}

export function selectBotvisBot(botId: string | null) {
  setStoreState((prev) => ({
    ...prev,
    selectedBotId: botId,
    workspaceMode: "bot",
  }));
}

export function setBotvisWorkspaceMode(workspaceMode: BotvisWorkspaceMode) {
  setStoreState((prev) =>
    prev.workspaceMode === workspaceMode ? prev : { ...prev, workspaceMode },
  );
}

export function openBotvisAttentionDrawer() {
  setStoreState((prev) =>
    prev.attentionDrawerOpen ? prev : { ...prev, attentionDrawerOpen: true },
  );
}

export function closeBotvisAttentionDrawer() {
  setStoreState((prev) =>
    prev.attentionDrawerOpen ? { ...prev, attentionDrawerOpen: false } : prev,
  );
}

export function openBotvisCreateDialog() {
  setStoreState((prev) => ({
    ...prev,
    workspaceMode: "bot",
    createBotDialogOpen: true,
  }));
}

export function closeBotvisCreateDialog() {
  setStoreState((prev) =>
    prev.createBotDialogOpen ? { ...prev, createBotDialogOpen: false } : prev,
  );
}

export function syncBotvisBots(bots: ReadonlyArray<BotRosterItem>) {
  const sorted = [...bots].sort((a, b) => a.name.localeCompare(b.name));
  setStoreState((prev) => {
    const keepCurrent =
      prev.selectedBotId !== null && sorted.some((bot) => bot.id === prev.selectedBotId);
    const nextSelected = keepCurrent
      ? prev.selectedBotId
      : (sorted.find((bot) => bot.id === "bot-default")?.id ?? sorted[0]?.id ?? null);
    return {
      ...prev,
      bots: sorted,
      botsLoaded: true,
      selectedBotId: nextSelected,
    };
  });
}

export function bumpBotvisEventVersion() {
  setStoreState((prev) => ({ ...prev, eventVersion: prev.eventVersion + 1 }));
  emitRefresh();
}

export function updateBotvisBadges(partial: Partial<BotvisBadgeCounts>) {
  setStoreState((prev) => ({
    ...prev,
    badges: {
      ...prev.badges,
      ...partial,
    },
  }));
}

export function useBotvisBaseUrl(): string {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const httpBaseUrl = useEnvironmentHttpBaseUrl(primaryEnvironmentId);
  return httpBaseUrl ?? "";
}

export function useBotvisApi(): BotvisApiClient {
  const baseUrl = useBotvisBaseUrl();
  return useMemo(() => createBotvisApiClient({ baseUrl }), [baseUrl]);
}

export function useBotvisStore(): BotvisUiStoreState {
  return useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
}

/**
 * Runs an async Botvis control-plane loader on mount (scheduled as a microtask)
 * and whenever the external Botvis SSE stream notifies of new domain events.
 */
export function useBotvisRefreshEffect(loader: () => Promise<void>) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external Botvis SSE refresh events while mounted
  useEffect(() => {
    let active = true;
    const run = () => {
      if (!active) return;
      void loader();
    };
    queueMicrotask(run);
    const unsubscribe = subscribeBotvisRefresh(run);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [loader]);
}

/**
 * Connects to `/api/extensions/botvis.core/events/stream` while mounted and
 * refreshes shared sidebar badge counts on mount and SSE events.
 */
export function useBotvisLiveSync() {
  const baseUrl = useBotvisBaseUrl();
  const api = useBotvisApi();
  const state = useBotvisStore();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains EventSource SSE stream for the mounted lifecycle
  useEffect(() => {
    retainEventStream(baseUrl);
    return () => {
      releaseEventStream();
    };
  }, [baseUrl]);

  const refreshBadges = useCallback(async () => {
    try {
      const [inbox, approvals, rootGroups, bots] = await Promise.all([
        api.listInboxTasks().catch(() => null),
        api.listApprovals("pending").catch(() => null),
        api.listRootGroups().catch(() => null),
        api.listBots().catch(() => null),
      ]);
      let pendingCandidates = 0;
      if (rootGroups && rootGroups.length > 0) {
        const candidateLists = await Promise.all(
          rootGroups
            .slice(0, 6)
            .map((group) => api.listRootGroupCandidates(group.id, "pending").catch(() => [])),
        );
        for (const list of candidateLists) {
          pendingCandidates += list.filter((c) => c.reviewState === "pending").length;
        }
      }
      const inboxRunning = inbox
        ? inbox.filter((task) => task.status === "in_progress" || task.activeRunCount > 0).length
        : 0;
      const botRunning = bots ? bots.reduce((sum, bot) => sum + Math.max(0, bot.running), 0) : 0;
      const hasRunningSource = inbox !== null || bots !== null;
      if (bots !== null) {
        syncBotvisBots(bots);
      }
      updateBotvisBadges({
        ...(inbox
          ? {
              unreadTasks: inbox.filter((task) => !task.isRead).length,
              needsActionTasks: inbox.filter((task) => task.needsAction).length,
            }
          : {}),
        ...(approvals
          ? {
              pendingApprovals: approvals.filter((item) => item.status === "pending").length,
            }
          : {}),
        ...(rootGroups ? { pendingCandidates } : {}),
        ...(hasRunningSource ? { runningTasks: Math.max(inboxRunning, botRunning) } : {}),
      });
    } catch {
      // Control plane may still be booting.
    }
  }, [api]);

  useBotvisRefreshEffect(refreshBadges);

  return { ...state, refreshBadges };
}
