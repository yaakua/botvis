#!/usr/bin/env node
/* oxlint-disable t3code/no-global-process-runtime -- Standalone VM verification & release script runs outside Effect. */
// Builds, deploys, and verifies Botvis on vm-macos & windows-uvm, then optionally releases.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __filename = NodeURL.fileURLToPath(import.meta.url);
const __dirname = NodePath.dirname(__filename);
const REPO_ROOT = NodePath.resolve(__dirname, "..");
const require = NodeModule.createRequire(import.meta.url);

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
  --release             Trigger release-botvis-auto.mjs after both VMs pass verification
  --verify-only         Only verify on VMs without triggering release (default)
  --skip-checks         Skip check:changed / go test before committing
  --skip-commit         Skip auto-committing dirty working tree
  --skip-build          Skip rebuilding web/server/desktop bundles (reuse dist/wails)
  --skip-deploy         Skip deploying to VMs (only run verification against running VMs)
  --skip-ui             Skip Playwright UI checks (only run /healthz & API checks)
  --mac-only            Only deploy and verify on vm-macos
  --win-only            Only deploy and verify on windows-uvm
  --mac-host <alias>    SSH host alias for macOS VM (default: vm-macos)
  --win-host <alias>    SSH host alias for Windows VM (default: windows-uvm)
  --report-dir <path>   Directory for verification screenshots & summary JSON
  --release-mode <m>    Forward --mode <auto|ota|shell> to release-botvis-auto.mjs
  --message, -m <text>  Commit message when auto-committing pending changes
  -h, --help            Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    release: false,
    skipChecks: false,
    skipCommit: false,
    skipBuild: false,
    skipDeploy: false,
    skipUi: false,
    mac: true,
    win: true,
    macHost: process.env.BOTVIS_VM_MAC_HOST || "vm-macos",
    winHost: process.env.BOTVIS_VM_WIN_HOST || "windows-uvm",
    reportDir: NodePath.join(REPO_ROOT, "dist", "vm-verify-report"),
    releaseMode: "",
    commitMessage: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--release") opts.release = true;
    else if (arg === "--verify-only") opts.release = false;
    else if (arg === "--skip-checks") opts.skipChecks = true;
    else if (arg === "--skip-commit") opts.skipCommit = true;
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--skip-deploy") opts.skipDeploy = true;
    else if (arg === "--skip-ui") opts.skipUi = true;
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

function maybeCheckAndCommit(opts) {
  const status = capture("git", ["status", "--porcelain"]);
  if (!status) {
    console.log("==> Working tree is clean; nothing to commit.");
    return;
  }

  if (!opts.skipChecks) {
    console.log("==> Running i18n:check, check:changed, and Go desktop tests...");
    run("vp", ["run", "i18n:check"]);
    run("vp", ["run", "check:changed"]);
    run("vp", ["run", "test:desktop:wails"]);
  }

  if (opts.skipCommit) {
    console.log("==> --skip-commit set; leaving working tree uncommitted.");
    return;
  }

  const msg =
    opts.commitMessage ||
    "chore(workspace): commit pending changes before VM verification and release";
  console.log("==> Staging and committing all workspace changes...");
  run("git", ["add", "-A"]);
  run("git", ["commit", "-m", msg]);
}

function buildDesktopBundles(opts) {
  if (opts.skipBuild) {
    console.log("==> --skip-build set; reusing existing dist/wails bundles.");
    return;
  }
  if (opts.mac) {
    console.log("==> Building web + server + macOS arm64 Botvis.app...");
    run("node", [
      "scripts/build-wails-desktop.mjs",
      "--with-web",
      "--with-server",
      "--platform",
      "mac",
      "--arch",
      "arm64",
    ]);
  }
  if (opts.win) {
    console.log("==> Building Windows arm64 Wails Desktop...");
    const args = ["scripts/build-wails-desktop.mjs", "--platform", "win", "--arch", "arm64"];
    if (!opts.mac) {
      args.splice(1, 0, "--with-web", "--with-server");
    }
    run("node", args);
  }
}

function deployMacVm(macHost) {
  console.log(`\n==> Deploying Botvis.app to ${macHost}...`);
  run("ssh", [
    macHost,
    `
osascript -e 'tell application "Botvis" to quit' 2>/dev/null || true
for i in $(seq 1 20); do
  PIDS=$(pgrep -f "/Applications/Botvis.app/Contents/" || true)
  [ -z "$PIDS" ] && break
  sleep 0.5
done
PIDS=$(pgrep -f "/Applications/Botvis.app/Contents/" || true)
if [ -n "$PIDS" ]; then
  kill -TERM $PIDS 2>/dev/null || true
  sleep 2
fi
rm -rf /tmp/Botvis-install-stage
mkdir -p /tmp/Botvis-install-stage
`,
  ]);

  run(
    "bash",
    [
      "-lc",
      `COPYFILE_DISABLE=1 tar -C dist/wails -czf - Botvis.app | ssh ${macHost} 'tar -C /tmp/Botvis-install-stage -xzf -'`,
    ],
    { cwd: REPO_ROOT },
  );

  run("ssh", [
    macHost,
    `
set -e
rm -rf /Applications/Botvis.app.prev
if [ -d /Applications/Botvis.app ]; then
  mv /Applications/Botvis.app /Applications/Botvis.app.prev
fi
mv /tmp/Botvis-install-stage/Botvis.app /Applications/Botvis.app
rm -rf /Applications/Botvis.app.prev /tmp/Botvis-install-stage
xattr -dr com.apple.quarantine /Applications/Botvis.app 2>/dev/null || true
open -a /Applications/Botvis.app
for i in $(seq 1 60); do
  if curl -fsS --max-time 2 http://127.0.0.1:3773/healthz | grep -q '"ready":true'; then
    break
  fi
  sleep 0.5
done
curl -fsS http://127.0.0.1:3773/healthz
echo ""
`,
  ]);
}

function deployWinVm(winHost) {
  console.log(`\n==> Deploying windows-arm64 to ${winHost}...`);
  const tmpTar = `/tmp/botvis-win-arm64-deploy-${process.pid}.tar.gz`;
  try {
    run("bash", ["-lc", `COPYFILE_DISABLE=1 tar -C dist/wails/windows-arm64 -czf "${tmpTar}" .`], {
      cwd: REPO_ROOT,
    });
    run("scp", [
      "-q",
      tmpTar,
      `${winHost}:C:/Users/uvm/AppData/Local/Temp/botvis-win-arm64.tar.gz`,
    ]);
  } finally {
    NodeFS.rmSync(tmpTar, { force: true });
  }

  const psDeploy = `
$ErrorActionPreference = "Stop"
$installDir = "C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis"
$stageDir = "C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis.staging"
$backupDir = "C:\\Users\\uvm\\AppData\\Local\\Programs\\Botvis.prev"
$tarPath = "C:\\Users\\uvm\\AppData\\Local\\Temp\\botvis-win-arm64.tar.gz"

Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -in @("botvis-desktop.exe", "botvis-server.exe")) -or
  ($_.Name -eq "node.exe" -and $_.ExecutablePath -like "$installDir*")
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2

if (Test-Path $stageDir) { Remove-Item -Recurse -Force $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
tar.exe -xzf $tarPath -C $stageDir
Remove-Item -Force $tarPath -ErrorAction SilentlyContinue

New-Item -ItemType Directory -Force -Path "$stageDir\\server\\bin" | Out-Null
Copy-Item -Force "C:\\Program Files\\nodejs\\node.exe" "$stageDir\\server\\bin\\node.exe"

if (Test-Path $backupDir) { Remove-Item -Recurse -Force $backupDir }
if (Test-Path $installDir) { Rename-Item -Path $installDir -NewName "Botvis.prev" }
Rename-Item -Path $stageDir -NewName "Botvis"
if (Test-Path $backupDir) { Remove-Item -Recurse -Force $backupDir -ErrorAction SilentlyContinue }

$exe = "$installDir\\botvis-desktop.exe"
schtasks /Create /TN "BotvisTestLaunch" /TR "\`"$exe\`"" /SC ONCE /ST 23:59 /IT /F | Out-Null
schtasks /Run /TN "BotvisTestLaunch" | Out-Null
Start-Sleep -Seconds 1
schtasks /Delete /TN "BotvisTestLaunch" /F | Out-Null

$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:3773/healthz" -TimeoutSec 2
    if ($resp.StatusCode -eq 200 -and $resp.Content -match '"ready":true') { $ready = $true; break }
  } catch {}
  Start-Sleep -Milliseconds 500
}
Write-Output "WIN_HEALTH_READY=$ready"
if (-not $ready) { exit 1 }
`;
  runWinPowerShell(winHost, psDeploy);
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

async function verifyVm({ vm, host, outDir, skipUi }) {
  const webDir =
    vm === "mac"
      ? NodePath.join(REPO_ROOT, "dist", "wails", "Botvis.app", "Contents", "Resources", "web")
      : NodePath.join(REPO_ROOT, "dist", "wails", "windows-arm64", "web");
  const fallbackWebDir = NodePath.join(REPO_ROOT, "apps", "web", "dist");
  const resolvedWebDir = NodeFS.existsSync(webDir) ? webDir : fallbackWebDir;

  const secret = readVmSecret(vm, host);
  if (!secret) throw new Error(`Failed to read bootstrap.secret from ${host}`);

  const nativeShot = NodePath.join(outDir, `${vm}-00-native-vm.png`);
  const capturedNative = captureHostUvmWindow(vm === "mac" ? "macOS" : "Windows", nativeShot);

  const tunnelPort = await getFreePort();
  const proxyPort = await getFreePort();
  const tunnel = startSshTunnel(host, tunnelPort, 3773);
  const proxyServer = startLocalProxy({ webDir: resolvedWebDir, targetPort: tunnelPort, secret });

  try {
    await waitForPort(tunnelPort);
    await new Promise((resolve) => proxyServer.listen(proxyPort, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${proxyPort}`;

    const healthRes = await fetch(`${baseUrl}/healthz`);
    const health = await healthRes.json();
    const dataHubRes = await fetch(`${baseUrl}/api/extensions/botvis.core/data-hub`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "list_spaces", input: {} }),
    });
    const dataHubBody = await dataHubRes.json();
    const botStoreRes = await fetch(`${baseUrl}/api/extensions/botvis.core/bot-store/listings`);
    const connectorsRes = await fetch(`${baseUrl}/api/extensions/botvis.core/connectors/mcp`);

    console.log(
      `[${vm}] /healthz status=${health.status} upstreamReady=${health.upstream?.ready} ver=${health.upstream?.serverVersion}`,
    );
    console.log(
      `[${vm}] APIs: data-hub=${dataHubRes.status} (spaces=${Array.isArray(dataHubBody?.spaces) ? dataHubBody.spaces.length : "?"}), bot-store=${botStoreRes.status}, connectors=${connectorsRes.status}`,
    );

    const summary = {
      vm,
      host,
      nativeScreenshot: capturedNative ? nativeShot : null,
      healthOk: health.status === "ok" && health.upstream?.ready === true,
      serverVersion: health.upstream?.serverVersion ?? null,
      apiStatuses: {
        dataHub: dataHubRes.status,
        botStore: botStoreRes.status,
        connectors: connectorsRes.status,
      },
      pageErrors: [],
      consoleErrors: [],
      failed5xx: [],
    };

    if (skipUi) {
      return summary;
    }

    const pw = require(
      NodePath.join(REPO_ROOT, "apps", "server", "node_modules", "playwright-core"),
    );
    const pairRes = await fetch(`${baseUrl}/api/botvis/v1/remote/pairing/create`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: `vm-verify-${vm}` }),
    });
    const pairData = await pairRes.json();
    const pairCode = pairData?.code || "";

    const browser = await pw.chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    const page = await context.newPage();

    page.on("pageerror", (err) => summary.pageErrors.push(String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("favicon") && !text.includes("net::ERR_ABORTED")) {
          summary.consoleErrors.push(text);
        }
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500 && !res.url().includes("/favicon")) {
        summary.failed5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    const settle = async (ms = 2200) => {
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(ms);
    };
    const dismissOnboardingIfOpen = async () => {
      const laterBtn = page.locator('button:has-text("Later"), button:has-text("稍后")').first();
      if (await laterBtn.isVisible().catch(() => false)) {
        await laterBtn.click().catch(() => {});
        await page.waitForTimeout(500);
      }
    };

    await page.goto(`${baseUrl}/healthz`, { waitUntil: "domcontentloaded", timeout: 15000 });
    if (pairCode) {
      await page.evaluate(async (code) => {
        await fetch("/api/auth/browser-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ credential: code }),
        });
      }, pairCode);
    }

    // 1. Chat + Model Picker (+ GetToken monitor tab if available)
    await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await settle(3000);
    await dismissOnboardingIfOpen();
    await page.screenshot({ path: NodePath.join(outDir, `${vm}-01-chat.png`) });

    const modelTrigger = page
      .locator(
        'button[aria-haspopup="menu"]:has-text("Claude"), button[aria-haspopup="menu"]:has-text("Codex"), button[aria-haspopup="dialog"]:has-text("Claude"), button[aria-haspopup="dialog"]:has-text("Codex"), button:has-text("Claude Code -"), button:has-text("MiniMax-M4"), button:has-text("gpt-6-astra")',
      )
      .last();
    if (await modelTrigger.isVisible().catch(() => false)) {
      await modelTrigger.click().catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: NodePath.join(outDir, `${vm}-02-model-picker.png`) });
      // Click GetToken provider rail icon if present
      const getTokenRail = page
        .locator('button[aria-label*="GetToken" i], button[title*="GetToken" i]')
        .first();
      if (await getTokenRail.isVisible().catch(() => false)) {
        await getTokenRail.click().catch(() => {});
        await page.waitForTimeout(1500);
        await page.screenshot({ path: NodePath.join(outDir, `${vm}-02b-gettoken-monitor.png`) });
      }
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(300);
    }

    // 2. Asset Hub + Data Hub
    await page.goto(`${baseUrl}/asset-hub`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await settle(2200);
    await dismissOnboardingIfOpen();
    const dataTab = page
      .locator('button:has-text("Data tables"), button:has-text("数据表")')
      .first();
    if (await dataTab.isVisible().catch(() => false)) {
      await dataTab.click();
      await page.waitForTimeout(1500);
    }
    await page.screenshot({ path: NodePath.join(outDir, `${vm}-03-data-hub.png`) });

    // 3. Bot Store + Detail
    await page.goto(`${baseUrl}/bot-store`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await settle(2200);
    await dismissOnboardingIfOpen();
    await page.screenshot({ path: NodePath.join(outDir, `${vm}-04-bot-store.png`) });
    const detailBtn = page
      .locator('button:has-text("Details & Deps"), button:has-text("详情")')
      .first();
    if (await detailBtn.isVisible().catch(() => false)) {
      await detailBtn.click().catch(() => {});
      await page.waitForTimeout(1200);
      await page.screenshot({ path: NodePath.join(outDir, `${vm}-05-bot-store-detail.png`) });
    }

    // 4. Settings -> Providers
    await page.goto(`${baseUrl}/settings/providers`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    await settle(2200);
    await dismissOnboardingIfOpen();
    await page.screenshot({ path: NodePath.join(outDir, `${vm}-06-providers.png`) });

    // 5. Connectors
    await page.goto(`${baseUrl}/connectors`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await settle(2200);
    await dismissOnboardingIfOpen();
    await page.screenshot({ path: NodePath.join(outDir, `${vm}-07-connectors.png`) });

    await browser.close();
    console.log(
      `[${vm}] UI summary: pageErrors=${summary.pageErrors.length}, consoleErrors=${summary.consoleErrors.length}, failed5xx=${summary.failed5xx.length}`,
    );
    return summary;
  } finally {
    proxyServer.close();
    tunnel.kill("SIGTERM");
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  maybeCheckAndCommit(opts);
  buildDesktopBundles(opts);

  if (!opts.skipDeploy) {
    if (opts.mac) deployMacVm(opts.macHost);
    if (opts.win) deployWinVm(opts.winHost);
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
      }),
    );
  }

  const summaryPath = NodePath.join(opts.reportDir, "summary.json");
  NodeFS.writeFileSync(summaryPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
  console.log(`\n==> Verification report written to ${summaryPath}`);

  const failed = results.filter(
    (r) =>
      !r.healthOk ||
      r.apiStatuses.dataHub !== 200 ||
      r.apiStatuses.botStore !== 200 ||
      r.apiStatuses.connectors !== 200 ||
      r.pageErrors.length > 0 ||
      r.consoleErrors.length > 0 ||
      r.failed5xx.length > 0,
  );
  if (failed.length > 0) {
    console.error("\n❌ VM verification failed:", JSON.stringify(failed, null, 2));
    process.exit(1);
  }
  console.log("\n✅ All selected VMs passed installation, API, and UI verification!");

  if (opts.release) {
    console.log("\n==> Proceeding to release via scripts/release-botvis-auto.mjs...");
    const releaseArgs = ["scripts/release-botvis-auto.mjs"];
    if (opts.releaseMode) releaseArgs.push("--mode", opts.releaseMode);
    run("node", releaseArgs);
  }
}

main().catch((err) => {
  console.error(`[vm-verify-and-release] Error: ${err.message}`);
  process.exit(1);
});
