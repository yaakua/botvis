// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type {
  CandidateKind,
  DetectionEvidence,
  LogoCandidate,
  ProjectCandidate,
  ProjectInstance,
  ProjectKind,
  ProjectRootGroup,
  ScanCheckpoint,
} from "@botvis/contracts";
import type { ArtifactStore } from "./artifact-store.ts";
import { id, sha256Hex, stableId, stableProjectKey } from "./id.ts";

const fs = NodeFS.promises;
const { realpathSync } = NodeFS;
const { hostname } = NodeOS;
const { basename, extname, join, resolve, sep } = NodePath;
const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export function getDefaultHostId(): string {
  const configured = process.env.BOTVIS_HOST_ID?.trim();
  if (configured) return configured;
  const safeHost =
    hostname()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "local";
  return `local-${safeHost}`;
}

export const DEFAULT_EXCLUDED_DIRECTORIES = [
  ".git",
  "node_modules",
  "vendor",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".cache",
  "Pods",
  "target",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  "DerivedData",
  ".dart_tool",
  "coverage",
  ".gradle",
  "out",
  ".nuxt",
  ".svelte-kit",
  ".output",
  ".terraform",
  ".pnpm-store",
  ".yarn",
  "bower_components",
  ".ssh",
  ".gnupg",
  ".aws",
];

export const CONFIG_FILE_WHITELIST = new Set<string>([
  "package.json",
  "app.json",
  "expo.json",
  "pyproject.toml",
  "requirements.txt",
  "Pipfile",
  "Cargo.toml",
  "go.mod",
  "pubspec.yaml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "composer.json",
  "Gemfile",
  "mix.exs",
  "wails.json",
  "tauri.conf.json",
  "angular.json",
  "nest-cli.json",
  "wrangler.toml",
  "wrangler.json",
  "wrangler.jsonc",
  "deno.json",
  "deno.jsonc",
  "bunfig.toml",
  "capacitor.config.json",
  "capacitor.config.ts",
  "ionic.config.json",
  "project.config.json",
  "CMakeLists.txt",
  "tsconfig.json",
  "Info.plist",
  "README.md",
  "readme.md",
  "Readme.md",
  "Chart.yaml",
  "kustomization.yaml",
  "kustomization.yml",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "pnpm-workspace.yaml",
  "turbo.json",
  "nx.json",
  "lerna.json",
  "electron-builder.json",
  "electron-builder.yml",
  "electron-builder.yaml",
]);

const IMAGE_EXTENSIONS = new Set([".svg", ".png", ".ico", ".webp", ".jpg", ".jpeg", ".icns"]);
const LOGO_BASENAME_PATTERN = /^(logo|icon|favicon|app-?icon|apple-touch-icon)(\.[^.]+)?$/i;
const WEB_FAVICON_PATTERN = /^(favicon|apple-touch-icon(?:-precomposed)?)\.(svg|png|ico|webp)$/i;
const WEB_ASSET_ICON_PATTERN = /^(logo|icon|app-?icon)\.(svg|png|ico|webp|jpg|jpeg)$/i;
const PLAYSTORE_ICON_PATTERN = /^ic_launcher-playstore\.(png|webp)$/i;
const ANDROID_DENSITY_DIRS = [
  "mipmap-xxxhdpi",
  "mipmap-xxhdpi",
  "mipmap-xhdpi",
  "mipmap-hdpi",
  "mipmap-mdpi",
  "drawable-xxxhdpi",
  "drawable-xxhdpi",
  "drawable-xhdpi",
  "drawable",
] as const;

const MAX_METADATA_BYTES = 64 * 1024; // strict 64 KiB cap per config file

interface DirectoryMetadata {
  path: string;
  entries: { name: string; type: "file" | "directory" | "symlink" }[];
  files: Set<string>;
  directories: Set<string>;
}

export interface ScanOptions {
  maxDepth?: number | undefined;
  excludeDirectories?: string[] | undefined;
  signal?: AbortSignal | undefined;
  shouldPause?: (() => boolean) | undefined;
  checkpoint?: ScanCheckpoint | null | undefined;
  onCheckpoint?: ((checkpoint: ScanCheckpoint) => void | Promise<void>) | undefined;
  onProgress?:
    | ((progress: { path: string; processed: number; queued: number }) => void)
    | undefined;
  existingProjects?: ProjectInstance[] | undefined;
  artifactStore?: ArtifactStore | null | undefined;
  includeOrdinaryFolders?: boolean | undefined;
  maxMetadataBytes?: number | undefined;
}

export interface ScanResult {
  candidates: ProjectCandidate[];
  ordinaryFolders: ProjectCandidate[];
  missingProjectIds: string[];
  checkpoint: ScanCheckpoint;
  processedDirectories: number;
  aborted: boolean;
  paused: boolean;
  errors: { path: string; message: string }[];
}

function normalizePath(path: string): string {
  return resolve(path);
}

function pathInside(root: string, target: string): boolean {
  const normalizedRoot = resolve(root);
  const normalizedTarget = resolve(target);
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

function shouldExclude(name: string, excluded: Set<string>): boolean {
  return excluded.has(name) || (name.startsWith(".") && excluded.has(name.slice(1)));
}

function isWhitelistedConfig(fileName: string): boolean {
  return CONFIG_FILE_WHITELIST.has(fileName);
}

async function boundedReadConfig(
  dirPath: string,
  fileName: string,
  maxBytes = MAX_METADATA_BYTES,
): Promise<string | null> {
  if (!isWhitelistedConfig(fileName)) return null;
  const fullPath = resolve(dirPath, fileName);
  if (!pathInside(dirPath, fullPath)) return null;
  try {
    const handle = await fs.open(fullPath, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function safeStat(
  path: string,
): Promise<{ mtimeMs: number; size: number; isDirectory: boolean; isFile: boolean } | null> {
  try {
    const st = await fs.stat(path);
    return {
      mtimeMs: Math.floor(st.mtimeMs),
      size: st.size,
      isDirectory: st.isDirectory(),
      isFile: st.isFile(),
    };
  } catch {
    return null;
  }
}

async function readDirectory(path: string): Promise<DirectoryMetadata> {
  const dirents = await fs.readdir(path, { withFileTypes: true });
  const entries: DirectoryMetadata["entries"] = [];
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const entry of dirents) {
    const type = entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file";
    entries.push({ name: entry.name, type });
    if (type === "file") files.add(entry.name);
    if (type === "directory") directories.add(entry.name);
  }
  return { path, entries, files, directories };
}

function addEvidence(
  evidence: DetectionEvidence[],
  signal: string,
  sourcePath: string,
  weight: number,
  detail: string,
): void {
  evidence.push({ signal, sourcePath, weight, detail });
}

function tagsAndKind(evidence: DetectionEvidence[]): {
  kind: ProjectKind;
  tags: string[];
  isMonorepo: boolean;
} {
  const signals = new Set(evidence.map((item) => item.signal));
  const tags = new Set<string>();

  if (
    [
      "package.json",
      "next.config",
      "vite.config",
      "astro.config",
      "nuxt.config",
      "svelte.config",
      "vue.config",
      "angular.json",
      "remix.config",
      "gatsby.config",
      "docusaurus.config",
      "web-framework",
      "next",
      "astro",
      "nuxt",
      "svelte",
      "vue",
      "angular",
      "remix",
      "gatsby",
      "solid",
      "qwik",
      "docusaurus",
      "vitepress",
    ].some((signal) => signals.has(signal))
  ) {
    tags.add("web");
  }
  if (signals.has("next.config") || signals.has("next")) tags.add("nextjs");
  if (signals.has("astro.config") || signals.has("astro")) tags.add("astro");
  if (signals.has("vite.config") || signals.has("vite")) tags.add("vite");
  if (signals.has("nuxt.config") || signals.has("nuxt")) tags.add("nuxt");
  if (signals.has("svelte.config") || signals.has("svelte")) tags.add("svelte");
  if (signals.has("vue.config") || signals.has("vue")) tags.add("vue");
  if (signals.has("angular.json") || signals.has("angular")) tags.add("angular");
  if (signals.has("remix.config") || signals.has("remix")) tags.add("remix");
  if (signals.has("gatsby.config") || signals.has("gatsby")) tags.add("gatsby");
  if (signals.has("solid")) tags.add("solid");
  if (signals.has("qwik")) tags.add("qwik");
  if (signals.has("docusaurus.config") || signals.has("docusaurus")) tags.add("docusaurus");
  if (signals.has("vitepress")) tags.add("vitepress");
  if (signals.has("react")) tags.add("react");
  if (signals.has("tsconfig") || signals.has("typescript")) tags.add("typescript");
  if (signals.has("deno")) tags.add("deno");
  if (signals.has("bun")) tags.add("bun");
  if (signals.has("wrangler")) tags.add("cloudflare-workers");
  if (signals.has("nest-cli.json") || signals.has("nestjs")) tags.add("nestjs");
  if (signals.has("hono")) tags.add("hono");
  if (signals.has("fastify")) tags.add("fastify");
  if (signals.has("express")) tags.add("express");
  if (signals.has("koa")) tags.add("koa");
  if (signals.has("trpc")) tags.add("trpc");

  if (signals.has("electron") || signals.has("electron-builder")) {
    tags.add("electron");
    tags.add("desktop");
  }
  if (signals.has("tauri")) {
    tags.add("tauri");
    tags.add("desktop");
    tags.add("rust");
  }
  if (signals.has("wails")) {
    tags.add("wails");
    tags.add("desktop");
    tags.add("go");
  }
  if (signals.has("unity")) {
    tags.add("unity");
    tags.add("csharp");
  }

  if (
    [
      "expo",
      "react-native",
      "mobile-js",
      "capacitor",
      "ionic",
      "uniapp",
      "taro",
      "miniprogram",
    ].some((signal) => signals.has(signal))
  ) {
    tags.add("mobile");
    if (signals.has("expo")) tags.add("expo");
    if (signals.has("react-native")) tags.add("react-native");
    if (signals.has("capacitor")) tags.add("capacitor");
    if (signals.has("ionic")) tags.add("ionic");
    if (signals.has("uniapp")) tags.add("uniapp");
    if (signals.has("taro")) tags.add("taro");
    if (signals.has("miniprogram")) tags.add("miniprogram");
  }

  if (
    ["xcodeproj", "xcworkspace", "Package.swift", "Podfile", "Info.plist", "ios-dir"].some(
      (signal) => signals.has(signal),
    )
  ) {
    tags.add("apple");
    if (signals.has("Package.swift")) tags.add("swift");
    if (signals.has("Podfile") || signals.has("Info.plist") || signals.has("ios-dir")) {
      tags.add("ios");
    }
  }

  if (
    [
      "settings.gradle",
      "build.gradle",
      "AndroidManifest.xml",
      "gradlew",
      "pom.xml",
      "java-src",
      "kotlin-src",
      "kotlin",
      "android",
      "spring-boot",
      "quarkus",
      "micronaut",
    ].some((signal) => signals.has(signal))
  ) {
    if (
      signals.has("AndroidManifest.xml") ||
      signals.has("settings.gradle") ||
      signals.has("gradlew") ||
      signals.has("android")
    ) {
      tags.add("android");
    }
    if (signals.has("pom.xml") || signals.has("java-src") || signals.has("build.gradle")) {
      tags.add("java");
    }
    if (signals.has("kotlin-src") || signals.has("kotlin")) {
      tags.add("kotlin");
    }
    if (signals.has("spring-boot")) tags.add("spring-boot");
    if (signals.has("quarkus")) tags.add("quarkus");
    if (signals.has("micronaut")) tags.add("micronaut");
  }

  if (
    ["pyproject.toml", "requirements.txt", "Pipfile", "manage.py", "fastapi", "flask"].some(
      (signal) => signals.has(signal),
    )
  ) {
    tags.add("python");
    if (signals.has("manage.py") || signals.has("django")) tags.add("django");
    if (signals.has("fastapi")) tags.add("fastapi");
    if (signals.has("flask")) tags.add("flask");
    if (signals.has("streamlit")) tags.add("streamlit");
    if (signals.has("gradio")) tags.add("gradio");
    if (signals.has("pytorch")) tags.add("pytorch");
  }

  if (signals.has("go.mod") || signals.has("gin") || signals.has("fiber") || signals.has("echo")) {
    tags.add("go");
    if (signals.has("gin")) tags.add("gin");
    if (signals.has("fiber")) tags.add("fiber");
    if (signals.has("echo")) tags.add("echo");
  }
  if (signals.has("grpc")) tags.add("grpc");

  if (
    signals.has("Cargo.toml") ||
    signals.has("axum") ||
    signals.has("actix") ||
    signals.has("rocket")
  ) {
    tags.add("rust");
    if (signals.has("axum")) tags.add("axum");
    if (signals.has("actix")) tags.add("actix");
    if (signals.has("rocket")) tags.add("rocket");
  }

  if (signals.has("pubspec.yaml")) {
    tags.add("flutter");
    tags.add("dart");
  }

  if (
    ["composer.json", "artisan", "wordpress", "laravel", "symfony"].some((signal) =>
      signals.has(signal),
    )
  ) {
    tags.add("php");
    if (signals.has("artisan") || signals.has("laravel")) tags.add("laravel");
    if (signals.has("symfony")) tags.add("symfony");
    if (signals.has("wordpress")) tags.add("wordpress");
  }

  if (signals.has("Gemfile") || signals.has("rails")) {
    tags.add("ruby");
    if (signals.has("rails")) tags.add("rails");
  }

  if (signals.has("dotnet")) {
    tags.add("dotnet");
    tags.add("csharp");
  }

  if (signals.has("mix.exs") || signals.has("phoenix")) {
    tags.add("elixir");
    if (signals.has("phoenix")) tags.add("phoenix");
  }

  if (signals.has("CMakeLists.txt")) {
    tags.add("cpp");
    tags.add("cmake");
  }

  if (["Dockerfile", "docker-compose.yml"].some((signal) => signals.has(signal))) {
    tags.add("docker");
    tags.add("container");
    tags.add("deployable");
  }
  if (["*.tf", "Chart.yaml", "kustomization.yaml"].some((signal) => signals.has(signal))) {
    tags.add("infra");
    tags.add("deployable");
    if (signals.has("*.tf")) tags.add("terraform");
    if (signals.has("Chart.yaml") || signals.has("kustomization.yaml")) tags.add("kubernetes");
  }
  if (signals.has("git") || signals.has("git-worktree")) tags.add("git");
  if (signals.has("git-worktree")) tags.add("worktree");
  if (signals.has("monorepo")) tags.add("monorepo");

  const isMonorepo = signals.has("monorepo");

  let kind: ProjectKind = "unknown";
  if (isMonorepo) kind = "container";
  else if (
    tags.has("infra") ||
    (tags.has("container") &&
      !tags.has("web") &&
      !tags.has("backend") &&
      !tags.has("go") &&
      !tags.has("python") &&
      !tags.has("rust") &&
      !tags.has("java") &&
      !tags.has("php") &&
      !tags.has("ruby") &&
      !tags.has("dotnet") &&
      !tags.has("elixir"))
  ) {
    kind = "infra";
  } else if (tags.has("desktop") || (tags.has("apple") && signals.has("xcodeproj"))) {
    kind = "desktop";
  } else if (
    tags.has("mobile") ||
    tags.has("flutter") ||
    tags.has("android") ||
    tags.has("apple") ||
    tags.has("unity")
  ) {
    kind = "app";
  } else if (
    tags.has("nestjs") ||
    tags.has("spring-boot") ||
    tags.has("quarkus") ||
    tags.has("micronaut") ||
    tags.has("fastapi") ||
    tags.has("flask") ||
    tags.has("django") ||
    tags.has("laravel") ||
    tags.has("symfony") ||
    tags.has("rails") ||
    tags.has("phoenix") ||
    tags.has("gin") ||
    tags.has("fiber") ||
    tags.has("echo") ||
    tags.has("axum") ||
    tags.has("actix") ||
    tags.has("rocket") ||
    tags.has("hono") ||
    tags.has("fastify") ||
    tags.has("express") ||
    tags.has("koa")
  ) {
    kind =
      tags.has("web") &&
      !tags.has("python") &&
      !tags.has("go") &&
      !tags.has("rust") &&
      !tags.has("java") &&
      !tags.has("php") &&
      !tags.has("ruby") &&
      !tags.has("elixir")
        ? tags.has("nestjs") ||
          tags.has("fastify") ||
          tags.has("express") ||
          tags.has("koa") ||
          tags.has("hono")
          ? "backend"
          : "web"
        : "backend";
  } else if (tags.has("web")) {
    kind = "web";
  } else if (
    tags.has("python") ||
    tags.has("go") ||
    tags.has("rust") ||
    tags.has("java") ||
    tags.has("kotlin") ||
    tags.has("php") ||
    tags.has("ruby") ||
    tags.has("dotnet") ||
    tags.has("elixir") ||
    tags.has("cpp")
  ) {
    kind = "backend";
  } else if (signals.has("git") || signals.has("git-worktree") || tags.size > 0) {
    kind = "library";
  }

  return { kind, tags: [...tags], isMonorepo };
}

async function gitInfo(path: string): Promise<{
  topLevel: string | null;
  commonDir: string | null;
  remoteUrl: string | null;
  defaultBranch: string | null;
  headRef: string | null;
}> {
  const run = async (...args: string[]) => {
    try {
      const result = await execFileAsync("git", ["-C", path, ...args], {
        timeout: 1500,
        maxBuffer: 32 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      });
      return result.stdout.trim() || null;
    } catch {
      return null;
    }
  };
  const [topLevel, commonDir, remoteUrl, defaultBranch, headRef] = await Promise.all([
    run("rev-parse", "--show-toplevel"),
    run("rev-parse", "--path-format=absolute", "--git-common-dir"),
    run("config", "--get", "remote.origin.url"),
    run("symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
    run("rev-parse", "--short", "HEAD"),
  ]);
  return {
    topLevel: topLevel ? normalizePath(topLevel) : null,
    commonDir: commonDir ? normalizePath(commonDir) : null,
    remoteUrl,
    defaultBranch: defaultBranch?.replace(/^origin\//, "") ?? null,
    headRef,
  };
}

async function discoverLogos(
  projectDir: string,
  metadata: DirectoryMetadata,
  options: {
    userLogoRef?: string | null | undefined;
    configIconCandidates?: string[] | undefined;
    maxMetadataBytes?: number | undefined;
  },
): Promise<LogoCandidate[]> {
  const candidates: LogoCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (
    priority: LogoCandidate["priority"],
    source: LogoCandidate["source"],
    candidatePath: string,
  ) => {
    const isRemote = candidatePath.startsWith("http://") || candidatePath.startsWith("https://");
    const resolved =
      isRemote || source === "user" ? candidatePath : resolve(projectDir, candidatePath);
    if (!isRemote && source !== "user" && !pathInside(projectDir, resolved)) {
      return;
    }
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidates.push({ priority, source, path: resolved });
  };

  // Priority 1: User-selected logo (never overwritten)
  if (options.userLogoRef) {
    pushCandidate(1, "user", options.userLogoRef);
  }

  // Priority 2: Config file icon / logo
  for (const configIcon of options.configIconCandidates ?? []) {
    if (!configIcon) continue;
    const candidateFull = resolve(projectDir, configIcon);
    if (pathInside(projectDir, candidateFull)) {
      const st = await safeStat(candidateFull);
      if (st?.isFile) pushCandidate(2, "config", candidateFull);
    }
  }

  // Priority 3: Root directory logo.*, icon.*, favicon.*
  for (const file of [...metadata.files].sort()) {
    const ext = extname(file).toLowerCase();
    if (IMAGE_EXTENSIONS.has(ext) && LOGO_BASENAME_PATTERN.test(file)) {
      pushCandidate(3, "root", join(projectDir, file));
    }
  }

  // Priority 4 & 5: Unified bounded BFS across web favicons, multi-module assets, and iOS/Android app icons
  const rankWebAssetFile = (name: string): number => {
    const lower = name.toLowerCase();
    if (lower.startsWith("favicon.")) {
      if (lower.endsWith(".svg")) return 0;
      if (lower.endsWith(".png")) return 1;
      if (lower.endsWith(".ico")) return 2;
      if (lower.endsWith(".webp")) return 3;
      return 4;
    }
    if (lower.startsWith("apple-touch-icon")) return 5;
    if (
      lower.startsWith("icon.") ||
      lower.startsWith("app-icon.") ||
      lower.startsWith("appicon.")
    ) {
      return 6;
    }
    return 7;
  };

  const scoreAppleIconFile = async (dir: string, name: string): Promise<number> => {
    const lower = name.toLowerCase();
    const ext = extname(lower);
    let score = ext === ".icns" ? -500 : 100;
    if (lower.includes("1024")) score += 1000;
    if (lower.includes("@3x")) score += 500;
    else if (lower.includes("@2x")) score += 300;
    const dimMatch = lower.match(/(?:^|[^0-9])(\d{2,4})x\1(?:[^0-9]|$)/);
    const singleDimMatch = lower.match(/[-_](\d{2,4})(?:@|\.)/);
    const dim = Number(dimMatch?.[1] ?? singleDimMatch?.[1] ?? 0);
    if (Number.isFinite(dim) && dim > 0) score += dim;
    const st = await safeStat(join(dir, name));
    if (st) score += Math.min(200, Math.floor(st.size / 1024));
    return score;
  };

  const rankAndroidIconFile = (name: string): number => {
    const lower = name.toLowerCase();
    if (lower.includes("_background.")) return 999;
    if (/^ic_launcher\.(png|webp|svg)$/.test(lower)) return 0;
    if (/^ic_launcher_round\.(png|webp|svg)$/.test(lower)) return 1;
    if (/^(app_icon|icon|logo)\.(png|webp|svg)$/.test(lower)) return 2;
    if (/^ic_launcher_foreground\.(png|webp|svg)$/.test(lower)) return 3;
    return 10;
  };

  const webAssetDirNames = new Set(["public", "static", "assets", "resources", "icons"]);
  const excludedSet = new Set(DEFAULT_EXCLUDED_DIRECTORIES);
  const visitedDirs = new Set<string>();
  const playstoreIcons: string[] = [];
  const mobileIconResults: string[] = [];
  let visitedCount = 0;
  const MAX_LOGO_SCAN_DIRS = 400;
  const MAX_LOGO_SCAN_DEPTH = 7;

  const queue: Array<{
    dir: string;
    name: string;
    relPath: string;
    depth: number;
    inWebAssetDir: boolean;
    inXcassets: boolean;
  }> = [];

  for (const dirName of [...metadata.directories].sort()) {
    if (dirName.startsWith(".") || excludedSet.has(dirName)) continue;
    queue.push({
      dir: join(projectDir, dirName),
      name: dirName,
      relPath: dirName,
      depth: 1,
      inWebAssetDir: webAssetDirNames.has(dirName),
      inXcassets: dirName.toLowerCase().endsWith(".xcassets"),
    });
  }

  while (queue.length > 0 && visitedCount < MAX_LOGO_SCAN_DIRS) {
    const current = queue.shift()!;
    if (visitedDirs.has(current.dir)) continue;
    visitedDirs.add(current.dir);
    visitedCount += 1;

    // 1. iOS / Apple *.appiconset
    if (current.name.toLowerCase().endsWith(".appiconset")) {
      try {
        const entries = await fs.readdir(current.dir, { withFileTypes: true });
        const imgFiles = entries
          .filter(
            (e) =>
              e.isFile() &&
              !e.isSymbolicLink() &&
              IMAGE_EXTENSIONS.has(extname(e.name).toLowerCase()),
          )
          .map((e) => e.name)
          .sort();
        if (imgFiles.length > 0) {
          let bestName = imgFiles[0]!;
          let bestScore = await scoreAppleIconFile(current.dir, bestName);
          for (let i = 1; i < imgFiles.length; i += 1) {
            const candidateName = imgFiles[i]!;
            const s = await scoreAppleIconFile(current.dir, candidateName);
            if (s > bestScore) {
              bestScore = s;
              bestName = candidateName;
            }
          }
          mobileIconResults.push(join(current.dir, bestName));
        }
      } catch {
        // ignore unreadable appiconset
      }
      continue;
    }

    // 2. Android res directory
    if (current.name === "res") {
      let foundInRes = false;
      for (const densityDir of ANDROID_DENSITY_DIRS) {
        const targetDir = join(current.dir, densityDir);
        try {
          const entries = await fs.readdir(targetDir, { withFileTypes: true });
          const imgs = entries
            .filter((e) => {
              if (!e.isFile() || e.isSymbolicLink()) return false;
              const ext = extname(e.name).toLowerCase();
              return (
                (ext === ".png" ||
                  ext === ".webp" ||
                  ext === ".svg" ||
                  ext === ".jpg" ||
                  ext === ".jpeg") &&
                !/_background\./i.test(e.name)
              );
            })
            .map((e) => e.name)
            .sort((a, b) => rankAndroidIconFile(a) - rankAndroidIconFile(b) || a.localeCompare(b));
          if (imgs.length > 0) {
            mobileIconResults.push(join(targetDir, imgs[0]!));
            foundInRes = true;
            break;
          }
        } catch {
          // density dir missing
        }
      }
      if (foundInRes) continue;
    }

    try {
      const entries = await fs.readdir(current.dir, { withFileTypes: true });
      const matchedWebFiles: string[] = [];
      const subDirs: string[] = [];
      const isNextAppDir =
        (current.name === "app" ||
          current.relPath === "src/app" ||
          current.relPath.endsWith("/src/app") ||
          current.relPath.endsWith("/app")) &&
        !current.relPath.toLowerCase().includes("android");

      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isFile()) {
          if (current.inXcassets) continue;
          if (PLAYSTORE_ICON_PATTERN.test(entry.name)) {
            playstoreIcons.push(join(current.dir, entry.name));
            continue;
          }
          const isTargetFavicon = WEB_FAVICON_PATTERN.test(entry.name);
          const isWebAsset =
            (current.inWebAssetDir || isNextAppDir) && WEB_ASSET_ICON_PATTERN.test(entry.name);
          if (isTargetFavicon || isWebAsset) {
            matchedWebFiles.push(entry.name);
          }
        } else if (entry.isDirectory() && current.depth < MAX_LOGO_SCAN_DEPTH) {
          if (entry.name.startsWith(".") || excludedSet.has(entry.name)) {
            continue;
          }
          subDirs.push(entry.name);
        }
      }

      matchedWebFiles.sort(
        (a, b) => rankWebAssetFile(a) - rankWebAssetFile(b) || a.localeCompare(b),
      );
      for (const fileName of matchedWebFiles) {
        pushCandidate(4, "public_assets", join(current.dir, fileName));
      }

      for (const subName of subDirs.sort()) {
        queue.push({
          dir: join(current.dir, subName),
          name: subName,
          relPath: `${current.relPath}/${subName}`,
          depth: current.depth + 1,
          inWebAssetDir: current.inWebAssetDir || webAssetDirNames.has(subName),
          inXcassets: current.inXcassets || subName.toLowerCase().endsWith(".xcassets"),
        });
      }
    } catch {
      // ignore unreadable subdirectory
    }
  }

  for (const p of [...playstoreIcons, ...mobileIconResults]) {
    pushCandidate(5, "mobile_icon", p);
  }

  // Priority 6: README image references
  const readmeName = ["README.md", "readme.md", "Readme.md"].find((name) =>
    metadata.files.has(name),
  );
  if (readmeName) {
    const readme = await boundedReadConfig(
      projectDir,
      readmeName,
      options.maxMetadataBytes ?? MAX_METADATA_BYTES,
    );
    if (readme) {
      const mdImageMatch = readme.match(/!\[[^\]]*\]\(([^)\s]+)\)/);
      const htmlImageMatch = readme.match(/<img[^>]+src=["']([^"']+)["']/i);
      const rawRef = mdImageMatch?.[1] ?? htmlImageMatch?.[1] ?? null;
      if (rawRef && !rawRef.startsWith("data:")) {
        if (rawRef.startsWith("http://") || rawRef.startsWith("https://")) {
          pushCandidate(6, "readme", rawRef);
        } else {
          const cleanRef = rawRef.split(/[?#]/)[0] ?? rawRef;
          const resolved = resolve(projectDir, cleanRef);
          if (pathInside(projectDir, resolved)) {
            const st = await safeStat(resolved);
            if (st?.isFile) pushCandidate(6, "readme", resolved);
          }
        }
      }
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates;
}

async function detect(
  path: string,
  metadata: DirectoryMetadata,
  options: {
    userLogoRef?: string | null | undefined;
    maxMetadataBytes?: number | undefined;
    forceLogoDiscovery?: boolean | undefined;
  } = {},
): Promise<{
  evidence: DetectionEvidence[];
  kind: ProjectKind;
  tags: string[];
  isMonorepo: boolean;
  fingerprint: string;
  git: Awaited<ReturnType<typeof gitInfo>>;
  logos: LogoCandidate[];
  packageName: string | null;
}> {
  const evidence: DetectionEvidence[] = [];
  const names = metadata.files;
  const dirs = metadata.directories;
  const pathFor = (name: string) => join(path, name);
  const configIconCandidates: string[] = [];
  let packageName: string | null = null;
  const maxBytes = options.maxMetadataBytes ?? MAX_METADATA_BYTES;

  // Git dir or .git worktree pointer file
  if (dirs.has(".git")) {
    addEvidence(evidence, "git", pathFor(".git"), 0.75, "Git repository directory found");
  } else if (names.has(".git")) {
    addEvidence(evidence, "git-worktree", pathFor(".git"), 0.75, "Git worktree marker file found");
  }

  const signals: [string, string, number, string][] = [
    ["package.json", "package.json", 0.8, "Node package manifest"],
    ["next.config", "next.config.*", 0.9, "Next.js configuration"],
    ["astro.config", "astro.config.*", 0.9, "Astro configuration"],
    ["vite.config", "vite.config.*", 0.75, "Vite configuration"],
    ["nuxt.config", "nuxt.config.*", 0.85, "Nuxt configuration"],
    ["svelte.config", "svelte.config.*", 0.8, "Svelte configuration"],
    ["vue.config", "vue.config.*", 0.8, "Vue CLI configuration"],
    ["angular.json", "angular.json", 0.85, "Angular workspace configuration"],
    ["remix.config", "remix.config.*", 0.85, "Remix configuration"],
    ["remix.config", "react-router.config.*", 0.85, "React Router framework configuration"],
    ["gatsby.config", "gatsby-config.*", 0.85, "Gatsby configuration"],
    ["docusaurus.config", "docusaurus.config.*", 0.85, "Docusaurus configuration"],
    ["nest-cli.json", "nest-cli.json", 0.85, "NestJS CLI configuration"],
    ["wrangler", "wrangler.toml", 0.8, "Cloudflare Wrangler configuration"],
    ["wrangler", "wrangler.json", 0.8, "Cloudflare Wrangler configuration"],
    ["wrangler", "wrangler.jsonc", 0.8, "Cloudflare Wrangler configuration"],
    ["deno", "deno.json", 0.85, "Deno configuration"],
    ["deno", "deno.jsonc", 0.85, "Deno configuration"],
    ["bun", "bunfig.toml", 0.45, "Bun configuration"],
    ["bun", "bun.lock", 0.3, "Bun lockfile"],
    ["bun", "bun.lockb", 0.3, "Bun binary lockfile"],
    ["tsconfig", "tsconfig.json", 0.25, "TypeScript configuration"],
    ["wails", "wails.json", 0.9, "Wails desktop configuration"],
    ["tauri", "tauri.conf.json", 0.9, "Tauri desktop configuration"],
    ["tauri", "src-tauri", 0.9, "Tauri Rust source directory"],
    ["capacitor", "capacitor.config.*", 0.85, "Capacitor mobile configuration"],
    ["ionic", "ionic.config.json", 0.85, "Ionic configuration"],
    ["miniprogram", "app.wxss", 0.85, "WeChat Mini Program stylesheet"],
    ["electron-builder", "electron-builder.*", 0.9, "Electron Builder configuration"],
    ["xcodeproj", "*.xcodeproj", 0.95, "Xcode project"],
    ["xcworkspace", "*.xcworkspace", 0.95, "Xcode workspace"],
    ["Package.swift", "Package.swift", 0.9, "Swift package manifest"],
    ["Podfile", "Podfile", 0.7, "CocoaPods manifest"],
    ["Info.plist", "Info.plist", 0.55, "Apple application metadata"],
    ["settings.gradle", "settings.gradle*", 0.9, "Gradle settings"],
    ["build.gradle", "build.gradle*", 0.75, "Gradle build file"],
    ["gradlew", "gradlew", 0.9, "Gradle wrapper"],
    ["AndroidManifest.xml", "AndroidManifest.xml", 0.9, "Android manifest"],
    ["pom.xml", "pom.xml", 0.9, "Maven project object model"],
    ["pyproject.toml", "pyproject.toml", 0.9, "Python project manifest"],
    ["requirements.txt", "requirements.txt", 0.65, "Python requirements"],
    ["Pipfile", "Pipfile", 0.8, "Python Pipenv manifest"],
    ["manage.py", "manage.py", 0.8, "Django project entry point"],
    ["go.mod", "go.mod", 0.95, "Go module"],
    ["Cargo.toml", "Cargo.toml", 0.95, "Rust package manifest"],
    ["pubspec.yaml", "pubspec.yaml", 0.95, "Flutter/Dart package manifest"],
    ["composer.json", "composer.json", 0.85, "PHP Composer manifest"],
    ["artisan", "artisan", 0.8, "Laravel Artisan CLI"],
    ["wordpress", "wp-config.php", 0.85, "WordPress configuration"],
    ["Gemfile", "Gemfile", 0.85, "Ruby Bundler manifest"],
    ["dotnet", "*.csproj", 0.85, ".NET C# project"],
    ["dotnet", "*.sln", 0.85, ".NET solution"],
    ["CMakeLists.txt", "CMakeLists.txt", 0.8, "CMake C/C++ build file"],
    ["mix.exs", "mix.exs", 0.85, "Elixir Mix project"],
    ["Dockerfile", "Dockerfile", 0.65, "Docker image definition"],
    ["docker-compose.yml", "docker-compose.yml", 0.7, "Docker Compose definition"],
    ["docker-compose.yml", "docker-compose.yaml", 0.7, "Docker Compose definition"],
    ["docker-compose.yml", "compose.yml", 0.7, "Docker Compose definition"],
    ["Chart.yaml", "Chart.yaml", 0.85, "Helm chart"],
    ["kustomization.yaml", "kustomization.yaml", 0.85, "Kustomize configuration"],
    ["kustomization.yaml", "kustomization.yml", 0.85, "Kustomize configuration"],
    ["monorepo", "pnpm-workspace.yaml", 0.85, "pnpm workspace monorepo"],
    ["monorepo", "turbo.json", 0.7, "Turborepo monorepo config"],
    ["monorepo", "nx.json", 0.75, "Nx monorepo config"],
    ["monorepo", "lerna.json", 0.75, "Lerna monorepo config"],
  ];

  for (const [signal, pattern, weight, detail] of signals) {
    const matched = pattern.endsWith(".*")
      ? [...names].some((name) => name.startsWith(pattern.slice(0, -1)))
      : pattern.endsWith("*")
        ? [...names].some((name) => name.startsWith(pattern.slice(0, -1)))
        : pattern.startsWith("*.")
          ? [...names, ...dirs].some((name) => name.endsWith(pattern.slice(1)))
          : names.has(pattern) || dirs.has(pattern);
    if (matched) addEvidence(evidence, signal, pathFor(pattern), weight, detail);
  }

  if ([...names].some((name) => name.endsWith(".tf"))) {
    addEvidence(evidence, "*.tf", path, 0.85, "Terraform configuration");
  }

  // Check Java/Kotlin standard source layout (src/main/java, src/test/java, src/main/kotlin)
  if (dirs.has("src")) {
    const [mainJava, testJava, mainKotlin] = await Promise.all([
      safeStat(join(path, "src", "main", "java")),
      safeStat(join(path, "src", "test", "java")),
      safeStat(join(path, "src", "main", "kotlin")),
    ]);
    if (mainJava?.isDirectory || testJava?.isDirectory) {
      addEvidence(
        evidence,
        "java-src",
        join(path, "src", "main", "java"),
        0.7,
        "Java standard source tree",
      );
    }
    if (mainKotlin?.isDirectory) {
      addEvidence(
        evidence,
        "kotlin-src",
        join(path, "src", "main", "kotlin"),
        0.7,
        "Kotlin standard source tree",
      );
    }
  }

  // Check standard Android app/src/main/AndroidManifest.xml layout
  if (dirs.has("app")) {
    const appManifest = await safeStat(join(path, "app", "src", "main", "AndroidManifest.xml"));
    if (appManifest?.isFile) {
      addEvidence(
        evidence,
        "AndroidManifest.xml",
        join(path, "app", "src", "main", "AndroidManifest.xml"),
        0.9,
        "Android application manifest",
      );
    }
  }

  // Check Unity project layout
  if (dirs.has("Assets") && dirs.has("ProjectSettings") && dirs.has("Packages")) {
    addEvidence(evidence, "unity", pathFor("ProjectSettings"), 0.9, "Unity project directories");
  }

  if (names.has("build.gradle.kts")) {
    addEvidence(
      evidence,
      "kotlin",
      pathFor("build.gradle.kts"),
      0.15,
      "Kotlin Gradle build script",
    );
  }

  if (
    dirs.has("Sources") &&
    (names.has("Package.swift") || [...dirs].some((d) => d.endsWith(".xcodeproj")))
  ) {
    addEvidence(evidence, "Sources/", pathFor("Sources"), 0.25, "Swift Sources directory");
  }

  if (names.has("pubspec.yaml") && (dirs.has("android") || dirs.has("ios"))) {
    addEvidence(evidence, "flutter-mobile", path, 0.25, "Flutter mobile platform folders");
  }

  // Bounded, non-executable config inspection
  if (names.has("package.json")) {
    const contents = await boundedReadConfig(path, "package.json", maxBytes);
    if (contents) {
      try {
        const pkg = JSON.parse(contents) as Record<string, unknown>;
        if (typeof pkg.name === "string" && pkg.name.trim()) packageName = pkg.name.trim();
        if (pkg.workspaces) {
          addEvidence(
            evidence,
            "monorepo",
            pathFor("package.json"),
            0.85,
            "Package workspaces monorepo",
          );
        }
        const allDeps: Record<string, unknown> = {
          ...(typeof pkg.dependencies === "object" && pkg.dependencies
            ? (pkg.dependencies as Record<string, unknown>)
            : {}),
          ...(typeof pkg.devDependencies === "object" && pkg.devDependencies
            ? (pkg.devDependencies as Record<string, unknown>)
            : {}),
        };
        if (allDeps.next)
          addEvidence(evidence, "next", pathFor("package.json"), 0.35, "Next.js dependency");
        if (allDeps.astro)
          addEvidence(evidence, "astro", pathFor("package.json"), 0.35, "Astro dependency");
        if (allDeps.vite)
          addEvidence(evidence, "vite", pathFor("package.json"), 0.3, "Vite dependency");
        if (allDeps.nuxt)
          addEvidence(evidence, "nuxt", pathFor("package.json"), 0.35, "Nuxt dependency");
        if (allDeps.svelte || allDeps["@sveltejs/kit"])
          addEvidence(evidence, "svelte", pathFor("package.json"), 0.3, "Svelte dependency");
        if (allDeps.vue || allDeps["@vue/cli-service"])
          addEvidence(evidence, "vue", pathFor("package.json"), 0.3, "Vue dependency");
        if (allDeps["@angular/core"])
          addEvidence(evidence, "angular", pathFor("package.json"), 0.35, "Angular dependency");
        if (
          allDeps["@remix-run/react"] ||
          allDeps["@remix-run/node"] ||
          allDeps["@react-router/dev"]
        )
          addEvidence(evidence, "remix", pathFor("package.json"), 0.35, "Remix dependency");
        if (allDeps.gatsby)
          addEvidence(evidence, "gatsby", pathFor("package.json"), 0.35, "Gatsby dependency");
        if (allDeps["solid-js"])
          addEvidence(evidence, "solid", pathFor("package.json"), 0.3, "SolidJS dependency");
        if (allDeps["@builder.io/qwik"])
          addEvidence(evidence, "qwik", pathFor("package.json"), 0.3, "Qwik dependency");
        if (allDeps["@docusaurus/core"])
          addEvidence(
            evidence,
            "docusaurus",
            pathFor("package.json"),
            0.35,
            "Docusaurus dependency",
          );
        if (allDeps.vitepress)
          addEvidence(evidence, "vitepress", pathFor("package.json"), 0.3, "VitePress dependency");
        if (allDeps.react || allDeps["react-dom"])
          addEvidence(evidence, "react", pathFor("package.json"), 0.15, "React dependency");
        if (allDeps.typescript)
          addEvidence(
            evidence,
            "typescript",
            pathFor("package.json"),
            0.15,
            "TypeScript dependency",
          );
        if (allDeps["@nestjs/core"])
          addEvidence(evidence, "nestjs", pathFor("package.json"), 0.35, "NestJS dependency");
        if (allDeps.hono)
          addEvidence(evidence, "hono", pathFor("package.json"), 0.2, "Hono dependency");
        if (allDeps.fastify)
          addEvidence(evidence, "fastify", pathFor("package.json"), 0.2, "Fastify dependency");
        if (allDeps.express)
          addEvidence(evidence, "express", pathFor("package.json"), 0.2, "Express dependency");
        if (allDeps.koa)
          addEvidence(evidence, "koa", pathFor("package.json"), 0.2, "Koa dependency");
        if (allDeps["@trpc/server"])
          addEvidence(evidence, "trpc", pathFor("package.json"), 0.15, "tRPC dependency");
        if (allDeps.wrangler)
          addEvidence(evidence, "wrangler", pathFor("package.json"), 0.25, "Wrangler dependency");
        if (allDeps.electron || allDeps["electron-builder"]) {
          addEvidence(evidence, "electron", pathFor("package.json"), 0.9, "Electron dependency");
        }
        if (allDeps["@tauri-apps/cli"] || allDeps["@tauri-apps/api"])
          addEvidence(evidence, "tauri", pathFor("package.json"), 0.85, "Tauri dependency");
        if (allDeps["@capacitor/core"])
          addEvidence(evidence, "capacitor", pathFor("package.json"), 0.8, "Capacitor dependency");
        if (allDeps["@ionic/angular"] || allDeps["@ionic/react"] || allDeps["@ionic/vue"])
          addEvidence(evidence, "ionic", pathFor("package.json"), 0.8, "Ionic dependency");
        if (allDeps["@dcloudio/uni-app"])
          addEvidence(evidence, "uniapp", pathFor("package.json"), 0.8, "uni-app dependency");
        if (allDeps["@tarojs/taro"])
          addEvidence(evidence, "taro", pathFor("package.json"), 0.8, "Taro dependency");
        if (allDeps.expo)
          addEvidence(evidence, "expo", pathFor("package.json"), 0.85, "Expo dependency");
        if (allDeps["react-native"]) {
          addEvidence(
            evidence,
            "react-native",
            pathFor("package.json"),
            0.85,
            "React Native dependency",
          );
        }
        if (typeof pkg.icon === "string") configIconCandidates.push(pkg.icon);
        if (typeof pkg.logo === "string") configIconCandidates.push(pkg.logo);
        const buildObj = pkg.build as Record<string, unknown> | undefined;
        if (buildObj && typeof buildObj.icon === "string") configIconCandidates.push(buildObj.icon);
      } catch {
        addEvidence(
          evidence,
          "invalid-package",
          pathFor("package.json"),
          0.1,
          "Manifest could not be parsed",
        );
      }
    }
  }

  if (names.has("app.json")) {
    const contents = await boundedReadConfig(path, "app.json", maxBytes);
    if (contents) {
      try {
        const appJson = JSON.parse(contents) as Record<string, unknown>;
        const expoObj = appJson.expo as Record<string, unknown> | undefined;
        if (expoObj) {
          addEvidence(evidence, "expo", pathFor("app.json"), 0.85, "Expo app.json configuration");
          if (typeof expoObj.icon === "string") configIconCandidates.push(expoObj.icon);
        }
      } catch {
        // ignore invalid app.json
      }
    }
  }

  if (names.has("Info.plist")) {
    const plist = await boundedReadConfig(path, "Info.plist", maxBytes);
    if (plist) {
      const iconMatch = plist.match(/<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/i);
      if (iconMatch?.[1]) configIconCandidates.push(iconMatch[1]);
    }
  }

  if (names.has("project.config.json")) {
    const contents = await boundedReadConfig(path, "project.config.json", maxBytes);
    if (contents && (/"miniprogramRoot"/i.test(contents) || /"appid"/i.test(contents))) {
      addEvidence(
        evidence,
        "miniprogram",
        pathFor("project.config.json"),
        0.85,
        "Mini Program config",
      );
    }
  }

  for (const pyFile of ["pyproject.toml", "requirements.txt", "Pipfile"]) {
    if (!names.has(pyFile)) continue;
    const contents = await boundedReadConfig(path, pyFile, maxBytes);
    if (!contents) continue;
    const pyMatches: [string, RegExp, string][] = [
      ["fastapi", /\bfastapi\b/i, "FastAPI Python dependency"],
      ["flask", /\bflask\b/i, "Flask Python dependency"],
      ["django", /\bdjango\b/i, "Django Python dependency"],
      ["streamlit", /\bstreamlit\b/i, "Streamlit Python dependency"],
      ["gradio", /\bgradio\b/i, "Gradio Python dependency"],
      ["pytorch", /\b(?:pytorch|torch)\b/i, "PyTorch Python dependency"],
    ];
    for (const [sig, re, detail] of pyMatches) {
      if (re.test(contents)) addEvidence(evidence, sig, pathFor(pyFile), 0.15, detail);
    }
  }

  for (const jvmFile of ["pom.xml", "build.gradle", "build.gradle.kts"]) {
    if (!names.has(jvmFile)) continue;
    const contents = await boundedReadConfig(path, jvmFile, maxBytes);
    if (!contents) continue;
    if (/spring-boot|org\.springframework\.boot/i.test(contents)) {
      addEvidence(evidence, "spring-boot", pathFor(jvmFile), 0.15, "Spring Boot dependency");
    }
    if (/io\.quarkus/i.test(contents)) {
      addEvidence(evidence, "quarkus", pathFor(jvmFile), 0.15, "Quarkus dependency");
    }
    if (/io\.micronaut/i.test(contents)) {
      addEvidence(evidence, "micronaut", pathFor(jvmFile), 0.15, "Micronaut dependency");
    }
    if (/org\.jetbrains\.kotlin|\bkotlin\b/i.test(contents)) {
      addEvidence(evidence, "kotlin", pathFor(jvmFile), 0.15, "Kotlin JVM configuration");
    }
    if (/com\.android\.(?:application|library)/i.test(contents)) {
      addEvidence(evidence, "android", pathFor(jvmFile), 0.15, "Android Gradle plugin");
    }
  }

  if (names.has("go.mod")) {
    const contents = await boundedReadConfig(path, "go.mod", maxBytes);
    if (contents) {
      if (contents.includes("github.com/wailsapp/wails")) {
        addEvidence(evidence, "wails", pathFor("go.mod"), 0.15, "Wails Go dependency");
      }
      if (contents.includes("github.com/gin-gonic/gin")) {
        addEvidence(evidence, "gin", pathFor("go.mod"), 0.15, "Gin Go dependency");
      }
      if (contents.includes("github.com/gofiber/fiber")) {
        addEvidence(evidence, "fiber", pathFor("go.mod"), 0.15, "Fiber Go dependency");
      }
      if (contents.includes("github.com/labstack/echo")) {
        addEvidence(evidence, "echo", pathFor("go.mod"), 0.15, "Echo Go dependency");
      }
      if (contents.includes("google.golang.org/grpc")) {
        addEvidence(evidence, "grpc", pathFor("go.mod"), 0.15, "gRPC Go dependency");
      }
    }
  }

  if (names.has("Cargo.toml")) {
    const contents = await boundedReadConfig(path, "Cargo.toml", maxBytes);
    if (contents) {
      if (/\btauri\b/i.test(contents)) {
        addEvidence(evidence, "tauri", pathFor("Cargo.toml"), 0.15, "Tauri Rust dependency");
      }
      if (/\baxum\b/i.test(contents)) {
        addEvidence(evidence, "axum", pathFor("Cargo.toml"), 0.15, "Axum Rust dependency");
      }
      if (/\bactix-web\b/i.test(contents)) {
        addEvidence(evidence, "actix", pathFor("Cargo.toml"), 0.15, "Actix Web Rust dependency");
      }
      if (/\brocket\b/i.test(contents)) {
        addEvidence(evidence, "rocket", pathFor("Cargo.toml"), 0.15, "Rocket Rust dependency");
      }
    }
  }

  if (names.has("composer.json")) {
    const contents = await boundedReadConfig(path, "composer.json", maxBytes);
    if (contents) {
      if (contents.includes("laravel/framework")) {
        addEvidence(evidence, "laravel", pathFor("composer.json"), 0.15, "Laravel dependency");
      }
      if (contents.includes("symfony/framework-bundle")) {
        addEvidence(evidence, "symfony", pathFor("composer.json"), 0.15, "Symfony dependency");
      }
    }
  }

  if (names.has("Gemfile")) {
    const contents = await boundedReadConfig(path, "Gemfile", maxBytes);
    if (contents && /\brails\b/i.test(contents)) {
      addEvidence(evidence, "rails", pathFor("Gemfile"), 0.15, "Ruby on Rails dependency");
    }
  }

  if (names.has("mix.exs")) {
    const contents = await boundedReadConfig(path, "mix.exs", maxBytes);
    if (contents && /:phoenix\b/i.test(contents)) {
      addEvidence(evidence, "phoenix", pathFor("mix.exs"), 0.15, "Phoenix Elixir dependency");
    }
  }

  if (names.has("pubspec.yaml")) {
    const contents = await boundedReadConfig(path, "pubspec.yaml", maxBytes);
    if (contents) {
      const iconMatch = contents.match(/image_path\s*:\s*["']?([^\s"']+)/m);
      if (iconMatch?.[1]) configIconCandidates.push(iconMatch[1]);
    }
  }

  for (const tauriRel of ["tauri.conf.json", join("src-tauri", "tauri.conf.json")]) {
    const full = join(path, tauriRel);
    const st = await safeStat(full);
    if (!st?.isFile) continue;
    try {
      const handle = await fs.open(full, "r");
      try {
        const buffer = Buffer.alloc(maxBytes);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")) as {
          bundle?: { icon?: unknown };
        };
        addEvidence(evidence, "tauri", full, 0, "Tauri configuration");
        if (Array.isArray(parsed.bundle?.icon)) {
          const baseDir = tauriRel.includes("src-tauri") ? "src-tauri" : ".";
          for (const ic of parsed.bundle.icon) {
            if (typeof ic === "string" && ic.trim()) {
              configIconCandidates.push(baseDir === "." ? ic.trim() : join(baseDir, ic.trim()));
            }
          }
        }
      } finally {
        await handle.close();
      }
    } catch {
      // ignore invalid tauri.conf.json
    }
  }

  // Lightweight submodule framework peek (weight 0 so root confidence/reviewState remain unchanged)
  const peekSubdirs: string[] = [];
  const directModuleNames = [
    "frontend",
    "backend",
    "server",
    "client",
    "web",
    "mobile",
    "ios",
    "android",
    "desktop",
    "src-tauri",
    "composeApp",
  ];
  for (const sub of directModuleNames) {
    if (dirs.has(sub)) peekSubdirs.push(join(path, sub));
  }
  const containerDirs = ["apps", "packages", "services", "modules"];
  let containerChildrenAdded = 0;
  for (const container of containerDirs) {
    if (!dirs.has(container) || containerChildrenAdded >= 8) continue;
    try {
      const containerEntries = await fs.readdir(join(path, container), { withFileTypes: true });
      for (const entry of containerEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (containerChildrenAdded >= 8) break;
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
        peekSubdirs.push(join(path, container, entry.name));
        containerChildrenAdded += 1;
      }
    } catch {
      // ignore unreadable container
    }
  }

  for (const subDir of peekSubdirs.slice(0, 12)) {
    try {
      const subMeta = await readDirectory(subDir);
      const subNames = subMeta.files;
      const subDirs = subMeta.directories;
      const subBase = basename(subDir);
      if (subBase === "ios" && (subNames.size > 0 || subDirs.size > 0)) {
        addEvidence(evidence, "ios-dir", subDir, 0, "iOS module directory");
      }
      if (subBase === "android" && (subNames.size > 0 || subDirs.size > 0)) {
        addEvidence(evidence, "android", subDir, 0, "Android module directory");
      }
      if ([...subNames].some((n) => n.startsWith("next.config.")))
        addEvidence(evidence, "next", subDir, 0, "Submodule Next.js");
      if ([...subNames].some((n) => n.startsWith("astro.config.")))
        addEvidence(evidence, "astro", subDir, 0, "Submodule Astro");
      if ([...subNames].some((n) => n.startsWith("nuxt.config.")))
        addEvidence(evidence, "nuxt", subDir, 0, "Submodule Nuxt");
      if ([...subNames].some((n) => n.startsWith("svelte.config.")))
        addEvidence(evidence, "svelte", subDir, 0, "Submodule Svelte");
      if (subNames.has("angular.json"))
        addEvidence(evidence, "angular", subDir, 0, "Submodule Angular");
      if (subNames.has("wails.json")) addEvidence(evidence, "wails", subDir, 0, "Submodule Wails");
      if (subNames.has("tauri.conf.json"))
        addEvidence(evidence, "tauri", subDir, 0, "Submodule Tauri");
      if (subNames.has("go.mod"))
        addEvidence(evidence, "go.mod", join(subDir, "go.mod"), 0, "Submodule Go");
      if (subNames.has("Cargo.toml"))
        addEvidence(evidence, "Cargo.toml", join(subDir, "Cargo.toml"), 0, "Submodule Rust");
      if (subNames.has("pyproject.toml"))
        addEvidence(
          evidence,
          "pyproject.toml",
          join(subDir, "pyproject.toml"),
          0,
          "Submodule Python",
        );
      if (subNames.has("requirements.txt"))
        addEvidence(
          evidence,
          "requirements.txt",
          join(subDir, "requirements.txt"),
          0,
          "Submodule Python",
        );
      if (subNames.has("pubspec.yaml"))
        addEvidence(evidence, "pubspec.yaml", join(subDir, "pubspec.yaml"), 0, "Submodule Flutter");
      if (subNames.has("pom.xml"))
        addEvidence(evidence, "pom.xml", join(subDir, "pom.xml"), 0, "Submodule Maven");
      if (subNames.has("AndroidManifest.xml"))
        addEvidence(
          evidence,
          "AndroidManifest.xml",
          join(subDir, "AndroidManifest.xml"),
          0,
          "Submodule Android",
        );
      if (subNames.has("Podfile"))
        addEvidence(evidence, "Podfile", join(subDir, "Podfile"), 0, "Submodule iOS Podfile");
      if ([...subDirs].some((d) => d.endsWith(".xcodeproj")))
        addEvidence(evidence, "xcodeproj", subDir, 0, "Submodule Xcode");
      if (subNames.has("package.json")) {
        const subPkgRaw = await boundedReadConfig(subDir, "package.json", maxBytes);
        if (subPkgRaw) {
          try {
            const subPkg = JSON.parse(subPkgRaw) as Record<string, unknown>;
            const subAllDeps: Record<string, unknown> = {
              ...(typeof subPkg.dependencies === "object" && subPkg.dependencies
                ? (subPkg.dependencies as Record<string, unknown>)
                : {}),
              ...(typeof subPkg.devDependencies === "object" && subPkg.devDependencies
                ? (subPkg.devDependencies as Record<string, unknown>)
                : {}),
            };
            for (const [dep, sig] of [
              ["next", "next"],
              ["astro", "astro"],
              ["nuxt", "nuxt"],
              ["vue", "vue"],
              ["@angular/core", "angular"],
              ["svelte", "svelte"],
              ["@nestjs/core", "nestjs"],
              ["vite", "vite"],
              ["expo", "expo"],
              ["react-native", "react-native"],
              ["electron", "electron"],
              ["@tauri-apps/cli", "tauri"],
            ] as const) {
              if (subAllDeps[dep])
                addEvidence(evidence, sig, join(subDir, "package.json"), 0, `Submodule ${sig}`);
            }
          } catch {
            // ignore unparseable submodule package.json
          }
        }
      }
      if (subNames.has("pom.xml")) {
        const subPom = await boundedReadConfig(subDir, "pom.xml", maxBytes);
        if (subPom && /spring-boot|org\.springframework\.boot/i.test(subPom)) {
          addEvidence(evidence, "spring-boot", join(subDir, "pom.xml"), 0, "Submodule Spring Boot");
        }
      }
      if (subNames.has("pyproject.toml") || subNames.has("requirements.txt")) {
        const pyName = subNames.has("pyproject.toml") ? "pyproject.toml" : "requirements.txt";
        const subPy = await boundedReadConfig(subDir, pyName, maxBytes);
        if (subPy) {
          if (/\bfastapi\b/i.test(subPy))
            addEvidence(evidence, "fastapi", join(subDir, pyName), 0, "Submodule FastAPI");
          if (/\bdjango\b/i.test(subPy))
            addEvidence(evidence, "django", join(subDir, pyName), 0, "Submodule Django");
          if (/\bflask\b/i.test(subPy))
            addEvidence(evidence, "flask", join(subDir, pyName), 0, "Submodule Flask");
        }
      }
    } catch {
      // ignore unreadable submodule
    }
  }

  const hasGitSignal = evidence.some(
    (item) => item.signal === "git" || item.signal === "git-worktree",
  );
  const git = hasGitSignal
    ? await gitInfo(path)
    : { topLevel: null, commonDir: null, remoteUrl: null, defaultBranch: null, headRef: null };

  const { kind, tags, isMonorepo } = tagsAndKind(evidence);

  const keyFilesToStat = [
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pubspec.yaml",
    "pom.xml",
    "Package.swift",
    "Dockerfile",
  ].filter((f) => names.has(f));
  const mtimes: Record<string, { mtimeMs: number; size: number }> = {};
  for (const keyFile of keyFilesToStat) {
    const st = await safeStat(join(path, keyFile));
    if (st) mtimes[keyFile] = { mtimeMs: st.mtimeMs, size: st.size };
  }

  const fingerprintInput = JSON.stringify({
    path: normalizePath(path),
    entries: metadata.entries.map((entry) => `${entry.name}:${entry.type}`).sort(),
    signals: evidence.map((item) => item.signal).sort(),
    mtimes,
    gitCommonDir: git.commonDir,
    remoteUrl: git.remoteUrl,
    headRef: git.headRef,
  });
  const fingerprint = sha256Hex(fingerprintInput);

  const hasSignals = evidence.some((item) => item.signal !== "invalid-package");
  const logos =
    hasSignals || options.forceLogoDiscovery
      ? await discoverLogos(path, metadata, {
          userLogoRef: options.userLogoRef,
          configIconCandidates,
          maxMetadataBytes: maxBytes,
        })
      : [];

  return { evidence, kind, tags, isMonorepo, fingerprint, git, logos, packageName };
}

export function mergeIncrementalProject(
  existing: ProjectInstance,
  candidate: ProjectCandidate,
  options: {
    resetAutoDetection?: boolean | undefined;
    logoArtifactId?: string | null | undefined;
  } = {},
): ProjectInstance {
  const now = new Date().toISOString();
  const nextStatus =
    existing.status === "missing" || existing.status === "unavailable" ? "active" : existing.status;

  if (options.resetAutoDetection) {
    return {
      ...existing,
      stableKey: stableProjectKey(
        existing.hostId,
        candidate.realPath,
        candidate.gitCommonDir ?? existing.gitCommonDir,
      ),
      name: basename(candidate.realPath),
      workspaceRoot: candidate.workspaceRoot,
      gitCommonDir: candidate.gitCommonDir ?? existing.gitCommonDir,
      remoteUrl: candidate.remoteUrl ?? existing.remoteUrl,
      defaultBranch: candidate.defaultBranch ?? existing.defaultBranch,
      scanFingerprint: candidate.fingerprint,
      kind: candidate.projectKind,
      derivedTags: [...candidate.derivedTags],
      logoRef: candidate.logoRef ?? null,
      logoArtifactId: options.logoArtifactId ?? existing.logoArtifactId ?? null,
      status: nextStatus,
      lastSeenAt: candidate.discoveredAt,
      updatedAt: now,
    };
  }

  // Strict separation: NEVER overwrite userTags, aliases, name, userLogoRef, or user-confirmed kind.
  return {
    ...existing,
    stableKey: stableProjectKey(
      existing.hostId,
      candidate.realPath,
      candidate.gitCommonDir ?? existing.gitCommonDir,
    ),
    workspaceRoot: candidate.workspaceRoot,
    gitCommonDir: candidate.gitCommonDir ?? existing.gitCommonDir,
    remoteUrl: candidate.remoteUrl ?? existing.remoteUrl,
    defaultBranch: candidate.defaultBranch ?? existing.defaultBranch,
    scanFingerprint: candidate.fingerprint,
    derivedTags: [...candidate.derivedTags],
    logoRef: candidate.logoRef ?? existing.logoRef,
    logoArtifactId: options.logoArtifactId ?? existing.logoArtifactId ?? null,
    status: nextStatus,
    lastSeenAt: candidate.discoveredAt,
    updatedAt: now,
  };
}

export async function detectMissingProjects(
  projects: ProjectInstance[],
  rootGroupId?: string,
): Promise<{
  missing: ProjectInstance[];
  active: ProjectInstance[];
}> {
  const missing: ProjectInstance[] = [];
  const active: ProjectInstance[] = [];
  for (const project of projects) {
    if (rootGroupId && project.rootGroupId !== rootGroupId) continue;
    if (project.status === "ignored") continue;
    const st = await safeStat(project.realPath);
    if (!st || !st.isDirectory) {
      missing.push({ ...project, status: "missing", updatedAt: new Date().toISOString() });
    } else {
      active.push(project);
    }
  }
  return { missing, active };
}

export class ProjectDiscovery {
  private readonly group: ProjectRootGroup;
  private readonly root: string;
  private readonly maxDepth: number;
  private readonly excluded: Set<string>;

  constructor(group: ProjectRootGroup, options: ScanOptions = {}) {
    this.group = group;
    try {
      this.root = realpathSync.native(normalizePath(group.path));
    } catch {
      this.root = normalizePath(group.path);
    }
    this.maxDepth = Math.min(3, Math.max(0, options.maxDepth ?? group.maxDepth ?? 3));
    this.excluded = new Set([
      ...(group.excludePatterns ?? []),
      ...(options.excludeDirectories ?? DEFAULT_EXCLUDED_DIRECTORIES),
    ]);
  }

  async scan(options: ScanOptions = {}): Promise<ScanResult> {
    const candidates: ProjectCandidate[] = [];
    const ordinaryFolders: ProjectCandidate[] = [];
    const errors: { path: string; message: string }[] = [...(options.checkpoint?.errors ?? [])];
    const queue: { path: string; depth: number }[] =
      options.checkpoint && options.checkpoint.queue.length > 0
        ? options.checkpoint.queue.map((item) => ({ ...item }))
        : [{ path: this.root, depth: 0 }];
    const visited = new Set<string>();
    const existingByPath = new Map(
      (options.existingProjects ?? []).map((project) => [normalizePath(project.realPath), project]),
    );
    const seenProjectPaths = new Set<string>();

    let processedDirectories = options.checkpoint?.processedDirectories ?? 0;
    let lastCandidateId: string | null = options.checkpoint?.lastCandidateId ?? null;
    let aborted = false;
    let paused = false;

    const emitCheckpoint = async (
      status: ScanCheckpoint["status"],
      cursor: string | null,
    ): Promise<ScanCheckpoint> => {
      const cp: ScanCheckpoint = {
        rootGroupId: this.group.id,
        status,
        cursor,
        queue: queue.map((item) => ({ ...item })),
        processedDirectories,
        lastCandidateId,
        errors: [...errors],
        updatedAt: new Date().toISOString(),
      };
      await options.onCheckpoint?.(cp);
      return cp;
    };

    while (queue.length > 0) {
      if (options.signal?.aborted) {
        aborted = true;
        break;
      }
      if (options.shouldPause?.()) {
        paused = true;
        break;
      }

      const item = queue.shift();
      if (!item) break;
      if (item.depth > this.maxDepth) continue;

      let realPath: string;
      try {
        realPath = await fs.realpath(item.path);
      } catch (error) {
        errors.push({ path: item.path, message: (error as Error).message });
        continue;
      }

      if (!pathInside(this.root, realPath) || visited.has(realPath)) continue;
      visited.add(realPath);

      let metadata: DirectoryMetadata;
      try {
        metadata = await readDirectory(realPath);
      } catch (error) {
        errors.push({ path: realPath, message: (error as Error).message });
        continue;
      }

      processedDirectories += 1;
      options.onProgress?.({
        path: realPath,
        processed: processedDirectories,
        queued: queue.length,
      });

      const existingProject = existingByPath.get(realPath);
      const detected = await detect(realPath, metadata, {
        userLogoRef: existingProject?.userLogoRef ?? null,
        maxMetadataBytes: options.maxMetadataBytes,
      });

      const hasProjectSignals = detected.evidence.some((ev) => ev.signal !== "invalid-package");
      const isRoot = realPath === this.root;

      let candidateKind: CandidateKind = "ordinary_folder";
      if (hasProjectSignals && !isRoot) {
        seenProjectPaths.add(realPath);
        const totalWeight = detected.evidence.reduce((sum, ev) => sum + ev.weight, 0);
        const confidence = Math.min(1, Number((totalWeight / 1.5).toFixed(2)));
        candidateKind = detected.isMonorepo
          ? "container"
          : detected.kind === "unknown"
            ? "unknown"
            : "project";

        const autoLogo = detected.logos.find((l) => l.source !== "user")?.path ?? null;
        if (options.artifactStore && autoLogo && !autoLogo.startsWith("http")) {
          const cached = await options.artifactStore.cacheLogoThumbnail(
            autoLogo,
            existingProject?.id ?? stableId("project", `${this.group.hostId}:${realPath}`),
          );
          if (cached) {
            const target = detected.logos.find((l) => l.path === autoLogo);
            if (target) target.artifactId = cached.id;
          }
        }

        const reviewState =
          confidence >= 0.8 &&
          (detected.evidence.some((e) => e.signal === "git" || e.signal === "git-worktree") ||
            confidence >= 0.9)
            ? "confirmed_project"
            : "pending";

        const candidate: ProjectCandidate = {
          id: stableId("candidate", `${this.group.id}:${realPath}`),
          rootGroupId: this.group.id,
          name: detected.packageName ?? basename(realPath),
          realPath,
          workspaceRoot:
            detected.git.topLevel && pathInside(this.root, detected.git.topLevel)
              ? detected.git.topLevel
              : realPath,
          kind: candidateKind,
          projectKind: detected.kind,
          confidence,
          evidence: detected.evidence,
          derivedTags: detected.tags,
          reviewState,
          fingerprint: detected.fingerprint,
          gitCommonDir: detected.git.commonDir,
          remoteUrl: detected.git.remoteUrl,
          defaultBranch: detected.git.defaultBranch,
          logoRef: autoLogo,
          logoCandidates: detected.logos,
          discoveredAt: new Date().toISOString(),
        };
        candidates.push(candidate);
        lastCandidateId = candidate.id;
      } else if (!isRoot) {
        const ordinaryCandidate: ProjectCandidate = {
          id: stableId("candidate", `${this.group.id}:${realPath}`),
          rootGroupId: this.group.id,
          name: basename(realPath),
          realPath,
          workspaceRoot: realPath,
          kind: "ordinary_folder",
          projectKind: "unknown",
          confidence: 0,
          evidence: [],
          derivedTags: [],
          reviewState: "confirmed_folder",
          fingerprint: detected.fingerprint,
          gitCommonDir: null,
          remoteUrl: null,
          defaultBranch: null,
          logoRef: null,
          logoCandidates: [],
          discoveredAt: new Date().toISOString(),
        };
        ordinaryFolders.push(ordinaryCandidate);
        if (options.includeOrdinaryFolders) {
          candidates.push(ordinaryCandidate);
        }
      }

      if (item.depth < this.maxDepth) {
        for (const entry of metadata.entries) {
          if (entry.type === "file" || shouldExclude(entry.name, this.excluded)) continue;
          const child = join(realPath, entry.name);
          if (entry.type === "symlink") {
            try {
              const linkTarget = await fs.realpath(child);
              if (!pathInside(this.root, linkTarget)) continue;
              const targetStat = await safeStat(linkTarget);
              if (!targetStat?.isDirectory) continue;
            } catch {
              continue;
            }
          }
          queue.push({ path: child, depth: item.depth + 1 });
        }
      }

      if (options.onCheckpoint) {
        await emitCheckpoint("running", realPath);
      }
    }

    // Mark parent directories containing multiple discovered projects as container
    for (const candidate of candidates) {
      const childCount = candidates.filter(
        (other) =>
          other.realPath !== candidate.realPath && pathInside(candidate.realPath, other.realPath),
      ).length;
      if (
        childCount > 0 &&
        (candidate.projectKind === "unknown" || candidate.kind === "ordinary_folder")
      ) {
        candidate.kind = "container";
        candidate.projectKind = "container";
        candidate.derivedTags = [...new Set([...candidate.derivedTags, "container"])];
      }
    }

    // Detect missing previously confirmed projects (only on full completed scan)
    const missingProjectIds: string[] = [];
    if (!aborted && !paused && options.existingProjects && options.existingProjects.length > 0) {
      for (const project of options.existingProjects) {
        if (project.rootGroupId !== this.group.id || project.status === "ignored") continue;
        if (seenProjectPaths.has(normalizePath(project.realPath))) continue;
        const st = await safeStat(project.realPath);
        if (!st || !st.isDirectory) {
          missingProjectIds.push(project.id);
        }
      }
    }

    const finalStatus: ScanCheckpoint["status"] = aborted
      ? "cancelled"
      : paused
        ? "paused"
        : "completed";
    const checkpoint = await emitCheckpoint(finalStatus, queue[0]?.path ?? null);

    return {
      candidates,
      ordinaryFolders,
      missingProjectIds,
      checkpoint,
      processedDirectories,
      aborted,
      paused,
      errors,
    };
  }

  static async inspectDirectory(projectDir: string): Promise<{
    kind: ProjectKind;
    derivedTags: string[];
    logoRef: string | null;
    logoCandidates: LogoCandidate[];
    fingerprint: string;
    gitCommonDir: string | null;
    remoteUrl: string | null;
    defaultBranch: string | null;
    packageName: string | null;
  }> {
    const resolvedDir = normalizePath(projectDir);
    const metadata = await readDirectory(resolvedDir);
    const detected = await detect(resolvedDir, metadata, { forceLogoDiscovery: true });
    return {
      kind: detected.kind,
      derivedTags: detected.tags,
      logoRef: detected.logos[0]?.path ?? null,
      logoCandidates: detected.logos,
      fingerprint: detected.fingerprint,
      gitCommonDir: detected.git.commonDir,
      remoteUrl: detected.git.remoteUrl,
      defaultBranch: detected.git.defaultBranch,
      packageName: detected.packageName,
    };
  }

  static toProject(
    candidate: ProjectCandidate,
    group: ProjectRootGroup,
    overrides: Partial<
      Pick<
        ProjectInstance,
        "name" | "userTags" | "aliases" | "userLogoRef" | "kind" | "status" | "logoArtifactId"
      >
    > = {},
  ): ProjectInstance {
    const gitCommonDir = candidate.gitCommonDir ?? null;
    const stableKey = stableProjectKey(group.hostId, candidate.realPath, gitCommonDir);
    const now = new Date().toISOString();
    return {
      id: stableId("project", stableKey),
      rootGroupId: candidate.rootGroupId,
      hostId: group.hostId,
      stableKey,
      name: overrides.name ?? basename(candidate.realPath),
      realPath: candidate.realPath,
      workspaceRoot: candidate.workspaceRoot,
      gitCommonDir,
      remoteUrl: candidate.remoteUrl,
      defaultBranch: candidate.defaultBranch,
      scanFingerprint: candidate.fingerprint,
      kind: overrides.kind ?? candidate.projectKind,
      derivedTags: [...candidate.derivedTags],
      userTags: overrides.userTags ?? [],
      aliases: overrides.aliases ?? [],
      logoRef: candidate.logoRef ?? null,
      userLogoRef: overrides.userLogoRef ?? null,
      logoArtifactId:
        overrides.logoArtifactId ??
        candidate.logoCandidates?.find((l) => l.artifactId)?.artifactId ??
        null,
      status: overrides.status ?? "active",
      healthStatus: "unknown",
      healthSource: null,
      healthSummary: null,
      healthObservedAt: null,
      lastSeenAt: candidate.discoveredAt,
      createdAt: now,
      updatedAt: now,
    };
  }
}

export function createProjectRootGroup(
  path: string,
  options: Partial<ProjectRootGroup> = {},
): ProjectRootGroup {
  const normalized = normalizePath(path);
  const now = new Date().toISOString();
  return {
    id: options.id ?? id("root"),
    name: options.name ?? basename(normalized),
    hostId: options.hostId ?? getDefaultHostId(),
    path: normalized,
    maxDepth: Math.min(3, Math.max(0, options.maxDepth ?? 3)),
    includePatterns: options.includePatterns ?? [],
    excludePatterns: options.excludePatterns ?? [...DEFAULT_EXCLUDED_DIRECTORIES],
    scanMode: "manual_review_then_incremental",
    status: options.status ?? "idle",
    lastScanAt: options.lastScanAt ?? null,
    createdAt: options.createdAt ?? now,
    updatedAt: options.updatedAt ?? now,
  };
}
