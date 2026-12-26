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
const serverDir = NodePath.join(repoRoot, "apps", "server");
const serverDistDir = NodePath.join(serverDir, "dist");
const binDir = NodePath.join(wailsDir, "bin");
const distDir = NodePath.join(repoRoot, "dist", "wails");
const serverPackageJsonPath = NodePath.join(serverDir, "package.json");
const rootWorkspaceYamlPath = NodePath.join(repoRoot, "pnpm-workspace.yaml");
const DEFAULT_BACKEND_URL = "https://botvis.dev";

// Keep aligned with scripts/lib/cli-external-packages.ts.
const SERVER_RUNTIME_EXTERNAL_PREFIXES = [
  "@cursor/sdk",
  "playwright-core",
  "node-pty",
  "ffi-rs",
  "@yuuang/",
  "@ff-labs/",
  "transcribe-cpp",
  "@transcribe-cpp/",
  "koffi",
  "@koromix/",
  "@napi-rs/keyring",
  "@clerk/electron-passkeys",
  "node-gyp-build",
  "node-addon-api",
  "open-computer-use",
  "bufferutil",
  "utf-8-validate",
];

const SERVER_CURSOR_RUNTIME_DEPS = [
  "@bufbuild/protobuf",
  "@connectrpc/connect",
  "@connectrpc/connect-node",
  "@connectrpc/connect-web",
  "@statsig/js-client",
  "@statsig/client-core",
  "zod",
  "undici",
  "@fastify/busboy",
];

function isServerRuntimeExternalDep(name) {
  return (
    SERVER_RUNTIME_EXTERNAL_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    SERVER_CURSOR_RUNTIME_DEPS.some((dep) => name === dep || name.startsWith(`${dep}/`))
  );
}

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
    nsis: false,
    withWeb: false,
    withServer: false,
    dev: false,
    standalone: false,
    passthrough: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--with-web") {
      args.withWeb = true;
    } else if (arg === "--with-server") {
      args.withServer = true;
    } else if (arg === "--dmg") {
      args.dmg = true;
    } else if (arg === "--nsis") {
      args.nsis = true;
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
  --nsis                     Create Windows NSIS .exe installer in dist/wails/
  --with-web                 Rebuild apps/web/dist before compiling Go binaries
  --with-server              Rebuild apps/server/dist before packaging
  --dev                      Start Vite dev server + go run ./cmd/botvis-desktop
  --standalone               Pass --standalone in --dev mode
  -h, --help                 Show this help message
`);
}

function run(cmd, cmdArgs, options = {}) {
  console.log(`> ${cmd} ${cmdArgs.join(" ")}`);
  const needsShell = NodeOS.platform() === "win32" && /\.(cmd|bat)$/i.test(cmd);
  NodeChildProcess.execFileSync(cmd, cmdArgs, {
    stdio: "inherit",
    ...(needsShell ? { shell: true } : {}),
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
  run(pnpmCmd, ["--filter", "@t3tools/web", "build"], {
    cwd: repoRoot,
    env: {
      T3CODE_WEB_SOURCEMAP: "0",
      ...process.env,
    },
  });
  if (!NodeFS.existsSync(indexPath)) {
    throw new Error(`Expected ${indexPath} after web build, but it does not exist.`);
  }
}

function ensureServerDist(forceBuild) {
  const entryPath = NodePath.join(serverDistDir, "bin.mjs");
  if (!forceBuild && NodeFS.existsSync(entryPath)) {
    console.log(`[build-wails] Using existing server dist at ${serverDistDir}`);
    return;
  }
  console.log("[build-wails] Building t3 server bundle into apps/server/dist...");
  const pnpmCmd = NodeOS.platform() === "win32" ? "pnpm.cmd" : "pnpm";
  run(pnpmCmd, ["--filter", "t3", "build:bundle"], { cwd: repoRoot });
  if (!NodeFS.existsSync(entryPath)) {
    throw new Error(`Expected ${entryPath} after server build, but it does not exist.`);
  }
}

function readWorkspaceCatalogAndPatches() {
  const raw = NodeFS.readFileSync(rootWorkspaceYamlPath, "utf8");
  const catalog = {};
  const patchedDependencies = {};
  let section = null;
  for (const line of raw.split(/\r?\n/)) {
    if (/^[A-Za-z0-9_-]+:\s*$/.test(line)) {
      section = line.trim().slice(0, -1);
      continue;
    }
    if (section === "catalog" || section === "patchedDependencies") {
      const m = line.match(/^\s{2}["']?([^"':]+)["']?:\s*["']?([^"'\s#]+)["']?/);
      if (m) {
        if (section === "catalog") {
          catalog[m[1]] = m[2];
        } else {
          patchedDependencies[m[1]] = m[2];
        }
      }
    }
  }
  return { catalog, patchedDependencies };
}

function toNodePlatform(platform) {
  if (platform === "mac") return "darwin";
  if (platform === "win") return "win32";
  return "linux";
}

function toNodeArch(arch) {
  return arch === "amd64" ? "x64" : arch;
}

function stageServerRuntime({ serverTargetDir, platform, arch, version }) {
  const targetDistDir = NodePath.join(serverTargetDir, "dist");
  NodeFS.rmSync(serverTargetDir, { recursive: true, force: true });
  NodeFS.mkdirSync(targetDistDir, { recursive: true });

  // Copy server bundle files, excluding sourcemaps to keep the desktop bundle compact.
  for (const entry of NodeFS.readdirSync(serverDistDir, { withFileTypes: true })) {
    if (entry.name.endsWith(".map")) continue;
    const src = NodePath.join(serverDistDir, entry.name);
    const dst = NodePath.join(targetDistDir, entry.name);
    NodeFS.cpSync(src, dst, { recursive: true, force: true });
  }

  // Stage only runtime external dependencies (native modules & filesystem-resolved packages).
  const serverPkg = JSON.parse(NodeFS.readFileSync(serverPackageJsonPath, "utf8"));
  const { catalog, patchedDependencies } = readWorkspaceCatalogAndPatches();
  const nodePlatform = toNodePlatform(platform);
  const nodeArch = toNodeArch(arch);

  const dependencies = {};
  for (const [depName, rawSpec] of Object.entries(serverPkg.dependencies ?? {})) {
    if (!isServerRuntimeExternalDep(depName)) continue;
    const resolvedSpec = rawSpec === "catalog:" ? catalog[depName] : rawSpec;
    if (!resolvedSpec) {
      throw new Error(`Missing catalog version for server runtime dependency "${depName}".`);
    }
    dependencies[depName] = resolvedSpec;
  }

  const stagePatched = {};
  for (const [patchKey, patchPath] of Object.entries(patchedDependencies)) {
    const atIdx = patchKey.lastIndexOf("@");
    const pkgName = atIdx > 0 ? patchKey.slice(0, atIdx) : patchKey;
    if (Object.hasOwn(dependencies, pkgName)) {
      stagePatched[patchKey] = patchPath;
    }
  }

  NodeFS.writeFileSync(
    NodePath.join(serverTargetDir, "package.json"),
    `${JSON.stringify(
      {
        name: "botvis-server-runtime",
        version: version || "1.0.0",
        private: true,
        type: "module",
        dependencies,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const wsLines = [
    "nodeLinker: hoisted",
    "supportedArchitectures:",
    `  os: [${nodePlatform}]`,
    `  cpu: [${nodeArch}]`,
    "allowBuilds:",
    "  node-pty: true",
    "  koffi: false",
    "  open-computer-use: false",
  ];
  if (Object.keys(stagePatched).length > 0) {
    wsLines.push("patchedDependencies:");
    for (const [k, v] of Object.entries(stagePatched)) {
      wsLines.push(`  "${k}": ${v}`);
    }
    NodeFS.cpSync(NodePath.join(repoRoot, "patches"), NodePath.join(serverTargetDir, "patches"), {
      recursive: true,
      force: true,
    });
  }
  NodeFS.writeFileSync(
    NodePath.join(serverTargetDir, "pnpm-workspace.yaml"),
    `${wsLines.join("\n")}\n`,
    "utf8",
  );

  const pnpmCmd = NodeOS.platform() === "win32" ? "pnpm.cmd" : "pnpm";
  run(pnpmCmd, ["install", "--prod", "--no-frozen-lockfile"], { cwd: serverTargetDir });

  // Strip foreign node-pty prebuilds and temporary pnpm workspace metadata.
  const platformKey = `${nodePlatform}-${nodeArch}`;
  const prebuildsDir = NodePath.join(serverTargetDir, "node_modules", "node-pty", "prebuilds");
  if (NodeFS.existsSync(prebuildsDir)) {
    for (const entry of NodeFS.readdirSync(prebuildsDir)) {
      if (entry !== platformKey) {
        NodeFS.rmSync(NodePath.join(prebuildsDir, entry), { recursive: true, force: true });
      }
    }
  }
  for (const cleanupPath of [
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "patches",
    NodePath.join("node_modules", ".pnpm"),
    NodePath.join("node_modules", ".modules.yaml"),
    NodePath.join("node_modules", ".pnpm-workspace-state-v1.json"),
    NodePath.join("node_modules", ".bin"),
  ]) {
    NodeFS.rmSync(NodePath.join(serverTargetDir, cleanupPath), { recursive: true, force: true });
  }

  // Keep a minimal ESM package.json so Node treats dist/*.mjs cleanly.
  NodeFS.writeFileSync(
    NodePath.join(serverTargetDir, "package.json"),
    `${JSON.stringify({ name: "botvis-server-runtime", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );

  function isStandaloneMacNodeBinary(nodePath) {
    if (!nodePath || !NodeFS.existsSync(nodePath)) return false;
    try {
      const out = NodeChildProcess.execFileSync("otool", ["-L", nodePath], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const lines = out
        .split("\n")
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean);
      for (const line of lines) {
        const dep = line.split(/\s+/)[0] ?? "";
        if (!dep.startsWith("/System/Library/") && !dep.startsWith("/usr/lib/")) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  function resolveBundledNodeBinary(platform) {
    const overridePath = process.env.BOTVIS_BUNDLE_NODE_PATH?.trim();
    if (overridePath) {
      if (platform === "mac" && !isStandaloneMacNodeBinary(overridePath)) {
        throw new Error(
          `BOTVIS_BUNDLE_NODE_PATH (${overridePath}) links non-system dylibs (e.g. Homebrew libnode) and cannot run standalone inside Botvis.app.`,
        );
      }
      return overridePath;
    }

    if (platform !== "mac") {
      return process.execPath;
    }

    const candidates = [process.execPath];
    const homeDir = NodeOS.homedir();
    const nvmDir = NodePath.join(homeDir, ".nvm", "versions", "node");
    if (NodeFS.existsSync(nvmDir)) {
      const versions = NodeFS.readdirSync(nvmDir)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((ver) => NodePath.join(nvmDir, ver, "bin", "node"));
      candidates.push(...versions);
    }
    const pathDirs = (process.env.PATH ?? "").split(NodePath.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      candidates.push(NodePath.join(dir, "node"));
    }

    const seen = new Set();
    for (const candidate of candidates) {
      if (!candidate) continue;
      let resolved = candidate;
      try {
        resolved = NodeFS.realpathSync(candidate);
      } catch {
        continue;
      }
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      if (isStandaloneMacNodeBinary(resolved)) {
        return resolved;
      }
    }

    throw new Error(
      `Cannot bundle dynamically-linked Node (${process.execPath}, e.g. Homebrew libnode.dylib) into Botvis.app. Install a standalone Node (such as via nvm or nodejs.org) or set BOTVIS_BUNDLE_NODE_PATH.`,
    );
  }

  // Bundle the host Node runtime when building natively so the desktop app is self-contained
  // even when launched from Finder/Explorer without Node on PATH.
  if (platform === hostPlatform() && arch === hostArch()) {
    const binTargetDir = NodePath.join(serverTargetDir, "bin");
    NodeFS.mkdirSync(binTargetDir, { recursive: true });
    const nodeBinName = platform === "win" ? "node.exe" : "node";
    const dstNodeBin = NodePath.join(binTargetDir, nodeBinName);
    const srcNodeBin = resolveBundledNodeBinary(platform);
    NodeFS.copyFileSync(srcNodeBin, dstNodeBin);
    if (platform !== "win") {
      NodeFS.chmodSync(dstNodeBin, 0o755);
    }
    const bundledVersion = NodeChildProcess.execFileSync(dstNodeBin, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    console.log(
      `[build-wails] Bundled standalone Node runtime (${bundledVersion} from ${srcNodeBin}) at ${dstNodeBin}`,
    );
  } else {
    console.warn(
      `[build-wails] Skipping Node binary bundling for cross-target ${platform}/${arch} (host is ${hostPlatform()}/${hostArch()}).`,
    );
  }
}

function collectMachOFiles(dir, out = []) {
  if (!NodeFS.existsSync(dir)) return out;
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = NodePath.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectMachOFiles(fullPath, out);
      continue;
    }
    if (
      entry.name.endsWith(".node") ||
      entry.name.endsWith(".dylib") ||
      entry.name === "node" ||
      entry.name === "spawn-helper"
    ) {
      out.push(fullPath);
      continue;
    }
    try {
      const st = NodeFS.statSync(fullPath);
      if ((st.mode & 0o111) !== 0 && st.size >= 4) {
        const fd = NodeFS.openSync(fullPath, "r");
        const buf = Buffer.alloc(4);
        NodeFS.readSync(fd, buf, 0, 4, 0);
        NodeFS.closeSync(fd);
        const magic = buf.readUInt32BE(0);
        if (
          magic === 0xfeedface ||
          magic === 0xfeedfacf ||
          magic === 0xcefaedfe ||
          magic === 0xcffaedfe ||
          magic === 0xcafebabe ||
          magic === 0xbebafeca
        ) {
          out.push(fullPath);
        }
      }
    } catch {}
  }
  return out;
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

export function stageWebAssets(src, dst) {
  NodeFS.rmSync(dst, { recursive: true, force: true });
  NodeFS.mkdirSync(dst, { recursive: true });
  // Exclude sourcemaps so desktop installers stay compact (matching stageServerRuntime).
  NodeFS.cpSync(src, dst, {
    recursive: true,
    force: true,
    filter: (entryPath) => !entryPath.endsWith(".map"),
  });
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
  const progressUiBin = NodePath.join(binDir, "botvis-progress-ui");

  goBuild({
    targetOS: "darwin",
    targetArch: arch,
    pkg: "./cmd/botvis-desktop",
    outPath: desktopBin,
    ldflags: desktopLdflags("-s -w", buildOpts),
  });
  goBuild({ targetOS: "darwin", targetArch: arch, pkg: "./cmd/botvis-server", outPath: serverBin });
  goBuild({
    targetOS: "darwin",
    targetArch: arch,
    pkg: "./cmd/botvis-progress-ui",
    outPath: progressUiBin,
    ldflags: "-s -w",
  });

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
  const bundledProgressUi = NodePath.join(macOSDir, "botvis-progress-ui");
  NodeFS.copyFileSync(desktopBin, bundledDesktop);
  NodeFS.copyFileSync(serverBin, bundledServer);
  NodeFS.copyFileSync(progressUiBin, bundledProgressUi);
  NodeFS.chmodSync(bundledDesktop, 0o755);
  NodeFS.chmodSync(bundledServer, 0o755);
  NodeFS.chmodSync(bundledProgressUi, 0o755);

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

  // Bundle web dist and upstream Node server inside Resources so Botvis.app is self-contained.
  stageWebAssets(webDistDir, NodePath.join(resourcesDir, "web"));
  stageServerRuntime({
    serverTargetDir: NodePath.join(resourcesDir, "server"),
    platform: "mac",
    arch,
    version: buildOpts.version,
  });

  if (NodeOS.platform() === "darwin") {
    const signIdentity = (buildOpts.signIdentity || "-").trim() || "-";
    if (signIdentity === "-") {
      run("codesign", ["--force", "--deep", "--sign", "-", appBundle]);
    } else {
      const signArgs = ["--force", "--timestamp", "--options", "runtime"];
      if (buildOpts.entitlements && NodeFS.existsSync(buildOpts.entitlements)) {
        signArgs.push("--entitlements", buildOpts.entitlements);
      }
      for (const binaryPath of collectMachOFiles(NodePath.join(resourcesDir, "server"))) {
        run("codesign", [...signArgs, "--sign", signIdentity, binaryPath]);
      }
      run("codesign", [...signArgs, "--sign", signIdentity, bundledServer]);
      run("codesign", [...signArgs, "--sign", signIdentity, bundledProgressUi]);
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
  const progressUiOut = NodePath.join(binDir, `botvis-progress-ui-windows-${arch}.exe`);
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
  goBuild({
    targetOS: "windows",
    targetArch: arch,
    pkg: "./cmd/botvis-progress-ui",
    outPath: progressUiOut,
    ldflags: "-H windowsgui -s -w",
  });

  NodeFS.copyFileSync(desktopOut, NodePath.join(outDir, "botvis-desktop.exe"));
  NodeFS.copyFileSync(serverOut, NodePath.join(outDir, "botvis-server.exe"));
  for (const file of ["icon.ico", "wails.exe.manifest", "info.json"]) {
    const src = NodePath.join(wailsDir, "build", "windows", file);
    if (NodeFS.existsSync(src)) {
      NodeFS.copyFileSync(src, NodePath.join(outDir, file));
    }
  }
  stageWebAssets(webDistDir, NodePath.join(outDir, "web"));
  stageServerRuntime({
    serverTargetDir: NodePath.join(outDir, "server"),
    platform: "win",
    arch,
    version: buildOpts.version,
  });
  console.log(`[build-wails] Packaged Windows build at ${outDir}`);

  if (buildOpts.nsis) {
    const winArch = arch === "amd64" ? "x64" : arch;
    const installerPath = NodePath.join(
      distDir,
      `Botvis-${buildOpts.version}-win32-${winArch}-setup.exe`,
    );
    createWinNsisInstaller(outDir, installerPath, buildOpts.version, progressUiOut);
  }
}

function toWindowsFileVersion(version) {
  const core = String(version || "0.1.0")
    .trim()
    .replace(/^v/i, "")
    .split(/[-+]/)[0];
  const parts = core
    .split(".")
    .map((part) => {
      const n = Number.parseInt(part, 10);
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.min(n, 65535);
    })
    .slice(0, 4);
  while (parts.length < 4) {
    parts.push(0);
  }
  return parts.join(".");
}

function resolveMakensisBinary() {
  const override = process.env.MAKENSIS_PATH?.trim();
  if (override) return override;
  if (NodeOS.platform() === "win32") {
    for (const candidate of [
      "C:\\Program Files (x86)\\NSIS\\makensis.exe",
      "C:\\Program Files\\NSIS\\makensis.exe",
    ]) {
      if (NodeFS.existsSync(candidate)) {
        return candidate;
      }
    }
    return "makensis.exe";
  }
  return "makensis";
}

function createWinNsisInstaller(sourceDir, installerPath, version, progressUiExe = "") {
  const nsiScript = NodePath.join(wailsDir, "build", "windows", "installer.nsi");
  const iconFile = NodePath.join(wailsDir, "build", "windows", "icon.ico");
  if (!NodeFS.existsSync(nsiScript)) {
    throw new Error(`NSIS installer script not found at ${nsiScript}`);
  }
  NodeFS.mkdirSync(NodePath.dirname(installerPath), { recursive: true });
  NodeFS.rmSync(installerPath, { force: true });

  const makensis = resolveMakensisBinary();
  const makensisArgs = [
    "/V3",
    `/DPRODUCT_VERSION=${version}`,
    `/DVI_VERSION=${toWindowsFileVersion(version)}`,
    `/DSOURCE_DIR=${sourceDir}`,
    `/DOUT_FILE=${installerPath}`,
    `/DICON_FILE=${iconFile}`,
  ];
  if (progressUiExe && NodeFS.existsSync(progressUiExe)) {
    makensisArgs.push(`/DPROGRESS_UI_EXE=${progressUiExe}`);
  }
  makensisArgs.push(nsiScript);
  run(makensis, makensisArgs);
  console.log(`[build-wails] Packaged Windows NSIS installer at ${installerPath}`);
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
  stageWebAssets(webDistDir, NodePath.join(outDir, "web"));
  stageServerRuntime({
    serverTargetDir: NodePath.join(outDir, "server"),
    platform: "linux",
    arch,
    version: buildOpts.version,
  });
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
      ...(NodeOS.platform() === "win32" ? { shell: true } : {}),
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
  ensureServerDist(args.withServer);
  NodeFS.mkdirSync(binDir, { recursive: true });
  NodeFS.mkdirSync(distDir, { recursive: true });

  const buildOpts = {
    version: args.version,
    backendUrl: args.backendUrl,
    signIdentity: args.signIdentity,
    entitlements: args.entitlements,
    dmg: args.dmg,
    nsis: args.nsis,
  };
  if (args.platform === "mac") {
    packageMac(args.arch, buildOpts);
  } else if (args.platform === "win") {
    packageWin(args.arch, buildOpts);
  } else if (args.platform === "linux") {
    packageLinux(args.arch, buildOpts);
  }
}

if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  main().catch((err) => {
    console.error(`[build-wails] Error: ${err.message}`);
    process.exit(1);
  });
}
