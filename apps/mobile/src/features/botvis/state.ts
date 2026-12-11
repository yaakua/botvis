import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  useEnvironmentServerConfig,
  useProjects,
  useServerConfigs,
  useThreadShells,
} from "../../state/entities";
import { startOpeningEnvironmentThread } from "../../state/threads";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { useWorkspaceConnectionState, useWorkspaceEnvironments } from "../../state/workspace";
import { botvisMobileApi } from "./api";
import {
  DEMO_BOTVIS_ENVIRONMENT_ID,
  DEMO_BOTVIS_ENVIRONMENT_LABEL,
  isBotvisDemoEnvironmentId,
  useBotvisDemoMode,
} from "./demoWorkspace";
import {
  type BotLocalReadOverride,
  DEFAULT_BOT_SIDEBAR_PREFERENCES,
  findCachedHostThreadForConversation,
  isThreadStatusRunning,
  normalizeBotSidebarPreferences,
  resolveMarkReadTimestamp,
  selectPreferredBotConversation,
} from "./botsList.logic";
import { useBotvisMobileLocale, type BotvisMobileLocale } from "./i18n";
import {
  isBotConversationThreadId,
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
} from "./projectIdentity";
import { resolveThreadBotBadge, type ThreadBotBadgeInfo } from "./projectSessions.logic";
import {
  computeBotsTabStatusCounts,
  computeProjectsTabStatusCounts,
  computeSessionsTabStatusCounts,
  resolveWorkspaceTabStatusBadge,
  type WorkspaceTabStatusBadge,
} from "./tabStatus.logic";
import type {
  BotRosterItem,
  BotSidebarLayout,
  BotSidebarPreferences,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";

let refreshVersion = 0;
const refreshListeners = new Set<() => void>();

export function bumpBotvisMobileRefresh(): void {
  refreshVersion += 1;
  for (const listener of refreshListeners) {
    listener();
  }
}

function subscribeBotvisMobileRefresh(listener: () => void): () => void {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

export function useBotvisRefreshVersion(): number {
  return useSyncExternalStore(
    subscribeBotvisMobileRefresh,
    () => refreshVersion,
    () => refreshVersion,
  );
}

let createBotSheetRequestVersion = 0;
const createBotSheetListeners = new Set<() => void>();

export function requestOpenCreateBotSheet(): void {
  createBotSheetRequestVersion += 1;
  for (const listener of createBotSheetListeners) {
    listener();
  }
}

function subscribeCreateBotSheetRequest(listener: () => void): () => void {
  createBotSheetListeners.add(listener);
  return () => {
    createBotSheetListeners.delete(listener);
  };
}

export function useCreateBotSheetRequestVersion(): number {
  return useSyncExternalStore(
    subscribeCreateBotSheetRequest,
    () => createBotSheetRequestVersion,
    () => createBotSheetRequestVersion,
  );
}

let quickSettingsDrawerOpen = false;
const quickSettingsDrawerListeners = new Set<() => void>();

function notifyQuickSettingsDrawerListeners(): void {
  for (const listener of quickSettingsDrawerListeners) {
    listener();
  }
}

export function openQuickSettingsDrawer(): void {
  if (quickSettingsDrawerOpen) return;
  quickSettingsDrawerOpen = true;
  notifyQuickSettingsDrawerListeners();
}

export function closeQuickSettingsDrawer(): void {
  if (!quickSettingsDrawerOpen) return;
  quickSettingsDrawerOpen = false;
  notifyQuickSettingsDrawerListeners();
}

function subscribeQuickSettingsDrawer(listener: () => void): () => void {
  quickSettingsDrawerListeners.add(listener);
  return () => {
    quickSettingsDrawerListeners.delete(listener);
  };
}

export function useQuickSettingsDrawerOpen(): boolean {
  return useSyncExternalStore(
    subscribeQuickSettingsDrawer,
    () => quickSettingsDrawerOpen,
    () => quickSettingsDrawerOpen,
  );
}

let selectedBotvisEnvironmentId: EnvironmentId | null = null;
const selectedEnvListeners = new Set<() => void>();

export function setSelectedBotvisEnvironmentId(environmentId: EnvironmentId | null): void {
  if (selectedBotvisEnvironmentId === environmentId) return;
  selectedBotvisEnvironmentId = environmentId;
  for (const listener of selectedEnvListeners) {
    listener();
  }
}

function subscribeSelectedBotvisEnvironmentId(listener: () => void): () => void {
  selectedEnvListeners.add(listener);
  return () => {
    selectedEnvListeners.delete(listener);
  };
}

export function useSelectedBotvisEnvironmentId(): EnvironmentId | null {
  return useSyncExternalStore(
    subscribeSelectedBotvisEnvironmentId,
    () => selectedBotvisEnvironmentId,
    () => selectedBotvisEnvironmentId,
  );
}

const EMPTY_LOCAL_READ_STATE: Readonly<Record<string, BotLocalReadOverride>> = {};
const localReadStateByEnv = new Map<
  EnvironmentId,
  Readonly<Record<string, BotLocalReadOverride>>
>();
const localReadListeners = new Set<() => void>();

function notifyLocalReadListeners(): void {
  for (const listener of localReadListeners) {
    listener();
  }
}

function subscribeLocalReadState(listener: () => void): () => void {
  localReadListeners.add(listener);
  return () => {
    localReadListeners.delete(listener);
  };
}

export function markBotvisMobileBotReadOptimistic(
  environmentId: EnvironmentId,
  botId: string,
  lastCompletedAt?: string | null,
): string {
  const readAt = resolveMarkReadTimestamp(lastCompletedAt);
  const current = localReadStateByEnv.get(environmentId) ?? EMPTY_LOCAL_READ_STATE;
  localReadStateByEnv.set(environmentId, {
    ...current,
    [botId]: { mode: "read", readAt },
  });
  notifyLocalReadListeners();
  return readAt;
}

export function markBotvisMobileBotUnreadOptimistic(
  environmentId: EnvironmentId,
  botId: string,
  targetCompletedAt: string,
): void {
  const current = localReadStateByEnv.get(environmentId) ?? EMPTY_LOCAL_READ_STATE;
  localReadStateByEnv.set(environmentId, {
    ...current,
    [botId]: { mode: "unread", targetCompletedAt },
  });
  notifyLocalReadListeners();
}

export function clearBotvisMobileBotReadOverride(
  environmentId: EnvironmentId,
  botId: string,
): void {
  const current = localReadStateByEnv.get(environmentId);
  if (!current || !(botId in current)) return;
  const next = { ...current };
  delete next[botId];
  localReadStateByEnv.set(environmentId, next);
  notifyLocalReadListeners();
}

export function useBotvisMobileLocalReadState(
  environmentId: EnvironmentId | null,
): Readonly<Record<string, BotLocalReadOverride>> {
  const getSnapshot = useCallback(
    () =>
      environmentId
        ? (localReadStateByEnv.get(environmentId) ?? EMPTY_LOCAL_READ_STATE)
        : EMPTY_LOCAL_READ_STATE,
    [environmentId],
  );
  return useSyncExternalStore(subscribeLocalReadState, getSnapshot, getSnapshot);
}

const sidebarPreferencesByEnv = new Map<EnvironmentId, BotSidebarPreferences>();
const sidebarPreferencesRevByEnv = new Map<EnvironmentId, number>();
const sidebarPreferencesListeners = new Set<() => void>();

function notifySidebarPreferencesListeners(): void {
  for (const listener of sidebarPreferencesListeners) {
    listener();
  }
}

function subscribeSidebarPreferences(listener: () => void): () => void {
  sidebarPreferencesListeners.add(listener);
  return () => {
    sidebarPreferencesListeners.delete(listener);
  };
}

function applyServerSidebarPreferences(
  environmentId: EnvironmentId,
  prefs: BotSidebarPreferences | null,
  expectedRev: number,
): void {
  if (!prefs) return;
  const currentRev = sidebarPreferencesRevByEnv.get(environmentId) ?? 0;
  if (currentRev !== expectedRev) {
    // A local mutation occurred while this snapshot request was in flight.
    return;
  }
  const normalized = normalizeBotSidebarPreferences(prefs);
  const existing = sidebarPreferencesByEnv.get(environmentId);
  if (
    existing &&
    existing.updatedAt === normalized.updatedAt &&
    JSON.stringify(existing.pinnedBotIds) === JSON.stringify(normalized.pinnedBotIds) &&
    JSON.stringify(existing.layout) === JSON.stringify(normalized.layout)
  ) {
    return;
  }
  sidebarPreferencesByEnv.set(environmentId, normalized);
  notifySidebarPreferencesListeners();
}

export function updateBotvisMobileSidebarPreferences(
  environmentId: EnvironmentId,
  updater: (prev: BotSidebarPreferences) => {
    readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
    readonly layout?: BotSidebarLayout | undefined;
  },
): BotSidebarPreferences {
  const current = sidebarPreferencesByEnv.get(environmentId) ?? DEFAULT_BOT_SIDEBAR_PREFERENCES;
  const patch = updater(current);
  const next = normalizeBotSidebarPreferences({
    pinnedBotIds: patch.pinnedBotIds ?? current.pinnedBotIds,
    layout: patch.layout ?? current.layout,
    updatedAt: new Date().toISOString(),
  });
  const nextRev = (sidebarPreferencesRevByEnv.get(environmentId) ?? 0) + 1;
  sidebarPreferencesRevByEnv.set(environmentId, nextRev);
  sidebarPreferencesByEnv.set(environmentId, next);
  notifySidebarPreferencesListeners();

  void botvisMobileApi
    .updateBotSidebarPreferences(environmentId, {
      ...(patch.pinnedBotIds !== undefined ? { pinnedBotIds: next.pinnedBotIds } : {}),
      ...(patch.layout !== undefined ? { layout: next.layout } : {}),
    })
    .then((saved) => {
      applyServerSidebarPreferences(environmentId, saved, nextRev);
    })
    .catch(() => undefined);

  return next;
}

export function useBotvisMobileSidebarPreferences(
  environmentId: EnvironmentId | null,
): BotSidebarPreferences {
  const getSnapshot = useCallback(
    () =>
      environmentId
        ? (sidebarPreferencesByEnv.get(environmentId) ?? DEFAULT_BOT_SIDEBAR_PREFERENCES)
        : DEFAULT_BOT_SIDEBAR_PREFERENCES,
    [environmentId],
  );
  return useSyncExternalStore(subscribeSidebarPreferences, getSnapshot, getSnapshot);
}

export interface BotvisHeaderSummary {
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly totalCount: number;
}

let botvisHeaderSummary: BotvisHeaderSummary = {
  unreadCount: 0,
  runningCount: 0,
  totalCount: 0,
};
const headerSummaryListeners = new Set<() => void>();

export function setBotvisHeaderSummary(summary: BotvisHeaderSummary): void {
  if (
    botvisHeaderSummary.unreadCount === summary.unreadCount &&
    botvisHeaderSummary.runningCount === summary.runningCount &&
    botvisHeaderSummary.totalCount === summary.totalCount
  ) {
    return;
  }
  botvisHeaderSummary = summary;
  for (const listener of headerSummaryListeners) {
    listener();
  }
}

function subscribeBotvisHeaderSummary(listener: () => void): () => void {
  headerSummaryListeners.add(listener);
  return () => {
    headerSummaryListeners.delete(listener);
  };
}

export function useBotvisHeaderSummary(): BotvisHeaderSummary {
  return useSyncExternalStore(
    subscribeBotvisHeaderSummary,
    () => botvisHeaderSummary,
    () => botvisHeaderSummary,
  );
}

let botvisUnreadFilterOnly = false;
const unreadFilterListeners = new Set<() => void>();

export function setBotvisUnreadFilterOnly(unreadOnly: boolean): void {
  if (botvisUnreadFilterOnly === unreadOnly) return;
  botvisUnreadFilterOnly = unreadOnly;
  for (const listener of unreadFilterListeners) {
    listener();
  }
}

function subscribeBotvisUnreadFilterOnly(listener: () => void): () => void {
  unreadFilterListeners.add(listener);
  return () => {
    unreadFilterListeners.delete(listener);
  };
}

export function useBotvisUnreadFilterOnly(): boolean {
  return useSyncExternalStore(
    subscribeBotvisUnreadFilterOnly,
    () => botvisUnreadFilterOnly,
    () => botvisUnreadFilterOnly,
  );
}

function formatBotvisError(error: unknown): string {
  const display = errorDisplayMessage(error, m);
  if (display) {
    return display;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return m(msg("Could not load Botvis data."));
}

function sortConversationsNewestFirst(items: ReadonlyArray<Conversation>): Conversation[] {
  return [...items].sort((a, b) => {
    const aMs = Date.parse(a.updatedAt || a.createdAt || "0") || 0;
    const bMs = Date.parse(b.updatedAt || b.createdAt || "0") || 0;
    if (aMs !== bMs) {
      return bMs - aMs;
    }
    return a.id.localeCompare(b.id);
  });
}

function matchesBotProjectScopeFallback(project: ProjectInstance, bot: BotRosterItem): boolean {
  if (isInternalBotvisChatProject(project)) {
    return false;
  }
  const scope = bot.projectScope;
  if (!scope) {
    return true;
  }
  if (scope.excludeProjectIds?.includes(project.id)) {
    return false;
  }
  if (scope.mode === "explicit") {
    return (scope.projectIds ?? []).includes(project.id);
  }
  if (scope.mode === "filter") {
    const allowedRoots = scope.rootGroupIds ?? [];
    if (allowedRoots.length > 0 && !allowedRoots.includes(project.rootGroupId)) {
      return false;
    }
    const allowedTags = new Set(
      (scope.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean),
    );
    if (allowedTags.size > 0) {
      const projectTags = new Set(
        [...project.userTags, ...project.derivedTags, project.kind]
          .map((tag) => tag.trim().toLowerCase())
          .filter(Boolean),
      );
      let matchedTag = false;
      for (const tag of allowedTags) {
        if (projectTags.has(tag)) {
          matchedTag = true;
          break;
        }
      }
      if (!matchedTag) {
        return false;
      }
    }
  }
  return true;
}

export interface BotvisEnvironmentOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: string;
  readonly isEnabled: boolean;
}

export interface PrimaryBotvisEnvironment {
  readonly environmentId: EnvironmentId | null;
  readonly label: string | null;
  readonly isConnected: boolean;
  readonly isConnecting: boolean;
  readonly hasConnections: boolean;
  readonly environments: ReadonlyArray<BotvisEnvironmentOption>;
}

export function usePrimaryBotvisEnvironment(): PrimaryBotvisEnvironment {
  const environments = useWorkspaceEnvironments();
  const connectionState = useWorkspaceConnectionState();
  const preferredEnvironmentId = useSelectedBotvisEnvironmentId();
  const demoMode = useBotvisDemoMode();

  return useMemo(() => {
    if (demoMode && environments.length === 0) {
      return {
        environmentId: DEMO_BOTVIS_ENVIRONMENT_ID,
        label: DEMO_BOTVIS_ENVIRONMENT_LABEL,
        isConnected: true,
        isConnecting: false,
        hasConnections: true,
        environments: [
          {
            environmentId: DEMO_BOTVIS_ENVIRONMENT_ID,
            label: DEMO_BOTVIS_ENVIRONMENT_LABEL,
            connectionState: "connected",
            isEnabled: true,
          },
        ],
      };
    }

    const environmentOptions: BotvisEnvironmentOption[] = environments.map((env) => ({
      environmentId: env.environmentId,
      label: env.environmentLabel,
      connectionState: env.connectionState,
      isEnabled: env.isEnabled,
    }));

    const enabled = environments.filter((env) => env.isEnabled);
    const preferred =
      preferredEnvironmentId !== null
        ? (environments.find((env) => env.environmentId === preferredEnvironmentId) ?? null)
        : null;
    const selected =
      preferred ??
      enabled.find((env) => env.connectionState === "connected") ??
      enabled.find(
        (env) => env.connectionState === "connecting" || env.connectionState === "reconnecting",
      ) ??
      enabled[0] ??
      environments[0] ??
      null;

    const isConnected =
      selected !== null &&
      selected.connectionState === "connected" &&
      connectionState.networkStatus !== "offline";

    const isConnecting = selected
      ? selected.connectionState === "connecting" || selected.connectionState === "reconnecting"
      : connectionState.hasConnectingEnvironment;

    return {
      environmentId: selected?.environmentId ?? null,
      label: selected?.environmentLabel ?? null,
      isConnected,
      isConnecting,
      hasConnections: connectionState.hasConnections,
      environments: environmentOptions,
    };
  }, [
    connectionState.hasConnections,
    connectionState.hasConnectingEnvironment,
    connectionState.networkStatus,
    demoMode,
    environments,
    preferredEnvironmentId,
  ]);
}

export interface BotvisWorkspaceSnapshot {
  readonly bots: BotRosterItem[];
  readonly conversations: Conversation[];
  readonly projects: ProjectInstance[];
  readonly schedules: Schedule[];
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  readonly silentRefresh: () => Promise<void>;
}

interface WorkspaceProjectSyncCandidate {
  readonly name: string;
  readonly path: string;
}

interface WorkspaceSnapshotData {
  readonly environmentId: EnvironmentId | null;
  readonly bots: BotRosterItem[];
  readonly conversations: Conversation[];
  readonly projects: ProjectInstance[];
  readonly schedules: Schedule[];
}

const EMPTY_SNAPSHOT_DATA: WorkspaceSnapshotData = {
  environmentId: null,
  bots: [],
  conversations: [],
  projects: [],
  schedules: [],
};

const snapshotCacheByEnv = new Map<EnvironmentId, WorkspaceSnapshotData>();
const snapshotCacheListeners = new Set<() => void>();
let snapshotCacheVersion = 0;

function publishWorkspaceSnapshotCache(snapshot: WorkspaceSnapshotData): void {
  if (snapshot.environmentId === null) return;
  snapshotCacheByEnv.set(snapshot.environmentId, snapshot);
  snapshotCacheVersion += 1;
  for (const listener of snapshotCacheListeners) {
    listener();
  }
}

function subscribeWorkspaceSnapshotCache(listener: () => void): () => void {
  snapshotCacheListeners.add(listener);
  return () => {
    snapshotCacheListeners.delete(listener);
  };
}

function getSnapshotCacheVersion(): number {
  return snapshotCacheVersion;
}

export { resolveThreadBotBadge, type ThreadBotBadgeInfo };

export function useBotvisThreadBotMap(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  projectByKey: ReadonlyMap<string, EnvironmentProject>,
): ReadonlyMap<string, ThreadBotBadgeInfo> {
  const primaryEnv = usePrimaryBotvisEnvironment();
  // Ensure the primary environment's bots & conversations are loaded even when the user lands on Sessions first.
  useBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const cacheVersion = useSyncExternalStore(
    subscribeWorkspaceSnapshotCache,
    getSnapshotCacheVersion,
    getSnapshotCacheVersion,
  );

  return useMemo(() => {
    const map = new Map<string, ThreadBotBadgeInfo>();
    const fallbackBadge: ThreadBotBadgeInfo = { id: "bot", name: "Bot", avatar: null };
    const botBadgeCache = new Map<string, ThreadBotBadgeInfo>();

    for (const thread of threads) {
      const project =
        projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
      const snapshot = cacheVersion >= 0 ? snapshotCacheByEnv.get(thread.environmentId) : undefined;
      const badge = resolveThreadBotBadge({
        thread,
        project,
        bots: snapshot?.bots ?? [],
        conversations: snapshot?.conversations ?? [],
      });
      if (!badge) continue;
      if (badge.id === "bot" && badge.name === "Bot" && !badge.avatar) {
        map.set(scopedThreadKey(thread.environmentId, thread.id), fallbackBadge);
      } else {
        const cacheKey = `${thread.environmentId}:${badge.id}`;
        let stable = botBadgeCache.get(cacheKey);
        if (!stable) {
          stable = badge;
          botBadgeCache.set(cacheKey, stable);
        }
        map.set(scopedThreadKey(thread.environmentId, thread.id), stable);
      }
    }
    return map;
  }, [cacheVersion, projectByKey, threads]);
}

function useCachedBotvisWorkspaceSnapshot(
  environmentId: EnvironmentId | null,
): WorkspaceSnapshotData {
  const getSnapshot = useCallback(
    () =>
      environmentId !== null
        ? (snapshotCacheByEnv.get(environmentId) ?? EMPTY_SNAPSHOT_DATA)
        : EMPTY_SNAPSHOT_DATA,
    [environmentId],
  );
  return useSyncExternalStore(subscribeWorkspaceSnapshotCache, getSnapshot, getSnapshot);
}

async function syncMissingWorkspaceProjectsOnce(
  targetEnvId: EnvironmentId,
  existingProjects: ReadonlyArray<ProjectInstance>,
  candidates: ReadonlyArray<WorkspaceProjectSyncCandidate>,
  attemptedSyncPaths: Map<string, Set<string>>,
): Promise<ProjectInstance[] | null> {
  if (candidates.length === 0) {
    return null;
  }
  const existingPaths = new Set<string>();
  for (const proj of existingProjects) {
    const real = normalizeProjectRootPath(proj.realPath);
    if (real) existingPaths.add(real);
    const root = normalizeProjectRootPath(proj.workspaceRoot);
    if (root) existingPaths.add(root);
  }
  let attempted = attemptedSyncPaths.get(targetEnvId);
  if (!attempted) {
    attempted = new Set<string>();
    attemptedSyncPaths.set(targetEnvId, attempted);
  }
  const missing: WorkspaceProjectSyncCandidate[] = [];
  for (const candidate of candidates) {
    const normalized = normalizeProjectRootPath(candidate.path);
    if (!normalized || existingPaths.has(normalized) || attempted.has(normalized)) {
      continue;
    }
    attempted.add(normalized);
    missing.push(candidate);
  }
  if (missing.length === 0) {
    return null;
  }
  try {
    const synced = await botvisMobileApi.syncWorkspaceProjects(targetEnvId, missing);
    return synced.length > 0 ? synced : null;
  } catch {
    return null;
  }
}

const BOTVIS_SILENT_POLL_INTERVAL_MS = 15_000;
const BOTVIS_RUNNING_POLL_INTERVAL_MS = 3_000;
const BOTVIS_SHELL_SYNC_THROTTLE_MS = 350;

interface SharedEnvSnapshotEntry {
  data: WorkspaceSnapshotData;
  settledVersion: number;
  error: string | null;
  isManualRefreshing: boolean;
  inFlight: Promise<void> | null;
  pendingSilentRefresh: boolean;
  requestSeq: number;
  attemptedSyncPaths: Map<string, Set<string>>;
  candidates: ReadonlyArray<WorkspaceProjectSyncCandidate>;
  subscriberCount: number;
  pollTimer: ReturnType<typeof setInterval> | null;
  pollIntervalMs: number | null;
  unsubscribeAppActive: (() => void) | null;
  shellSyncTimer: ReturnType<typeof setTimeout> | null;
  lastShellSignature: string | null;
  snapshotObj: {
    readonly data: WorkspaceSnapshotData;
    readonly settledVersion: number;
    readonly error: string | null;
    readonly isManualRefreshing: boolean;
  };
}

const EMPTY_SHARED_ENV_SNAPSHOT_VIEW = {
  data: EMPTY_SNAPSHOT_DATA,
  settledVersion: -1,
  error: null as string | null,
  isManualRefreshing: false,
};

const sharedEnvSnapshots = new Map<EnvironmentId, SharedEnvSnapshotEntry>();
const sharedEnvSnapshotListeners = new Set<() => void>();

function notifySharedEnvSnapshotListeners(): void {
  for (const listener of sharedEnvSnapshotListeners) {
    listener();
  }
}

function subscribeSharedEnvSnapshots(listener: () => void): () => void {
  sharedEnvSnapshotListeners.add(listener);
  return () => {
    sharedEnvSnapshotListeners.delete(listener);
  };
}

function getOrCreateSharedEnvSnapshotEntry(environmentId: EnvironmentId): SharedEnvSnapshotEntry {
  let entry = sharedEnvSnapshots.get(environmentId);
  if (!entry) {
    const cached = snapshotCacheByEnv.get(environmentId) ?? EMPTY_SNAPSHOT_DATA;
    entry = {
      data: cached,
      settledVersion: cached.environmentId === environmentId ? refreshVersion : -1,
      error: null,
      isManualRefreshing: false,
      inFlight: null,
      pendingSilentRefresh: false,
      requestSeq: 0,
      attemptedSyncPaths: new Map(),
      candidates: [],
      subscriberCount: 0,
      pollTimer: null,
      pollIntervalMs: null,
      unsubscribeAppActive: null,
      shellSyncTimer: null,
      lastShellSignature: null,
      snapshotObj: {
        data: cached,
        settledVersion: cached.environmentId === environmentId ? refreshVersion : -1,
        error: null,
        isManualRefreshing: false,
      },
    };
    sharedEnvSnapshots.set(environmentId, entry);
  }
  return entry;
}

function commitSharedEnvSnapshotEntry(entry: SharedEnvSnapshotEntry): void {
  entry.snapshotObj = {
    data: entry.data,
    settledVersion: entry.settledVersion,
    error: entry.error,
    isManualRefreshing: entry.isManualRefreshing,
  };
  notifySharedEnvSnapshotListeners();
}

function runSharedEnvSnapshotFetch(
  environmentId: EnvironmentId,
  options: { readonly manual: boolean; readonly targetVersion: number },
): Promise<void> {
  const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
  if (entry.inFlight) {
    if (!options.manual) {
      entry.pendingSilentRefresh = true;
    }
    return entry.inFlight;
  }

  if (options.manual) {
    entry.isManualRefreshing = true;
    commitSharedEnvSnapshotEntry(entry);
  }

  const promise = (async () => {
    let manual = options.manual;
    let targetVersion = options.targetVersion;
    try {
      do {
        entry.pendingSilentRefresh = false;
        const seq = ++entry.requestSeq;
        const prefRev = sidebarPreferencesRevByEnv.get(environmentId) ?? 0;
        const result = await fetchWorkspaceSnapshotResult(
          environmentId,
          entry.candidates,
          entry.attemptedSyncPaths,
        );
        if (seq === entry.requestSeq) {
          if (result.ok) {
            applyServerSidebarPreferences(environmentId, result.sidebarPreferences, prefRev);
            const nextSnapshot: WorkspaceSnapshotData = {
              environmentId,
              bots: result.bots,
              conversations: result.conversations,
              projects: result.projects,
              schedules: result.schedules,
            };
            entry.data = nextSnapshot;
            entry.settledVersion = targetVersion;
            entry.error = null;
            publishWorkspaceSnapshotCache(nextSnapshot);
            commitSharedEnvSnapshotEntry(entry);
          } else if (manual || entry.settledVersion < 0) {
            entry.settledVersion = targetVersion;
            entry.error = result.error;
            commitSharedEnvSnapshotEntry(entry);
          }
        }
        manual = false;
        targetVersion = refreshVersion;
      } while (entry.pendingSilentRefresh && entry.subscriberCount > 0);
    } finally {
      entry.inFlight = null;
      entry.pendingSilentRefresh = false;
      if (entry.isManualRefreshing) {
        entry.isManualRefreshing = false;
        commitSharedEnvSnapshotEntry(entry);
      }
    }
  })();

  entry.inFlight = promise;
  return promise;
}

export function useBotvisWorkspaceSnapshot(
  environmentId: EnvironmentId | null,
): BotvisWorkspaceSnapshot {
  const version = useBotvisRefreshVersion();
  const environments = useWorkspaceEnvironments();
  const workspaceProjects = useProjects();
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const liveThreadShells = useThreadShells();

  const envEntry = useMemo(
    () =>
      environmentId === null
        ? null
        : (environments.find((item) => item.environmentId === environmentId) ?? null),
    [environmentId, environments],
  );
  const isEnvConnected =
    isBotvisDemoEnvironmentId(environmentId) ||
    envEntry === null ||
    envEntry.connectionState === "connected";

  const candidateWorkspaceProjects = useMemo(() => {
    if (environmentId === null) {
      return [] as WorkspaceProjectSyncCandidate[];
    }
    return workspaceProjects
      .filter(
        (proj) =>
          proj.environmentId === environmentId &&
          !isScratchProject(proj, serverConfig?.scratchWorkspaceRoot) &&
          !isInternalBotvisChatProject({
            id: proj.id,
            title: proj.title,
            workspaceRoot: proj.workspaceRoot,
          }),
      )
      .map((proj) => ({
        name: proj.title,
        path: proj.workspaceRoot,
      }));
  }, [environmentId, serverConfig?.scratchWorkspaceRoot, workspaceProjects]);

  const getSharedView = useCallback(
    () =>
      environmentId !== null
        ? getOrCreateSharedEnvSnapshotEntry(environmentId).snapshotObj
        : EMPTY_SHARED_ENV_SNAPSHOT_VIEW,
    [environmentId],
  );
  const sharedView = useSyncExternalStore(
    subscribeSharedEnvSnapshots,
    getSharedView,
    getSharedView,
  );

  const liveBotThreadSignature = useMemo(() => {
    if (environmentId === null) {
      return "";
    }
    const parts: string[] = [];
    for (const thread of liveThreadShells) {
      if (thread.environmentId !== environmentId || !isBotConversationThreadId(thread.id)) {
        continue;
      }
      parts.push(
        `${thread.id}:${thread.runtime?.status ?? ""}:${thread.updatedAt ?? ""}:${thread.itemCount}:${thread.visibleItemCount}:${thread.latestRun?.status ?? ""}:${thread.latestRun?.completedAt ?? ""}:${thread.latestRun?.providerStartingLabel ?? ""}:${thread.hasPendingApprovals ? 1 : 0}:${thread.hasPendingUserInput ? 1 : 0}`,
      );
    }
    return parts.join("|");
  }, [environmentId, liveThreadShells]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest workspace project candidates accessible to shared async snapshot fetch
  useEffect(() => {
    if (environmentId === null) return;
    getOrCreateSharedEnvSnapshotEntry(environmentId).candidates = candidateWorkspaceProjects;
  }, [candidateWorkspaceProjects, environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch workspace snapshot once per environment per refresh version
  useEffect(() => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    if (entry.settledVersion === version && entry.data.environmentId === environmentId) {
      return;
    }
    void runSharedEnvSnapshotFetch(environmentId, { manual: false, targetVersion: version });
  }, [environmentId, isEnvConnected, version]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync late-arriving workspace projects once after snapshot loads
  useEffect(() => {
    if (
      environmentId === null ||
      !isEnvConnected ||
      sharedView.data.environmentId !== environmentId ||
      candidateWorkspaceProjects.length === 0
    ) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    let cancelled = false;
    const seq = entry.requestSeq;
    void syncMissingWorkspaceProjectsOnce(
      environmentId,
      entry.data.projects,
      candidateWorkspaceProjects,
      entry.attemptedSyncPaths,
    ).then((synced) => {
      if (cancelled || !synced || seq !== entry.requestSeq) {
        return;
      }
      const nextProjects = synced.filter((proj) => !isInternalBotvisChatProject(proj));
      if (entry.data.environmentId === environmentId) {
        entry.data = { ...entry.data, projects: nextProjects };
        publishWorkspaceSnapshotCache(entry.data);
        commitSharedEnvSnapshotEntry(entry);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [candidateWorkspaceProjects, environmentId, isEnvConnected, sharedView.data.environmentId]);

  const refresh = useCallback(async () => {
    if (environmentId === null) {
      return;
    }
    await runSharedEnvSnapshotFetch(environmentId, {
      manual: true,
      targetVersion: refreshVersion,
    });
  }, [environmentId]);

  const silentRefresh = useCallback(async () => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    await runSharedEnvSnapshotFetch(environmentId, {
      manual: false,
      targetVersion: refreshVersion,
    });
  }, [environmentId, isEnvConnected]);

  const hasActiveRunningBot = useMemo(() => {
    if (environmentId === null) return false;
    if (
      sharedView.data.environmentId === environmentId &&
      sharedView.data.bots.some((bot) => bot.running > 0)
    ) {
      return true;
    }
    return liveThreadShells.some(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        isBotConversationThreadId(thread.id) &&
        isThreadStatusRunning(thread.runtime?.status),
    );
  }, [environmentId, liveThreadShells, sharedView.data.bots, sharedView.data.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share a single foreground & periodic poll timer per environment across all mounted subscribers
  useEffect(() => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    entry.subscriberCount += 1;
    const pollIntervalMs = hasActiveRunningBot
      ? BOTVIS_RUNNING_POLL_INTERVAL_MS
      : BOTVIS_SILENT_POLL_INTERVAL_MS;

    if (!entry.unsubscribeAppActive) {
      entry.unsubscribeAppActive = subscribeAppActive(() => {
        void runSharedEnvSnapshotFetch(environmentId, {
          manual: false,
          targetVersion: refreshVersion,
        });
      });
    }
    if (entry.pollTimer === null || entry.pollIntervalMs !== pollIntervalMs) {
      if (entry.pollTimer !== null) {
        clearInterval(entry.pollTimer);
      }
      entry.pollIntervalMs = pollIntervalMs;
      entry.pollTimer = setInterval(() => {
        if (isAppActive()) {
          void runSharedEnvSnapshotFetch(environmentId, {
            manual: false,
            targetVersion: refreshVersion,
          });
        }
      }, pollIntervalMs);
    }

    return () => {
      entry.subscriberCount = Math.max(0, entry.subscriberCount - 1);
      if (entry.subscriberCount === 0) {
        if (entry.unsubscribeAppActive) {
          entry.unsubscribeAppActive();
          entry.unsubscribeAppActive = null;
        }
        if (entry.pollTimer !== null) {
          clearInterval(entry.pollTimer);
          entry.pollTimer = null;
          entry.pollIntervalMs = null;
        }
        if (entry.shellSyncTimer !== null) {
          clearTimeout(entry.shellSyncTimer);
          entry.shellSyncTimer = null;
        }
      }
    };
  }, [environmentId, hasActiveRunningBot, isEnvConnected]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share a single throttled shell-change refresh per environment
  useEffect(() => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    const scopedSignature = `${environmentId}::${liveBotThreadSignature}`;
    if (entry.lastShellSignature === null) {
      entry.lastShellSignature = scopedSignature;
      return;
    }
    if (entry.lastShellSignature === scopedSignature) {
      return;
    }
    entry.lastShellSignature = scopedSignature;
    if (entry.shellSyncTimer === null) {
      entry.shellSyncTimer = setTimeout(() => {
        entry.shellSyncTimer = null;
        void runSharedEnvSnapshotFetch(environmentId, {
          manual: false,
          targetVersion: refreshVersion,
        });
      }, BOTVIS_SHELL_SYNC_THROTTLE_MS);
    }
  }, [environmentId, isEnvConnected, liveBotThreadSignature]);

  const activeData =
    sharedView.data.environmentId === environmentId ? sharedView.data : EMPTY_SNAPSHOT_DATA;
  const hasSettledForEnv = environmentId !== null && sharedView.settledVersion >= 0;
  const isLoading = environmentId !== null && isEnvConnected && !hasSettledForEnv;
  const isRefreshing =
    sharedView.isManualRefreshing ||
    (environmentId !== null &&
      isEnvConnected &&
      hasSettledForEnv &&
      sharedView.settledVersion !== version);
  const error = hasSettledForEnv ? sharedView.error : null;

  return {
    bots: activeData.bots,
    conversations: activeData.conversations,
    projects: activeData.projects,
    schedules: activeData.schedules,
    isLoading,
    isRefreshing,
    error,
    refresh,
    silentRefresh,
  };
}

export interface WorkspaceTabStatusBadges {
  readonly bots: WorkspaceTabStatusBadge;
  readonly projects: WorkspaceTabStatusBadge;
  readonly threads: WorkspaceTabStatusBadge;
}

export function useWorkspaceTabStatusBadges(): WorkspaceTabStatusBadges {
  const primaryEnv = usePrimaryBotvisEnvironment();
  const cachedSnapshot = useCachedBotvisWorkspaceSnapshot(primaryEnv.environmentId);
  const localReadState = useBotvisMobileLocalReadState(primaryEnv.environmentId);
  const workspaceProjects = useProjects();
  const serverConfigs = useServerConfigs();
  const threadShells = useThreadShells();

  return useMemo(() => {
    const scratchRootsByEnv = new Map<string, string | undefined>();
    for (const [envId, config] of serverConfigs.entries()) {
      scratchRootsByEnv.set(String(envId), config.scratchWorkspaceRoot);
    }

    const botsCounts = computeBotsTabStatusCounts({
      environmentId: primaryEnv.environmentId,
      bots: cachedSnapshot.bots,
      conversations: cachedSnapshot.conversations,
      threads: threadShells,
      localReadState,
    });
    const projectsCounts = computeProjectsTabStatusCounts({
      environmentId: primaryEnv.environmentId,
      workspaceProjects,
      threads: threadShells,
      scratchRootsByEnv,
    });
    const sessionsCounts = computeSessionsTabStatusCounts({
      environmentId: primaryEnv.environmentId,
      threads: threadShells,
    });

    return {
      bots: resolveWorkspaceTabStatusBadge(botsCounts),
      projects: resolveWorkspaceTabStatusBadge(projectsCounts),
      threads: resolveWorkspaceTabStatusBadge(sessionsCounts),
    };
  }, [
    cachedSnapshot.bots,
    cachedSnapshot.conversations,
    localReadState,
    primaryEnv.environmentId,
    serverConfigs,
    threadShells,
    workspaceProjects,
  ]);
}

const managedProjectsCache = new Map<
  string,
  { readonly version: number; readonly projects: ProjectInstance[] | null }
>();
const managedProjectsInFlight = new Map<string, Promise<ProjectInstance[] | null>>();
const managedProjectsListeners = new Set<() => void>();

function notifyManagedProjectsListeners(): void {
  for (const listener of managedProjectsListeners) {
    listener();
  }
}

function subscribeManagedProjects(listener: () => void): () => void {
  managedProjectsListeners.add(listener);
  return () => {
    managedProjectsListeners.delete(listener);
  };
}

export function useBotManagedProjects(
  environmentId: EnvironmentId | null,
  bot: BotRosterItem | null,
  fallbackProjects: ReadonlyArray<ProjectInstance>,
): { readonly projects: ProjectInstance[]; readonly isLoading: boolean } {
  const version = useBotvisRefreshVersion();
  const botId = bot?.id ?? null;
  const targetKey = environmentId !== null && botId !== null ? `${environmentId}:${botId}` : null;

  const getCached = useCallback(
    () => (targetKey !== null ? (managedProjectsCache.get(targetKey) ?? null) : null),
    [targetKey],
  );
  const loadedState = useSyncExternalStore(subscribeManagedProjects, getCached, getCached);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deduplicate bot-scoped project fetches across mounted composer hooks
  useEffect(() => {
    if (environmentId === null || botId === null || targetKey === null) {
      return;
    }
    const existing = managedProjectsCache.get(targetKey);
    if (existing && existing.version === version) {
      return;
    }
    const flightKey = `${targetKey}:${version}`;
    if (managedProjectsInFlight.has(flightKey)) {
      return;
    }
    const promise = botvisMobileApi
      .listBotProjects(environmentId, botId)
      .then((res) => res.projects.filter((proj) => !isInternalBotvisChatProject(proj)))
      .catch(() => null)
      .then((projects) => {
        managedProjectsCache.set(targetKey, { version, projects });
        notifyManagedProjectsListeners();
        return projects;
      })
      .finally(() => {
        managedProjectsInFlight.delete(flightKey);
      });
    managedProjectsInFlight.set(flightKey, promise);
  }, [botId, environmentId, targetKey, version]);

  const fallback = useMemo(() => {
    if (bot === null) {
      return [] as ProjectInstance[];
    }
    return fallbackProjects.filter((project) => matchesBotProjectScopeFallback(project, bot));
  }, [bot, fallbackProjects]);

  const isLoading = targetKey !== null && loadedState === null;
  const projects =
    targetKey !== null && loadedState !== null && loadedState.projects !== null
      ? loadedState.projects
      : fallback;

  return {
    projects,
    isLoading,
  };
}

export function useScheduleOccurrences(
  environmentId: EnvironmentId | null,
  scheduleId: string | null,
): {
  readonly occurrences: ScheduleOccurrence[];
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
} {
  const version = useBotvisRefreshVersion();
  const targetKey =
    environmentId !== null && scheduleId !== null ? `${environmentId}:${scheduleId}` : null;

  const versionRef = useRef(version);
  const requestSeqRef = useRef(0);
  const [state, setState] = useState<{
    readonly key: string | null;
    readonly version: number;
    readonly occurrences: ScheduleOccurrence[];
    readonly error: string | null;
  }>({ key: null, version: -1, occurrences: [], error: null });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep active refresh version available to stable refresh callback
  useEffect(() => {
    versionRef.current = version;
  }, [version]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load schedule execution history when selected schedule or refresh version changes
  useEffect(() => {
    if (environmentId === null || scheduleId === null || targetKey === null) {
      return;
    }
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    void botvisMobileApi
      .listScheduleOccurrences(environmentId, scheduleId, 50)
      .then((occurrences) => {
        if (cancelled || seq !== requestSeqRef.current) {
          return;
        }
        setState({ key: targetKey, version, occurrences, error: null });
      })
      .catch((err) => {
        if (cancelled || seq !== requestSeqRef.current) {
          return;
        }
        setState((prev) => ({
          key: targetKey,
          version,
          occurrences: prev.key === targetKey ? prev.occurrences : [],
          error: formatBotvisError(err),
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, scheduleId, targetKey, version]);

  const refresh = useCallback(async () => {
    if (environmentId === null || scheduleId === null || targetKey === null) {
      return;
    }
    const targetVersion = versionRef.current;
    const seq = ++requestSeqRef.current;
    const result = await fetchScheduleOccurrencesResult(environmentId, scheduleId);
    if (seq !== requestSeqRef.current) {
      return;
    }
    if (result.ok) {
      setState({
        key: targetKey,
        version: targetVersion,
        occurrences: [...result.occurrences],
        error: null,
      });
      return;
    }
    const errorMessage = result.error;
    setState((prev) => ({
      key: targetKey,
      version: targetVersion,
      occurrences: prev.key === targetKey ? prev.occurrences : [],
      error: errorMessage,
    }));
  }, [environmentId, scheduleId, targetKey]);

  const hasForKey = targetKey !== null && state.key === targetKey;
  const occurrences = hasForKey ? state.occurrences : [];
  const isLoading = targetKey !== null && !hasForKey;
  const error = hasForKey ? state.error : null;

  return {
    occurrences,
    isLoading,
    error,
    refresh,
  };
}

export interface OpenBotConversationOptions {
  readonly initialPrompt?: string | undefined;
}

export interface OpenBotConversationResult {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly conversation: Conversation;
}

export interface OpenExistingConversationResult {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface OpenBotConversationController {
  readonly openingBotId: string | null;
  readonly openLatestOrCreateBotConversation: (
    bot: BotRosterItem,
    opts?: OpenBotConversationOptions,
  ) => Promise<OpenBotConversationResult | null>;
  readonly startNewBotConversation: (
    bot: BotRosterItem,
    opts?: OpenBotConversationOptions,
  ) => Promise<OpenBotConversationResult | null>;
  readonly openExistingConversation: (
    conversation: Conversation,
  ) => Promise<OpenExistingConversationResult | null>;
}

async function fetchWorkspaceSnapshotResult(
  environmentId: EnvironmentId,
  candidateProjects: ReadonlyArray<WorkspaceProjectSyncCandidate>,
  attemptedSyncPaths: Map<string, Set<string>>,
): Promise<
  | {
      readonly ok: true;
      readonly bots: BotRosterItem[];
      readonly conversations: Conversation[];
      readonly projects: ProjectInstance[];
      readonly schedules: Schedule[];
      readonly sidebarPreferences: BotSidebarPreferences | null;
    }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const [bots, conversations, rawProjects, schedules, sidebarPreferences] = await Promise.all([
      botvisMobileApi.listBots(environmentId),
      botvisMobileApi.listConversations(environmentId),
      botvisMobileApi.listProjects(environmentId),
      botvisMobileApi.listSchedules(environmentId),
      botvisMobileApi.getBotSidebarPreferences(environmentId),
    ]);
    const syncedProjects = await syncMissingWorkspaceProjectsOnce(
      environmentId,
      rawProjects,
      candidateProjects,
      attemptedSyncPaths,
    );
    const nextProjects = (syncedProjects ?? rawProjects).filter(
      (proj) => !isInternalBotvisChatProject(proj),
    );
    return {
      ok: true,
      bots,
      conversations: sortConversationsNewestFirst(conversations),
      projects: nextProjects,
      schedules,
      sidebarPreferences,
    };
  } catch (err) {
    return { ok: false, error: formatBotvisError(err) };
  }
}

const decodeThreadId = Schema.decodeUnknownSync(ThreadId);

async function fetchScheduleOccurrencesResult(
  environmentId: EnvironmentId,
  scheduleId: string,
): Promise<
  | { readonly ok: true; readonly occurrences: ReadonlyArray<ScheduleOccurrence> }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const occurrences = await botvisMobileApi.listScheduleOccurrences(
      environmentId,
      scheduleId,
      50,
    );
    return { ok: true, occurrences };
  } catch (err) {
    return { ok: false, error: formatBotvisError(err) };
  }
}

async function performStartNewBotConversation(
  environmentId: EnvironmentId,
  bot: BotRosterItem,
  locale: BotvisMobileLocale,
  opts?: OpenBotConversationOptions,
): Promise<OpenBotConversationResult> {
  const conversation = await botvisMobileApi.createConversation(environmentId, {
    botId: bot.id,
    title: bot.name,
    scope: "bot",
  });
  const ensured = await botvisMobileApi.ensureConversationThread(environmentId, conversation.id);
  const threadId = decodeThreadId(ensured.threadId);
  seedInitialDraftPrompt(environmentId, threadId, opts?.initialPrompt);
  startOpeningEnvironmentThread(environmentId, threadId);
  const readAt = markBotvisMobileBotReadOptimistic(environmentId, bot.id, bot.lastCompletedAt);
  void botvisMobileApi.markBotRead(environmentId, bot.id, { readAt }).catch(() => undefined);
  if (!bot.chatIntro) {
    void botvisMobileApi
      .ensureBotChatProfile(environmentId, bot.id, { locale })
      .then(() => bumpBotvisMobileRefresh())
      .catch(() => undefined);
  }
  bumpBotvisMobileRefresh();
  return { environmentId, threadId, conversation };
}

async function performOpenLatestOrCreateBotConversation(
  environmentId: EnvironmentId,
  bot: BotRosterItem,
  locale: BotvisMobileLocale,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  opts?: OpenBotConversationOptions,
): Promise<OpenBotConversationResult> {
  const cachedSnapshot = snapshotCacheByEnv.get(environmentId);
  const cachedBotConversations = cachedSnapshot
    ? cachedSnapshot.conversations.filter((conv) => conv.botId === bot.id)
    : [];
  const cachedSelection = selectPreferredBotConversation({
    environmentId,
    conversations: cachedBotConversations,
    threads,
  });

  let conversation: Conversation;
  let threadId: ThreadId;
  let createdNewConversation = false;

  if (cachedSelection && cachedSelection.cachedThread !== null) {
    conversation = cachedSelection.conversation;
    threadId = cachedSelection.cachedThread.id;
  } else {
    const existing = sortConversationsNewestFirst(
      await botvisMobileApi.listConversations(environmentId, { botId: bot.id, limit: 20 }),
    );
    const preferred = selectPreferredBotConversation({
      environmentId,
      conversations: existing,
      threads,
    });
    if (preferred) {
      conversation = preferred.conversation;
      if (preferred.cachedThread !== null) {
        threadId = preferred.cachedThread.id;
      } else {
        const ensured = await botvisMobileApi.ensureConversationThread(
          environmentId,
          conversation.id,
        );
        threadId = decodeThreadId(ensured.threadId);
      }
    } else {
      conversation = await botvisMobileApi.createConversation(environmentId, {
        botId: bot.id,
        title: bot.name,
        scope: "bot",
      });
      createdNewConversation = true;
      const ensured = await botvisMobileApi.ensureConversationThread(
        environmentId,
        conversation.id,
      );
      threadId = decodeThreadId(ensured.threadId);
    }
  }

  seedInitialDraftPrompt(environmentId, threadId, opts?.initialPrompt);
  startOpeningEnvironmentThread(environmentId, threadId);
  const readAt = markBotvisMobileBotReadOptimistic(environmentId, bot.id, bot.lastCompletedAt);
  void botvisMobileApi.markBotRead(environmentId, bot.id, { readAt }).catch(() => undefined);
  if (!bot.chatIntro) {
    void botvisMobileApi
      .ensureBotChatProfile(environmentId, bot.id, { locale })
      .then(() => bumpBotvisMobileRefresh())
      .catch(() => undefined);
  }
  if (createdNewConversation) {
    bumpBotvisMobileRefresh();
  }
  return { environmentId, threadId, conversation };
}

async function performOpenExistingConversation(
  environmentId: EnvironmentId,
  conversation: Conversation,
  threads: ReadonlyArray<EnvironmentThreadShell>,
): Promise<OpenExistingConversationResult> {
  const cachedThread = findCachedHostThreadForConversation({
    environmentId,
    conversationId: conversation.id,
    threads,
  });
  const threadId =
    cachedThread !== null
      ? cachedThread.id
      : decodeThreadId(
          (await botvisMobileApi.ensureConversationThread(environmentId, conversation.id)).threadId,
        );
  startOpeningEnvironmentThread(environmentId, threadId);
  if (conversation.botId) {
    const readAt = markBotvisMobileBotReadOptimistic(environmentId, conversation.botId);
    void botvisMobileApi
      .markBotRead(environmentId, conversation.botId, { readAt })
      .catch(() => undefined);
  }
  return { environmentId, threadId };
}

function seedInitialDraftPrompt(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  initialPrompt: string | undefined,
): void {
  if (typeof initialPrompt !== "string" || initialPrompt.trim().length === 0) {
    return;
  }
  setComposerDraftText(scopedThreadKey(environmentId, threadId), initialPrompt);
}

export function useOpenBotConversation(): OpenBotConversationController {
  const { environmentId } = usePrimaryBotvisEnvironment();
  const locale = useBotvisMobileLocale();
  const threadShells = useThreadShells();
  const localeRef = useRef<BotvisMobileLocale>("en");
  const threadShellsRef = useRef<ReadonlyArray<EnvironmentThreadShell>>(threadShells);
  const [openingBotId, setOpeningBotId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep active locale available inside async navigation callbacks
  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest thread shells available for fast-path cached conversation opening
  useEffect(() => {
    threadShellsRef.current = threadShells;
  }, [threadShells]);

  const startNewBotConversation = useCallback(
    async (
      bot: BotRosterItem,
      opts?: OpenBotConversationOptions,
    ): Promise<OpenBotConversationResult | null> => {
      if (environmentId === null) {
        return null;
      }
      setOpeningBotId(bot.id);
      return performStartNewBotConversation(environmentId, bot, localeRef.current, opts).finally(
        () => {
          setOpeningBotId((current) => (current === bot.id ? null : current));
        },
      );
    },
    [environmentId],
  );

  const openLatestOrCreateBotConversation = useCallback(
    async (
      bot: BotRosterItem,
      opts?: OpenBotConversationOptions,
    ): Promise<OpenBotConversationResult | null> => {
      if (environmentId === null) {
        return null;
      }
      setOpeningBotId(bot.id);
      return performOpenLatestOrCreateBotConversation(
        environmentId,
        bot,
        localeRef.current,
        threadShellsRef.current,
        opts,
      ).finally(() => {
        setOpeningBotId((current) => (current === bot.id ? null : current));
      });
    },
    [environmentId],
  );

  const openExistingConversation = useCallback(
    async (conversation: Conversation): Promise<OpenExistingConversationResult | null> => {
      if (environmentId === null) {
        return null;
      }
      const busyKey = conversation.botId ?? conversation.id;
      setOpeningBotId(busyKey);
      return performOpenExistingConversation(
        environmentId,
        conversation,
        threadShellsRef.current,
      ).finally(() => {
        setOpeningBotId((current) => (current === busyKey ? null : current));
      });
    },
    [environmentId],
  );

  return {
    openingBotId,
    openLatestOrCreateBotConversation,
    startNewBotConversation,
    openExistingConversation,
  };
}
