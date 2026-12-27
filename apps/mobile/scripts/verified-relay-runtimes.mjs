import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import { classifyChangedFiles } from "../../../scripts/detect-release-mode.mjs";

// App Store 1.1.34 (9) and 2.0.0 (10) have distinct embedded EXUpdates fingerprints.
// v2.0.0 (36ffa119ca) published Botvis-2.0.0-android-universal.apk with runtime a3d847cf93a3d4b857764d624fa1929914fe6c0c;
// v26.1227.5 (f0536f6a3f) published Botvis-26.1227.5-android-universal.apk with runtime 7dc2936e5aa1e2e61c1c29855a15680097513f86
// (Android-only measure-cache & CN compliance plugins; no JS-to-native bridge or iOS native changes).
const reviewedCommit = "f0536f6a3f6c51f1a2b51b3b5bf988d0de45b84c";
const runtimes = {
  "ios-runtime": [
    "fc4b76790a210a098b87589161b14ad532d2b993",
    "97791e9832f38f8f481656b4e3de7c9d11c06050",
  ],
  "android-runtime": [
    "a3d847cf93a3d4b857764d624fa1929914fe6c0c",
    "7dc2936e5aa1e2e61c1c29855a15680097513f86",
  ],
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

function isValidCalverMonthDay(yearTwoDigit, mdd) {
  const month = Math.floor(mdd / 100);
  const day = mdd % 100;
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const fullYear = 2000 + yearTwoDigit;
  const date = new Date(Date.UTC(fullYear, month - 1, day));
  return (
    date.getUTCFullYear() === fullYear &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isSupportedStableMobileVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(version ?? "").trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  // Legacy SemVer stable range (v1.1.11+ and v2.x.x).
  if (major === 1) {
    return minor > 1 || (minor === 1 && patch >= 11);
  }
  if (major === 2) {
    return true;
  }

  // CalVer YY.MDD.R (no leading zeros, e.g. 26.1227.1 or 27.105.1), monotonically above legacy 2.x.
  return major >= 26 && major <= 99 && isValidCalverMonthDay(major, minor) && patch >= 1;
}

export function verifiedRuntimes(version, files = changesSinceReview()) {
  if (!isSupportedStableMobileVersion(version)) {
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
