#!/usr/bin/env node
/* oxlint-disable t3code/no-global-process-runtime -- Standalone VM verification & release script runs outside Effect. */
// Builds, upgrades, and verifies Botvis on vm-macos & windows-uvm, then optionally releases.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { partitionUntrackedFiles } from "./release-botvis-auto.mjs";
import {
  capturePreUpgradeSnapshot,
  evaluateVmVerificationGate,
  formatVerificationMarkdown,
  normalizeVerifyVersion,
  runCoreApiVerification,
  runCoreUiVerification,
  verifyPostUpgradePreservation,
} from "./vm-core-verify.mjs";

const __filename = NodeURL.fileURLToPath(import.meta.url);
const __dirname = NodePath.dirname(__filename);
const REPO_ROOT = NodePath.resolve(__dirname, "..");
const DEFAULT_UVM_WINDOWS_VM_ID = "B5858BE9-7DB7-4BF8-B928-477376409252";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
};

function printUsage() {
  console.log(`Usage: node scripts/vm-verify-and-release.mjs [options]

Options:
  --release                  Trigger release-botvis-auto.mjs after both VMs pass verification
  --verify-only              Only verify on VMs without triggering release (default)
  --expected-version <ver>   Assert VM /healthz serverVersion matches this version
  --auto-commit              Opt in to auto-committing dirty working tree changes
  --skip-checks              Skip i18n:check, check:changed, and Go desktop tests
  --skip-commit              Kept for compatibility (auto-commit is off by default)
  --skip-build               Skip rebuilding web/server/desktop bundles (reuse dist/wails)
  --skip-deploy              Skip deploying to VMs (only run verification against running VMs)
  --skip-ui                  Skip Playwright UI checks (forbidden with --release)
  --no-auto-start-vm         Do not auto-start stopped Windows UVM via AppleScript on macOS host
  --mac-only                 Only deploy and verify on vm-macos
  --win-only                 Only deploy and verify on windows-uvm
  --mac-host <alias>         SSH host alias for macOS VM (default: vm-macos)
  --win-host <alias>         SSH host alias for Windows VM (default: windows-uvm)
  --report-dir <path>        Directory for verification screenshots & summary JSON
  --release-mode <m>         Forward --mode <auto|ota|shell> to release-botvis-auto.mjs
  --message, -m <text>       Commit message when --auto-commit is used
  -h, --help                 Show this help message
`);
}

export function parseArgs(argv) {
  const opts = {
    release: false,
    expectedVersion: "",
    autoCommit: false,
    skipChecks: false,
    skipBuild: false,
    skipDeploy: false,
    skipUi: false,
    autoStartVm: true,
    mac: true,
    win: true,
    macHost: process.env.BOTVIS_VM_MAC_HOST || "vm-macos",
    winHost: process.env.BOTVIS_VM_WIN_HOST || "windows-uvm",
    winUvmId: process.env.BOTVIS_WIN_UVM_ID || DEFAULT_UVM_WINDOWS_VM_ID,
    reportDir: NodePath.join(REPO_ROOT, "dist", "vm-verify-report"),
    releaseMode: "",
    commitMessage: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--release") opts.release = true;
    else if (arg === "--verify-only") opts.release = false;
    else if (arg === "--expected-version" && argv[i + 1]) {
      opts.expectedVersion = normalizeVerifyVersion(argv[++i]);
    } else if (arg.startsWith("--expected-version=")) {
      opts.expectedVersion = normalizeVerifyVersion(arg.slice("--expected-version=".length));
    } else if (arg === "--auto-commit") opts.autoCommit = true;
    else if (arg === "--skip-commit") opts.autoCommit = false;
    else if (arg === "--skip-checks") opts.skipChecks = true;
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--skip-deploy") opts.skipDeploy = true;
    else if (arg === "--skip-ui") opts.skipUi = true;
    else if (arg === "--no-auto-start-vm") opts.autoStartVm = false;
    else if (arg === "--mac-only") {
      opts.mac = true;
      opts.win = false;
    } else if (arg === "--win-only") {
      opts.mac = false;
      opts.win = true;
    } else if (arg === "--mac-host" && argv[i + 1]) opts.macHost = argv[++i];
    else if (arg === "--win-host" && argv[i + 1]) opts.winHost = argv[++i];
    else if (arg === "--report-dir" && argv[i + 1]) opts.reportDir = NodePath.resolve(argv[++i]);
    else if (arg === "--release-mode" && argv[i + 1]) opts.releaseMode = argv[++i];
    else if ((arg === "--message" || arg === "-m") && argv[i + 1]) opts.commitMessage = argv[++i];
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function evaluatePreVerifyWorkspacePolicy(opts, { dirtyFiles }) {
  const dirty = Array.isArray(dirtyFiles) ? dirtyFiles.filter(Boolean) : [];
  if (opts.release) {
    if (opts.skipUi) {
      throw new Error("--release forbids --skip-ui");
    }
    if (opts.skipChecks) {
      throw new Error("--release forbids --skip-checks");
    }
    if (opts.skipDeploy) {
      throw new Error("--release forbids --skip-deploy");
    }
    if (dirty.length > 0 && !opts.autoCommit) {
      const sample = dirty.slice(0, 10).join(", ");
      const more = dirty.length > 10 ? ` (+${dirty.length - 10} more)` : "";
      throw new Error(
        `Refusing --release on a dirty working tree (${dirty.length} file(s): ${sample}${more}). Commit intentionally first, or pass --auto-commit if deliberate.`,
      );
    }
  }
  return {
    shouldRunChecks: !opts.skipChecks,
    shouldAutoCommit: dirty.length > 0 && Boolean(opts.autoCommit),
  };
}

export function computeFileSha256(filePath) {
  if (!filePath || !NodeFS.existsSync(filePath)) return null;
  const hash = NodeCrypto.createHash("sha256");
  hash.update(NodeFS.readFileSync(filePath));
  return hash.digest("hex");
}

function readServerPackageVersion() {
  try {
    const pkg = JSON.parse(
      NodeFS.readFileSync(NodePath.join(REPO_ROOT, "apps", "server", "package.json"), "utf8"),
    );
    return normalizeVerifyVersion(pkg?.version || "");
  } catch {
    return "";
  }
}

function withVpEnv(extra = {}) {
  const vpBin = NodePath.join(REPO_ROOT, "node_modules", ".bin");
  return {
    ...process.env,
    PATH: `${vpBin}${NodePath.delimiter}${process.env.PATH ?? ""}`,
    ...extra,
  };
}

function run(command, args, options = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const res = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? withVpEnv(),
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (res.status !== 0 && !options.allowFail) {
    const detail = options.capture ? `\n${res.stderr || res.stdout || ""}` : "";
    throw new Error(`Command failed (${res.status}): ${command} ${args.join(" ")}${detail}`);
  }
  return res;
}

function capture(command, args, options = {}) {
  return (run(command, args, { ...options, capture: true }).stdout || "").trim();
}

function runWinPowerShell(winHost, psScript, options = {}) {
  const encoded = Buffer.from(psScript, "utf16le").toString("base64");
  const res = NodeChildProcess.spawnSync(
    "ssh",
    [winHost, `powershell -NoProfile -EncodedCommand ${encoded}`],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    },
  );
  if (res.status !== 0 && !options.allowFail) {
    throw new Error(
      `Windows VM PowerShell failed (${res.status}): ${res.stderr || res.stdout || ""}`,
    );
  }
  return res;
}

function collectDirtyFiles() {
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
  return {
    tracked: [...new Set([...unstaged, ...staged])],
    untracked,
    all: [...new Set([...unstaged, ...staged, ...untracked])],
  };
}

function runPreVerificationChecksAndOptionalCommit(opts) {
  const dirty = collectDirtyFiles();
  const policy = evaluatePreVerifyWorkspacePolicy(opts, { dirtyFiles: dirty.all });

  if (policy.shouldRunChecks) {
    console.log("==> Running i18n:check, check:changed, and Go desktop tests...");
    run("vp", ["run", "i18n:check"]);
    const checkChangedArgs = ["run", "check:changed"];
    if (opts.release) {
      checkChangedArgs.push("--require-mobile");
    }
    run("vp", checkChangedArgs);
    run("vp", ["run", "test:desktop:wails"]);
  } else {
    console.log("==> --skip-checks set; skipping static checks and Go desktop tests.");
  }

  if (!policy.shouldAutoCommit) {
    if (dirty.all.length > 0) {
      console.log(
        `==> Working tree has ${dirty.all.length} uncommitted file(s); leaving uncommitted (--auto-commit not set).`,
      );
    } else {
      console.log("==> Working tree is clean.");
    }
    return;
  }

  const { safe: safeUntracked, skipped: skippedUntracked } = partitionUntrackedFiles(
    dirty.untracked,
    (relPath) => NodeFS.statSync(NodePath.join(REPO_ROOT, relPath)).size,
  );
  if (skippedUntracked.length > 0) {
    console.warn(
      `[warn] Skipping ${skippedUntracked.length} large/media untracked file(s) from --auto-commit.`,
    );
  }
  if (dirty.tracked.length > 0) {
    run("git", ["add", "-u"]);
  }
  if (safeUntracked.length > 0) {
    run("git", ["add", "--", ...safeUntracked]);
  }
  const staged = capture("git", ["diff", "--cached", "--name-only"]);
  if (staged.length > 0) {
    const msg =
      opts.commitMessage ||
      "chore(workspace): commit pending changes before VM verification and release";
    console.log("==> Committing staged workspace changes (--auto-commit)...");
    run("git", ["commit", "-m", msg]);
  }
}

function buildWindowsAmd64ParityCheck() {
  console.log("==> Cross-compiling Windows x64 (amd64) Go binaries for release parity...");
  const wailsDir = NodePath.join(REPO_ROOT, "apps", "desktop-wails");
  const binDir = NodePath.join(wailsDir, "bin");
  NodeFS.mkdirSync(binDir, { recursive: true });
  const env = withVpEnv({ GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0" });
  const desktopOut = NodePath.join(binDir, "botvis-desktop-windows-amd64.exe");
  const serverOut = NodePath.join(binDir, "botvis-server-windows-amd64.exe");
  const progressOut = NodePath.join(binDir, "botvis-progress-ui-windows-amd64.exe");
  run(
    "go",
    ["build", "-ldflags", "-H windowsgui -s -w", "-o", desktopOut, "./cmd/botvis-desktop"],
    {
      cwd: wailsDir,
      env,
    },
  );
  run("go", ["build", "-o", serverOut, "./cmd/botvis-server"], { cwd: wailsDir, env });
  run(
    "go",
    ["build", "-ldflags", "-H windowsgui -s -w", "-o", progressOut, "./cmd/botvis-progress-ui"],
    { cwd: wailsDir, env },
  );
  return computeFileSha256(desktopOut);
}

function buildDesktopBundles(opts, expectedVersion) {
  let winAmd64Sha256 = computeFileSha256(
    NodePath.join(REPO_ROOT, "apps", "desktop-wails", "bin", "botvis-desktop-windows-amd64.exe"),
  );
  if (opts.skipBuild) {
    console.log("==> --skip-build set; reusing existing dist/wails bundles.");
  } else {
    if (opts.mac) {
      console.log(`==> Building web + server + macOS arm64 Botvis.app (v${expectedVersion})...`);
      const args = [
        "scripts/build-wails-desktop.mjs",
        "--with-web",
        "--with-server",
        "--platform",
        "mac",
        "--arch",
        "arm64",
      ];
      if (expectedVersion) args.push("--version", expectedVersion);
      run("node", args);
    }
    if (opts.win) {
      console.log(`==> Building Windows arm64 Wails Desktop (v${expectedVersion})...`);
      const args = ["scripts/build-wails-desktop.mjs", "--platform", "win", "--arch", "arm64"];
      if (expectedVersion) args.push("--version", expectedVersion);
      if (!opts.mac) {
        args.splice(1, 0, "--with-web", "--with-server");
      }
      run("node", args);
      winAmd64Sha256 = buildWindowsAmd64ParityCheck();
    }
  }

  return {
    macArtifactSha256: computeFileSha256(
      NodePath.join(
        REPO_ROOT,
        "dist",
        "wails",
        "Botvis.app",
        "Contents",
        "MacOS",
        "botvis-desktop",
      ),
    ),
    macWebIndexSha256: computeFileSha256(
      NodePath.join(
        REPO_ROOT,
        "dist",
        "wails",
        "Botvis.app",
        "Contents",
        "Resources",
        "web",
        "index.html",
      ),
    ),
    winArtifactSha256: computeFileSha256(
      NodePath.join(REPO_ROOT, "dist", "wails", "windows-arm64", "botvis-desktop.exe"),
    ),
    winWebIndexSha256: computeFileSha256(
      NodePath.join(REPO_ROOT, "dist", "wails", "windows-arm64", "web", "index.html"),
    ),
    winAmd64Sha256,
  };
}

function canSshHost(host) {
  const res = NodeChildProcess.spawnSync(
    "ssh",
    ["-o", "ConnectTimeout=4", "-o", "BatchMode=yes", host, "echo ok"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return res.status === 0;
}

async function ensureWindowsVmOnline(opts) {
  if (canSshHost(opts.winHost)) {
    return;
  }
  if (!opts.autoStartVm || process.platform !== "darwin") {
    throw new Error(`Windows VM (${opts.winHost}) is not reachable over SSH.`);
  }
  console.log(
    `\n==> Windows VM (${opts.winHost}) is offline; starting UVM instance ${opts.winUvmId}...`,
  );
  NodeChildProcess.spawnSync(
    "osascript",
    ["-e", `tell application "UVM" to start virtual machine id "${opts.winUvmId}"`],
    { encoding: "utf8", stdio: "inherit" },
  );

  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (canSshHost(opts.winHost)) {
      console.log(`==> Windows VM (${opts.winHost}) SSH is online!`);
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`Timed out waiting for Windows VM (${opts.winHost}) SSH to come online.`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = NodeNet.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });
}

function readVmSecret(vm, host) {
  if (vm === "mac") {
    return NodeChildProcess.execFileSync(
      "ssh",
      [host, "tr -d '\\r\\n' < ~/.botvis/desktop-state/bootstrap.secret"],
      { encoding: "utf8" },
    ).trim();
  }
  const res = runWinPowerShell(
    host,
    "(Get-Content -Raw 'C:\\Users\\uvm\\AppData\\Local\\Botvis\\desktop-state\\bootstrap.secret').Trim()",
    { capture: true },
  );
  return (res.stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#<") && !l.startsWith("<Objs"))
    .join("")
    .trim();
}

function startSshTunnel(sshHost, localPort, remotePort = 3773) {
  return NodeChildProcess.spawn(
    "ssh",
    [
      "-N",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=15",
      "-L",
      `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      sshHost,
    ],
    { stdio: "ignore" },
  );
}

async function waitForPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolve) => {
      const sock = NodeNet.connect(port, "127.0.0.1", () => {
        sock.destroy();
        resolve(true);
      });
      sock.on("error", () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for SSH tunnel port ${port}`);
}

async function withVmTunnel(vm, host, fn) {
  const secret = readVmSecret(vm, host);
  if (!secret) throw new Error(`Failed to read bootstrap.secret from ${host}`);
  const tunnelPort = await getFreePort();
  const tunnel = startSshTunnel(host, tunnelPort, 3773);
  try {
    await waitForPort(tunnelPort);
    return await fn({ tunnelPort, secret });
  } finally {
    tunnel.kill("SIGTERM");
  }
}

async function captureVmPreUpgradeBaseline(vm, host, runTag) {
  try {
    let prePid = "";
    if (vm === "mac") {
      const raw = capture(
        "ssh",
        [
          host,
          `
if [ ! -d /Applications/Botvis.app ]; then
  echo "NO_PREV_INSTALL"
  exit 0
fi
if ! curl -fsS --max-time 2 http://127.0.0.1:3773/healthz | grep -q '"ready":true'; then
  open -a /Applications/Botvis.app || true
  for i in $(seq 1 40); do
    if curl -fsS --max-time 2 http://127.0.0.1:3773/healthz | grep -q '"ready":true'; then
      break
    fi
    sleep 0.5
  done
fi
curl -fsS --max-time 2 http://127.0.0.1:3773/healthz >/dev/null 2>&1 || { echo "PREV_HEALTH_DOWN"; exit 0; }
PRE_PID=$(pgrep -f "/Applications/Botvis.app/Contents/MacOS/botvis-desktop" | head -n 1 || true)
echo "PRE_PID=$PRE_PID"
`,
        ],
        { allowFail: true },
      );
      if (raw.includes("NO_PREV_INSTALL") || raw.includes("PREV_HEALTH_DOWN")) {
        console.log(
          `[mac] No live pre-upgrade baseline detected (${raw.trim()}); proceeding as fresh install.`,
        );
        return { prePid: "", preSnapshot: null };
      }
      const match = /PRE_PID=(\d+)/.exec(raw);
      prePid = match ? match[1] : "";
    } else {
      const psBoot = `
$installDir = 'C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis'
$exe = Join-Path $installDir 'botvis-desktop.exe'
if (-not (Test-Path -LiteralPath $exe)) {
  Write-Output 'NO_PREV_INSTALL'
  exit 0
}
$ready = $false
try {
  $resp = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3773/healthz' -TimeoutSec 2
  if ($resp.StatusCode -eq 200 -and $resp.Content -match '"ready":true') { $ready = $true }
} catch {}
if (-not $ready) {
  schtasks /Create /TN 'BotvisPreUpgradeBootstrap' /TR "\`"$exe\`"" /SC ONCE /ST 23:59 /IT /F | Out-Null
  schtasks /Run /TN 'BotvisPreUpgradeBootstrap' | Out-Null
  Start-Sleep -Seconds 1
  schtasks /Delete /TN 'BotvisPreUpgradeBootstrap' /F | Out-Null
  for ($i = 0; $i -lt 50; $i++) {
    try {
      $resp = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3773/healthz' -TimeoutSec 2
      if ($resp.StatusCode -eq 200 -and $resp.Content -match '"ready":true') { $ready = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 500
  }
}
if (-not $ready) {
  Write-Output 'PREV_HEALTH_DOWN'
  exit 0
}
$proc = Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'botvis-desktop.exe' -and $_.ExecutablePath -like "$installDir*"
} | Select-Object -First 1
if ($proc) {
  Write-Output "PRE_PID=$($proc.ProcessId)"
} else {
  Write-Output 'PRE_PID='
}
`;
      const res = runWinPowerShell(host, psBoot, { capture: true, allowFail: true });
      const raw = res.stdout || "";
      if (raw.includes("NO_PREV_INSTALL") || raw.includes("PREV_HEALTH_DOWN")) {
        console.log(
          `[win] No live pre-upgrade baseline detected (${raw.trim()}); proceeding as fresh install.`,
        );
        return { prePid: "", preSnapshot: null };
      }
      const match = /PRE_PID=(\d+)/.exec(raw);
      prePid = match ? match[1] : "";
    }

    const preSnapshot = await withVmTunnel(vm, host, ({ tunnelPort, secret }) =>
      capturePreUpgradeSnapshot({
        baseUrl: `http://127.0.0.1:${tunnelPort}`,
        extraHeaders: { "x-botvis-local-secret": secret },
        runTag: `${vm}_${runTag}`,
      }),
    );
    console.log(
      `[${vm}] Captured pre-upgrade baseline: ver=${preSnapshot.serverVersion ?? "?"} prePid=${prePid || "?"} accounts=${preSnapshot.readyAccountIds.length} providers=${preSnapshot.readyProviderIds.length} bots=${preSnapshot.botIds.length}`,
    );
    return { prePid, preSnapshot };
  } catch (err) {
    console.warn(`[${vm}] Pre-upgrade snapshot skipped: ${err.message}`);
    return { prePid: "", preSnapshot: null };
  }
}

function deployMacVm(macHost, prePid) {
  console.log(`\n==> Upgrading Botvis.app on ${macHost} (prePid=${prePid || "none"})...`);
  run("ssh", [macHost, "rm -rf /tmp/Botvis-install-stage && mkdir -p /tmp/Botvis-install-stage"]);
  run(
    "bash",
    [
      "-lc",
      `COPYFILE_DISABLE=1 tar -C dist/wails -czf - Botvis.app | ssh ${macHost} 'tar -C /tmp/Botvis-install-stage -xzf -'`,
    ],
    { cwd: REPO_ROOT },
  );

  const safePrePid = /^\d+$/.test(String(prePid || "")) ? String(prePid) : "0";
  const out = capture("ssh", [
    macHost,
    `
set -eu
cat >/tmp/botvis-apply-verify.sh <<'EOF'
#!/bin/sh
set -eu
PRE_PID="${safePrePid}"
STAGE_APP="/tmp/Botvis-install-stage/Botvis.app"
TARGET_APP="/Applications/Botvis.app"
BACKUP_APP="/Applications/Botvis.app.prev"

osascript -e 'tell application "Botvis" to quit' 2>/dev/null || true
I=0
while [ "$I" -lt 30 ]; do
  if [ "$PRE_PID" -gt 0 ] && kill -0 "$PRE_PID" 2>/dev/null; then
    I=$((I + 1))
    sleep 0.5
    continue
  fi
  PIDS=$(pgrep -f "/Applications/Botvis.app/Contents/" || true)
  [ -z "$PIDS" ] && break
  I=$((I + 1))
  sleep 0.5
done
PIDS=$(pgrep -f "/Applications/Botvis.app/Contents/" || true)
if [ -n "$PIDS" ]; then
  kill -TERM $PIDS 2>/dev/null || true
  sleep 2
fi

rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi

if mv "$STAGE_APP" "$TARGET_APP"; then
  xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
else
  if [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$TARGET_APP" || true
  fi
  echo "MAC_UPGRADE_FAILED=move" >&2
  exit 1
fi

open -n "$TARGET_APP" >/dev/null 2>&1 || true
READY=0
for i in $(seq 1 60); do
  if curl -fsS --max-time 2 http://127.0.0.1:3773/healthz | grep -q '"ready":true'; then
    READY=1
    break
  fi
  sleep 0.5
done

if [ "$READY" -ne 1 ]; then
  echo "MAC_UPGRADE_FAILED=healthz_rolling_back" >&2
  osascript -e 'tell application "Botvis" to quit' 2>/dev/null || true
  sleep 1
  if [ -d "$BACKUP_APP" ]; then
    rm -rf "$TARGET_APP"
    mv "$BACKUP_APP" "$TARGET_APP"
    open -n "$TARGET_APP" >/dev/null 2>&1 || true
  fi
  exit 1
fi

rm -rf "$BACKUP_APP" /tmp/Botvis-install-stage /tmp/botvis-apply-verify.sh
POST_PID=$(pgrep -f "/Applications/Botvis.app/Contents/MacOS/botvis-desktop" | head -n 1 || true)
WEB_SHA=$(shasum -a 256 "$TARGET_APP/Contents/Resources/web/index.html" | awk '{print $1}')
BIN_SHA=$(shasum -a 256 "$TARGET_APP/Contents/MacOS/botvis-desktop" | awk '{print $1}')
echo "MAC_POST_PID=$POST_PID"
echo "MAC_WEB_SHA=$WEB_SHA"
echo "MAC_BIN_SHA=$BIN_SHA"
EOF
chmod +x /tmp/botvis-apply-verify.sh
/bin/sh /tmp/botvis-apply-verify.sh
`,
  ]);

  const postPid = /MAC_POST_PID=(\d+)/.exec(out)?.[1] ?? "";
  const installedWebIndexSha256 =
    /MAC_WEB_SHA=([0-9a-fA-F]{64})/.exec(out)?.[1]?.toLowerCase() ?? null;
  const installedBinarySha256 =
    /MAC_BIN_SHA=([0-9a-fA-F]{64})/.exec(out)?.[1]?.toLowerCase() ?? null;
  return { postPid, installedWebIndexSha256, installedBinarySha256 };
}

function deployWinVm(winHost, prePid) {
  console.log(`\n==> Upgrading windows-arm64 on ${winHost} (prePid=${prePid || "none"})...`);
  const tmpTar = NodePath.join(NodeOS.tmpdir(), `botvis-win-arm64-deploy-${process.pid}.tar.gz`);
  const tmpPs = NodePath.join(NodeOS.tmpdir(), `botvis-win-apply-${process.pid}.ps1`);
  const safePrePid = /^\d+$/.test(String(prePid || "")) ? Number(prePid) : 0;
  try {
    run("bash", ["-lc", `COPYFILE_DISABLE=1 tar -C dist/wails/windows-arm64 -czf "${tmpTar}" .`], {
      cwd: REPO_ROOT,
    });
    run("scp", [
      "-q",
      tmpTar,
      `${winHost}:C:/Users/uvm/AppData/Local/Temp/botvis-win-arm64.tar.gz`,
    ]);

    const psApply = `$ErrorActionPreference = 'Stop'
$targetPid = ${safePrePid}
$installDir = 'C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis'
$stageDir = 'C:\\Users\\uvm\\AppData\\Local\\Botvis\\desktop-state\\updates\\stage-verify'
$backupDir = 'C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis.prev'
$tarPath = 'C:\\Users\\uvm\\AppData\\Local\\Temp\\botvis-win-arm64.tar.gz'
$resPath = 'C:\\Users\\uvm\\AppData\\Local\\Temp\\bv-apply.res'
$logPath = 'C:\\Users\\uvm\\AppData\\Local\\Temp\\bv-apply.log'

function Write-ApplyLog([string]$msg) {
  try { Add-Content -Path $logPath -Value "$(Get-Date -Format o) $msg" -Encoding ASCII } catch {}
}

function Stop-InstallTree([string]$dir, [int]$pidHint) {
  if ($pidHint -gt 0) {
    for ($i = 0; $i -lt 30; $i++) {
      if (-not (Get-Process -Id $pidHint -ErrorAction SilentlyContinue)) { break }
      if ($i -eq 10) { Stop-Process -Id $pidHint -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Milliseconds 200
    }
  }
  $prefix = $dir.TrimEnd('\\', '/') + '\\'
  Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -in @('botvis-desktop.exe', 'botvis-server.exe')) -or
    ($_.Name -eq 'node.exe' -and $_.ExecutablePath -like "$prefix*")
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 500
}

try {
  if (Test-Path -LiteralPath $resPath) { Remove-Item -Force $resPath -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stageDir) { Remove-Item -Recurse -Force $stageDir }
  New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
  tar.exe -xzf $tarPath -C $stageDir
  Remove-Item -Force $tarPath -ErrorAction SilentlyContinue

  New-Item -ItemType Directory -Force -Path (Join-Path $stageDir 'server\\bin') | Out-Null
  Copy-Item -Force 'C:\\Program Files\\nodejs\\node.exe' (Join-Path $stageDir 'server\\bin\\node.exe')

  Stop-InstallTree $installDir $targetPid

  if (Test-Path -LiteralPath $backupDir) { Remove-Item -Recurse -Force $backupDir }
  if (Test-Path -LiteralPath $installDir) {
    Rename-Item -Path $installDir -NewName 'Botvis.prev'
  }
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  Copy-Item -Path (Join-Path $stageDir '*') -Destination $installDir -Recurse -Force
  Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue

  $exe = Join-Path $installDir 'botvis-desktop.exe'
  Start-Process -FilePath $exe -WorkingDirectory $installDir
  Write-ApplyLog "Relaunched $exe"

  $ready = $false
  for ($i = 0; $i -lt 70; $i++) {
    try {
      $resp = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3773/healthz' -TimeoutSec 2
      if ($resp.StatusCode -eq 200 -and $resp.Content -match '"ready":true') { $ready = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 500
  }

  if (-not $ready) {
    Write-ApplyLog 'Health check failed; rolling back Botvis.prev'
    Stop-InstallTree $installDir 0
    if (Test-Path -LiteralPath $backupDir) {
      if (Test-Path -LiteralPath $installDir) { Remove-Item -Recurse -Force $installDir }
      Rename-Item -Path $backupDir -NewName 'Botvis'
      Start-Process -FilePath $exe -WorkingDirectory $installDir
    }
    Set-Content -Path $resPath -Value 'WIN_UPGRADE_FAILED=healthz_rolled_back' -Encoding ASCII
    exit 1
  }

  if (Test-Path -LiteralPath $backupDir) {
    Remove-Item -Recurse -Force $backupDir -ErrorAction SilentlyContinue
  }
  $proc = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'botvis-desktop.exe' -and $_.ExecutablePath -like "$installDir*"
  } | Select-Object -First 1
  $postPid = if ($proc) { "$($proc.ProcessId)" } else { '' }
  $webSha = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $installDir 'web\\index.html')).Hash.ToLower()
  $binSha = (Get-FileHash -Algorithm SHA256 -Path $exe).Hash.ToLower()
  $lines = @(
    'WIN_UPGRADE_OK=true',
    "WIN_POST_PID=$postPid",
    "WIN_WEB_SHA=$webSha",
    "WIN_BIN_SHA=$binSha"
  )
  Set-Content -Path $resPath -Value ($lines -join "\`r\`n") -Encoding ASCII
} catch {
  Write-ApplyLog "Exception: $($_.Exception.Message)"
  Set-Content -Path $resPath -Value "WIN_UPGRADE_FAILED=$($_.Exception.Message)" -Encoding ASCII
  exit 1
}
`;
    const normalizedPs = psApply.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n");
    NodeFS.writeFileSync(tmpPs, `\ufeff${normalizedPs}`, "utf8");
    run("scp", ["-q", tmpPs, `${winHost}:C:/Users/uvm/AppData/Local/Temp/bv-apply.ps1`]);
  } finally {
    NodeFS.rmSync(tmpTar, { force: true });
    NodeFS.rmSync(tmpPs, { force: true });
  }

  const psTrigger = `
$ErrorActionPreference = 'Stop'
$resPath = 'C:\\Users\\uvm\\AppData\\Local\\Temp\\bv-apply.res'
if (Test-Path -LiteralPath $resPath) { Remove-Item -Force $resPath -ErrorAction SilentlyContinue }
$tr = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File C:\\Users\\uvm\\AppData\\Local\\Temp\\bv-apply.ps1'
schtasks /Create /TN 'BotvisApplyVerify' /TR $tr /SC ONCE /ST 23:59 /IT /F | Out-Null
schtasks /Run /TN 'BotvisApplyVerify' | Out-Null
$done = $false
for ($i = 0; $i -lt 150; $i++) {
  if (Test-Path -LiteralPath $resPath) { $done = $true; break }
  Start-Sleep -Milliseconds 500
}
schtasks /Delete /TN 'BotvisApplyVerify' /F | Out-Null
if (-not $done) {
  Write-Output 'WIN_UPGRADE_FAILED=timeout'
  exit 1
}
Get-Content -Raw $resPath
Remove-Item -Force $resPath -ErrorAction SilentlyContinue
Remove-Item -Force 'C:\\Users\\uvm\\AppData\\Local\\Temp\\bv-apply.ps1' -ErrorAction SilentlyContinue
`;
  const res = runWinPowerShell(winHost, psTrigger, { capture: true, allowFail: true });
  const out = res.stdout || "";
  if (res.status !== 0 || !out.includes("WIN_UPGRADE_OK=true")) {
    throw new Error(`Windows VM upgrade failed: ${out.trim()} ${res.stderr || ""}`.trim());
  }
  const postPid = /WIN_POST_PID=(\d+)/.exec(out)?.[1] ?? "";
  const installedWebIndexSha256 =
    /WIN_WEB_SHA=([0-9a-fA-F]{64})/.exec(out)?.[1]?.toLowerCase() ?? null;
  const installedBinarySha256 =
    /WIN_BIN_SHA=([0-9a-fA-F]{64})/.exec(out)?.[1]?.toLowerCase() ?? null;
  return { postPid, installedWebIndexSha256, installedBinarySha256 };
}

function captureHostUvmWindow(targetNameContains, outFile) {
  if (process.platform !== "darwin") return false;
  const py = `
import Quartz, subprocess, sys
wins = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements, Quartz.kCGNullWindowID)
for w in wins:
    if w.get("kCGWindowOwnerName") == "VM" and sys.argv[1] in (w.get("kCGWindowName") or ""):
        subprocess.check_call(["screencapture", "-x", "-o", "-l", str(w["kCGWindowNumber"]), sys.argv[2]])
        print("CAPTURED", sys.argv[2])
        sys.exit(0)
sys.exit(1)
`;
  const res = NodeChildProcess.spawnSync("python3", ["-c", py, targetNameContains, outFile], {
    encoding: "utf8",
  });
  return res.status === 0;
}

function isProxyPath(pathname) {
  return (
    pathname.startsWith("/api/") ||
    pathname === "/api" ||
    pathname.startsWith("/ws") ||
    pathname.startsWith("/.well-known/") ||
    pathname.startsWith("/oauth/") ||
    pathname === "/healthz" ||
    pathname.startsWith("/attachments/")
  );
}

function startLocalProxy({ webDir, targetPort, secret }) {
  const server = NodeHttp.createServer((req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    if (isProxyPath(parsed.pathname)) {
      const headers = { ...req.headers, "x-botvis-local-secret": secret };
      headers.host = `127.0.0.1:${targetPort}`;
      const proxyReq = NodeHttp.request(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: req.url,
          method: req.method,
          headers,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on("error", (err) => {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`Proxy error: ${err.message}`);
      });
      req.pipe(proxyReq);
      return;
    }

    const rel = parsed.pathname === "/" ? "/index.html" : parsed.pathname;
    let filePath = NodePath.join(webDir, decodeURIComponent(rel));
    if (!NodeFS.existsSync(filePath) || NodeFS.statSync(filePath).isDirectory()) {
      filePath = NodePath.join(webDir, "index.html");
    }
    const ext = NodePath.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
    NodeFS.createReadStream(filePath).pipe(res);
  });

  server.on("upgrade", (req, clientSocket, head) => {
    const upstream = NodeNet.connect(targetPort, "127.0.0.1", () => {
      const rawHeaders = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const v = req.rawHeaders[i + 1];
        if (k.toLowerCase() === "host") {
          rawHeaders.push(`Host: 127.0.0.1:${targetPort}`);
        } else if (k.toLowerCase() === "origin") {
          rawHeaders.push(`Origin: http://127.0.0.1:${targetPort}`);
        } else {
          rawHeaders.push(`${k}: ${v}`);
        }
      }
      rawHeaders.push(`X-Botvis-Local-Secret: ${secret}`, "", "");
      upstream.write(rawHeaders.join("\r\n"));
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });

  return server;
}

async function verifyVm({
  vm,
  host,
  outDir,
  skipUi,
  skipDeploy,
  expectedVersion,
  gitSha,
  gitDirty,
  artifactSha256,
  expectedWebIndexSha256,
  winAmd64Sha256,
  deployMeta,
  baseline,
}) {
  const webDir =
    vm === "mac"
      ? NodePath.join(REPO_ROOT, "dist", "wails", "Botvis.app", "Contents", "Resources", "web")
      : NodePath.join(REPO_ROOT, "dist", "wails", "windows-arm64", "web");
  const fallbackWebDir = NodePath.join(REPO_ROOT, "apps", "web", "dist");
  const resolvedWebDir = NodeFS.existsSync(webDir) ? webDir : fallbackWebDir;

  const nativeShot = NodePath.join(outDir, `${vm}-00-native-vm.png`);
  const capturedNative = captureHostUvmWindow(vm === "mac" ? "macOS" : "Windows", nativeShot);

  return withVmTunnel(vm, host, async ({ tunnelPort, secret }) => {
    const proxyPort = await getFreePort();
    const proxyServer = startLocalProxy({ webDir: resolvedWebDir, targetPort: tunnelPort, secret });
    try {
      await new Promise((resolve) => proxyServer.listen(proxyPort, "127.0.0.1", resolve));
      const baseUrl = `http://127.0.0.1:${proxyPort}`;

      const apiResult = await runCoreApiVerification({ baseUrl, vm });
      console.log(
        `[${vm}] /healthz ok=${apiResult.healthOk} ver=${apiResult.serverVersion ?? "?"} | Core API/CRUD checks: ${apiResult.passed}/${apiResult.total} passed`,
      );
      for (const failedCheck of apiResult.checks.filter((c) => !c.ok)) {
        console.error(`  [${vm}] FAIL ${failedCheck.id}: ${failedCheck.error}`);
      }

      const uiResult = skipUi
        ? {
            uiChecks: [],
            uiPassed: 0,
            uiFailed: 0,
            pageErrors: [],
            consoleErrors: [],
            failed5xx: [],
          }
        : await runCoreUiVerification({
            baseUrl,
            vm,
            outDir,
            pairCode: apiResult.pairCode,
          });

      if (!skipUi) {
        console.log(
          `[${vm}] Core UI checks: ${uiResult.uiPassed}/${uiResult.uiChecks.length} passed | pageErrors=${uiResult.pageErrors.length} consoleErrors=${uiResult.consoleErrors.length} failed5xx=${uiResult.failed5xx.length}`,
        );
        for (const failedUi of uiResult.uiChecks.filter((c) => !c.ok)) {
          console.error(
            `  [${vm}] UI FAIL ${failedUi.name} (${failedUi.route}): ${failedUi.error}`,
          );
        }
      }

      let upgradeVerification = null;
      if (!skipDeploy) {
        const failures = [];
        const webBundleMatched =
          !expectedWebIndexSha256 || deployMeta?.installedWebIndexSha256 === expectedWebIndexSha256;
        if (!webBundleMatched) {
          failures.push(
            `installed web/index.html sha256 mismatch (expected=${expectedWebIndexSha256}, actual=${deployMeta?.installedWebIndexSha256 ?? "missing"})`,
          );
        }
        const binaryMatched =
          !artifactSha256 || deployMeta?.installedBinarySha256 === artifactSha256;
        if (!binaryMatched) {
          failures.push(
            `installed desktop binary sha256 mismatch (expected=${artifactSha256}, actual=${deployMeta?.installedBinarySha256 ?? "missing"})`,
          );
        }
        const postPid = deployMeta?.postPid || "";
        const prePid = baseline?.prePid || "";
        if (!postPid) {
          failures.push("post-upgrade desktop process PID not found");
        } else if (prePid && postPid === prePid) {
          failures.push(`desktop PID did not restart across upgrade (pid=${postPid})`);
        }

        let preservation = null;
        if (baseline?.preSnapshot) {
          preservation = await verifyPostUpgradePreservation({
            baseUrl,
            preSnapshot: baseline.preSnapshot,
          });
          if (!preservation.ok) {
            failures.push(...preservation.failures);
          }
        }
        upgradeVerification = {
          required: true,
          ok: failures.length === 0,
          preVersion: preservation?.preVersion ?? baseline?.preSnapshot?.serverVersion ?? null,
          postVersion: preservation?.postVersion ?? apiResult.serverVersion,
          prePid: prePid || null,
          postPid: postPid || null,
          webBundleMatched,
          binaryMatched,
          sentinelVerified: Boolean(preservation?.sentinelVerified),
          preservedAccounts: preservation?.preservedAccounts ?? 0,
          preservedProviders: preservation?.preservedProviders ?? 0,
          preservedBots: preservation?.preservedBots ?? 0,
          failures,
          ...(failures.length > 0 ? { error: failures.join("; ") } : {}),
        };
      }

      return {
        vm,
        host,
        skipUi,
        gitSha,
        gitDirty,
        expectedVersion: expectedVersion || null,
        artifactSha256: artifactSha256 || null,
        ...(vm === "win" ? { winAmd64Sha256: winAmd64Sha256 || null } : {}),
        verifiedAt: new Date().toISOString(),
        nativeScreenshot: capturedNative ? nativeShot : null,
        healthOk: apiResult.healthOk,
        serverVersion: apiResult.serverVersion,
        apiPassed: apiResult.passed,
        apiFailed: apiResult.failed,
        apiTotal: apiResult.total,
        apiChecks: apiResult.checks,
        uiPassed: uiResult.uiPassed,
        uiFailed: uiResult.uiFailed,
        uiChecks: uiResult.uiChecks,
        pageErrors: uiResult.pageErrors,
        consoleErrors: uiResult.consoleErrors,
        failed5xx: uiResult.failed5xx,
        ...(upgradeVerification ? { upgradeVerification } : {}),
      };
    } finally {
      proxyServer.close();
    }
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  runPreVerificationChecksAndOptionalCommit(opts);

  const expectedVersion = opts.expectedVersion || readServerPackageVersion();
  const gitSha = capture("git", ["rev-parse", "HEAD"]);
  const gitDirty = collectDirtyFiles().all.length > 0;
  const artifacts = buildDesktopBundles(opts, expectedVersion);

  if (opts.win) {
    await ensureWindowsVmOnline(opts);
  }

  const runTag = `${Date.now().toString(36)}_${NodeCrypto.randomBytes(2).toString("hex")}`;
  const baselines = { mac: null, win: null };
  const deployMetas = { mac: null, win: null };

  if (!opts.skipDeploy) {
    if (opts.mac) {
      baselines.mac = await captureVmPreUpgradeBaseline("mac", opts.macHost, runTag);
      deployMetas.mac = deployMacVm(opts.macHost, baselines.mac.prePid);
    }
    if (opts.win) {
      baselines.win = await captureVmPreUpgradeBaseline("win", opts.winHost, runTag);
      deployMetas.win = deployWinVm(opts.winHost, baselines.win.prePid);
    }
  }

  NodeFS.mkdirSync(opts.reportDir, { recursive: true });
  const results = [];
  if (opts.mac) {
    results.push(
      await verifyVm({
        vm: "mac",
        host: opts.macHost,
        outDir: opts.reportDir,
        skipUi: opts.skipUi,
        skipDeploy: opts.skipDeploy,
        expectedVersion,
        gitSha,
        gitDirty,
        artifactSha256: artifacts.macArtifactSha256,
        expectedWebIndexSha256: artifacts.macWebIndexSha256,
        winAmd64Sha256: null,
        deployMeta: deployMetas.mac,
        baseline: baselines.mac,
      }),
    );
  }
  if (opts.win) {
    results.push(
      await verifyVm({
        vm: "win",
        host: opts.winHost,
        outDir: opts.reportDir,
        skipUi: opts.skipUi,
        skipDeploy: opts.skipDeploy,
        expectedVersion,
        gitSha,
        gitDirty,
        artifactSha256: artifacts.winArtifactSha256,
        expectedWebIndexSha256: artifacts.winWebIndexSha256,
        winAmd64Sha256: artifacts.winAmd64Sha256,
        deployMeta: deployMetas.win,
        baseline: baselines.win,
      }),
    );
  }

  const gateOptions = {
    expectedVersion,
    requireExpectedVersion: opts.release || !opts.skipBuild,
    allowSkipUi: opts.skipUi && !opts.release,
  };

  const summaryPath = NodePath.join(opts.reportDir, "summary.json");
  const reportMdPath = NodePath.join(opts.reportDir, "report.md");
  NodeFS.writeFileSync(summaryPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  NodeFS.writeFileSync(reportMdPath, formatVerificationMarkdown(results, gateOptions), "utf8");
  console.log(`\n==> Verification report written to ${summaryPath} and ${reportMdPath}`);

  const failed = results
    .map((r) => ({ vm: r.vm, gate: evaluateVmVerificationGate(r, gateOptions) }))
    .filter((entry) => !entry.gate.passed);
  if (failed.length > 0) {
    console.error("\n❌ VM verification failed:", JSON.stringify(failed, null, 2));
    process.exit(1);
  }
  console.log(
    "\n✅ All selected VMs passed upgrade, preservation, core API/CRUD, store app launch, and UI verification!",
  );

  if (opts.release) {
    console.log("\n==> Proceeding to release via scripts/release-botvis-auto.mjs...");
    const releaseArgs = ["scripts/release-botvis-auto.mjs", "--verify-report", summaryPath];
    if (!opts.autoCommit) {
      releaseArgs.push("--strict-clean");
    }
    if (opts.releaseMode) releaseArgs.push("--mode", opts.releaseMode);
    run("node", releaseArgs);
  }
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[vm-verify-and-release] Error: ${err.message}`);
    process.exit(1);
  });
}
