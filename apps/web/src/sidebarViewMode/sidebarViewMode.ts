import { useSyncExternalStore } from "react";

export type SidebarViewMode = "bots" | "projects";

export const SIDEBAR_VIEW_MODE_STORAGE_KEY = "botvis:sidebar-view-mode";
export const DEFAULT_SIDEBAR_VIEW_MODE: SidebarViewMode = "bots";

const listeners = new Set<() => void>();

function readStoredMode(): SidebarViewMode {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_VIEW_MODE;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_VIEW_MODE_STORAGE_KEY);
    if (raw === "projects" || raw === "bots") return raw;
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  return DEFAULT_SIDEBAR_VIEW_MODE;
}

let currentMode: SidebarViewMode = readStoredMode();

function emit() {
  for (const listener of listeners) {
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
  setSidebarViewMode(currentMode === "bots" ? "projects" : "bots");
}

/** Syncs in-memory state from storage (used by tests). */
export function resetSidebarViewModeForTest(
  mode: SidebarViewMode = DEFAULT_SIDEBAR_VIEW_MODE,
): void {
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSidebarViewMode(): readonly [SidebarViewMode, (mode: SidebarViewMode) => void] {
  const mode = useSyncExternalStore(subscribe, getSidebarViewMode, () => DEFAULT_SIDEBAR_VIEW_MODE);
  return [mode, setSidebarViewMode] as const;
}
