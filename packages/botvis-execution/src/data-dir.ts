// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { BotMemoryEntry, BotProfile, BotSkill, ExternalDataDirStatus } from "./types.ts";
import type { BotvisProjectionsStore } from "./projections.ts";
import { MemoryIndexFiles } from "./memory-index-files.ts";
import {
  inspectMemoryFiles,
  memoryPathKind,
  MemoryMirrorFiles,
  type MemoryDetail,
} from "./memory-mirror-files.ts";
import { effectiveMemoryTopics } from "@botvis/contracts/memory-topics";
import { PROJECTION_SCHEMA_VERSION } from "./projection-db.ts";

export interface ExternalDataDirLayout {
  readonly dataDir: string;
  readonly source: "cli_arg" | "env" | "default";
  readonly configPath: string;
  readonly stateDir: string;
  readonly stateDbPath: string;
  readonly assetsDir: string;
  readonly botsAssetsDir: string;
  readonly memoriesAssetsDir: string;
  readonly skillsAssetsDir: string;
  readonly vaultDir: string;
  readonly vaultFilePath: string;
  readonly artifactsDir: string;
  readonly backupsDir: string;
  readonly packsDir: string;
  readonly runtimesDir: string;
  readonly uiBundlesDir: string;
  readonly businessDbBackupsDir: string;
  readonly managedSystemsStateDir: string;
}

export interface ResolveExternalDataDirOptions {
  readonly cliDataDir?: string | undefined;
  readonly argv?: ReadonlyArray<string> | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly homeDir?: string | undefined;
}

function parseCliDataDir(argv: ReadonlyArray<string>): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--data-dir" && argv[i + 1]) {
      const val = argv[i + 1]!.trim();
      if (val) return val;
    } else if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val) return val;
    }
  }
  return null;
}

function expandTilde(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return NodePath.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Resolves the upgrade-safe external data directory outside the application bundle:
 * --data-dir > BOTVIS_DATA_DIR > ~/.botvis (or %LOCALAPPDATA%\Botvis on Windows).
 */
export function resolveExternalDataDir(
  options: ResolveExternalDataDirOptions = {},
): ExternalDataDirLayout {
  const env = options.env ?? process.env;
  const platform = options.platform ?? (NodePath.sep === "\\" ? "win32" : "darwin");
  const homeDir = options.homeDir ?? NodeOS.homedir();
  const argv = options.argv ?? process.argv;

  let source: ExternalDataDirLayout["source"] = "default";
  let rawDir = options.cliDataDir?.trim() || parseCliDataDir(argv) || "";
  if (rawDir) {
    source = "cli_arg";
  } else if (env.BOTVIS_DATA_DIR?.trim()) {
    rawDir = env.BOTVIS_DATA_DIR.trim();
    source = "env";
  } else if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || NodePath.join(homeDir, "AppData", "Local");
    rawDir = NodePath.join(localAppData, "Botvis");
  } else {
    rawDir = NodePath.join(homeDir, ".botvis");
  }

  const dataDir = NodePath.resolve(expandTilde(rawDir, homeDir));
  const stateDir = NodePath.join(dataDir, "state");
  const assetsDir = NodePath.join(dataDir, "assets");
  const vaultDir = NodePath.join(dataDir, "vault");

  return {
    dataDir,
    source,
    configPath: NodePath.join(dataDir, "config.json"),
    stateDir,
    stateDbPath: NodePath.join(stateDir, "botvis.db"),
    assetsDir,
    botsAssetsDir: NodePath.join(assetsDir, "bots"),
    memoriesAssetsDir: NodePath.join(assetsDir, "memories"),
    skillsAssetsDir: NodePath.join(assetsDir, "skills"),
    vaultDir,
    vaultFilePath: NodePath.join(vaultDir, "secrets.vault.enc"),
    artifactsDir: NodePath.join(dataDir, "artifacts"),
    backupsDir: NodePath.join(dataDir, "backups"),
    packsDir: NodePath.join(dataDir, "packs"),
    runtimesDir: NodePath.join(dataDir, "runtimes"),
    uiBundlesDir: NodePath.join(dataDir, "ui-bundles"),
    businessDbBackupsDir: NodePath.join(dataDir, "backups", "business-db"),
    managedSystemsStateDir: NodePath.join(stateDir, "managed-systems"),
  };
}

export function ensureExternalDataDirLayout(layout: ExternalDataDirLayout): ExternalDataDirLayout {
  const standardDirs = [
    layout.dataDir,
    layout.stateDir,
    layout.assetsDir,
    layout.botsAssetsDir,
    layout.memoriesAssetsDir,
    layout.skillsAssetsDir,
    layout.artifactsDir,
    layout.backupsDir,
    layout.packsDir,
    layout.runtimesDir,
    layout.uiBundlesDir,
    layout.businessDbBackupsDir,
    layout.managedSystemsStateDir,
  ];
  for (const dir of standardDirs) {
    if (
      (dir === layout.assetsDir ||
        dir === layout.backupsDir ||
        NodePath.dirname(dir) === layout.assetsDir ||
        NodePath.dirname(dir) === layout.backupsDir) &&
      memoryPathKind(layout.dataDir, dir) === "unsafe"
    )
      continue;
    NodeFS.mkdirSync(dir, { recursive: true });
  }
  NodeFS.mkdirSync(layout.vaultDir, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(layout.vaultDir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
  if (!NodeFS.existsSync(layout.configPath)) {
    NodeFS.writeFileSync(
      layout.configPath,
      JSON.stringify(
        {
          schemaVersion: PROJECTION_SCHEMA_VERSION,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }
  return layout;
}

export function createPreUpgradeBackupSnapshot(
  layout: ExternalDataDirLayout,
  fromVersion: number,
  toVersion: number,
  now: Date = new Date(),
): string {
  ensureExternalDataDirLayout(layout);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const destDir = NodePath.join(
    layout.backupsDir,
    `pre-upgrade-v${fromVersion}-to-v${toVersion}-${stamp}`,
  );
  NodeFS.mkdirSync(destDir, { recursive: true });
  if (NodeFS.existsSync(layout.stateDbPath)) {
    NodeFS.copyFileSync(layout.stateDbPath, NodePath.join(destDir, "botvis.db"));
  }
  if (NodeFS.existsSync(layout.assetsDir)) {
    NodeFS.cpSync(layout.assetsDir, NodePath.join(destDir, "assets"), { recursive: true });
  }
  NodeFS.writeFileSync(
    NodePath.join(destDir, "manifest.json"),
    JSON.stringify(
      {
        fromVersion,
        toVersion,
        createdAt: now.toISOString(),
        dataDir: layout.dataDir,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  return destDir;
}

export function getExternalDataDirStatus(
  layout: ExternalDataDirLayout,
  counts: { schemaVersion?: number; secretCount?: number } = {},
): ExternalDataDirStatus {
  const backupCount = NodeFS.existsSync(layout.backupsDir)
    ? NodeFS.readdirSync(layout.backupsDir).filter((name) => !name.startsWith(".")).length
    : 0;
  return {
    dataDir: layout.dataDir,
    source: layout.source,
    stateDbPath: layout.stateDbPath,
    assetsDir: layout.assetsDir,
    vaultFilePath: layout.vaultFilePath,
    artifactsDir: layout.artifactsDir,
    backupsDir: layout.backupsDir,
    upgradeSafe: true,
    schemaVersion: counts.schemaVersion ?? PROJECTION_SCHEMA_VERSION,
    vaultInitialized: NodeFS.existsSync(layout.vaultFilePath),
    secretCount: counts.secretCount ?? 0,
    backupCount,
  };
}

function safeFileSlug(input: string): string {
  const slug = input.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return !slug || slug === "." || slug === ".." ? "item" : slug;
}

function memoryDetailPath(layout: ExternalDataDirLayout, memory: BotMemoryEntry): string {
  const scopeDir =
    memory.scope === "global" || !memory.botId
      ? memory.scope === "project" && memory.projectId
        ? NodePath.join(
            layout.memoriesAssetsDir,
            "shared",
            "projects",
            safeFileSlug(memory.projectId),
          )
        : NodePath.join(layout.memoriesAssetsDir, "global")
      : memory.scope === "project" && memory.projectId
        ? NodePath.join(
            layout.memoriesAssetsDir,
            safeFileSlug(memory.botId),
            "projects",
            safeFileSlug(memory.projectId),
          )
        : NodePath.join(
            layout.memoriesAssetsDir,
            safeFileSlug(memory.botId),
            safeFileSlug(memory.scope),
          );
  return NodePath.join(scopeDir, `${safeFileSlug(memory.id)}.md`);
}

// Slug conversion and case-insensitive volumes can alias different records or whole scopes.
function memoryPathOwners(layout: ExternalDataDirLayout) {
  const owners = new Map<string, string | null>();
  const claim = (key: string, owner: string) => {
    const previous = owners.get(key);
    if (previous === undefined) owners.set(key, owner);
    else if (previous !== null && previous !== owner) {
      owners.set(key, null);
      return true;
    }
    return false;
  };
  return {
    register(entries: readonly BotMemoryEntry[]) {
      let collision = false;
      for (const entry of entries) {
        const path = memoryDetailPath(layout, entry).toLowerCase();
        const scope = JSON.stringify([
          entry.scope,
          entry.botId,
          entry.scope === "project" ? entry.projectId : null,
        ]);
        if (claim(NodePath.dirname(path), scope)) collision = true;
        if (claim(path, entry.id)) collision = true;
      }
      return collision;
    },
    blocked(path: string) {
      const key = path.toLowerCase().replace(/\.json$/u, ".md");
      return owners.get(key) === null || owners.get(NodePath.dirname(key)) === null;
    },
  };
}

function memoryDetails(memory: BotMemoryEntry, mdPath: string): MemoryDetail[] {
  const jsonPath = mdPath.slice(0, -3) + ".json";
  if (memory.status && memory.status !== "active")
    return [
      [jsonPath, null],
      [mdPath, null],
    ];
  const mdLines = [
    "---",
    `id: ${memory.id}`,
    `botId: ${memory.botId ?? "global"}`,
    ...(memory.sourceBotId ? [`sourceBotId: ${memory.sourceBotId}`] : []),
    ...(memory.ownerId ? [`ownerId: ${memory.ownerId}`] : []),
    `scope: ${memory.scope}`,
    `category: ${memory.category ?? "fact"}`,
    `recallMode: ${memory.recallMode ?? "auto"}`,
    `topics: ${JSON.stringify(effectiveMemoryTopics(memory))}`,
    `linkedEntityIds: ${JSON.stringify(memory.linkedEntityIds ?? [])}`,
    `status: ${memory.status ?? "active"}`,
    `userLocked: ${String(memory.userLocked)}`,
    ...(memory.projectId ? [`projectId: ${memory.projectId}`] : []),
    ...(memory.conversationId ? [`conversationId: ${memory.conversationId}`] : []),
    ...(memory.taskId ? [`taskId: ${memory.taskId}`] : []),
    `updatedAt: ${memory.updatedAt}`,
    "---",
    "",
    memory.summary ? `# ${memory.summary}\n` : "",
    memory.content ?? memory.contentRef,
    "",
  ];
  return [
    [jsonPath, JSON.stringify(memory, null, 2) + "\n"],
    [mdPath, mdLines.join("\n")],
  ];
}

/**
 * Mirrors bots, layered memories, and skills into human-readable files under
 * <BOTVIS_DATA_DIR>/assets/ so user knowledge survives upgrades and can rebuild SQLite.
 */
export class AssetFileMirror {
  readonly layout: ExternalDataDirLayout;

  constructor(layout: ExternalDataDirLayout) {
    this.layout = ensureExternalDataDirLayout(layout);
  }

  writeBot(bot: BotProfile): string {
    const filePath = NodePath.join(this.layout.botsAssetsDir, `${safeFileSlug(bot.id)}.json`);
    const safeBot: BotProfile =
      bot.protectionMode === "store_protected" ? { ...bot, instructions: "" } : bot;
    NodeFS.writeFileSync(filePath, JSON.stringify(safeBot, null, 2) + "\n", "utf8");
    return filePath;
  }

  removeBot(botId: string): void {
    const filePath = NodePath.join(this.layout.botsAssetsDir, `${safeFileSlug(botId)}.json`);
    if (NodeFS.existsSync(filePath)) NodeFS.rmSync(filePath, { force: true });
  }

  // Avoid constructing the mirror here, since its constructor creates the layout.
  static preflightMemoryStore(layout: ExternalDataDirLayout, store: BotvisProjectionsStore) {
    const entries = store.governance.listBotMemories({ includeAll: true });
    const owners = memoryPathOwners(layout);
    owners.register(entries);
    function* details() {
      for (const entry of entries) {
        yield* memoryDetails(entry, memoryDetailPath(layout, entry));
      }
    }
    return inspectMemoryFiles(layout, details(), owners.blocked);
  }

  bindMemoryStore(store: BotvisProjectionsStore) {
    const indexes = new MemoryIndexFiles(this.layout.dataDir);
    const files = new MemoryMirrorFiles(this.layout);
    const owners = memoryPathOwners(this.layout);
    const sync = (entries: readonly BotMemoryEntry[]) => {
      const roots = new Set<string>();
      if (owners.register(entries)) indexes.withdrawBlocked(owners.blocked, roots);
      let preserved = 0;
      let failed = 0;
      for (const entry of entries) {
        try {
          const detail = this.memoryDetailPath(entry);
          let available = false;
          try {
            if (owners.blocked(detail)) throw new Error("Ambiguous memory mirror ownership.");
            preserved += files.sync(memoryDetails(entry, detail));
            available = true;
          } finally {
            roots.add(indexes.stage(entry, detail, available));
          }
        } catch {
          failed++;
        }
      }
      if (failed > 0) {
        process.emitWarning(
          `Botvis could not synchronize some memory mirrors (${failed}). The database remains authoritative.`,
        );
      }
      if (preserved > 0) {
        process.emitWarning(
          `Botvis preserved previous memory files (${preserved}) under backups/memory-mirror.`,
        );
      }
      for (const root of roots) {
        try {
          indexes.flush(root);
        } catch {
          process.emitWarning(
            "Botvis could not refresh a memory topic index. It will retry on startup.",
          );
        }
      }
    };
    sync(store.governance.listBotMemories({ includeAll: true }));
    try {
      indexes.reconcileEmptyScopes(this.layout.memoriesAssetsDir);
    } catch {
      process.emitWarning("Botvis could not reconcile offline memory changes.");
    }
    return store.onMemoriesChanged(sync);
  }

  memoryDetailPath(memory: BotMemoryEntry): string {
    return memoryDetailPath(this.layout, memory);
  }

  writeMemory(memory: BotMemoryEntry): string {
    const mdPath = this.memoryDetailPath(memory);
    new MemoryMirrorFiles(this.layout).sync(memoryDetails(memory, mdPath));
    return mdPath;
  }

  removeMemory(botId: string | null | undefined, memoryId: string): void {
    const searchRoots = botId
      ? [NodePath.join(this.layout.memoriesAssetsDir, safeFileSlug(botId))]
      : [
          NodePath.join(this.layout.memoriesAssetsDir, "global"),
          NodePath.join(this.layout.memoriesAssetsDir, "shared"),
          this.layout.memoriesAssetsDir,
        ];
    const baseName = safeFileSlug(memoryId);
    const walk = (dir: string) => {
      if (memoryPathKind(this.layout.dataDir, dir) !== "directory") return;
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (
          (entry.name === `${baseName}.json` || entry.name === `${baseName}.md`) &&
          memoryPathKind(this.layout.dataDir, full) === "file"
        ) {
          NodeFS.rmSync(full, { force: true });
        }
      }
    };
    for (const root of searchRoots) {
      walk(root);
    }
  }

  writeSkill(skill: BotSkill): string {
    if (skill.protected) {
      // C1: Protected store pack skills must never be mirrored in plaintext on disk.
      return NodePath.join(
        this.layout.skillsAssetsDir,
        safeFileSlug(skill.botId),
        safeFileSlug(skill.id),
        "SKILL.md",
      );
    }
    const skillDir = NodePath.join(
      this.layout.skillsAssetsDir,
      safeFileSlug(skill.botId),
      safeFileSlug(skill.id),
    );
    NodeFS.mkdirSync(skillDir, { recursive: true });
    const metaPath = NodePath.join(skillDir, "skill.json");
    const mdPath = NodePath.join(skillDir, "SKILL.md");
    NodeFS.writeFileSync(metaPath, JSON.stringify(skill, null, 2) + "\n", "utf8");
    const md = [
      "---",
      `id: ${skill.id}`,
      `botId: ${skill.botId}`,
      `name: ${skill.name}`,
      `version: ${skill.version}`,
      `enabled: ${String(skill.enabled)}`,
      `triggers: ${JSON.stringify(skill.triggers)}`,
      "---",
      "",
      `# ${skill.name}`,
      "",
      skill.description ? `${skill.description}\n` : "",
      skill.content,
      "",
    ].join("\n");
    NodeFS.writeFileSync(mdPath, md, "utf8");
    return mdPath;
  }

  removeSkill(botId: string, skillId: string): void {
    const skillDir = NodePath.join(
      this.layout.skillsAssetsDir,
      safeFileSlug(botId),
      safeFileSlug(skillId),
    );
    if (NodeFS.existsSync(skillDir)) {
      NodeFS.rmSync(skillDir, { recursive: true, force: true });
    }
  }

  readAllMirroredAssets(): {
    bots: BotProfile[];
    memories: BotMemoryEntry[];
    skills: BotSkill[];
  } {
    const bots: BotProfile[] = [];
    if (NodeFS.existsSync(this.layout.botsAssetsDir)) {
      for (const name of NodeFS.readdirSync(this.layout.botsAssetsDir)) {
        if (!name.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(
            NodeFS.readFileSync(NodePath.join(this.layout.botsAssetsDir, name), "utf8"),
          ) as BotProfile;
          if (parsed?.id) bots.push(parsed);
        } catch {
          // Skip malformed asset files.
        }
      }
    }

    const memories: BotMemoryEntry[] = [];
    const walkMemories = (dir: string) => {
      if (memoryPathKind(this.layout.dataDir, dir) !== "directory") return;
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walkMemories(full);
        else if (
          entry.name.endsWith(".json") &&
          memoryPathKind(this.layout.dataDir, full) === "file"
        ) {
          try {
            const parsed = JSON.parse(NodeFS.readFileSync(full, "utf8")) as BotMemoryEntry;
            if (parsed?.id) memories.push(parsed);
          } catch {
            // Skip malformed file.
          }
        }
      }
    };
    walkMemories(this.layout.memoriesAssetsDir);

    const skills: BotSkill[] = [];
    const walkSkills = (dir: string) => {
      if (!NodeFS.existsSync(dir)) return;
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walkSkills(full);
        else if (entry.name === "skill.json") {
          try {
            const parsed = JSON.parse(NodeFS.readFileSync(full, "utf8")) as BotSkill;
            if (parsed?.id) skills.push(parsed);
          } catch {
            // Skip malformed file.
          }
        }
      }
    };
    walkSkills(this.layout.skillsAssetsDir);

    return { bots, memories, skills };
  }
}
