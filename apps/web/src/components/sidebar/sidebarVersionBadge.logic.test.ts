import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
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
  });
});
