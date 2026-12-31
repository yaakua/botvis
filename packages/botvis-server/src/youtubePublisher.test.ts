// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { LocalAssetHubStore } from "@botvis/execution";
import { YouTubeOfficialPublisher } from "./youtubePublisher.ts";

const tempDirs: string[] = [];
const stores: LocalAssetHubStore[] = [];

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-yt-test-"));
  tempDirs.push(dir);
  const store = new LocalAssetHubStore(dir);
  stores.push(store);
  const project = store.createProject({ name: "YT Test" });
  const asset = store.saveAsset({
    project_id: project.id,
    title: "video.mp4",
    original_filename: "video.mp4",
    media_type: "video",
    mime_type: "video/mp4",
    content_buffer: Buffer.from("fake-mp4-stream"),
  });
  const pkg = store.createPackage({
    project_id: project.id,
    platform: "youtube",
    title: "Demo <Video>",
    body_text: "Description",
    hashtags: ["demo"],
    status: "pending_review",
    attached_assets: [{ asset_id: asset.id, role_in_package: "primary_media", sort_order: 0 }],
  });
  const secrets: Record<string, string> = {
    "youtube/oauth-client-id": "cid",
    "youtube/oauth-client-secret": "csec",
    "youtube/refresh-token": "rtok",
    "youtube/oauth-audit-status": "approved",
  };
  return { store, project, pkg, secrets };
}

describe("YouTubeOfficialPublisher", () => {
  it("stays closed by default and executes mock scheduled upload, verify, cancel, and unknown_result guard when enabled", async () => {
    const { store, project, pkg, secrets } = setup();
    let insertCalls = 0;
    let deletedVideoId: string | null = null;
    let failPut = false;

    const publisher = new YouTubeOfficialPublisher({
      secretReader: { getSecretValue: (k) => secrets[k] ?? null },
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.endsWith("/token")) {
          return Response.json({ access_token: "mock-access-token" });
        }
        if (u.includes("uploadType=resumable")) {
          insertCalls += 1;
          return new Response(null, {
            status: 200,
            headers: { Location: "https://mock-upload.local/session/1" },
          });
        }
        if (u === "https://mock-upload.local/session/1") {
          if (failPut) throw new Error("network reset mid-upload");
          return Response.json({ id: "ytVid999" });
        }
        if (u.includes("/videos?part=status,snippet") && init?.method === "GET") {
          return Response.json({
            items: [
              {
                id: "ytVid999",
                status: {
                  privacyStatus: "private",
                  publishAt: "2027-01-05T12:00:00.000Z",
                  uploadStatus: "processed",
                },
              },
            ],
          });
        }
        if (u.includes("/videos?id=ytVid999") && init?.method === "DELETE") {
          deletedVideoId = "ytVid999";
          return new Response(null, { status: 204 });
        }
        return new Response("unexpected", { status: 500 });
      },
    });

    // Default closed gate
    expect(publisher.checkReadiness(store).ready_for_auto_submit).toBe(false);
    const plan = store.distribution.savePlan({
      project_id: project.id,
      targets: [
        {
          package_id: pkg.id,
          platform: "youtube",
          mode: "auto_submit",
          scheduled_at_utc: "2027-01-05T12:00:00.000Z",
          timezone: "UTC",
        },
      ],
    });
    const tId = plan.targets[0]!.id;
    await expect(publisher.executeAutoSubmit(store, tId)).rejects.toThrow(/disabled/i);

    // Enable YouTube autoSubmit flag + submit auth
    store.distribution.updateFlags({ youtube: { autoSubmit: true } });
    store.distribution.issueAuthorization({
      plan_id: plan.id,
      target_ids: [tId],
      scope: "submit",
      granted_by: "user",
      interaction_proof: "yt-submit-proof",
    });

    const scheduled = await publisher.executeAutoSubmit(store, tId);
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.receipt_post_id).toBe("ytVid999");
    expect(scheduled.platform_actual_schedule).toBe("2027-01-05T12:00:00.000Z");
    expect(insertCalls).toBe(1);

    // Verify & cancel
    const verified = await publisher.verifyOrCancelSchedule(store, tId, "verify");
    expect(verified.remote).toMatchObject({ post_id: "ytVid999" });
    const cancelled = await publisher.verifyOrCancelSchedule(store, tId, "cancel");
    expect(cancelled.target.status).toBe("cancelled");
    expect(deletedVideoId).toBe("ytVid999");

    // Mid-upload drop marks unknown_result and prevents duplicate upload
    const plan2 = store.distribution.savePlan({
      project_id: project.id,
      targets: [{ package_id: pkg.id, platform: "youtube", mode: "auto_submit" }],
    });
    const t2 = plan2.targets[0]!.id;
    store.distribution.issueAuthorization({
      plan_id: plan2.id,
      target_ids: [t2],
      scope: "submit",
      granted_by: "user",
      interaction_proof: "yt-submit-proof-2",
    });
    failPut = true;
    const unknown = await publisher.executeAutoSubmit(store, t2);
    expect(unknown.status).toBe("unknown_result");
    expect(unknown.unknown_result_flag).toBe(true);
    await expect(publisher.executeAutoSubmit(store, t2)).rejects.toThrow(/unknown_result/i);
    expect(insertCalls).toBe(2);
  });
});
