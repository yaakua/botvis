import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type SessionNavOwnerKind = "project" | "bot";

export type SessionNavEntry =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: string;
      readonly title: string;
      readonly ownerKind: SessionNavOwnerKind;
      readonly ownerLabel: string;
    }
  | {
      readonly kind: "bot";
      readonly botId: string;
      readonly conversationId: string | null;
      readonly title: string;
      readonly ownerKind: "bot";
      readonly ownerLabel: string;
    };

const SESSION_NAV_STORAGE_KEY = "botvis:session-nav-stack.v1";
const MAX_SESSION_NAV_DEPTH = 20;

function sessionNavEntryKey(entry: SessionNavEntry): string {
  if (entry.kind === "bot") {
    return `bot:${entry.botId}:${entry.conversationId ?? ""}`;
  }
  return `thread:${entry.environmentId}:${entry.threadId}`;
}

export function makeThreadSessionNavKey(environmentId: EnvironmentId, threadId: string): string {
  return `thread:${environmentId}:${threadId}`;
}

export function makeBotSessionNavKey(botId: string, conversationId: string | null): string {
  return `bot:${botId}:${conversationId ?? ""}`;
}

/**
 * Pushes the current session onto the drill-down trail before navigating to a child session.
 * - If `destinationKey` is already in the stack, trims back to before that entry (prevents cycles).
 * - If the stack top already matches `origin`, updates its title/owner in place instead of duplicating.
 * - Caps depth at `MAX_SESSION_NAV_DEPTH`.
 */
export function pushSessionNavEntry(
  stack: ReadonlyArray<SessionNavEntry>,
  origin: SessionNavEntry,
  destinationKey?: string | null,
): ReadonlyArray<SessionNavEntry> {
  const originKey = sessionNavEntryKey(origin);
  if (destinationKey && destinationKey === originKey) {
    return stack;
  }

  let next = [...stack];
  if (destinationKey) {
    const existingDestIdx = next.findIndex((item) => sessionNavEntryKey(item) === destinationKey);
    if (existingDestIdx >= 0) {
      return next.slice(0, existingDestIdx);
    }
  }

  const existingOriginIdx = next.findIndex((item) => sessionNavEntryKey(item) === originKey);
  if (existingOriginIdx >= 0) {
    next = next.slice(0, existingOriginIdx);
  }

  next.push(origin);
  if (next.length > MAX_SESSION_NAV_DEPTH) {
    next = next.slice(next.length - MAX_SESSION_NAV_DEPTH);
  }
  return next;
}

/**
 * Pops back to `index` in the stack, returning the target entry and the remaining ancestors before it.
 */
export function popSessionNavAt(
  stack: ReadonlyArray<SessionNavEntry>,
  index: number,
): {
  readonly target: SessionNavEntry | null;
  readonly nextStack: ReadonlyArray<SessionNavEntry>;
} {
  if (index < 0 || index >= stack.length) {
    return { target: null, nextStack: stack };
  }
  const target = stack[index] ?? null;
  return {
    target,
    nextStack: stack.slice(0, index),
  };
}

/**
 * If the currently active session matches an ancestor already in the stack (for example via
 * browser back button or clicking a parent thread link), trims the stack so the current session
 * is never displayed as its own ancestor.
 */
export function trimSessionNavForCurrent(
  stack: ReadonlyArray<SessionNavEntry>,
  currentKey: string | null | undefined,
): ReadonlyArray<SessionNavEntry> {
  if (!currentKey || stack.length === 0) return stack;
  const idx = stack.findIndex((item) => sessionNavEntryKey(item) === currentKey);
  if (idx < 0) return stack;
  return stack.slice(0, idx);
}

function loadInitialStack(): ReadonlyArray<SessionNavEntry> {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(SESSION_NAV_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SessionNavEntry =>
        typeof item === "object" &&
        item !== null &&
        ((item as SessionNavEntry).kind === "bot" || (item as SessionNavEntry).kind === "thread"),
    );
  } catch {
    return [];
  }
}

function persistStack(stack: ReadonlyArray<SessionNavEntry>): void {
  if (typeof window === "undefined") return;
  try {
    if (stack.length === 0) {
      window.sessionStorage.removeItem(SESSION_NAV_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_NAV_STORAGE_KEY, JSON.stringify(stack));
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

let stackState: ReadonlyArray<SessionNavEntry> = loadInitialStack();
const listeners = new Set<() => void>();

function setStackState(next: ReadonlyArray<SessionNavEntry>): void {
  if (next === stackState) return;
  stackState = next;
  persistStack(next);
  for (const listener of listeners) {
    listener();
  }
}

function getSessionNavStack(): ReadonlyArray<SessionNavEntry> {
  return stackState;
}

export function pushSessionNavOrigin(
  origin: SessionNavEntry,
  destinationKey?: string | null,
): void {
  setStackState(pushSessionNavEntry(stackState, origin, destinationKey));
}

export function popSessionNavTo(index: number): SessionNavEntry | null {
  const { target, nextStack } = popSessionNavAt(stackState, index);
  if (!target) return null;
  setStackState(nextStack);
  return target;
}

export function clearSessionNavStack(): void {
  if (stackState.length === 0) return;
  setStackState([]);
}

function subscribeSessionNavStack(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSessionNavStack(): ReadonlyArray<SessionNavEntry> {
  return useSyncExternalStore(subscribeSessionNavStack, getSessionNavStack, getSessionNavStack);
}
