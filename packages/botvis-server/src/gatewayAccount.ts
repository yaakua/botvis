// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off extendsNativeError:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  BOTVIS_CAPABILITY_CODES,
  BOTVIS_STORE_PROPRIETARY_LICENSE,
  BOT_TOOL_NAMES,
  DEVELOPER_ROLE_REQUIRED_CODE,
  type BotAssetKind,
  type BotAssetRecord,
  type BotCapabilityModelOverride,
  type BotPackManifestV2,
  type BotPackProtectionMode,
  type BotPackPublisherType,
  type BotProfile,
  type BotvisAccountOrderRecord,
  type BotvisAccountState,
  type BotvisAccountUsageDailyPoint,
  type BotvisAccountUsageItem,
  type BotvisAccountUsageQuery,
  type BotvisAccountUsageResponse,
  type BotvisAccountUser,
  type BotvisUsageCategory,
  type BotvisBillingCatalog,
  type BotvisBillingCheckoutInput,
  type BotvisBillingCheckoutResult,
  type BotvisBillingFreeTrial,
  type BotvisBillingOrderStatus,
  type BotvisBillingPackage,
  type BotvisByokAuthType,
  type BotvisByokSlotConfig,
  type BotvisCapabilityCatalog,
  type BotvisCapabilityCatalogItem,
  type BotvisCapabilityChannelMode,
  type BotvisCapabilityCode,
  type BotvisCapabilityConfigMap,
  type BotvisCapabilityInvokeRequest,
  type BotvisCapabilityInvokeResponse,
  type BotvisCapabilityModelOption,
  type BotvisCapabilityModelSource,
  type BotvisCapabilityPricingTier,
  type BotvisCapabilitySlotConfig,
  type BotvisCliCredentialsModelOption,
  type BotvisCliCredentialsResult,
  type BotvisCreditLot,
  type BotvisDeveloperApplicationStatus,
  type BotvisDeveloperApplicationSummary,
  type BotvisModelContextPricingTier,
  type BotvisModelPeakRate,
  type BotvisModelPricingItem,
  type BotvisModelPricingTable,
  type BotvisModelTimePricing,
  type BotvisModelTimePricingPeriod,
  type BotvisOAuthStartResponse,
  type BotvisOnboardingState,
  type BotvisUserRole,
  type BotvisWalletNextExpiring,
  type BotvisWalletSnapshot,
  type BotvisWechatQrPollResponse,
  type BotvisWechatQrStartResponse,
  type CloudBotStoreListResult,
  type CloudBotStoreListing,
  type CloudBotStorePublishInput,
  type CloudBotStorePullResult,
  type CloudBotStoreReviewStatus,
  type CloudBotStoreUpdateInput,
  type CloudBotStoreVersion,
  type DeveloperAppVersionItem,
  type DeveloperAppVersionsResponse,
  type DeveloperVersionArtifactSummary,
  type LocalBotStoreLink,
  type PermissionMode,
  type StoreArtifactKind,
} from "@botvis/contracts";
import {
  adoptExistingBotIntoBotPack,
  applyBotPackUpdate,
  cloudListingToManifestV2,
  installBotPack,
  installEmbeddedSystemsForPack,
  listInstalledBotPacks,
} from "./botPackEngine.ts";
import {
  assertBotsExportable,
  assertManifestExportable,
  findPackLockForBotFast,
  sanitizeBotForClient,
  sanitizeCloudListingForClient,
} from "./botPackProtection.ts";
import { toCloudStoreManifestPayload } from "./botStorePublisher.ts";
import { computeStagingExpiresAt } from "./assetAutoCollect.ts";
import type { BotvisControlPlane } from "./runtime.ts";

export const DEFAULT_BOTVIS_WEB_URL = "https://botvis.dev";

export interface ResolvedCapabilityInvocationParams {
  readonly model: string | undefined;
  readonly resolution: string | undefined;
  readonly duration: number | undefined;
  readonly modelSource: Exclude<BotvisCapabilityModelSource, "byok">;
  readonly resolutionSource: Exclude<BotvisCapabilityModelSource, "byok">;
  readonly durationSource: Exclude<BotvisCapabilityModelSource, "byok">;
}

export interface EffectiveCapabilityDefaultInfo {
  readonly capability: BotvisCapabilityCode;
  readonly mode: BotvisCapabilityChannelMode;
  readonly modelCode: string | null;
  readonly displayName: string | null;
  readonly source: Exclude<BotvisCapabilityModelSource, "request">;
  readonly resolution: string | null;
  readonly duration: number | null;
  readonly estimatedCredits: number | null;
  readonly billingUnit: string | null;
  readonly pricingNotice: string | null;
  readonly botOverride: BotCapabilityModelOverride | null;
  readonly globalSlotModel: string | null;
  readonly gatewayDefaultModel: string | null;
}

function normalizePositiveDuration(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Priority order: explicit request arg -> Bot capability override -> global slot default -> gateway default. */
export function resolveCapabilityInvocationParams(input: {
  readonly request: Pick<
    BotvisCapabilityInvokeRequest,
    "capability" | "model" | "resolution" | "duration"
  >;
  readonly slot: Pick<
    BotvisCapabilitySlotConfig,
    "gatewayModel" | "gatewayResolution" | "gatewayDuration"
  >;
  readonly botOverride?: BotCapabilityModelOverride | null | undefined;
}): ResolvedCapabilityInvocationParams {
  const reqModel = input.request.model?.trim() || undefined;
  const botModel = input.botOverride?.model?.trim() || undefined;
  const slotModel = input.slot.gatewayModel?.trim() || undefined;
  const model = reqModel ?? botModel ?? slotModel ?? undefined;
  const modelSource: Exclude<BotvisCapabilityModelSource, "byok"> = reqModel
    ? "request"
    : botModel
      ? "bot_override"
      : slotModel
        ? "global_slot"
        : "gateway_default";

  const reqRes = input.request.resolution?.trim() || undefined;
  const botRes = input.botOverride?.resolution?.trim() || undefined;
  const slotRes = input.slot.gatewayResolution?.trim() || undefined;
  const resolution = reqRes ?? botRes ?? slotRes ?? undefined;
  const resolutionSource: Exclude<BotvisCapabilityModelSource, "byok"> = reqRes
    ? "request"
    : botRes
      ? "bot_override"
      : slotRes
        ? "global_slot"
        : "gateway_default";

  const reqDur = normalizePositiveDuration(input.request.duration);
  const botDur = normalizePositiveDuration(input.botOverride?.duration);
  const slotDur = normalizePositiveDuration(input.slot.gatewayDuration);
  const duration = reqDur ?? botDur ?? slotDur ?? undefined;
  const durationSource: Exclude<BotvisCapabilityModelSource, "byok"> =
    reqDur !== undefined
      ? "request"
      : botDur !== undefined
        ? "bot_override"
        : slotDur !== undefined
          ? "global_slot"
          : "gateway_default";

  return {
    model,
    resolution,
    duration,
    modelSource,
    resolutionSource,
    durationSource,
  };
}

export function extractCapabilityPricingNotice(
  model?:
    | Pick<BotvisCapabilityModelOption, "code" | "displayName" | "pricingNotice" | "defaultParams">
    | null
    | undefined,
  explicitNotice?: unknown,
): string | null {
  if (typeof explicitNotice === "string" && explicitNotice.trim().length > 0) {
    return explicitNotice.trim();
  }
  if (typeof model?.pricingNotice === "string" && model.pricingNotice.trim().length > 0) {
    return model.pricingNotice.trim();
  }
  const paramNotice = model?.defaultParams?.pricingNotice;
  if (typeof paramNotice === "string" && paramNotice.trim().length > 0) {
    return paramNotice.trim();
  }
  if (
    (typeof model?.displayName === "string" &&
      /官方直连|价格更高|高价兜底/u.test(model.displayName)) ||
    (typeof model?.code === "string" && /-official$/i.test(model.code))
  ) {
    return "官方直连兜底通道，单价较高，日常使用可切换回高性价比默认模型。";
  }
  return null;
}

function estimateModelTierCredits(
  model: BotvisCapabilityModelOption | undefined,
  resolution: string | null,
  duration: number | null,
): number | null {
  if (!model) return null;
  if (Array.isArray(model.pricingTiers) && model.pricingTiers.length > 0) {
    const exact = model.pricingTiers.find(
      (tier) =>
        (resolution ? tier.resolution === resolution : !tier.resolution) &&
        (duration !== null ? tier.durationSec === duration : tier.durationSec == null),
    );
    if (exact && Number.isFinite(exact.credits) && exact.credits > 0) {
      return exact.credits;
    }
    if (resolution) {
      const byRes = model.pricingTiers.find((tier) => tier.resolution === resolution);
      if (byRes && Number.isFinite(byRes.credits) && byRes.credits > 0) {
        return byRes.credits;
      }
    }
    if (duration !== null) {
      const byDur = model.pricingTiers.find((tier) => tier.durationSec === duration);
      if (byDur && Number.isFinite(byDur.credits) && byDur.credits > 0) {
        return byDur.credits;
      }
    }
  }
  return Number.isFinite(model.estimatedCredits) && model.estimatedCredits > 0
    ? model.estimatedCredits
    : null;
}
export const DEFAULT_BOTVIS_GATEWAY_URL = "https://tokenapi.youidian.com";
export const DEFAULT_BOTVIS_OFFICIAL_LLM_URL = "https://tokenapi.youidian.com";

export const DEFAULT_BILLING_FREE_TRIAL: BotvisBillingFreeTrial = {
  credits: 500,
  validityDays: 30,
  valueCny: 5,
};

export const DEFAULT_BILLING_PACKAGES: ReadonlyArray<BotvisBillingPackage> = [
  {
    productCode: "botvis_credits_10",
    label: "入门体验包",
    credits: 1000,
    baseCredits: 1000,
    bonusPercent: 0,
    priceCny: 10,
    priceUsd: 1.5,
    amountMinorCny: 1000,
    amountMinorUsd: 150,
    validityDays: 365,
  },
  {
    productCode: "botvis_credits_100",
    label: "标准开发包",
    credits: 10000,
    baseCredits: 10000,
    bonusPercent: 0,
    priceCny: 100,
    priceUsd: 14,
    amountMinorCny: 10000,
    amountMinorUsd: 1400,
    validityDays: 365,
  },
  {
    productCode: "botvis_credits_200",
    label: "进阶效率包",
    credits: 20400,
    baseCredits: 20000,
    bonusPercent: 2,
    priceCny: 200,
    priceUsd: 28,
    amountMinorCny: 20000,
    amountMinorUsd: 2800,
    validityDays: 365,
    badge: "+2%",
  },
  {
    productCode: "botvis_credits_500",
    label: "团队高频包",
    credits: 52500,
    baseCredits: 50000,
    bonusPercent: 5,
    priceCny: 500,
    priceUsd: 70,
    amountMinorCny: 50000,
    amountMinorUsd: 7000,
    validityDays: 365,
    popular: true,
    badge: "+5%",
  },
  {
    productCode: "botvis_credits_1000",
    label: "尊享超值包",
    credits: 110000,
    baseCredits: 100000,
    bonusPercent: 10,
    priceCny: 1000,
    priceUsd: 140,
    amountMinorCny: 100000,
    amountMinorUsd: 14000,
    validityDays: 365,
    badge: "+10%",
  },
];

const META_SESSION_KEY = "botvis.gateway.session.v1";
const META_CAPABILITIES_KEY = "botvis.gateway.capabilities.v1";
const META_BILLING_CATALOG_KEY = "botvis.gateway.billing_catalog.v1";
const META_CAPABILITY_CATALOG_KEY = "botvis.gateway.capability_catalog.v1";
const META_MODEL_PRICING_TABLE_KEY = "botvis.gateway.model_pricing_table.v1";
const META_BOT_STORE_LINKS_KEY = "botvis.bot_store.links.v1";
const META_ONBOARDING_KEY = "botvis.onboarding.v1";
const META_DEVICE_ACCOUNTS_KEY = "botvis.gateway.device_accounts.v1";

export const MAX_DISTINCT_ACCOUNTS_PER_DEVICE = 5;
export const OPAQUE_SYSTEM_BUSY_MESSAGE = "系统繁忙，请稍后再试";
const DEFAULT_DESKTOP_ATTESTATION_KEY = "botvis-desktop-attestation-v1";

export const VAULT_GATEWAY_ACCESS_TOKEN_KEY = "botvis/gateway/access_token";
export const VAULT_GATEWAY_REFRESH_TOKEN_KEY = "botvis/gateway/refresh_token";
export const VAULT_GATEWAY_API_KEY = "botvis/gateway/api_key";
export const VAULT_GATEWAY_CLI_KEY = "botvis/gateway/cli_api_key";

export interface CatalogFetchOptions {
  /** Re-sync from the official gateway instead of serving the persisted catalog. */
  readonly force?: boolean | undefined;
}

export function byokVaultSecretKey(capability: BotvisCapabilityCode): string {
  return `botvis/byok/${capability}/api_key`;
}

export class BotvisGatewayError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "BotvisGatewayError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

interface StoredGatewaySession {
  connected: boolean;
  authType: "desktop_oauth" | "personal_api_key" | null;
  sessionId: string | null;
  expiresAt: string | null;
  user: BotvisAccountUser | null;
  role: BotvisUserRole;
  developerApplication: BotvisDeveloperApplicationSummary | null;
  wallet: BotvisWalletSnapshot | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

function extractAvatarUrl(raw: Record<string, unknown> | null | undefined): string | null {
  if (!raw) return null;
  for (const key of ["avatarUrl", "avatar_url", "avatar", "image", "headimgurl"] as const) {
    const value = raw[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function normalizeUserRole(rawRole: unknown, isAdminRaw?: unknown): BotvisUserRole {
  if (rawRole === "admin" || isAdminRaw === true) return "admin";
  if (rawRole === "developer") return "developer";
  return "user";
}

function normalizeDeveloperApplication(raw: unknown): BotvisDeveloperApplicationSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawStatus = typeof rec.status === "string" ? rec.status.trim().toLowerCase() : "";
  const status: BotvisDeveloperApplicationStatus =
    rawStatus === "pending" || rawStatus === "approved" || rawStatus === "rejected"
      ? rawStatus
      : "none";
  if (status === "none" && !rec.id) return null;
  return {
    ...(typeof rec.id === "string" ? { id: rec.id } : {}),
    status,
    displayName:
      typeof rec.displayName === "string"
        ? rec.displayName
        : typeof rec.display_name === "string"
          ? rec.display_name
          : null,
    reviewNote:
      typeof rec.reviewNote === "string"
        ? rec.reviewNote
        : typeof rec.review_note === "string"
          ? rec.review_note
          : null,
    reviewedAt:
      typeof rec.reviewedAt === "string"
        ? rec.reviewedAt
        : typeof rec.reviewed_at === "string"
          ? rec.reviewed_at
          : null,
    createdAt:
      typeof rec.createdAt === "string"
        ? rec.createdAt
        : typeof rec.created_at === "string"
          ? rec.created_at
          : null,
  };
}

function normalizeReviewStatus(raw: unknown): CloudBotStoreReviewStatus | undefined {
  if (raw === "pending_review" || raw === "approved" || raw === "rejected") {
    return raw;
  }
  return undefined;
}

function normalizeCloudListing(raw: unknown): CloudBotStoreListing {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawPublisher = rec.publisherType ?? rec.publisher_type;
  const publisherType: BotPackPublisherType =
    rawPublisher === "official" || rec.authorName === "Botvis Official" ? "official" : "developer";
  const rawProtection = rec.protectionMode ?? rec.protection_mode;
  const protectionMode: BotPackProtectionMode =
    rawProtection === "local_share" ? "local_share" : "store_protected";
  const rawStatus = typeof rec.status === "string" ? rec.status : "published";
  const status: CloudBotStoreListing["status"] =
    rawStatus === "pending_review" ||
    rawStatus === "rejected" ||
    rawStatus === "unlisted" ||
    rawStatus === "archived"
      ? rawStatus
      : "published";
  const reviewStatus =
    normalizeReviewStatus(rec.reviewStatus ?? rec.review_status) ??
    (status === "pending_review"
      ? "pending_review"
      : status === "rejected"
        ? "rejected"
        : status === "published"
          ? "approved"
          : undefined);
  const reviewNote =
    typeof rec.reviewNote === "string"
      ? rec.reviewNote
      : typeof rec.review_note === "string"
        ? rec.review_note
        : null;
  const pendingVersion =
    typeof rec.pendingVersion === "string"
      ? rec.pendingVersion
      : typeof rec.pending_version === "string"
        ? rec.pending_version
        : null;
  const latestVersionReviewStatus = normalizeReviewStatus(
    rec.latestVersionReviewStatus ?? rec.latest_version_review_status,
  );
  const rawTemplatePayload =
    rec.templatePayload &&
    typeof rec.templatePayload === "object" &&
    !Array.isArray(rec.templatePayload)
      ? (rec.templatePayload as Record<string, unknown>)
      : rec.template_payload &&
          typeof rec.template_payload === "object" &&
          !Array.isArray(rec.template_payload)
        ? (rec.template_payload as Record<string, unknown>)
        : undefined;
  const { template_payload: _droppedListingTemplatePayload, ...restRec } = rec;
  return {
    ...(restRec as unknown as CloudBotStoreListing),
    ...(typeof rec.customRoleLabel === "string"
      ? {}
      : typeof rec.custom_role_label === "string"
        ? { customRoleLabel: rec.custom_role_label }
        : {}),
    ...(typeof rec.authorName === "string"
      ? {}
      : typeof rec.author_name === "string"
        ? { authorName: rec.author_name }
        : {}),
    ...(typeof rec.latestVersion === "string"
      ? {}
      : typeof rec.latest_version === "string"
        ? { latestVersion: rec.latest_version }
        : {}),
    ...(rawTemplatePayload ? { templatePayload: rawTemplatePayload } : {}),
    status,
    publisherType,
    protectionMode,
    distributionMode:
      typeof rec.distributionMode === "string"
        ? rec.distributionMode
        : typeof rec.distribution_mode === "string"
          ? rec.distribution_mode
          : "managed_store",
    licenseType:
      typeof rec.licenseType === "string"
        ? rec.licenseType
        : typeof rec.license_type === "string"
          ? rec.license_type
          : BOTVIS_STORE_PROPRIETARY_LICENSE,
    ...(reviewStatus ? { reviewStatus } : {}),
    reviewNote,
    reviewedBy:
      typeof rec.reviewedBy === "string"
        ? rec.reviewedBy
        : typeof rec.reviewed_by === "string"
          ? rec.reviewed_by
          : null,
    reviewedAt:
      typeof rec.reviewedAt === "string"
        ? rec.reviewedAt
        : typeof rec.reviewed_at === "string"
          ? rec.reviewed_at
          : null,
    pendingVersion,
    ...(latestVersionReviewStatus ? { latestVersionReviewStatus } : {}),
  };
}

function normalizeCloudVersion(raw: unknown): CloudBotStoreVersion {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const reviewStatus = normalizeReviewStatus(rec.reviewStatus ?? rec.review_status);
  const reviewNote =
    typeof rec.reviewNote === "string"
      ? rec.reviewNote
      : typeof rec.review_note === "string"
        ? rec.review_note
        : null;
  const reviewedAt =
    typeof rec.reviewedAt === "string"
      ? rec.reviewedAt
      : typeof rec.reviewed_at === "string"
        ? rec.reviewed_at
        : null;
  const rawTemplatePayload =
    rec.templatePayload &&
    typeof rec.templatePayload === "object" &&
    !Array.isArray(rec.templatePayload)
      ? (rec.templatePayload as Record<string, unknown>)
      : rec.template_payload &&
          typeof rec.template_payload === "object" &&
          !Array.isArray(rec.template_payload)
        ? (rec.template_payload as Record<string, unknown>)
        : undefined;
  const { template_payload: _droppedVersionTemplatePayload, ...restRec } = rec;
  return {
    ...(restRec as unknown as CloudBotStoreVersion),
    ...(rawTemplatePayload ? { templatePayload: rawTemplatePayload } : {}),
    ...(reviewStatus ? { reviewStatus } : {}),
    reviewNote,
    reviewedAt,
  };
}

interface PendingPkceSession {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly server?: NodeHttp.Server | undefined;
  readonly timeoutHandle?: ReturnType<typeof setTimeout> | undefined;
}

const WECHAT_QR_SETTLED_CACHE_TTL_MS = 2 * 60 * 1000;

interface PendingWechatQrSession {
  readonly attemptId: string;
  readonly loginBaseUrl: string;
  readonly appId: string;
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  completionPromise?: Promise<BotvisWechatQrPollResponse> | undefined;
  settledResult?: BotvisWechatQrPollResponse | undefined;
  settledAtMs?: number | undefined;
}

export interface BotvisGatewayServiceOptions {
  readonly webUrl?: string | undefined;
  readonly gatewayUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => Date) | undefined;
  readonly deviceFingerprint?: string | undefined;
  readonly attestationKey?: string | undefined;
}

let cachedStableDeviceFingerprint: string | null = null;

export function computeStableDeviceFingerprint(): string {
  if (cachedStableDeviceFingerprint) {
    return cachedStableDeviceFingerprint;
  }

  let hardwareSeed = "";
  const osType = NodeOS.type().toLowerCase();
  try {
    if (osType === "darwin") {
      const output = NodeChildProcess.execFileSync(
        "ioreg",
        ["-rd1", "-c", "IOPlatformExpertDevice"],
        { encoding: "utf8", timeout: 1500 },
      );
      const match = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output);
      if (match?.[1]) {
        hardwareSeed = `darwin:${match[1].trim()}`;
      }
    } else if (osType === "linux") {
      for (const idPath of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        if (NodeFS.existsSync(idPath)) {
          const val = NodeFS.readFileSync(idPath, "utf8").trim();
          if (val) {
            hardwareSeed = `linux:${val}`;
            break;
          }
        }
      }
    }
  } catch {
    // Fall back to deterministic OS/NIC fingerprint below.
  }

  if (!hardwareSeed) {
    const macs: string[] = [];
    const ifaces = NodeOS.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      for (const entry of entries ?? []) {
        if (!entry.internal && entry.mac && entry.mac !== "00:00:00:00:00:00") {
          macs.push(entry.mac.toLowerCase());
        }
      }
    }
    const sortedMacs = [...new Set(macs)].toSorted().join(",");
    let username = "unknown";
    try {
      username = NodeOS.userInfo().username;
    } catch {
      // Ignore userInfo failure in restricted containers.
    }
    hardwareSeed = `fallback:${osType}:${NodeOS.machine()}:${NodeOS.hostname()}:${sortedMacs || username}`;
  }

  cachedStableDeviceFingerprint = NodeCrypto.createHash("sha256")
    .update(`botvis-device-v1:${hardwareSeed}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return cachedStableDeviceFingerprint;
}

export function buildDesktopAttestationHeaders(input: {
  readonly method: string;
  readonly path: string;
  readonly bodyText: string;
  readonly deviceFingerprint: string;
  readonly nowMs: number;
  readonly attestationKey?: string | undefined;
}): Record<string, string> {
  const timestamp = String(Math.floor(input.nowMs / 1000));
  const nonce = NodeCrypto.randomBytes(16).toString("hex");
  const bodyHash = NodeCrypto.createHash("sha256").update(input.bodyText, "utf8").digest("hex");
  const signingInput = [
    input.method.toUpperCase(),
    input.path,
    timestamp,
    nonce,
    input.deviceFingerprint,
    bodyHash,
  ].join("\n");
  const secretKey =
    input.attestationKey?.trim() ||
    process.env.BOTVIS_DESKTOP_ATTESTATION_KEY?.trim() ||
    DEFAULT_DESKTOP_ATTESTATION_KEY;
  const signature = NodeCrypto.createHmac("sha256", secretKey)
    .update(signingInput, "utf8")
    .digest("hex");
  return {
    "X-Botvis-Client": "botvis-desktop",
    "X-Botvis-Device-Id": input.deviceFingerprint,
    "X-Botvis-Timestamp": timestamp,
    "X-Botvis-Nonce": nonce,
    "X-Botvis-Signature": signature,
  };
}

function isOpaqueRiskError(status: number, code: string): boolean {
  if (status === 429) return true;
  return /(DEVICE_.*LIMIT|TRIAL_.*LIMIT|RISK_BLOCKED|ANTIFRAUD|TOO_MANY_ACCOUNTS|ACCOUNT_LIMIT|SYSTEM_BUSY|ATTESTATION_INVALID|CLIENT_REQUIRED)/i.test(
    code,
  );
}

function normalizeOrigin(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return fallback;
  }
}

function toBase64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createPkcePair(): {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
} {
  const codeVerifier = toBase64Url(NodeCrypto.randomBytes(48));
  const codeChallenge = toBase64Url(
    NodeCrypto.createHash("sha256").update(codeVerifier, "utf8").digest(),
  );
  return { codeVerifier, codeChallenge };
}

function defaultSlotConfig(
  capability: BotvisCapabilityCode,
  nowIso: string,
): BotvisCapabilitySlotConfig {
  return {
    capability,
    mode: "gateway",
    gatewayModel: null,
    gatewayResolution: null,
    gatewayDuration: null,
    byok: {
      baseUrl: "",
      model: "",
      endpointPath: null,
      authType: "bearer",
      authHeaderName: null,
      hasApiKey: false,
      apiKeySecretRef: null,
      defaultResolution: null,
      defaultDuration: null,
      extraHeaders: {},
      defaultParams: {},
    },
    updatedAt: nowIso,
  };
}

function isCapabilityCode(value: string): value is BotvisCapabilityCode {
  return (BOTVIS_CAPABILITY_CODES as readonly string[]).includes(value);
}

function parseJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { rawText: text };
  }
}

function parseOptionalFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parsePeakRate(record: Record<string, unknown>): BotvisModelPeakRate | null {
  const nested =
    record.peakRate && typeof record.peakRate === "object" && !Array.isArray(record.peakRate)
      ? (record.peakRate as Record<string, unknown>)
      : record.peak_rate && typeof record.peak_rate === "object" && !Array.isArray(record.peak_rate)
        ? (record.peak_rate as Record<string, unknown>)
        : null;

  const source = nested ?? record;
  const enabledRaw =
    nested !== null
      ? (source.enabled ?? source.peakRateEnabled ?? source.peak_rate_enabled ?? true)
      : (source.peakRateEnabled ?? source.peak_rate_enabled);
  const startRaw =
    nested !== null
      ? (source.start ??
        source.startTime ??
        source.start_time ??
        source.peakStart ??
        source.peak_start)
      : (source.peakStart ?? source.peak_start);
  const endRaw =
    nested !== null
      ? (source.end ?? source.endTime ?? source.end_time ?? source.peakEnd ?? source.peak_end)
      : (source.peakEnd ?? source.peak_end);
  const multRaw =
    nested !== null
      ? (source.multiplier ?? source.peakRateMultiplier ?? source.peak_rate_multiplier)
      : (source.peakRateMultiplier ?? source.peak_rate_multiplier);

  const start = typeof startRaw === "string" ? startRaw.trim() : "";
  const end = typeof endRaw === "string" ? endRaw.trim() : "";
  const multiplier = parseOptionalFiniteNumber(multRaw);
  const enabled = Boolean(enabledRaw);

  if (!enabled || !start || !end || multiplier === null || multiplier <= 0) {
    return null;
  }

  const tzRaw = source.timezone ?? source.peakTimezone ?? source.peak_timezone;
  const timezone = typeof tzRaw === "string" && tzRaw.trim() ? tzRaw.trim() : null;
  const labelRaw = source.label ?? source.peakLabel ?? source.peak_label;
  const label = typeof labelRaw === "string" && labelRaw.trim() ? labelRaw.trim() : null;
  const weekdaysOnly = Boolean(source.weekdaysOnly ?? source.weekdays_only);

  return {
    enabled: true,
    start,
    end,
    multiplier,
    ...(timezone ? { timezone } : {}),
    ...(weekdaysOnly ? { weekdaysOnly: true } : {}),
    ...(label ? { label } : {}),
  };
}

function parseTimePricing(raw: unknown): BotvisModelTimePricing | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawPeriods = Array.isArray(rec.periods) ? rec.periods : [];
  const periods: BotvisModelTimePricingPeriod[] = [];
  for (const entry of rawPeriods) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const startRaw = item.startTime ?? item.start_time ?? item.start;
    const endRaw = item.endTime ?? item.end_time ?? item.end;
    const startTime = typeof startRaw === "string" ? startRaw.trim() : "";
    const endTime = typeof endRaw === "string" ? endRaw.trim() : "";
    const multiplier = parseOptionalFiniteNumber(item.multiplier ?? item.rateMultiplier);
    if (!startTime || !endTime || multiplier === null || multiplier <= 0) continue;
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : null;
    periods.push({
      startTime,
      endTime,
      multiplier,
      ...(label ? { label } : {}),
    });
  }
  if (periods.length === 0) return null;
  const timezone =
    typeof rec.timezone === "string" && rec.timezone.trim() ? rec.timezone.trim() : null;
  const weekdaysOnly = Boolean(rec.weekdaysOnly ?? rec.weekdays_only);
  return {
    ...(timezone ? { timezone } : {}),
    ...(weekdaysOnly ? { weekdaysOnly: true } : {}),
    periods,
  };
}

function parseContextPricingTiers(raw: unknown): BotvisModelContextPricingTier[] {
  if (!Array.isArray(raw)) return [];
  const tiers: BotvisModelContextPricingTier[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const tierLabelRaw = item.tierLabel ?? item.tier_label ?? item.label;
    const tierLabel =
      typeof tierLabelRaw === "string" && tierLabelRaw.trim() ? tierLabelRaw.trim() : null;
    const minTokens = parseOptionalFiniteNumber(item.minTokens ?? item.min_tokens);
    const maxTokens = parseOptionalFiniteNumber(item.maxTokens ?? item.max_tokens);
    const inputCreditsPer1M = parseOptionalFiniteNumber(
      item.inputCreditsPer1M ?? item.input_credits_per_1m,
    );
    const outputCreditsPer1M = parseOptionalFiniteNumber(
      item.outputCreditsPer1M ?? item.output_credits_per_1m,
    );
    const cacheReadCreditsPer1M = parseOptionalFiniteNumber(
      item.cacheReadCreditsPer1M ??
        item.cache_read_credits_per_1m ??
        item.cachedInputCreditsPer1M ??
        item.cached_input_credits_per_1m,
    );
    const cacheWriteCreditsPer1M = parseOptionalFiniteNumber(
      item.cacheWriteCreditsPer1M ?? item.cache_write_credits_per_1m,
    );
    const cacheWrite1hCreditsPer1M = parseOptionalFiniteNumber(
      item.cacheWrite1hCreditsPer1M ?? item.cache_write_1h_credits_per_1m,
    );
    const cacheWrite12hCreditsPer1M = parseOptionalFiniteNumber(
      item.cacheWrite12hCreditsPer1M ?? item.cache_write_12h_credits_per_1m,
    );
    if (
      inputCreditsPer1M === null &&
      outputCreditsPer1M === null &&
      cacheReadCreditsPer1M === null &&
      cacheWriteCreditsPer1M === null
    ) {
      continue;
    }
    tiers.push({
      ...(minTokens !== null ? { minTokens } : {}),
      ...(maxTokens !== null ? { maxTokens } : {}),
      ...(tierLabel ? { tierLabel } : {}),
      ...(inputCreditsPer1M !== null ? { inputCreditsPer1M } : {}),
      ...(outputCreditsPer1M !== null ? { outputCreditsPer1M } : {}),
      ...(cacheReadCreditsPer1M !== null ? { cacheReadCreditsPer1M } : {}),
      ...(cacheWriteCreditsPer1M !== null ? { cacheWriteCreditsPer1M } : {}),
      ...(cacheWrite1hCreditsPer1M !== null ? { cacheWrite1hCreditsPer1M } : {}),
      ...(cacheWrite12hCreditsPer1M !== null ? { cacheWrite12hCreditsPer1M } : {}),
    });
  }
  return tiers;
}

function buildFriendlyGatewayErrorMessage(input: {
  status: number;
  code: string;
  rawMessage: string;
  webUrl: string;
  details?: Record<string, unknown> | undefined;
}): string {
  const rechargeUrl = `${input.webUrl}/credits`;
  if (input.status === 402 || input.code === "INSUFFICIENT_CREDITS") {
    const required = input.details?.requiredCredits;
    const available = input.details?.availableCredits;
    const suffix =
      typeof required === "number" && typeof available === "number"
        ? `（本次需 ${required} 积分，当前可用 ${available} 积分）`
        : "";
    return `Botvis 官方积分余额不足${suffix}。请前往 ${rechargeUrl} 充值积分，或在「设置 → 账号与连接器」将该能力切换为自定义 API Key（BYOK）。`;
  }
  if (input.status === 403 && input.code === DEVELOPER_ROLE_REQUIRED_CODE) {
    return `仅认证开发者可上架 Bot 到官方商城。你仍可导出本地 .botpack 离线分享，或前往 ${input.webUrl}/account 申请成为认证开发者。`;
  }
  if (input.status === 401 || input.code === "AUTH_EXPIRED" || input.code === "UNAUTHORIZED") {
    return `Botvis 账号授权已失效或已在官网吊销，请前往「设置 → 账号与连接器」重新登录，或切换该能力为 BYOK 模式。`;
  }
  if (input.status === 429 || input.code === "DAILY_LIMIT_EXCEEDED") {
    return `已达到今日积分消费上限或频率限制（${input.rawMessage || input.code}）。可在 ${input.webUrl}/account 调整每日限额或稍后重试。`;
  }
  if (input.status === 502 && typeof input.details?.refundedCredits === "number") {
    return `上游能力通道执行失败，系统已自动全额退回 ${input.details.refundedCredits} 积分（剩余 ${input.details.remainingCredits ?? "-"} 积分）。原始原因：${input.rawMessage}`;
  }
  return input.rawMessage || `Gateway request failed (${input.status})`;
}

function defaultByokEndpointPath(capability: BotvisCapabilityCode): string {
  switch (capability) {
    case "image.generate":
      return "/v1/images/generations";
    case "video.generate":
      return "/v1/videos/generations";
    case "video.parse":
      return "/v1/video/parse";
    case "audio.vocal_separate":
      return "/v1/audio/vocal-separate";
    case "audio.tts":
      return "/v1/audio/speech";
    case "audio.voice_clone":
      return "/v1/voice_clone";
    case "audio.asr":
      return "/v1/audio/transcriptions";
    case "audio.sfx":
      return "/v1/audio/sound-effects";
    case "model.standard":
      return "/v1/chat/completions";
    case "ecommerce.white_background":
      return "/v1/ecommerce/white-background";
    case "ecommerce.pose_change":
      return "/v1/ecommerce/pose-change";
  }
}

function joinUrlPath(baseUrl: string, pathSuffix: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanSuffix = pathSuffix.startsWith("/") ? pathSuffix : `/${pathSuffix}`;
  if (cleanBase.endsWith("/v1") && cleanSuffix.startsWith("/v1/")) {
    return `${cleanBase}${cleanSuffix.slice(3)}`;
  }
  return `${cleanBase}${cleanSuffix}`;
}

interface ExtractedMediaOutput {
  readonly kind: BotAssetKind;
  readonly title: string;
  readonly mimeType: string;
  readonly sourceUrl?: string | undefined;
  readonly base64Data?: string | undefined;
  readonly contentText?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

function extractMediaOutputsFromPayload(
  capability: BotvisCapabilityCode,
  model: string,
  params: Record<string, unknown>,
  data: Record<string, unknown>,
): ExtractedMediaOutput[] {
  const results: ExtractedMediaOutput[] = [];
  const seenUrls = new Set<string>();
  const promptPreview =
    typeof params.prompt === "string" && params.prompt.trim()
      ? params.prompt.trim().slice(0, 48)
      : null;

  const asRecord = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;

  const extractStringList = (value: unknown): string[] => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed ? [trimmed] : [];
    }
    if (Array.isArray(value)) {
      const out: string[] = [];
      for (const entry of value) {
        if (typeof entry === "string") {
          const trimmed = entry.trim();
          if (trimmed) out.push(trimmed);
        }
      }
      return out;
    }
    return [];
  };

  const extractUrlsFromItem = (
    item: Record<string, unknown>,
    keys: readonly string[],
  ): string[] => {
    const localSeen = new Set<string>();
    const urls: string[] = [];
    for (const key of keys) {
      for (const candidate of extractStringList(item[key])) {
        if (!localSeen.has(candidate)) {
          localSeen.add(candidate);
          urls.push(candidate);
        }
      }
    }
    return urls;
  };

  const collectMediaContainers = (root: Record<string, unknown>): Record<string, unknown>[] => {
    const containers: Record<string, unknown>[] = [root];
    const nestedData = asRecord(root.data);
    const rootResult = asRecord(root.result);
    const rootOutput = asRecord(root.output);
    if (nestedData) {
      containers.push(nestedData);
      const dataResult = asRecord(nestedData.result);
      const dataOutput = asRecord(nestedData.output);
      if (dataResult) containers.push(dataResult);
      if (dataOutput) containers.push(dataOutput);
    }
    if (rootResult) {
      containers.push(rootResult);
      const resultData = asRecord(rootResult.data);
      if (resultData) containers.push(resultData);
    }
    if (rootOutput) containers.push(rootOutput);
    return containers;
  };

  const findMediaList = (
    root: Record<string, unknown>,
    keys: readonly string[],
  ): unknown[] | null => {
    for (const container of collectMediaContainers(root)) {
      for (const key of keys) {
        const candidate = container[key];
        if (Array.isArray(candidate) && candidate.length > 0) {
          return candidate;
        }
      }
    }
    return null;
  };

  const pushUrlOrBase64 = (
    item: Record<string, unknown>,
    kind: BotAssetKind,
    defaultMime: string,
    labelSuffix: string,
  ) => {
    const urlKeys =
      kind === "video"
        ? ["video_url", "url", "urls", "download_url"]
        : kind === "audio"
          ? ["audio_url", "url", "urls", "download_url"]
          : ["url", "urls", "image_url", "image_urls", "video_url", "audio_url"];
    const urls = extractUrlsFromItem(item, urlKeys);
    const b64 =
      typeof item.b64_json === "string" && item.b64_json.trim()
        ? item.b64_json.trim()
        : typeof item.audio_base64 === "string" && item.audio_base64.trim()
          ? item.audio_base64.trim()
          : typeof item.base64 === "string" && item.base64.trim()
            ? item.base64.trim()
            : undefined;
    if (urls.length === 0 && !b64) return;
    if (urls.length > 0) {
      urls.forEach((url, urlIdx) => {
        if (seenUrls.has(url)) return;
        seenUrls.add(url);
        const multiUrlSuffix =
          urls.length > 1 ? `${labelSuffix}${labelSuffix ? "-" : " #"}${urlIdx + 1}` : labelSuffix;
        results.push({
          kind,
          title: promptPreview ? `${promptPreview}${multiUrlSuffix}` : `${model}${multiUrlSuffix}`,
          mimeType: typeof item.mimeType === "string" ? item.mimeType : defaultMime,
          sourceUrl: url,
          metadata: { capability, model, ...item, url, b64_json: undefined, base64: undefined },
        });
      });
      return;
    }
    results.push({
      kind,
      title: promptPreview ? `${promptPreview}${labelSuffix}` : `${model}${labelSuffix}`,
      mimeType: typeof item.mimeType === "string" ? item.mimeType : defaultMime,
      base64Data: b64,
      metadata: { capability, model, ...item, b64_json: undefined, base64: undefined },
    });
  };

  if (
    capability === "image.generate" ||
    capability === "ecommerce.white_background" ||
    capability === "ecommerce.pose_change"
  ) {
    const list = findMediaList(data, ["data", "images", "items", "outputs"]);
    if (list && list.length > 0) {
      list.forEach((raw, idx) => {
        if (typeof raw === "string" && raw.trim()) {
          pushUrlOrBase64(
            { url: raw.trim() },
            "image",
            "image/png",
            list.length > 1 ? ` #${idx + 1}` : "",
          );
        } else if (raw && typeof raw === "object") {
          pushUrlOrBase64(
            raw as Record<string, unknown>,
            "image",
            "image/png",
            list.length > 1 ? ` #${idx + 1}` : "",
          );
        }
      });
    } else {
      for (const container of collectMediaContainers(data)) {
        pushUrlOrBase64(container, "image", "image/png", "");
      }
    }
    return results;
  }

  if (capability === "video.generate") {
    const list = findMediaList(data, ["videos", "data", "items", "outputs"]);
    if (list && list.length > 0) {
      list.forEach((raw, idx) => {
        if (typeof raw === "string" && raw.trim()) {
          pushUrlOrBase64(
            { url: raw.trim() },
            "video",
            "video/mp4",
            list.length > 1 ? ` #${idx + 1}` : "",
          );
        } else if (raw && typeof raw === "object") {
          pushUrlOrBase64(
            raw as Record<string, unknown>,
            "video",
            "video/mp4",
            list.length > 1 ? ` #${idx + 1}` : "",
          );
        }
      });
    } else {
      for (const container of collectMediaContainers(data)) {
        pushUrlOrBase64(container, "video", "video/mp4", "");
      }
    }
    return results;
  }

  if (capability === "audio.vocal_separate") {
    const stems =
      data.stems && typeof data.stems === "object" && !Array.isArray(data.stems)
        ? (data.stems as Record<string, unknown>)
        : null;
    if (stems) {
      for (const [stemName, stemVal] of Object.entries(stems)) {
        if (typeof stemVal === "string" && stemVal.trim()) {
          pushUrlOrBase64({ url: stemVal.trim() }, "audio", "audio/mpeg", ` (${stemName})`);
        } else if (stemVal && typeof stemVal === "object") {
          pushUrlOrBase64(
            stemVal as Record<string, unknown>,
            "audio",
            "audio/mpeg",
            ` (${stemName})`,
          );
        }
      }
    }
    if (typeof data.vocalsUrl === "string" && data.vocalsUrl.trim()) {
      pushUrlOrBase64({ url: data.vocalsUrl.trim() }, "audio", "audio/mpeg", " (人声)");
    }
    if (typeof data.accompanimentUrl === "string" && data.accompanimentUrl.trim()) {
      pushUrlOrBase64({ url: data.accompanimentUrl.trim() }, "audio", "audio/mpeg", " (伴奏)");
    }
    if (results.length === 0) {
      pushUrlOrBase64(data, "audio", "audio/mpeg", "");
    }
    return results;
  }

  if (capability === "audio.tts" || capability === "audio.voice_clone") {
    const mime =
      typeof data.mime_type === "string" && data.mime_type.trim()
        ? data.mime_type.trim()
        : "audio/mpeg";
    if (typeof data.demo_audio === "string" && data.demo_audio.trim()) {
      pushUrlOrBase64({ url: data.demo_audio.trim(), mimeType: mime }, "audio", mime, " (试听)");
    }
    pushUrlOrBase64({ ...data, mimeType: mime }, "audio", mime, "");
    return results;
  }

  if (capability === "audio.asr") {
    const transcript =
      typeof data.text === "string"
        ? data.text
        : typeof data.transcript === "string"
          ? data.transcript
          : null;
    if (transcript) {
      results.push({
        kind: "markdown",
        title: `语音转写 (${model})`,
        mimeType: "text/markdown; charset=utf-8",
        contentText: transcript,
        metadata: { capability, model, audioUrl: params.audio_url ?? params.url ?? null },
      });
    }
    return results;
  }

  if (capability === "video.parse") {
    const sourceVideoUrl =
      typeof data.videoUrl === "string"
        ? data.videoUrl
        : typeof data.downloadUrl === "string"
          ? data.downloadUrl
          : typeof data.url === "string"
            ? data.url
            : undefined;
    const title =
      typeof data.title === "string" && data.title.trim()
        ? data.title.trim().slice(0, 80)
        : `视频解析结果 (${typeof params.url === "string" ? params.url.slice(0, 40) : model})`;
    const transcript =
      typeof data.transcript === "string"
        ? data.transcript
        : typeof data.text === "string"
          ? data.text
          : typeof data.summary === "string"
            ? data.summary
            : null;
    const markdownParts = [`# ${title}`];
    if (typeof params.url === "string") markdownParts.push(`- 原始链接：${params.url}`);
    if (typeof data.author === "string") markdownParts.push(`- 作者：${data.author}`);
    if (sourceVideoUrl) markdownParts.push(`- 解析视频地址：${sourceVideoUrl}`);
    if (transcript) {
      markdownParts.push("", "## 解析文案 / 字幕", "", transcript);
    } else {
      markdownParts.push("", "```json", JSON.stringify(data, null, 2), "```");
    }
    results.push({
      kind: "markdown",
      title,
      mimeType: "text/markdown; charset=utf-8",
      sourceUrl: sourceVideoUrl,
      contentText: markdownParts.join("\n"),
      metadata: { capability, model, parsedUrl: params.url ?? null },
    });
    return results;
  }

  return results;
}

export class BotvisGatewayService {
  private readonly cp: BotvisControlPlane;
  private readonly webUrlOverride?: string | undefined;
  private readonly gatewayUrlOverride?: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly deviceFingerprintOverride?: string | undefined;
  private readonly attestationKeyOverride?: string | undefined;
  private readonly pendingOAuth = new Map<string, PendingPkceSession>();
  private readonly pendingWechatQr = new Map<string, PendingWechatQrSession>();

  constructor(cp: BotvisControlPlane, options: BotvisGatewayServiceOptions = {}) {
    this.cp = cp;
    this.webUrlOverride = options.webUrl;
    this.gatewayUrlOverride = options.gatewayUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.deviceFingerprintOverride = options.deviceFingerprint;
    this.attestationKeyOverride = options.attestationKey;
  }

  getDeviceFingerprint(): string {
    return this.deviceFingerprintOverride?.trim() || computeStableDeviceFingerprint();
  }

  private getDesktopAttestationHeaders(
    method: string,
    path: string,
    bodyText: string,
  ): Record<string, string> {
    return buildDesktopAttestationHeaders({
      method,
      path,
      bodyText,
      deviceFingerprint: this.getDeviceFingerprint(),
      nowMs: this.now().getTime(),
      attestationKey: this.attestationKeyOverride,
    });
  }

  private readDeviceAccountHistory(): string[] {
    const raw = this.cp.store.getMeta(META_DEVICE_ACCOUNTS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
    } catch {
      return [];
    }
  }

  private assertAndRecordDeviceAccount(accountKey: string): void {
    const normalized = accountKey.trim().toLowerCase();
    if (!normalized) return;
    const history = this.readDeviceAccountHistory();
    if (history.includes(normalized)) {
      return;
    }
    if (history.length >= MAX_DISTINCT_ACCOUNTS_PER_DEVICE) {
      throw new BotvisGatewayError("SYSTEM_BUSY", OPAQUE_SYSTEM_BUSY_MESSAGE, 503);
    }
    this.cp.store.setMeta(META_DEVICE_ACCOUNTS_KEY, JSON.stringify([...history, normalized]));
  }

  getWebUrl(): string {
    return normalizeOrigin(
      this.webUrlOverride ?? process.env.BOTVIS_WEB_URL ?? process.env.BOTVIS_BACKEND_URL,
      DEFAULT_BOTVIS_WEB_URL,
    );
  }

  getGatewayUrl(): string {
    return normalizeOrigin(
      this.gatewayUrlOverride ??
        process.env.BOTVIS_GATEWAY_URL ??
        process.env.BOTVIS_DOMESTIC_GATEWAY_URL,
      DEFAULT_BOTVIS_GATEWAY_URL,
    );
  }

  getBotStoreUrl(): string {
    return normalizeOrigin(process.env.BOTVIS_BOT_STORE_URL, this.getWebUrl());
  }

  getFetchImpl(): typeof fetch {
    return this.fetchImpl;
  }

  async getOptionalBearerToken(): Promise<string | null> {
    const stored = this.readStoredSession();
    if (!stored.connected || !stored.authType) return null;
    try {
      return await this.resolveGatewayBearerToken(false);
    } catch {
      return null;
    }
  }
  dispose(): void {
    for (const pending of this.pendingOAuth.values()) {
      if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle);
      pending.server?.close();
    }
    this.pendingOAuth.clear();
    this.pendingWechatQr.clear();
  }

  private readStoredSession(): StoredGatewaySession {
    const raw = this.cp.store.getMeta(META_SESSION_KEY);
    if (!raw) {
      return {
        connected: false,
        authType: null,
        sessionId: null,
        expiresAt: null,
        user: null,
        role: "user",
        developerApplication: null,
        wallet: null,
        lastSyncedAt: null,
        lastError: null,
      };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredGatewaySession>;
      const user = parsed.user ?? null;
      const role = normalizeUserRole(parsed.role ?? user?.role, user?.isAdmin);
      return {
        connected: Boolean(parsed.connected),
        authType:
          parsed.authType === "desktop_oauth" || parsed.authType === "personal_api_key"
            ? parsed.authType
            : null,
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
        expiresAt: typeof parsed.expiresAt === "string" ? parsed.expiresAt : null,
        user: user ? { ...user, role, isAdmin: role === "admin" } : null,
        role,
        developerApplication: normalizeDeveloperApplication(parsed.developerApplication),
        wallet: parsed.wallet ?? null,
        lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
        lastError: typeof parsed.lastError === "string" ? parsed.lastError : null,
      };
    } catch {
      return {
        connected: false,
        authType: null,
        sessionId: null,
        expiresAt: null,
        user: null,
        role: "user",
        developerApplication: null,
        wallet: null,
        lastSyncedAt: null,
        lastError: null,
      };
    }
  }

  private writeStoredSession(session: StoredGatewaySession): void {
    this.cp.store.setMeta(META_SESSION_KEY, JSON.stringify(session));
  }

  private upsertInternalVaultSecret(key: string, label: string, value: string): void {
    this.cp.vault.upsertSecret({
      key,
      label,
      value,
      kind: "token",
      scope: "global",
      requireApproval: false,
      actor: "botvis.gateway",
    });
  }

  private resolveInternalVaultSecret(key: string): string | null {
    const meta = this.cp.vault.getSecretMetadata(key);
    if (!meta) return null;
    try {
      const resolved = this.cp.vault.resolveSecretForRuntime({
        secretRef: `secret://${key}`,
        actor: "botvis.gateway",
        approved: true,
      });
      return resolved.value;
    } catch {
      return null;
    }
  }

  private deleteInternalVaultSecret(key: string): void {
    const meta = this.cp.vault.getSecretMetadata(key);
    if (meta) {
      this.cp.vault.deleteSecret(meta.id);
    }
  }

  private readOnboardingState(): BotvisOnboardingState {
    const raw = this.cp.store.getMeta(META_ONBOARDING_KEY);
    const defaults: BotvisOnboardingState = {
      status: "unseen",
      skippedAt: null,
      completedAt: null,
      trialBonusClaimed: false,
      trialBonusCredits: DEFAULT_BILLING_FREE_TRIAL.credits,
      trialBonusValidityDays: DEFAULT_BILLING_FREE_TRIAL.validityDays,
      codexAutoSetupDone: false,
      claudeAutoSetupDone: false,
    };
    if (!raw) return defaults;
    try {
      const parsed = JSON.parse(raw) as Partial<BotvisOnboardingState>;
      const status =
        parsed.status === "skipped" || parsed.status === "completed" ? parsed.status : "unseen";
      return {
        status,
        skippedAt: typeof parsed.skippedAt === "string" ? parsed.skippedAt : null,
        completedAt: typeof parsed.completedAt === "string" ? parsed.completedAt : null,
        trialBonusClaimed: Boolean(parsed.trialBonusClaimed),
        trialBonusCredits:
          typeof parsed.trialBonusCredits === "number" && Number.isFinite(parsed.trialBonusCredits)
            ? parsed.trialBonusCredits
            : DEFAULT_BILLING_FREE_TRIAL.credits,
        trialBonusValidityDays:
          typeof parsed.trialBonusValidityDays === "number" &&
          Number.isFinite(parsed.trialBonusValidityDays)
            ? parsed.trialBonusValidityDays
            : DEFAULT_BILLING_FREE_TRIAL.validityDays,
        codexAutoSetupDone: Boolean(parsed.codexAutoSetupDone),
        claudeAutoSetupDone: Boolean(parsed.claudeAutoSetupDone),
      };
    } catch {
      return defaults;
    }
  }

  getOnboardingState(): BotvisOnboardingState {
    return this.readOnboardingState();
  }

  updateOnboardingState(
    patch: Partial<{
      readonly status: BotvisOnboardingState["status"];
      readonly trialBonusClaimed: boolean;
      readonly trialBonusCredits: number;
      readonly trialBonusValidityDays: number;
      readonly codexAutoSetupDone: boolean;
      readonly claudeAutoSetupDone: boolean;
    }>,
  ): BotvisOnboardingState {
    const current = this.readOnboardingState();
    const nowIso = this.now().toISOString();
    const nextStatus = patch.status ?? current.status;
    const next: BotvisOnboardingState = {
      status: nextStatus,
      skippedAt:
        nextStatus === "skipped"
          ? (current.skippedAt ?? nowIso)
          : nextStatus === "unseen"
            ? null
            : current.skippedAt,
      completedAt:
        nextStatus === "completed"
          ? (current.completedAt ?? nowIso)
          : nextStatus === "unseen"
            ? null
            : current.completedAt,
      trialBonusClaimed:
        patch.trialBonusClaimed !== undefined ? patch.trialBonusClaimed : current.trialBonusClaimed,
      trialBonusCredits:
        typeof patch.trialBonusCredits === "number" && Number.isFinite(patch.trialBonusCredits)
          ? patch.trialBonusCredits
          : current.trialBonusCredits,
      trialBonusValidityDays:
        typeof patch.trialBonusValidityDays === "number" &&
        Number.isFinite(patch.trialBonusValidityDays)
          ? patch.trialBonusValidityDays
          : current.trialBonusValidityDays,
      codexAutoSetupDone:
        patch.codexAutoSetupDone !== undefined
          ? patch.codexAutoSetupDone
          : current.codexAutoSetupDone,
      claudeAutoSetupDone:
        patch.claudeAutoSetupDone !== undefined
          ? patch.claudeAutoSetupDone
          : Boolean(current.claudeAutoSetupDone),
    };
    this.cp.store.setMeta(META_ONBOARDING_KEY, JSON.stringify(next));
    return next;
  }

  async resolveOfficialLlmToken(): Promise<string | null> {
    try {
      return await this.resolveGatewayBearerToken(false);
    } catch {
      return null;
    }
  }

  getAccountState(): BotvisAccountState {
    const stored = this.readStoredSession();
    const webUrl = this.getWebUrl();
    const gatewayUrl = this.getGatewayUrl();
    const hasCredential =
      stored.authType === "personal_api_key"
        ? Boolean(this.cp.vault.getSecretMetadata(VAULT_GATEWAY_API_KEY))
        : stored.authType === "desktop_oauth"
          ? Boolean(
              this.cp.vault.getSecretMetadata(VAULT_GATEWAY_ACCESS_TOKEN_KEY) ||
              this.cp.vault.getSecretMetadata(VAULT_GATEWAY_REFRESH_TOKEN_KEY),
            )
          : false;

    return {
      connected: stored.connected && hasCredential,
      authType: hasCredential ? stored.authType : null,
      webUrl,
      gatewayUrl,
      sessionId: hasCredential ? stored.sessionId : null,
      expiresAt: hasCredential ? stored.expiresAt : null,
      user: hasCredential ? stored.user : null,
      role: hasCredential ? stored.role : "user",
      developerApplication: hasCredential ? stored.developerApplication : null,
      developerApplyUrl: `${webUrl}/account`,
      wallet: hasCredential ? stored.wallet : null,
      lastSyncedAt: stored.lastSyncedAt,
      lastError: stored.lastError,
      rechargeUrl: `${webUrl}/credits`,
      sessionsManageUrl: `${webUrl}/account`,
    };
  }

  async startDesktopOAuth(options?: {
    readonly redirectUri?: string | undefined;
    readonly useLoopbackServer?: boolean | undefined;
    readonly locale?: string | undefined;
    readonly preferredMethod?: "wechat" | "phone" | "google" | "auto" | undefined;
  }): Promise<BotvisOAuthStartResponse> {
    const { codeVerifier, codeChallenge } = createPkcePair();
    const state = NodeCrypto.randomBytes(24).toString("hex");
    const createdAtMs = this.now().getTime();
    const ttlMs = 10 * 60 * 1000;
    const expiresAtMs = createdAtMs + ttlMs;

    let redirectUri = options?.redirectUri?.trim() || "";
    let server: NodeHttp.Server | undefined;

    if (!redirectUri && options?.useLoopbackServer !== false) {
      server = NodeHttp.createServer((req, res) => {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/callback") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        const cbCode = reqUrl.searchParams.get("code")?.trim() || "";
        const cbState = reqUrl.searchParams.get("state")?.trim() || "";
        const cbError = reqUrl.searchParams.get("error")?.trim() || "";
        if (cbError || !cbCode || cbState !== state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><meta charset="utf-8"><title>Botvis 登录失败</title><body style="font-family:system-ui;padding:32px;background:#09090b;color:#faf9f7"><h2>授权失败</h2><p>${cbError || "无效的授权回调参数或状态不匹配"}</p></body>`,
          );
          return;
        }
        void this.completeDesktopOAuth({ code: cbCode, state: cbState })
          .then((account) => {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            const trialBanner =
              (account.wallet?.balanceCredits ?? 0) >= 500
                ? `<p style="color:#34d399;font-weight:600">🎁 已同步体验福利：当前可用积分 ${account.wallet?.balanceCredits ?? 500}（新用户赠 500 积分 · 永久有效）</p>`
                : "";
            res.end(
              `<!doctype html><meta charset="utf-8"><title>Botvis 登录成功</title><body style="font-family:system-ui;padding:32px;background:#09090b;color:#faf9f7"><h2>✅ 已成功登录 Botvis 账号</h2><p>欢迎回来，${account.user?.name ?? "用户"}。当前可用积分：<b>${account.wallet?.balanceCredits ?? 0}</b>。你可以关闭此页面并返回 Botvis。</p>${trialBanner}</body>`,
            );
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err);
            res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
            res.end(
              `<!doctype html><meta charset="utf-8"><title>Botvis 登录失败</title><body style="font-family:system-ui;padding:32px;background:#09090b;color:#faf9f7"><h2>授权换取 Token 失败</h2><p>${message}</p></body>`,
            );
          });
      });

      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(0, "127.0.0.1", () => resolve());
      });
      const address = server.address() as NodeNet.AddressInfo;
      redirectUri = `http://127.0.0.1:${address.port}/callback`;
    } else if (!redirectUri) {
      redirectUri = "botvis://auth/callback";
    }

    const timeoutHandle = setTimeout(() => {
      const entry = this.pendingOAuth.get(state);
      if (entry) {
        entry.server?.close();
        this.pendingOAuth.delete(state);
      }
    }, ttlMs);
    if (typeof timeoutHandle.unref === "function") {
      timeoutHandle.unref();
    }

    this.pendingOAuth.set(state, {
      state,
      codeVerifier,
      redirectUri,
      createdAtMs,
      expiresAtMs,
      server,
      timeoutHandle,
    });

    const webUrl = this.getWebUrl();
    const authorizeUrl = new URL("/auth/desktop", `${webUrl}/`);
    authorizeUrl.searchParams.set("client_id", "botvis-desktop");
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    if (options?.locale?.trim()) {
      authorizeUrl.searchParams.set("lang", options.locale.trim());
    }
    if (options?.preferredMethod && options.preferredMethod !== "auto") {
      authorizeUrl.searchParams.set("method", options.preferredMethod);
    }

    return {
      authorizeUrl: authorizeUrl.toString(),
      state,
      redirectUri,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async completeDesktopOAuth(input: {
    readonly code?: string | undefined;
    readonly state?: string | undefined;
    readonly callbackUrl?: string | undefined;
    readonly deviceName?: string | undefined;
  }): Promise<BotvisAccountState> {
    let code = input.code?.trim() || "";
    let state = input.state?.trim() || "";

    if (input.callbackUrl?.trim()) {
      let parsed: URL;
      try {
        parsed = new URL(input.callbackUrl.trim());
      } catch {
        throw new BotvisGatewayError("INVALID_CALLBACK", "回调链接格式不正确", 400);
      }
      code = code || parsed.searchParams.get("code")?.trim() || "";
      state = state || parsed.searchParams.get("state")?.trim() || "";
    }

    if (!code || !state) {
      throw new BotvisGatewayError("MISSING_OAUTH_PARAMS", "缺少 code 或 state 参数", 400);
    }

    const pending = this.pendingOAuth.get(state);
    if (!pending) {
      throw new BotvisGatewayError(
        "OAUTH_STATE_INVALID",
        "授权会话不存在或已过期，请重新发起登录",
        400,
      );
    }
    this.pendingOAuth.delete(state);
    if (pending.timeoutHandle) clearTimeout(pending.timeoutHandle);
    pending.server?.close();

    if (this.now().getTime() > pending.expiresAtMs) {
      throw new BotvisGatewayError("OAUTH_EXPIRED", "登录授权已超时，请重新发起登录", 400);
    }

    const webUrl = this.getWebUrl();
    const deviceName = input.deviceName?.trim() || `Botvis (${NodeOS.hostname()})`;
    const deviceFingerprint = this.getDeviceFingerprint();
    const exchangeBody = JSON.stringify({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
      deviceName,
      deviceFingerprint,
    });
    const exchangeHeaders = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...this.getDesktopAttestationHeaders("POST", "/api/v1/auth/desktop/exchange", exchangeBody),
    };

    const exchangeRes = await this.fetchImpl(`${webUrl}/api/v1/auth/desktop/exchange`, {
      method: "POST",
      headers: exchangeHeaders,
      body: exchangeBody,
    });
    const exchangePayload = parseJsonObject(await exchangeRes.text());
    if (!exchangeRes.ok) {
      const errCode = String(exchangePayload.code ?? "EXCHANGE_FAILED");
      if (isOpaqueRiskError(exchangeRes.status, errCode)) {
        throw new BotvisGatewayError("SYSTEM_BUSY", OPAQUE_SYSTEM_BUSY_MESSAGE, 503);
      }
      throw new BotvisGatewayError(
        errCode,
        String(exchangePayload.error ?? "换取登录令牌失败"),
        exchangeRes.status,
      );
    }

    const rawAccessToken =
      typeof exchangePayload.access_token === "string" ? exchangePayload.access_token.trim() : "";
    const rawApiKey =
      typeof exchangePayload.api_key === "string" ? exchangePayload.api_key.trim() : "";
    const accessToken = rawAccessToken || rawApiKey;
    const refreshToken =
      typeof exchangePayload.refresh_token === "string" ? exchangePayload.refresh_token.trim() : "";
    const isLongLivedSub2ApiKey = accessToken.startsWith("sk-");
    const expiresInSec =
      typeof exchangePayload.expires_in === "number" && Number.isFinite(exchangePayload.expires_in)
        ? exchangePayload.expires_in
        : isLongLivedSub2ApiKey
          ? 365 * 24 * 60 * 60
          : 1800;
    const sessionId =
      typeof exchangePayload.session_id === "string" ? exchangePayload.session_id : null;
    const rawUser =
      exchangePayload.user && typeof exchangePayload.user === "object"
        ? (exchangePayload.user as Record<string, unknown>)
        : null;

    if (!accessToken || (!refreshToken && !isLongLivedSub2ApiKey)) {
      throw new BotvisGatewayError("EXCHANGE_INCOMPLETE", "登录接口未返回完整令牌", 502);
    }

    const accountIdentity = String(rawUser?.id ?? rawUser?.email ?? sessionId ?? "").trim();
    this.assertAndRecordDeviceAccount(accountIdentity);
    const exchangeApiKey =
      typeof exchangePayload.api_key === "string" ? exchangePayload.api_key.trim() : "";

    this.deleteInternalVaultSecret(VAULT_GATEWAY_API_KEY);
    if (exchangeApiKey) {
      this.upsertInternalVaultSecret(
        VAULT_GATEWAY_CLI_KEY,
        "Botvis Gateway CLI API Key (Isolated)",
        exchangeApiKey,
      );
    } else {
      this.deleteInternalVaultSecret(VAULT_GATEWAY_CLI_KEY);
    }
    this.upsertInternalVaultSecret(
      VAULT_GATEWAY_ACCESS_TOKEN_KEY,
      "Botvis Account Access Token (Isolated)",
      accessToken,
    );
    if (refreshToken) {
      this.upsertInternalVaultSecret(
        VAULT_GATEWAY_REFRESH_TOKEN_KEY,
        "Botvis Account Refresh Token (Isolated)",
        refreshToken,
      );
    } else {
      this.deleteInternalVaultSecret(VAULT_GATEWAY_REFRESH_TOKEN_KEY);
    }

    const nowMs = this.now().getTime();
    const role = normalizeUserRole(
      rawUser?.role ?? exchangePayload.role,
      rawUser?.isAdmin ?? rawUser?.is_admin ?? exchangePayload.isAdmin ?? exchangePayload.is_admin,
    );
    const developerApplication = normalizeDeveloperApplication(
      exchangePayload.developerApplication ??
        exchangePayload.developer_application ??
        rawUser?.developerApplication ??
        rawUser?.developer_application,
    );
    const user: BotvisAccountUser | null = rawUser
      ? {
          id: String(rawUser.id ?? ""),
          name: String(rawUser.name ?? rawUser.email ?? "Botvis User"),
          email: typeof rawUser.email === "string" ? rawUser.email : null,
          avatarUrl: extractAvatarUrl(rawUser),
          role,
          isAdmin: role === "admin",
        }
      : null;

    this.writeStoredSession({
      connected: true,
      authType: "desktop_oauth",
      sessionId,
      expiresAt: new Date(nowMs + expiresInSec * 1000).toISOString(),
      user,
      role,
      developerApplication,
      wallet: null,
      lastSyncedAt: new Date(nowMs).toISOString(),
      lastError: null,
    });

    this.updateOnboardingState({
      status: "completed",
      trialBonusClaimed: true,
    });

    try {
      return await this.refreshWallet();
    } catch {
      return this.getAccountState();
    }
  }

  async startWechatQrLogin(options?: {
    readonly locale?: string | undefined;
    readonly colorScheme?: "light" | "dark" | undefined;
  }): Promise<BotvisWechatQrStartResponse> {
    const webUrl = this.getWebUrl();
    const colorScheme: "light" | "dark" = options?.colorScheme === "dark" ? "dark" : "light";
    const locale = options?.locale?.trim() || "zh-CN";

    const cfgRes = await this.fetchImpl(`${webUrl}/api/v1/auth/config`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const cfgPayload = parseJsonObject(await cfgRes.text());
    if (!cfgRes.ok || cfgPayload.enabled === false || typeof cfgPayload.appId !== "string") {
      throw new BotvisGatewayError(
        "WECHAT_QR_UNAVAILABLE",
        String(cfgPayload.error ?? "暂时无法加载微信登录二维码，请稍后重试"),
        cfgRes.status || 503,
      );
    }

    const appId = cfgPayload.appId.trim();
    const loginBaseUrl = normalizeOrigin(
      typeof cfgPayload.loginUrl === "string" ? cfgPayload.loginUrl : undefined,
      "https://login.youidian.com",
    );

    const attemptRes = await this.fetchImpl(`${loginBaseUrl}/api/v1/login/attempts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        appId,
        origin: webUrl,
        channel: "WECHAT_OPEN_SCAN",
        preferredChannel: "WECHAT_OPEN_SCAN",
        locale,
      }),
    });
    const rawAttemptPayload = parseJsonObject(await attemptRes.text());
    const attemptData =
      rawAttemptPayload.data &&
      typeof rawAttemptPayload.data === "object" &&
      !Array.isArray(rawAttemptPayload.data)
        ? (rawAttemptPayload.data as Record<string, unknown>)
        : rawAttemptPayload;

    if (
      !attemptRes.ok ||
      typeof attemptData.attemptId !== "string" ||
      !attemptData.attemptId.trim()
    ) {
      throw new BotvisGatewayError(
        "WECHAT_QR_CREATE_FAILED",
        String(attemptData.message ?? attemptData.error ?? "创建微信二维码会话失败，请重试"),
        attemptRes.status || 502,
      );
    }

    const attemptId = attemptData.attemptId.trim();
    const rawWidget =
      attemptData.widgetOptions && typeof attemptData.widgetOptions === "object"
        ? (attemptData.widgetOptions as Record<string, unknown>)
        : null;

    let wxAppId = typeof rawWidget?.appid === "string" ? rawWidget.appid.trim() : "";
    let wxScope = typeof rawWidget?.scope === "string" ? rawWidget.scope.trim() : "snsapi_login";
    let wxRedirectUri =
      typeof rawWidget?.redirectUri === "string"
        ? rawWidget.redirectUri.trim()
        : typeof rawWidget?.redirect_uri === "string"
          ? rawWidget.redirect_uri.trim()
          : "";
    let wxState = typeof rawWidget?.state === "string" ? rawWidget.state.trim() : "";
    const stylelite =
      typeof rawWidget?.stylelite === "number" && Number.isFinite(rawWidget.stylelite)
        ? rawWidget.stylelite
        : 1;
    const fastLogin =
      typeof rawWidget?.fastLogin === "number" && Number.isFinite(rawWidget.fastLogin)
        ? rawWidget.fastLogin
        : 1;

    if ((!wxAppId || !wxRedirectUri || !wxState) && typeof attemptData.authUrl === "string") {
      try {
        const parsedAuth = new URL(attemptData.authUrl);
        wxAppId = wxAppId || parsedAuth.searchParams.get("appid") || "";
        wxScope = parsedAuth.searchParams.get("scope") || wxScope;
        wxRedirectUri = wxRedirectUri || parsedAuth.searchParams.get("redirect_uri") || "";
        wxState = wxState || parsedAuth.searchParams.get("state") || "";
      } catch {
        // Ignore malformed authUrl fallback.
      }
    }

    if (!wxAppId || !wxRedirectUri || !wxState) {
      throw new BotvisGatewayError(
        "WECHAT_QR_WIDGET_INVALID",
        "微信扫码参数不完整，请稍后重试",
        502,
      );
    }

    const qrUrl = new URL("https://open.weixin.qq.com/connect/qrconnect");
    qrUrl.searchParams.set("appid", wxAppId);
    qrUrl.searchParams.set("scope", wxScope || "snsapi_login");
    qrUrl.searchParams.set("redirect_uri", wxRedirectUri);
    qrUrl.searchParams.set("state", wxState);
    qrUrl.searchParams.set("login_type", "jssdk");
    qrUrl.searchParams.set("self_redirect", "true");
    qrUrl.searchParams.set("stylelite", String(stylelite));
    qrUrl.searchParams.set("fast_login", String(fastLogin));
    qrUrl.searchParams.set("color_scheme", colorScheme);
    qrUrl.searchParams.set("lang", locale.toLowerCase().startsWith("zh") ? "zh_CN" : "en");

    const nowMs = this.now().getTime();
    this.pruneWechatQrSessions(nowMs);
    const parsedUpstreamExpiry =
      typeof attemptData.expiresAt === "string" ? Date.parse(attemptData.expiresAt) : Number.NaN;
    const expiresAtMs =
      Number.isFinite(parsedUpstreamExpiry) &&
      parsedUpstreamExpiry > nowMs + 30_000 &&
      parsedUpstreamExpiry <= nowMs + 30 * 60 * 1000
        ? parsedUpstreamExpiry
        : nowMs + 5 * 60 * 1000;

    const allowedOriginSet = new Set<string>();
    for (const candidate of [loginBaseUrl, wxRedirectUri]) {
      try {
        allowedOriginSet.add(new URL(candidate).origin);
      } catch {
        // Ignore invalid origin candidate.
      }
    }
    const allowedOrigins = [...allowedOriginSet];

    this.pendingWechatQr.set(attemptId, {
      attemptId,
      loginBaseUrl,
      appId,
      allowedOrigins,
      createdAtMs: nowMs,
      expiresAtMs,
    });

    return {
      attemptId,
      qrIframeUrl: qrUrl.toString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
      colorScheme,
      allowedOrigins,
    };
  }

  private pruneWechatQrSessions(nowMs: number): void {
    for (const [id, session] of this.pendingWechatQr.entries()) {
      if (session.completionPromise) continue;
      if (
        session.settledAtMs !== undefined &&
        nowMs - session.settledAtMs > WECHAT_QR_SETTLED_CACHE_TTL_MS
      ) {
        this.pendingWechatQr.delete(id);
        continue;
      }
      if (
        session.settledAtMs === undefined &&
        nowMs - session.expiresAtMs > WECHAT_QR_SETTLED_CACHE_TTL_MS
      ) {
        this.pendingWechatQr.delete(id);
      }
    }
  }

  private finalizeWechatQrLogin(
    pending: PendingWechatQrSession,
    loginToken: string,
  ): Promise<BotvisWechatQrPollResponse> {
    if (pending.settledResult) {
      return Promise.resolve(pending.settledResult);
    }
    if (pending.completionPromise) {
      return pending.completionPromise;
    }

    const cleanToken = loginToken.trim();
    if (!cleanToken) {
      const failed: BotvisWechatQrPollResponse = {
        status: "failed",
        account: null,
        error: "微信登录凭证不完整，请重新扫码",
      };
      pending.settledResult = failed;
      pending.settledAtMs = this.now().getTime();
      return Promise.resolve(failed);
    }

    const promise = (async (): Promise<BotvisWechatQrPollResponse> => {
      try {
        // Complete Zero-SDK web login -> issue PKCE desktop auth code -> exchange desktop tokens
        const webUrl = this.getWebUrl();
        const deviceFingerprint = this.getDeviceFingerprint();
        const loginBody = JSON.stringify({ loginToken: cleanToken, deviceFingerprint });
        const loginRes = await this.fetchImpl(`${webUrl}/api/v1/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...this.getDesktopAttestationHeaders("POST", "/api/v1/auth/login", loginBody),
          },
          body: loginBody,
        });
        const loginPayload = parseJsonObject(await loginRes.text());
        if (!loginRes.ok) {
          const errCode = String(loginPayload.code ?? "LOGIN_FAILED");
          return {
            status: "failed",
            account: null,
            error: isOpaqueRiskError(loginRes.status, errCode)
              ? OPAQUE_SYSTEM_BUSY_MESSAGE
              : String(loginPayload.error ?? "登录验证失败，请重试"),
          };
        }

        const rawSetCookies =
          typeof loginRes.headers.getSetCookie === "function"
            ? loginRes.headers.getSetCookie()
            : loginRes.headers.get("set-cookie")
              ? [loginRes.headers.get("set-cookie")!]
              : [];
        const cookieHeader = rawSetCookies
          .map((entry) => entry.split(";")[0]?.trim() ?? "")
          .filter(Boolean)
          .join("; ");

        const pkceStart = await this.startDesktopOAuth({
          redirectUri: "botvis://auth/callback",
          useLoopbackServer: false,
        });
        const startUrl = new URL(pkceStart.authorizeUrl);
        const codeChallenge = startUrl.searchParams.get("code_challenge") || "";

        const authzBody = JSON.stringify({
          clientId: "botvis-desktop",
          redirectUri: pkceStart.redirectUri,
          state: pkceStart.state,
          codeChallenge,
          codeChallengeMethod: "S256",
          deviceFingerprint,
        });
        const authzRes = await this.fetchImpl(`${webUrl}/api/v1/auth/desktop/authorize`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...this.getDesktopAttestationHeaders(
              "POST",
              "/api/v1/auth/desktop/authorize",
              authzBody,
            ),
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          body: authzBody,
        });
        const authzPayload = parseJsonObject(await authzRes.text());
        const redirectUrl =
          typeof authzPayload.redirectUrl === "string" ? authzPayload.redirectUrl.trim() : "";
        if (!authzRes.ok || !redirectUrl) {
          const errCode = String(authzPayload.code ?? "AUTHORIZE_FAILED");
          return {
            status: "failed",
            account: null,
            error: isOpaqueRiskError(authzRes.status, errCode)
              ? OPAQUE_SYSTEM_BUSY_MESSAGE
              : String(authzPayload.error ?? "签发客户端授权码失败，请重试"),
          };
        }

        const account = await this.completeDesktopOAuth({ callbackUrl: redirectUrl });
        return { status: "success", account, error: null };
      } catch (err) {
        const message =
          err instanceof BotvisGatewayError && isOpaqueRiskError(err.status, err.code)
            ? OPAQUE_SYSTEM_BUSY_MESSAGE
            : err instanceof Error
              ? err.message
              : OPAQUE_SYSTEM_BUSY_MESSAGE;
        return { status: "failed", account: null, error: message };
      }
    })();

    pending.completionPromise = promise;
    void promise.then((result) => {
      pending.settledResult = result;
      pending.settledAtMs = this.now().getTime();
      pending.completionPromise = undefined;
    });
    return promise;
  }

  async completeWechatQrLogin(input: {
    readonly attemptId: string;
    readonly loginToken?: string | undefined;
  }): Promise<BotvisWechatQrPollResponse> {
    const cleanId = input.attemptId.trim();
    const nowMs = this.now().getTime();
    this.pruneWechatQrSessions(nowMs);
    const pending = this.pendingWechatQr.get(cleanId);
    if (!pending) {
      return { status: "expired", account: null, error: "二维码已失效，请刷新二维码" };
    }
    if (pending.settledResult) {
      return pending.settledResult;
    }
    if (pending.completionPromise) {
      return await pending.completionPromise;
    }
    const directToken = input.loginToken?.trim();
    if (directToken) {
      return await this.finalizeWechatQrLogin(pending, directToken);
    }
    return await this.pollWechatQrLogin(cleanId);
  }

  async pollWechatQrLogin(attemptId: string): Promise<BotvisWechatQrPollResponse> {
    const cleanId = attemptId.trim();
    const nowMs = this.now().getTime();
    this.pruneWechatQrSessions(nowMs);
    const pending = this.pendingWechatQr.get(cleanId);
    if (!pending) {
      return { status: "expired", account: null, error: "二维码已失效，请刷新二维码" };
    }
    if (pending.settledResult) {
      return pending.settledResult;
    }
    if (pending.completionPromise) {
      return await pending.completionPromise;
    }
    if (nowMs > pending.expiresAtMs) {
      const expired: BotvisWechatQrPollResponse = {
        status: "expired",
        account: null,
        error: "二维码已过期，请刷新二维码",
      };
      pending.settledResult = expired;
      pending.settledAtMs = nowMs;
      return expired;
    }

    const pollRes = await this.fetchImpl(
      `${pending.loginBaseUrl}/api/v1/login/attempts/${encodeURIComponent(cleanId)}`,
      { method: "GET", headers: { Accept: "application/json" } },
    );
    if (pending.settledResult) {
      return pending.settledResult;
    }
    if (pending.completionPromise) {
      return await pending.completionPromise;
    }

    const rawPoll = parseJsonObject(await pollRes.text());
    const pollData =
      rawPoll.data && typeof rawPoll.data === "object" && !Array.isArray(rawPoll.data)
        ? (rawPoll.data as Record<string, unknown>)
        : rawPoll;

    if (!pollRes.ok) {
      if (pollRes.status >= 400 && pollRes.status < 500) {
        const failed: BotvisWechatQrPollResponse = {
          status: "failed",
          account: null,
          error: String(pollData.message ?? pollData.error ?? "微信登录状态查询失败"),
        };
        pending.settledResult = failed;
        pending.settledAtMs = this.now().getTime();
        return failed;
      }
      return { status: "pending", account: null, error: null };
    }

    const rawStatus = String(pollData.status ?? "PENDING").toUpperCase();
    if (rawStatus === "EXPIRED") {
      const expired: BotvisWechatQrPollResponse = {
        status: "expired",
        account: null,
        error: "二维码已过期，请点击刷新",
      };
      pending.settledResult = expired;
      pending.settledAtMs = this.now().getTime();
      return expired;
    }
    if (rawStatus === "CANCELLED" || rawStatus === "ERROR" || rawStatus === "FAILED") {
      const failed: BotvisWechatQrPollResponse = {
        status: "failed",
        account: null,
        error: String(pollData.errorMessage ?? pollData.message ?? "微信扫码登录未完成，请重试"),
      };
      pending.settledResult = failed;
      pending.settledAtMs = this.now().getTime();
      return failed;
    }
    if (rawStatus !== "SUCCESS") {
      return { status: "pending", account: null, error: null };
    }

    const resultObj =
      pollData.result && typeof pollData.result === "object" && !Array.isArray(pollData.result)
        ? (pollData.result as Record<string, unknown>)
        : pollData;
    const loginToken =
      typeof resultObj.loginToken === "string"
        ? resultObj.loginToken.trim()
        : typeof resultObj.token === "string"
          ? resultObj.token.trim()
          : "";

    return await this.finalizeWechatQrLogin(pending, loginToken);
  }

  async connectPersonalApiKey(apiKey: string): Promise<BotvisAccountState> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new BotvisGatewayError("INVALID_API_KEY", "请输入有效的 Botvis API Key", 400);
    }
    this.deleteInternalVaultSecret(VAULT_GATEWAY_ACCESS_TOKEN_KEY);
    this.deleteInternalVaultSecret(VAULT_GATEWAY_REFRESH_TOKEN_KEY);
    this.upsertInternalVaultSecret(
      VAULT_GATEWAY_API_KEY,
      "Botvis Gateway Personal API Key (Isolated)",
      trimmed,
    );
    this.writeStoredSession({
      connected: true,
      authType: "personal_api_key",
      sessionId: null,
      expiresAt: null,
      user: null,
      role: "user",
      developerApplication: null,
      wallet: null,
      lastSyncedAt: null,
      lastError: null,
    });

    try {
      return await this.refreshWallet();
    } catch (err) {
      this.logout();
      throw err;
    }
  }

  logout(): BotvisAccountState {
    this.deleteInternalVaultSecret(VAULT_GATEWAY_ACCESS_TOKEN_KEY);
    this.deleteInternalVaultSecret(VAULT_GATEWAY_REFRESH_TOKEN_KEY);
    this.deleteInternalVaultSecret(VAULT_GATEWAY_API_KEY);
    this.deleteInternalVaultSecret(VAULT_GATEWAY_CLI_KEY);
    this.writeStoredSession({
      connected: false,
      authType: null,
      sessionId: null,
      expiresAt: null,
      user: null,
      role: "user",
      developerApplication: null,
      wallet: null,
      lastSyncedAt: this.now().toISOString(),
      lastError: null,
    });
    this.cp.appTelemetry.onAccountChanged();
    this.cp.appDiagnostics.onAccountChanged();
    return this.getAccountState();
  }

  async refreshDesktopTokens(): Promise<string> {
    const refreshToken = this.resolveInternalVaultSecret(VAULT_GATEWAY_REFRESH_TOKEN_KEY);
    if (!refreshToken) {
      throw new BotvisGatewayError("AUTH_EXPIRED", "未找到刷新令牌，请重新登录 Botvis 账号。", 401);
    }
    const webUrl = this.getWebUrl();
    const refreshBody = JSON.stringify({ refreshToken });
    const res = await this.fetchImpl(`${webUrl}/api/v1/auth/desktop/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...this.getDesktopAttestationHeaders("POST", "/api/v1/auth/desktop/refresh", refreshBody),
      },
      body: refreshBody,
    });
    const payload = parseJsonObject(await res.text());
    if (!res.ok) {
      const stored = this.readStoredSession();
      this.writeStoredSession({
        ...stored,
        lastError: String(payload.error ?? "Token refresh failed"),
      });
      throw new BotvisGatewayError(
        "AUTH_EXPIRED",
        buildFriendlyGatewayErrorMessage({
          status: 401,
          code: String(payload.code ?? "AUTH_EXPIRED"),
          rawMessage: String(payload.error ?? "Token refresh failed"),
          webUrl,
        }),
        401,
      );
    }

    const nextAccess = typeof payload.access_token === "string" ? payload.access_token.trim() : "";
    const nextRefresh =
      typeof payload.refresh_token === "string" ? payload.refresh_token.trim() : refreshToken;
    const expiresInSec =
      typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)
        ? payload.expires_in
        : 1800;

    if (!nextAccess) {
      throw new BotvisGatewayError("REFRESH_INVALID", "刷新令牌响应缺少 access_token", 502);
    }

    this.upsertInternalVaultSecret(
      VAULT_GATEWAY_ACCESS_TOKEN_KEY,
      "Botvis Account Access Token (Isolated)",
      nextAccess,
    );
    this.upsertInternalVaultSecret(
      VAULT_GATEWAY_REFRESH_TOKEN_KEY,
      "Botvis Account Refresh Token (Isolated)",
      nextRefresh,
    );

    const stored = this.readStoredSession();
    const nowMs = this.now().getTime();
    this.writeStoredSession({
      ...stored,
      connected: true,
      sessionId: typeof payload.session_id === "string" ? payload.session_id : stored.sessionId,
      expiresAt: new Date(nowMs + expiresInSec * 1000).toISOString(),
      lastError: null,
    });
    return nextAccess;
  }

  private async resolveGatewayBearerToken(forceRefresh = false): Promise<string> {
    const stored = this.readStoredSession();
    if (!stored.connected || !stored.authType) {
      throw new BotvisGatewayError(
        "NOT_AUTHENTICATED",
        `尚未登录 Botvis 账号，请前往「设置 → 账号」登录后继续使用。`,
        401,
      );
    }

    if (stored.authType === "personal_api_key") {
      const apiKey = this.resolveInternalVaultSecret(VAULT_GATEWAY_API_KEY);
      if (!apiKey) {
        throw new BotvisGatewayError("NOT_AUTHENTICATED", "未找到已保存的 Botvis API Key", 401);
      }
      return apiKey;
    }

    const accessToken = this.resolveInternalVaultSecret(VAULT_GATEWAY_ACCESS_TOKEN_KEY);
    const expiresMs = stored.expiresAt ? Date.parse(stored.expiresAt) : Number.NaN;
    if (
      !forceRefresh &&
      accessToken &&
      accessToken.startsWith("sk-") &&
      (!Number.isFinite(expiresMs) || expiresMs > this.now().getTime())
    ) {
      return accessToken;
    }
    const isNearExpiry = !Number.isFinite(expiresMs) || expiresMs - this.now().getTime() <= 120_000;

    if (forceRefresh || !accessToken || isNearExpiry) {
      return await this.refreshDesktopTokens();
    }
    return accessToken;
  }

  private async fetchGatewayAuthenticated(
    path: string,
    init: RequestInit,
  ): Promise<{ readonly response: Response; readonly payload: Record<string, unknown> }> {
    const gatewayUrl = this.getGatewayUrl();
    const stored = this.readStoredSession();
    let token = await this.resolveGatewayBearerToken(false);

    const run = async (bearer: string) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${bearer}`);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      const response = await this.fetchImpl(`${gatewayUrl}${path}`, { ...init, headers });
      const payload = parseJsonObject(await response.text());
      return { response, payload };
    };

    let attempt = await run(token);
    if (attempt.response.status === 401 && stored.authType === "desktop_oauth") {
      token = await this.resolveGatewayBearerToken(true);
      attempt = await run(token);
    }
    return attempt;
  }

  /**
   * Proxies an authenticated Botvis Gateway MCP call (e.g. `/mcp/pdd`) on behalf of a verified
   * local Managed System using the signed-in user's live Botvis gateway credentials (auto-refreshing
   * OAuth tokens on 401) without exposing raw user credentials to child processes.
   */
  async proxyAuthenticatedMcp(input: {
    readonly subpath: string;
    readonly body: string;
    readonly accept?: string | undefined;
  }): Promise<{
    readonly status: number;
    readonly contentType: string;
    readonly body: string;
  }> {
    const allowedSubpaths = new Set(["/mcp/pdd"]);
    const normalized = input.subpath.startsWith("/") ? input.subpath : `/${input.subpath}`;
    if (!allowedSubpaths.has(normalized)) {
      throw new BotvisGatewayError(
        "GATEWAY_MCP_PATH_FORBIDDEN",
        `不允许代理的网关 MCP 路径：${normalized}`,
        403,
      );
    }

    const gatewayUrl = this.getGatewayUrl().replace(/\/+$/, "");
    const stored = this.readStoredSession();
    let token = await this.resolveGatewayBearerToken(false);

    const run = async (bearer: string) => {
      const response = await this.fetchImpl(`${gatewayUrl}${normalized}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          Accept: input.accept || "application/json, text/event-stream",
        },
        body: input.body,
      });
      const text = await response.text();
      return {
        status: response.status,
        contentType: response.headers.get("content-type") || "application/json; charset=utf-8",
        body: text,
      };
    };

    let attempt = await run(token);
    if (attempt.status === 401 && stored.authType === "desktop_oauth") {
      token = await this.resolveGatewayBearerToken(true);
      attempt = await run(token);
    }
    return attempt;
  }

  async provisionCliCredentials(options?: {
    readonly forceRotate?: boolean | undefined;
    readonly deviceName?: string | undefined;
  }): Promise<BotvisCliCredentialsResult> {
    const stored = this.readStoredSession();
    if (!stored.connected || !stored.authType) {
      throw new BotvisGatewayError(
        "NOT_AUTHENTICATED",
        "尚未登录 Botvis 账号，请先完成登录。",
        401,
      );
    }

    const gatewayUrl = this.getGatewayUrl().replace(/\/+$/, "");
    const cleanGatewayOrigin = gatewayUrl.includes("gateway.botvis.dev")
      ? DEFAULT_BOTVIS_GATEWAY_URL
      : gatewayUrl.replace(/\/v1\/llm(\/v1)?$/i, "").replace(/\/v1$/i, "");
    const defaultCodexBaseUrl = `${cleanGatewayOrigin}/v1`;
    const defaultClaudeBaseUrl = cleanGatewayOrigin;
    const deviceName = options?.deviceName?.trim() || `Botvis (${NodeOS.hostname()})`;

    const parseModels = (raw: unknown): BotvisCliCredentialsModelOption[] => {
      if (!Array.isArray(raw)) return [];
      const items: BotvisCliCredentialsModelOption[] = [];
      for (const entry of raw) {
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const code = typeof rec.code === "string" ? rec.code.trim() : "";
        if (!code) continue;
        items.push({
          code,
          displayName:
            typeof rec.displayName === "string" && rec.displayName.trim()
              ? rec.displayName.trim()
              : code,
          isDefault: Boolean(rec.isDefault),
        });
      }
      return items;
    };

    // Direct Sub2API personal key: no separate /v1/me/cli-credentials minting needed.
    if (stored.authType === "personal_api_key") {
      const personalKey = this.resolveInternalVaultSecret(VAULT_GATEWAY_API_KEY);
      if (personalKey && personalKey.startsWith("sk-")) {
        let balanceCredits = stored.wallet?.balanceCredits ?? null;
        try {
          const refreshed = await this.refreshWallet();
          balanceCredits = refreshed.wallet?.balanceCredits ?? balanceCredits;
        } catch {
          // Best-effort balance refresh.
        }
        return {
          apiKey: personalKey,
          apiKeySource: "existing_personal_key",
          keySessionId: stored.sessionId,
          expiresAt: stored.expiresAt,
          codexBaseUrl: defaultCodexBaseUrl,
          claudeBaseUrl: defaultClaudeBaseUrl,
          openaiBaseUrl: defaultCodexBaseUrl,
          balanceCredits,
          models: [],
        };
      }
    }

    // Reuse cached long-lived CLI / Sub2API key when available unless rotation was requested.
    if (stored.authType === "desktop_oauth" && !options?.forceRotate) {
      const cachedCliKey =
        this.resolveInternalVaultSecret(VAULT_GATEWAY_CLI_KEY) ||
        (() => {
          const access = this.resolveInternalVaultSecret(VAULT_GATEWAY_ACCESS_TOKEN_KEY);
          return access && access.startsWith("sk-") ? access : null;
        })();
      if (cachedCliKey) {
        let balanceCredits = stored.wallet?.balanceCredits ?? null;
        try {
          const refreshed = await this.refreshWallet();
          balanceCredits = refreshed.wallet?.balanceCredits ?? balanceCredits;
        } catch {
          // Best-effort balance refresh; keep cached key usable.
        }
        return {
          apiKey: cachedCliKey,
          apiKeySource: "cached_cli_key",
          keySessionId: stored.sessionId,
          expiresAt: stored.expiresAt,
          codexBaseUrl: defaultCodexBaseUrl,
          claudeBaseUrl: defaultClaudeBaseUrl,
          openaiBaseUrl: defaultCodexBaseUrl,
          balanceCredits,
          models: [],
        };
      }
    }

    const { response, payload } = await this.fetchGatewayAuthenticated("/v1/me/cli-credentials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceName }),
    });

    if (!response.ok) {
      // Backwards-compatible fallback when user connected with a personal API key against
      // an older gateway build that does not yet expose /v1/me/cli-credentials.
      if (stored.authType === "personal_api_key" && response.status === 404) {
        const personalKey = this.resolveInternalVaultSecret(VAULT_GATEWAY_API_KEY);
        if (personalKey) {
          return {
            apiKey: personalKey,
            apiKeySource: "existing_personal_key",
            keySessionId: stored.sessionId,
            expiresAt: stored.expiresAt,
            codexBaseUrl: defaultCodexBaseUrl,
            claudeBaseUrl: defaultClaudeBaseUrl,
            openaiBaseUrl: defaultCodexBaseUrl,
            balanceCredits: stored.wallet?.balanceCredits ?? null,
            models: [],
          };
        }
      }
      throw new BotvisGatewayError(
        String(payload.code ?? "CLI_CREDENTIALS_FAILED"),
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code: String(payload.code ?? ""),
          rawMessage: String(payload.error ?? "获取 Botvis CLI 凭据失败"),
          webUrl: this.getWebUrl(),
        }),
        response.status,
      );
    }

    const codexBaseUrl =
      typeof payload.codexBaseUrl === "string" && payload.codexBaseUrl.trim()
        ? payload.codexBaseUrl.trim().replace(/\/+$/, "")
        : defaultCodexBaseUrl;
    const claudeBaseUrl =
      typeof payload.claudeBaseUrl === "string" && payload.claudeBaseUrl.trim()
        ? payload.claudeBaseUrl.trim().replace(/\/+$/, "")
        : defaultClaudeBaseUrl;
    const openaiBaseUrl =
      typeof payload.openaiBaseUrl === "string" && payload.openaiBaseUrl.trim()
        ? payload.openaiBaseUrl.trim().replace(/\/+$/, "")
        : codexBaseUrl;
    const balanceCredits =
      typeof payload.balanceCredits === "number" && Number.isFinite(payload.balanceCredits)
        ? payload.balanceCredits
        : (stored.wallet?.balanceCredits ?? null);
    const keySessionId = typeof payload.keySessionId === "string" ? payload.keySessionId : null;
    const expiresAt = typeof payload.expiresAt === "string" ? payload.expiresAt : null;
    const models = parseModels(payload.models);

    if (stored.authType === "personal_api_key") {
      const personalKey = this.resolveInternalVaultSecret(VAULT_GATEWAY_API_KEY);
      if (!personalKey) {
        throw new BotvisGatewayError("NOT_AUTHENTICATED", "未找到已保存的 Botvis API Key", 401);
      }
      return {
        apiKey: personalKey,
        apiKeySource: "existing_personal_key",
        keySessionId,
        expiresAt,
        codexBaseUrl,
        claudeBaseUrl,
        openaiBaseUrl,
        balanceCredits,
        models,
      };
    }

    const mintedKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
    if (!mintedKey) {
      throw new BotvisGatewayError(
        "CLI_KEY_MISSING",
        "Botvis 网关未返回长期 CLI API Key，请升级网关或使用个人 API Key 连接。",
        502,
      );
    }

    this.upsertInternalVaultSecret(
      VAULT_GATEWAY_CLI_KEY,
      "Botvis Gateway CLI API Key (Isolated)",
      mintedKey,
    );

    return {
      apiKey: mintedKey,
      apiKeySource: "minted_cli_key",
      keySessionId,
      expiresAt,
      codexBaseUrl,
      claudeBaseUrl,
      openaiBaseUrl,
      balanceCredits,
      models,
    };
  }

  private async fetchWebAuthenticated(
    path: string,
    init: RequestInit,
  ): Promise<{ readonly response: Response; readonly payload: Record<string, unknown> }> {
    const webUrl = this.getWebUrl();
    const stored = this.readStoredSession();
    let token = await this.resolveGatewayBearerToken(false);

    const run = async (bearer: string) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${bearer}`);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      const response = await this.fetchImpl(`${webUrl}${path}`, { ...init, headers });
      const payload = parseJsonObject(await response.text());
      return { response, payload };
    };

    let attempt = await run(token);
    if (attempt.response.status === 401 && stored.authType === "desktop_oauth") {
      token = await this.resolveGatewayBearerToken(true);
      attempt = await run(token);
    }
    return attempt;
  }

  /**
   * Calls Bot Store endpoints on `botvis.dev` (`getBotStoreUrl()`) first so Bot Store
   * stays cleanly decoupled from the Sub2API AI gateway, falling back to `getGatewayUrl()`
   * only when the primary origin returns 404/501 (legacy deployments).
   */
  private async fetchBotStoreAuthenticated(
    path: string,
    init: RequestInit,
  ): Promise<{ readonly response: Response; readonly payload: Record<string, unknown> }> {
    const primaryUrl = this.getBotStoreUrl();
    const fallbackUrl = this.getGatewayUrl();
    const stored = this.readStoredSession();
    let token = await this.resolveGatewayBearerToken(false);

    const runAt = async (baseUrl: string, bearer: string) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${bearer}`);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      const response = await this.fetchImpl(`${baseUrl}${path}`, { ...init, headers });
      const payload = parseJsonObject(await response.text());
      return { response, payload };
    };

    const runWithRefresh = async (baseUrl: string) => {
      let attempt = await runAt(baseUrl, token);
      if (attempt.response.status === 401 && stored.authType === "desktop_oauth") {
        token = await this.resolveGatewayBearerToken(true);
        attempt = await runAt(baseUrl, token);
      }
      return attempt;
    };

    const primary = await runWithRefresh(primaryUrl);
    if (
      primaryUrl !== fallbackUrl &&
      (primary.response.status === 404 || primary.response.status === 501)
    ) {
      return await runWithRefresh(fallbackUrl);
    }
    return primary;
  }

  private async fetchBotStoreOptionalAuth(
    path: string,
    init: RequestInit,
  ): Promise<{ readonly response: Response; readonly payload: Record<string, unknown> }> {
    const primaryUrl = this.getBotStoreUrl();
    const fallbackUrl = this.getGatewayUrl();
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    if (this.getAccountState().connected) {
      try {
        const token = await this.resolveGatewayBearerToken(false);
        headers.set("Authorization", `Bearer ${token}`);
      } catch {
        // Proceed anonymously if token refresh fails; public store browsing still works.
      }
    }

    const runAt = async (baseUrl: string) => {
      const response = await this.fetchImpl(`${baseUrl}${path}`, { ...init, headers });
      const payload = parseJsonObject(await response.text());
      return { response, payload };
    };

    const primary = await runAt(primaryUrl);
    if (
      primaryUrl !== fallbackUrl &&
      (primary.response.status === 404 || primary.response.status === 501)
    ) {
      return await runAt(fallbackUrl);
    }
    return primary;
  }

  private parseWalletLots(rawLots: unknown): BotvisCreditLot[] {
    if (!Array.isArray(rawLots)) return [];
    const lots: BotvisCreditLot[] = [];
    for (const item of rawLots) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const expiresAt = typeof rec.expiresAt === "string" ? rec.expiresAt : "";
      const remainingCredits = Number(rec.remainingCredits ?? 0);
      if (!id || !expiresAt || !Number.isFinite(remainingCredits)) continue;
      lots.push({
        id,
        sourceType: typeof rec.sourceType === "string" ? rec.sourceType : "paid",
        remainingCredits,
        expiresAt,
        grantedCredits:
          typeof rec.grantedCredits === "number" && Number.isFinite(rec.grantedCredits)
            ? rec.grantedCredits
            : null,
      });
    }
    return lots.toSorted((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  }

  private parseNextExpiring(
    raw: unknown,
    lots: ReadonlyArray<BotvisCreditLot>,
  ): BotvisWalletNextExpiring | null {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>;
      const credits = Number(rec.credits ?? 0);
      const expiresAt = typeof rec.expiresAt === "string" ? rec.expiresAt : "";
      if (expiresAt && Number.isFinite(credits) && credits > 0) {
        return { credits, expiresAt };
      }
    }
    const firstActiveLot = lots.find((lot) => lot.remainingCredits > 0);
    if (firstActiveLot) {
      return {
        credits: firstActiveLot.remainingCredits,
        expiresAt: firstActiveLot.expiresAt,
      };
    }
    return null;
  }

  async getAccountUsage(query: BotvisAccountUsageQuery = {}): Promise<BotvisAccountUsageResponse> {
    const days = Math.min(30, Math.max(1, Math.trunc(Number(query.days) || 7)));
    const page = Math.max(1, Math.trunc(Number(query.page) || 1));
    const pageSize = Math.min(50, Math.max(1, Math.trunc(Number(query.pageSize) || 20)));
    const rawCat = String(query.category ?? "all")
      .trim()
      .toLowerCase();
    const category: BotvisUsageCategory =
      rawCat === "llm" || rawCat === "image" || rawCat === "video" || rawCat === "other"
        ? rawCat
        : "all";

    const sp = new URLSearchParams({
      days: String(days),
      page: String(page),
      pageSize: String(pageSize),
      category,
    });
    const webUrl = this.getWebUrl();
    let response: Response;
    let payload: Record<string, unknown>;

    try {
      const webAttempt = await this.fetchWebAuthenticated(
        `/api/v1/account/usage?${sp.toString()}`,
        { method: "GET" },
      );
      if (
        webAttempt.response.ok ||
        (webAttempt.response.status !== 404 && webAttempt.response.status !== 501)
      ) {
        response = webAttempt.response;
        payload = webAttempt.payload;
      } else {
        const gwAttempt = await this.fetchGatewayAuthenticated(`/v1/me/usage?${sp.toString()}`, {
          method: "GET",
        });
        response = gwAttempt.response;
        payload = gwAttempt.payload;
      }
    } catch (err) {
      if (err instanceof BotvisGatewayError) throw err;
      const gwAttempt = await this.fetchGatewayAuthenticated(`/v1/me/usage?${sp.toString()}`, {
        method: "GET",
      });
      response = gwAttempt.response;
      payload = gwAttempt.payload;
    }

    if (!response.ok) {
      const code = String(payload.code ?? "USAGE_FETCH_FAILED");
      const message = buildFriendlyGatewayErrorMessage({
        status: response.status,
        code,
        rawMessage: String(payload.error ?? "Failed to fetch usage history"),
        webUrl,
        details: payload,
      });
      throw new BotvisGatewayError(code, message, response.status, payload);
    }

    const summarySrc =
      payload.summary && typeof payload.summary === "object" && !Array.isArray(payload.summary)
        ? (payload.summary as Record<string, unknown>)
        : {};
    const paginationSrc =
      payload.pagination &&
      typeof payload.pagination === "object" &&
      !Array.isArray(payload.pagination)
        ? (payload.pagination as Record<string, unknown>)
        : {};
    const dailyRaw = Array.isArray(summarySrc.daily) ? summarySrc.daily : [];
    const itemsRaw = Array.isArray(payload.items) ? payload.items : [];
    const ordersRaw = Array.isArray(payload.orders) ? payload.orders : [];

    const daily: BotvisAccountUsageDailyPoint[] = dailyRaw.map((entry) => {
      const d = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      return {
        date: typeof d.date === "string" ? d.date : "",
        requests: Math.max(0, Math.trunc(Number(d.requests ?? 0) || 0)),
        creditsSpent: Number.isFinite(Number(d.creditsSpent)) ? Number(d.creditsSpent) : 0,
        totalTokens: Math.max(0, Math.trunc(Number(d.totalTokens ?? 0) || 0)),
      };
    });

    const items: BotvisAccountUsageItem[] = itemsRaw.map((entry) => {
      const r = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const catRaw = typeof r.category === "string" ? r.category.trim().toLowerCase() : "";
      const itemCategory: BotvisAccountUsageItem["category"] =
        catRaw === "image" || catRaw === "video" || catRaw === "other" ? catRaw : "llm";
      return {
        id: Math.trunc(Number(r.id ?? 0) || 0),
        requestId: typeof r.requestId === "string" ? r.requestId : "",
        category: itemCategory,
        model: typeof r.model === "string" ? r.model : "",
        capabilityCode:
          typeof r.capabilityCode === "string" && r.capabilityCode.trim()
            ? r.capabilityCode.trim()
            : null,
        billingMode: typeof r.billingMode === "string" ? r.billingMode : "token",
        creditsCost: Number.isFinite(Number(r.creditsCost)) ? Number(r.creditsCost) : 0,
        inputTokens: Math.max(0, Math.trunc(Number(r.inputTokens ?? 0) || 0)),
        outputTokens: Math.max(0, Math.trunc(Number(r.outputTokens ?? 0) || 0)),
        cacheReadTokens: Math.max(0, Math.trunc(Number(r.cacheReadTokens ?? 0) || 0)),
        cacheCreationTokens: Math.max(0, Math.trunc(Number(r.cacheCreationTokens ?? 0) || 0)),
        totalTokens: Math.max(0, Math.trunc(Number(r.totalTokens ?? 0) || 0)),
        imageCount: Math.max(0, Math.trunc(Number(r.imageCount ?? 0) || 0)),
        imageSize:
          typeof r.imageSize === "string" && r.imageSize.trim() ? r.imageSize.trim() : null,
        videoCount: Math.max(0, Math.trunc(Number(r.videoCount ?? 0) || 0)),
        videoResolution:
          typeof r.videoResolution === "string" && r.videoResolution.trim()
            ? r.videoResolution.trim()
            : null,
        videoDurationSeconds:
          r.videoDurationSeconds !== undefined && r.videoDurationSeconds !== null
            ? Math.max(0, Math.trunc(Number(r.videoDurationSeconds) || 0))
            : null,
        durationMs:
          r.durationMs !== undefined && r.durationMs !== null
            ? Math.max(0, Math.trunc(Number(r.durationMs) || 0))
            : null,
        createdAt: typeof r.createdAt === "string" ? r.createdAt : this.now().toISOString(),
      };
    });

    const orders: BotvisAccountOrderRecord[] = ordersRaw.map((entry) => {
      const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      return {
        id: String(o.id ?? o.orderId ?? ""),
        productCode: String(o.productCode ?? ""),
        creditsGranted: Math.max(0, Math.trunc(Number(o.creditsGranted ?? 0) || 0)),
        amountMinor:
          o.amountMinor !== undefined && o.amountMinor !== null
            ? Math.trunc(Number(o.amountMinor) || 0)
            : null,
        currency: typeof o.currency === "string" ? o.currency : null,
        status: String(o.status ?? "pending"),
        createdAt: typeof o.createdAt === "string" ? o.createdAt : this.now().toISOString(),
        paidAt: typeof o.paidAt === "string" ? o.paidAt : null,
      };
    });

    return {
      userId: typeof payload.userId === "string" ? payload.userId : "",
      since: typeof payload.since === "string" ? payload.since : this.now().toISOString(),
      until: typeof payload.until === "string" ? payload.until : this.now().toISOString(),
      summary: {
        days: Math.max(1, Math.trunc(Number(summarySrc.days ?? days) || days)),
        category:
          summarySrc.category === "llm" ||
          summarySrc.category === "image" ||
          summarySrc.category === "video" ||
          summarySrc.category === "other"
            ? summarySrc.category
            : category,
        totalCreditsSpent: Number.isFinite(Number(summarySrc.totalCreditsSpent))
          ? Number(summarySrc.totalCreditsSpent)
          : 0,
        totalRequests: Math.max(0, Math.trunc(Number(summarySrc.totalRequests ?? 0) || 0)),
        totalInputTokens: Math.max(0, Math.trunc(Number(summarySrc.totalInputTokens ?? 0) || 0)),
        totalOutputTokens: Math.max(0, Math.trunc(Number(summarySrc.totalOutputTokens ?? 0) || 0)),
        totalCacheTokens: Math.max(0, Math.trunc(Number(summarySrc.totalCacheTokens ?? 0) || 0)),
        totalTokens: Math.max(0, Math.trunc(Number(summarySrc.totalTokens ?? 0) || 0)),
        daily,
      },
      items,
      pagination: {
        page: Math.max(1, Math.trunc(Number(paginationSrc.page ?? page) || page)),
        pageSize: Math.max(1, Math.trunc(Number(paginationSrc.pageSize ?? pageSize) || pageSize)),
        total: Math.max(0, Math.trunc(Number(paginationSrc.total ?? items.length) || 0)),
        hasMore: Boolean(paginationSrc.hasMore),
      },
      orders,
    };
  }

  async refreshWallet(): Promise<BotvisAccountState> {
    const webUrl = this.getWebUrl();
    let response: Response;
    let payload: Record<string, unknown>;

    // Primary contract: GET /api/v1/account/wallet on botvis.dev (includes nextExpiring & lots).
    // Falls back seamlessly to legacy gateway /v1/me/wallet when /api/v1/account/wallet returns 404/501.
    let usedAccountWallet = false;
    try {
      const webAttempt = await this.fetchWebAuthenticated("/api/v1/account/wallet", {
        method: "GET",
      });
      if (
        webAttempt.response.ok ||
        (webAttempt.response.status !== 404 && webAttempt.response.status !== 501)
      ) {
        response = webAttempt.response;
        payload = webAttempt.payload;
        usedAccountWallet = true;
      } else {
        const gwAttempt = await this.fetchGatewayAuthenticated("/v1/me/wallet", { method: "GET" });
        response = gwAttempt.response;
        payload = gwAttempt.payload;
      }
    } catch (err) {
      if (err instanceof BotvisGatewayError) throw err;
      const gwAttempt = await this.fetchGatewayAuthenticated("/v1/me/wallet", { method: "GET" });
      response = gwAttempt.response;
      payload = gwAttempt.payload;
    }

    if (!response.ok) {
      const code = String(payload.code ?? "WALLET_FETCH_FAILED");
      const message = buildFriendlyGatewayErrorMessage({
        status: response.status,
        code,
        rawMessage: String(payload.error ?? "Failed to fetch wallet"),
        webUrl,
        details: payload,
      });
      const stored = this.readStoredSession();
      this.writeStoredSession({ ...stored, lastError: message });
      throw new BotvisGatewayError(code, message, response.status, payload);
    }

    const stored = this.readStoredSession();
    const nowIso = this.now().toISOString();
    const walletSource =
      payload.wallet && typeof payload.wallet === "object" && !Array.isArray(payload.wallet)
        ? (payload.wallet as Record<string, unknown>)
        : payload;
    const lots = this.parseWalletLots(payload.lots ?? walletSource.lots);
    const nextExpiring = this.parseNextExpiring(
      payload.nextExpiring ?? walletSource.nextExpiring,
      lots,
    );
    const isUnifiedNonExpiring =
      payload.unifiedBalance === true ||
      walletSource.unifiedBalance === true ||
      (Array.isArray(payload.lots) && payload.lots.length === 0 && payload.nextExpiring === null);
    const wallet: BotvisWalletSnapshot = {
      balanceCredits: Number(walletSource.balanceCredits ?? payload.balanceCredits ?? 0),
      frozenCredits: Number(walletSource.frozenCredits ?? payload.frozenCredits ?? 0),
      lifetimeRecharged: Number(
        walletSource.lifetimeRecharged ??
          payload.lifetimeRecharged ??
          stored.wallet?.lifetimeRecharged ??
          0,
      ),
      lifetimeSpent: Number(
        walletSource.lifetimeSpent ?? payload.lifetimeSpent ?? stored.wallet?.lifetimeSpent ?? 0,
      ),
      dailyLimitCredits: Number(
        walletSource.dailyLimitCredits ??
          payload.dailyLimitCredits ??
          stored.wallet?.dailyLimitCredits ??
          0,
      ),
      sessionDailyCreditLimit:
        typeof walletSource.sessionDailyCreditLimit === "number"
          ? walletSource.sessionDailyCreditLimit
          : typeof payload.sessionDailyCreditLimit === "number"
            ? payload.sessionDailyCreditLimit
            : (stored.wallet?.sessionDailyCreditLimit ?? null),
      spentTodayCredits: Number(
        walletSource.spentTodayCredits ??
          payload.spentTodayCredits ??
          stored.wallet?.spentTodayCredits ??
          0,
      ),
      sessionSpentTodayCredits: Number(
        walletSource.sessionSpentTodayCredits ??
          payload.sessionSpentTodayCredits ??
          stored.wallet?.sessionSpentTodayCredits ??
          0,
      ),
      updatedAt:
        typeof walletSource.updatedAt === "string"
          ? walletSource.updatedAt
          : typeof payload.updatedAt === "string"
            ? payload.updatedAt
            : nowIso,
      nextExpiring: isUnifiedNonExpiring
        ? null
        : usedAccountWallet || nextExpiring !== null
          ? nextExpiring
          : (stored.wallet?.nextExpiring ?? null),
      lots: isUnifiedNonExpiring
        ? []
        : usedAccountWallet || lots.length > 0
          ? lots
          : (stored.wallet?.lots ?? []),
    };

    // C3: Sync user role (user | developer | admin) and developerApplication status
    // from wallet payload or best-effort GET /api/v1/auth/me (or fallback /v1/me/profile).
    let syncedRole: BotvisUserRole | null =
      payload.role !== undefined || payload.isAdmin !== undefined || payload.is_admin !== undefined
        ? normalizeUserRole(payload.role, payload.isAdmin ?? payload.is_admin)
        : null;
    let syncedDevApp: BotvisDeveloperApplicationSummary | null | undefined =
      payload.developerApplication !== undefined || payload.developer_application !== undefined
        ? normalizeDeveloperApplication(
            payload.developerApplication ?? payload.developer_application,
          )
        : undefined;
    let syncedAvatarUrl: string | null = extractAvatarUrl(payload);

    if (
      syncedRole === null ||
      syncedDevApp === undefined ||
      (syncedAvatarUrl === null && !stored.user?.avatarUrl)
    ) {
      const tryProfileSync = async () => {
        try {
          const meRes = await this.fetchWebAuthenticated("/api/v1/auth/me", { method: "GET" });
          if (meRes.response.ok) return meRes.payload;
        } catch {
          // ignore
        }
        try {
          const gwRes = await this.fetchGatewayAuthenticated("/v1/me/profile", { method: "GET" });
          if (gwRes.response.ok) return gwRes.payload;
        } catch {
          // ignore
        }
        return null;
      };
      const profilePayload = await tryProfileSync();
      if (profilePayload) {
        const profileUser =
          profilePayload.user && typeof profilePayload.user === "object"
            ? (profilePayload.user as Record<string, unknown>)
            : profilePayload;
        if (
          syncedRole === null &&
          (profileUser.role !== undefined ||
            profileUser.isAdmin !== undefined ||
            profileUser.is_admin !== undefined)
        ) {
          syncedRole = normalizeUserRole(
            profileUser.role,
            profileUser.isAdmin ?? profileUser.is_admin,
          );
        }
        if (syncedDevApp === undefined) {
          const rawDevApp =
            profilePayload.developerApplication ??
            profilePayload.developer_application ??
            profileUser.developerApplication ??
            profileUser.developer_application;
          if (rawDevApp !== undefined) {
            syncedDevApp = normalizeDeveloperApplication(rawDevApp);
          }
        }
        if (syncedAvatarUrl === null) {
          syncedAvatarUrl = extractAvatarUrl(profileUser) ?? extractAvatarUrl(profilePayload);
        }
      }
    }

    const effectiveRole: BotvisUserRole = syncedRole ?? stored.role ?? "user";
    const effectiveDevApp = syncedDevApp !== undefined ? syncedDevApp : stored.developerApplication;

    const user: BotvisAccountUser = {
      id: typeof payload.userId === "string" ? payload.userId : (stored.user?.id ?? ""),
      name:
        typeof payload.userName === "string" && payload.userName.trim()
          ? payload.userName
          : (stored.user?.name ?? "Botvis User"),
      email: stored.user?.email ?? null,
      avatarUrl: syncedAvatarUrl ?? stored.user?.avatarUrl ?? null,
      role: effectiveRole,
      isAdmin: effectiveRole === "admin",
    };

    this.writeStoredSession({
      ...stored,
      connected: true,
      sessionId: typeof payload.sessionId === "string" ? payload.sessionId : stored.sessionId,
      user,
      role: effectiveRole,
      developerApplication: effectiveDevApp,
      wallet,
      lastSyncedAt: nowIso,
      lastError: null,
    });
    return this.getAccountState();
  }

  async fetchBillingCatalog(options: CatalogFetchOptions = {}): Promise<BotvisBillingCatalog> {
    const webUrl = this.getWebUrl();
    const nowIso = this.now().toISOString();
    const cached = this.readStoredBillingCatalog();
    if (!options.force && cached) {
      return cached;
    }
    const fallbackCatalog = (error: string | null): BotvisBillingCatalog =>
      cached
        ? { ...cached, error }
        : {
            fixedCreditsPerCny: 100,
            freeTrial: { ...DEFAULT_BILLING_FREE_TRIAL },
            packages: DEFAULT_BILLING_PACKAGES.map((pkg) => ({ ...pkg })),
            fetchedAt: nowIso,
            source: "fallback",
            error,
          };

    try {
      const headers = new Headers({ Accept: "application/json" });
      if (this.getAccountState().connected) {
        try {
          const token = await this.resolveGatewayBearerToken(false);
          headers.set("Authorization", `Bearer ${token}`);
        } catch {
          // Catalog can still be fetched publicly if token refresh fails.
        }
      }
      const res = await this.fetchImpl(`${webUrl}/api/v1/billing/catalog`, {
        method: "GET",
        headers,
      });
      const payload = parseJsonObject(await res.text());
      if (!res.ok) {
        return fallbackCatalog(String(payload.error ?? `HTTP ${res.status}`));
      }

      const fixedCreditsPerCny = Number(payload.fixedCreditsPerCny ?? 100);
      const rawTrial =
        payload.freeTrial && typeof payload.freeTrial === "object"
          ? (payload.freeTrial as Record<string, unknown>)
          : null;
      const freeTrial: BotvisBillingFreeTrial = {
        credits: Number(rawTrial?.credits ?? DEFAULT_BILLING_FREE_TRIAL.credits),
        validityDays: Number(rawTrial?.validityDays ?? DEFAULT_BILLING_FREE_TRIAL.validityDays),
        valueCny: Number(rawTrial?.valueCny ?? DEFAULT_BILLING_FREE_TRIAL.valueCny),
      };

      const rawList = Array.isArray(payload.packages)
        ? payload.packages
        : Array.isArray(payload.packs)
          ? payload.packs
          : Array.isArray(payload.items)
            ? payload.items
            : Array.isArray(payload.plans)
              ? payload.plans
              : [];

      const packages: BotvisBillingPackage[] = rawList
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object" && !Array.isArray(item)),
        )
        .map((item) => {
          const productCode = String(item.productCode ?? item.code ?? "").trim();
          const fallbackMatch = DEFAULT_BILLING_PACKAGES.find(
            (pkg) => pkg.productCode === productCode,
          );
          const amountMinorCny =
            typeof item.amountMinorCny === "number"
              ? item.amountMinorCny
              : typeof item.priceCnyMinor === "number"
                ? item.priceCnyMinor
                : typeof item.priceCny === "number"
                  ? Math.round(item.priceCny * 100)
                  : (fallbackMatch?.amountMinorCny ?? 0);
          const amountMinorUsd =
            typeof item.amountMinorUsd === "number"
              ? item.amountMinorUsd
              : typeof item.priceUsdMinor === "number"
                ? item.priceUsdMinor
                : typeof item.priceUsd === "number"
                  ? Math.round(item.priceUsd * 100)
                  : (fallbackMatch?.amountMinorUsd ?? 0);
          const priceCny =
            typeof item.priceCny === "number"
              ? item.priceCny
              : amountMinorCny > 0
                ? amountMinorCny / 100
                : (fallbackMatch?.priceCny ?? 0);
          const priceUsd =
            typeof item.priceUsd === "number"
              ? item.priceUsd
              : amountMinorUsd > 0
                ? amountMinorUsd / 100
                : (fallbackMatch?.priceUsd ?? 0);
          const bonusPercent = Number(item.bonusPercent ?? fallbackMatch?.bonusPercent ?? 0);
          const credits = Number(
            item.credits ?? item.creditsGranted ?? fallbackMatch?.credits ?? 0,
          );
          const baseCredits =
            typeof item.baseCredits === "number"
              ? item.baseCredits
              : (fallbackMatch?.baseCredits ?? Math.round(priceCny * fixedCreditsPerCny));
          return {
            productCode,
            label:
              typeof item.label === "string"
                ? item.label
                : typeof item.name === "string"
                  ? item.name
                  : typeof item.nameZh === "string"
                    ? item.nameZh
                    : typeof item.nameEn === "string"
                      ? item.nameEn
                      : (fallbackMatch?.label ?? null),
            credits,
            baseCredits,
            bonusPercent,
            priceCny,
            priceUsd,
            amountMinorCny,
            amountMinorUsd,
            validityDays: Number(item.validityDays ?? fallbackMatch?.validityDays ?? 365),
            popular: typeof item.popular === "boolean" ? item.popular : fallbackMatch?.popular,
            badge:
              typeof item.badge === "string"
                ? item.badge
                : bonusPercent > 0
                  ? `+${bonusPercent}%`
                  : (fallbackMatch?.badge ?? null),
          };
        })
        .filter((pkg) => pkg.productCode.length > 0 && pkg.credits > 0);

      if (packages.length === 0) {
        return fallbackCatalog("Catalog returned empty packages list");
      }

      const catalog: BotvisBillingCatalog = {
        fixedCreditsPerCny: Number.isFinite(fixedCreditsPerCny) ? fixedCreditsPerCny : 100,
        freeTrial,
        packages,
        fetchedAt: nowIso,
        source: "remote",
        error: null,
      };
      this.cp.store.setMeta(META_BILLING_CATALOG_KEY, JSON.stringify(catalog));
      return catalog;
    } catch (err) {
      return fallbackCatalog(err instanceof Error ? err.message : String(err));
    }
  }

  private readStoredBillingCatalog(): BotvisBillingCatalog | null {
    const raw = this.cp.store.getMeta(META_BILLING_CATALOG_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as BotvisBillingCatalog;
      return Array.isArray(parsed.packages) && parsed.packages.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  async createBillingCheckout(
    input: BotvisBillingCheckoutInput,
  ): Promise<BotvisBillingCheckoutResult> {
    const productCode = input.productCode?.trim();
    if (!productCode) {
      throw new BotvisGatewayError("INVALID_PRODUCT_CODE", "请选择要购买的积分套餐", 400);
    }
    const currency: "CNY" | "USD" = input.currency === "USD" ? "USD" : "CNY";
    const locale = input.locale?.trim() || (currency === "CNY" ? "zh-CN" : "en-US");
    const webUrl = this.getWebUrl();

    const { response, payload } = await this.fetchWebAuthenticated("/api/v1/billing/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productCode, currency, locale }),
    });

    if (!response.ok) {
      const code = String(payload.code ?? "BILLING_CHECKOUT_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(payload.error ?? "创建充值订单失败，请稍后重试"),
          webUrl,
          details: payload,
        }),
        response.status,
        payload,
      );
    }

    const orderId = typeof payload.orderId === "string" ? payload.orderId.trim() : "";
    const checkoutUrl = typeof payload.checkoutUrl === "string" ? payload.checkoutUrl.trim() : "";
    if (!orderId || !checkoutUrl) {
      throw new BotvisGatewayError(
        "BILLING_CHECKOUT_INVALID",
        "收银台返回数据不完整（缺少 orderId 或 checkoutUrl）",
        502,
      );
    }

    return {
      orderId,
      checkoutUrl,
      creditsGranted: Number(payload.creditsGranted ?? 0),
      amountMinor: Number(payload.amountMinor ?? 0),
      currency: payload.currency === "USD" ? "USD" : "CNY",
    };
  }

  async getBillingOrderStatus(orderId: string): Promise<BotvisBillingOrderStatus> {
    const cleanOrderId = orderId.trim();
    if (!cleanOrderId) {
      throw new BotvisGatewayError("INVALID_ORDER_ID", "订单号不能为空", 400);
    }
    const webUrl = this.getWebUrl();
    const { response, payload } = await this.fetchWebAuthenticated(
      `/api/v1/billing/orders/${encodeURIComponent(cleanOrderId)}`,
      { method: "GET" },
    );

    if (!response.ok) {
      const code = String(payload.code ?? "BILLING_ORDER_FETCH_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(payload.error ?? "查询订单状态失败"),
          webUrl,
          details: payload,
        }),
        response.status,
        payload,
      );
    }

    const rawStatus = String(payload.status ?? "pending").toLowerCase();
    const status: BotvisBillingOrderStatus["status"] =
      rawStatus === "paid" ||
      rawStatus === "failed" ||
      rawStatus === "expired" ||
      rawStatus === "cancelled"
        ? rawStatus
        : "pending";
    const creditsGranted = Number(payload.creditsGranted ?? 0);
    let balanceCredits =
      typeof payload.balanceCredits === "number" && Number.isFinite(payload.balanceCredits)
        ? payload.balanceCredits
        : null;

    if (status === "paid") {
      // Immediately sync local wallet state & lots so UI reflects the top-up within seconds.
      try {
        const refreshed = await this.refreshWallet();
        if (refreshed.wallet) {
          balanceCredits = refreshed.wallet.balanceCredits;
        }
      } catch {
        if (balanceCredits !== null) {
          const stored = this.readStoredSession();
          if (stored.wallet) {
            this.writeStoredSession({
              ...stored,
              wallet: {
                ...stored.wallet,
                balanceCredits,
                updatedAt: this.now().toISOString(),
              },
              lastSyncedAt: this.now().toISOString(),
            });
          }
        }
      }
    }

    return {
      orderId: typeof payload.orderId === "string" ? payload.orderId : cleanOrderId,
      status,
      creditsGranted,
      balanceCredits,
      paidAt: typeof payload.paidAt === "string" ? payload.paidAt : null,
      expiresAt: typeof payload.expiresAt === "string" ? payload.expiresAt : null,
    };
  }

  async fetchCapabilitiesCatalog(
    options: CatalogFetchOptions = {},
  ): Promise<BotvisCapabilityCatalog> {
    const gatewayUrl = this.getGatewayUrl();
    const nowIso = this.now().toISOString();
    const cached = this.readStoredCapabilityCatalog();
    if (!options.force && cached) {
      return cached;
    }
    const failedCatalog = (error: string): BotvisCapabilityCatalog =>
      cached
        ? { ...cached, error }
        : { gatewayUrl, baseCreditsPerCny: 100, capabilities: [], fetchedAt: nowIso, error };
    try {
      const res = await this.fetchImpl(`${gatewayUrl}/v1/capabilities`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const payload = parseJsonObject(await res.text());
      if (!res.ok) {
        return failedCatalog(String(payload.error ?? `HTTP ${res.status}`));
      }

      const rawCaps = Array.isArray(payload.capabilities) ? payload.capabilities : [];
      const capabilities: BotvisCapabilityCatalogItem[] = rawCaps
        .filter((item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object"),
        )
        .map((item) => ({
          code: String(item.code ?? ""),
          name: String(item.name ?? item.code ?? ""),
          category: String(item.category ?? "media_tool"),
          defaultModelCode:
            typeof item.defaultModelCode === "string" ? item.defaultModelCode : null,
          models: Array.isArray(item.models)
            ? item.models
                .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
                .map((m) => {
                  const defaultParams =
                    m.defaultParams &&
                    typeof m.defaultParams === "object" &&
                    !Array.isArray(m.defaultParams)
                      ? (m.defaultParams as Record<string, unknown>)
                      : undefined;
                  const code = String(m.code ?? m.modelCode ?? "");
                  const displayName = String(m.displayName ?? code);
                  const explicitPricingNotice =
                    typeof m.pricingNotice === "string"
                      ? m.pricingNotice
                      : typeof defaultParams?.pricingNotice === "string"
                        ? defaultParams.pricingNotice
                        : null;
                  const pricingNotice = extractCapabilityPricingNotice(
                    { code, displayName, pricingNotice: explicitPricingNotice, defaultParams },
                    explicitPricingNotice,
                  );
                  return {
                    code,
                    displayName,
                    isDefault: Boolean(m.isDefault),
                    supportedResolutions: Array.isArray(m.supportedResolutions)
                      ? m.supportedResolutions.map(String)
                      : [],
                    defaultResolution:
                      typeof m.defaultResolution === "string" ? m.defaultResolution : null,
                    supportedDurations: Array.isArray(m.supportedDurations)
                      ? m.supportedDurations.map(Number).filter(Number.isFinite)
                      : [],
                    defaultDuration:
                      typeof m.defaultDuration === "number" && Number.isFinite(m.defaultDuration)
                        ? m.defaultDuration
                        : null,
                    estimatedCredits: Number(m.estimatedCredits ?? 0),
                    availableChannels: Number(m.availableChannels ?? 0),
                    billingUnit: typeof m.billingUnit === "string" ? m.billingUnit : null,
                    inputCreditsPer1M: parseOptionalFiniteNumber(
                      m.inputCreditsPer1M ?? m.input_credits_per_1m,
                    ),
                    outputCreditsPer1M: parseOptionalFiniteNumber(
                      m.outputCreditsPer1M ?? m.output_credits_per_1m,
                    ),
                    cacheReadCreditsPer1M: parseOptionalFiniteNumber(
                      m.cacheReadCreditsPer1M ??
                        m.cache_read_credits_per_1m ??
                        m.cachedInputCreditsPer1M ??
                        m.cached_input_credits_per_1m,
                    ),
                    cacheWriteCreditsPer1M: parseOptionalFiniteNumber(
                      m.cacheWriteCreditsPer1M ?? m.cache_write_credits_per_1m,
                    ),
                    peakRate: parsePeakRate(m),
                    timePricing: parseTimePricing(m.timePricing ?? m.time_pricing),
                    pricingTiers: Array.isArray(m.pricingTiers)
                      ? m.pricingTiers
                          .filter((tier): tier is Record<string, unknown> =>
                            Boolean(tier && typeof tier === "object"),
                          )
                          .map((tier): BotvisCapabilityPricingTier => ({
                            resolution:
                              typeof tier.resolution === "string" ? tier.resolution : null,
                            durationSec:
                              typeof tier.durationSec === "number" &&
                              Number.isFinite(tier.durationSec)
                                ? tier.durationSec
                                : null,
                            credits: Number(tier.credits ?? 0),
                            label: typeof tier.label === "string" ? tier.label : null,
                          }))
                          .filter((tier) => Number.isFinite(tier.credits) && tier.credits > 0)
                      : undefined,
                    ...(pricingNotice ? { pricingNotice } : {}),
                    ...(defaultParams ? { defaultParams } : {}),
                  };
                })
            : [],
        }));

      const catalog: BotvisCapabilityCatalog = {
        gatewayUrl,
        baseCreditsPerCny: Number(payload.baseCreditsPerCny ?? 100),
        capabilities,
        fetchedAt: nowIso,
        error: null,
      };
      this.cp.store.setMeta(META_CAPABILITY_CATALOG_KEY, JSON.stringify(catalog));
      return catalog;
    } catch (err) {
      return failedCatalog(err instanceof Error ? err.message : String(err));
    }
  }

  private parseModelPricingTablePayload(payload: Record<string, unknown>): BotvisModelPricingTable {
    const rawModels = Array.isArray(payload.models) ? payload.models : [];
    const models: BotvisModelPricingItem[] = rawModels
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const longContextTiers = parseContextPricingTiers(
          item.longContextTiers ?? item.long_context_tiers ?? item.intervals,
        );
        const rawLongContextBasis = item.longContextBasis ?? item.long_context_basis;
        const longContextBasis =
          typeof rawLongContextBasis === "string" && rawLongContextBasis.trim().length > 0
            ? rawLongContextBasis.trim()
            : null;
        return {
          modelCode: String(item.modelCode ?? item.model_code ?? ""),
          displayName: String(
            item.displayName ?? item.display_name ?? item.modelCode ?? item.model_code ?? "",
          ),
          vendor: String(item.vendor ?? item.platform ?? ""),
          channelSource: String(item.channelSource ?? item.channel_source ?? ""),
          billingMode: String(item.billingMode ?? item.billing_mode ?? "token"),
          inputCreditsPer1M:
            parseOptionalFiniteNumber(item.inputCreditsPer1M ?? item.input_credits_per_1m) ?? 0,
          outputCreditsPer1M:
            parseOptionalFiniteNumber(item.outputCreditsPer1M ?? item.output_credits_per_1m) ?? 0,
          cacheReadCreditsPer1M: parseOptionalFiniteNumber(
            item.cacheReadCreditsPer1M ??
              item.cache_read_credits_per_1m ??
              item.cachedInputCreditsPer1M ??
              item.cached_input_credits_per_1m,
          ),
          cacheWriteCreditsPer1M: parseOptionalFiniteNumber(
            item.cacheWriteCreditsPer1M ?? item.cache_write_credits_per_1m,
          ),
          cacheWrite1hCreditsPer1M: parseOptionalFiniteNumber(
            item.cacheWrite1hCreditsPer1M ?? item.cache_write_1h_credits_per_1m,
          ),
          cacheWrite12hCreditsPer1M: parseOptionalFiniteNumber(
            item.cacheWrite12hCreditsPer1M ?? item.cache_write_12h_credits_per_1m,
          ),
          peakRate: parsePeakRate(item),
          timePricing: parseTimePricing(item.timePricing ?? item.time_pricing),
          ...(longContextBasis ? { longContextBasis } : {}),
          ...(longContextTiers.length > 0 ? { longContextTiers } : {}),
          perCallCredits: parseOptionalFiniteNumber(item.perCallCredits ?? item.per_call_credits),
          blendedCreditsPer1M:
            parseOptionalFiniteNumber(item.blendedCreditsPer1M ?? item.blended_credits_per_1m) ?? 0,
          isBaseline: Boolean(item.isBaseline ?? item.is_baseline),
          consumptionSpeed: parseOptionalFiniteNumber(
            item.consumptionSpeed ?? item.consumption_speed,
          ),
          rateDescription: String(
            item.rateDescription ?? item.rate_description ?? item.rate_multiplier_description ?? "",
          ),
          sortOrder: parseOptionalFiniteNumber(item.sortOrder ?? item.sort_order) ?? 100,
          enabled: item.enabled !== false,
          ...(typeof item.notes === "string" && item.notes ? { notes: item.notes } : {}),
          ...(Array.isArray(item.relations)
            ? {
                relations: item.relations
                  .filter((rel): rel is Record<string, unknown> =>
                    Boolean(rel && typeof rel === "object"),
                  )
                  .map((rel) => ({
                    relationType: String(rel.relationType ?? rel.relation_type ?? "group"),
                    code: String(rel.code ?? ""),
                    name: String(rel.name ?? rel.code ?? ""),
                    ...(typeof rel.platform === "string" ? { platform: rel.platform } : {}),
                  })),
              }
            : {}),
        };
      })
      .filter((m) => m.modelCode.length > 0);

    return {
      catalogVersion: String(payload.catalogVersion ?? payload.catalog_version ?? ""),
      generatedAt: String(payload.generatedAt ?? payload.generated_at ?? this.now().toISOString()),
      baseCreditsPerCny:
        parseOptionalFiniteNumber(payload.baseCreditsPerCny ?? payload.base_credits_per_cny) ?? 100,
      baselineModelCode: String(payload.baselineModelCode ?? payload.baseline_model_code ?? ""),
      inputWeight: parseOptionalFiniteNumber(payload.inputWeight ?? payload.input_weight) ?? 0.75,
      outputWeight:
        parseOptionalFiniteNumber(payload.outputWeight ?? payload.output_weight) ?? 0.25,
      models,
    };
  }

  async fetchModelPricingTable(
    options: CatalogFetchOptions = {},
  ): Promise<BotvisModelPricingTable> {
    const cached = this.readStoredModelPricingTable();
    if (!options.force && cached) {
      return cached;
    }
    const baseUrl = (
      process.env.BOTVIS_SUB2API_GATEWAY_URL?.trim() ||
      DEFAULT_BOTVIS_OFFICIAL_LLM_URL ||
      this.getGatewayUrl()
    ).replace(/\/+$/u, "");
    const emptyFallback = (error: string): BotvisModelPricingTable =>
      cached
        ? { ...cached, error }
        : {
            catalogVersion: "",
            generatedAt: this.now().toISOString(),
            baseCreditsPerCny: 100,
            baselineModelCode: "",
            inputWeight: 0.75,
            outputWeight: 0.25,
            models: [],
            error,
          };
    try {
      const res = await this.fetchImpl(`${baseUrl}/v1/model-pricing`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const payload = parseJsonObject(await res.text());
      if (!res.ok) {
        return emptyFallback(String(payload.error ?? `HTTP ${res.status}`));
      }
      const table: BotvisModelPricingTable = {
        ...this.parseModelPricingTablePayload(payload),
        error: null,
      };
      this.cp.store.setMeta(META_MODEL_PRICING_TABLE_KEY, JSON.stringify(table));
      return table;
    } catch (err) {
      return emptyFallback(err instanceof Error ? err.message : String(err));
    }
  }

  private readStoredModelPricingTable(): BotvisModelPricingTable | null {
    const raw = this.cp.store.getMeta(META_MODEL_PRICING_TABLE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as BotvisModelPricingTable;
      return Array.isArray(parsed.models) ? parsed : null;
    } catch {
      return null;
    }
  }

  async fetchModelPricingRelations(query: {
    readonly model?: string | undefined;
    readonly vendor?: string | undefined;
    readonly channelSource?: string | undefined;
  }): Promise<BotvisModelPricingTable> {
    const baseUrl = (
      process.env.BOTVIS_SUB2API_GATEWAY_URL?.trim() ||
      DEFAULT_BOTVIS_OFFICIAL_LLM_URL ||
      this.getGatewayUrl()
    ).replace(/\/+$/u, "");
    const params = new URLSearchParams();
    if (query.model?.trim()) params.set("model", query.model.trim());
    if (query.vendor?.trim()) params.set("vendor", query.vendor.trim());
    if (query.channelSource?.trim()) params.set("channel_source", query.channelSource.trim());
    const qs = params.toString();
    try {
      const res = await this.fetchImpl(
        `${baseUrl}/v1/model-pricing/relations${qs ? `?${qs}` : ""}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
        },
      );
      const payload = parseJsonObject(await res.text());
      if (!res.ok) {
        return {
          catalogVersion: "",
          generatedAt: this.now().toISOString(),
          baseCreditsPerCny: 100,
          baselineModelCode: "",
          inputWeight: 0.75,
          outputWeight: 0.25,
          models: [],
          error: String(payload.error ?? `HTTP ${res.status}`),
        };
      }
      return this.parseModelPricingTablePayload(payload);
    } catch (err) {
      return {
        catalogVersion: "",
        generatedAt: this.now().toISOString(),
        baseCreditsPerCny: 100,
        baselineModelCode: "",
        inputWeight: 0.75,
        outputWeight: 0.25,
        models: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private readStoredCapabilityCatalog(): BotvisCapabilityCatalog | null {
    const raw = this.cp.store.getMeta(META_CAPABILITY_CATALOG_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as BotvisCapabilityCatalog;
      return Array.isArray(parsed.capabilities) ? parsed : null;
    } catch {
      return null;
    }
  }

  getCachedCapabilitiesCatalog(): BotvisCapabilityCatalog | null {
    return this.readStoredCapabilityCatalog();
  }

  resolveEffectiveDefaultModel(
    capability: BotvisCapabilityCode,
    options?: {
      readonly botId?: string | null | undefined;
      readonly catalog?: BotvisCapabilityCatalog | null | undefined;
    },
  ): EffectiveCapabilityDefaultInfo {
    const config = this.getCapabilitiesConfig();
    const slot = config.slots[capability];
    const bot = options?.botId ? this.cp.store.getBot(options.botId) : null;
    const botOverride = bot?.capabilityModelOverrides?.[capability] ?? null;
    const catalog = options?.catalog ?? this.readStoredCapabilityCatalog();
    const catalogItem = catalog?.capabilities.find((c) => c.code === capability) ?? null;
    const gatewayDefaultModel =
      catalogItem?.defaultModelCode ??
      catalogItem?.models.find((m) => m.isDefault)?.code ??
      catalogItem?.models[0]?.code ??
      null;

    if (slot.mode === "byok") {
      const byokModel = botOverride?.model?.trim() || slot.byok.model.trim() || null;
      return {
        capability,
        mode: "byok",
        modelCode: byokModel,
        displayName: byokModel,
        source: botOverride?.model?.trim() ? "bot_override" : "byok",
        resolution: botOverride?.resolution?.trim() || slot.byok.defaultResolution || null,
        duration:
          normalizePositiveDuration(botOverride?.duration) ??
          normalizePositiveDuration(slot.byok.defaultDuration) ??
          null,
        estimatedCredits: 0,
        billingUnit: null,
        pricingNotice: null,
        botOverride,
        globalSlotModel: slot.byok.model.trim() || null,
        gatewayDefaultModel,
      };
    }

    const resolved = resolveCapabilityInvocationParams({
      request: { capability },
      slot,
      botOverride,
    });
    const effectiveModelCode = resolved.model ?? gatewayDefaultModel;
    const matchedModel =
      catalogItem?.models.find((m) => m.code === effectiveModelCode) ??
      catalogItem?.models.find((m) => m.code === gatewayDefaultModel) ??
      catalogItem?.models[0];
    const effectiveResolution = resolved.resolution ?? matchedModel?.defaultResolution ?? null;
    const effectiveDuration = resolved.duration ?? matchedModel?.defaultDuration ?? null;

    return {
      capability,
      mode: "gateway",
      modelCode: effectiveModelCode,
      displayName: matchedModel?.displayName ?? effectiveModelCode,
      source: resolved.modelSource === "request" ? "gateway_default" : resolved.modelSource,
      resolution: effectiveResolution,
      duration: effectiveDuration,
      estimatedCredits: estimateModelTierCredits(
        matchedModel,
        effectiveResolution,
        effectiveDuration,
      ),
      billingUnit: matchedModel?.billingUnit ?? null,
      pricingNotice: extractCapabilityPricingNotice(matchedModel),
      botOverride,
      globalSlotModel: slot.gatewayModel?.trim() || null,
      gatewayDefaultModel,
    };
  }

  getCapabilitiesConfig(): BotvisCapabilityConfigMap {
    const nowIso = this.now().toISOString();
    const raw = this.cp.store.getMeta(META_CAPABILITIES_KEY);
    let storedSlots: Partial<Record<BotvisCapabilityCode, Partial<BotvisCapabilitySlotConfig>>> =
      {};
    if (raw) {
      try {
        storedSlots = JSON.parse(raw) as typeof storedSlots;
      } catch {
        storedSlots = {};
      }
    }

    const slots = {} as Record<BotvisCapabilityCode, BotvisCapabilitySlotConfig>;
    for (const capability of BOTVIS_CAPABILITY_CODES) {
      const base = defaultSlotConfig(capability, nowIso);
      const saved = storedSlots[capability];
      const secretKey = byokVaultSecretKey(capability);
      const hasApiKey = Boolean(this.cp.vault.getSecretMetadata(secretKey));
      slots[capability] = {
        capability,
        mode: saved?.mode === "byok" ? "byok" : "gateway",
        gatewayModel: typeof saved?.gatewayModel === "string" ? saved.gatewayModel : null,
        gatewayResolution:
          typeof saved?.gatewayResolution === "string" ? saved.gatewayResolution : null,
        gatewayDuration:
          typeof saved?.gatewayDuration === "number" && Number.isFinite(saved.gatewayDuration)
            ? saved.gatewayDuration
            : null,
        byok: {
          baseUrl: typeof saved?.byok?.baseUrl === "string" ? saved.byok.baseUrl : "",
          model: typeof saved?.byok?.model === "string" ? saved.byok.model : "",
          endpointPath:
            typeof saved?.byok?.endpointPath === "string" && saved.byok.endpointPath.trim()
              ? saved.byok.endpointPath.trim()
              : null,
          authType:
            saved?.byok?.authType === "header" ||
            saved?.byok?.authType === "query" ||
            saved?.byok?.authType === "none"
              ? saved.byok.authType
              : "bearer",
          authHeaderName:
            typeof saved?.byok?.authHeaderName === "string" && saved.byok.authHeaderName.trim()
              ? saved.byok.authHeaderName.trim()
              : null,
          hasApiKey,
          apiKeySecretRef: hasApiKey ? `secret://${secretKey}` : null,
          defaultResolution:
            typeof saved?.byok?.defaultResolution === "string"
              ? saved.byok.defaultResolution
              : null,
          defaultDuration:
            typeof saved?.byok?.defaultDuration === "number" &&
            Number.isFinite(saved.byok.defaultDuration)
              ? saved.byok.defaultDuration
              : null,
          extraHeaders:
            saved?.byok?.extraHeaders && typeof saved.byok.extraHeaders === "object"
              ? saved.byok.extraHeaders
              : {},
          defaultParams:
            saved?.byok?.defaultParams && typeof saved.byok.defaultParams === "object"
              ? saved.byok.defaultParams
              : {},
        },
        updatedAt: typeof saved?.updatedAt === "string" ? saved.updatedAt : base.updatedAt,
      };
    }

    return {
      slots,
      gatewayUrl: this.getGatewayUrl(),
      webUrl: this.getWebUrl(),
    };
  }

  updateCapabilitySlotConfig(input: {
    readonly capability: BotvisCapabilityCode;
    readonly mode?: BotvisCapabilityChannelMode | undefined;
    readonly gatewayModel?: string | null | undefined;
    readonly gatewayResolution?: string | null | undefined;
    readonly gatewayDuration?: number | null | undefined;
    readonly byok?:
      | (Partial<BotvisByokSlotConfig> & {
          readonly apiKey?: string | undefined;
          readonly clearApiKey?: boolean | undefined;
        })
      | undefined;
  }): BotvisCapabilityConfigMap {
    if (!isCapabilityCode(input.capability)) {
      throw new BotvisGatewayError(
        "INVALID_CAPABILITY",
        `不支持的能力槽位：${input.capability}`,
        400,
      );
    }

    const current = this.getCapabilitiesConfig();
    const existing = current.slots[input.capability];
    const nowIso = this.now().toISOString();
    const secretKey = byokVaultSecretKey(input.capability);

    if (input.byok?.clearApiKey) {
      this.deleteInternalVaultSecret(secretKey);
    } else if (typeof input.byok?.apiKey === "string" && input.byok.apiKey.trim()) {
      this.upsertInternalVaultSecret(
        secretKey,
        `Botvis BYOK API Key (${input.capability})`,
        input.byok.apiKey.trim(),
      );
    }

    const nextByokBaseUrl =
      input.byok?.baseUrl !== undefined ? input.byok.baseUrl.trim() : existing.byok.baseUrl;
    if (nextByokBaseUrl) {
      try {
        const parsed = new URL(nextByokBaseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("invalid protocol");
        }
      } catch {
        throw new BotvisGatewayError(
          "INVALID_BYOK_URL",
          "BYOK Base URL 必须是合法的 http(s) 地址",
          400,
        );
      }
    }

    const nextSlot: BotvisCapabilitySlotConfig = {
      capability: input.capability,
      mode: input.mode ?? existing.mode,
      gatewayModel:
        input.gatewayModel !== undefined ? input.gatewayModel || null : existing.gatewayModel,
      gatewayResolution:
        input.gatewayResolution !== undefined
          ? input.gatewayResolution || null
          : existing.gatewayResolution,
      gatewayDuration:
        input.gatewayDuration !== undefined ? input.gatewayDuration : existing.gatewayDuration,
      byok: {
        baseUrl: nextByokBaseUrl,
        model: input.byok?.model !== undefined ? input.byok.model.trim() : existing.byok.model,
        endpointPath:
          input.byok?.endpointPath !== undefined
            ? input.byok.endpointPath?.trim() || null
            : existing.byok.endpointPath,
        authType: (input.byok?.authType ?? existing.byok.authType) as BotvisByokAuthType,
        authHeaderName:
          input.byok?.authHeaderName !== undefined
            ? input.byok.authHeaderName?.trim() || null
            : existing.byok.authHeaderName,
        hasApiKey: Boolean(this.cp.vault.getSecretMetadata(secretKey)),
        apiKeySecretRef: this.cp.vault.getSecretMetadata(secretKey)
          ? `secret://${secretKey}`
          : null,
        defaultResolution:
          input.byok?.defaultResolution !== undefined
            ? input.byok.defaultResolution || null
            : existing.byok.defaultResolution,
        defaultDuration:
          input.byok?.defaultDuration !== undefined
            ? input.byok.defaultDuration
            : existing.byok.defaultDuration,
        extraHeaders: input.byok?.extraHeaders ?? existing.byok.extraHeaders ?? {},
        defaultParams: input.byok?.defaultParams ?? existing.byok.defaultParams ?? {},
      },
      updatedAt: nowIso,
    };

    const nextMap: Record<BotvisCapabilityCode, BotvisCapabilitySlotConfig> = {
      ...current.slots,
      [input.capability]: nextSlot,
    };
    this.cp.store.setMeta(META_CAPABILITIES_KEY, JSON.stringify(nextMap));
    return this.getCapabilitiesConfig();
  }

  private async registerGeneratedAssets(
    request: BotvisCapabilityInvokeRequest,
    model: string,
    data: Record<string, unknown>,
    extraMeta?: {
      readonly modelDisplayName?: string | null | undefined;
      readonly modelSource?: BotvisCapabilityModelSource | undefined;
      readonly channelCode?: string | null | undefined;
      readonly chargedCredits?: number | undefined;
      readonly pricingNotice?: string | null | undefined;
      readonly resolution?: string | null | undefined;
      readonly duration?: number | null | undefined;
    },
  ): Promise<BotAssetRecord[]> {
    if (request.autoRegisterAsset === false) return [];
    const outputs = extractMediaOutputsFromPayload(
      request.capability,
      model,
      request.params ?? {},
      data,
    );
    const created: BotAssetRecord[] = [];
    const assetsDir = this.cp.dataDirLayout.assetsDir;

    for (const out of outputs) {
      const assetId = `asset_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      let localPath: string | null = null;
      let relativePath: string | null = null;
      let byteSize = 0;
      let sha256: string | null = null;
      let resolvedMimeType = out.mimeType;

      if (out.base64Data) {
        const cleaned = out.base64Data.replace(/^data:[^;]+;base64,/, "");
        const buf = Buffer.from(cleaned, "base64");
        const saved = this.cp.store.assets.saveManagedFile(assetsDir, {
          assetId,
          kind: out.kind,
          mimeType: resolvedMimeType,
          data: buf,
          lifecycle: "staging",
        });
        localPath = saved.localPath;
        relativePath = saved.relativePath;
        byteSize = saved.byteSize;
        sha256 = saved.sha256;
      } else if (out.contentText) {
        const buf = Buffer.from(out.contentText, "utf8");
        const saved = this.cp.store.assets.saveManagedFile(assetsDir, {
          assetId,
          kind: out.kind,
          mimeType: resolvedMimeType,
          data: buf,
          lifecycle: "staging",
        });
        localPath = saved.localPath;
        relativePath = saved.relativePath;
        byteSize = saved.byteSize;
        sha256 = saved.sha256;
      } else if (out.sourceUrl && /^https?:\/\//i.test(out.sourceUrl)) {
        // Best-effort download into local managed Asset Hub storage so offline preview & ZIP bundle work seamlessly.
        try {
          const mediaRes = await this.fetchImpl(out.sourceUrl);
          if (mediaRes.ok) {
            const arr = await mediaRes.arrayBuffer();
            if (arr.byteLength > 0 && arr.byteLength <= 50 * 1024 * 1024) {
              const headerMime = mediaRes.headers.get("content-type")?.split(";")[0]?.trim();
              if (headerMime) {
                resolvedMimeType = headerMime;
              }
              const saved = this.cp.store.assets.saveManagedFile(assetsDir, {
                assetId,
                kind: out.kind,
                mimeType: resolvedMimeType,
                data: Buffer.from(arr),
                lifecycle: "staging",
              });
              localPath = saved.localPath;
              relativePath = saved.relativePath;
              byteSize = saved.byteSize;
              sha256 = saved.sha256;
            }
          }
        } catch {
          // Keep sourceUrl even if remote media fetch isn't reachable during tests/offline runs.
        }
      }

      const record = this.cp.store.assets.createAsset({
        id: assetId,
        title: out.title,
        kind: out.kind,
        status: "draft",
        lifecycle: "staging",
        expiresAt: computeStagingExpiresAt(this.cp),
        mimeType: resolvedMimeType,
        botId: request.botId ?? null,
        conversationId: request.conversationId ?? null,
        messageId: request.messageId ?? null,
        runId: request.runId ?? null,
        parentAssetId: request.parentAssetId ?? null,
        capabilityCode: request.capability,
        modelCode: model,
        sourceUrl: out.sourceUrl ?? null,
        localPath,
        relativePath,
        byteSize,
        sha256,
        contentText: out.contentText ?? null,
        tags: [request.capability, model].filter(Boolean),
        metadata: {
          ...out.metadata,
          prompt: typeof request.params?.prompt === "string" ? request.params.prompt : undefined,
          ...(extraMeta?.modelDisplayName ? { modelDisplayName: extraMeta.modelDisplayName } : {}),
          ...(extraMeta?.modelSource ? { modelSource: extraMeta.modelSource } : {}),
          ...(extraMeta?.channelCode ? { channelCode: extraMeta.channelCode } : {}),
          ...(typeof extraMeta?.chargedCredits === "number"
            ? { chargedCredits: extraMeta.chargedCredits }
            : {}),
          ...(extraMeta?.pricingNotice ? { pricingNotice: extraMeta.pricingNotice } : {}),
          ...(extraMeta?.resolution ? { resolution: extraMeta.resolution } : {}),
          ...(extraMeta?.duration != null ? { duration: extraMeta.duration } : {}),
        },
      });
      created.push(record);
      this.cp.publishDomainEvent("asset", record.id, "asset.created", { asset: record });
    }
    return created;
  }

  private async invokeByok(
    request: BotvisCapabilityInvokeRequest,
    slot: BotvisCapabilitySlotConfig,
    botOverride?: BotCapabilityModelOverride | null | undefined,
  ): Promise<BotvisCapabilityInvokeResponse> {
    const byok = slot.byok;
    if (!byok.baseUrl.trim()) {
      throw new BotvisGatewayError(
        "BYOK_NOT_CONFIGURED",
        `能力「${request.capability}」当前处于 BYOK 模式，但尚未填写 Base URL。请前往「设置 → 账号与连接器」完善配置。`,
        400,
      );
    }

    const apiKey = this.resolveInternalVaultSecret(byokVaultSecretKey(request.capability));
    if (byok.authType !== "none" && !apiKey) {
      throw new BotvisGatewayError(
        "BYOK_KEY_MISSING",
        `能力「${request.capability}」当前处于 BYOK 模式，但尚未在本地密钥库保存 API Key。`,
        400,
      );
    }

    const reqModel = request.model?.trim() || undefined;
    const botModel = botOverride?.model?.trim() || undefined;
    const model = reqModel || botModel || byok.model.trim() || "default";
    const modelSource: BotvisCapabilityModelSource = reqModel
      ? "request"
      : botModel
        ? "bot_override"
        : "byok";
    const resolution =
      request.resolution?.trim() ||
      botOverride?.resolution?.trim() ||
      byok.defaultResolution ||
      null;
    const duration =
      normalizePositiveDuration(request.duration) ??
      normalizePositiveDuration(botOverride?.duration) ??
      normalizePositiveDuration(byok.defaultDuration) ??
      null;
    const endpointPath = byok.endpointPath?.trim() || defaultByokEndpointPath(request.capability);
    let targetUrl = joinUrlPath(byok.baseUrl, endpointPath);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...byok.extraHeaders,
    };

    if (apiKey) {
      if (byok.authType === "bearer") {
        headers.Authorization = `Bearer ${apiKey}`;
      } else if (byok.authType === "header") {
        headers[byok.authHeaderName || "X-API-Key"] = apiKey;
      } else if (byok.authType === "query") {
        const parsed = new URL(targetUrl);
        parsed.searchParams.set(byok.authHeaderName || "api_key", apiKey);
        targetUrl = parsed.toString();
      }
    }

    const mergedParams: Record<string, unknown> = {
      ...byok.defaultParams,
      ...request.params,
    };

    let bodyObj: Record<string, unknown>;
    if (request.capability === "image.generate") {
      bodyObj = {
        model,
        prompt: mergedParams.prompt,
        ...(resolution ? { size: resolution } : {}),
        ...mergedParams,
      };
    } else if (request.capability === "model.standard") {
      bodyObj = {
        model,
        ...mergedParams,
      };
    } else {
      bodyObj = {
        model,
        ...(resolution ? { resolution } : {}),
        ...(duration !== null ? { duration } : {}),
        ...mergedParams,
      };
    }

    const res = await this.fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyObj),
    });
    const payload = parseJsonObject(await res.text());
    if (!res.ok) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BYOK_UPSTREAM_ERROR"),
        `自定义 BYOK 通道调用失败（HTTP ${res.status}）：${String(payload.error ?? payload.message ?? "请检查 Base URL、模型名与 API Key")}`,
        res.status,
        payload,
      );
    }

    const requestId = `byok_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const registeredAssets = await this.registerGeneratedAssets(request, model, payload, {
      modelDisplayName: model,
      modelSource,
      channelCode: "byok",
      chargedCredits: 0,
      pricingNotice: null,
      resolution,
      duration,
    });

    return {
      ok: true,
      mode: "byok",
      requestId,
      capability: request.capability,
      model,
      modelDisplayName: model,
      modelSource,
      resolution,
      duration,
      channelCode: "byok",
      pricingNotice: null,
      chargedCredits: 0,
      remainingCredits: null,
      data: payload,
      registeredAssets,
    };
  }

  async invokeCapability(
    request: BotvisCapabilityInvokeRequest,
  ): Promise<BotvisCapabilityInvokeResponse> {
    if (!isCapabilityCode(request.capability)) {
      throw new BotvisGatewayError(
        "INVALID_CAPABILITY",
        `不支持的能力：${request.capability}`,
        400,
      );
    }

    const config = this.getCapabilitiesConfig();
    const slot = config.slots[request.capability];
    const activeMode: BotvisCapabilityChannelMode = request.modeOverride ?? slot.mode;
    const callerBot = request.botId ? this.cp.store.getBot(request.botId) : null;
    const botOverride = callerBot?.capabilityModelOverrides?.[request.capability] ?? null;

    if (activeMode === "byok") {
      return await this.invokeByok(request, slot, botOverride);
    }

    const resolvedParams = resolveCapabilityInvocationParams({
      request,
      slot,
      botOverride,
    });
    const { model, resolution, duration, modelSource } = resolvedParams;
    const idempotencyKey = request.idempotencyKey?.trim() || `botvis-${NodeCrypto.randomUUID()}`;

    const webUrl = this.getWebUrl();
    const { response, payload } = await this.fetchGatewayAuthenticated("/v1/invoke", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        capability: request.capability,
        ...(model ? { model } : {}),
        ...(resolution ? { resolution } : {}),
        ...(duration !== undefined ? { duration } : {}),
        params: request.params ?? {},
      }),
    });

    if (!response.ok) {
      const code = String(payload.code ?? "GATEWAY_INVOKE_FAILED");
      const message = buildFriendlyGatewayErrorMessage({
        status: response.status,
        code,
        rawMessage: String(payload.error ?? "Gateway capability call failed"),
        webUrl,
        details: payload,
      });
      if (typeof payload.remainingCredits === "number") {
        const stored = this.readStoredSession();
        if (stored.wallet) {
          this.writeStoredSession({
            ...stored,
            wallet: {
              ...stored.wallet,
              balanceCredits: payload.remainingCredits,
              updatedAt: this.now().toISOString(),
            },
          });
        }
      }
      throw new BotvisGatewayError(code, message, response.status, payload);
    }

    const resolvedModel = String(payload.model ?? model ?? "default");
    const resolvedResolution =
      typeof payload.resolution === "string" ? payload.resolution : (resolution ?? null);
    const resolvedDuration =
      typeof payload.duration === "number" ? payload.duration : (duration ?? null);
    const chargedCredits = Number(payload.chargedCredits ?? 0);
    const remainingCredits =
      typeof payload.remainingCredits === "number" ? payload.remainingCredits : null;

    if (remainingCredits !== null) {
      const stored = this.readStoredSession();
      if (stored.wallet) {
        this.writeStoredSession({
          ...stored,
          wallet: {
            ...stored.wallet,
            balanceCredits: remainingCredits,
            lifetimeSpent: stored.wallet.lifetimeSpent + chargedCredits,
            spentTodayCredits: stored.wallet.spentTodayCredits + chargedCredits,
            updatedAt: this.now().toISOString(),
          },
          lastSyncedAt: this.now().toISOString(),
        });
      }
    }

    const dataObj =
      payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
        ? (payload.data as Record<string, unknown>)
        : {};
    const channelCode = typeof payload.channelCode === "string" ? payload.channelCode : null;
    const cachedCatalog = this.readStoredCapabilityCatalog();
    const catalogCap = cachedCatalog?.capabilities.find((c) => c.code === request.capability);
    const catalogModel = catalogCap?.models.find((m) => m.code === resolvedModel);
    const modelDisplayName =
      (typeof payload.modelDisplayName === "string" && payload.modelDisplayName.trim()
        ? payload.modelDisplayName.trim()
        : null) ??
      catalogModel?.displayName ??
      null;
    const pricingNotice = extractCapabilityPricingNotice(
      catalogModel ?? { code: resolvedModel, displayName: modelDisplayName ?? resolvedModel },
      payload.pricingNotice ?? dataObj.pricingNotice,
    );

    const registeredAssets = await this.registerGeneratedAssets(request, resolvedModel, dataObj, {
      modelDisplayName: modelDisplayName ?? resolvedModel,
      modelSource,
      channelCode,
      chargedCredits,
      pricingNotice,
      resolution: resolvedResolution,
      duration: resolvedDuration,
    });

    return {
      ok: true,
      mode: "gateway",
      requestId: String(payload.requestId ?? idempotencyKey),
      capability: request.capability,
      model: resolvedModel,
      modelDisplayName,
      modelSource,
      resolution: resolvedResolution,
      duration: resolvedDuration,
      channelCode,
      pricingNotice,
      chargedCredits,
      remainingCredits,
      data: dataObj,
      registeredAssets,
    };
  }

  getLocalBotStoreLinks(): LocalBotStoreLink[] {
    const raw = this.cp.store.getMeta(META_BOT_STORE_LINKS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is LocalBotStoreLink => {
        if (
          !item ||
          typeof item !== "object" ||
          typeof (item as LocalBotStoreLink).botId !== "string" ||
          typeof (item as LocalBotStoreLink).slug !== "string"
        ) {
          return false;
        }
        const link = item as LocalBotStoreLink;
        if (link.role === "installed") {
          const bot = this.cp.store.getBot(link.botId);
          if (!bot) return false;
          if (bot.appInstallChannel === "dev_local" || bot.packInstanceId?.startsWith("dev:")) {
            return false;
          }
        }
        return true;
      });
    } catch {
      return [];
    }
  }

  removeInstalledBotStoreLinksForBotIds(botIds: ReadonlyArray<string>): void {
    const targets = new Set(botIds.filter((id) => Boolean(id.trim())));
    if (targets.size === 0) return;
    const raw = this.cp.store.getMeta(META_BOT_STORE_LINKS_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      const next = parsed.filter((item) => {
        if (!item || typeof item !== "object") return false;
        const link = item as Partial<LocalBotStoreLink>;
        return !(
          link.role === "installed" &&
          typeof link.botId === "string" &&
          targets.has(link.botId)
        );
      });
      if (next.length !== parsed.length) {
        this.cp.store.setMeta(META_BOT_STORE_LINKS_KEY, JSON.stringify(next));
      }
    } catch {
      // ignore malformed metadata
    }
  }

  recordInstalledCloudStoreLink(input: {
    readonly botId: string;
    readonly listingId: string;
    readonly slug: string;
    readonly version: string;
  }): void {
    this.upsertLocalBotStoreLink({
      botId: input.botId,
      role: "installed",
      listingId: input.listingId,
      slug: input.slug,
      version: input.version,
      syncedAt: this.now().toISOString(),
    });
  }

  upsertLocalBotStoreLink(link: LocalBotStoreLink): void {
    const existing = this.getLocalBotStoreLinks().filter(
      (item) => !(item.botId === link.botId && item.slug === link.slug && item.role === link.role),
    );
    existing.push(link);
    this.cp.store.setMeta(META_BOT_STORE_LINKS_KEY, JSON.stringify(existing));
  }

  private removeLocalBotStoreLinksBySlugOrId(slugOrId: string): void {
    const next = this.getLocalBotStoreLinks().filter(
      (item) => item.slug !== slugOrId && item.listingId !== slugOrId,
    );
    this.cp.store.setMeta(META_BOT_STORE_LINKS_KEY, JSON.stringify(next));
  }

  private buildTemplatePayloadFromBot(
    bot: BotProfile,
    overrides?: {
      readonly highlights?: string[] | undefined;
      readonly linkedCapabilities?: BotvisCapabilityCode[] | undefined;
    },
  ): Record<string, unknown> {
    return {
      instructions: bot.instructions ?? "",
      chatIntro: bot.chatIntro ?? null,
      starterPrompts: bot.starterPrompts ?? [],
      highlights: overrides?.highlights ?? [],
      linkedCapabilities: overrides?.linkedCapabilities ?? [],
      permissionMode: "approval_required" as PermissionMode,
      memoryPolicy: bot.memoryPolicy ?? {
        autoRecordRoutineFacts: true,
        confirmOnConflictUpdate: false,
        confirmOnForget: true,
        confirmOnCrossProjectPromote: true,
      },
      toolWhitelist:
        Array.isArray(bot.toolWhitelist) && bot.toolWhitelist.length > 0
          ? bot.toolWhitelist
          : [...BOT_TOOL_NAMES],
      suggestedTags: bot.tags ?? [],
    };
  }

  async publishBotPackToCloudStore(
    manifest: BotPackManifestV2,
    localBotIds?: ReadonlyArray<string>,
  ): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
    readonly artifactUpload?: import("./appSourceWorkspace.ts").PublishReleaseArtifactsResult;
  }> {
    assertManifestExportable(manifest);
    const submit = () => this.publishBotPackToCloudStoreRequest(manifest, localBotIds);
    if (!localBotIds?.length) return submit();
    return this.cp.appSourceWorkspace.submitWithArtifacts(
      manifest.slug,
      manifest,
      localBotIds,
      submit,
    );
  }

  private async publishBotPackToCloudStoreRequest(
    manifest: BotPackManifestV2,
    localBotIds?: ReadonlyArray<string>,
  ): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
  }> {
    assertManifestExportable(manifest);
    const cloudManifest = toCloudStoreManifestPayload(manifest);
    const lightweightManifest = Array.isArray(cloudManifest.embeddedSystems)
      ? {
          ...cloudManifest,
          embeddedSystems: (cloudManifest.embeddedSystems as Array<Record<string, unknown>>).map(
            ({ archiveBase64: _dropped, ...meta }) => meta,
          ),
        }
      : cloudManifest;
    const body = {
      slug: manifest.slug,
      name: manifest.name,
      customRoleLabel:
        manifest.customRoleLabel || (manifest.kind === "cluster" ? "Cluster" : "Bot"),
      avatar: manifest.avatar || "sparkles",
      category: manifest.category || "general",
      kind: manifest.kind,
      description: manifest.description,
      overview: manifest.overview || manifest.description,
      version: manifest.version || "1.0.0",
      changelog: manifest.changelog || "Initial release",
      manifest: lightweightManifest,
      ...(cloudManifest.i18n ? { i18n: cloudManifest.i18n } : {}),
      templatePayload: {
        ...cloudManifest,
        manifest: lightweightManifest,
      },
    };
    const { response, payload } = await this.fetchBotStoreAuthenticated("/v1/bot-store/bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok || !payload.listing) {
      const code = String(payload.code ?? "BOT_STORE_PUBLISH_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(
            payload.error ?? `Failed to publish Bot Pack (HTTP ${response.status})`,
          ),
          webUrl: this.getWebUrl(),
          details: payload,
        }),
        response.status,
        payload,
      );
    }
    const listing = normalizeCloudListing(payload.listing);
    const version = normalizeCloudVersion(payload.version);
    for (const botId of localBotIds ?? []) {
      const trimmed = botId.trim();
      if (!trimmed) continue;
      this.upsertLocalBotStoreLink({
        botId: trimmed,
        role: "published",
        listingId: listing.id,
        slug: listing.slug,
        version: version.version || listing.latestVersion,
        syncedAt: this.now().toISOString(),
      });
    }
    return { listing, version };
  }

  async updateBotPackInCloudStore(
    slugOrId: string,
    manifest: BotPackManifestV2,
    localBotIds?: ReadonlyArray<string>,
  ): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
    readonly artifactUpload?: import("./appSourceWorkspace.ts").PublishReleaseArtifactsResult;
  }> {
    assertManifestExportable(manifest);
    const submit = () => this.updateBotPackInCloudStoreRequest(slugOrId, manifest, localBotIds);
    if (!localBotIds?.length) return submit();
    return this.cp.appSourceWorkspace.submitWithArtifacts(slugOrId, manifest, localBotIds, submit);
  }

  private async updateBotPackInCloudStoreRequest(
    slugOrId: string,
    manifest: BotPackManifestV2,
    localBotIds?: ReadonlyArray<string>,
  ): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
  }> {
    assertManifestExportable(manifest);
    const cloudManifest = toCloudStoreManifestPayload(manifest);
    const lightweightManifest = Array.isArray(cloudManifest.embeddedSystems)
      ? {
          ...cloudManifest,
          embeddedSystems: (cloudManifest.embeddedSystems as Array<Record<string, unknown>>).map(
            ({ archiveBase64: _dropped, ...meta }) => meta,
          ),
        }
      : cloudManifest;
    const body = {
      name: manifest.name,
      customRoleLabel:
        manifest.customRoleLabel || (manifest.kind === "cluster" ? "Cluster" : "Bot"),
      avatar: manifest.avatar || "sparkles",
      category: manifest.category || "general",
      kind: manifest.kind,
      description: manifest.description,
      overview: manifest.overview || manifest.description,
      version: manifest.version || "1.0.0",
      changelog: manifest.changelog || `Updated to v${manifest.version || "1.0.0"}`,
      manifest: lightweightManifest,
      ...(cloudManifest.i18n ? { i18n: cloudManifest.i18n } : {}),
      templatePayload: {
        ...cloudManifest,
        manifest: lightweightManifest,
      },
    };
    const { response, payload } = await this.fetchBotStoreAuthenticated(
      `/v1/bot-store/bots/${encodeURIComponent(slugOrId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok || !payload.listing) {
      const code = String(payload.code ?? "BOT_STORE_UPDATE_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(
            payload.error ?? `Failed to update Bot Pack (HTTP ${response.status})`,
          ),
          webUrl: this.getWebUrl(),
          details: payload,
        }),
        response.status,
        payload,
      );
    }
    const listing = normalizeCloudListing(payload.listing);
    const version = normalizeCloudVersion(payload.version);
    for (const botId of localBotIds ?? []) {
      const trimmed = botId.trim();
      if (!trimmed) continue;
      this.upsertLocalBotStoreLink({
        botId: trimmed,
        role: "published",
        listingId: listing.id,
        slug: listing.slug,
        version: version.version || listing.pendingVersion || listing.latestVersion,
        syncedAt: this.now().toISOString(),
      });
    }
    return { listing, version };
  }

  async uploadBotStoreMedia(input: {
    readonly slug: string;
    readonly kind: "poster" | "screenshot" | "video";
    readonly filename: string;
    readonly contentType: string;
    readonly buffer: Buffer;
  }): Promise<{ readonly url: string }> {
    const form = new FormData();
    form.set("slug", input.slug);
    form.set("kind", input.kind);
    form.set(
      "file",
      new Blob([new Uint8Array(input.buffer)], { type: input.contentType }),
      input.filename,
    );
    const { response, payload } = await this.fetchBotStoreAuthenticated(
      "/v1/bot-store/media/upload",
      {
        method: "POST",
        body: form,
      },
    );
    const url = typeof payload.url === "string" ? payload.url.trim() : "";
    if (!response.ok || !url) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BOT_STORE_MEDIA_UPLOAD_FAILED"),
        String(payload.error ?? `Bot Store media upload failed (HTTP ${response.status})`),
        response.status,
        payload,
      );
    }
    return { url };
  }

  async listCloudBotStoreListings(opts?: {
    readonly query?: string | undefined;
    readonly category?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<CloudBotStoreListResult> {
    const localLinks = this.getLocalBotStoreLinks();
    const params = new URLSearchParams();
    if (opts?.query?.trim()) params.set("query", opts.query.trim());
    if (opts?.category?.trim() && opts.category !== "all") {
      params.set("category", opts.category.trim());
    }
    if (opts?.limit) params.set("limit", String(opts.limit));
    const qs = params.toString();
    const path = `/v1/bot-store/bots${qs ? `?${qs}` : ""}`;

    try {
      const { response, payload } = await this.fetchBotStoreOptionalAuth(path, {
        method: "GET",
      });
      if (!response.ok) {
        return {
          items: [],
          total: 0,
          localLinks,
          remoteError: String(payload.error ?? `HTTP ${response.status}`),
        };
      }
      const items = Array.isArray(payload.items) ? payload.items.map(normalizeCloudListing) : [];
      return {
        items,
        total: Number(payload.total ?? items.length),
        localLinks,
        remoteError: null,
      };
    } catch (error) {
      return {
        items: [],
        total: 0,
        localLinks,
        remoteError: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getCloudBotStoreListing(slugOrId: string): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly versions: CloudBotStoreVersion[];
  }> {
    const { response, payload } = await this.fetchBotStoreOptionalAuth(
      `/v1/bot-store/bots/${encodeURIComponent(slugOrId)}`,
      { method: "GET" },
    );
    if (!response.ok || !payload.listing) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BOT_STORE_FETCH_FAILED"),
        String(payload.error ?? `Failed to load Bot Store listing (${response.status})`),
        response.status,
        payload,
      );
    }
    return {
      listing: normalizeCloudListing(payload.listing),
      versions: Array.isArray(payload.versions) ? payload.versions.map(normalizeCloudVersion) : [],
    };
  }

  /**
   * Enforces that the user has signed in to a Botvis account before downloading,
   * installing, or updating an app from the Cloud Bot Store.
   */
  requireSignedInForBotStoreInstall(): void {
    if (!this.getAccountState().connected) {
      throw new BotvisGatewayError(
        "NOT_AUTHENTICATED",
        "下载安装应用商店中的应用需先登录 Botvis 账号，请登录后重试。",
        401,
      );
    }
  }

  /**
   * Fetches full pull payload (including protectionMode, publisherType, licenseType, and blueprint)
   * from Bot Store `/v1/bot-store/bots/:slugOrId/pull` for local encrypted installation or in-memory merge.
   * Requires a signed-in Botvis account. Falls back to `GET /v1/bot-store/bots/:slugOrId` only if
   * `/pull` is unavailable on a legacy deployment (never on 401/403).
   */
  async fetchCloudBotStorePullPayload(
    slugOrId: string,
    options?: { readonly purpose?: "install" | "update" | "update_plan" | undefined },
  ): Promise<{
    readonly verifiedOfficialInstall: boolean;
    readonly listing: CloudBotStoreListing;
  }> {
    this.requireSignedInForBotStoreInstall();
    const purposeQs = options?.purpose ? `?purpose=${encodeURIComponent(options.purpose)}` : "";
    const { response, payload } = await this.fetchBotStoreAuthenticated(
      `/v1/bot-store/bots/${encodeURIComponent(slugOrId)}/pull${purposeQs}`,
      { method: "POST" },
    );
    if (response.ok && payload.listing) {
      const baseListing = normalizeCloudListing(payload.listing);
      const protectionMode: BotPackProtectionMode =
        payload.protectionMode === "local_share" || payload.protection_mode === "local_share"
          ? "local_share"
          : (baseListing.protectionMode ?? "store_protected");
      const rawPub = payload.publisherType ?? payload.publisher_type;
      const publisherType: BotPackPublisherType =
        rawPub === "official" || rawPub === "developer"
          ? rawPub
          : (baseListing.publisherType ?? "developer");
      const licenseType =
        typeof payload.licenseType === "string"
          ? payload.licenseType
          : typeof payload.license_type === "string"
            ? payload.license_type
            : (baseListing.licenseType ?? BOTVIS_STORE_PROPRIETARY_LICENSE);
      const mergedListing: CloudBotStoreListing = {
        ...baseListing,
        protectionMode,
        publisherType,
        licenseType,
        ...(payload.manifest &&
        typeof payload.manifest === "object" &&
        !Array.isArray(payload.manifest)
          ? { manifest: payload.manifest as Record<string, unknown> }
          : {}),
        ...(payload.templatePayload &&
        typeof payload.templatePayload === "object" &&
        !Array.isArray(payload.templatePayload)
          ? { templatePayload: payload.templatePayload as Record<string, unknown> }
          : {}),
      };
      return {
        listing: mergedListing,
        verifiedOfficialInstall:
          rawPub === "official" &&
          mergedListing.status === "published" &&
          mergedListing.reviewStatus === "approved",
      };
    }

    if (response.status === 401) {
      throw new BotvisGatewayError(
        String(payload.code ?? "NOT_AUTHENTICATED"),
        String(payload.error ?? "下载安装应用商店中的应用需先登录 Botvis 账号，请重新登录后重试。"),
        401,
        payload,
      );
    }

    if (response.status === 403) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BOT_STORE_PULL_FORBIDDEN"),
        String(payload.error ?? `Failed to pull Bot from store (HTTP ${response.status})`),
        response.status,
        payload,
      );
    }

    const detail = await this.getCloudBotStoreListing(slugOrId);
    return { listing: detail.listing, verifiedOfficialInstall: false };
  }

  async publishBotToCloudStore(input: CloudBotStorePublishInput): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
  }> {
    assertBotsExportable(this.cp, [input.botId]);
    const bot = this.cp.store.getBot(input.botId);
    if (!bot) {
      throw new BotvisGatewayError("BOT_NOT_FOUND", `Local Bot "${input.botId}" not found`, 404);
    }
    const templatePayload = this.buildTemplatePayloadFromBot(bot, {
      highlights: input.highlights,
      linkedCapabilities: input.linkedCapabilities,
    });
    const body = {
      ...(input.slug?.trim() ? { slug: input.slug.trim().toLowerCase() } : {}),
      name: (input.name?.trim() || bot.name).trim(),
      customRoleLabel: (input.customRoleLabel?.trim() || bot.customRoleLabel || "Bot").trim(),
      avatar: (input.avatar?.trim() || bot.avatar || "sparkles").trim(),
      category: input.category?.trim() || "general",
      kind: "single" as const,
      description: (
        input.description?.trim() ||
        bot.description ||
        `${bot.name} shared via Botvis Bot Store`
      ).trim(),
      overview: (input.overview?.trim() || bot.description || "").trim(),
      version: input.version?.trim() || "1.0.0",
      changelog: input.changelog?.trim() || "Initial release",
      ...(input.i18n ? { i18n: input.i18n } : {}),
      templatePayload: {
        ...templatePayload,
        recommendedModelHint: input.recommendedModelHint,
        ...(input.i18n ? { i18n: input.i18n } : {}),
        ...(input.demoVideo ? { demoVideo: input.demoVideo } : {}),
      },
    };

    const { response, payload } = await this.fetchBotStoreAuthenticated("/v1/bot-store/bots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok || !payload.listing) {
      const code = String(payload.code ?? "BOT_STORE_PUBLISH_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(payload.error ?? `Failed to publish Bot (HTTP ${response.status})`),
          webUrl: this.getWebUrl(),
          details: payload,
        }),
        response.status,
        payload,
      );
    }
    const listing = normalizeCloudListing(payload.listing);
    const version = normalizeCloudVersion(payload.version);
    this.upsertLocalBotStoreLink({
      botId: bot.id,
      role: "published",
      listingId: listing.id,
      slug: listing.slug,
      version: listing.latestVersion,
      syncedAt: this.now().toISOString(),
    });
    return { listing, version };
  }

  async updateCloudBotStoreListing(
    slugOrId: string,
    input: CloudBotStoreUpdateInput,
  ): Promise<{
    readonly listing: CloudBotStoreListing;
    readonly version: CloudBotStoreVersion;
  }> {
    if (input.botId?.trim()) {
      assertBotsExportable(this.cp, [input.botId.trim()]);
    }
    const bot = input.botId ? this.cp.store.getBot(input.botId) : null;
    const templatePayload = bot
      ? this.buildTemplatePayloadFromBot(bot, {
          highlights: input.highlights,
          linkedCapabilities: input.linkedCapabilities,
        })
      : undefined;

    const body: Record<string, unknown> = {};
    if (input.name?.trim()) body.name = input.name.trim();
    else if (bot?.name) body.name = bot.name;
    if (input.customRoleLabel !== undefined) body.customRoleLabel = input.customRoleLabel.trim();
    if (input.avatar?.trim()) body.avatar = input.avatar.trim();
    else if (bot?.avatar) body.avatar = bot.avatar;
    if (input.category?.trim()) body.category = input.category.trim();
    if (input.description?.trim()) body.description = input.description.trim();
    else if (bot?.description) body.description = bot.description;
    if (input.overview !== undefined) body.overview = input.overview.trim();
    if (input.version?.trim()) body.version = input.version.trim();
    if (input.changelog?.trim()) body.changelog = input.changelog.trim();
    if (input.i18n) body.i18n = input.i18n;
    if (templatePayload || input.i18n || input.demoVideo || input.recommendedModelHint) {
      body.templatePayload = {
        ...templatePayload,
        recommendedModelHint: input.recommendedModelHint,
        ...(input.i18n ? { i18n: input.i18n } : {}),
        ...(input.demoVideo ? { demoVideo: input.demoVideo } : {}),
      };
    }

    const { response, payload } = await this.fetchBotStoreAuthenticated(
      `/v1/bot-store/bots/${encodeURIComponent(slugOrId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok || !payload.listing) {
      const code = String(payload.code ?? "BOT_STORE_UPDATE_FAILED");
      throw new BotvisGatewayError(
        code,
        buildFriendlyGatewayErrorMessage({
          status: response.status,
          code,
          rawMessage: String(
            payload.error ?? `Failed to update Bot Store listing (HTTP ${response.status})`,
          ),
          webUrl: this.getWebUrl(),
          details: payload,
        }),
        response.status,
        payload,
      );
    }
    const listing = normalizeCloudListing(payload.listing);
    const version = normalizeCloudVersion(payload.version);
    if (bot) {
      this.upsertLocalBotStoreLink({
        botId: bot.id,
        role: "published",
        listingId: listing.id,
        slug: listing.slug,
        version: listing.latestVersion,
        syncedAt: this.now().toISOString(),
      });
    }
    return { listing, version };
  }

  async deleteCloudBotStoreListing(slugOrId: string): Promise<{ ok: true }> {
    const { response, payload } = await this.fetchBotStoreAuthenticated(
      `/v1/bot-store/bots/${encodeURIComponent(slugOrId)}`,
      { method: "DELETE" },
    );
    if (!response.ok) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BOT_STORE_DELETE_FAILED"),
        String(payload.error ?? `Failed to delete Bot Store listing (HTTP ${response.status})`),
        response.status,
        payload,
      );
    }
    this.removeLocalBotStoreLinksBySlugOrId(slugOrId);
    return { ok: true };
  }

  async listDeveloperAppVersionsWithArtifacts(
    listingId: string,
  ): Promise<DeveloperAppVersionsResponse> {
    const normalizedId = listingId.trim();
    if (!normalizedId) {
      throw new BotvisGatewayError("VALIDATION_ERROR", "listingId is required", 400);
    }
    const { response, payload } = await this.fetchBotStoreAuthenticated(
      `/v1/bot-store/developer/apps/${encodeURIComponent(normalizedId)}/versions`,
      { method: "GET" },
    );
    if (!response.ok) {
      throw new BotvisGatewayError(
        String(payload.code ?? "BOT_STORE_VERSIONS_FETCH_FAILED"),
        String(payload.error ?? `Failed to list developer app versions (HTTP ${response.status})`),
        response.status,
        payload,
      );
    }
    const normalizeArtifactSummary = (raw: unknown): DeveloperVersionArtifactSummary => {
      const rec =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      return {
        available: Boolean(rec.available),
        sha256: typeof rec.sha256 === "string" && rec.sha256.trim() ? rec.sha256.trim() : null,
        sizeBytes:
          typeof rec.sizeBytes === "number" && Number.isFinite(rec.sizeBytes)
            ? rec.sizeBytes
            : typeof rec.size_bytes === "number" && Number.isFinite(rec.size_bytes)
              ? rec.size_bytes
              : null,
        fileCount:
          typeof rec.fileCount === "number" && Number.isFinite(rec.fileCount)
            ? rec.fileCount
            : typeof rec.file_count === "number" && Number.isFinite(rec.file_count)
              ? rec.file_count
              : null,
        includedSystems: Array.isArray(rec.includedSystems)
          ? rec.includedSystems.map((item) => String(item)).filter(Boolean)
          : [],
        uploadedAt:
          typeof rec.uploadedAt === "string" && rec.uploadedAt.trim()
            ? rec.uploadedAt.trim()
            : null,
      };
    };
    const rawVersions = Array.isArray(payload.versions) ? payload.versions : [];
    const versions: DeveloperAppVersionItem[] = rawVersions
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const artifactsRaw =
          item.artifacts && typeof item.artifacts === "object" && !Array.isArray(item.artifacts)
            ? (item.artifacts as Record<string, unknown>)
            : {};
        return {
          versionId: String(item.versionId ?? item.id ?? ""),
          version: String(item.version ?? ""),
          changelog: String(item.changelog ?? ""),
          reviewStatus: String(item.reviewStatus ?? "approved"),
          createdAt: String(item.createdAt ?? ""),
          artifacts: {
            source: normalizeArtifactSummary(artifactsRaw.source),
            release: normalizeArtifactSummary(artifactsRaw.release),
          },
        };
      });
    return {
      listingId: String(payload.listingId ?? normalizedId),
      slug: String(payload.slug ?? normalizedId),
      versions,
    };
  }

  async uploadDeveloperVersionArtifact(input: {
    readonly listingId: string;
    readonly version: string;
    readonly kind: StoreArtifactKind;
    readonly zipBuffer: Buffer;
    readonly sha256: string;
    readonly fileCount: number;
    readonly includedSystems: ReadonlyArray<string>;
    readonly manifestSummary?: Record<string, unknown> | undefined;
  }): Promise<{ readonly ok: true; readonly artifact: Record<string, unknown> }> {
    const path = `/v1/bot-store/developer/apps/${encodeURIComponent(input.listingId)}/versions/${encodeURIComponent(input.version)}/artifacts?kind=${encodeURIComponent(input.kind)}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/zip",
      "x-artifact-sha256": input.sha256,
      "x-artifact-file-count": String(Math.max(0, Math.round(input.fileCount))),
      "x-artifact-systems": JSON.stringify([...input.includedSystems]),
      ...(input.manifestSummary
        ? { "x-artifact-summary": JSON.stringify(input.manifestSummary) }
        : {}),
    };
    const { response, payload } = await this.fetchBotStoreAuthenticated(path, {
      method: "POST",
      headers,
      body: new Uint8Array(input.zipBuffer),
    });
    if (!response.ok) {
      throw new BotvisGatewayError(
        String(payload.code ?? "ARTIFACT_UPLOAD_FAILED"),
        String(
          payload.error ??
            `Failed to upload ${input.kind} artifact for v${input.version} (HTTP ${response.status})`,
        ),
        response.status,
        payload,
      );
    }
    const artifact =
      payload.artifact && typeof payload.artifact === "object" && !Array.isArray(payload.artifact)
        ? (payload.artifact as Record<string, unknown>)
        : payload;
    return { ok: true, artifact };
  }

  async downloadDeveloperVersionArtifact(input: {
    readonly listingId: string;
    readonly version: string;
    readonly kind: StoreArtifactKind;
  }): Promise<{
    readonly buffer: Buffer;
    readonly sha256: string | null;
    readonly fileName: string;
  }> {
    const primaryUrl = this.getBotStoreUrl();
    const fallbackUrl = this.getGatewayUrl();
    const stored = this.readStoredSession();
    const path = `/v1/bot-store/developer/apps/${encodeURIComponent(input.listingId)}/versions/${encodeURIComponent(input.version)}/artifacts/${encodeURIComponent(input.kind)}`;
    let token = await this.resolveGatewayBearerToken(false);

    const runAt = async (baseUrl: string, bearer: string) => {
      const response = await this.fetchImpl(`${baseUrl}${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/zip, application/json",
        },
      });
      return response;
    };

    const runWithRefresh = async (baseUrl: string) => {
      let response = await runAt(baseUrl, token);
      if (response.status === 401 && stored.authType === "desktop_oauth") {
        token = await this.resolveGatewayBearerToken(true);
        response = await runAt(baseUrl, token);
      }
      return response;
    };

    let response = await runWithRefresh(primaryUrl);
    if (primaryUrl !== fallbackUrl && (response.status === 404 || response.status === 501)) {
      response = await runWithRefresh(fallbackUrl);
    }

    if (!response.ok) {
      const payload = parseJsonObject(await response.text().catch(() => ""));
      throw new BotvisGatewayError(
        String(payload.code ?? "ARTIFACT_DOWNLOAD_FAILED"),
        String(
          payload.error ??
            `Failed to download ${input.kind} artifact for v${input.version} (HTTP ${response.status})`,
        ),
        response.status,
        payload,
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const headerShaRaw = response.headers.get("x-artifact-sha256")?.trim() ?? "";
    const headerSha = headerShaRaw ? headerShaRaw.toLowerCase() : null;
    if (headerSha) {
      const actualSha = NodeCrypto.createHash("sha256").update(buffer).digest("hex").toLowerCase();
      if (actualSha !== headerSha) {
        throw new BotvisGatewayError(
          "ARTIFACT_CHECKSUM_MISMATCH",
          `Downloaded ${input.kind} artifact SHA-256 mismatch (expected ${headerSha}, got ${actualSha})`,
          422,
        );
      }
    }

    const disposition = response.headers.get("content-disposition") ?? "";
    const filenameMatch =
      /filename\*=UTF-8''([^;]+)/iu.exec(disposition) ??
      /filename="?([^";]+)"?/iu.exec(disposition);
    const fileName = filenameMatch?.[1]
      ? decodeURIComponent(filenameMatch[1].trim())
      : `${input.listingId}-${input.version}-${input.kind}.zip`;

    return {
      buffer,
      sha256: headerSha,
      fileName,
    };
  }

  async pullCloudBotStoreListing(
    slugOrId: string,
    opts?: { readonly updateExistingBotId?: string | undefined },
  ): Promise<CloudBotStorePullResult> {
    const { listing: mergedListing, verifiedOfficialInstall } =
      await this.fetchCloudBotStorePullPayload(slugOrId);
    const manifest = cloudListingToManifestV2(mergedListing);
    const effectiveProtectionMode: BotPackProtectionMode =
      mergedListing.protectionMode ?? manifest.protectionMode ?? "store_protected";
    const effectivePublisherType: BotPackPublisherType =
      mergedListing.publisherType ?? manifest.publisherType ?? "developer";
    const effectiveLicenseType =
      mergedListing.licenseType ??
      manifest.licenseType ??
      (effectiveProtectionMode === "store_protected" ? BOTVIS_STORE_PROPRIETARY_LICENSE : null);

    // B1/B2/B3 + C1/C2/C4: Use unified Pack v2 engine with AES-256-GCM encrypted storage for store_protected packs!
    const installedPacks = listInstalledBotPacks(this.cp);
    const matchingPack = installedPacks.find(
      (pack) =>
        (pack.slug === mergedListing.slug || pack.listingId === mergedListing.id) &&
        (!opts?.updateExistingBotId ||
          Object.values(pack.memberMap).some((m) => m.botId === opts.updateExistingBotId)),
    );
    const existingTargetBot = opts?.updateExistingBotId
      ? this.cp.store.getBot(opts.updateExistingBotId)
      : null;
    const existingTargetPack = existingTargetBot
      ? (matchingPack ??
        findPackLockForBotFast(this.cp, existingTargetBot.id, existingTargetBot.packInstanceId))
      : null;

    let bot: BotProfile;
    let action: "installed" | "updated";

    if (matchingPack && !matchingPack.detached) {
      const updated = await applyBotPackUpdate(this.cp, matchingPack.packInstanceId, manifest, {
        confirmStructuralChanges: true,
      });
      const primaryId =
        opts?.updateExistingBotId ?? Object.values(updated.pack.memberMap)[0]?.botId;
      if (manifest.embeddedSystems?.length && primaryId) {
        await installEmbeddedSystemsForPack(this.cp, manifest, updated.pack.memberMap, primaryId);
      }
      bot = (primaryId ? this.cp.store.getBot(primaryId) : null) ?? updated.updatedBots[0]!;
      action = "updated";
    } else if (existingTargetBot && existingTargetPack && !existingTargetPack.detached) {
      const updated = await applyBotPackUpdate(
        this.cp,
        existingTargetPack.packInstanceId,
        manifest,
        {
          confirmStructuralChanges: true,
        },
      );
      if (manifest.embeddedSystems?.length) {
        await installEmbeddedSystemsForPack(
          this.cp,
          manifest,
          updated.pack.memberMap,
          existingTargetBot.id,
        );
      }
      bot = this.cp.store.getBot(existingTargetBot.id) ?? updated.updatedBots[0]!;
      action = "updated";
    } else if (existingTargetBot && existingTargetPack?.detached) {
      throw new BotvisGatewayError(
        "PACK_DETACHED",
        `Bot Pack "${existingTargetPack.name}" is detached from upstream and cannot be overwritten in-place.`,
        409,
      );
    } else if (existingTargetBot) {
      // C1 + C2: Legacy installed bot without a Pack v2 lock — adopt into Pack v2 so store_protected
      // blueprints are encrypted in AES-256-GCM protected.bvpack and NEVER written in plaintext.
      const adopted = adoptExistingBotIntoBotPack(this.cp, existingTargetBot.id, manifest, {
        source: "cloud",
        listingId: mergedListing.id,
        protectionMode: effectiveProtectionMode,
        publisherType: effectivePublisherType,
        licenseType: effectiveLicenseType,
      });
      if (manifest.embeddedSystems?.length) {
        await installEmbeddedSystemsForPack(
          this.cp,
          manifest,
          adopted.pack.memberMap,
          adopted.bot.id,
        );
      }
      bot = this.cp.store.getBot(adopted.bot.id) ?? adopted.bot;
      action = "updated";
    } else {
      const installed = installBotPack(this.cp, manifest, {
        verifiedOfficialInstall,
        source: "cloud",
        listingId: mergedListing.id,
        acceptPermissions: true,
        allowIncompatibleOs: true,
        autoBindDataModels: true,
        protectionMode: effectiveProtectionMode,
        publisherType: effectivePublisherType,
        licenseType: effectiveLicenseType ?? undefined,
      });
      await installEmbeddedSystemsForPack(
        this.cp,
        manifest,
        installed.pack.memberMap,
        installed.primaryBotId,
      );
      bot = this.cp.store.getBot(installed.primaryBotId) ?? installed.bots[0]!;
      action = "installed";
    }

    this.upsertLocalBotStoreLink({
      botId: bot.id,
      role: "installed",
      listingId: mergedListing.id,
      slug: mergedListing.slug,
      version: mergedListing.latestVersion,
      syncedAt: this.now().toISOString(),
    });

    return {
      listing: sanitizeCloudListingForClient(mergedListing),
      bot: sanitizeBotForClient(this.cp, bot),
      action,
      installedVersion: mergedListing.latestVersion,
    };
  }
}

export function resolveLocalFileIfExists(filePath: string): {
  readonly path: string;
  readonly bytes: Buffer;
} | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  const resolved = NodePath.resolve(trimmed);
  if (!NodeFS.existsSync(resolved)) return null;
  const stat = NodeFS.statSync(resolved);
  if (!stat.isFile()) return null;
  return { path: resolved, bytes: NodeFS.readFileSync(resolved) };
}
