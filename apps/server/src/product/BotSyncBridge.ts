import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

export interface ExternalBotSnapshotEntry {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly enabled: boolean;
  readonly role: string;
  readonly instructions: string;
  readonly provider: string;
  readonly model: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly allowedProjectIds: ReadonlyArray<string>;
}

export type ExternalBotSyncListener = (
  bots: ReadonlyArray<ExternalBotSnapshotEntry>,
) => void;

let latestExternalBotsSnapshot: ReadonlyArray<ExternalBotSnapshotEntry> | null = null;
const externalBotSyncListeners = new Set<ExternalBotSyncListener>();

/**
 * Publishes the latest snapshot of tasks-server bots to any registered consumer
 * (such as Botvis control plane). Safe to call in any startup order; listeners
 * that register later immediately receive the latest snapshot.
 */
export function publishExternalBotsSnapshot(
  bots: ReadonlyArray<ExternalBotSnapshotEntry>,
): void {
  latestExternalBotsSnapshot = bots;
  for (const listener of externalBotSyncListeners) {
    try {
      listener(bots);
    } catch {
      // Never allow one subscriber failure to break bot persistence or other subscribers.
    }
  }
}

/**
 * Registers a scoped listener for tasks-server bot snapshots. Immediately replays
 * the latest snapshot if one has already been published, and unsubscribes on scope exit.
 */
export function registerExternalBotSyncListener(
  listener: ExternalBotSyncListener,
): Effect.Effect<void, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => {
      externalBotSyncListeners.add(listener);
      if (latestExternalBotsSnapshot !== null) {
        try {
          listener(latestExternalBotsSnapshot);
        } catch {
          // Best-effort initial replay.
        }
      }
    }),
    () =>
      Effect.sync(() => {
        externalBotSyncListeners.delete(listener);
      }),
  );
}
