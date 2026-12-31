import {
  createReadLaterStore,
  extractLatestReplyFromTurnItems,
  parseReadLaterDocument,
  type AnchoredSavedReplyState,
  type ReadLaterSnapshot,
  type SavedReplyBookmark,
} from "@t3tools/client-runtime/state/read-later";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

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

export function useMobileReadLaterSnapshot(active = true): ReadLaterSnapshot {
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
  const snapshot = useMobileReadLaterSnapshot(active);
  return threadKey ? (snapshot.bookmarksByThreadKey[threadKey] ?? null) : null;
}

export function useMobileAnchoredSavedView(
  threadKey: string | null | undefined,
): AnchoredSavedReplyState | null {
  const snapshot = useMobileReadLaterSnapshot(true);
  return threadKey ? (snapshot.anchoredByThreadKey[threadKey] ?? null) : null;
}

export function useMobileIsVisitWatermarkSuppressed(threadKey: string | null | undefined): boolean {
  const snapshot = useMobileReadLaterSnapshot(true);
  if (!threadKey) return false;
  return snapshot.anchoredByThreadKey[threadKey]?.hasNewerReply === true;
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
