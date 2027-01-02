import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  compareNormalizedVersions,
  detectLocalClientPlatformKind,
  formatCompactVersionLabel,
  normalizeVersionString,
  resolveVersionBadgePresentation,
} from "./sidebarVersionBadge.logic";

function makeUpdateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "up-to-date",
    channel: "latest",
    currentVersion: "1.1.4",
    hostArch: "arm64",
    appArch: "arm64",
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
    ...overrides,
  };
}

describe("sidebarVersionBadge.logic", () => {
  it("normalizes and compacts version labels", () => {
    expect(normalizeVersionString("v1.2.3")).toBe("1.2.3");
    expect(normalizeVersionString("  ")).toBe("0.0.0");
    expect(formatCompactVersionLabel("1.1.4")).toBe("v1.1.4");
    expect(formatCompactVersionLabel("v1.1.4")).toBe("v1.1.4");
    expect(formatCompactVersionLabel("1.1.4-nightly.20261210.42")).toBe("v1.1.4-nightly");
    expect(formatCompactVersionLabel("1.1.4-alpha.3")).toBe("v1.1.4-alpha");
  });

  it("resolves idle, checking, available, downloading, ready, and error states", () => {
    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState(),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      compactVersion: "v1.1.4",
      fullVersion: "1.1.4",
      tone: "idle",
      hasUpdateCue: false,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({ status: "checking" }),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }).tone,
    ).toBe("checking");

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({ status: "available", availableVersion: "1.2.0" }),
        action: "download",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "available",
      targetVersion: "1.2.0",
      isAppUpdate: true,
      hasUpdateCue: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({
          status: "downloading",
          availableVersion: "1.2.0",
          downloadPercent: 48.9,
        }),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "downloading",
      downloadPercent: 48,
      hasUpdateCue: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({
          status: "up-to-date",
          ota: { phase: "waiting", version: "1.2.0", runningTasks: 2 },
        }),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "ready",
      targetVersion: "1.2.0",
      hasUpdateCue: true,
      isAppUpdate: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({
          status: "downloaded",
          availableVersion: "1.2.0",
          downloadedVersion: "1.2.0",
        }),
        action: "install",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "ready",
      targetVersion: "1.2.0",
      isAppUpdate: true,
      hasUpdateCue: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState(),
        action: "none",
        hasOtherUpdates: true,
        otherUpdateCount: 2,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "available",
      isAppUpdate: false,
      otherUpdateCount: 2,
      hasUpdateCue: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({
          status: "error",
          errorContext: "check",
          message: "Network timeout",
        }),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      tone: "error",
      hasUpdateCue: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "1.1.4",
        state: makeUpdateState({ webOtaVersion: "1.1.5" }),
        action: "none",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      compactVersion: "v1.1.5",
      fullVersion: "1.1.5",
      tone: "idle",
      hasUpdateCue: false,
    });
  });

  it("distinguishes local client updates from remote host updates and detects platform kind", () => {
    expect(detectLocalClientPlatformKind({ hasDesktopBridge: true, platform: "Win32" })).toBe(
      "windows",
    );
    expect(detectLocalClientPlatformKind({ hasDesktopBridge: true, platform: "MacIntel" })).toBe(
      "mac",
    );
    expect(
      detectLocalClientPlatformKind({ hasDesktopBridge: true, platform: "Linux x86_64" }),
    ).toBe("linux");
    expect(detectLocalClientPlatformKind({ hasDesktopBridge: false, platform: "Win32" })).toBe(
      "web",
    );

    expect(compareNormalizedVersions("26.1228.3", "26.1228.2")).toBeGreaterThan(0);
    expect(compareNormalizedVersions("v26.1228.2", "26.1228.2")).toBe(0);
    expect(compareNormalizedVersions("26.1228.1", "26.1228.2")).toBeLessThan(0);

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "26.1228.2",
        state: makeUpdateState({
          currentVersion: "26.1228.2",
          status: "available",
          availableVersion: "26.1228.3",
        }),
        action: "download",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
        isRemoteHostActive: true,
        hasRemoteHosts: true,
        remoteServerUpdateCount: 0,
      }),
    ).toMatchObject({
      tone: "available",
      isAppUpdate: true,
      updateScope: "local-client",
      showTargetDistinction: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "26.1228.3",
        state: makeUpdateState({ currentVersion: "26.1228.3" }),
        action: "none",
        hasOtherUpdates: true,
        otherUpdateCount: 1,
        running: false,
        checking: false,
        isRemoteHostActive: true,
        hasRemoteHosts: true,
        remoteServerUpdateCount: 1,
      }),
    ).toMatchObject({
      tone: "available",
      isAppUpdate: false,
      updateScope: "remote-host",
      showTargetDistinction: true,
    });

    expect(
      resolveVersionBadgePresentation({
        currentVersion: "26.1228.2",
        state: makeUpdateState({
          currentVersion: "26.1228.2",
          status: "available",
          availableVersion: "26.1228.3",
        }),
        action: "download",
        hasOtherUpdates: true,
        otherUpdateCount: 2,
        running: false,
        checking: false,
        isRemoteHostActive: true,
        hasRemoteHosts: true,
        remoteServerUpdateCount: 1,
      }),
    ).toMatchObject({
      tone: "available",
      isAppUpdate: true,
      updateScope: "both",
      showTargetDistinction: true,
    });
  });

  it("shows the installed desktop version when the installer matches the active OTA", () => {
    expect(
      resolveVersionBadgePresentation({
        currentVersion: "27.102.1",
        state: makeUpdateState({
          currentVersion: "v26.1230.4",
          webOtaVersion: "27.102.1",
          status: "available",
          availableVersion: "27.102.1",
        }),
        action: "download",
        hasOtherUpdates: false,
        otherUpdateCount: 0,
        running: false,
        checking: false,
      }),
    ).toMatchObject({
      fullVersion: "27.102.1",
      nativeVersion: "26.1230.4",
      targetVersion: "27.102.1",
      tone: "available",
    });
  });
});
