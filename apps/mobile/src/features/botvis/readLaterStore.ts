import {
  createReadLaterStore,
  type createReadLaterSync,
  extractLatestReplyFromTurnItems,
  parseReadLaterDocument,
  type AnchoredSavedReplyState,
  type ReadLaterSnapshot,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { useExternalStoreWhileVisible } from "../../lib/useExternalStoreWhileVisible";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import {
  loadPersistedBotvisReadLater,
  registerBotvisWorkspaceCacheClearListener,
  registerBotvisWorkspaceDatabaseAttachListener,
  savePersistedBotvisReadLater,
} from "./workspaceDatabaseCache";

export const mobileReadLaterStore = createReadLaterStore({
  save: (doc) => {
    savePersistedBotvisReadLater(doc);
  },
});

let hydrationStarted = false;
function hydrateFromDatabase(): void {
  if (hydrationStarted) return;
  hydrationStarted = true;
  void loadPersistedBotvisReadLater()
    .then((record) => {
      if (!record?.doc) return;
      mobileReadLaterStore.hydrate(parseReadLaterDocument(record.doc));
    })
    .catch(() => {});
}

registerBotvisWorkspaceDatabaseAttachListener(() => {
  hydrateFromDatabase();
});

registerBotvisWorkspaceCacheClearListener((environmentId) => {
  if (environmentId === undefined) {
    mobileReadLaterStore.clearAll();
  }
});

let activeSync: ReturnType<typeof createReadLaterSync> | null = null;
export function bindMobileReadingSync(sync: ReturnType<typeof createReadLaterSync>) {
  activeSync = sync;
  const stop = sync.start();
  return () => {
    stop();
    activeSync = null;
  };
}

export function useMobileReadLaterSnapshot(active = true): ReadLaterSnapshot {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pull host changes when the drawer or quick switcher opens
  useEffect(() => {
    if (active) void activeSync?.refresh();
  }, [active]);
  return useExternalStoreWhileVisible(
    mobileReadLaterStore.subscribe,
    mobileReadLaterStore.getSnapshot,
    active,
  );
}

export function useMobileSavedBookmark(
  threadKey: string | null | undefined,
  active = true,
): SavedReplyBookmark | null {
  const getSnapshot = useCallback(
    () =>
      threadKey
        ? (mobileReadLaterStore.getSnapshot().bookmarksByThreadKey[threadKey] ?? null)
        : null,
    [threadKey],
  );
  return useExternalStoreWhileVisible(mobileReadLaterStore.subscribe, getSnapshot, active);
}

export function useMobileAnchoredSavedView(
  threadKey: string | null | undefined,
): AnchoredSavedReplyState | null {
  const getSnapshot = useCallback(
    () =>
      threadKey
        ? (mobileReadLaterStore.getSnapshot().anchoredByThreadKey[threadKey] ?? null)
        : null,
    [threadKey],
  );
  return useSyncExternalStore(mobileReadLaterStore.subscribe, getSnapshot, getSnapshot);
}

export function useMobileIsVisitWatermarkSuppressed(threadKey: string | null | undefined): boolean {
  const getSnapshot = useCallback(
    () =>
      threadKey
        ? mobileReadLaterStore.getSnapshot().anchoredByThreadKey[threadKey]?.hasNewerReply === true
        : false,
    [threadKey],
  );
  return useSyncExternalStore(mobileReadLaterStore.subscribe, getSnapshot, getSnapshot);
}

const inFlightPreviews = new Set<string>();
const failedPreviewKeys = new Set<string>();

/**
 * Fetches a thread's latest assistant reply read-only via HTTP transcript.
 * Never calls `thread.visit` or `markMobileThreadVisited`.
 */
export function prefetchMobileThreadReplyPreview(
  environmentId: string | null | undefined,
  threadId: string | null | undefined,
): void {
  if (!environmentId || !threadId) return;
  const threadKey = `${environmentId}:${threadId}`;
  const snapshot = mobileReadLaterStore.getSnapshot();
  if (snapshot.previewByThreadKey[threadKey]?.replyText) return;
  if (inFlightPreviews.has(threadKey) || failedPreviewKeys.has(threadKey)) return;
  inFlightPreviews.add(threadKey);

  void runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.threadTranscript,
    {
      environmentId: EnvironmentId.make(environmentId),
      input: { threadId: ThreadId.make(threadId) },
    },
    { reportFailure: false },
  )
    .then((result) => {
      if (AsyncResult.isSuccess(result) && Array.isArray(result.value.items)) {
        const extracted = extractLatestReplyFromTurnItems(result.value.items);
        if (extracted) {
          mobileReadLaterStore.cacheReplyPreview({
            threadKey,
            messageId: extracted.messageId,
            turnId: extracted.turnId,
            promptText: extracted.promptText,
            replyText: extracted.replyText,
            replyAt: extracted.replyAt,
            updatedAt: new Date().toISOString(),
          });
        }
      } else {
        failedPreviewKeys.add(threadKey);
      }
    })
    .catch(() => {
      failedPreviewKeys.add(threadKey);
    })
    .finally(() => {
      inFlightPreviews.delete(threadKey);
    });
}
