// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { BotMemoryEntry, BotProfile, BotSkill, ExternalDataDirStatus } from "./types.ts";
import type { BotvisProjectionsStore } from "./projections.ts";
import { MemoryIndexFiles, writeMemoryFile } from "./memory-index-files.ts";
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
  ];
  for (const dir of standardDirs) {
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
  if (input === "." || input === "..") return "item";
  return input.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "item";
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
    NodeFS.writeFileSync(filePath, JSON.stringify(bot, null, 2) + "\n", "utf8");
    return filePath;
  }

  removeBot(botId: string): void {
    const filePath = NodePath.join(this.layout.botsAssetsDir, `${safeFileSlug(botId)}.json`);
    if (NodeFS.existsSync(filePath)) NodeFS.rmSync(filePath, { force: true });
  }

  bindMemoryStore(store: BotvisProjectionsStore) {
    const indexes = new MemoryIndexFiles();
    const sync = (entries: readonly BotMemoryEntry[]) => {
      const roots = new Set<string>();
      for (const entry of entries) {
        try {
          const detail = this.memoryDetailPath(entry);
          roots.add(indexes.stage(entry, detail));
          if (entry.status && entry.status !== "active") {
            NodeFS.rmSync(detail, { force: true });
            NodeFS.rmSync(detail.slice(0, -3) + ".json", { force: true });
          } else this.writeMemory(entry);
        } catch {
          process.emitWarning(
            "Botvis could not mirror a memory. The database remains authoritative.",
          );
        }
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

  private memoryDetailPath(memory: BotMemoryEntry) {
    const scopeDir =
      memory.scope === "global" || !memory.botId
        ? memory.scope === "project" && memory.projectId
          ? NodePath.join(
              this.layout.memoriesAssetsDir,
              "shared",
              "projects",
              safeFileSlug(memory.projectId),
            )
          : NodePath.join(this.layout.memoriesAssetsDir, "global")
        : memory.scope === "project" && memory.projectId
          ? NodePath.join(
              this.layout.memoriesAssetsDir,
              safeFileSlug(memory.botId),
              "projects",
              safeFileSlug(memory.projectId),
            )
          : NodePath.join(
              this.layout.memoriesAssetsDir,
              safeFileSlug(memory.botId),
              safeFileSlug(memory.scope),
            );
    return NodePath.join(scopeDir, `${safeFileSlug(memory.id)}.md`);
  }

  writeMemory(memory: BotMemoryEntry): string {
    const mdPath = this.memoryDetailPath(memory);
    const jsonPath = mdPath.slice(0, -3) + ".json";
    writeMemoryFile(jsonPath, JSON.stringify(memory, null, 2) + "\n");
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
    writeMemoryFile(mdPath, mdLines.join("\n"));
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
      if (!NodeFS.existsSync(dir)) return;
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === `${baseName}.json` || entry.name === `${baseName}.md`) {
          NodeFS.rmSync(full, { force: true });
        }
      }
    };
    for (const root of searchRoots) {
      walk(root);
    }
  }

  writeSkill(skill: BotSkill): string {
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
      if (!NodeFS.existsSync(dir)) return;
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
        const full = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) walkMemories(full);
        else if (entry.name.endsWith(".json")) {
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
