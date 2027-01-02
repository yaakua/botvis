// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";
import * as NodeURL from "node:url";
import {
  BOTVIS_HTTP_ROUTES,
  DEFAULT_BOT_PACK_GUARDRAILS,
  type BotPackCloudEmbeddedSystemSpec,
  type BotPackManifestV2,
  type BotPackMemberSpec,
  type BotPackQuickCommandSpec,
  type BotPackScheduleSpec,
  type BotPackSkillSpec,
  type BotStarterPrompt,
  type DataModel,
  type SandboxEnvironmentInstance,
  type SandboxEnvironmentMode,
  type SandboxEnvironmentStatus,
  type SandboxRuntimeBannerInfo,
  type SideloadSandboxAppInput,
  type SideloadSandboxAppResult,
  type StartSandboxEnvironmentInput,
} from "@botvis/contracts";
import { DEFAULT_ASSET_HUB_PORT } from "@botvis/execution";
import { installOrUpdateDevLocalBotPack, type DevLocalBotPackInput } from "./botPackEngine.ts";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import type { BotvisControlPlane } from "./runtime.ts";
import { createZipBuffer, type ZipArchiveEntry } from "./zipArchive.ts";

const REGISTRY_VERSION = 1;
const DEFAULT_READY_TIMEOUT_MS = 45_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const SANDBOX_PROFILES_DIRNAME = "sandbox-profiles";
const SANDBOX_REGISTRY_FILENAME = "registry.json";

export interface DevSideloadPayload {
  readonly slug: string;
  readonly manifest: BotPackManifestV2;
  readonly versionLabel?: string | undefined;
  readonly managedSystems?: ReadonlyArray<BotPackCloudEmbeddedSystemSpec> | undefined;
  readonly dataModels?: ReadonlyArray<DataModel> | undefined;
  readonly autoStartSystems?: boolean | undefined;
}

interface PersistedSandboxEntry {
  id: string;
  profileId: string;
  label: string;
  mode: SandboxEnvironmentMode;
  inheritHostMcp: boolean;
  dataDir: string;
  createdAt: string;
  lastStartedAt: string | null;
  sideloadedSlugs: string[];
  adminToken?: string | undefined;
  port?: number | null | undefined;
  assetHubPort?: number | null | undefined;
  pid?: number | null | undefined;
  error?: string | undefined;
}

interface PersistedSandboxRegistry {
  version: typeof REGISTRY_VERSION;
  profiles: PersistedSandboxEntry[];
}

interface RunningSandboxHandle {
  child: NodeChildProcess.ChildProcess;
  adminToken: string;
  port: number;
  assetHubPort: number;
  url: string;
}

export interface CliInvocation {
  readonly command: string;
  readonly argsPrefix: ReadonlyArray<string>;
}

export interface SandboxEnvironmentManagerOptions {
  readonly hostDataDir: string;
  readonly postgresAdminUrl?: string | undefined;
  readonly spawnOverride?: typeof NodeChildProcess.spawn | undefined;
  readonly execFileOverride?: typeof NodeChildProcess.execFileSync | undefined;
  readonly fetchOverride?: typeof fetch | undefined;
  readonly cliEntrypointOverride?: CliInvocation | undefined;
  readonly readyTimeoutMs?: number | undefined;
  readonly stopTimeoutMs?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly buildSideloadPayload?:
    | ((input: SideloadSandboxAppInput) => Promise<DevSideloadPayload> | DevSideloadPayload)
    | undefined;
}

export function getRuntimeBannerInfo(dataDir?: string | null): SandboxRuntimeBannerInfo {
  const isSandbox = process.env.BOTVIS_SANDBOX_MODE === "1";
  if (!isSandbox) {
    return {
      isSandbox: false,
      mode: null,
      profileId: null,
      inheritHostMcp: false,
      assetHubPort: null,
      dataDir: dataDir ?? null,
    };
  }
  const rawMode = process.env.BOTVIS_SANDBOX_ENV_MODE?.trim();
  const mode: SandboxEnvironmentMode = rawMode === "fresh" ? "fresh" : "persistent";
  const rawPort = Number(process.env.BOTVIS_ASSET_HUB_PORT);
  return {
    isSandbox: true,
    mode,
    profileId: process.env.BOTVIS_SANDBOX_PROFILE_ID?.trim() || "default",
    inheritHostMcp: process.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP !== "0",
    assetHubPort: Number.isInteger(rawPort) && rawPort > 0 ? rawPort : null,
    dataDir: dataDir ?? process.env.BOTVIS_DATA_DIR?.trim() ?? null,
  };
}

function sanitizeProfileId(raw: string | undefined): string {
  const cleaned = (raw ?? "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "default";
}

function formatCompactTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

export function extractShortProfileId(
  entry: Pick<PersistedSandboxEntry, "mode" | "profileId">,
): string {
  if (entry.mode === "fresh") {
    const parts = entry.profileId.split("-");
    const last = parts[parts.length - 1] ?? entry.profileId;
    return (
      last
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "")
        .slice(0, 16) || "default"
    );
  }
  return (
    entry.profileId
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 16) || "default"
  );
}

export async function allocateFreeLoopbackPort(
  excludePorts: ReadonlySet<number> = new Set(),
): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = NodeNet.createServer();
      server.unref();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const bound =
          addr && typeof addr === "object" && typeof addr.port === "number" ? addr.port : 0;
        server.close((closeErr) => {
          if (closeErr) reject(closeErr);
          else resolve(bound);
        });
      });
    });
    if (port > 0 && !excludePorts.has(port)) {
      return port;
    }
  }
  throw new Error("Failed to allocate a free loopback TCP port for sandbox runtime.");
}

const CLI_ENTRYPOINT_PATTERN = /(?:^|[/\\])(?:dist[/\\]bin\.mjs|src[/\\]bin\.ts|bin[/\\]t3\.mjs)$/;
const MAX_CHILD_OUTPUT_BUFFER_CHARS = 16_384;
const MAX_CHILD_ERROR_SUMMARY_CHARS = 400;

const HOST_SERVER_ENV_KEYS_TO_STRIP = [
  "T3CODE_BOOTSTRAP_FD",
  "UPCOMPUTER_BOOTSTRAP_FD",
  "BOTVIS_BOOTSTRAP_FD",
  "T3CODE_MODE",
  "UPCOMPUTER_MODE",
  "BOTVIS_MODE",
  "T3CODE_PORT",
  "UPCOMPUTER_PORT",
  "BOTVIS_PORT",
  "T3CODE_HOST",
  "UPCOMPUTER_HOST",
  "BOTVIS_HOST",
  "T3CODE_LAN",
  "UPCOMPUTER_LAN",
  "BOTVIS_LAN",
  "T3CODE_TAILSCALE_SERVE",
  "UPCOMPUTER_TAILSCALE_SERVE",
  "BOTVIS_TAILSCALE_SERVE",
  "T3CODE_TAILSCALE_SERVE_PORT",
  "UPCOMPUTER_TAILSCALE_SERVE_PORT",
  "BOTVIS_TAILSCALE_SERVE_PORT",
  "T3CODE_DEV_AUTH_TOKEN",
  "UPCOMPUTER_DEV_AUTH_TOKEN",
  "BOTVIS_DEV_AUTH_TOKEN",
  "T3CODE_TRACE_FILE",
  "UPCOMPUTER_TRACE_FILE",
  "BOTVIS_TRACE_FILE",
  "T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD",
  "UPCOMPUTER_AUTO_BOOTSTRAP_PROJECT_FROM_CWD",
  "BOTVIS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD",
  "T3_SERVICE_LAUNCHER_CONTEXT",
  "VITE_DEV_SERVER_URL",
] as const;

export interface ResolveCliInvocationOptions {
  readonly isSea?: boolean | undefined;
  readonly execPath?: string | undefined;
  readonly argv1?: string | undefined;
  readonly moduleDir?: string | undefined;
}

function isRegularFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isRecognizedCliEntrypoint(filePath: string): boolean {
  if (!isRegularFile(filePath)) return false;
  if (CLI_ENTRYPOINT_PATTERN.test(filePath)) return true;
  try {
    return CLI_ENTRYPOINT_PATTERN.test(NodeFS.realpathSync(filePath));
  } catch {
    return false;
  }
}

export function resolveBotvisCliInvocation(options?: ResolveCliInvocationOptions): CliInvocation {
  const execPath = options?.execPath ?? process.execPath;
  const isSea = options?.isSea ?? NodeSea.isSea();
  if (isSea) {
    return { command: execPath, argsPrefix: [] };
  }

  const rawArgv1 = options?.argv1 !== undefined ? options.argv1 : process.argv[1];
  const argvEntry = rawArgv1 ? NodePath.resolve(rawArgv1) : "";
  if (argvEntry && isRecognizedCliEntrypoint(argvEntry)) {
    return { command: execPath, argsPrefix: [argvEntry] };
  }

  const moduleDir = options?.moduleDir ?? NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const siblingBundledEntry = NodePath.join(moduleDir, "bin.mjs");
  if (isRegularFile(siblingBundledEntry)) {
    return { command: execPath, argsPrefix: [siblingBundledEntry] };
  }

  const repoRoot = NodePath.resolve(moduleDir, "..", "..", "..");
  const builtEntry = NodePath.join(repoRoot, "apps", "server", "dist", "bin.mjs");
  if (isRegularFile(builtEntry)) {
    return { command: execPath, argsPrefix: [builtEntry] };
  }
  const sourceEntry = NodePath.join(repoRoot, "apps", "server", "src", "bin.ts");
  return { command: execPath, argsPrefix: [sourceEntry] };
}

export function buildSandboxChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: {
    readonly dataDir: string;
    readonly mode?: SandboxEnvironmentMode | undefined;
    readonly profileId?: string | undefined;
    readonly schemaId?: string | undefined;
    readonly hostDataDir?: string | undefined;
    readonly inheritHostMcp?: boolean | undefined;
    readonly assetHubPort?: number | undefined;
    readonly adminToken?: string | undefined;
  },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of HOST_SERVER_ENV_KEYS_TO_STRIP) {
    delete env[key];
  }
  env.BOTVIS_DATA_DIR = overrides.dataDir;
  env.BOTVIS_HOME = overrides.dataDir;
  env.BOTVIS_HOME_DIR = overrides.dataDir;
  env.UPCOMPUTER_HOME = overrides.dataDir;
  env.T3CODE_HOME = overrides.dataDir;
  env.BOTVIS_SANDBOX_MODE = "1";
  if (overrides.mode !== undefined) {
    env.BOTVIS_SANDBOX_ENV_MODE = overrides.mode;
  }
  if (overrides.profileId !== undefined) {
    env.BOTVIS_SANDBOX_PROFILE_ID = overrides.profileId;
  }
  if (overrides.schemaId !== undefined) {
    env.BOTVIS_SANDBOX_SCHEMA_ID = overrides.schemaId;
  }
  if (overrides.hostDataDir !== undefined) {
    env.BOTVIS_SANDBOX_HOST_DATA_DIR = overrides.hostDataDir;
  }
  if (overrides.inheritHostMcp !== undefined) {
    env.BOTVIS_SANDBOX_INHERIT_HOST_MCP = overrides.inheritHostMcp ? "1" : "0";
  }
  if (overrides.assetHubPort !== undefined) {
    env.BOTVIS_ASSET_HUB_PORT = String(overrides.assetHubPort);
  }
  if (overrides.adminToken !== undefined) {
    env.BOTVIS_SANDBOX_ADMIN_TOKEN = overrides.adminToken;
  }
  return env;
}

function summarizeProcessOutput(raw: string): string {
  const cleaned = raw
    .replace(/\u001B\[[0-9;]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (cleaned.length === 0) return "";
  const tail = cleaned.slice(-6).join(" | ");
  return tail.length > MAX_CHILD_ERROR_SUMMARY_CHARS
    ? `...${tail.slice(-(MAX_CHILD_ERROR_SUMMARY_CHARS - 3))}`
    : tail;
}

function isPidAlive(pid: number | null | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function parseReadinessUrlFromOutput(chunk: string): string | null {
  const connMatch = /Connection string:\s*(https?:\/\/[^\s]+)/i.exec(chunk);
  if (connMatch?.[1]) return connMatch[1];
  const pairMatch = /Pairing URL:\s*(https?:\/\/[^\s]+)/i.exec(chunk);
  if (pairMatch?.[1]) return pairMatch[1];
  return null;
}

function readJsonIfExists<T>(filePath: string, fallback: T): T {
  try {
    if (!NodeFS.existsSync(filePath)) return fallback;
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function collectFilesIntoZip(dirPath: string, prefix: string, entries: ZipArchiveEntry[]): void {
  if (!NodeFS.existsSync(dirPath)) return;
  const walk = (curr: string, relBase: string) => {
    for (const item of NodeFS.readdirSync(curr, { withFileTypes: true })) {
      if (item.name === ".git" || item.name === "node_modules" || item.name === ".data") continue;
      const abs = NodePath.join(curr, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      if (item.isDirectory()) walk(abs, rel);
      else if (item.isFile())
        entries.push({ name: `${prefix}/${rel}`, data: NodeFS.readFileSync(abs) });
    }
  };
  walk(dirPath, "");
}

export function buildSideloadPayloadFromWorkspace(
  hostDataDir: string,
  input: SideloadSandboxAppInput,
): DevSideloadPayload {
  const slug = input.slug.trim();
  if (!slug || /[\\/]|\.\./.test(slug)) {
    throw new ValidationError(`Invalid app workspace slug "${input.slug}".`);
  }
  const workspaceDir = NodePath.join(hostDataDir, "app-workspaces", slug);
  if (!NodeFS.existsSync(workspaceDir)) {
    throw new NotFoundError(
      `App workspace "${slug}" not found at ${workspaceDir}. Sync workspace or pass a custom sideload payload.`,
    );
  }

  const wsMeta = readJsonIfExists<Record<string, unknown>>(
    NodePath.join(workspaceDir, "botvis-app-workspace.json"),
    {},
  );
  const listing = readJsonIfExists<Record<string, unknown>>(
    NodePath.join(workspaceDir, "store-listing.json"),
    {},
  );
  const membersDir = NodePath.join(workspaceDir, "members");
  const bots: BotPackMemberSpec[] = [];
  const aggregatedDataModels: DataModel[] = [];

  if (NodeFS.existsSync(membersDir)) {
    const logicalDirs = NodeFS.readdirSync(membersDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const logicalKey of logicalDirs) {
      const mDir = NodePath.join(membersDir, logicalKey);
      const profile = readJsonIfExists<Record<string, unknown>>(
        NodePath.join(mDir, "profile.json"),
        {},
      );
      const instructionsPath = NodePath.join(mDir, "instructions.md");
      const instructions = NodeFS.existsSync(instructionsPath)
        ? NodeFS.readFileSync(instructionsPath, "utf8")
        : "";
      const skills: BotPackSkillSpec[] = [];
      const skillsDir = NodePath.join(mDir, "skills");
      if (NodeFS.existsSync(skillsDir)) {
        for (const sDir of NodeFS.readdirSync(skillsDir, { withFileTypes: true })) {
          if (!sDir.isDirectory()) continue;
          const skillMdPath = NodePath.join(skillsDir, sDir.name, "SKILL.md");
          if (NodeFS.existsSync(skillMdPath)) {
            skills.push({
              slug: sDir.name,
              name: sDir.name,
              content: NodeFS.readFileSync(skillMdPath, "utf8"),
            });
          }
        }
      }
      const schedules = readJsonIfExists<BotPackScheduleSpec[]>(
        NodePath.join(mDir, "schedules.json"),
        [],
      );
      const quickCommands = readJsonIfExists<BotPackQuickCommandSpec[]>(
        NodePath.join(mDir, "quick-commands.json"),
        [],
      );
      const dataModels = readJsonIfExists<DataModel[]>(NodePath.join(mDir, "data-models.json"), []);
      if (Array.isArray(dataModels)) {
        aggregatedDataModels.push(...dataModels);
      }

      bots.push({
        logicalKey,
        name:
          (typeof profile.name === "string" && profile.name.trim()) ||
          (typeof listing.name === "string" && listing.name.trim()) ||
          slug,
        customRoleLabel:
          typeof profile.customRoleLabel === "string" ? profile.customRoleLabel : undefined,
        avatar: typeof profile.avatar === "string" ? profile.avatar : undefined,
        description:
          typeof profile.description === "string"
            ? profile.description
            : typeof listing.description === "string"
              ? listing.description
              : undefined,
        instructions,
        chatIntro: typeof profile.chatIntro === "string" ? profile.chatIntro : null,
        starterPrompts: Array.isArray(profile.starterPrompts)
          ? (profile.starterPrompts as BotStarterPrompt[])
          : [],
        skills,
        schedules: Array.isArray(schedules) ? schedules : [],
        quickCommands: Array.isArray(quickCommands) ? quickCommands : [],
        linkedCapabilities: Array.isArray(profile.linkedCapabilities)
          ? (profile.linkedCapabilities as string[])
          : [],
        capabilitySlotKeys: Array.isArray(profile.capabilitySlotKeys)
          ? (profile.capabilitySlotKeys as string[])
          : [],
        toolWhitelist: Array.isArray(profile.toolWhitelist)
          ? (profile.toolWhitelist as string[])
          : undefined,
        suggestedTags: Array.isArray(profile.suggestedTags)
          ? (profile.suggestedTags as string[])
          : [],
        guardrails: { ...DEFAULT_BOT_PACK_GUARDRAILS },
      });
    }
  }

  if (bots.length === 0) {
    throw new ValidationError(
      `App workspace "${slug}" has no member definitions under ${membersDir}.`,
    );
  }

  const managedSystems: BotPackCloudEmbeddedSystemSpec[] = [];
  const systemsDir = NodePath.join(workspaceDir, "systems");
  if (NodeFS.existsSync(systemsDir)) {
    for (const entry of NodeFS.readdirSync(systemsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sysSlug = entry.name;
      const sysDir = NodePath.join(systemsDir, sysSlug);
      const appJson = readJsonIfExists<Record<string, unknown>>(
        NodePath.join(sysDir, "botvis-app.json"),
        {},
      );
      const zipEntries: ZipArchiveEntry[] = [];
      const distDir = NodePath.join(sysDir, "dist");
      if (NodeFS.existsSync(distDir)) {
        collectFilesIntoZip(distDir, `systems/${sysSlug}/dist`, zipEntries);
      }
      const migDir = NodePath.join(sysDir, "migrations");
      if (NodeFS.existsSync(migDir)) {
        collectFilesIntoZip(migDir, `systems/${sysSlug}/migrations`, zipEntries);
      }
      const appJsonPath = NodePath.join(sysDir, "botvis-app.json");
      if (NodeFS.existsSync(appJsonPath)) {
        zipEntries.push({
          name: `systems/${sysSlug}/botvis-app.json`,
          data: NodeFS.readFileSync(appJsonPath),
        });
      }
      managedSystems.push({
        slug: sysSlug,
        name: (typeof appJson.name === "string" && appJson.name.trim()) || sysSlug,
        description: typeof appJson.description === "string" ? appJson.description : undefined,
        version:
          input.versionLabel || (typeof appJson.version === "string" ? appJson.version : "dev"),
        stack: appJson.stack === "custom" ? "custom" : "botvis-golden-v1",
        distributionMode: "forkable_source",
        healthPath: typeof appJson.healthPath === "string" ? appJson.healthPath : "/health",
        mcpPath: typeof appJson.mcpPath === "string" ? appJson.mcpPath : "/mcp",
        startCommand:
          typeof appJson.startCommand === "string" ? appJson.startCommand : "node runtime/boot.mjs",
        buildCommand:
          typeof appJson.buildCommand === "string" ? appJson.buildCommand : "npm run build",
        embeddable: appJson.embeddable !== false,
        autoStart: appJson.autoStart !== false,
        lanExposed: false,
        ...(zipEntries.length > 0
          ? { archiveBase64: createZipBuffer(zipEntries).toString("base64") }
          : {}),
      });
    }
  }

  const baseVersion =
    (typeof wsMeta.baseVersion === "string" && wsMeta.baseVersion.trim()) ||
    (typeof listing.version === "string" && listing.version.trim()) ||
    "0.1.0";
  const versionLabel = input.versionLabel?.trim() || `${baseVersion}-dev`;
  const manifest: BotPackManifestV2 = {
    schemaVersion: 2,
    slug,
    name: (typeof listing.name === "string" && listing.name.trim()) || bots[0]!.name,
    version: versionLabel,
    description:
      (typeof listing.description === "string" && listing.description.trim()) ||
      bots[0]!.description ||
      slug,
    category: (typeof listing.category === "string" && listing.category.trim()) || "general",
    kind: bots.length > 1 ? "cluster" : "single",
    avatar: typeof listing.avatar === "string" ? listing.avatar : bots[0]!.avatar,
    os: ["darwin", "win32", "linux"],
    recommendedModelTier: "coding",
    permissions: {
      directories: [],
      outboundDomains: [],
      secrets: [],
      connectors: [],
      defaultPermissionMode: "approval_required",
    },
    capabilitySlots: [],
    dependencies: [],
    bots,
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

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length === 0 || expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return NodeCrypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Validates the host->sandbox loopback admin token and installs/hot-updates `dev:<slug>`.
 */
export async function receiveSandboxSideload(
  cp: BotvisControlPlane,
  payload: DevSideloadPayload,
  headers: {
    readonly sandboxToken?: string | null | undefined;
    readonly authorization?: string | null | undefined;
  },
  options?: {
    readonly allowNonSandboxForTest?: boolean | undefined;
    readonly expectedTokenOverride?: string | undefined;
  },
): Promise<SideloadSandboxAppResult> {
  if (!options?.allowNonSandboxForTest && process.env.BOTVIS_SANDBOX_MODE !== "1") {
    throw new ForbiddenError("receive-sideload is only accepted inside a sandbox runtime.");
  }
  const expectedToken =
    options?.expectedTokenOverride ?? process.env.BOTVIS_SANDBOX_ADMIN_TOKEN?.trim() ?? "";
  let providedToken = headers.sandboxToken?.trim() ?? "";
  if (!providedToken && headers.authorization?.toLowerCase().startsWith("bearer ")) {
    providedToken = headers.authorization.slice("bearer ".length).trim();
  }
  if (!expectedToken || !providedToken || !timingSafeTokenMatch(expectedToken, providedToken)) {
    throw new ForbiddenError("Invalid or missing sandbox admin token.");
  }

  const installInput: DevLocalBotPackInput = {
    slug: payload.slug,
    manifest: payload.manifest,
    versionLabel: payload.versionLabel,
    managedSystems: payload.managedSystems,
    dataModels: payload.dataModels,
    autoStartSystems: payload.autoStartSystems,
  };
  const result = await installOrUpdateDevLocalBotPack(cp, installInput);
  return {
    ok: true,
    sandboxId: process.env.BOTVIS_SANDBOX_PROFILE_ID?.trim() || "sandbox",
    slug: result.pack.slug,
    packInstanceId: result.packInstanceId,
    installedBotIds: result.bots.map((b) => b.id),
    devBuildVersion: result.devBuildVersion,
    systemSlugs: result.systemSlugs,
  };
}

export class SandboxEnvironmentManager {
  readonly hostDataDir: string;
  readonly profilesRootDir: string;
  readonly registryPath: string;
  private readonly postgresAdminUrl: string | null;
  private readonly spawnFn: typeof NodeChildProcess.spawn;
  private readonly hasSpawnOverride: boolean;
  private readonly execFileSyncFn: typeof NodeChildProcess.execFileSync;
  private readonly fetchFn: typeof fetch;
  private readonly cliEntrypointOverride: CliInvocation | undefined;
  private readonly readyTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly now: () => Date;
  private readonly buildSideloadPayload:
    | ((input: SideloadSandboxAppInput) => Promise<DevSideloadPayload> | DevSideloadPayload)
    | undefined;
  private readonly running = new Map<string, RunningSandboxHandle>();

  constructor(options: SandboxEnvironmentManagerOptions) {
    this.hostDataDir = NodePath.resolve(options.hostDataDir);
    this.profilesRootDir = NodePath.join(this.hostDataDir, SANDBOX_PROFILES_DIRNAME);
    this.registryPath = NodePath.join(this.profilesRootDir, SANDBOX_REGISTRY_FILENAME);
    this.postgresAdminUrl =
      options.postgresAdminUrl?.trim() || process.env.BOTVIS_BUSINESS_DB_URL?.trim() || null;
    this.spawnFn = options.spawnOverride ?? NodeChildProcess.spawn;
    this.hasSpawnOverride = Boolean(options.spawnOverride);
    this.execFileSyncFn = options.execFileOverride ?? NodeChildProcess.execFileSync;
    this.fetchFn = options.fetchOverride ?? fetch;
    this.cliEntrypointOverride = options.cliEntrypointOverride;
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    this.buildSideloadPayload = options.buildSideloadPayload;
  }

  private loadRegistry(): PersistedSandboxRegistry {
    const parsed = readJsonIfExists<Partial<PersistedSandboxRegistry>>(this.registryPath, {});
    const profiles = Array.isArray(parsed.profiles)
      ? parsed.profiles.filter(
          (item): item is PersistedSandboxEntry =>
            Boolean(item) && typeof item.id === "string" && typeof item.dataDir === "string",
        )
      : [];
    return { version: REGISTRY_VERSION, profiles };
  }

  private saveRegistry(registry: PersistedSandboxRegistry): void {
    NodeFS.mkdirSync(this.profilesRootDir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.registryPath}.${NodeCrypto.randomUUID()}.tmp`;
    NodeFS.writeFileSync(tmpPath, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
    NodeFS.renameSync(tmpPath, this.registryPath);
  }

  private toInstance(entry: PersistedSandboxEntry): SandboxEnvironmentInstance {
    const live = this.running.get(entry.id);
    const pid = live?.child.pid ?? entry.pid ?? null;
    const isAlive =
      Boolean(live && !live.child.killed && live.child.exitCode === null) || isPidAlive(pid);
    const status: SandboxEnvironmentStatus = isAlive
      ? "running"
      : entry.error
        ? "error"
        : "stopped";
    const port = isAlive ? (live?.port ?? entry.port ?? null) : null;
    const assetHubPort = isAlive ? (live?.assetHubPort ?? entry.assetHubPort ?? null) : null;
    return {
      id: entry.id,
      profileId: entry.profileId,
      label: entry.label,
      mode: entry.mode,
      status,
      inheritHostMcp: entry.inheritHostMcp,
      port,
      assetHubPort,
      url: isAlive && port ? `http://127.0.0.1:${port}` : null,
      dataDir: entry.dataDir,
      pid: isAlive ? pid : null,
      sideloadedSlugs: [...entry.sideloadedSlugs],
      createdAt: entry.createdAt,
      lastStartedAt: entry.lastStartedAt,
      ...(entry.error && !isAlive ? { error: entry.error } : {}),
    };
  }

  list(): SandboxEnvironmentInstance[] {
    return this.loadRegistry().profiles.map((entry) => this.toInstance(entry));
  }

  get(sandboxId: string): SandboxEnvironmentInstance | null {
    const entry = this.loadRegistry().profiles.find((p) => p.id === sandboxId);
    return entry ? this.toInstance(entry) : null;
  }

  private requireEntry(sandboxId: string): {
    registry: PersistedSandboxRegistry;
    entry: PersistedSandboxEntry;
    index: number;
  } {
    const registry = this.loadRegistry();
    const index = registry.profiles.findIndex((p) => p.id === sandboxId);
    if (index < 0) {
      throw new NotFoundError(`Sandbox environment "${sandboxId}" not found.`);
    }
    return { registry, entry: registry.profiles[index]!, index };
  }

  private async waitForChildReady(
    child: NodeChildProcess.ChildProcess,
    serverPort: number,
  ): Promise<string | null> {
    const readinessUrl = `http://127.0.0.1:${serverPort}${BOTVIS_HTTP_ROUTES.developerSandboxRuntimeInfo}`;
    return await new Promise<string | null>((resolve, reject) => {
      let settled = false;
      let outputBuffer = "";
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let probeInFlight = false;
      let discoveredUrl: string | null = null;

      const finish = (err: Error | null, url: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        if (pollTimer) clearInterval(pollTimer);
        child.stdout?.off("data", onData);
        child.stderr?.off("data", onData);
        child.off("exit", onExit);
        child.off("error", onError);
        if (err) reject(err);
        else resolve(url);
      };

      const probeHttpReady = () => {
        if (settled || probeInFlight) return;
        probeInFlight = true;
        void Promise.resolve(
          this.fetchFn(readinessUrl, {
            method: "GET",
            signal: AbortSignal.timeout(2_000),
          }),
        )
          .then((res) => {
            if (res.ok) {
              finish(null, discoveredUrl ?? `http://127.0.0.1:${serverPort}`);
            }
          })
          .catch(() => {
            // Keep polling while server binds port or responds 503 during startup migrations.
          })
          .finally(() => {
            probeInFlight = false;
          });
      };

      const appendOutput = (chunk: Buffer | string | null | undefined) => {
        if (chunk === null || chunk === undefined) return;
        outputBuffer += String(chunk);
        if (outputBuffer.length > MAX_CHILD_OUTPUT_BUFFER_CHARS) {
          outputBuffer = outputBuffer.slice(-MAX_CHILD_OUTPUT_BUFFER_CHARS);
        }
      };

      const drainBufferedOutput = () => {
        try {
          let chunk: Buffer | string | null;
          while ((chunk = child.stderr?.read() as Buffer | string | null) != null) {
            appendOutput(chunk);
          }
          while ((chunk = child.stdout?.read() as Buffer | string | null) != null) {
            appendOutput(chunk);
          }
        } catch {
          // Stream already ended or unreadable.
        }
      };

      const onData = (buf: Buffer | string) => {
        appendOutput(buf);
        const foundUrl = parseReadinessUrlFromOutput(outputBuffer);
        if (foundUrl) {
          discoveredUrl = foundUrl;
          if (this.hasSpawnOverride) {
            finish(null, foundUrl);
          } else {
            // Real servers may print startup URL before Effect migrations clear the 503 guard.
            probeHttpReady();
          }
        }
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        drainBufferedOutput();
        const details = summarizeProcessOutput(outputBuffer);
        finish(
          new Error(
            `Sandbox server exited prematurely before becoming ready (code=${code}, signal=${signal}).${details ? ` ${details}` : ""}`,
          ),
          null,
        );
      };

      const onError = (err: Error) => {
        finish(err, null);
      };

      const timeoutTimer = setTimeout(() => {
        drainBufferedOutput();
        const details = summarizeProcessOutput(outputBuffer);
        finish(
          new Error(
            `Timed out waiting for sandbox server on 127.0.0.1:${serverPort} to pass HTTP readiness.${details ? ` ${details}` : ""}`,
          ),
          null,
        );
      }, this.readyTimeoutMs);
      timeoutTimer.unref?.();

      pollTimer = setInterval(() => {
        if (settled) return;
        if (!this.hasSpawnOverride) {
          probeHttpReady();
          return;
        }
        const socket = NodeNet.connect({ host: "127.0.0.1", port: serverPort });
        socket.once("connect", () => {
          socket.destroy();
          finish(null, `http://127.0.0.1:${serverPort}`);
        });
        socket.once("error", () => {
          socket.destroy();
        });
      }, 250);
      pollTimer.unref?.();

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("exit", onExit);
      child.once("error", onError);
    });
  }

  async start(input: StartSandboxEnvironmentInput): Promise<SandboxEnvironmentInstance> {
    const mode: SandboxEnvironmentMode = input.mode === "fresh" ? "fresh" : "persistent";
    const inheritHostMcp = input.inheritHostMcp ?? true;
    const nowIso = this.now().toISOString();
    const registry = this.loadRegistry();

    let entry: PersistedSandboxEntry;
    if (mode === "persistent") {
      const profileId = sanitizeProfileId(input.profileId || "default");
      const id = `persistent-${profileId}`;
      const existing = registry.profiles.find((p) => p.id === id);
      if (existing) {
        const currentInstance = this.toInstance(existing);
        if (currentInstance.status === "running") {
          return currentInstance;
        }
        entry = {
          ...existing,
          label: input.label?.trim() || existing.label,
          inheritHostMcp,
          error: undefined,
        };
      } else {
        entry = {
          id,
          profileId,
          label: input.label?.trim() || `Persistent Sandbox (${profileId})`,
          mode: "persistent",
          inheritHostMcp,
          dataDir: NodePath.join(this.profilesRootDir, id),
          createdAt: nowIso,
          lastStartedAt: null,
          sideloadedSlugs: [],
        };
        registry.profiles.push(entry);
      }
    } else {
      const shortId = NodeCrypto.randomBytes(4).toString("hex");
      const stamp = formatCompactTimestamp(this.now());
      const profileId = `${stamp}-${shortId}`;
      const id = `fresh-${profileId}`;
      entry = {
        id,
        profileId,
        label: input.label?.trim() || `Fresh Sandbox (${stamp})`,
        mode: "fresh",
        inheritHostMcp,
        dataDir: NodePath.join(this.profilesRootDir, id),
        createdAt: nowIso,
        lastStartedAt: null,
        sideloadedSlugs: [],
      };
      registry.profiles.push(entry);
    }

    NodeFS.mkdirSync(entry.dataDir, { recursive: true, mode: 0o700 });

    const serverPort = await allocateFreeLoopbackPort();
    const assetHubPort = await allocateFreeLoopbackPort(
      new Set([DEFAULT_ASSET_HUB_PORT, serverPort]),
    );
    const adminToken = NodeCrypto.randomBytes(16).toString("hex");
    const cli = this.cliEntrypointOverride ?? resolveBotvisCliInvocation();
    const args = [
      ...cli.argsPrefix,
      "serve",
      "--base-dir",
      entry.dataDir,
      "--host",
      "127.0.0.1",
      "--port",
      String(serverPort),
    ];

    const childEnv = buildSandboxChildEnv(process.env, {
      dataDir: entry.dataDir,
      mode: entry.mode,
      profileId: entry.profileId,
      schemaId: extractShortProfileId(entry),
      hostDataDir: this.hostDataDir,
      inheritHostMcp,
      assetHubPort,
      adminToken,
    });

    const child = this.spawnFn(cli.command, args, {
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const idx = registry.profiles.findIndex((p) => p.id === entry.id);
    if (idx >= 0) registry.profiles[idx] = entry;
    this.saveRegistry(registry);

    try {
      await this.waitForChildReady(child, serverPort);
    } catch (err) {
      await this.terminateChildProcess(child);
      entry.error = err instanceof Error ? err.message : String(err);
      entry.pid = null;
      entry.port = null;
      entry.assetHubPort = null;
      const latest = this.loadRegistry();
      const latestIdx = latest.profiles.findIndex((p) => p.id === entry.id);
      if (latestIdx >= 0) latest.profiles[latestIdx] = entry;
      this.saveRegistry(latest);
      throw err;
    }

    const url = `http://127.0.0.1:${serverPort}`;
    entry.lastStartedAt = this.now().toISOString();
    entry.port = serverPort;
    entry.assetHubPort = assetHubPort;
    entry.pid = child.pid ?? null;
    entry.adminToken = adminToken;
    entry.error = undefined;

    this.running.set(entry.id, {
      child,
      adminToken,
      port: serverPort,
      assetHubPort,
      url,
    });

    child.once("exit", () => {
      const current = this.running.get(entry.id);
      if (current?.child === child) {
        this.running.delete(entry.id);
      }
      const reg = this.loadRegistry();
      const i = reg.profiles.findIndex((p) => p.id === entry.id);
      if (i >= 0) {
        reg.profiles[i] = {
          ...reg.profiles[i]!,
          pid: null,
          port: null,
          assetHubPort: null,
        };
        this.saveRegistry(reg);
      }
    });

    const saved = this.loadRegistry();
    const savedIdx = saved.profiles.findIndex((p) => p.id === entry.id);
    if (savedIdx >= 0) saved.profiles[savedIdx] = entry;
    else saved.profiles.push(entry);
    this.saveRegistry(saved);

    if (input.autoSideloadSlug?.trim()) {
      await this.sideloadDevApp(entry.id, { slug: input.autoSideloadSlug.trim() });
      return this.get(entry.id) ?? this.toInstance(entry);
    }

    return this.toInstance(entry);
  }

  private async terminateChildProcess(child: NodeChildProcess.ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        child.off("exit", finish);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already gone.
        }
        finish();
      }, this.stopTimeoutMs);
      killTimer.unref?.();
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });
  }

  async stop(sandboxId: string): Promise<SandboxEnvironmentInstance> {
    const { registry, entry, index } = this.requireEntry(sandboxId);
    const live = this.running.get(sandboxId);
    if (live) {
      this.running.delete(sandboxId);
      await this.terminateChildProcess(live.child);
    } else if (isPidAlive(entry.pid)) {
      try {
        process.kill(entry.pid!, "SIGTERM");
      } catch {
        // Ignore ESRCH.
      }
    }
    const updated: PersistedSandboxEntry = {
      ...entry,
      pid: null,
      port: null,
      assetHubPort: null,
      error: undefined,
    };
    registry.profiles[index] = updated;
    this.saveRegistry(registry);
    return this.toInstance(updated);
  }

  async reset(sandboxId: string): Promise<SandboxEnvironmentInstance> {
    await this.stop(sandboxId);
    const { registry, entry, index } = this.requireEntry(sandboxId);
    if (NodeFS.existsSync(entry.dataDir)) {
      NodeFS.rmSync(entry.dataDir, { recursive: true, force: true });
    }
    NodeFS.mkdirSync(entry.dataDir, { recursive: true, mode: 0o700 });
    const updated: PersistedSandboxEntry = {
      ...entry,
      pid: null,
      port: null,
      assetHubPort: null,
      adminToken: undefined,
      sideloadedSlugs: [],
      error: undefined,
    };
    registry.profiles[index] = updated;
    this.saveRegistry(registry);
    return this.toInstance(updated);
  }

  private dropExternalSandboxSchemas(entry: PersistedSandboxEntry): void {
    if (!this.postgresAdminUrl) return;
    const shortId = extractShortProfileId(entry);
    const prefix = `sbx_${shortId}_`;
    if (!prefix.startsWith("sbx_") || !/^sbx_[a-z0-9_]+_$/.test(prefix)) {
      return;
    }
    try {
      const listSql = `SELECT nspname FROM pg_namespace WHERE nspname LIKE '${prefix}%';`;
      const raw = this.execFileSyncFn("psql", [this.postgresAdminUrl, "-t", "-A", "-c", listSql], {
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const schemas = String(raw)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((name) => name.startsWith(prefix) && /^sbx_[a-z0-9_]+$/.test(name));
      for (const schemaName of schemas) {
        this.execFileSyncFn(
          "psql",
          [
            this.postgresAdminUrl,
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            `DROP SCHEMA IF EXISTS ${schemaName} CASCADE;`,
          ],
          { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] },
        );
      }
    } catch {
      // Best-effort PG schema cleanup.
    }
  }

  async destroy(sandboxId: string): Promise<{ readonly ok: true; readonly sandboxId: string }> {
    const { entry } = this.requireEntry(sandboxId);
    await this.stop(sandboxId);
    if (NodeFS.existsSync(entry.dataDir)) {
      NodeFS.rmSync(entry.dataDir, { recursive: true, force: true });
    }
    this.dropExternalSandboxSchemas(entry);
    const registry = this.loadRegistry();
    registry.profiles = registry.profiles.filter((p) => p.id !== sandboxId);
    this.saveRegistry(registry);
    return { ok: true, sandboxId };
  }

  async closeAll(): Promise<void> {
    const ids = [...this.running.keys()];
    await Promise.all(ids.map((id) => this.stop(id)));
  }

  async issueOpenUrl(sandboxId: string): Promise<{
    readonly url: string;
    readonly pairUrl: string;
    readonly expiresAt?: string | null;
  }> {
    const { entry } = this.requireEntry(sandboxId);
    const instance = this.toInstance(entry);
    if (instance.status !== "running" || !instance.port) {
      throw new ConflictError(`Sandbox environment "${sandboxId}" is not running.`);
    }
    const baseUrl = `http://127.0.0.1:${instance.port}`;
    const cli = this.cliEntrypointOverride ?? resolveBotvisCliInvocation();
    const out = this.execFileSyncFn(
      cli.command,
      [
        ...cli.argsPrefix,
        "auth",
        "pairing",
        "create",
        "--base-dir",
        entry.dataDir,
        "--base-url",
        baseUrl,
        "--json",
      ],
      {
        encoding: "utf8",
        timeout: 15_000,
        env: buildSandboxChildEnv(process.env, {
          dataDir: entry.dataDir,
        }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const parsed = JSON.parse(String(out)) as {
      pairUrl?: string;
      credential?: string;
      expiresAt?: string;
    };
    const pairUrl =
      parsed.pairUrl ||
      (parsed.credential
        ? `${baseUrl}/pair#token=${encodeURIComponent(parsed.credential)}`
        : baseUrl);
    return {
      url: pairUrl,
      pairUrl,
      ...(parsed.expiresAt ? { expiresAt: parsed.expiresAt } : {}),
    };
  }

  async sideloadDevApp(
    sandboxId: string,
    input: SideloadSandboxAppInput,
    prebuiltPayload?: DevSideloadPayload,
  ): Promise<SideloadSandboxAppResult> {
    const { registry, entry, index } = this.requireEntry(sandboxId);
    const live = this.running.get(sandboxId);
    const port = live?.port ?? entry.port ?? null;
    const adminToken = live?.adminToken ?? entry.adminToken ?? "";
    if (!port || !adminToken) {
      throw new ConflictError(`Sandbox environment "${sandboxId}" is not running.`);
    }

    const payload =
      prebuiltPayload ??
      (this.buildSideloadPayload
        ? await this.buildSideloadPayload(input)
        : buildSideloadPayloadFromWorkspace(this.hostDataDir, input));

    const targetUrl = `http://127.0.0.1:${port}${BOTVIS_HTTP_ROUTES.developerSandboxReceiveSideload}`;
    const response = await this.fetchFn(targetUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-botvis-sandbox-token": adminToken,
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `Sandbox sideload failed (${response.status}): ${text || response.statusText}`,
      );
    }
    const result = (await response.json()) as SideloadSandboxAppResult;

    const nextSlugs = [...new Set([...entry.sideloadedSlugs, payload.slug])];
    registry.profiles[index] = {
      ...entry,
      sideloadedSlugs: nextSlugs,
    };
    this.saveRegistry(registry);

    return {
      ...result,
      sandboxId,
    };
  }

  async receiveSideload(
    cp: BotvisControlPlane,
    payload: DevSideloadPayload,
    headers: {
      readonly sandboxToken?: string | null | undefined;
      readonly authorization?: string | null | undefined;
    },
    options?: {
      readonly allowNonSandboxForTest?: boolean | undefined;
      readonly expectedTokenOverride?: string | undefined;
    },
  ): Promise<SideloadSandboxAppResult> {
    return receiveSandboxSideload(cp, payload, headers, options);
  }
}

const managersByControlPlane = new WeakMap<BotvisControlPlane, SandboxEnvironmentManager>();
const activeManagers = new Set<SandboxEnvironmentManager>();

export function getSandboxManagerForControlPlane(
  cp: BotvisControlPlane,
): SandboxEnvironmentManager {
  const attached = (cp as { sandboxes?: SandboxEnvironmentManager }).sandboxes;
  if (attached) return attached;
  let existing = managersByControlPlane.get(cp);
  if (!existing) {
    existing = new SandboxEnvironmentManager({
      hostDataDir: cp.dataDirLayout.dataDir,
    });
    managersByControlPlane.set(cp, existing);
    activeManagers.add(existing);
  }
  return existing;
}

export async function closeAllSandboxManagers(): Promise<void> {
  const list = [...activeManagers];
  activeManagers.clear();
  await Promise.all(list.map((mgr) => mgr.closeAll()));
}
