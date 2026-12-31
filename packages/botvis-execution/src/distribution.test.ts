// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { DISTRIBUTION_PROTOCOL_VERSION } from "@botvis/contracts";
import { LocalAssetHubStore } from "./asset-hub-store.ts";

const tempDirs: string[] = [];
const stores: LocalAssetHubStore[] = [];

function makeStore() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dist-test-"));
  tempDirs.push(dir);
  const store = new LocalAssetHubStore(dir);
  stores.push(store);
  return { dir, store };
}

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

function seedVideoPackage(
  store: LocalAssetHubStore,
  projectId: string,
  platform: string,
  title: string,
  extraMeta?: Record<string, unknown>,
) {
  const asset = store.saveAsset({
    project_id: projectId,
    title: "demo.mp4",
    original_filename: "demo.mp4",
    media_type: "video",
    mime_type: "video/mp4",
    content_buffer: Buffer.from("fake-video-content-0123456789abcdef"),
  });
  const cover = store.saveAsset({
    project_id: projectId,
    title: "cover.jpg",
    original_filename: "cover.jpg",
    media_type: "image",
    mime_type: "image/jpeg",
    content_buffer: Buffer.from("fake-cover-bytes-0123456789"),
  });
  const pkg = store.createPackage({
    project_id: projectId,
    platform,
    title,
    body_text: `Body for ${platform}`,
    hashtags: ["AI", "效率"],
    status: "pending_review",
    platform_meta: extraMeta,
    attached_assets: [
      { asset_id: asset.id, role_in_package: "primary_media", sort_order: 0 },
      { asset_id: cover.id, role_in_package: "cover", sort_order: 1 },
    ],
  });
  return { asset, cover, pkg };
}

describe("DistributionStore (V1.1 + V1.2 + V1.3)", () => {
  it("migrates legacy asset-hub.db without losing existing publish records and deduplicates idempotently", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-dist-legacy-"));
    tempDirs.push(dir);
    const dbPath = NodePath.join(dir, "asset-hub.db");
    const legacy = new NodeSqlite.DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE ah_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE ah_projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        project_type TEXT NOT NULL DEFAULT 'other', category TEXT, description TEXT, logo_url TEXT,
        botvis_project_id TEXT, brand_spec TEXT NOT NULL DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE ah_platforms (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, english_name TEXT,
        region TEXT NOT NULL DEFAULT 'global', category TEXT NOT NULL DEFAULT 'other', website_url TEXT,
        max_title_length INTEGER, max_body_length INTEGER, is_active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 100
      );
      CREATE TABLE ah_assets (
        id TEXT PRIMARY KEY, project_id TEXT, scope TEXT NOT NULL DEFAULT 'project', title TEXT NOT NULL,
        description TEXT, asset_category TEXT NOT NULL DEFAULT 'general', production_role TEXT NOT NULL DEFAULT 'general',
        media_type TEXT NOT NULL DEFAULT 'document', mime_type TEXT, r2_key TEXT NOT NULL UNIQUE, thumbnail_r2_key TEXT,
        original_filename TEXT, file_size_bytes INTEGER NOT NULL DEFAULT 0, width INTEGER, height INTEGER,
        duration_sec REAL, aspect_ratio TEXT, tags TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'approved',
        is_reusable INTEGER NOT NULL DEFAULT 1, is_public_shared INTEGER NOT NULL DEFAULT 0,
        origin_type TEXT NOT NULL DEFAULT 'human_upload', metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE ah_content_packages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, proposal_id TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
        platform TEXT NOT NULL, target_platforms TEXT NOT NULL DEFAULT '[]', title TEXT, body_text TEXT NOT NULL DEFAULT '',
        first_comment TEXT, hashtags TEXT NOT NULL DEFAULT '[]', platform_meta TEXT NOT NULL DEFAULT '{}',
        generation_cost_usd REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending_review',
        review_feedback TEXT, reviewed_at TEXT, created_by_agent_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE ah_package_assets (
        package_id TEXT NOT NULL, asset_id TEXT NOT NULL, role_in_package TEXT NOT NULL DEFAULT 'primary_media',
        sort_order INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (package_id, asset_id)
      );
      CREATE TABLE ah_publish_records (
        id TEXT PRIMARY KEY, package_id TEXT NOT NULL, account_id TEXT, account_handle TEXT,
        account_display_name TEXT, platform TEXT NOT NULL, external_post_id TEXT, post_url TEXT,
        status TEXT NOT NULL DEFAULT 'published', error_message TEXT, published_at TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO ah_projects (id, name, slug, created_at, updated_at) VALUES ('p1', 'Legacy', 'legacy', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO ah_content_packages (id, project_id, platform, title, body_text, status, created_at, updated_at)
        VALUES ('pkg1', 'p1', 'douyin', 'Old Video', 'Legacy body', 'approved', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO ah_publish_records (id, package_id, platform, status, published_at, created_at)
        VALUES ('pub1', 'pkg1', 'douyin', 'published', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    `);
    legacy.close();

    const migrated = new LocalAssetHubStore(dir);
    stores.push(migrated);
    expect(migrated.listProjects().map((p) => p.id)).toContain("p1");
    expect(migrated.getPackage("pkg1")?.publish_records).toHaveLength(1);
    const r1 = migrated.createPublishRecord({
      package_id: "pkg1",
      platform: "youtube",
      external_post_id: "yt123",
      idempotency_key: "dist:target-1",
    });
    const r2 = migrated.createPublishRecord({
      package_id: "pkg1",
      platform: "youtube",
      external_post_id: "yt123",
      idempotency_key: "dist:target-1",
    });
    expect(r2.id).toBe(r1.id);
    expect(migrated.getPackage("pkg1")?.publish_records).toHaveLength(2);
  });

  it("enforces T01–T04 invariants: idempotency, external queue isolation, snapshot digest auth invalidation, single-winner claim & unknown_result recovery", () => {
    const { store } = makeStore();
    const project = store.createProject({ name: "ClipCraft Test" });
    const dy = seedVideoPackage(store, project.id, "douyin", "抖音演示短片");
    const yt = seedVideoPackage(store, project.id, "youtube", "YouTube Demo Video");
    const ext = seedVideoPackage(store, project.id, "xiaohongshu", "External Queue", {
      external_queue_owner: "pah_web",
    });

    // External queue isolation
    const pfExt = store.distribution.preflight({
      project_id: project.id,
      targets: [{ package_id: ext.pkg.id, platform: "xiaohongshu" }],
    });
    expect(pfExt.ok).toBe(false);
    expect(pfExt.targets[0]?.external_queue_conflict).toBe(true);
    expect(() =>
      store.distribution.savePlan({
        project_id: project.id,
        targets: [{ package_id: ext.pkg.id, platform: "xiaohongshu" }],
      }),
    ).toThrow(/external queue/i);

    // Cross-hub rejected
    expect(() =>
      store.distribution.savePlan({
        project_id: project.id,
        source_hub: "remote_pah",
        targets: [{ package_id: dy.pkg.id, platform: "douyin" }],
      }),
    ).toThrow(/cross-hub/i);

    // Idempotent plan creation by request_key + does not mutate package status!
    const plan1 = store.distribution.savePlan({
      project_id: project.id,
      request_key: "req-idem-1",
      title: "Launch Plan",
      targets: [
        { package_id: dy.pkg.id, platform: "douyin", account_id: "dy_1", selected: true },
        { package_id: yt.pkg.id, platform: "youtube", account_id: "yt_1", selected: false },
      ],
    });
    const plan2 = store.distribution.savePlan({
      project_id: project.id,
      request_key: "req-idem-1",
      title: "Launch Plan",
      targets: [
        { package_id: dy.pkg.id, platform: "douyin", account_id: "dy_1", selected: true },
        { package_id: yt.pkg.id, platform: "youtube", account_id: "yt_1", selected: false },
      ],
    });
    expect(plan2.id).toBe(plan1.id);
    expect(plan1.targets).toHaveLength(2);
    expect(store.getPackage(dy.pkg.id)?.status).toBe("pending_review");

    // Unselected target cannot be authorized
    const selectedTarget = plan1.targets.find((t) => t.platform === "douyin")!;
    const unselectedTarget = plan1.targets.find((t) => t.platform === "youtube")!;
    expect(() =>
      store.distribution.issueAuthorization({
        plan_id: plan1.id,
        target_ids: [unselectedTarget.id],
        scope: "upload",
        granted_by: "user",
        interaction_proof: "confirm-btn-1",
      }),
    ).toThrow(/not selected/i);

    // Authorize selected target
    const auth = store.distribution.issueAuthorization({
      plan_id: plan1.id,
      target_ids: [selectedTarget.id],
      scope: "upload",
      granted_by: "user",
      interaction_proof: "confirm-btn-1",
    });
    expect(auth.scope).toBe("upload");

    // Editing package invalidates authorization on snapshot check
    store.updatePackage(dy.pkg.id, { title: "抖音改版标题" });
    expect(() =>
      store.distribution.issueAuthorization({
        plan_id: plan1.id,
        target_ids: [selectedTarget.id],
        scope: "upload",
        granted_by: "user",
        interaction_proof: "confirm-btn-2",
      }),
    ).toThrow(/content has changed/i);

    // Re-save plan and re-authorize
    const updatedPlan = store.distribution.savePlan({
      plan_id: plan1.id,
      project_id: project.id,
      request_key: "req-idem-1",
      targets: [
        {
          target_id: selectedTarget.id,
          package_id: dy.pkg.id,
          platform: "douyin",
          account_id: "dy_1",
          selected: true,
        },
      ],
    });
    const refreshed = updatedPlan.targets.find((t) => t.id === selectedTarget.id)!;
    store.distribution.issueAuthorization({
      plan_id: plan1.id,
      target_ids: [refreshed.id],
      scope: "upload",
      granted_by: "user",
      interaction_proof: "confirm-btn-3",
    });

    // Two paired executors race to claim -> strictly 1 winner!
    const exec1 = store.distribution.registerExecutorHandshake({
      protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
      browser_instance: "chrome-1",
      supported_platforms: ["douyin"],
    });
    const exec2 = store.distribution.registerExecutorHandshake({
      protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
      browser_instance: "chrome-2",
      supported_platforms: ["douyin"],
    });
    const claim1 = store.distribution.claimNextTarget(exec1.executor_id);
    const claim2 = store.distribution.claimNextTarget(exec2.executor_id);
    expect(claim1).not.toBeNull();
    expect(claim2).toBeNull();

    // Mark external_action_starting (WAL) then simulate release/crash -> unknown_result!
    store.distribution.reportProgress(exec1.executor_id, {
      target_id: claim1!.target.id,
      lease_token: claim1!.lease_token,
      stage: "filling_check",
      external_action_starting: true,
    });
    const released = store.distribution.releaseTarget(
      exec1.executor_id,
      claim1!.target.id,
      claim1!.lease_token,
      "simulated disconnect",
    );
    expect(released.status).toBe("unknown_result");
    expect(released.unknown_result_flag).toBe(true);

    // Retry blocked while unknown_result
    expect(() =>
      store.distribution.control({ action: "retry_target", target_id: released.id }),
    ).toThrow(/unknown_result/i);

    // Reconcile as confirmed_not_uploaded clears flag
    const rec = store.distribution.control({
      action: "reconcile_unknown",
      target_id: released.id,
      outcome: "confirmed_not_uploaded",
    }) as { target: { status: string; unknown_result_flag: boolean } };
    expect(rec.target.unknown_result_flag).toBe(false);
    expect(rec.target.status).toBe("paused_user");
  });

  it("enforces T05, T10, T11: account mismatch, missed schedule expiry, domestic autoSubmit lock, null-vs-0 metrics, stale & revoke", () => {
    const { store } = makeStore();
    const projA = store.createProject({ name: "ProjA" });
    const projB = store.createProject({ name: "ProjB" });
    const dy = seedVideoPackage(store, projA.id, "douyin", "Short Title");

    // Domestic autoSubmit locked off
    expect(() => store.distribution.updateFlags({ douyin: { autoSubmit: true } })).toThrow(
      /locked off/i,
    );

    // Past schedule expires without auto-claim
    const pastIso = "2020-01-01T00:00:00.000Z";
    const plan = store.distribution.savePlan({
      project_id: projA.id,
      targets: [
        {
          package_id: dy.pkg.id,
          platform: "douyin",
          account_id: "dy_expected",
          scheduled_at_utc: pastIso,
          timezone: "Asia/Shanghai",
        },
      ],
    });
    const tId = plan.targets[0]!.id;
    store.distribution.issueAuthorization({
      plan_id: plan.id,
      target_ids: [tId],
      scope: "upload",
      granted_by: "user",
      interaction_proof: "proof-sched-1",
    });
    const exec = store.distribution.registerExecutorHandshake({
      protocol_version: DISTRIBUTION_PROTOCOL_VERSION,
      browser_instance: "chrome-sched",
      supported_platforms: ["douyin"],
    });
    expect(store.distribution.claimNextTarget(exec.executor_id)).toBeNull();
    expect(store.distribution.getTarget(tId)?.status).toBe("expired_missed_schedule");

    // Account mismatch pause
    store.distribution.control({ action: "confirm_immediate", target_id: tId });
    store.distribution.issueAuthorization({
      plan_id: plan.id,
      target_ids: [tId],
      scope: "upload",
      granted_by: "user",
      interaction_proof: "proof-sched-2",
    });
    const claimed = store.distribution.claimNextTarget(exec.executor_id)!;
    const mismatch = store.distribution.reportReceipt(exec.executor_id, {
      target_id: claimed.target.id,
      lease_token: claimed.lease_token,
      outcome: "awaiting_manual_submit",
      account_detected: { account_id: "dy_wrong" },
    });
    expect(mismatch.status).toBe("paused_account_mismatch");

    // V1.3 Analytics: grant, null vs 0, stale on failure, revoke, project isolation
    const grant = store.distribution.grantAnalytics({ project_id: projA.id, platform: "douyin" });
    const snap = store.distribution.recordMetricSnapshot({
      project_id: projA.id,
      platform: "douyin",
      external_post_id: "post_1",
      title: "Winner Video",
      metric_date: "2026-12-30",
      window_type: "cumulative",
      views: 0,
      likes: null,
      comments: 12,
    });
    expect(snap.views).toBe(0);
    expect(snap.likes).toBeNull();
    expect(snap.is_stale).toBe(false);

    // Collection failure keeps last good value & marks stale
    const stale = store.distribution.recordMetricSnapshot({
      project_id: projA.id,
      platform: "douyin",
      external_post_id: "post_1",
      metric_date: "2026-12-30",
      window_type: "cumulative",
      collection_failed: true,
      error_message: "rate limited",
    });
    expect(stale.is_stale).toBe(true);
    expect(stale.comments).toBe(12);
    expect(stale.likes).toBeNull();

    // Digest includes low-sample caveat and never auto-creates publish tasks
    const digest = store.distribution.generateOperationsDigest(projA.id, 7);
    expect(digest.auto_creates_publish_tasks).toBe(false);
    expect(digest.by_platform[0]?.low_sample_caveat).toContain("样本量偏少");
    expect(store.distribution.queryMetrics({ project_id: projB.id })).toHaveLength(0);

    // Revoking stops new collection immediately
    expect(store.distribution.revokeAnalyticsGrant(grant.id)).toBe(true);
    expect(() =>
      store.distribution.recordMetricSnapshot({
        project_id: projA.id,
        platform: "douyin",
        external_post_id: "post_2",
        metric_date: "2026-12-31",
        views: 100,
      }),
    ).toThrow(/no active analytics_read grant/i);
  });
});
