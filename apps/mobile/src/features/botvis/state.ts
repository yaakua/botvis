import { resolveBotEmptyWelcomeState } from "@t3tools/client-runtime/bot-welcome";
import {
  startConfigurationRepair,
  type ConfigurationRepair,
} from "@t3tools/client-runtime/configuration-repair";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  countTaskRunBadgeCounts,
  getTaskRunActivityAt,
  getTaskRunRetentionCutoffMs,
  type TaskRunLocalReadOverride,
} from "@t3tools/client-runtime/state/task-run-badges";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import {
  environmentThreadShells,
  startOpeningEnvironmentThread,
  steadyNavigationThreadShellsAtom,
} from "../../state/threads";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { useWorkspaceConnectionState, useWorkspaceEnvironments } from "../../state/workspace";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { botvisMobileApi } from "./api";
import { mergeBotvisConversations } from "./botConversations.logic";
import {
  DEMO_BOTVIS_ENVIRONMENT_ID,
  DEMO_BOTVIS_ENVIRONMENT_LABEL,
  isBotvisDemoEnvironmentId,
  useBotvisDemoMode,
} from "./demoWorkspace";
import {
  type BotLocalReadOverride,
  DEFAULT_BOT_SIDEBAR_PREFERENCES,
  collectSilentScheduleConversationIds,
  findCachedHostThreadForConversation,
  isThreadStatusRunning,
  normalizeBotSidebarPreferences,
  resolveMarkReadTimestamp,
  selectPreferredBotConversation,
} from "./botsList.logic";
import { useBotvisMobileLocale, type BotvisMobileLocale } from "./i18n";
import {
  isBotConversationThread,
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
} from "./projectIdentity";
import {
  collectMobileScheduleRuns,
  getLocalDayKey,
  getLocalDayStartIso,
  getLocalDayStartMs,
  hasSettledOccurrencesBefore,
  mergeScheduleOccurrences,
  toUnifiedProjectScheduleItem,
  type MobileScheduleRunItem,
} from "./schedules.logic";
import { resolveThreadBotBadge, type ThreadBotBadgeInfo } from "./projectSessions.logic";
import {
  buildBotConversationSessionSyncMaps,
  computeBotsTabStatusCounts,
  computeUnifiedSessionsTabStatusCounts,
  resolveWorkspaceTabStatusBadge,
  type WorkspaceTabStatusBadge,
} from "./tabStatus.logic";
import { useSessionsTimeRange } from "./use-sessions-time-range";
import {
  DEFAULT_BOT_SIDEBAR_APPEARANCE,
  mergeBotSidebarAppearancePatch,
  normalizeBotSidebarAppearance,
} from "./sidebarAppearance.logic";
import type {
  BotRosterItem,
  BotSidebarAppearancePatch,
  BotSidebarAppearancePreferences,
  BotSidebarLayout,
  BotSidebarPreferences,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";
import {
  loadPersistedBotManagedProjects,
  loadPersistedBotvisProjects,
  loadPersistedBotvisWorkspaceCore,
  registerBotvisWorkspaceCacheClearListener,
  savePersistedBotManagedProjects,
  savePersistedBotvisProjects,
  savePersistedBotvisWorkspaceCore,
} from "./workspaceDatabaseCache";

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
const runReadsByEnv = new Map<EnvironmentId, Readonly<Record<string, TaskRunLocalReadOverride>>>();
const emptyRunReads: Readonly<Record<string, TaskRunLocalReadOverride>> = {};
const threadVisitsByEnv = new Map<EnvironmentId, Readonly<Record<string, string>>>();
const emptyThreadVisits: Readonly<Record<string, string>> = {};
let allThreadVisitsSnapshot: Readonly<Record<string, string>> = emptyThreadVisits;
const localReadListeners = new Set<() => void>();

function rebuildAllThreadVisitsSnapshot(): void {
  const merged: Record<string, string> = {};
  for (const map of threadVisitsByEnv.values()) {
    Object.assign(merged, map);
  }
  allThreadVisitsSnapshot = merged;
}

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

const MAX_STORED_MOBILE_RUN_READS = 1000;
const MAX_STORED_MOBILE_THREAD_VISITS = 1000;

function trimMobileThreadVisits(state: Record<string, string>): Readonly<Record<string, string>> {
  const entries = Object.entries(state);
  if (entries.length <= MAX_STORED_MOBILE_THREAD_VISITS) {
    return state;
  }
  return Object.fromEntries(entries.slice(-MAX_STORED_MOBILE_THREAD_VISITS));
}

export function getMobileThreadLastVisitedAtById(
  environmentId: EnvironmentId | null,
): Readonly<Record<string, string>> {
  return environmentId
    ? (threadVisitsByEnv.get(environmentId) ?? emptyThreadVisits)
    : emptyThreadVisits;
}

export function useMobileThreadLastVisitedAtById(
  environmentId: EnvironmentId | null,
): Readonly<Record<string, string>> {
  const getSnapshot = useCallback(
    () => getMobileThreadLastVisitedAtById(environmentId),
    [environmentId],
  );
  return useSyncExternalStore(subscribeLocalReadState, getSnapshot, getSnapshot);
}

export function getAllMobileThreadLastVisitedAt(): Readonly<Record<string, string>> {
  return allThreadVisitsSnapshot;
}

export function useAllMobileThreadLastVisitedAt(): Readonly<Record<string, string>> {
  return useSyncExternalStore(
    subscribeLocalReadState,
    getAllMobileThreadLastVisitedAt,
    getAllMobileThreadLastVisitedAt,
  );
}

export function markMobileThreadVisited(
  environmentId: EnvironmentId,
  threadId: string,
  visitedAt?: string | null,
): string {
  const effectiveVisitedAt = resolveMarkReadTimestamp(visitedAt);
  const visitedMs = Date.parse(effectiveVisitedAt);
  const key = `${environmentId}:${threadId}`;
  const current = threadVisitsByEnv.get(environmentId) ?? emptyThreadVisits;
  const existing = current[key];
  const existingMs = existing ? Date.parse(existing) : Number.NaN;
  if (Number.isFinite(existingMs) && Number.isFinite(visitedMs) && existingMs >= visitedMs) {
    return existing!;
  }
  const next: Record<string, string> = { ...current };
  delete next[key];
  next[key] = effectiveVisitedAt;
  threadVisitsByEnv.set(environmentId, trimMobileThreadVisits(next));
  rebuildAllThreadVisitsSnapshot();
  notifyLocalReadListeners();
  return effectiveVisitedAt;
}

export function clearMobileThreadVisited(environmentId: EnvironmentId, threadId: string): void {
  const key = `${environmentId}:${threadId}`;
  const current = threadVisitsByEnv.get(environmentId);
  if (!current || !(key in current)) return;
  const next = { ...current };
  delete next[key];
  threadVisitsByEnv.set(environmentId, next);
  rebuildAllThreadVisitsSnapshot();
  notifyLocalReadListeners();
}

function trimMobileRunReads(
  state: Record<string, TaskRunLocalReadOverride>,
): Readonly<Record<string, TaskRunLocalReadOverride>> {
  const entries = Object.entries(state);
  if (entries.length <= MAX_STORED_MOBILE_RUN_READS) {
    return state;
  }
  return Object.fromEntries(entries.slice(-MAX_STORED_MOBILE_RUN_READS));
}

export function getMobileScheduleRunReadState(
  environmentId: EnvironmentId | null,
): Readonly<Record<string, TaskRunLocalReadOverride>> {
  return environmentId ? (runReadsByEnv.get(environmentId) ?? emptyRunReads) : emptyRunReads;
}

export function useMobileScheduleRunReadState(
  environmentId: EnvironmentId | null,
): Readonly<Record<string, TaskRunLocalReadOverride>> {
  const getSnapshot = useCallback(
    () => getMobileScheduleRunReadState(environmentId),
    [environmentId],
  );
  return useSyncExternalStore(subscribeLocalReadState, getSnapshot, getSnapshot);
}

export function markMobileScheduleRunRead(
  run: Pick<
    MobileScheduleRunItem,
    "environmentId" | "key" | "completedAt" | "startedAt" | "scheduledAt"
  >,
): string {
  const reads = runReadsByEnv.get(run.environmentId) ?? emptyRunReads;
  const readAt = resolveMarkReadTimestamp(getTaskRunActivityAt(run));
  const next: Record<string, TaskRunLocalReadOverride> = { ...reads };
  delete next[run.key];
  next[run.key] = {
    mode: "read",
    readAt,
  };
  runReadsByEnv.set(run.environmentId, trimMobileRunReads(next));
  notifyLocalReadListeners();
  return readAt;
}

export function setMobileScheduleRunReadOverrides(
  environmentId: EnvironmentId,
  updates: Readonly<Record<string, TaskRunLocalReadOverride>>,
): void {
  const entries = Object.entries(updates);
  if (entries.length === 0) return;
  const reads = runReadsByEnv.get(environmentId) ?? emptyRunReads;
  const next: Record<string, TaskRunLocalReadOverride> = { ...reads };
  for (const [key] of entries) {
    delete next[key];
  }
  for (const [key, value] of entries) {
    next[key] = value;
  }
  runReadsByEnv.set(environmentId, trimMobileRunReads(next));
  notifyLocalReadListeners();
}

export function restoreMobileScheduleRunReadOverrides(
  environmentId: EnvironmentId,
  previous: Readonly<Record<string, TaskRunLocalReadOverride | undefined>>,
): void {
  const entries = Object.entries(previous);
  if (entries.length === 0) return;
  const reads = runReadsByEnv.get(environmentId) ?? emptyRunReads;
  const next: Record<string, TaskRunLocalReadOverride> = { ...reads };
  let changed = false;
  for (const [key, value] of entries) {
    if (value === undefined) {
      if (key in next) {
        delete next[key];
        changed = true;
      }
    } else {
      delete next[key];
      next[key] = value;
      changed = true;
    }
  }
  if (!changed) return;
  runReadsByEnv.set(environmentId, trimMobileRunReads(next));
  notifyLocalReadListeners();
}

export function markBotvisMobileBotReadOptimistic(
  environmentId: EnvironmentId,
  botId: string,
  lastCompletedAt?: string | null,
): string {
  const readAt = resolveMarkReadTimestamp(lastCompletedAt);
  const current = localReadStateByEnv.get(environmentId) ?? EMPTY_LOCAL_READ_STATE;
  const existing = current[botId];
  if (
    existing?.mode === "read" &&
    existing.readAt &&
    Date.parse(existing.readAt) >= Date.parse(readAt)
  ) {
    return existing.readAt;
  }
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
    JSON.stringify(existing.layout) === JSON.stringify(normalized.layout) &&
    JSON.stringify(existing.appearance ?? null) === JSON.stringify(normalized.appearance ?? null)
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
    readonly appearance?: BotSidebarAppearancePatch | undefined;
  },
): BotSidebarPreferences {
  const current = sidebarPreferencesByEnv.get(environmentId) ?? DEFAULT_BOT_SIDEBAR_PREFERENCES;
  const patch = updater(current);
  const nextAppearance =
    patch.appearance !== undefined
      ? mergeBotSidebarAppearancePatch(current.appearance, patch.appearance)
      : (current.appearance ?? null);
  const next = normalizeBotSidebarPreferences({
    pinnedBotIds: patch.pinnedBotIds ?? current.pinnedBotIds,
    layout: patch.layout ?? current.layout,
    appearance: nextAppearance,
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
      ...(patch.appearance !== undefined && next.appearance !== null
        ? { appearance: next.appearance }
        : {}),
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

export function useBotvisMobileAppearance(
  environmentId?: EnvironmentId | null,
): BotSidebarAppearancePreferences {
  const primaryEnv = usePrimaryBotvisEnvironment();
  const targetEnvId = environmentId === undefined ? primaryEnv.environmentId : environmentId;
  const prefs = useBotvisMobileSidebarPreferences(targetEnvId);
  return useMemo(
    () =>
      prefs.appearance
        ? normalizeBotSidebarAppearance(prefs.appearance)
        : DEFAULT_BOT_SIDEBAR_APPEARANCE,
    [prefs.appearance],
  );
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
  readonly silentConversationIds: readonly string[];
  readonly projects: ProjectInstance[];
  readonly schedules: Schedule[];
  readonly occurrences: readonly ScheduleOccurrence[];
  readonly hasLoadedEarlierOccurrences: boolean;
  readonly isLoadingEarlierOccurrences: boolean;
  readonly earlierOccurrencesError: string | null;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
  readonly silentRefresh: (options?: { readonly maxAgeMs?: number | undefined }) => Promise<void>;
  readonly loadEarlierOccurrences: () => Promise<void>;
}

interface WorkspaceProjectSyncCandidate {
  readonly name: string;
  readonly path: string;
}

interface WorkspaceSnapshotData {
  readonly environmentId: EnvironmentId | null;
  readonly bots: BotRosterItem[];
  readonly conversations: Conversation[];
  readonly silentConversationIds: readonly string[];
  readonly projects: ProjectInstance[];
  readonly schedules: Schedule[];
  readonly occurrences: readonly ScheduleOccurrence[];
}

const EMPTY_SNAPSHOT_DATA: WorkspaceSnapshotData = {
  environmentId: null,
  bots: [],
  conversations: [],
  silentConversationIds: [],
  projects: [],
  schedules: [],
  occurrences: [],
};

const MAX_KNOWN_CONVERSATIONS_PER_ENV = 120;
const snapshotCacheByEnv = new Map<EnvironmentId, WorkspaceSnapshotData>();
const knownConversationsByEnv = new Map<EnvironmentId, Map<string, Conversation>>();
const snapshotCacheListeners = new Set<() => void>();
let snapshotCacheVersion = 0;

function recordKnownConversations(
  environmentId: EnvironmentId,
  conversations: ReadonlyArray<Conversation>,
): void {
  if (conversations.length === 0) return;
  let known = knownConversationsByEnv.get(environmentId);
  if (!known) {
    known = new Map<string, Conversation>();
    knownConversationsByEnv.set(environmentId, known);
  }
  for (const conv of conversations) {
    known.delete(conv.id);
    known.set(conv.id, conv);
  }
  while (known.size > MAX_KNOWN_CONVERSATIONS_PER_ENV) {
    const oldestId = known.keys().next().value;
    if (oldestId === undefined) break;
    known.delete(oldestId);
  }
}

function getKnownConversationsForEnv(environmentId: EnvironmentId): Conversation[] {
  const known = knownConversationsByEnv.get(environmentId);
  return known ? [...known.values()] : [];
}

function refreshKnownConversationsFromSnapshot(
  environmentId: EnvironmentId,
  snapshotConversations: ReadonlyArray<Conversation>,
): void {
  const known = knownConversationsByEnv.get(environmentId);
  if (!known || known.size === 0) return;
  for (const conv of snapshotConversations) {
    if (known.has(conv.id)) {
      known.set(conv.id, conv);
    }
  }
}

function upsertBotvisMobileConversations(
  environmentId: EnvironmentId,
  conversations: ReadonlyArray<Conversation>,
): void {
  if (conversations.length === 0) return;
  recordKnownConversations(environmentId, conversations);
  const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
  const merged = mergeBotvisConversations(conversations, entry.data.conversations);
  const nextSnapshot: WorkspaceSnapshotData = {
    ...entry.data,
    environmentId,
    conversations: merged,
  };
  if (!isWorkspaceSnapshotDataEqual(entry.data, nextSnapshot)) {
    entry.data = nextSnapshot;
    publishWorkspaceSnapshotCache(nextSnapshot);
    commitSharedEnvSnapshotEntry(entry);
  }
}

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
  options?: { readonly deferInitialFetch?: boolean | undefined },
): ReadonlyMap<string, ThreadBotBadgeInfo> {
  const primaryEnv = usePrimaryBotvisEnvironment();
  // Keep a lightweight read-only view so thread streaming ticks never re-render callers via this hook.
  useBotvisWorkspaceSnapshotView(primaryEnv.environmentId, {
    deferInitialFetch: options?.deferInitialFetch,
  });
  const cacheVersion = useSyncExternalStore(
    subscribeWorkspaceSnapshotCache,
    getSnapshotCacheVersion,
    getSnapshotCacheVersion,
  );

  return useMemo(() => {
    const map = new Map<string, ThreadBotBadgeInfo>();
    if (threads.length === 0) return map;
    const fallbackBadge: ThreadBotBadgeInfo = { id: "bot", name: "Bot", avatar: null };
    const botBadgeCache = new Map<string, ThreadBotBadgeInfo>();
    const envIndexes = new Map<
      EnvironmentId,
      {
        readonly bots: ReadonlyArray<BotRosterItem>;
        readonly conversations: ReadonlyArray<Conversation>;
        readonly botById: ReadonlyMap<string, BotRosterItem>;
        readonly conversationById: ReadonlyMap<string, Conversation>;
      }
    >();

    const getEnvIndex = (envId: EnvironmentId) => {
      let existing = envIndexes.get(envId);
      if (existing) return existing;
      const snapshot = cacheVersion >= 0 ? snapshotCacheByEnv.get(envId) : undefined;
      const bots = snapshot?.bots ?? [];
      const conversations = snapshot?.conversations ?? [];
      const botById = new Map<string, BotRosterItem>();
      for (const bot of bots) botById.set(bot.id, bot);
      const conversationById = new Map<string, Conversation>();
      for (const conv of conversations) conversationById.set(conv.id, conv);
      existing = { bots, conversations, botById, conversationById };
      envIndexes.set(envId, existing);
      return existing;
    };

    for (const thread of threads) {
      const project =
        projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
      const index = getEnvIndex(thread.environmentId);
      const badge = resolveThreadBotBadge({
        thread,
        project,
        bots: index.bots,
        conversations: index.conversations,
        botById: index.botById,
        conversationById: index.conversationById,
      });
      if (!badge) continue;
      if (badge.id === "bot" && badge.name === "Bot" && !badge.avatar && !badge.conversationTitle) {
        map.set(scopedThreadKey(thread.environmentId, thread.id), fallbackBadge);
      } else {
        const cacheKey = `${thread.environmentId}:${badge.id}:${badge.conversationTitle ?? ""}`;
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

export interface BotvisUnifiedSessionsSyncState {
  readonly silentConversationIds: ReadonlySet<string>;
  readonly scheduledTaskThreadKeys: ReadonlySet<string>;
  readonly botReadAtByConversationId: ReadonlyMap<string, string>;
  readonly botUnreadByConversationId: ReadonlySet<string>;
  readonly disabledConversationIds: ReadonlySet<string>;
  readonly botIdByConversationId: ReadonlyMap<string, string>;
  readonly primaryEnvironmentId: EnvironmentId | null;
}

export function useBotvisUnifiedSessionsSyncState(): BotvisUnifiedSessionsSyncState {
  const { environmentId } = usePrimaryBotvisEnvironment();
  const {
    bots,
    conversations,
    silentConversationIds: rawSilentConversationIds,
    occurrences,
  } = useCachedBotvisWorkspaceSnapshot(environmentId);
  const localReadState = useBotvisMobileLocalReadState(environmentId);
  const hostTasks = useEnvironmentQuery(
    environmentId ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  ).data?.tasks;

  const silentConversationIds = useMemo(
    () =>
      collectSilentScheduleConversationIds({
        conversations,
        silentConversationIds: rawSilentConversationIds,
        occurrences,
      }),
    [conversations, occurrences, rawSilentConversationIds],
  );

  const scheduledTaskThreadKeys = useMemo(() => {
    const keys = new Set<string>();
    if (environmentId && hostTasks) {
      for (const task of hostTasks) {
        if (task.threadId) {
          keys.add(`${environmentId}:${task.threadId}`);
        }
      }
    }
    return keys;
  }, [environmentId, hostTasks]);

  const syncMaps = useMemo(
    () =>
      buildBotConversationSessionSyncMaps({
        bots,
        conversations,
        localReadState,
        silentConversationIds,
      }),
    [bots, conversations, localReadState, silentConversationIds],
  );

  return useMemo(
    () => ({
      silentConversationIds,
      scheduledTaskThreadKeys,
      botReadAtByConversationId: syncMaps.botReadAtByConversationId,
      botUnreadByConversationId: syncMaps.botUnreadByConversationId,
      disabledConversationIds: syncMaps.disabledConversationIds,
      botIdByConversationId: syncMaps.botIdByConversationId,
      primaryEnvironmentId: environmentId,
    }),
    [environmentId, scheduledTaskThreadKeys, silentConversationIds, syncMaps],
  );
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

const BOTVIS_SILENT_POLL_INTERVAL_MS = 60_000;
const BOTVIS_RUNNING_POLL_INTERVAL_MS = 15_000;
const BOTVIS_SHELL_SYNC_THROTTLE_MS = 2_000;
const BOTVIS_SCHEDULES_REFRESH_MS = 120_000;
const BOTVIS_OCCURRENCES_IDLE_FALLBACK_MS = 5 * 60_000;
const BOTVIS_SIDEBAR_PREFS_REFRESH_MS = 300_000;
const BOTVIS_FOREGROUND_RESUME_MIN_AGE_MS = 15_000;
export const BOTVIS_PROJECTS_CACHE_TTL_MS = 5 * 60_000;

interface SharedEnvSnapshotEntry {
  data: WorkspaceSnapshotData;
  todayOccurrences: readonly ScheduleOccurrence[];
  earlierOccurrences: readonly ScheduleOccurrence[];
  todayDayKey: string | null;
  earlierLoadedDayKey: string | null;
  isLoadingEarlierOccurrences: boolean;
  earlierOccurrencesError: string | null;
  earlierInFlight: Promise<void> | null;
  settledVersion: number;
  hydratedFromDisk: boolean;
  diskHydrationStarted: boolean;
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
  unsubscribeThreadShells: (() => void) | null;
  unsubscribeProjects: (() => void) | null;
  shellSyncTimer: ReturnType<typeof setTimeout> | null;
  lastShellSignature: string | null;
  lastSuccessFetchAt: number;
  lastSchedulesFetchAt: number;
  lastSidebarPrefsFetchAt: number;
  lastOccurrencesFetchAt: number;
  projectsLoaded: boolean;
  isLoadingProjects: boolean;
  projectsInFlight: Promise<void> | null;
  lastProjectsFetchAt: number;
  snapshotObj: {
    readonly data: WorkspaceSnapshotData;
    readonly settledVersion: number;
    readonly hydratedFromDisk: boolean;
    readonly error: string | null;
    readonly isManualRefreshing: boolean;
    readonly earlierLoadedDayKey: string | null;
    readonly isLoadingEarlierOccurrences: boolean;
    readonly earlierOccurrencesError: string | null;
    readonly projectsLoaded: boolean;
    readonly isLoadingProjects: boolean;
  };
}

const EMPTY_SHARED_ENV_SNAPSHOT_VIEW = {
  data: EMPTY_SNAPSHOT_DATA,
  settledVersion: -1,
  hydratedFromDisk: false,
  error: null as string | null,
  isManualRefreshing: false,
  earlierLoadedDayKey: null as string | null,
  isLoadingEarlierOccurrences: false,
  earlierOccurrencesError: null as string | null,
  projectsLoaded: false,
  isLoadingProjects: false,
};

const sharedEnvSnapshots = new Map<EnvironmentId, SharedEnvSnapshotEntry>();
const sharedEnvSnapshotListeners = new Set<() => void>();

registerBotvisWorkspaceCacheClearListener((environmentId) => {
  if (environmentId === undefined) {
    for (const entry of sharedEnvSnapshots.values()) {
      entry.data = EMPTY_SNAPSHOT_DATA;
      entry.todayOccurrences = [];
      entry.earlierOccurrences = [];
      entry.settledVersion = -1;
      entry.hydratedFromDisk = false;
      entry.lastSuccessFetchAt = 0;
      entry.lastSchedulesFetchAt = 0;
      entry.lastSidebarPrefsFetchAt = 0;
      entry.lastOccurrencesFetchAt = 0;
      entry.projectsLoaded = false;
      entry.lastProjectsFetchAt = 0;
      commitSharedEnvSnapshotEntry(entry);
    }
    snapshotCacheByEnv.clear();
    knownConversationsByEnv.clear();
    managedProjectsCache.clear();
    sidebarPreferencesByEnv.clear();
    notifyManagedProjectsListeners();
    notifySidebarPreferencesListeners();
    return;
  }
  const entry = sharedEnvSnapshots.get(environmentId);
  if (entry) {
    entry.data = EMPTY_SNAPSHOT_DATA;
    entry.todayOccurrences = [];
    entry.earlierOccurrences = [];
    entry.settledVersion = -1;
    entry.hydratedFromDisk = false;
    entry.lastSuccessFetchAt = 0;
    entry.lastSchedulesFetchAt = 0;
    entry.lastSidebarPrefsFetchAt = 0;
    entry.lastOccurrencesFetchAt = 0;
    entry.projectsLoaded = false;
    entry.lastProjectsFetchAt = 0;
    commitSharedEnvSnapshotEntry(entry);
  }
  snapshotCacheByEnv.delete(environmentId);
  knownConversationsByEnv.delete(environmentId);
  const envPrefix = `${environmentId}:`;
  for (const key of managedProjectsCache.keys()) {
    if (key.startsWith(envPrefix)) {
      managedProjectsCache.delete(key);
    }
  }
  sidebarPreferencesByEnv.delete(environmentId);
  notifyManagedProjectsListeners();
  notifySidebarPreferencesListeners();
});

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

function hydrateSharedEnvSnapshotFromDisk(
  environmentId: EnvironmentId,
  entry: SharedEnvSnapshotEntry,
): void {
  if (entry.diskHydrationStarted || isBotvisDemoEnvironmentId(environmentId)) {
    return;
  }
  entry.diskHydrationStarted = true;
  void Promise.all([
    loadPersistedBotvisWorkspaceCore(environmentId),
    loadPersistedBotvisProjects(environmentId),
  ]).then(([core, persistedProjects]) => {
    let changed = false;
    if (core && entry.lastSuccessFetchAt === 0) {
      if (core.sidebarPreferences && !sidebarPreferencesByEnv.has(environmentId)) {
        applyServerSidebarPreferences(
          environmentId,
          core.sidebarPreferences,
          sidebarPreferencesRevByEnv.get(environmentId) ?? 0,
        );
      }
      entry.data = {
        environmentId,
        bots: [...core.bots],
        conversations: [...core.conversations],
        silentConversationIds: core.silentConversationIds ? [...core.silentConversationIds] : [],
        projects:
          entry.data.projects.length > 0
            ? entry.data.projects
            : persistedProjects
              ? [...persistedProjects.projects]
              : [],
        schedules: [...core.schedules],
        occurrences: [...core.occurrences],
      };
      entry.todayOccurrences = entry.data.occurrences;
      entry.hydratedFromDisk = true;
      publishWorkspaceSnapshotCache(entry.data);
      changed = true;
    }
    if (persistedProjects && !entry.projectsLoaded) {
      entry.projectsLoaded = true;
      entry.lastProjectsFetchAt = persistedProjects.savedAt;
      if (entry.data.projects.length === 0) {
        entry.data = {
          ...entry.data,
          environmentId,
          projects: [...persistedProjects.projects],
        };
        publishWorkspaceSnapshotCache(entry.data);
        changed = true;
      } else {
        changed = true;
      }
    }
    if (changed) {
      commitSharedEnvSnapshotEntry(entry);
    }
  });
}

function getOrCreateSharedEnvSnapshotEntry(environmentId: EnvironmentId): SharedEnvSnapshotEntry {
  let entry = sharedEnvSnapshots.get(environmentId);
  if (!entry) {
    const cached = snapshotCacheByEnv.get(environmentId) ?? EMPTY_SNAPSHOT_DATA;
    entry = {
      data: cached,
      todayOccurrences: cached.occurrences,
      earlierOccurrences: [],
      todayDayKey: null,
      earlierLoadedDayKey: null,
      isLoadingEarlierOccurrences: false,
      earlierOccurrencesError: null,
      earlierInFlight: null,
      settledVersion: cached.environmentId === environmentId ? refreshVersion : -1,
      hydratedFromDisk: false,
      diskHydrationStarted: false,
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
      unsubscribeThreadShells: null,
      unsubscribeProjects: null,
      shellSyncTimer: null,
      lastShellSignature: null,
      lastSuccessFetchAt: 0,
      lastSchedulesFetchAt: 0,
      lastSidebarPrefsFetchAt: 0,
      lastOccurrencesFetchAt: 0,
      projectsLoaded: cached.environmentId === environmentId && cached.projects.length > 0,
      isLoadingProjects: false,
      projectsInFlight: null,
      lastProjectsFetchAt: 0,
      snapshotObj: {
        data: cached,
        settledVersion: cached.environmentId === environmentId ? refreshVersion : -1,
        hydratedFromDisk: false,
        error: null,
        isManualRefreshing: false,
        earlierLoadedDayKey: null,
        isLoadingEarlierOccurrences: false,
        earlierOccurrencesError: null,
        projectsLoaded: cached.environmentId === environmentId && cached.projects.length > 0,
        isLoadingProjects: false,
      },
    };
    sharedEnvSnapshots.set(environmentId, entry);
    hydrateSharedEnvSnapshotFromDisk(environmentId, entry);
  }
  return entry;
}

function commitSharedEnvSnapshotEntry(entry: SharedEnvSnapshotEntry): void {
  entry.snapshotObj = {
    data: entry.data,
    settledVersion: entry.settledVersion,
    hydratedFromDisk: entry.hydratedFromDisk,
    error: entry.error,
    isManualRefreshing: entry.isManualRefreshing,
    earlierLoadedDayKey: entry.earlierLoadedDayKey,
    isLoadingEarlierOccurrences: entry.isLoadingEarlierOccurrences,
    earlierOccurrencesError: entry.earlierOccurrencesError,
    projectsLoaded: entry.projectsLoaded,
    isLoadingProjects: entry.isLoadingProjects,
  };
  notifySharedEnvSnapshotListeners();
}

function isWorkspaceSnapshotDataEqual(
  left: WorkspaceSnapshotData,
  right: WorkspaceSnapshotData,
): boolean {
  if (left === right) return true;
  if (
    left.environmentId !== right.environmentId ||
    left.bots.length !== right.bots.length ||
    left.conversations.length !== right.conversations.length ||
    left.silentConversationIds.length !== right.silentConversationIds.length ||
    left.projects.length !== right.projects.length ||
    left.schedules.length !== right.schedules.length ||
    left.occurrences.length !== right.occurrences.length
  ) {
    return false;
  }
  return (
    JSON.stringify(left.bots) === JSON.stringify(right.bots) &&
    JSON.stringify(left.conversations) === JSON.stringify(right.conversations) &&
    JSON.stringify(left.silentConversationIds) === JSON.stringify(right.silentConversationIds) &&
    JSON.stringify(left.projects) === JSON.stringify(right.projects) &&
    JSON.stringify(left.schedules) === JSON.stringify(right.schedules) &&
    JSON.stringify(left.occurrences) === JSON.stringify(right.occurrences)
  );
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
        const nowMs = Date.now();
        const isFreshVersion = entry.settledVersion !== targetVersion;
        const includeSchedules =
          manual ||
          isFreshVersion ||
          entry.lastSchedulesFetchAt === 0 ||
          nowMs - entry.lastSchedulesFetchAt >= BOTVIS_SCHEDULES_REFRESH_MS;
        const includeSidebarPreferences =
          manual ||
          isFreshVersion ||
          entry.lastSidebarPrefsFetchAt === 0 ||
          nowMs - entry.lastSidebarPrefsFetchAt >= BOTVIS_SIDEBAR_PREFS_REFRESH_MS;
        const result = await fetchWorkspaceSnapshotResult(environmentId, {
          includeSchedules,
          includeSidebarPreferences,
          conversationLimit: manual || isFreshVersion ? 100 : 80,
        });
        if (seq === entry.requestSeq) {
          if (result.ok) {
            const fetchedAt = Date.now();
            entry.lastSuccessFetchAt = fetchedAt;
            if (result.schedules !== null) {
              entry.lastSchedulesFetchAt = fetchedAt;
            }
            if (result.sidebarPreferences !== undefined) {
              entry.lastSidebarPrefsFetchAt = fetchedAt;
              applyServerSidebarPreferences(environmentId, result.sidebarPreferences, prefRev);
            }
            const nextSchedules = result.schedules ?? entry.data.schedules;
            const currentTodayKey = getLocalDayKey();
            const schedulesChanged =
              nextSchedules.length !== entry.data.schedules.length ||
              nextSchedules.some((schedule, index) => {
                const previous = entry.data.schedules[index];
                return (
                  schedule.id !== previous?.id ||
                  schedule.lastRunAt !== previous.lastRunAt ||
                  schedule.updatedAt !== previous.updatedAt
                );
              });
            const hasActiveOccurrence = entry.data.occurrences.some(
              (run) => run.status === "running" || run.status === "pending",
            );
            const refreshOccurrences =
              manual ||
              isFreshVersion ||
              entry.lastOccurrencesFetchAt === 0 ||
              entry.todayDayKey !== currentTodayKey ||
              schedulesChanged ||
              (hasActiveOccurrence &&
                fetchedAt - entry.lastOccurrencesFetchAt >= BOTVIS_RUNNING_POLL_INTERVAL_MS) ||
              fetchedAt - entry.lastOccurrencesFetchAt >= BOTVIS_OCCURRENCES_IDLE_FALLBACK_MS;
            const nextSilentConversationIds =
              result.silentConversationIds.length > 0 || result.excludedSilent
                ? result.silentConversationIds
                : entry.data.silentConversationIds;
            refreshKnownConversationsFromSnapshot(environmentId, result.conversations);
            const mergedConversations = mergeBotvisConversations(
              result.conversations,
              getKnownConversationsForEnv(environmentId),
            );
            const nextSnapshot: WorkspaceSnapshotData = {
              environmentId,
              bots: result.bots,
              conversations: mergedConversations,
              silentConversationIds: nextSilentConversationIds,
              projects: entry.data.projects,
              schedules: nextSchedules,
              occurrences: entry.data.occurrences,
            };
            const snapshotChanged = !isWorkspaceSnapshotDataEqual(entry.data, nextSnapshot);
            const metaChanged = entry.settledVersion !== targetVersion || entry.error !== null;
            if (snapshotChanged) {
              entry.data = nextSnapshot;
              publishWorkspaceSnapshotCache(nextSnapshot);
              if (!isBotvisDemoEnvironmentId(environmentId)) {
                savePersistedBotvisWorkspaceCore(environmentId, {
                  bots: nextSnapshot.bots,
                  conversations: result.conversations,
                  silentConversationIds: nextSnapshot.silentConversationIds,
                  schedules: nextSnapshot.schedules,
                  occurrences: nextSnapshot.occurrences,
                  sidebarPreferences: sidebarPreferencesByEnv.get(environmentId) ?? null,
                });
              }
            }
            entry.settledVersion = targetVersion;
            entry.error = null;
            if (snapshotChanged || metaChanged) {
              commitSharedEnvSnapshotEntry(entry);
            }
            if (refreshOccurrences) {
              entry.lastOccurrencesFetchAt = Date.now();
              const nowDate = new Date();
              const todayKey = getLocalDayKey(nowDate);
              const todayStartMs = getLocalDayStartMs(nowDate);
              const todayStartIso = getLocalDayStartIso(nowDate);
              if (entry.todayDayKey !== null && entry.todayDayKey !== todayKey) {
                entry.earlierOccurrences = [];
                entry.earlierLoadedDayKey = null;
                entry.earlierOccurrencesError = null;
              }
              entry.todayDayKey = todayKey;

              const shouldAlsoRefreshEarlier = manual && entry.earlierLoadedDayKey === todayKey;
              const retentionStartIso = new Date(
                getTaskRunRetentionCutoffMs(nowDate),
              ).toISOString();
              const [todayFetched, earlierFetched] = await Promise.all([
                botvisMobileApi
                  .listAllScheduleOccurrences(environmentId, {
                    since: todayStartIso,
                    includeActive: true,
                    limit: manual ? 200 : 120,
                    fallbackSchedules: nextSchedules,
                  })
                  .catch(() => null),
                shouldAlsoRefreshEarlier
                  ? botvisMobileApi
                      .listAllScheduleOccurrences(environmentId, {
                        since: retentionStartIso,
                        until: todayStartIso,
                        limit: 400,
                        fallbackSchedules: nextSchedules,
                      })
                      .catch(() => null)
                  : Promise.resolve(null),
              ]);
              if (todayFetched && seq === entry.requestSeq) {
                entry.todayOccurrences = todayFetched;
                if (earlierFetched !== null) {
                  entry.earlierOccurrences = earlierFetched;
                } else if (
                  entry.earlierLoadedDayKey !== todayKey &&
                  hasSettledOccurrencesBefore(todayFetched, todayStartMs)
                ) {
                  // Legacy servers ignore `since` and return full history in one response.
                  entry.earlierLoadedDayKey = todayKey;
                }
                const mergedOccurrences = mergeScheduleOccurrences(
                  entry.todayOccurrences,
                  entry.earlierOccurrences,
                );
                const occurrencesChanged =
                  mergedOccurrences.length !== entry.data.occurrences.length ||
                  JSON.stringify(mergedOccurrences) !== JSON.stringify(entry.data.occurrences);
                if (
                  occurrencesChanged ||
                  entry.snapshotObj.earlierLoadedDayKey !== entry.earlierLoadedDayKey
                ) {
                  entry.data = { ...entry.data, occurrences: mergedOccurrences };
                  publishWorkspaceSnapshotCache(entry.data);
                  if (!isBotvisDemoEnvironmentId(environmentId)) {
                    savePersistedBotvisWorkspaceCore(environmentId, {
                      bots: entry.data.bots,
                      conversations: entry.data.conversations,
                      silentConversationIds: entry.data.silentConversationIds,
                      schedules: entry.data.schedules,
                      occurrences: entry.data.occurrences,
                      sidebarPreferences: sidebarPreferencesByEnv.get(environmentId) ?? null,
                    });
                  }
                  commitSharedEnvSnapshotEntry(entry);
                }
              }
            }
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

function loadSharedEnvEarlierOccurrences(environmentId: EnvironmentId): Promise<void> {
  const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
  const nowDate = new Date();
  const todayKey = getLocalDayKey(nowDate);
  if (entry.earlierLoadedDayKey === todayKey && entry.earlierOccurrencesError === null) {
    return Promise.resolve();
  }
  if (entry.earlierInFlight) {
    return entry.earlierInFlight;
  }

  entry.isLoadingEarlierOccurrences = true;
  entry.earlierOccurrencesError = null;
  commitSharedEnvSnapshotEntry(entry);

  const todayStartIso = getLocalDayStartIso(nowDate);
  const retentionStartIso = new Date(getTaskRunRetentionCutoffMs(nowDate)).toISOString();

  const promise = (async () => {
    try {
      const earlier = await botvisMobileApi.listAllScheduleOccurrences(environmentId, {
        since: retentionStartIso,
        until: todayStartIso,
        limit: 400,
        fallbackSchedules: entry.data.schedules,
      });
      entry.todayDayKey = todayKey;
      entry.earlierOccurrences = earlier;
      entry.earlierLoadedDayKey = todayKey;
      entry.earlierOccurrencesError = null;
      const mergedOccurrences = mergeScheduleOccurrences(
        entry.todayOccurrences,
        entry.earlierOccurrences,
      );
      entry.data = {
        ...entry.data,
        environmentId: entry.data.environmentId ?? environmentId,
        occurrences: mergedOccurrences,
      };
      publishWorkspaceSnapshotCache(entry.data);
    } catch (err) {
      entry.earlierOccurrencesError = formatBotvisError(err);
    } finally {
      entry.isLoadingEarlierOccurrences = false;
      entry.earlierInFlight = null;
      commitSharedEnvSnapshotEntry(entry);
    }
  })();

  entry.earlierInFlight = promise;
  return promise;
}

function readWorkspaceProjectSyncCandidates(
  environmentId: EnvironmentId,
): WorkspaceProjectSyncCandidate[] {
  const workspaceProjects = appAtomRegistry.get(environmentProjects.projectsAtom);
  const serverConfig = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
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
}

function evaluateBotThreadLifecycle(
  environmentId: EnvironmentId,
  entry: SharedEnvSnapshotEntry,
): { readonly signature: string; readonly hasRunningBot: boolean } {
  const liveThreadShells = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
  let hasRunningBot =
    entry.data.environmentId === environmentId && entry.data.bots.some((bot) => bot.running > 0);
  const parts: string[] = [];
  for (const thread of liveThreadShells) {
    if (thread.environmentId !== environmentId || !isBotConversationThread(thread)) {
      continue;
    }
    if (
      !hasRunningBot &&
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      isThreadStatusRunning(thread.runtime?.status)
    ) {
      hasRunningBot = true;
    }
    parts.push(
      `${thread.id}:${thread.runtime?.status ?? ""}:${thread.latestRun?.status ?? ""}:${thread.latestRun?.completedAt ?? ""}:${thread.hasPendingApprovals ? 1 : 0}:${thread.hasPendingUserInput ? 1 : 0}`,
    );
  }
  return { signature: `${environmentId}::${parts.join("|")}`, hasRunningBot };
}

function updateSharedEnvPollInterval(
  environmentId: EnvironmentId,
  entry: SharedEnvSnapshotEntry,
  hasRunningBot: boolean,
): void {
  const pollIntervalMs = hasRunningBot
    ? BOTVIS_RUNNING_POLL_INTERVAL_MS
    : BOTVIS_SILENT_POLL_INTERVAL_MS;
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
}

export function useBotvisWorkspaceSnapshot(
  environmentId: EnvironmentId | null,
): BotvisWorkspaceSnapshot {
  const version = useBotvisRefreshVersion();
  const environments = useWorkspaceEnvironments();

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

  const refresh = useCallback(async () => {
    if (environmentId === null) {
      return;
    }
    await runSharedEnvSnapshotFetch(environmentId, {
      manual: true,
      targetVersion: refreshVersion,
    });
  }, [environmentId]);

  const silentRefresh = useCallback(
    async (options?: { readonly maxAgeMs?: number | undefined }) => {
      if (environmentId === null || !isEnvConnected) {
        return;
      }
      if (options?.maxAgeMs !== undefined && options.maxAgeMs > 0) {
        const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
        if (
          entry.lastSuccessFetchAt > 0 &&
          Date.now() - entry.lastSuccessFetchAt < options.maxAgeMs
        ) {
          return;
        }
      }
      await runSharedEnvSnapshotFetch(environmentId, {
        manual: false,
        targetVersion: refreshVersion,
      });
    },
    [environmentId, isEnvConnected],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share a single foreground, periodic poll, and thread/project atom observer per environment without re-rendering React callers on streaming ticks
  useEffect(() => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    entry.subscriberCount += 1;

    const initialLifecycle = evaluateBotThreadLifecycle(environmentId, entry);
    if (entry.lastShellSignature === null) {
      entry.lastShellSignature = initialLifecycle.signature;
    }
    updateSharedEnvPollInterval(environmentId, entry, initialLifecycle.hasRunningBot);

    if (!entry.unsubscribeAppActive) {
      entry.unsubscribeAppActive = subscribeAppActive(() => {
        if (
          entry.lastSuccessFetchAt > 0 &&
          Date.now() - entry.lastSuccessFetchAt < BOTVIS_FOREGROUND_RESUME_MIN_AGE_MS
        ) {
          return;
        }
        void runSharedEnvSnapshotFetch(environmentId, {
          manual: false,
          targetVersion: refreshVersion,
        });
      });
    }

    if (!entry.unsubscribeThreadShells) {
      entry.unsubscribeThreadShells = appAtomRegistry.subscribe(
        environmentThreadShells.threadShellsAtom,
        () => {
          const next = evaluateBotThreadLifecycle(environmentId, entry);
          updateSharedEnvPollInterval(environmentId, entry, next.hasRunningBot);
          if (entry.lastShellSignature === null) {
            entry.lastShellSignature = next.signature;
            return;
          }
          if (entry.lastShellSignature === next.signature) {
            return;
          }
          entry.lastShellSignature = next.signature;
          if (entry.shellSyncTimer === null) {
            entry.shellSyncTimer = setTimeout(() => {
              entry.shellSyncTimer = null;
              void runSharedEnvSnapshotFetch(environmentId, {
                manual: false,
                targetVersion: refreshVersion,
              });
            }, BOTVIS_SHELL_SYNC_THROTTLE_MS);
          }
        },
      );
    }

    if (!entry.unsubscribeProjects) {
      const syncProjectsIfLoaded = () => {
        const candidates = readWorkspaceProjectSyncCandidates(environmentId);
        entry.candidates = candidates;
        if (
          !entry.projectsLoaded ||
          entry.data.environmentId !== environmentId ||
          candidates.length === 0
        ) {
          return;
        }
        const seq = entry.requestSeq;
        void syncMissingWorkspaceProjectsOnce(
          environmentId,
          entry.data.projects,
          candidates,
          entry.attemptedSyncPaths,
        ).then((synced) => {
          if (!synced || seq !== entry.requestSeq || entry.subscriberCount === 0) {
            return;
          }
          const nextProjects = synced.filter((proj) => !isInternalBotvisChatProject(proj));
          if (entry.data.environmentId === environmentId) {
            entry.data = { ...entry.data, projects: nextProjects };
            publishWorkspaceSnapshotCache(entry.data);
            commitSharedEnvSnapshotEntry(entry);
          }
        });
      };
      syncProjectsIfLoaded();
      entry.unsubscribeProjects = appAtomRegistry.subscribe(
        environmentProjects.projectsAtom,
        syncProjectsIfLoaded,
      );
    }

    return () => {
      entry.subscriberCount = Math.max(0, entry.subscriberCount - 1);
      if (entry.subscriberCount === 0) {
        if (entry.unsubscribeAppActive) {
          entry.unsubscribeAppActive();
          entry.unsubscribeAppActive = null;
        }
        if (entry.unsubscribeThreadShells) {
          entry.unsubscribeThreadShells();
          entry.unsubscribeThreadShells = null;
        }
        if (entry.unsubscribeProjects) {
          entry.unsubscribeProjects();
          entry.unsubscribeProjects = null;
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
  }, [environmentId, isEnvConnected]);

  const loadEarlierOccurrences = useCallback(async () => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    await loadSharedEnvEarlierOccurrences(environmentId);
  }, [environmentId, isEnvConnected]);

  const activeData =
    sharedView.data.environmentId === environmentId ? sharedView.data : EMPTY_SNAPSHOT_DATA;
  const hasSettledForEnv = environmentId !== null && sharedView.settledVersion >= 0;
  const hasWarmData =
    environmentId !== null &&
    (hasSettledForEnv || (sharedView.hydratedFromDisk && activeData.bots.length > 0));
  const isLoading = environmentId !== null && isEnvConnected && !hasWarmData;
  const isRefreshing =
    sharedView.isManualRefreshing ||
    (environmentId !== null &&
      isEnvConnected &&
      hasSettledForEnv &&
      sharedView.settledVersion !== version);
  const error = hasSettledForEnv ? sharedView.error : null;
  const currentTodayKey = getLocalDayKey();
  const hasLoadedEarlierOccurrences =
    environmentId !== null && sharedView.earlierLoadedDayKey === currentTodayKey;

  return {
    bots: activeData.bots,
    conversations: activeData.conversations,
    silentConversationIds: activeData.silentConversationIds,
    projects: activeData.projects,
    schedules: activeData.schedules,
    occurrences: activeData.occurrences,
    hasLoadedEarlierOccurrences,
    isLoadingEarlierOccurrences: environmentId !== null && sharedView.isLoadingEarlierOccurrences,
    earlierOccurrencesError: environmentId !== null ? sharedView.earlierOccurrencesError : null,
    isLoading,
    isRefreshing,
    error,
    refresh,
    silentRefresh,
    loadEarlierOccurrences,
  };
}

/**
 * Lightweight read-only view of the shared Botvis workspace snapshot for detail
 * screens. Avoids subscribing to high-frequency live thread-shell updates or
 * registering duplicate poll/sync effects when a workspace tab already owns them.
 */
export function useBotvisWorkspaceSnapshotView(
  environmentId: EnvironmentId | null,
  options?: { readonly deferInitialFetch?: boolean | undefined },
): BotvisWorkspaceSnapshot {
  const deferInitialFetch = options?.deferInitialFetch === true;
  const version = useBotvisRefreshVersion();
  const environments = useWorkspaceEnvironments();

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch workspace snapshot only if not yet populated (e.g. direct deep link to a detail route), deferring while a thread is still synchronizing
  useEffect(() => {
    if (environmentId === null || !isEnvConnected || deferInitialFetch) {
      return;
    }
    const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
    if (entry.settledVersion >= 0 && entry.data.environmentId === environmentId) {
      return;
    }
    void runSharedEnvSnapshotFetch(environmentId, { manual: false, targetVersion: version });
  }, [deferInitialFetch, environmentId, isEnvConnected, version]);

  const refresh = useCallback(async () => {
    if (environmentId === null) {
      return;
    }
    await runSharedEnvSnapshotFetch(environmentId, {
      manual: true,
      targetVersion: refreshVersion,
    });
  }, [environmentId]);

  const silentRefresh = useCallback(
    async (options?: { readonly maxAgeMs?: number | undefined }) => {
      if (environmentId === null || !isEnvConnected) {
        return;
      }
      if (options?.maxAgeMs !== undefined && options.maxAgeMs > 0) {
        const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
        if (
          entry.lastSuccessFetchAt > 0 &&
          Date.now() - entry.lastSuccessFetchAt < options.maxAgeMs
        ) {
          return;
        }
      }
      await runSharedEnvSnapshotFetch(environmentId, {
        manual: false,
        targetVersion: refreshVersion,
      });
    },
    [environmentId, isEnvConnected],
  );

  const loadEarlierOccurrences = useCallback(async () => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    await loadSharedEnvEarlierOccurrences(environmentId);
  }, [environmentId, isEnvConnected]);

  const activeData =
    sharedView.data.environmentId === environmentId ? sharedView.data : EMPTY_SNAPSHOT_DATA;
  const hasSettledForEnv = environmentId !== null && sharedView.settledVersion >= 0;
  const hasWarmData =
    environmentId !== null &&
    (hasSettledForEnv || (sharedView.hydratedFromDisk && activeData.bots.length > 0));
  const isLoading = environmentId !== null && isEnvConnected && !hasWarmData;
  const isRefreshing = sharedView.isManualRefreshing;
  const error = hasSettledForEnv ? sharedView.error : null;
  const currentTodayKey = getLocalDayKey();
  const hasLoadedEarlierOccurrences =
    environmentId !== null && sharedView.earlierLoadedDayKey === currentTodayKey;

  return {
    bots: activeData.bots,
    conversations: activeData.conversations,
    silentConversationIds: activeData.silentConversationIds,
    projects: activeData.projects,
    schedules: activeData.schedules,
    occurrences: activeData.occurrences,
    hasLoadedEarlierOccurrences,
    isLoadingEarlierOccurrences: environmentId !== null && sharedView.isLoadingEarlierOccurrences,
    earlierOccurrencesError: environmentId !== null ? sharedView.earlierOccurrencesError : null,
    isLoading,
    isRefreshing,
    error,
    refresh,
    silentRefresh,
    loadEarlierOccurrences,
  };
}

export interface WorkspaceTabStatusBadges {
  readonly bots: WorkspaceTabStatusBadge;
  readonly threads: WorkspaceTabStatusBadge;
  readonly schedules: WorkspaceTabStatusBadge;
}

const EMPTY_CATEGORY_BADGE_COUNTS = {
  pendingApproval: 0,
  running: 0,
  unread: 0,
} as const;

const EMPTY_TAB_BADGE = resolveWorkspaceTabStatusBadge(EMPTY_CATEGORY_BADGE_COUNTS);

const EMPTY_WORKSPACE_TAB_STATUS_BADGES: WorkspaceTabStatusBadges = {
  bots: EMPTY_TAB_BADGE,
  threads: EMPTY_TAB_BADGE,
  schedules: EMPTY_TAB_BADGE,
};

export function useWorkspaceTabStatusBadges(options?: {
  readonly enabled?: boolean | undefined;
}): WorkspaceTabStatusBadges {
  const enabled = options?.enabled !== false;
  const { environmentId } = usePrimaryBotvisEnvironment();
  const {
    bots,
    conversations,
    silentConversationIds: rawSilentConversationIds,
    occurrences,
  } = useCachedBotvisWorkspaceSnapshot(enabled ? environmentId : null);
  const localReadState = useBotvisMobileLocalReadState(enabled ? environmentId : null);
  const { timeRange } = useSessionsTimeRange();
  const projects = useProjects();
  const threadShells = useAtomValueWhileVisible(steadyNavigationThreadShellsAtom, enabled);
  const threads = useMemo(
    () =>
      enabled && environmentId !== null
        ? threadShells.filter((thread) => thread.environmentId === environmentId)
        : [],
    [enabled, threadShells, environmentId],
  );
  const now = useThreadListNow(threads);
  const getRunReads = () =>
    enabled && environmentId ? (runReadsByEnv.get(environmentId) ?? emptyRunReads) : emptyRunReads;
  const localRunReadState = useSyncExternalStore(subscribeLocalReadState, getRunReads, getRunReads);
  const threadLastVisitedAtById = useMobileThreadLastVisitedAtById(enabled ? environmentId : null);
  const hostTasks = useEnvironmentQuery(
    enabled && environmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  ).data?.tasks;

  const silentConversationIds = useMemo(
    () =>
      enabled
        ? collectSilentScheduleConversationIds({
            conversations,
            silentConversationIds: rawSilentConversationIds,
            occurrences,
          })
        : new Set<string>(),
    [enabled, conversations, occurrences, rawSilentConversationIds],
  );
  const botCounts = useMemo(
    () =>
      enabled
        ? computeBotsTabStatusCounts({
            bots,
            conversations,
            threads,
            localReadState,
            silentConversationIds,
          })
        : EMPTY_CATEGORY_BADGE_COUNTS,
    [enabled, bots, conversations, threads, localReadState, silentConversationIds],
  );
  const scheduledTaskThreadKeys = useMemo(() => {
    const keys = new Set<string>();
    if (enabled && environmentId && hostTasks) {
      for (const task of hostTasks) {
        if (task.threadId) {
          keys.add(`${environmentId}:${task.threadId}`);
        }
      }
    }
    return keys;
  }, [enabled, environmentId, hostTasks]);
  const unifiedSessionCounts = useMemo(
    () =>
      enabled
        ? computeUnifiedSessionsTabStatusCounts({
            environmentId,
            projects,
            threads,
            bots,
            conversations,
            localReadState,
            threadLastVisitedAtById,
            silentConversationIds,
            scheduledTaskThreadKeys,
            timeRange,
            nowMs: Date.parse(now),
          })
        : EMPTY_CATEGORY_BADGE_COUNTS,
    [
      enabled,
      environmentId,
      projects,
      threads,
      bots,
      conversations,
      localReadState,
      threadLastVisitedAtById,
      silentConversationIds,
      scheduledTaskThreadKeys,
      timeRange,
      now,
    ],
  );
  const runs = useMemo(
    () =>
      enabled && environmentId
        ? collectMobileScheduleRuns({
            environmentId,
            schedules: (hostTasks ?? []).map((task) =>
              toUnifiedProjectScheduleItem({
                environmentId,
                task,
                projectName: task.projectId,
                timezone: null,
              }),
            ),
            occurrences,
            conversationIds: new Set(conversations.map((conv) => conv.id)),
            threads,
            now: new Date(Date.parse(now)),
          })
        : [],
    [enabled, environmentId, hostTasks, occurrences, conversations, threads, now],
  );
  return useMemo(
    () =>
      enabled
        ? {
            bots: resolveWorkspaceTabStatusBadge(botCounts),
            threads: resolveWorkspaceTabStatusBadge(unifiedSessionCounts),
            schedules: resolveWorkspaceTabStatusBadge(
              countTaskRunBadgeCounts(runs, { localRunReadState, threadLastVisitedAtById }),
            ),
          }
        : EMPTY_WORKSPACE_TAB_STATUS_BADGES,
    [enabled, botCounts, unifiedSessionCounts, runs, localRunReadState, threadLastVisitedAtById],
  );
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

export function ensureBotvisProjectsLoaded(
  environmentId: EnvironmentId,
  options?: { readonly force?: boolean | undefined; readonly maxAgeMs?: number | undefined },
): Promise<void> {
  const entry = getOrCreateSharedEnvSnapshotEntry(environmentId);
  if (entry.projectsInFlight) {
    return entry.projectsInFlight;
  }
  const force = options?.force === true;
  if (!force && entry.projectsLoaded) {
    const maxAgeMs = options?.maxAgeMs;
    if (
      maxAgeMs === undefined ||
      maxAgeMs <= 0 ||
      Date.now() - entry.lastProjectsFetchAt < maxAgeMs
    ) {
      return Promise.resolve();
    }
  }

  entry.isLoadingProjects = true;
  commitSharedEnvSnapshotEntry(entry);

  const promise = (async () => {
    try {
      const rawProjects = await botvisMobileApi.listProjects(environmentId);
      const syncedProjects = await syncMissingWorkspaceProjectsOnce(
        environmentId,
        rawProjects,
        entry.candidates.length > 0
          ? entry.candidates
          : readWorkspaceProjectSyncCandidates(environmentId),
        entry.attemptedSyncPaths,
      );
      const nextProjects = (syncedProjects ?? rawProjects).filter(
        (proj) => !isInternalBotvisChatProject(proj),
      );
      const projectsChanged =
        entry.data.projects.length !== nextProjects.length ||
        JSON.stringify(entry.data.projects) !== JSON.stringify(nextProjects);
      entry.projectsLoaded = true;
      entry.lastProjectsFetchAt = Date.now();
      if (projectsChanged || entry.data.environmentId !== environmentId) {
        entry.data = {
          ...entry.data,
          environmentId,
          projects: nextProjects,
        };
        publishWorkspaceSnapshotCache(entry.data);
      }
      if (!isBotvisDemoEnvironmentId(environmentId)) {
        savePersistedBotvisProjects(environmentId, nextProjects);
      }
    } catch {
      // Keep any previously loaded projects on transient network errors.
    } finally {
      entry.isLoadingProjects = false;
      entry.projectsInFlight = null;
      commitSharedEnvSnapshotEntry(entry);
    }
  })();

  entry.projectsInFlight = promise;
  return promise;
}

export function useEnsureBotvisProjects(
  environmentId: EnvironmentId | null,
  enabled: boolean,
  options?: { readonly maxAgeMs?: number | undefined },
): {
  readonly isLoading: boolean;
  readonly hasLoaded: boolean;
  readonly refresh: () => Promise<void>;
} {
  const maxAgeMs = options?.maxAgeMs;
  const environments = useWorkspaceEnvironments();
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the full Botvis project catalog only when the user opens a project-list surface
  useEffect(() => {
    if (!enabled || environmentId === null || !isEnvConnected) {
      return;
    }
    void ensureBotvisProjectsLoaded(environmentId, { maxAgeMs });
  }, [enabled, environmentId, isEnvConnected, maxAgeMs]);

  const refresh = useCallback(async () => {
    if (environmentId === null || !isEnvConnected) {
      return;
    }
    await ensureBotvisProjectsLoaded(environmentId, { force: true });
  }, [environmentId, isEnvConnected]);

  return {
    isLoading: environmentId !== null && sharedView.isLoadingProjects,
    hasLoaded: environmentId !== null && sharedView.projectsLoaded,
    refresh,
  };
}

export function useBotManagedProjects(
  environmentId: EnvironmentId | null,
  bot: BotRosterItem | null,
  fallbackProjects: ReadonlyArray<ProjectInstance>,
  options?: { readonly enabled?: boolean | undefined },
): { readonly projects: ProjectInstance[]; readonly isLoading: boolean } {
  const enabled = options?.enabled ?? true;
  const version = useBotvisRefreshVersion();
  const botId = bot?.id ?? null;
  const targetKey = environmentId !== null && botId !== null ? `${environmentId}:${botId}` : null;

  const getCached = useCallback(
    () => (targetKey !== null ? (managedProjectsCache.get(targetKey) ?? null) : null),
    [targetKey],
  );
  const loadedState = useSyncExternalStore(subscribeManagedProjects, getCached, getCached);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate cached bot-scoped projects from SQLite and refresh over network when enabled
  useEffect(() => {
    if (!enabled || environmentId === null || botId === null || targetKey === null) {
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
    if (!existing && !isBotvisDemoEnvironmentId(environmentId)) {
      void loadPersistedBotManagedProjects(environmentId, botId).then((persisted) => {
        if (!persisted || managedProjectsCache.has(targetKey)) {
          return;
        }
        managedProjectsCache.set(targetKey, {
          version: -1,
          projects: [...persisted.projects],
        });
        notifyManagedProjectsListeners();
      });
    }
    const promise = botvisMobileApi
      .listBotProjects(environmentId, botId)
      .then((res) => res.projects.filter((proj) => !isInternalBotvisChatProject(proj)))
      .catch(() => null)
      .then((projects) => {
        if (projects !== null) {
          managedProjectsCache.set(targetKey, { version, projects });
          if (!isBotvisDemoEnvironmentId(environmentId)) {
            savePersistedBotManagedProjects(environmentId, botId, projects);
          }
          notifyManagedProjectsListeners();
        }
        return projects;
      })
      .finally(() => {
        managedProjectsInFlight.delete(flightKey);
      });
    managedProjectsInFlight.set(flightKey, promise);
  }, [botId, enabled, environmentId, targetKey, version]);

  const fallback = useMemo(() => {
    if (bot === null) {
      return [] as ProjectInstance[];
    }
    return fallbackProjects.filter((project) => matchesBotProjectScopeFallback(project, bot));
  }, [bot, fallbackProjects]);

  const isLoading = enabled && targetKey !== null && loadedState === null;
  const projects =
    targetKey !== null && loadedState !== null && loadedState.projects !== null
      ? loadedState.projects
      : fallback;

  return {
    projects,
    isLoading,
  };
}

const MAX_CACHED_SCHEDULE_OCCURRENCE_LISTS = 32;
const scheduleOccurrencesCache = new Map<string, ScheduleOccurrence[]>();
const scheduleOccurrencesListeners = new Set<() => void>();

function notifyScheduleOccurrencesListeners(): void {
  for (const listener of scheduleOccurrencesListeners) {
    listener();
  }
}

function subscribeScheduleOccurrencesCache(listener: () => void): () => void {
  scheduleOccurrencesListeners.add(listener);
  return () => {
    scheduleOccurrencesListeners.delete(listener);
  };
}

function areScheduleOccurrencesEqual(
  left: ReadonlyArray<ScheduleOccurrence>,
  right: ReadonlyArray<ScheduleOccurrence>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (
      !a ||
      !b ||
      a.id !== b.id ||
      a.status !== b.status ||
      a.scheduledAt !== b.scheduledAt ||
      a.startedAt !== b.startedAt ||
      a.completedAt !== b.completedAt ||
      a.error !== b.error ||
      a.contextSummary !== b.contextSummary ||
      a.rootTaskId !== b.rootTaskId ||
      a.silent !== b.silent
    ) {
      return false;
    }
  }
  return true;
}

function writeScheduleOccurrencesCache(key: string, next: ScheduleOccurrence[]): void {
  const existing = scheduleOccurrencesCache.get(key);
  if (existing && areScheduleOccurrencesEqual(existing, next)) {
    return;
  }
  scheduleOccurrencesCache.delete(key);
  scheduleOccurrencesCache.set(key, next);
  if (scheduleOccurrencesCache.size > MAX_CACHED_SCHEDULE_OCCURRENCE_LISTS) {
    const oldestKey = scheduleOccurrencesCache.keys().next().value;
    if (oldestKey !== undefined) {
      scheduleOccurrencesCache.delete(oldestKey);
    }
  }
  notifyScheduleOccurrencesListeners();
}

export function useScheduleOccurrences(
  environmentId: EnvironmentId | null,
  scheduleId: string | null,
): {
  readonly occurrences: ScheduleOccurrence[];
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
} {
  const version = useBotvisRefreshVersion();
  const targetKey =
    environmentId !== null && scheduleId !== null ? `${environmentId}:${scheduleId}` : null;

  const cachedSnapshot = useCachedBotvisWorkspaceSnapshot(environmentId);
  const getCached = useCallback(
    () => (targetKey !== null ? (scheduleOccurrencesCache.get(targetKey) ?? null) : null),
    [targetKey],
  );
  const cachedOccurrences = useSyncExternalStore(
    subscribeScheduleOccurrencesCache,
    getCached,
    getCached,
  );

  const seededOccurrences = useMemo(() => {
    if (scheduleId === null || cachedSnapshot.occurrences.length === 0) {
      return [] as ScheduleOccurrence[];
    }
    return cachedSnapshot.occurrences.filter((occ) => occ.scheduleId === scheduleId);
  }, [cachedSnapshot.occurrences, scheduleId]);

  const hasImmediateOccurrences = cachedOccurrences !== null || seededOccurrences.length > 0;

  const requestSeqRef = useRef(0);
  const [statusState, setStatusState] = useState<{
    readonly settledKey: string | null;
    readonly settledVersion: number;
    readonly isManualRefreshing: boolean;
    readonly errorKey: string | null;
    readonly error: string | null;
  }>({
    settledKey: null,
    settledVersion: -1,
    isManualRefreshing: false,
    errorKey: null,
    error: null,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load schedule execution history when selected schedule or refresh version changes
  useEffect(() => {
    if (environmentId === null || scheduleId === null || targetKey === null) {
      return;
    }
    let cancelled = false;
    let frameId: number | null = null;
    const seq = ++requestSeqRef.current;

    const runFetch = () => {
      void botvisMobileApi
        .listScheduleOccurrences(environmentId, scheduleId, 50)
        .then((occurrences) => {
          if (cancelled || seq !== requestSeqRef.current) {
            return;
          }
          writeScheduleOccurrencesCache(targetKey, occurrences);
          setStatusState((prev) =>
            prev.settledKey === targetKey &&
            prev.settledVersion === version &&
            prev.errorKey !== targetKey
              ? prev
              : {
                  settledKey: targetKey,
                  settledVersion: version,
                  isManualRefreshing: false,
                  errorKey: null,
                  error: null,
                },
          );
        })
        .catch((err) => {
          if (cancelled || seq !== requestSeqRef.current) {
            return;
          }
          const errorMessage = formatBotvisError(err);
          setStatusState({
            settledKey: targetKey,
            settledVersion: version,
            isManualRefreshing: false,
            errorKey: targetKey,
            error: errorMessage,
          });
        });
    };

    if (hasImmediateOccurrences && typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(() => {
        frameId = null;
        if (!cancelled) {
          runFetch();
        }
      });
    } else {
      runFetch();
    }

    return () => {
      cancelled = true;
      if (frameId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
  }, [environmentId, hasImmediateOccurrences, scheduleId, targetKey, version]);

  const refresh = useCallback(async () => {
    if (environmentId === null || scheduleId === null || targetKey === null) {
      return;
    }
    const seq = ++requestSeqRef.current;
    setStatusState((prev) => ({
      ...prev,
      isManualRefreshing: true,
    }));
    const result = await fetchScheduleOccurrencesResult(environmentId, scheduleId);
    if (seq !== requestSeqRef.current) {
      return;
    }
    if (result.ok) {
      writeScheduleOccurrencesCache(targetKey, [...result.occurrences]);
      setStatusState({
        settledKey: targetKey,
        settledVersion: refreshVersion,
        isManualRefreshing: false,
        errorKey: null,
        error: null,
      });
      return;
    }
    const errorMessage = result.error;
    setStatusState({
      settledKey: targetKey,
      settledVersion: refreshVersion,
      isManualRefreshing: false,
      errorKey: targetKey,
      error: errorMessage,
    });
  }, [environmentId, scheduleId, targetKey]);

  const occurrences = cachedOccurrences ?? seededOccurrences;
  const isSettledForKey = targetKey !== null && statusState.settledKey === targetKey;
  const isLoading = targetKey !== null && !hasImmediateOccurrences && !isSettledForKey;
  const isRefreshing = statusState.isManualRefreshing;
  const error = targetKey !== null && statusState.errorKey === targetKey ? statusState.error : null;

  return {
    occurrences,
    isLoading,
    isRefreshing,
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

export interface OpenExistingConversationOptions {
  readonly skipBotWideRead?: boolean | undefined;
  readonly readAt?: string | null | undefined;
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
    opts?: OpenExistingConversationOptions,
  ) => Promise<OpenExistingConversationResult | null>;
}

async function fetchWorkspaceSnapshotResult(
  environmentId: EnvironmentId,
  options?: {
    readonly includeSchedules?: boolean | undefined;
    readonly includeSidebarPreferences?: boolean | undefined;
    readonly conversationLimit?: number | undefined;
  },
): Promise<
  | {
      readonly ok: true;
      readonly bots: BotRosterItem[];
      readonly conversations: Conversation[];
      readonly silentConversationIds: ReadonlyArray<string>;
      readonly excludedSilent: boolean;
      readonly schedules: Schedule[] | null;
      readonly sidebarPreferences: BotSidebarPreferences | null | undefined;
    }
  | { readonly ok: false; readonly error: string }
> {
  const includeSchedules = options?.includeSchedules ?? true;
  const includeSidebarPreferences = options?.includeSidebarPreferences ?? true;
  const conversationLimit = options?.conversationLimit ?? 100;
  try {
    const [bots, convResult, schedules, sidebarPreferences] = await Promise.all([
      botvisMobileApi.listBots(environmentId),
      botvisMobileApi.listConversationsWithMeta(environmentId, {
        limit: conversationLimit,
        excludeSilent: true,
        summary: true,
      }),
      includeSchedules ? botvisMobileApi.listSchedules(environmentId) : Promise.resolve(null),
      includeSidebarPreferences
        ? botvisMobileApi.getBotSidebarPreferences(environmentId)
        : Promise.resolve(undefined),
    ]);
    return {
      ok: true,
      bots,
      conversations: sortConversationsNewestFirst(convResult.conversations),
      silentConversationIds: convResult.silentConversationIds,
      excludedSilent: true,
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

export async function startMobileConfigurationRepair(
  environmentId: EnvironmentId,
  request: ConfigurationRepair,
) {
  const result = await startConfigurationRepair(
    {
      listBots: () => botvisMobileApi.listBots(environmentId),
      createConversation: (input) => botvisMobileApi.createConversation(environmentId, input),
      ensureConversationThread: (id) => botvisMobileApi.ensureConversationThread(environmentId, id),
      sendConversationMessage: (id, input) =>
        botvisMobileApi.sendConversationMessage(environmentId, id, input),
    },
    request,
  );
  if (!result) return null;
  const threadId = decodeThreadId(result.threadId);
  upsertBotvisMobileConversations(environmentId, [result.conversation]);
  startOpeningEnvironmentThread(environmentId, threadId);
  bumpBotvisMobileRefresh();
  return { environmentId, threadId };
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
  upsertBotvisMobileConversations(environmentId, [conversation]);
  seedInitialDraftPrompt(environmentId, threadId, opts?.initialPrompt);
  startOpeningEnvironmentThread(environmentId, threadId);
  const readAt = markBotvisMobileBotReadOptimistic(environmentId, bot.id, bot.lastCompletedAt);
  markMobileThreadVisited(environmentId, String(threadId), readAt);
  void botvisMobileApi
    .markBotRead(environmentId, bot.id, { readAt, conversationId: conversation.id })
    .catch(() => undefined);
  const welcomeState = resolveBotEmptyWelcomeState({ bot });
  if (welcomeState.shouldAutoEnsureChatProfile) {
    void botvisMobileApi
      .ensureBotChatProfile(environmentId, bot.id, {
        locale,
        ...(welcomeState.hasLegacyBoilerplate ? { force: true } : {}),
      })
      .then(() => bumpBotvisMobileRefresh())
      .catch(() => undefined);
  }
  // Defer global snapshot refresh until after the push navigation frame settles.
  setTimeout(() => bumpBotvisMobileRefresh(), 400);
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
  const cachedSilentConversationIds = collectSilentScheduleConversationIds({
    conversations: cachedBotConversations,
    silentConversationIds: cachedSnapshot?.silentConversationIds,
    occurrences: cachedSnapshot?.occurrences,
  });
  const cachedSelection = selectPreferredBotConversation({
    environmentId,
    conversations: cachedBotConversations,
    threads,
    silentConversationIds: cachedSilentConversationIds,
  });

  let conversation: Conversation;
  let threadId: ThreadId;
  let createdNewConversation = false;

  if (cachedSelection && cachedSelection.cachedThread !== null) {
    conversation = cachedSelection.conversation;
    threadId = cachedSelection.cachedThread.id;
  } else {
    const existingRes = await botvisMobileApi.listConversationsWithMeta(environmentId, {
      botId: bot.id,
      limit: 50,
      excludeSilent: true,
      summary: true,
    });
    const existingSilentConversationIds = collectSilentScheduleConversationIds({
      conversations: existingRes.conversations,
      silentConversationIds:
        existingRes.silentConversationIds.length > 0
          ? existingRes.silentConversationIds
          : cachedSnapshot?.silentConversationIds,
      occurrences: cachedSnapshot?.occurrences,
    });
    const preferred = selectPreferredBotConversation({
      environmentId,
      conversations: existingRes.conversations,
      threads,
      silentConversationIds: existingSilentConversationIds,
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

  upsertBotvisMobileConversations(environmentId, [conversation]);
  seedInitialDraftPrompt(environmentId, threadId, opts?.initialPrompt);
  startOpeningEnvironmentThread(environmentId, threadId);
  const readAt = markBotvisMobileBotReadOptimistic(environmentId, bot.id, bot.lastCompletedAt);
  markMobileThreadVisited(environmentId, String(threadId), readAt);
  void botvisMobileApi
    .markBotRead(environmentId, bot.id, { readAt, conversationId: conversation.id })
    .catch(() => undefined);
  const welcomeState = resolveBotEmptyWelcomeState({ bot });
  if (welcomeState.shouldAutoEnsureChatProfile) {
    void botvisMobileApi
      .ensureBotChatProfile(environmentId, bot.id, {
        locale,
        ...(welcomeState.hasLegacyBoilerplate ? { force: true } : {}),
      })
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
  opts?: OpenExistingConversationOptions,
): Promise<OpenExistingConversationResult> {
  upsertBotvisMobileConversations(environmentId, [conversation]);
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
  const effectiveReadAt = resolveMarkReadTimestamp(
    opts?.readAt ??
      cachedThread?.latestRun?.completedAt ??
      conversation.lastMessageAt ??
      conversation.updatedAt,
  );
  markMobileThreadVisited(environmentId, String(threadId), effectiveReadAt);
  if (conversation.botId && !opts?.skipBotWideRead) {
    const readAt = markBotvisMobileBotReadOptimistic(
      environmentId,
      conversation.botId,
      effectiveReadAt,
    );
    void botvisMobileApi
      .markBotRead(environmentId, conversation.botId, { readAt, conversationId: conversation.id })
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

export function useOpenBotConversation(
  targetEnvironmentId?: EnvironmentId | null,
): OpenBotConversationController {
  const { environmentId: primaryEnvironmentId } = usePrimaryBotvisEnvironment();
  const environmentId = targetEnvironmentId ?? primaryEnvironmentId;
  const locale = useBotvisMobileLocale();
  const localeRef = useRef<BotvisMobileLocale>("en");
  const [openingBotId, setOpeningBotId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep active locale available inside async navigation callbacks
  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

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
      const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
      const cachedSnapshot = snapshotCacheByEnv.get(environmentId);
      const cachedBotConversations = cachedSnapshot
        ? cachedSnapshot.conversations.filter((conv) => conv.botId === bot.id)
        : [];
      const cachedSilentConversationIds = collectSilentScheduleConversationIds({
        conversations: cachedBotConversations,
        silentConversationIds: cachedSnapshot?.silentConversationIds,
        occurrences: cachedSnapshot?.occurrences,
      });
      const cachedSelection = selectPreferredBotConversation({
        environmentId,
        conversations: cachedBotConversations,
        threads,
        silentConversationIds: cachedSilentConversationIds,
      });
      const hasCachedFastPath = cachedSelection !== null && cachedSelection.cachedThread !== null;
      if (!hasCachedFastPath) {
        setOpeningBotId(bot.id);
      }
      return performOpenLatestOrCreateBotConversation(
        environmentId,
        bot,
        localeRef.current,
        threads,
        opts,
      ).finally(() => {
        if (!hasCachedFastPath) {
          setOpeningBotId((current) => (current === bot.id ? null : current));
        }
      });
    },
    [environmentId],
  );

  const openExistingConversation = useCallback(
    async (
      conversation: Conversation,
      opts?: OpenExistingConversationOptions,
    ): Promise<OpenExistingConversationResult | null> => {
      if (environmentId === null) {
        return null;
      }
      const threads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
      const cachedThread = findCachedHostThreadForConversation({
        environmentId,
        conversationId: conversation.id,
        threads,
      });
      const busyKey = conversation.botId ?? conversation.id;
      if (cachedThread === null) {
        setOpeningBotId(busyKey);
      }
      return performOpenExistingConversation(environmentId, conversation, threads, opts).finally(
        () => {
          if (cachedThread === null) {
            setOpeningBotId((current) => (current === busyKey ? null : current));
          }
        },
      );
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
