import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useSyncExternalStore } from "react";

import { subscribeDocumentReturn } from "../lib/documentActivity";
import { createEnvironmentFetch } from "./environmentFetch";
import { useEnvironmentHttpBaseUrl } from "./environments";

export const BOTVIS_ACCOUNT_STATE_PATH = "/api/extensions/botvis.core/account/state";
export const BOTVIS_ACCOUNT_WALLET_REFRESH_PATH =
  "/api/extensions/botvis.core/account/wallet/refresh";

export const BOTVIS_BALANCE_POLL_INTERVAL_MS = 30_000;
const BOTVIS_BALANCE_LIVE_REFRESH_COOLDOWN_MS = 15_000;

export interface BotvisAccountBalanceWallet {
  readonly balanceCredits: number;
  readonly frozenCredits?: number | undefined;
  readonly spentTodayCredits?: number | undefined;
  readonly updatedAt?: string | null | undefined;
}

export interface BotvisAccountBalanceSummary {
  readonly connected: boolean;
  readonly authType: "desktop_oauth" | "personal_api_key" | null;
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly email: string | null;
    readonly avatarUrl: string | null;
  } | null;
  readonly wallet: BotvisAccountBalanceWallet | null;
  readonly rechargeUrl: string;
}

export interface BotvisAccountBalanceSnapshot {
  readonly account: BotvisAccountBalanceSummary | null;
  readonly loaded: boolean;
  readonly refreshing: boolean;
  readonly lastWalletRefreshAt: number;
}

interface EnvironmentBalanceRecord {
  snapshot: BotvisAccountBalanceSnapshot;
  inFlight: Promise<BotvisAccountBalanceSummary | null> | null;
}

const EMPTY_SNAPSHOT: BotvisAccountBalanceSnapshot = Object.freeze({
  account: null,
  loaded: false,
  refreshing: false,
  lastWalletRefreshAt: 0,
});

const records = new Map<string, EnvironmentBalanceRecord>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribeStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getOrCreateRecord(environmentId: string): EnvironmentBalanceRecord {
  const existing = records.get(environmentId);
  if (existing) return existing;
  const created: EnvironmentBalanceRecord = {
    snapshot: EMPTY_SNAPSHOT,
    inFlight: null,
  };
  records.set(environmentId, created);
  return created;
}

function getEnvironmentSnapshot(environmentId: EnvironmentId | null): BotvisAccountBalanceSnapshot {
  if (!environmentId) return EMPTY_SNAPSHOT;
  return records.get(environmentId)?.snapshot ?? EMPTY_SNAPSHOT;
}

function updateRecordSnapshot(
  environmentId: string,
  patch: Partial<BotvisAccountBalanceSnapshot>,
): BotvisAccountBalanceSnapshot {
  const record = getOrCreateRecord(environmentId);
  const prev = record.snapshot;
  const next: BotvisAccountBalanceSnapshot = {
    account: patch.account !== undefined ? patch.account : prev.account,
    loaded: patch.loaded !== undefined ? patch.loaded : prev.loaded,
    refreshing: patch.refreshing !== undefined ? patch.refreshing : prev.refreshing,
    lastWalletRefreshAt:
      patch.lastWalletRefreshAt !== undefined
        ? patch.lastWalletRefreshAt
        : prev.lastWalletRefreshAt,
  };
  if (
    next.account === prev.account &&
    next.loaded === prev.loaded &&
    next.refreshing === prev.refreshing &&
    next.lastWalletRefreshAt === prev.lastWalletRefreshAt
  ) {
    return prev;
  }
  record.snapshot = next;
  notifyListeners();
  return next;
}

function extractAccountFromPayload(json: unknown): BotvisAccountBalanceSummary | null {
  if (!json || typeof json !== "object") return null;
  const rec = json as { account?: unknown };
  if (!rec.account || typeof rec.account !== "object" || Array.isArray(rec.account)) {
    return null;
  }
  return rec.account as BotvisAccountBalanceSummary;
}

export function shouldTriggerLiveWalletRefresh(input: {
  readonly account: BotvisAccountBalanceSummary | null;
  readonly lastWalletRefreshAt: number;
  readonly now: number;
  readonly force: boolean;
  readonly cooldownMs?: number | undefined;
}): boolean {
  if (!input.account?.connected) return false;
  if (input.force) return true;
  if (input.account.wallet === null) return true;
  const cooldownMs = input.cooldownMs ?? BOTVIS_BALANCE_LIVE_REFRESH_COOLDOWN_MS;
  return input.now - input.lastWalletRefreshAt >= cooldownMs;
}

export function publishBotvisAccountBalance(
  environmentId: EnvironmentId | null,
  account: BotvisAccountBalanceSummary | null,
): void {
  if (!environmentId) return;
  const prev = getEnvironmentSnapshot(environmentId);
  updateRecordSnapshot(environmentId, {
    account,
    loaded: account !== null ? true : prev.loaded,
    lastWalletRefreshAt:
      account?.connected && account.wallet ? Date.now() : prev.lastWalletRefreshAt,
  });
}

export interface SyncBotvisAccountBalanceOptions {
  readonly force?: boolean | undefined;
  readonly cooldownMs?: number | undefined;
}

export async function syncBotvisAccountBalance(
  environmentId: EnvironmentId,
  httpBaseUrl: string,
  options: SyncBotvisAccountBalanceOptions = {},
): Promise<BotvisAccountBalanceSummary | null> {
  const record = getOrCreateRecord(environmentId);
  if (record.inFlight) {
    return record.inFlight;
  }

  const run = async (): Promise<BotvisAccountBalanceSummary | null> => {
    const fetcher = createEnvironmentFetch(environmentId);
    let currentAccount = record.snapshot.account;

    // 1. Read local state first unless we already know the user is connected and are doing a forced live sync.
    const shouldFetchState = !options.force || !currentAccount?.connected;
    if (shouldFetchState) {
      try {
        const res = await fetcher(`${httpBaseUrl}${BOTVIS_ACCOUNT_STATE_PATH}`, {
          method: "GET",
          headers: { Accept: "application/json" },
        });
        if (res.ok) {
          const parsed = extractAccountFromPayload(await res.json().catch(() => null));
          if (parsed) {
            currentAccount = parsed;
            updateRecordSnapshot(environmentId, {
              account: parsed,
              loaded: true,
            });
          } else {
            updateRecordSnapshot(environmentId, { loaded: true });
          }
        } else {
          updateRecordSnapshot(environmentId, { loaded: true });
        }
      } catch {
        // Ignore transient errors and keep existing cached snapshot, but mark initial load finished
        // so UI surfaces can show an unavailable/retry state instead of hiding silently.
        updateRecordSnapshot(environmentId, { loaded: true });
      }
    }

    // 2. Refresh live cloud wallet balance when connected and stale, missing, or forced.
    const needsLiveRefresh = shouldTriggerLiveWalletRefresh({
      account: currentAccount,
      lastWalletRefreshAt: record.snapshot.lastWalletRefreshAt,
      now: Date.now(),
      force: options.force === true,
      cooldownMs: options.cooldownMs,
    });

    if (needsLiveRefresh) {
      updateRecordSnapshot(environmentId, { refreshing: true });
      try {
        const res = await fetcher(`${httpBaseUrl}${BOTVIS_ACCOUNT_WALLET_REFRESH_PATH}`, {
          method: "POST",
          headers: { Accept: "application/json" },
        });
        if (res.ok) {
          const refreshed = extractAccountFromPayload(await res.json().catch(() => null));
          if (refreshed) {
            currentAccount = refreshed;
            updateRecordSnapshot(environmentId, {
              account: refreshed,
              loaded: true,
              refreshing: false,
              lastWalletRefreshAt: Date.now(),
            });
            return currentAccount;
          }
        }
      } catch {
        // Keep cached account state when cloud refresh is unreachable or unsupported.
      } finally {
        updateRecordSnapshot(environmentId, { refreshing: false });
      }
    }

    return currentAccount;
  };

  const promise = run().finally(() => {
    if (record.inFlight === promise) {
      record.inFlight = null;
    }
  });
  record.inFlight = promise;
  return promise;
}

export interface UseBotvisAccountBalanceOptions {
  readonly enabled?: boolean | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly cooldownMs?: number | undefined;
}

export interface UseBotvisAccountBalanceResult extends BotvisAccountBalanceSnapshot {
  readonly refresh: () => Promise<BotvisAccountBalanceSummary | null>;
}

export function useBotvisAccountBalance(
  environmentId: EnvironmentId | null,
  options: UseBotvisAccountBalanceOptions = {},
): UseBotvisAccountBalanceResult {
  const enabled = options.enabled ?? true;
  const pollIntervalMs = options.pollIntervalMs ?? BOTVIS_BALANCE_POLL_INTERVAL_MS;
  const cooldownMs = options.cooldownMs ?? BOTVIS_BALANCE_LIVE_REFRESH_COOLDOWN_MS;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId) ?? "";

  const snapshot = useSyncExternalStore(
    subscribeStore,
    () => getEnvironmentSnapshot(environmentId),
    () => EMPTY_SNAPSHOT,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls live Botvis wallet balance on an interval and visibility return while mounted
  useEffect(() => {
    if (!enabled || !environmentId) return;

    void syncBotvisAccountBalance(environmentId, httpBaseUrl, { cooldownMs });

    const unsubscribeReturn = subscribeDocumentReturn(() => {
      void syncBotvisAccountBalance(environmentId, httpBaseUrl, { cooldownMs });
    });

    if (pollIntervalMs <= 0) {
      return () => {
        unsubscribeReturn();
      };
    }

    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      void syncBotvisAccountBalance(environmentId, httpBaseUrl, { force: true });
    }, pollIntervalMs);

    return () => {
      unsubscribeReturn();
      window.clearInterval(timer);
    };
  }, [cooldownMs, enabled, environmentId, httpBaseUrl, pollIntervalMs]);

  const refresh = () => {
    if (!environmentId) return Promise.resolve(null);
    return syncBotvisAccountBalance(environmentId, httpBaseUrl, { force: true });
  };

  return {
    ...snapshot,
    refresh,
  };
}

export function __resetBotvisAccountBalanceStoreForTests(): void {
  records.clear();
  notifyListeners();
}
