import { createChildThreadApprovalsAtom } from "@t3tools/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  MOBILE_BOUNDED_SNAPSHOT_WINDOW,
  MOBILE_CACHED_THREAD_WINDOW,
  MOBILE_OPEN_THREAD_WINDOW,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@t3tools/client-runtime/state/threads";
import { createSteadyShellAtoms } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import {
  pendingThreadCreationOutcomesAtom,
  selectThreadCreationDetail,
} from "./pending-thread-creation";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";
import { threadOutboxManager } from "./thread-outbox";

export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const olderSettledThreads = createOlderSettledThreadAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
);
export const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime, {
  snapshotWindow: MOBILE_BOUNDED_SNAPSHOT_WINDOW,
  cachedWindow: MOBILE_CACHED_THREAD_WINDOW,
  openWindow: MOBILE_OPEN_THREAD_WINDOW,
});
export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);
export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
});
const steadyShells = createSteadyShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
  shellStateAtom: environmentShell.stateValueAtom,
  rowActionsAtom: threadEnvironment.rowActionsAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
});
/**
 * The threads that lists arrange. Rows wait while their environment synchronizes, so a list
 * changes once when environments connect, not once per environment.
 */
export const steadyShellsHoldingAtom = steadyShells.holdingAtom;
export const steadyNavigationThreadShellsAtom = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: steadyShells.snapshotAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
}).navigationThreadShellsAtom;
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
});

// Long enough for the opened screen to subscribe; its subscription keeps the thread after this.
const OPENING_THREAD_HOLD_MS = 3_000;
// Keep the most recently viewed threads mounted in memory (bounded by MOBILE_OPEN_THREAD_WINDOW
// + BACKGROUND_OPEN_THREAD_WINDOW) so switching back between recent Bots renders on frame 1 (0ms)
// with zero SQLite/host skeleton flash.
const WARM_RECENT_THREADS_LIMIT = 6;

const warmRecentThreads = new Map<string, () => void>();

/**
 * Releases all warm background thread mounts. The currently visible ThreadRouteScreen
 * holds its own React subscription and remains live, while backgrounded threads hand
 * their snapshots off to `idleResumeCaches` so returning to the foreground does not
 * burst-resubscribe up to 6 WebSocket thread streams simultaneously.
 */
export function releaseWarmEnvironmentThreads(): void {
  if (warmRecentThreads.size === 0) return;
  const releases = [...warmRecentThreads.values()];
  warmRecentThreads.clear();
  for (const release of releases) {
    release();
  }
}

export function retainWarmEnvironmentThread(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): void {
  const key = scopedThreadKey(environmentId, threadId);
  const existing = warmRecentThreads.get(key);
  if (existing !== undefined) {
    // Refresh LRU order.
    warmRecentThreads.delete(key);
    warmRecentThreads.set(key, existing);
    return;
  }
  const release = appAtomRegistry.mount(environmentThreads.stateAtom(environmentId, threadId));
  warmRecentThreads.set(key, release);
  while (warmRecentThreads.size > WARM_RECENT_THREADS_LIMIT) {
    const oldest = warmRecentThreads.entries().next().value as [string, () => void] | undefined;
    if (!oldest) break;
    warmRecentThreads.delete(oldest[0]);
    oldest[1]();
  }
}

let activeOpeningHold: {
  readonly key: string;
  readonly release: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
} | null = null;

/**
 * Releases an active pre-open thread hold immediately so navigating back or switching
 * conversations while a thread is still loading interrupts its background fetch at once.
 */
export function cancelOpeningEnvironmentThread(target?: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): void {
  const current = activeOpeningHold;
  if (current === null) return;
  if (
    target !== undefined &&
    current.key !== scopedThreadKey(target.environmentId, target.threadId)
  ) {
    return;
  }
  activeOpeningHold = null;
  clearTimeout(current.timer);
  current.release();
}

/**
 * Starts loading a thread being opened before its screen renders and subscribes, which
 * otherwise waits for navigation to commit.
 */
export function startOpeningEnvironmentThread(environmentId: EnvironmentId, threadId: ThreadId) {
  // A thread whose creation is still queued would load as not found and stay deleted;
  // the opened screen loads it once creation is delivered.
  const key = scopedThreadKey(environmentId, threadId);
  const { detailRef } = selectThreadCreationDetail({
    threadRef: { environmentId, threadId },
    threadKey: key,
    queuedMessagesByThreadKey: appAtomRegistry.get(
      threadOutboxManager.queuedMessagesByThreadKeyAtom,
    ),
    outcomes: appAtomRegistry.get(pendingThreadCreationOutcomesAtom),
  });
  if (detailRef === null) return;
  cancelOpeningEnvironmentThread();
  const release = appAtomRegistry.mount(environmentThreads.stateAtom(environmentId, threadId));
  const hold: NonNullable<typeof activeOpeningHold> = {
    key,
    release,
    timer: setTimeout(() => {
      if (activeOpeningHold === hold) {
        activeOpeningHold = null;
      }
      release();
    }, OPENING_THREAD_HOLD_MS),
  };
  activeOpeningHold = hold;
}

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("mobile-environment-thread:empty"),
);

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retain recently viewed threads in a bounded 6-entry LRU so switching back renders immediately from memory
  useEffect(() => {
    if (environmentId === null || threadId === null) return;
    retainWarmEnvironmentThread(environmentId, threadId);
  }, [environmentId, threadId]);

  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = AsyncResult.getOrElse(
    result,
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  ) as EnvironmentThreadState;
  return state;
}
