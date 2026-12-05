// @effect-diagnostics nodeBuiltinImport:off -- node:sqlite and node:fs read external tool databases read-only.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import {
  type DiscoveredExternalProject,
  type ExternalProjectSource,
  type ProjectDiscoveryDiscoverExternalInput,
  type ProjectDiscoveryDiscoverExternalResult,
  type ProjectId,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  fileBasename,
  isAbsolutePath,
  normalizeProjectPathForComparison,
} from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

const ALL_SOURCES: ReadonlyArray<ExternalProjectSource> = [
  "t3code",
  "upcomputer",
  "paseo",
  "orca",
  "codex",
  "claudeCode",
  "opencode",
  "botvais",
  "vscode",
  "cursor",
];

const SOURCE_PRIORITY = new Map<ExternalProjectSource, number>(
  ALL_SOURCES.map((source, index) => [source, index]),
);

const PRIMARY_SOURCES = new Set<ExternalProjectSource>([
  "t3code",
  "upcomputer",
  "paseo",
  "orca",
  "codex",
  "claudeCode",
  "opencode",
  "botvais",
]);

const CODEX_STATE_DB_PATTERN = /^state_(\d+)\.sqlite$/;
const CODEX_SAVED_ROOTS_PREFIX = "electron-owner-value:electron-saved-workspace-roots:";

export interface ExistingExternalProjectRef {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
}

export interface DiscoverExternalProjectsOptions {
  readonly existingProjects?: ReadonlyArray<ExistingExternalProjectRef>;
  readonly homeDir?: string;
  readonly appDataDir?: string;
  readonly xdgDataHome?: string;
  readonly paseoHome?: string;
  readonly excludeStateDir?: string;
  readonly tempDirs?: ReadonlyArray<string>;
}

interface RawExternalCandidate {
  readonly source: ExternalProjectSource;
  readonly path: string;
  readonly title?: string | undefined;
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

function isRootDirectory(value: string): boolean {
  return value === "/" || value === "\\" || /^[a-zA-Z]:[\\/]?$/.test(value);
}

function tryRealpath(filePath: string): string | undefined {
  try {
    return NodeFS.realpathSync.native(filePath);
  } catch {
    return undefined;
  }
}

function isDirectoryOnDisk(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function hasGitMarker(path: Path.Path, dirPath: string): boolean {
  try {
    return NodeFS.existsSync(path.join(dirPath, ".git"));
  } catch {
    return false;
  }
}

function pathInside(path: Path.Path, root: string, target: string): boolean {
  const normalizedRoot = normalizeProjectPathForComparison(path.resolve(root));
  const normalizedTarget = normalizeProjectPathForComparison(path.resolve(target));
  const separator = normalizedRoot.includes("\\") ? "\\" : "/";
  const rootWithSep = normalizedRoot.endsWith(separator)
    ? normalizedRoot
    : `${normalizedRoot}${separator}`;
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootWithSep);
}

function readJsonFile(filePath: string): unknown {
  try {
    if (!NodeFS.existsSync(filePath)) return undefined;
    const raw = NodeFS.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function querySqliteReadOnly<T>(
  dbPath: string,
  run: (db: NodeSqlite.DatabaseSync) => T,
): T | undefined {
  if (!NodeFS.existsSync(dbPath)) return undefined;
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;");
    return run(db);
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on already broken handles.
    }
  }
}

function buildExcludedPathSet(
  path: Path.Path,
  rawPaths: ReadonlyArray<string | undefined>,
): ReadonlySet<string> {
  const set = new Set<string>();
  for (const raw of rawPaths) {
    if (!raw) continue;
    const resolved = path.resolve(raw);
    set.add(normalizeProjectPathForComparison(resolved));
    const canonical = tryRealpath(resolved);
    if (canonical) {
      set.add(normalizeProjectPathForComparison(canonical));
    }
  }
  return set;
}

function resolveExistingProjectMap(
  path: Path.Path,
  homeDir: string,
  existingProjects: ReadonlyArray<ExistingExternalProjectRef> | undefined,
): ReadonlyMap<string, ProjectId> {
  const map = new Map<string, ProjectId>();
  for (const project of existingProjects ?? []) {
    const resolved = path.resolve(expandHomePath(project.workspaceRoot.trim(), homeDir));
    const normalizedResolved = normalizeProjectPathForComparison(resolved);
    if (!map.has(normalizedResolved)) {
      map.set(normalizedResolved, project.id);
    }
    const canonical = tryRealpath(resolved);
    if (canonical) {
      const normalizedCanonical = normalizeProjectPathForComparison(canonical);
      if (!map.has(normalizedCanonical)) {
        map.set(normalizedCanonical, project.id);
      }
    }
  }
  return map;
}

function defaultAppDataDir(
  path: Path.Path,
  homeDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string {
  if (platform === "darwin") {
    return path.join(homeDir, "Library", "Application Support");
  }
  if (platform === "win32") {
    return nonEmptyString(env.APPDATA) ?? path.join(homeDir, "AppData", "Roaming");
  }
  return nonEmptyString(env.XDG_CONFIG_HOME) ?? path.join(homeDir, ".config");
}

function readT3ProjectionProjects(
  path: Path.Path,
  source: "t3code" | "upcomputer",
  stateDir: string,
  excludedStateDirs: ReadonlySet<string>,
): ReadonlyArray<RawExternalCandidate> {
  const normalizedDir = normalizeProjectPathForComparison(path.resolve(stateDir));
  const canonicalDir = tryRealpath(stateDir);
  if (
    excludedStateDirs.has(normalizedDir) ||
    (canonicalDir !== undefined &&
      excludedStateDirs.has(normalizeProjectPathForComparison(canonicalDir)))
  ) {
    return [];
  }

  for (const dbName of ["statev2.sqlite", "state.sqlite"]) {
    const dbPath = path.join(stateDir, dbName);
    const rows = querySqliteReadOnly(dbPath, (db) =>
      db
        .prepare("SELECT title, workspace_root FROM projection_projects WHERE deleted_at IS NULL")
        .all(),
    );
    if (rows === undefined) continue;
    const results: Array<RawExternalCandidate> = [];
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const workspaceRoot = nonEmptyString(row.workspace_root);
      if (!workspaceRoot) continue;
      results.push({
        source,
        path: workspaceRoot,
        title: nonEmptyString(row.title),
      });
    }
    return results;
  }

  return [];
}

function readPaseoProjects(
  path: Path.Path,
  paseoHome: string,
): ReadonlyArray<RawExternalCandidate> {
  const parsed = readJsonFile(path.join(paseoHome, "projects", "projects.json"));
  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.projects)
      ? parsed.projects
      : undefined;
  if (!list) return [];

  const results: Array<RawExternalCandidate> = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    if (item.archivedAt !== null && item.archivedAt !== undefined) continue;
    const rootPath = nonEmptyString(item.rootPath);
    if (!rootPath) continue;
    results.push({
      source: "paseo",
      path: rootPath,
      title: nonEmptyString(item.customName) ?? nonEmptyString(item.displayName),
    });
  }
  return results;
}

function readOrcaProjects(
  path: Path.Path,
  appDataDir: string,
): ReadonlyArray<RawExternalCandidate> {
  const orcaDir = path.join(appDataDir, "orca");
  const indexDoc = readJsonFile(path.join(orcaDir, "orca-profile-index.json"));
  const profileIds = new Set<string>();

  if (isRecord(indexDoc) && Array.isArray(indexDoc.profiles)) {
    for (const profile of indexDoc.profiles) {
      if (!isRecord(profile)) continue;
      const id = nonEmptyString(profile.id);
      if (id) profileIds.add(id);
    }
  }
  if (profileIds.size === 0) {
    profileIds.add("local-default");
  }

  const results: Array<RawExternalCandidate> = [];
  for (const profileId of profileIds) {
    const dbPath = path.join(orcaDir, "profiles", profileId, "profile-state.db");
    const docs = querySqliteReadOnly(dbPath, (db) =>
      db
        .prepare(
          "SELECT domain, payload FROM profile_state_documents WHERE domain IN ('repos', 'projectHostSetups', 'projects')",
        )
        .all(),
    );
    if (!docs) continue;

    const byDomain = new Map<string, unknown>();
    for (const row of docs) {
      if (!isRecord(row)) continue;
      const domain = nonEmptyString(row.domain);
      const payload = nonEmptyString(row.payload);
      if (!domain || !payload) continue;
      try {
        byDomain.set(domain, JSON.parse(payload) as unknown);
      } catch {
        // Ignore malformed domain JSON.
      }
    }

    const customNameByRepoId = new Map<string, string>();
    const customNameByProjectId = new Map<string, string>();
    const projectsDoc = byDomain.get("projects");
    if (Array.isArray(projectsDoc)) {
      for (const project of projectsDoc) {
        if (!isRecord(project)) continue;
        const displayName = nonEmptyString(project.displayName);
        if (!displayName) continue;
        const projectId = nonEmptyString(project.id);
        if (projectId) customNameByProjectId.set(projectId, displayName);
        if (Array.isArray(project.sourceRepoIds)) {
          for (const repoId of project.sourceRepoIds) {
            const id = nonEmptyString(repoId);
            if (id && !customNameByRepoId.has(id)) {
              customNameByRepoId.set(id, displayName);
            }
          }
        }
      }
    }

    const reposDoc = byDomain.get("repos");
    if (Array.isArray(reposDoc)) {
      for (const repo of reposDoc) {
        if (!isRecord(repo)) continue;
        const repoPath = nonEmptyString(repo.path);
        if (!repoPath) continue;
        const repoId = nonEmptyString(repo.id);
        const title =
          (repoId ? customNameByRepoId.get(repoId) : undefined) ?? nonEmptyString(repo.displayName);
        results.push({ source: "orca", path: repoPath, title });
      }
    }

    const setupsDoc = byDomain.get("projectHostSetups");
    if (Array.isArray(setupsDoc)) {
      for (const setup of setupsDoc) {
        if (!isRecord(setup)) continue;
        if (setup.hostId !== "local") continue;
        const setupPath = nonEmptyString(setup.path);
        if (!setupPath) continue;
        const projectId = nonEmptyString(setup.projectId);
        const repoId = nonEmptyString(setup.repoId);
        const title =
          (projectId ? customNameByProjectId.get(projectId) : undefined) ??
          (repoId ? customNameByRepoId.get(repoId) : undefined) ??
          nonEmptyString(setup.displayName);
        results.push({ source: "orca", path: setupPath, title });
      }
    }
  }

  return results;
}

function readCodexProjects(path: Path.Path, homeDir: string): ReadonlyArray<RawExternalCandidate> {
  const codexDir = path.join(homeDir, ".codex");
  const results: Array<RawExternalCandidate> = [];

  try {
    const entries = NodeFS.readdirSync(codexDir);
    const stateDbs = entries
      .map((name) => {
        const match = CODEX_STATE_DB_PATTERN.exec(name);
        return match ? { name, version: Number.parseInt(match[1]!, 10) } : undefined;
      })
      .filter(
        (entry): entry is { readonly name: string; readonly version: number } =>
          entry !== undefined && Number.isFinite(entry.version),
      )
      .sort((a, b) => b.version - a.version);

    for (const candidateDb of stateDbs) {
      const rows = querySqliteReadOnly(path.join(codexDir, candidateDb.name), (db) =>
        db
          .prepare(
            "SELECT p.name AS name, r.path AS path FROM projects p JOIN project_roots r ON r.project_id = p.id ORDER BY p.position, r.position",
          )
          .all(),
      );
      if (rows === undefined) continue;
      for (const row of rows) {
        if (!isRecord(row)) continue;
        const rootPath = nonEmptyString(row.path);
        if (!rootPath) continue;
        results.push({
          source: "codex",
          path: rootPath,
          title: nonEmptyString(row.name),
        });
      }
      break;
    }
  } catch {
    // Missing or unreadable ~/.codex directory; continue to fallback check.
  }

  const globalState = readJsonFile(path.join(codexDir, ".codex-global-state.json"));
  if (isRecord(globalState)) {
    const localProjects = globalState["local-projects"];
    if (isRecord(localProjects)) {
      for (const entry of Object.values(localProjects)) {
        if (!isRecord(entry)) continue;
        const title = nonEmptyString(entry.name);
        if (!Array.isArray(entry.rootPaths)) continue;
        for (const rawRoot of entry.rootPaths) {
          const rootPath = nonEmptyString(rawRoot);
          if (!rootPath) continue;
          results.push({ source: "codex", path: rootPath, title });
        }
      }
    }

    for (const [key, value] of Object.entries(globalState)) {
      if (!key.startsWith(CODEX_SAVED_ROOTS_PREFIX) || !Array.isArray(value)) continue;
      for (const rawRoot of value) {
        const rootPath = nonEmptyString(rawRoot);
        if (!rootPath) continue;
        results.push({ source: "codex", path: rootPath });
      }
    }
  }

  return results;
}

function readClaudeCodeProjects(
  path: Path.Path,
  homeDir: string,
): ReadonlyArray<RawExternalCandidate> {
  const claudeDoc = readJsonFile(path.join(homeDir, ".claude.json"));
  if (!isRecord(claudeDoc) || !isRecord(claudeDoc.projects)) return [];

  const results: Array<RawExternalCandidate> = [];
  for (const projectPath of Object.keys(claudeDoc.projects)) {
    const trimmed = nonEmptyString(projectPath);
    if (!trimmed) continue;
    results.push({ source: "claudeCode", path: trimmed });
  }
  return results;
}

function readOpenCodeProjects(
  path: Path.Path,
  xdgDataHome: string,
): ReadonlyArray<RawExternalCandidate> {
  const openCodeDir = path.join(xdgDataHome, "opencode");
  const results: Array<RawExternalCandidate> = [];

  const rows = querySqliteReadOnly(path.join(openCodeDir, "opencode.db"), (db) =>
    db
      .prepare(
        "SELECT worktree, name FROM project WHERE time_archived IS NULL AND worktree IS NOT NULL AND worktree != '/'",
      )
      .all(),
  );
  if (rows) {
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const worktree = nonEmptyString(row.worktree);
      if (!worktree) continue;
      results.push({
        source: "opencode",
        path: worktree,
        title: nonEmptyString(row.name),
      });
    }
  }

  const legacyDir = path.join(openCodeDir, "storage", "project");
  try {
    const files = NodeFS.readdirSync(legacyDir).filter((name) => name.endsWith(".json"));
    for (const fileName of files) {
      const parsed = readJsonFile(path.join(legacyDir, fileName));
      if (!isRecord(parsed)) continue;
      if (parsed.id === "global") continue;
      const worktree = nonEmptyString(parsed.worktree);
      if (!worktree) continue;
      results.push({
        source: "opencode",
        path: worktree,
        title: nonEmptyString(parsed.name),
      });
    }
  } catch {
    // Legacy storage directory does not exist.
  }

  return results;
}

function readBotvaisProjects(
  path: Path.Path,
  appDataDir: string,
): ReadonlyArray<RawExternalCandidate> {
  const dbPath = path.join(appDataDir, "BotVais", "state.db");
  const rows = querySqliteReadOnly(dbPath, (db) =>
    db
      .prepare("SELECT name, real_path, workspace_root FROM projects WHERE status = 'active'")
      .all(),
  );
  if (!rows) return [];

  const results: Array<RawExternalCandidate> = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const projectPath = nonEmptyString(row.workspace_root) ?? nonEmptyString(row.real_path);
    if (!projectPath) continue;
    results.push({
      source: "botvais",
      path: projectPath,
      title: nonEmptyString(row.name),
    });
  }
  return results;
}

function decodeLocalFolderUri(folderUri: string): string | undefined {
  if (!folderUri.startsWith("file://")) return undefined;
  try {
    return nonEmptyString(NodeURL.fileURLToPath(folderUri));
  } catch {
    return undefined;
  }
}

function readEditorStateProjects(
  path: Path.Path,
  source: "vscode" | "cursor",
  appDataDir: string,
  appDirName: "Code" | "Cursor",
): ReadonlyArray<RawExternalCandidate> {
  const dbPath = path.join(appDataDir, appDirName, "User", "globalStorage", "state.vscdb");
  const rows = querySqliteReadOnly(dbPath, (db) =>
    db.prepare("SELECT value FROM ItemTable WHERE key = 'history.recentlyOpenedPathsList'").all(),
  );
  if (!rows || rows.length === 0) return [];

  const first = rows[0];
  if (!isRecord(first)) return [];
  const rawValue = nonEmptyString(first.value);
  if (!rawValue) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue) as unknown;
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return [];

  const results: Array<RawExternalCandidate> = [];
  for (const entry of parsed.entries) {
    if (!isRecord(entry)) continue;
    const folderUri = nonEmptyString(entry.folderUri);
    if (!folderUri) continue;
    const localPath = decodeLocalFolderUri(folderUri);
    if (!localPath) continue;
    results.push({ source, path: localPath });
  }
  return results;
}

export const discoverExternalProjects = Effect.fn("ExternalProjectDiscovery.discoverExternal")(
  function* (
    input: ProjectDiscoveryDiscoverExternalInput,
    options?: DiscoverExternalProjectsOptions,
  ): Effect.fn.Return<ProjectDiscoveryDiscoverExternalResult, never, Path.Path> {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    const resolvedHomeDir = options?.homeDir
      ? path.resolve(options.homeDir)
      : path.resolve(yield* HostProcess.HomeDirectory);
    const homeDir = tryRealpath(resolvedHomeDir) ?? resolvedHomeDir;
    const appDataDir = options?.appDataDir
      ? path.resolve(options.appDataDir)
      : defaultAppDataDir(path, homeDir, platform, env);
    const xdgDataHome = options?.xdgDataHome
      ? path.resolve(options.xdgDataHome)
      : (nonEmptyString(env.XDG_DATA_HOME) ?? path.join(homeDir, ".local", "share"));
    const paseoHome = options?.paseoHome
      ? path.resolve(options.paseoHome)
      : (nonEmptyString(env.PASEO_HOME) ?? path.join(homeDir, ".paseo"));

    const requestedSources =
      input.sources && input.sources.length > 0 ? new Set(input.sources) : new Set(ALL_SOURCES);
    const excludedStateDirs = buildExcludedPathSet(path, [options?.excludeStateDir]);
    const homeVariants = buildExcludedPathSet(path, [homeDir]);
    const rawTempDirs = options?.tempDirs ?? [
      NodeOS.tmpdir(),
      "/tmp",
      "/private/tmp",
      "/var/folders",
      "/private/var/folders",
    ];
    const excludedTempDirs: Array<string> = [];
    for (const dir of rawTempDirs) {
      const resolved = path.resolve(dir);
      excludedTempDirs.push(resolved);
      const canonical = tryRealpath(resolved);
      if (canonical && canonical !== resolved) {
        excludedTempDirs.push(canonical);
      }
    }

    const existingByPath = resolveExistingProjectMap(path, homeDir, options?.existingProjects);

    const rawCandidates: Array<RawExternalCandidate> = [];
    const readSourceSafely = (
      source: ExternalProjectSource,
      reader: () => ReadonlyArray<RawExternalCandidate>,
    ) => {
      if (!requestedSources.has(source)) return;
      try {
        rawCandidates.push(...reader());
      } catch {
        // One unreadable external source must never prevent discovering other tools.
      }
    };

    readSourceSafely("t3code", () =>
      readT3ProjectionProjects(
        path,
        "t3code",
        path.join(homeDir, ".t3", "userdata"),
        excludedStateDirs,
      ),
    );
    readSourceSafely("upcomputer", () =>
      readT3ProjectionProjects(
        path,
        "upcomputer",
        path.join(homeDir, ".upcomputer", "userdata"),
        excludedStateDirs,
      ),
    );
    readSourceSafely("paseo", () => readPaseoProjects(path, paseoHome));
    readSourceSafely("orca", () => readOrcaProjects(path, appDataDir));
    readSourceSafely("codex", () => readCodexProjects(path, homeDir));
    readSourceSafely("claudeCode", () => readClaudeCodeProjects(path, homeDir));
    readSourceSafely("opencode", () => readOpenCodeProjects(path, xdgDataHome));
    readSourceSafely("botvais", () => readBotvaisProjects(path, appDataDir));
    readSourceSafely("vscode", () => readEditorStateProjects(path, "vscode", appDataDir, "Code"));
    readSourceSafely("cursor", () => readEditorStateProjects(path, "cursor", appDataDir, "Cursor"));

    const isRejectedPath = (candidatePath: string): boolean => {
      if (isRootDirectory(candidatePath)) return true;
      const normalized = normalizeProjectPathForComparison(candidatePath);
      if (homeVariants.has(normalized)) return true;
      return excludedTempDirs.some((tempDir) => pathInside(path, tempDir, candidatePath));
    };

    interface MergedProject {
      readonly canonicalPath: string;
      readonly existsOnDisk: boolean;
      readonly isGitRepo: boolean;
      readonly sources: Set<ExternalProjectSource>;
      explicitTitle: string | undefined;
      explicitTitlePriority: number;
    }

    const mergedByKey = new Map<string, MergedProject>();
    const detectedSourceSet = new Set<ExternalProjectSource>();

    for (const raw of rawCandidates) {
      const expanded = expandHomePath(raw.path.trim(), homeDir);
      if (!isAbsolutePath(expanded)) continue;
      const resolved = path.resolve(expanded);
      if (isRejectedPath(resolved)) continue;

      const existsOnDisk = isDirectoryOnDisk(resolved);
      const canonicalPath = existsOnDisk ? (tryRealpath(resolved) ?? resolved) : resolved;
      if (isRejectedPath(canonicalPath)) continue;

      const key = normalizeProjectPathForComparison(canonicalPath);
      const sourcePriority = SOURCE_PRIORITY.get(raw.source) ?? ALL_SOURCES.length;
      const explicitTitle = nonEmptyString(raw.title);
      const existing = mergedByKey.get(key);

      if (existing) {
        existing.sources.add(raw.source);
        if (explicitTitle && sourcePriority < existing.explicitTitlePriority) {
          existing.explicitTitle = explicitTitle;
          existing.explicitTitlePriority = sourcePriority;
        }
      } else {
        const isGitRepo = existsOnDisk && hasGitMarker(path, canonicalPath);
        mergedByKey.set(key, {
          canonicalPath,
          existsOnDisk,
          isGitRepo,
          sources: new Set([raw.source]),
          explicitTitle,
          explicitTitlePriority: explicitTitle ? sourcePriority : Number.POSITIVE_INFINITY,
        });
      }

      detectedSourceSet.add(raw.source);
    }

    const projects: Array<DiscoveredExternalProject> = [];
    for (const [key, merged] of mergedByKey.entries()) {
      const existingProjectId = existingByPath.get(key);
      const orderedSources = ALL_SOURCES.filter((source) => merged.sources.has(source));
      const suggestedTitle =
        merged.explicitTitle ?? (fileBasename(merged.canonicalPath) || merged.canonicalPath);

      projects.push({
        path: merged.canonicalPath,
        displayPath: toDisplayPath(path, homeDir, merged.canonicalPath),
        suggestedTitle,
        sources: orderedSources,
        existsOnDisk: merged.existsOnDisk,
        isGitRepo: merged.isGitRepo,
        alreadyAdded: existingProjectId !== undefined,
        ...(existingProjectId ? { existingProjectId } : {}),
      });
    }

    const hasPrimarySource = (project: DiscoveredExternalProject) =>
      project.sources.some((source) => PRIMARY_SOURCES.has(source));

    projects.sort((a, b) => {
      const aReady = a.existsOnDisk && !a.alreadyAdded;
      const bReady = b.existsOnDisk && !b.alreadyAdded;
      if (aReady !== bReady) return aReady ? -1 : 1;
      if (a.existsOnDisk !== b.existsOnDisk) return a.existsOnDisk ? -1 : 1;
      if (a.alreadyAdded !== b.alreadyAdded) return a.alreadyAdded ? 1 : -1;
      const aPrimary = hasPrimarySource(a);
      const bPrimary = hasPrimarySource(b);
      if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
      if (a.sources.length !== b.sources.length) return b.sources.length - a.sources.length;
      const titleDiff = a.suggestedTitle.localeCompare(b.suggestedTitle);
      if (titleDiff !== 0) return titleDiff;
      return a.path.localeCompare(b.path);
    });

    const detectedSources = ALL_SOURCES.filter((source) => detectedSourceSet.has(source));

    return {
      projects,
      detectedSources,
    };
  },
);
