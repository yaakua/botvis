import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { DEFAULT_BOT_PACK_GUARDRAILS } from "@botvis/contracts";
import { getInstalledBotPack, installBotPack } from "./botPackEngine.ts";
import { installLocalDevApp, uninstallLocalDevApp } from "./localDevAppInstaller.ts";
import { BotvisControlPlane } from "./runtime.ts";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = "botvis-local-dev-app-"): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeControlPlane(dataDir: string): BotvisControlPlane {
  const cp = new BotvisControlPlane({
    dataDir,
    dbPath: NodePath.join(dataDir, "state", "botvis.sqlite"),
    disableAssetHubServer: true,
    skipSeed: true,
  });
  cleanups.push(() => cp.close());
  return cp;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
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
      // Ignore tmp cleanup errors.
    }
  }
});

describe("localDevAppInstaller", () => {
  it("installs, hot-updates, and uninstalls a live source Bot as an isolated dev_local app alongside store_prod", async () => {
    const dataDir = makeTempDir();
    const cp = makeControlPlane(dataDir);

    const sourceBot = cp.createBot({
      id: "bot-pinhuo-source",
      name: "拼货台",
      avatar: "sparkles",
      description: "Source dev bot",
      instructions: "Source instructions v1",
      uiSurface: {
        defaultView: "chat",
        kind: "embedded_app",
        embeddedAppSlug: "pinhuo-studio",
        allowViewSwitch: true,
      },
      enabled: true,
    });

    cp.store.governance.saveBotSkill({
      botId: sourceBot.id,
      name: "Listing Helper",
      description: "v1 skill",
      content: "Skill content v1",
      enabled: true,
    });
    cp.store.quickCommands.createCommand({
      scope: "bot",
      botId: sourceBot.id,
      name: "Check Stock",
      command: "echo v1",
      category: "ops",
      confirmBeforeRun: false,
      source: "manual",
    });

    // Provision a source managed system owned by sourceBot so we verify -dev isolation.
    const sourceSysRoot = NodePath.join(cp.managedSystems.appsBaseDir, "pinhuo-studio");
    const sourceRuntimeDir = NodePath.join(sourceSysRoot, "releases", "rel_src_1");
    NodeFS.mkdirSync(NodePath.join(sourceRuntimeDir, "runtime"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(sourceRuntimeDir, "runtime", "boot.mjs"),
      "export const version = 1;\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(sourceRuntimeDir, "botvis-app.json"),
      JSON.stringify({ name: "拼货台工作台", stack: "botvis-golden-v1" }),
    );
    NodeFS.symlinkSync("rel_src_1", NodePath.join(sourceSysRoot, "releases", "current"));
    cp.store.osPlatform.saveManagedSystem({
      botId: sourceBot.id,
      slug: "pinhuo-studio",
      name: "拼货台工作台",
      stack: "botvis-golden-v1",
      rootDir: sourceSysRoot,
      schemaName: "app_pinhuo_studio",
      databaseSecretKey: "botvis/apps/pinhuo-studio/db-url",
      mcpTokenSecretKey: "botvis/apps/pinhuo-studio/mcp-token",
      buildCommand: "npm run build",
      startCommand: "node runtime/boot.mjs",
      healthPath: "/health",
      mcpPath: "/mcp",
      port: 16201,
      status: "stopped",
      reattached: false,
      embeddable: true,
      autoStart: false,
      lanExposed: false,
      mcpAccessPolicy: "workspace",
      mcpAllowedBotIds: [],
      proxyBasePath: "/api/extensions/botvis.core/apps/pinhuo-studio",
      distributionMode: "forkable_source",
      upstreamVersion: "1.4.3",
      detachedFromUpstream: false,
    });

    cp.gateway.upsertLocalBotStoreLink({
      botId: sourceBot.id,
      role: "published",
      listingId: "listing_pinhuo",
      slug: "pinhuo-studio",
      version: "1.4.3",
      syncedAt: "2027-01-01T00:00:00.000Z",
    });

    // Also install a store_prod copy of the same slug to verify coexistence.
    const storeInstalled = installBotPack(
      cp,
      {
        schemaVersion: 2,
        slug: "pinhuo-studio",
        name: "拼货台",
        version: "1.4.3",
        description: "Store prod bot",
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
        bots: [
          {
            logicalKey: "main",
            name: "拼货台",
            instructions: "Store prod instructions",
            skills: [],
            schedules: [],
            quickCommands: [],
            guardrails: { ...DEFAULT_BOT_PACK_GUARDRAILS },
          },
        ],
        protectionMode: "store_protected",
        publisherType: "developer",
      },
      {
        source: "cloud",
        listingId: "listing_pinhuo",
        acceptPermissions: true,
      },
    );

    // 1. Install local DEV app directly into the current Botvis runtime.
    const installed = await installLocalDevApp(cp, "pinhuo-studio", { autoStartSystems: false });
    expect(installed.ok).toBe(true);
    expect(installed.updated).toBe(false);
    expect(installed.packInstanceId).toBe("dev:pinhuo-studio");
    expect(installed.installedBotIds).toHaveLength(1);
    expect(installed.systemSlugs).toEqual(["pinhuo-studio-dev"]);

    const devBot = cp.store.getBot(installed.primaryBotId);
    expect(devBot).toBeDefined();
    expect(devBot?.appInstallChannel).toBe("dev_local");
    expect(devBot?.devSourceSlug).toBe("pinhuo-studio");
    expect(devBot?.instructions).toBe("Source instructions v1");
    expect(devBot?.uiSurface?.kind).toBe("embedded_app");
    expect(devBot?.uiSurface?.embeddedAppSlug).toBe("pinhuo-studio-dev");
    expect(cp.store.osPlatform.getManagedSystemBySlug("pinhuo-studio-dev")?.botId).toBe(
      installed.primaryBotId,
    );

    // 2. Edit source Bot and hot-update in place without touching source or store_prod.
    cp.updateBot(sourceBot.id, { instructions: "Source instructions v2" });
    const updated = await installLocalDevApp(cp, "pinhuo-studio", { autoStartSystems: false });
    expect(updated.updated).toBe(true);
    expect(updated.primaryBotId).toBe(installed.primaryBotId);
    expect(cp.store.getBot(updated.primaryBotId)?.instructions).toBe("Source instructions v2");
    expect(cp.store.getBot(storeInstalled.bots[0]!.id)?.protectionMode).toBe("store_protected");
    expect(getInstalledBotPack(cp, storeInstalled.pack.packInstanceId)?.version).toBe("1.4.3");

    // 3. Uninstall DEV app cleanly removes DEV bot + -dev system while keeping source & store_prod intact.
    const removed = await uninstallLocalDevApp(cp, "pinhuo-studio");
    expect(removed.ok).toBe(true);
    expect(removed.deletedBotIds).toEqual([installed.primaryBotId]);
    expect(removed.deletedSystemSlugs).toEqual(["pinhuo-studio-dev"]);
    expect(cp.store.getBot(installed.primaryBotId)).toBeNull();
    expect(getInstalledBotPack(cp, "dev:pinhuo-studio")).toBeNull();
    expect(cp.store.osPlatform.getManagedSystemBySlug("pinhuo-studio-dev")).toBeNull();
    // Source Bot & store_prod Bot remain untouched.
    expect(cp.store.getBot(sourceBot.id)?.instructions).toBe("Source instructions v2");
    expect(cp.store.osPlatform.getManagedSystemBySlug("pinhuo-studio")?.botId).toBe(sourceBot.id);
    expect(cp.store.getBot(storeInstalled.bots[0]!.id)?.protectionMode).toBe("store_protected");
    expect(getInstalledBotPack(cp, storeInstalled.pack.packInstanceId)?.version).toBe("1.4.3");
  });

  it("falls back to workspace files on disk when no live Bot is linked", async () => {
    const dataDir = makeTempDir();
    const cp = makeControlPlane(dataDir);

    const memberDir = NodePath.join(
      dataDir,
      "app-workspaces",
      "disk-only-app",
      "members",
      "primary",
    );
    NodeFS.mkdirSync(memberDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(memberDir, "profile.json"),
      JSON.stringify({ name: "Disk App", description: "From workspace" }),
    );
    NodeFS.writeFileSync(NodePath.join(memberDir, "instructions.md"), "Workspace instructions");

    const installed = await installLocalDevApp(cp, "disk-only-app", { autoStartSystems: false });
    expect(installed.ok).toBe(true);
    expect(cp.store.getBot(installed.primaryBotId)?.instructions).toBe("Workspace instructions");
    expect(cp.store.getBot(installed.primaryBotId)?.appInstallChannel).toBe("dev_local");
  });
});
