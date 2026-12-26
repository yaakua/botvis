import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import { classifyChangedFiles } from "../../../scripts/detect-release-mode.mjs";

// v1.1.34 (build 9) iOS App Store build keeps runtime fc4b76790a210a098b87589161b14ad532d2b993.
// v2.0.0 (36ffa119ca) published Botvis-2.0.0-android-universal.apk with runtime a3d847cf93a3d4b857764d624fa1929914fe6c0c;
// changes up to v2.0.10 (25f2feac92) only added non-mobile server dependencies (playwright-core, @modelcontextprotocol/sdk) and kept native bridges compatible.
const reviewedCommit = "25f2feac9231d24c464f3ee37b9b24cafcf7d94e";
const runtimes = {
  "ios-runtime": "fc4b76790a210a098b87589161b14ad532d2b993",
  "android-runtime": "a3d847cf93a3d4b857764d624fa1929914fe6c0c",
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
  const match = /^([12])\.(\d+)\.(\d+)$/.exec(version);
  const major = match ? Number(match[1]) : 0;
  const minor = match ? Number(match[2]) : 0;
  const patch = match ? Number(match[3]) : 0;
  if (!match || (major === 1 && (minor < 1 || (minor === 1 && patch < 11)))) {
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
