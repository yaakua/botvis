import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-application", () => ({
  nativeApplicationVersion: "1.0.0",
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      extra: { appVariant: "production" },
    },
  },
}));

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  randomUUID: () => "uuid-mock",
  digestStringAsync: async (_alg: string, input: string) => `hash_${input}`,
}));

vi.mock("expo-device", () => ({
  osVersion: "18.4",
  modelName: "iPhone 16 Pro",
  modelId: "iPhone17,1",
  supportedCpuArchitectures: ["arm64"],
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: "18.4" },
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));

import {
  createMobileTelemetryClient,
  DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
  type MobileTelemetryDependencies,
  type MobileTelemetryStorage,
  shouldSendMobileTelemetryPing,
} from "./mobileTelemetry";

function createMemoryStorage(): {
  storage: MobileTelemetryStorage;
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    storage: {
      getItem: async (key) => values.get(key) ?? null,
      setItem: async (key, value) => {
        values.set(key, value);
      },
    },
  };
}

function createTestClient(overrides?: Partial<MobileTelemetryDependencies>): {
  client: ReturnType<typeof createMobileTelemetryClient>;
  values: Map<string, string>;
  fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
} {
  const { storage, values } = createMemoryStorage();
  const fetchSpy = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  const client = createMobileTelemetryClient({
    storage,
    generateUuid: () => "00000000-0000-4000-8000-000000000001",
    sha256Hex: async (raw) => `sha256_${raw}`,
    fetchImpl: fetchSpy,
    now: () => 1_700_000_000_000,
    isDev: false,
    env: {},
    appVersion: "0.1.33",
    appVariant: "production",
    os: "ios",
    osRelease: "18.4",
    arch: "arm64",
    machineKind: "iPhone 16 Pro",
    locale: "zh-CN",
    pingIntervalMs: DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
    ...overrides,
  });
  return { client, values, fetchSpy };
}

describe("mobileTelemetry", () => {
  it("persists a stable installId and avoids duplicate pings within 24 hours", async () => {
    const { client, fetchSpy } = createTestClient();

    expect(await client.sendPingIfDue()).toBe(true);
    expect(await client.sendPingIfDue()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("https://botvis.dev/api/v1/telemetry/ping");
    expect(JSON.parse(String(init?.body))).toEqual({
      installId: "sha256_00000000-0000-4000-8000-000000000001",
      appVersion: "0.1.33",
      channel: "stable",
      mode: "mobile",
      environment: {
        os: "ios",
        osRelease: "18.4",
        arch: "arm64",
        machineKind: "iPhone 16 Pro",
        locale: "zh-CN",
        isWsl: false,
      },
      timestamp: new Date(1_700_000_000_000).toISOString(),
    });
  });

  it("reuses the same installId and pings immediately when appVersion upgrades", async () => {
    const { storage } = createMemoryStorage();
    const fetchSpy = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    let currentTime = 1_700_000_000_000;
    let uuidCounter = 0;

    const baseDeps = {
      storage,
      generateUuid: () => `uuid-${++uuidCounter}`,
      sha256Hex: async (raw: string) => `sha256_${raw}_long_enough`,
      fetchImpl: fetchSpy,
      now: () => currentTime,
      isDev: false,
      env: {},
      appVariant: "production",
      os: "android",
      osRelease: "15",
      arch: "arm64-v8a",
      machineKind: "Pixel 9",
      locale: "en-US",
      pingIntervalMs: DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
    };

    const v1Client = createMobileTelemetryClient({ ...baseDeps, appVersion: "0.1.33" });
    expect(await v1Client.sendPingIfDue()).toBe(true);

    // 10 minutes later, user upgrades to 0.1.34: must ping immediately with the SAME installId.
    currentTime += 10 * 60 * 1000;
    const v2Client = createMobileTelemetryClient({ ...baseDeps, appVersion: "0.1.34" });
    expect(await v2Client.sendPingIfDue()).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const firstBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    const secondBody = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(firstBody.installId).toBe(secondBody.installId);
    expect(firstBody.appVersion).toBe("0.1.33");
    expect(secondBody.appVersion).toBe("0.1.34");
  });

  it("pings again after 24 hours elapse on the same version", async () => {
    let currentTime = 1_700_000_000_000;
    const { client, fetchSpy } = createTestClient({ now: () => currentTime });

    expect(await client.sendPingIfDue()).toBe(true);
    currentTime += DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS - 1;
    expect(await client.sendPingIfDue()).toBe(false);

    currentTime += 1;
    expect(await client.sendPingIfDue()).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("skips pings in dev builds unless EXPO_PUBLIC_BOTVIS_BACKEND_URL is explicitly set", async () => {
    const devDefault = createTestClient({ isDev: true, env: {} });
    expect(await devDefault.client.sendPingIfDue()).toBe(false);
    expect(devDefault.fetchSpy).not.toHaveBeenCalled();

    const devOverride = createTestClient({
      isDev: true,
      env: { EXPO_PUBLIC_BOTVIS_BACKEND_URL: "https://staging.botvis.dev///" },
    });
    expect(await devOverride.client.sendPingIfDue()).toBe(true);
    expect(devOverride.fetchSpy.mock.calls[0]?.[0]).toBe(
      "https://staging.botvis.dev/api/v1/telemetry/ping",
    );
  });

  it("respects EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED=false", async () => {
    const { client, fetchSpy } = createTestClient({
      env: { EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED: "false" },
    });
    expect(await client.sendPingIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not update last-ping timestamp when the network request fails", async () => {
    const { storage } = createMemoryStorage();
    let shouldFail = true;
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      if (shouldFail) return new Response("error", { status: 500 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const client = createMobileTelemetryClient({
      storage,
      generateUuid: () => "uuid-retry-test",
      sha256Hex: async (raw) => `sha256_${raw}`,
      fetchImpl: fetchSpy,
      now: () => 1_700_000_000_000,
      isDev: false,
      env: {},
      appVersion: "0.1.33",
      appVariant: "production",
      os: "ios",
      osRelease: "18.4",
      arch: "arm64",
      machineKind: "iPhone 16 Pro",
      locale: "zh-CN",
      pingIntervalMs: DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
    });

    expect(await client.sendPingIfDue()).toBe(false);
    shouldFail = false;
    expect(await client.sendPingIfDue()).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("evaluates shouldSendMobileTelemetryPing edge cases accurately", () => {
    expect(shouldSendMobileTelemetryPing(null, "1.0.0", 1000, 100)).toBe(true);
    expect(
      shouldSendMobileTelemetryPing(
        { lastPingAtMs: 950, lastAppVersion: "1.0.0" },
        "1.0.0",
        1000,
        100,
      ),
    ).toBe(false);
    expect(
      shouldSendMobileTelemetryPing(
        { lastPingAtMs: 950, lastAppVersion: "1.0.0" },
        "1.0.1",
        1000,
        100,
      ),
    ).toBe(true);
    expect(
      shouldSendMobileTelemetryPing(
        { lastPingAtMs: 900, lastAppVersion: "1.0.0" },
        "1.0.0",
        1000,
        100,
      ),
    ).toBe(true);
  });

  it("suppresses default telemetry pings on China Android builds unless explicitly opted in", async () => {
    const { client, fetchSpy } = createTestClient({
      os: "android",
      isChinaAndroid: true,
      env: {},
    });
    expect(await client.sendPingIfDue()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
