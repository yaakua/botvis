import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts";

import {
  canCheckForUpdate,
  formatDesktopUpdateDownloadDetail,
  formatDesktopUpdateInstallDetail,
  isDesktopUpdateButtonDisabled,
  isDesktopUpdateCheckBusy,
  isDesktopUpdateDirectInstallerUrl,
  isDesktopUpdateManualOnly,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateManualDownloadUrl,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  resolveDesktopInstallOutcome,
  resolveDesktopUpdateButtonAction,
  shouldShowDesktopUpdateManualDownload,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("desktop update button state", () => {
  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("shows the download failure after returning to available", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toBe("Download failed for 1.1.0. Click to retry.");
    expect(getDesktopUpdateButtonTooltip({ ...state, notAppliedVersion: "1.1.0" })).toBe(
      "Update 1.1.0 did not apply. Click to retry.",
    );
  });

  it("never calls a build on the other track up to date", () => {
    // A Stable build whose switch to Nightly did not finish; the updater discards every release.
    const state: DesktopUpdateState = {
      ...baseState,
      status: "up-to-date",
      channel: "nightly",
      currentVersion: "0.1.5",
      checkedAt: "2026-11-18T00:00:00.000Z",
    };
    expect(getDesktopUpdateButtonTooltip(state)).not.toBe("Up to date");
    expect(
      getDesktopUpdateButtonTooltip({ ...state, currentVersion: "0.1.6-nightly.20261118.1" }),
    ).toBe("Up to date");
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });

  it("hides the install action while checking for a newer release", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "checking",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
      downloadPercent: 100,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("none");
  });
});

describe("desktop update UI helpers", () => {
  it("builds official bilingual botvis.dev changelog URLs for English and Chinese locales", () => {
    expect(getDesktopUpdateReleaseHistoryUrl()).toBe("https://botvis.dev/changelog");
    expect(getDesktopUpdateReleaseHistoryUrl("en-US")).toBe("https://botvis.dev/changelog");
    expect(getDesktopUpdateReleaseHistoryUrl("zh-CN")).toBe("https://botvis.dev/zh/changelog");
    expect(getDesktopUpdateReleaseUrl("1.2.3")).toBe("https://botvis.dev/changelog#v1.2.3");
    expect(getDesktopUpdateReleaseUrl("v1.2.3", "zh-CN")).toBe(
      "https://botvis.dev/zh/changelog#v1.2.3",
    );
    expect(getDesktopUpdateReleaseUrl(null)).toBeNull();
  });

  it("resolves manual download URLs from updater state or platform fallback", () => {
    expect(
      getDesktopUpdateManualDownloadUrl(
        {
          ...baseState,
          availableVersion: "2.0.11",
          downloadUrl: "https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-arm64.dmg",
        },
        "darwin",
      ),
    ).toBe("https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-arm64.dmg");

    expect(
      getDesktopUpdateManualDownloadUrl(
        { ...baseState, availableVersion: "v2.0.11", hostArch: "arm64", appArch: "x64" },
        "darwin",
      ),
    ).toBe("https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-arm64.dmg");

    expect(
      getDesktopUpdateManualDownloadUrl(
        { ...baseState, availableVersion: "2.0.11", hostArch: "x64", appArch: "x64" },
        "darwin",
      ),
    ).toBe("https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-x64.dmg");

    expect(
      getDesktopUpdateManualDownloadUrl({ ...baseState, availableVersion: "2.0.11" }, "win32"),
    ).toBe("https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-win32-x64-setup.exe");

    expect(
      getDesktopUpdateManualDownloadUrl(
        {
          ...baseState,
          availableVersion: "27.102.3",
          downloadUrl: "https://botvis.dev/changelog#v27.102.3",
        },
        "win32",
      ),
    ).toBe("https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe");

    expect(
      getDesktopUpdateManualDownloadUrl({ ...baseState, availableVersion: "2.0.11" }, "linux"),
    ).toBe("https://github.com/yaakua/botvis/releases/tag/v2.0.11");

    expect(getDesktopUpdateManualDownloadUrl(null, "darwin")).toBe("https://botvis.dev/download/");
  });

  it("shows manual download only on failures or when no direct installer artifact exists", () => {
    expect(
      isDesktopUpdateDirectInstallerUrl(
        "https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe",
      ),
    ).toBe(true);
    expect(isDesktopUpdateDirectInstallerUrl("https://botvis.dev/changelog#v27.102.3")).toBe(false);

    const normalAvailable: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "27.102.3",
      downloadUrl: "https://downloads.botvis.dev/v27.102.3/Botvis-27.102.3-win32-x64-setup.exe",
    };
    expect(isDesktopUpdateManualOnly(normalAvailable)).toBe(false);
    expect(shouldShowDesktopUpdateManualDownload(normalAvailable)).toBe(false);
    expect(
      shouldShowDesktopUpdateManualDownload({ ...normalAvailable, status: "downloading" }),
    ).toBe(false);

    const failedDownload: DesktopUpdateState = {
      ...normalAvailable,
      errorContext: "download",
      message: "network timeout",
      canRetry: true,
    };
    expect(shouldShowDesktopUpdateManualDownload(failedDownload)).toBe(true);
    expect(
      shouldShowDesktopUpdateManualDownload({
        ...baseState,
        status: "error",
        errorContext: "check",
      }),
    ).toBe(true);

    const manualOnly: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "27.102.3",
      downloadUrl: "https://botvis.dev/changelog#v27.102.3",
    };
    expect(isDesktopUpdateManualOnly(manualOnly)).toBe(true);
    expect(shouldShowDesktopUpdateManualDownload(manualOnly)).toBe(true);
  });
});

describe("canCheckForUpdate", () => {
  it("returns true once an update has been downloaded so newer releases can be found", () => {
    expect(
      canCheckForUpdate({
        ...baseState,
        status: "downloaded",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
      }),
    ).toBe(true);
  });
});

describe("isDesktopUpdateCheckBusy", () => {
  it("treats checking, downloading, and installing as busy rather than an updater failure", () => {
    expect(isDesktopUpdateCheckBusy({ status: "checking" })).toBe(true);
    expect(isDesktopUpdateCheckBusy({ status: "downloading" })).toBe(true);
    expect(isDesktopUpdateCheckBusy({ status: "downloaded", installing: true })).toBe(true);
    expect(isDesktopUpdateCheckBusy({ status: "error" })).toBe(false);
    expect(isDesktopUpdateCheckBusy({ status: "disabled" })).toBe(false);
  });

  it("disables update actions and shows installing tooltip while installing", () => {
    const installingState: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.25",
      downloadedVersion: "1.1.25",
      installing: true,
    };
    expect(isDesktopUpdateButtonDisabled(installingState)).toBe(true);
    expect(canCheckForUpdate(installingState)).toBe(false);
    expect(getDesktopUpdateButtonTooltip(installingState)).toBe(
      "Installing update 1.1.25… Botvis will restart automatically.",
    );

    expect(
      formatDesktopUpdateInstallDetail({ installPhase: "extracting", installPercent: 64.4 }),
    ).toBe("Extracting new version… · 64%");
    expect(
      getDesktopUpdateButtonTooltip({
        ...installingState,
        installPhase: "extracting",
        installPercent: 64,
      }),
    ).toBe("Installing update 1.1.25 (Extracting new version… · 64%)");
  });
});

describe("resolveDesktopInstallOutcome", () => {
  it("treats an already-installing state as accepted instead of showing a downloaded reminder", () => {
    expect(
      resolveDesktopInstallOutcome({
        accepted: false,
        completed: false,
        state: {
          ...baseState,
          status: "downloaded",
          downloadedVersion: "1.1.25",
          installing: true,
        },
      }),
    ).toEqual({ kind: "ok" });
  });

  it("reports install errors even when accepted is false", () => {
    expect(
      resolveDesktopInstallOutcome({
        accepted: false,
        completed: false,
        state: {
          ...baseState,
          status: "error",
          errorContext: "install",
          message: "Failed to mount DMG",
        },
      }),
    ).toEqual({ kind: "error", message: "Failed to mount DMG" });
  });

  it("falls back to downloaded reminder only when unaccepted without installing or error", () => {
    expect(
      resolveDesktopInstallOutcome({
        accepted: false,
        completed: false,
        state: {
          ...baseState,
          status: "downloaded",
          downloadedVersion: "1.1.25",
        },
      }),
    ).toEqual({ kind: "remind-downloaded" });
  });
});

describe("download progress telemetry formatting", () => {
  it("formats active transfer bytes, speed, retrying, and direct fallback states", () => {
    expect(
      formatDesktopUpdateDownloadDetail({
        downloadPercent: 40,
        downloadedBytes: 85_563_801,
        downloadTotalBytes: 214_021_057,
        downloadBytesPerSecond: 4_823_449,
        downloadPhase: "downloading",
      }),
    ).toBe("40% · 81.6 MB / 204 MB · 4.6 MB/s");

    expect(
      formatDesktopUpdateDownloadDetail({
        downloadPercent: 5,
        downloadedBytes: 8 * 1024 * 1024,
        downloadTotalBytes: 200 * 1024 * 1024,
        downloadBytesPerSecond: 0,
        downloadPhase: "retrying",
      }),
    ).toBe("Retrying download… · 5% · 8.0 MB / 200 MB");

    expect(
      formatDesktopUpdateDownloadDetail({
        downloadPercent: 12,
        downloadedBytes: 24 * 1024 * 1024,
        downloadTotalBytes: 200 * 1024 * 1024,
        downloadBytesPerSecond: 0,
        downloadPhase: "fallback_direct",
      }),
    ).toBe("Switching to direct connection… · 12% · 24.0 MB / 200 MB");

    // Legacy state without telemetry preserves existing copy.
    expect(formatDesktopUpdateDownloadDetail({ downloadPercent: 25 })).toBe("25% downloaded");
    expect(formatDesktopUpdateDownloadDetail({ downloadPercent: null })).toBe(
      "Starting the download",
    );
  });

  it("includes live transfer telemetry in the update button tooltip", () => {
    const downloading: DesktopUpdateState = {
      ...baseState,
      status: "downloading",
      availableVersion: "2.0.6",
      downloadPercent: 12,
      downloadedBytes: 24 * 1024 * 1024,
      downloadTotalBytes: 200 * 1024 * 1024,
      downloadBytesPerSecond: 1_258_291,
      downloadPhase: "downloading",
    };
    expect(getDesktopUpdateButtonTooltip(downloading)).toBe(
      "Downloading update (12% · 24.0 MB / 200 MB · 1.2 MB/s)",
    );
  });
});
