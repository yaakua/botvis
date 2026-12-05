#!/usr/bin/env node
/* oxlint-disable t3code/no-global-process-runtime -- Standalone packaging script runs outside Effect. */

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __filename = NodeURL.fileURLToPath(import.meta.url);
const __dirname = NodePath.dirname(__filename);
const repoRoot = NodePath.resolve(__dirname, "..");
const wailsDir = NodePath.join(repoRoot, "apps", "desktop-wails");
const webDistDir = NodePath.join(repoRoot, "apps", "web", "dist");
const binDir = NodePath.join(wailsDir, "bin");
const distDir = NodePath.join(repoRoot, "dist", "wails");
const serverPackageJsonPath = NodePath.join(repoRoot, "apps", "server", "package.json");
const DEFAULT_BACKEND_URL = "https://api.botvis.dev";

function readDefaultVersion() {
  try {
    const pkg = JSON.parse(NodeFS.readFileSync(serverPackageJsonPath, "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {}
  return "0.1.0";
}

function normalizeVersion(raw) {
  return String(raw).trim().replace(/^v/i, "");
}

const defaultMacEntitlementsPath = NodePath.join(wailsDir, "build", "darwin", "entitlements.plist");

function resolveDefaultMacSignIdentity() {
  const raw =
    process.env.BOTVIS_MAC_SIGN_IDENTITY ||
    process.env.MACOS_SIGN_IDENTITY ||
    process.env.APPLE_SIGN_IDENTITY ||
    "";
  return raw.trim() || "-";
}

function resolveDefaultEntitlementsPath() {
  const envPath = (process.env.BOTVIS_MAC_ENTITLEMENTS || "").trim();
  if (envPath) return envPath;
  return NodeFS.existsSync(defaultMacEntitlementsPath) ? defaultMacEntitlementsPath : "";
}

function parseArgs(argv) {
  const args = {
    platform: hostPlatform(),
    arch: hostArch(),
    version: readDefaultVersion(),
    backendUrl: process.env.BOTVIS_BACKEND_URL ?? DEFAULT_BACKEND_URL,
    signIdentity: resolveDefaultMacSignIdentity(),
    entitlements: resolveDefaultEntitlementsPath(),
    dmg: false,
    withWeb: false,
    dev: false,
    standalone: false,
    passthrough: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--with-web") {
      args.withWeb = true;
    } else if (arg === "--dmg") {
      args.dmg = true;
    } else if (arg === "--dev") {
      args.dev = true;
    } else if (arg === "--standalone") {
      args.standalone = true;
      args.passthrough.push(arg);
    } else if (arg === "--platform" && argv[i + 1]) {
      args.platform = normalizePlatform(argv[++i]);
    } else if (arg.startsWith("--platform=")) {
      args.platform = normalizePlatform(arg.slice("--platform=".length));
    } else if (arg === "--arch" && argv[i + 1]) {
      args.arch = normalizeArch(argv[++i]);
    } else if (arg.startsWith("--arch=")) {
      args.arch = normalizeArch(arg.slice("--arch=".length));
    } else if (arg === "--version" && argv[i + 1] !== undefined) {
      args.version = normalizeVersion(argv[++i]);
    } else if (arg.startsWith("--version=")) {
      args.version = normalizeVersion(arg.slice("--version=".length));
    } else if (arg === "--backend-url" && argv[i + 1] !== undefined) {
      args.backendUrl = String(argv[++i]).trim();
    } else if (arg.startsWith("--backend-url=")) {
      args.backendUrl = arg.slice("--backend-url=".length).trim();
    } else if (arg === "--sign-identity" && argv[i + 1] !== undefined) {
      args.signIdentity = String(argv[++i]).trim() || "-";
    } else if (arg.startsWith("--sign-identity=")) {
      args.signIdentity = arg.slice("--sign-identity=".length).trim() || "-";
    } else if (arg === "--entitlements" && argv[i + 1] !== undefined) {
      args.entitlements = String(argv[++i]).trim();
    } else if (arg.startsWith("--entitlements=")) {
      args.entitlements = arg.slice("--entitlements=".length).trim();
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    } else {
      args.passthrough.push(arg);
    }
  }
  return args;
}

function hostPlatform() {
  const p = NodeOS.platform();
  if (p === "darwin") return "mac";
  if (p === "win32") return "win";
  return "linux";
}

function hostArch() {
  return NodeOS.arch() === "arm64" ? "arm64" : "amd64";
}

function normalizePlatform(raw) {
  const v = String(raw).trim().toLowerCase();
  if (v === "mac" || v === "darwin" || v === "macos") return "mac";
  if (v === "win" || v === "win32" || v === "windows") return "win";
  if (v === "linux") return "linux";
  throw new Error(`Unsupported --platform "${raw}". Expected mac | win | linux.`);
}

function normalizeArch(raw) {
  const v = String(raw).trim().toLowerCase();
  if (v === "arm64" || v === "aarch64") return "arm64";
  if (v === "amd64" || v === "x64" || v === "x86_64") return "amd64";
  throw new Error(`Unsupported --arch "${raw}". Expected arm64 | amd64 | x64.`);
}

function printUsage() {
  console.log(`Usage: node scripts/build-wails-desktop.mjs [options]

Options:
  --platform mac|win|linux   Target platform (default: host ${hostPlatform()})
  --arch arm64|amd64|x64     Target CPU architecture (default: ${hostArch()})
  --version <ver>            App version to embed (default: ${readDefaultVersion()} from apps/server/package.json)
  --backend-url <url>        Default Botvis backend URL (default: ${DEFAULT_BACKEND_URL})
  --sign-identity <id>       macOS codesign identity (default: BOTVIS_MAC_SIGN_IDENTITY or "-")
  --entitlements <path>      macOS hardened-runtime entitlements plist path
  --dmg                      Create macOS .dmg installer in dist/wails/
  --with-web                 Rebuild apps/web/dist before compiling Go binaries
  --dev                      Start Vite dev server + go run ./cmd/botvis-desktop
  --standalone               Pass --standalone in --dev mode
  -h, --help                 Show this help message
`);
}

function run(cmd, cmdArgs, options = {}) {
  console.log(`> ${cmd} ${cmdArgs.join(" ")}`);
  NodeChildProcess.execFileSync(cmd, cmdArgs, {
    stdio: "inherit",
    ...options,
  });
}

function ensureWebDist(forceBuild) {
  const indexPath = NodePath.join(webDistDir, "index.html");
  if (!forceBuild && NodeFS.existsSync(indexPath)) {
    console.log(`[build-wails] Using existing web dist at ${webDistDir}`);
    return;
  }
  console.log("[build-wails] Building @t3tools/web into apps/web/dist...");
  const pnpmCmd = NodeOS.platform() === "win32" ? "pnpm.cmd" : "pnpm";
  run(pnpmCmd, ["--filter", "@t3tools/web", "build"], { cwd: repoRoot });
  if (!NodeFS.existsSync(indexPath)) {
    throw new Error(`Expected ${indexPath} after web build, but it does not exist.`);
  }
}

function goBuild({ targetOS, targetArch, pkg, outPath, ldflags = "-s -w" }) {
  NodeFS.mkdirSync(NodePath.dirname(outPath), { recursive: true });
  const env = {
    ...process.env,
    GOOS: targetOS,
    GOARCH: targetArch,
  };
  run("go", ["build", "-trimpath", `-ldflags=${ldflags}`, "-o", outPath, pkg], {
    cwd: wailsDir,
    env,
  });
}

function buildIcnsFromPng(pngPath, icnsPath) {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-iconset-"));
  const iconsetDir = NodePath.join(tmpDir, "icon.iconset");
  NodeFS.mkdirSync(iconsetDir, { recursive: true });
  try {
    const sizes = [
      [16, "icon_16x16.png"],
      [32, "icon_16x16@2x.png"],
      [32, "icon_32x32.png"],
      [64, "icon_32x32@2x.png"],
      [128, "icon_128x128.png"],
      [256, "icon_128x128@2x.png"],
      [256, "icon_256x256.png"],
      [512, "icon_256x256@2x.png"],
      [512, "icon_512x512.png"],
      [1024, "icon_512x512@2x.png"],
    ];
    for (const [px, filename] of sizes) {
      NodeChildProcess.execFileSync(
        "sips",
        ["-z", String(px), String(px), pngPath, "--out", NodePath.join(iconsetDir, filename)],
        {
          stdio: "ignore",
        },
      );
    }
    NodeChildProcess.execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath], {
      stdio: "inherit",
    });
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function copyDirRecursive(src, dst) {
  NodeFS.mkdirSync(dst, { recursive: true });
  NodeFS.cpSync(src, dst, { recursive: true, force: true });
}

function desktopLdflags(baseFlags, { version, backendUrl }) {
  const parts = [baseFlags];
  if (version) {
    parts.push(`-X main.appVersion=${version}`);
  }
  parts.push(`-X main.defaultBackendURL=${backendUrl}`);
  return parts.join(" ");
}

function renderMacInfoPlist(template, version) {
  const safeVersion = version || "0.1.0";
  return template
    .replace(
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${safeVersion}$2`,
    )
    .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${safeVersion}$2`);
}

function packageMac(arch, buildOpts) {
  const desktopBin = NodePath.join(binDir, "botvis-desktop");
  const serverBin = NodePath.join(binDir, "botvis-server");

  goBuild({
    targetOS: "darwin",
    targetArch: arch,
    pkg: "./cmd/botvis-desktop",
    outPath: desktopBin,
    ldflags: desktopLdflags("-s -w", buildOpts),
  });
  goBuild({ targetOS: "darwin", targetArch: arch, pkg: "./cmd/botvis-server", outPath: serverBin });

  const appBundle = NodePath.join(distDir, "Botvis.app");
  const contentsDir = NodePath.join(appBundle, "Contents");
  const macOSDir = NodePath.join(contentsDir, "MacOS");
  const resourcesDir = NodePath.join(contentsDir, "Resources");

  NodeFS.rmSync(appBundle, { recursive: true, force: true });
  NodeFS.mkdirSync(macOSDir, { recursive: true });
  NodeFS.mkdirSync(resourcesDir, { recursive: true });

  const plistSrc = NodePath.join(wailsDir, "build", "darwin", "Info.plist");
  const plistRaw = NodeFS.readFileSync(plistSrc, "utf8");
  NodeFS.writeFileSync(
    NodePath.join(contentsDir, "Info.plist"),
    renderMacInfoPlist(plistRaw, buildOpts.version),
    "utf8",
  );

  const bundledDesktop = NodePath.join(macOSDir, "botvis-desktop");
  const bundledServer = NodePath.join(macOSDir, "botvis-server");
  NodeFS.copyFileSync(desktopBin, bundledDesktop);
  NodeFS.copyFileSync(serverBin, bundledServer);
  NodeFS.chmodSync(bundledDesktop, 0o755);
  NodeFS.chmodSync(bundledServer, 0o755);

  const iconPng = NodePath.join(wailsDir, "assets", "icon.png");
  const icnsTarget = NodePath.join(resourcesDir, "icon.icns");
  if (NodeOS.platform() === "darwin" && NodeFS.existsSync(iconPng)) {
    try {
      buildIcnsFromPng(iconPng, icnsTarget);
    } catch (err) {
      console.warn(
        `[build-wails] Warning: iconutil failed (${err.message}); copying PNG fallback.`,
      );
      NodeFS.copyFileSync(iconPng, NodePath.join(resourcesDir, "icon.png"));
    }
  } else if (NodeFS.existsSync(iconPng)) {
    NodeFS.copyFileSync(iconPng, NodePath.join(resourcesDir, "icon.png"));
  }

  // Bundle web dist inside Resources/web so Botvis.app is self-contained.
  copyDirRecursive(webDistDir, NodePath.join(resourcesDir, "web"));

  if (NodeOS.platform() === "darwin") {
    const signIdentity = (buildOpts.signIdentity || "-").trim() || "-";
    if (signIdentity === "-") {
      run("codesign", ["--force", "--deep", "--sign", "-", appBundle]);
    } else {
      const signArgs = ["--force", "--timestamp", "--options", "runtime"];
      if (buildOpts.entitlements && NodeFS.existsSync(buildOpts.entitlements)) {
        signArgs.push("--entitlements", buildOpts.entitlements);
      }
      run("codesign", [...signArgs, "--sign", signIdentity, bundledServer]);
      run("codesign", [...signArgs, "--sign", signIdentity, bundledDesktop]);
      run("codesign", [...signArgs, "--sign", signIdentity, appBundle]);
      run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appBundle]);
    }

    if (buildOpts.dmg) {
      const dmgArch = arch === "amd64" ? "x64" : arch;
      const dmgPath = NodePath.join(distDir, `Botvis-${buildOpts.version}-darwin-${dmgArch}.dmg`);
      createMacDmg(appBundle, dmgPath, signIdentity);
    }
  }
  console.log(`[build-wails] Packaged macOS bundle at ${appBundle}`);
}

function createMacDmg(appBundle, dmgPath, signIdentity) {
  const stageDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dmg-"));
  try {
    const stagedApp = NodePath.join(stageDir, "Botvis.app");
    run("ditto", [appBundle, stagedApp]);
    NodeFS.symlinkSync("/Applications", NodePath.join(stageDir, "Applications"));
    NodeFS.rmSync(dmgPath, { force: true });
    run("hdiutil", [
      "create",
      "-volname",
      "Botvis",
      "-srcfolder",
      stageDir,
      "-ov",
      "-format",
      "UDZO",
      dmgPath,
    ]);
    if (signIdentity && signIdentity !== "-") {
      run("codesign", ["--force", "--timestamp", "--sign", signIdentity, dmgPath]);
    }
    console.log(`[build-wails] Packaged macOS DMG at ${dmgPath}`);
  } finally {
    NodeFS.rmSync(stageDir, { recursive: true, force: true });
  }
}

function packageWin(arch, buildOpts) {
  const outDir = NodePath.join(distDir, `windows-${arch}`);
  NodeFS.mkdirSync(outDir, { recursive: true });

  const desktopOut = NodePath.join(binDir, `botvis-desktop-windows-${arch}.exe`);
  const serverOut = NodePath.join(binDir, `botvis-server-windows-${arch}.exe`);
  goBuild({
    targetOS: "windows",
    targetArch: arch,
    pkg: "./cmd/botvis-desktop",
    outPath: desktopOut,
    ldflags: desktopLdflags("-H windowsgui -s -w", buildOpts),
  });
  goBuild({
    targetOS: "windows",
    targetArch: arch,
    pkg: "./cmd/botvis-server",
    outPath: serverOut,
  });

  NodeFS.copyFileSync(desktopOut, NodePath.join(outDir, "botvis-desktop.exe"));
  NodeFS.copyFileSync(serverOut, NodePath.join(outDir, "botvis-server.exe"));
  for (const file of ["icon.ico", "wails.exe.manifest", "info.json"]) {
    const src = NodePath.join(wailsDir, "build", "windows", file);
    if (NodeFS.existsSync(src)) {
      NodeFS.copyFileSync(src, NodePath.join(outDir, file));
    }
  }
  copyDirRecursive(webDistDir, NodePath.join(outDir, "web"));
  console.log(`[build-wails] Packaged Windows build at ${outDir}`);
}

function packageLinux(arch, buildOpts) {
  const outDir = NodePath.join(distDir, `linux-${arch}`);
  NodeFS.mkdirSync(outDir, { recursive: true });

  const desktopOut = NodePath.join(binDir, `botvis-desktop-linux-${arch}`);
  const serverOut = NodePath.join(binDir, `botvis-server-linux-${arch}`);
  goBuild({
    targetOS: "linux",
    targetArch: arch,
    pkg: "./cmd/botvis-desktop",
    outPath: desktopOut,
    ldflags: desktopLdflags("-s -w", buildOpts),
  });
  goBuild({ targetOS: "linux", targetArch: arch, pkg: "./cmd/botvis-server", outPath: serverOut });

  const dstDesktop = NodePath.join(outDir, "botvis-desktop");
  const dstServer = NodePath.join(outDir, "botvis-server");
  NodeFS.copyFileSync(desktopOut, dstDesktop);
  NodeFS.copyFileSync(serverOut, dstServer);
  NodeFS.chmodSync(dstDesktop, 0o755);
  NodeFS.chmodSync(dstServer, 0o755);

  for (const file of ["botvis.desktop", "dev.botvis.desktop.metainfo.xml"]) {
    const src = NodePath.join(wailsDir, "build", "linux", file);
    if (NodeFS.existsSync(src)) {
      NodeFS.copyFileSync(src, NodePath.join(outDir, file));
    }
  }
  const iconPng = NodePath.join(wailsDir, "assets", "icon.png");
  if (NodeFS.existsSync(iconPng)) {
    NodeFS.copyFileSync(iconPng, NodePath.join(outDir, "icon.png"));
  }
  copyDirRecursive(webDistDir, NodePath.join(outDir, "web"));
  console.log(`[build-wails] Packaged Linux build at ${outDir}`);
}

function waitForHTTP(urlStr, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = NodeHttp.get(urlStr, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${urlStr}`));
          return;
        }
        setTimeout(poll, 250);
      });
    };
    poll();
  });
}

async function runDev(args) {
  const devPort = process.env.PORT || "5733";
  const devURL = `http://127.0.0.1:${devPort}`;
  const pnpmCmd = NodeOS.platform() === "win32" ? "pnpm.cmd" : "pnpm";
  const vite = NodeChildProcess.spawn(
    pnpmCmd,
    ["--filter", "@t3tools/web", "dev", "--host", "127.0.0.1", "--port", devPort],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  const stopVite = () => {
    if (!vite.killed) {
      vite.kill("SIGTERM");
    }
  };
  process.on("SIGINT", stopVite);
  process.on("SIGTERM", stopVite);

  try {
    await waitForHTTP(devURL, 45_000);
    const goArgs = ["run", "./cmd/botvis-desktop", "--dev-url", devURL, ...args.passthrough];
    const desktop = NodeChildProcess.spawn("go", goArgs, {
      cwd: wailsDir,
      stdio: "inherit",
    });
    const code = await new Promise((resolve) => {
      desktop.on("exit", (exitCode) => resolve(exitCode ?? 0));
    });
    stopVite();
    process.exit(code);
  } catch (err) {
    stopVite();
    throw err;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.dev) {
    await runDev(args);
    return;
  }

  ensureWebDist(args.withWeb);
  NodeFS.mkdirSync(binDir, { recursive: true });
  NodeFS.mkdirSync(distDir, { recursive: true });

  const buildOpts = {
    version: args.version,
    backendUrl: args.backendUrl,
    signIdentity: args.signIdentity,
    entitlements: args.entitlements,
    dmg: args.dmg,
  };
  if (args.platform === "mac") {
    packageMac(args.arch, buildOpts);
  } else if (args.platform === "win") {
    packageWin(args.arch, buildOpts);
  } else if (args.platform === "linux") {
    packageLinux(args.arch, buildOpts);
  }
}

main().catch((err) => {
  console.error(`[build-wails] Error: ${err.message}`);
  process.exit(1);
});
