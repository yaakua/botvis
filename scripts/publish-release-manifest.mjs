#!/usr/bin/env node

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const DEFAULT_API_URL = "https://api.botvis.dev";

const SKIP_BASENAMES = new Set(["SHA256SUMS.txt", ".DS_Store", "Thumbs.db"]);
const SKIP_EXTENSIONS = [".sha256", ".sig", ".asc", ".minisig"];

function printUsage() {
  console.log(`Usage: node scripts/publish-release-manifest.mjs [options]

Options:
  --version <ver>                Release version (required, e.g. 0.2.0 or 0.2.0-nightly.20261205)
  --channel latest|nightly       Release channel (default: latest)
  --release-url <url>            Public GitHub Release page URL
  --notes-file <path>            Path to Markdown release notes file
  --notes <text>                 Inline Markdown release notes
  --artifacts-dir <dir>          Directory containing built release archives (required)
  --base-download-url <url>      Base URL for artifact downloads (e.g. https://github.com/yaakua/botvis/releases/download/v0.2.0)
  --api-url <url>                Release API base URL (default: BOTVIS_RELEASE_API_URL or ${DEFAULT_API_URL})
  --token <tok>                  Bearer token (default: BOTVIS_RELEASE_API_TOKEN)
  --mandatory                    Mark release as mandatory
  --min-supported-version <ver>  Optional minimum supported version
  --dry-run                      Print computed payload JSON without posting
  -h, --help                     Show this help message
`);
}

function parseArgs(argv) {
  const args = {
    version: "",
    channel: "latest",
    releaseUrl: "",
    notesFile: "",
    notes: "",
    artifactsDir: "",
    baseDownloadUrl: "",
    apiUrl: (process.env.BOTVIS_RELEASE_API_URL || DEFAULT_API_URL).trim(),
    token: (process.env.BOTVIS_RELEASE_API_TOKEN || "").trim(),
    mandatory: false,
    minSupportedVersion: "",
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === "--version") {
      args.version = nextValue().trim();
    } else if (arg.startsWith("--version=")) {
      args.version = arg.slice("--version=".length).trim();
    } else if (arg === "--channel") {
      args.channel = nextValue().trim();
    } else if (arg.startsWith("--channel=")) {
      args.channel = arg.slice("--channel=".length).trim();
    } else if (arg === "--release-url") {
      args.releaseUrl = nextValue().trim();
    } else if (arg.startsWith("--release-url=")) {
      args.releaseUrl = arg.slice("--release-url=".length).trim();
    } else if (arg === "--notes-file") {
      args.notesFile = nextValue().trim();
    } else if (arg.startsWith("--notes-file=")) {
      args.notesFile = arg.slice("--notes-file=".length).trim();
    } else if (arg === "--notes") {
      args.notes = nextValue();
    } else if (arg.startsWith("--notes=")) {
      args.notes = arg.slice("--notes=".length);
    } else if (arg === "--artifacts-dir") {
      args.artifactsDir = nextValue().trim();
    } else if (arg.startsWith("--artifacts-dir=")) {
      args.artifactsDir = arg.slice("--artifacts-dir=".length).trim();
    } else if (arg === "--base-download-url") {
      args.baseDownloadUrl = nextValue().trim();
    } else if (arg.startsWith("--base-download-url=")) {
      args.baseDownloadUrl = arg.slice("--base-download-url=".length).trim();
    } else if (arg === "--api-url") {
      args.apiUrl = nextValue().trim();
    } else if (arg.startsWith("--api-url=")) {
      args.apiUrl = arg.slice("--api-url=".length).trim();
    } else if (arg === "--token") {
      args.token = nextValue().trim();
    } else if (arg.startsWith("--token=")) {
      args.token = arg.slice("--token=".length).trim();
    } else if (arg === "--mandatory") {
      args.mandatory = true;
    } else if (arg === "--min-supported-version") {
      args.minSupportedVersion = nextValue().trim();
    } else if (arg.startsWith("--min-supported-version=")) {
      args.minSupportedVersion = arg.slice("--min-supported-version=".length).trim();
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

function detectTargetKey(filename) {
  const lower = filename.toLowerCase();
  const patterns = [
    { key: "darwin-arm64", regex: /(?:^|[-_.])(darwin|macos|mac)[-_](arm64|aarch64)(?:[-_.]|$)/ },
    { key: "darwin-x64", regex: /(?:^|[-_.])(darwin|macos|mac)[-_](x64|amd64|x86_64)(?:[-_.]|$)/ },
    { key: "win32-x64", regex: /(?:^|[-_.])(win32|windows|win)[-_](x64|amd64|x86_64)(?:[-_.]|$)/ },
    { key: "win32-arm64", regex: /(?:^|[-_.])(win32|windows|win)[-_](arm64|aarch64)(?:[-_.]|$)/ },
    { key: "linux-x64", regex: /(?:^|[-_.])linux[-_](x64|amd64|x86_64)(?:[-_.]|$)/ },
    { key: "linux-arm64", regex: /(?:^|[-_.])linux[-_](arm64|aarch64)(?:[-_.]|$)/ },
  ];
  for (const entry of patterns) {
    if (entry.regex.test(lower)) {
      return entry.key;
    }
  }
  return null;
}

function detectFormat(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".tar.xz")) return "tar.xz";
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".dmg")) return "dmg";
  if (lower.endsWith(".exe")) return "exe";
  if (lower.endsWith(".msi")) return "msi";
  if (lower.endsWith(".appimage")) return "AppImage";
  if (lower.endsWith(".deb")) return "deb";
  if (lower.endsWith(".rpm")) return "rpm";
  const ext = NodePath.extname(filename).replace(/^\./, "");
  return ext || "binary";
}

function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  const data = NodeFS.readFileSync(filePath);
  hash.update(data);
  return hash.digest("hex");
}

function shouldSkipFile(name) {
  if (name.startsWith(".") || SKIP_BASENAMES.has(name)) {
    return true;
  }
  const lower = name.toLowerCase();
  return SKIP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function getFormatPriority(targetKey, format) {
  if (targetKey.startsWith("darwin-")) {
    if (format === "dmg") return 100;
    if (format === "zip") return 80;
    return 50;
  }
  if (targetKey.startsWith("win32-")) {
    if (format === "exe") return 100;
    if (format === "msi") return 90;
    if (format === "zip") return 80;
    return 50;
  }
  if (format === "AppImage") return 100;
  if (format === "tar.gz") return 80;
  return 50;
}

function collectArtifacts(artifactsDir, baseDownloadUrl) {
  if (!NodeFS.existsSync(artifactsDir)) {
    throw new Error(`Artifacts directory does not exist: ${artifactsDir}`);
  }
  const entries = NodeFS.readdirSync(artifactsDir, { withFileTypes: true });
  const normalizedBase = baseDownloadUrl.replace(/\/+$/, "");
  const artifacts = {};
  const priorities = new Map();

  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || shouldSkipFile(entry.name)) {
      continue;
    }
    const targetKey = detectTargetKey(entry.name);
    if (!targetKey) {
      continue;
    }
    const format = detectFormat(entry.name);
    const priority = getFormatPriority(targetKey, format);
    const prevPriority = priorities.get(targetKey) ?? -1;
    if (priority <= prevPriority) {
      continue;
    }
    const fullPath = NodePath.join(artifactsDir, entry.name);
    const stat = NodeFS.statSync(fullPath);
    priorities.set(targetKey, priority);
    artifacts[targetKey] = {
      url: `${normalizedBase}/${encodeURIComponent(entry.name)}`,
      sha256: sha256File(fullPath),
      size: stat.size,
      format,
      filename: entry.name,
    };
  }

  return artifacts;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const version = args.version.replace(/^v/i, "");
  if (!version) {
    throw new Error("--version is required.");
  }
  if (args.channel !== "latest" && args.channel !== "nightly") {
    throw new Error(`Invalid --channel "${args.channel}". Expected "latest" or "nightly".`);
  }
  if (!args.artifactsDir) {
    throw new Error("--artifacts-dir is required.");
  }
  if (!args.baseDownloadUrl) {
    throw new Error("--base-download-url is required.");
  }

  let releaseNotes = args.notes;
  if (args.notesFile) {
    releaseNotes = NodeFS.readFileSync(args.notesFile, "utf8");
  }

  const artifacts = collectArtifacts(args.artifactsDir, args.baseDownloadUrl);
  const artifactKeys = Object.keys(artifacts);
  if (artifactKeys.length === 0) {
    throw new Error(
      `No platform artifacts detected in ${args.artifactsDir} (expected filenames containing darwin-arm64, darwin-x64, win32-x64, linux-x64, or linux-arm64).`,
    );
  }

  const payload = {
    version,
    channel: args.channel,
    releaseNotes: releaseNotes.trim(),
    ...(args.releaseUrl ? { releaseUrl: args.releaseUrl } : {}),
    mandatory: args.mandatory,
    ...(args.minSupportedVersion ? { minSupportedVersion: args.minSupportedVersion } : {}),
    artifacts,
    published: true,
  };

  const apiBase = (args.apiUrl || DEFAULT_API_URL).replace(/\/+$/, "");
  const endpoint = `${apiBase}/api/v1/releases/publish`;

  if (args.dryRun) {
    console.log(`[dry-run] POST ${endpoint}`);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (!args.token) {
    throw new Error(
      "Missing release API token. Provide --token or set BOTVIS_RELEASE_API_TOKEN (or use --dry-run).",
    );
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.token}`,
    },
    body: JSON.stringify(payload),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(
      `Release publish failed (HTTP ${response.status} from ${endpoint}): ${responseText.slice(0, 500)}`,
    );
  }

  console.log(
    `Published Botvis ${version} (${args.channel}) with ${artifactKeys.length} artifact(s) [${artifactKeys.join(", ")}] to ${endpoint}.`,
  );
}

main().catch((err) => {
  console.error(`[publish-release-manifest] Error: ${err.message}`);
  process.exit(1);
});
