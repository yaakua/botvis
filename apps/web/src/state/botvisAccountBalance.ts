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

export function getBotvisAccountBalanceSnapshot(
  environmentId: EnvironmentId | null,
): BotvisAccountBalanceSnapshot {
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
  if (!("connected" in rec.account) || typeof rec.account.connected !== "boolean") return null;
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
  const prev = getBotvisAccountBalanceSnapshot(environmentId);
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
    const baseUrl = httpBaseUrl.replace(/\/+$/, "");
    let currentAccount = record.snapshot.account;

    if (!options.force || !currentAccount?.connected) {
      let parsed: BotvisAccountBalanceSummary | null = null;
      try {
        const res = await fetcher(`${baseUrl}${BOTVIS_ACCOUNT_STATE_PATH}`, {
          method: "GET",
          headers: { Accept: "application/json" },
        });
        if (res.ok) parsed = extractAccountFromPayload(await res.json());
      } catch {
        // Keep the last confirmed account when the host is unreachable.
      }
      // A login or logout published while the request was pending takes precedence.
      if (record.snapshot.account !== currentAccount) return record.snapshot.account;
      currentAccount = parsed ?? currentAccount;
      updateRecordSnapshot(environmentId, { account: currentAccount, loaded: true });
    }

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
        const res = await fetcher(`${baseUrl}${BOTVIS_ACCOUNT_WALLET_REFRESH_PATH}`, {
          method: "POST",
          headers: { Accept: "application/json" },
        });
        if (res.ok) {
          const refreshed = extractAccountFromPayload(await res.json().catch(() => null));
          if (record.snapshot.account !== currentAccount) return record.snapshot.account;
          if (refreshed) {
            updateRecordSnapshot(environmentId, {
              account: refreshed,
              loaded: true,
              refreshing: false,
              lastWalletRefreshAt: Date.now(),
            });
          }
        }
      } catch {
        // Keep cached account state when cloud refresh is unreachable or unsupported.
      } finally {
        updateRecordSnapshot(environmentId, { refreshing: false });
      }
    }

    return record.snapshot.account;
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
    () => getBotvisAccountBalanceSnapshot(environmentId),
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
