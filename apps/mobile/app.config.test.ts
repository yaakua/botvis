import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () =>
    Object.fromEntries(
      [
        ["APP_VARIANT", process.env.APP_VARIANT],
        ["BOTVIS_APPLE_TEAM_ID", process.env.BOTVIS_APPLE_TEAM_ID],
        ["BOTVIS_EAS_PROJECT_ID", process.env.BOTVIS_EAS_PROJECT_ID],
        ["BOTVIS_EAS_OWNER", process.env.BOTVIS_EAS_OWNER],
        ["T3CODE_RELAY_URL", process.env.T3CODE_RELAY_URL],
        ["T3CODE_MOBILE_UPDATES_URL", process.env.T3CODE_MOBILE_UPDATES_URL],
      ].filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "Botvis", "botvis", "dev.botvis.mobile", "./assets/ios-splash-icon-prod.png"],
  [
    "development",
    "Botvis Dev",
    "botvis-dev",
    "dev.botvis.mobile.dev",
    "./assets/ios-splash-icon-dev.png",
  ],
  [
    "preview",
    "Botvis Preview",
    "botvis-preview",
    "dev.botvis.mobile.preview",
    "./assets/ios-splash-icon-nightly.png",
  ],
  ["production", "Botvis", "botvis", "dev.botvis.mobile", "./assets/ios-splash-icon-prod.png"],
])(
  "keeps the Botvis branding and identifiers for APP_VARIANT=%j",
  async (value, appName, scheme, identifier, expectedSplashIcon) => {
    const config = await loadConfig(value);
    expect(config.name).toBe(appName);
    expect(config.scheme).toBe(scheme);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.ios?.associatedDomains).toContain("applinks:app.botvis.dev");
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host: "app.botvis.dev", pathPrefix: "/threads/" },
    ]);
    const splashPlugin = config.plugins?.find(
      (
        plugin,
      ): plugin is [string, { image?: string; imageWidth?: number; dark?: { image?: string } }] =>
        Array.isArray(plugin) && plugin[0] === "expo-splash-screen",
    );
    expect(splashPlugin?.[1]?.image).toBe(expectedSplashIcon);
    expect(splashPlugin?.[1]?.dark?.image).toBe(expectedSplashIcon);
    expect(splashPlugin?.[1]?.imageWidth).toBe(120);
    expect(config.owner).toBeUndefined();
    expect(config.ios?.appleTeamId).toBeUndefined();
    expect(config.updates?.enabled).toBe(false);
    expect(config.updates?.url).toBeUndefined();
    expect((config.extra as { eas?: { projectId?: string } })?.eas?.projectId).toBe(
      "botvis-standalone-observe-disabled",
    );
  },
);

it("reads optional Apple Team ID and EAS settings from BOTVIS_* env vars", async () => {
  vi.stubEnv("BOTVIS_APPLE_TEAM_ID", "TEAM123456");
  vi.stubEnv("BOTVIS_EAS_PROJECT_ID", "00000000-0000-0000-0000-000000000000");
  vi.stubEnv("BOTVIS_EAS_OWNER", "botvis-org");

  const config = await loadConfig("production");
  expect(config.ios?.appleTeamId).toBe("TEAM123456");
  expect(config.owner).toBe("botvis-org");
  expect(config.updates?.enabled).toBe(true);
  expect(config.updates?.url).toBe("https://u.expo.dev/00000000-0000-0000-0000-000000000000");
  expect((config.extra as { eas?: { projectId?: string } })?.eas?.projectId).toBe(
    "00000000-0000-0000-0000-000000000000",
  );
  expect(config.plugins).toContain("./plugins/withDynamicUpdatesUrl.cjs");
});

it("enables relay-hosted OTA updates when T3CODE_RELAY_URL is configured", async () => {
  vi.stubEnv("T3CODE_RELAY_URL", "https://botvis.youidian.com");

  const config = await loadConfig("production");
  expect(config.updates?.enabled).toBe(true);
  expect(config.updates?.url).toBe("https://botvis.youidian.com/v1/mobile/updates/manifest");
  expect(config.plugins).toContain("./plugins/withDynamicUpdatesUrl.cjs");
});

it("declares Simplified Chinese and English iOS InfoPlist localizations for App Store and iOS Settings", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.infoPlist?.CFBundleAllowMixedLocalizations).toBe(true);
  expect(config.ios?.infoPlist?.CFBundleLocalizations).toEqual(
    expect.arrayContaining(["en", "zh-Hans"]),
  );
  expect(config.locales).toEqual({
    en: "./locales/en.json",
    "zh-Hans": "./locales/zh-Hans.json",
  });
});

it("enables China Android compliance config, strips Google push/referrer perms, and sets versionCode when BOTVIS_ANDROID_CN=1", async () => {
  vi.stubEnv("BOTVIS_ANDROID_CN", "1");
  const config = await loadConfig("production");
  expect(config.android?.allowBackup).toBe(false);
  expect(config.android?.versionCode).toBe(2);
  expect(config.android?.blockedPermissions).toEqual(
    expect.arrayContaining([
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "com.google.android.c2dm.permission.RECEIVE",
      "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
    ]),
  );
  expect(config.plugins).toContain("./plugins/withChinaRelease.cjs");
  expect((config.extra as { androidCnBuild?: boolean })?.androidCnBuild).toBe(true);
});
