/**
 * Built-in Local Asset Hub contracts (PAH-compatible local edition).
 */

export type AssetHubStorageSource =
  | "custom"
  | "auto_windows_drive"
  | "auto_macos_home"
  | "auto_macos_volume"
  | "auto_linux_mount"
  | "default_fallback";

export interface LocalAssetHubDiskCandidate {
  readonly path: string;
  readonly label: string;
  readonly mountPoint: string;
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly isSystemDrive: boolean;
  readonly writable: boolean;
  readonly recommended: boolean;
  readonly reason: string;
}

export interface LocalAssetHubSettings {
  readonly enabled: boolean;
  readonly customStorageDir: string | null;
  readonly stagingRetentionDays: number;
  readonly apiPort: number;
  readonly allowRemoteAccess: boolean;
  readonly allowLocalNoAuth: boolean;
  readonly apiToken: string;
}

export interface LocalAssetHubStorageStats {
  readonly totalAssets: number;
  readonly totalPackages: number;
  readonly totalProjects: number;
  readonly totalPublishRecords: number;
  readonly totalMediaBytes: number;
  readonly diskFreeBytes: number;
  readonly diskTotalBytes: number;
  readonly byMediaType: Readonly<Record<string, { count: number; bytes: number }>>;
}

export interface LocalAssetHubStatus {
  readonly enabled: boolean;
  readonly customStorageDir: string | null;
  readonly effectiveStorageDir: string;
  readonly storageSource: AssetHubStorageSource;
  readonly stagingRetentionDays: number;
  readonly apiPort: number;
  readonly allowRemoteAccess: boolean;
  readonly allowLocalNoAuth: boolean;
  readonly apiToken: string;
  readonly serverListening: boolean;
  readonly serverError: string | null;
  readonly localApiUrl: string;
  readonly lanApiUrls: ReadonlyArray<string>;
  readonly diskCandidates: ReadonlyArray<LocalAssetHubDiskCandidate>;
  readonly stats: LocalAssetHubStorageStats | null;
}

export type AssetHubProjectType =
  | "brand_group"
  | "ios_app"
  | "android_app"
  | "website"
  | "game"
  | "other";

export type AssetHubScope = "project" | "public";

export type AssetHubMediaType = "image" | "video" | "audio" | "document" | "archive";

export type AssetHubAssetCategory =
  | "brand_kit"
  | "product_capture"
  | "topic_material"
  | "final_creative"
  | "template"
  | "execution_proof"
  | "b_roll"
  | "bgm_sfx"
  | "stock_image"
  | "document"
  | "general";

export type AssetHubAssetStatus = "draft" | "approved" | "rejected" | "archived";

export type AssetHubPackageStatus =
  | "pending_review"
  | "revision_requested"
  | "approved"
  | "scheduled"
  | "published"
  | "archived";

export type AssetHubPackageAssetRole = "primary_media" | "cover" | "carousel_slide" | "attachment";

export type AssetHubReviewDecision = "approve" | "revision_requested" | "reject";

export interface AssetHubProject {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly project_type: AssetHubProjectType;
  readonly category: string | null;
  readonly description: string | null;
  readonly logo_url: string | null;
  readonly botvis_project_id: string | null;
  readonly brand_spec: Readonly<Record<string, unknown>>;
  readonly is_active: boolean;
  readonly asset_count?: number;
  readonly package_count?: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface AssetHubPlatform {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly english_name: string | null;
  readonly region: "cn" | "global" | "custom";
  readonly category: string;
  readonly website_url: string | null;
  readonly max_title_length: number | null;
  readonly max_body_length: number | null;
  readonly is_active: boolean;
  readonly sort_order: number;
}

export interface AssetHubAsset {
  readonly id: string;
  readonly project_id: string | null;
  readonly project_name?: string | null;
  readonly scope: AssetHubScope;
  readonly title: string;
  readonly description: string | null;
  readonly asset_category: AssetHubAssetCategory;
  readonly production_role: string;
  readonly media_type: AssetHubMediaType;
  readonly mime_type: string | null;
  readonly r2_key: string;
  readonly thumbnail_r2_key: string | null;
  readonly original_filename: string | null;
  readonly local_file_path?: string;
  readonly file_size_bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly duration_sec: number | null;
  readonly aspect_ratio: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly status: AssetHubAssetStatus;
  readonly is_reusable: boolean;
  readonly is_public_shared: boolean;
  readonly origin_type: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly media_url: string;
  readonly thumbnail_url: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface AssetHubPackageAttachedAsset {
  readonly asset_id: string;
  readonly sort_order: number;
  readonly role_in_package: AssetHubPackageAssetRole;
  readonly title: string;
  readonly asset_category: AssetHubAssetCategory;
  readonly production_role: string;
  readonly media_type: AssetHubMediaType;
  readonly mime_type: string | null;
  readonly r2_key: string;
  readonly thumbnail_r2_key: string | null;
  readonly file_size_bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly duration_sec: number | null;
  readonly aspect_ratio: string | null;
  readonly status: AssetHubAssetStatus;
  readonly is_reusable: boolean;
  readonly media_url: string;
  readonly thumbnail_url: string | null;
}

export interface AssetHubPublishRecord {
  readonly id: string;
  readonly package_id: string;
  readonly account_id: string | null;
  readonly account_handle?: string | null;
  readonly account_display_name?: string | null;
  readonly platform: string;
  readonly external_post_id: string | null;
  readonly post_url: string | null;
  readonly status: "published" | "failed" | "captcha_blocked";
  readonly error_message: string | null;
  readonly published_at: string;
  readonly idempotency_key?: string | null;
}

export const DISTRIBUTION_PROTOCOL_VERSION = "dist-v1";

export const DISTRIBUTION_VIDEO_PLATFORMS = [
  "douyin",
  "youtube",
  "xiaohongshu",
  "wechat_channels",
  "bilibili",
] as const;

export type DistributionPlatform = (typeof DISTRIBUTION_VIDEO_PLATFORMS)[number];

export type DistributionMode = "draft_fill" | "auto_submit";

export type DistributionFieldSupport = "readback" | "manual_check" | "unsupported";

export type DistributionTargetStatus =
  | "saved"
  | "preflight_passed"
  | "pending_auth"
  | "queued"
  | "uploading"
  | "filling_check"
  | "awaiting_manual_submit"
  | "auto_submitting"
  | "awaiting_verification"
  | "under_review"
  | "scheduled"
  | "published"
  | "paused_login_expired"
  | "paused_captcha"
  | "paused_account_mismatch"
  | "paused_field_mismatch"
  | "paused_user"
  | "unknown_result"
  | "expired_missed_schedule"
  | "rejected"
  | "failed"
  | "cancelled";

export type DistributionPlanStatus =
  | "saved"
  | "pending_auth"
  | "running"
  | "paused"
  | "partial_completed"
  | "completed"
  | "cancelled"
  | "failed";

export type DistributionAuthScope = "upload" | "submit" | "analytics_read";

export interface DistributionPlatformFlags {
  readonly fill: boolean;
  readonly autoSubmit: boolean;
  readonly analytics: boolean;
}

export type DistributionFlagsMap = Record<DistributionPlatform, DistributionPlatformFlags>;

export interface DistributionFieldCapabilityMatrix {
  readonly video: DistributionFieldSupport;
  readonly cover: DistributionFieldSupport;
  readonly title: DistributionFieldSupport;
  readonly body: DistributionFieldSupport;
  readonly hashtags: DistributionFieldSupport;
  readonly visibility: DistributionFieldSupport;
  readonly ai_disclosure: DistributionFieldSupport;
  readonly schedule: DistributionFieldSupport;
}

export interface DistributionExecutorPairing {
  readonly executor_id: string;
  readonly name: string;
  readonly browser_instance: string;
  readonly browser_name: string | null;
  readonly browser_version: string | null;
  readonly extension_version: string | null;
  readonly protocol_version: string;
  readonly supported_platforms: ReadonlyArray<string>;
  readonly capabilities: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly status: "active" | "revoked";
  readonly last_seen_at: string;
  readonly created_at: string;
}

export interface DistributionAccountBinding {
  readonly id: string;
  readonly project_id: string;
  readonly platform: string;
  readonly account_id: string;
  readonly account_handle: string | null;
  readonly account_display_name: string | null;
  readonly browser_profile: string | null;
  readonly account_type: string | null;
  readonly is_default: boolean;
  readonly verified_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DistributionAuthorization {
  readonly id: string;
  readonly plan_id: string | null;
  readonly target_ids: ReadonlyArray<string>;
  readonly snapshot_digests: Readonly<Record<string, string>>;
  readonly scope: DistributionAuthScope;
  readonly granted_by: string;
  readonly interaction_proof: string;
  readonly issued_at: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly revoke_reason: string | null;
}

export interface DistributionReadbackField {
  readonly status: "verified" | "manual_check" | "mismatch" | "unsupported";
  readonly actual?: string | undefined;
}

export interface DistributionTarget {
  readonly id: string;
  readonly plan_id: string;
  readonly project_id: string;
  readonly package_id: string;
  readonly request_key: string;
  readonly platform: string;
  readonly account_id: string | null;
  readonly account_handle: string | null;
  readonly asset_id: string | null;
  readonly asset_digest: string | null;
  readonly cover_asset_id: string | null;
  readonly copy_version: number;
  readonly visibility: string;
  readonly ai_disclosure: boolean;
  readonly mode: DistributionMode;
  readonly scheduled_at_utc: string | null;
  readonly timezone: string;
  readonly user_intent_schedule: string | null;
  readonly page_displayed_schedule: string | null;
  readonly platform_actual_schedule: string | null;
  readonly selected: boolean;
  readonly status: DistributionTargetStatus;
  readonly state_version: number;
  readonly content_snapshot_digest: string;
  readonly claimed_by: string | null;
  readonly lease_expires_at: string | null;
  readonly external_action_started_at: string | null;
  readonly unknown_result_flag: boolean;
  readonly retry_count: number;
  readonly readback_json: Readonly<Record<string, DistributionReadbackField>> | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly receipt_post_id: string | null;
  readonly receipt_post_url: string | null;
  readonly receipt_evidence_source: string | null;
  readonly publish_record_id: string | null;
  readonly verified_at: string | null;
  readonly title?: string | null;
  readonly allowed_actions?: ReadonlyArray<string>;
  readonly reasons?: ReadonlyArray<string>;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DistributionPlan {
  readonly id: string;
  readonly project_id: string;
  readonly caller_app: string;
  readonly caller_user: string;
  readonly source_hub: "local_botvis";
  readonly execution_owner: "botvis_local";
  readonly request_key: string;
  readonly title: string;
  readonly status: DistributionPlanStatus;
  readonly version: number;
  readonly targets: ReadonlyArray<DistributionTarget>;
  readonly authorizations?: ReadonlyArray<DistributionAuthorization>;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface DistributionAttempt {
  readonly id: string;
  readonly target_id: string;
  readonly attempt_no: number;
  readonly executor_id: string;
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly outcome: string | null;
  readonly error_code: string | null;
  readonly evidence_json: Readonly<Record<string, unknown>> | null;
}

export interface DistributionEvent {
  readonly id: string;
  readonly plan_id: string | null;
  readonly target_id: string | null;
  readonly actor: string;
  readonly event_type: string;
  readonly state_from: string | null;
  readonly state_to: string | null;
  readonly message: string | null;
  readonly meta_json: Readonly<Record<string, unknown>> | null;
  readonly created_at: string;
}

export interface DistributionPreflightTargetReport {
  readonly platform: string;
  readonly package_id: string;
  readonly account_id: string | null;
  readonly ready: boolean;
  readonly mode: DistributionMode;
  readonly login_status: "unknown_unverified" | "connected_extension" | "disconnected";
  readonly external_queue_conflict: boolean;
  readonly duplicate_matches: ReadonlyArray<{
    readonly target_id?: string;
    readonly publish_record_id?: string;
    readonly post_url?: string | null;
    readonly status: string;
  }>;
  readonly asset_digest: string | null;
  readonly asset_size_bytes: number | null;
  readonly capabilities: DistributionFieldCapabilityMatrix;
  readonly issues: ReadonlyArray<{
    readonly code: string;
    readonly field?: string;
    readonly message: string;
  }>;
  readonly allowed_actions: ReadonlyArray<string>;
}

export interface DistributionPreflightResult {
  readonly ok: boolean;
  readonly protocol_version: string;
  readonly server_listening: boolean;
  readonly source_hub: "local_botvis";
  readonly active_executors: ReadonlyArray<DistributionExecutorPairing>;
  readonly flags: DistributionFlagsMap;
  readonly targets: ReadonlyArray<DistributionPreflightTargetReport>;
  readonly blocking_issues: ReadonlyArray<string>;
}

export interface DistributionAnalyticsGrant {
  readonly id: string;
  readonly project_id: string;
  readonly platform: string;
  readonly account_id: string | null;
  readonly scope: "analytics_read";
  readonly status: "active" | "revoked";
  readonly granted_by: string;
  readonly granted_at: string;
  readonly revoked_at: string | null;
  readonly retention_days: number;
}

export interface DistributionMetricSnapshot {
  readonly id: string;
  readonly project_id: string;
  readonly platform: string;
  readonly account_id: string | null;
  readonly external_post_id: string;
  readonly post_url: string | null;
  readonly title: string | null;
  readonly metric_scope: "work" | "account";
  readonly metric_date: string;
  readonly window_type: "daily_delta" | "cumulative";
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly shares: number | null;
  readonly followers: number | null;
  readonly source: string;
  readonly collected_at: string;
  readonly is_stale: boolean;
  readonly error_message: string | null;
}

export interface DistributionDashboardSummary {
  readonly project_id: string;
  readonly generated_at: string;
  readonly flags: DistributionFlagsMap;
  readonly executors: ReadonlyArray<DistributionExecutorPairing>;
  readonly plans_summary: {
    readonly total: number;
    readonly active: number;
    readonly partial_completed: number;
    readonly completed: number;
    readonly unknown_targets: number;
    readonly missed_schedule_targets: number;
  };
  readonly recent_plans: ReadonlyArray<DistributionPlan>;
  readonly accounts: ReadonlyArray<DistributionAccountBinding>;
  readonly grants: ReadonlyArray<DistributionAnalyticsGrant>;
}

export interface DistributionOperationsDigest {
  readonly project_id: string;
  readonly period_days: number;
  readonly generated_at: string;
  readonly by_platform: ReadonlyArray<{
    readonly platform: string;
    readonly metric_scope: "work" | "account";
    readonly window_type: "daily_delta" | "cumulative";
    readonly sample_count: number;
    readonly views_total: number | null;
    readonly likes_total: number | null;
    readonly comments_total: number | null;
    readonly shares_total: number | null;
    readonly stale_count: number;
    readonly last_collected_at: string | null;
    readonly low_sample_caveat: string | null;
  }>;
  readonly top_works: ReadonlyArray<DistributionMetricSnapshot>;
  readonly recommendations: ReadonlyArray<{
    readonly basis_platform: string;
    readonly basis_post_id: string;
    readonly basis_post_url: string | null;
    readonly basis_metrics: string;
    readonly suggestion: string;
    readonly caveat: string | null;
  }>;
  readonly auto_creates_publish_tasks: false;
}

export interface AssetHubContentPackage {
  readonly id: string;
  readonly project_id: string;
  readonly project_name?: string;
  readonly project_slug?: string;
  readonly proposal_id: string;
  readonly version: number;
  readonly platform: string;
  readonly target_platforms: ReadonlyArray<string>;
  readonly title: string | null;
  readonly body_text: string;
  readonly first_comment: string | null;
  readonly hashtags: ReadonlyArray<string>;
  readonly platform_meta: Readonly<Record<string, unknown>>;
  readonly generation_cost_usd: number;
  readonly status: AssetHubPackageStatus;
  readonly review_feedback: string | null;
  readonly reviewed_at: string | null;
  readonly created_by_agent_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly attached_assets: ReadonlyArray<AssetHubPackageAttachedAsset>;
  readonly publish_records: ReadonlyArray<AssetHubPublishRecord>;
}

export interface UpdateLocalAssetHubSettingsInput {
  readonly enabled?: boolean;
  readonly customStorageDir?: string | null;
  readonly stagingRetentionDays?: number;
  readonly apiPort?: number;
  readonly allowRemoteAccess?: boolean;
  readonly allowLocalNoAuth?: boolean;
  readonly rotateToken?: boolean;
}
