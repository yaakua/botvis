// @effect-diagnostics nodeBuiltinImport:off -- node:fs gives dirent types and bounded reads for directory scanning.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  type DiscoveredDirectoryProject,
  type DiscoveredDirectoryProjectKind,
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
  ["xcode", "*.xcodeproj", 0.95],
  ["xcode", "*.xcworkspace", 0.95],
  ["swift", "Package.swift", 0.9],
  ["cocoapods", "Podfile", 0.7],
  ["gradle", "settings.gradle*", 0.9],
  ["gradle", "build.gradle*", 0.75],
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
      const queue: Array<{ readonly dirPath: string; readonly depth: number }> = [
        { dirPath: canonicalRoot, depth: 0 },
      ];
      let queueIndex = 0;
      const visited = new Set<string>();
      const candidates: Array<DiscoveredDirectoryProject> = [];
      let rootCandidate: DiscoveredDirectoryProject | undefined;
      let scannedDirectories = 0;
      let truncated = false;

      while (queueIndex < queue.length) {
        if (scannedDirectories >= maxScannedDirs || candidates.length >= maxCandidates) {
          truncated = true;
          break;
        }

        const item = queue[queueIndex++]!;
        if (item.depth > maxDepth) continue;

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

        const detected = await detectProject(path, realPath, files, directories);
        if (detected) {
          const existingProjectId = existingByPath.get(normalizeProjectPathForComparison(realPath));
          const directoryName = fileBasename(realPath) || realPath;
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
            candidates.push(candidate);
          }
        }

        if (item.depth < maxDepth) {
          childCandidates.sort((a, b) => a.name.localeCompare(b.name));
          for (const child of childCandidates) {
            if (shouldExclude(child.name, excluded)) continue;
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
            queue.push({ dirPath: childPath, depth: item.depth + 1 });
          }
        }
      }

      if (candidates.length === 0 && rootCandidate !== undefined) {
        candidates.push(rootCandidate);
      }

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
