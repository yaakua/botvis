import { describe, expect, it } from "vite-plus/test";

import { isReleaseChoreCommit } from "./generate-bilingual-release-notes.mjs";
import {
  buildPendingChangesCommitMessage,
  formatCalverDatePrefix,
  parseArgs,
  partitionUntrackedFiles,
  resolveNextVersion,
  validateReleaseVerificationReport,
} from "./release-botvis-auto.mjs";

describe("release-botvis-auto", () => {
  it("parses strict-clean defaults and explicit flags", () => {
    expect(parseArgs([])).toMatchObject({
      dryRun: false,
      version: "",
      forceMode: "",
      forceIos: null,
      skipPush: false,
      strictClean: true,
      allowDirty: false,
      requireVerify: false,
      verifyReport: "",
      commitMessage: "",
    });

    expect(
      parseArgs([
        "--version",
        "v1.2.3",
        "--mode=ota",
        "--auto-commit",
        "--require-verify",
        "-m",
        "feat: ready",
      ]),
    ).toMatchObject({
      version: "1.2.3",
      forceMode: "ota",
      strictClean: false,
      allowDirty: true,
      requireVerify: true,
      commitMessage: "feat: ready",
    });

    expect(parseArgs(["--allow-dirty"])).toMatchObject({
      strictClean: false,
      allowDirty: true,
    });
    expect(parseArgs(["--verify-report=/tmp/summary.json"])).toMatchObject({
      verifyReport: "/tmp/summary.json",
      requireVerify: true,
    });

    expect(() => parseArgs(["--mode", "invalid"])).toThrow(/Invalid --mode/);
    expect(() => parseArgs(["--version", "not-a-semver"])).toThrow(/Invalid --version/);
    expect(() => parseArgs(["--version", "26.0105.1"])).toThrow(/leading zeros/);
  });

  it("formats CalVer YY.MDD prefixes in Asia/Shanghai without leading zeros", () => {
    // 2026-12-26T16:30:00Z is 2026-12-27 00:30 in Asia/Shanghai (UTC+8).
    expect(formatCalverDatePrefix("2026-12-26T16:30:00Z")).toBe("26.1227");
    expect(formatCalverDatePrefix("2027-01-05T02:00:00Z")).toBe("27.105");
    expect(formatCalverDatePrefix("2027-09-30T02:00:00Z")).toBe("27.930");
    expect(formatCalverDatePrefix("2027-10-01T02:00:00Z")).toBe("27.1001");
  });

  it("resolves CalVer next version from legacy tags, increments same-day revisions, and stays monotonic", () => {
    const dec27 = "2026-12-27T01:00:00Z"; // 2026-12-27 09:00 Asia/Shanghai

    // Transition from legacy 2.0.x SemVer to CalVer (26 > 2 keeps auto-updates strictly newer).
    expect(
      resolveNextVersion({
        latestTag: "v2.0.12",
        existingTags: ["v2.0.12", "v2.0.11"],
        currentPkgVersion: "2.0.9",
        now: dec27,
      }),
    ).toBe("26.1227.1");

    // Same-day hotfix increments the daily release counter R.
    expect(
      resolveNextVersion({
        latestTag: "v26.1227.1",
        existingTags: ["v26.1227.1", "v2.0.12"],
        currentPkgVersion: "26.1227.1",
        now: dec27,
      }),
    ).toBe("26.1227.2");

    // Next day resets R back to 1, and Jan-Sep omit leading zero in month.
    expect(
      resolveNextVersion({
        latestTag: "v26.1227.3",
        existingTags: ["v26.1227.3"],
        currentPkgVersion: "26.1227.3",
        now: "2027-01-05T02:00:00Z",
      }),
    ).toBe("27.105.1");

    // Monotonicity guard: if clock lags behind an existing release tag, never move backwards.
    expect(
      resolveNextVersion({
        latestTag: "v26.1228.2",
        existingTags: ["v26.1228.2"],
        currentPkgVersion: "26.1228.2",
        now: dec27,
      }),
    ).toBe("26.1228.3");

    // Explicit --version override still works and rejects leading zeros.
    expect(
      resolveNextVersion({
        explicitVersion: "v26.1227.9",
        latestTag: "v2.0.12",
        currentPkgVersion: "2.0.9",
        now: dec27,
      }),
    ).toBe("26.1227.9");

    expect(() =>
      resolveNextVersion({
        explicitVersion: "26.0105.1",
        latestTag: "v2.0.12",
        now: dec27,
      }),
    ).toThrow(/leading zeros/);
  });

  it("filters large binaries and media blobs out of auto-staged untracked files", () => {
    const sizes: Record<string, number> = {
      "apps/web/src/NewFeature.tsx": 4_200,
      "video/demo.mp4": 45_000_000,
      "artifacts/Botvis.dmg": 120_000_000,
      "tmp/huge-dump.json": 12 * 1024 * 1024,
      "packages/contracts/src/newContract.ts": 1_024,
    };

    const result = partitionUntrackedFiles(Object.keys(sizes), (file) => sizes[file] ?? 0);

    expect(result.safe).toEqual([
      "apps/web/src/NewFeature.tsx",
      "packages/contracts/src/newContract.ts",
    ]);
    expect(result.skipped.map((entry) => entry.file)).toEqual([
      "video/demo.mp4",
      "artifacts/Botvis.dmg",
      "tmp/huge-dump.json",
    ]);
  });

  it("builds a descriptive pending-changes commit message that release notes preserve", () => {
    const msg = buildPendingChangesCommitMessage(
      [
        "apps/web/src/components/settings/CodexJsonImportSection.tsx",
        "apps/web/src/components/settings/SettingsTargetMachineSwitcher.tsx",
        "apps/server/src/provider/CodexAccountImportService.ts",
        "packages/botvis-web/src/components/BotTaskStatusBar.tsx",
      ],
      "1.1.17",
    );

    expect(msg.subject).toBe("chore(web,botvis,server): commit pending updates before v1.1.17");
    expect(msg.body).toContain("apps/web (2 files)");
    expect(msg.body).toContain("apps/server (1 file)");
    expect(isReleaseChoreCommit(`abc1234 ${msg.subject}`)).toBe(false);

    expect(
      buildPendingChangesCommitMessage(["apps/web/src/a.tsx"], "1.1.17", "feat: custom"),
    ).toEqual({
      subject: "feat: custom",
      body: "",
    });
  });

  it("validates verification report provenance, UI coverage, and desktop VM completeness", () => {
    const validEntry = (vm: string, overrides: Record<string, unknown> = {}) => ({
      vm,
      healthOk: true,
      apiPassed: 22,
      apiFailed: 0,
      apiTotal: 22,
      skipUi: false,
      uiPassed: 1,
      uiFailed: 0,
      uiChecks: [{ name: "chat_hub", ok: true }],
      pageErrors: [],
      consoleErrors: [],
      failed5xx: [],
      serverVersion: "26.1227.1",
      expectedVersion: "26.1227.1",
      gitSha: "abc123",
      gitDirty: false,
      ...overrides,
    });

    expect(
      validateReleaseVerificationReport({
        reportEntries: [validEntry("mac"), validEntry("win")],
        headSha: "abc123",
        requireBothDesktopVms: true,
      }),
    ).toEqual({ ok: true, errors: [] });

    expect(
      validateReleaseVerificationReport({
        reportEntries: [validEntry("mac", { gitDirty: true })],
        headSha: "abc123",
        requireBothDesktopVms: true,
      }).errors,
    ).toEqual(
      expect.arrayContaining([
        "[mac] verification report was not produced from a clean working tree",
        'Missing required desktop VM verification entry for "win"',
      ]),
    );

    expect(
      validateReleaseVerificationReport({
        reportEntries: [
          validEntry("mac", {
            skipUi: true,
            uiPassed: 0,
            uiChecks: [],
            serverVersion: "2.0.9",
            gitSha: "oldsha",
          }),
        ],
        headSha: "abc123",
      }).errors,
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("ui verification was skipped"),
        expect.stringContaining("serverVersion mismatch"),
        expect.stringContaining("does not match HEAD"),
      ]),
    );
  });
});
