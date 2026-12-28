import * as Application from "expo-application";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react-native";
import { AppState, Linking, Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { isChinaAndroidBuild } from "../compliance/cnCompliance";
import { m } from "../../i18n/messages";
import { whenProtectedDataAvailable } from "../../lib/protectedData";
import { appAtomRegistry } from "../../state/atom-registry";

export const MOBILE_NATIVE_MANIFEST_URL = "https://downloads.botvis.dev/mobile/latest.json";
export const FALLBACK_RELEASE_MANIFEST_URL = "https://downloads.botvis.dev/latest.json";
export const IOS_APP_STORE_ID = "6844818601";
export const IOS_BUNDLE_ID = "dev.botvis.mobile";
export const ANDROID_PACKAGE_NAME = "dev.botvis.mobile";
export const IOS_APP_STORE_URL = `https://apps.apple.com/app/botvis/id${IOS_APP_STORE_ID}`;
export const IOS_ITUNES_LOOKUP_URL = `https://itunes.apple.com/lookup?id=${IOS_APP_STORE_ID}`;
export const GOOGLE_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE_NAME}`;
export const MOBILE_RELEASES_PAGE_URL = "https://botvis.dev/changelog";

const DISMISSED_VERSION_STORAGE_KEY = "botvis.native-update-dismissed.v1";
const AUTO_RECHECK_AFTER_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "downloads.botvis.dev",
  "botvis.dev",
  "github.com",
  "apps.apple.com",
  "itunes.apple.com",
  "testflight.apple.com",
  "play.google.com",
]);

export type NativeAppPlatform = "android" | "ios";
export type NativeAppUpdateStatus = "idle" | "checking" | "current" | "available" | "failed";

export interface NativeAppUpdateInfo {
  readonly platform: NativeAppPlatform;
  readonly installedVersion: string;
  readonly latestVersion: string;
  readonly primaryUrl: string;
  readonly fallbackUrl: string | null;
  readonly releaseUrl: string | null;
  readonly mandatory: boolean;
}

export interface NativeAppUpdateState {
  readonly status: NativeAppUpdateStatus;
  readonly available: NativeAppUpdateInfo | null;
  readonly checkedAt: Date | null;
  readonly error: string | null;
}

interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
}

interface ResolvedPlatformRelease {
  readonly version: string;
  readonly primaryUrl: string;
  readonly fallbackUrl: string | null;
  readonly releaseUrl: string | null;
  readonly minSupportedVersion: string | null;
}

export interface AndroidDistributionInput {
  readonly platform?: string;
  readonly extra?: Readonly<Record<string, unknown>> | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function isGooglePlayAndroidBuild(input?: AndroidDistributionInput): boolean {
  const platform = input?.platform ?? Platform.OS;
  if (platform !== "android") return false;

  const extra =
    input && "extra" in input
      ? input.extra
      : (Constants.expoConfig?.extra as Readonly<Record<string, unknown>> | null | undefined);
  if (extra?.androidDistribution === "play") return true;

  const env = input?.env ?? process.env;
  const raw = (env.EXPO_PUBLIC_BOTVIS_ANDROID_DISTRIBUTION ?? env.BOTVIS_ANDROID_DISTRIBUTION)
    ?.trim()
    .toLowerCase();
  return raw === "play";
}

export interface NativeAppUpdateDependencies {
  readonly platform: string;
  readonly installedVersion: string | null;
  readonly appVariant: string | null;
  readonly isDev: boolean;
  readonly isShowcase: boolean;
  readonly isChinaAndroid?: boolean;
  readonly isGooglePlayAndroid?: boolean;
  readonly fetchImpl: typeof fetch;
  readonly openUrl: (url: string) => Promise<unknown>;
  readonly getDismissedVersion: () => Promise<string | null>;
  readonly setDismissedVersion: (version: string) => Promise<void>;
  readonly showPrompt: (info: NativeAppUpdateInfo) => Promise<"update" | "later">;
  readonly now: () => number;
}

const INITIAL_STATE: NativeAppUpdateState = {
  status: "idle",
  available: null,
  checkedAt: null,
  error: null,
};

export const nativeAppUpdateAtom = Atom.make<NativeAppUpdateState>(INITIAL_STATE).pipe(
  Atom.withLabel("mobile:native-app-update"),
);

let inFlightCheck: Promise<NativeAppUpdateState> | undefined;
let lastAutoCheckAtMs: number | null = null;
let promptedVersionThisLaunch: string | null = null;
let promptShowing = false;

export function resetNativeAppUpdateStateForTests(): void {
  inFlightCheck = undefined;
  lastAutoCheckAtMs = null;
  promptedVersionThisLaunch = null;
  promptShowing = false;
  appAtomRegistry.set(nativeAppUpdateAtom, INITIAL_STATE);
}

function parseVersion(raw: string | null | undefined): ParsedVersion | null {
  const trimmed = raw?.trim().replace(/^v/i, "");
  if (!trimmed) return null;
  const withoutBuild = trimmed.split("+", 1)[0] ?? "";
  const hyphenIndex = withoutBuild.indexOf("-");
  const core = hyphenIndex === -1 ? withoutBuild : withoutBuild.slice(0, hyphenIndex);
  const prereleaseRaw = hyphenIndex === -1 ? "" : withoutBuild.slice(hyphenIndex + 1);

  const parts = core.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  const numbers = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
  if (numbers.some((num) => !Number.isSafeInteger(num) || num < 0)) return null;

  const prerelease: Array<number | string> = [];
  if (prereleaseRaw) {
    for (const token of prereleaseRaw.split(".")) {
      if (!token) return null;
      prerelease.push(/^\d+$/.test(token) ? Number(token) : token.toLowerCase());
    }
  }

  return {
    major: numbers[0]!,
    minor: numbers[1]!,
    patch: numbers[2] ?? 0,
    prerelease,
  };
}

/**
 * Compares two semver-like app version strings.
 * Returns > 0 if a > b, 0 if equal, < 0 if a < b, or null if either is unparseable.
 */
export function compareNativeVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): number | null {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;

  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;

  const leftHasPre = left.prerelease.length > 0;
  const rightHasPre = right.prerelease.length > 0;
  if (!leftHasPre && !rightHasPre) return 0;
  if (!leftHasPre) return 1;
  if (!rightHasPre) return -1;

  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    if (typeof l === "number" && typeof r === "number") return l - r;
    if (typeof l === "number") return -1;
    if (typeof r === "number") return 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

export function sanitizeTrustedUpdateUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  if (!record) return null;
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function parseMobileNativeManifest(
  raw: unknown,
  platform: NativeAppPlatform,
): ResolvedPlatformRelease | null {
  const root = asRecord(raw);
  const entry = asRecord(root?.[platform]);
  if (!entry) return null;

  const version = readString(entry, "version")?.replace(/^v/i, "") ?? null;
  if (!version || !parseVersion(version)) return null;

  const minSupportedVersion = readString(entry, "minSupportedVersion")?.replace(/^v/i, "") ?? null;
  const releaseUrl = sanitizeTrustedUpdateUrl(entry.releaseUrl);

  if (platform === "android") {
    const primaryUrl =
      sanitizeTrustedUpdateUrl(entry.downloadUrl) ?? sanitizeTrustedUpdateUrl(entry.fallbackUrl);
    if (!primaryUrl) return null;
    const fallbackUrl =
      sanitizeTrustedUpdateUrl(entry.fallbackUrl) ?? releaseUrl ?? MOBILE_RELEASES_PAGE_URL;
    return {
      version,
      primaryUrl,
      fallbackUrl: fallbackUrl === primaryUrl ? releaseUrl : fallbackUrl,
      releaseUrl,
      minSupportedVersion:
        minSupportedVersion && parseVersion(minSupportedVersion) ? minSupportedVersion : null,
    };
  }

  const primaryUrl =
    sanitizeTrustedUpdateUrl(entry.appStoreUrl) ??
    sanitizeTrustedUpdateUrl(entry.testflightUrl) ??
    IOS_APP_STORE_URL;
  const fallbackUrl = sanitizeTrustedUpdateUrl(entry.testflightUrl) ?? releaseUrl;
  return {
    version,
    primaryUrl,
    fallbackUrl: fallbackUrl === primaryUrl ? null : fallbackUrl,
    releaseUrl,
    minSupportedVersion:
      minSupportedVersion && parseVersion(minSupportedVersion) ? minSupportedVersion : null,
  };
}

/**
 * Fallback parser for `downloads.botvis.dev/latest.json`.
 * Only returns a release when an actual Android APK artifact is present so
 * desktop-only shell releases never trigger false Android update prompts.
 */
export function parseFallbackAndroidReleaseManifest(raw: unknown): ResolvedPlatformRelease | null {
  const root = asRecord(raw);
  const version = readString(root, "version")?.replace(/^v/i, "") ?? null;
  if (!version || !parseVersion(version)) return null;

  const artifacts = asRecord(root?.artifacts);
  const androidArtifact =
    asRecord(artifacts?.["android-universal"]) ?? asRecord(artifacts?.["android-arm64"]);
  if (!androidArtifact) return null;

  const primaryUrl =
    sanitizeTrustedUpdateUrl(androidArtifact.r2Url) ??
    sanitizeTrustedUpdateUrl(androidArtifact.directUrl);
  if (!primaryUrl) return null;

  const releaseUrl = sanitizeTrustedUpdateUrl(root?.releaseUrl);
  const fallbackUrl =
    sanitizeTrustedUpdateUrl(androidArtifact.directUrl) ?? releaseUrl ?? MOBILE_RELEASES_PAGE_URL;

  return {
    version,
    primaryUrl,
    fallbackUrl: fallbackUrl === primaryUrl ? releaseUrl : fallbackUrl,
    releaseUrl,
    minSupportedVersion: null,
  };
}

export function parseItunesLookupResponse(raw: unknown): ResolvedPlatformRelease | null {
  const root = asRecord(raw);
  const results = Array.isArray(root?.results) ? root.results : [];
  const first = asRecord(results[0]);
  if (!first) return null;

  const bundleId = readString(first, "bundleId");
  if (bundleId && bundleId !== IOS_BUNDLE_ID) return null;

  const version = readString(first, "version")?.replace(/^v/i, "") ?? null;
  if (!version || !parseVersion(version)) return null;

  const primaryUrl = sanitizeTrustedUpdateUrl(first.trackViewUrl) ?? IOS_APP_STORE_URL;
  return {
    version,
    primaryUrl,
    fallbackUrl: IOS_APP_STORE_URL === primaryUrl ? null : IOS_APP_STORE_URL,
    releaseUrl: MOBILE_RELEASES_PAGE_URL,
    minSupportedVersion: null,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ readonly status: number; readonly data: unknown }> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : undefined;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (response.status === 404) {
      return { status: 404, data: null };
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data: unknown = await response.json();
    return { status: response.status, data };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function fetchLatestReleaseForPlatform(
  platform: NativeAppPlatform,
  fetchImpl: typeof fetch,
): Promise<ResolvedPlatformRelease | null> {
  if (platform === "android") {
    const mobileManifest = await fetchJsonWithTimeout(MOBILE_NATIVE_MANIFEST_URL, fetchImpl);
    if (mobileManifest.status === 200) {
      const parsed = parseMobileNativeManifest(mobileManifest.data, "android");
      if (parsed) return parsed;
    }
    const fallbackManifest = await fetchJsonWithTimeout(FALLBACK_RELEASE_MANIFEST_URL, fetchImpl);
    if (fallbackManifest.status === 200) {
      return parseFallbackAndroidReleaseManifest(fallbackManifest.data);
    }
    return null;
  }

  const [mobileResult, itunesResult] = await Promise.allSettled([
    fetchJsonWithTimeout(MOBILE_NATIVE_MANIFEST_URL, fetchImpl),
    fetchJsonWithTimeout(IOS_ITUNES_LOOKUP_URL, fetchImpl),
  ]);

  const mobileRelease =
    mobileResult.status === "fulfilled" && mobileResult.value.status === 200
      ? parseMobileNativeManifest(mobileResult.value.data, "ios")
      : null;
  const itunesRelease =
    itunesResult.status === "fulfilled" && itunesResult.value.status === 200
      ? parseItunesLookupResponse(itunesResult.value.data)
      : null;

  if (!mobileRelease && !itunesRelease) {
    if (mobileResult.status === "rejected" && itunesResult.status === "rejected") {
      throw itunesResult.reason;
    }
    return null;
  }
  if (itunesRelease && mobileRelease) {
    const cmp = compareNativeVersions(itunesRelease.version, mobileRelease.version);
    const chosen = cmp !== null && cmp >= 0 ? itunesRelease : mobileRelease;
    return {
      ...chosen,
      minSupportedVersion: mobileRelease.minSupportedVersion,
      releaseUrl: mobileRelease.releaseUrl ?? chosen.releaseUrl,
    };
  }
  return itunesRelease ?? mobileRelease;
}

function getDefaultDependencies(): NativeAppUpdateDependencies {
  const extra = asRecord(Constants.expoConfig?.extra);
  const appVariant = readString(extra, "appVariant");
  return {
    platform: Platform.OS,
    installedVersion: Application.nativeApplicationVersion?.trim() ?? null,
    appVariant,
    isDev: typeof __DEV__ !== "undefined" && __DEV__,
    isShowcase: process.env.EXPO_PUBLIC_SHOWCASE === "1",
    isChinaAndroid: isChinaAndroidBuild(),
    isGooglePlayAndroid: isGooglePlayAndroidBuild(),
    fetchImpl: fetch,
    openUrl: (url) => Linking.openURL(url),
    getDismissedVersion: async () => {
      try {
        await whenProtectedDataAvailable();
        return await SecureStore.getItemAsync(DISMISSED_VERSION_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    setDismissedVersion: async (version) => {
      try {
        await whenProtectedDataAvailable();
        await SecureStore.setItemAsync(DISMISSED_VERSION_STORAGE_KEY, version);
      } catch {
        // Ignore storage errors; in-memory guard still suppresses duplicates this session.
      }
    },
    showPrompt: (info) =>
      new Promise<"update" | "later">((resolve) => {
        const title = m(msg("New app version available"));
        const message =
          info.platform === "ios"
            ? m(
                msg(
                  "Botvis v{latestVersion} is available on the App Store (installed: {installedVersion}). Update from the App Store to get the latest native improvements.",
                  {
                    latestVersion: info.latestVersion,
                    installedVersion: info.installedVersion,
                  },
                ),
              )
            : m(
                msg(
                  "Botvis v{latestVersion} is available (installed: {installedVersion}). Download and install the updated APK to get the latest native improvements.",
                  {
                    latestVersion: info.latestVersion,
                    installedVersion: info.installedVersion,
                  },
                ),
              );
        const primaryActionLabel =
          info.platform === "ios" ? m(msg("Open App Store")) : m(msg("Download APK"));
        Dialog.alert(
          title,
          message,
          [
            { text: m(msg("Later")), style: "cancel", onPress: () => resolve("later") },
            { text: primaryActionLabel, onPress: () => resolve("update") },
          ],
          { cancelable: true, onDismiss: () => resolve("later") },
        );
      }),
    now: () => Date.now(),
  };
}

export function isNativeAppUpdateCheckSupported(
  deps: Pick<
    NativeAppUpdateDependencies,
    | "platform"
    | "installedVersion"
    | "appVariant"
    | "isDev"
    | "isShowcase"
    | "isChinaAndroid"
    | "isGooglePlayAndroid"
  > = getDefaultDependencies(),
): boolean {
  if (deps.platform !== "android" && deps.platform !== "ios") return false;
  if (deps.isDev || deps.isShowcase) return false;
  // Google Play and domestic Chinese Android stores prohibit external APK self-update prompts.
  // Expo JS OTA updates remain enabled independently via app-updates.ts.
  if (deps.platform === "android" && (deps.isChinaAndroid || deps.isGooglePlayAndroid)) {
    return false;
  }
  if (deps.appVariant && deps.appVariant !== "production") return false;
  return parseVersion(deps.installedVersion) !== null;
}

export async function openNativeAppUpdate(
  info: NativeAppUpdateInfo,
  openUrl: (url: string) => Promise<unknown> = (url) => Linking.openURL(url),
): Promise<boolean> {
  const candidates = [info.primaryUrl, info.fallbackUrl, info.releaseUrl].filter(
    (url): url is string => typeof url === "string" && url.length > 0,
  );
  for (const url of candidates) {
    try {
      await openUrl(url);
      return true;
    } catch {
      // Try next fallback URL.
    }
  }
  return false;
}

async function presentNativeUpdatePrompt(
  info: NativeAppUpdateInfo,
  mode: "auto" | "always",
  deps: NativeAppUpdateDependencies,
): Promise<void> {
  if (promptShowing) return;
  if (mode === "auto") {
    if (promptedVersionThisLaunch === info.latestVersion) return;
    const dismissed = await deps.getDismissedVersion();
    if (!info.mandatory && dismissed === info.latestVersion) return;
  }

  promptShowing = true;
  promptedVersionThisLaunch = info.latestVersion;
  try {
    const choice = await deps.showPrompt(info);
    if (choice === "update") {
      const opened = await openNativeAppUpdate(info, deps.openUrl);
      if (!opened) {
        Dialog.alert(m(msg("Could not open the download link.")));
      }
    } else {
      await deps.setDismissedVersion(info.latestVersion);
    }
  } finally {
    promptShowing = false;
  }
}

export interface CheckNativeAppUpdateOptions {
  readonly prompt?: "auto" | "always" | "none";
  readonly force?: boolean;
  readonly dependencies?: Partial<NativeAppUpdateDependencies>;
}

export async function checkForNativeAppUpdate(
  options: CheckNativeAppUpdateOptions = {},
): Promise<NativeAppUpdateState> {
  const deps: NativeAppUpdateDependencies = {
    ...getDefaultDependencies(),
    ...options.dependencies,
  };
  const promptMode = options.prompt ?? "none";

  if (!isNativeAppUpdateCheckSupported(deps)) {
    return appAtomRegistry.get(nativeAppUpdateAtom);
  }

  const nowMs = deps.now();
  if (
    !options.force &&
    lastAutoCheckAtMs !== null &&
    nowMs - lastAutoCheckAtMs < AUTO_RECHECK_AFTER_MS
  ) {
    const existing = appAtomRegistry.get(nativeAppUpdateAtom);
    if (existing.available && promptMode !== "none") {
      await presentNativeUpdatePrompt(existing.available, promptMode, deps);
    }
    return existing;
  }

  if (inFlightCheck) {
    const result = await inFlightCheck;
    if (result.available && promptMode !== "none") {
      await presentNativeUpdatePrompt(result.available, promptMode, deps);
    }
    return result;
  }

  const platform = deps.platform as NativeAppPlatform;
  const installedVersion = deps.installedVersion!.replace(/^v/i, "");
  const previous = appAtomRegistry.get(nativeAppUpdateAtom);
  appAtomRegistry.set(nativeAppUpdateAtom, {
    ...previous,
    status: "checking",
    error: null,
  });

  const run = (async (): Promise<NativeAppUpdateState> => {
    try {
      const latest = await fetchLatestReleaseForPlatform(platform, deps.fetchImpl);
      const checkedAt = new Date(deps.now());
      lastAutoCheckAtMs = deps.now();

      if (latest) {
        const cmp = compareNativeVersions(latest.version, installedVersion);
        if (cmp !== null && cmp > 0) {
          const minCmp = latest.minSupportedVersion
            ? compareNativeVersions(latest.minSupportedVersion, installedVersion)
            : null;
          const info: NativeAppUpdateInfo = {
            platform,
            installedVersion,
            latestVersion: latest.version,
            primaryUrl: latest.primaryUrl,
            fallbackUrl: latest.fallbackUrl,
            releaseUrl: latest.releaseUrl,
            mandatory: minCmp !== null && minCmp > 0,
          };
          const nextState: NativeAppUpdateState = {
            status: "available",
            available: info,
            checkedAt,
            error: null,
          };
          appAtomRegistry.set(nativeAppUpdateAtom, nextState);
          return nextState;
        }
      }

      const nextState: NativeAppUpdateState = {
        status: "current",
        available: null,
        checkedAt,
        error: null,
      };
      appAtomRegistry.set(nativeAppUpdateAtom, nextState);
      return nextState;
    } catch (error) {
      const nextState: NativeAppUpdateState = {
        status: "failed",
        available: previous.available,
        checkedAt: previous.checkedAt,
        error: error instanceof Error ? error.message : String(error),
      };
      appAtomRegistry.set(nativeAppUpdateAtom, nextState);
      return nextState;
    }
  })();

  inFlightCheck = run;
  let finalState: NativeAppUpdateState;
  try {
    finalState = await run;
  } finally {
    if (inFlightCheck === run) {
      inFlightCheck = undefined;
    }
  }

  if (finalState.available && promptMode !== "none") {
    await presentNativeUpdatePrompt(finalState.available, promptMode, deps);
  }
  return finalState;
}

/**
 * App-lifetime native shell update checks: runs once at launch and again
 * when returning to the foreground after a long stay in the background.
 */
export function installNativeAppUpdateChecks(
  dependencies?: Partial<NativeAppUpdateDependencies>,
): () => void {
  const deps: NativeAppUpdateDependencies = {
    ...getDefaultDependencies(),
    ...dependencies,
  };
  if (!isNativeAppUpdateCheckSupported(deps)) return () => undefined;

  void checkForNativeAppUpdate({ prompt: "auto", dependencies });

  let backgroundedAtMs: number | null = null;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      backgroundedAtMs = deps.now();
      return;
    }
    if (state !== "active") return;
    const elapsed = backgroundedAtMs === null ? 0 : deps.now() - backgroundedAtMs;
    backgroundedAtMs = null;
    if (elapsed >= AUTO_RECHECK_AFTER_MS) {
      void checkForNativeAppUpdate({ prompt: "auto", dependencies });
    }
  });
  return () => subscription.remove();
}
