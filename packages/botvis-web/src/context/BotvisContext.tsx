import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Conversation, DomainEvent } from "@botvis/contracts";
import type { EnvironmentId } from "@t3tools/contracts";

import { useResolvedActiveHostEnvironmentId } from "~/state/activeHost";
import { createEnvironmentFetch } from "~/state/environmentFetch";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "~/state/environments";

import {
  createBotvisApiClient,
  type BotRosterItem,
  type BotvisApiClient,
  type BotvisSseStatus,
} from "../api.ts";
import type { SessionBackgroundTaskItem } from "../components/sessionBackgroundTasks.logic.ts";
import { sortBotsByCreatedAt } from "../sorting.ts";

export type BotvisWorkspaceMode = "bot" | "tasks" | "projects";

export type BotvisBotSettingsSection =
  | "tasks"
  | "projects"
  | "memories"
  | "skills"
  | "schedules"
  | "defaults";

export type BotLocalReadOverride =
  | { readonly mode: "read"; readonly readAt: string }
  | { readonly mode: "unread"; readonly targetCompletedAt: string };

export interface BotvisChatReturnTarget {
  readonly kind: "bot";
  readonly botId: string;
  readonly conversationId: string | null;
  readonly botName?: string | undefined;
  readonly conversationTitle?: string | undefined;
}

const SELECTED_CONVERSATIONS_STORAGE_KEY = "botvis.selectedConversationByBot.v1";
const CHAT_RETURN_TARGET_STORAGE_KEY = "botvis.chatReturnTarget.v1";

function loadSelectedConversationsFromSession(): Record<string, string | null> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(SELECTED_CONVERSATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" || value === null) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSelectedConversationsToSession(map: Readonly<Record<string, string | null>>): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SELECTED_CONVERSATIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function loadChatReturnTargetFromSession(): BotvisChatReturnTarget | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(CHAT_RETURN_TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (rec.kind !== "bot" || typeof rec.botId !== "string" || !rec.botId.trim()) return null;
    const conversationId = typeof rec.conversationId === "string" ? rec.conversationId : null;
    return {
      kind: "bot",
      botId: rec.botId,
      conversationId,
      ...(typeof rec.botName === "string" ? { botName: rec.botName } : {}),
      ...(typeof rec.conversationTitle === "string"
        ? { conversationTitle: rec.conversationTitle }
        : {}),
    };
  } catch {
    return null;
  }
}

function saveChatReturnTargetToSession(target: BotvisChatReturnTarget | null): void {
  if (typeof window === "undefined") return;
  try {
    if (target === null) {
      window.sessionStorage.removeItem(CHAT_RETURN_TARGET_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(CHAT_RETURN_TARGET_STORAGE_KEY, JSON.stringify(target));
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface BotvisHandoffModalTarget {
  readonly taskId: string;
  readonly sourceRunId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly defaultGoal?: string | undefined;
}

export type BotvisScheduleDrawerTarget =
  | {
      readonly kind: "botvis";
      readonly scheduleId: string;
      readonly initialMode?: "view" | "edit" | undefined;
    }
  | { readonly kind: "host"; readonly taskId: string; readonly environmentId: string };

export type BotvisQuickCommandLogTarget =
  | {
      readonly kind?: "saved" | undefined;
      readonly commandId: string;
      readonly runId?: string | null | undefined;
      readonly environmentId?: EnvironmentId | null | undefined;
      readonly onSendToAi?: ((prompt: string) => void) | undefined;
    }
  | {
      readonly kind: "session_background";
      readonly task: SessionBackgroundTaskItem;
      readonly environmentId?: EnvironmentId | null | undefined;
      readonly onStop?: ((task: SessionBackgroundTaskItem) => Promise<void>) | undefined;
      readonly onRestart?:
        | ((task: SessionBackgroundTaskItem) => Promise<SessionBackgroundTaskItem | null>)
        | undefined;
      readonly onSendToAi?: ((prompt: string) => void) | undefined;
      readonly onSaveAsQuickCommand?: ((task: SessionBackgroundTaskItem) => void) | undefined;
      readonly onBackgroundChanged?: (() => void | Promise<void>) | undefined;
    };

export interface BotvisBadgeCounts {
  readonly unreadTasks: number;
  readonly needsActionTasks: number;
  readonly pendingApprovals: number;
  readonly pendingCandidates: number;
  readonly runningTasks: number;
}

interface BotvisUiStoreState {
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly sseStatus: BotvisSseStatus;
  readonly eventVersion: number;
  readonly lastEvent: DomainEvent | null;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly botsLoaded: boolean;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly localBotReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly selectedBotId: string | null;
  readonly selectedConversationByBot: Readonly<Record<string, string | null>>;
  readonly draftConversationByBot: Readonly<Record<string, boolean>>;
  readonly botSettingsOpen: boolean;
  readonly botSettingsSection: BotvisBotSettingsSection;
  readonly chatReturnTarget: BotvisChatReturnTarget | null;
  readonly workspaceMode: BotvisWorkspaceMode;
  readonly attentionDrawerOpen: boolean;
  readonly createBotDialogOpen: boolean;
  readonly badges: BotvisBadgeCounts;
  readonly activeTaskId: string | null;
  readonly activeScheduleTarget: BotvisScheduleDrawerTarget | null;
  readonly handoffTarget: BotvisHandoffModalTarget | null;
  readonly activeQuickCommandLogTarget: BotvisQuickCommandLogTarget | null;
}

const listeners = new Set<() => void>();
const refreshListeners = new Set<() => void>();
const environmentRefreshListeners = new Map<string, Set<() => void>>();

let storeState: BotvisUiStoreState = {
  activeEnvironmentId: null,
  sseStatus: "offline",
  eventVersion: 0,
  lastEvent: null,
  bots: [],
  botsLoaded: false,
  conversations: [],
  localBotReadState: {},
  selectedBotId: null,
  selectedConversationByBot: loadSelectedConversationsFromSession(),
  draftConversationByBot: {},
  botSettingsOpen: false,
  botSettingsSection: "tasks",
  chatReturnTarget: loadChatReturnTargetFromSession(),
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
  activeScheduleTarget: null,
  handoffTarget: null,
  activeQuickCommandLogTarget: null,
};

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

function emitRefresh(environmentKey?: string | null) {
  if (environmentKey) {
    const scoped = environmentRefreshListeners.get(environmentKey);
    if (scoped) {
      for (const listener of scoped) {
        listener();
      }
    }
  } else {
    for (const scoped of environmentRefreshListeners.values()) {
      for (const listener of scoped) {
        listener();
      }
    }
  }
  if (!environmentKey || environmentKey === (storeState.activeEnvironmentId ?? "")) {
    for (const listener of refreshListeners) {
      listener();
    }
  }
}

function setStoreState(updater: (prev: BotvisUiStoreState) => BotvisUiStoreState) {
  const next = updater(storeState);
  if (next === storeState) {
    return;
  }
  storeState = next;
  emitChange();
}

function subscribeStore(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeBotvisStore(listener: () => void): () => void {
  return subscribeStore(listener);
}

export function getBotvisStoreSnapshot(): BotvisUiStoreState {
  return getStoreSnapshot();
}

export function subscribeBotvisRefresh(
  listener: () => void,
  environmentId?: EnvironmentId | null,
): () => void {
  if (environmentId) {
    const key = String(environmentId);
    let set = environmentRefreshListeners.get(key);
    if (!set) {
      set = new Set();
      environmentRefreshListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) {
        environmentRefreshListeners.delete(key);
      }
    };
  }
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

function getStoreSnapshot(): BotvisUiStoreState {
  return storeState;
}

interface ActiveEventStreamEntry {
  readonly baseUrl: string;
  readonly close: () => void;
  refCount: number;
}

const activeStreamsByEnvKey = new Map<string, ActiveEventStreamEntry>();

function retainEventStream(
  environmentId: EnvironmentId | null,
  baseUrl: string,
  options?: { readonly trackGlobalStatus?: boolean | undefined },
) {
  const envKey = environmentId ? String(environmentId) : "";
  const existing = activeStreamsByEnvKey.get(envKey);
  if (existing && existing.baseUrl === baseUrl) {
    existing.refCount += 1;
    return () => releaseEventStream(envKey);
  }
  existing?.close();
  const fetchImpl = createEnvironmentFetch(environmentId);
  const api = createBotvisApiClient({ baseUrl, fetchImpl });
  const sub = api.subscribeEvents({
    onStatus: (sseStatus) => {
      if (options?.trackGlobalStatus || envKey === (storeState.activeEnvironmentId ?? "")) {
        setStoreState((prev) => (prev.sseStatus === sseStatus ? prev : { ...prev, sseStatus }));
      }
    },
    onEvent: (event) => {
      if (envKey === (storeState.activeEnvironmentId ?? "")) {
        setStoreState((prev) => ({
          ...prev,
          eventVersion: prev.eventVersion + 1,
          lastEvent: event,
        }));
      }
      emitRefresh(envKey || null);
    },
  });
  activeStreamsByEnvKey.set(envKey, {
    baseUrl,
    close: () => sub.close(),
    refCount: (existing?.refCount ?? 0) + 1,
  });
  return () => releaseEventStream(envKey);
}

function releaseEventStream(envKey: string) {
  const existing = activeStreamsByEnvKey.get(envKey);
  if (!existing) return;
  existing.refCount = Math.max(0, existing.refCount - 1);
  if (existing.refCount === 0) {
    existing.close();
    activeStreamsByEnvKey.delete(envKey);
  }
}

export function resetBotvisForEnvironmentSwitch(nextEnvironmentId: EnvironmentId | null) {
  setStoreState((prev) => {
    if (prev.activeEnvironmentId === nextEnvironmentId) {
      return prev;
    }
    return {
      ...prev,
      activeEnvironmentId: nextEnvironmentId,
      sseStatus: "connecting",
      lastEvent: null,
      bots: [],
      botsLoaded: false,
      conversations: [],
      localBotReadState: {},
      selectedBotId: null,
      draftConversationByBot: {},
      botSettingsOpen: false,
      badges: {
        unreadTasks: 0,
        needsActionTasks: 0,
        pendingApprovals: 0,
        pendingCandidates: 0,
        runningTasks: 0,
      },
      activeTaskId: null,
      activeScheduleTarget: null,
      handoffTarget: null,
      activeQuickCommandLogTarget: null,
    };
  });
}

export function openBotvisTaskDrawer(taskId: string) {
  setStoreState((prev) => ({ ...prev, activeTaskId: taskId }));
}

export function closeBotvisTaskDrawer() {
  setStoreState((prev) => ({ ...prev, activeTaskId: null }));
}

export function openBotvisScheduleDrawer(
  scheduleId: string,
  options?: { readonly mode?: "view" | "edit" | undefined },
) {
  setStoreState((prev) => ({
    ...prev,
    activeScheduleTarget: {
      kind: "botvis",
      scheduleId,
      ...(options?.mode ? { initialMode: options.mode } : {}),
    },
  }));
}

export function openBotvisHostScheduleDrawer(taskId: string, environmentId: string) {
  setStoreState((prev) => ({
    ...prev,
    activeScheduleTarget: { kind: "host", taskId, environmentId },
  }));
}

export function closeBotvisScheduleDrawer() {
  setStoreState((prev) => ({ ...prev, activeScheduleTarget: null }));
}

export function openBotvisHandoffModal(target: BotvisHandoffModalTarget) {
  setStoreState((prev) => ({ ...prev, handoffTarget: target }));
}

export function closeBotvisHandoffModal() {
  setStoreState((prev) => ({ ...prev, handoffTarget: null }));
}

export function openBotvisQuickCommandLogDrawer(target: BotvisQuickCommandLogTarget) {
  setStoreState((prev) => ({ ...prev, activeQuickCommandLogTarget: target }));
}

export function openBotvisSessionBackgroundLogDrawer(
  target: Omit<
    Extract<BotvisQuickCommandLogTarget, { readonly kind: "session_background" }>,
    "kind"
  >,
) {
  setStoreState((prev) => ({
    ...prev,
    activeQuickCommandLogTarget: { kind: "session_background", ...target },
  }));
}

export function closeBotvisQuickCommandLogDrawer() {
  setStoreState((prev) =>
    prev.activeQuickCommandLogTarget === null
      ? prev
      : { ...prev, activeQuickCommandLogTarget: null },
  );
}

export function selectBotvisBot(botId: string | null) {
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => {
    let nextLocalReadState = prev.localBotReadState;
    if (botId && prev.localBotReadState[botId]?.mode === "unread") {
      const { [botId]: _omitted, ...rest } = prev.localBotReadState;
      nextLocalReadState = rest;
    }
    if (
      prev.selectedBotId === botId &&
      prev.workspaceMode === "bot" &&
      prev.chatReturnTarget === null &&
      nextLocalReadState === prev.localBotReadState
    ) {
      return prev;
    }
    return {
      ...prev,
      selectedBotId: botId,
      localBotReadState: nextLocalReadState,
      chatReturnTarget: null,
      workspaceMode: "bot",
    };
  });
}

export function selectBotvisConversation(botId: string, conversationId: string | null) {
  setStoreState((prev) => {
    if (prev.selectedConversationByBot[botId] === conversationId) {
      return prev;
    }
    const nextMap = {
      ...prev.selectedConversationByBot,
      [botId]: conversationId,
    };
    saveSelectedConversationsToSession(nextMap);
    return {
      ...prev,
      selectedConversationByBot: nextMap,
    };
  });
}

export function setBotvisChatReturnTarget(target: BotvisChatReturnTarget | null) {
  saveChatReturnTargetToSession(target);
  setStoreState((prev) => ({
    ...prev,
    chatReturnTarget: target,
  }));
}

export function clearBotvisChatReturnTarget() {
  saveChatReturnTargetToSession(null);
  setStoreState((prev) =>
    prev.chatReturnTarget === null ? prev : { ...prev, chatReturnTarget: null },
  );
}

export function consumeBotvisChatReturnTarget(): BotvisChatReturnTarget | null {
  const target = storeState.chatReturnTarget;
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => {
    if (!target) {
      return prev.workspaceMode === "bot" && prev.chatReturnTarget === null
        ? prev
        : { ...prev, workspaceMode: "bot", chatReturnTarget: null };
    }
    const nextMap = {
      ...prev.selectedConversationByBot,
      [target.botId]: target.conversationId,
    };
    saveSelectedConversationsToSession(nextMap);
    return {
      ...prev,
      selectedBotId: target.botId,
      selectedConversationByBot: nextMap,
      workspaceMode: "bot",
      chatReturnTarget: null,
    };
  });
  return target;
}

export function setBotvisDraftConversation(botId: string, isDraft: boolean) {
  setStoreState((prev) => {
    if (Boolean(prev.draftConversationByBot[botId]) === isDraft) {
      return prev;
    }
    return {
      ...prev,
      draftConversationByBot: {
        ...prev.draftConversationByBot,
        [botId]: isDraft,
      },
    };
  });
}

export function setBotvisSettingsOpen(open: boolean) {
  setStoreState((prev) =>
    prev.botSettingsOpen === open ? prev : { ...prev, botSettingsOpen: open },
  );
}

export function setBotvisSettingsSection(section: BotvisBotSettingsSection) {
  setStoreState((prev) =>
    prev.botSettingsSection === section ? prev : { ...prev, botSettingsSection: section },
  );
}

export function openBotvisBotSettings(botId: string, section: BotvisBotSettingsSection) {
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => ({
    ...prev,
    selectedBotId: botId,
    chatReturnTarget: null,
    workspaceMode: "bot",
    botSettingsOpen: true,
    botSettingsSection: section,
  }));
}

export function startBotvisNewChat(botId: string) {
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => {
    let nextLocalReadState = prev.localBotReadState;
    if (prev.localBotReadState[botId]?.mode === "unread") {
      const { [botId]: _omitted, ...rest } = prev.localBotReadState;
      nextLocalReadState = rest;
    }
    return {
      ...prev,
      selectedBotId: botId,
      localBotReadState: nextLocalReadState,
      chatReturnTarget: null,
      workspaceMode: "bot",
      botSettingsOpen: false,
      draftConversationByBot: {
        ...prev.draftConversationByBot,
        [botId]: true,
      },
    };
  });
}

export function resetBotvisNavigationStateForTest() {
  saveSelectedConversationsToSession({});
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => ({
    ...prev,
    selectedBotId: null,
    selectedConversationByBot: {},
    draftConversationByBot: {},
    botSettingsOpen: false,
    botSettingsSection: "tasks",
    localBotReadState: {},
    chatReturnTarget: null,
    workspaceMode: "bot",
  }));
}

export function markBotvisBotReadOptimistic(botId: string, readAt: string) {
  setStoreState((prev) => ({
    ...prev,
    localBotReadState: {
      ...prev.localBotReadState,
      [botId]: { mode: "read", readAt },
    },
  }));
}

export function markBotvisBotUnreadOptimistic(botId: string, targetCompletedAt: string) {
  setStoreState((prev) => ({
    ...prev,
    localBotReadState: {
      ...prev.localBotReadState,
      [botId]: { mode: "unread", targetCompletedAt },
    },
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
  const sorted = sortBotsByCreatedAt(bots);
  setStoreState((prev) => {
    const keepCurrent =
      prev.selectedBotId !== null && sorted.some((bot) => bot.id === prev.selectedBotId);
    const nextSelected = keepCurrent
      ? prev.selectedBotId
      : (sorted.find((bot) => bot.id === "bot-default")?.id ?? sorted[0]?.id ?? null);
    const botsById = new Map(sorted.map((bot) => [bot.id, bot] as const));
    let nextLocalReadState: Record<string, BotLocalReadOverride> | null = null;
    for (const [botId, override] of Object.entries(prev.localBotReadState)) {
      const serverBot = botsById.get(botId);
      if (!serverBot) {
        nextLocalReadState ??= { ...prev.localBotReadState };
        delete nextLocalReadState[botId];
        continue;
      }
      if (override.mode === "read") {
        const serverReadMs = serverBot.lastReadAt ? Date.parse(serverBot.lastReadAt) : Number.NaN;
        const overrideMs = Date.parse(override.readAt);
        if (
          !Number.isNaN(serverReadMs) &&
          !Number.isNaN(overrideMs) &&
          serverReadMs >= overrideMs
        ) {
          nextLocalReadState ??= { ...prev.localBotReadState };
          delete nextLocalReadState[botId];
        }
      } else if (
        serverBot.lastCompletedAt &&
        serverBot.lastCompletedAt !== override.targetCompletedAt &&
        serverBot.hasUnreadCompletion === true
      ) {
        nextLocalReadState ??= { ...prev.localBotReadState };
        delete nextLocalReadState[botId];
      }
    }
    return {
      ...prev,
      bots: sorted,
      botsLoaded: true,
      selectedBotId: nextSelected,
      ...(nextLocalReadState ? { localBotReadState: nextLocalReadState } : {}),
    };
  });
}

export function syncBotvisConversations(conversations: ReadonlyArray<Conversation>) {
  setStoreState((prev) => ({
    ...prev,
    conversations: [...conversations],
  }));
}

export function upsertBotvisConversation(conversation: Conversation) {
  setStoreState((prev) => {
    const index = prev.conversations.findIndex((entry) => entry.id === conversation.id);
    if (index === -1) {
      return {
        ...prev,
        conversations: [conversation, ...prev.conversations],
      };
    }
    const next = [...prev.conversations];
    next[index] = conversation;
    return {
      ...prev,
      conversations: next,
    };
  });
}

export function bumpBotvisEventVersion(environmentId?: EnvironmentId | null) {
  setStoreState((prev) => ({ ...prev, eventVersion: prev.eventVersion + 1 }));
  emitRefresh(environmentId ? String(environmentId) : null);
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

export function useBotvisEnvironmentId(): EnvironmentId | null {
  return useResolvedActiveHostEnvironmentId();
}

export function useBotvisEnvironment(
  environmentId?: EnvironmentId | null,
): EnvironmentPresentation | null {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  return useEnvironment(targetEnvironmentId);
}

export function useBotvisBaseUrl(environmentId?: EnvironmentId | null): string {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(targetEnvironmentId);
  return httpBaseUrl ?? "";
}

export function useBotvisApi(environmentId?: EnvironmentId | null): BotvisApiClient {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(targetEnvironmentId);
  const baseUrl = httpBaseUrl ?? "";
  return useMemo(
    () =>
      createBotvisApiClient({
        baseUrl,
        fetchImpl: createEnvironmentFetch(targetEnvironmentId),
      }),
    [baseUrl, targetEnvironmentId],
  );
}

export function useBotvisStore(): BotvisUiStoreState {
  return useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
}

/**
 * Runs an async Botvis control-plane loader on mount (scheduled as a microtask)
 * and whenever the external Botvis SSE stream notifies of new domain events.
 * When `environmentId` is supplied, subscribes to that specific environment's SSE stream.
 */
export function useBotvisRefreshEffect(
  loader: () => Promise<void>,
  environmentId?: EnvironmentId | null,
) {
  const scopedBaseUrl = useEnvironmentHttpBaseUrl(environmentId ?? null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external Botvis SSE refresh events while mounted
  useEffect(() => {
    let active = true;
    const run = () => {
      if (!active) return;
      void loader();
    };
    queueMicrotask(run);
    const releaseStream =
      environmentId && scopedBaseUrl !== null
        ? retainEventStream(environmentId, scopedBaseUrl)
        : null;
    const unsubscribe = subscribeBotvisRefresh(run, environmentId);
    return () => {
      active = false;
      unsubscribe();
      releaseStream?.();
    };
  }, [environmentId, loader, scopedBaseUrl]);
}

/**
 * Connects to `/api/extensions/botvis.core/events/stream` while mounted and
 * refreshes shared sidebar badge counts on mount and SSE events.
 */
export function useBotvisLiveSync() {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const baseUrl = useBotvisBaseUrl(activeEnvironmentId);
  const api = useBotvisApi(activeEnvironmentId);
  const state = useBotvisStore();
  const syncGenerationRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets environment-scoped state and retains SSE stream for the active host
  useEffect(() => {
    syncGenerationRef.current += 1;
    resetBotvisForEnvironmentSwitch(activeEnvironmentId);
    const release = retainEventStream(activeEnvironmentId, baseUrl, { trackGlobalStatus: true });
    return () => {
      release();
    };
  }, [activeEnvironmentId, baseUrl]);

  const refreshBadges = useCallback(async () => {
    const generation = syncGenerationRef.current;
    try {
      const [inbox, approvals, rootGroups, bots, conversations] = await Promise.all([
        api.listInboxTasks().catch(() => null),
        api.listApprovals("pending").catch(() => null),
        api.listRootGroups().catch(() => null),
        api.listBots().catch(() => null),
        api.listConversations().catch(() => null),
      ]);
      if (syncGenerationRef.current !== generation) {
        return;
      }
      let pendingCandidates = 0;
      if (rootGroups && rootGroups.length > 0) {
        const candidateLists = await Promise.all(
          rootGroups
            .slice(0, 6)
            .map((group) => api.listRootGroupCandidates(group.id, "pending").catch(() => [])),
        );
        if (syncGenerationRef.current !== generation) {
          return;
        }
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
      if (conversations !== null) {
        syncBotvisConversations(conversations);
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
