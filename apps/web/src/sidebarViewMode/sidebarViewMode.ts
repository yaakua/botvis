import {
  normalizeCategoryCounts,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";
import { useSyncExternalStore } from "react";

export {
  formatSidebarUnreadCount,
  getSidebarCategoryBadgeTotal,
  resolveSidebarCategoryBadgeDisplay,
  resolveSidebarCategoryBadgeTone,
  type SidebarCategoryBadgeDisplay,
  type SidebarViewBadgeTone,
  type SidebarViewCategoryBadgeCounts,
} from "@t3tools/client-runtime/state/workspace-badges";

export type SidebarViewMode = "bots" | "tasks" | "projects";

export interface SidebarProjectLocateRequest {
  readonly environmentId: string;
  readonly projectId: string;
  readonly nonce: number;
}

export interface SidebarViewUnreadCounts {
  readonly bots: SidebarViewCategoryBadgeCounts;
  readonly projects: SidebarViewCategoryBadgeCounts;
  readonly tasks: SidebarViewCategoryBadgeCounts;
}

export const EMPTY_SIDEBAR_VIEW_CATEGORY_BADGE_COUNTS: SidebarViewCategoryBadgeCounts = {
  pendingApproval: 0,
  running: 0,
  unread: 0,
};

export const EMPTY_SIDEBAR_VIEW_UNREAD_COUNTS: SidebarViewUnreadCounts = {
  bots: EMPTY_SIDEBAR_VIEW_CATEGORY_BADGE_COUNTS,
  projects: EMPTY_SIDEBAR_VIEW_CATEGORY_BADGE_COUNTS,
  tasks: EMPTY_SIDEBAR_VIEW_CATEGORY_BADGE_COUNTS,
};

export const SIDEBAR_VIEW_MODE_STORAGE_KEY = "botvis:sidebar-view-mode";
export const DEFAULT_SIDEBAR_VIEW_MODE: SidebarViewMode = "bots";

const listeners = new Set<() => void>();
const locateListeners = new Set<() => void>();
const unreadListeners = new Set<() => void>();
const inboxPendingListeners = new Set<() => void>();
const feedbackUnreadListeners = new Set<() => void>();
const assetHubEnabledListeners = new Set<() => void>();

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
let sessionCenterProjectLocateHandler:
  | ((target: { readonly environmentId: string; readonly projectId: string }) => boolean)
  | null = null;

export function registerSessionCenterProjectLocateHandler(
  handler:
    | ((target: { readonly environmentId: string; readonly projectId: string }) => boolean)
    | null,
): () => void {
  sessionCenterProjectLocateHandler = handler;
  return () => {
    if (sessionCenterProjectLocateHandler === handler) {
      sessionCenterProjectLocateHandler = null;
    }
  };
}

export function getPendingSidebarProjectLocate(): SidebarProjectLocateRequest | null {
  return pendingProjectLocate;
}

export function requestSidebarProjectLocate(target: {
  readonly environmentId: string;
  readonly projectId: string;
}): void {
  if (sessionCenterProjectLocateHandler?.(target) === true) {
    return;
  }
  pendingProjectLocate = {
    environmentId: target.environmentId,
    projectId: target.projectId,
    nonce: ++nextProjectLocateNonce,
  };
  setSidebarViewMode("projects");
  emitLocate();
}
let unreadCounts: SidebarViewUnreadCounts = EMPTY_SIDEBAR_VIEW_UNREAD_COUNTS;
let inboxPendingCount = 0;
let feedbackUnreadCount = 0;
let assetHubEnabled = true;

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

function emitUnread() {
  for (const listener of unreadListeners) {
    listener();
  }
}

function emitInboxPending() {
  for (const listener of inboxPendingListeners) {
    listener();
  }
}

function emitFeedbackUnread() {
  for (const listener of feedbackUnreadListeners) {
    listener();
  }
}

function categoryCountsEqual(
  a: SidebarViewCategoryBadgeCounts,
  b: SidebarViewCategoryBadgeCounts,
): boolean {
  return (
    a.pendingApproval === b.pendingApproval && a.running === b.running && a.unread === b.unread
  );
}

export function getSidebarViewUnreadCounts(): SidebarViewUnreadCounts {
  return unreadCounts;
}

export function setSidebarViewUnreadCounts(next: SidebarViewUnreadCounts): void {
  const bots = normalizeCategoryCounts(next.bots);
  const projects = normalizeCategoryCounts(next.projects);
  const tasks = normalizeCategoryCounts(next.tasks);
  if (
    categoryCountsEqual(unreadCounts.bots, bots) &&
    categoryCountsEqual(unreadCounts.projects, projects) &&
    categoryCountsEqual(unreadCounts.tasks, tasks)
  ) {
    return;
  }
  unreadCounts = { bots, projects, tasks };
  emitUnread();
}

export function getSidebarInboxPendingCount(): number {
  return inboxPendingCount;
}

export function setSidebarInboxPendingCount(count: number): void {
  const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (inboxPendingCount === normalized) return;
  inboxPendingCount = normalized;
  emitInboxPending();
}

export function getSidebarFeedbackUnreadCount(): number {
  return feedbackUnreadCount;
}

export function setSidebarFeedbackUnreadCount(count: number): void {
  const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (feedbackUnreadCount === normalized) return;
  feedbackUnreadCount = normalized;
  emitFeedbackUnread();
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
  unreadCounts = EMPTY_SIDEBAR_VIEW_UNREAD_COUNTS;
  inboxPendingCount = 0;
  feedbackUnreadCount = 0;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SIDEBAR_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write failures.
    }
  }
  emit();
  emitLocate();
  emitUnread();
  emitInboxPending();
  emitFeedbackUnread();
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

export function subscribeSidebarViewUnreadCounts(listener: () => void): () => void {
  unreadListeners.add(listener);
  return () => {
    unreadListeners.delete(listener);
  };
}

function subscribeInboxPending(listener: () => void): () => void {
  inboxPendingListeners.add(listener);
  return () => {
    inboxPendingListeners.delete(listener);
  };
}

function subscribeFeedbackUnread(listener: () => void): () => void {
  feedbackUnreadListeners.add(listener);
  return () => {
    feedbackUnreadListeners.delete(listener);
  };
}

export function useSidebarViewMode(): readonly [SidebarViewMode, (mode: SidebarViewMode) => void] {
  const mode = useSyncExternalStore(subscribe, getSidebarViewMode, () => DEFAULT_SIDEBAR_VIEW_MODE);
  return [mode, setSidebarViewMode] as const;
}

export function usePendingSidebarProjectLocate(): SidebarProjectLocateRequest | null {
  return useSyncExternalStore(subscribeLocate, getPendingSidebarProjectLocate, () => null);
}

export function useSidebarViewUnreadCounts(): SidebarViewUnreadCounts {
  return useSyncExternalStore(
    subscribeSidebarViewUnreadCounts,
    getSidebarViewUnreadCounts,
    () => EMPTY_SIDEBAR_VIEW_UNREAD_COUNTS,
  );
}

export function useSidebarInboxPendingCount(): number {
  return useSyncExternalStore(subscribeInboxPending, getSidebarInboxPendingCount, () => 0);
}

export function useSidebarFeedbackUnreadCount(): number {
  return useSyncExternalStore(subscribeFeedbackUnread, getSidebarFeedbackUnreadCount, () => 0);
}

function emitAssetHubEnabled() {
  for (const listener of assetHubEnabledListeners) {
    listener();
  }
}

export function getSidebarAssetHubEnabled(): boolean {
  return assetHubEnabled;
}

export function setSidebarAssetHubEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  if (assetHubEnabled === next) return;
  assetHubEnabled = next;
  emitAssetHubEnabled();
}

export function subscribeSidebarAssetHubEnabled(listener: () => void): () => void {
  assetHubEnabledListeners.add(listener);
  return () => {
    assetHubEnabledListeners.delete(listener);
  };
}

export function useSidebarAssetHubEnabled(): boolean {
  return useSyncExternalStore(
    subscribeSidebarAssetHubEnabled,
    getSidebarAssetHubEnabled,
    () => true,
  );
}
