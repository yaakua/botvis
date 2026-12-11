import { summarizeThreadAttentionBadge } from "@t3tools/client-runtime/state/thread-attention-badge";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

export interface AppIconBadgeDriver {
  readonly isSupportedPlatform: () => boolean;
  readonly getBadgePermissionGranted: () => Promise<{
    readonly granted: boolean;
    readonly canAskAgain: boolean;
  }>;
  readonly requestBadgePermission: () => Promise<boolean>;
  readonly setBadgeCount: (count: number) => Promise<void>;
  readonly subscribeAppState: (listener: (state: string) => void) => () => void;
}

export function createAppIconBadgeSynchronizer(
  driver: AppIconBadgeDriver,
  options?: { readonly now?: () => string },
) {
  let disposed = false;
  let lastAppliedCount: number | null = null;
  let desiredCount = 0;
  let permissionAsked = false;
  let permissionGranted: boolean | null = null;
  let flushInFlight = false;
  let flushQueued = false;

  const ensurePermission = async (count: number): Promise<boolean> => {
    if (permissionGranted === true) return true;
    try {
      const current = await driver.getBadgePermissionGranted();
      if (current.granted) {
        permissionGranted = true;
        return true;
      }
      if (count > 0 && current.canAskAgain && !permissionAsked) {
        permissionAsked = true;
        const granted = await driver.requestBadgePermission();
        permissionGranted = granted;
        return granted;
      }
      permissionGranted = false;
      return false;
    } catch {
      return false;
    }
  };

  const flush = async (force: boolean): Promise<void> => {
    if (disposed || !driver.isSupportedPlatform()) return;
    if (flushInFlight) {
      flushQueued = true;
      return;
    }
    flushInFlight = true;
    try {
      do {
        flushQueued = false;
        const target = Math.max(0, Math.floor(desiredCount));
        if (!force && lastAppliedCount === target) {
          break;
        }
        const allowed = await ensurePermission(target);
        if (disposed || !allowed) {
          break;
        }
        if (!force && lastAppliedCount === target) {
          break;
        }
        await driver.setBadgeCount(target).catch(() => undefined);
        lastAppliedCount = target;
        force = false;
      } while (flushQueued && !disposed);
    } finally {
      flushInFlight = false;
    }
  };

  return {
    syncThreads(threads: ReadonlyArray<EnvironmentThreadShell>, force = false): Promise<void> {
      const { totalBadgeCount } = summarizeThreadAttentionBadge(threads, {
        now: options?.now?.(),
      });
      desiredCount = totalBadgeCount;
      return flush(force);
    },
    recheckPermissionAndSync(threads: ReadonlyArray<EnvironmentThreadShell>): Promise<void> {
      permissionGranted = null;
      return this.syncThreads(threads, true);
    },
    dispose(): void {
      disposed = true;
    },
  };
}
