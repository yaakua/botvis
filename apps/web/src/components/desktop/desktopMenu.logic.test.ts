import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDesktopApplicationMenuState,
  resolveDesktopMenuUpdateItem,
} from "./desktopMenu.logic";

function makeUpdateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "idle",
    channel: "latest",
    currentVersion: "0.2.5",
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

describe("desktopMenu.logic", () => {
  it("resolves update item labels and actions across update lifecycle states", () => {
    expect(resolveDesktopMenuUpdateItem(null, false)).toEqual({
      action: "check",
      label: "Check for Updates...",
    });

    expect(resolveDesktopMenuUpdateItem(makeUpdateState({ status: "checking" }), false)).toEqual({
      action: "checking",
      label: "Checking for Updates...",
    });

    expect(
      resolveDesktopMenuUpdateItem(
        makeUpdateState({ status: "available", availableVersion: "0.3.0" }),
        false,
      ),
    ).toEqual({
      action: "download",
      label: "Download Update (v0.3.0)...",
    });

    expect(
      resolveDesktopMenuUpdateItem(
        makeUpdateState({ status: "downloading", downloadPercent: 64.9 }),
        false,
      ),
    ).toEqual({
      action: "downloading",
      label: "Downloading Update (64%)...",
    });

    expect(
      resolveDesktopMenuUpdateItem(
        makeUpdateState({ status: "downloaded", downloadedVersion: "0.3.0" }),
        false,
      ),
    ).toEqual({
      action: "install",
      label: "Restart to Update (v0.3.0)",
    });

    expect(
      resolveDesktopMenuUpdateItem(makeUpdateState({ enabled: false, status: "disabled" }), false),
    ).toEqual({
      action: "disabled",
      label: "Updates Unavailable",
    });
  });

  it("builds complete menu state with version and about metadata", () => {
    const state = buildDesktopApplicationMenuState({
      appName: "Botvis",
      stageLabel: "Alpha",
      currentVersion: "0.1.0",
      updateState: makeUpdateState({
        currentVersion: "v0.2.5",
        status: "available",
        availableVersion: "0.2.6",
      }),
    });

    expect(state.version).toBe("0.2.5");
    expect(state.updateAction).toBe("download");
    expect(state.labels?.about).toBe("About Botvis");
    expect(state.labels?.version).toBe("Version 0.2.5");
    expect(state.labels?.aboutMessage).toContain("Version 0.2.5 (Alpha)");
    expect(state.labels?.updateAction).toBe("Download Update (v0.2.6)...");
    expect(state.labels?.file).toBe("File");
    expect(state.labels?.help).toBe("Help");
  });
});
