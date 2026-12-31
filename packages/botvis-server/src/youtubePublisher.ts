// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off
import * as NodeFS from "node:fs";
import type { DistributionTarget } from "@botvis/contracts";
import type { LocalAssetHubStore } from "@botvis/execution";

export interface SecretReader {
  getSecretValue(key: string): string | null;
}

export interface YouTubeOfficialPublisherOptions {
  readonly secretReader: SecretReader;
  readonly oauthBaseUrl?: string | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly uploadBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface YouTubeReadinessReport {
  readonly oauth_configured: boolean;
  readonly missing_secret_keys: ReadonlyArray<string>;
  readonly audit_status: string;
  readonly auto_submit_flag: boolean;
  readonly ready_for_auto_submit: boolean;
  readonly reason: string;
}

export interface YouTubeVerifyResult {
  readonly post_id: string;
  readonly privacy_status: string | null;
  readonly publish_at: string | null;
  readonly upload_status: string | null;
  readonly post_url: string;
}

const REQUIRED_KEYS = [
  "youtube/oauth-client-id",
  "youtube/oauth-client-secret",
  "youtube/refresh-token",
] as const;

export class YouTubeOfficialPublisher {
  private readonly secretReader: SecretReader;
  private readonly oauthBaseUrl: string;
  private readonly apiBaseUrl: string;
  private readonly uploadBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: YouTubeOfficialPublisherOptions) {
    this.secretReader = options.secretReader;
    this.oauthBaseUrl = (options.oauthBaseUrl ?? "https://oauth2.googleapis.com").replace(
      /\/$/,
      "",
    );
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://www.googleapis.com/youtube/v3").replace(
      /\/$/,
      "",
    );
    this.uploadBaseUrl = (
      options.uploadBaseUrl ?? "https://www.googleapis.com/upload/youtube/v3"
    ).replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  checkReadiness(store: LocalAssetHubStore): YouTubeReadinessReport {
    const missing: string[] = [];
    for (const key of REQUIRED_KEYS) {
      const val = this.secretReader.getSecretValue(key);
      if (!val || !val.trim()) missing.push(key);
    }
    const auditStatus =
      this.secretReader.getSecretValue("youtube/oauth-audit-status")?.trim() || "unverified";
    const flags = store.distribution.getFlags();
    const flagEnabled = Boolean(flags.youtube?.autoSubmit);
    const oauthConfigured = missing.length === 0;
    const ready = flagEnabled && oauthConfigured;
    let reason = "Ready for gated YouTube official API auto-submit.";
    if (!flagEnabled) {
      reason =
        "YouTube official API auto-submit is disabled by feature flag (default OFF until OAuth audit & test channel sign-off).";
    } else if (!oauthConfigured) {
      reason = `Missing Secret Vault credentials: ${missing.join(", ")}.`;
    }
    return {
      oauth_configured: oauthConfigured,
      missing_secret_keys: missing,
      audit_status: auditStatus,
      auto_submit_flag: flagEnabled,
      ready_for_auto_submit: ready,
      reason,
    };
  }

  private async fetchAccessToken(): Promise<string> {
    const clientId = this.secretReader.getSecretValue("youtube/oauth-client-id");
    const clientSecret = this.secretReader.getSecretValue("youtube/oauth-client-secret");
    const refreshToken = this.secretReader.getSecretValue("youtube/refresh-token");
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error("Missing YouTube OAuth credentials in Botvis Secret Vault.");
    }
    const res = await this.fetchImpl(`${this.oauthBaseUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });
    if (!res.ok) {
      throw new Error(`YouTube OAuth token refresh failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) {
      throw new Error("YouTube OAuth token response did not include access_token.");
    }
    return data.access_token;
  }

  async executeAutoSubmit(
    store: LocalAssetHubStore,
    targetId: string,
  ): Promise<DistributionTarget> {
    const target = store.distribution.getTarget(targetId);
    if (!target) throw new Error(`Distribution target "${targetId}" not found.`);
    if (target.platform !== "youtube") {
      throw new Error("YouTubeOfficialPublisher only handles platform='youtube'.");
    }
    if (target.mode !== "auto_submit") {
      throw new Error(
        "Mutual exclusion guard: browser draft_fill target cannot be executed via YouTube API.",
      );
    }
    const flags = store.distribution.getFlags();
    if (!flags.youtube?.autoSubmit) {
      throw new Error(
        "YouTube official API auto-submit is disabled by feature flag. Keep manual flow.",
      );
    }
    if (target.unknown_result_flag || target.status === "unknown_result") {
      throw new Error("Refusing duplicate upload: target has unknown_result flag set.");
    }
    if (!store.distribution.hasValidAuthorization(target, "submit")) {
      throw new Error("Valid non-expired submit authorization is required.");
    }
    const pkg = store.getPackage(target.package_id);
    if (!pkg) throw new Error(`Content package "${target.package_id}" not found.`);
    const videoAsset =
      pkg.attached_assets.find((a) => a.media_type === "video") ??
      pkg.attached_assets.find((a) => a.role_in_package === "primary_media");
    if (!videoAsset) throw new Error("Package has no video asset.");
    const filePath = store.resolveMediaFilePath(videoAsset.r2_key);
    if (!filePath || !NodeFS.existsSync(filePath)) {
      throw new Error("Video asset file is missing on disk.");
    }
    const videoBytes = NodeFS.readFileSync(filePath);
    const accessToken = await this.fetchAccessToken();

    // Write-ahead log BEFORE calling videos.insert
    store.distribution.markExternalActionStartedInternal(target.id);
    store.distribution.recordEvent({
      plan_id: target.plan_id,
      target_id: target.id,
      actor: "youtube_official_api",
      event_type: "target.external_action_wal",
      state_from: target.status,
      state_to: "auto_submitting",
      message: "Starting YouTube Data API v3 resumable upload",
    });

    const title = (pkg.title ?? "Untitled Video").replace(/[<>]/g, "").slice(0, 100);
    const description = (pkg.body_text ?? "").replace(/[<>]/g, "").slice(0, 5000);
    const tags = pkg.hashtags
      .map((t) => t.replace(/^#/, "").trim())
      .filter(Boolean)
      .slice(0, 20);
    const isScheduled = Boolean(target.scheduled_at_utc);
    const statusBody: Record<string, unknown> = {
      privacyStatus: isScheduled ? "private" : target.visibility || "private",
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: Boolean(target.ai_disclosure),
    };
    if (isScheduled && target.scheduled_at_utc) {
      statusBody.publishAt = new Date(target.scheduled_at_utc).toISOString();
    }

    try {
      const initRes = await this.fetchImpl(
        `${this.uploadBaseUrl}/videos?uploadType=resumable&part=snippet,status`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Length": String(videoBytes.byteLength),
            "X-Upload-Content-Type": videoAsset.mime_type || "video/mp4",
          },
          body: JSON.stringify({
            snippet: { title, description, tags },
            status: statusBody,
          }),
        },
      );
      if (!initRes.ok) {
        throw new Error(`YouTube upload session init failed (HTTP ${initRes.status}).`);
      }
      const uploadUrl = initRes.headers.get("location");
      if (!uploadUrl) {
        throw new Error("YouTube resumable upload response missing Location header.");
      }

      const putRes = await this.fetchImpl(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": videoAsset.mime_type || "video/mp4",
          "Content-Length": String(videoBytes.byteLength),
        },
        body: videoBytes,
      });
      if (!putRes.ok) {
        throw new Error(`YouTube video upload failed (HTTP ${putRes.status}).`);
      }
      const uploaded = (await putRes.json()) as {
        id?: string;
        status?: { privacyStatus?: string; publishAt?: string; uploadStatus?: string };
      };
      if (!uploaded.id) {
        throw new Error("YouTube upload succeeded without returning a video id.");
      }

      const verified = await this.fetchVideoStatus(accessToken, uploaded.id);
      const now = new Date().toISOString();
      const postUrl = verified.post_url;
      if (isScheduled || verified.publish_at) {
        store.db
          .prepare(
            `UPDATE ah_distribution_targets
             SET status = 'scheduled', platform_actual_schedule = ?, receipt_post_id = ?,
                 receipt_post_url = ?, receipt_evidence_source = 'youtube_api_v3',
                 verified_at = ?, error_code = NULL, error_message = NULL,
                 state_version = state_version + 1, updated_at = ?
             WHERE id = ?`,
          )
          .run(verified.publish_at, verified.post_id, postUrl, now, now, target.id);
      } else {
        const rec = store.createPublishRecord({
          package_id: target.package_id,
          platform: "youtube",
          account_id: target.account_id,
          account_handle: target.account_handle,
          external_post_id: verified.post_id,
          post_url: postUrl,
          status: "published",
          published_at: now,
          idempotency_key: `dist:${target.id}`,
        });
        store.db
          .prepare(
            `UPDATE ah_distribution_targets
             SET status = 'published', receipt_post_id = ?, receipt_post_url = ?,
                 receipt_evidence_source = 'youtube_api_v3', publish_record_id = ?,
                 verified_at = ?, error_code = NULL, error_message = NULL,
                 state_version = state_version + 1, updated_at = ?
             WHERE id = ?`,
          )
          .run(verified.post_id, postUrl, rec.id, now, now, target.id);
      }
      store.distribution.recomputePlanStatus(target.plan_id);
      return store.distribution.getTarget(target.id)!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const now = new Date().toISOString();
      // NEVER retry videos.insert blindly after external action started!
      store.db
        .prepare(
          `UPDATE ah_distribution_targets
           SET status = 'unknown_result', unknown_result_flag = 1,
               error_code = 'YOUTUBE_UPLOAD_UNKNOWN', error_message = ?,
               state_version = state_version + 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(msg.slice(0, 400), now, target.id);
      store.distribution.recomputePlanStatus(target.plan_id);
      store.distribution.recordEvent({
        plan_id: target.plan_id,
        target_id: target.id,
        actor: "youtube_official_api",
        event_type: "target.unknown_result",
        state_from: "auto_submitting",
        state_to: "unknown_result",
        message: msg,
      });
      return store.distribution.getTarget(target.id)!;
    }
  }

  private async fetchVideoStatus(
    accessToken: string,
    videoId: string,
  ): Promise<YouTubeVerifyResult> {
    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/videos?part=status,snippet&id=${encodeURIComponent(videoId)}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!res.ok) {
      throw new Error(`YouTube videos.list failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as {
      items?: Array<{
        id?: string;
        status?: { privacyStatus?: string; publishAt?: string; uploadStatus?: string };
      }>;
    };
    const item = data.items?.[0];
    return {
      post_id: item?.id ?? videoId,
      privacy_status: item?.status?.privacyStatus ?? null,
      publish_at: item?.status?.publishAt ?? null,
      upload_status: item?.status?.uploadStatus ?? null,
      post_url: `https://www.youtube.com/watch?v=${encodeURIComponent(item?.id ?? videoId)}`,
    };
  }

  async verifyOrCancelSchedule(
    store: LocalAssetHubStore,
    targetId: string,
    action: "verify" | "cancel",
  ): Promise<{
    target: DistributionTarget;
    remote: YouTubeVerifyResult | { deleted: true; video_id: string };
  }> {
    const target = store.distribution.getTarget(targetId);
    if (!target) throw new Error(`Distribution target "${targetId}" not found.`);
    if (!target.receipt_post_id) {
      throw new Error("Target has no YouTube receipt_post_id to verify or cancel.");
    }
    const accessToken = await this.fetchAccessToken();
    if (action === "verify") {
      const remote = await this.fetchVideoStatus(accessToken, target.receipt_post_id);
      const now = new Date().toISOString();
      const isPublic = remote.privacy_status === "public";
      if (isPublic && target.status !== "published") {
        const rec = store.createPublishRecord({
          package_id: target.package_id,
          platform: "youtube",
          account_id: target.account_id,
          external_post_id: remote.post_id,
          post_url: remote.post_url,
          status: "published",
          published_at: now,
          idempotency_key: `dist:${target.id}`,
        });
        store.db
          .prepare(
            "UPDATE ah_distribution_targets SET status = 'published', publish_record_id = ?, platform_actual_schedule = ?, verified_at = ?, updated_at = ? WHERE id = ?",
          )
          .run(rec.id, remote.publish_at, now, now, target.id);
      } else {
        store.db
          .prepare(
            "UPDATE ah_distribution_targets SET platform_actual_schedule = COALESCE(?, platform_actual_schedule), verified_at = ?, updated_at = ? WHERE id = ?",
          )
          .run(remote.publish_at, now, now, target.id);
      }
      store.distribution.recomputePlanStatus(target.plan_id);
      return { target: store.distribution.getTarget(target.id)!, remote };
    }

    // Explicit cancel of scheduled YouTube video
    const delRes = await this.fetchImpl(
      `${this.apiBaseUrl}/videos?id=${encodeURIComponent(target.receipt_post_id)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!delRes.ok && delRes.status !== 204) {
      throw new Error(`YouTube videos.delete failed (HTTP ${delRes.status}).`);
    }
    const now = new Date().toISOString();
    store.db
      .prepare(
        "UPDATE ah_distribution_targets SET status = 'cancelled', error_code = 'USER_CANCELLED_REMOTE', error_message = 'Scheduled YouTube video deleted.', state_version = state_version + 1, updated_at = ? WHERE id = ?",
      )
      .run(now, target.id);
    store.distribution.recomputePlanStatus(target.plan_id);
    return {
      target: store.distribution.getTarget(target.id)!,
      remote: { deleted: true, video_id: target.receipt_post_id },
    };
  }
}
