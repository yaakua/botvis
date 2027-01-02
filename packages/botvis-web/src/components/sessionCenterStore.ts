import {
  resolveSessionCenterStatusFilterUpdate,
  sessionCenterGroups,
  toggleSessionCenterNodeExpansion,
} from "@t3tools/client-runtime/state/session-center";
import type {
  SessionCenterGroupingMode,
  SessionCenterSourceFilter,
  SessionCenterStatusFilter,
  SessionCenterStickyLabel,
} from "@t3tools/client-runtime/state/session-center";
import { useSyncExternalStore } from "react";

export const SESSION_CENTER_WIDTH_STORAGE_KEY = "botvis:session-center-width";
export const SESSION_CENTER_PINNED_STORAGE_KEY = "botvis:session-center-pinned";
export const SESSION_CENTER_LAST_GROUPING_STORAGE_KEY = "botvis:session-center-last-grouping";
const SESSION_CENTER_ENV_STATE_PREFIX = "botvis:session-center-env:";

export const DEFAULT_SESSION_CENTER_WIDTH = 312;
export const MIN_SESSION_CENTER_WIDTH = 260;
export const MAX_SESSION_CENTER_WIDTH = 480;

export type SessionCenterShelf = "saved" | "past" | null;

export interface SessionCenterState {
  readonly open: boolean;
  readonly pinned: boolean;
  readonly width: number;
  readonly environmentId: string | null;
  readonly statusFilter: SessionCenterStatusFilter;
  readonly sourceFilter: SessionCenterSourceFilter;
  readonly groupingMode: SessionCenterGroupingMode;
  readonly lastGroupingMode: SessionCenterGroupingMode;
  readonly activeShelf: SessionCenterShelf;
  readonly searchQuery: string;
  readonly onlyCurrentBot: boolean;
  readonly showEmptyProjects: boolean;
  readonly expandedProjectKeys: ReadonlyArray<string>;
  readonly collapsedProjectKeys: ReadonlyArray<string>;
  readonly expandedBotIds: ReadonlyArray<string>;
  readonly collapsedBotIds: ReadonlyArray<string>;
  readonly expandedRead: boolean;
  readonly focusedProjectKey: string | null;
  readonly scrollTop: number;
  readonly retainedLabels: Readonly<Record<string, SessionCenterStickyLabel>>;
}

interface PersistedEnvSlice {
  readonly statusFilter: SessionCenterStatusFilter;
  readonly sourceFilter: SessionCenterSourceFilter;
  readonly groupingMode: SessionCenterGroupingMode;
  readonly searchQuery: string;
  readonly onlyCurrentBot: boolean;
  readonly showEmptyProjects: boolean;
  readonly expandedProjectKeys: ReadonlyArray<string>;
  readonly collapsedProjectKeys: ReadonlyArray<string>;
  readonly expandedBotIds: ReadonlyArray<string>;
  readonly collapsedBotIds: ReadonlyArray<string>;
  readonly expandedRead: boolean;
  readonly scrollTop: number;
}

function isGroupingMode(raw: unknown): raw is SessionCenterGroupingMode {
  return sessionCenterGroups.some((id) => raw === id);
}

function isStatusFilter(raw: unknown): raw is SessionCenterStatusFilter {
  return raw === "all" || raw === "attention" || raw === "running" || raw === "unread";
}

function isSourceFilter(raw: unknown): raw is SessionCenterSourceFilter {
  return raw === "all" || raw === "chat" || raw === "task" || raw === "schedule";
}

export function clampSessionCenterWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SESSION_CENTER_WIDTH;
  return Math.max(MIN_SESSION_CENTER_WIDTH, Math.min(MAX_SESSION_CENTER_WIDTH, Math.round(width)));
}

function readLocalBoolean(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function writeLocalItem(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage write errors.
  }
}

function readStoredWidth(): number {
  if (typeof window === "undefined") return DEFAULT_SESSION_CENTER_WIDTH;
  try {
    const raw = window.localStorage.getItem(SESSION_CENTER_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_SESSION_CENTER_WIDTH;
    return clampSessionCenterWidth(Number(raw));
  } catch {
    return DEFAULT_SESSION_CENTER_WIDTH;
  }
}

function readStoredLastGrouping(): SessionCenterGroupingMode {
  if (typeof window === "undefined") return "recent";
  try {
    const raw = window.localStorage.getItem(SESSION_CENTER_LAST_GROUPING_STORAGE_KEY);
    return isGroupingMode(raw) ? raw : "recent";
  } catch {
    return "recent";
  }
}

function readEnvSlice(environmentId: string | null): Partial<PersistedEnvSlice> {
  if (typeof window === "undefined" || !environmentId) return {};
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_CENTER_ENV_STATE_PREFIX}${environmentId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      ...(isStatusFilter(parsed.statusFilter) ? { statusFilter: parsed.statusFilter } : {}),
      ...(isSourceFilter(parsed.sourceFilter) ? { sourceFilter: parsed.sourceFilter } : {}),
      ...(isGroupingMode(parsed.groupingMode) ? { groupingMode: parsed.groupingMode } : {}),
      ...(typeof parsed.searchQuery === "string" ? { searchQuery: parsed.searchQuery } : {}),
      ...(typeof parsed.onlyCurrentBot === "boolean"
        ? { onlyCurrentBot: parsed.onlyCurrentBot }
        : {}),
      ...(typeof parsed.showEmptyProjects === "boolean"
        ? { showEmptyProjects: parsed.showEmptyProjects }
        : {}),
      ...(Array.isArray(parsed.expandedProjectKeys)
        ? { expandedProjectKeys: parsed.expandedProjectKeys.map(String) }
        : {}),
      ...(Array.isArray(parsed.collapsedProjectKeys)
        ? { collapsedProjectKeys: parsed.collapsedProjectKeys.map(String) }
        : {}),
      ...(Array.isArray(parsed.expandedBotIds)
        ? { expandedBotIds: parsed.expandedBotIds.map(String) }
        : {}),
      ...(Array.isArray(parsed.collapsedBotIds)
        ? { collapsedBotIds: parsed.collapsedBotIds.map(String) }
        : {}),
      ...(typeof parsed.expandedRead === "boolean" ? { expandedRead: parsed.expandedRead } : {}),
      ...(typeof parsed.scrollTop === "number" && Number.isFinite(parsed.scrollTop)
        ? { scrollTop: Math.max(0, parsed.scrollTop) }
        : {}),
    };
  } catch {
    return {};
  }
}

function writeEnvSlice(state: SessionCenterState): void {
  if (typeof window === "undefined" || !state.environmentId) return;
  try {
    const payload: PersistedEnvSlice = {
      statusFilter: state.statusFilter,
      sourceFilter: state.sourceFilter,
      groupingMode: state.groupingMode,
      searchQuery: state.searchQuery,
      onlyCurrentBot: state.onlyCurrentBot,
      showEmptyProjects: state.showEmptyProjects,
      expandedProjectKeys: state.expandedProjectKeys,
      collapsedProjectKeys: state.collapsedProjectKeys,
      expandedBotIds: state.expandedBotIds,
      collapsedBotIds: state.collapsedBotIds,
      expandedRead: state.expandedRead,
      scrollTop: state.scrollTop,
    };
    window.sessionStorage.setItem(
      `${SESSION_CENTER_ENV_STATE_PREFIX}${state.environmentId}`,
      JSON.stringify(payload),
    );
  } catch {
    // Ignore storage write errors.
  }
}

const initialPinned = readLocalBoolean(SESSION_CENTER_PINNED_STORAGE_KEY, false);
const initialLastGrouping = readStoredLastGrouping();

let state: SessionCenterState = {
  open: initialPinned,
  pinned: initialPinned,
  width: readStoredWidth(),
  environmentId: null,
  statusFilter: "all",
  sourceFilter: "all",
  groupingMode: initialLastGrouping,
  lastGroupingMode: initialLastGrouping,
  activeShelf: null,
  searchQuery: "",
  onlyCurrentBot: false,
  showEmptyProjects: false,
  expandedProjectKeys: [],
  collapsedProjectKeys: [],
  expandedBotIds: [],
  collapsedBotIds: [],
  expandedRead: false,
  focusedProjectKey: null,
  scrollTop: 0,
  retainedLabels: {},
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateState(
  updater: (prev: SessionCenterState) => SessionCenterState,
  options?: { readonly persistEnv?: boolean },
): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  if (options?.persistEnv !== false) {
    writeEnvSlice(next);
  }
  emit();
}

export function getSessionCenterState(): SessionCenterState {
  return state;
}

export function subscribeSessionCenterState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSessionCenterState(): SessionCenterState {
  return useSyncExternalStore(
    subscribeSessionCenterState,
    getSessionCenterState,
    getSessionCenterState,
  );
}

export function syncSessionCenterEnvironment(environmentId: string | null): void {
  if (state.environmentId === environmentId) return;
  const restored = readEnvSlice(environmentId);
  updateState(
    (prev) => ({
      ...prev,
      environmentId,
      statusFilter:
        (restored.groupingMode ?? prev.lastGroupingMode) === "recent"
          ? "all"
          : (restored.statusFilter ?? "all"),
      sourceFilter: restored.sourceFilter ?? "all",
      groupingMode: restored.groupingMode ?? prev.lastGroupingMode,
      searchQuery: restored.searchQuery ?? "",
      onlyCurrentBot: restored.onlyCurrentBot ?? false,
      showEmptyProjects: restored.showEmptyProjects ?? false,
      expandedProjectKeys: restored.expandedProjectKeys ?? [],
      collapsedProjectKeys: restored.collapsedProjectKeys ?? [],
      expandedBotIds: restored.expandedBotIds ?? [],
      collapsedBotIds: restored.collapsedBotIds ?? [],
      expandedRead: restored.expandedRead ?? false,
      focusedProjectKey: null,
      scrollTop: restored.scrollTop ?? 0,
      retainedLabels: {},
    }),
    { persistEnv: false },
  );
}

export interface OpenSessionCenterOptions {
  readonly statusFilter?: SessionCenterStatusFilter | undefined;
  readonly groupingMode?: SessionCenterGroupingMode | undefined;
  readonly projectKey?: string | undefined;
  readonly activeShelf?: SessionCenterShelf | undefined;
  readonly focusSearch?: boolean | undefined;
}

export function openSessionCenter(options: OpenSessionCenterOptions = {}): void {
  // Opening via a permanent toolbar button with no explicit destination toggles open/close.
  if (
    options.statusFilter === undefined &&
    options.groupingMode === undefined &&
    options.projectKey === undefined &&
    options.activeShelf === undefined &&
    options.focusSearch === undefined
  ) {
    updateState((prev) => {
      if (prev.open) {
        if (prev.pinned) {
          writeLocalItem(SESSION_CENTER_PINNED_STORAGE_KEY, "false");
        }
        return {
          ...prev,
          open: false,
          pinned: false,
          retainedLabels: {},
        };
      }
      return {
        ...prev,
        open: true,
        statusFilter: "all",
        groupingMode: prev.lastGroupingMode,
        ...(prev.statusFilter !== "all" ? { collapsedProjectKeys: [], collapsedBotIds: [] } : {}),
        retainedLabels: {},
      };
    });
    return;
  }

  updateState((prev) => {
    const nextGrouping = options.groupingMode ?? prev.groupingMode;
    if (options.groupingMode) {
      writeLocalItem(SESSION_CENTER_LAST_GROUPING_STORAGE_KEY, nextGrouping);
    }
    const expandedProjectKeys =
      options.projectKey && !prev.expandedProjectKeys.includes(options.projectKey)
        ? [...prev.expandedProjectKeys, options.projectKey]
        : prev.expandedProjectKeys;
    const statusFilterChanged =
      options.statusFilter !== undefined && options.statusFilter !== prev.statusFilter;
    const baseCollapsedProjectKeys = statusFilterChanged ? [] : prev.collapsedProjectKeys;
    const collapsedProjectKeys = options.projectKey
      ? baseCollapsedProjectKeys.filter((key) => key !== options.projectKey)
      : baseCollapsedProjectKeys;
    return {
      ...prev,
      open: true,
      groupingMode: nextGrouping,
      lastGroupingMode: options.groupingMode ? nextGrouping : prev.lastGroupingMode,
      activeShelf: options.activeShelf !== undefined ? options.activeShelf : null,
      ...(options.statusFilter !== undefined
        ? resolveSessionCenterStatusFilterUpdate(prev, options.statusFilter)
        : {}),
      expandedProjectKeys,
      collapsedProjectKeys,
      ...(statusFilterChanged ? { collapsedBotIds: [] } : {}),
      focusedProjectKey: options.projectKey ?? null,
      retainedLabels: {},
    };
  });
}

export function locateProjectInSessionCenter(projectKey: string): void {
  openSessionCenter({
    groupingMode: "project",
    statusFilter: "all",
    projectKey,
  });
}

export function clearFocusedSessionCenterProject(): void {
  if (state.focusedProjectKey === null) return;
  updateState((prev) => ({ ...prev, focusedProjectKey: null }), { persistEnv: false });
}

export function closeSessionCenter(): void {
  if (state.pinned) {
    writeLocalItem(SESSION_CENTER_PINNED_STORAGE_KEY, "false");
  }
  updateState((prev) => ({
    ...prev,
    open: false,
    pinned: false,
    focusedProjectKey: null,
    retainedLabels: {},
  }));
}

export function togglePinSessionCenter(): void {
  updateState((prev) => {
    const nextPinned = !prev.pinned;
    writeLocalItem(SESSION_CENTER_PINNED_STORAGE_KEY, String(nextPinned));
    return {
      ...prev,
      pinned: nextPinned,
      open: nextPinned ? true : prev.open,
    };
  });
}

export function setSessionCenterWidth(width: number): void {
  const clamped = clampSessionCenterWidth(width);
  writeLocalItem(SESSION_CENTER_WIDTH_STORAGE_KEY, String(clamped));
  updateState((prev) => (prev.width === clamped ? prev : { ...prev, width: clamped }), {
    persistEnv: false,
  });
}

export function setSessionCenterStatusFilter(statusFilter: SessionCenterStatusFilter): void {
  updateState((prev) => ({
    ...prev,
    ...resolveSessionCenterStatusFilterUpdate(prev, statusFilter),
    collapsedProjectKeys: [],
    collapsedBotIds: [],
    retainedLabels: {},
  }));
}

export function setSessionCenterSourceFilter(sourceFilter: SessionCenterSourceFilter): void {
  updateState((prev) => ({
    ...prev,
    sourceFilter,
    collapsedProjectKeys: [],
    collapsedBotIds: [],
    retainedLabels: {},
  }));
}

export function setSessionCenterActiveShelf(activeShelf: SessionCenterShelf): void {
  updateState(
    (prev) =>
      prev.activeShelf === activeShelf
        ? prev
        : {
            ...prev,
            activeShelf,
            ...(activeShelf !== null ? { searchQuery: "" } : {}),
            retainedLabels: {},
          },
    { persistEnv: false },
  );
}

export function setSessionCenterGroupingMode(groupingMode: SessionCenterGroupingMode): void {
  writeLocalItem(SESSION_CENTER_LAST_GROUPING_STORAGE_KEY, groupingMode);
  updateState((prev) => ({
    ...prev,
    groupingMode,
    lastGroupingMode: groupingMode,
    activeShelf: null,
    ...(groupingMode === "recent"
      ? {
          statusFilter: "all" as const,
          collapsedProjectKeys: [],
          collapsedBotIds: [],
        }
      : {}),
    retainedLabels: {},
    focusedProjectKey: null,
  }));
}

export function setSessionCenterSearchQuery(searchQuery: string): void {
  updateState((prev) => ({
    ...prev,
    searchQuery,
    collapsedProjectKeys: [],
    collapsedBotIds: [],
    retainedLabels: {},
  }));
}

export function setSessionCenterOnlyCurrentBot(onlyCurrentBot: boolean): void {
  updateState((prev) => ({
    ...prev,
    onlyCurrentBot,
    collapsedProjectKeys: [],
    collapsedBotIds: [],
    retainedLabels: {},
  }));
}

export function setSessionCenterShowEmptyProjects(showEmptyProjects: boolean): void {
  updateState((prev) => ({ ...prev, showEmptyProjects }));
}

export function toggleSessionCenterProjectExpanded(
  projectKey: string,
  defaultExpanded = false,
): void {
  updateState((prev) => {
    const next = toggleSessionCenterNodeExpansion({
      key: projectKey,
      defaultExpanded,
      expandedKeys: prev.expandedProjectKeys,
      collapsedKeys: prev.collapsedProjectKeys,
    });
    return {
      ...prev,
      expandedProjectKeys: next.expandedKeys,
      collapsedProjectKeys: next.collapsedKeys,
    };
  });
}

export function toggleSessionCenterBotExpanded(botId: string, defaultExpanded = false): void {
  updateState((prev) => {
    const next = toggleSessionCenterNodeExpansion({
      key: botId,
      defaultExpanded,
      expandedKeys: prev.expandedBotIds,
      collapsedKeys: prev.collapsedBotIds,
    });
    return {
      ...prev,
      expandedBotIds: next.expandedKeys,
      collapsedBotIds: next.collapsedKeys,
    };
  });
}

export function setSessionCenterExpandedRead(expandedRead: boolean): void {
  updateState((prev) => ({ ...prev, expandedRead }));
}

export function setSessionCenterScrollTop(scrollTop: number): void {
  const safe = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  updateState((prev) => (prev.scrollTop === safe ? prev : { ...prev, scrollTop: safe }));
}

export function retainJustReadSession(id: string, label: SessionCenterStickyLabel = "read"): void {
  if (!state.open) return;
  if (state.retainedLabels[id] === label) return;
  updateState(
    (prev) => ({
      ...prev,
      retainedLabels: {
        ...prev.retainedLabels,
        [id]: label,
      },
    }),
    { persistEnv: false },
  );
}

export function retainJustReadSessions(
  ids: ReadonlyArray<string>,
  label: SessionCenterStickyLabel = "read",
): void {
  if (!state.open || ids.length === 0) return;
  updateState(
    (prev) => {
      let changed = false;
      const next: Record<string, SessionCenterStickyLabel> = { ...prev.retainedLabels };
      for (const id of ids) {
        if (next[id] !== label) {
          next[id] = label;
          changed = true;
        }
      }
      if (!changed) return prev;
      return { ...prev, retainedLabels: next };
    },
    { persistEnv: false },
  );
}

export function unretainJustReadSessions(ids: ReadonlyArray<string>): void {
  if (ids.length === 0) return;
  updateState(
    (prev) => {
      let changed = false;
      const next: Record<string, SessionCenterStickyLabel> = { ...prev.retainedLabels };
      for (const id of ids) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      if (!changed) return prev;
      return { ...prev, retainedLabels: next };
    },
    { persistEnv: false },
  );
}

export function clearRetainedSessions(): void {
  if (Object.keys(state.retainedLabels).length === 0) return;
  updateState((prev) => ({ ...prev, retainedLabels: {} }), { persistEnv: false });
}

export function handlePrimaryBotSwitched(): void {
  if (!state.open || state.pinned) return;
  updateState((prev) => ({
    ...prev,
    open: false,
    retainedLabels: {},
  }));
}

export function resetSessionCenterStoreForTest(): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(SESSION_CENTER_PINNED_STORAGE_KEY);
      window.localStorage.removeItem(SESSION_CENTER_WIDTH_STORAGE_KEY);
      window.localStorage.removeItem(SESSION_CENTER_LAST_GROUPING_STORAGE_KEY);
    } catch {
      // Ignore storage failures.
    }
  }
  state = {
    open: false,
    pinned: false,
    width: DEFAULT_SESSION_CENTER_WIDTH,
    environmentId: null,
    statusFilter: "all",
    sourceFilter: "all",
    groupingMode: "recent",
    lastGroupingMode: "recent",
    activeShelf: null,
    searchQuery: "",
    onlyCurrentBot: false,
    showEmptyProjects: false,
    expandedProjectKeys: [],
    collapsedProjectKeys: [],
    expandedBotIds: [],
    collapsedBotIds: [],
    expandedRead: false,
    focusedProjectKey: null,
    scrollTop: 0,
    retainedLabels: {},
  };
  emit();
}
