// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AppSourceWorkspaceService,
  sanitizeWorkspaceSlug,
  shouldManageSourceHosting,
} from "./appSourceWorkspace.ts";
import {
  clearPreparedStorePackDrafts,
  prepareStorePackDraft,
  submitStorePack,
} from "./botStorePublisher.ts";
import { BotvisControlPlane } from "./runtime.ts";
import { createZipBuffer, parseZipBuffer } from "./zipArchive.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(buf: Buffer): string {
  return NodeCrypto.createHash("sha256").update(buf).digest("hex");
}

function buildUnsafeZipWithRawName(entryName: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(entryName, "utf8");
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0x0800, 6);
  localHeader.writeUInt16LE(0, 8);
  localHeader.writeUInt32LE(0, 14);
  localHeader.writeUInt32LE(content.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0x0800, 8);
  centralHeader.writeUInt16LE(0, 10);
  centralHeader.writeUInt32LE(0, 16);
  centralHeader.writeUInt32LE(content.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);

  const centralDir = Buffer.concat([centralHeader, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(localHeader.length + nameBuf.length + content.length, 16);

  return Buffer.concat([localHeader, nameBuf, content, centralDir, eocd]);
}

afterEach(() => {
  clearPreparedStorePackDrafts();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const FIXED_NOW = "2026-12-28T08:00:00.000Z";

function createMockArtifactCloud(role: "admin" | "developer" | "user" = "developer") {
  const listings = new Map<string, Record<string, unknown>>();
  const artifacts = new Map<
    string,
    {
      buffer: Buffer;
      sha256: string;
      fileCount: number;
      includedSystems: string[];
      uploadedAt: string;
    }
  >();
  let failNextUpload = false;
  let corruptNextDownloadHeader = false;
  const uploadCalls: Array<{
    listingId: string;
    version: string;
    kind: string;
    sha256: string | null;
    fileCount: string | null;
    systems: string | null;
    size: number;
  }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(url);
    const headers = new Headers(init?.headers);

    if (parsedUrl.pathname === "/api/v1/account/wallet" && method === "GET") {
      return new Response(
        JSON.stringify({
          userId: "user_dev",
          userName: "Indie Dev",
          balanceCredits: 1000,
          frozenCredits: 0,
          dailyLimitCredits: 5000,
          spentTodayCredits: 0,
          updatedAt: FIXED_NOW,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (parsedUrl.pathname === "/api/v1/auth/me" && method === "GET") {
      return new Response(
        JSON.stringify({
          user: {
            id: "user_dev",
            email: "dev@example.com",
            name: "Indie Dev",
            role,
            is_admin: role === "admin",
          },
          developer_application: role === "developer" ? { id: "app_1", status: "approved" } : null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (parsedUrl.pathname === "/v1/bot-store/bots" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const slug = String(body.slug ?? "demo-app");
      const version = String(body.version ?? "1.0.0");
      const listing = {
        id: `listing_${slug}`,
        slug,
        authorUserId: "user_dev",
        authorName: "Indie Dev",
        name: body.name,
        customRoleLabel: body.customRoleLabel,
        avatar: body.avatar,
        category: body.category,
        kind: body.kind ?? "single",
        description: body.description,
        overview: body.overview ?? body.description,
        latestVersion: version,
        status: role === "admin" ? "published" : "pending_review",
        publisherType: role === "admin" ? "official" : "developer",
        protectionMode: "store_protected",
        reviewStatus: role === "admin" ? "approved" : "pending_review",
        manifest: body.manifest,
        templatePayload: body.templatePayload,
        installCount: 0,
        isOwner: true,
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
      };
      listings.set(listing.id, listing);
      return new Response(
        JSON.stringify({
          listing,
          version: {
            id: `ver_${slug}_${version}`,
            listingId: listing.id,
            version,
            changelog: body.changelog ?? "Initial release",
            reviewStatus: listing.reviewStatus,
            templatePayload: body.templatePayload,
            createdAt: FIXED_NOW,
          },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }

    if (method === "GET" && /^\/v1\/bot-store\/bots\/[^/]+$/u.test(parsedUrl.pathname)) {
      const listing = [...listings.values()].find(
        (item) => item.slug === parsedUrl.pathname.split("/").pop(),
      );
      if (listing) return Response.json({ listing, versions: [] });
    }

    const versionsMatch = /^\/v1\/bot-store\/developer\/apps\/([^/]+)\/versions$/u.exec(
      parsedUrl.pathname,
    );
    if (versionsMatch && method === "GET") {
      const listingId = decodeURIComponent(versionsMatch[1]!);
      const listing = listings.get(listingId);
      const version = String(listing?.latestVersion ?? "1.0.0");
      const srcArt = artifacts.get(`${listingId}:${version}:source`);
      const relArt = artifacts.get(`${listingId}:${version}:release`);
      return new Response(
        JSON.stringify({
          listingId,
          slug: String(listing?.slug ?? listingId.replace(/^listing_/u, "")),
          versions: [
            {
              versionId: `ver_${listingId}_${version}`,
              version,
              changelog: "Release",
              reviewStatus: "approved",
              createdAt: FIXED_NOW,
              artifacts: {
                source: srcArt
                  ? {
                      available: true,
                      sha256: srcArt.sha256,
                      sizeBytes: srcArt.buffer.length,
                      fileCount: srcArt.fileCount,
                      includedSystems: srcArt.includedSystems,
                      uploadedAt: srcArt.uploadedAt,
                    }
                  : {
                      available: false,
                      sha256: null,
                      sizeBytes: null,
                      fileCount: null,
                      includedSystems: [],
                      uploadedAt: null,
                    },
                release: relArt
                  ? {
                      available: true,
                      sha256: relArt.sha256,
                      sizeBytes: relArt.buffer.length,
                      fileCount: relArt.fileCount,
                      includedSystems: relArt.includedSystems,
                      uploadedAt: relArt.uploadedAt,
                    }
                  : {
                      available: false,
                      sha256: null,
                      sizeBytes: null,
                      fileCount: null,
                      includedSystems: [],
                      uploadedAt: null,
                    },
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const uploadMatch =
      /^\/v1\/bot-store\/developer\/apps\/([^/]+)\/versions\/([^/]+)\/artifacts$/u.exec(
        parsedUrl.pathname,
      );
    if (uploadMatch && method === "POST") {
      if (failNextUpload) {
        failNextUpload = false;
        return new Response(
          JSON.stringify({ code: "R2_TIMEOUT", error: "Simulated transient network flap" }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      const listingId = decodeURIComponent(uploadMatch[1]!);
      const version = decodeURIComponent(uploadMatch[2]!);
      const kind = parsedUrl.searchParams.get("kind") ?? "source";
      const raw = Buffer.from(
        init?.body instanceof Uint8Array
          ? init.body
          : Buffer.isBuffer(init?.body)
            ? init.body
            : new Uint8Array(),
      );
      const sha = headers.get("x-artifact-sha256") ?? sha256Hex(raw);
      const fileCount = Number.parseInt(headers.get("x-artifact-file-count") ?? "0", 10);
      const includedSystems = JSON.parse(headers.get("x-artifact-systems") ?? "[]") as string[];
      uploadCalls.push({
        listingId,
        version,
        kind,
        sha256: headers.get("x-artifact-sha256"),
        fileCount: headers.get("x-artifact-file-count"),
        systems: headers.get("x-artifact-systems"),
        size: raw.length,
      });
      artifacts.set(`${listingId}:${version}:${kind}`, {
        buffer: raw,
        sha256: sha,
        fileCount,
        includedSystems,
        uploadedAt: FIXED_NOW,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          artifact: {
            listingId,
            version,
            kind,
            sha256: sha,
            sizeBytes: raw.length,
            fileCount,
            includedSystems,
            uploadedAt: FIXED_NOW,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    const downloadMatch =
      /^\/v1\/bot-store\/developer\/apps\/([^/]+)\/versions\/([^/]+)\/artifacts\/([^/]+)$/u.exec(
        parsedUrl.pathname,
      );
    if (downloadMatch && method === "GET") {
      const listingId = decodeURIComponent(downloadMatch[1]!);
      const version = decodeURIComponent(downloadMatch[2]!);
      const kind = decodeURIComponent(downloadMatch[3]!);
      const art = artifacts.get(`${listingId}:${version}:${kind}`);
      if (!art) {
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      return new Response(new Uint8Array(art.buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Cache-Control": "no-store, private",
          "X-Content-Type-Options": "nosniff",
          "X-Artifact-Sha256": corruptNextDownloadHeader ? "0".repeat(64) : art.sha256,
          "Content-Disposition": `attachment; filename="demo-${version}-${kind}.zip"`,
        },
      });
    }

    return new Response(JSON.stringify({ error: `Unhandled ${method} ${url}` }), { status: 404 });
  };

  return {
    listings,
    artifacts,
    uploadCalls,
    setFailNextUpload(val: boolean) {
      failNextUpload = val;
    },
    setCorruptNextDownloadHeader(val: boolean) {
      corruptNextDownloadHeader = val;
    },
    mockFetch,
  };
}

function createTestControlPlane(options: { dataDir: string; fetchImpl?: typeof fetch }) {
  return new BotvisControlPlane({
    dataDir: options.dataDir,
    now: () => new Date(FIXED_NOW),
    gatewayWebUrl: "https://botvis.dev",
    gatewayUrl: "https://tokenapi.youidian.com",
    gatewayFetch: options.fetchImpl,
  });
}

function createSampleLocalBot(cp: BotvisControlPlane, name = "ClipCraft Studio") {
  const bot = cp.createBot({
    name,
    avatar: "video",
    description: "AI video studio workflow",
    instructions: "You help creators edit crisp 4K short videos.",
    starterPrompts: [{ label: "Start", prompt: "Plan a 60s demo video." }],
    customRoleLabel: "Video Studio",
    autoOnboard: false,
  });
  cp.store.governance.saveBotSkill({
    botId: bot.id,
    name: "cover-safe-zone",
    description: "Checks 3:4 cover safe zones",
    content: "Keep headline inside the central 70% frame.",
    enabled: true,
  });
  cp.store.schedules.createSchedule({
    name: "weekly-check",
    promptTemplate: "Review weekly render stats",
    cron: "0 9 * * 1",
    timezone: "UTC",
    enabled: false,
    targetScope: "bot",
    projectScopeMode: "inherit_bot",
    targetProjectIds: [],
    botId: bot.id,
    concurrencyPolicy: "skip",
    misfirePolicy: "skip",
    notifyPolicy: "on_failure",
    maxActiveOccurrences: 1,
  });
  cp.store.quickCommands.createCommand({
    scope: "bot",
    botId: bot.id,
    name: "Check FFmpeg",
    description: "Verify ffmpeg version",
    command: "ffmpeg -version",
    category: "ops",
    confirmBeforeRun: true,
    source: "manual",
  });
  return bot;
}

describe("AppSourceWorkspaceService", () => {
  it("enforces path-traversal rejection on workspace slugs", () => {
    expect(sanitizeWorkspaceSlug("clip-craft_1")).toBe("clip-craft_1");
    expect(() => sanitizeWorkspaceSlug("../escape")).toThrow();
    expect(() => sanitizeWorkspaceSlug("a/b")).toThrow();
    expect(() => sanitizeWorkspaceSlug("a\\b")).toThrow();
    expect(() => sanitizeWorkspaceSlug("")).toThrow();
  });

  it("applies source hosting only to signed-in developers and admins", async () => {
    const dataDir = createTempDir("botvis-ws-role-");
    const userCloud = createMockArtifactCloud("user");
    const cpUser = createTestControlPlane({ dataDir, fetchImpl: userCloud.mockFetch });
    const svcUser = new AppSourceWorkspaceService(cpUser);
    expect(shouldManageSourceHosting(cpUser)).toBe(false);

    await cpUser.gateway.connectPersonalApiKey("bv_user_key");
    expect(shouldManageSourceHosting(cpUser)).toBe(false);
    const skipped = await svcUser.submitWithArtifacts(
      "local-only-app",
      {} as Parameters<typeof svcUser.submitWithArtifacts>[1],
      [],
      async () => ({
        listing: { id: "local", slug: "local-only-app" },
        version: { version: "1.0.0" },
      }),
    );
    expect(skipped.artifactUpload).toBeUndefined();
    expect(userCloud.uploadCalls).toHaveLength(0);

    const devDir = createTempDir("botvis-ws-dev-");
    const devCloud = createMockArtifactCloud("developer");
    const cpDev = createTestControlPlane({ dataDir: devDir, fetchImpl: devCloud.mockFetch });
    await cpDev.gateway.connectPersonalApiKey("bv_dev_key");
    expect(shouldManageSourceHosting(cpDev)).toBe(true);
  });

  it("exports standard workspace layout and manages Git init, commit, and tag", async () => {
    const dataDir = createTempDir("botvis-ws-git-");
    const cp = createTestControlPlane({ dataDir });
    const svc = new AppSourceWorkspaceService(cp);
    const bot = createSampleLocalBot(cp);

    const synced = await svc.syncWorkspace("clip-craft", {
      botIds: [bot.id],
      listingId: "listing_clip-craft",
      commitMessage: "feat(init): export clip-craft workspace",
      tagVersion: "1.0.0",
    });

    expect(synced.ok).toBe(true);
    expect(synced.gitAvailable).toBe(true);
    expect(synced.committed).toBe(true);
    expect(synced.commitHash).toBeTruthy();
    expect(synced.workspace.git.initialized).toBe(true);
    expect(synced.workspace.git.headTag).toBe("v1.0.0");

    const wsDir = svc.getWorkspaceDir("clip-craft");
    expect(NodeFS.existsSync(NodePath.join(wsDir, ".gitignore"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "botvis-app-workspace.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "store-listing.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "profile.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "instructions.md"))).toBe(
      true,
    );
    expect(
      NodeFS.existsSync(
        NodePath.join(wsDir, "members", "main", "skills", "cover-safe-zone", "SKILL.md"),
      ),
    ).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "schedules.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "webhooks.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "quick-commands.json"))).toBe(
      true,
    );
    expect(NodeFS.existsSync(NodePath.join(wsDir, "members", "main", "data-models.json"))).toBe(
      true,
    );
  });

  it("coalesces edits for linked developers and leaves local-only bots alone", async () => {
    const cloud = createMockArtifactCloud("developer");
    const cp = createTestControlPlane({
      dataDir: createTempDir("auto-sync-"),
      fetchImpl: cloud.mockFetch,
    });
    await cp.gateway.connectPersonalApiKey("bv_dev_key");
    const bot = createSampleLocalBot(cp);
    const slug = "auto-sync";
    const listingId = "listing_auto-sync";
    await cp.appSourceWorkspace.syncWorkspace(slug, { listingId, botIds: [bot.id] });
    cp.gateway.upsertLocalBotStoreLink({
      role: "published",
      listingId,
      slug,
      botId: bot.id,
      version: "1.0.0",
      syncedAt: FIXED_NOW,
    });
    cp.updateBot(bot.id, { instructions: "first change" });
    cp.updateBot(bot.id, { instructions: "final change" });
    const local = createSampleLocalBot(cp, "Local only");
    cp.updateBot(local.id, { instructions: "private" });
    const ws = cp.appSourceWorkspace.getWorkspaceDir(slug);
    await vi.waitFor(
      async () => {
        expect(
          NodeFS.readFileSync(NodePath.join(ws, "members/main/instructions.md"), "utf8").trim(),
        ).toBe("final change");
        expect((await cp.appSourceWorkspace.getWorkspace(slug)).git.dirtyFileCount).toBe(0);
      },
      { timeout: 5000 },
    );
    expect(await cp.appSourceWorkspace.listWorkspaces()).toHaveLength(1);
    expect(cloud.uploadCalls).toHaveLength(0);
  });

  it("restores a Git tag without cloud access and retains the previous workspace", async () => {
    const cp = createTestControlPlane({ dataDir: createTempDir("git-restore-") });
    const svc = cp.appSourceWorkspace;
    const bot = createSampleLocalBot(cp);
    const slug = "local-version";
    const listingId = "listing_local-version";
    await svc.syncWorkspace(slug, { listingId, botIds: [bot.id], tagVersion: "1.0.0" });
    cp.gateway.upsertLocalBotStoreLink({
      role: "published",
      listingId,
      slug,
      botId: bot.id,
      version: "1.0.0",
      syncedAt: FIXED_NOW,
    });
    cp.updateBot(bot.id, { instructions: "second version" });
    await svc.syncWorkspace(slug);
    const restored = await svc.checkoutFromCloud({ listingId, slug, gitRef: "v1.0.0" });
    expect(cp.store.getBot(bot.id)?.instructions).toBe(bot.instructions);
    expect(restored.warnings.join(" ")).toContain("backed up");
    await expect(svc.checkoutFromCloud({ listingId, slug, gitRef: "--help" })).rejects.toThrow(
      /Git commit/,
    );
  });

  it("uses built-in Git for offline commits, status, tags and restore without a Git executable", async () => {
    const cp = createTestControlPlane({ dataDir: createTempDir("botvis-ws-nogit-") });
    const svc = new AppSourceWorkspaceService(cp, { gitAvailableOverride: false });
    const bot = createSampleLocalBot(cp, "NoGit Bot");
    const slug = "nogit-app";
    const listingId = "listing_nogit-app";
    cp.gateway.upsertLocalBotStoreLink({
      role: "published",
      listingId,
      slug,
      botId: bot.id,
      version: "1.0.0",
      syncedAt: FIXED_NOW,
    });
    const first = await svc.syncWorkspace(slug, {
      listingId,
      botIds: [bot.id],
      tagVersion: "1.0.0",
    });
    expect(first.workspace.git).toMatchObject({
      engine: "builtin",
      gitAvailable: true,
      initialized: true,
      branch: "main",
      headTag: "v1.0.0",
      dirtyFileCount: 0,
    });
    expect(first.committed).toBe(true);
    cp.updateBot(bot.id, { instructions: "second version" });
    const second = await svc.syncWorkspace(slug, { tagVersion: "1.1.0" });
    expect(second.commitHash).not.toBe(first.commitHash);
    const file = NodePath.join(svc.getWorkspaceDir(slug), "notes.md");
    NodeFS.writeFileSync(file, "unsaved");
    await expect(svc.checkoutFromCloud({ slug, listingId, gitRef: "v1.0.0" })).rejects.toThrow(
      /Uncommitted/,
    );
    NodeFS.unlinkSync(file);
    await svc.checkoutFromCloud({ slug, listingId, gitRef: "v1.0.0" });
    expect(cp.store.getBot(bot.id)?.instructions).toBe(bot.instructions);
    await svc.checkoutFromCloud({ slug, listingId, gitRef: second.commitHash!.slice(0, 9) });
    expect(cp.store.getBot(bot.id)?.instructions).toBe("second version");
    if (cp.appSourceWorkspace.detectGitAvailable()) {
      expect((await cp.appSourceWorkspace.getGitStatus(slug)).headCommit).toBe(
        (await svc.getGitStatus(slug)).headCommit?.slice(0, 7),
      );
    }
  });

  it("builds deterministic clean dual bundles strictly excluding blacklisted files and dirs", async () => {
    const dataDir = createTempDir("botvis-ws-bundle-");
    const cp = createTestControlPlane({ dataDir });
    const svc = new AppSourceWorkspaceService(cp);
    const bot = createSampleLocalBot(cp);
    await svc.syncWorkspace("clean-app", { botIds: [bot.id], tagVersion: "1.0.0" });

    const wsDir = svc.getWorkspaceDir("clean-app");
    const sysDir = NodePath.join(wsDir, "systems", "video-sys");
    NodeFS.mkdirSync(NodePath.join(sysDir, "repo", "src"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "repo", "node_modules", "leftpad"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "repo", ".data"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "repo", "target", "debug"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "dist", "src"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "dist", "tests"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(sysDir, "migrations"), { recursive: true });

    NodeFS.writeFileSync(
      NodePath.join(sysDir, "botvis-app.json"),
      JSON.stringify({ slug: "video-sys", name: "Video System" }),
    );
    NodeFS.writeFileSync(
      NodePath.join(sysDir, "migrations", "001_init.sql"),
      "CREATE TABLE items (id TEXT PRIMARY KEY);\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(sysDir, "repo", "src", "index.ts"),
      "export const ok = true;\n",
    );
    NodeFS.writeFileSync(NodePath.join(sysDir, "dist", "boot.mjs"), "console.log('ready');\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "dist", "app.test.js"), "test('skip', () => {});\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "dist", "src", "leak.ts"), "export const leak = 1;");
    NodeFS.writeFileSync(NodePath.join(sysDir, "dist", "tests", "t.js"), "export const t = 1;");

    // Plant dirty files that MUST be excluded from BOTH zips
    NodeFS.mkdirSync(NodePath.join(sysDir, "repo", ".env.d"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", ".env"), "API=123\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", ".env.d", "secret.txt"), "API=456\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "secret.pem"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "private.key"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "cache.sqlite"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "a.sqlite-wal"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "a.sqlite3-shm"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "debug.log"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", ".DS_Store"), "dummy\n");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "node_modules", "leftpad", "index.js"), "");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", ".data", "state.json"), "{}");
    NodeFS.writeFileSync(NodePath.join(sysDir, "repo", "target", "debug", "app"), "bin");
    NodeFS.writeFileSync(NodePath.join(sysDir, "dist", "a.sqlite3-wal"), "dummy\n");

    const build1 = svc.buildDualBundles("clean-app", "1.0.0");
    const build2 = svc.buildDualBundles("clean-app", "1.0.0");

    expect(build1.secretScanPassed).toBe(true);
    expect(build1.sourceSha256).toBe(build2.sourceSha256);
    expect(build1.releaseSha256).toBe(build2.releaseSha256);
    expect(build1.excludedCount).toBeGreaterThan(0);

    const sourcePaths = [...parseZipBuffer(build1.sourceZip).keys()];
    const releasePaths = [...parseZipBuffer(build1.releaseZip).keys()];

    expect(sourcePaths).toContain("systems/video-sys/repo/src/index.ts");
    expect(sourcePaths).toContain("systems/video-sys/migrations/001_init.sql");
    expect(sourcePaths.some((p) => p.includes("/dist/"))).toBe(false);

    expect(releasePaths).toContain("manifest.json");
    expect(releasePaths).toContain("build-manifest.json");
    expect(releasePaths).toContain("systems/video-sys/dist/boot.mjs");
    expect(releasePaths.some((p) => p.includes("/repo/"))).toBe(false);
    expect(releasePaths.some((p) => p.includes("/src/"))).toBe(false);
    expect(releasePaths.some((p) => p.includes("/tests/"))).toBe(false);
    expect(releasePaths.some((p) => p.endsWith(".test.js"))).toBe(false);

    for (const entry of [...sourcePaths, ...releasePaths]) {
      expect(entry).not.toMatch(
        /(?:^|\/)(?:\.git|node_modules|\.data|\.env\.d|target\/debug)(?:\/|$)/iu,
      );
      expect(entry).not.toMatch(
        /(?:\.env|\.pem|\.key|\.sqlite.*|\.db-(?:wal|shm|journal)|\.log|\.DS_Store)$/iu,
      );
    }
  });

  it("blocks upload on secret scanner findings with exact file and line numbers", async () => {
    const dataDir = createTempDir("botvis-ws-secret-");
    const cloud = createMockArtifactCloud("developer");
    const cp = createTestControlPlane({ dataDir, fetchImpl: cloud.mockFetch });
    await cp.gateway.connectPersonalApiKey("bv_dev_key");
    const svc = new AppSourceWorkspaceService(cp);
    const bot = createSampleLocalBot(cp);
    cp.vault.upsertSecret({
      key: "custom/service-token",
      label: "Service Token",
      value: "VaultSuperSecretValue_987654321",
      kind: "token",
      scope: "global",
      actor: "test",
    });

    await svc.syncWorkspace("secret-app", { botIds: [bot.id] });
    const wsDir = svc.getWorkspaceDir("secret-app");
    NodeFS.writeFileSync(
      NodePath.join(wsDir, "members", "main", "instructions.md"),
      [
        "line 1 ok",
        "line 2 sk-1234567890abcdefghijklmnop",
        "line 3 ghp_1234567890abcdefghij12345",
        "line 4 VaultSuperSecretValue_987654321",
        "line 5 path /Users/alice/private/project/",
      ].join("\n"),
    );

    const preview = svc.previewBundles("secret-app", "1.0.0");
    expect(preview.secretScanPassed).toBe(false);
    expect(preview.secretFindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: "members/main/instructions.md",
          line: 2,
          rule: "API_KEY_SK",
        }),
        expect.objectContaining({
          file: "members/main/instructions.md",
          line: 3,
          rule: "GITHUB_PAT",
        }),
        expect.objectContaining({
          file: "members/main/instructions.md",
          line: 4,
          rule: "VAULT_PLAINTEXT_SECRET",
        }),
        expect.objectContaining({
          file: "members/main/instructions.md",
          line: 5,
          rule: "LOCAL_ABS_PATH",
        }),
      ]),
    );

    await expect(
      svc.submitWithArtifacts(
        "secret-app",
        { version: "1.0.0" } as Parameters<typeof svc.submitWithArtifacts>[1],
        [bot.id],
        async () => {
          throw new Error("unexpected submit");
        },
      ),
    ).rejects.toThrow(/Uncommitted/);
    expect(cloud.uploadCalls).toHaveLength(0);
  });

  it("enforces zip size limit with top-5 largest files error message", async () => {
    const dataDir = createTempDir("botvis-ws-limit-");
    const cp = createTestControlPlane({ dataDir });
    const svc = new AppSourceWorkspaceService(cp, { maxSourceBytes: 128 });
    const bot = createSampleLocalBot(cp);
    await svc.syncWorkspace("huge-app", { botIds: [bot.id] });
    const wsDir = svc.getWorkspaceDir("huge-app");
    NodeFS.writeFileSync(
      NodePath.join(wsDir, "members", "main", "instructions.md"),
      NodeCrypto.randomBytes(512).toString("hex"),
    );
    expect(() => svc.buildDualBundles("huge-app", "1.0.0")).toThrow(/Top-5 largest files/u);
  });

  it.each([false, true])(
    "publishes, retries pending, and restores deleted Bot (built-in Git: %s)",
    async (builtin) => {
      const dataDir = createTempDir("botvis-ws-e2e-");
      const cloud = createMockArtifactCloud("developer");
      const cp = createTestControlPlane({ dataDir, fetchImpl: cloud.mockFetch });
      await cp.gateway.connectPersonalApiKey("bv_dev_key");
      const svc = new AppSourceWorkspaceService(cp, builtin ? { gitAvailableOverride: false } : {});
      (cp as unknown as { appSourceWorkspace: AppSourceWorkspaceService }).appSourceWorkspace = svc;

      const bot = createSampleLocalBot(cp, "影匠工作室");
      const prepared = await prepareStorePackDraft(cp, {
        mode: "publish",
        botIds: [bot.id],
        slug: "clipcraft-pro",
        category: "media",
        version: "1.0.0",
        supportedLocales: ["zh"],
        i18n: {
          zh: {
            name: "影匠",
            customRoleLabel: "视频工作室",
            description: "AI 全平台视频制作工具",
            overview: "支持脚本、封面安全区和定时巡检",
            highlights: ["一键生成脚本", "安全区校验", "定时巡检"],
            starterPrompts: ["帮我规划一条 60 秒产品视频"],
          },
        },
      });

      const original = bot.instructions;
      cp.updateBot(bot.id, { instructions: "sk-1234567890abcdefghijklmnop" });
      await expect(
        submitStorePack(cp, { draftId: prepared.draftId, mode: "publish" }),
      ).rejects.toThrow(/Secret scan/);
      expect(cloud.listings.size).toBe(0);
      cp.updateBot(bot.id, { instructions: original });
      // Simulate transient upload failure during submitStorePack
      cloud.setFailNextUpload(true);
      const submitRes = await submitStorePack(cp, { draftId: prepared.draftId, mode: "publish" });
      expect(submitRes.ok).toBe(true);
      expect(submitRes.artifactUpload?.ok).toBe(false);
      expect(submitRes.artifactUpload?.pendingRetry).toBe(true);

      const pendingWs = await svc.getWorkspace("clipcraft-pro");
      expect(pendingWs.git.headTag).toBe("v1.0.0");
      expect(pendingWs.pendingArtifactVersion).toBe("1.0.0");
      expect(pendingWs.lastArtifactError).toContain("Simulated transient network flap");

      // Retry pending upload succeeds and clears pendingArtifactVersion
      const ws = svc.getWorkspaceDir("clipcraft-pro");
      const edit = NodePath.join(ws, "members", "main", "instructions.md");
      NodeFS.writeFileSync(edit, "next version");
      const retried = await new AppSourceWorkspaceService(
        cp,
        builtin ? { gitAvailableOverride: false } : {},
      ).retryPendingArtifacts("clipcraft-pro");
      expect(retried.sourceSha256).toBe(submitRes.artifactUpload?.sourceSha256);
      await expect(svc.retryPendingArtifacts("clipcraft-pro")).rejects.toThrow(/no pending/);
      await expect(
        svc.checkoutFromCloud({ listingId: "listing_clipcraft-pro", slug: "clipcraft-pro" }),
      ).rejects.toThrow(/Uncommitted/);
      expect(NodeFS.readFileSync(edit, "utf8")).toBe("next version");
      expect(retried.ok).toBe(true);
      expect(retried.workspace.pendingArtifactVersion).toBeNull();
      expect(cloud.uploadCalls.filter((c) => c.kind === "source")).toHaveLength(1);
      expect(cloud.uploadCalls.filter((c) => c.kind === "release")).toHaveLength(1);

      // Verify listDeveloperAppVersions reports both artifacts available
      const versions = await svc.listDeveloperAppVersions("listing_clipcraft-pro");
      expect(versions.versions[0]?.artifacts.source.available).toBe(true);
      expect(versions.versions[0]?.artifacts.release.available).toBe(true);

      // Delete local Bot AND workspace completely to simulate new device / lost source
      cp.deleteBot(bot.id);
      NodeFS.rmSync(svc.getWorkspaceDir("clipcraft-pro"), { recursive: true, force: true });
      expect(cp.store.getBot(bot.id)).toBeNull();

      // Corrupt header SHA-256 check
      cloud.setCorruptNextDownloadHeader(true);
      await expect(
        svc.checkoutFromCloud({ listingId: "listing_clipcraft-pro", slug: "clipcraft-pro" }),
      ).rejects.toThrow(/SHA-256 mismatch/u);
      cloud.setCorruptNextDownloadHeader(false);

      // Restore from cloud
      const checkedOut = await svc.checkoutFromCloud({
        listingId: "listing_clipcraft-pro",
        slug: "clipcraft-pro",
      });
      expect(checkedOut.ok).toBe(true);
      expect(checkedOut.version).toBe("1.0.0");
      expect(checkedOut.restoredBotIds).toHaveLength(1);

      const restoredBot = cp.store.getBot(checkedOut.restoredBotIds[0]!);
      expect(restoredBot).toBeTruthy();
      expect(restoredBot?.protectionMode).toBe("local_share");
      expect(restoredBot?.instructions).toContain("edit crisp 4K short videos");
      const restoredSkills = cp.store.governance.listBotSkills(restoredBot!.id);
      expect(restoredSkills.some((s) => s.name === "cover-safe-zone")).toBe(true);
      const restoredScheds = cp.store.schedules.listSchedules(restoredBot!.id);
      expect(restoredScheds[0]?.enabled).toBe(false);
      const link = cp.gateway
        .getLocalBotStoreLinks()
        .find((l) => l.botId === restoredBot!.id && l.role === "published");
      expect(link?.listingId).toBe("listing_clipcraft-pro");
      expect(link?.slug).toBe("clipcraft-pro");

      // Relink test
      const anotherBot = createSampleLocalBot(cp, "Manual Relink Bot");
      const relinked = await svc.relinkLocalBots({
        listingId: "listing_clipcraft-pro",
        slug: "clipcraft-pro",
        botIds: [anotherBot.id],
      });
      expect(relinked.ok).toBe(true);
      expect(relinked.workspace.linkedBotIds).toContain(anotherBot.id);
      expect(
        cp.gateway
          .getLocalBotStoreLinks()
          .some(
            (l) =>
              l.botId === anotherBot.id && l.role === "published" && l.slug === "clipcraft-pro",
          ),
      ).toBe(true);
    },
  );

  it("rejects path traversal zip entries during checkoutFromCloud", async () => {
    const dataDir = createTempDir("botvis-ws-zipslip-");
    const cloud = createMockArtifactCloud("developer");
    const cp = createTestControlPlane({ dataDir, fetchImpl: cloud.mockFetch });
    await cp.gateway.connectPersonalApiKey("bv_dev_key");
    const svc = new AppSourceWorkspaceService(cp);

    const badZip = buildUnsafeZipWithRawName("../escape.txt", Buffer.from("pwned"));
    cloud.listings.set("listing_evil", {
      id: "listing_evil",
      slug: "evil",
      latestVersion: "1.0.0",
    });
    cloud.artifacts.set("listing_evil:1.0.0:source", {
      buffer: badZip,
      sha256: sha256Hex(badZip),
      fileCount: 1,
      includedSystems: [],
      uploadedAt: FIXED_NOW,
    });
    await expect(
      svc.checkoutFromCloud({ listingId: "listing_evil", slug: "evil" }),
    ).rejects.toThrow(/traversal/iu);

    const goodZip = createZipBuffer([
      { name: "botvis-app-workspace.json", data: Buffer.from("{}") },
    ]);
    expect(parseZipBuffer(goodZip).size).toBe(1);
  });

  it("skips pending artifact lock on HTTP 404 so subsequent version updates are not blocked", async () => {
    const dataDir = createTempDir("botvis-ws-404-");
    const cloud = createMockArtifactCloud("admin");
    const mockFetch404: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url);
      if (
        parsed.pathname.includes("/artifacts") &&
        (init?.method ?? "GET").toUpperCase() === "POST"
      ) {
        return new Response(JSON.stringify({ error: "Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (
        /^\/v1\/bot-store\/bots\/[^/]+$/u.test(parsed.pathname) &&
        (init?.method ?? "GET").toUpperCase() === "PUT"
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const slug = decodeURIComponent(parsed.pathname.split("/").pop()!);
        const existing = [...cloud.listings.values()].find((l) => l.slug === slug);
        const version = String(body.version ?? "1.0.1");
        const listingId = String(existing?.id ?? `listing_${slug}`);
        const updated: Record<string, unknown> = {
          ...(existing ?? { slug }),
          id: listingId,
          latestVersion: version,
          status: "published",
          reviewStatus: "approved",
          updatedAt: FIXED_NOW,
        };
        cloud.listings.set(listingId, updated);
        return new Response(
          JSON.stringify({
            listing: updated,
            version: { id: `ver_${slug}_${version}`, listingId, version, reviewStatus: "approved" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return cloud.mockFetch(input, init);
    };

    const cp = createTestControlPlane({ dataDir, fetchImpl: mockFetch404 });
    await cp.gateway.connectPersonalApiKey("bv_admin_key");
    const bot = cp.createBot({
      name: "ClipCraft",
      instructions: "Render videos cleanly.",
      description: "Video studio",
    });

    const draft1 = await prepareStorePackDraft(cp, {
      mode: "publish",
      botIds: [bot.id],
      slug: "clipcraft-404",
      version: "1.0.0",
      recommendedModelHint: "claude-sonnet-4-6",
      i18n: { zh: { name: "影匠", description: "视频制作" } },
    });
    const res1 = await submitStorePack(cp, { draftId: draft1.draftId, mode: "publish" });
    expect(res1.ok).toBe(true);
    expect(res1.artifactUpload?.ok).toBe(false);
    expect(res1.artifactUpload?.skipped).toBe(true);
    expect(res1.artifactUpload?.pendingRetry).toBe(false);

    const svc = new AppSourceWorkspaceService(cp);
    const ws1 = await svc.getWorkspace("clipcraft-404");
    expect(ws1.pendingArtifactVersion).toBeNull();

    // Even if a legacy workspace already had a 404 pendingArtifactVersion lock, next publish clears it and succeeds
    const wsDir = svc.getWorkspaceDir("clipcraft-404");
    const metaPath = NodePath.join(wsDir, "botvis-app-workspace.json");
    const legacyMeta = JSON.parse(NodeFS.readFileSync(metaPath, "utf8")) as Record<string, unknown>;
    legacyMeta.pendingArtifactVersion = "1.0.0";
    legacyMeta.lastArtifactError = "Failed to upload source artifact for v1.0.0 (HTTP 404)";
    NodeFS.writeFileSync(metaPath, JSON.stringify(legacyMeta, null, 2));

    const draft2 = await prepareStorePackDraft(cp, {
      mode: "update",
      cloudSlug: "clipcraft-404",
      botIds: [bot.id],
      version: "1.0.1",
      recommendedModelHint: "claude-sonnet-4-6",
      i18n: { zh: { name: "影匠", description: "视频制作升级" } },
    });
    const res2 = await submitStorePack(cp, {
      draftId: draft2.draftId,
      mode: "update",
      cloudSlug: "clipcraft-404",
    });
    expect(res2.ok).toBe(true);
    expect(res2.version.version).toBe("1.0.1");
    expect(res2.artifactUpload?.skipped).toBe(true);
    expect(res2.artifactUpload?.pendingRetry).toBe(false);
  });
});
