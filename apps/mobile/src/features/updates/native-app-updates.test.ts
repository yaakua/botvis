import { AppState } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  checkForNativeAppUpdate,
  compareNativeVersions,
  FALLBACK_RELEASE_MANIFEST_URL,
  GOOGLE_PLAY_STORE_URL,
  installNativeAppUpdateChecks,
  IOS_APP_STORE_URL,
  IOS_ITUNES_LOOKUP_URL,
  isGooglePlayAndroidBuild,
  MOBILE_NATIVE_MANIFEST_URL,
  nativeAppUpdateAtom,
  openNativeAppUpdate,
  parseFallbackAndroidReleaseManifest,
  parseItunesLookupResponse,
  parseMobileNativeManifest,
  resetNativeAppUpdateStateForTests,
  sanitizeTrustedUpdateUrl,
  type NativeAppUpdateDependencies,
} from "./native-app-updates";

vi.mock("expo-application", () => ({
  nativeApplicationVersion: "1.1.7",
  nativeBuildVersion: "1",
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: { appVariant: "production" },
    },
  },
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Linking: {
    openURL: vi.fn(async () => undefined),
  },
  Platform: {
    OS: "android",
  },
}));

vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
}));

vi.mock("../../lib/protectedData", () => ({
  whenProtectedDataAvailable: vi.fn(async () => undefined),
}));

function makeJsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function makeDependencies(
  overrides: Partial<NativeAppUpdateDependencies> = {},
): NativeAppUpdateDependencies {
  return {
    platform: "android",
    installedVersion: "1.1.7",
    appVariant: "production",
    isDev: false,
    isShowcase: false,
    fetchImpl: vi.fn(async () => makeJsonResponse(404, null)),
    openUrl: vi.fn(async () => undefined),
    getDismissedVersion: vi.fn(async () => null),
    setDismissedVersion: vi.fn(async () => undefined),
    showPrompt: vi.fn(async () => "later" as const),
    now: () => 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  resetNativeAppUpdateStateForTests();
  vi.clearAllMocks();
});

describe("compareNativeVersions", () => {
  it("compares semantic versions including multi-digit segments and prereleases", () => {
    expect(compareNativeVersions("1.1.8", "1.1.7")).toBeGreaterThan(0);
    expect(compareNativeVersions("1.10.0", "1.2.9")).toBeGreaterThan(0);
    expect(compareNativeVersions("v1.1.7", "1.1.7")).toBe(0);
    expect(compareNativeVersions("1.1.7", "1.1.8")).toBeLessThan(0);
    expect(compareNativeVersions("1.2.0", "1.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareNativeVersions("1.2.0-beta.2", "1.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareNativeVersions("26.1227.1", "2.0.0")).toBeGreaterThan(0);
    expect(compareNativeVersions("26.1227.1", "1.1.34")).toBeGreaterThan(0);
    expect(compareNativeVersions("26.1227.2", "26.1227.1")).toBeGreaterThan(0);
    expect(compareNativeVersions("26.1001.1", "26.930.1")).toBeGreaterThan(0);
    expect(compareNativeVersions("27.105.1", "26.1231.9")).toBeGreaterThan(0);
    expect(compareNativeVersions("invalid", "1.1.7")).toBeNull();
  });
});

describe("sanitizeTrustedUpdateUrl", () => {
  it("accepts only HTTPS URLs on trusted Botvis, GitHub, and Apple hosts", () => {
    expect(
      sanitizeTrustedUpdateUrl(
        "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
      ),
    ).toBe("https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk");
    expect(sanitizeTrustedUpdateUrl(IOS_APP_STORE_URL)).toBe(IOS_APP_STORE_URL);
    expect(sanitizeTrustedUpdateUrl("http://downloads.botvis.dev/v1.2.0/app.apk")).toBeNull();
    expect(sanitizeTrustedUpdateUrl("https://evil.example.com/app.apk")).toBeNull();
    expect(sanitizeTrustedUpdateUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("manifest parsers", () => {
  it("ignores desktop-only latest.json manifests without an Android artifact", () => {
    expect(
      parseFallbackAndroidReleaseManifest({
        version: "1.1.20",
        releaseUrl: "https://github.com/yaakua/botvis/releases/tag/v1.1.20",
        artifacts: {
          "darwin-arm64": {
            r2Url: "https://downloads.botvis.dev/v1.1.20/Botvis-1.1.20-darwin-arm64.dmg",
          },
        },
      }),
    ).toBeNull();
  });

  it("extracts Android APK URLs from mobile/latest.json and fallback latest.json", () => {
    const mobile = parseMobileNativeManifest(
      {
        schemaVersion: 1,
        android: {
          version: "1.2.0",
          downloadUrl: "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
          fallbackUrl:
            "https://github.com/yaakua/botvis/releases/download/v1.2.0/Botvis-1.2.0-android-universal.apk",
          minSupportedVersion: "1.1.8",
        },
      },
      "android",
    );
    expect(mobile).toEqual({
      version: "1.2.0",
      primaryUrl: "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
      fallbackUrl:
        "https://github.com/yaakua/botvis/releases/download/v1.2.0/Botvis-1.2.0-android-universal.apk",
      releaseUrl: null,
      minSupportedVersion: "1.1.8",
    });

    const fallback = parseFallbackAndroidReleaseManifest({
      version: "1.2.1",
      releaseUrl: "https://github.com/yaakua/botvis/releases/tag/v1.2.1",
      artifacts: {
        "android-universal": {
          r2Url: "https://downloads.botvis.dev/v1.2.1/Botvis-1.2.1-android-universal.apk",
          directUrl:
            "https://github.com/yaakua/botvis/releases/download/v1.2.1/Botvis-1.2.1-android-universal.apk",
        },
      },
    });
    expect(fallback?.version).toBe("1.2.1");
    expect(fallback?.primaryUrl).toBe(
      "https://downloads.botvis.dev/v1.2.1/Botvis-1.2.1-android-universal.apk",
    );
  });

  it("parses iTunes lookup results only when bundleId matches Botvis", () => {
    expect(
      parseItunesLookupResponse({
        resultCount: 1,
        results: [
          {
            bundleId: "dev.botvis.mobile",
            version: "1.2.0",
            trackViewUrl: "https://apps.apple.com/us/app/botvis/id6844818601?uo=4",
          },
        ],
      }),
    ).toMatchObject({
      version: "1.2.0",
      primaryUrl: "https://apps.apple.com/us/app/botvis/id6844818601?uo=4",
    });

    expect(
      parseItunesLookupResponse({
        resultCount: 1,
        results: [{ bundleId: "com.other.app", version: "9.9.9" }],
      }),
    ).toBeNull();
  });
});

describe("checkForNativeAppUpdate", () => {
  it("reports current when mobile/latest.json is 404 and latest.json is desktop-only", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === MOBILE_NATIVE_MANIFEST_URL) return makeJsonResponse(404, null);
      if (url === FALLBACK_RELEASE_MANIFEST_URL) {
        return makeJsonResponse(200, {
          version: "1.1.20",
          artifacts: { "darwin-arm64": { r2Url: "https://downloads.botvis.dev/v1.1.20/app.dmg" } },
        });
      }
      return makeJsonResponse(404, null);
    });
    const deps = makeDependencies({ fetchImpl });

    const state = await checkForNativeAppUpdate({ prompt: "auto", dependencies: deps });
    expect(state.status).toBe("current");
    expect(state.available).toBeNull();
    expect(deps.showPrompt).not.toHaveBeenCalled();
  });

  it("prompts once for a newer Android APK, records dismissal, and re-prompts on manual check", async () => {
    let dismissedVersion: string | null = null;
    let currentTime = 1_700_000_000_000;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === MOBILE_NATIVE_MANIFEST_URL) {
        return makeJsonResponse(200, {
          schemaVersion: 1,
          android: {
            version: "1.2.0",
            downloadUrl: "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
            fallbackUrl: "https://github.com/yaakua/botvis/releases/tag/v1.2.0",
          },
        });
      }
      return makeJsonResponse(404, null);
    });
    const showPrompt = vi.fn(async () => "later" as const);
    const deps = makeDependencies({
      fetchImpl,
      showPrompt,
      getDismissedVersion: async () => dismissedVersion,
      setDismissedVersion: async (version) => {
        dismissedVersion = version;
      },
      now: () => currentTime,
    });

    const first = await checkForNativeAppUpdate({ prompt: "auto", dependencies: deps });
    expect(first.status).toBe("available");
    expect(first.available?.latestVersion).toBe("1.2.0");
    expect(showPrompt).toHaveBeenCalledTimes(1);
    expect(dismissedVersion).toBe("1.2.0");
    expect(appAtomRegistry.get(nativeAppUpdateAtom).available?.latestVersion).toBe("1.2.0");

    // Subsequent auto check after cooldown stays silent for the dismissed version.
    currentTime += 20 * 60 * 1000;
    await checkForNativeAppUpdate({ prompt: "auto", dependencies: deps });
    expect(showPrompt).toHaveBeenCalledTimes(1);

    // Explicit manual check still prompts.
    await checkForNativeAppUpdate({ prompt: "always", force: true, dependencies: deps });
    expect(showPrompt).toHaveBeenCalledTimes(2);
  });

  it("detects newer iOS App Store releases via iTunes Lookup and opens the App Store on accept", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === MOBILE_NATIVE_MANIFEST_URL) return makeJsonResponse(404, null);
      if (url === IOS_ITUNES_LOOKUP_URL) {
        return makeJsonResponse(200, {
          resultCount: 1,
          results: [
            {
              bundleId: "dev.botvis.mobile",
              version: "1.2.0",
              trackViewUrl: "https://apps.apple.com/us/app/botvis/id6844818601?uo=4",
            },
          ],
        });
      }
      return makeJsonResponse(404, null);
    });
    const openUrl = vi.fn(async () => undefined);
    const deps = makeDependencies({
      platform: "ios",
      installedVersion: "1.1.7",
      fetchImpl,
      openUrl,
      showPrompt: vi.fn(async () => "update" as const),
    });

    const state = await checkForNativeAppUpdate({ prompt: "auto", dependencies: deps });
    expect(state.status).toBe("available");
    expect(state.available?.platform).toBe("ios");
    expect(openUrl).toHaveBeenCalledWith("https://apps.apple.com/us/app/botvis/id6844818601?uo=4");
  });

  it("falls back to the secondary download URL when opening the primary URL fails", async () => {
    const openUrl = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("primary unavailable"))
      .mockResolvedValueOnce(undefined);

    const opened = await openNativeAppUpdate(
      {
        platform: "android",
        installedVersion: "1.1.7",
        latestVersion: "1.2.0",
        primaryUrl: "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
        fallbackUrl: "https://github.com/yaakua/botvis/releases/tag/v1.2.0",
        releaseUrl: null,
        mandatory: false,
      },
      openUrl,
    );

    expect(opened).toBe(true);
    expect(openUrl).toHaveBeenNthCalledWith(
      1,
      "https://downloads.botvis.dev/v1.2.0/Botvis-1.2.0-android-universal.apk",
    );
    expect(openUrl).toHaveBeenNthCalledWith(
      2,
      "https://github.com/yaakua/botvis/releases/tag/v1.2.0",
    );
  });
});

describe("installNativeAppUpdateChecks", () => {
  it("checks at launch and again after returning from a long background stay", async () => {
    let listener: ((state: string) => void) | undefined;
    vi.mocked(AppState.addEventListener).mockImplementation((_type, callback) => {
      listener = callback as (state: string) => void;
      return { remove: vi.fn() };
    });

    let currentTime = 1_700_000_000_000;
    const fetchImpl = vi.fn(async () => makeJsonResponse(404, null));
    const dispose = installNativeAppUpdateChecks(
      makeDependencies({
        fetchImpl,
        now: () => currentTime,
      }),
    );

    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledWith(MOBILE_NATIVE_MANIFEST_URL, expect.anything());
    });
    const callsAfterLaunch = fetchImpl.mock.calls.length;

    // Short background stay does not recheck.
    listener?.("background");
    currentTime += 5 * 60 * 1000;
    listener?.("active");
    expect(fetchImpl.mock.calls.length).toBe(callsAfterLaunch);

    // Long background stay triggers a fresh check.
    listener?.("background");
    currentTime += 16 * 60 * 1000;
    listener?.("active");
    await vi.waitFor(() => {
      expect(fetchImpl.mock.calls.length).toBeGreaterThan(callsAfterLaunch);
    });

    dispose();
  });

  it("disables external APK self-update checks on China Android builds", async () => {
    const fetchImpl = vi.fn(async () => makeJsonResponse(200, {}));
    const state = await checkForNativeAppUpdate({
      force: true,
      prompt: "always",
      dependencies: makeDependencies({
        platform: "android",
        isChinaAndroid: true,
        fetchImpl,
      }),
    });
    expect(state.status).toBe("idle");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("disables external APK self-update checks on Google Play Android builds", async () => {
    expect(
      isGooglePlayAndroidBuild({
        platform: "android",
        extra: { androidDistribution: "play" },
        env: {},
      }),
    ).toBe(true);
    expect(
      isGooglePlayAndroidBuild({
        platform: "android",
        extra: {},
        env: { BOTVIS_ANDROID_DISTRIBUTION: "play" },
      }),
    ).toBe(true);
    expect(
      isGooglePlayAndroidBuild({
        platform: "ios",
        extra: { androidDistribution: "play" },
        env: {},
      }),
    ).toBe(false);
    expect(
      isGooglePlayAndroidBuild({
        platform: "android",
        extra: {},
        env: {},
      }),
    ).toBe(false);
    expect(sanitizeTrustedUpdateUrl(GOOGLE_PLAY_STORE_URL)).toBe(GOOGLE_PLAY_STORE_URL);

    const fetchImpl = vi.fn(async () => makeJsonResponse(200, {}));
    const state = await checkForNativeAppUpdate({
      force: true,
      prompt: "always",
      dependencies: makeDependencies({
        platform: "android",
        isGooglePlayAndroid: true,
        fetchImpl,
      }),
    });
    expect(state.status).toBe("idle");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
