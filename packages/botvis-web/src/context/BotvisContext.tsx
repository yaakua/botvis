import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  ApprovalRequest,
  BotSidebarLayout,
  BotvisAccountState,
  BotvisFeedbackItem,
  BotvisFeedbackListResult,
  BotvisOnboardingState,
  Conversation,
  DomainEvent,
  InboxTask,
} from "@botvis/contracts";
import { PRIMARY_LOCAL_ENVIRONMENT_ID, type EnvironmentId } from "@t3tools/contracts";

import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  setSidebarFeedbackUnreadCount,
  setSidebarInboxPendingCount,
} from "~/sidebarViewMode/sidebarViewMode";
import { useResolvedActiveHostEnvironmentId } from "~/state/activeHost";
import { publishBotvisAccountBalance } from "~/state/botvisAccountBalance";
import { createEnvironmentFetch } from "~/state/environmentFetch";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "~/state/environments";
import { usePreparedConnection } from "~/state/session";

import {
  createBotvisApiClient,
  type BotRosterItem,
  type BotvisApiClient,
  type BotvisSseStatus,
} from "../api.ts";
import type { SessionBackgroundTaskItem } from "../components/sessionBackgroundTasks.logic.ts";
import { resetBotvisSchedulesSnapshot } from "../components/taskRunReadStateStore.ts";
import { sortBotsByCreatedAt } from "../sorting.ts";
import type { BotvisAllSessionsPreset } from "../views/allSessionsRoute.ts";
import { countPendingInboxDecisions } from "../views/botvisInbox.logic.ts";

export type BotvisWorkspaceMode = "bot" | "assets" | "tasks" | "projects";

export type BotvisBotSettingsSection =
  | "tasks"
  | "assets"
  | "projects"
  | "memories"
  | "skills"
  | "schedules"
  | "proactive"
  | "defaults";

export interface BotvisAssetLocateTarget {
  readonly botId: string;
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly assetId: string;
  readonly assetTitle: string;
}

export interface BotvisAssetComposerDraft {
  readonly botId: string;
  readonly conversationId: string | null;
  readonly assetId: string;
  readonly draftText: string;
}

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
  readonly pendingInboxDecisions: number;
  readonly unreadFeedbackReplies: number;
  readonly pendingCandidates: number;
  readonly runningTasks: number;
}

export interface BotvisCreditTopupModalOptions {
  readonly onRetryAfterTopup?: (() => void) | undefined;
  readonly reason?: "insufficient_balance" | undefined;
}

export interface BotvisConnectorsModalOptions {
  readonly unavailableServerNames?: ReadonlyArray<string> | undefined;
  readonly initialQuery?: string | undefined;
}

export interface BotvisAppDiagnosticModalTarget {
  readonly incidentRef?: string | undefined;
  readonly threadId?: string | undefined;
  readonly systemId?: string | undefined;
  readonly packInstanceId?: string | undefined;
  readonly listingId?: string | undefined;
}

export interface BotvisAllSessionsNavigationRequest {
  readonly nonce: number;
  readonly preset?: BotvisAllSessionsPreset | undefined;
}

interface BotvisUiStoreState {
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly sseStatus: BotvisSseStatus;
  readonly eventVersion: number;
  readonly lastEvent: DomainEvent | null;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly botsLoaded: boolean;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly inboxTasks: ReadonlyArray<InboxTask>;
  readonly pendingApprovalsList: ReadonlyArray<ApprovalRequest>;
  readonly feedbackItems: ReadonlyArray<BotvisFeedbackItem>;
  readonly activeFeedbackId: string | null;
  readonly localBotReadState: Readonly<Record<string, BotLocalReadOverride>>;
  readonly selectedBotId: string | null;
  readonly sidebarPinnedBotIds: ReadonlyArray<string>;
  readonly sidebarLayout: BotSidebarLayout;
  readonly selectedConversationByBot: Readonly<Record<string, string | null>>;
  readonly draftConversationByBot: Readonly<Record<string, boolean>>;
  readonly botSurfaceModeByBot: Readonly<Record<string, "workspace_app" | "chat">>;
  readonly botSettingsOpen: boolean;
  readonly botSettingsSection: BotvisBotSettingsSection;
  readonly chatReturnTarget: BotvisChatReturnTarget | null;
  readonly workspaceMode: BotvisWorkspaceMode;
  readonly attentionDrawerOpen: boolean;
  readonly createBotDialogOpen: boolean;
  readonly allSessionsDialogOpen: boolean;
  readonly allSessionsNavigationRequest: BotvisAllSessionsNavigationRequest | null;
  readonly welcomeOnboardingOpen: boolean;
  readonly creditTopupModalOpen: boolean;
  readonly creditTopupModalOpenCount: number;
  readonly creditTopupModalOptions: BotvisCreditTopupModalOptions | null;
  readonly connectorsModalOpen: boolean;
  readonly connectorsModalOpenCount: number;
  readonly connectorsModalOptions: BotvisConnectorsModalOptions | null;
  readonly appDiagnosticModalTarget: BotvisAppDiagnosticModalTarget | null;
  readonly accountSummary: BotvisAccountState | null;
  readonly onboardingState: BotvisOnboardingState | null;
  readonly badges: BotvisBadgeCounts;
  readonly activeTaskId: string | null;
  readonly activeScheduleTarget: BotvisScheduleDrawerTarget | null;
  readonly handoffTarget: BotvisHandoffModalTarget | null;
  readonly activeQuickCommandLogTarget: BotvisQuickCommandLogTarget | null;
  readonly highlightedAssetMessage: BotvisAssetLocateTarget | null;
  readonly pendingAssetComposerDraft: BotvisAssetComposerDraft | null;
}

export interface BotvisRefreshEventBatch {
  readonly manual: boolean;
  readonly aggregateTypes: ReadonlySet<string>;
  readonly eventTypes: ReadonlySet<string>;
}

export interface BotvisRefreshFilter {
  readonly aggregateTypes?: ReadonlyArray<string> | undefined;
  readonly eventTypes?: ReadonlyArray<string> | undefined;
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const MANUAL_REFRESH_BATCH: BotvisRefreshEventBatch = {
  manual: true,
  aggregateTypes: EMPTY_STRING_SET,
  eventTypes: EMPTY_STRING_SET,
};
const SSE_REFRESH_COALESCE_MS = 150;
const BADGE_SYNC_REFRESH_FILTER: BotvisRefreshFilter = {
  aggregateTypes: [
    "conversation",
    "bot",
    "task",
    "approval",
    "run",
    "handoff",
    "schedule",
    "schedule_occurrence",
    "project",
    "root_group",
    "discovery",
    "candidate",
    "feedback",
    "memory_proposal",
    "proactive",
    "pack",
  ],
};
const DISCOVERY_AGGREGATE_TYPES = ["discovery", "root_group", "project", "candidate"] as const;

export function isEphemeralStreamingMessageEvent(event: DomainEvent): boolean {
  return (
    event.type === "conversation.message_updated" &&
    event.payload?.status === "streaming" &&
    (event.id.startsWith("evt_live_") || event.sequence === 0)
  );
}

export function matchesBotvisRefreshFilter(
  batch: BotvisRefreshEventBatch | undefined,
  filter?: BotvisRefreshFilter | undefined,
): boolean {
  if (!filter || !batch || batch.manual) {
    return true;
  }
  if (filter.aggregateTypes) {
    for (const agg of filter.aggregateTypes) {
      if (batch.aggregateTypes.has(agg)) return true;
    }
  }
  if (filter.eventTypes) {
    for (const evType of filter.eventTypes) {
      if (batch.eventTypes.has(evType)) return true;
    }
  }
  return false;
}

type RefreshListener = (batch?: BotvisRefreshEventBatch) => void;

const listeners = new Set<() => void>();
const refreshListeners = new Set<RefreshListener>();
const environmentRefreshListeners = new Map<string, Set<RefreshListener>>();
const pendingSseRefreshByEnvKey = new Map<
  string,
  {
    readonly timer: ReturnType<typeof setTimeout>;
    readonly aggregateTypes: Set<string>;
    readonly eventTypes: Set<string>;
  }
>();

let storeState: BotvisUiStoreState = {
  activeEnvironmentId: null,
  sseStatus: "offline",
  eventVersion: 0,
  lastEvent: null,
  bots: [],
  botsLoaded: false,
  conversations: [],
  inboxTasks: [],
  pendingApprovalsList: [],
  feedbackItems: [],
  activeFeedbackId: null,
  localBotReadState: {},
  selectedBotId: null,
  sidebarPinnedBotIds: ["bot-default"],
  sidebarLayout: { groups: [], botGroupById: {}, botOrder: [] },
  selectedConversationByBot: loadSelectedConversationsFromSession(),
  draftConversationByBot: {},
  botSurfaceModeByBot: {},
  botSettingsOpen: false,
  botSettingsSection: "tasks",
  chatReturnTarget: loadChatReturnTargetFromSession(),
  workspaceMode: "bot",
  attentionDrawerOpen: false,
  createBotDialogOpen: false,
  allSessionsDialogOpen: false,
  allSessionsNavigationRequest: null,
  welcomeOnboardingOpen: false,
  creditTopupModalOpen: false,
  creditTopupModalOpenCount: 0,
  creditTopupModalOptions: null,
  connectorsModalOpen: false,
  connectorsModalOpenCount: 0,
  connectorsModalOptions: null,
  appDiagnosticModalTarget: null,
  accountSummary: null,
  onboardingState: null,
  badges: {
    unreadTasks: 0,
    needsActionTasks: 0,
    pendingApprovals: 0,
    pendingInboxDecisions: 0,
    unreadFeedbackReplies: 0,
    pendingCandidates: 0,
    runningTasks: 0,
  },
  activeTaskId: null,
  activeScheduleTarget: null,
  handoffTarget: null,
  activeQuickCommandLogTarget: null,
  highlightedAssetMessage: null,
  pendingAssetComposerDraft: null,
};

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

// Include remote events too, even when their thread has no mounted refresh listener.
let refreshVersion = 0;
let globalRefreshVersion = 0;
const environmentVersions = new Map<string, number>();
export function getBotvisRefreshVersion(environmentId?: EnvironmentId | null) {
  return environmentId
    ? (environmentVersions.get(environmentId) ?? globalRefreshVersion)
    : refreshVersion;
}

function emitRefresh(environmentKey?: string | null, batch?: BotvisRefreshEventBatch) {
  refreshVersion += 1;
  if (environmentKey) {
    environmentVersions.set(environmentKey, refreshVersion);
    const scoped = environmentRefreshListeners.get(environmentKey);
    if (scoped) {
      for (const listener of scoped) {
        listener(batch);
      }
    }
  } else {
    globalRefreshVersion = refreshVersion;
    environmentVersions.clear();
    for (const scoped of environmentRefreshListeners.values()) {
      for (const listener of scoped) {
        listener(batch);
      }
    }
  }
  if (!environmentKey || environmentKey === (storeState.activeEnvironmentId ?? "")) {
    for (const listener of refreshListeners) {
      listener(batch);
    }
  }
}

function scheduleSseRefresh(envKey: string, event: DomainEvent) {
  const existing = pendingSseRefreshByEnvKey.get(envKey);
  if (existing) {
    if (event.aggregateType) existing.aggregateTypes.add(event.aggregateType);
    if (event.type) existing.eventTypes.add(event.type);
    return;
  }
  const aggregateTypes = new Set<string>();
  const eventTypes = new Set<string>();
  if (event.aggregateType) aggregateTypes.add(event.aggregateType);
  if (event.type) eventTypes.add(event.type);
  const timer = setTimeout(() => {
    pendingSseRefreshByEnvKey.delete(envKey);
    emitRefresh(envKey || null, {
      manual: false,
      aggregateTypes,
      eventTypes,
    });
  }, SSE_REFRESH_COALESCE_MS);
  pendingSseRefreshByEnvKey.set(envKey, { timer, aggregateTypes, eventTypes });
}

function clearPendingSseRefresh(envKey: string) {
  const pending = pendingSseRefreshByEnvKey.get(envKey);
  if (pending) {
    clearTimeout(pending.timer);
    pendingSseRefreshByEnvKey.delete(envKey);
  }
}

function setStoreState(updater: (prev: BotvisUiStoreState) => BotvisUiStoreState) {
  const prev = storeState;
  const next = updater(prev);
  if (next === prev) {
    return;
  }
  storeState = next;
  if (next.badges.pendingInboxDecisions !== prev.badges.pendingInboxDecisions) {
    setSidebarInboxPendingCount(next.badges.pendingInboxDecisions);
  }
  if (next.badges.unreadFeedbackReplies !== prev.badges.unreadFeedbackReplies) {
    setSidebarFeedbackUnreadCount(next.badges.unreadFeedbackReplies);
  }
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
  listener: RefreshListener,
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

// A notification and proactive.analyzed can arrive in the same read. React only
// renders the last snapshot, so deliver each notification before batching refreshes.
const proactiveListeners = new Set<(event: DomainEvent) => void>();

export function subscribeProactiveNotifications(listener: (event: DomainEvent) => void) {
  proactiveListeners.add(listener);
  return () => {
    proactiveListeners.delete(listener);
  };
}

interface ActiveEventStreamEntry {
  readonly baseUrl: string;
  readonly close: () => void;
  refCount: number;
}

const activeStreamsByEnvKey = new Map<string, ActiveEventStreamEntry>();

export function retainBotvisEventStream(
  environmentId: EnvironmentId | null,
  baseUrl: string,
  options?: { readonly trackGlobalStatus?: boolean | undefined },
) {
  return retainEventStream(environmentId, baseUrl, options);
}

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
  const seenNotifications = new Set<string>();
  const sub = api.subscribeEvents({
    onStatus: (sseStatus) => {
      if (options?.trackGlobalStatus || envKey === (storeState.activeEnvironmentId ?? "")) {
        setStoreState((prev) => (prev.sseStatus === sseStatus ? prev : { ...prev, sseStatus }));
      }
    },
    onEvent: (event) => {
      if (isEphemeralStreamingMessageEvent(event)) {
        return;
      }
      if (envKey === (storeState.activeEnvironmentId ?? "")) {
        setStoreState((prev) => ({
          ...prev,
          eventVersion: prev.eventVersion + 1,
          lastEvent: event,
        }));
      }
      scheduleSseRefresh(envKey, event);
      if (
        envKey === (storeState.activeEnvironmentId ?? "") &&
        event.type === "proactive.desktop_notify"
      ) {
        const key = typeof event.payload.eventId === "string" ? event.payload.eventId : event.id;
        if (seenNotifications.has(key)) return;
        seenNotifications.add(key);
        if (seenNotifications.size > 256)
          seenNotifications.delete(seenNotifications.values().next().value!);
        for (const notify of proactiveListeners) notify(event);
      }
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
    clearPendingSseRefresh(envKey);
    existing.close();
    activeStreamsByEnvKey.delete(envKey);
  }
}

export function resetBotvisForEnvironmentSwitch(nextEnvironmentId: EnvironmentId | null) {
  if (storeState.activeEnvironmentId === nextEnvironmentId) {
    return;
  }
  resetBotvisSchedulesSnapshot(nextEnvironmentId);
  setStoreState((prev) => {
    if (prev.activeEnvironmentId === nextEnvironmentId) {
      return prev;
    }
    return {
      ...prev,
      activeEnvironmentId: nextEnvironmentId,
      accountSummary: null,
      onboardingState: null,
      welcomeOnboardingOpen: false,
      sseStatus: "connecting",
      lastEvent: null,
      bots: [],
      botsLoaded: false,
      conversations: [],
      inboxTasks: [],
      pendingApprovalsList: [],
      feedbackItems: [],
      activeFeedbackId: null,
      localBotReadState: {},
      selectedBotId: null,
      draftConversationByBot: {},
      botSurfaceModeByBot: {},
      botSettingsOpen: false,
      badges: {
        unreadTasks: 0,
        needsActionTasks: 0,
        pendingApprovals: 0,
        pendingInboxDecisions: 0,
        unreadFeedbackReplies: 0,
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

export function locateBotvisAssetConversation(target: BotvisAssetLocateTarget) {
  setStoreState((prev) => {
    const nextConversations = target.conversationId
      ? { ...prev.selectedConversationByBot, [target.botId]: target.conversationId }
      : prev.selectedConversationByBot;
    if (target.conversationId) {
      saveSelectedConversationsToSession(nextConversations);
    }
    return {
      ...prev,
      selectedBotId: target.botId,
      selectedConversationByBot: nextConversations,
      draftConversationByBot: { ...prev.draftConversationByBot, [target.botId]: false },
      botSettingsOpen: false,
      workspaceMode: "bot",
      highlightedAssetMessage: target,
    };
  });
}

export function clearHighlightedAssetMessage() {
  setStoreState((prev) =>
    prev.highlightedAssetMessage === null ? prev : { ...prev, highlightedAssetMessage: null },
  );
}

export function quoteBotvisAssetInComposer(draft: BotvisAssetComposerDraft) {
  setStoreState((prev) => {
    const nextConversations = draft.conversationId
      ? { ...prev.selectedConversationByBot, [draft.botId]: draft.conversationId }
      : prev.selectedConversationByBot;
    if (draft.conversationId) {
      saveSelectedConversationsToSession(nextConversations);
    }
    return {
      ...prev,
      selectedBotId: draft.botId,
      selectedConversationByBot: nextConversations,
      draftConversationByBot: {
        ...prev.draftConversationByBot,
        [draft.botId]: !draft.conversationId,
      },
      botSettingsOpen: false,
      workspaceMode: "bot",
      pendingAssetComposerDraft: draft,
    };
  });
}

export function consumePendingAssetComposerDraft(): BotvisAssetComposerDraft | null {
  const current = storeState.pendingAssetComposerDraft;
  if (!current) return null;
  setStoreState((prev) =>
    prev.pendingAssetComposerDraft === null ? prev : { ...prev, pendingAssetComposerDraft: null },
  );
  return current;
}

const CLOSED_TRANSIENT_OVERLAYS = {
  attentionDrawerOpen: false,
  createBotDialogOpen: false,
  allSessionsDialogOpen: false,
  connectorsModalOpen: false,
  connectorsModalOptions: null,
  appDiagnosticModalTarget: null,
  activeTaskId: null,
  activeScheduleTarget: null,
  handoffTarget: null,
  activeQuickCommandLogTarget: null,
} as const;

function hasOpenTransientOverlay(state: BotvisUiStoreState): boolean {
  return (
    state.attentionDrawerOpen ||
    state.createBotDialogOpen ||
    state.allSessionsDialogOpen ||
    state.connectorsModalOpen ||
    state.activeTaskId !== null ||
    state.activeScheduleTarget !== null ||
    state.handoffTarget !== null ||
    state.activeQuickCommandLogTarget !== null
  );
}

export function selectBotvisBot(
  botId: string | null,
  options?: { readonly keepSettingsOpen?: boolean | undefined },
) {
  saveChatReturnTargetToSession(null);
  const keepSettingsOpen = options?.keepSettingsOpen === true;
  setStoreState((prev) => {
    let nextLocalReadState = prev.localBotReadState;
    if (botId && prev.localBotReadState[botId]?.mode === "unread") {
      const { [botId]: _omitted, ...rest } = prev.localBotReadState;
      nextLocalReadState = rest;
    }
    const nextBotSettingsOpen = keepSettingsOpen ? prev.botSettingsOpen : false;
    const shouldCloseOverlays = !keepSettingsOpen && hasOpenTransientOverlay(prev);
    if (
      prev.selectedBotId === botId &&
      prev.workspaceMode === "bot" &&
      prev.chatReturnTarget === null &&
      prev.botSettingsOpen === nextBotSettingsOpen &&
      !shouldCloseOverlays &&
      nextLocalReadState === prev.localBotReadState
    ) {
      return prev;
    }
    return {
      ...prev,
      ...(keepSettingsOpen ? {} : CLOSED_TRANSIENT_OVERLAYS),
      selectedBotId: botId,
      localBotReadState: nextLocalReadState,
      chatReturnTarget: null,
      workspaceMode: "bot",
      botSettingsOpen: nextBotSettingsOpen,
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
      return prev.workspaceMode === "bot" &&
        prev.chatReturnTarget === null &&
        !prev.botSettingsOpen &&
        !hasOpenTransientOverlay(prev)
        ? prev
        : {
            ...prev,
            ...CLOSED_TRANSIENT_OVERLAYS,
            workspaceMode: "bot",
            botSettingsOpen: false,
            chatReturnTarget: null,
          };
    }
    const nextMap = {
      ...prev.selectedConversationByBot,
      [target.botId]: target.conversationId,
    };
    saveSelectedConversationsToSession(nextMap);
    return {
      ...prev,
      ...CLOSED_TRANSIENT_OVERLAYS,
      selectedBotId: target.botId,
      selectedConversationByBot: nextMap,
      workspaceMode: "bot",
      botSettingsOpen: false,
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

export function setBotvisSurfaceMode(botId: string, mode: "workspace_app" | "chat") {
  setStoreState((prev) => {
    if (prev.botSurfaceModeByBot[botId] === mode) {
      return prev;
    }
    return {
      ...prev,
      botSurfaceModeByBot: {
        ...prev.botSurfaceModeByBot,
        [botId]: mode,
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
    ...CLOSED_TRANSIENT_OVERLAYS,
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
      ...CLOSED_TRANSIENT_OVERLAYS,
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

export function startBotvisNewChatWithProject(
  botId: string,
  project: { readonly id: string; readonly name: string },
) {
  saveChatReturnTargetToSession(null);
  const mentionToken = `@${project.name.trim().replace(/\s+/g, "-")} `;
  setStoreState((prev) => {
    let nextLocalReadState = prev.localBotReadState;
    if (prev.localBotReadState[botId]?.mode === "unread") {
      const { [botId]: _omitted, ...rest } = prev.localBotReadState;
      nextLocalReadState = rest;
    }
    return {
      ...prev,
      ...CLOSED_TRANSIENT_OVERLAYS,
      selectedBotId: botId,
      localBotReadState: nextLocalReadState,
      chatReturnTarget: null,
      workspaceMode: "bot",
      botSettingsOpen: false,
      draftConversationByBot: {
        ...prev.draftConversationByBot,
        [botId]: true,
      },
      pendingAssetComposerDraft: {
        botId,
        conversationId: null,
        assetId: `project-ref:${project.id}`,
        draftText: mentionToken,
      },
    };
  });
}

export function startBotvisNewChatWithPromptDraft(botId: string, promptDraft: string) {
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => {
    let nextLocalReadState = prev.localBotReadState;
    if (prev.localBotReadState[botId]?.mode === "unread") {
      const { [botId]: _omitted, ...rest } = prev.localBotReadState;
      nextLocalReadState = rest;
    }
    return {
      ...prev,
      ...CLOSED_TRANSIENT_OVERLAYS,
      selectedBotId: botId,
      localBotReadState: nextLocalReadState,
      chatReturnTarget: null,
      workspaceMode: "bot",
      botSettingsOpen: false,
      draftConversationByBot: {
        ...prev.draftConversationByBot,
        [botId]: true,
      },
      pendingAssetComposerDraft: {
        botId,
        conversationId: null,
        assetId: `run-ref:${Date.now()}`,
        draftText: promptDraft,
      },
    };
  });
}

export function syncBotvisSidebarLayout(input: {
  readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
  readonly layout?: BotSidebarLayout | undefined;
}) {
  setStoreState((prev) => {
    const nextPinned = input.pinnedBotIds ?? prev.sidebarPinnedBotIds;
    const nextLayout = input.layout ?? prev.sidebarLayout;
    if (nextPinned === prev.sidebarPinnedBotIds && nextLayout === prev.sidebarLayout) {
      return prev;
    }
    return {
      ...prev,
      sidebarPinnedBotIds: nextPinned,
      sidebarLayout: nextLayout,
    };
  });
}

export function resetBotvisNavigationStateForTest() {
  saveSelectedConversationsToSession({});
  saveChatReturnTargetToSession(null);
  setStoreState((prev) => ({
    ...prev,
    ...CLOSED_TRANSIENT_OVERLAYS,
    selectedBotId: null,
    selectedConversationByBot: {},
    draftConversationByBot: {},
    botSurfaceModeByBot: {},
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

export function markBotvisInboxTasksReadOptimistic(
  taskIds: ReadonlyArray<string>,
  readAt = new Date().toISOString(),
) {
  if (taskIds.length === 0) return;
  const idSet = new Set(taskIds);
  setStoreState((prev) => {
    let changed = false;
    const nextTasks = prev.inboxTasks.map((task) => {
      if (!idSet.has(task.id) || task.isRead) return task;
      changed = true;
      return {
        ...task,
        isRead: true,
        readAt: task.readAt ?? readAt,
      };
    });
    if (!changed) return prev;
    return {
      ...prev,
      inboxTasks: nextTasks,
    };
  });
}

export function setBotvisWorkspaceMode(workspaceMode: BotvisWorkspaceMode) {
  setStoreState((prev) =>
    prev.workspaceMode === workspaceMode ? prev : { ...prev, workspaceMode },
  );
}

function countUnreadFeedbackItems(items: ReadonlyArray<BotvisFeedbackItem>): number {
  let count = 0;
  for (const item of items) {
    if (item.hasUnreadReply) count += 1;
  }
  return count;
}

export function syncBotvisInboxSnapshot(
  input: {
    readonly inboxTasks?: ReadonlyArray<InboxTask> | undefined;
    readonly pendingApprovals?: ReadonlyArray<ApprovalRequest> | undefined;
    readonly feedbackItems?: ReadonlyArray<BotvisFeedbackItem> | undefined;
    readonly unreadFeedbackReplies?: number | undefined;
  },
  environmentId?: EnvironmentId | null,
) {
  if (environmentId !== undefined && environmentId !== storeState.activeEnvironmentId) {
    return;
  }
  setStoreState((prev) => {
    const nextTasks = input.inboxTasks ? [...input.inboxTasks] : prev.inboxTasks;
    const nextApprovals = input.pendingApprovals
      ? input.pendingApprovals.filter((item) => item.status === "pending")
      : prev.pendingApprovalsList;
    const nextFeedback = input.feedbackItems ? [...input.feedbackItems] : prev.feedbackItems;
    const unreadFeedbackReplies = input.feedbackItems
      ? countUnreadFeedbackItems(nextFeedback)
      : input.unreadFeedbackReplies !== undefined
        ? Math.max(0, input.unreadFeedbackReplies)
        : prev.badges.unreadFeedbackReplies;
    const pendingInboxDecisions =
      countPendingInboxDecisions(nextTasks, nextApprovals) + unreadFeedbackReplies;
    return {
      ...prev,
      inboxTasks: nextTasks,
      pendingApprovalsList: nextApprovals,
      feedbackItems: nextFeedback,
      badges: {
        ...prev.badges,
        unreadFeedbackReplies,
        pendingInboxDecisions,
      },
    };
  });
}

export function syncBotvisFeedbackSnapshot(result: BotvisFeedbackListResult) {
  syncBotvisInboxSnapshot({
    feedbackItems: result.items,
    unreadFeedbackReplies: countUnreadFeedbackItems(result.items),
  });
}

export function setBotvisActiveFeedbackId(feedbackId: string | null) {
  setStoreState((prev) =>
    prev.activeFeedbackId === feedbackId ? prev : { ...prev, activeFeedbackId: feedbackId },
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

let allSessionsNavigationNonce = 0;

export function openBotvisAllSessionsPage(preset?: BotvisAllSessionsPreset) {
  const nonce = ++allSessionsNavigationNonce;
  setStoreState((prev) => ({
    ...prev,
    allSessionsDialogOpen: false,
    allSessionsNavigationRequest: {
      nonce,
      ...(preset ? { preset } : {}),
    },
  }));
}

export function consumeBotvisAllSessionsNavigationRequest(): BotvisAllSessionsNavigationRequest | null {
  const current = storeState.allSessionsNavigationRequest;
  if (!current) return null;
  setStoreState((prev) =>
    prev.allSessionsNavigationRequest === null
      ? prev
      : { ...prev, allSessionsNavigationRequest: null },
  );
  return current;
}

/**
 * Navigates to the real All Sessions workspace tab (`/sessions`) instead of opening a modal dialog.
 */
export function openBotvisAllSessionsDialog(preset?: BotvisAllSessionsPreset) {
  openBotvisAllSessionsPage(preset);
}

export function closeBotvisAllSessionsDialog() {
  setStoreState((prev) =>
    prev.allSessionsDialogOpen ? { ...prev, allSessionsDialogOpen: false } : prev,
  );
}

export function openBotvisWelcomeOnboarding() {
  setStoreState((prev) =>
    prev.welcomeOnboardingOpen ? prev : { ...prev, welcomeOnboardingOpen: true },
  );
}

export function closeBotvisWelcomeOnboarding() {
  setStoreState((prev) =>
    prev.welcomeOnboardingOpen ? { ...prev, welcomeOnboardingOpen: false } : prev,
  );
}

export function openBotvisCreditTopupModal(options?: BotvisCreditTopupModalOptions) {
  setStoreState((prev) => ({
    ...prev,
    creditTopupModalOpen: true,
    creditTopupModalOpenCount: prev.creditTopupModalOpenCount + 1,
    creditTopupModalOptions: options ?? null,
  }));
}

export function closeBotvisCreditTopupModal() {
  setStoreState((prev) =>
    prev.creditTopupModalOpen || prev.creditTopupModalOptions !== null
      ? { ...prev, creditTopupModalOpen: false, creditTopupModalOptions: null }
      : prev,
  );
}

export function openBotvisAppDiagnosticModal(target: BotvisAppDiagnosticModalTarget) {
  setStoreState((prev) => ({
    ...prev,
    appDiagnosticModalTarget: target,
  }));
}

export function closeBotvisAppDiagnosticModal() {
  setStoreState((prev) =>
    prev.appDiagnosticModalTarget !== null ? { ...prev, appDiagnosticModalTarget: null } : prev,
  );
}

export function openBotvisConnectorsModal(options?: BotvisConnectorsModalOptions) {
  const unavailableServerNames = options?.unavailableServerNames
    ? [...new Set(options.unavailableServerNames.map((name) => name.trim()).filter(Boolean))]
    : undefined;
  const normalizedOptions: BotvisConnectorsModalOptions | null =
    options !== undefined
      ? {
          ...(unavailableServerNames && unavailableServerNames.length > 0
            ? { unavailableServerNames }
            : {}),
          ...(options.initialQuery !== undefined ? { initialQuery: options.initialQuery } : {}),
        }
      : null;
  setStoreState((prev) => ({
    ...prev,
    connectorsModalOpen: true,
    connectorsModalOpenCount: prev.connectorsModalOpenCount + 1,
    connectorsModalOptions: normalizedOptions,
  }));
}

export function closeBotvisConnectorsModal() {
  setStoreState((prev) =>
    prev.connectorsModalOpen || prev.connectorsModalOptions !== null
      ? { ...prev, connectorsModalOpen: false, connectorsModalOptions: null }
      : prev,
  );
}

export function syncBotvisAccountSummary(
  account: BotvisAccountState,
  environmentId: EnvironmentId | null,
) {
  publishBotvisAccountBalance(environmentId, account);
  if (environmentId === storeState.activeEnvironmentId) {
    setStoreState((prev) => ({ ...prev, accountSummary: account }));
  }
}

export function syncBotvisOnboardingState(onboarding: BotvisOnboardingState | null) {
  setStoreState((prev) => ({ ...prev, onboardingState: onboarding }));
}

export function syncBotvisBots(
  bots: ReadonlyArray<BotRosterItem>,
  environmentId?: EnvironmentId | null,
) {
  if (environmentId !== undefined && environmentId !== storeState.activeEnvironmentId) {
    return;
  }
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

export function syncBotvisConversations(
  conversations: ReadonlyArray<Conversation>,
  environmentId?: EnvironmentId | null,
) {
  if (environmentId !== undefined && environmentId !== storeState.activeEnvironmentId) {
    return;
  }
  setStoreState((prev) => ({
    ...prev,
    conversations: [...conversations],
  }));
}

export function upsertBotvisConversation(
  conversation: Conversation,
  environmentId?: EnvironmentId | null,
) {
  if (environmentId !== undefined && environmentId !== storeState.activeEnvironmentId) {
    return;
  }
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
  emitRefresh(environmentId ? String(environmentId) : null, MANUAL_REFRESH_BATCH);
}

export function updateBotvisBadges(
  partial: Partial<BotvisBadgeCounts>,
  environmentId?: EnvironmentId | null,
) {
  if (environmentId !== undefined && environmentId !== storeState.activeEnvironmentId) {
    return;
  }
  setStoreState((prev) => ({
    ...prev,
    badges: {
      ...prev.badges,
      ...partial,
    },
  }));
}

export function useBotvisEnvironmentId(): EnvironmentId | null {
  const settingsScope = useOptionalSettingsScope();
  const activeHostEnvironmentId = useResolvedActiveHostEnvironmentId();
  if (settingsScope !== null) {
    if (settingsScope.targetEnvironment !== null) {
      return settingsScope.targetEnvironment.environmentId;
    }
    if (settingsScope.environment !== null) {
      return settingsScope.environment.environmentId;
    }
  }
  return activeHostEnvironmentId;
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

export function useBotvisEnvironmentFetch(environmentId?: EnvironmentId | null): typeof fetch {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  return useMemo(() => createEnvironmentFetch(targetEnvironmentId), [targetEnvironmentId]);
}

export function resolveDesktopBootstrapMediaToken(baseUrl: string): string | null {
  if (typeof window === "undefined") return null;
  const bootstraps = window.desktopBridge?.getLocalEnvironmentBootstraps?.();
  if (!Array.isArray(bootstraps) || bootstraps.length === 0) return null;

  const trimmedBase = baseUrl.trim();
  if (!trimmedBase) {
    const primary =
      bootstraps.find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID) ?? bootstraps[0];
    return typeof primary?.bootstrapToken === "string" && primary.bootstrapToken.trim()
      ? primary.bootstrapToken.trim()
      : null;
  }

  let targetOrigin: string | null = null;
  try {
    targetOrigin = new URL(trimmedBase, window.location.href).origin;
  } catch {
    return null;
  }

  for (const entry of bootstraps) {
    if (!entry.httpBaseUrl || !entry.bootstrapToken) continue;
    try {
      if (new URL(entry.httpBaseUrl, window.location.href).origin === targetOrigin) {
        const tok = entry.bootstrapToken.trim();
        if (tok) return tok;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  return null;
}

export function useBotvisApi(environmentId?: EnvironmentId | null): BotvisApiClient {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(targetEnvironmentId);
  const preparedConnection = usePreparedConnection(targetEnvironmentId);
  const baseUrl = httpBaseUrl ?? "";
  const preparedBearerToken =
    preparedConnection._tag === "Some" &&
    preparedConnection.value.httpAuthorization?._tag === "Bearer"
      ? preparedConnection.value.httpAuthorization.token.trim() || null
      : null;
  const mediaAuthToken = resolveDesktopBootstrapMediaToken(baseUrl) ?? preparedBearerToken;
  return useMemo(
    () =>
      createBotvisApiClient({
        baseUrl,
        fetchImpl: createEnvironmentFetch(targetEnvironmentId),
        mediaAuthToken,
      }),
    [baseUrl, mediaAuthToken, targetEnvironmentId],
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
  /** `mount` runs once per (re)subscription, so a loader may reuse data it fetched a moment ago. */
  loader: (reason: "mount" | "event") => Promise<void>,
  environmentId?: EnvironmentId | null,
  filter?: BotvisRefreshFilter,
) {
  const scopedBaseUrl = useEnvironmentHttpBaseUrl(environmentId ?? null);
  const aggregateFilterKey = filter?.aggregateTypes?.join("\0") ?? "";
  const eventFilterKey = filter?.eventTypes?.join("\0") ?? "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to external Botvis SSE refresh events while mounted
  useEffect(() => {
    let active = true;
    const activeFilter =
      aggregateFilterKey || eventFilterKey
        ? {
            ...(aggregateFilterKey ? { aggregateTypes: aggregateFilterKey.split("\0") } : {}),
            ...(eventFilterKey ? { eventTypes: eventFilterKey.split("\0") } : {}),
          }
        : undefined;
    const runMount = () => {
      if (!active) return;
      void loader("mount");
    };
    const runEvent = (batch?: BotvisRefreshEventBatch) => {
      if (!active || !matchesBotvisRefreshFilter(batch, activeFilter)) return;
      void loader("event");
    };
    queueMicrotask(runMount);
    const releaseStream =
      environmentId && scopedBaseUrl !== null
        ? retainEventStream(environmentId, scopedBaseUrl)
        : null;
    const unsubscribe = subscribeBotvisRefresh(runEvent, environmentId);
    return () => {
      active = false;
      unsubscribe();
      releaseStream?.();
    };
  }, [aggregateFilterKey, environmentId, eventFilterKey, loader, scopedBaseUrl]);
}

// Share only reads started by the same mount or event. A later refresh never waits for stale data.
export function batchBotvisReads<
  Api extends Pick<BotvisApiClient, "baseUrl">,
  Args extends string[],
  Result,
>(read: (api: Api, environmentId: EnvironmentId | null, ...args: Args) => Promise<Result>) {
  const pending = new Map<string, Promise<Result>>();
  return (api: Api, environmentId: EnvironmentId | null, ...args: Args) => {
    const key = JSON.stringify([
      environmentId,
      api.baseUrl,
      getBotvisRefreshVersion(environmentId),
      ...args,
    ]);
    const existing = pending.get(key);
    if (existing) return existing;
    const request = read(api, environmentId, ...args);
    pending.set(key, request);
    queueMicrotask(() => pending.delete(key));
    return request;
  };
}

type ReadApi<K extends keyof BotvisApiClient> = Pick<BotvisApiClient, "baseUrl" | K>;

export const readWorkspaceBots = batchBotvisReads((api: ReadApi<"listBots">) => api.listBots());
export const readWorkspaceProjects = batchBotvisReads((api: ReadApi<"searchProjects">) =>
  api.searchProjects(),
);
export const readWorkspaceSchedules = batchBotvisReads((api: ReadApi<"listSchedules">) =>
  api.listSchedules(),
);
export const readBotProjects = batchBotvisReads(
  (api: ReadApi<"getBotProjects">, _env, botId: string) => api.getBotProjects(botId),
);
export const readBotSchedules = batchBotvisReads(
  (api: ReadApi<"listBotSchedules">, _env, botId: string) => api.listBotSchedules(botId),
);

type WorkspaceApi = ReadApi<
  "listInboxTasks" | "listRootGroups" | "listBots" | "listConversationsWithMeta"
>;

export const loadBotvisWorkspaceLists = batchBotvisReads(
  async (api: WorkspaceApi, environmentId) => {
    const [inbox, rootGroups, bots, conversations] = await Promise.all([
      api.listInboxTasks({ limit: 100 }).catch(() => null),
      api.listRootGroups().catch(() => null),
      readWorkspaceBots(api, environmentId).catch(() => null),
      api.listConversationsWithMeta({ limit: 200, summary: true }).catch(() => null),
    ]);
    return { inbox, rootGroups, bots, conversations };
  },
);

const BADGE_SYNC_COALESCE_MS = 250;
const FEEDBACK_REMOTE_SYNC_INTERVAL_MS = 5 * 60_000;
const CANDIDATES_SYNC_INTERVAL_MS = 2 * 60_000;

function startBadgeSync(api: BotvisApiClient, environmentId: EnvironmentId | null) {
  let generation = 0;
  let stopped = false;
  let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFeedbackRemoteSyncAt = 0;
  let lastCandidatesSyncAt = 0;
  let cachedPendingCandidates = 0;
  let pendingDiscoveryEvent = false;

  const refreshBadges = async () => {
    if (stopped) return;
    const current = ++generation;
    const nowMs = Date.now();
    const sawDiscoveryEvent = pendingDiscoveryEvent;
    pendingDiscoveryEvent = false;
    const shouldRemoteSyncFeedback =
      lastFeedbackRemoteSyncAt === 0 ||
      nowMs - lastFeedbackRemoteSyncAt >= FEEDBACK_REMOTE_SYNC_INTERVAL_MS;
    if (shouldRemoteSyncFeedback) {
      lastFeedbackRemoteSyncAt = nowMs;
    }
    try {
      const [{ inbox, rootGroups, bots, conversations }, approvals, feedbackResult] =
        await Promise.all([
          loadBotvisWorkspaceLists(api, environmentId),
          api.listApprovals("pending").catch(() => null),
          api.listFeedback({ sync: shouldRemoteSyncFeedback }).catch(() => null),
        ]);
      if (current !== generation || stopped) return;
      const lastEventType = getStoreSnapshot().lastEvent?.aggregateType ?? "";
      const isDiscoveryEvent =
        sawDiscoveryEvent ||
        lastEventType === "discovery" ||
        lastEventType === "root_group" ||
        lastEventType === "project" ||
        lastEventType === "candidate";
      const shouldRefreshCandidates =
        isDiscoveryEvent ||
        lastCandidatesSyncAt === 0 ||
        nowMs - lastCandidatesSyncAt >= CANDIDATES_SYNC_INTERVAL_MS;
      let pendingCandidates = cachedPendingCandidates;
      if (rootGroups && rootGroups.length > 0 && shouldRefreshCandidates) {
        const candidateLists = await Promise.all(
          rootGroups
            .slice(0, 6)
            .map((group) => api.listRootGroupCandidates(group.id, "pending").catch(() => [])),
        );
        if (current !== generation || stopped) {
          return;
        }
        pendingCandidates = 0;
        for (const list of candidateLists) {
          pendingCandidates += list.filter((c) => c.reviewState === "pending").length;
        }
        cachedPendingCandidates = pendingCandidates;
        lastCandidatesSyncAt = Date.now();
      } else if (rootGroups && rootGroups.length === 0) {
        pendingCandidates = 0;
        cachedPendingCandidates = 0;
        lastCandidatesSyncAt = nowMs;
      }
      const inboxRunning = inbox
        ? inbox.filter((task) => task.status === "in_progress" || task.activeRunCount > 0).length
        : 0;
      const botRunning = bots ? bots.reduce((sum, bot) => sum + Math.max(0, bot.running), 0) : 0;
      const hasRunningSource = inbox !== null || bots !== null;
      if (bots !== null) {
        syncBotvisBots(bots, environmentId);
      }
      if (conversations !== null) {
        syncBotvisConversations(conversations.conversations, environmentId);
      }
      const nextUnreadFeedbackReplies =
        feedbackResult !== null
          ? countUnreadFeedbackItems(feedbackResult.items)
          : getStoreSnapshot().badges.unreadFeedbackReplies;
      if (inbox !== null || approvals !== null || feedbackResult !== null) {
        syncBotvisInboxSnapshot(
          {
            ...(inbox !== null ? { inboxTasks: inbox } : {}),
            ...(approvals !== null ? { pendingApprovals: approvals } : {}),
            ...(feedbackResult !== null
              ? {
                  feedbackItems: feedbackResult.items,
                  unreadFeedbackReplies: nextUnreadFeedbackReplies,
                }
              : {}),
          },
          environmentId,
        );
      }
      const nextTasksForBadges = inbox ?? getStoreSnapshot().inboxTasks;
      const nextApprovalsForBadges = approvals ?? getStoreSnapshot().pendingApprovalsList;
      updateBotvisBadges(
        {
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
          unreadFeedbackReplies: nextUnreadFeedbackReplies,
          pendingInboxDecisions:
            countPendingInboxDecisions(nextTasksForBadges, nextApprovalsForBadges) +
            nextUnreadFeedbackReplies,
          ...(rootGroups ? { pendingCandidates } : {}),
          ...(hasRunningSource ? { runningTasks: Math.max(inboxRunning, botRunning) } : {}),
        },
        environmentId,
      );
    } catch {
      // Control plane may still be booting.
    }
  };
  const scheduleRefreshBadges = (batch?: BotvisRefreshEventBatch) => {
    if (stopped) return;
    if (batch && !batch.manual && !matchesBotvisRefreshFilter(batch, BADGE_SYNC_REFRESH_FILTER)) {
      return;
    }
    if (
      batch?.manual ||
      (batch && DISCOVERY_AGGREGATE_TYPES.some((agg) => batch.aggregateTypes.has(agg)))
    ) {
      pendingDiscoveryEvent = true;
    }
    if (coalesceTimer !== null) return;
    coalesceTimer = setTimeout(() => {
      coalesceTimer = null;
      void refreshBadges();
    }, BADGE_SYNC_COALESCE_MS);
  };
  const unsubscribe = subscribeBotvisRefresh(scheduleRefreshBadges);
  queueMicrotask(() => {
    if (!stopped && generation === 0) void refreshBadges();
  });
  return () => {
    stopped = true;
    generation++;
    if (coalesceTimer !== null) {
      clearTimeout(coalesceTimer);
      coalesceTimer = null;
    }
    unsubscribe();
  };
}

// Hosted shells can mount without the root coordinator. Keep one badge sync until the last consumer leaves.
let badgeSync: {
  readonly environmentId: EnvironmentId | null;
  readonly baseUrl: string;
  readonly stop: () => void;
  users: number;
} | null = null;

export function useBotvisLiveSync() {
  const environmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain the host event stream and refresh badge data while a shell is mounted
  useEffect(() => {
    resetBotvisForEnvironmentSwitch(environmentId);
    if (
      !badgeSync ||
      badgeSync.environmentId !== environmentId ||
      badgeSync.baseUrl !== api.baseUrl
    ) {
      badgeSync?.stop();
      const release = retainEventStream(environmentId, api.baseUrl, { trackGlobalStatus: true });
      const unsubscribe = startBadgeSync(api, environmentId);
      badgeSync = {
        environmentId,
        baseUrl: api.baseUrl,
        users: 0,
        stop: () => {
          unsubscribe();
          release();
        },
      };
    }
    const sync = badgeSync;
    sync.users++;
    return () => {
      if (--sync.users === 0 && badgeSync === sync) {
        sync.stop();
        badgeSync = null;
      }
    };
  }, [api, environmentId]);
}
