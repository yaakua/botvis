import { describe, expect, it } from "vite-plus/test";

import { evaluatePreVerifyWorkspacePolicy, parseArgs } from "./vm-verify-and-release.mjs";

describe("vm-verify-and-release", () => {
  it("defaults autoCommit and release to false and parses explicit flags", () => {
    expect(parseArgs([])).toMatchObject({
      release: false,
      autoCommit: false,
      skipChecks: false,
      skipBuild: false,
      skipDeploy: false,
      skipUi: false,
      expectedVersion: "",
    });

    expect(
      parseArgs(["--release", "--auto-commit", "--expected-version=v26.1227.1", "--mac-only"]),
    ).toMatchObject({
      release: true,
      autoCommit: true,
      expectedVersion: "26.1227.1",
      mac: true,
      win: false,
    });

    expect(parseArgs(["--auto-commit", "--skip-commit"])).toMatchObject({
      autoCommit: false,
    });
  });

  it("keeps checks enabled on clean trees and enforces clean strictness for --release", () => {
    expect(evaluatePreVerifyWorkspacePolicy(parseArgs([]), { dirtyFiles: [] })).toEqual({
      shouldRunChecks: true,
      shouldAutoCommit: false,
    });

    expect(
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--skip-checks"]), { dirtyFiles: [] }),
    ).toEqual({
      shouldRunChecks: false,
      shouldAutoCommit: false,
    });

    expect(() =>
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--release"]), {
        dirtyFiles: ["apps/web/src/App.tsx"],
      }),
    ).toThrow(/dirty working tree/);

    expect(
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--release", "--auto-commit"]), {
        dirtyFiles: ["apps/web/src/App.tsx"],
      }),
    ).toEqual({
      shouldRunChecks: true,
      shouldAutoCommit: true,
    });

    expect(() =>
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--release", "--skip-ui"]), { dirtyFiles: [] }),
    ).toThrow(/--skip-ui/);
    expect(() =>
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--release", "--skip-checks"]), {
        dirtyFiles: [],
      }),
    ).toThrow(/--skip-checks/);
    expect(() =>
      evaluatePreVerifyWorkspacePolicy(parseArgs(["--release", "--skip-deploy"]), {
        dirtyFiles: [],
      }),
    ).toThrow(/--skip-deploy/);
  });
});
