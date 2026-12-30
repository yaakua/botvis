import { describe, expect, it } from "vite-plus/test";

import {
  formatHostPlatformLabel,
  formatHostTransferStats,
  hasRemoteHostPendingUpdate,
  parseRemoteHostUpdateActionResponse,
  parseRemoteHostUpdateCheckResponse,
  parseRemoteHostUpdateState,
  resolveRemoteHostUpdatePrimaryAction,
  shouldPollRemoteHostUpdate,
} from "./hostUpdate.ts";

function makeRawHost(overrides?: {
  state?: Record<string, unknown>;
  root?: Record<string, unknown>;
}) {
  return {
    state: {
      enabled: true,
      status: "idle",
      channel: "latest",
      currentVersion: "26.1230.2",
      hostArch: "arm64",
      appArch: "arm64",
      runningUnderArm64Translation: false,
      availableVersion: null,
      downloadedVersion: null,
      releaseNotes: [],
      downloadPercent: null,
      checkedAt: null,
      message: null,
      errorContext: null,
      canRetry: false,
      autoDownload: true,
      autoInstallOnIdle: true,
      installPendingIdle: false,
      installing: false,
      ...overrides?.state,
    },
    platform: "darwin",
    arch: "arm64",
    otaEnabled: true,
    canSelfInstall: true,
    runningTasksCount: 0,
    ...overrides?.root,
  };
}

describe("hostUpdate", () => {
  it("parses host update state, check response, and action response", () => {
    const raw = makeRawHost({
      state: {
        status: "available",
        availableVersion: "26.1230.3",
        webOtaVersion: "26.1230.2-ota.1",
        ota: { phase: "waiting", version: "26.1230.2-ota.2", runningTasks: 2 },
        releaseNotes: [{ version: "26.1230.3", items: ["Fix remote updates"], totalItems: 1 }],
      },
      root: {
        pendingOtaVersion: "26.1230.2-ota.2",
        runningTasksCount: 2,
      },
    });

    const parsed = parseRemoteHostUpdateState(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.state.currentVersion).toBe("26.1230.2");
    expect(parsed?.state.availableVersion).toBe("26.1230.3");
    expect(parsed?.state.webOtaVersion).toBe("26.1230.2-ota.1");
    expect(parsed?.state.ota).toEqual({
      phase: "waiting",
      version: "26.1230.2-ota.2",
      runningTasks: 2,
    });
    expect(parsed?.pendingOtaVersion).toBe("26.1230.2-ota.2");
    expect(parsed?.state.releaseNotes).toHaveLength(1);

    const check = parseRemoteHostUpdateCheckResponse({ checked: true, host: raw });
    expect(check?.checked).toBe(true);
    expect(check?.host.platform).toBe("darwin");

    const action = parseRemoteHostUpdateActionResponse({
      accepted: true,
      completed: false,
      message: "queued",
      host: raw,
    });
    expect(action?.accepted).toBe(true);
    expect(action?.message).toBe("queued");
  });

  it("resolves primary action and polling state accurately", () => {
    const waitingOta = parseRemoteHostUpdateState(
      makeRawHost({
        state: {
          status: "up-to-date",
          ota: { phase: "waiting", version: "26.1230.2-ota.2", runningTasks: 1 },
        },
        root: { pendingOtaVersion: "26.1230.2-ota.2" },
      }),
    );
    expect(resolveRemoteHostUpdatePrimaryAction(waitingOta)).toBe("apply-ota");
    expect(shouldPollRemoteHostUpdate(waitingOta)).toBe(true);
    expect(hasRemoteHostPendingUpdate(waitingOta)).toBe(true);

    const downloadedSelfInstall = parseRemoteHostUpdateState(
      makeRawHost({
        state: { status: "downloaded", downloadedVersion: "26.1230.3" },
        root: { canSelfInstall: true },
      }),
    );
    expect(resolveRemoteHostUpdatePrimaryAction(downloadedSelfInstall)).toBe("install");
    expect(shouldPollRemoteHostUpdate(downloadedSelfInstall)).toBe(false);

    const downloadedProtectedWindows = parseRemoteHostUpdateState(
      makeRawHost({
        state: { status: "downloaded", downloadedVersion: "26.1230.3" },
        root: {
          platform: "windows",
          arch: "amd64",
          canSelfInstall: false,
          selfInstallUnavailableReason: "protected-install-dir",
        },
      }),
    );
    expect(resolveRemoteHostUpdatePrimaryAction(downloadedProtectedWindows)).toBe("none");

    const scheduledIdle = parseRemoteHostUpdateState(
      makeRawHost({
        state: {
          status: "downloaded",
          downloadedVersion: "26.1230.3",
          installPendingIdle: true,
        },
      }),
    );
    expect(shouldPollRemoteHostUpdate(scheduledIdle)).toBe(true);
  });

  it("formats platform labels and transfer stats cleanly", () => {
    expect(formatHostPlatformLabel("darwin", "arm64")).toBe("macOS · arm64");
    expect(formatHostPlatformLabel("windows", "amd64")).toBe("Windows · x64");
    expect(
      formatHostTransferStats({
        downloadedBytes: 52.4 * 1024 * 1024,
        totalBytes: 100 * 1024 * 1024,
        bytesPerSecond: 12.5 * 1024 * 1024,
        percent: 52.4,
      }),
    ).toBe("52% · 52.4 MB / 100.0 MB · 12.5 MB/s");
  });
});
