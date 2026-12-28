#!/usr/bin/env node
// Auto-detects OTA vs Shell changes since the latest vX.Y.Z tag, commits pending workspace edits,
// bumps/commits/pushes release metadata, triggers release-botvis.yml, and runs iOS App Store
// build/upload/submit only when mobile native shell changed.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { verifiedRuntimes } from "../apps/mobile/scripts/verified-relay-runtimes.mjs";
import { classifyChangedFiles, listChangedFiles } from "./detect-release-mode.mjs";
import { evaluateVmVerificationGate } from "./vm-core-verify.mjs";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const GITHUB_REPO = "yaakua/botvis";
const GITHUB_USER = "yaakua";
const APPLE_TEAM_ID = "YGTQGCDN2W";
const ASC_KEY_ID = "A82W5TD35S";
const ASC_ISSUER_ID = "c65dae4f-d7f9-4341-af0a-c81cdf148249";
const ASC_PRIVATE_KEY_PATH = NodePath.join(
  NodeOS.homedir(),
  `.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8`,
);
const RELAY_URL = process.env.T3CODE_RELAY_URL || "https://botvis.youidian.com";
const MAX_AUTO_STAGE_BYTES = 10 * 1024 * 1024; // 10 MiB
const DISALLOWED_UNTRACKED_EXT_RE =
  /\.(?:mp4|mov|mkv|avi|webm|dmg|pkg|exe|msi|apk|aab|ipa|zip|tar\.gz|tgz|7z|xcarchive)$/iu;

const DEFAULT_CALVER_TIMEZONE = "Asia/Shanghai";
const STRICT_SEMVER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u;
const STRICT_PLAIN_SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

function printUsage() {
  console.log(`Usage: node scripts/release-botvis-auto.mjs [options]

Options:
  --version <ver>        Explicit release version (default: CalVer YY.MDD.R in Asia/Shanghai, e.g. 26.1227.1)
  --mode <mode>          Force release mode: auto | ota | shell
  --ios                  Force iOS App Store build, upload, and review submission
  --no-ios               Skip iOS App Store build/upload even if mobile native files changed
  --message, -m <text>   Commit message for auto-committing pending working-tree changes
  --strict-clean         Fail if the working tree has uncommitted changes (default)
  --allow-dirty          Opt in to auto-committing pending working-tree changes
  --auto-commit          Alias for --allow-dirty
  --verify-report <path> Require a passing verification summary JSON bound to HEAD
  --require-verify       Validate dist/vm-verify-report/summary.json bound to HEAD
  --skip-push            Skip git push to origin/main
  --dry-run              Preview detected version, modes, and pending files without writing
  -h, --help             Show this help message
`);
}

export function parseArgs(argv) {
  const opts = {
    dryRun: false,
    version: "",
    forceMode: "", // "ota" | "shell" | "auto"
    forceIos: null, // true | false | null (auto)
    skipPush: false,
    strictClean: true,
    allowDirty: false,
    verifyReport: "",
    requireVerify: false,
    commitMessage: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--version" && argv[i + 1]) opts.version = argv[++i].replace(/^[vV]/u, "");
    else if (arg.startsWith("--version="))
      opts.version = arg.slice("--version=".length).replace(/^[vV]/u, "");
    else if (arg === "--mode" && argv[i + 1]) opts.forceMode = argv[++i];
    else if (arg.startsWith("--mode=")) opts.forceMode = arg.slice("--mode=".length);
    else if (arg === "--ios") opts.forceIos = true;
    else if (arg === "--no-ios") opts.forceIos = false;
    else if (arg === "--skip-push") opts.skipPush = true;
    else if (arg === "--allow-dirty" || arg === "--auto-commit") {
      opts.allowDirty = true;
      opts.strictClean = false;
    } else if (arg === "--strict-clean" || arg === "--no-auto-commit") {
      opts.strictClean = true;
      opts.allowDirty = false;
    } else if (arg === "--verify-report" && argv[i + 1]) {
      opts.verifyReport = NodePath.resolve(argv[++i]);
      opts.requireVerify = true;
    } else if (arg.startsWith("--verify-report=")) {
      opts.verifyReport = NodePath.resolve(arg.slice("--verify-report=".length));
      opts.requireVerify = true;
    } else if (arg === "--require-verify") {
      opts.requireVerify = true;
    } else if ((arg === "--message" || arg === "-m") && argv[i + 1]) {
      opts.commitMessage = argv[++i];
    } else if (arg.startsWith("--message=")) {
      opts.commitMessage = arg.slice("--message=".length);
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (opts.forceMode && !["auto", "ota", "shell"].includes(opts.forceMode)) {
    throw new Error(`Invalid --mode "${opts.forceMode}". Expected auto, ota, or shell.`);
  }
  if (opts.version && !STRICT_SEMVER_RE.test(opts.version)) {
    throw new Error(
      `Invalid --version "${opts.version}". Expected SemVer/CalVer without leading zeros (e.g. 26.1227.1 or 26.105.1, not 26.0105.1).`,
    );
  }
  return opts;
}

function run(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0 && !options.allowFail) {
    const detail = options.capture ? `\n${result.stderr || result.stdout || ""}` : "";
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(" ")}${detail}`);
  }
  return result;
}

function capture(command, args, options = {}) {
  const result = run(command, args, { ...options, capture: true });
  return (result.stdout || "").trim();
}

export function compareSemver(a, b) {
  const parse = (raw) => {
    const match = STRICT_PLAIN_SEMVER_RE.exec(String(raw ?? "").trim());
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function bumpPatchVersion(tag) {
  const match = STRICT_PLAIN_SEMVER_RE.exec(String(tag ?? "").trim());
  if (!match) throw new Error(`Invalid release tag: ${tag}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/**
 * @param {Date | string | number} [now]
 * @param {string} [timeZone]
 */
export function formatCalverDatePrefix(now = new Date(), timeZone = DEFAULT_CALVER_TIMEZONE) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date for CalVer prefix: ${String(now)}`);
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    throw new Error(`Failed to resolve calendar date in timeZone "${timeZone}"`);
  }
  const yy = year % 100;
  // Month without leading zero + 2-digit day (e.g. Jan 5 -> 105, Dec 27 -> 1227) stays strictly
  // monotonic all year while remaining valid SemVer, Apple App Store, and Windows VIProductVersion.
  const mdd = month * 100 + day;
  return `${yy}.${mdd}`;
}

/** @param {{ explicitVersion?: string; latestTag?: string; existingTags?: readonly string[]; currentPkgVersion?: string; now?: Date | string | number; timeZone?: string }} options */
export function resolveNextVersion({
  explicitVersion = "",
  latestTag = "",
  existingTags = [],
  currentPkgVersion = "",
  now = new Date(),
  timeZone = DEFAULT_CALVER_TIMEZONE,
}) {
  if (explicitVersion) {
    const normalized = explicitVersion.trim().replace(/^[vV]/u, "");
    if (!STRICT_SEMVER_RE.test(normalized)) {
      throw new Error(
        `Invalid explicit version "${explicitVersion}". Expected SemVer/CalVer without leading zeros (e.g. 26.1227.1 or 26.105.1).`,
      );
    }
    return normalized;
  }

  const datePrefix = formatCalverDatePrefix(now, timeZone);
  const knownVersions = [
    ...(Array.isArray(existingTags) ? existingTags : []),
    latestTag,
    currentPkgVersion,
  ]
    .map((raw) => String(raw ?? "").trim())
    .map((raw) => {
      const match = STRICT_PLAIN_SEMVER_RE.exec(raw);
      return match ? `${match[1]}.${match[2]}.${match[3]}` : "";
    })
    .filter(Boolean);

  let highestExisting = "";
  let maxSameDayRevision = 0;
  const sameDayPrefix = `${datePrefix}.`;

  for (const version of knownVersions) {
    if (!highestExisting || compareSemver(version, highestExisting) > 0) {
      highestExisting = version;
    }
    if (version.startsWith(sameDayPrefix)) {
      const rev = Number(version.slice(sameDayPrefix.length));
      if (Number.isInteger(rev) && rev > maxSameDayRevision) {
        maxSameDayRevision = rev;
      }
    }
  }

  const candidate = `${datePrefix}.${maxSameDayRevision + 1}`;
  if (highestExisting && compareSemver(candidate, highestExisting) <= 0) {
    return bumpPatchVersion(highestExisting);
  }
  return candidate;
}

export function isDisallowedUntrackedFile(filePath, sizeBytes = 0) {
  const normalized = String(filePath ?? "")
    .trim()
    .replace(/\\/gu, "/");
  if (!normalized) return { disallowed: true, reason: "empty path" };
  if (DISALLOWED_UNTRACKED_EXT_RE.test(normalized)) {
    return { disallowed: true, reason: "media or build artifact extension" };
  }
  if (Number.isFinite(sizeBytes) && sizeBytes > MAX_AUTO_STAGE_BYTES) {
    const sizeMiB = (sizeBytes / (1024 * 1024)).toFixed(1);
    return { disallowed: true, reason: `exceeds 10 MiB (${sizeMiB} MiB)` };
  }
  return { disallowed: false, reason: "" };
}

/**
 * @param {string[]} files
 * @param {(file: string) => number} getFileSizeBytes
 */
export function partitionUntrackedFiles(files, getFileSizeBytes) {
  const safe = [];
  const skipped = [];
  for (const rawFile of files) {
    const file = String(rawFile ?? "").trim();
    if (!file) continue;
    let sizeBytes = 0;
    try {
      sizeBytes = getFileSizeBytes ? getFileSizeBytes(file) : 0;
    } catch {
      sizeBytes = 0;
    }
    const check = isDisallowedUntrackedFile(file, sizeBytes);
    if (check.disallowed) {
      skipped.push({ file, reason: check.reason });
    } else {
      safe.push(file);
    }
  }
  return { safe, skipped };
}

function deriveScopeLabel(filePath) {
  const normalized = filePath.replace(/\\/gu, "/");
  const parts = normalized.split("/");
  if (parts[0] === "apps" && parts[1]) {
    if (parts[1] === "desktop-wails") return "desktop";
    return parts[1];
  }
  if (parts[0] === "packages" && parts[1]) {
    if (parts[1].startsWith("botvis-")) return "botvis";
    if (parts[1].startsWith("tasks-")) return "tasks";
    if (parts[1].startsWith("computer-use-")) return "computer-use";
    return parts[1];
  }
  if (parts[0] === "scripts") return "scripts";
  if (parts[0] === "docs") return "docs";
  return "repo";
}

export function buildPendingChangesCommitMessage(files, nextVersion, customMessage = "") {
  const trimmedCustom = String(customMessage ?? "").trim();
  if (trimmedCustom.length > 0) {
    return { subject: trimmedCustom, body: "" };
  }

  const areaCounts = new Map();
  const scopeCounts = new Map();
  for (const rawFile of files) {
    const file = String(rawFile ?? "")
      .trim()
      .replace(/\\/gu, "/");
    if (!file) continue;
    const scope = deriveScopeLabel(file);
    scopeCounts.set(scope, (scopeCounts.get(scope) ?? 0) + 1);
    const parts = file.split("/");
    const area = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
    areaCounts.set(area, (areaCounts.get(area) ?? 0) + 1);
  }

  const topScopes = [...scopeCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([scope]) => scope);
  const scopePart = topScopes.length > 0 ? topScopes.join(",") : "workspace";

  const areaLines = [...areaCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([area, count]) => `- ${area} (${count} ${count === 1 ? "file" : "files"})`);

  return {
    subject: `chore(${scopePart}): commit pending updates before v${nextVersion}`,
    body: areaLines.join("\n"),
  };
}

/**
 * Ensures release candidates match a clean, UI-verified report bound to HEAD.
 */
export function validateReleaseVerificationReport({
  reportEntries,
  headSha = "",
  requireBothDesktopVms = false,
}) {
  const errors = [];
  if (!Array.isArray(reportEntries) || reportEntries.length === 0) {
    return { ok: false, errors: ["Verification report is empty or not an array"] };
  }

  for (const entry of reportEntries) {
    const label = entry?.vm || "unknown-vm";
    const gate = evaluateVmVerificationGate(entry, { allowSkipUi: false });
    if (!gate.passed) {
      errors.push(`[${label}] ${gate.reasons.join("; ")}`);
    }
    if (entry?.gitDirty !== false) {
      errors.push(`[${label}] verification report was not produced from a clean working tree`);
    }
    if (headSha && entry?.gitSha !== headSha) {
      errors.push(
        `[${label}] verification report gitSha (${entry?.gitSha ?? "missing"}) does not match HEAD (${headSha})`,
      );
    }
  }

  if (requireBothDesktopVms) {
    for (const requiredVm of ["mac", "win"]) {
      const matched = reportEntries.find((entry) => entry?.vm === requiredVm);
      if (!matched) {
        errors.push(`Missing required desktop VM verification entry for "${requiredVm}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function getReleaseTags() {
  return capture("git", ["tag", "--sort=-version:refname", "-l", "v[0-9]*.[0-9]*.[0-9]*"])
    .split("\n")
    .map((line) => line.trim())
    .filter((tag) => STRICT_PLAIN_SEMVER_RE.test(tag));
}

function readCurrentServerVersion() {
  try {
    const pkg = JSON.parse(
      NodeFS.readFileSync(NodePath.join(REPO_ROOT, "apps/server/package.json"), "utf8"),
    );
    return typeof pkg?.version === "string" ? pkg.version.trim() : "";
  } catch {
    return "";
  }
}

function inspectWorkingTree() {
  const unstaged = capture("git", ["diff", "--no-renames", "--name-only"], { allowFail: true })
    .split("\n")
    .filter(Boolean);
  const staged = capture("git", ["diff", "--cached", "--no-renames", "--name-only"], {
    allowFail: true,
  })
    .split("\n")
    .filter(Boolean);
  const rawUntracked = capture("git", ["ls-files", "--others", "--exclude-standard"], {
    allowFail: true,
  })
    .split("\n")
    .filter(Boolean);
  const { safe: safeUntracked, skipped: skippedUntracked } = partitionUntrackedFiles(
    rawUntracked,
    (relPath) => NodeFS.statSync(NodePath.join(REPO_ROOT, relPath)).size,
  );
  const trackedChanges = [...new Set([...unstaged, ...staged])];
  const pendingFiles = [...new Set([...trackedChanges, ...safeUntracked])];
  return {
    trackedChanges,
    safeUntracked,
    skippedUntracked,
    pendingFiles,
  };
}

function listAllChangedFilesSince(baseTag, workingTree) {
  const committed = listChangedFiles(baseTag, "HEAD", REPO_ROOT);
  return [...new Set([...committed, ...workingTree.pendingFiles])];
}

function readCurrentIosBuildNumber() {
  const configPath = NodePath.join(REPO_ROOT, "apps/mobile/app.config.ts");
  if (!NodeFS.existsSync(configPath)) return 1;
  const content = NodeFS.readFileSync(configPath, "utf8");
  const match = /buildNumber:\s*"(\d+)"/u.exec(content);
  return match ? Number(match[1]) : 1;
}

function bumpVersionFiles(nextVersion, nextIosBuild, includeMobile) {
  const jsonFiles = [
    "apps/server/package.json",
    "apps/web/package.json",
    "packages/contracts/package.json",
  ];
  const touchedFiles = [];
  for (const rel of jsonFiles) {
    const abs = NodePath.join(REPO_ROOT, rel);
    if (!NodeFS.existsSync(abs)) continue;
    const raw = NodeFS.readFileSync(abs, "utf8");
    const updated = raw.replace(/"version":\s*"[^"]+"/u, `"version": "${nextVersion}"`);
    NodeFS.writeFileSync(abs, updated, "utf8");
    touchedFiles.push(rel);
  }
  if (includeMobile) {
    const configPath = NodePath.join(REPO_ROOT, "apps/mobile/app.config.ts");
    if (NodeFS.existsSync(configPath)) {
      let content = NodeFS.readFileSync(configPath, "utf8");
      content = content.replace(
        /(version:\s*repoEnv\.T3CODE_MOBILE_VERSION\s*\?\?\s*)"[^"]+"/u,
        `$1"${nextVersion}"`,
      );
      content = content.replace(/buildNumber:\s*"\d+"/u, `buildNumber: "${nextIosBuild}"`);
      NodeFS.writeFileSync(configPath, content, "utf8");
      touchedFiles.push("apps/mobile/app.config.ts");
    }
  }
  return touchedFiles;
}

function buildUploadAndSubmitIos(version, buildNumber) {
  const scratchDir = NodePath.join(NodeOS.tmpdir(), `botvis-ios-release-${version}-${Date.now()}`);
  NodeFS.mkdirSync(scratchDir, { recursive: true });
  const exportPlist = NodePath.join(scratchDir, "ExportOptions.plist");
  NodeFS.writeFileSync(
    exportPlist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>upload</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>teamID</key>
  <string>${APPLE_TEAM_ID}</string>
</dict>
</plist>
`,
    "utf8",
  );

  const mobileDir = NodePath.join(REPO_ROOT, "apps/mobile");
  const iosDir = NodePath.join(mobileDir, "ios");
  const archivePath = NodePath.join(scratchDir, `Botvis-${version}.xcarchive`);
  const exportPath = NodePath.join(scratchDir, "export");
  const iosEnv = {
    ...process.env,
    APP_VARIANT: "production",
    BOTVIS_APPLE_TEAM_ID: APPLE_TEAM_ID,
    T3CODE_RELAY_URL: RELAY_URL,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };

  console.log(
    `\n==> [iOS] Running expo prebuild & pod install for v${version} (build ${buildNumber})...`,
  );
  run("npx", ["expo", "prebuild", "--clean", "--platform", "ios"], { cwd: mobileDir, env: iosEnv });
  run("pod", ["install"], { cwd: iosDir, env: iosEnv });

  console.log(`\n==> [iOS] Archiving Botvis v${version}...`);
  run(
    "xcodebuild",
    [
      "-workspace",
      "Botvis.xcworkspace",
      "-scheme",
      "Botvis",
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=iOS",
      "-archivePath",
      archivePath,
      `DEVELOPMENT_TEAM=${APPLE_TEAM_ID}`,
      "-allowProvisioningUpdates",
      "archive",
    ],
    { cwd: iosDir, env: iosEnv },
  );

  console.log(`\n==> [iOS] Uploading to App Store Connect...`);
  run(
    "xcodebuild",
    [
      "-exportArchive",
      "-archivePath",
      archivePath,
      "-exportOptionsPlist",
      exportPlist,
      "-exportPath",
      exportPath,
      "-allowProvisioningUpdates",
      "-authenticationKeyPath",
      ASC_PRIVATE_KEY_PATH,
      "-authenticationKeyID",
      ASC_KEY_ID,
      "-authenticationKeyIssuerID",
      ASC_ISSUER_ID,
    ],
    { cwd: iosDir, env: iosEnv },
  );

  console.log(
    `\n==> [iOS] Waiting for build ${buildNumber} to become VALID and submitting to App Store Review...`,
  );
  const submitPy = `
import json, os, sys, time, urllib.request, urllib.error
import jwt

KEY_ID = "A82W5TD35S"
ISSUER_ID = "c65dae4f-d7f9-4341-af0a-c81cdf148249"
PRIVATE_KEY_PATH = os.path.expanduser("~/.appstoreconnect/private_keys/AuthKey_A82W5TD35S.p8")
APP_ID = "6844818601"
VERSION_STRING = ${JSON.stringify(version)}
TARGET_BUILD = ${JSON.stringify(String(buildNumber))}

with open(PRIVATE_KEY_PATH, "r") as f:
    private_key = f.read()

def api(method, path, body=None):
    now = int(time.time())
    token = jwt.encode(
        {"iss": ISSUER_ID, "iat": now, "exp": now + 1200, "aud": "appstoreconnect-v1"},
        private_key, algorithm="ES256", headers={"kid": KEY_ID},
    )
    url = f"https://api.appstoreconnect.apple.com{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        print(f"HTTP ERROR {e.code} {method} {path}: {raw}", file=sys.stderr)
        raise

build_id = None
for attempt in range(50):
    _, builds = api("GET", f"/v1/builds?filter[app]={APP_ID}&sort=-uploadedDate&limit=5")
    for b in builds.get("data", []):
        a = b["attributes"]
        if str(a.get("version")) == TARGET_BUILD:
            state = a.get("processingState")
            print(f"[ASC] Build {TARGET_BUILD} state={state} (attempt {attempt + 1}/50)", flush=True)
            if state == "VALID":
                build_id = b["id"]
                break
            if state in ("FAILED", "INVALID"):
                raise SystemExit(f"Build {TARGET_BUILD} failed processing: {state}")
    if build_id:
        break
    time.sleep(30)

if not build_id:
    raise SystemExit(f"Timed out waiting for build {TARGET_BUILD} to become VALID")

_, subs = api("GET", f"/v1/apps/{APP_ID}/reviewSubmissions?filter[state]=WAITING_FOR_REVIEW,UNRESOLVED_ISSUES,READY_FOR_REVIEW&limit=10")
for s in subs.get("data", []):
    if s["attributes"].get("state") in ("WAITING_FOR_REVIEW", "UNRESOLVED_ISSUES"):
        api("PATCH", f"/v1/reviewSubmissions/{s['id']}", {
            "data": {"type": "reviewSubmissions", "id": s["id"], "attributes": {"canceled": True}}
        })
        print(f"[ASC] Canceled active submission {s['id']}", flush=True)

editable = None
for _ in range(12):
    _, versions = api("GET", f"/v1/apps/{APP_ID}/appStoreVersions?filter[platform]=IOS&limit=10")
    for v in versions.get("data", []):
        if v["attributes"].get("appStoreState") in ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"):
            editable = v
            break
    if editable:
        break
    time.sleep(5)

if editable:
    version_id = editable["id"]
    api("PATCH", f"/v1/appStoreVersions/{version_id}", {
        "data": {
            "type": "appStoreVersions",
            "id": version_id,
            "attributes": {"versionString": VERSION_STRING, "releaseType": "AFTER_APPROVAL"},
        }
    })
else:
    _, created = api("POST", "/v1/appStoreVersions", {
        "data": {
            "type": "appStoreVersions",
            "attributes": {"platform": "IOS", "versionString": VERSION_STRING, "releaseType": "AFTER_APPROVAL"},
            "relationships": {"app": {"data": {"type": "apps", "id": APP_ID}}},
        }
    })
    version_id = created["data"]["id"]

api("PATCH", f"/v1/appStoreVersions/{version_id}/relationships/build", {
    "data": {"type": "builds", "id": build_id}
})

whats_new_zh = f"Botvis {VERSION_STRING} 更新：优化多端协同与交互体验，修复已知问题并提升稳定性。"
whats_new_en = f"Botvis {VERSION_STRING}: Improved multi-device workflow, UI responsiveness, and stability fixes."
_, locs = api("GET", f"/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations?limit=50")
for loc in locs.get("data", []):
    locale = loc["attributes"].get("locale", "")
    text = whats_new_zh if locale.startswith("zh") else whats_new_en
    api("PATCH", f"/v1/appStoreVersionLocalizations/{loc['id']}", {
        "data": {"type": "appStoreVersionLocalizations", "id": loc["id"], "attributes": {"whatsNew": text}}
    })

_, sub = api("POST", "/v1/reviewSubmissions", {
    "data": {
        "type": "reviewSubmissions",
        "attributes": {"platform": "IOS"},
        "relationships": {"app": {"data": {"type": "apps", "id": APP_ID}}},
    }
})
sub_id = sub["data"]["id"]
api("POST", "/v1/reviewSubmissionItems", {
    "data": {
        "type": "reviewSubmissionItems",
        "relationships": {
            "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": sub_id}},
            "appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}},
        },
    }
})
_, submitted = api("PATCH", f"/v1/reviewSubmissions/{sub_id}", {
    "data": {"type": "reviewSubmissions", "id": sub_id, "attributes": {"submitted": True}}
})
print(f"[ASC] Submitted v{VERSION_STRING} (build {TARGET_BUILD}): {submitted['data']['id']} {submitted['data']['attributes'].get('state')}", flush=True)
`;
  run("python3", ["-c", submitPy]);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  console.log("==> Fetching latest main & tags from origin...");
  run("git", ["fetch", "origin", "main", "--tags"]);

  if (!opts.skipPush && !opts.dryRun) {
    const currentBranch = capture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (currentBranch !== "main") {
      throw new Error(
        `Current branch is "${currentBranch}". Switch to "main" before releasing, or pass --skip-push.`,
      );
    }
    const behindCount = Number(capture("git", ["rev-list", "--count", "HEAD..origin/main"]) || "0");
    if (behindCount > 0) {
      throw new Error(
        `Local main is behind origin/main by ${behindCount} commit(s). Run "git pull --rebase origin main" first.`,
      );
    }
  }

  const releaseTags = getReleaseTags();
  const baseTag = releaseTags[0] ?? "v1.0.0";
  const currentPkgVersion = readCurrentServerVersion();
  const nextVersion = resolveNextVersion({
    explicitVersion: opts.version,
    latestTag: baseTag,
    existingTags: releaseTags,
    currentPkgVersion,
  });
  const workingTree = inspectWorkingTree();
  const changedFiles = listAllChangedFilesSince(baseTag, workingTree);

  if (workingTree.skippedUntracked.length > 0) {
    console.warn(
      `\n[warn] Skipping ${workingTree.skippedUntracked.length} untracked large/media file(s) from auto-release:`,
    );
    for (const item of workingTree.skippedUntracked.slice(0, 10)) {
      console.warn(`  - ${item.file} (${item.reason})`);
    }
    if (workingTree.skippedUntracked.length > 10) {
      console.warn(`  ... and ${workingTree.skippedUntracked.length - 10} more`);
    }
  }

  if (changedFiles.length === 0 && !opts.forceMode) {
    console.log(`No changes detected since ${baseTag}. Nothing to release.`);
    return;
  }

  const classified = classifyChangedFiles(changedFiles);
  const hasMobileShellChanges = classified.mobileMode === "shell";
  const needsIosSubmit = opts.forceIos !== null ? opts.forceIos : hasMobileShellChanges;
  const needsShell =
    opts.forceMode === "shell" ||
    (opts.forceMode !== "ota" &&
      (classified.desktopMode === "shell" || classified.mobileMode === "shell" || needsIosSubmit));
  const releaseMode = opts.forceMode || "auto";
  if (
    releaseMode === "auto" &&
    classified.desktopMode === "none" &&
    classified.mobileMode === "none" &&
    !needsIosSubmit
  ) {
    console.log("No shippable changes. Skipping version bump and workflow dispatch.");
    return;
  }
  if (
    releaseMode === "ota" ||
    (releaseMode === "auto" && classified.mobileMode === "ota" && !needsIosSubmit)
  ) {
    verifiedRuntimes(nextVersion);
    verifiedRuntimes(nextVersion, workingTree.pendingFiles);
  }
  const nextIosBuild = readCurrentIosBuildNumber() + 1;

  console.log(`Base tag:      ${baseTag}`);
  console.log(
    `Next version:  ${nextVersion}${needsIosSubmit ? ` (iOS build ${nextIosBuild})` : ""}`,
  );
  console.log(`Changed files: ${changedFiles.length}`);
  if (workingTree.pendingFiles.length > 0) {
    console.log(`Pending edits: ${workingTree.pendingFiles.length} (will auto-commit before bump)`);
  }
  console.log(`Desktop mode:  ${classified.desktopMode}`);
  console.log(`Mobile mode:   ${classified.mobileMode}`);
  console.log(`Release mode:  ${releaseMode}`);
  console.log(
    `iOS App Store: ${needsIosSubmit ? "build + upload + auto-submit" : "skip (OTA only)"}`,
  );

  if (opts.verifyReport || opts.requireVerify) {
    const reportPath =
      opts.verifyReport || NodePath.join(REPO_ROOT, "dist", "vm-verify-report", "summary.json");
    if (!NodeFS.existsSync(reportPath)) {
      throw new Error(`Required verification report not found: ${reportPath}`);
    }
    const reportEntries = JSON.parse(NodeFS.readFileSync(reportPath, "utf8"));
    const headSha = capture("git", ["rev-parse", "HEAD"]);
    const reportCheck = validateReleaseVerificationReport({
      reportEntries,
      headSha,
      requireBothDesktopVms: needsShell && classified.desktopMode === "shell",
    });
    if (!reportCheck.ok) {
      throw new Error(
        `Verification report validation failed (${reportPath}):\n- ${reportCheck.errors.join("\n- ")}`,
      );
    }
    console.log(`Verified report: ${reportPath} (HEAD ${headSha.slice(0, 12)})`);
  }

  if (opts.dryRun) {
    console.log("\n[dry-run] No files modified, no commit/push, no workflow triggered.");
    return;
  }

  if (workingTree.pendingFiles.length > 0) {
    if (opts.strictClean) {
      throw new Error(
        [
          "Working tree has uncommitted changes and --strict-clean was passed.",
          "Commit your changes first, or re-run without --strict-clean to auto-commit them before the version bump.",
        ].join("\n"),
      );
    }

    const commitMsg = buildPendingChangesCommitMessage(
      workingTree.pendingFiles,
      nextVersion,
      opts.commitMessage,
    );
    console.log(
      `\n==> Auto-committing ${workingTree.pendingFiles.length} pending working-tree file(s)...`,
    );
    if (workingTree.trackedChanges.length > 0) {
      run("git", ["add", "-u"]);
    }
    if (workingTree.safeUntracked.length > 0) {
      run("git", ["add", "--", ...workingTree.safeUntracked]);
    }
    const stagedPending = capture("git", ["diff", "--cached", "--name-only"]);
    if (stagedPending.length > 0) {
      const commitArgs = ["commit", "-m", commitMsg.subject];
      if (commitMsg.body) {
        commitArgs.push("-m", commitMsg.body);
      }
      run("git", commitArgs);
    }
  }

  const bumpedFiles = bumpVersionFiles(nextVersion, nextIosBuild, needsIosSubmit);
  if (bumpedFiles.length > 0) {
    run("git", ["add", "--", ...bumpedFiles]);
    const stagedBump = capture("git", ["diff", "--cached", "--name-only"]);
    if (stagedBump.length > 0) {
      console.log(`\n==> Committing version bump for Botvis v${nextVersion}...`);
      run("git", [
        "commit",
        "-m",
        `chore(release): prepare Botvis v${nextVersion}`,
        "-m",
        `- Release mode: ${releaseMode} (desktop=${classified.desktopMode}, mobile=${classified.mobileMode}, iosSubmit=${needsIosSubmit})`,
      ]);
    }
  }

  if (!opts.skipPush) {
    console.log("\n==> Pushing to origin/main...");
    run("git", ["push", "origin", "main"]);
  }

  console.log(
    `\n==> Triggering GitHub Actions release-botvis.yml (v${nextVersion}, mode=${releaseMode})...`,
  );
  run("gh", ["auth", "switch", "--user", GITHUB_USER], { allowFail: true });
  run("gh", [
    "workflow",
    "run",
    "release-botvis.yml",
    "--repo",
    GITHUB_REPO,
    "-f",
    `version=${nextVersion}`,
    "-f",
    "channel=latest",
    "-f",
    `release_mode=${releaseMode}`,
  ]);
  run("gh", [
    "run",
    "list",
    "--repo",
    GITHUB_REPO,
    "--workflow",
    "release-botvis.yml",
    "--limit",
    "3",
  ]);
  console.log(
    `Workflow URL: https://github.com/${GITHUB_REPO}/actions/workflows/release-botvis.yml`,
  );

  if (needsIosSubmit) {
    buildUploadAndSubmitIos(nextVersion, nextIosBuild);
  }

  console.log(`\n✅ Botvis v${nextVersion} release pipeline triggered successfully!`);
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
