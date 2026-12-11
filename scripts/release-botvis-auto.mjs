#!/usr/bin/env node
// Auto-detects OTA vs Shell changes since the latest vX.Y.Z tag, bumps/commits/pushes,
// triggers release-botvis.yml, and runs iOS App Store build/upload/submit only when mobile native shell changed.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { classifyChangedFiles } from "./detect-release-mode.mjs";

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

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    version: "",
    forceMode: "", // "ota" | "shell" | "auto"
    forceIos: null, // true | false | null (auto)
    skipPush: false,
    allowDirty: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--version" && argv[i + 1]) opts.version = argv[++i];
    else if (arg === "--mode" && argv[i + 1]) opts.forceMode = argv[++i];
    else if (arg === "--ios") opts.forceIos = true;
    else if (arg === "--no-ios") opts.forceIos = false;
    else if (arg === "--skip-push") opts.skipPush = true;
    else if (arg === "--allow-dirty") opts.allowDirty = true;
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

function getLatestReleaseTag() {
  const tags = capture("git", ["tag", "--sort=-version:refname", "-l", "v[0-9]*.[0-9]*.[0-9]*"])
    .split("\n")
    .map((line) => line.trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  return tags[0] ?? "v1.0.0";
}

function bumpPatchVersion(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) throw new Error(`Invalid release tag: ${tag}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function listAllChangedFilesSince(baseTag) {
  const committed = capture("git", ["diff", "--name-only", `${baseTag}..HEAD`], { allowFail: true })
    .split("\n")
    .filter(Boolean);
  const unstaged = capture("git", ["diff", "--name-only"], { allowFail: true })
    .split("\n")
    .filter(Boolean);
  const staged = capture("git", ["diff", "--cached", "--name-only"], { allowFail: true })
    .split("\n")
    .filter(Boolean);
  const untracked = capture("git", ["ls-files", "--others", "--exclude-standard"], {
    allowFail: true,
  })
    .split("\n")
    .filter(Boolean);
  return [...new Set([...committed, ...unstaged, ...staged, ...untracked])];
}

function readCurrentIosBuildNumber() {
  const configPath = NodePath.join(REPO_ROOT, "apps/mobile/app.config.ts");
  const content = NodeFS.readFileSync(configPath, "utf8");
  const match = /buildNumber:\s*"(\d+)"/.exec(content);
  return match ? Number(match[1]) : 1;
}

function bumpVersionFiles(nextVersion, nextIosBuild, includeMobile) {
  const jsonFiles = [
    "apps/server/package.json",
    "apps/web/package.json",
    "packages/contracts/package.json",
  ];
  const touchedFiles = [...jsonFiles];
  for (const rel of jsonFiles) {
    const abs = NodePath.join(REPO_ROOT, rel);
    const raw = NodeFS.readFileSync(abs, "utf8");
    const updated = raw.replace(/"version":\s*"[^"]+"/, `"version": "${nextVersion}"`);
    NodeFS.writeFileSync(abs, updated, "utf8");
  }
  if (includeMobile) {
    const configPath = NodePath.join(REPO_ROOT, "apps/mobile/app.config.ts");
    let content = NodeFS.readFileSync(configPath, "utf8");
    content = content.replace(
      /(version:\s*repoEnv\.T3CODE_MOBILE_VERSION\s*\?\?\s*)"[^"]+"/,
      `$1"${nextVersion}"`,
    );
    content = content.replace(/buildNumber:\s*"\d+"/, `buildNumber: "${nextIosBuild}"`);
    NodeFS.writeFileSync(configPath, content, "utf8");
    touchedFiles.push("apps/mobile/app.config.ts");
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

  console.log("==> Fetching latest tags from origin...");
  run("git", ["fetch", "origin", "--tags"]);

  const baseTag = getLatestReleaseTag();
  const nextVersion = opts.version || bumpPatchVersion(baseTag);
  const changedFiles = listAllChangedFilesSince(baseTag);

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
  const releaseMode = opts.forceMode || (needsShell ? "auto" : "ota");
  const nextIosBuild = readCurrentIosBuildNumber() + 1;

  console.log(`Base tag:      ${baseTag}`);
  console.log(
    `Next version:  ${nextVersion}${needsIosSubmit ? ` (iOS build ${nextIosBuild})` : ""}`,
  );
  console.log(`Changed files: ${changedFiles.length}`);
  console.log(`Desktop mode:  ${classified.desktopMode}`);
  console.log(`Mobile mode:   ${classified.mobileMode}`);
  console.log(`Release mode:  ${releaseMode}`);
  console.log(
    `iOS App Store: ${needsIosSubmit ? "build + upload + auto-submit" : "skip (OTA only)"}`,
  );

  if (opts.dryRun) {
    console.log("\n[dry-run] No files modified, no commit/push, no workflow triggered.");
    return;
  }

  const preBumpDirty = capture("git", ["status", "--porcelain"]);
  if (preBumpDirty.length > 0 && !opts.allowDirty) {
    throw new Error(
      [
        "Working tree has uncommitted changes. Commit your feature/fix changes with descriptive commit messages first so git history and release notes capture what actually changed.",
        "If you intentionally want to bundle uncommitted edits into the release-prep commit, re-run with --allow-dirty.",
      ].join("\n"),
    );
  }

  const bumpedFiles = bumpVersionFiles(nextVersion, nextIosBuild, needsIosSubmit);

  const dirty = capture("git", ["status", "--porcelain"]);
  if (dirty.length > 0) {
    console.log(`\n==> Committing version bump for Botvis v${nextVersion}...`);
    if (opts.allowDirty) {
      run("git", ["add", "-A"]);
    } else {
      run("git", ["add", "--", ...bumpedFiles]);
    }
    run("git", [
      "commit",
      "-m",
      `chore(release): prepare Botvis v${nextVersion}`,
      "-m",
      `- Release mode: ${releaseMode} (desktop=${classified.desktopMode}, mobile=${classified.mobileMode}, iosSubmit=${needsIosSubmit})`,
    ]);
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

  if (needsIosSubmit) {
    buildUploadAndSubmitIos(nextVersion, nextIosBuild);
  }

  console.log(`\n✅ Botvis v${nextVersion} release pipeline triggered successfully!`);
}

main();
