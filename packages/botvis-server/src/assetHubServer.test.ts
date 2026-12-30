// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { LocalAssetHubManager } from "./assetHubServer.ts";

const tempDirs: string[] = [];
const managers: LocalAssetHubManager[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const m of managers.splice(0)) {
    await m.stopHttpServer();
    m.close();
  }
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalAssetHubManager & PAH-compatible HTTP API", () => {
  it("checks both sides of a transfer and resolves linked fields from the saved schema", async () => {
    const mgr = new LocalAssetHubManager({
      botvisDataDir: makeTempDir("dh-access-"),
      disableHttpServer: true,
      defaultStorageDir: makeTempDir("dh-spaces-"),
    });
    managers.push(mgr);
    const run = mgr.executeData.bind(mgr);
    const source = { spaceId: "hub", tableId: "posts" };
    const target = { spaceId: "reports", tableId: "daily" };
    const botId = "analyst";
    run("create_space", { id: target.spaceId, name: "Reports" });
    for (const ref of [source, target]) {
      run("create_table", {
        ...ref,
        name: "Posts",
        fields: [
          { id: "name", name: "Name", type: "text", required: true },
          { id: "project", name: "Project", type: "project" },
        ],
      });
      run("set_grant", { ...ref, botId, access: "read" });
    }
    run("insert", { ...source, values: { name: "First" } });
    const plan = { source, target, confirm: true };
    expect(() => run("copy", plan, botId)).toThrow(/permission/);
    run("set_grant", { ...target, botId, access: "write" });
    expect(() => run("set_grant", { ...source, botId, access: "write" }, botId)).toThrow(/owner/);
    expect(() => run("copy", { target: source, source: target, confirm: true }, botId)).toThrow(
      /permission/,
    );
    const project = mgr.requireStore().createProject({ name: "Brand" });
    expect(() =>
      run(
        "insert",
        { ...target, fields: [], values: { name: "Test", project: project.id } },
        botId,
      ),
    ).toThrow(/permission/);
    const preview = () =>
      run("copy", { ...plan, confirm: false }, botId) as { written: number; planId: string };
    expect(preview()).toMatchObject({ written: 0 });
    expect(() => run("copy", plan, botId)).toThrow(/preview/i);
    expect(run("copy", { ...plan, planId: preview().planId }, botId)).toMatchObject({ written: 1 });
    expect(run("copy", { ...plan, planId: preview().planId }, botId)).toMatchObject({
      written: 0,
      counts: { unchanged: 1 },
    });
    expect(() => run("list_backups", target, botId)).toThrow(/permission/);
    expect(() =>
      run("import_rows", { ...target, rows: [{ name: "OK" }, {}], confirm: true }),
    ).toThrow(/invalid/i);
    expect(run("query", target)).toMatchObject({ total: 1 });
    expect(run("import_rows", { ...target, rows: [{ name: "OK" }], confirm: true })).toMatchObject({
      written: 1,
    });
    expect(run("query", target)).toMatchObject({ total: 2 });
    expect(run("query", source)).toMatchObject({ total: 1 });
  });
  it("serves PAH browser-extension endpoints, signed media with Range, and stops cleanly when disabled", async () => {
    const dataDir = makeTempDir("botvis-ah-mgr-data-");
    const storageDir = makeTempDir("botvis-ah-mgr-store-");

    const mgr = new LocalAssetHubManager({
      botvisDataDir: dataDir,
      disableHttpServer: true,
    });
    managers.push(mgr);

    await mgr.updateSettings({ customStorageDir: storageDir });
    // Enable live HTTP server on ephemeral port 0 with live mutation hook
    const mutatedEvents: string[] = [];
    const liveMgr = new LocalAssetHubManager({
      botvisDataDir: dataDir,
      disableHttpServer: false,
      initialPort: 0,
      onMutated: (eventName) => {
        mutatedEvents.push(eventName);
      },
    });
    managers.push(liveMgr);
    await liveMgr.startHttpServer();

    const status = liveMgr.getStatus();
    expect(status.enabled).toBe(true);
    expect(status.serverListening).toBe(true);
    expect(status.apiPort).toBeGreaterThan(0);

    const origin = status.localApiUrl;
    const token = status.apiToken;

    // 1. Health endpoint
    const healthRes = await fetch(`${origin}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { ok: boolean; service: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.service).toBe("botvis-local-asset-hub");

    // 2. Reject invalid bearer token
    const badAuthRes = await fetch(`${origin}/api/projects`, {
      headers: { Authorization: "Bearer wrong_token" },
    });
    expect(badAuthRes.status).toBe(401);

    const extensionRead = (credential: string) =>
      fetch(`${origin}/api/mcp`, {
        method: "POST",
        headers: {
          Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "Content-Type": "application/json",
          Authorization: `Bearer ${credential}`,
        },
        body: JSON.stringify({ tool: "list_content_packages", arguments: {} }),
      });
    expect((await extensionRead("invalid")).status).toBe(401);
    // 3. Create project, upload asset, submit package via /api/mcp (token mode)
    const mcpCall = async <T>(tool: string, args: Record<string, unknown>, useToken = true) => {
      const res = await fetch(`${origin}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(useToken ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ tool, arguments: args }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        ok: boolean;
        actor: { kind: string; role?: string };
        result: T;
      };
    };

    const projReply = await mcpCall<{ project: { id: string; name: string } }>("create_project", {
      name: "Demo Brand",
      project_type: "website",
    });
    expect(projReply.ok).toBe(true);
    expect(projReply.actor.kind).toBe("agent");
    expect(projReply.actor.role).toBe("admin");
    const projectId = projReply.result.project.id;

    // Loopback no-auth (cookie mode) works as user actor
    const listProjCookie = await mcpCall<{ projects: Array<{ id: string }> }>(
      "list_projects",
      { include_inactive: true },
      false,
    );
    expect(listProjCookie.actor.kind).toBe("user");
    expect(listProjCookie.result.projects.some((p) => p.id === projectId)).toBe(true);

    // Upload image asset
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const assetReply = await mcpCall<{ asset: { id: string; media_url: string } }>(
      "upload_small_asset",
      {
        project_id: projectId,
        title: "Cover Image",
        filename: "cover.png",
        mime_type: "image/png",
        content_base64: pngBytes.toString("base64"),
      },
    );
    const assetId = assetReply.result.asset.id;

    const dataCall = (action: string, input: Record<string, unknown>, auth = true) =>
      fetch(origin + "/api/data-hub", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(auth ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({ action, input }),
      });
    expect((await dataCall("list_spaces", {}, false)).status).toBe(401);
    const assets = await dataCall("query", { spaceId: "hub", tableId: "assets" });
    expect(await assets.json()).toMatchObject({
      rows: [{ id: assetId, values: { title: "Cover Image" } }],
    });
    const created = await dataCall("create_table", {
      spaceId: "hub",
      name: "Posts",
      fields: [{ id: "cover", type: "asset", name: "Cover" }],
    });
    const { table } = (await created.json()) as { table: { id: string } };
    const target = { spaceId: "hub", tableId: table.id };
    expect((await dataCall("insert", { ...target, values: { cover: assetId } })).status).toBe(200);
    expect(await (await dataCall("query", target)).json()).toMatchObject({
      rows: [{ values: { cover: assetId } }],
    });

    // Download signed media without auth headers + Range request
    const mediaRes = await fetch(`${origin}${assetReply.result.asset.media_url}`);
    expect(mediaRes.status).toBe(200);
    expect(Buffer.from(await mediaRes.arrayBuffer()).equals(pngBytes)).toBe(true);

    const rangeRes = await fetch(`${origin}${assetReply.result.asset.media_url}`, {
      headers: { Range: "bytes=0-3" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-3/${pngBytes.length}`);
    expect((await rangeRes.arrayBuffer()).byteLength).toBe(4);

    // Create content package
    const pkgReply = await mcpCall<{ package: { id: string; status: string } }>(
      "submit_content_package",
      {
        project_id: projectId,
        platform: "xiaohongshu",
        title: "测试笔记",
        body_text: "正文内容",
        hashtags: ["#测试"],
        status: "pending_review",
        attached_assets: [{ asset_id: assetId, role_in_package: "cover", sort_order: 0 }],
      },
    );
    const packageId = pkgReply.result.package.id;

    await mcpCall("list_content_packages", {});
    expect(liveMgr.getPublishingStatus().recentExtensionRead).toBe(false);
    expect((await extensionRead(token)).status).toBe(200);
    expect(liveMgr.getPublishingStatus().recentExtensionRead).toBe(true);
    expect(liveMgr.requireStore().listPackages({ package_id: packageId })).toHaveLength(1);
    expect(liveMgr.requireStore().listPackages({ package_id: "unknown" })).toHaveLength(0);
    // Review approve via /api/mcp (browser extension checks queued_task_id!)
    const reviewReply = await mcpCall<{
      package_id: string;
      status: string;
      queued_task_id?: string;
    }>("review_content_package", {
      package_id: packageId,
      decision: "approve",
      feedback: "OK",
    });
    expect(reviewReply.result.status).toBe("approved");
    expect(reviewReply.result.queued_task_id).toBeTruthy();

    // Detail via cookie-mode GET /api/reviews/:id
    const detailRes = await fetch(`${origin}/api/reviews/${encodeURIComponent(packageId)}`);
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      package: { id: string; status: string; attached_assets: Array<{ asset_id: string }> };
    };
    expect(detailJson.package.status).toBe("approved");
    expect(detailJson.package.attached_assets[0]?.asset_id).toBe(assetId);

    // Record publish via POST /api/publish-records (cookie mode: Xiaohongshu)
    const pubRes = await fetch(`${origin}/api/publish-records`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        package_id: packageId,
        platform: "xiaohongshu",
        status: "published",
        post_url: "https://www.xiaohongshu.com/explore/abc",
      }),
    });
    expect(pubRes.status).toBe(201);
    const pubXhs = ((await pubRes.json()) as { publish_record: { id: string } }).publish_record;

    // Record second platform via /api/mcp (token mode: WeChat Channels on same package!)
    const pubChannelsReply = await mcpCall<{ publish_record: { id: string; platform: string } }>(
      "create_publish_record",
      {
        package_id: packageId,
        platform: "wechat_channels",
        status: "published",
        post_url: "https://channels.weixin.qq.com/post/999",
      },
    );
    expect(pubChannelsReply.result.publish_record.platform).toBe("wechat_channels");

    // Browser extension filtering by wechat_channels finds this multi-platform package
    const channelsList = await mcpCall<{
      packages: Array<{ id: string; publish_records: Array<{ platform: string }> }>;
    }>("list_content_packages", { platform: "wechat_channels" });
    expect(channelsList.result.packages.some((p) => p.id === packageId)).toBe(true);
    expect(
      channelsList.result.packages
        .find((p) => p.id === packageId)
        ?.publish_records.map((r) => r.platform),
    ).toEqual(expect.arrayContaining(["xiaohongshu", "wechat_channels"]));

    // Withdraw one platform via /api/mcp delete_publish_record -> other platform stays published
    await mcpCall<{ deleted: boolean }>("delete_publish_record", {
      publish_record_id: pubXhs.id,
    });
    const afterOneWithdraw = await mcpCall<{
      package: { status: string };
      publish_records: Array<{ id: string; platform: string }>;
    }>("get_content_package_detail", { package_id: packageId });
    expect(afterOneWithdraw.result.package.status).toBe("published");
    expect(afterOneWithdraw.result.publish_records.map((r) => r.platform)).toEqual([
      "wechat_channels",
    ]);

    // Verify live mutation hook fired for SSE UI auto-refresh
    expect(mutatedEvents).toContain("asset_hub.publish_record_created");
    expect(mutatedEvents).toContain("asset_hub.mcp_mutated");

    await liveMgr.updateSettings({ customStorageDir: makeTempDir("botvis-ah-replacement-") });
    expect(liveMgr.getPublishingStatus().recentExtensionRead).toBe(false);
    expect((await extensionRead(token)).status).toBe(200);
    expect(liveMgr.getPublishingStatus().recentExtensionRead).toBe(true);
    // Disable Data Hub -> server stops & requireStore throws
    const disabledStatus = await liveMgr.updateSettings({ enabled: false });
    expect(liveMgr.getPublishingStatus().recentExtensionRead).toBe(false);
    expect(disabledStatus.enabled).toBe(false);
    expect(disabledStatus.serverListening).toBe(false);
    expect(() => liveMgr.requireStore()).toThrow(/disabled/i);

    await expect(fetch(`${origin}/api/health`)).rejects.toThrow();
  });
});
