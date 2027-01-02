// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  BOTVIS_HTTP_BASE_PATH,
  type ManagedSystem,
  type ManagedSystemLogEntry,
  type ManagedSystemMcpAccessPolicy,
  type ManagedSystemMcpTool,
  type ManagedSystemReleaseMetadata,
  type ManagedSystemReleaseResult,
  type ManagedSystemRepoDiff,
  type ManagedSystemRepoDirtyStatus,
  type ManagedSystemRuntimeProcessState,
  type ManagedSystemStack,
  type ManagedSystemStackPolicyDecision,
} from "@botvis/contracts";
import type {
  BotvisProjectionsStore,
  SecretVaultService,
  StoredManagedSystemRow,
} from "@botvis/execution";
import {
  type BusinessDatabaseService,
  normalizeAppSlug,
  schemaNameForSlug,
  toSqlIdentifierSlug,
} from "./businessDatabase.ts";
import { ConflictError, NotFoundError, ValidationError } from "./errors.ts";
import {
  copyRepoToReleaseSlot,
  evaluateManagedSystemStackPolicy,
  GOLDEN_STACK_ID,
  readActiveReleaseMetadata,
  RELEASE_METADATA_FILE,
  resolveRepoDir,
  resolveRuntimeDir,
  scaffoldGoldenApp,
  setTreeReadOnly,
  switchCurrentReleaseSlot,
} from "./goldenAppScaffold.ts";

export const DEFAULT_PORT_POOL_MIN = 18000;
export const DEFAULT_PORT_POOL_MAX = 18999;

export interface ManagedSystemServiceOptions {
  readonly store: BotvisProjectionsStore;
  readonly vault: SecretVaultService;
  readonly businessDb: BusinessDatabaseService;
  readonly dataDir: string;
  readonly stateDir: string;
  readonly portPoolMin?: number | undefined;
  readonly portPoolMax?: number | undefined;
  readonly serverPort?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly onEvent?:
    | ((type: string, systemId: string, payload: Record<string, unknown>) => void)
    | undefined;
  readonly onStartAttempt?:
    | ((attempt: {
        readonly systemId: string;
        readonly botId: string;
        readonly attemptId: string;
        readonly outcome: "ok" | "failed";
        readonly code?: "SYSTEM_SPAWN_FAILED" | "SYSTEM_HEALTH_FAILED" | undefined;
        readonly durationMs: number;
        readonly logPath: string;
      }) => void)
    | undefined;
  readonly onCrashExit?:
    | ((info: {
        readonly systemId: string;
        readonly botId: string;
        readonly logPath: string;
      }) => void)
    | undefined;
  readonly getDataHubEnv?:
    | (() => {
        readonly url: string;
        readonly token: string;
        readonly storageDir: string;
      } | null)
    | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface CreateManagedSystemInput {
  readonly botId: string;
  readonly slug: string;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly stack?: ManagedSystemStack | undefined;
  readonly confirmCustomStack?: boolean | undefined;
  readonly rootDir?: string | undefined;
  readonly buildCommand?: string | undefined;
  readonly startCommand?: string | undefined;
  readonly healthPath?: string | undefined;
  readonly mcpPath?: string | undefined;
  readonly embeddable?: boolean | undefined;
  readonly autoStart?: boolean | undefined;
  readonly lanExposed?: boolean | undefined;
  readonly lanPasscode?: string | null | undefined;
  readonly mcpAccessPolicy?: ManagedSystemMcpAccessPolicy | undefined;
  readonly mcpAllowedBotIds?: ReadonlyArray<string> | undefined;
  readonly scaffold?: boolean | undefined;
  readonly autoStartNow?: boolean | undefined;
}

export interface UpdateManagedSystemInput {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly buildCommand?: string | undefined;
  readonly startCommand?: string | undefined;
  readonly healthPath?: string | undefined;
  readonly mcpPath?: string | undefined;
  readonly embeddable?: boolean | undefined;
  readonly autoStart?: boolean | undefined;
  readonly lanExposed?: boolean | undefined;
  readonly lanPasscode?: string | null | undefined;
  readonly mcpAccessPolicy?: ManagedSystemMcpAccessPolicy | undefined;
  readonly mcpAllowedBotIds?: ReadonlyArray<string> | undefined;
}

export interface CreateManagedSystemResult {
  readonly system: ManagedSystem;
  readonly policy: ManagedSystemStackPolicyDecision;
  readonly scaffoldFiles?: ReadonlyArray<string> | undefined;
}

export interface InvokeManagedSystemToolInput {
  readonly appSlug?: string | undefined;
  readonly toolName: string;
  readonly arguments?: Record<string, unknown> | undefined;
  readonly callerBotId?: string | null | undefined;
}

export interface InvokeManagedSystemToolResult {
  readonly appSlug: string;
  readonly toolName: string;
  readonly qualifiedName: string;
  readonly isError: boolean;
  readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly structuredContent?: unknown;
  readonly mutatesData: boolean;
}

export function secretKeyForAppMcpToken(slug: string): string {
  return `botvis/apps/${normalizeAppSlug(slug)}/mcp-token`;
}

export function proxyBasePathForSlug(slug: string): string {
  return `${BOTVIS_HTTP_BASE_PATH}/apps/${normalizeAppSlug(slug)}`;
}

const SCOPED_TEXT_REWRITE_TYPES = new Set([
  "text/html",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/css",
  "application/manifest+json",
]);

function isScopedTextRewriteContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return SCOPED_TEXT_REWRITE_TYPES.has(mediaType);
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function rewriteScopedProxyText(text: string, proxyBasePath: string, mount: string): string {
  if (!proxyBasePath || !mount || !text.includes(proxyBasePath)) return text;
  const escapedBase = escapeRegExpLiteral(proxyBasePath);
  const pattern = new RegExp(
    `(${escapeRegExpLiteral(mount)})?${escapedBase}(?=$|[/?#"'\`),\\s\\\\])`,
    "g",
  );
  return text.replace(pattern, (match, existingMount: string | undefined) =>
    existingMount ? match : `${mount}${proxyBasePath}`,
  );
}

export function rewriteScopedLocationHeader(
  location: string,
  proxyBasePath: string,
  mount: string,
): string {
  const trimmed = location.trim();
  if (!trimmed || !proxyBasePath || !mount) return location;
  const mountedBase = `${mount}${proxyBasePath}`;
  if (
    trimmed === mountedBase ||
    trimmed.startsWith(`${mountedBase}/`) ||
    trimmed.startsWith(`${mountedBase}?`)
  ) {
    return trimmed;
  }
  if (
    trimmed === proxyBasePath ||
    trimmed.startsWith(`${proxyBasePath}/`) ||
    trimmed.startsWith(`${proxyBasePath}?`)
  ) {
    return `${mount}${trimmed}`;
  }
  return location;
}

export function injectScopedProxyRuntimeShim(
  html: string,
  proxyBasePath: string,
  mount: string,
): string {
  if (!proxyBasePath || !mount) return html;
  const script = `<script data-botvis-app-mount-shim="">(function(){var m=${JSON.stringify(mount)},b=${JSON.stringify(proxyBasePath)},mb=m+b;function rw(u){if(typeof u!=="string"||!u)return u;try{var p=new URL(u,location.href);if(p.origin!==location.origin)return u;if(p.pathname===mb||p.pathname.indexOf(mb+"/")===0)return u;if(p.pathname===b||p.pathname.indexOf(b+"/")===0){return m+p.pathname+p.search+p.hash;}}catch(_){}return u;}if(typeof window.fetch==="function"){var of=window.fetch.bind(window);window.fetch=function(i,n){if(typeof i==="string")return of(rw(i),n);if(i instanceof URL)return of(rw(i.href),n);if(typeof Request!=="undefined"&&i instanceof Request){var nu=rw(i.url);if(nu!==i.url)return of(new Request(nu,i),n);}return of(i,n);};}if(typeof XMLHttpRequest!=="undefined"&&XMLHttpRequest.prototype){var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(md,u){var a=Array.prototype.slice.call(arguments);if(typeof u==="string")a[1]=rw(u);else if(u instanceof URL)a[1]=rw(u.href);return xo.apply(this,a);};}if(typeof window.EventSource==="function"){var OE=window.EventSource;window.EventSource=function(u,c){return new OE(typeof u==="string"?rw(u):u instanceof URL?rw(u.href):u,c);};window.EventSource.prototype=OE.prototype;}})();</script>`;
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`;
  }
  return `${script}${html}`;
}

function stripBotvisSessionCookie(cookieHeader: string): string | null {
  const kept = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^botvis_session=/i.test(part));
  return kept.length > 0 ? kept.join("; ") : null;
}

export function qualifiedMcpToolName(slug: string, toolName: string): string {
  return `app_${toSqlIdentifierSlug(slug)}__${toolName}`;
}

export function parseQualifiedMcpToolName(
  qualified: string,
): { readonly sqlSlug: string; readonly toolName: string } | null {
  const match = /^app_([a-z0-9_]+)__(.+)$/.exec(qualified.trim());
  if (!match || !match[1] || !match[2]) return null;
  return { sqlSlug: match[1], toolName: match[2] };
}

export function hashLanPasscode(passcode: string): string {
  const salt = NodeCrypto.randomBytes(12).toString("hex");
  const digest = NodeCrypto.createHash("sha256").update(`${salt}:${passcode}`).digest("hex");
  return `${salt}:${digest}`;
}

export function verifyLanPasscodeHash(
  storedHash: string | null,
  candidate: string | null,
): boolean {
  if (!storedHash) return true;
  if (!candidate) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [salt, expectedHex] = parts;
  const actualHex = NodeCrypto.createHash("sha256").update(`${salt}:${candidate}`).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(actualHex, "hex");
  if (expectedBuf.length !== actualBuf.length) return false;
  return NodeCrypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function isLoopbackAddress(remoteAddress: string | null | undefined): boolean {
  if (!remoteAddress) return true;
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1" ||
    normalized === "localhost"
  );
}

export function detectLanIpv4Addresses(): string[] {
  const ifaces = NodeOS.networkInterfaces();
  const addresses: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === "IPv4" && !addr.internal && addr.address) {
        addresses.push(addr.address);
      }
    }
  }
  return Array.from(new Set(addresses));
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function isPortAvailable(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", () => {
      resolve(false);
    });
    server.listen(port, host, () => {
      server.close(() => resolve(true));
    });
  });
}

function inferToolMutatesData(toolName: string, explicit?: boolean): boolean {
  if (typeof explicit === "boolean") return explicit;
  const lower = toolName.toLowerCase();
  if (
    /(?:^|_)(?:list|get|read|find|search|query|stats|summary|count|export|inspect)(?:$|_)/.test(
      lower,
    )
  ) {
    return false;
  }
  return true;
}

export class ManagedSystemService {
  private readonly store: BotvisProjectionsStore;
  private readonly vault: SecretVaultService;
  private readonly businessDb: BusinessDatabaseService;
  readonly appsBaseDir: string;
  readonly runtimeStateDir: string;
  private readonly portPoolMin: number;
  private readonly portPoolMax: number;
  private serverPort: number;
  private boundServerPort: number | null;
  private readonly now: () => Date;
  private readonly onEvent?:
    | ((type: string, systemId: string, payload: Record<string, unknown>) => void)
    | undefined;
  private readonly onStartAttempt?: ManagedSystemServiceOptions["onStartAttempt"];
  private readonly onCrashExit?: ManagedSystemServiceOptions["onCrashExit"];
  private readonly getDataHubEnv?:
    | (() => {
        readonly url: string;
        readonly token: string;
        readonly storageDir: string;
      } | null)
    | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly reservedPorts = new Set<number>();
  private readonly restartAttempts = new Map<string, number[]>();
  private readonly intentionalStops = new Set<string>();
  private readonly restartTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private reconcileQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(options: ManagedSystemServiceOptions) {
    this.store = options.store;
    this.vault = options.vault;
    this.businessDb = options.businessDb;
    this.appsBaseDir = NodePath.join(options.dataDir, "managed-apps");
    this.runtimeStateDir = NodePath.resolve(options.stateDir);
    this.portPoolMin = options.portPoolMin ?? DEFAULT_PORT_POOL_MIN;
    this.portPoolMax = options.portPoolMax ?? DEFAULT_PORT_POOL_MAX;
    const explicitPort =
      typeof options.serverPort === "number" &&
      Number.isInteger(options.serverPort) &&
      options.serverPort > 0
        ? options.serverPort
        : null;
    this.boundServerPort = explicitPort;
    this.serverPort = explicitPort ?? (Number(process.env.T3CODE_PORT) || 3773);
    this.now = options.now ?? (() => new Date());
    this.onEvent = options.onEvent;
    this.onStartAttempt = options.onStartAttempt;
    this.onCrashExit = options.onCrashExit;
    this.getDataHubEnv = options.getDataHubEnv;
    this.fetchImpl = options.fetchImpl ?? fetch;

    NodeFS.mkdirSync(this.appsBaseDir, { recursive: true });
    NodeFS.mkdirSync(this.runtimeStateDir, { recursive: true });
  }

  /**
   * Core Server shutdown cleanup: NEVER kills running detached business apps.
   * Only cancels pending restart timers so running services survive restarts and
   * can be reattached automatically when Core Server starts up again.
   */
  dispose(): void {
    this.disposed = true;
    for (const timer of this.restartTimers.values()) {
      clearTimeout(timer);
    }
    this.restartTimers.clear();
  }

  private pidStatePath(slug: string): string {
    return NodePath.join(this.runtimeStateDir, `${normalizeAppSlug(slug)}.pid.json`);
  }

  private logFilePath(slug: string): string {
    return NodePath.join(this.runtimeStateDir, `${normalizeAppSlug(slug)}.log`);
  }

  setServerPort(port: number): void {
    if (!Number.isInteger(port) || port <= 0) return;
    this.serverPort = port;
    this.boundServerPort = port;
  }

  private resolveGatewayProxyUrl(): string {
    if (this.boundServerPort !== null) {
      return `http://127.0.0.1:${this.boundServerPort}${BOTVIS_HTTP_BASE_PATH}/apps-gateway`;
    }
    const botvisRoot = NodePath.dirname(this.appsBaseDir);
    try {
      const runtimeFile = NodePath.join(botvisRoot, "userdata", "server-runtime.json");
      if (NodeFS.existsSync(runtimeFile)) {
        const parsed = JSON.parse(NodeFS.readFileSync(runtimeFile, "utf8")) as {
          pid?: unknown;
          origin?: unknown;
          port?: unknown;
        };
        const pidAlive =
          typeof parsed.pid !== "number" ||
          parsed.pid === process.pid ||
          isProcessAlive(parsed.pid);
        if (pidAlive) {
          if (
            typeof parsed.origin === "string" &&
            /^http:\/\/127\.0\.0\.1:\d+$/u.test(parsed.origin.trim())
          ) {
            return `${parsed.origin.trim()}${BOTVIS_HTTP_BASE_PATH}/apps-gateway`;
          }
          if (typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port > 0) {
            return `http://127.0.0.1:${parsed.port}${BOTVIS_HTTP_BASE_PATH}/apps-gateway`;
          }
        }
      }
    } catch {
      // Fall back to configured serverPort.
    }
    return `http://127.0.0.1:${this.serverPort}${BOTVIS_HTTP_BASE_PATH}/apps-gateway`;
  }

  private runSerializedReconcile<T>(task: () => Promise<T>): Promise<T> {
    const next = this.reconcileQueue.then(task, task);
    this.reconcileQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private writeRuntimePidState(state: ManagedSystemRuntimeProcessState): void {
    const filePath = this.pidStatePath(state.slug);
    const tmpPath = `${filePath}.tmp.${process.pid}`;
    NodeFS.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    NodeFS.renameSync(tmpPath, filePath);
  }

  private readRuntimePidState(slug: string): ManagedSystemRuntimeProcessState | null {
    const filePath = this.pidStatePath(slug);
    if (!NodeFS.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(
        NodeFS.readFileSync(filePath, "utf8"),
      ) as ManagedSystemRuntimeProcessState;
      if (parsed && typeof parsed.pid === "number" && typeof parsed.port === "number") {
        return parsed;
      }
    } catch {
      // Ignore malformed pid state.
    }
    return null;
  }

  private removeRuntimePidState(slug: string): void {
    try {
      NodeFS.rmSync(this.pidStatePath(slug), { force: true });
    } catch {
      // Ignore missing pid file.
    }
  }

  private runGitSync(repoDir: string, args: ReadonlyArray<string>): string {
    return NodeChildProcess.execFileSync("git", [...args], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  private hasGitRepo(repoDir: string): boolean {
    return NodeFS.existsSync(NodePath.join(repoDir, ".git"));
  }

  private computeQuickDirtySummary(row: StoredManagedSystemRow): {
    readonly activeReleaseId: string | null;
    readonly activeReleaseCommitSha: string | null;
    readonly hasUnreleasedChanges: boolean;
    readonly unreleasedFileCount: number;
  } {
    const activeMeta = readActiveReleaseMetadata(row.rootDir);
    const repoDir = resolveRepoDir(row.rootDir);
    if (!this.hasGitRepo(repoDir)) {
      return {
        activeReleaseId: activeMeta?.releaseId ?? null,
        activeReleaseCommitSha: activeMeta?.commitSha ?? null,
        hasUnreleasedChanges: false,
        unreleasedFileCount: 0,
      };
    }
    try {
      const status = this.computeRepoDirtyStatusForRow(row);
      return {
        activeReleaseId: status.activeReleaseId,
        activeReleaseCommitSha: status.activeReleaseCommitSha,
        hasUnreleasedChanges: status.dirty,
        unreleasedFileCount: status.changedFiles.length,
      };
    } catch {
      return {
        activeReleaseId: activeMeta?.releaseId ?? null,
        activeReleaseCommitSha: activeMeta?.commitSha ?? null,
        hasUnreleasedChanges: false,
        unreleasedFileCount: 0,
      };
    }
  }

  private toPublicSystem(row: StoredManagedSystemRow): ManagedSystem {
    const { lanPasscodeHash: _hidden, ...rest } = row;
    const lanUrls = row.lanExposed
      ? detectLanIpv4Addresses().map((ip) => `http://${ip}:${this.serverPort}${row.proxyBasePath}/`)
      : [];
    const quick = this.computeQuickDirtySummary(row);
    const pendingSession = this.store.osPlatform
      .listUpgradeSessions(row.id, 10)
      .find((s) => s.status === "awaiting_decision");
    return {
      ...rest,
      lanUrls,
      activeReleaseId: quick.activeReleaseId,
      activeReleaseCommitSha: quick.activeReleaseCommitSha,
      hasUnreleasedChanges: quick.hasUnreleasedChanges,
      unreleasedFileCount: quick.unreleasedFileCount,
      pendingUpgradeSessionId: pendingSession?.id ?? null,
    };
  }

  getSystem(systemIdOrSlug: string): ManagedSystem | null {
    const row =
      this.store.osPlatform.getManagedSystem(systemIdOrSlug) ??
      this.store.osPlatform.getManagedSystemBySlug(systemIdOrSlug);
    return row ? this.toPublicSystem(row) : null;
  }

  listSystems(filter?: { botId?: string | undefined }): ManagedSystem[] {
    return this.store.osPlatform.listManagedSystems(filter).map((row) => this.toPublicSystem(row));
  }

  canBotAccessSystem(
    system: Pick<ManagedSystem, "botId" | "mcpAccessPolicy" | "mcpAllowedBotIds">,
    callerBotId?: string | null,
  ): boolean {
    if (!callerBotId) return true;
    if (system.botId === callerBotId) return true;
    if (system.mcpAccessPolicy === "workspace") return true;
    if (system.mcpAccessPolicy === "allowlist") {
      return system.mcpAllowedBotIds.includes(callerBotId);
    }
    return false;
  }

  async allocatePort(preferredPort?: number | null): Promise<number> {
    const dbUsedPorts = new Set<number>();
    for (const sys of this.store.osPlatform.listManagedSystems()) {
      if (sys.port && (sys.status === "running" || sys.status === "starting")) {
        dbUsedPorts.add(sys.port);
      }
    }
    if (
      preferredPort &&
      preferredPort >= this.portPoolMin &&
      preferredPort <= this.portPoolMax &&
      !this.reservedPorts.has(preferredPort) &&
      !dbUsedPorts.has(preferredPort) &&
      (await isPortAvailable(preferredPort))
    ) {
      this.reservedPorts.add(preferredPort);
      return preferredPort;
    }

    for (let port = this.portPoolMin; port <= this.portPoolMax; port += 1) {
      if (this.reservedPorts.has(port) || dbUsedPorts.has(port)) continue;
      if (await isPortAvailable(port)) {
        this.reservedPorts.add(port);
        return port;
      }
    }
    throw new ValidationError(
      `No free port available in Managed Systems pool (${this.portPoolMin}-${this.portPoolMax})`,
    );
  }

  private ensureMcpToken(slug: string, botId: string): { secretKey: string; token: string } {
    const secretKey = secretKeyForAppMcpToken(slug);
    const existing = this.vault.getSecretMetadata(secretKey);
    if (existing) {
      const resolved = this.vault.resolveSecretForRuntime({
        secretRef: secretKey,
        botId,
        actor: "managed-system-service",
      });
      return { secretKey, token: resolved.value };
    }
    const token = `bvmcp_${NodeCrypto.randomBytes(24).toString("base64url")}`;
    this.vault.upsertSecret({
      key: secretKey,
      label: `Managed System MCP Token (${slug})`,
      value: token,
      kind: "token",
      scope: "global",
      botId,
      actor: "managed-system-service",
      overwrite: true,
    });
    return { secretKey, token };
  }

  async createSystem(input: CreateManagedSystemInput): Promise<CreateManagedSystemResult> {
    const slug = normalizeAppSlug(input.slug);
    const name = input.name.trim();
    if (!name) throw new ValidationError("Field 'name' is required");
    if (!input.botId.trim()) throw new ValidationError("Field 'botId' is required");

    const existing = this.store.osPlatform.getManagedSystemBySlug(slug);
    if (existing) {
      throw new ConflictError(`Managed system with slug "${slug}" already exists`);
    }

    const policy = evaluateManagedSystemStackPolicy({
      stack: input.stack,
      confirmCustomStack: input.confirmCustomStack,
    });
    if (!policy.allowed) {
      throw new ValidationError(policy.warning ?? "Custom stack requires explicit confirmation");
    }

    const rootDir = input.rootDir?.trim()
      ? NodePath.resolve(input.rootDir.trim())
      : NodePath.join(this.appsBaseDir, slug);
    const schemaName = schemaNameForSlug(slug);

    let scaffoldFiles: ReadonlyArray<string> | undefined;
    let manifestBuildCommand = input.buildCommand?.trim() || "npm run build";
    let manifestStartCommand = input.startCommand?.trim() || "node runtime/boot.mjs";
    let manifestHealthPath = input.healthPath?.trim() || "/health";
    let manifestMcpPath = input.mcpPath?.trim() || "/mcp";

    const shouldScaffold =
      input.scaffold ??
      (policy.stack === GOLDEN_STACK_ID &&
        !NodeFS.existsSync(NodePath.join(rootDir, "repo", "botvis-app.json")) &&
        !NodeFS.existsSync(NodePath.join(rootDir, "botvis-app.json")));

    if (shouldScaffold && policy.stack === GOLDEN_STACK_ID) {
      const scaffolded = scaffoldGoldenApp({
        slug,
        name,
        description: input.description ?? undefined,
        targetDir: rootDir,
        lanExposed: input.lanExposed,
        autoStart: input.autoStart,
      });
      scaffoldFiles = scaffolded.filesCreated;
      manifestBuildCommand = input.buildCommand?.trim() || scaffolded.manifest.buildCommand;
      manifestStartCommand = input.startCommand?.trim() || scaffolded.manifest.startCommand;
      manifestHealthPath = input.healthPath?.trim() || scaffolded.manifest.healthPath;
      manifestMcpPath = input.mcpPath?.trim() || scaffolded.manifest.mcpPath;
    } else {
      NodeFS.mkdirSync(rootDir, { recursive: true });
    }

    const provisionedDb = this.businessDb.provisionSchema({
      slug,
      botId: input.botId,
    });
    const mcpAuth = this.ensureMcpToken(slug, input.botId);

    const saved = this.store.osPlatform.saveManagedSystem({
      botId: input.botId,
      slug,
      name,
      description: input.description ?? null,
      stack: policy.stack,
      rootDir,
      schemaName,
      databaseSecretKey: provisionedDb.secretKey,
      mcpTokenSecretKey: mcpAuth.secretKey,
      buildCommand: manifestBuildCommand,
      startCommand: manifestStartCommand,
      healthPath: manifestHealthPath,
      mcpPath: manifestMcpPath,
      status: "stopped",
      reattached: false,
      embeddable: input.embeddable ?? policy.stack === GOLDEN_STACK_ID,
      autoStart: Boolean(input.autoStart),
      lanExposed: Boolean(input.lanExposed),
      lanPasscodeHash: input.lanPasscode?.trim() ? hashLanPasscode(input.lanPasscode.trim()) : null,
      mcpAccessPolicy: input.mcpAccessPolicy ?? "workspace",
      mcpAllowedBotIds: input.mcpAllowedBotIds ?? [],
      proxyBasePath: proxyBasePathForSlug(slug),
    });

    // Update app_id link in business_db_schemas
    this.store.osPlatform.saveBusinessDbSchema({
      ...provisionedDb.record,
      appId: saved.id,
    });

    let publicSystem = this.toPublicSystem(saved);
    this.onEvent?.("managed_system.created", saved.id, { system: publicSystem });

    if (input.autoStartNow) {
      publicSystem = await this.startSystem(saved.id);
    }

    return { system: publicSystem, policy, scaffoldFiles };
  }

  updateSystem(systemId: string, patch: UpdateManagedSystemInput): ManagedSystem {
    const existing = this.store.osPlatform.getManagedSystem(systemId);
    if (!existing) throw new NotFoundError(`Managed system "${systemId}" not found`);

    const nextPasscodeHash =
      patch.lanPasscode === undefined
        ? existing.lanPasscodeHash
        : patch.lanPasscode && patch.lanPasscode.trim()
          ? hashLanPasscode(patch.lanPasscode.trim())
          : null;

    const updated = this.store.osPlatform.saveManagedSystem({
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name.trim() || existing.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.buildCommand !== undefined ? { buildCommand: patch.buildCommand } : {}),
      ...(patch.startCommand !== undefined ? { startCommand: patch.startCommand } : {}),
      ...(patch.healthPath !== undefined ? { healthPath: patch.healthPath } : {}),
      ...(patch.mcpPath !== undefined ? { mcpPath: patch.mcpPath } : {}),
      ...(patch.embeddable !== undefined ? { embeddable: patch.embeddable } : {}),
      ...(patch.autoStart !== undefined ? { autoStart: patch.autoStart } : {}),
      ...(patch.lanExposed !== undefined ? { lanExposed: patch.lanExposed } : {}),
      lanPasscodeHash: nextPasscodeHash,
      ...(patch.mcpAccessPolicy !== undefined ? { mcpAccessPolicy: patch.mcpAccessPolicy } : {}),
      ...(patch.mcpAllowedBotIds !== undefined ? { mcpAllowedBotIds: patch.mcpAllowedBotIds } : {}),
    });

    const publicSystem = this.toPublicSystem(updated);
    this.onEvent?.("managed_system.updated", updated.id, { system: publicSystem });
    return publicSystem;
  }

  private async probeHealth(port: number, healthPath: string, timeoutMs = 1500): Promise<boolean> {
    const pathPart = healthPath.startsWith("/") ? healthPath : `/${healthPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${port}${pathPart}`, {
        method: "GET",
        signal: controller.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async waitForHealth(
    port: number,
    healthPath: string,
    timeoutMs = 10_000,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.probeHealth(port, healthPath, 1000)) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return false;
  }

  async startSystem(
    systemId: string,
    options?: { readonly healthTimeoutMs?: number },
  ): Promise<ManagedSystem> {
    const existing = this.store.osPlatform.getManagedSystem(systemId);
    if (!existing) throw new NotFoundError(`Managed system "${systemId}" not found`);

    // Already alive & healthy? Re-confirm and return.
    if (existing.pid && existing.port && isProcessAlive(existing.pid)) {
      if (await this.probeHealth(existing.port, existing.healthPath)) {
        const refreshed = this.store.osPlatform.saveManagedSystem({
          ...existing,
          status: "running",
          lastHealthAt: this.now().toISOString(),
          lastError: null,
        });
        return this.toPublicSystem(refreshed);
      }
    }

    this.intentionalStops.delete(existing.id);
    const startAttemptId = NodeCrypto.randomUUID();
    const startAttemptMs = Date.now();
    const port = await this.allocatePort(existing.port);
    const databaseUrl =
      this.businessDb.resolveSchemaDatabaseUrl(existing.slug, existing.botId) ?? "";
    const mcpAuth = this.ensureMcpToken(existing.slug, existing.botId);

    const logPath = this.logFilePath(existing.slug);
    NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
    const outFd = NodeFS.openSync(logPath, "a");
    const errFd = NodeFS.openSync(logPath, "a");

    const runtimeDir = resolveRuntimeDir(existing.rootDir);
    const repoDir = resolveRepoDir(existing.rootDir);
    const dataDirPath = NodePath.join(existing.rootDir, ".data");
    NodeFS.mkdirSync(dataDirPath, { recursive: true });

    const dataHubEnv = this.getDataHubEnv?.() ?? null;
    const gatewayProxyUrl = this.resolveGatewayProxyUrl();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl,
      BOTVIS_APP_SLUG: existing.slug,
      BOTVIS_APP_SCHEMA: existing.schemaName,
      BOTVIS_APP_BASE_PATH: existing.proxyBasePath,
      BOTVIS_APP_MCP_TOKEN: mcpAuth.token,
      BOTVIS_APP_ROOT_DIR: existing.rootDir,
      BOTVIS_APP_REPO_DIR: repoDir,
      BOTVIS_APP_DATA_DIR: dataDirPath,
      BOTVIS_BOT_ID: existing.botId,
      BOTVIS_DATA_DIR: NodePath.dirname(this.appsBaseDir),
      ...(gatewayProxyUrl ? { BOTVIS_GATEWAY_PROXY_URL: gatewayProxyUrl } : {}),
      ...(dataHubEnv
        ? {
            BOTVIS_DATA_HUB_URL: dataHubEnv.url,
            BOTVIS_DATA_HUB_TOKEN: dataHubEnv.token,
            BOTVIS_DATA_HUB_STORAGE_DIR: dataHubEnv.storageDir,
          }
        : {}),
    };

    const simpleNodeMatch = /^node\s+([^\s"'|&;<>]+)$/.exec(existing.startCommand.trim());
    const child = simpleNodeMatch
      ? NodeChildProcess.spawn(process.execPath, [simpleNodeMatch[1]!], {
          cwd: runtimeDir,
          env,
          detached: true,
          windowsHide: true,
          stdio: ["ignore", outFd, errFd],
        })
      : NodeChildProcess.spawn(existing.startCommand, {
          cwd: runtimeDir,
          env,
          shell: true,
          detached: true,
          windowsHide: true,
          stdio: ["ignore", outFd, errFd],
        });
    const pid = child.pid ?? null;
    NodeFS.closeSync(outFd);
    NodeFS.closeSync(errFd);

    if (!pid) {
      this.reservedPorts.delete(port);
      this.onStartAttempt?.({
        systemId: existing.id,
        botId: existing.botId,
        attemptId: startAttemptId,
        outcome: "failed",
        code: "SYSTEM_SPAWN_FAILED",
        durationMs: Math.max(0, Date.now() - startAttemptMs),
        logPath,
      });
      throw new ValidationError(`Failed to spawn managed system "${existing.slug}"`);
    }

    const startedAt = this.now().toISOString();
    this.writeRuntimePidState({
      systemId: existing.id,
      slug: existing.slug,
      botId: existing.botId,
      pid,
      pgid: pid,
      port,
      healthPath: existing.healthPath,
      mcpPath: existing.mcpPath,
      rootDir: existing.rootDir,
      gatewayProxyUrl,
      startedAt,
      updatedAt: startedAt,
    });

    // Detach so Core Server restarts never terminate this business system!
    child.unref();

    // Crash auto-restart handler while Core Server is running
    child.on("exit", (code, signal) => {
      this.reservedPorts.delete(port);
      if (
        this.disposed ||
        this.intentionalStops.has(existing.id) ||
        !this.store.database.isOpen()
      ) {
        return;
      }
      const latest = this.store.osPlatform.getManagedSystem(existing.id);
      if (!latest || latest.pid !== pid) return;
      this.removeRuntimePidState(existing.slug);
      this.store.osPlatform.saveManagedSystem({
        ...latest,
        status: "error",
        pid: null,
        lastError: `Process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      });
      this.onCrashExit?.({
        systemId: existing.id,
        botId: existing.botId,
        logPath,
      });
      this.scheduleAutoRestart(existing.id);
    });

    this.store.osPlatform.saveManagedSystem({
      ...existing,
      port,
      pid,
      status: "starting",
      reattached: false,
      startedAt,
      lastError: null,
    });

    const healthy = await this.waitForHealth(
      port,
      existing.healthPath,
      options?.healthTimeoutMs ?? 10_000,
    );
    if (!healthy) {
      const unhealthy = this.store.osPlatform.saveManagedSystem({
        ...existing,
        port,
        pid: isProcessAlive(pid) ? pid : null,
        status: isProcessAlive(pid) ? "unhealthy" : "error",
        lastError: `Health check failed at http://127.0.0.1:${port}${existing.healthPath}`,
      });
      this.onStartAttempt?.({
        systemId: existing.id,
        botId: existing.botId,
        attemptId: startAttemptId,
        outcome: "failed",
        code: "SYSTEM_HEALTH_FAILED",
        durationMs: Math.max(0, Date.now() - startAttemptMs),
        logPath,
      });
      return this.toPublicSystem(unhealthy);
    }

    const running = this.store.osPlatform.saveManagedSystem({
      ...existing,
      port,
      pid,
      status: "running",
      reattached: false,
      startedAt,
      lastHealthAt: this.now().toISOString(),
      lastError: null,
    });

    let discoveredTools: ManagedSystemMcpTool[] = [];
    try {
      discoveredTools = await this.discoverSystemMcpTools(running.id);
    } catch {
      // Non-fatal: custom stacks may not implement /mcp yet.
    }

    const finalRow = this.store.osPlatform.getManagedSystem(running.id) ?? {
      ...running,
      discoveredTools,
    };
    const publicSystem = this.toPublicSystem(finalRow);
    this.onStartAttempt?.({
      systemId: existing.id,
      botId: existing.botId,
      attemptId: startAttemptId,
      outcome: "ok",
      durationMs: Math.max(0, Date.now() - startAttemptMs),
      logPath,
    });
    this.onEvent?.("managed_system.started", finalRow.id, { system: publicSystem });
    return publicSystem;
  }

  private scheduleAutoRestart(systemId: string): void {
    const nowMs = Date.now();
    const recent = (this.restartAttempts.get(systemId) ?? []).filter((ts) => nowMs - ts < 60_000);
    if (recent.length >= 3) return;
    recent.push(nowMs);
    this.restartAttempts.set(systemId, recent);
    const delayMs = 500 * Math.pow(2, recent.length - 1);
    const timer = setTimeout(() => {
      this.restartTimers.delete(systemId);
      if (this.intentionalStops.has(systemId)) return;
      void this.startSystem(systemId).catch(() => {
        // Recorded in system.lastError.
      });
    }, delayMs);
    timer.unref?.();
    this.restartTimers.set(systemId, timer);
  }

  async stopSystem(systemId: string): Promise<ManagedSystem> {
    const existing = this.store.osPlatform.getManagedSystem(systemId);
    if (!existing) throw new NotFoundError(`Managed system "${systemId}" not found`);

    this.intentionalStops.add(existing.id);
    const pendingTimer = this.restartTimers.get(existing.id);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.restartTimers.delete(existing.id);
    }

    const pidState = this.readRuntimePidState(existing.slug);
    const targetPid = existing.pid ?? pidState?.pid ?? null;

    if (targetPid && targetPid !== process.pid && isProcessAlive(targetPid)) {
      try {
        // Kill the detached process group first; fallback to direct pid.
        process.kill(-targetPid, "SIGTERM");
      } catch {
        try {
          process.kill(targetPid, "SIGTERM");
        } catch {
          // Process may have exited already.
        }
      }
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline && isProcessAlive(targetPid)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (isProcessAlive(targetPid)) {
        try {
          process.kill(-targetPid, "SIGKILL");
        } catch {
          try {
            process.kill(targetPid, "SIGKILL");
          } catch {
            // Ignore.
          }
        }
      }
    }

    if (existing.port) {
      this.reservedPorts.delete(existing.port);
    }
    this.removeRuntimePidState(existing.slug);

    const stopped = this.store.osPlatform.saveManagedSystem({
      ...existing,
      pid: null,
      status: "stopped",
      reattached: false,
      lastError: null,
    });
    const publicSystem = this.toPublicSystem(stopped);
    this.onEvent?.("managed_system.stopped", stopped.id, { system: publicSystem });
    return publicSystem;
  }

  async restartSystem(systemId: string): Promise<ManagedSystem> {
    await this.stopSystem(systemId);
    return this.startSystem(systemId);
  }

  async deleteSystem(
    systemId: string,
    options?: { readonly removeFiles?: boolean },
  ): Promise<boolean> {
    const existing = this.store.osPlatform.getManagedSystem(systemId);
    if (!existing) return false;
    await this.stopSystem(systemId);
    const deleted = this.store.osPlatform.deleteManagedSystem(systemId);
    if (options?.removeFiles && existing.rootDir.startsWith(`${this.appsBaseDir}${NodePath.sep}`)) {
      setTreeReadOnly(NodePath.join(existing.rootDir, "releases"), false);
      NodeFS.rmSync(existing.rootDir, { recursive: true, force: true });
    }
    if (deleted) {
      this.onEvent?.("managed_system.deleted", systemId, { systemId, slug: existing.slug });
    }
    return deleted;
  }

  private resolveSystemRowOrThrow(systemIdOrSlug: string): StoredManagedSystemRow {
    const row =
      this.store.osPlatform.getManagedSystem(systemIdOrSlug) ??
      this.store.osPlatform.getManagedSystemBySlug(systemIdOrSlug);
    if (!row) {
      throw new NotFoundError(`Managed system "${systemIdOrSlug}" not found`);
    }
    return row;
  }

  private computeRepoDirtyStatusForRow(row: StoredManagedSystemRow): ManagedSystemRepoDirtyStatus {
    const repoDir = resolveRepoDir(row.rootDir);
    const activeMeta = readActiveReleaseMetadata(row.rootDir);
    const activeReleaseId = activeMeta?.releaseId ?? null;
    const activeReleaseCommitSha = activeMeta?.commitSha ?? null;

    if (!this.hasGitRepo(repoDir)) {
      return {
        systemId: row.id,
        slug: row.slug,
        name: row.name,
        repoDir,
        activeReleaseId,
        activeReleaseCommitSha,
        headCommitSha: null,
        hasUncommittedChanges: false,
        hasUnreleasedCommits: false,
        dirty: false,
        changedFiles: [],
        summary: "Legacy non-git directory",
      };
    }

    const porcelain = NodeChildProcess.execFileSync("git", ["status", "--porcelain"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const uncommittedFiles = porcelain
      .split(/\r?\n/)
      .filter((line) => line.length >= 4)
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
    const hasUncommittedChanges = uncommittedFiles.length > 0;

    let headCommitSha: string | null = null;
    try {
      headCommitSha = this.runGitSync(repoDir, ["rev-parse", "HEAD"]);
    } catch {
      headCommitSha = null;
    }

    const hasUnreleasedCommits = Boolean(
      headCommitSha && activeReleaseCommitSha && headCommitSha !== activeReleaseCommitSha,
    );

    const committedChangedFiles: string[] = [];
    if (hasUnreleasedCommits && activeReleaseCommitSha) {
      try {
        const diffNames = this.runGitSync(repoDir, [
          "diff",
          "--name-only",
          `${activeReleaseCommitSha}..HEAD`,
        ]);
        if (diffNames) {
          for (const f of diffNames.split(/\r?\n/).filter(Boolean)) {
            committedChangedFiles.push(f.trim());
          }
        }
      } catch {
        // Ignore if activeReleaseCommitSha is not an ancestor.
      }
    }

    const changedFiles = Array.from(new Set([...committedChangedFiles, ...uncommittedFiles]));
    const dirty = hasUncommittedChanges || hasUnreleasedCommits;
    const summary = !dirty
      ? "Up to date with active release"
      : `${changedFiles.length || 1} file(s) changed since ${activeReleaseId ?? "initial release"}`;

    return {
      systemId: row.id,
      slug: row.slug,
      name: row.name,
      repoDir,
      activeReleaseId,
      activeReleaseCommitSha,
      headCommitSha,
      hasUncommittedChanges,
      hasUnreleasedCommits,
      dirty,
      changedFiles,
      summary,
    };
  }

  getRepoDirtyStatus(systemIdOrSlug: string): ManagedSystemRepoDirtyStatus {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    return this.computeRepoDirtyStatusForRow(row);
  }

  getRepoDiff(systemIdOrSlug: string): ManagedSystemRepoDiff {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const status = this.computeRepoDirtyStatusForRow(row);
    if (!this.hasGitRepo(status.repoDir)) {
      return {
        ...status,
        diffText: "",
        statText: "",
      };
    }

    const baseRef = status.activeReleaseCommitSha ?? "HEAD";
    let statText = "";
    let diffText = "";
    try {
      statText = this.runGitSync(status.repoDir, ["diff", "--stat", baseRef]);
    } catch {
      try {
        statText = this.runGitSync(status.repoDir, ["status", "--short"]);
      } catch {
        statText = "";
      }
    }
    try {
      diffText = this.runGitSync(status.repoDir, ["diff", baseRef]);
    } catch {
      try {
        diffText = this.runGitSync(status.repoDir, ["diff"]);
      } catch {
        diffText = "";
      }
    }

    // Include untracked file list in diffText so newly created files are visible
    const untracked = this.runGitSync(status.repoDir, [
      "ls-files",
      "--others",
      "--exclude-standard",
    ]);
    if (untracked) {
      const untrackedSection = untracked
        .split(/\r?\n/)
        .filter(Boolean)
        .map((f) => `+++ untracked: ${f}`)
        .join("\n");
      diffText = diffText ? `${diffText}\n\n${untrackedSection}` : untrackedSection;
    }

    const MAX_DIFF_CHARS = 32_768;
    if (diffText.length > MAX_DIFF_CHARS) {
      diffText = `${diffText.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated)`;
    }

    return {
      ...status,
      diffText,
      statText,
    };
  }

  private async probeReleaseSlotHealth(
    row: StoredManagedSystemRow,
    slotDir: string,
    healthTimeoutMs = 10_000,
  ): Promise<{ readonly healthy: boolean; readonly port: number; readonly error?: string }> {
    const tempPort = await this.allocatePort();
    const databaseUrl = this.businessDb.resolveSchemaDatabaseUrl(row.slug, row.botId) ?? "";
    const mcpAuth = this.ensureMcpToken(row.slug, row.botId);
    const dataDirPath = NodePath.join(row.rootDir, ".data");
    NodeFS.mkdirSync(dataDirPath, { recursive: true });

    const dataHubEnv = this.getDataHubEnv?.() ?? null;
    const gatewayProxyUrl = this.resolveGatewayProxyUrl();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(tempPort),
      HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl,
      BOTVIS_APP_SLUG: row.slug,
      BOTVIS_APP_SCHEMA: row.schemaName,
      BOTVIS_APP_BASE_PATH: row.proxyBasePath,
      BOTVIS_APP_MCP_TOKEN: mcpAuth.token,
      BOTVIS_APP_ROOT_DIR: row.rootDir,
      BOTVIS_APP_REPO_DIR: resolveRepoDir(row.rootDir),
      BOTVIS_APP_DATA_DIR: dataDirPath,
      BOTVIS_BOT_ID: row.botId,
      BOTVIS_DATA_DIR: NodePath.dirname(this.appsBaseDir),
      ...(gatewayProxyUrl ? { BOTVIS_GATEWAY_PROXY_URL: gatewayProxyUrl } : {}),
      ...(dataHubEnv
        ? {
            BOTVIS_DATA_HUB_URL: dataHubEnv.url,
            BOTVIS_DATA_HUB_TOKEN: dataHubEnv.token,
            BOTVIS_DATA_HUB_STORAGE_DIR: dataHubEnv.storageDir,
          }
        : {}),
    };

    let stderrTail = "";
    const simpleNodeMatch = /^node\s+([^\s"'|&;<>]+)$/.exec(row.startCommand.trim());
    const child = simpleNodeMatch
      ? NodeChildProcess.spawn(process.execPath, [simpleNodeMatch[1]!], {
          cwd: slotDir,
          env,
          detached: true,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : NodeChildProcess.spawn(row.startCommand, {
          cwd: slotDir,
          env,
          shell: true,
          detached: true,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-1000);
    });

    const pid = child.pid ?? null;
    try {
      if (!pid) {
        return {
          healthy: false,
          port: tempPort,
          error: "Failed to spawn candidate release process",
        };
      }
      const healthy = await this.waitForHealth(tempPort, row.healthPath, healthTimeoutMs);
      return healthy
        ? { healthy: true, port: tempPort }
        : {
            healthy: false,
            port: tempPort,
            error:
              stderrTail.trim() ||
              `Blue-green health probe failed at http://127.0.0.1:${tempPort}${row.healthPath}`,
          };
    } finally {
      if (pid && pid !== process.pid && isProcessAlive(pid)) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // Ignore.
          }
        }
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && isProcessAlive(pid)) {
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
        if (isProcessAlive(pid)) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // Ignore.
            }
          }
        }
      }
      this.reservedPorts.delete(tempPort);
    }
  }

  async releaseSystem(
    systemIdOrSlug: string,
    options?: {
      readonly commitMessage?: string | undefined;
      readonly skipBuild?: boolean | undefined;
      readonly healthTimeoutMs?: number | undefined;
    },
  ): Promise<ManagedSystemReleaseResult> {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const repoDir = resolveRepoDir(row.rootDir);
    const releasesDir = NodePath.join(row.rootDir, "releases");
    NodeFS.mkdirSync(releasesDir, { recursive: true });

    // Ensure repo is initialized as a git repo
    if (!this.hasGitRepo(repoDir)) {
      this.runGitSync(repoDir, ["init"]);
      this.runGitSync(repoDir, ["config", "user.name", "Botvis App Builder"]);
      this.runGitSync(repoDir, ["config", "user.email", "botvis-app@local.botvis.dev"]);
    }

    // Step 1: Run build / syntax validation inside repo/ BEFORE snapshotting
    let buildOutput = "";
    let buildSkipped = Boolean(options?.skipBuild);
    if (!buildSkipped) {
      const hasNodeModules = NodeFS.existsSync(NodePath.join(repoDir, "node_modules"));
      const isDefaultNpmBuild = row.buildCommand.trim() === "npm run build";
      if (isDefaultNpmBuild && !hasNodeModules) {
        // Zero-dependency Golden App fallback: syntax-check the entrypoint script
        const simpleNodeMatch = /^node\s+([^\s"'|&;<>]+)$/.exec(row.startCommand.trim());
        const entryFile = simpleNodeMatch?.[1] ?? "runtime/boot.mjs";
        const absEntry = NodePath.join(repoDir, entryFile);
        if (NodeFS.existsSync(absEntry)) {
          try {
            buildOutput = NodeChildProcess.execFileSync(process.execPath, ["--check", absEntry], {
              cwd: repoDir,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "pipe"],
            });
          } catch (err) {
            const msg =
              err instanceof Error && "stderr" in err
                ? String((err as { stderr?: unknown }).stderr || err.message)
                : String(err);
            throw new ValidationError(`Syntax check failed in repo/: ${msg.trim()}`);
          }
        }
        buildSkipped = true;
      } else if (row.buildCommand.trim()) {
        try {
          buildOutput = NodeChildProcess.execSync(row.buildCommand, {
            cwd: repoDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch (err) {
          const msg =
            err instanceof Error && "stderr" in err
              ? String((err as { stderr?: unknown }).stderr || err.message)
              : String(err);
          throw new ValidationError(`Build failed (${row.buildCommand}): ${msg.trim()}`);
        }
      }
    }

    // Step 2: Commit pending repo/ changes so every release maps 1:1 to a Git commit SHA
    const porcelain = this.runGitSync(repoDir, ["status", "--porcelain"]);
    if (porcelain.length > 0) {
      this.runGitSync(repoDir, ["add", "-A"]);
      const msg =
        options?.commitMessage?.trim() ||
        `release(${row.slug}): publish update via botvis_app_release`;
      this.runGitSync(repoDir, ["commit", "-m", msg]);
    }
    const commitSha = this.runGitSync(repoDir, ["rev-parse", "HEAD"]);

    // Step 3: Copy repo/ into an isolated candidate slot releases/<releaseId>/
    const previousMeta = readActiveReleaseMetadata(row.rootDir);
    const previousReleaseId = previousMeta?.releaseId ?? null;
    const releaseId = `rel_${Date.now().toString(36)}_${NodeCrypto.randomUUID().slice(0, 6)}`;
    const candidateDir = NodePath.join(releasesDir, releaseId);
    copyRepoToReleaseSlot(repoDir, candidateDir);

    const releaseMeta: ManagedSystemReleaseMetadata = {
      releaseId,
      commitSha,
      releasedAt: this.now().toISOString(),
      previousReleaseId,
      slug: row.slug,
      healthPath: row.healthPath,
      buildSkipped,
    };
    NodeFS.writeFileSync(
      NodePath.join(candidateDir, RELEASE_METADATA_FILE),
      `${JSON.stringify(releaseMeta, null, 2)}\n`,
      "utf8",
    );

    // Step 4: Blue-green temporary port /health probe BEFORE touching running releases/current!
    const probe = await this.probeReleaseSlotHealth(
      row,
      candidateDir,
      options?.healthTimeoutMs ?? 10_000,
    );
    if (!probe.healthy) {
      NodeFS.rmSync(candidateDir, { recursive: true, force: true });
      throw new ValidationError(
        `Release aborted: ${probe.error ?? "Candidate release failed health check"}. Running release (${previousReleaseId ?? "none"}) was not affected.`,
      );
    }

    releaseMeta.verifiedPort = probe.port;
    NodeFS.writeFileSync(
      NodePath.join(candidateDir, RELEASE_METADATA_FILE),
      `${JSON.stringify(releaseMeta, null, 2)}\n`,
      "utf8",
    );

    // Step 5: Lock candidate read-only, atomically switch releases/current, and cut over running service
    setTreeReadOnly(candidateDir, true);
    switchCurrentReleaseSlot(releasesDir, releaseId);

    const wasRunning = row.status === "running" || Boolean(row.pid && isProcessAlive(row.pid));
    let updatedSystem: ManagedSystem;
    let restarted = false;
    if (wasRunning) {
      updatedSystem = await this.restartSystem(row.id);
      restarted = true;
    } else {
      updatedSystem = await this.startSystem(row.id);
      restarted = true;
    }

    this.onEvent?.("managed_system.released", row.id, {
      systemId: row.id,
      slug: row.slug,
      release: releaseMeta,
      previousReleaseId,
    });

    return {
      system: updatedSystem,
      release: releaseMeta,
      previousReleaseId,
      commitSha,
      verifiedHealth: true,
      restarted,
      ...(buildOutput.trim() ? { buildOutput: buildOutput.trim() } : {}),
    };
  }

  revertRepoChanges(systemIdOrSlug: string): ManagedSystemRepoDirtyStatus {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const repoDir = resolveRepoDir(row.rootDir);
    if (!this.hasGitRepo(repoDir)) {
      throw new ValidationError(`Managed system "${row.slug}" does not have a Git repo/`);
    }
    const activeMeta = readActiveReleaseMetadata(row.rootDir);
    const targetRef = activeMeta?.commitSha ?? "HEAD";
    this.runGitSync(repoDir, ["reset", "--hard", targetRef]);
    this.runGitSync(repoDir, ["clean", "-fd"]);

    const status = this.computeRepoDirtyStatusForRow(row);
    this.onEvent?.("managed_system.repo_reverted", row.id, {
      systemId: row.id,
      slug: row.slug,
      targetRef,
    });
    return status;
  }

  listReleases(systemIdOrSlug: string): ManagedSystemReleaseMetadata[] {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const releasesDir = NodePath.join(row.rootDir, "releases");
    if (!NodeFS.existsSync(releasesDir)) return [];
    const results: ManagedSystemReleaseMetadata[] = [];
    for (const entry of NodeFS.readdirSync(releasesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "current") continue;
      const metaPath = NodePath.join(releasesDir, entry.name, RELEASE_METADATA_FILE);
      if (!NodeFS.existsSync(metaPath)) continue;
      try {
        const parsed = JSON.parse(
          NodeFS.readFileSync(metaPath, "utf8"),
        ) as ManagedSystemReleaseMetadata;
        if (parsed && typeof parsed.releaseId === "string") {
          results.push(parsed);
        }
      } catch {
        // Ignore malformed release metadata.
      }
    }
    return results.sort((a, b) => b.releasedAt.localeCompare(a.releasedAt));
  }

  /**
   * P3-3 Verification Gate: Spawns a candidate release slot on an ephemeral shadow port
   * and verifies BOTH `/health` AND `/mcp` (`initialize` + `tools/list`) before cutover!
   */
  async probeReleaseSlotHealthAndMcp(
    systemIdOrSlug: string,
    releaseDir: string,
    timeoutMs = 10_000,
  ): Promise<{
    readonly healthy: boolean;
    readonly mcpHealthy: boolean;
    readonly port: number;
    readonly toolCount: number;
    readonly error?: string | undefined;
    readonly mcpError?: string | undefined;
  }> {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const port = await this.allocatePort();
    const databaseUrl = this.businessDb.resolveSchemaDatabaseUrl(row.slug, row.botId) ?? "";
    const mcpAuth = this.ensureMcpToken(row.slug, row.botId);
    const dataDirPath = NodePath.join(row.rootDir, ".data");
    NodeFS.mkdirSync(dataDirPath, { recursive: true });
    const dataHubEnv = this.getDataHubEnv?.() ?? null;
    const gatewayProxyUrl = this.resolveGatewayProxyUrl();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATABASE_URL: databaseUrl,
      BOTVIS_APP_SLUG: row.slug,
      BOTVIS_APP_SCHEMA: row.schemaName,
      BOTVIS_APP_BASE_PATH: row.proxyBasePath,
      BOTVIS_APP_MCP_TOKEN: mcpAuth.token,
      BOTVIS_APP_ROOT_DIR: row.rootDir,
      BOTVIS_APP_REPO_DIR: resolveRepoDir(row.rootDir),
      BOTVIS_APP_DATA_DIR: dataDirPath,
      BOTVIS_BOT_ID: row.botId,
      BOTVIS_DATA_DIR: NodePath.dirname(this.appsBaseDir),
      ...(gatewayProxyUrl ? { BOTVIS_GATEWAY_PROXY_URL: gatewayProxyUrl } : {}),
      ...(dataHubEnv
        ? {
            BOTVIS_DATA_HUB_URL: dataHubEnv.url,
            BOTVIS_DATA_HUB_TOKEN: dataHubEnv.token,
            BOTVIS_DATA_HUB_STORAGE_DIR: dataHubEnv.storageDir,
          }
        : {}),
    };
    let child: NodeChildProcess.ChildProcess | null = null;
    try {
      const simpleNodeMatch = /^node\s+([^\s"'|&;<>]+)$/.exec(row.startCommand.trim());
      child = simpleNodeMatch
        ? NodeChildProcess.spawn(process.execPath, [simpleNodeMatch[1]!], {
            cwd: releaseDir,
            env,
            detached: true,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          })
        : NodeChildProcess.spawn(row.startCommand, {
            cwd: releaseDir,
            env,
            shell: true,
            detached: true,
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
      let stderrTail = "";
      let exitedEarly: number | null = null;
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-1000);
      });
      child.once("exit", (code) => {
        exitedEarly = code ?? 1;
      });

      const deadline = Date.now() + timeoutMs;
      let healthy = false;
      while (Date.now() < deadline) {
        if (exitedEarly !== null) break;
        if (await this.probeHealth(port, row.healthPath, 1000)) {
          healthy = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 120));
      }

      if (!healthy) {
        return {
          healthy: false,
          mcpHealthy: false,
          port,
          toolCount: 0,
          error:
            stderrTail.trim() ||
            (exitedEarly !== null
              ? `Shadow process exited with code ${exitedEarly}`
              : `Shadow health probe timed out on ${row.healthPath}`),
        };
      }

      // Probe /mcp JSON-RPC initialize + tools/list on the shadow port
      const mcpPath = row.mcpPath.startsWith("/") ? row.mcpPath : `/${row.mcpPath}`;
      const token = this.resolveMcpToken(row);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}`, "x-botvis-mcp-token": token } : {}),
      };
      try {
        const initRes = await this.fetchImpl(`http://127.0.0.1:${port}${mcpPath}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "shadow-init",
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              clientInfo: { name: "botvis-shadow-gate", version: "1.0.0" },
              capabilities: {},
            },
          }),
        });
        if (!initRes.ok) {
          return {
            healthy: true,
            mcpHealthy: false,
            port,
            toolCount: 0,
            mcpError: `Shadow /mcp initialize returned HTTP ${initRes.status}`,
          };
        }
        const listRes = await this.fetchImpl(`http://127.0.0.1:${port}${mcpPath}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "shadow-tools",
            method: "tools/list",
            params: {},
          }),
        });
        if (!listRes.ok) {
          return {
            healthy: true,
            mcpHealthy: false,
            port,
            toolCount: 0,
            mcpError: `Shadow /mcp tools/list returned HTTP ${listRes.status}`,
          };
        }
        const listJson = (await listRes.json()) as { result?: { tools?: unknown[] } };
        const toolCount = Array.isArray(listJson.result?.tools) ? listJson.result.tools.length : 0;
        return { healthy: true, mcpHealthy: true, port, toolCount };
      } catch (err) {
        return {
          healthy: true,
          mcpHealthy: false,
          port,
          toolCount: 0,
          mcpError: err instanceof Error ? err.message : String(err),
        };
      }
    } finally {
      if (child?.pid && isProcessAlive(child.pid)) {
        try {
          child.kill("SIGTERM");
        } catch {
          // Ignore already exited shadow process.
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (child.pid && isProcessAlive(child.pid)) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore.
          }
        }
      }
      this.reservedPorts.delete(port);
    }
  }

  async rollbackRelease(
    systemIdOrSlug: string,
    targetReleaseId?: string,
    options?: {
      readonly restoreSchema?: boolean | undefined;
      readonly revertGit?: boolean | undefined;
      readonly backupId?: string | undefined;
    },
  ): Promise<ManagedSystemReleaseResult> {
    const row = this.resolveSystemRowOrThrow(systemIdOrSlug);
    const releasesDir = NodePath.join(row.rootDir, "releases");
    const activeMeta = readActiveReleaseMetadata(row.rootDir);
    const candidateReleaseId = targetReleaseId?.trim() || activeMeta?.previousReleaseId || null;
    if (!candidateReleaseId) {
      throw new ValidationError(`No previous release available to roll back for "${row.slug}"`);
    }
    const targetDir = NodePath.join(releasesDir, candidateReleaseId);
    if (!NodeFS.existsSync(targetDir)) {
      throw new NotFoundError(`Release slot "${candidateReleaseId}" not found for "${row.slug}"`);
    }
    const metaPath = NodePath.join(targetDir, RELEASE_METADATA_FILE);
    const targetMeta: ManagedSystemReleaseMetadata = NodeFS.existsSync(metaPath)
      ? (JSON.parse(NodeFS.readFileSync(metaPath, "utf8")) as ManagedSystemReleaseMetadata)
      : {
          releaseId: candidateReleaseId,
          commitSha: activeMeta?.commitSha ?? "",
          releasedAt: this.now().toISOString(),
          previousReleaseId: null,
          slug: row.slug,
          healthPath: row.healthPath,
        };

    const probe = await this.probeReleaseSlotHealth(row, targetDir, 10_000);
    if (!probe.healthy) {
      throw new ValidationError(
        `Rollback target "${candidateReleaseId}" failed health check: ${probe.error ?? "unhealthy"}`,
      );
    }

    // 1. Switch releases/current back to historical release slot
    switchCurrentReleaseSlot(releasesDir, candidateReleaseId);

    // 2. Synchronize local Git repo/ commit when available
    let revertedGitCommitSha: string | null = null;
    const repoDir = resolveRepoDir(row.rootDir);
    if (options?.revertGit !== false && this.hasGitRepo(repoDir) && targetMeta.commitSha) {
      try {
        this.runGitSync(repoDir, ["reset", "--hard", targetMeta.commitSha]);
        this.runGitSync(repoDir, ["clean", "-fd"]);
        revertedGitCommitSha = this.runGitSync(repoDir, ["rev-parse", "HEAD"]);
      } catch {
        // Best-effort if commit was pruned; release slot rollback still succeeds.
      }
    }

    // 3. Synchronize Business DB Schema with pre-upgrade backup snapshot when available
    let restoredBackupId: string | null = null;
    let restoredSchema: string | null = null;
    if (options?.restoreSchema !== false) {
      const candidateBackupId =
        options?.backupId?.trim() ||
        activeMeta?.preUpgradeBackupId ||
        this.store.osPlatform.listBusinessDbBackups({
          slug: row.slug,
          scope: "schema",
          limit: 1,
        })[0]?.id ||
        null;
      if (candidateBackupId) {
        const restored = this.businessDb.restoreBackup(candidateBackupId, row.slug);
        restoredBackupId = restored.backup.id;
        restoredSchema = restored.restoredSchema;
      }
    }

    if (targetMeta.upstreamVersion !== undefined) {
      this.store.osPlatform.saveManagedSystem({
        ...row,
        upstreamVersion: targetMeta.upstreamVersion ?? null,
      });
    }

    const wasRunning = row.status === "running" || Boolean(row.pid && isProcessAlive(row.pid));
    const updatedSystem = wasRunning
      ? await this.restartSystem(row.id)
      : this.toPublicSystem(this.resolveSystemRowOrThrow(row.id));

    this.onEvent?.("managed_system.rolled_back", row.id, {
      systemId: row.id,
      slug: row.slug,
      release: targetMeta,
      fromReleaseId: activeMeta?.releaseId ?? null,
      restoredBackupId,
      revertedGitCommitSha,
    });

    return {
      system: updatedSystem,
      release: targetMeta,
      previousReleaseId: activeMeta?.releaseId ?? null,
      commitSha: targetMeta.commitSha,
      verifiedHealth: true,
      restarted: wasRunning,
      restoredBackupId,
      restoredSchema,
      revertedGitCommitSha,
    };
  }

  /**
   * Reattach surviving detached business apps on startup, restarting any whose
   * recorded gateway proxy URL is missing or no longer matches the live Core Server.
   */
  async reattachSurvivingProcesses(options?: {
    readonly startAutoStart?: boolean;
    readonly restartOnStaleGatewayProxy?: boolean;
  }): Promise<{
    readonly reattachedIds: string[];
    readonly restartedIds: string[];
    readonly stoppedIds: string[];
  }> {
    return this.runSerializedReconcile(async () => {
      const reattachedIds: string[] = [];
      const restartedIds: string[] = [];
      const stoppedIds: string[] = [];
      const systems = this.store.osPlatform.listManagedSystems();
      const currentGatewayProxyUrl = this.resolveGatewayProxyUrl();

      for (const sys of systems) {
        const pidState = this.readRuntimePidState(sys.slug);
        const pid = pidState?.pid ?? sys.pid;
        const port = pidState?.port ?? sys.port;
        if (pid && port && isProcessAlive(pid)) {
          const healthy = await this.probeHealth(port, sys.healthPath, 1500);
          if (healthy) {
            const recordedGatewayProxyUrl = pidState?.gatewayProxyUrl?.trim() || null;
            const gatewayProxyStale =
              options?.restartOnStaleGatewayProxy !== false &&
              Boolean(currentGatewayProxyUrl) &&
              recordedGatewayProxyUrl !== currentGatewayProxyUrl;
            if (gatewayProxyStale) {
              // Ensure stopSystem targets the live PID and allocatePort preserves the app's port.
              this.store.osPlatform.saveManagedSystem({
                ...sys,
                pid,
                port,
              });
              try {
                await this.restartSystem(sys.id);
                restartedIds.push(sys.id);
              } catch {
                // Recorded on system.lastError.
              }
              continue;
            }
            this.reservedPorts.add(port);
            const nowIso = this.now().toISOString();
            this.store.osPlatform.saveManagedSystem({
              ...sys,
              pid,
              port,
              status: "running",
              reattached: true,
              lastHealthAt: nowIso,
              lastError: null,
            });
            try {
              await this.discoverSystemMcpTools(sys.id);
            } catch {
              // Best-effort tool refresh on reattach.
            }
            reattachedIds.push(sys.id);
            continue;
          }
        }

        this.removeRuntimePidState(sys.slug);
        if (sys.status !== "stopped") {
          this.store.osPlatform.saveManagedSystem({
            ...sys,
            pid: null,
            status: "stopped",
            reattached: false,
          });
          stoppedIds.push(sys.id);
        }

        if (options?.startAutoStart && sys.autoStart) {
          try {
            await this.startSystem(sys.id);
          } catch {
            // Recorded on system.lastError.
          }
        }
      }

      return { reattachedIds, restartedIds, stoppedIds };
    });
  }

  readLogs(systemId: string, tail = 200): ManagedSystemLogEntry[] {
    const existing = this.store.osPlatform.getManagedSystem(systemId);
    if (!existing) throw new NotFoundError(`Managed system "${systemId}" not found`);
    const logPath = this.logFilePath(existing.slug);
    if (!NodeFS.existsSync(logPath)) return [];
    const raw = NodeFS.readFileSync(logPath, "utf8");
    const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
    const sliced = lines.slice(-Math.max(1, Math.min(1000, tail)));
    const startSeq = Math.max(1, lines.length - sliced.length + 1);
    const fallbackTs = this.now().toISOString();
    return sliced.map((line, index) => ({
      seq: startSeq + index,
      stream: line.toLowerCase().includes("error") ? "stderr" : "stdout",
      line,
      timestamp: fallbackTs,
    }));
  }

  private resolveMcpToken(row: StoredManagedSystemRow): string {
    if (!row.mcpTokenSecretKey) return "";
    try {
      return this.vault.resolveSecretForRuntime({
        secretRef: row.mcpTokenSecretKey,
        botId: row.botId,
        actor: "managed-system-mcp-bus",
      }).value;
    } catch {
      return "";
    }
  }

  private async callUpstreamMcpRpc(
    row: StoredManagedSystemRow,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (!row.port) {
      throw new ValidationError(`Managed system "${row.slug}" is not running`);
    }
    const mcpPath = row.mcpPath.startsWith("/") ? row.mcpPath : `/${row.mcpPath}`;
    const token = this.resolveMcpToken(row);
    const res = await this.fetchImpl(`http://127.0.0.1:${row.port}${mcpPath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}`, "x-botvis-mcp-token": token } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: NodeCrypto.randomUUID(),
        method,
        params,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new ValidationError(
        `Managed system "${row.slug}" MCP request failed (${res.status}): ${errText.slice(0, 200)}`,
      );
    }
    return (await res.json()) as Record<string, unknown>;
  }

  async discoverSystemMcpTools(systemId: string): Promise<ManagedSystemMcpTool[]> {
    const row = this.store.osPlatform.getManagedSystem(systemId);
    if (!row) throw new NotFoundError(`Managed system "${systemId}" not found`);
    if (!row.port || row.status === "stopped") {
      return [];
    }

    await this.callUpstreamMcpRpc(row, "initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "botvis-mcp-bus", version: "1.0.0" },
      capabilities: {},
    });

    const listResp = await this.callUpstreamMcpRpc(row, "tools/list", {});
    const result =
      listResp.result && typeof listResp.result === "object"
        ? (listResp.result as { tools?: unknown[] })
        : {};
    const rawTools = Array.isArray(result.tools) ? result.tools : [];
    const discovered: ManagedSystemMcpTool[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const t = item as Record<string, unknown>;
      const name = typeof t.name === "string" ? t.name.trim() : "";
      if (!name) continue;
      const description = typeof t.description === "string" ? t.description : "";
      const inputSchema =
        t.inputSchema && typeof t.inputSchema === "object" && !Array.isArray(t.inputSchema)
          ? (t.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} };
      discovered.push({
        appSlug: row.slug,
        qualifiedName: qualifiedMcpToolName(row.slug, name),
        name,
        description,
        inputSchema,
        mutatesData: inferToolMutatesData(
          name,
          typeof t.mutatesData === "boolean" ? t.mutatesData : undefined,
        ),
      });
    }

    this.store.osPlatform.saveManagedSystem({
      ...row,
      discoveredTools: discovered,
    });
    this.onEvent?.("managed_system.tools_discovered", row.id, {
      systemId: row.id,
      slug: row.slug,
      toolCount: discovered.length,
    });
    return discovered;
  }

  listAccessibleMcpTools(callerBotId?: string | null, appSlug?: string): ManagedSystemMcpTool[] {
    const systems = this.store.osPlatform.listManagedSystems();
    const result: ManagedSystemMcpTool[] = [];
    for (const sys of systems) {
      if (appSlug && sys.slug !== normalizeAppSlug(appSlug)) continue;
      if (!this.canBotAccessSystem(sys, callerBotId)) continue;
      for (const tool of sys.discoveredTools) {
        result.push(tool);
      }
    }
    return result;
  }

  async invokeMcpTool(input: InvokeManagedSystemToolInput): Promise<InvokeManagedSystemToolResult> {
    let targetSlug = input.appSlug?.trim() ? normalizeAppSlug(input.appSlug) : null;
    let targetToolName = input.toolName.trim();

    const parsedQualified = parseQualifiedMcpToolName(targetToolName);
    if (parsedQualified) {
      targetToolName = parsedQualified.toolName;
      if (!targetSlug) {
        const matched = this.store.osPlatform
          .listManagedSystems()
          .find((s) => toSqlIdentifierSlug(s.slug) === parsedQualified.sqlSlug);
        if (matched) targetSlug = matched.slug;
      }
    }

    if (!targetSlug) {
      throw new ValidationError(
        `Missing 'appSlug' for tool "${input.toolName}". Provide appSlug or qualified name app_<slug>__<toolName>.`,
      );
    }

    const row = this.store.osPlatform.getManagedSystemBySlug(targetSlug);
    if (!row) {
      throw new NotFoundError(`Managed system "${targetSlug}" not found`);
    }
    if (!this.canBotAccessSystem(row, input.callerBotId)) {
      throw new ValidationError(
        `Bot "${input.callerBotId ?? "unknown"}" is not authorized to invoke MCP tools on system "${row.slug}" (policy=${row.mcpAccessPolicy})`,
      );
    }
    if (!row.port || row.status !== "running") {
      throw new ValidationError(
        `Managed system "${row.slug}" is currently ${row.status}; start it first.`,
      );
    }

    const rpcResp = await this.callUpstreamMcpRpc(row, "tools/call", {
      name: targetToolName,
      arguments: input.arguments ?? {},
    });

    if (rpcResp.error && typeof rpcResp.error === "object") {
      const errObj = rpcResp.error as { message?: string };
      return {
        appSlug: row.slug,
        toolName: targetToolName,
        qualifiedName: qualifiedMcpToolName(row.slug, targetToolName),
        isError: true,
        content: [{ type: "text", text: errObj.message ?? "MCP tool error" }],
        mutatesData: false,
      };
    }

    const resultObj =
      rpcResp.result && typeof rpcResp.result === "object"
        ? (rpcResp.result as {
            isError?: boolean;
            content?: Array<{ type: string; text?: string }>;
            structuredContent?: unknown;
          })
        : {};
    const toolMeta = row.discoveredTools.find((t) => t.name === targetToolName);
    const mutatesData = inferToolMutatesData(targetToolName, toolMeta?.mutatesData);
    const isError = Boolean(resultObj.isError);

    if (!isError && mutatesData) {
      this.onEvent?.("managed_system.data_changed", row.id, {
        systemId: row.id,
        appSlug: row.slug,
        toolName: targetToolName,
        callerBotId: input.callerBotId ?? null,
        timestamp: this.now().toISOString(),
      });
    }

    return {
      appSlug: row.slug,
      toolName: targetToolName,
      qualifiedName: qualifiedMcpToolName(row.slug, targetToolName),
      isError,
      content: Array.isArray(resultObj.content)
        ? resultObj.content
        : [{ type: "text", text: JSON.stringify(resultObj, null, 2) }],
      ...(resultObj.structuredContent !== undefined
        ? { structuredContent: resultObj.structuredContent }
        : {}),
      mutatesData,
    };
  }

  async proxyRequest(input: {
    readonly appSlug: string;
    readonly method: string;
    readonly subpath: string;
    readonly search: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly body?: Uint8Array | string | null | undefined;
    readonly remoteAddress?: string | null | undefined;
    readonly queryPasscode?: string | null | undefined;
  }): Promise<{
    readonly status: number;
    readonly headers: Record<string, string>;
    readonly body: Uint8Array;
  }> {
    const slug = normalizeAppSlug(input.appSlug);
    const row = this.store.osPlatform.getManagedSystemBySlug(slug);
    if (!row) {
      return {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: Buffer.from(JSON.stringify({ error: `Managed system "${slug}" not found` })),
      };
    }

    const fromLoopback = isLoopbackAddress(input.remoteAddress);
    if (!fromLoopback && !row.lanExposed) {
      return {
        status: 403,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: Buffer.from(
          JSON.stringify({ error: `LAN access is disabled for managed system "${slug}"` }),
        ),
      };
    }

    if (!fromLoopback && row.lanPasscodeHash) {
      const candidate = input.headers["x-botvis-app-passcode"] ?? input.queryPasscode ?? null;
      if (!verifyLanPasscodeHash(row.lanPasscodeHash, candidate)) {
        return {
          status: 401,
          headers: { "content-type": "application/json; charset=utf-8" },
          body: Buffer.from(
            JSON.stringify({
              error: "Passcode required for LAN access",
              passcodeRequired: true,
            }),
          ),
        };
      }
    }

    if (!row.port || row.status !== "running") {
      return {
        status: 503,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: Buffer.from(
          JSON.stringify({
            error: `Managed system "${slug}" is not running (status=${row.status})`,
          }),
        ),
      };
    }

    const cleanSubpath = input.subpath.startsWith("/") ? input.subpath : `/${input.subpath}`;
    const targetUrl = `http://127.0.0.1:${row.port}${cleanSubpath}${input.search}`;
    const mount = input.headers["x-botvis-app-mount"];
    const scoped = mount !== undefined && /^\/_botvis_app\/[a-f0-9]{48}$/.test(mount);
    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.headers)) {
      if (!v) continue;
      const lower = k.toLowerCase();
      if (
        lower === "x-botvis-app-mount" ||
        lower === "x-botvis-bootstrap-token" ||
        lower === "x-desktop-bootstrap-token" ||
        lower === "x-botvis-local-secret" ||
        lower === "accept-encoding" ||
        (scoped && ["authorization", "cookie", "referer"].includes(lower)) ||
        lower === "host" ||
        lower === "connection" ||
        lower === "content-length" ||
        lower === "x-botvis-app-passcode"
      ) {
        continue;
      }
      if (lower === "cookie") {
        const sanitizedCookie = stripBotvisSessionCookie(v);
        if (sanitizedCookie) forwardHeaders[lower] = sanitizedCookie;
        continue;
      }
      forwardHeaders[lower] = v;
    }
    forwardHeaders["x-forwarded-prefix"] = row.proxyBasePath;
    if (input.remoteAddress) {
      forwardHeaders["x-forwarded-for"] = input.remoteAddress;
    }

    const hasBody =
      input.method !== "GET" &&
      input.method !== "HEAD" &&
      input.body !== undefined &&
      input.body !== null;
    const upstream = await this.fetchImpl(targetUrl, {
      method: input.method,
      headers: forwardHeaders,
      redirect: "manual",
      ...(hasBody
        ? { body: typeof input.body === "string" ? input.body : Buffer.from(input.body!) }
        : {}),
    });

    const respHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === "transfer-encoding" || lower === "connection") return;
      if (row.embeddable && (lower === "x-frame-options" || lower === "content-security-policy")) {
        return;
      }
      respHeaders[lower] = value;
    });
    if (row.embeddable) {
      respHeaders["content-security-policy"] =
        "frame-ancestors 'self' wails: http://wails.localhost http://wails.localhost:* http://127.0.0.1:* http://localhost:*";
    }

    // Keep the upstream's configured base path intact. Only browser-facing HTML/JS/CSS/manifest
    // responses and redirect headers need the scoped gateway prefix so sub-requests stay authorized.
    if (scoped) {
      respHeaders["referrer-policy"] = "no-referrer";
      respHeaders["cache-control"] = "no-store";
      delete respHeaders["set-cookie"];
      if (respHeaders["location"]) {
        respHeaders["location"] = rewriteScopedLocationHeader(
          respHeaders["location"],
          row.proxyBasePath,
          mount,
        );
      }
      const contentType = respHeaders["content-type"];
      if (isScopedTextRewriteContentType(contentType)) {
        const rawText = await upstream.text();
        delete respHeaders["content-length"];
        delete respHeaders["content-encoding"];
        delete respHeaders.etag;
        const rewritten = rewriteScopedProxyText(rawText, row.proxyBasePath, mount);
        const finalText = contentType?.toLowerCase().startsWith("text/html")
          ? injectScopedProxyRuntimeShim(rewritten, row.proxyBasePath, mount)
          : rewritten;
        return {
          status: upstream.status,
          headers: respHeaders,
          body: Buffer.from(finalText),
        };
      }
    }
    const arrBuf = await upstream.arrayBuffer();
    return {
      status: upstream.status,
      headers: respHeaders,
      body: new Uint8Array(arrBuf),
    };
  }
}
