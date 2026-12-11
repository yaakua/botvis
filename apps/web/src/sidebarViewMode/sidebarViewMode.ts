import { useSyncExternalStore } from "react";

export type SidebarViewMode = "bots" | "tasks" | "projects";

export interface SidebarProjectLocateRequest {
  readonly environmentId: string;
  readonly projectId: string;
  readonly nonce: number;
}

export const SIDEBAR_VIEW_MODE_STORAGE_KEY = "botvis:sidebar-view-mode";
export const DEFAULT_SIDEBAR_VIEW_MODE: SidebarViewMode = "bots";

const listeners = new Set<() => void>();
const locateListeners = new Set<() => void>();

function readStoredMode(): SidebarViewMode {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_VIEW_MODE;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_VIEW_MODE_STORAGE_KEY);
    if (raw === "projects" || raw === "tasks" || raw === "bots") return raw;
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  return DEFAULT_SIDEBAR_VIEW_MODE;
}

let currentMode: SidebarViewMode = readStoredMode();
let pendingProjectLocate: SidebarProjectLocateRequest | null = null;
let nextProjectLocateNonce = 0;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function emitLocate() {
  for (const listener of locateListeners) {
    listener();
  }
}

export function getSidebarViewMode(): SidebarViewMode {
  return currentMode;
}

export function setSidebarViewMode(mode: SidebarViewMode): void {
  if (currentMode === mode) return;
  currentMode = mode;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SIDEBAR_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write failures.
    }
  }
  emit();
}

export function toggleSidebarViewMode(): void {
  const next: SidebarViewMode =
    currentMode === "bots" ? "projects" : currentMode === "projects" ? "tasks" : "bots";
  setSidebarViewMode(next);
}

export function getPendingSidebarProjectLocate(): SidebarProjectLocateRequest | null {
  return pendingProjectLocate;
}

export function requestSidebarProjectLocate(target: {
  readonly environmentId: string;
  readonly projectId: string;
}): void {
  pendingProjectLocate = {
    environmentId: target.environmentId,
    projectId: target.projectId,
    nonce: ++nextProjectLocateNonce,
  };
  setSidebarViewMode("projects");
  emitLocate();
}

export function clearSidebarProjectLocate(nonce?: number): void {
  if (pendingProjectLocate === null) return;
  if (nonce !== undefined && pendingProjectLocate.nonce !== nonce) return;
  pendingProjectLocate = null;
  emitLocate();
}

/** Syncs in-memory state from storage (used by tests). */
export function resetSidebarViewModeForTest(
  mode: SidebarViewMode = DEFAULT_SIDEBAR_VIEW_MODE,
): void {
  currentMode = mode;
  pendingProjectLocate = null;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SIDEBAR_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write failures.
    }
  }
  emit();
  emitLocate();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function subscribeLocate(listener: () => void): () => void {
  locateListeners.add(listener);
  return () => {
    locateListeners.delete(listener);
  };
}

export function useSidebarViewMode(): readonly [SidebarViewMode, (mode: SidebarViewMode) => void] {
  const mode = useSyncExternalStore(subscribe, getSidebarViewMode, () => DEFAULT_SIDEBAR_VIEW_MODE);
  return [mode, setSidebarViewMode] as const;
}

export function usePendingSidebarProjectLocate(): SidebarProjectLocateRequest | null {
  return useSyncExternalStore(subscribeLocate, getPendingSidebarProjectLocate, () => null);
}
