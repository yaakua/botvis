/**
 * Botvis product identity, kept under upstream `UPCOMPUTER_*` symbols so
 * upstream merges stay cheap. Checked by `scripts/check-branding.ts`.
 */

/** User-visible product name. Window titles append a stage label. */
export const UPCOMPUTER_PRODUCT_NAME = "Botvis";

/** macOS bundle id, Windows AppUserModelID and electron-builder `appId`. */
export const UPCOMPUTER_APP_ID = "dev.botvis.desktop";

/** Packaged stable product name; also the macOS keychain and app bundle name. */
export const UPCOMPUTER_DESKTOP_PRODUCT_NAME = "Botvis (Alpha)";
export const UPCOMPUTER_NIGHTLY_DESKTOP_PRODUCT_NAME = "Botvis (Nightly)";

/** Electron profile folders under the OS app-data directory. */
export const UPCOMPUTER_USER_DATA_DIR_NAME = "Botvis";
export const UPCOMPUTER_DEVELOPMENT_USER_DATA_DIR_NAME = "Botvis (Dev)";

export const UPCOMPUTER_PROTOCOL_SCHEME = "botvis";
export const UPCOMPUTER_DEVELOPMENT_PROTOCOL_SCHEME = "botvis-dev";

/** Packaged executable, npm-style package name and electron-updater cache name. */
export const UPCOMPUTER_EXECUTABLE_NAME = "botvis";
export const UPCOMPUTER_PUBLISHER_NAME = "Botvis";

/** Base data directory under the user's home; worktrees use the same name locally. */
export const UPCOMPUTER_HOME_DIRECTORY_NAME = ".botvis";

/** GitHub repository whose releases carry the desktop update feed. */
export const UPCOMPUTER_UPDATE_REPOSITORY = "yaakua/botvis";
export const UPCOMPUTER_SITE_URL = "https://botvis.dev";
/** The hosted web app; prompt links point here so any browser can open them. */
export const UPCOMPUTER_HOSTED_APP_URL = "https://app.botvis.dev";
export const UPCOMPUTER_SUPPORT_EMAIL = "support@botvis.dev";

/**
 * A packaged, opt-in local QA build (`X.Y.Z-localtest.N`). It never shares
 * the Alpha app's state, bundle id or update feed.
 */
export const UPCOMPUTER_LOCAL_TEST_APP_NAME = "Botvis Local Test";
export const UPCOMPUTER_LOCAL_TEST_APP_ID = "dev.botvis.desktop.localtest";
export const UPCOMPUTER_LOCAL_TEST_HOME_DIRECTORY_NAME = ".botvis-local-test";

function isUpcomputerLocalTestVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+-localtest\.\d+$/.test(version);
}

/**
 * A packaged demo build (`X.Y.Z-demo.N`) for showing the app with made-up
 * data. Like the local test build it has its own state, bundle id and no
 * update feed, so it can run next to Alpha and Local Test.
 */
const UPCOMPUTER_DEMO_APP_NAME = "Botvis Demo";
const UPCOMPUTER_DEMO_APP_ID = "dev.botvis.desktop.demo";
const UPCOMPUTER_DEMO_HOME_DIRECTORY_NAME = ".botvis-demo";

function isUpcomputerDemoVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+-demo\.\d+$/.test(version);
}

/**
 * The separate identity of a local build (local test or demo): app and
 * Electron profile name, bundle id and home directory. `undefined` for
 * Alpha, nightly and dev builds, which keep the V1 identity.
 */
export interface UpcomputerLocalBuildIdentity {
  readonly appName: string;
  /** macOS menu bar and app menu name; only the demo drops its suffix, for recordings. */
  readonly menuBarName: string;
  readonly appId: string;
  readonly homeDirectoryName: string;
}

export function resolveUpcomputerLocalBuildIdentity(
  version: string,
): UpcomputerLocalBuildIdentity | undefined {
  if (isUpcomputerLocalTestVersion(version)) {
    return {
      appName: UPCOMPUTER_LOCAL_TEST_APP_NAME,
      menuBarName: UPCOMPUTER_LOCAL_TEST_APP_NAME,
      appId: UPCOMPUTER_LOCAL_TEST_APP_ID,
      homeDirectoryName: UPCOMPUTER_LOCAL_TEST_HOME_DIRECTORY_NAME,
    };
  }
  if (isUpcomputerDemoVersion(version)) {
    return {
      appName: UPCOMPUTER_DEMO_APP_NAME,
      menuBarName: UPCOMPUTER_PRODUCT_NAME,
      appId: UPCOMPUTER_DEMO_APP_ID,
      homeDirectoryName: UPCOMPUTER_DEMO_HOME_DIRECTORY_NAME,
    };
  }
  return undefined;
}

/** What kind of build reports product telemetry, so test traffic can be told from users. */
export type UpcomputerBuildKind = "dev" | "localtest" | "rc" | "nightly" | "stable";

/**
 * Derived from the packaged app version alone. Unpackaged runs are dev builds
 * whatever version their package.json carries; demo builds count as local
 * builds, preview builds as nightly ones, and any other prerelease as an rc.
 */
export function resolveUpcomputerBuildKind(input: {
  readonly packaged: boolean;
  readonly version: string;
}): UpcomputerBuildKind {
  if (!input.packaged) return "dev";
  if (resolveUpcomputerLocalBuildIdentity(input.version)) return "localtest";
  if (/^[^-+]+-(?:nightly|preview)\.\d{8}\.\d+$/.test(input.version)) return "nightly";
  if (/^\d+\.\d+\.\d+$/.test(input.version)) return "stable";
  return "rc";
}
