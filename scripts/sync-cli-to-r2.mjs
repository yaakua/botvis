#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";

const DEFAULT_BUCKET = "botvis-releases";
const DEFAULT_PUBLIC_BASE_URL = "https://downloads.botvis.dev";
const DEFAULT_PREFIX = "cli";
const ALL_PROVIDERS = ["codex", "opencode", "antigravity", "claude", "device-tools"];

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const MUTABLE_CACHE_CONTROL = "public, max-age=300, must-revalidate";

const CODEX_PINNED_VERSION = "0.166.0";
const CODEX_TARGETS = [
  { key: "darwin-arm64", target: "aarch64-apple-darwin" },
  { key: "darwin-x64", target: "x86_64-apple-darwin" },
  { key: "linux-arm64", target: "aarch64-unknown-linux-musl" },
  { key: "linux-x64", target: "x86_64-unknown-linux-musl" },
  { key: "win32-arm64", target: "aarch64-pc-windows-msvc" },
  { key: "win32-x64", target: "x86_64-pc-windows-msvc" },
];

const OPENCODE_PINNED_VERSION = "1.19.3";
const OPENCODE_TARGETS = [
  { key: "darwin-arm64", fileName: "opencode-darwin-arm64.zip" },
  { key: "darwin-x64", fileName: "opencode-darwin-x64-baseline.zip" },
  { key: "linux-arm64", fileName: "opencode-linux-arm64.tar.gz" },
  { key: "linux-x64", fileName: "opencode-linux-x64-baseline.tar.gz" },
  { key: "win32-arm64", fileName: "opencode-windows-arm64.zip" },
  { key: "win32-x64", fileName: "opencode-windows-x64-baseline.zip" },
];

const ANTIGRAVITY_MANIFEST_BASE =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const ANTIGRAVITY_TARGETS = [
  { target: "darwin_arm64", folder: "darwin-arm", fileName: "cli_mac_arm64.tar.gz" },
  { target: "darwin_amd64", folder: "darwin-x64", fileName: "cli_mac_x64.tar.gz" },
  { target: "linux_arm64", folder: "linux-arm", fileName: "cli_linux_arm64.tar.gz" },
  { target: "linux_amd64", folder: "linux-x64", fileName: "cli_linux_x64.tar.gz" },
  { target: "linux_arm64_musl", folder: "linux-arm-musl", fileName: "cli_linux_arm64_musl.tar.gz" },
  { target: "linux_amd64_musl", folder: "linux-x64-musl", fileName: "cli_linux_x64_musl.tar.gz" },
  { target: "windows_arm64", folder: "windows-arm", fileName: "cli_windows_arm64.exe" },
  { target: "windows_amd64", folder: "windows-x64", fileName: "cli_windows_x64.exe" },
];

const CLAUDE_UPSTREAM_RELEASES_BASE = "https://downloads.claude.ai/claude-code-releases";

const DEVICE_TOOL_VERSIONS_PATH = new URL(
  "../apps/server/src/device/deviceToolVersions.json",
  import.meta.url,
);
const DEVICE_TOOL_SPECS = [
  {
    name: "expo-device-hub",
    entry: ["dist", "server", "cli.mjs"],
    targets: [
      { key: "darwin-arm64", os: "darwin", cpu: "arm64" },
      { key: "darwin-x64", os: "darwin", cpu: "x64" },
      { key: "linux-arm64", os: "linux", cpu: "arm64", libc: "glibc" },
      { key: "linux-x64", os: "linux", cpu: "x64", libc: "glibc" },
      { key: "win32-arm64", os: "win32", cpu: "arm64" },
      { key: "win32-x64", os: "win32", cpu: "x64" },
    ],
  },
  {
    name: "agent-device",
    entry: ["bin", "agent-device.mjs"],
    targets: [{ key: "any" }],
  },
];

function printUsage() {
  console.log(`Usage: node scripts/sync-cli-to-r2.mjs [options]

Syncs latest official CLI binaries (Codex, OpenCode, Antigravity, Claude Code)
and installer scripts to Cloudflare R2 so Botvis clients download from R2 first.

Options:
  --only <list>            Comma-separated providers (${ALL_PROVIDERS.join(",")})
  --bucket <name>          R2 bucket name (default: env R2_BUCKET or ${DEFAULT_BUCKET})
  --public-base-url <url>  Public CDN base URL (default: env R2_PUBLIC_BASE_URL or ${DEFAULT_PUBLIC_BASE_URL})
  --prefix <prefix>        Key prefix inside bucket (default: ${DEFAULT_PREFIX})
  --force                  Re-download and re-upload even if object already exists in R2
  --dry-run                Discover upstream releases and print sync plan without uploading
  -h, --help               Show this help message

Required env vars (unless --dry-run):
  R2_ACCOUNT_ID
  R2_ACCESS_KEY_ID
  R2_SECRET_ACCESS_KEY
`);
}

export function parseArgs(argv) {
  const args = {
    only: [...ALL_PROVIDERS],
    bucket: (process.env.R2_BUCKET || DEFAULT_BUCKET).trim(),
    publicBaseUrl: (process.env.R2_PUBLIC_BASE_URL || DEFAULT_PUBLIC_BASE_URL)
      .trim()
      .replace(/\/+$/u, ""),
    prefix: DEFAULT_PREFIX,
    force: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--force") {
      args.force = true;
    } else if (arg === "--only") {
      const value = argv[++i] ?? "";
      const selected = value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      for (const item of selected) {
        if (!ALL_PROVIDERS.includes(item)) {
          throw new Error(
            `Unknown provider "${item}" in --only. Valid providers: ${ALL_PROVIDERS.join(", ")}`,
          );
        }
      }
      if (selected.length > 0) args.only = [...new Set(selected)];
    } else if (arg === "--bucket") {
      args.bucket = (argv[++i] ?? "").trim();
    } else if (arg === "--public-base-url") {
      args.publicBaseUrl = (argv[++i] ?? "").trim().replace(/\/+$/u, "");
    } else if (arg === "--prefix") {
      args.prefix = (argv[++i] ?? "").trim().replace(/^\/+|\/+$/gu, "");
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return args;
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(\S.*)$/u.exec(line.trim());
    if (match) {
      map.set(match[2], match[1].toLowerCase());
    }
  }
  return map;
}

function buildFetchHeaders(url) {
  const headers = { "User-Agent": "botvis-cli-r2-sync/1.0" };
  if (url.startsWith("https://api.github.com/") && process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    headers.Accept = "application/vnd.github+json";
  }
  return headers;
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: buildFetchHeaders(url),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return await response.text();
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: buildFetchHeaders(url),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  return await response.json();
}

async function fetchJsonOrNull(url) {
  try {
    return await fetchJson(url);
  } catch {
    return null;
  }
}

async function downloadAndHash(url, destinationPath, algorithm) {
  const response = await fetch(url, {
    headers: buildFetchHeaders(url),
    signal: AbortSignal.timeout(20 * 60_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} downloading ${url}`);
  }
  const hash = NodeCrypto.createHash(algorithm);
  let bytes = 0;
  const tap = new NodeStream.Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await NodeStreamPromises.pipeline(
    NodeStream.Readable.fromWeb(response.body),
    tap,
    NodeFS.createWriteStream(destinationPath, { mode: 0o600 }),
  );
  return { digest: hash.digest("hex").toLowerCase(), bytes };
}

function createR2Client(args) {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();

  if (!args.dryRun && (!accountId || !accessKeyId || !secretAccessKey)) {
    throw new Error(
      "Missing R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, or R2_SECRET_ACCESS_KEY environment variables.",
    );
  }

  const endpoint = accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "";
  const awsEnv = {
    ...process.env,
    AWS_ACCESS_KEY_ID: accessKeyId,
    AWS_SECRET_ACCESS_KEY: secretAccessKey,
    AWS_DEFAULT_REGION: "auto",
  };

  function publicUrl(key) {
    return `${args.publicBaseUrl}/${key}`;
  }

  function objectKey(relativePath) {
    return args.prefix ? `${args.prefix}/${relativePath}` : relativePath;
  }

  function headObject(key) {
    if (args.dryRun) return null;
    const result = NodeChildProcess.spawnSync(
      "aws",
      [
        "s3api",
        "head-object",
        "--bucket",
        args.bucket,
        "--key",
        key,
        "--endpoint-url",
        endpoint,
        "--output",
        "json",
      ],
      { env: awsEnv, encoding: "utf8" },
    );
    if (result.status !== 0) return null;
    try {
      const parsed = JSON.parse(result.stdout);
      return {
        contentLength: typeof parsed.ContentLength === "number" ? parsed.ContentLength : null,
        etag: typeof parsed.ETag === "string" ? parsed.ETag : null,
      };
    } catch {
      return { contentLength: null, etag: null };
    }
  }

  function uploadFile(localPath, key, { cacheControl, contentType }) {
    if (args.dryRun) {
      console.log(`  [dry-run] upload ${key} (${contentType ?? "binary"})`);
      return;
    }
    const cliArgs = [
      "s3",
      "cp",
      localPath,
      `s3://${args.bucket}/${key}`,
      "--endpoint-url",
      endpoint,
      "--cache-control",
      cacheControl,
    ];
    if (contentType) {
      cliArgs.push("--content-type", contentType);
    }
    const result = NodeChildProcess.spawnSync("aws", cliArgs, {
      env: awsEnv,
      stdio: "inherit",
    });
    if (result.status !== 0) {
      throw new Error(`aws s3 cp failed for ${key} (exit ${result.status})`);
    }
  }

  function uploadString(content, key, { cacheControl, contentType }, workDir) {
    if (args.dryRun) {
      console.log(`  [dry-run] upload ${key} (${Buffer.byteLength(content)} bytes)`);
      return;
    }
    const tempPath = NodePath.join(
      workDir,
      `upload-${NodeCrypto.randomBytes(6).toString("hex")}-${NodePath.basename(key)}`,
    );
    NodeFS.writeFileSync(tempPath, content, "utf8");
    try {
      uploadFile(tempPath, key, { cacheControl, contentType });
    } finally {
      NodeFS.rmSync(tempPath, { force: true });
    }
  }

  return { publicUrl, objectKey, headObject, uploadFile, uploadString };
}

export function buildClaudeInstallSh(cliBaseUrl) {
  const mirrorReleases = `${cliBaseUrl}/claude/claude-code-releases`;
  return `#!/usr/bin/env bash
set -euo pipefail

TARGET="\${1:-}"
if [[ -n "$TARGET" ]] && [[ ! "$TARGET" =~ ^(stable|latest|[0-9]+\\.[0-9]+\\.[0-9]+(-[^[:space:]]+)?)$ ]]; then
  echo "Usage: $0 [stable|latest|VERSION]" >&2
  exit 1
fi

if [ "$(id -u)" -eq 0 ] && [ -n "\${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ] && [ -z "\${CLAUDE_INSTALL_ALLOW_SUDO:-}" ]; then
  echo "Error: do not run this installer with sudo." >&2
  exit 1
fi

MIRROR_BASE_URL="\${BOTVIS_CLAUDE_MIRROR_URL:-${mirrorReleases}}"
UPSTREAM_BASE_URL="https://downloads.claude.ai/claude-code-releases"
DOWNLOAD_DIR="$HOME/.claude/downloads"

DOWNLOADER=""
if command -v curl >/dev/null 2>&1; then
  DOWNLOADER="curl"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOADER="wget"
else
  echo "Either curl or wget is required." >&2
  exit 1
fi

download_raw() {
  local url="$1"
  local output="\${2:-}"
  if [ "$DOWNLOADER" = "curl" ]; then
    if [ -n "$output" ]; then
      curl -fsSL -o "$output" "$url"
    else
      curl -fsSL "$url"
    fi
  else
    if [ -n "$output" ]; then
      wget -q -O "$output" "$url"
    else
      wget -q -O - "$url"
    fi
  fi
}

download_with_fallback() {
  local rel_path="$1"
  local output="\${2:-}"
  if download_raw "$MIRROR_BASE_URL/$rel_path" "$output"; then
    return 0
  fi
  echo "Mirror unavailable for $rel_path, falling back to official downloads.claude.ai..." >&2
  download_raw "$UPSTREAM_BASE_URL/$rel_path" "$output"
}

get_checksum_from_manifest() {
  local json="$1"
  local platform="$2"
  json=$(echo "$json" | tr -d '\\n\\r\\t' | sed 's/ \\+/ /g')
  if [[ $json =~ \\"$platform\\"[[:space:]]*:[[:space:]]*[{][^{}]*\\"checksum\\"[[:space:]]*:[[:space:]]*\\"([a-f0-9]{64})\\" ]]; then
    echo "\${BASH_REMATCH[1]}"
    return 0
  fi
  return 1
}

case "$(uname -s)" in
  Darwin) os="darwin" ;;
  Linux) os="linux" ;;
  *) echo "Unsupported operating system: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64) arch="x64" ;;
  arm64|aarch64) arch="arm64" ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

if [ "$os" = "darwin" ] && [ "$arch" = "x64" ]; then
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
    arch="arm64"
  fi
fi

if [ "$os" = "linux" ]; then
  if [ -f /lib/libc.musl-x86_64.so.1 ] || [ -f /lib/libc.musl-aarch64.so.1 ] || ldd /bin/ls 2>&1 | grep -q musl; then
    platform="linux-\${arch}-musl"
  else
    platform="linux-\${arch}"
  fi
else
  platform="\${os}-\${arch}"
fi

mkdir -p "$DOWNLOAD_DIR"

channel="latest"
if [ "$TARGET" = "stable" ]; then
  channel="stable"
fi

if [[ "$TARGET" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+ ]]; then
  version="$TARGET"
else
  version="$(download_with_fallback "$channel" | tr -d '[:space:]')"
fi

if [[ ! "$version" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+ ]]; then
  echo "Failed to resolve a valid Claude Code version (got: $version)." >&2
  exit 1
fi

echo "Downloading Claude Code v$version ($platform) via Botvis R2 mirror..."
manifest_json="$(download_with_fallback "$version/manifest.json")"
if command -v jq >/dev/null 2>&1; then
  checksum="$(echo "$manifest_json" | jq -r ".platforms[\\"$platform\\"].checksum // empty")"
else
  checksum="$(get_checksum_from_manifest "$manifest_json" "$platform" || true)"
fi

if [[ ! "$checksum" =~ ^[a-f0-9]{64}$ ]]; then
  echo "Platform $platform not found in manifest for v$version." >&2
  exit 1
fi

binary_path="$DOWNLOAD_DIR/claude-$version-$platform"
download_with_fallback "$version/$platform/claude" "$binary_path"

if [ "$os" = "darwin" ]; then
  actual="$(shasum -a 256 "$binary_path" | cut -d' ' -f1)"
else
  actual="$(sha256sum "$binary_path" | cut -d' ' -f1)"
fi

if [ "$actual" != "$checksum" ]; then
  echo "SHA-256 verification failed for Claude Code v$version." >&2
  rm -f "$binary_path"
  exit 1
fi

chmod +x "$binary_path"
echo "Setting up Claude Code..."

install_offline() {
  local data_home="\${XDG_DATA_HOME:-$HOME/.local/share}"
  local versions_dir="$data_home/claude/versions"
  local bin_dir="$HOME/.local/bin"
  mkdir -p "$versions_dir" "$bin_dir"
  cp "$binary_path" "$versions_dir/$version"
  chmod 755 "$versions_dir/$version"
  ln -sf "$versions_dir/$version" "$bin_dir/claude"
  echo "Installed Claude Code v$version directly to $bin_dir/claude"
}

if ! (cd "$DOWNLOAD_DIR" && "$binary_path" install \${TARGET:+"$TARGET"}); then
  echo "Native installer could not complete online setup; completing offline installation from verified binary..." >&2
  install_offline
fi

rm -f "$binary_path"
echo ""
echo "Claude Code v$version installation complete!"
echo "If 'claude' is not on your PATH yet, add: export PATH=\\"$HOME/.local/bin:\\$PATH\\""
`;
}

export function buildClaudeInstallPs1(cliBaseUrl) {
  const mirrorReleases = `${cliBaseUrl}/claude/claude-code-releases`;
  return `param(
    [Parameter(Position=0)]
    [ValidatePattern('^(stable|latest|\\d+\\.\\d+\\.\\d+(-[^\\s]+)?)$')]
    [string]$Target = "latest"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = 'SilentlyContinue'

if (-not [Environment]::Is64BitProcess) {
    Write-Error "Claude Code requires 64-bit Windows."
    exit 1
}

$MIRROR_BASE_URL = if ($env:BOTVIS_CLAUDE_MIRROR_URL) { $env:BOTVIS_CLAUDE_MIRROR_URL.TrimEnd('/') } else { "${mirrorReleases}" }
$UPSTREAM_BASE_URL = "https://downloads.claude.ai/claude-code-releases"
$DOWNLOAD_DIR = "$env:USERPROFILE\\.claude\\downloads"
$platform = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win32-arm64" } else { "win32-x64" }
New-Item -ItemType Directory -Force -Path $DOWNLOAD_DIR | Out-Null

function Invoke-RestWithFallback([string]$RelPath) {
    try {
        return Invoke-RestMethod -Uri "$MIRROR_BASE_URL/$RelPath" -ErrorAction Stop
    } catch {
        Write-Warning "Botvis R2 mirror unavailable for $RelPath, falling back to downloads.claude.ai..."
        return Invoke-RestMethod -Uri "$UPSTREAM_BASE_URL/$RelPath" -ErrorAction Stop
    }
}

function Invoke-DownloadWithFallback([string]$RelPath, [string]$OutFile) {
    try {
        Invoke-WebRequest -Uri "$MIRROR_BASE_URL/$RelPath" -OutFile $OutFile -ErrorAction Stop
    } catch {
        Write-Warning "Botvis R2 mirror unavailable for $RelPath, falling back to downloads.claude.ai..."
        Invoke-WebRequest -Uri "$UPSTREAM_BASE_URL/$RelPath" -OutFile $OutFile -ErrorAction Stop
    }
}

$version = if ($Target -match '^\\d+\\.\\d+\\.\\d+') {
    $Target
} else {
    (Invoke-RestWithFallback $Target).ToString().Trim()
}

if ($version -notmatch '^\\d+\\.\\d+\\.\\d+') {
    Write-Error "Failed to resolve a valid Claude Code version: $version"
    exit 1
}

Write-Output "Downloading Claude Code v$version ($platform) via Botvis R2 mirror..."
$manifest = Invoke-RestWithFallback "$version/manifest.json"
$checksum = $manifest.platforms.$platform.checksum
if (-not $checksum) {
    Write-Error "Platform $platform not found in manifest for v$version"
    exit 1
}

$binaryPath = "$DOWNLOAD_DIR\\claude-$version-$platform.exe"
Invoke-DownloadWithFallback "$version/$platform/claude.exe" $binaryPath

$actualChecksum = (Get-FileHash -Path $binaryPath -Algorithm SHA256).Hash.ToLower()
if ($actualChecksum -ne $checksum.ToLower()) {
    Remove-Item -Force $binaryPath
    Write-Error "SHA-256 verification failed for Claude Code v$version."
    exit 1
}

Write-Output "Setting up Claude Code..."
$installExitCode = 1
try {
    & $binaryPath install $Target
    $installExitCode = $LASTEXITCODE
} catch {
    $installExitCode = 1
}

if ($installExitCode -ne 0) {
    Write-Warning "Native installer could not complete online setup; installing verified binary directly..."
    $binDir = "$env:USERPROFILE\\.local\\bin"
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    Copy-Item -Force $binaryPath "$binDir\\claude.exe"
}

Start-Sleep -Seconds 1
Remove-Item -Force -ErrorAction SilentlyContinue $binaryPath
Write-Output ""
Write-Output "Claude Code v$version installation complete!"
`;
}

export function buildCodexInstallSh(cliBaseUrl) {
  const codexBase = `${cliBaseUrl}/codex`;
  return `#!/usr/bin/env sh
set -eu

MIRROR_BASE="\${BOTVIS_CODEX_MIRROR_URL:-${codexBase}}"
OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Darwin) os_key="darwin" ;;
  Linux) os_key="linux" ;;
  *) echo "Unsupported operating system: $OS" >&2; exit 1 ;;
esac

case "$ARCH" in
  x86_64|amd64) arch_key="x64" ;;
  arm64|aarch64) arch_key="arm64" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

if [ "$os_key" = "darwin" ] && [ "$arch_key" = "x64" ]; then
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
    arch_key="arm64"
  fi
fi

PLATFORM_KEY="\${os_key}-\${arch_key}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

MANIFEST_FILE="$TMP_DIR/latest.json"
curl -fsSL "$MIRROR_BASE/latest.json" -o "$MANIFEST_FILE"

if command -v node >/dev/null 2>&1; then
  PARSED="$(node -e '
    const fs = require("fs");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const t = m.targets && m.targets[process.argv[2]];
    if (!t) process.exit(1);
    console.log([m.version, t.url, t.upstreamUrl || "", t.sha256].join("\\n"));
  ' "$MANIFEST_FILE" "$PLATFORM_KEY")"
elif command -v python3 >/dev/null 2>&1; then
  PARSED="$(python3 -c '
import json, sys
m = json.load(open(sys.argv[1]))
t = (m.get("targets") or {}).get(sys.argv[2])
if not t: sys.exit(1)
print(m["version"])
print(t["url"])
print(t.get("upstreamUrl") or "")
print(t["sha256"])
' "$MANIFEST_FILE" "$PLATFORM_KEY")"
else
  echo "node or python3 is required to parse the Codex release manifest." >&2
  exit 1
fi

VERSION="$(printf '%s\n' "$PARSED" | sed -n '1p')"
PRIMARY_URL="$(printf '%s\n' "$PARSED" | sed -n '2p')"
FALLBACK_URL="$(printf '%s\n' "$PARSED" | sed -n '3p')"
EXPECTED_SHA="$(printf '%s\n' "$PARSED" | sed -n '4p')"

ARCHIVE="$TMP_DIR/codex.tar.gz"
echo "Downloading Codex v$VERSION ($PLATFORM_KEY) via Botvis R2 mirror..."
if ! curl -fsSL "$PRIMARY_URL" -o "$ARCHIVE"; then
  if [ -n "$FALLBACK_URL" ]; then
    echo "R2 mirror unavailable, falling back to GitHub Releases..." >&2
    curl -fsSL "$FALLBACK_URL" -o "$ARCHIVE"
  else
    exit 1
  fi
fi

if [ "$os_key" = "darwin" ]; then
  ACTUAL_SHA="$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)"
else
  ACTUAL_SHA="$(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
fi

if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "SHA-256 verification failed for Codex v$VERSION." >&2
  exit 1
fi

INSTALL_ROOT="\${XDG_DATA_HOME:-$HOME/.local/share}/codex/versions/$VERSION"
BIN_DIR="$HOME/.local/bin"
rm -rf "$INSTALL_ROOT"
mkdir -p "$INSTALL_ROOT" "$BIN_DIR"
tar -xzf "$ARCHIVE" -C "$INSTALL_ROOT"
chmod +x "$INSTALL_ROOT/bin/codex"
ln -sf "$INSTALL_ROOT/bin/codex" "$BIN_DIR/codex"

echo ""
echo "Codex CLI v$VERSION installed to $BIN_DIR/codex"
echo "If 'codex' is not on your PATH yet, add: export PATH=\\"$BIN_DIR:\\$PATH\\""
`;
}

export function buildCodexInstallPs1(cliBaseUrl) {
  const codexBase = `${cliBaseUrl}/codex`;
  return `Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = 'SilentlyContinue'

$MIRROR_BASE = if ($env:BOTVIS_CODEX_MIRROR_URL) { $env:BOTVIS_CODEX_MIRROR_URL.TrimEnd('/') } else { "${codexBase}" }
$platformKey = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "win32-arm64" } else { "win32-x64" }
$manifest = Invoke-RestMethod -Uri "$MIRROR_BASE/latest.json" -ErrorAction Stop
$target = $manifest.targets.$platformKey
if (-not $target) {
    Write-Error "Platform $platformKey not found in Codex manifest."
    exit 1
}

$version = $manifest.version
$tmpDir = Join-Path $env:TEMP ("codex-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$archive = Join-Path $tmpDir "codex.tar.gz"

try {
    Write-Output "Downloading Codex v$version ($platformKey) via Botvis R2 mirror..."
    try {
        Invoke-WebRequest -Uri $target.url -OutFile $archive -ErrorAction Stop
    } catch {
        if ($target.upstreamUrl) {
            Write-Warning "R2 mirror unavailable, falling back to GitHub Releases..."
            Invoke-WebRequest -Uri $target.upstreamUrl -OutFile $archive -ErrorAction Stop
        } else {
            throw
        }
    }

    $actual = (Get-FileHash -Path $archive -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $target.sha256.ToLower()) {
        Write-Error "SHA-256 verification failed for Codex v$version."
        exit 1
    }

    $installRoot = Join-Path "$env:USERPROFILE\\.local\\share\\codex\\versions" $version
    $binDir = "$env:USERPROFILE\\.local\\bin"
    if (Test-Path $installRoot) { Remove-Item -Recurse -Force $installRoot }
    New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null

    $tarExe = Join-Path ($env:SystemRoot ?? "C:\\Windows") "System32\\tar.exe"
    & $tarExe -xzf $archive -C $installRoot
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to extract Codex archive."
        exit 1
    }

    Copy-Item -Force (Join-Path $installRoot "bin\\*") $binDir
    Write-Output ""
    Write-Output "Codex CLI v$version installed to $binDir\\codex.exe"
} finally {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpDir
}
`;
}

async function syncCodex(r2, args, workDir) {
  console.log("\n=== Syncing Codex CLI ===");
  const npmLatest = await fetchJson("https://registry.npmjs.org/@openai/codex/latest");
  const latestVersion = String(npmLatest.version || "").trim();
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u.test(latestVersion)) {
    throw new Error(`Invalid Codex version from npm: ${latestVersion}`);
  }
  const versionsToSync = [...new Set([latestVersion, CODEX_PINNED_VERSION])];
  console.log(
    `Codex versions to ensure in R2: ${versionsToSync.join(", ")} (latest: ${latestVersion})`,
  );

  let latestTargets = null;

  for (const version of versionsToSync) {
    const upstreamReleaseBase = `https://github.com/openai/codex/releases/download/rust-v${version}`;
    const checksumsText = await fetchText(`${upstreamReleaseBase}/codex-package_SHA256SUMS`);
    const checksums = parseSha256Sums(checksumsText);
    const checksumKey = r2.objectKey(`codex/v${version}/codex-package_SHA256SUMS`);
    if (args.force || !r2.headObject(checksumKey)) {
      r2.uploadString(
        checksumsText,
        checksumKey,
        { cacheControl: IMMUTABLE_CACHE_CONTROL, contentType: "text/plain; charset=utf-8" },
        workDir,
      );
    }

    const targetsRecord = {};
    for (const { key: platformKey, target } of CODEX_TARGETS) {
      const fileName = `codex-package-${target}.tar.gz`;
      const expectedSha = checksums.get(fileName);
      if (!expectedSha) {
        throw new Error(`Missing SHA-256 entry for ${fileName} in Codex v${version}`);
      }
      const upstreamUrl = `${upstreamReleaseBase}/${fileName}`;
      const r2Key = r2.objectKey(`codex/v${version}/${fileName}`);
      const existing = args.force ? null : r2.headObject(r2Key);
      let archiveBytes = existing?.contentLength ?? null;

      if (existing && !args.dryRun) {
        console.log(`  [skip] ${r2Key} already in R2 (${archiveBytes ?? "?"} bytes)`);
      } else if (args.dryRun) {
        console.log(`  [dry-run] sync ${upstreamUrl} -> ${r2Key}`);
      } else {
        const tempFile = NodePath.join(workDir, fileName);
        console.log(`  [download] ${upstreamUrl}`);
        try {
          const { digest, bytes } = await downloadAndHash(upstreamUrl, tempFile, "sha256");
          if (digest !== expectedSha) {
            throw new Error(
              `SHA-256 mismatch for ${fileName}: expected ${expectedSha}, got ${digest}`,
            );
          }
          archiveBytes = bytes;
          console.log(`  [upload] ${r2Key} (${bytes} bytes, sha256 verified)`);
          r2.uploadFile(tempFile, r2Key, {
            cacheControl: IMMUTABLE_CACHE_CONTROL,
            contentType: "application/gzip",
          });
        } finally {
          NodeFS.rmSync(tempFile, { force: true });
        }
      }

      targetsRecord[platformKey] = {
        target,
        fileName,
        url: r2.publicUrl(r2Key),
        upstreamUrl,
        sha256: expectedSha,
        archiveBytes,
      };
    }

    if (version === latestVersion) {
      latestTargets = targetsRecord;
    }
  }

  const cliBaseUrl = `${args.publicBaseUrl}/${args.prefix}`;
  const latestManifest = {
    version: latestVersion,
    updatedAt: new Date().toISOString(),
    targets: latestTargets,
  };

  r2.uploadString(
    `${JSON.stringify(latestManifest, null, 2)}\n`,
    r2.objectKey("codex/latest.json"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    buildCodexInstallSh(cliBaseUrl),
    r2.objectKey("codex/install.sh"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/x-shellscript; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    buildCodexInstallPs1(cliBaseUrl),
    r2.objectKey("codex/install.ps1"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/plain; charset=utf-8" },
    workDir,
  );

  return { version: latestVersion, syncedVersions: versionsToSync };
}

async function syncOpenCode(r2, args, workDir) {
  console.log("\n=== Syncing OpenCode CLI ===");
  const release = await fetchJson(
    "https://api.github.com/repos/anomalyco/opencode/releases/latest",
  );
  const latestTag = String(release.tag_name || "").trim();
  const latestVersion = latestTag.replace(/^v/u, "");
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u.test(latestVersion)) {
    throw new Error(`Invalid OpenCode release tag from GitHub: ${latestTag}`);
  }

  const versionsToSync = [...new Set([latestVersion, OPENCODE_PINNED_VERSION])];
  console.log(
    `OpenCode versions to ensure in R2: ${versionsToSync.join(", ")} (latest: ${latestVersion})`,
  );

  const existingLatest = await fetchJsonOrNull(r2.publicUrl(r2.objectKey("opencode/latest.json")));
  let latestTargets = null;

  for (const version of versionsToSync) {
    const releaseMeta =
      version === latestVersion
        ? release
        : await fetchJson(
            `https://api.github.com/repos/anomalyco/opencode/releases/tags/v${version}`,
          );
    const assetsByName = new Map(
      (Array.isArray(releaseMeta.assets) ? releaseMeta.assets : []).map((asset) => [
        asset.name,
        asset,
      ]),
    );

    const targetsRecord = {};
    for (const { key: platformKey, fileName } of OPENCODE_TARGETS) {
      const ghAsset = assetsByName.get(fileName);
      if (!ghAsset) {
        throw new Error(`Missing GitHub release asset ${fileName} in OpenCode v${version}`);
      }
      const upstreamUrl =
        ghAsset.browser_download_url ||
        `https://github.com/anomalyco/opencode/releases/download/v${version}/${fileName}`;
      const expectedDigest =
        typeof ghAsset.digest === "string" && ghAsset.digest.startsWith("sha256:")
          ? ghAsset.digest.slice("sha256:".length).toLowerCase()
          : null;
      const expectedSize = typeof ghAsset.size === "number" ? ghAsset.size : null;

      const r2Key = r2.objectKey(`opencode/v${version}/${fileName}`);
      const existingObj = args.force ? null : r2.headObject(r2Key);
      const cachedTarget =
        existingLatest?.version === version ? existingLatest.targets?.[platformKey] : null;
      let sha256 = expectedDigest || cachedTarget?.sha256 || null;
      let archiveBytes =
        existingObj?.contentLength ?? expectedSize ?? cachedTarget?.archiveBytes ?? null;

      const canSkip =
        Boolean(existingObj) &&
        !args.dryRun &&
        Boolean(sha256) &&
        typeof archiveBytes === "number" &&
        archiveBytes > 0 &&
        (expectedSize === null || existingObj.contentLength === expectedSize);

      if (canSkip) {
        console.log(`  [skip] ${r2Key} already in R2 (${archiveBytes} bytes)`);
      } else if (args.dryRun) {
        console.log(`  [dry-run] sync ${upstreamUrl} -> ${r2Key}`);
        sha256 = sha256 ?? "0".repeat(64);
        archiveBytes = archiveBytes ?? 0;
      } else {
        const tempFile = NodePath.join(workDir, fileName);
        console.log(`  [download] ${upstreamUrl}`);
        try {
          const { digest, bytes } = await downloadAndHash(upstreamUrl, tempFile, "sha256");
          if (expectedDigest && digest !== expectedDigest) {
            throw new Error(
              `SHA-256 mismatch for ${fileName}: expected ${expectedDigest}, got ${digest}`,
            );
          }
          if (expectedSize !== null && bytes !== expectedSize) {
            throw new Error(
              `Size mismatch for ${fileName}: expected ${expectedSize}, got ${bytes}`,
            );
          }
          sha256 = digest;
          archiveBytes = bytes;
          console.log(`  [upload] ${r2Key} (${bytes} bytes, sha256 ${digest.slice(0, 12)}...)`);
          r2.uploadFile(tempFile, r2Key, {
            cacheControl: IMMUTABLE_CACHE_CONTROL,
            contentType: fileName.endsWith(".zip") ? "application/zip" : "application/gzip",
          });
        } finally {
          NodeFS.rmSync(tempFile, { force: true });
        }
      }

      targetsRecord[platformKey] = {
        fileName,
        url: r2.publicUrl(r2Key),
        upstreamUrl,
        sha256,
        archiveBytes,
      };
    }

    if (version === latestVersion) {
      latestTargets = targetsRecord;
    }
  }

  const latestManifest = {
    version: latestVersion,
    updatedAt: new Date().toISOString(),
    targets: latestTargets,
  };

  r2.uploadString(
    `${JSON.stringify(latestManifest, null, 2)}\n`,
    r2.objectKey("opencode/latest.json"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
    workDir,
  );

  return { version: latestVersion, syncedVersions: versionsToSync };
}

async function syncAntigravity(r2, args, workDir) {
  console.log("\n=== Syncing Antigravity CLI ===");
  const summaryTargets = {};
  let latestVersion = null;

  for (const { target, folder, fileName } of ANTIGRAVITY_TARGETS) {
    const manifestUrl = `${ANTIGRAVITY_MANIFEST_BASE}/${target}.json`;
    const manifest = await fetchJson(manifestUrl);
    const version = String(manifest.version || "").trim();
    const upstreamUrl = String(manifest.url || "").trim();
    const sha512 = String(manifest.sha512 || "")
      .trim()
      .toLowerCase();

    if (!/^\d+\.\d+\.\d+$/u.test(version)) {
      throw new Error(`Invalid Antigravity version for ${target}: ${version}`);
    }
    if (!/^[a-f0-9]{128}$/u.test(sha512)) {
      throw new Error(`Invalid Antigravity sha512 for ${target}`);
    }
    const expectedPrefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-`;
    if (
      !upstreamUrl.startsWith(expectedPrefix) ||
      !upstreamUrl.endsWith(`/${folder}/${fileName}`)
    ) {
      throw new Error(`Unexpected Antigravity upstream URL for ${target}: ${upstreamUrl}`);
    }

    latestVersion = latestVersion ?? version;
    const r2BinaryKey = r2.objectKey(`antigravity/v${version}/${folder}/${fileName}`);
    const existing = args.force ? null : r2.headObject(r2BinaryKey);

    if (existing && !args.dryRun) {
      console.log(`  [skip] ${r2BinaryKey} already in R2 (${existing.contentLength ?? "?"} bytes)`);
    } else if (args.dryRun) {
      console.log(`  [dry-run] sync ${upstreamUrl} -> ${r2BinaryKey}`);
    } else {
      const tempFile = NodePath.join(workDir, `${target}-${fileName}`);
      console.log(`  [download] ${upstreamUrl}`);
      try {
        const { digest, bytes } = await downloadAndHash(upstreamUrl, tempFile, "sha512");
        if (digest !== sha512) {
          throw new Error(
            `SHA-512 mismatch for Antigravity ${target}: expected ${sha512}, got ${digest}`,
          );
        }
        console.log(`  [upload] ${r2BinaryKey} (${bytes} bytes, sha512 verified)`);
        r2.uploadFile(tempFile, r2BinaryKey, {
          cacheControl: IMMUTABLE_CACHE_CONTROL,
          contentType: fileName.endsWith(".exe") ? "application/octet-stream" : "application/gzip",
        });
      } finally {
        NodeFS.rmSync(tempFile, { force: true });
      }
    }

    const mirroredManifest = {
      version,
      url: r2.publicUrl(r2BinaryKey),
      upstreamUrl,
      sha512,
    };
    const manifestKey = r2.objectKey(`antigravity/manifests/${target}.json`);
    r2.uploadString(
      `${JSON.stringify(mirroredManifest, null, 2)}\n`,
      manifestKey,
      { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
      workDir,
    );
    summaryTargets[target] = mirroredManifest;
  }

  r2.uploadString(
    `${JSON.stringify(
      {
        version: latestVersion,
        updatedAt: new Date().toISOString(),
        targets: summaryTargets,
      },
      null,
      2,
    )}\n`,
    r2.objectKey("antigravity/latest.json"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
    workDir,
  );

  return { version: latestVersion, targetCount: ANTIGRAVITY_TARGETS.length };
}

async function syncClaude(r2, args, workDir) {
  console.log("\n=== Syncing Claude Code CLI ===");
  const latestVersion = (await fetchText(`${CLAUDE_UPSTREAM_RELEASES_BASE}/latest`)).trim();
  const stableVersion = (await fetchText(`${CLAUDE_UPSTREAM_RELEASES_BASE}/stable`)).trim();

  if (!/^\d+\.\d+\.\d+$/u.test(latestVersion)) {
    throw new Error(`Invalid Claude Code latest version: ${latestVersion}`);
  }
  if (!/^\d+\.\d+\.\d+$/u.test(stableVersion)) {
    throw new Error(`Invalid Claude Code stable version: ${stableVersion}`);
  }

  const versionsToSync = [...new Set([latestVersion, stableVersion])];
  console.log(`Claude Code versions to sync: latest=${latestVersion}, stable=${stableVersion}`);

  let latestPlatforms = null;

  for (const version of versionsToSync) {
    const manifestUrl = `${CLAUDE_UPSTREAM_RELEASES_BASE}/${version}/manifest.json`;
    const manifestText = await fetchText(manifestUrl);
    const manifest = JSON.parse(manifestText);
    const platforms = manifest.platforms;
    if (!platforms || typeof platforms !== "object") {
      throw new Error(`Invalid Claude Code manifest for v${version}`);
    }

    const mirroredPlatforms = {};
    for (const [platformKey, entry] of Object.entries(platforms)) {
      const binaryName = String(entry.binary || "");
      const expectedChecksum = String(entry.checksum || "").toLowerCase();
      const expectedSize = Number(entry.size);
      if (
        !binaryName ||
        !/^[a-f0-9]{64}$/u.test(expectedChecksum) ||
        !Number.isFinite(expectedSize)
      ) {
        throw new Error(`Invalid Claude platform metadata for ${platformKey} in v${version}`);
      }

      const upstreamUrl = `${CLAUDE_UPSTREAM_RELEASES_BASE}/${version}/${platformKey}/${binaryName}`;
      const r2Key = r2.objectKey(
        `claude/claude-code-releases/${version}/${platformKey}/${binaryName}`,
      );
      const existing = args.force ? null : r2.headObject(r2Key);

      if (existing && existing.contentLength === expectedSize && !args.dryRun) {
        console.log(`  [skip] ${r2Key} already in R2 (${expectedSize} bytes)`);
      } else if (args.dryRun) {
        console.log(`  [dry-run] sync ${upstreamUrl} -> ${r2Key} (${expectedSize} bytes)`);
      } else {
        const tempFile = NodePath.join(workDir, `claude-${version}-${platformKey}-${binaryName}`);
        console.log(`  [download] ${upstreamUrl}`);
        try {
          const { digest, bytes } = await downloadAndHash(upstreamUrl, tempFile, "sha256");
          if (digest !== expectedChecksum || bytes !== expectedSize) {
            throw new Error(
              `Verification failed for Claude ${version}/${platformKey}: sha=${digest} (expected ${expectedChecksum}), bytes=${bytes} (expected ${expectedSize})`,
            );
          }
          console.log(`  [upload] ${r2Key} (${bytes} bytes, sha256 verified)`);
          r2.uploadFile(tempFile, r2Key, {
            cacheControl: IMMUTABLE_CACHE_CONTROL,
            contentType: "application/octet-stream",
          });
        } finally {
          NodeFS.rmSync(tempFile, { force: true });
        }
      }

      mirroredPlatforms[platformKey] = {
        binary: binaryName,
        url: r2.publicUrl(r2Key),
        upstreamUrl,
        checksum: expectedChecksum,
        size: expectedSize,
      };
    }

    const manifestKey = r2.objectKey(`claude/claude-code-releases/${version}/manifest.json`);
    if (args.force || !r2.headObject(manifestKey)) {
      r2.uploadString(
        manifestText,
        manifestKey,
        { cacheControl: IMMUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
        workDir,
      );
    }

    if (version === latestVersion) {
      latestPlatforms = mirroredPlatforms;
    }
  }

  const cliBaseUrl = `${args.publicBaseUrl}/${args.prefix}`;
  r2.uploadString(
    `${latestVersion}\n`,
    r2.objectKey("claude/claude-code-releases/latest"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/plain; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    `${stableVersion}\n`,
    r2.objectKey("claude/claude-code-releases/stable"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/plain; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    `${JSON.stringify(
      {
        version: latestVersion,
        stableVersion,
        updatedAt: new Date().toISOString(),
        platforms: latestPlatforms,
      },
      null,
      2,
    )}\n`,
    r2.objectKey("claude/latest.json"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    buildClaudeInstallSh(cliBaseUrl),
    r2.objectKey("claude/install.sh"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/x-shellscript; charset=utf-8" },
    workDir,
  );
  r2.uploadString(
    buildClaudeInstallPs1(cliBaseUrl),
    r2.objectKey("claude/install.ps1"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "text/plain; charset=utf-8" },
    workDir,
  );

  return { version: latestVersion, stableVersion };
}

function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  const buffer = NodeFS.readFileSync(filePath);
  hash.update(buffer);
  return {
    sha256: hash.digest("hex").toLowerCase(),
    bytes: buffer.byteLength,
  };
}

async function syncDeviceTools(r2, args, workDir) {
  console.log("\n=== Syncing Device Tools (expo-device-hub, agent-device) ===");
  const versions = JSON.parse(NodeFS.readFileSync(DEVICE_TOOL_VERSIONS_PATH, "utf8"));
  const syncedTools = {};

  for (const spec of DEVICE_TOOL_SPECS) {
    const version = versions[spec.name];
    if (typeof version !== "string" || version.trim().length === 0) {
      throw new Error(
        `Missing pinned version for ${spec.name} in ${DEVICE_TOOL_VERSIONS_PATH.pathname}`,
      );
    }
    const manifestKey = r2.objectKey(`device-tools/${spec.name}/v${version}/manifest.json`);
    const existingManifest = !args.force ? await fetchJsonOrNull(r2.publicUrl(manifestKey)) : null;
    const targetsManifest = {};
    let uploadedCount = 0;

    console.log(`  Tool: ${spec.name}@${version} (${spec.targets.length} target(s))`);

    if (args.dryRun) {
      const check = NodeChildProcess.spawnSync(
        "npm",
        ["view", `${spec.name}@${version}`, "version"],
        { encoding: "utf8", timeout: 30_000 },
      );
      if (check.status !== 0 || check.stdout.trim() !== version) {
        throw new Error(
          `Upstream npm check failed for ${spec.name}@${version}: ${check.stderr || check.stdout}`,
        );
      }
      for (const target of spec.targets) {
        const fileName = `${spec.name}-${version}-${target.key}.tar.gz`;
        const archiveKey = r2.objectKey(`device-tools/${spec.name}/v${version}/${fileName}`);
        console.log(`  [dry-run] pack & upload ${archiveKey}`);
        targetsManifest[target.key] = {
          target: target.key,
          fileName,
          url: r2.publicUrl(archiveKey),
          sha256: "0".repeat(64),
          archiveBytes: 0,
        };
      }
      r2.uploadString(
        `${JSON.stringify({ name: spec.name, version, updatedAt: new Date().toISOString(), targets: targetsManifest }, null, 2)}\n`,
        manifestKey,
        { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
        workDir,
      );
      syncedTools[spec.name] = { version, targets: Object.keys(targetsManifest) };
      continue;
    }

    for (const target of spec.targets) {
      const fileName = `${spec.name}-${version}-${target.key}.tar.gz`;
      const archiveKey = r2.objectKey(`device-tools/${spec.name}/v${version}/${fileName}`);
      const existingTarget =
        existingManifest?.version === version ? existingManifest.targets?.[target.key] : null;
      const head = !args.force ? r2.headObject(archiveKey) : null;

      if (
        !args.force &&
        head !== null &&
        existingTarget &&
        typeof existingTarget.sha256 === "string" &&
        typeof existingTarget.archiveBytes === "number"
      ) {
        console.log(`  [skip] ${archiveKey} already present in R2`);
        targetsManifest[target.key] = {
          target: target.key,
          fileName,
          url: r2.publicUrl(archiveKey),
          sha256: existingTarget.sha256,
          archiveBytes: existingTarget.archiveBytes,
        };
        continue;
      }

      const stageDir = NodeFS.mkdtempSync(
        NodePath.join(workDir, `device-${spec.name}-${target.key}-`),
      );
      const archivePath = NodePath.join(workDir, fileName);
      try {
        const npmArgs = ["install", "--prefix", stageDir, "--no-fund", "--no-audit", "--omit=dev"];
        if (target.os) npmArgs.push(`--os=${target.os}`);
        if (target.cpu) npmArgs.push(`--cpu=${target.cpu}`);
        if (target.libc) npmArgs.push(`--libc=${target.libc}`);
        npmArgs.push(`${spec.name}@${version}`);

        console.log(`  Installing ${spec.name}@${version} for ${target.key} ...`);
        const installResult = NodeChildProcess.spawnSync("npm", npmArgs, {
          encoding: "utf8",
          timeout: 10 * 60_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        if (installResult.status !== 0) {
          throw new Error(
            `npm install failed for ${spec.name}@${version} (${target.key}): ${(installResult.stderr || installResult.stdout || "").slice(-2000)}`,
          );
        }

        const entryPath = NodePath.join(stageDir, "node_modules", spec.name, ...spec.entry);
        if (!NodeFS.existsSync(entryPath)) {
          throw new Error(`Missing expected entry point ${entryPath} after npm install.`);
        }

        const tarResult = NodeChildProcess.spawnSync(
          "tar",
          ["-czf", archivePath, "-C", stageDir, "node_modules"],
          { encoding: "utf8", timeout: 5 * 60_000 },
        );
        if (tarResult.status !== 0) {
          throw new Error(
            `tar failed for ${spec.name}@${version} (${target.key}): ${tarResult.stderr || tarResult.stdout}`,
          );
        }

        const { sha256, bytes } = sha256File(archivePath);
        r2.uploadFile(archivePath, archiveKey, {
          cacheControl: IMMUTABLE_CACHE_CONTROL,
          contentType: "application/gzip",
        });
        uploadedCount += 1;

        targetsManifest[target.key] = {
          target: target.key,
          fileName,
          url: r2.publicUrl(archiveKey),
          sha256,
          archiveBytes: bytes,
        };
      } finally {
        NodeFS.rmSync(stageDir, { recursive: true, force: true });
        NodeFS.rmSync(archivePath, { force: true });
      }
    }

    r2.uploadString(
      `${JSON.stringify(
        {
          name: spec.name,
          version,
          updatedAt: new Date().toISOString(),
          targets: targetsManifest,
        },
        null,
        2,
      )}\n`,
      manifestKey,
      { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
      workDir,
    );

    syncedTools[spec.name] = {
      version,
      uploadedCount,
      targets: Object.keys(targetsManifest),
    };
  }

  r2.uploadString(
    `${JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        tools: syncedTools,
      },
      null,
      2,
    )}\n`,
    r2.objectKey("device-tools/latest.json"),
    { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
    workDir,
  );

  return syncedTools;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const r2 = createR2Client(args);
  const workDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-cli-r2-sync-"));

  console.log(
    `Botvis CLI -> R2 sync starting (bucket=${args.bucket}, public=${args.publicBaseUrl}/${args.prefix}, providers=${args.only.join(",")}, dryRun=${args.dryRun})`,
  );

  const summary = {
    updatedAt: new Date().toISOString(),
    baseUrl: `${args.publicBaseUrl}/${args.prefix}`,
    providers: {},
    errors: {},
  };

  const runners = {
    codex: syncCodex,
    opencode: syncOpenCode,
    antigravity: syncAntigravity,
    claude: syncClaude,
    "device-tools": syncDeviceTools,
  };

  try {
    for (const provider of args.only) {
      try {
        summary.providers[provider] = await runners[provider](r2, args, workDir);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[ERROR] Failed to sync ${provider}: ${message}`);
        summary.errors[provider] = message;
      }
    }

    if (Object.keys(summary.providers).length > 0) {
      r2.uploadString(
        `${JSON.stringify(summary, null, 2)}\n`,
        r2.objectKey("index.json"),
        { cacheControl: MUTABLE_CACHE_CONTROL, contentType: "application/json; charset=utf-8" },
        workDir,
      );
    }

    console.log("\n=== Sync Summary ===");
    console.log(JSON.stringify(summary, null, 2));

    if (Object.keys(summary.errors).length > 0) {
      process.exitCode = 1;
    }
  } finally {
    NodeFS.rmSync(workDir, { recursive: true, force: true });
  }
}

const isDirectRun =
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodePath.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exit(1);
  });
}
