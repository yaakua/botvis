import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

type LocateListener = (messageId: string) => void;

const listenersByKey = new Map<string, Set<LocateListener>>();
const pendingByKey = new Map<
  string,
  { readonly messageId: string; readonly requestedAt: number }
>();

const PENDING_TTL_MS = 30_000;

export function requestLocateThreadMessage(threadRef: ScopedThreadRef, messageId: string): void {
  const key = scopedThreadKey(threadRef);
  const trimmed = messageId.trim();
  if (!trimmed) return;
  const listeners = listenersByKey.get(key);
  if (listeners && listeners.size > 0) {
    pendingByKey.delete(key);
    for (const listener of listeners) {
      listener(trimmed);
    }
    return;
  }
  pendingByKey.set(key, { messageId: trimmed, requestedAt: Date.now() });
}

function consumePendingLocateThreadMessage(threadRef: ScopedThreadRef): string | null {
  const key = scopedThreadKey(threadRef);
  const entry = pendingByKey.get(key);
  if (!entry) return null;
  pendingByKey.delete(key);
  if (Date.now() - entry.requestedAt > PENDING_TTL_MS) return null;
  return entry.messageId;
}

export function subscribeLocateThreadMessage(
  threadRef: ScopedThreadRef,
  listener: LocateListener,
): () => void {
  const key = scopedThreadKey(threadRef);
  let set = listenersByKey.get(key);
  if (!set) {
    set = new Set();
    listenersByKey.set(key, set);
  }
  set.add(listener);
  const pending = consumePendingLocateThreadMessage(threadRef);
  if (pending) {
    listener(pending);
  }
  return () => {
    const current = listenersByKey.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByKey.delete(key);
    }
  };
}
