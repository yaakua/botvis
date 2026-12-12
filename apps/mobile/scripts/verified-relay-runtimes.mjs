import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import { classifyChangedFiles } from "../../../scripts/detect-release-mode.mjs";

// v1.1.11 was checked against the v1.1.7 iOS build 8 archive and the published Android APK.
const reviewedCommit = "24757743baa736b31d54e7ef6ac71a5e1c62a7a6";
const runtimes = {
  "ios-runtime": "fc4b76790a210a098b87589161b14ad532d2b993",
  "android-runtime": "dc99da29eb7695c19fab38b504299cf1d40c2b89",
};

function changesSinceReview() {
  const cwd = NodePath.resolve(import.meta.dirname, "../../..");
  NodeChildProcess.execFileSync("git", ["merge-base", "--is-ancestor", reviewedCommit, "HEAD"], {
    cwd,
  });
  return NodeChildProcess.execFileSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", reviewedCommit, "HEAD"],
    { cwd, encoding: "utf8" },
  ).split("\0");
}

export function verifiedRuntimes(version, files = changesSinceReview()) {
  const match = /^1\.(\d+)\.(\d+)$/.exec(version);
  if (!match || Number(match[1]) < 1 || (Number(match[1]) === 1 && Number(match[2]) < 11)) {
    throw new Error("Version is outside the verified stable mobile release range");
  }
  const nativeChanges = classifyChangedFiles(files).reasons.mobileShellFiles;
  const dependencies = files.filter((file) =>
    /^(?:apps\/mobile\/deps\/|patches\/|pnpm-(?:workspace|lock)\.yaml$)/.test(file),
  );
  if (nativeChanges.length || dependencies.length) {
    throw new Error(
      "Review native compatibility and update the verified fingerprints before publishing OTA. " +
        [...nativeChanges, ...dependencies].slice(0, 5).join(", "),
    );
  }
  return runtimes;
}
