import type { SavedReplyBookmark } from "@t3tools/client-runtime/state/read-later";
import { useSyncExternalStore } from "react";

export type QuickPreviewStatusKind = "attention" | "running" | "waiting" | "unread" | "idle";

export interface QuickPreviewTarget {
  readonly itemId: string;
  readonly threadKey: string;
  readonly environmentId: string | null;
  readonly threadId: string | null;
  readonly conversationId: string | null;
  readonly taskId?: string | null | undefined;
  readonly scheduleId?: string | null | undefined;
  readonly occurrenceId?: string | null | undefined;
  readonly title: string;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly status: QuickPreviewStatusKind;
  readonly subtitle?: string | null | undefined;
  readonly lastActivityAt?: string | null | undefined;
  readonly savedBookmark?: SavedReplyBookmark | null | undefined;
  readonly searchQuery?: string | undefined;
}

export interface QuickPreviewState {
  readonly target: QuickPreviewTarget | null;
  readonly queue: ReadonlyArray<QuickPreviewTarget>;
  readonly lastInvokerKey: string | null;
}

let state: QuickPreviewState = {
  target: null,
  queue: [],
  lastInvokerKey: null,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribeQuickPreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getQuickPreviewState(): QuickPreviewState {
  return state;
}

function openQuickPreview(
  target: QuickPreviewTarget,
  queue?: ReadonlyArray<QuickPreviewTarget>,
): void {
  const nextQueue =
    queue && queue.length > 0 ? queue : state.queue.length > 0 ? state.queue : [target];
  const hasTarget = nextQueue.some((entry) => entry.itemId === target.itemId);
  state = {
    target,
    queue: hasTarget ? nextQueue : [target, ...nextQueue],
    lastInvokerKey: state.target === null ? target.itemId : (state.lastInvokerKey ?? target.itemId),
  };
  emit();
}

export function toggleQuickPreview(
  target: QuickPreviewTarget,
  queue?: ReadonlyArray<QuickPreviewTarget>,
): void {
  if (state.target?.itemId === target.itemId) {
    closeQuickPreview();
    return;
  }
  openQuickPreview(target, queue);
}

export function stepQuickPreview(delta: -1 | 1): QuickPreviewTarget | null {
  if (!state.target || state.queue.length === 0) return null;
  const idx = state.queue.findIndex((entry) => entry.itemId === state.target?.itemId);
  if (idx < 0) return null;
  const next = state.queue[idx + delta];
  if (!next) return null;
  state = {
    ...state,
    target: next,
  };
  emit();
  return next;
}

export function syncQuickPreviewQueue(queue: ReadonlyArray<QuickPreviewTarget>): void {
  if (!state.target) {
    if (state.queue === queue) return;
    state = { ...state, queue };
    return;
  }
  // Keep queue in sync without dropping the currently previewed item.
  const hasCurrent = queue.some((entry) => entry.itemId === state.target?.itemId);
  if (!hasCurrent) return;
  const updatedCurrent =
    queue.find((entry) => entry.itemId === state.target?.itemId) ?? state.target;
  state = {
    ...state,
    target: {
      ...state.target,
      status: updatedCurrent.status,
      title: updatedCurrent.title,
      subtitle: updatedCurrent.subtitle,
      lastActivityAt: updatedCurrent.lastActivityAt,
    },
    queue,
  };
  emit();
}

export function closeQuickPreview(): void {
  if (state.target === null) return;
  state = {
    ...state,
    target: null,
  };
  emit();
}

export function useQuickPreviewState(): QuickPreviewState {
  return useSyncExternalStore(subscribeQuickPreview, getQuickPreviewState, getQuickPreviewState);
}
