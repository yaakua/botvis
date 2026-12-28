#!/usr/bin/env node
// Classifies changes since the previous release tag as shell, ota, or none per platform.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const DESKTOP_SHELL_PATTERNS = [
  /^apps\/desktop-wails\//,
  // Desktop OTA ships apps/web/dist and apps/server/dist, while native binaries and
  // external Node runtime dependencies (node_modules) are bundled with the installer.
  /^scripts\/build-wails-desktop\.mjs$/,
  /^scripts\/lib\/cli-external-packages\.ts$/,
  /^apps\/server\/vite\.config\.ts$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^patches\//,
];

const DESKTOP_OTA_PATTERNS = [/^apps\/web\//, /^apps\/server\//, /^packages\//];

const MOBILE_SHELL_PATTERNS = [
  /^apps\/mobile\/modules\//,
  /^apps\/mobile\/plugins\//,
  /^apps\/mobile\/app\.config\.ts$/,
  /^apps\/mobile\/package\.json$/,
  /^apps\/mobile\/eas\.json$/,
  /^apps\/mobile\/fingerprint\.config\.js$/,
  /^apps\/mobile\/ios\//,
  /^apps\/mobile\/android\//,
];

const MOBILE_OTA_PATTERNS = [
  /^apps\/mobile\/scripts\/(?:build-relay-catalog|verified-relay-runtimes)\.mjs$/,
  /^apps\/mobile\/src\//,
  /^apps\/mobile\/assets\//,
  /^apps\/mobile\/global\.css$/,
  /^apps\/mobile\/generated-uniwind-/,
  /^packages\/client-runtime\/src\//,
  /^packages\/contracts\/src\//,
  /^packages\/shared\/src\//,
];

function matchesAny(file, patterns) {
  return patterns.some((re) => re.test(file));
}

export function classifyChangedFiles(files) {
  const desktopShellFiles = [];
  const desktopOtaFiles = [];
  const mobileShellFiles = [];
  const mobileOtaFiles = [];

  for (const rawFile of files) {
    const file = rawFile.trim().replace(/\\/g, "/");
    if (!file || /(?:_test\.go|\.(?:test|spec)\.[cm]?[jt]sx?)$/u.test(file)) continue;

    if (matchesAny(file, DESKTOP_SHELL_PATTERNS)) {
      desktopShellFiles.push(file);
    } else if (matchesAny(file, DESKTOP_OTA_PATTERNS)) {
      desktopOtaFiles.push(file);
    }

    if (matchesAny(file, MOBILE_SHELL_PATTERNS)) {
      mobileShellFiles.push(file);
    } else if (matchesAny(file, MOBILE_OTA_PATTERNS)) {
      mobileOtaFiles.push(file);
    }
  }

  const desktopMode =
    desktopShellFiles.length > 0 ? "shell" : desktopOtaFiles.length > 0 ? "ota" : "none";
  const mobileMode =
    mobileShellFiles.length > 0 ? "shell" : mobileOtaFiles.length > 0 ? "ota" : "none";

  return {
    desktopMode,
    mobileMode,
    reasons: {
      desktopShellFiles,
      desktopOtaFiles,
      mobileShellFiles,
      mobileOtaFiles,
    },
  };
}

function parseArgs(argv) {
  const opts = {
    base: "",
    head: "HEAD",
    mode: "auto",
    json: false,
    githubOutput: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base" && argv[i + 1]) opts.base = argv[++i];
    else if (arg === "--head" && argv[i + 1]) opts.head = argv[++i];
    else if (arg === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (arg === "--json") opts.json = true;
    else if (arg === "--github-output" && argv[i + 1]) opts.githubOutput = argv[++i];
  }
  return opts;
}

function resolvePreviousReleaseTag(headRef) {
  try {
    const tags = NodeChildProcess.execFileSync(
      "git",
      ["tag", "--sort=-creatordate", "--merged", headRef],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    )
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter((t) => /^v\d+\.\d+\.\d+/.test(t));

    // Skip a tag that points directly at HEAD itself.
    const headTags = new Set(
      NodeChildProcess.execFileSync("git", ["tag", "--points-at", headRef], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split(/\r?\n/)
        .map((t) => t.trim())
        .filter(Boolean),
    );
    return tags.find((t) => !headTags.has(t)) ?? "";
  } catch {
    return "";
  }
}

const releaseMetadata = new Set([
  "apps/server/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
]);

export function listChangedFiles(baseRef, headRef, cwd = process.cwd()) {
  const diff = ["diff", "--no-renames", baseRef, headRef];
  const output = NodeChildProcess.execFileSync("git", [...diff, "--name-only", "-z"], {
    cwd,
    encoding: "utf8",
  });
  return output.split("\0").filter((file) => {
    if (!file) return false;
    if (file !== "pnpm-lock.yaml" && !releaseMetadata.has(file)) return true;
    // Ignore only requested semver ranges with identical resolutions, or release-only version bumps.
    const pattern =
      file === "pnpm-lock.yaml"
        ? "^        specifier: [~^]?[0-9]+[.][0-9]+[.][0-9]+$"
        : '^  "version": "[0-9]+[.][0-9]+[.][0-9]+",$';
    return (
      NodeChildProcess.spawnSync("git", [...diff, "--quiet", "-I", pattern, "--", file], { cwd })
        .status !== 0
    );
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!["auto", "ota", "shell"].includes(opts.mode)) {
    throw new Error(`Invalid --mode "${opts.mode}". Expected auto, ota, or shell.`);
  }

  let baseRef = opts.base;
  let result;

  if (opts.mode === "ota") {
    result = {
      baseRef: baseRef || "(forced ota)",
      desktopMode: "ota",
      mobileMode: "ota",
      reasons: {
        desktopShellFiles: [],
        desktopOtaFiles: [],
        mobileShellFiles: [],
        mobileOtaFiles: [],
      },
    };
  } else if (opts.mode === "shell") {
    result = {
      baseRef: baseRef || "(forced shell)",
      desktopMode: "shell",
      mobileMode: "shell",
      reasons: {
        desktopShellFiles: [],
        desktopOtaFiles: [],
        mobileShellFiles: [],
        mobileOtaFiles: [],
      },
    };
  } else {
    if (!baseRef) {
      baseRef = resolvePreviousReleaseTag(opts.head);
    }
    if (!baseRef) {
      result = {
        baseRef: "(no previous release tag)",
        desktopMode: "shell",
        mobileMode: "shell",
        reasons: {
          desktopShellFiles: [],
          desktopOtaFiles: [],
          mobileShellFiles: [],
          mobileOtaFiles: [],
        },
      };
    } else {
      const files = listChangedFiles(baseRef, opts.head);
      result = {
        baseRef,
        ...classifyChangedFiles(files),
      };
    }
  }

  if (opts.githubOutput) {
    NodeFS.appendFileSync(
      opts.githubOutput,
      [
        `desktop_mode=${result.desktopMode}`,
        `mobile_mode=${result.mobileMode}`,
        `base_ref=${result.baseRef}`,
      ].join("\n") + "\n",
      "utf8",
    );
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Base ref:     ${result.baseRef}`);
    console.log(`Desktop mode: ${result.desktopMode}`);
    console.log(`Mobile mode:  ${result.mobileMode}`);
    if (result.reasons.desktopShellFiles.length > 0) {
      console.log(
        `  Desktop shell triggers (${result.reasons.desktopShellFiles.length}): ${result.reasons.desktopShellFiles.slice(0, 5).join(", ")}`,
      );
    } else if (result.reasons.desktopOtaFiles.length > 0) {
      console.log(
        `  Desktop OTA files (${result.reasons.desktopOtaFiles.length}): ${result.reasons.desktopOtaFiles.slice(0, 5).join(", ")}`,
      );
    }
    if (result.reasons.mobileShellFiles.length > 0) {
      console.log(
        `  Mobile shell triggers (${result.reasons.mobileShellFiles.length}): ${result.reasons.mobileShellFiles.slice(0, 5).join(", ")}`,
      );
    } else if (result.reasons.mobileOtaFiles.length > 0) {
      console.log(
        `  Mobile OTA files (${result.reasons.mobileOtaFiles.length}): ${result.reasons.mobileOtaFiles.slice(0, 5).join(", ")}`,
      );
    }
  }
}

const isEntrypoint =
  process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
