import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  shouldPromptDownloadedUpdate,
  shouldReportUserActivity,
  UPDATE_PROMPT_SNOOZE_MS,
  USER_ACTIVITY_REPORT_INTERVAL_MS,
} from "./desktopUpdatePrompt.logic";

function makeUpdateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "0.1.0",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.2.0",
    downloadedVersion: "0.2.0",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: "2026-12-09T10:00:00Z",
    message: null,
    errorContext: null,
    canRetry: false,
    autoDownload: true,
    autoInstallOnIdle: true,
    installPendingIdle: false,
    ...overrides,
  };
}

describe("desktopUpdatePrompt.logic", () => {
  it("prompts when a downloaded update is ready and not snoozed", () => {
    expect(
      shouldPromptDownloadedUpdate({
        state: makeUpdateState(),
        snooze: null,
        nowMs: 1_000,
      }),
    ).toBe(true);
  });

  it("suppresses prompt when snoozed for the same version until snooze expires", () => {
    const snooze = { version: "0.2.0", untilMs: 1_000 + UPDATE_PROMPT_SNOOZE_MS };
    expect(
      shouldPromptDownloadedUpdate({
        state: makeUpdateState(),
        snooze,
        nowMs: 1_000 + UPDATE_PROMPT_SNOOZE_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldPromptDownloadedUpdate({
        state: makeUpdateState(),
        snooze,
        nowMs: 1_000 + UPDATE_PROMPT_SNOOZE_MS,
      }),
    ).toBe(true);
  });

  it("prompts immediately for a newer downloaded version even if an older version was snoozed", () => {
    expect(
      shouldPromptDownloadedUpdate({
        state: makeUpdateState({ availableVersion: "0.3.0", downloadedVersion: "0.3.0" }),
        snooze: { version: "0.2.0", untilMs: 10_000_000 },
        nowMs: 1_000,
      }),
    ).toBe(true);
  });

  it("suppresses prompt when installPendingIdle is already scheduled", () => {
    expect(
      shouldPromptDownloadedUpdate({
        state: makeUpdateState({ installPendingIdle: true }),
        snooze: null,
        nowMs: 1_000,
      }),
    ).toBe(false);
  });

  it("throttles user activity reporting to the configured interval", () => {
    expect(shouldReportUserActivity(null, 1_000)).toBe(true);
    expect(shouldReportUserActivity(1_000, 1_000 + USER_ACTIVITY_REPORT_INTERVAL_MS - 1)).toBe(
      false,
    );
    expect(shouldReportUserActivity(1_000, 1_000 + USER_ACTIVITY_REPORT_INTERVAL_MS)).toBe(true);
  });
});
