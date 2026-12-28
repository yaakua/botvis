#!/usr/bin/env node
// Exports an Expo OTA bundle (iOS/Android) into a Botvis Relay OTA directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const mobileDir = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(mobileDir, "../..");

function parseArgs(argv) {
  const opts = {
    outDir: NodePath.join(repoRoot, "apps/relay-server/.ota-releases"),
    platform: "all",
    runtimeVersion: "",
    releaseId: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      opts.outDir = NodePath.resolve(mobileDir, argv[++i]);
    } else if (arg === "--platform" && argv[i + 1]) {
      opts.platform = argv[++i];
    } else if (arg === "--runtime-version" && argv[i + 1]) {
      opts.runtimeVersion = argv[++i];
    } else if (arg === "--release" && argv[i + 1]) {
      opts.releaseId = argv[++i];
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/publish-relay-ota.mjs [--out <dir>] [--platform all|ios|android] [--runtime-version <rv>] [--release <id>]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function formatReleaseTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

function readPublicExpoConfig() {
  const raw = NodeChildProcess.execFileSync(
    "vp",
    ["exec", "expo", "config", "--type", "public", "--json"],
    {
      cwd: mobileDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  return JSON.parse(raw);
}

function resolveRuntimeVersion(explicit, expoConfig) {
  if (explicit) return explicit;
  if (typeof expoConfig.runtimeVersion === "string" && expoConfig.runtimeVersion.trim()) {
    return expoConfig.runtimeVersion.trim();
  }
  if (typeof expoConfig.version === "string" && expoConfig.version.trim()) {
    return expoConfig.version.trim();
  }
  throw new Error("Could not resolve runtimeVersion; pass --runtime-version <value> explicitly.");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const releaseId = opts.releaseId || formatReleaseTimestamp();

  console.log("[ota] Reading Expo public config...");
  const expoConfig = readPublicExpoConfig();
  const runtimeVersion = resolveRuntimeVersion(opts.runtimeVersion, expoConfig);

  const rvDir = NodePath.join(opts.outDir, runtimeVersion);
  const stagingDir = NodePath.join(rvDir, `.staging-${releaseId}`);
  const targetDir = NodePath.join(rvDir, releaseId);

  NodeFS.mkdirSync(rvDir, { recursive: true });
  NodeFS.rmSync(stagingDir, { recursive: true, force: true });

  console.log(
    `[ota] Exporting Expo bundle (platform=${opts.platform}, runtimeVersion=${runtimeVersion})...`,
  );
  NodeChildProcess.execFileSync(
    "vp",
    ["exec", "expo", "export", "--platform", opts.platform, "--output-dir", stagingDir],
    {
      cwd: mobileDir,
      stdio: "inherit",
    },
  );

  NodeFS.writeFileSync(
    NodePath.join(stagingDir, "expoConfig.json"),
    `${JSON.stringify(expoConfig, null, 2)}\n`,
    "utf8",
  );

  NodeFS.rmSync(targetDir, { recursive: true, force: true });
  NodeFS.renameSync(stagingDir, targetDir);
  NodeFS.writeFileSync(NodePath.join(rvDir, "current"), `${releaseId}\n`, "utf8");

  console.log("\n[ota] Published successfully!");
  console.log(`  Directory:       ${targetDir}`);
  console.log(`  Runtime Version: ${runtimeVersion}`);
  console.log(`  Release ID:      ${releaseId}`);
  console.log("\nRun local relay server with OTA enabled:");
  console.log(
    `  cd ${NodePath.join(repoRoot, "apps/relay-server")} && RELAY_OTA_DIR="${opts.outDir}" go run ./cmd/botvis-relay`,
  );
  console.log("\nVerify manifest locally:");
  console.log(
    `  curl -i -H "expo-platform: ios" -H "expo-runtime-version: ${runtimeVersion}" http://127.0.0.1:8080/v1/mobile/updates/manifest`,
  );
}

main();
