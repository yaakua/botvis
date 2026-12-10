// @effect-diagnostics nodeBuiltinImport:off -- node:fs gives dirent types and bounded reads for directory scanning.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  type DiscoveredDirectoryProject,
  type DiscoveredDirectoryProjectKind,
  type DiscoveredDirectorySubproject,
  ProjectDiscoveryError,
  type ProjectDiscoveryScanDirectoryInput,
  type ProjectDiscoveryScanDirectoryResult,
  type ProjectId,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { parseOriginUrlFromGitConfig } from "@t3tools/shared/git";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fileBasename, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

export const DEFAULT_EXCLUDED_DIRECTORIES: ReadonlyArray<string> = [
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

export const MIN_SCAN_DEPTH = 1;
export const MAX_SCAN_DEPTH = 3;
export const DEFAULT_SCAN_DEPTH = 1;
export const MAX_SCANNED_DIRS = 4000;
export const MAX_CANDIDATES = 400;

const MAX_PACKAGE_JSON_BYTES = 64 * 1024;
const MAX_GIT_CONFIG_BYTES = 32 * 1024;
const MAX_GIT_POINTER_BYTES = 4 * 1024;

export interface ExistingProjectRef {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
}

export interface ScanProjectDirectoryOptions {
  readonly existingProjects?: ReadonlyArray<ExistingProjectRef>;
  readonly homeDir?: string;
  readonly maxScannedDirs?: number;
  readonly maxCandidates?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function toDisplayPath(path: Path.Path, homeDir: string, fullPath: string): string {
  const relative = path.relative(homeDir, fullPath);
  if (relative === "") return "~";
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return fullPath;
  }
  return `~/${relative.replaceAll("\\", "/")}`;
}

function pathInside(path: Path.Path, root: string, target: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedTarget = path.resolve(target);
  const rootWithSep = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : `${normalizedRoot}${path.sep}`;
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

function shouldExclude(name: string, excluded: ReadonlySet<string>): boolean {
  return excluded.has(name) || (name.startsWith(".") && excluded.has(name.slice(1)));
}

function tryRealpath(filePath: string): string | undefined {
  try {
    return NodeFS.realpathSync.native(filePath);
  } catch {
    return undefined;
  }
}

function resolveExistingProjectMap(
  path: Path.Path,
  homeDir: string,
  existingProjects: ReadonlyArray<ExistingProjectRef> | undefined,
): ReadonlyMap<string, ProjectId> {
  const map = new Map<string, ProjectId>();
  for (const project of existingProjects ?? []) {
    const resolved = path.resolve(expandHomePath(project.workspaceRoot.trim(), homeDir));
    const normalizedResolved = normalizeProjectPathForComparison(resolved);
    if (!map.has(normalizedResolved)) {
      map.set(normalizedResolved, project.id);
    }
    try {
      const canonical = NodeFS.realpathSync.native(resolved);
      const normalizedCanonical = normalizeProjectPathForComparison(canonical);
      if (!map.has(normalizedCanonical)) {
        map.set(normalizedCanonical, project.id);
      }
    } catch {
      // Existing project path may no longer exist on disk; fallback to resolved path above.
    }
  }
  return map;
}

async function boundedReadText(filePath: string, maxBytes: number): Promise<string | undefined> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(filePath, "r");
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readGitRemoteUrl(
  path: Path.Path,
  projectDir: string,
  hasGitDir: boolean,
  hasGitWorktree: boolean,
): Promise<string | undefined> {
  if (!hasGitDir && !hasGitWorktree) return undefined;

  if (hasGitDir) {
    const configText = await boundedReadText(
      path.join(projectDir, ".git", "config"),
      MAX_GIT_CONFIG_BYTES,
    );
    return configText
      ? (nonEmptyString(parseOriginUrlFromGitConfig(configText)) ?? undefined)
      : undefined;
  }

  const pointerText = await boundedReadText(path.join(projectDir, ".git"), MAX_GIT_POINTER_BYTES);
  const match = pointerText ? /^gitdir:\s*(.+)$/im.exec(pointerText) : null;
  const rawGitDir = match?.[1]?.trim();
  if (!rawGitDir) return undefined;

  const gitDir = path.resolve(projectDir, rawGitDir);
  const commonDirText = await boundedReadText(
    path.join(gitDir, "commondir"),
    MAX_GIT_POINTER_BYTES,
  );
  const candidateConfigPaths = commonDirText?.trim()
    ? [path.resolve(gitDir, commonDirText.trim(), "config"), path.join(gitDir, "config")]
    : [path.join(gitDir, "config"), path.resolve(gitDir, "..", "..", "config")];

  for (const configPath of candidateConfigPaths) {
    const configText = await boundedReadText(configPath, MAX_GIT_CONFIG_BYTES);
    if (!configText) continue;
    const remote = nonEmptyString(parseOriginUrlFromGitConfig(configText));
    if (remote) return remote;
  }
  return undefined;
}

const FILE_SIGNALS: ReadonlyArray<
  readonly [marker: string, pattern: string, weight: number, isMonorepo?: boolean]
> = [
  ["node", "package.json", 0.8],
  ["typescript", "tsconfig.json", 0.2],
  ["next", "next.config.*", 0.9],
  ["astro", "astro.config.*", 0.9],
  ["vite", "vite.config.*", 0.75],
  ["nuxt", "nuxt.config.*", 0.85],
  ["svelte", "svelte.config.*", 0.8],
  ["electron", "electron-builder.*", 0.9],
  ["capacitor", "capacitor.config.*", 0.85],
  ["tauri", "tauri.conf.json", 0.9],
  ["wails", "wails.json", 0.9],
  ["xcode", "*.xcodeproj", 0.95],
  ["xcode", "*.xcworkspace", 0.95],
  ["xcode", "Project.swift", 0.85],
  ["swift", "Package.swift", 0.9],
  ["cocoapods", "Podfile", 0.7],
  ["gradle", "settings.gradle*", 0.9],
  ["gradle", "build.gradle*", 0.75],
  ["harmonyos", "oh-package.json5", 0.9],
  ["harmonyos", "build-profile.json5", 0.85],
  ["java", "pom.xml", 0.9],
  ["python", "pyproject.toml", 0.9],
  ["python", "requirements.txt", 0.65],
  ["django", "manage.py", 0.8],
  ["go", "go.mod", 0.95],
  ["rust", "Cargo.toml", 0.95],
  ["flutter", "pubspec.yaml", 0.95],
  ["docker", "Dockerfile", 0.65],
  ["docker-compose", "docker-compose.yml", 0.7],
  ["docker-compose", "docker-compose.yaml", 0.7],
  ["docker-compose", "compose.yml", 0.7],
  ["helm", "Chart.yaml", 0.85],
  ["monorepo", "pnpm-workspace.yaml", 0.85, true],
  ["monorepo", "turbo.json", 0.7, true],
  ["monorepo", "nx.json", 0.75, true],
  ["monorepo", "lerna.json", 0.75, true],
];

const SUBPROJECT_ROLE_NAMES = new Set<string>([
  "ios",
  "android",
  "macos",
  "windows",
  "linux",
  "desktop",
  "mobile",
  "watchos",
  "tvos",
  "visionos",
  "harmony",
  "harmonyos",
  "ohos",
  "flutter",
  "rn",
  "react-native",
  "expo",
  "capacitor",
  "electron",
  "tauri",
  "wails",
  "miniprogram",
  "wechat",
  "mp",
  "h5",
  "pwa",
  "extension",
  "chrome-extension",
  "browser-extension",
  "cli",
  "sdk",
  "web",
  "app",
  "client",
  "frontend",
  "fe",
  "ui",
  "admin",
  "dashboard",
  "portal",
  "site",
  "landing",
  "docs",
  "server",
  "backend",
  "be",
  "api",
  "worker",
  "workers",
  "gateway",
  "relay",
  "shared",
  "common",
  "core",
  "contracts",
  "proto",
  "infra",
  "deploy",
  "k8s",
]);

const SUBPROJECT_ROLE_QUALIFIERS = new Set<string>([
  "app",
  "client",
  "native",
  "project",
  "repo",
  "service",
  "src",
  "code",
]);

const GENERIC_COLLECTION_DIR_NAMES = new Set<string>([
  "workspace",
  "workspaces",
  "projects",
  "repos",
  "repositories",
  "code",
  "src",
  "dev",
  "github",
  "gitlab",
  "bitbucket",
  "apps",
  "services",
  "packages",
  "modules",
  "libs",
  "libraries",
  "tools",
  "demos",
  "examples",
  "samples",
  "sandbox",
  "playground",
  "archive",
  "mobile-apps",
  "web-apps",
  "desktop-apps",
  "my-apps",
  "work",
  "personal",
  "clients",
]);

const MAX_XCODEGEN_BYTES = 8 * 1024;

function isGenericCollectionDirName(name: string): boolean {
  return GENERIC_COLLECTION_DIR_NAMES.has(name.trim().toLowerCase());
}

function isSubprojectRoleName(childName: string, parentName: string): boolean {
  const lower = childName.trim().toLowerCase();
  if (lower.length === 0) return false;
  if (SUBPROJECT_ROLE_NAMES.has(lower)) return true;

  const parentLower = parentName.trim().toLowerCase();
  if (parentLower.length > 0) {
    for (const sep of ["-", "_", "."]) {
      if (lower.startsWith(`${parentLower}${sep}`)) {
        const suffix = lower.slice(parentLower.length + 1);
        if (SUBPROJECT_ROLE_NAMES.has(suffix)) return true;
      }
      if (lower.endsWith(`${sep}${parentLower}`)) {
        const prefix = lower.slice(0, lower.length - parentLower.length - 1);
        if (SUBPROJECT_ROLE_NAMES.has(prefix)) return true;
      }
    }
  }

  const parts = lower.split(/[-_.]+/).filter((part) => part.length > 0);
  if (parts.length === 2) {
    const [first, second] = parts as [string, string];
    if (
      (SUBPROJECT_ROLE_NAMES.has(first) &&
        (SUBPROJECT_ROLE_NAMES.has(second) || SUBPROJECT_ROLE_QUALIFIERS.has(second))) ||
      (SUBPROJECT_ROLE_NAMES.has(second) && SUBPROJECT_ROLE_QUALIFIERS.has(first))
    ) {
      return true;
    }
  }

  return false;
}

function isStrictAncestor(path: Path.Path, ancestor: string, descendant: string): boolean {
  const normalizedAncestor = path.resolve(ancestor);
  const normalizedDescendant = path.resolve(descendant);
  if (normalizedAncestor === normalizedDescendant) return false;
  const prefix = normalizedAncestor.endsWith(path.sep)
    ? normalizedAncestor
    : `${normalizedAncestor}${path.sep}`;
  return normalizedDescendant.startsWith(prefix);
}

function buildSubprojectSuggestedTitle(
  path: Path.Path,
  parentPath: string,
  parentTitle: string,
  childPath: string,
  childDirName: string,
): string {
  const rel = path.relative(parentPath, childPath).replaceAll("\\", "/");
  const relDisplay = rel.length > 0 ? rel : childDirName;
  const lowerParent = parentTitle.toLowerCase();
  const lowerChild = childDirName.toLowerCase();
  if (
    lowerChild.startsWith(`${lowerParent}-`) ||
    lowerChild.startsWith(`${lowerParent}_`) ||
    lowerChild.startsWith(`${lowerParent}.`)
  ) {
    return childDirName;
  }
  return `${parentTitle} / ${relDisplay}`;
}

function toSubprojectRecord(
  path: Path.Path,
  parentPath: string,
  parentTitle: string,
  child: DiscoveredDirectoryProject,
): DiscoveredDirectorySubproject {
  const directoryName = child.directoryName ?? (fileBasename(child.path) || child.suggestedTitle);
  return {
    path: child.path,
    displayPath: child.displayPath,
    suggestedTitle: buildSubprojectSuggestedTitle(
      path,
      parentPath,
      parentTitle,
      child.path,
      directoryName,
    ),
    directoryName,
    ...(child.packageName ? { packageName: child.packageName } : {}),
    kind: child.kind,
    markers: [...child.markers],
    confidence: child.confidence,
    ...(child.gitRemoteUrl ? { gitRemoteUrl: child.gitRemoteUrl } : {}),
    alreadyAdded: child.alreadyAdded,
    ...(child.existingProjectId ? { existingProjectId: child.existingProjectId } : {}),
  };
}

function sortSubprojects(
  subprojects: ReadonlyArray<DiscoveredDirectorySubproject>,
): Array<DiscoveredDirectorySubproject> {
  return [...subprojects].sort((a, b) => {
    if (a.alreadyAdded !== b.alreadyAdded) return a.alreadyAdded ? 1 : -1;
    const titleDiff = a.suggestedTitle.localeCompare(b.suggestedTitle);
    if (titleDiff !== 0) return titleDiff;
    return a.path.localeCompare(b.path);
  });
}

function collectMultiPlatformMarkers(
  children: ReadonlyArray<DiscoveredDirectoryProject>,
): Array<string> {
  const markers: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    markers.push(trimmed);
  };

  const childNames = children
    .map((child) => child.directoryName ?? fileBasename(child.path))
    .filter((name) => name.length > 0)
    .sort((a, b) => a.localeCompare(b));
  for (const name of childNames) {
    add(name.toLowerCase());
  }
  for (const child of children) {
    for (const marker of child.markers) {
      add(marker);
    }
  }
  return markers;
}

interface RawDiscoveredEntry {
  readonly candidate: DiscoveredDirectoryProject;
  readonly peekOnly: boolean;
}

function shouldSynthesizeMultiPlatformParent(
  parentName: string,
  entries: ReadonlyArray<RawDiscoveredEntry>,
): boolean {
  if (entries.length < 2) return false;
  if (isGenericCollectionDirName(parentName)) return false;
  const roleMatches = entries.filter((entry) =>
    isSubprojectRoleName(
      entry.candidate.directoryName ?? fileBasename(entry.candidate.path),
      parentName,
    ),
  ).length;
  return roleMatches >= 2 && roleMatches >= Math.ceil(entries.length * 0.67);
}

function organizeDiscoveredCandidates(input: {
  readonly path: Path.Path;
  readonly canonicalRoot: string;
  readonly homeDir: string;
  readonly existingByPath: ReadonlyMap<string, ProjectId>;
  readonly rawCandidates: ReadonlyArray<RawDiscoveredEntry>;
  readonly rootCandidate: DiscoveredDirectoryProject | undefined;
}): Array<DiscoveredDirectoryProject> {
  const { path, canonicalRoot, homeDir, existingByPath, rawCandidates, rootCandidate } = input;

  // Step 1: Separate top-level detected candidates from descendants of already-detected ancestors.
  const sortedByPathLen = [...rawCandidates].sort(
    (a, b) => a.candidate.path.length - b.candidate.path.length,
  );
  const topLevelEntries: Array<RawDiscoveredEntry> = [];
  const childrenByTopParent = new Map<string, Array<DiscoveredDirectoryProject>>();

  for (const entry of sortedByPathLen) {
    // Check if there is any already-detected strict ancestor (top-level or nested).
    const ancestors = sortedByPathLen.filter(
      (other) =>
        other.candidate.path !== entry.candidate.path &&
        isStrictAncestor(path, other.candidate.path, entry.candidate.path),
    );
    if (ancestors.length === 0) {
      topLevelEntries.push(entry);
      continue;
    }
    // Only attach direct-most subprojects (whose immediate detected ancestor is top-level).
    const nearestAncestor = ancestors[ancestors.length - 1]!;
    const isNearestTopLevel = topLevelEntries.some(
      (top) => top.candidate.path === nearestAncestor.candidate.path,
    );
    if (isNearestTopLevel) {
      const list = childrenByTopParent.get(nearestAncestor.candidate.path);
      if (list) list.push(entry.candidate);
      else childrenByTopParent.set(nearestAncestor.candidate.path, [entry.candidate]);
    }
  }

  const withAttachedChildren: Array<RawDiscoveredEntry> = topLevelEntries.map((entry) => {
    const attached = childrenByTopParent.get(entry.candidate.path);
    if (!attached || attached.length === 0) return entry;
    const parentTitle =
      entry.candidate.directoryName ??
      (fileBasename(entry.candidate.path) || entry.candidate.suggestedTitle);
    const subprojects = sortSubprojects(
      attached.map((child) => toSubprojectRecord(path, entry.candidate.path, parentTitle, child)),
    );
    return {
      peekOnly: entry.peekOnly,
      candidate: {
        ...entry.candidate,
        subprojects,
      },
    };
  });

  // Step 2: Group remaining sibling top-level entries by parent directory to synthesize
  // multi-platform umbrella projects (e.g. `my-app/ios` + `my-app/android` -> `my-app`).
  const byParentDir = new Map<string, Array<RawDiscoveredEntry>>();
  for (const entry of withAttachedChildren) {
    const parentDir = path.dirname(entry.candidate.path);
    const group = byParentDir.get(parentDir);
    if (group) group.push(entry);
    else byParentDir.set(parentDir, [entry]);
  }

  const finalCandidates: Array<DiscoveredDirectoryProject> = [];
  for (const [parentDir, entries] of byParentDir) {
    const parentName = fileBasename(parentDir) || parentDir;
    const isRootGroup = path.resolve(parentDir) === path.resolve(canonicalRoot);
    const canSynthesizeRoot = isRootGroup && byParentDir.size === 1 && rootCandidate === undefined;

    if (
      (!isRootGroup || canSynthesizeRoot) &&
      shouldSynthesizeMultiPlatformParent(parentName, entries)
    ) {
      const existingProjectId = existingByPath.get(normalizeProjectPathForComparison(parentDir));
      const childCandidates = entries.map((entry) => entry.candidate);
      const subprojects = sortSubprojects(
        childCandidates.map((child) => toSubprojectRecord(path, parentDir, parentName, child)),
      );
      const maxConfidence = childCandidates.reduce(
        (acc, child) => Math.max(acc, child.confidence),
        0,
      );
      finalCandidates.push({
        path: parentDir,
        displayPath: toDisplayPath(path, homeDir, parentDir),
        suggestedTitle: parentName,
        directoryName: parentName,
        kind: "multi-platform",
        markers: collectMultiPlatformMarkers(childCandidates),
        confidence: maxConfidence,
        alreadyAdded: existingProjectId !== undefined,
        ...(existingProjectId ? { existingProjectId } : {}),
        subprojects,
      });
      continue;
    }

    // Not synthesized as a multi-platform parent: keep only regular (non-peekOnly) candidates.
    for (const entry of entries) {
      if (!entry.peekOnly) {
        finalCandidates.push(entry.candidate);
      }
    }
  }

  // Step 3: Handle rootCandidate (depth 0).
  if (rootCandidate !== undefined) {
    if (finalCandidates.length === 0) {
      finalCandidates.push(rootCandidate);
    } else if (
      finalCandidates.every(
        (candidate) => path.resolve(path.dirname(candidate.path)) === path.resolve(canonicalRoot),
      ) &&
      shouldSynthesizeMultiPlatformParent(
        rootCandidate.directoryName ?? fileBasename(canonicalRoot),
        finalCandidates.map((candidate) => ({ candidate, peekOnly: false })),
      )
    ) {
      const parentTitle =
        rootCandidate.directoryName ??
        (fileBasename(rootCandidate.path) || rootCandidate.suggestedTitle);
      const subprojects = sortSubprojects(
        finalCandidates.map((child) =>
          toSubprojectRecord(path, rootCandidate.path, parentTitle, child),
        ),
      );
      return [
        {
          ...rootCandidate,
          subprojects,
        },
      ];
    }
  }

  return finalCandidates;
}

const PACKAGE_MANIFEST_FILES = [
  "package.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "pubspec.yaml",
  "Package.swift",
  "pom.xml",
] as const;

function matchesEntryPattern(
  pattern: string,
  files: ReadonlySet<string>,
  directories: ReadonlySet<string>,
): boolean {
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1);
    for (const name of files) {
      if (name.startsWith(prefix)) return true;
    }
    return false;
  }
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    for (const name of files) {
      if (name.startsWith(prefix)) return true;
    }
    return false;
  }
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    for (const name of files) {
      if (name.endsWith(suffix)) return true;
    }
    for (const name of directories) {
      if (name.endsWith(suffix)) return true;
    }
    return false;
  }
  return files.has(pattern) || directories.has(pattern);
}

interface DetectedProject {
  readonly kind: DiscoveredDirectoryProjectKind;
  readonly markers: ReadonlyArray<string>;
  readonly confidence: number;
  readonly packageName: string | undefined;
  readonly gitRemoteUrl: string | undefined;
}

async function detectProject(
  path: Path.Path,
  dirPath: string,
  files: ReadonlySet<string>,
  directories: ReadonlySet<string>,
): Promise<DetectedProject | undefined> {
  const markers = new Set<string>();
  let totalWeight = 0;
  let hasGitDir = false;
  let hasGitWorktree = false;
  let isMonorepo = false;
  let packageName: string | undefined;

  if (directories.has(".git")) {
    hasGitDir = true;
    markers.add("git");
    totalWeight += 0.75;
  } else if (files.has(".git")) {
    hasGitWorktree = true;
    markers.add("git-worktree");
    totalWeight += 0.75;
  }

  for (const [marker, pattern, weight, mono] of FILE_SIGNALS) {
    if (!matchesEntryPattern(pattern, files, directories)) continue;
    markers.add(marker);
    totalWeight += weight;
    if (mono) isMonorepo = true;
  }

  for (const name of files) {
    if (name.endsWith(".tf")) {
      markers.add("terraform");
      totalWeight += 0.85;
      break;
    }
  }

  if (files.has("project.yml")) {
    const content = await boundedReadText(path.join(dirPath, "project.yml"), MAX_XCODEGEN_BYTES);
    if (
      content &&
      /^\s*(?:targets|deploymentTarget|bundleIdPrefix|xcodeVersion)\s*:/m.test(content)
    ) {
      markers.add("xcodegen");
      totalWeight += 0.9;
    }
  }

  if (files.has("package.json")) {
    const content = await boundedReadText(
      path.join(dirPath, "package.json"),
      MAX_PACKAGE_JSON_BYTES,
    );
    if (content) {
      try {
        const parsed: unknown = JSON.parse(content);
        if (isRecord(parsed)) {
          packageName = nonEmptyString(parsed.name);
          if (parsed.workspaces) {
            isMonorepo = true;
            markers.add("monorepo");
            totalWeight += 0.85;
          }
          const deps: Record<string, unknown> = {
            ...(isRecord(parsed.dependencies) ? parsed.dependencies : {}),
            ...(isRecord(parsed.devDependencies) ? parsed.devDependencies : {}),
          };
          if (deps.typescript) {
            if (!markers.has("typescript")) totalWeight += 0.2;
            markers.add("typescript");
          }
          if (deps.next) {
            markers.add("next");
            totalWeight += 0.35;
          }
          if (deps.vite) {
            markers.add("vite");
            totalWeight += 0.3;
          }
          if (deps.react) {
            markers.add("react");
            totalWeight += 0.2;
          }
          if (deps.astro) {
            markers.add("astro");
            totalWeight += 0.35;
          }
          if (deps.nuxt) {
            markers.add("nuxt");
            totalWeight += 0.35;
          }
          if (deps.svelte) {
            markers.add("svelte");
            totalWeight += 0.3;
          }
          if (deps.electron || deps["electron-builder"]) {
            markers.add("electron");
            totalWeight += 0.9;
          }
          if (deps.expo) {
            markers.add("expo");
            totalWeight += 0.85;
          }
          if (deps["react-native"]) {
            markers.add("react-native");
            totalWeight += 0.85;
          }
        }
      } catch {
        // Ignore unparseable package.json; presence of the manifest already scored.
      }
    }
  }

  if (markers.size === 0) return undefined;

  const hasPackageManifest = PACKAGE_MANIFEST_FILES.some((fileName) => files.has(fileName));
  const kind: DiscoveredDirectoryProjectKind = isMonorepo
    ? "monorepo"
    : hasGitWorktree
      ? "git-worktree"
      : hasGitDir
        ? "git"
        : hasPackageManifest
          ? "package"
          : "project";

  const confidence = Math.min(1, Number((totalWeight / 1.5).toFixed(2)));
  const gitRemoteUrl = await readGitRemoteUrl(path, dirPath, hasGitDir, hasGitWorktree);

  return {
    kind,
    markers: [...markers],
    confidence,
    packageName,
    gitRemoteUrl,
  };
}

export const scanProjectDirectory = Effect.fn("ProjectDirectoryScanner.scanDirectory")(function* (
  input: ProjectDiscoveryScanDirectoryInput,
  options?: ScanProjectDirectoryOptions,
): Effect.fn.Return<ProjectDiscoveryScanDirectoryResult, ProjectDiscoveryError, Path.Path> {
  const path = yield* Path.Path;
  const resolvedHomeDir = options?.homeDir
    ? path.resolve(options.homeDir)
    : path.resolve(yield* HostProcess.HomeDirectory);
  const homeDir = tryRealpath(resolvedHomeDir) ?? resolvedHomeDir;
  const maxScannedDirs = options?.maxScannedDirs ?? MAX_SCANNED_DIRS;
  const maxCandidates = options?.maxCandidates ?? MAX_CANDIDATES;

  const expandedRoot = path.resolve(expandHomePath(input.rootPath.trim(), homeDir));

  const canonicalRoot = yield* Effect.tryPromise({
    try: async () => {
      const real = await NodeFSP.realpath(expandedRoot);
      const stat = await NodeFSP.stat(real);
      if (!stat.isDirectory()) {
        throw new Error(`Path '${input.rootPath}' is not a directory.`);
      }
      return real;
    },
    catch: (cause) =>
      new ProjectDiscoveryError({
        message:
          cause instanceof Error && cause.message.includes("not a directory")
            ? cause.message
            : `Directory '${input.rootPath}' does not exist or is not accessible.`,
        cause,
      }),
  });

  const rawDepth = input.maxDepth;
  const maxDepth =
    rawDepth === undefined || !Number.isFinite(rawDepth)
      ? DEFAULT_SCAN_DEPTH
      : Math.min(MAX_SCAN_DEPTH, Math.max(MIN_SCAN_DEPTH, Math.floor(rawDepth)));

  const excluded = new Set<string>([
    ...DEFAULT_EXCLUDED_DIRECTORIES,
    ...(input.excludeDirectories ?? []),
  ]);
  const existingByPath = resolveExistingProjectMap(path, homeDir, options?.existingProjects);

  const result = yield* Effect.tryPromise({
    try: async (): Promise<ProjectDiscoveryScanDirectoryResult> => {
      const queue: Array<{
        readonly dirPath: string;
        readonly depth: number;
        readonly peekOnly: boolean;
      }> = [{ dirPath: canonicalRoot, depth: 0, peekOnly: false }];
      let queueIndex = 0;
      const visited = new Set<string>();
      const rawCandidates: Array<RawDiscoveredEntry> = [];
      let rootCandidate: DiscoveredDirectoryProject | undefined;
      let scannedDirectories = 0;
      let truncated = false;

      while (queueIndex < queue.length) {
        if (scannedDirectories >= maxScannedDirs || rawCandidates.length >= maxCandidates) {
          truncated = true;
          break;
        }

        const item = queue[queueIndex++]!;
        if (item.depth > maxDepth && !item.peekOnly) continue;

        let realPath: string;
        try {
          realPath = await NodeFSP.realpath(item.dirPath);
        } catch {
          continue;
        }

        if (!pathInside(path, canonicalRoot, realPath) || visited.has(realPath)) {
          continue;
        }
        visited.add(realPath);

        let dirents: Array<NodeFS.Dirent>;
        try {
          dirents = await NodeFSP.readdir(realPath, { withFileTypes: true });
        } catch {
          continue;
        }

        scannedDirectories += 1;

        const files = new Set<string>();
        const directories = new Set<string>();
        const childCandidates: Array<{ readonly name: string; readonly isSymlink: boolean }> = [];

        for (const entry of dirents) {
          if (entry.isDirectory()) {
            directories.add(entry.name);
            childCandidates.push({ name: entry.name, isSymlink: false });
          } else if (entry.isSymbolicLink()) {
            childCandidates.push({ name: entry.name, isSymlink: true });
          } else if (entry.isFile()) {
            files.add(entry.name);
          }
        }

        const directoryName = fileBasename(realPath) || realPath;
        const detected = await detectProject(path, realPath, files, directories);
        if (detected) {
          const existingProjectId = existingByPath.get(normalizeProjectPathForComparison(realPath));
          const candidate: DiscoveredDirectoryProject = {
            path: realPath,
            displayPath: toDisplayPath(path, homeDir, realPath),
            suggestedTitle: directoryName,
            directoryName,
            ...(detected.packageName ? { packageName: detected.packageName } : {}),
            kind: detected.kind,
            markers: [...detected.markers],
            confidence: detected.confidence,
            ...(detected.gitRemoteUrl ? { gitRemoteUrl: detected.gitRemoteUrl } : {}),
            alreadyAdded: existingProjectId !== undefined,
            ...(existingProjectId ? { existingProjectId } : {}),
          };
          if (item.depth === 0) {
            rootCandidate = candidate;
          } else {
            rawCandidates.push({ candidate, peekOnly: item.peekOnly });
          }
        }

        const shouldTraverseChildren = !item.peekOnly && item.depth < maxDepth;
        const rolePeekChildren =
          !shouldTraverseChildren &&
          !item.peekOnly &&
          item.depth === maxDepth &&
          item.depth > 0 &&
          !isGenericCollectionDirName(directoryName)
            ? childCandidates.filter(
                (child) =>
                  !shouldExclude(child.name, excluded) &&
                  isSubprojectRoleName(child.name, directoryName),
              )
            : [];
        const childrenToEnqueue = shouldTraverseChildren
          ? childCandidates
          : rolePeekChildren.length >= 2
            ? rolePeekChildren
            : [];

        if (childrenToEnqueue.length > 0) {
          const isPeekTraversal = !shouldTraverseChildren;
          const sortedChildren = [...childrenToEnqueue].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
          for (const child of sortedChildren) {
            if (shouldExclude(child.name, excluded)) continue;
            if (child.name.endsWith(".xcodeproj") || child.name.endsWith(".xcworkspace")) continue;
            const childPath = path.join(realPath, child.name);
            if (child.isSymlink) {
              try {
                const linkTarget = await NodeFSP.realpath(childPath);
                if (!pathInside(path, canonicalRoot, linkTarget)) continue;
                const linkStat = await NodeFSP.stat(linkTarget);
                if (!linkStat.isDirectory()) continue;
              } catch {
                continue;
              }
            }
            queue.push({
              dirPath: childPath,
              depth: item.depth + 1,
              peekOnly: isPeekTraversal,
            });
          }
        }
      }

      const candidates = organizeDiscoveredCandidates({
        path,
        canonicalRoot,
        homeDir,
        existingByPath,
        rawCandidates,
        rootCandidate,
      });

      candidates.sort((a, b) => {
        if (a.alreadyAdded !== b.alreadyAdded) return a.alreadyAdded ? 1 : -1;
        if (a.confidence !== b.confidence) return b.confidence - a.confidence;
        const titleDiff = a.suggestedTitle.localeCompare(b.suggestedTitle);
        if (titleDiff !== 0) return titleDiff;
        return a.path.localeCompare(b.path);
      });

      return {
        rootPath: canonicalRoot,
        scannedDirectories,
        truncated,
        candidates,
      };
    },
    catch: (cause) =>
      new ProjectDiscoveryError({
        message: `Failed to scan directory '${input.rootPath}'.`,
        cause,
      }),
  });

  return result;
});
