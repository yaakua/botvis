import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __resetBotvisAccountBalanceStoreForTests,
  BOTVIS_ACCOUNT_STATE_PATH,
  BOTVIS_ACCOUNT_WALLET_REFRESH_PATH,
  publishBotvisAccountBalance,
  shouldTriggerLiveWalletRefresh,
  syncBotvisAccountBalance,
  type BotvisAccountBalanceSummary,
} from "./botvisAccountBalance";

const mockFetch = vi.fn<typeof fetch>();

vi.mock("./environmentFetch", () => ({
  createEnvironmentFetch: () => mockFetch,
}));

const envId = EnvironmentId.make("env-balance-test");
const baseUrl = "http://127.0.0.1:3773";

function makeAccount(
  overrides: Partial<BotvisAccountBalanceSummary> = {},
): BotvisAccountBalanceSummary {
  return {
    connected: true,
    authType: "desktop_oauth",
    user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
    wallet: { balanceCredits: 500, frozenCredits: 0, spentTodayCredits: 12 },
    rechargeUrl: "https://botvis.dev/credits",
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  __resetBotvisAccountBalanceStoreForTests();
  mockFetch.mockReset();
  vi.useRealTimers();
});

describe("shouldTriggerLiveWalletRefresh", () => {
  it("evaluates connection, wallet presence, force flag, and cooldown", () => {
    const connected = makeAccount();
    const signedOut = makeAccount({ connected: false, user: null, wallet: null });
    const missingWallet = makeAccount({ wallet: null });

    expect(
      shouldTriggerLiveWalletRefresh({
        account: null,
        lastWalletRefreshAt: 0,
        now: 100_000,
        force: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerLiveWalletRefresh({
        account: signedOut,
        lastWalletRefreshAt: 0,
        now: 100_000,
        force: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerLiveWalletRefresh({
        account: missingWallet,
        lastWalletRefreshAt: 99_500,
        now: 100_000,
        force: false,
        cooldownMs: 15_000,
      }),
    ).toBe(true);
    expect(
      shouldTriggerLiveWalletRefresh({
        account: connected,
        lastWalletRefreshAt: 90_000,
        now: 100_000,
        force: false,
        cooldownMs: 15_000,
      }),
    ).toBe(false);
    expect(
      shouldTriggerLiveWalletRefresh({
        account: connected,
        lastWalletRefreshAt: 90_000,
        now: 100_000,
        force: true,
        cooldownMs: 15_000,
      }),
    ).toBe(true);
    expect(
      shouldTriggerLiveWalletRefresh({
        account: connected,
        lastWalletRefreshAt: 85_000,
        now: 100_000,
        force: false,
        cooldownMs: 15_000,
      }),
    ).toBe(true);
  });
});

describe("syncBotvisAccountBalance", () => {
  it("fetches state then syncs live wallet balance and honors cooldown until forced", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T01:00:00.000Z"));

    const calls: Array<string> = [];
    mockFetch.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
        return jsonResponse({ account: makeAccount({ wallet: null }) });
      }
      if (url.endsWith(BOTVIS_ACCOUNT_WALLET_REFRESH_PATH)) {
        return jsonResponse({ account: makeAccount({ wallet: { balanceCredits: 1840 } }) });
      }
      return new Response("not found", { status: 404 });
    });

    const first = await syncBotvisAccountBalance(envId, `${baseUrl}/`);
    expect(first?.wallet?.balanceCredits).toBe(1840);
    expect(calls).toEqual([
      `GET ${baseUrl}${BOTVIS_ACCOUNT_STATE_PATH}`,
      `POST ${baseUrl}${BOTVIS_ACCOUNT_WALLET_REFRESH_PATH}`,
    ]);

    calls.length = 0;
    mockFetch.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
        return jsonResponse({ account: makeAccount({ wallet: { balanceCredits: 1840 } }) });
      }
      return jsonResponse({ account: makeAccount({ wallet: { balanceCredits: 1790 } }) });
    });

    // Within cooldown: reads state only, does not hammer live wallet refresh.
    const cached = await syncBotvisAccountBalance(envId, baseUrl);
    expect(cached?.wallet?.balanceCredits).toBe(1840);
    expect(calls).toEqual([`GET ${baseUrl}${BOTVIS_ACCOUNT_STATE_PATH}`]);

    // Forced refresh (manual button / periodic timer) skips state and refreshes live wallet directly.
    calls.length = 0;
    const forced = await syncBotvisAccountBalance(envId, baseUrl, { force: true });
    expect(forced?.wallet?.balanceCredits).toBe(1790);
    expect(calls).toEqual([`POST ${baseUrl}${BOTVIS_ACCOUNT_WALLET_REFRESH_PATH}`]);
  });

  it("keeps cached balance when cloud wallet refresh fails and updates when published externally", async () => {
    mockFetch.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
        return jsonResponse({ account: makeAccount({ wallet: { balanceCredits: 920 } }) });
      }
      return jsonResponse({ error: "gateway unavailable" }, 502);
    });

    const result = await syncBotvisAccountBalance(envId, baseUrl);
    expect(result?.wallet?.balanceCredits).toBe(920);

    publishBotvisAccountBalance(envId, makeAccount({ wallet: { balanceCredits: 1420 } }));

    // Cooldown was updated by publishBotvisAccountBalance, so an immediate forced refresh uses the new state if server fails.
    const afterPublish = await syncBotvisAccountBalance(envId, baseUrl, { force: true });
    expect(afterPublish?.wallet?.balanceCredits).toBe(1420);
  });

  it("keeps sign-in and sign-out changes when earlier requests finish late", async () => {
    const signedOut = makeAccount({ connected: false, user: null, wallet: null });
    const signedIn = makeAccount({ wallet: { balanceCredits: -4 } });
    const state = Promise.withResolvers<Response>();
    mockFetch.mockReturnValueOnce(state.promise);
    const loading = syncBotvisAccountBalance(envId, baseUrl);
    publishBotvisAccountBalance(envId, signedIn);
    state.resolve(jsonResponse({ account: signedOut }));
    expect(await loading).toEqual(signedIn);

    const wallet = Promise.withResolvers<Response>();
    mockFetch.mockReturnValueOnce(wallet.promise);
    const refreshing = syncBotvisAccountBalance(envId, baseUrl, { force: true });
    publishBotvisAccountBalance(envId, signedOut);
    wallet.resolve(jsonResponse({ account: signedIn }));
    expect(await refreshing).toEqual(signedOut);
  });

  it("marks snapshot loaded when initial account state fetch fails so UI can show unavailable state", async () => {
    const failedEnvId = EnvironmentId.make("env-botvis-balance-fail");
    mockFetch.mockResolvedValue(new Response("unauthorized", { status: 401 }));

    const result = await syncBotvisAccountBalance(failedEnvId, baseUrl);
    expect(result).toBeNull();
    // Subsequent forced retry should re-attempt GET /account/state instead of short-circuiting.
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ account: makeAccount({ wallet: { balanceCredits: 777 } }) }),
    );
    const retried = await syncBotvisAccountBalance(failedEnvId, baseUrl, { force: true });
    expect(retried?.wallet?.balanceCredits).toBe(777);
  });
});
