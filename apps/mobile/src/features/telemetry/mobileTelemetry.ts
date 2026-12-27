import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";

import { isChinaAndroidBuild } from "../compliance/cnCompliance";

export const DEFAULT_BOTVIS_BACKEND_URL = "https://botvis.dev";
export const DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS = 86_400_000;
const PING_TIMEOUT_MS = 5_000;
const TELEMETRY_INSTALL_ID_KEY = "botvis.telemetry.install-id";
const TELEMETRY_LAST_PING_KEY = "botvis.telemetry.last-ping";
const DISABLED_ENV_VALUES = new Set(["false", "0", "no", "off"]);

export type MobileTelemetryChannel = "stable" | "nightly" | "dev";

export interface MobileTelemetryPingPayload {
  readonly installId: string;
  readonly appVersion: string;
  readonly channel: MobileTelemetryChannel;
  readonly mode: "mobile";
  readonly environment: {
    readonly os: string;
    readonly osRelease: string;
    readonly arch: string;
    readonly machineKind: string;
    readonly locale: string;
    readonly isWsl: false;
  };
  readonly timestamp: string;
}

export interface MobileTelemetryLastPingRecord {
  readonly lastPingAtMs: number;
  readonly lastAppVersion: string;
}

export interface MobileTelemetryStorage {
  readonly getItem: (key: string) => Promise<string | null>;
  readonly setItem: (key: string, value: string) => Promise<void>;
}

export interface MobileTelemetryDependencies {
  readonly storage: MobileTelemetryStorage;
  readonly generateUuid: () => string;
  readonly sha256Hex: (input: string) => Promise<string>;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  readonly isDev: boolean;
  readonly isChinaAndroid?: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly appVersion: string;
  readonly appVariant: string;
  readonly os: string;
  readonly osRelease: string;
  readonly arch: string;
  readonly machineKind: string;
  readonly locale: string;
  readonly pingIntervalMs: number;
}

function normalizeBackendUrl(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function isDisabledEnvFlag(value: string | undefined): boolean {
  return value !== undefined && DISABLED_ENV_VALUES.has(value.trim().toLowerCase());
}

function channelFromAppVariant(variant: string): MobileTelemetryChannel {
  switch (variant.trim().toLowerCase()) {
    case "production":
      return "stable";
    case "preview":
      return "nightly";
    default:
      return "dev";
  }
}

function resolveSystemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || "en";
  } catch {
    return "en";
  }
}

function resolveDefaultAppVersion(): string {
  const configVersion = Constants.expoConfig?.version?.trim();
  if (configVersion) return configVersion;
  const nativeVersion = Application.nativeApplicationVersion?.trim();
  if (nativeVersion) return nativeVersion;
  return "0.0.0";
}

function resolveDefaultAppVariant(): string {
  const extra = Constants.expoConfig?.extra as { readonly appVariant?: unknown } | undefined;
  return typeof extra?.appVariant === "string" && extra.appVariant.trim().length > 0
    ? extra.appVariant.trim()
    : "production";
}

function resolveDefaultArch(): string {
  const firstArch = Device.supportedCpuArchitectures?.[0]?.trim();
  if (firstArch) return firstArch;
  return Platform.OS === "ios" ? "arm64" : "unknown";
}

function resolveDefaultMachineKind(): string {
  const modelName = Device.modelName?.trim();
  if (modelName) return modelName;
  const modelId = Device.modelId?.trim();
  if (modelId) return modelId;
  return Platform.OS;
}

function resolveDefaultOsRelease(): string {
  const osVersion = Device.osVersion?.trim();
  if (osVersion) return osVersion;
  return String(Platform.Version ?? "unknown");
}

function resolveBackendUrl(
  isDev: boolean,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const explicit = env.EXPO_PUBLIC_BOTVIS_BACKEND_URL;
  if (explicit !== undefined) {
    return normalizeBackendUrl(explicit);
  }
  return isDev ? "" : DEFAULT_BOTVIS_BACKEND_URL;
}

function parseLastPingRecord(raw: string | null): MobileTelemetryLastPingRecord | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MobileTelemetryLastPingRecord>;
    if (
      typeof parsed.lastPingAtMs === "number" &&
      Number.isFinite(parsed.lastPingAtMs) &&
      typeof parsed.lastAppVersion === "string" &&
      parsed.lastAppVersion.length > 0
    ) {
      return {
        lastPingAtMs: parsed.lastPingAtMs,
        lastAppVersion: parsed.lastAppVersion,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function shouldSendMobileTelemetryPing(
  lastPing: MobileTelemetryLastPingRecord | null,
  currentAppVersion: string,
  nowMs: number,
  pingIntervalMs: number = DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
): boolean {
  if (lastPing === null) return true;
  if (lastPing.lastAppVersion !== currentAppVersion) return true;
  return nowMs - lastPing.lastPingAtMs >= pingIntervalMs;
}

const defaultSecureStorage: MobileTelemetryStorage = {
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
};

function createDefaultDependencies(): MobileTelemetryDependencies {
  return {
    storage: defaultSecureStorage,
    generateUuid: () => Crypto.randomUUID(),
    sha256Hex: (input) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input),
    fetchImpl: fetch,
    now: () => Date.now(),
    isDev: typeof __DEV__ !== "undefined" ? __DEV__ : false,
    isChinaAndroid: isChinaAndroidBuild(),
    env: {
      EXPO_PUBLIC_BOTVIS_BACKEND_URL: process.env.EXPO_PUBLIC_BOTVIS_BACKEND_URL,
      EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED: process.env.EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED,
    },
    appVersion: resolveDefaultAppVersion(),
    appVariant: resolveDefaultAppVariant(),
    os: Platform.OS,
    osRelease: resolveDefaultOsRelease(),
    arch: resolveDefaultArch(),
    machineKind: resolveDefaultMachineKind(),
    locale: resolveSystemLocale(),
    pingIntervalMs: DEFAULT_MOBILE_TELEMETRY_PING_INTERVAL_MS,
  };
}

export interface MobileTelemetryClient {
  readonly sendPingIfDue: () => Promise<boolean>;
}

export function createMobileTelemetryClient(
  overrides?: Partial<MobileTelemetryDependencies>,
): MobileTelemetryClient {
  const deps: MobileTelemetryDependencies = {
    ...createDefaultDependencies(),
    ...overrides,
  };

  let installIdPromise: Promise<string | null> | null = null;
  let pingInFlight: Promise<boolean> | null = null;

  async function resolveInstallId(): Promise<string | null> {
    if (installIdPromise !== null) return installIdPromise;
    installIdPromise = (async () => {
      try {
        const existing = (await deps.storage.getItem(TELEMETRY_INSTALL_ID_KEY))?.trim();
        if (existing && existing.length >= 8) {
          return existing;
        }
        const hashed = await deps.sha256Hex(deps.generateUuid());
        await deps.storage.setItem(TELEMETRY_INSTALL_ID_KEY, hashed);
        return hashed;
      } catch {
        installIdPromise = null;
        return null;
      }
    })();
    return installIdPromise;
  }

  async function runPingIfDue(): Promise<boolean> {
    if (isDisabledEnvFlag(deps.env.EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED)) {
      return false;
    }
    if (
      deps.isChinaAndroid &&
      deps.env.EXPO_PUBLIC_BOTVIS_TELEMETRY_ENABLED?.trim().toLowerCase() !== "true"
    ) {
      return false;
    }
    const backendUrl = resolveBackendUrl(deps.isDev, deps.env);
    if (!backendUrl) {
      return false;
    }

    const nowMs = deps.now();
    let lastPing: MobileTelemetryLastPingRecord | null = null;
    try {
      lastPing = parseLastPingRecord(await deps.storage.getItem(TELEMETRY_LAST_PING_KEY));
    } catch {
      lastPing = null;
    }

    if (!shouldSendMobileTelemetryPing(lastPing, deps.appVersion, nowMs, deps.pingIntervalMs)) {
      return false;
    }

    const installId = await resolveInstallId();
    if (!installId) {
      return false;
    }

    const payload: MobileTelemetryPingPayload = {
      installId,
      appVersion: deps.appVersion,
      channel: channelFromAppVariant(deps.appVariant),
      mode: "mobile",
      environment: {
        os: deps.os,
        osRelease: deps.osRelease,
        arch: deps.arch,
        machineKind: deps.machineKind,
        locale: deps.locale,
        isWsl: false,
      },
      timestamp: new Date(nowMs).toISOString(),
    };

    const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timeoutId =
      controller !== undefined ? setTimeout(() => controller.abort(), PING_TIMEOUT_MS) : undefined;

    try {
      const response = await deps.fetchImpl(`${backendUrl}/api/v1/telemetry/ping`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        ...(controller !== undefined ? { signal: controller.signal } : {}),
      });
      if (!response.ok) {
        return false;
      }
      const record: MobileTelemetryLastPingRecord = {
        lastPingAtMs: nowMs,
        lastAppVersion: deps.appVersion,
      };
      try {
        await deps.storage.setItem(TELEMETRY_LAST_PING_KEY, JSON.stringify(record));
      } catch {
        // Best-effort throttle persistence; the ping already succeeded.
      }
      return true;
    } catch {
      return false;
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }

  return {
    sendPingIfDue: () => {
      if (pingInFlight !== null) return pingInFlight;
      pingInFlight = runPingIfDue().finally(() => {
        pingInFlight = null;
      });
      return pingInFlight;
    },
  };
}

/**
 * App-lifetime mobile telemetry pings: sends once on launch and again on
 * foreground resume when 24h have elapsed or the app version changed.
 */
export function installMobileTelemetryPings(
  client: MobileTelemetryClient = createMobileTelemetryClient(),
): () => void {
  void client.sendPingIfDue();
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void client.sendPingIfDue();
    }
  });
  return () => subscription.remove();
}
