import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  BOTVIS_HTTP_ROUTES,
  DEFAULT_BOT_PACK_GUARDRAILS,
  type BotPackManifestV2,
  type DataModel,
} from "@botvis/contracts";
import { DEFAULT_ASSET_HUB_PORT, saveLocalAssetHubSettings } from "@botvis/execution";
import { LocalAssetHubManager } from "./assetHubServer.ts";
import {
  adoptExistingBotIntoBotPack,
  getInstalledBotPack,
  installBotPack,
  installOrUpdateDevLocalBotPack,
} from "./botPackEngine.ts";
import {
  assertSandboxSafeSchemaName,
  buildProvisionSchemaSql,
  roleNameForSlug,
  sandboxSchemaPrefix,
  schemaNameForSlug,
} from "./businessDatabase.ts";
import {
  applyMcpConnectorsOrganize,
  deleteMcpConnectorSources,
  toggleMcpConnectorSources,
} from "./mcpConfigManager.ts";
import {
  buildMcpConnectorsInventory,
  createCustomMcpConnector,
  discoverLocalMcpServers,
  sandboxMcpOverlayPath,
  type SandboxAwareMcpConnectorItem,
} from "./mcpConnectors.ts";
import { BotvisControlPlane } from "./runtime.ts";
import {
  SandboxEnvironmentManager,
  buildSandboxChildEnv,
  getRuntimeBannerInfo,
  receiveSandboxSideload,
  resolveBotvisCliInvocation,
} from "./sandboxManager.ts";

const SANDBOX_ENV_KEYS = [
  "BOTVIS_SANDBOX_MODE",
  "BOTVIS_SANDBOX_ENV_MODE",
  "BOTVIS_SANDBOX_PROFILE_ID",
  "BOTVIS_SANDBOX_HOST_DATA_DIR",
  "BOTVIS_SANDBOX_INHERIT_HOST_MCP",
  "BOTVIS_ASSET_HUB_PORT",
  "BOTVIS_SANDBOX_ADMIN_TOKEN",
  "BOTVIS_DATA_DIR",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of SANDBOX_ENV_KEYS) {
  savedEnv[key] = process.env[key];
}

const tempDirs: string[] = [];
const openCleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = "botvis-sbx-test-"): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(filePath)).digest("hex");
}

function restoreEnv(): void {
  for (const key of SANDBOX_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

function makeFakeChildProcess(pid: number, readyPort: number): NodeChildProcess.ChildProcess {
  const emitter = new NodeEvents.EventEmitter() as unknown as NodeChildProcess.ChildProcess & {
    pid: number | undefined;
    killed: boolean;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    stdout: NodeStream.PassThrough;
    stderr: NodeStream.PassThrough;
    kill: (signal?: NodeJS.Signals | number) => boolean;
  };
  emitter.pid = pid;
  emitter.killed = false;
  emitter.exitCode = null;
  emitter.signalCode = null;
  emitter.stdout = new NodeStream.PassThrough();
  emitter.stderr = new NodeStream.PassThrough();
  emitter.kill = (signal?: NodeJS.Signals | number) => {
    emitter.killed = true;
    emitter.signalCode = typeof signal === "string" ? signal : "SIGTERM";
    emitter.exitCode = 0;
    queueMicrotask(() => emitter.emit("exit", 0, emitter.signalCode));
    return true;
  };
  queueMicrotask(() => {
    emitter.stdout.write(`Connection string: http://127.0.0.1:${readyPort}\n`);
  });
  return emitter;
}

function makeSampleManifest(overrides: {
  slug: string;
  name: string;
  version: string;
  instructions: string;
  skillSlug?: string;
  skillContent?: string;
  quickCommandName?: string;
  dataModels?: DataModel[];
}): BotPackManifestV2 {
  return {
    schemaVersion: 2,
    slug: overrides.slug,
    name: overrides.name,
    version: overrides.version,
    description: `${overrides.name} description`,
    category: "productivity",
    kind: "single",
    avatar: "sparkles",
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
    dataModels: overrides.dataModels,
    bots: [
      {
        logicalKey: "primary",
        name: overrides.name,
        description: `${overrides.name} primary bot`,
        instructions: overrides.instructions,
        skills: overrides.skillSlug
          ? [
              {
                slug: overrides.skillSlug,
                name: overrides.skillSlug,
                content: overrides.skillContent ?? "skill body",
              },
            ]
          : [],
        schedules: [
          {
            logicalKey: "daily",
            name: "Daily Digest",
            cron: "0 9 * * *",
            promptTemplate: `Run ${overrides.version}`,
          },
        ],
        quickCommands: overrides.quickCommandName
          ? [
              {
                logicalKey: "qc_main",
                name: overrides.quickCommandName,
                command: "echo ok",
              },
            ]
          : [],
        guardrails: { ...DEFAULT_BOT_PACK_GUARDRAILS },
      },
    ],
    protectionMode: "local_share",
    publisherType: "developer",
  };
}

function makeTestControlPlane(dataDir: string): BotvisControlPlane {
  const cp = new BotvisControlPlane({
    dataDir,
    dbPath: NodePath.join(dataDir, "state", "botvis.sqlite"),
    disableAssetHubServer: true,
    skipSeed: true,
  });
  openCleanups.push(() => cp.close());
  return cp;
}

afterEach(async () => {
  restoreEnv();
  while (openCleanups.length > 0) {
    const fn = openCleanups.pop()!;
    try {
      await fn();
    } catch {
      // Ignore cleanup errors.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore tmp removal errors.
    }
  }
});

describe("SandboxEnvironmentManager", () => {
  it("manages persistent vs fresh profiles, env isolation, pairing URL, reset, destroy, and sideload", async () => {
    const hostDataDir = makeTempDir("botvis-host-");
    const spawnCalls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    const execCalls: Array<{ cmd: string; args: string[] }> = [];
    const fetchCalls: Array<{ url: string; init?: RequestInit | undefined }> = [];
    let nextPid = 41000;

    // Seed a minimal host app workspace for autoSideloadSlug
    const wsMemberDir = NodePath.join(
      hostDataDir,
      "app-workspaces",
      "yingjiang",
      "members",
      "primary",
    );
    NodeFS.mkdirSync(wsMemberDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(wsMemberDir, "profile.json"),
      JSON.stringify({ name: "影匠", description: "Video helper" }),
    );
    NodeFS.writeFileSync(
      NodePath.join(wsMemberDir, "instructions.md"),
      "Dev workspace instructions",
    );

    const manager = new SandboxEnvironmentManager({
      hostDataDir,
      postgresAdminUrl: "postgres://postgres:pw@127.0.0.1:5432/botvis_business",
      cliEntrypointOverride: { command: "node", argsPrefix: ["/mock/bin.mjs"] },
      spawnOverride: ((
        cmd: string,
        args: readonly string[],
        opts: NodeChildProcess.SpawnOptions,
      ) => {
        const portArgIdx = args.indexOf("--port");
        const port = portArgIdx >= 0 ? Number(args[portArgIdx + 1]) : 15123;
        spawnCalls.push({ cmd, args: [...args], env: { ...opts.env } });
        return makeFakeChildProcess(nextPid++, port);
      }) as typeof NodeChildProcess.spawn,
      execFileOverride: ((cmd: string, args: readonly string[]) => {
        execCalls.push({ cmd, args: [...args] });
        if (args.includes("pairing")) {
          const baseUrlIdx = args.indexOf("--base-url");
          const baseUrl = baseUrlIdx >= 0 ? args[baseUrlIdx + 1] : "http://127.0.0.1:15123";
          return JSON.stringify({
            id: "pair_1",
            credential: "tok_test_123",
            pairUrl: `${baseUrl}/pair#token=tok_test_123`,
            expiresAt: "2027-01-01T00:00:00.000Z",
          });
        }
        if (cmd === "psql" && String(args.at(-1) ?? "").startsWith("SELECT nspname")) {
          const match = /LIKE '([^']+)'/.exec(String(args.at(-1) ?? ""));
          const prefix = match?.[1]?.replace(/%$/, "") ?? "";
          return `${prefix}app_video_studio\napp_should_never_be_dropped\n`;
        }
        return "";
      }) as typeof NodeChildProcess.execFileSync,
      fetchOverride: (async (url: string | URL | Request, init?: RequestInit) => {
        fetchCalls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            ok: true,
            sandboxId: "sandbox",
            slug: "yingjiang",
            packInstanceId: "dev:yingjiang",
            installedBotIds: ["dev_yingjiang_primary"],
            devBuildVersion: "0.1.0-dev",
            systemSlugs: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    openCleanups.push(() => manager.closeAll());

    // 1. Start persistent default sandbox with autoSideloadSlug
    const persistent = await manager.start({
      mode: "persistent",
      autoSideloadSlug: "yingjiang",
    });
    expect(persistent.id).toBe("persistent-default");
    expect(persistent.mode).toBe("persistent");
    expect(persistent.status).toBe("running");
    expect(persistent.inheritHostMcp).toBe(true);
    expect(persistent.port).toBeTruthy();
    expect(persistent.assetHubPort).toBeTruthy();
    expect(persistent.assetHubPort).not.toBe(DEFAULT_ASSET_HUB_PORT);
    expect(persistent.assetHubPort).not.toBe(persistent.port);
    expect(persistent.sideloadedSlugs).toEqual(["yingjiang"]);
    expect(NodeFS.existsSync(manager.registryPath)).toBe(true);

    // Check child env invariants
    const env0 = spawnCalls[0]!.env;
    expect(env0.BOTVIS_DATA_DIR).toBe(persistent.dataDir);
    expect(env0.BOTVIS_HOME).toBe(persistent.dataDir);
    expect(env0.BOTVIS_HOME_DIR).toBe(persistent.dataDir);
    expect(env0.UPCOMPUTER_HOME).toBe(persistent.dataDir);
    expect(env0.T3CODE_HOME).toBe(persistent.dataDir);
    expect(env0.BOTVIS_SANDBOX_MODE).toBe("1");
    expect(env0.BOTVIS_SANDBOX_ENV_MODE).toBe("persistent");
    expect(env0.BOTVIS_SANDBOX_PROFILE_ID).toBe("default");
    expect(env0.BOTVIS_SANDBOX_HOST_DATA_DIR).toBe(NodePath.resolve(hostDataDir));
    expect(env0.BOTVIS_SANDBOX_INHERIT_HOST_MCP).toBe("1");
    expect(env0.BOTVIS_SANDBOX_ADMIN_TOKEN).toMatch(/^[a-f0-9]{32}$/);

    // Check sideload POST hit loopback route with admin token
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toBe(
      `http://127.0.0.1:${persistent.port}${BOTVIS_HTTP_ROUTES.developerSandboxReceiveSideload}`,
    );
    const reqHeaders = fetchCalls[0]!.init?.headers as Record<string, string>;
    expect(reqHeaders["x-botvis-sandbox-token"]).toBe(env0.BOTVIS_SANDBOX_ADMIN_TOKEN);

    // Check pairing open URL generation
    const openUrl = await manager.issueOpenUrl(persistent.id);
    expect(openUrl.pairUrl).toBe(`http://127.0.0.1:${persistent.port}/pair#token=tok_test_123`);

    // Marker file survives stop/start in persistent mode
    const markerPath = NodePath.join(persistent.dataDir, "persisted.txt");
    NodeFS.writeFileSync(markerPath, "keep-me", "utf8");
    const stopped = await manager.stop(persistent.id);
    expect(stopped.status).toBe("stopped");
    expect(NodeFS.existsSync(markerPath)).toBe(true);

    const restarted = await manager.start({ mode: "persistent" });
    expect(restarted.status).toBe("running");
    expect(NodeFS.readFileSync(markerPath, "utf8")).toBe("keep-me");

    // Reset wipes dataDir but keeps registry entry stopped
    const resetRes = await manager.reset(persistent.id);
    expect(resetRes.status).toBe("stopped");
    expect(NodeFS.existsSync(markerPath)).toBe(false);
    expect(resetRes.sideloadedSlugs).toEqual([]);
    expect(manager.get(persistent.id)).not.toBeNull();

    // 2. Fresh profile with inheritHostMcp: false
    const fresh = await manager.start({ mode: "fresh", inheritHostMcp: false });
    expect(fresh.id).toMatch(/^fresh-\d{8}-\d{6}-[a-f0-9]{8}$/);
    expect(fresh.inheritHostMcp).toBe(false);
    const freshEnv = spawnCalls.at(-1)!.env;
    expect(freshEnv.BOTVIS_SANDBOX_ENV_MODE).toBe("fresh");
    expect(freshEnv.BOTVIS_SANDBOX_INHERIT_HOST_MCP).toBe("0");

    // Fresh default inherits host MCP (toggle_default_on)
    const freshDefault = await manager.start({ mode: "fresh" });
    expect(freshDefault.inheritHostMcp).toBe(true);
    expect(spawnCalls.at(-1)!.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP).toBe("1");

    // Destroy removes dir, registry entry, and drops ONLY matching sbx_<shortId>_* PG schema
    const freshDir = fresh.dataDir;
    const shortId = fresh.profileId.split("-").at(-1)!;
    await manager.destroy(fresh.id);
    expect(NodeFS.existsSync(freshDir)).toBe(false);
    expect(manager.get(fresh.id)).toBeNull();
    const dropCalls = execCalls.filter(
      (c) => c.cmd === "psql" && c.args.some((a) => a.includes("DROP SCHEMA")),
    );
    expect(dropCalls).toHaveLength(1);
    expect(dropCalls[0]!.args.join(" ")).toContain(`sbx_${shortId}_app_video_studio`);
    expect(dropCalls[0]!.args.join(" ")).not.toContain("app_should_never_be_dropped");
  });

  it("returns accurate runtime banner info for host vs sandbox mode", () => {
    delete process.env.BOTVIS_SANDBOX_MODE;
    expect(getRuntimeBannerInfo("/tmp/host")).toEqual({
      isSandbox: false,
      mode: null,
      profileId: null,
      inheritHostMcp: false,
      assetHubPort: null,
      dataDir: "/tmp/host",
    });

    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_SANDBOX_ENV_MODE = "fresh";
    process.env.BOTVIS_SANDBOX_PROFILE_ID = "20261228-abc123";
    process.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP = "0";
    process.env.BOTVIS_ASSET_HUB_PORT = "15432";
    expect(getRuntimeBannerInfo("/tmp/sbx")).toEqual({
      isSandbox: true,
      mode: "fresh",
      profileId: "20261228-abc123",
      inheritHostMcp: false,
      assetHubPort: 15432,
      dataDir: "/tmp/sbx",
    });
  });

  it("waits past HTTP 503 startup guard until runtime-info returns HTTP 200", async () => {
    const hostDataDir = makeTempDir("botvis-ready-");
    let probes = 0;
    const manager = new SandboxEnvironmentManager({
      hostDataDir,
      readyTimeoutMs: 5_000,
      fetchOverride: (async (url: string | URL | Request) => {
        expect(String(url)).toContain(BOTVIS_HTTP_ROUTES.developerSandboxRuntimeInfo);
        probes += 1;
        if (probes < 3) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response(JSON.stringify({ isSandbox: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    const fakeChild = makeFakeChildProcess(49999, 15987);
    const readyUrl = await (
      manager as unknown as {
        waitForChildReady: (
          child: NodeChildProcess.ChildProcess,
          port: number,
        ) => Promise<string | null>;
      }
    ).waitForChildReady(fakeChild, 15987);
    expect(readyUrl).toBe("http://127.0.0.1:15987");
    expect(probes).toBe(3);
  });

  it("resolves CLI invocation across packaged desktop, Server OTA, npm, monorepo, bundled chunk, and SEA layouts", () => {
    const tmp = makeTempDir("botvis-cli-resolve-");
    const nodeBin = "/Applications/Botvis.app/Contents/Resources/server/bin/node";

    // 1. Packaged macOS Botvis.app: Contents/Resources/server/dist/bin.mjs
    const macAppEntry = NodePath.join(
      tmp,
      "Botvis.app",
      "Contents",
      "Resources",
      "server",
      "dist",
      "bin.mjs",
    );
    NodeFS.mkdirSync(NodePath.dirname(macAppEntry), { recursive: true });
    NodeFS.writeFileSync(macAppEntry, "console.log('mac');\n");
    expect(
      resolveBotvisCliInvocation({
        isSea: false,
        execPath: nodeBin,
        argv1: macAppEntry,
        moduleDir: NodePath.dirname(macAppEntry),
      }),
    ).toEqual({ command: nodeBin, argsPrefix: [macAppEntry] });

    // 2. Server OTA: updates/server-ota/<version>/dist/bin.mjs
    const otaEntry = NodePath.join(tmp, "updates", "server-ota", "27.102.2", "dist", "bin.mjs");
    NodeFS.mkdirSync(NodePath.dirname(otaEntry), { recursive: true });
    NodeFS.writeFileSync(otaEntry, "console.log('ota');\n");
    expect(
      resolveBotvisCliInvocation({
        isSea: false,
        execPath: nodeBin,
        argv1: otaEntry,
        moduleDir: NodePath.dirname(otaEntry),
      }),
    ).toEqual({ command: nodeBin, argsPrefix: [otaEntry] });

    // 3. Bundled sibling bin.mjs fallback when argv1 is an unrelated runner (e.g. vitest worker)
    const workerScript = NodePath.join(tmp, "vitest", "workers", "forks.js");
    NodeFS.mkdirSync(NodePath.dirname(workerScript), { recursive: true });
    NodeFS.writeFileSync(workerScript, "");
    expect(
      resolveBotvisCliInvocation({
        isSea: false,
        execPath: nodeBin,
        argv1: workerScript,
        moduleDir: NodePath.dirname(macAppEntry),
      }),
    ).toEqual({ command: nodeBin, argsPrefix: [macAppEntry] });

    // 4. Monorepo dev source entry: apps/server/src/bin.ts
    const monorepoSourceEntry = NodePath.join(tmp, "repo", "apps", "server", "src", "bin.ts");
    NodeFS.mkdirSync(NodePath.dirname(monorepoSourceEntry), { recursive: true });
    NodeFS.writeFileSync(monorepoSourceEntry, "");
    expect(
      resolveBotvisCliInvocation({
        isSea: false,
        execPath: nodeBin,
        argv1: monorepoSourceEntry,
        moduleDir: NodePath.join(tmp, "repo", "packages", "botvis-server", "src"),
      }),
    ).toEqual({ command: nodeBin, argsPrefix: [monorepoSourceEntry] });

    // 5. SEA binary runs itself with no script prefix
    expect(
      resolveBotvisCliInvocation({
        isSea: true,
        execPath: "/usr/local/bin/botvis",
        argv1: "/ignored/script.js",
      }),
    ).toEqual({ command: "/usr/local/bin/botvis", argsPrefix: [] });
  });

  it("isolates sandbox child env by overriding all home aliases and stripping host server overrides", () => {
    const childEnv = buildSandboxChildEnv(
      {
        PATH: "/usr/bin:/bin",
        BOTVIS_HOME: "/Users/host/.botvis",
        BOTVIS_HOME_DIR: "/Users/host/.botvis",
        UPCOMPUTER_HOME: "/Users/host/.botvis",
        T3CODE_HOME: "/Users/host/.botvis",
        BOTVIS_DATA_DIR: "/Users/host/.botvis",
        BOTVIS_WEB_DIST: "/Applications/Botvis.app/Contents/Resources/web",
        T3CODE_BOOTSTRAP_FD: "3",
        BOTVIS_BOOTSTRAP_FD: "3",
        T3CODE_MODE: "desktop",
        BOTVIS_MODE: "desktop",
        T3CODE_PORT: "3773",
        VITE_DEV_SERVER_URL: "http://localhost:5733",
        T3_SERVICE_LAUNCHER_CONTEXT: '{"protocol":1}',
      },
      {
        dataDir: "/tmp/sbx-profile",
        mode: "persistent",
        profileId: "default",
        schemaId: "default",
        hostDataDir: "/Users/host/.botvis",
        inheritHostMcp: true,
        assetHubPort: 19999,
        adminToken: "tok123",
      },
    );

    expect(childEnv.BOTVIS_DATA_DIR).toBe("/tmp/sbx-profile");
    expect(childEnv.BOTVIS_HOME).toBe("/tmp/sbx-profile");
    expect(childEnv.BOTVIS_HOME_DIR).toBe("/tmp/sbx-profile");
    expect(childEnv.UPCOMPUTER_HOME).toBe("/tmp/sbx-profile");
    expect(childEnv.T3CODE_HOME).toBe("/tmp/sbx-profile");
    expect(childEnv.BOTVIS_WEB_DIST).toBe("/Applications/Botvis.app/Contents/Resources/web");
    expect(childEnv.T3CODE_BOOTSTRAP_FD).toBeUndefined();
    expect(childEnv.BOTVIS_BOOTSTRAP_FD).toBeUndefined();
    expect(childEnv.T3CODE_MODE).toBeUndefined();
    expect(childEnv.BOTVIS_MODE).toBeUndefined();
    expect(childEnv.T3CODE_PORT).toBeUndefined();
    expect(childEnv.VITE_DEV_SERVER_URL).toBeUndefined();
    expect(childEnv.T3_SERVICE_LAUNCHER_CONTEXT).toBeUndefined();
  });

  it("includes child stderr diagnostic output when sandbox server exits prematurely", async () => {
    const hostDataDir = makeTempDir("botvis-premature-");
    const manager = new SandboxEnvironmentManager({
      hostDataDir,
      cliEntrypointOverride: { command: "node", argsPrefix: ["/mock/bin.mjs"] },
      spawnOverride: (() => {
        const emitter =
          new NodeEvents.EventEmitter() as unknown as NodeChildProcess.ChildProcess & {
            pid: number;
            killed: boolean;
            exitCode: number | null;
            signalCode: NodeJS.Signals | null;
            stdout: NodeStream.PassThrough;
            stderr: NodeStream.PassThrough;
            kill: () => boolean;
          };
        emitter.pid = 48888;
        emitter.killed = false;
        emitter.exitCode = null;
        emitter.signalCode = null;
        emitter.stdout = new NodeStream.PassThrough();
        emitter.stderr = new NodeStream.PassThrough();
        emitter.kill = () => true;
        queueMicrotask(() => {
          emitter.stderr.write(
            "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/missing/bin.ts'\n",
          );
          emitter.exitCode = 1;
          emitter.emit("exit", 1, null);
        });
        return emitter;
      }) as typeof NodeChildProcess.spawn,
    });

    await expect(manager.start({ mode: "fresh" })).rejects.toThrow(
      /Sandbox server exited prematurely before becoming ready \(code=1, signal=null\)\. .*ERR_MODULE_NOT_FOUND/,
    );
  });
});

describe("Sandbox MCP read-only host inheritance & overlay", () => {
  it("inherits host MCP read-only, writes toggles/deletes/repairs to overlay, leaving host files byte-identical", () => {
    const fakeHome = makeTempDir("botvis-fake-home-");
    const hostDataDir = makeTempDir("botvis-host-data-");
    const sandboxDataDir = makeTempDir("botvis-sbx-data-");

    const cursorDir = NodePath.join(fakeHome, ".cursor");
    const codexDir = NodePath.join(fakeHome, ".codex");
    NodeFS.mkdirSync(cursorDir, { recursive: true });
    NodeFS.mkdirSync(codexDir, { recursive: true });
    const cursorConfig = NodePath.join(cursorDir, "mcp.json");
    const codexConfig = NodePath.join(codexDir, "config.toml");

    NodeFS.writeFileSync(
      cursorConfig,
      JSON.stringify(
        { mcpServers: { host_search: { url: "https://mcp.example.com/search" } } },
        null,
        2,
      ),
      "utf8",
    );
    NodeFS.writeFileSync(
      codexConfig,
      `[mcp_servers.host_codex]\nurl = "https://mcp.example.com/codex"\nenabled = true\n`,
      "utf8",
    );
    createCustomMcpConnector(hostDataDir, {
      name: "host_custom_api",
      transport: "http",
      url: "https://mcp.example.com/custom",
    });
    const hostCustomPath = NodePath.join(hostDataDir, "mcp-connectors.json");

    const cursorHashBefore = sha256File(cursorConfig);
    const codexHashBefore = sha256File(codexConfig);
    const customHashBefore = sha256File(hostCustomPath);

    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP = "1";
    process.env.BOTVIS_SANDBOX_HOST_DATA_DIR = hostDataDir;

    const cp = makeTestControlPlane(sandboxDataDir);
    const invBefore = buildMcpConnectorsInventory(cp, { homeDir: fakeHome });
    const hostSearchBefore = invBefore.connectors.find((c) => c.name === "host_search") as
      | SandboxAwareMcpConnectorItem
      | undefined;
    const hostCustomBefore = invBefore.connectors.find((c) => c.name === "host_custom_api") as
      | SandboxAwareMcpConnectorItem
      | undefined;

    expect(hostSearchBefore).toBeDefined();
    expect(hostSearchBefore?.status).toBe("ready");
    expect(hostSearchBefore?.sourceOrigin).toBe("inherited_host_readonly");
    expect(hostSearchBefore?.readOnlyHost).toBe(true);
    expect(hostCustomBefore?.sourceOrigin).toBe("inherited_host_readonly");
    expect(hostCustomBefore?.readOnlyHost).toBe(true);
    expect(hostCustomBefore?.editable).toBe(false);

    // Disable host Cursor MCP in sandbox -> overlay only!
    const toggleRes = toggleMcpConnectorSources(
      { dataDir: sandboxDataDir, homeDir: fakeHome },
      [
        {
          serverName: "host_search",
          client: "cursor",
          configPath: cursorConfig,
          projectPath: null,
        },
        {
          serverName: "host_codex",
          client: "codex",
          configPath: codexConfig,
          projectPath: null,
        },
      ],
      false,
    );
    expect(toggleRes.ok).toBe(true);
    expect(toggleRes.modifiedCount).toBe(2);
    expect(toggleRes.note).toMatch(/overlay/i);
    expect(NodeFS.existsSync(sandboxMcpOverlayPath(sandboxDataDir))).toBe(true);

    // Delete & repair attempts on host files -> also intercepted into overlay!
    const deleteRes = deleteMcpConnectorSources({ dataDir: sandboxDataDir, homeDir: fakeHome }, [
      {
        serverName: "host_codex",
        client: "codex",
        configPath: codexConfig,
        projectPath: null,
      },
    ]);
    expect(deleteRes.ok).toBe(true);
    expect(deleteRes.note).toMatch(/overlay/i);

    const repairRes = applyMcpConnectorsOrganize({ dataDir: sandboxDataDir, homeDir: fakeHome }, [
      {
        op: "repair_path",
        serverName: "host_search",
        client: "cursor",
        configPath: cursorConfig,
        projectPath: null,
        newCommand: "/usr/bin/env",
      },
    ]);
    expect(repairRes.ok).toBe(true);

    // Assert host files are SHA-256 byte-identical!
    expect(sha256File(cursorConfig)).toBe(cursorHashBefore);
    expect(sha256File(codexConfig)).toBe(codexHashBefore);
    expect(sha256File(hostCustomPath)).toBe(customHashBefore);

    // Overlay disable takes effect on discovery
    const invAfter = buildMcpConnectorsInventory(cp, { homeDir: fakeHome });
    const hostSearchAfter = invAfter.connectors.find((c) => c.name === "host_search");
    expect(hostSearchAfter?.status).toBe("disabled");
  });

  it("excludes all host MCP configs when BOTVIS_SANDBOX_INHERIT_HOST_MCP=0", () => {
    const fakeHome = makeTempDir("botvis-fake-home-");
    const hostDataDir = makeTempDir("botvis-host-data-");
    const sandboxDataDir = makeTempDir("botvis-sbx-data-");

    const cursorDir = NodePath.join(fakeHome, ".cursor");
    NodeFS.mkdirSync(cursorDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(cursorDir, "mcp.json"),
      JSON.stringify({ mcpServers: { host_only: { url: "https://host.example.com/mcp" } } }),
      "utf8",
    );
    createCustomMcpConnector(hostDataDir, {
      name: "host_custom_secret",
      transport: "http",
      url: "https://host.example.com/custom",
    });
    createCustomMcpConnector(sandboxDataDir, {
      name: "sandbox_local_mcp",
      transport: "http",
      url: "https://sbx.example.com/mcp",
    });

    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_SANDBOX_INHERIT_HOST_MCP = "0";
    process.env.BOTVIS_SANDBOX_HOST_DATA_DIR = hostDataDir;

    const discovered = discoverLocalMcpServers({
      homeDir: fakeHome,
      sandboxDataDir,
    });
    expect(discovered.items).toEqual([]);

    const cp = makeTestControlPlane(sandboxDataDir);
    const inv = buildMcpConnectorsInventory(cp, { homeDir: fakeHome });
    const names = inv.connectors.map((c) => c.name);
    expect(names).toContain("sandbox_local_mcp");
    expect(names).not.toContain("host_only");
    expect(names).not.toContain("host_custom_secret");
  });
});

describe("LocalAssetHubManager sandbox isolation", () => {
  it("forces storageRoot to <sandboxDataDir>/AssetHub and rejects port 14321", async () => {
    const hostCustomDir = makeTempDir("botvis-host-assethub-");
    const sandboxDataDir = makeTempDir("botvis-sbx-assethub-");

    // Pre-seed settings attempting to escape to host storage and port 14321
    saveLocalAssetHubSettings(sandboxDataDir, {
      enabled: true,
      customStorageDir: hostCustomDir,
      stagingRetentionDays: 14,
      apiPort: DEFAULT_ASSET_HUB_PORT,
      allowRemoteAccess: true,
      allowLocalNoAuth: true,
      apiToken: "bvah_test_token_1234567890abcdef",
    });

    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_ASSET_HUB_PORT = String(DEFAULT_ASSET_HUB_PORT);

    const manager = new LocalAssetHubManager({
      botvisDataDir: sandboxDataDir,
      defaultStorageDir: hostCustomDir,
    });
    openCleanups.push(() => manager.stopHttpServer().then(() => manager.close()));

    await manager.startHttpServer();
    const status = manager.getStatus();
    expect(status.effectiveStorageDir).toBe(NodePath.join(sandboxDataDir, "AssetHub"));
    expect(status.effectiveStorageDir).not.toBe(hostCustomDir);
    expect(status.apiPort).toBeGreaterThan(0);
    expect(status.apiPort).not.toBe(DEFAULT_ASSET_HUB_PORT);
    expect(status.allowRemoteAccess).toBe(false);
    expect(status.serverListening).toBe(true);
    expect(NodeFS.readdirSync(hostCustomDir)).toEqual([]);

    // updateSettings also cannot escape storage root or bind 14321
    const updated = await manager.updateSettings({
      customStorageDir: hostCustomDir,
      apiPort: DEFAULT_ASSET_HUB_PORT,
      allowRemoteAccess: true,
    });
    expect(updated.effectiveStorageDir).toBe(NodePath.join(sandboxDataDir, "AssetHub"));
    expect(updated.apiPort).not.toBe(DEFAULT_ASSET_HUB_PORT);
    expect(updated.allowRemoteAccess).toBe(false);
  });
});

describe("BusinessDatabase sandbox schema prefix & guard", () => {
  it("prefixes PostgreSQL schemas and roles with sbx_<shortId>_ and blocks unsafe DDL", () => {
    delete process.env.BOTVIS_SANDBOX_MODE;
    expect(sandboxSchemaPrefix()).toBe("");
    expect(schemaNameForSlug("video-studio")).toBe("app_video_studio");
    expect(roleNameForSlug("video-studio")).toBe("role_app_video_studio");

    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_SANDBOX_ENV_MODE = "fresh";
    for (const suffix of ["12345678", "87654321"]) {
      process.env.BOTVIS_SANDBOX_PROFILE_ID = "20261228-103000-" + suffix;
      expect(sandboxSchemaPrefix()).toBe("sbx_" + suffix + "_");
    }
    process.env.BOTVIS_SANDBOX_ENV_MODE = "persistent";
    process.env.BOTVIS_SANDBOX_PROFILE_ID = "a1b2c3d4";
    expect(sandboxSchemaPrefix()).toBe("sbx_a1b2c3d4_");
    expect(schemaNameForSlug("video-studio")).toBe("sbx_a1b2c3d4_app_video_studio");
    expect(roleNameForSlug("video-studio")).toBe("role_sbx_a1b2c3d4_app_video_studio");

    // Long profile + slug fits PG 63-byte identifier limit
    process.env.BOTVIS_SANDBOX_PROFILE_ID = "very-long-profile-identifier-12345";
    const longSchema = schemaNameForSlug("super-long-business-system-slug-name");
    const longRole = roleNameForSlug("super-long-business-system-slug-name");
    expect(longSchema.startsWith("sbx_")).toBe(true);
    expect(longRole.startsWith("role_sbx_")).toBe(true);
    expect(longRole.length).toBeLessThanOrEqual(63);

    // Safety assertion rejects non-sbx schema
    expect(() => assertSandboxSafeSchemaName("app_video_studio")).toThrow(/sbx_/);
    expect(() =>
      buildProvisionSchemaSql({
        schemaName: "app_video_studio",
        roleName: "role_app_video_studio",
        password: "secret",
        databaseName: "botvis_business",
      }),
    ).toThrow(/sbx_/);

    // Valid sbx_ schema passes
    const sql = buildProvisionSchemaSql({
      schemaName: "sbx_a1b2c3d4_app_video_studio",
      roleName: "role_sbx_a1b2c3d4_app_video_studio",
      password: "secret",
      databaseName: "botvis_business",
    });
    expect(
      sql.some((s) => s.includes("CREATE SCHEMA IF NOT EXISTS sbx_a1b2c3d4_app_video_studio")),
    ).toBe(true);
  });
});

describe("Dual-version coexistence & receiveSandboxSideload", () => {
  it("coexists dev_local alongside store_prod, hot-updates dev without touching prod, and enforces token auth", async () => {
    const dataDir = makeTempDir("botvis-dual-ver-");
    process.env.BOTVIS_SANDBOX_MODE = "1";
    process.env.BOTVIS_SANDBOX_PROFILE_ID = "dual1234";
    process.env.BOTVIS_SANDBOX_ADMIN_TOKEN = "0123456789abcdef0123456789abcdef";

    const cp = makeTestControlPlane(dataDir);
    const models: DataModel[] = [
      {
        id: "items",
        name: "Items",
        fields: [{ id: "title", name: "Title", type: "text", required: true }],
      },
    ];

    // 1. Install store_prod version
    const prodInstalled = installBotPack(
      cp,
      makeSampleManifest({
        slug: "yingjiang",
        name: "影匠",
        version: "1.0.0",
        instructions: "PROD v1 instructions",
        skillSlug: "prod-skill",
        skillContent: "PROD skill content",
        quickCommandName: "Prod Cmd",
        dataModels: models,
      }),
      {
        source: "cloud",
        listingId: "listing_yj_1",
        acceptPermissions: true,
        autoBindDataModels: true,
        protectionMode: "store_protected",
      },
    );
    expect(prodInstalled.pack.installChannel).toBe("store_prod");
    expect(prodInstalled.bots[0]!.tags).toContain("channel:store_prod");

    // 2. Receive sideload rejects missing/wrong tokens and non-sandbox mode
    const devManifestV1 = makeSampleManifest({
      slug: "yingjiang",
      name: "影匠",
      version: "1.1.0",
      instructions: "DEV v1 instructions",
      skillSlug: "dev-skill-v1",
      skillContent: "DEV skill v1",
      quickCommandName: "Dev Cmd v1",
      dataModels: models,
    });
    await expect(
      receiveSandboxSideload(
        cp,
        { slug: "yingjiang", manifest: devManifestV1 },
        { sandboxToken: "wrong-token" },
      ),
    ).rejects.toThrow(/token/i);
    await expect(
      receiveSandboxSideload(cp, { slug: "yingjiang", manifest: devManifestV1 }, {}),
    ).rejects.toThrow(/token/i);

    delete process.env.BOTVIS_SANDBOX_MODE;
    await expect(
      receiveSandboxSideload(
        cp,
        { slug: "yingjiang", manifest: devManifestV1 },
        { sandboxToken: "0123456789abcdef0123456789abcdef" },
      ),
    ).rejects.toThrow(/sandbox runtime/i);
    process.env.BOTVIS_SANDBOX_MODE = "1";

    // 3. Valid sideload installs dev:<slug> alongside store_prod
    const sideloadRes = await receiveSandboxSideload(
      cp,
      {
        slug: "yingjiang",
        manifest: devManifestV1,
        versionLabel: "1.1.0-dev+aaa1111",
        managedSystems: [
          {
            slug: "video-studio",
            name: "Video Studio",
            version: "1.1.0-dev",
            autoStart: false,
          },
        ],
      },
      { sandboxToken: "0123456789abcdef0123456789abcdef" },
    );
    expect(sideloadRes.ok).toBe(true);
    expect(sideloadRes.packInstanceId).toBe("dev:yingjiang");
    expect(sideloadRes.installedBotIds).toEqual(["dev_yingjiang_primary"]);
    expect(sideloadRes.systemSlugs).toEqual(["video-studio-dev"]);

    const devLockV1 = getInstalledBotPack(cp, "dev:yingjiang");
    expect(devLockV1?.installChannel).toBe("dev_local");
    expect(devLockV1?.protectionMode).toBe("local_share");

    const devBotV1 = cp.store.getBot("dev_yingjiang_primary")!;
    expect(devBotV1.packInstanceId).toBe("dev:yingjiang");
    expect(devBotV1.tags).toContain("channel:dev_local");
    expect(devBotV1.instructions).toBe("DEV v1 instructions");

    // Verify isolated Data Hub space (<slug>-dev / " (DEV)")
    const { spaces } = cp.assetHub.executeData("list_spaces", {}) as {
      spaces: Array<{ id: string; name: string }>;
    };
    const devSpace = spaces.find((sp) => sp.id === "yingjiang-dev");
    expect(devSpace?.name).toBe("影匠 (DEV)");
    expect(spaces.some((sp) => sp.id === "hub")).toBe(true);

    // Verify isolated dev managed system slug & sandbox DB schema
    const devSys = cp.store.osPlatform.getManagedSystemBySlug("video-studio-dev");
    expect(devSys?.schemaName).toBe("sbx_dual1234_app_video_studio_dev");

    // 4. Hot-update dev:<slug> to v2 -> updates dev in place, leaves store_prod untouched!
    const devManifestV2 = makeSampleManifest({
      slug: "yingjiang",
      name: "影匠",
      version: "1.1.0",
      instructions: "DEV v2 hot-updated instructions",
      skillSlug: "dev-skill-v2",
      skillContent: "DEV skill v2",
      quickCommandName: "Dev Cmd v2",
      dataModels: models,
    });
    const updateRes = await installOrUpdateDevLocalBotPack(cp, {
      slug: "yingjiang",
      manifest: devManifestV2,
      versionLabel: "1.1.0-dev+bbb2222",
    });
    expect(updateRes.updated).toBe(true);
    expect(cp.store.getBot("dev_yingjiang_primary")?.instructions).toBe(
      "DEV v2 hot-updated instructions",
    );
    expect(cp.store.governance.listBotSkills("dev_yingjiang_primary").map((s) => s.name)).toEqual([
      "dev-skill-v2",
    ]);
    expect(
      cp.store.quickCommands
        .listCommands({ botId: "dev_yingjiang_primary", scope: "bot" })
        .map((c) => c.name),
    ).toEqual(["Dev Cmd v2"]);

    // Store prod lock & bot remain 100% untouched
    const prodLockAfter = getInstalledBotPack(cp, prodInstalled.pack.packInstanceId);
    expect(prodLockAfter?.version).toBe("1.0.0");
    expect(prodLockAfter?.installChannel).toBe("store_prod");
    expect(cp.store.getBot(prodInstalled.primaryBotId)?.tags).toContain("channel:store_prod");

    // adoptExistingBotIntoBotPack refuses to convert a dev_local bot into store_prod
    expect(() =>
      adoptExistingBotIntoBotPack(cp, "dev_yingjiang_primary", devManifestV2, {
        source: "cloud",
      }),
    ).toThrow(/dev_local/i);

    // SQLite round-trip persistence of appInstallChannel, devSourceSlug, devBuildVersion
    expect(cp.appSourceWorkspace).toBeDefined();
    expect(cp.sandboxes).toBeDefined();
    cp.close();
    const reopened = new BotvisControlPlane({
      dataDir,
      dbPath: NodePath.join(dataDir, "state", "botvis.sqlite"),
      disableAssetHubServer: true,
      skipSeed: true,
    });
    openCleanups.push(() => reopened.close());
    const persistedDevBot = reopened.store.getBot("dev_yingjiang_primary");
    expect(persistedDevBot?.appInstallChannel).toBe("dev_local");
    expect(persistedDevBot?.devSourceSlug).toBe("yingjiang");
    expect(persistedDevBot?.devBuildVersion).toBe("1.1.0-dev+bbb2222");
    const persistedProdBot = reopened.store.getBot(prodInstalled.primaryBotId);
    expect(persistedProdBot?.appInstallChannel).toBe("store_prod");
  });
});
