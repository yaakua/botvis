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
  "Cargo.toml",
  "go.mod",
  "pubspec.yaml",
  "pom.xml",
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
      "web-framework",
    ].some((signal) => signals.has(signal))
  ) {
    tags.add("web");
  }
  if (signals.has("next.config") || signals.has("next")) tags.add("nextjs");
  if (signals.has("astro.config") || signals.has("astro")) tags.add("astro");
  if (signals.has("vite.config") || signals.has("vite")) tags.add("vite");
  if (signals.has("nuxt.config") || signals.has("nuxt")) tags.add("nuxt");
  if (signals.has("svelte.config") || signals.has("svelte")) tags.add("svelte");
  if (signals.has("electron") || signals.has("electron-builder")) {
    tags.add("electron");
    tags.add("desktop");
  }
  if (signals.has("expo") || signals.has("react-native") || signals.has("mobile-js")) {
    tags.add("mobile");
    if (signals.has("expo")) tags.add("expo");
    if (signals.has("react-native")) tags.add("react-native");
  }
  if (
    ["xcodeproj", "xcworkspace", "Package.swift", "Podfile", "Info.plist"].some((signal) =>
      signals.has(signal),
    )
  ) {
    tags.add("apple");
    if (signals.has("Package.swift")) tags.add("swift");
  }
  if (
    [
      "settings.gradle",
      "build.gradle",
      "AndroidManifest.xml",
      "gradlew",
      "pom.xml",
      "java-src",
    ].some((signal) => signals.has(signal))
  ) {
    if (
      signals.has("AndroidManifest.xml") ||
      signals.has("settings.gradle") ||
      signals.has("gradlew")
    ) {
      tags.add("android");
    }
    if (signals.has("pom.xml") || signals.has("java-src") || signals.has("build.gradle")) {
      tags.add("java");
    }
  }
  if (["pyproject.toml", "requirements.txt", "manage.py"].some((signal) => signals.has(signal))) {
    tags.add("python");
    if (signals.has("manage.py")) tags.add("django");
  }
  if (signals.has("go.mod")) tags.add("go");
  if (signals.has("Cargo.toml")) tags.add("rust");
  if (signals.has("pubspec.yaml")) tags.add("flutter");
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
      !tags.has("rust"))
  ) {
    kind = "infra";
  } else if (tags.has("desktop") || (tags.has("apple") && signals.has("xcodeproj"))) {
    kind = "desktop";
  } else if (
    tags.has("mobile") ||
    tags.has("flutter") ||
    tags.has("android") ||
    tags.has("apple")
  ) {
    kind = "app";
  } else if (tags.has("web")) {
    kind = "web";
  } else if (tags.has("python") || tags.has("go") || tags.has("rust") || tags.has("java")) {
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

  // Priority 4: public/, assets/, static/
  for (const sub of ["public", "assets", "static"]) {
    if (!metadata.directories.has(sub)) continue;
    const subDir = join(projectDir, sub);
    try {
      const entries = await fs.readdir(subDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = extname(entry.name).toLowerCase();
        if (IMAGE_EXTENSIONS.has(ext) && LOGO_BASENAME_PATTERN.test(entry.name)) {
          pushCandidate(4, "public_assets", join(subDir, entry.name));
        }
      }
    } catch {
      // ignore unreadable subdirectory
    }
  }

  // Priority 5: iOS and Android App Icon directories
  const mobileIconDirs = [
    join(projectDir, "Assets.xcassets", "AppIcon.appiconset"),
    join(projectDir, "ios", "Runner", "Assets.xcassets", "AppIcon.appiconset"),
    join(projectDir, "app", "src", "main", "res", "mipmap-xxxhdpi"),
    join(projectDir, "app", "src", "main", "res", "mipmap-xxhdpi"),
    join(projectDir, "android", "app", "src", "main", "res", "mipmap-xxxhdpi"),
  ];
  for (const iconDir of mobileIconDirs) {
    if (!pathInside(projectDir, iconDir)) continue;
    try {
      const entries = await fs.readdir(iconDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = extname(entry.name).toLowerCase();
        if (IMAGE_EXTENSIONS.has(ext)) {
          pushCandidate(5, "mobile_icon", join(iconDir, entry.name));
          break;
        }
      }
    } catch {
      // ignore missing mobile icon dir
    }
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
  options: { userLogoRef?: string | null | undefined; maxMetadataBytes?: number | undefined } = {},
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
    ["manage.py", "manage.py", 0.8, "Django project entry point"],
    ["go.mod", "go.mod", 0.95, "Go module"],
    ["Cargo.toml", "Cargo.toml", 0.95, "Rust package manifest"],
    ["pubspec.yaml", "pubspec.yaml", 0.95, "Flutter/Dart package manifest"],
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

  // Check Java standard source layout (src/main/java or src/test/java)
  if (dirs.has("src")) {
    const [mainJava, testJava] = await Promise.all([
      safeStat(join(path, "src", "main", "java")),
      safeStat(join(path, "src", "test", "java")),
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
        if (allDeps.svelte)
          addEvidence(evidence, "svelte", pathFor("package.json"), 0.3, "Svelte dependency");
        if (allDeps.electron || allDeps["electron-builder"]) {
          addEvidence(evidence, "electron", pathFor("package.json"), 0.9, "Electron dependency");
        }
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
  const logos = hasSignals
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
