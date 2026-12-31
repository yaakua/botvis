// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import { applyDataModels } from "./dataHubModels.ts";
import { DataHubAccess } from "./dataHubAccess.ts";
import { DataHubStore } from "./dataHubStore.ts";
import { executeTransfer } from "./dataHubTransfer.ts";
import { ValidationError, ForbiddenError } from "./errors.ts";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import {
  DISTRIBUTION_PROTOCOL_VERSION,
  DISTRIBUTION_VIDEO_PLATFORMS,
  type AssetHubAssetCategory,
  type AssetHubAssetStatus,
  type AssetHubMediaType,
  type AssetHubPackageAssetRole,
  type AssetHubPackageStatus,
  type AssetHubProjectType,
  type AssetHubReviewDecision,
  type AssetHubScope,
  type LocalAssetHubSettings,
  type LocalAssetHubStatus,
  type UpdateLocalAssetHubSettingsInput,
} from "@botvis/contracts";
import { handleDistributionExecutorHttp } from "./distributionHttp.ts";
import {
  DEFAULT_ASSET_HUB_PORT,
  LocalAssetHubStore,
  generateAssetHubApiToken,
  inferMimeType,
  listLanIpv4Addresses,
  loadLocalAssetHubSettings,
  normalizeStagingRetentionDays,
  resolveAssetHubStorage,
  saveLocalAssetHubSettings,
} from "@botvis/execution";

const MAX_JSON_BODY_BYTES = 32 * 1024 * 1024; // 32 MB for base64 small asset uploads

function isLoopbackRemoteAddress(remoteAddress?: string | null): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1"
  );
}

function setCorsHeaders(req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Accept, Authorization, Content-Type, X-Requested-With, X-Botvis-Pairing-Code, X-Botvis-Lease-Token",
  );
  res.setHeader("Access-Control-Max-Age", "86400");
}

function writeJson(res: NodeHttp.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

function readBodyText(req: NodeHttp.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        reject(new Error("Request body exceeds maximum allowed size"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function readJsonBody<T extends Record<string, unknown>>(
  req: NodeHttp.IncomingMessage,
): Promise<T> {
  return readBodyText(req).then((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return {} as T;
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Request body must be a JSON object");
    }
    return parsed as T;
  });
}

function serveMediaFile(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  filePath: string,
  mimeType: string,
): void {
  if (!NodeFS.existsSync(filePath)) {
    writeJson(res, 404, { error: "Media file not found" });
    return;
  }
  const stat = NodeFS.statSync(filePath);
  if (!stat.isFile()) {
    writeJson(res, 404, { error: "Media file not found" });
    return;
  }

  const totalSize = stat.size;
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const rangeHeader = req.headers.range;
  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
      if (start >= 0 && end >= start && start < totalSize) {
        res.statusCode = 206;
        res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
        res.setHeader("Content-Length", String(end - start + 1));
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        NodeFS.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${totalSize}`);
      res.end();
      return;
    }
  }

  res.statusCode = 200;
  res.setHeader("Content-Length", String(totalSize));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  NodeFS.createReadStream(filePath).pipe(res);
}

export interface LocalAssetHubManagerOptions {
  readonly botvisDataDir: string;
  readonly disableHttpServer?: boolean | undefined;
  readonly initialPort?: number | undefined;
  readonly defaultStorageDir?: string | undefined;
  readonly onMutated?: ((eventName: string, payload?: Record<string, unknown>) => void) | undefined;
}

function isAssetHubSandboxMode(): boolean {
  return process.env.BOTVIS_SANDBOX_MODE === "1";
}

function resolveSandboxAssetHubPort(candidatePort?: number): number {
  const envPort = Number(process.env.BOTVIS_ASSET_HUB_PORT);
  if (
    Number.isInteger(envPort) &&
    envPort >= 1024 &&
    envPort <= 65535 &&
    envPort !== DEFAULT_ASSET_HUB_PORT
  ) {
    return envPort;
  }
  if (
    typeof candidatePort === "number" &&
    Number.isInteger(candidatePort) &&
    candidatePort >= 1024 &&
    candidatePort <= 65535 &&
    candidatePort !== DEFAULT_ASSET_HUB_PORT
  ) {
    return candidatePort;
  }
  return 0;
}

export class LocalAssetHubManager {
  private readonly botvisDataDir: string;
  private readonly disableHttpServer: boolean;
  private readonly defaultStorageDir: string | undefined;
  private readonly onMutated:
    | ((eventName: string, payload?: Record<string, unknown>) => void)
    | undefined;
  private settings: LocalAssetHubSettings;
  private dataHub: { access: DataHubAccess; store: DataHubStore } | null = null;
  private store: LocalAssetHubStore | null = null;
  private server: NodeHttp.Server | null = null;
  private serverListening = false;
  private lastExtensionReadAt: number | null = null;
  private actualBoundPort: number | null = null;
  private serverError: string | null = null;

  constructor(options: LocalAssetHubManagerOptions) {
    this.botvisDataDir = options.botvisDataDir;
    this.disableHttpServer = Boolean(options.disableHttpServer);
    this.defaultStorageDir = options.defaultStorageDir;
    this.onMutated = options.onMutated;
    this.settings = loadLocalAssetHubSettings(this.botvisDataDir);
    if (options.initialPort !== undefined) {
      this.settings = { ...this.settings, apiPort: options.initialPort };
    }
    if (isAssetHubSandboxMode()) {
      const sandboxStorageDir = NodePath.join(this.botvisDataDir, "AssetHub");
      this.settings = {
        ...this.settings,
        customStorageDir: sandboxStorageDir,
        apiPort: resolveSandboxAssetHubPort(this.settings.apiPort),
        allowRemoteAccess: false,
      };
    }
    if (this.settings.enabled && !this.disableHttpServer) {
      this.ensureStoreOpen();
      void this.startHttpServer();
    }
  }

  isEnabled(): boolean {
    return this.settings.enabled;
  }

  getSettings(): LocalAssetHubSettings {
    return this.settings;
  }

  getStore(): LocalAssetHubStore | null {
    if (!this.settings.enabled) return null;
    return this.ensureStoreOpen();
  }

  requireStore(): LocalAssetHubStore {
    if (!this.settings.enabled) {
      throw new Error("Local Data Hub is disabled. Enable it in Settings -> Data Hub.");
    }
    return this.ensureStoreOpen();
  }

  requireDataHub(): DataHubAccess {
    const hub = this.requireStore();
    if (!this.dataHub) {
      const store = new DataHubStore({ storageDir: hub.storageDir });
      try {
        const access = new DataHubAccess(
          hub.dbPath,
          (action, input) => store.execute(action, input),
          executeTransfer,
        );
        this.dataHub = { store, access };
      } catch (err) {
        store.close();
        throw err;
      }
    }
    return this.dataHub.access;
  }
  executeData(action: unknown, input: unknown, botId: string | null = null): unknown {
    if (typeof action !== "string") throw new ValidationError("Missing Data Hub action");
    if (action === "preview_models" && botId === null) {
      const raw = input as { models?: unknown; bindings?: unknown };
      return applyDataModels(
        { botId: "preview", models: raw?.models, bindings: raw?.bindings },
        (op, args) => this.executeData(op, args),
      );
    }
    try {
      return this.requireDataHub().execute(action, input, botId);
    } catch (err) {
      if (err instanceof ForbiddenError || err instanceof ValidationError) throw err;
      throw new ValidationError(err instanceof Error ? err.message : "Invalid data operation");
    }
  }
  private closeStores() {
    this.lastExtensionReadAt = null;
    this.dataHub?.access.close();
    this.dataHub?.store.close();
    this.dataHub = null;
    this.store?.close();
    this.store = null;
  }
  private resolveEffectiveStorage() {
    if (isAssetHubSandboxMode()) {
      return {
        effectiveStorageDir: NodePath.join(this.botvisDataDir, "AssetHub"),
        storageSource: "custom" as const,
        diskCandidates: [],
      };
    }
    return resolveAssetHubStorage(this.settings.customStorageDir ?? this.defaultStorageDir ?? null);
  }

  private ensureStoreOpen(): LocalAssetHubStore {
    const resolved = this.resolveEffectiveStorage();
    if (this.store && this.store.storageDir === resolved.effectiveStorageDir) {
      return this.store;
    }
    this.closeStores();
    this.store = new LocalAssetHubStore(resolved.effectiveStorageDir);
    return this.store;
  }

  getPublishingStatus() {
    return {
      serverListening: this.serverListening,
      allowLocalNoAuth: this.settings.allowLocalNoAuth,
      lastExtensionReadAt:
        this.lastExtensionReadAt === null ? null : new Date(this.lastExtensionReadAt).toISOString(),
      recentExtensionRead:
        this.lastExtensionReadAt !== null && Date.now() - this.lastExtensionReadAt < 5 * 60_000,
    };
  }

  getStatus(): LocalAssetHubStatus {
    const resolved = this.resolveEffectiveStorage();
    const effectivePort =
      this.actualBoundPort ??
      (isAssetHubSandboxMode()
        ? resolveSandboxAssetHubPort(this.settings.apiPort)
        : this.settings.apiPort);
    const localApiUrl = `http://127.0.0.1:${effectivePort}`;
    const lanApiUrls =
      !isAssetHubSandboxMode() && this.settings.allowRemoteAccess
        ? listLanIpv4Addresses().map((ip) => `http://${ip}:${effectivePort}`)
        : [];
    const stats = this.settings.enabled ? this.ensureStoreOpen().getStorageStats() : null;
    return {
      enabled: this.settings.enabled,
      customStorageDir: isAssetHubSandboxMode()
        ? resolved.effectiveStorageDir
        : this.settings.customStorageDir,
      effectiveStorageDir: resolved.effectiveStorageDir,
      storageSource: resolved.storageSource,
      stagingRetentionDays: this.settings.stagingRetentionDays,
      apiPort: effectivePort,
      allowRemoteAccess: isAssetHubSandboxMode() ? false : this.settings.allowRemoteAccess,
      allowLocalNoAuth: this.settings.allowLocalNoAuth,
      apiToken: this.settings.apiToken,
      serverListening: this.serverListening,
      serverError: this.serverError,
      localApiUrl,
      lanApiUrls,
      diskCandidates: resolved.diskCandidates,
      stats,
    };
  }

  async updateSettings(patch: UpdateLocalAssetHubSettingsInput): Promise<LocalAssetHubStatus> {
    const prev = this.settings;
    const sandbox = isAssetHubSandboxMode();
    let nextPort = prev.apiPort;
    if (patch.apiPort !== undefined) {
      const parsed = Math.floor(Number(patch.apiPort));
      if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
        throw new Error("apiPort must be an integer between 1024 and 65535");
      }
      nextPort = sandbox && parsed === DEFAULT_ASSET_HUB_PORT ? 0 : parsed;
    }
    const nextCustomDir = sandbox
      ? NodePath.join(this.botvisDataDir, "AssetHub")
      : patch.customStorageDir !== undefined
        ? patch.customStorageDir && patch.customStorageDir.trim().length > 0
          ? patch.customStorageDir.trim()
          : null
        : prev.customStorageDir;

    const nextRetentionDays =
      patch.stagingRetentionDays !== undefined
        ? normalizeStagingRetentionDays(patch.stagingRetentionDays)
        : prev.stagingRetentionDays;

    const next: LocalAssetHubSettings = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
      customStorageDir: nextCustomDir,
      stagingRetentionDays: nextRetentionDays,
      apiPort: sandbox ? resolveSandboxAssetHubPort(nextPort) : nextPort,
      allowRemoteAccess: sandbox
        ? false
        : patch.allowRemoteAccess !== undefined
          ? Boolean(patch.allowRemoteAccess)
          : prev.allowRemoteAccess,
      allowLocalNoAuth:
        patch.allowLocalNoAuth !== undefined
          ? Boolean(patch.allowLocalNoAuth)
          : prev.allowLocalNoAuth,
      apiToken: patch.rotateToken ? generateAssetHubApiToken() : prev.apiToken,
    };

    this.settings = saveLocalAssetHubSettings(this.botvisDataDir, next);

    if (!next.enabled) {
      await this.stopHttpServer();
      this.closeStores();
      this.serverError = null;
      return this.getStatus();
    }

    // Enabled: reopen store if storageDir changed
    this.ensureStoreOpen();

    const needsRestart =
      !prev.enabled ||
      prev.apiPort !== next.apiPort ||
      prev.allowRemoteAccess !== next.allowRemoteAccess ||
      !this.serverListening;

    if (!this.disableHttpServer && needsRestart) {
      await this.stopHttpServer();
      await this.startHttpServer();
    }

    return this.getStatus();
  }

  async startHttpServer(): Promise<void> {
    if (!this.settings.enabled || this.disableHttpServer) return;
    if (this.server && this.serverListening) return;

    await this.stopHttpServer();

    const sandbox = isAssetHubSandboxMode();
    const host = !sandbox && this.settings.allowRemoteAccess ? "0.0.0.0" : "127.0.0.1";
    const port = sandbox
      ? resolveSandboxAssetHubPort(this.settings.apiPort)
      : typeof this.settings.apiPort === "number"
        ? this.settings.apiPort
        : DEFAULT_ASSET_HUB_PORT;

    const maxAttempts = sandbox && port === 0 ? 3 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const server = NodeHttp.createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      this.server = server;

      const boundPort = await new Promise<number | null>((resolve) => {
        const onError = (err: NodeJS.ErrnoException) => {
          this.serverListening = false;
          this.actualBoundPort = null;
          this.serverError =
            err.code === "EADDRINUSE"
              ? `Port ${port} is already in use`
              : err.message || "Failed to start Local Data Hub server";
          if (this.server === server) {
            this.server = null;
          }
          resolve(null);
        };
        server.once("error", onError);
        server.listen(port, host, () => {
          server.off("error", onError);
          const addr = server.address();
          const resolved =
            addr && typeof addr === "object" && typeof addr.port === "number" ? addr.port : port;
          resolve(resolved);
        });
      });

      if (boundPort === null) return;
      if (sandbox && boundPort === DEFAULT_ASSET_HUB_PORT && attempt + 1 < maxAttempts) {
        await this.stopHttpServer();
        continue;
      }
      this.actualBoundPort = boundPort;
      this.serverListening = true;
      this.serverError = null;
      return;
    }
  }

  async stopHttpServer(): Promise<void> {
    this.lastExtensionReadAt = null;
    const server = this.server;
    this.server = null;
    this.serverListening = false;
    this.actualBoundPort = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
      } catch {
        resolve();
      }
    });
  }

  close(): void {
    void this.stopHttpServer();
    this.closeStores();
  }

  private authenticateRequest(
    req: NodeHttp.IncomingMessage,
  ): { kind: "user" | "agent"; role: "admin" } | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.trim().toLowerCase().startsWith("bearer ")) {
      const token = authHeader.trim().slice(7).trim();
      if (token && token === this.settings.apiToken) {
        return { kind: "agent", role: "admin" };
      }
      return null;
    }
    if (this.settings.allowLocalNoAuth && isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
      return { kind: "user", role: "admin" };
    }
    return null;
  }

  private async handleHttpRequest(
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (!this.settings.enabled) {
      writeJson(res, 503, { error: "Local Data Hub is disabled" });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      if (method === "GET" && pathname === "/api/health") {
        const resolved = resolveAssetHubStorage(this.settings.customStorageDir);
        writeJson(res, 200, {
          ok: true,
          service: "botvis-local-asset-hub",
          version: "1.0.0",
          storage_dir: resolved.effectiveStorageDir,
          distribution_protocol: DISTRIBUTION_PROTOCOL_VERSION,
          distribution_capabilities: [...DISTRIBUTION_VIDEO_PLATFORMS],
        });
        return;
      }

      // Independent auth path for paired multi-platform distribution executors (NEVER inherits loopback no-auth!)
      if (pathname.startsWith("/api/distribution/executors/")) {
        const store = this.ensureStoreOpen();
        const handled = await handleDistributionExecutorHttp({
          req,
          res,
          pathname,
          method,
          store,
          hubApiToken: this.settings.apiToken,
          readJsonBody,
          writeJson,
          onMutated: this.onMutated,
        });
        if (handled) return;
      }

      if (method === "GET" && (pathname === "/" || pathname === "/login")) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Botvis Local Data Hub</title></head><body style="font-family:system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px;line-height:1.6"><h2>Botvis 本地数据中心服务运行中</h2><p>本机地址支持浏览器插件直接免密连接；若从其他电脑或局域网连接，请在 Botvis 的「设置 → 数据中心」中开启局域网访问并复制 API Token 填入插件。</p></body></html>`,
        );
        return;
      }

      // Signed or authenticated media serving: GET/HEAD /api/media/<key>
      if ((method === "GET" || method === "HEAD") && pathname.startsWith("/api/media/")) {
        const store = this.ensureStoreOpen();
        const encodedKey = pathname.slice("/api/media/".length);
        const key = encodedKey
          .split("/")
          .map((seg) => decodeURIComponent(seg))
          .join("/");
        const sigValid = store.verifyMediaSignature(
          key,
          url.searchParams.get("exp"),
          url.searchParams.get("sig"),
        );
        const actor = sigValid
          ? { kind: "user" as const, role: "admin" as const }
          : this.authenticateRequest(req);
        if (!actor) {
          writeJson(res, 403, { error: "Invalid or expired media signature" });
          return;
        }
        const filePath = store.resolveMediaFilePath(key);
        if (!filePath) {
          writeJson(res, 400, { error: "Invalid media key" });
          return;
        }
        serveMediaFile(req, res, filePath, inferMimeType(NodePath.basename(filePath)));
        return;
      }

      // All remaining endpoints require auth (loopback no-auth or Bearer token)
      const actor = this.authenticateRequest(req);
      if (!actor) {
        writeJson(res, 401, {
          error:
            "Unauthorized. Provide Authorization: Bearer <API Token> from Botvis Settings -> Data Hub.",
        });
        return;
      }

      const store = this.ensureStoreOpen();

      if (method === "POST" && pathname === "/api/data-hub") {
        if (actor.kind !== "agent") {
          writeJson(res, 401, { error: "Data Hub requires a Bearer API token" });
          return;
        }
        const body = await readJsonBody(req);
        writeJson(res, 200, this.executeData(body.action, body.input ?? {}));
        return;
      }

      // GET /api/projects
      if (method === "GET" && pathname === "/api/projects") {
        const includeInactive = url.searchParams.get("include_inactive") === "true";
        const query = url.searchParams.get("q") || undefined;
        writeJson(res, 200, { items: store.listProjects({ includeInactive, query }) });
        return;
      }

      // GET /api/platforms
      if (method === "GET" && pathname === "/api/platforms") {
        const includeInactive = url.searchParams.get("include_inactive") === "true";
        const limit = Number(url.searchParams.get("limit") || 200);
        writeJson(res, 200, {
          items: store.listPlatforms({ onlyActive: !includeInactive, limit }),
        });
        return;
      }

      // GET /api/reviews/:id
      const reviewDetailMatch = /^\/api\/reviews\/([^/]+)$/.exec(pathname);
      if (method === "GET" && reviewDetailMatch) {
        const pkgId = decodeURIComponent(reviewDetailMatch[1]!);
        const pkg = store.getPackage(pkgId);
        if (!pkg) {
          writeJson(res, 404, { error: "Content package not found" });
          return;
        }
        writeJson(res, 200, { package: pkg });
        return;
      }

      // POST /api/reviews/:id/decision
      const reviewDecisionMatch = /^\/api\/reviews\/([^/]+)\/decision$/.exec(pathname);
      if (method === "POST" && reviewDecisionMatch) {
        const pkgId = decodeURIComponent(reviewDecisionMatch[1]!);
        const body = await readJsonBody<{ decision?: string; feedback?: string }>(req);
        const decision = body.decision as AssetHubReviewDecision;
        if (!["approve", "revision_requested", "reject"].includes(decision)) {
          writeJson(res, 400, { error: "Invalid review decision" });
          return;
        }
        const receipt = store.reviewPackage(pkgId, decision, body.feedback ?? "");
        this.onMutated?.("asset_hub.package_reviewed", {
          packageId: pkgId,
          decision,
          status: receipt.package.status,
        });
        writeJson(res, 200, receipt);
        return;
      }

      // POST /api/publish-records
      if (method === "POST" && pathname === "/api/publish-records") {
        const body = await readJsonBody<{
          package_id?: string;
          platform?: string;
          status?: "published" | "failed" | "captcha_blocked";
          post_url?: string | null;
          published_at?: string;
          account_id?: string | null;
          external_post_id?: string | null;
          error_message?: string | null;
        }>(req);
        if (!body.package_id) {
          writeJson(res, 400, { error: "package_id is required" });
          return;
        }
        const record = store.createPublishRecord({
          package_id: body.package_id,
          platform: body.platform,
          status: body.status,
          post_url: body.post_url ?? null,
          published_at: body.published_at,
          account_id: body.account_id ?? null,
          external_post_id: body.external_post_id ?? null,
          error_message: body.error_message ?? null,
        });
        this.onMutated?.("asset_hub.publish_record_created", {
          packageId: record.package_id,
          platform: record.platform,
          recordId: record.id,
        });
        writeJson(res, 201, { publish_record: record });
        return;
      }

      // POST /api/mcp (PAH Browser Extension + external MCP clients)
      if (method === "POST" && pathname === "/api/mcp") {
        const body = await readJsonBody<{ tool?: string; arguments?: Record<string, unknown> }>(
          req,
        );
        const tool = String(body.tool || "").trim();
        const args = body.arguments && typeof body.arguments === "object" ? body.arguments : {};
        const result = this.dispatchPahMcpTool(store, tool, args);
        if (
          tool === "list_content_packages" &&
          /^chrome-extension:\/\/[a-p]{32}$/iu.test(req.headers.origin ?? "")
        ) {
          this.lastExtensionReadAt = Date.now();
        }
        if (
          [
            "create_project",
            "update_project",
            "delete_project",
            "submit_content_package",
            "update_content_package",
            "review_content_package",
            "delete_content_package",
            "upload_small_asset",
            "update_asset",
            "delete_asset",
            "create_publish_record",
            "delete_publish_record",
            "set_package_platform_publish_status",
          ].includes(tool)
        ) {
          this.onMutated?.("asset_hub.mcp_mutated", { tool });
        }
        writeJson(res, 200, { ok: true, actor, result });
        return;
      }

      writeJson(res, 404, { error: `Unknown endpoint: ${method} ${pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status =
        err instanceof ForbiddenError || err instanceof ValidationError
          ? err.status
          : /not found/i.test(message)
            ? 404
            : /required|invalid/i.test(message)
              ? 400
              : 500;
      writeJson(res, status, { ok: false, error: message });
    }
  }

  private dispatchPahMcpTool(
    store: LocalAssetHubStore,
    tool: string,
    args: Record<string, unknown>,
  ): unknown {
    switch (tool) {
      case "list_projects":
        return {
          projects: store.listProjects({
            includeInactive: Boolean(args.include_inactive),
            query: typeof args.query === "string" ? args.query : undefined,
          }),
        };

      case "get_project_context": {
        const projectId = String(args.project_id || args.slug || "");
        const project = store.getProject(projectId);
        if (!project) throw new Error(`Project "${projectId}" not found`);
        return {
          project,
          recent_assets: store.listAssets({ project_id: project.id, limit: 20 }),
          recent_packages: store.listPackages({ project_id: project.id, limit: 20 }),
        };
      }

      case "create_project":
        return {
          project: store.createProject({
            name: String(args.name || ""),
            slug: typeof args.slug === "string" ? args.slug : undefined,
            project_type: (args.project_type as AssetHubProjectType) || "other",
            category: typeof args.category === "string" ? args.category : null,
            description: typeof args.description === "string" ? args.description : null,
            logo_url: typeof args.logo_url === "string" ? args.logo_url : null,
            brand_spec:
              args.brand_spec && typeof args.brand_spec === "object"
                ? (args.brand_spec as Record<string, unknown>)
                : undefined,
          }),
        };

      case "update_project": {
        const projectId = String(args.project_id || "");
        const updated = store.updateProject(projectId, {
          name: typeof args.name === "string" ? args.name : undefined,
          slug: typeof args.slug === "string" ? args.slug : undefined,
          project_type: args.project_type as AssetHubProjectType | undefined,
          category: args.category !== undefined ? (args.category as string | null) : undefined,
          description:
            args.description !== undefined ? (args.description as string | null) : undefined,
          logo_url: args.logo_url !== undefined ? (args.logo_url as string | null) : undefined,
          is_active: typeof args.is_active === "boolean" ? args.is_active : undefined,
        });
        if (!updated) throw new Error(`Project "${projectId}" not found`);
        return { project: updated };
      }

      case "delete_project": {
        const projectId = String(args.project_id || "");
        const deleted = store.deleteProject(projectId);
        if (!deleted) throw new Error(`Project "${projectId}" not found`);
        return { deleted: true, project_id: projectId };
      }

      case "list_publish_platforms":
        return {
          platforms: store.listPlatforms({
            onlyActive: args.only_active !== false,
            limit: typeof args.limit === "number" ? args.limit : 200,
          }),
        };

      case "list_content_packages": {
        const packages = store.listPackages({
          package_id: typeof args.package_id === "string" ? args.package_id : undefined,
          project_id: typeof args.project_id === "string" ? args.project_id : undefined,
          platform: typeof args.platform === "string" ? args.platform : undefined,
          status: typeof args.status === "string" ? args.status : undefined,
          query: typeof args.query === "string" ? args.query : undefined,
          limit: typeof args.limit === "number" ? args.limit : 50,
          offset: typeof args.offset === "number" ? args.offset : 0,
        });
        return { packages, total: packages.length };
      }

      case "get_content_package_detail": {
        const pkgId = String(args.package_id || "");
        const pkg = store.getPackage(pkgId);
        if (!pkg) throw new Error(`Content package "${pkgId}" not found`);
        const { attached_assets, publish_records, ...packageFields } = pkg;
        return {
          package: packageFields,
          attached_assets: attached_assets.map((a) => ({
            ...a,
            download_url: a.media_url,
          })),
          publish_records,
        };
      }

      case "submit_content_package": {
        const projectId =
          typeof args.project_id === "string" && args.project_id.trim()
            ? args.project_id.trim()
            : store.ensureDefaultProject().id;
        const pkg = store.createPackage({
          project_id: projectId,
          proposal_id: typeof args.proposal_id === "string" ? args.proposal_id : "",
          platform: String(args.platform || "xiaohongshu"),
          target_platforms: Array.isArray(args.target_platforms)
            ? args.target_platforms.map(String)
            : undefined,
          title: typeof args.title === "string" ? args.title : null,
          body_text: typeof args.body_text === "string" ? args.body_text : "",
          first_comment: typeof args.first_comment === "string" ? args.first_comment : null,
          hashtags: Array.isArray(args.hashtags) ? args.hashtags.map(String) : undefined,
          platform_meta:
            args.platform_meta && typeof args.platform_meta === "object"
              ? (args.platform_meta as Record<string, unknown>)
              : undefined,
          status: (args.status as AssetHubPackageStatus) || "pending_review",
          attached_assets: Array.isArray(args.attached_assets)
            ? (args.attached_assets as Array<{
                asset_id: string;
                role_in_package?: AssetHubPackageAssetRole;
                sort_order?: number;
              }>)
            : undefined,
        });
        return { package: pkg };
      }

      case "update_content_package": {
        const pkgId = String(args.package_id || "");
        const updated = store.updatePackage(pkgId, {
          project_id: typeof args.project_id === "string" ? args.project_id : undefined,
          platform: typeof args.platform === "string" ? args.platform : undefined,
          target_platforms: Array.isArray(args.target_platforms)
            ? args.target_platforms.map(String)
            : undefined,
          title: args.title !== undefined ? (args.title as string | null) : undefined,
          body_text: typeof args.body_text === "string" ? args.body_text : undefined,
          first_comment:
            args.first_comment !== undefined ? (args.first_comment as string | null) : undefined,
          hashtags: Array.isArray(args.hashtags) ? args.hashtags.map(String) : undefined,
          platform_meta:
            args.platform_meta && typeof args.platform_meta === "object"
              ? (args.platform_meta as Record<string, unknown>)
              : undefined,
          status: args.status as AssetHubPackageStatus | undefined,
          review_feedback:
            args.review_feedback !== undefined
              ? (args.review_feedback as string | null)
              : undefined,
          attached_assets: Array.isArray(args.attached_assets)
            ? (args.attached_assets as Array<{
                asset_id: string;
                role_in_package?: AssetHubPackageAssetRole;
                sort_order?: number;
              }>)
            : undefined,
        });
        if (!updated) throw new Error(`Content package "${pkgId}" not found`);
        return { package: updated };
      }

      case "review_content_package": {
        const pkgId = String(args.package_id || "");
        const decision = String(args.decision || "") as AssetHubReviewDecision;
        if (!["approve", "revision_requested", "reject"].includes(decision)) {
          throw new Error("Invalid decision (expected approve, revision_requested, or reject)");
        }
        const receipt = store.reviewPackage(
          pkgId,
          decision,
          typeof args.feedback === "string" ? args.feedback : "",
        );
        return {
          package_id: receipt.package.id,
          status: receipt.package.status,
          ...(receipt.queued_task_id ? { queued_task_id: receipt.queued_task_id } : {}),
        };
      }

      case "delete_content_package": {
        const pkgId = String(args.package_id || "");
        const deleted = store.deletePackage(pkgId);
        if (!deleted) throw new Error(`Content package "${pkgId}" not found`);
        return { deleted: true, package_id: pkgId };
      }

      case "get_asset_download_urls": {
        const ids = Array.isArray(args.asset_ids) ? args.asset_ids.map(String) : [];
        return { downloads: store.getAssetDownloadUrls(ids) };
      }

      case "search_project_assets":
        return {
          assets: store.listAssets({
            project_id: typeof args.project_id === "string" ? args.project_id : undefined,
            scope: "project",
            media_type: args.media_type as AssetHubMediaType | undefined,
            asset_category: args.asset_category as AssetHubAssetCategory | undefined,
            status: args.status as AssetHubAssetStatus | undefined,
            query: typeof args.query === "string" ? args.query : undefined,
            limit: typeof args.limit === "number" ? args.limit : 50,
            offset: typeof args.offset === "number" ? args.offset : 0,
          }),
        };

      case "search_public_assets":
        return {
          assets: store.listAssets({
            scope: "public",
            media_type: args.media_type as AssetHubMediaType | undefined,
            asset_category: args.asset_category as AssetHubAssetCategory | undefined,
            status: args.status as AssetHubAssetStatus | undefined,
            query: typeof args.query === "string" ? args.query : undefined,
            limit: typeof args.limit === "number" ? args.limit : 50,
            offset: typeof args.offset === "number" ? args.offset : 0,
          }),
        };

      case "get_asset_detail": {
        const assetId = String(args.asset_id || "");
        const asset = store.getAsset(assetId);
        if (!asset) throw new Error(`Asset "${assetId}" not found`);
        return { asset };
      }

      case "upload_small_asset": {
        const asset = store.saveAsset({
          project_id: typeof args.project_id === "string" ? args.project_id : null,
          scope: (args.scope as AssetHubScope) || (args.project_id ? "project" : "public"),
          title: String(args.title || args.filename || "Untitled Asset"),
          description: typeof args.description === "string" ? args.description : null,
          asset_category: (args.asset_category as AssetHubAssetCategory) || "general",
          media_type: args.media_type as AssetHubMediaType | undefined,
          mime_type: typeof args.mime_type === "string" ? args.mime_type : null,
          original_filename:
            typeof args.filename === "string"
              ? args.filename
              : typeof args.original_filename === "string"
                ? args.original_filename
                : null,
          content_base64: typeof args.content_base64 === "string" ? args.content_base64 : undefined,
          content_text: typeof args.content_text === "string" ? args.content_text : undefined,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          status: (args.status as AssetHubAssetStatus) || "approved",
          origin_type: typeof args.origin_type === "string" ? args.origin_type : "ai_generated",
        });
        return { asset };
      }

      case "update_asset": {
        const assetId = String(args.asset_id || "");
        const updated = store.updateAsset(assetId, {
          project_id:
            args.project_id !== undefined ? (args.project_id as string | null) : undefined,
          scope: args.scope as AssetHubScope | undefined,
          title: typeof args.title === "string" ? args.title : undefined,
          description:
            args.description !== undefined ? (args.description as string | null) : undefined,
          asset_category: args.asset_category as AssetHubAssetCategory | undefined,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          status: args.status as AssetHubAssetStatus | undefined,
          is_public_shared:
            typeof args.is_public_shared === "boolean" ? args.is_public_shared : undefined,
        });
        if (!updated) throw new Error(`Asset "${assetId}" not found`);
        return { asset: updated };
      }

      case "delete_asset": {
        const assetId = String(args.asset_id || "");
        const deleted = store.deleteAsset(assetId);
        if (!deleted) throw new Error(`Asset "${assetId}" not found`);
        return { deleted: true, asset_id: assetId };
      }

      case "create_publish_record": {
        const record = store.createPublishRecord({
          package_id: String(args.package_id || ""),
          platform: typeof args.platform === "string" ? args.platform : undefined,
          account_id: typeof args.account_id === "string" ? args.account_id : null,
          external_post_id:
            typeof args.external_post_id === "string" ? args.external_post_id : null,
          post_url: typeof args.post_url === "string" ? args.post_url : null,
          status: (args.status as "published" | "failed" | "captcha_blocked") || "published",
          error_message: typeof args.error_message === "string" ? args.error_message : null,
          published_at: typeof args.published_at === "string" ? args.published_at : undefined,
        });
        return { publish_record: record };
      }

      case "delete_publish_record": {
        const recordId = String(args.publish_record_id || args.id || "");
        const deleted = store.deletePublishRecord(recordId);
        if (!deleted) throw new Error(`Publish record "${recordId}" not found`);
        return { deleted: true };
      }

      case "list_publish_records": {
        const pkgId = typeof args.package_id === "string" ? args.package_id : "";
        if (pkgId) {
          const pkg = store.getPackage(pkgId);
          return { publish_records: pkg?.publish_records ?? [] };
        }
        const pkgs = store.listPackages({
          project_id: typeof args.project_id === "string" ? args.project_id : undefined,
          platform: typeof args.platform === "string" ? args.platform : undefined,
          limit: typeof args.limit === "number" ? args.limit : 100,
        });
        return { publish_records: pkgs.flatMap((p) => p.publish_records) };
      }

      case "set_package_platform_publish_status": {
        const pkgId = String(args.package_id || "");
        const pkg = store.getPackage(pkgId);
        if (!pkg) throw new Error(`Content package "${pkgId}" not found`);
        const plat = String(args.platform || pkg.platform)
          .trim()
          .toLowerCase();
        const isPublished = Boolean(args.is_published);
        if (isPublished) {
          const record = store.createPublishRecord({
            package_id: pkg.id,
            platform: plat,
            status: "published",
            post_url: typeof args.post_url === "string" ? args.post_url : null,
            published_at: typeof args.published_at === "string" ? args.published_at : undefined,
          });
          return { package: store.getPackage(pkg.id), publish_record: record };
        }
        for (const rec of pkg.publish_records) {
          if (rec.status === "published" && rec.platform.trim().toLowerCase() === plat) {
            store.deletePublishRecord(rec.id);
          }
        }
        return { package: store.getPackage(pkg.id) };
      }

      default:
        throw new Error(`Unsupported MCP tool: ${tool}`);
    }
  }
}
