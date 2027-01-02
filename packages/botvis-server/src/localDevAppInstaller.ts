// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  DEFAULT_BOT_PACK_GUARDRAILS,
  type BotPackCloudEmbeddedSystemSpec,
  type BotPackManifestV2,
  type BotPackMemberSpec,
  type BotPackQuickCommandSpec,
  type BotPackScheduleSpec,
  type BotPackSkillSpec,
  type BotProfile,
  type DataModel,
  type InstallLocalDevAppInput,
  type InstallLocalDevAppResult,
  type UninstallLocalDevAppResult,
} from "@botvis/contracts";
import {
  APP_WORKSPACES_DIRNAME,
  STORE_LISTING_FILE,
  WORKSPACE_METADATA_FILE,
  sanitizeWorkspaceSlug,
} from "./appSourceWorkspace.ts";
import {
  getInstalledBotPack,
  installOrUpdateDevLocalBotPack,
  uninstallBotPack,
} from "./botPackEngine.ts";
import { NotFoundError } from "./errors.ts";
import { resolveRepoDir, resolveRuntimeDir } from "./goldenAppScaffold.ts";
import type { BotvisControlPlane } from "./runtime.ts";
import { buildSideloadPayloadFromWorkspace, type DevSideloadPayload } from "./sandboxManager.ts";
import { createZipBuffer, type ZipArchiveEntry } from "./zipArchive.ts";

const EXCLUDED_ARCHIVE_DIRS = new Set([
  ".git",
  "node_modules",
  ".data",
  ".shadow-staging",
  ".botvis-snapshots",
]);

function readJsonIfExists<T>(filePath: string): T | null {
  try {
    if (!NodeFS.existsSync(filePath)) return null;
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function slugifySegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function isEditableSourceBot(bot: BotProfile): boolean {
  if (bot.protectionMode === "store_protected") return false;
  if (bot.appInstallChannel === "dev_local") return false;
  if (bot.packInstanceId?.startsWith("dev:")) return false;
  return true;
}

function collectFilesIntoZip(dirPath: string, prefix: string, entries: ZipArchiveEntry[]): number {
  if (!NodeFS.existsSync(dirPath)) return 0;
  let count = 0;
  const walk = (curr: string, relBase: string) => {
    for (const item of NodeFS.readdirSync(curr, { withFileTypes: true })) {
      if (EXCLUDED_ARCHIVE_DIRS.has(item.name)) continue;
      const abs = NodePath.join(curr, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) {
        walk(abs, rel);
      } else if (item.isFile()) {
        entries.push({ name: `${prefix}/${rel}`, data: NodeFS.readFileSync(abs) });
        count += 1;
      }
    }
  };
  walk(dirPath, "");
  return count;
}

function buildPayloadFromLiveSourceBots(
  cp: BotvisControlPlane,
  slug: string,
  sourceBots: ReadonlyArray<BotProfile>,
  versionLabelOverride?: string,
): DevSideloadPayload {
  const workspaceDir = NodePath.join(cp.dataDirLayout.dataDir, APP_WORKSPACES_DIRNAME, slug);
  const wsMeta =
    readJsonIfExists<Record<string, unknown>>(
      NodePath.join(workspaceDir, WORKSPACE_METADATA_FILE),
    ) ?? {};
  const listing =
    readJsonIfExists<Record<string, unknown>>(NodePath.join(workspaceDir, STORE_LISTING_FILE)) ??
    {};

  const baseVersion =
    (typeof wsMeta.baseVersion === "string" && wsMeta.baseVersion.trim()) ||
    (typeof listing.version === "string" && listing.version.trim()) ||
    "0.1.0";
  const versionLabel = versionLabelOverride?.trim() || `${baseVersion}-dev`;

  const members: BotPackMemberSpec[] = [];
  const managedSystems: BotPackCloudEmbeddedSystemSpec[] = [];
  const aggregatedDataModels: DataModel[] = [];
  const usedKeys = new Set<string>();
  const seenSystemSlugs = new Set<string>();

  for (const [idx, bot] of sourceBots.entries()) {
    let logicalKey = slugifySegment(
      bot.packLogicalKey || (sourceBots.length === 1 ? "main" : bot.name),
      `member-${idx + 1}`,
    );
    if (usedKeys.has(logicalKey)) {
      logicalKey = `${logicalKey}-${idx + 1}`;
    }
    usedKeys.add(logicalKey);

    const skills: BotPackSkillSpec[] = cp.store.governance
      .listBotSkills(bot.id)
      .filter((sk) => sk.enabled)
      .map((sk, skIdx) => ({
        slug: slugifySegment(sk.name, `skill-${skIdx + 1}`),
        name: sk.name,
        description: sk.description || undefined,
        content: sk.content,
      }));

    const schedules: BotPackScheduleSpec[] = cp.store.schedules
      .listSchedules(bot.id)
      .map((sc, scIdx) => ({
        logicalKey: slugifySegment(sc.name, `schedule-${scIdx + 1}`),
        name: sc.name,
        cron: sc.cron,
        timezone: sc.timezone,
        promptTemplate: sc.promptTemplate,
        notifyPolicy: sc.notifyPolicy,
      }));

    const quickCommands: BotPackQuickCommandSpec[] = cp.store.quickCommands
      .listCommands({ scope: "bot", botId: bot.id })
      .map((qc, qcIdx) => ({
        logicalKey: slugifySegment(qc.name, `command-${qcIdx + 1}`),
        name: qc.name,
        description: qc.description ?? undefined,
        command: qc.command,
        category: qc.category,
        confirmBeforeRun: qc.confirmBeforeRun,
      }));

    const workspaceDataModels = readJsonIfExists<DataModel[]>(
      NodePath.join(workspaceDir, "members", logicalKey, "data-models.json"),
    );
    if (Array.isArray(workspaceDataModels) && workspaceDataModels.length > 0) {
      aggregatedDataModels.push(...workspaceDataModels);
    }

    members.push({
      logicalKey,
      name: bot.name,
      customRoleLabel: bot.customRoleLabel ?? undefined,
      avatar: bot.avatar ?? undefined,
      description: bot.description ?? undefined,
      instructions: bot.instructions ?? "",
      chatIntro: bot.chatIntro ?? null,
      starterPrompts: bot.starterPrompts ?? [],
      role: bot.role,
      permissionMode: bot.permissionMode ?? undefined,
      skills,
      schedules,
      quickCommands,
      linkedCapabilities: bot.enabledConnectorSlots ?? [],
      capabilitySlotKeys: bot.enabledConnectorSlots ?? [],
      toolWhitelist: bot.toolWhitelist,
      suggestedTags: (bot.tags ?? []).filter(
        (tag) =>
          !tag.startsWith("store:") &&
          !tag.startsWith("pack-instance:") &&
          tag !== "channel:store_prod" &&
          tag !== "channel:dev_local",
      ),
      guardrails: {
        maxTurnsPerRun:
          bot.guardrails?.maxTurnsPerRun ?? DEFAULT_BOT_PACK_GUARDRAILS.maxTurnsPerRun,
        maxSubtasksPerRun:
          bot.guardrails?.maxSubtasksPerRun ?? DEFAULT_BOT_PACK_GUARDRAILS.maxSubtasksPerRun,
        scheduleConsecutiveFailureLimit:
          bot.guardrails?.scheduleConsecutiveFailureLimit ??
          DEFAULT_BOT_PACK_GUARDRAILS.scheduleConsecutiveFailureLimit,
      },
      ...(bot.uiSurface ? { uiSurface: bot.uiSurface } : {}),
    });

    const ownedSystems = cp.managedSystems.listSystems({ botId: bot.id });
    for (const sys of ownedSystems) {
      if (seenSystemSlugs.has(sys.slug)) continue;
      seenSystemSlugs.add(sys.slug);

      const zipEntries: ZipArchiveEntry[] = [];
      const runtimeDir = resolveRuntimeDir(sys.rootDir);
      const repoDir = resolveRepoDir(sys.rootDir);
      const wsSysDir = NodePath.join(workspaceDir, "systems", sys.slug);
      const wsDistDir = NodePath.join(wsSysDir, "dist");
      const repoDistDir = NodePath.join(repoDir, "dist");

      const chosenDist = NodeFS.existsSync(runtimeDir)
        ? runtimeDir
        : NodeFS.existsSync(wsDistDir)
          ? wsDistDir
          : NodeFS.existsSync(repoDistDir)
            ? repoDistDir
            : null;
      if (chosenDist) {
        collectFilesIntoZip(chosenDist, `systems/${sys.slug}/dist`, zipEntries);
      }

      const migDir = NodeFS.existsSync(NodePath.join(repoDir, "migrations"))
        ? NodePath.join(repoDir, "migrations")
        : NodeFS.existsSync(NodePath.join(runtimeDir, "migrations"))
          ? NodePath.join(runtimeDir, "migrations")
          : NodeFS.existsSync(NodePath.join(wsSysDir, "migrations"))
            ? NodePath.join(wsSysDir, "migrations")
            : null;
      if (migDir) {
        collectFilesIntoZip(migDir, `systems/${sys.slug}/migrations`, zipEntries);
      }

      const appJsonCandidates = [
        NodePath.join(runtimeDir, "botvis-app.json"),
        NodePath.join(repoDir, "botvis-app.json"),
        NodePath.join(wsSysDir, "botvis-app.json"),
      ];
      const existingAppJson = appJsonCandidates.find((p) => NodeFS.existsSync(p));
      if (existingAppJson) {
        zipEntries.push({
          name: `systems/${sys.slug}/botvis-app.json`,
          data: NodeFS.readFileSync(existingAppJson),
        });
      }

      managedSystems.push({
        slug: sys.slug,
        name: sys.name || sys.slug,
        description: sys.description ?? undefined,
        version: versionLabel,
        stack: sys.stack === "custom" ? "custom" : "botvis-golden-v1",
        distributionMode: "forkable_source",
        ownerLogicalKey: logicalKey,
        healthPath: sys.healthPath || "/health",
        mcpPath: sys.mcpPath || "/mcp",
        startCommand: sys.startCommand || "node runtime/boot.mjs",
        buildCommand: sys.buildCommand || "npm run build",
        embeddable: sys.embeddable !== false,
        autoStart: sys.autoStart !== false,
        lanExposed: false,
        ...(zipEntries.length > 0
          ? { archiveBase64: createZipBuffer(zipEntries).toString("base64") }
          : {}),
      });
    }
  }

  const primary = sourceBots[0]!;
  const manifest: BotPackManifestV2 = {
    schemaVersion: 2,
    slug,
    name: (typeof listing.name === "string" && listing.name.trim()) || primary.name || slug,
    version: versionLabel,
    description:
      (typeof listing.description === "string" && listing.description.trim()) ||
      primary.description ||
      slug,
    category: (typeof listing.category === "string" && listing.category.trim()) || "general",
    kind: members.length > 1 ? "cluster" : "single",
    avatar:
      (typeof listing.avatar === "string" && listing.avatar.trim()) || primary.avatar || undefined,
    recommendedModelHint: primary.defaultModel ?? undefined,
    os: ["darwin", "win32", "linux"],
    recommendedModelTier: "coding",
    permissions: {
      directories: [],
      outboundDomains: [],
      secrets: [],
      connectors: [],
      defaultPermissionMode: primary.permissionMode ?? "approval_required",
    },
    capabilitySlots: [],
    dependencies: [],
    bots: members,
    ...(aggregatedDataModels.length > 0 ? { dataModels: aggregatedDataModels } : {}),
    ...(managedSystems.length > 0 ? { embeddedSystems: managedSystems } : {}),
    protectionMode: "local_share",
    publisherType: "developer",
  };

  return {
    slug,
    manifest,
    versionLabel,
    ...(managedSystems.length > 0 ? { managedSystems } : {}),
    ...(aggregatedDataModels.length > 0 ? { dataModels: aggregatedDataModels } : {}),
  };
}

function resolveLinkedSourceBots(
  cp: BotvisControlPlane,
  slug: string,
  requestedBotIds?: ReadonlyArray<string>,
): BotProfile[] {
  const workspaceDir = NodePath.join(cp.dataDirLayout.dataDir, APP_WORKSPACES_DIRNAME, slug);
  const wsMeta = readJsonIfExists<{ linkedBotIds?: string[] }>(
    NodePath.join(workspaceDir, WORKSPACE_METADATA_FILE),
  );
  const storeLinkedIds = cp.gateway
    .getLocalBotStoreLinks()
    .filter((link) => link.role === "published" && link.slug === slug)
    .map((link) => link.botId);

  const candidateIds = [
    ...new Set([
      ...(requestedBotIds ?? []),
      ...(Array.isArray(wsMeta?.linkedBotIds) ? wsMeta.linkedBotIds : []),
      ...storeLinkedIds,
    ]),
  ].filter(Boolean);

  const bots: BotProfile[] = [];
  for (const id of candidateIds) {
    const bot = cp.store.getBot(id);
    if (bot && isEditableSourceBot(bot)) {
      bots.push(bot);
    }
  }
  return bots;
}

/**
 * Installs or hot-updates a developer app directly into the current Botvis runtime as an
 * isolated `dev:<slug>` (`dev_local`) test copy, just like installing an AI App from the Store.
 * Never spawns an external server or browser window and never touches the source Bot or `store_prod` copy.
 */
export async function installLocalDevApp(
  cp: BotvisControlPlane,
  slug: string,
  input?: InstallLocalDevAppInput,
): Promise<InstallLocalDevAppResult> {
  const safeSlug = sanitizeWorkspaceSlug(slug);
  const sourceBots = resolveLinkedSourceBots(cp, safeSlug, input?.botIds);

  const payload =
    sourceBots.length > 0
      ? buildPayloadFromLiveSourceBots(cp, safeSlug, sourceBots, input?.versionLabel)
      : buildSideloadPayloadFromWorkspace(cp.dataDirLayout.dataDir, {
          slug: safeSlug,
          versionLabel: input?.versionLabel,
        });

  const installed = await installOrUpdateDevLocalBotPack(cp, {
    slug: payload.slug,
    manifest: payload.manifest,
    versionLabel: payload.versionLabel,
    managedSystems: payload.managedSystems,
    dataModels: payload.dataModels,
    autoStartSystems: input?.autoStartSystems ?? true,
  });

  return {
    ok: true,
    slug: safeSlug,
    packInstanceId: installed.packInstanceId,
    primaryBotId: installed.primaryBotId,
    installedBotIds: installed.bots.map((bot) => bot.id),
    devBuildVersion: installed.devBuildVersion,
    systemSlugs: installed.systemSlugs,
    updated: installed.updated,
    warnings: installed.warnings,
  };
}

/**
 * Cleanly uninstalls a local `dev:<slug>` test app copy and stops/removes its isolated `-dev`
 * managed systems without affecting the developer's source Bot or any `store_prod` installation.
 */
export async function uninstallLocalDevApp(
  cp: BotvisControlPlane,
  slug: string,
): Promise<UninstallLocalDevAppResult> {
  const safeSlug = sanitizeWorkspaceSlug(slug);
  const packInstanceId = `dev:${safeSlug}`;
  const lock = getInstalledBotPack(cp, packInstanceId);
  if (!lock) {
    throw new NotFoundError(`Installed DEV test app "${safeSlug}" not found.`);
  }

  const botIds = Object.values(lock.memberMap).map((member) => member.botId);
  const deletedSystemSlugs: string[] = [];
  for (const botId of botIds) {
    const ownedSystems = cp.managedSystems.listSystems({ botId });
    for (const sys of ownedSystems) {
      try {
        await cp.managedSystems.deleteSystem(sys.id, { removeFiles: true });
        deletedSystemSlugs.push(sys.slug);
      } catch {
        // Best-effort cleanup so uninstall cannot get stuck.
      }
    }
  }

  const removed = uninstallBotPack(cp, packInstanceId, {
    dataDisposition: "purge",
    memoryDisposition: "purge",
  });

  return {
    ok: true,
    slug: safeSlug,
    packInstanceId,
    deletedBotIds: removed.deletedBotIds,
    deletedSystemSlugs,
  };
}
