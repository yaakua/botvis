// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  BotPackCloudEmbeddedSystemSpec,
  BotPackEmbeddedSystemManifest,
  BotPackInstallPipelineStep,
  OsBotPackInstallResult,
  BotPackInstalledSystemReport,
  OsBotPackManifestV2,
  BotPackPreviewResult,
  BotvisAppManifest,
  ManagedSystem,
  ManagedSystemDistributionMode,
  ManagedSystemReleaseMetadata,
} from "@botvis/contracts";
import { normalizeAppSlug, schemaNameForSlug } from "./businessDatabase.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import {
  GOLDEN_STACK_ID,
  RELEASE_METADATA_FILE,
  resolveRepoDir,
  resolveRuntimeDir,
  setTreeReadOnly,
  switchCurrentReleaseSlot,
} from "./goldenAppScaffold.ts";
import { createZipBuffer, parseZipBuffer, type ZipArchiveEntry } from "./zipArchive.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const EXCLUDED_DIR_NAMES = new Set([".git", "node_modules", ".data", ".shadow-staging"]);
const EXCLUDED_FILE_RE = /^(?:\.env(?:\..+)?|.*\.pem|.*\.key|.*\.p12|\.botvis-release\.json)$/i;

function collectDirectoryFiles(
  dirPath: string,
  prefix: string,
  entries: ZipArchiveEntry[],
): string[] {
  const collected: string[] = [];
  if (!NodeFS.existsSync(dirPath)) return collected;
  const walk = (currentDir: string, relBase: string) => {
    for (const item of NodeFS.readdirSync(currentDir, { withFileTypes: true })) {
      if (EXCLUDED_DIR_NAMES.has(item.name)) continue;
      if (item.isFile() && EXCLUDED_FILE_RE.test(item.name)) continue;
      const abs = NodePath.join(currentDir, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(abs, rel);
      } else if (item.isFile()) {
        const archivePath = `${prefix}/${rel}`;
        entries.push({ name: archivePath, data: NodeFS.readFileSync(abs) });
        collected.push(rel);
      }
    }
  };
  walk(dirPath, "");
  return collected;
}

function readAppManifestFromDir(dirPath: string, fallback: ManagedSystem): BotvisAppManifest {
  const manifestPath = NodePath.join(dirPath, "botvis-app.json");
  if (NodeFS.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(
        NodeFS.readFileSync(manifestPath, "utf8"),
      ) as Partial<BotvisAppManifest>;
      return {
        slug: fallback.slug,
        name: parsed.name || fallback.name,
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.version ? { version: parsed.version } : {}),
        stack: parsed.stack === "custom" ? "custom" : GOLDEN_STACK_ID,
        schema: parsed.schema || fallback.schemaName,
        buildCommand: parsed.buildCommand || fallback.buildCommand,
        startCommand: parsed.startCommand || fallback.startCommand,
        ...(parsed.typecheckCommand ? { typecheckCommand: parsed.typecheckCommand } : {}),
        ...(parsed.testCommand ? { testCommand: parsed.testCommand } : {}),
        healthPath: parsed.healthPath || fallback.healthPath,
        mcpPath: parsed.mcpPath || fallback.mcpPath,
        // Hard security rule: packed systems default to localhost-only (lanExposed: false)
        lanExposed: false,
        embeddable: parsed.embeddable !== false,
        autoStart: parsed.autoStart !== false,
      };
    } catch {
      // Fall through to managed system defaults.
    }
  }
  return {
    slug: fallback.slug,
    name: fallback.name,
    ...(fallback.description ? { description: fallback.description } : {}),
    stack: fallback.stack,
    schema: fallback.schemaName,
    buildCommand: fallback.buildCommand,
    startCommand: fallback.startCommand,
    healthPath: fallback.healthPath,
    mcpPath: fallback.mcpPath,
    lanExposed: false,
    embeddable: fallback.embeddable,
    autoStart: fallback.autoStart,
  };
}

function defaultInitMigrationSql(slug: string): string {
  return `-- 001_init.sql · Initial schema bootstrap for ${slug}
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  collection TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  amount REAL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;
}

export interface PackBotWithSystemsInput {
  readonly botId: string;
  readonly version?: string | undefined;
  readonly includeSource?: boolean | undefined;
  readonly systemSlugs?: ReadonlyArray<string> | undefined;
  readonly packName?: string | undefined;
  readonly description?: string | undefined;
}

export interface PackBotWithSystemsResult {
  readonly manifest: OsBotPackManifestV2;
  readonly archiveBuffer: Buffer;
  readonly fileName: string;
  readonly archiveFiles: string[];
}

/**
 * P3-2: Packs a Bot (including its `uiSurface`) together with its associated Managed Systems
 * as a Dual-Artifact Bot Pack v2 ZIP (`dist/` + optional `repo/` + numbered `migrations/` + `botvis-app.json`).
 * Setting `includeSource: false` builds a commercial closed-source `managed_prebuilt` pack (`dist/` only).
 */
export function packBotWithSystems(
  cp: BotvisControlPlane,
  input: PackBotWithSystemsInput,
): PackBotWithSystemsResult {
  const bot = cp.store.getBot(input.botId);
  if (!bot) {
    throw new NotFoundError(`Bot "${input.botId}" not found`);
  }
  const version = input.version?.trim() || "1.0.0";
  const includeSource = input.includeSource !== false;
  const distributionMode: ManagedSystemDistributionMode = includeSource
    ? "forkable_source"
    : "managed_prebuilt";

  const ownedSystems = cp.managedSystems.listSystems({ botId: bot.id });
  const targetSystems =
    input.systemSlugs && input.systemSlugs.length > 0
      ? ownedSystems.filter((sys) =>
          input.systemSlugs!.some((slug) => normalizeAppSlug(slug) === sys.slug),
        )
      : ownedSystems;

  const entries: ZipArchiveEntry[] = [];
  const embeddedSystems: BotPackEmbeddedSystemManifest[] = [];

  for (const sys of targetSystems) {
    const repoDir = resolveRepoDir(sys.rootDir);
    const runtimeDir = resolveRuntimeDir(sys.rootDir);
    const distSourceDir = NodeFS.existsSync(runtimeDir) ? runtimeDir : repoDir;
    const appManifest = {
      ...readAppManifestFromDir(NodeFS.existsSync(repoDir) ? repoDir : distSourceDir, sys),
      version,
      distributionMode,
      lanExposed: false,
    };

    const sysBase = `systems/${sys.slug}`;
    entries.push({
      name: `${sysBase}/botvis-app.json`,
      data: Buffer.from(`${JSON.stringify(appManifest, null, 2)}\n`, "utf8"),
    });

    // 1. Precompiled runnable dist/ artifact
    const distFiles = collectDirectoryFiles(distSourceDir, `${sysBase}/dist`, entries);

    // 2. Numbered SQL migrations/
    const migSourceDir = NodeFS.existsSync(NodePath.join(repoDir, "migrations"))
      ? NodePath.join(repoDir, "migrations")
      : NodePath.join(distSourceDir, "migrations");
    const migrationNames: string[] = [];
    if (NodeFS.existsSync(migSourceDir)) {
      const sqlFiles = NodeFS.readdirSync(migSourceDir)
        .filter((f) => f.toLowerCase().endsWith(".sql"))
        .sort((a, b) => a.localeCompare(b));
      for (const sqlFile of sqlFiles) {
        const sqlContent = NodeFS.readFileSync(NodePath.join(migSourceDir, sqlFile));
        entries.push({ name: `${sysBase}/migrations/${sqlFile}`, data: sqlContent });
        migrationNames.push(sqlFile);
      }
    }
    if (migrationNames.length === 0) {
      entries.push({
        name: `${sysBase}/migrations/001_init.sql`,
        data: Buffer.from(defaultInitMigrationSql(sys.slug), "utf8"),
      });
      migrationNames.push("001_init.sql");
    }

    // 3. Optional local Git source repo/ (strictly omitted when includeSource === false)
    let hasRepo = false;
    if (includeSource && NodeFS.existsSync(repoDir)) {
      const repoFiles = collectDirectoryFiles(repoDir, `${sysBase}/repo`, entries);
      hasRepo = repoFiles.length > 0;
    }

    embeddedSystems.push({
      slug: sys.slug,
      name: sys.name,
      ...(sys.description ? { description: sys.description } : {}),
      version,
      stack: appManifest.stack,
      distributionMode,
      includeSource,
      hasDist: distFiles.length > 0,
      hasRepo,
      migrations: migrationNames,
      manifest: appManifest,
      permissions: {
        startsLocalDaemon: true,
        allocatesDatabaseSchema: true,
        schemaName: schemaNameForSlug(sys.slug),
        lanExposed: false,
        embeddable: appManifest.embeddable,
        healthPath: appManifest.healthPath,
        mcpPath: appManifest.mcpPath,
      },
    });
  }

  const manifest: OsBotPackManifestV2 = {
    schemaVersion: 2,
    packId: `pack_${normalizeAppSlug(bot.name.replace(/[^\w-]+/g, "-") || "bot")}_${NodeCrypto.randomUUID().slice(0, 6)}`,
    name: input.packName?.trim() || bot.name,
    version,
    ...(input.description?.trim()
      ? { description: input.description.trim() }
      : bot.description
        ? { description: bot.description }
        : {}),
    createdAt: cp.nowDate().toISOString(),
    bot: {
      name: bot.name,
      avatar: bot.avatar ?? null,
      description: bot.description,
      instructions: bot.instructions,
      chatIntro: bot.chatIntro ?? null,
      starterPrompts: bot.starterPrompts,
      customRoleLabel: bot.customRoleLabel ?? null,
      tags: bot.tags,
      capabilities: bot.capabilities,
      defaultProvider: bot.defaultProvider,
      defaultModel: bot.defaultModel,
      tapFirstInteractive: bot.tapFirstInteractive,
      uiSurface: bot.uiSurface ?? null,
    },
    uiSurface: bot.uiSurface ?? null,
    embeddedSystems,
  };

  entries.unshift({
    name: "manifest.json",
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
  });

  const archiveBuffer = createZipBuffer(entries);
  const safeSlug =
    bot.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "bot";
  const fileName = `${safeSlug}-v${version}.botpack.zip`;

  return {
    manifest,
    archiveBuffer,
    fileName,
    archiveFiles: entries.map((e) => e.name),
  };
}

/**
 * Parses and previews a Bot Pack v2 archive without executing any side effects.
 * Returns explicit permission & resource declaration required before install confirmation.
 */
export function previewBotPack(archiveBuffer: Buffer): BotPackPreviewResult {
  const entries = parseZipBuffer(archiveBuffer);
  const manifestBuf = entries.get("manifest.json");
  if (!manifestBuf) {
    throw new ValidationError("Invalid Bot Pack archive: missing manifest.json");
  }
  let manifest: OsBotPackManifestV2;
  try {
    manifest = JSON.parse(manifestBuf.toString("utf8")) as OsBotPackManifestV2;
  } catch {
    throw new ValidationError("Invalid Bot Pack archive: malformed manifest.json");
  }
  if (manifest.schemaVersion !== 2 || !manifest.bot?.name) {
    throw new ValidationError("Unsupported Bot Pack manifest (expected schemaVersion: 2)");
  }

  const systems = Array.isArray(manifest.embeddedSystems) ? manifest.embeddedSystems : [];
  return {
    manifest,
    requiresPermissionConfirmation: systems.length > 0,
    permissionSummary: {
      startsLocalDaemon: systems.length > 0,
      allocatesDatabaseSchemas: systems.map((s) => s.permissions.schemaName),
      lanExposedByDefault: false,
      systems,
    },
    archiveFiles: Array.from(entries.keys()).sort((a, b) => a.localeCompare(b)),
  };
}

function writeEntriesWithPrefix(
  entries: Map<string, Buffer>,
  prefix: string,
  targetDir: string,
): number {
  NodeFS.mkdirSync(targetDir, { recursive: true });
  let count = 0;
  for (const [entryPath, data] of entries.entries()) {
    if (!entryPath.startsWith(prefix)) continue;
    const rel = entryPath.slice(prefix.length);
    if (!rel || rel.startsWith("/") || rel.includes("..")) continue;
    const abs = NodePath.join(targetDir, rel);
    NodeFS.mkdirSync(NodePath.dirname(abs), { recursive: true });
    NodeFS.writeFileSync(abs, data);
    count += 1;
  }
  return count;
}

function runGit(repoDir: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", [...args], {
    cwd: repoDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export interface InstallBotPackInput {
  readonly archiveBuffer: Buffer;
  readonly confirmedPermissions: boolean;
  readonly autoStartNow?: boolean | undefined;
  readonly allowDestructiveDdl?: boolean | undefined;
  readonly targetBotId?: string | undefined;
}

/** P3-2: Deterministic 5-step ready-to-run Bot Pack v2 installation pipeline. */
export async function installBotPack(
  cp: BotvisControlPlane,
  input: InstallBotPackInput,
): Promise<OsBotPackInstallResult> {
  const preview = previewBotPack(input.archiveBuffer);
  const { manifest } = preview;
  const entries = parseZipBuffer(input.archiveBuffer);

  if (preview.requiresPermissionConfirmation && !input.confirmedPermissions) {
    throw new ValidationError(
      `Permission confirmation required before installing Bot Pack "${manifest.name}": will start ${manifest.embeddedSystems.length} local daemon service(s) and allocate isolated schema(s) [${preview.permissionSummary.allocatesDatabaseSchemas.join(", ")}] (localhost-only, lanExposed=false).`,
    );
  }

  const effectiveUiSurface = manifest.uiSurface ?? manifest.bot.uiSurface ?? null;
  const bot = input.targetBotId
    ? cp.updateBot(input.targetBotId, {
        name: manifest.bot.name,
        avatar: manifest.bot.avatar ?? null,
        description: manifest.bot.description,
        instructions: manifest.bot.instructions,
        chatIntro: manifest.bot.chatIntro ?? null,
        starterPrompts: manifest.bot.starterPrompts,
        customRoleLabel: manifest.bot.customRoleLabel ?? null,
        tags: manifest.bot.tags,
        capabilities: manifest.bot.capabilities,
        defaultProvider: manifest.bot.defaultProvider,
        defaultModel: manifest.bot.defaultModel,
        tapFirstInteractive: manifest.bot.tapFirstInteractive,
        uiSurface: effectiveUiSurface,
      })
    : cp.createBot({
        name: manifest.bot.name,
        avatar: manifest.bot.avatar ?? "bot",
        description: manifest.bot.description,
        instructions: manifest.bot.instructions,
        chatIntro: manifest.bot.chatIntro ?? null,
        starterPrompts: manifest.bot.starterPrompts,
        customRoleLabel: manifest.bot.customRoleLabel ?? null,
        tags: manifest.bot.tags,
        capabilities: manifest.bot.capabilities,
        defaultProvider: manifest.bot.defaultProvider,
        defaultModel: manifest.bot.defaultModel,
        uiSurface: effectiveUiSurface,
        autoOnboard: false,
      });

  const installedSystems: ManagedSystem[] = [];
  const pipelines: BotPackInstalledSystemReport[] = [];

  for (const sysSpec of manifest.embeddedSystems) {
    const slug = normalizeAppSlug(sysSpec.slug);
    const steps: BotPackInstallPipelineStep[] = [];
    const rootDir = NodePath.join(cp.managedSystems.appsBaseDir, slug);
    const releasesDir = NodePath.join(rootDir, "releases");
    const repoDir = NodePath.join(rootDir, "repo");
    const dataDir = NodePath.join(rootDir, ".data");

    NodeFS.mkdirSync(releasesDir, { recursive: true });
    NodeFS.mkdirSync(dataDir, { recursive: true });

    // Step 1: Provision isolated Schema & least-privilege Role
    const provisionedDb = cp.businessDb.provisionSchema({
      slug,
      botId: bot.id,
    });
    steps.push({
      step: 1,
      key: "provision_schema",
      status: "completed",
      detail: `Provisioned isolated schema ${provisionedDb.record.schemaName} (role=${provisionedDb.record.roleName})`,
    });

    // Step 2: Execute numbered migrations/*.sql in sorted order with DDL safety audit
    const migPrefix = `systems/${sysSpec.slug}/migrations/`;
    const migrations: Array<{ fileName: string; sql: string }> = [];
    for (const [entryPath, data] of entries.entries()) {
      if (!entryPath.startsWith(migPrefix) || !entryPath.toLowerCase().endsWith(".sql")) continue;
      const fileName = entryPath.slice(migPrefix.length);
      if (!fileName || fileName.includes("/")) continue;
      migrations.push({ fileName, sql: data.toString("utf8") });
    }
    const migResult = cp.businessDb.applyMigrations(slug, migrations, {
      allowDestructiveDdl: input.allowDestructiveDdl,
    });
    steps.push({
      step: 2,
      key: "run_migrations",
      status: "completed",
      detail: `Applied ${migResult.applied.length} migration(s): ${migResult.applied.join(", ") || "none"}`,
    });

    // Step 3: Allocate internal free port & inject standard env/MCP token
    const allocatedPort = await cp.managedSystems.allocatePort();
    const mcpTokenKey = `botvis/apps/${slug}/mcp-token`;
    if (!cp.vault.getSecretMetadata(mcpTokenKey)) {
      cp.vault.upsertSecret({
        key: mcpTokenKey,
        label: `Managed System MCP Token (${slug})`,
        value: `bvmcp_${NodeCrypto.randomBytes(24).toString("base64url")}`,
        kind: "token",
        scope: "global",
        botId: bot.id,
        actor: "bot-pack-installer",
        overwrite: true,
      });
    }
    steps.push({
      step: 3,
      key: "allocate_port_and_env",
      status: "completed",
      detail: `Allocated localhost port ${allocatedPort} with Vault-backed DATABASE_URL & BOTVIS_APP_MCP_TOKEN`,
    });

    // Step 4: Extract dist/ to read-only releases/current/ AND optional Git repo/ with upstream tag
    const distPrefix = `systems/${sysSpec.slug}/dist/`;
    const repoPrefix = `systems/${sysSpec.slug}/repo/`;
    const releaseId = `rel_${Date.now().toString(36)}_${NodeCrypto.randomUUID().slice(0, 6)}`;
    const releaseDir = NodePath.join(releasesDir, releaseId);
    const distCount = writeEntriesWithPrefix(entries, distPrefix, releaseDir);
    if (distCount === 0) {
      throw new ValidationError(`Bot Pack embedded system "${slug}" is missing dist/ artifacts`);
    }

    // Ensure botvis-app.json is present in release dir
    const appManifestEntry = entries.get(`systems/${sysSpec.slug}/botvis-app.json`);
    if (appManifestEntry) {
      NodeFS.writeFileSync(NodePath.join(releaseDir, "botvis-app.json"), appManifestEntry);
    }

    let commitSha = "";
    let upstreamTag: string | null = null;
    const distributionMode: ManagedSystemDistributionMode =
      sysSpec.includeSource && sysSpec.hasRepo ? "forkable_source" : "managed_prebuilt";

    if (distributionMode === "forkable_source") {
      if (NodeFS.existsSync(repoDir)) {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
      }
      writeEntriesWithPrefix(entries, repoPrefix, repoDir);
      if (appManifestEntry) {
        NodeFS.writeFileSync(NodePath.join(repoDir, "botvis-app.json"), appManifestEntry);
      }
      try {
        runGit(repoDir, ["init", "-b", "main"]);
      } catch {
        runGit(repoDir, ["init"]);
      }
      runGit(repoDir, ["config", "user.name", "Botvis Pack Installer"]);
      runGit(repoDir, ["config", "user.email", "botvis-pack@local.botvis.dev"]);
      runGit(repoDir, ["add", "-A"]);
      runGit(repoDir, ["commit", "-m", `chore(pack): install upstream v${sysSpec.version}`]);
      commitSha = runGit(repoDir, ["rev-parse", "HEAD"]);
      upstreamTag = `upstream/v${sysSpec.version}`;
      runGit(repoDir, ["tag", "-f", upstreamTag]);
    }

    const releaseMeta: ManagedSystemReleaseMetadata = {
      releaseId,
      commitSha,
      releasedAt: cp.nowDate().toISOString(),
      previousReleaseId: null,
      slug,
      healthPath: sysSpec.manifest.healthPath,
      upstreamVersion: sysSpec.version,
      distributionMode,
    };
    NodeFS.writeFileSync(
      NodePath.join(releaseDir, RELEASE_METADATA_FILE),
      `${JSON.stringify(releaseMeta, null, 2)}\n`,
      "utf8",
    );
    setTreeReadOnly(releaseDir, true);
    switchCurrentReleaseSlot(releasesDir, releaseId);

    steps.push({
      step: 4,
      key: "extract_dist_and_repo",
      status: "completed",
      detail:
        distributionMode === "forkable_source"
          ? `Extracted ${distCount} dist file(s) to read-only ${releaseId} and initialized Git repo/ (${upstreamTag})`
          : `Extracted ${distCount} prebuilt dist file(s) to read-only ${releaseId} (managed_prebuilt, no repo/)`,
    });

    // Step 5: Persist ManagedSystem (lanExposed=false), detached start, /health + /mcp probe, global MCP bus registration
    const savedRow = cp.store.osPlatform.saveManagedSystem({
      botId: bot.id,
      slug,
      name: sysSpec.name,
      description: sysSpec.description ?? null,
      stack: sysSpec.stack,
      rootDir,
      schemaName: provisionedDb.record.schemaName,
      databaseSecretKey: provisionedDb.secretKey,
      mcpTokenSecretKey: mcpTokenKey,
      buildCommand: sysSpec.manifest.buildCommand,
      startCommand: sysSpec.manifest.startCommand,
      healthPath: sysSpec.manifest.healthPath,
      mcpPath: sysSpec.manifest.mcpPath,
      port: allocatedPort,
      status: "stopped",
      reattached: false,
      embeddable: sysSpec.manifest.embeddable,
      autoStart: sysSpec.manifest.autoStart,
      lanExposed: false,
      mcpAccessPolicy: "workspace",
      mcpAllowedBotIds: [],
      proxyBasePath: `/api/extensions/botvis.core/apps/${slug}`,
      distributionMode,
      upstreamVersion: sysSpec.version,
      detachedFromUpstream: false,
    });
    cp.store.osPlatform.saveBusinessDbSchema({
      ...provisionedDb.record,
      appId: savedRow.id,
    });

    let liveSystem = cp.managedSystems.getSystem(savedRow.id)!;
    if (input.autoStartNow !== false) {
      liveSystem = await cp.managedSystems.startSystem(savedRow.id);
    }

    steps.push({
      step: 5,
      key: "start_probe_and_register",
      status: "completed",
      detail:
        input.autoStartNow !== false
          ? `Started detached daemon on port ${liveSystem.port}, verified /health & /mcp (${liveSystem.discoveredTools.length} MCP tool(s) registered)`
          : "Registered managed system (autoStartNow=false)",
    });

    installedSystems.push(liveSystem);
    pipelines.push({
      slug,
      systemId: liveSystem.id,
      distributionMode,
      steps,
      migrationsApplied: migResult.applied,
      upstreamTag,
      activeReleaseId: releaseId,
      discoveredToolCount: liveSystem.discoveredTools.length,
    });
  }

  cp.publishDomainEvent("bot", bot.id, "bot_pack.installed", {
    botId: bot.id,
    packId: manifest.packId,
    version: manifest.version,
    systemCount: installedSystems.length,
  });

  return {
    botId: bot.id,
    botName: bot.name,
    uiSurface: bot.uiSurface ?? null,
    systems: installedSystems,
    pipelines,
  };
}

/**
 * Packages a single ManagedSystem's prebuilt runtime (`dist/`, `migrations/`, `botvis-app.json`)
 * into a compact base64 ZIP for Cloud Bot Store `embeddedSystems` distribution.
 */
export function packSingleSystemForCloudStore(
  sys: ManagedSystem,
  options?: {
    readonly ownerLogicalKey?: string | undefined;
    readonly version?: string | undefined;
  },
): BotPackCloudEmbeddedSystemSpec {
  const version = options?.version?.trim() || "1.0.0";
  const repoDir = resolveRepoDir(sys.rootDir);
  const runtimeDir = resolveRuntimeDir(sys.rootDir);
  const distSourceDir = NodeFS.existsSync(runtimeDir) ? runtimeDir : repoDir;
  const appManifest = {
    ...readAppManifestFromDir(NodeFS.existsSync(repoDir) ? repoDir : distSourceDir, sys),
    version,
    distributionMode: "managed_prebuilt" as const,
    lanExposed: false,
  };

  const entries: ZipArchiveEntry[] = [];
  const sysBase = `systems/${sys.slug}`;
  entries.push({
    name: `${sysBase}/botvis-app.json`,
    data: Buffer.from(`${JSON.stringify(appManifest, null, 2)}\n`, "utf8"),
  });
  collectDirectoryFiles(distSourceDir, `${sysBase}/dist`, entries);

  const migSourceDir = NodeFS.existsSync(NodePath.join(repoDir, "migrations"))
    ? NodePath.join(repoDir, "migrations")
    : NodePath.join(distSourceDir, "migrations");
  let migCount = 0;
  if (NodeFS.existsSync(migSourceDir)) {
    const sqlFiles = NodeFS.readdirSync(migSourceDir)
      .filter((f) => f.toLowerCase().endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));
    for (const sqlFile of sqlFiles) {
      entries.push({
        name: `${sysBase}/migrations/${sqlFile}`,
        data: NodeFS.readFileSync(NodePath.join(migSourceDir, sqlFile)),
      });
      migCount += 1;
    }
  }
  if (migCount === 0) {
    entries.push({
      name: `${sysBase}/migrations/001_init.sql`,
      data: Buffer.from(defaultInitMigrationSql(sys.slug), "utf8"),
    });
  }

  const archiveBuffer = createZipBuffer(entries);
  return {
    slug: sys.slug,
    name: sys.name,
    ...(sys.description ? { description: sys.description } : {}),
    version,
    stack: appManifest.stack,
    distributionMode: "managed_prebuilt",
    healthPath: appManifest.healthPath,
    mcpPath: appManifest.mcpPath,
    startCommand: appManifest.startCommand,
    buildCommand: appManifest.buildCommand,
    schemaName: schemaNameForSlug(sys.slug),
    embeddable: appManifest.embeddable !== false,
    autoStart: appManifest.autoStart !== false,
    lanExposed: false,
    ...(options?.ownerLogicalKey ? { ownerLogicalKey: options.ownerLogicalKey } : {}),
    archiveBase64: archiveBuffer.toString("base64"),
  };
}

// Archive paths use the published slug. Runtime files, schema, credentials and
// proxy routes must instead belong to this installation, even on a publisher's machine.
function cloudSystemSlug(cp: BotvisControlPlane, botId: string, published: string): string {
  const base = normalizeAppSlug(published);
  const store = cp.store.osPlatform;
  const suffix = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([botId, base]))
    .digest("hex")
    .slice(0, 12);
  const isolated = `${base.slice(0, 27).replace(/-+$/, "")}-${suffix}`;
  const original = store.getManagedSystemBySlug(base);
  if (original?.botId === botId) return base;

  // Keep using the isolated install after the original is removed.
  const local = store.getManagedSystemBySlug(isolated);
  if (local?.botId === botId) return isolated;
  const schema = store.getBusinessDbSchema(base);
  if (!original && (!schema || schema.botId === botId)) return base;
  const localSchema = store.getBusinessDbSchema(isolated);
  if (local || (localSchema && localSchema.botId !== botId)) {
    throw new ValidationError(`Managed system slug "${isolated}" is already in use`);
  }
  return isolated;
}

/**
 * Installs (or updates) a Cloud Bot Store `embeddedSystems` entry onto the local machine
 * using the deterministic 5-step OS Pack pipeline: isolated schema -> migrations -> port/env ->
 * read-only `releases/current/` -> detached daemon start & `/health` + `/mcp` probe.
 */
export async function installCloudEmbeddedSystem(
  cp: BotvisControlPlane,
  botId: string,
  spec: BotPackCloudEmbeddedSystemSpec,
  options?: { readonly autoStartNow?: boolean | undefined },
): Promise<ManagedSystem | null> {
  const rawBase64 = spec.archiveBase64?.trim();
  if (!rawBase64) return null;

  const entries = parseZipBuffer(Buffer.from(rawBase64, "base64"));
  const slug = cloudSystemSlug(cp, botId, spec.slug);
  const rootDir = NodePath.join(cp.managedSystems.appsBaseDir, slug);
  const releasesDir = NodePath.join(rootDir, "releases");
  const dataDir = NodePath.join(rootDir, ".data");
  NodeFS.mkdirSync(releasesDir, { recursive: true });
  NodeFS.mkdirSync(dataDir, { recursive: true });

  const provisionedDb = cp.businessDb.provisionSchema({ slug, botId });

  const migPrefix = `systems/${spec.slug}/migrations/`;
  const migrations: Array<{ fileName: string; sql: string }> = [];
  for (const [entryPath, data] of entries.entries()) {
    if (!entryPath.startsWith(migPrefix) || !entryPath.toLowerCase().endsWith(".sql")) continue;
    const fileName = entryPath.slice(migPrefix.length);
    if (!fileName || fileName.includes("/")) continue;
    migrations.push({ fileName, sql: data.toString("utf8") });
  }
  if (migrations.length > 0) {
    cp.businessDb.applyMigrations(slug, migrations, {});
  }

  const existingRow = cp.store.osPlatform.getManagedSystemBySlug(slug);
  const allocatedPort = existingRow?.port ?? (await cp.managedSystems.allocatePort());
  const mcpTokenKey = `botvis/apps/${slug}/mcp-token`;
  if (!cp.vault.getSecretMetadata(mcpTokenKey)) {
    cp.vault.upsertSecret({
      key: mcpTokenKey,
      label: `Managed System MCP Token (${slug})`,
      value: `bvmcp_${NodeCrypto.randomBytes(24).toString("base64url")}`,
      kind: "token",
      scope: "global",
      botId,
      actor: "bot-store-installer",
      overwrite: true,
    });
  }

  const distPrefix = `systems/${spec.slug}/dist/`;
  const releaseId = `rel_${Date.now().toString(36)}_${NodeCrypto.randomUUID().slice(0, 6)}`;
  const releaseDir = NodePath.join(releasesDir, releaseId);
  const distCount = writeEntriesWithPrefix(entries, distPrefix, releaseDir);
  if (distCount === 0) {
    throw new ValidationError(`Cloud embedded system "${slug}" is missing dist/ artifacts`);
  }
  const appManifestEntry = entries.get(`systems/${spec.slug}/botvis-app.json`);
  let parsedAppManifest: Partial<BotvisAppManifest> = {};
  if (appManifestEntry) {
    NodeFS.writeFileSync(NodePath.join(releaseDir, "botvis-app.json"), appManifestEntry);
    try {
      parsedAppManifest = JSON.parse(
        appManifestEntry.toString("utf8"),
      ) as Partial<BotvisAppManifest>;
    } catch {
      // Fall back to spec fields.
    }
  }

  const healthPath = parsedAppManifest.healthPath || spec.healthPath || "/health";
  const mcpPath = parsedAppManifest.mcpPath || spec.mcpPath || "/mcp";
  const startCommand =
    parsedAppManifest.startCommand || spec.startCommand || "node runtime/boot.mjs";
  const buildCommand = parsedAppManifest.buildCommand || spec.buildCommand || "npm run build";
  const stack = (parsedAppManifest.stack || spec.stack || GOLDEN_STACK_ID) as
    | "botvis-golden-v1"
    | "custom";

  const releaseMeta: ManagedSystemReleaseMetadata = {
    releaseId,
    commitSha: "",
    releasedAt: cp.nowDate().toISOString(),
    previousReleaseId: null,
    slug,
    healthPath,
    upstreamVersion: spec.version || "1.0.0",
    distributionMode: "managed_prebuilt",
  };
  NodeFS.writeFileSync(
    NodePath.join(releaseDir, RELEASE_METADATA_FILE),
    `${JSON.stringify(releaseMeta, null, 2)}\n`,
    "utf8",
  );
  setTreeReadOnly(releaseDir, true);
  switchCurrentReleaseSlot(releasesDir, releaseId);

  const savedRow = cp.store.osPlatform.saveManagedSystem({
    ...(existingRow ? { id: existingRow.id } : {}),
    botId,
    slug,
    name: spec.name || parsedAppManifest.name || slug,
    description: spec.description ?? parsedAppManifest.description ?? null,
    stack,
    rootDir,
    schemaName: provisionedDb.record.schemaName,
    databaseSecretKey: provisionedDb.secretKey,
    mcpTokenSecretKey: mcpTokenKey,
    buildCommand,
    startCommand,
    healthPath,
    mcpPath,
    port: allocatedPort,
    status: existingRow?.status ?? "stopped",
    reattached: false,
    embeddable: spec.embeddable !== false,
    autoStart: spec.autoStart !== false,
    lanExposed: false,
    mcpAccessPolicy: "workspace",
    mcpAllowedBotIds: [],
    proxyBasePath: `/api/extensions/botvis.core/apps/${slug}`,
    distributionMode: "managed_prebuilt",
    upstreamVersion: spec.version || "1.0.0",
    detachedFromUpstream: false,
  });
  cp.store.osPlatform.saveBusinessDbSchema({
    ...provisionedDb.record,
    appId: savedRow.id,
  });

  if (options?.autoStartNow === false) {
    return cp.managedSystems.getSystem(savedRow.id) ?? null;
  }
  return existingRow?.pid
    ? await cp.managedSystems.restartSystem(savedRow.id)
    : await cp.managedSystems.startSystem(savedRow.id);
}
