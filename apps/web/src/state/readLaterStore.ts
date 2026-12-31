import {
  createReadLaterStore,
  parseReadLaterDocument,
  type ReadLaterPersistedDocument,
  type ReadLaterSnapshot,
  type SavedReplyBookmark,
  type AnchoredSavedReplyState,
} from "@t3tools/client-runtime/state/read-later";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "botvis:read-later:v1";
const SAVE_DEBOUNCE_MS = 250;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDoc: ReadLaterPersistedDocument | null = null;

function readPersistedDoc(): ReadLaterPersistedDocument | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parseReadLaterDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function flushPersist(doc: ReadLaterPersistedDocument): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

function schedulePersist(doc: ReadLaterPersistedDocument): void {
  pendingDoc = doc;
  if (typeof window === "undefined") return;
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (pendingDoc) {
      const toWrite = pendingDoc;
      pendingDoc = null;
      flushPersist(toWrite);
    }
  }, SAVE_DEBOUNCE_MS);
}

export const webReadLaterStore = createReadLaterStore({
  load: readPersistedDoc,
  save: schedulePersist,
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = parseReadLaterDocument(JSON.parse(event.newValue));
      webReadLaterStore.hydrate(parsed);
    } catch {
      // Ignore malformed cross-tab payloads.
    }
  });
  window.addEventListener("pagehide", () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (pendingDoc) {
      const toWrite = pendingDoc;
      pendingDoc = null;
      flushPersist(toWrite);
    }
  });
}

export function useReadLaterSnapshot(): ReadLaterSnapshot {
  return useSyncExternalStore(
    webReadLaterStore.subscribe,
    webReadLaterStore.getSnapshot,
    webReadLaterStore.getSnapshot,
  );
}

export function useSavedBookmark(threadKey: string | null | undefined): SavedReplyBookmark | null {
  const snapshot = useReadLaterSnapshot();
  return threadKey ? (snapshot.bookmarksByThreadKey[threadKey] ?? null) : null;
}

export function useAnchoredSavedView(
  threadKey: string | null | undefined,
): AnchoredSavedReplyState | null {
  const snapshot = useReadLaterSnapshot();
  return threadKey ? (snapshot.anchoredByThreadKey[threadKey] ?? null) : null;
}

export function useIsVisitWatermarkSuppressed(threadKey: string | null | undefined): boolean {
  const snapshot = useReadLaterSnapshot();
  if (!threadKey) return false;
  return snapshot.anchoredByThreadKey[threadKey]?.hasNewerReply === true;
}
