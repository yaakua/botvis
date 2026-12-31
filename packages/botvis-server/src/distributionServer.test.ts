// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { DISTRIBUTION_PROTOCOL_VERSION } from "@botvis/contracts";
import { LocalAssetHubManager } from "./assetHubServer.ts";

const tempDirs: string[] = [];
const managers: LocalAssetHubManager[] = [];

afterEach(async () => {
  for (const m of managers.splice(0)) {
    await m.stopHttpServer();
    m.close();
  }
  for (const d of tempDirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("Distribution HTTP Protocol & Auth Isolation", () => {
  it("enforces independent auth, protocol version check, scoped target-assets, and legacy /api/mcp compatibility", async () => {
    const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dist-http-data-"));
    const storageDir = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "botvis-dist-http-store-"),
    );
    tempDirs.push(dataDir, storageDir);

    const mgr = new LocalAssetHubManager({
      botvisDataDir: dataDir,
      disableHttpServer: false,
      initialPort: 0,
    });
    managers.push(mgr);
    await mgr.updateSettings({ customStorageDir: storageDir, allowLocalNoAuth: true });
    await mgr.startHttpServer();

    const status = mgr.getStatus();
    const origin = status.localApiUrl;
    const store = mgr.requireStore();

    // Health exposes distribution protocol
    const health = (await (await fetch(`${origin}/api/health`)).json()) as Record<string, unknown>;
    expect(health.distribution_protocol).toBe(DISTRIBUTION_PROTOCOL_VERSION);

    // Unauthenticated loopback rejected on executor handshake & claim (does NOT inherit allowLocalNoAuth!)
    expect(
      (
        await fetch(`${origin}/api/distribution/executors/handshake`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
            browser_instance: "x",
          }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${origin}/api/distribution/executors/claim`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(401);

    // Protocol version mismatch returns 409
    const code1 = store.distribution.createPairingCode();
    const mismatchRes = await fetch(`${origin}/api/distribution/executors/handshake`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Botvis-Pairing-Code": code1.pairing_code,
      },
      body: JSON.stringify({
        protocol_version: "dist-v999",
        browser_instance: "chrome-bad",
      }),
    });
    expect(mismatchRes.status).toBe(409);

    // Valid pairing code handshake succeeds (and code is single-use!)
    const code2 = store.distribution.createPairingCode();
    const hsRes = await fetch(`${origin}/api/distribution/executors/handshake`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Botvis-Pairing-Code": code2.pairing_code,
      },
      body: JSON.stringify({
        protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
        browser_instance: "chrome-ok",
        extension_version: "1.18.0",
        supported_platforms: ["douyin", "youtube"],
      }),
    });
    expect(hsRes.status).toBe(201);
    const hs = (await hsRes.json()) as { executor_id: string; executor_token: string };
    expect(hs.executor_token).toMatch(/^bvex_/);

    // Reusing one-time pairing code fails with 401
    expect(
      (
        await fetch(`${origin}/api/distribution/executors/handshake`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Botvis-Pairing-Code": code2.pairing_code,
          },
          body: JSON.stringify({
            protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
            browser_instance: "reuse",
          }),
        })
      ).status,
    ).toBe(401);

    // Legacy 1.17.1 /api/mcp still works
    const legacyRes = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "list_projects", arguments: {} }),
    });
    expect(legacyRes.status).toBe(200);

    // Create project, video package, plan, and upload auth
    const project = store.createProject({ name: "HTTP Dist Test" });
    const video = store.saveAsset({
      project_id: project.id,
      title: "clip.mp4",
      original_filename: "clip.mp4",
      media_type: "video",
      mime_type: "video/mp4",
      content_buffer: Buffer.from("mp4-bytes-test-123456"),
    });
    const pkg = store.createPackage({
      project_id: project.id,
      platform: "douyin",
      title: "Test Clip",
      body_text: "Hello world",
      status: "pending_review",
      attached_assets: [{ asset_id: video.id, role_in_package: "primary_media", sort_order: 0 }],
    });
    const plan = store.distribution.savePlan({
      project_id: project.id,
      targets: [{ package_id: pkg.id, platform: "douyin" }],
    });
    const targetId = plan.targets[0]!.id;
    store.distribution.issueAuthorization({
      plan_id: plan.id,
      target_ids: [targetId],
      scope: "upload",
      granted_by: "user",
      interaction_proof: "ui-confirm-http",
    });

    const claimRes = await fetch(`${origin}/api/distribution/executors/claim`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${hs.executor_token}`,
      },
      body: JSON.stringify({ platforms: ["douyin"] }),
    });
    const claimJson = (await claimRes.json()) as {
      claimed: { target: { id: string }; lease_token: string; state_version: number };
    };
    expect(claimJson.claimed.target.id).toBe(targetId);

    // Scoped target-assets rejects wrong lease token with 403
    expect(
      (
        await fetch(`${origin}/api/distribution/executors/target-assets/${targetId}`, {
          headers: {
            Authorization: `Bearer ${hs.executor_token}`,
            "X-Botvis-Lease-Token": "wrong-lease",
          },
        })
      ).status,
    ).toBe(403);

    // Correct lease returns signed media url + sha256
    const assetsRes = await fetch(
      `${origin}/api/distribution/executors/target-assets/${targetId}`,
      {
        headers: {
          Authorization: `Bearer ${hs.executor_token}`,
          "X-Botvis-Lease-Token": claimJson.claimed.lease_token,
        },
      },
    );
    expect(assetsRes.status).toBe(200);
    const assetsJson = (await assetsRes.json()) as {
      assets: Array<{ sha256: string; download_url: string }>;
    };
    expect(assetsJson.assets).toHaveLength(1);
    expect(assetsJson.assets[0]!.sha256).toHaveLength(64);

    // Receipt awaiting_manual_submit does NOT create publish record
    const receiptRes = await fetch(`${origin}/api/distribution/executors/receipt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${hs.executor_token}`,
      },
      body: JSON.stringify({
        target_id: targetId,
        lease_token: claimJson.claimed.lease_token,
        expected_state_version: claimJson.claimed.state_version,
        outcome: "awaiting_manual_submit",
        readback: { title: { status: "verified", actual: "Test Clip" } },
      }),
    });
    expect(receiptRes.status).toBe(200);
    expect(store.getPackage(pkg.id)?.publish_records).toHaveLength(0);

    // Confirm events contain zero raw tokens
    const eventsText = JSON.stringify(store.distribution.listEvents({ plan_id: plan.id }));
    expect(eventsText).not.toContain(hs.executor_token);
    expect(eventsText).not.toContain(status.apiToken);
  });
});
