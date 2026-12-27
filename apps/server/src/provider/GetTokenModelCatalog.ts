import type { CustomEndpointModelFilter, GetTokenModelPreviewItem } from "@t3tools/contracts";
import {
  formatCodexModelName,
  formatModelSlugName,
  isClaudeModelSlug as isClaudeModelSlugByName,
  isSelectableChatModelSlug,
} from "@t3tools/shared/model";

export interface ParsedGetTokenChannelModel {
  readonly slug: string;
  readonly baseModel: string;
  readonly name: string;
  readonly channel?: string | undefined;
  readonly routeKey?: string | undefined;
  readonly isDefaultChannel: boolean;
  readonly platform: string;
  readonly vendor?: string | undefined;
  readonly rateMultiplier?: number | undefined;
  readonly rateDescription?: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function nonNegativeFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return undefined;
}

export function stripModelChannelPrefix(slug: string): string {
  const trimmed = slug.trim();
  const slashIndex = trimmed.lastIndexOf("/");
  return slashIndex >= 0 ? trimmed.slice(slashIndex + 1).trim() : trimmed;
}

export function isClaudeModelSlug(slug: string, _platform?: string | undefined): boolean {
  // Classify strictly by model slug: relays such as GetToken expose non-Claude models
  // (e.g. DeepSeek, Gemini, GLM, MiniMax) over `platform: "anthropic"` channels, and
  // only Claude models should route to Claude Code while all others default to Codex.
  return isClaudeModelSlugByName(slug);
}

export function matchesCustomEndpointModelFilter(
  slug: string,
  filter: CustomEndpointModelFilter | undefined,
  platform?: string | undefined,
): boolean {
  if (!filter || filter === "all") return true;
  const isClaude = isClaudeModelSlug(slug, platform);
  return filter === "claude-only" ? isClaude : !isClaude;
}

export function formatRelayBaseModelName(baseModel: string): string {
  return /^gpt-\d/i.test(baseModel)
    ? formatCodexModelName(baseModel)
    : formatModelSlugName(baseModel);
}

export function resolveGetTokenModelChannelsUrl(baseUrl: string | undefined): string | undefined {
  const trimmed = nonEmptyString(baseUrl);
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return undefined;
  const url = new URL(parsed.toString());
  const normalizedPath = url.pathname.replace(/\/+$/, "").replace(/\/v\d+$/i, "");
  url.pathname = `${normalizedPath}/v1/model-channels`;
  url.search = "?include_stats=false";
  url.hash = "";
  return url.toString();
}

function extractModelChannelItems(payload: unknown): ReadonlyArray<unknown> | undefined {
  if (!isRecord(payload)) return undefined;
  if (Array.isArray(payload.items)) return payload.items;
  if (isRecord(payload.data) && Array.isArray(payload.data.items)) {
    return payload.data.items;
  }
  return undefined;
}

/**
 * Parses GetToken `/v1/model-channels` or `/api/desktop/model-channels` payloads.
 * Default channels keep the bare model slug (without channel prefix); non-default channels keep
 * `route_key/model` while deduplicating both duplicate slugs and any non-default row that matches
 * an already-emitted default channel route for the same model.
 */
export function parseGetTokenModelChannelsPayload(
  payload: unknown,
): ReadonlyArray<ParsedGetTokenChannelModel> | undefined {
  const rawItems = extractModelChannelItems(payload);
  if (!rawItems) return undefined;

  interface NormalizedRow {
    readonly model: string;
    readonly routeKey: string | undefined;
    readonly routedModel: string;
    readonly channel: string | undefined;
    readonly platform: string;
    readonly rateMultiplier: number | undefined;
    readonly rateDescription: string | undefined;
    readonly isDefault: boolean;
  }

  const rows: NormalizedRow[] = [];
  for (const item of rawItems) {
    if (!isRecord(item)) continue;
    const model = nonEmptyString(item.model) ?? nonEmptyString(item.id);
    if (!model) continue;
    const routeKey = nonEmptyString(item.route_key);
    const routedModel =
      nonEmptyString(item.routed_model) ?? (routeKey ? `${routeKey}/${model}` : model);
    const channel = nonEmptyString(item.description) ?? nonEmptyString(item.channel);
    const platform = nonEmptyString(item.platform)?.toLowerCase() ?? "";
    const rateMultiplier =
      nonNegativeFiniteNumber(item.multiplier) ?? nonNegativeFiniteNumber(item.rate_multiplier);
    const rateDescription =
      nonEmptyString(item.billing_multiplier_description) ??
      nonEmptyString(item.rate_multiplier_description);
    const isDefault = item.default === true || routeKey === undefined;
    rows.push({
      model,
      routeKey,
      routedModel,
      channel,
      platform,
      rateMultiplier,
      rateDescription,
      isDefault,
    });
  }

  if (rows.length === 0) return undefined;

  const result: ParsedGetTokenChannelModel[] = [];
  const seenSlugs = new Set<string>();
  const defaultRouteKeysByModel = new Map<string, Set<string>>();

  // Pass 1: default channels first using bare model slugs (no channel prefix).
  for (const row of rows) {
    if (!row.isDefault) continue;
    const modelKey = row.model.toLowerCase();
    if (row.routeKey) {
      let routeSet = defaultRouteKeysByModel.get(modelKey);
      if (!routeSet) {
        routeSet = new Set<string>();
        defaultRouteKeysByModel.set(modelKey, routeSet);
      }
      routeSet.add(row.routeKey.toLowerCase());
    }
    if (seenSlugs.has(modelKey)) continue;
    seenSlugs.add(modelKey);
    result.push({
      slug: row.model,
      baseModel: row.model,
      name: formatRelayBaseModelName(row.model),
      ...(row.channel ? { channel: row.channel } : {}),
      ...(row.routeKey ? { routeKey: row.routeKey } : {}),
      ...(row.platform ? { vendor: row.platform } : {}),
      ...(row.rateMultiplier !== undefined ? { rateMultiplier: row.rateMultiplier } : {}),
      ...(row.rateDescription ? { rateDescription: row.rateDescription } : {}),
      isDefaultChannel: true,
      platform: row.platform,
    });
  }

  // Pass 2: non-default channels keep `route_key/model` without duplicating default routes.
  for (const row of rows) {
    if (row.isDefault || !row.routeKey) continue;
    const modelKey = row.model.toLowerCase();
    if (defaultRouteKeysByModel.get(modelKey)?.has(row.routeKey.toLowerCase())) {
      continue;
    }
    const slug = row.routedModel;
    const slugKey = slug.toLowerCase();
    if (seenSlugs.has(slugKey)) continue;
    seenSlugs.add(slugKey);
    const baseName = formatRelayBaseModelName(row.model);
    const channelLabel = row.channel ?? row.routeKey;
    result.push({
      slug,
      baseModel: row.model,
      name: `${baseName} · ${channelLabel}`,
      ...(row.channel ? { channel: row.channel } : {}),
      routeKey: row.routeKey,
      ...(row.platform ? { vendor: row.platform } : {}),
      ...(row.rateMultiplier !== undefined ? { rateMultiplier: row.rateMultiplier } : {}),
      ...(row.rateDescription ? { rateDescription: row.rateDescription } : {}),
      isDefaultChannel: false,
      platform: row.platform,
    });
  }

  return result.length > 0 ? result : undefined;
}

export function resolveModelPlazaUrl(baseUrl: string | undefined): string | undefined {
  const trimmed = nonEmptyString(baseUrl);
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return undefined;
  const url = new URL(parsed.toString());
  const normalizedPath = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/v1\/llm(\/v1)?$/i, "")
    .replace(/\/v\d+$/i, "");
  url.pathname = `${normalizedPath}/api/v1/model-plaza`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

const DEFAULT_BOTVIS_MODEL_PRICING_URL = "https://tokenapi.youidian.com/v1/model-pricing";

const BOTVIS_OFFICIAL_HOSTS = new Set(["tokenapi.youidian.com", "api.botvis.dev"]);

export function isBotvisOfficialEndpointUrl(baseUrl: string | undefined): boolean {
  const trimmed = nonEmptyString(baseUrl);
  if (!trimmed) return false;
  const parsed = URL.parse(trimmed);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return false;
  return BOTVIS_OFFICIAL_HOSTS.has(parsed.hostname.toLowerCase());
}

export function resolveModelPricingUrl(baseUrl: string | undefined): string | undefined {
  const trimmed = nonEmptyString(baseUrl);
  if (!trimmed) return undefined;
  const parsed = URL.parse(trimmed);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return undefined;
  // Legacy Botvis gateway host `api.botvis.dev` serves the admin SPA at `/v1/model-pricing`;
  // the public JSON pricing table lives on `tokenapi.youidian.com`.
  if (parsed.hostname.toLowerCase() === "api.botvis.dev") {
    return DEFAULT_BOTVIS_MODEL_PRICING_URL;
  }
  const url = new URL(parsed.toString());
  const normalizedPath = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/v1\/llm(\/v1)?$/i, "")
    .replace(/\/v\d+$/i, "");
  url.pathname = `${normalizedPath}/v1/model-pricing`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export interface ParsedModelPricingTableModel extends ModelPlazaMetadataEntry {
  readonly slug: string;
}

export function parseModelPricingTableModels(
  payload: unknown,
): ReadonlyArray<ParsedModelPricingTableModel> | undefined {
  if (!isRecord(payload)) return undefined;
  const root = isRecord(payload.data) ? payload.data : payload;
  const rawModels = Array.isArray(root.models) ? root.models : undefined;
  if (!rawModels) return undefined;

  const models: ParsedModelPricingTableModel[] = [];
  const seen = new Set<string>();
  for (const item of rawModels) {
    if (!isRecord(item)) continue;
    if (item.enabled === false) continue;
    const billingMode = nonEmptyString(item.billingMode ?? item.billing_mode)?.toLowerCase();
    if (billingMode !== undefined && billingMode !== "token") continue;
    const code = nonEmptyString(item.modelCode) ?? nonEmptyString(item.model_code);
    if (!code || !isSelectableChatModelSlug(code)) continue;
    const key = code.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const vendor = nonEmptyString(item.vendor)?.toLowerCase();
    const rateMultiplier =
      nonNegativeFiniteNumber(item.consumptionSpeed) ??
      nonNegativeFiniteNumber(item.consumption_speed);
    const rateDescription =
      nonEmptyString(item.rateDescription) ??
      nonEmptyString(item.rate_description) ??
      nonEmptyString(item.rate_multiplier_description);
    const channelRouteKey = nonEmptyString(item.routeKey) ?? nonEmptyString(item.route_key);
    const channelBaseModel =
      nonEmptyString(item.baseModelCode) ?? nonEmptyString(item.base_model);
    const channelLabel = nonEmptyString(item.routeLabel) ?? nonEmptyString(item.channel);
    const channelDescription =
      nonEmptyString(item.routeDescription) ?? nonEmptyString(item.channel_description);
    const isDefaultChannel =
      typeof item.isDefaultRoute === "boolean"
        ? item.isDefaultRoute
        : typeof item.is_default_channel === "boolean"
          ? item.is_default_channel
          : channelRouteKey
            ? channelRouteKey.toLowerCase() === "default"
            : undefined;
    models.push({
      slug: code,
      canonicalModelCode: code,
      ...(vendor ? { vendor } : {}),
      ...(rateMultiplier !== undefined ? { rateMultiplier } : {}),
      ...(rateDescription ? { rateDescription } : {}),
      ...(channelRouteKey ? { channelRouteKey } : {}),
      ...(channelBaseModel ? { channelBaseModel } : {}),
      ...(channelLabel ? { channelLabel } : {}),
      ...(channelDescription ? { channelDescription } : {}),
      ...(isDefaultChannel !== undefined ? { isDefaultChannel } : {}),
    });
  }
  return models.length > 0 ? models : undefined;
}

export function parseModelPricingTableMetadata(
  payload: unknown,
): ReadonlyMap<string, ModelPlazaMetadataEntry> | undefined {
  if (!isRecord(payload)) return undefined;
  const root = isRecord(payload.data) ? payload.data : payload;
  const rawModels = Array.isArray(root.models) ? root.models : undefined;
  if (!rawModels) return undefined;

  const byModel = new Map<string, ModelPlazaMetadataEntry>();
  const aliasEntries: Array<readonly [string, ModelPlazaMetadataEntry]> = [];
  for (const item of rawModels) {
    if (!isRecord(item)) continue;
    if (item.enabled === false) continue;
    const billingMode = nonEmptyString(item.billingMode ?? item.billing_mode)?.toLowerCase();
    if (billingMode !== undefined && billingMode !== "token") continue;
    const code = nonEmptyString(item.modelCode) ?? nonEmptyString(item.model_code);
    if (!code || !isSelectableChatModelSlug(code)) continue;
    const vendor = nonEmptyString(item.vendor)?.toLowerCase();
    const rateMultiplier =
      nonNegativeFiniteNumber(item.consumptionSpeed) ??
      nonNegativeFiniteNumber(item.consumption_speed);
    const rateDescription =
      nonEmptyString(item.rateDescription) ??
      nonEmptyString(item.rate_description) ??
      nonEmptyString(item.rate_multiplier_description);
    const channelRouteKey = nonEmptyString(item.routeKey) ?? nonEmptyString(item.route_key);
    const channelBaseModel =
      nonEmptyString(item.baseModelCode) ?? nonEmptyString(item.base_model);
    const channelLabel = nonEmptyString(item.routeLabel) ?? nonEmptyString(item.channel);
    const channelDescription =
      nonEmptyString(item.routeDescription) ?? nonEmptyString(item.channel_description);
    const isDefaultChannel =
      typeof item.isDefaultRoute === "boolean"
        ? item.isDefaultRoute
        : typeof item.is_default_channel === "boolean"
          ? item.is_default_channel
          : channelRouteKey
            ? channelRouteKey.toLowerCase() === "default"
            : undefined;
    const entry: ModelPlazaMetadataEntry = {
      canonicalModelCode: code,
      ...(vendor ? { vendor } : {}),
      ...(rateMultiplier !== undefined ? { rateMultiplier } : {}),
      ...(rateDescription ? { rateDescription } : {}),
      ...(channelRouteKey ? { channelRouteKey } : {}),
      ...(channelBaseModel ? { channelBaseModel } : {}),
      ...(channelLabel ? { channelLabel } : {}),
      ...(channelDescription ? { channelDescription } : {}),
      ...(isDefaultChannel !== undefined ? { isDefaultChannel } : {}),
    };
    byModel.set(code.toLowerCase(), entry);
    if (Array.isArray(item.aliases)) {
      for (const rawAlias of item.aliases) {
        const alias = nonEmptyString(rawAlias);
        if (alias) {
          aliasEntries.push([alias.toLowerCase(), entry]);
        }
      }
    }
  }
  // Primary modelCode entries take precedence over aliases.
  for (const [aliasKey, entry] of aliasEntries) {
    if (!byModel.has(aliasKey)) {
      byModel.set(aliasKey, entry);
    }
  }
  return byModel.size > 0 ? byModel : undefined;
}

export interface ModelPlazaMetadataEntry {
  readonly canonicalModelCode?: string | undefined;
  readonly vendor?: string | undefined;
  readonly rateMultiplier?: number | undefined;
  readonly rateDescription?: string | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly channelBaseModel?: string | undefined;
  readonly channelDescription?: string | undefined;
  readonly isDefaultChannel?: boolean | undefined;
}

/**
 * Extracts best-effort vendor and lowest effective rate multiplier per model name
 * from a Sub2API `/api/v1/model-plaza` response payload.
 */
export function parseModelPlazaMetadata(
  payload: unknown,
): ReadonlyMap<string, ModelPlazaMetadataEntry> | undefined {
  if (!isRecord(payload)) return undefined;
  const root = isRecord(payload.data) ? payload.data : payload;
  const rawGroups = Array.isArray(root.groups) ? root.groups : undefined;
  if (!rawGroups) return undefined;

  const byModel = new Map<string, ModelPlazaMetadataEntry>();
  for (const group of rawGroups) {
    if (!isRecord(group)) continue;
    const groupPlatform = nonEmptyString(group.platform)?.toLowerCase();
    const groupName = nonEmptyString(group.name);
    const groupRate =
      nonNegativeFiniteNumber(group.user_rate_multiplier) ??
      nonNegativeFiniteNumber(group.rate_multiplier);
    const rawModels = Array.isArray(group.models) ? group.models : [];
    for (const model of rawModels) {
      if (!isRecord(model)) continue;
      const name = nonEmptyString(model.name) ?? nonEmptyString(model.id);
      if (!name) continue;
      const key = name.toLowerCase();
      const vendor = nonEmptyString(model.platform)?.toLowerCase() ?? groupPlatform;
      const pricing = isRecord(model.pricing) ? model.pricing : undefined;
      const rateMultiplier =
        nonNegativeFiniteNumber(model.effective_rate_multiplier) ??
        nonNegativeFiniteNumber(pricing?.rate_multiplier) ??
        groupRate;
      const prev = byModel.get(key);
      if (
        !prev ||
        (rateMultiplier !== undefined &&
          (prev.rateMultiplier === undefined || rateMultiplier < prev.rateMultiplier))
      ) {
        byModel.set(key, {
          ...(vendor ? { vendor } : prev?.vendor ? { vendor: prev.vendor } : {}),
          ...(rateMultiplier !== undefined
            ? { rateMultiplier }
            : prev?.rateMultiplier !== undefined
              ? { rateMultiplier: prev.rateMultiplier }
              : {}),
          ...(groupName
            ? { channelLabel: groupName }
            : prev?.channelLabel
              ? { channelLabel: prev.channelLabel }
              : {}),
        });
      }
    }
  }
  return byModel.size > 0 ? byModel : undefined;
}

export function extractCustomModelPricingMetadata(item: Record<string, unknown>): {
  readonly vendor?: string | undefined;
  readonly rateMultiplier?: number | undefined;
  readonly rateDescription?: string | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly channelBaseModel?: string | undefined;
  readonly channelDescription?: string | undefined;
  readonly isDefaultChannel?: boolean | undefined;
} {
  const pricing = isRecord(item.pricing) ? item.pricing : undefined;
  const vendor =
    nonEmptyString(item.platform)?.toLowerCase() ??
    nonEmptyString(item.vendor)?.toLowerCase() ??
    nonEmptyString(item.owned_by)?.toLowerCase();
  const rateMultiplier =
    nonNegativeFiniteNumber(item.multiplier) ??
    nonNegativeFiniteNumber(item.rate_multiplier) ??
    nonNegativeFiniteNumber(item.effective_rate_multiplier) ??
    nonNegativeFiniteNumber(pricing?.rate_multiplier);
  const rateDescription =
    nonEmptyString(item.billing_multiplier_description) ??
    nonEmptyString(item.rate_multiplier_description) ??
    nonEmptyString(pricing?.rate_multiplier_description);
  const channelLabel = nonEmptyString(item.channel) ?? nonEmptyString(item.route_label);
  const channelRouteKey = nonEmptyString(item.route_key) ?? nonEmptyString(item.routeKey);
  const channelBaseModel = nonEmptyString(item.base_model) ?? nonEmptyString(item.baseModelCode);
  const channelDescription =
    nonEmptyString(item.channel_description) ?? nonEmptyString(item.route_description);
  const isDefaultChannel =
    typeof item.is_default_channel === "boolean"
      ? item.is_default_channel
      : typeof item.isDefaultRoute === "boolean"
        ? item.isDefaultRoute
        : undefined;
  return {
    ...(vendor ? { vendor } : {}),
    ...(rateMultiplier !== undefined ? { rateMultiplier } : {}),
    ...(rateDescription ? { rateDescription } : {}),
    ...(channelLabel ? { channelLabel } : {}),
    ...(channelRouteKey ? { channelRouteKey } : {}),
    ...(channelBaseModel ? { channelBaseModel } : {}),
    ...(channelDescription ? { channelDescription } : {}),
    ...(isDefaultChannel !== undefined ? { isDefaultChannel } : {}),
  };
}

function pricingMatchPriority(slug: string, canonicalKey: string): number {
  const slugKey = slug.toLowerCase();
  if (slugKey === canonicalKey) return 3;
  const baseKey = stripModelChannelPrefix(slug).toLowerCase();
  if (baseKey === canonicalKey) return 2;
  if (!slug.includes("/")) return 1;
  return 0;
}

export function filterModelsByPricingCatalog<T extends { readonly slug: string }>(
  models: ReadonlyArray<T>,
  metadata: ReadonlyMap<string, ModelPlazaMetadataEntry>,
): Array<T> {
  if (metadata.size === 0) return [...models];
  const matched: Array<T> = [];
  const bestByCanonical = new Map<string, { readonly index: number; readonly priority: number }>();

  for (const model of models) {
    const slugKey = model.slug.toLowerCase();
    const baseKey = stripModelChannelPrefix(model.slug).toLowerCase();
    const meta = metadata.get(slugKey) ?? metadata.get(baseKey);
    if (!meta) continue;

    const canonicalKey = meta.canonicalModelCode?.toLowerCase();
    if (!canonicalKey) {
      matched.push(model);
      continue;
    }

    const priority = pricingMatchPriority(model.slug, canonicalKey);
    const existing = bestByCanonical.get(canonicalKey);
    if (!existing) {
      bestByCanonical.set(canonicalKey, { index: matched.length, priority });
      matched.push(model);
    } else if (priority > existing.priority) {
      matched[existing.index] = model;
      bestByCanonical.set(canonicalKey, { index: existing.index, priority });
    }
  }

  return matched.length > 0 ? matched : [...models];
}

export function stripModelChannelLabels<T extends { readonly channelLabel?: string | undefined }>(
  models: ReadonlyArray<T>,
): Array<T> {
  return models.map((model) => {
    if (model.channelLabel === undefined) return model;
    const { channelLabel: _omitted, ...rest } = model;
    return rest as T;
  });
}

export function applyModelPlazaMetadata<
  T extends {
    readonly slug: string;
    readonly name: string;
    readonly vendor?: string | undefined;
    readonly rateMultiplier?: number | undefined;
    readonly rateDescription?: string | undefined;
    readonly channelLabel?: string | undefined;
    readonly channelRouteKey?: string | undefined;
    readonly channelBaseModel?: string | undefined;
    readonly channelDescription?: string | undefined;
    readonly isDefaultChannel?: boolean | undefined;
  },
>(
  models: ReadonlyArray<T>,
  metadata: ReadonlyMap<string, ModelPlazaMetadataEntry>,
): Array<T & Omit<ModelPlazaMetadataEntry, "canonicalModelCode">> {
  return models.map((model) => {
    const baseSlug = stripModelChannelPrefix(model.slug).toLowerCase();
    const meta = metadata.get(model.slug.toLowerCase()) ?? metadata.get(baseSlug);
    if (!meta) return model;
    return {
      ...model,
      ...(model.vendor ? {} : meta.vendor ? { vendor: meta.vendor } : {}),
      ...(model.rateMultiplier !== undefined
        ? {}
        : meta.rateMultiplier !== undefined
          ? { rateMultiplier: meta.rateMultiplier }
          : {}),
      ...(model.rateDescription
        ? {}
        : meta.rateDescription
          ? { rateDescription: meta.rateDescription }
          : {}),
      ...(model.channelLabel ? {} : meta.channelLabel ? { channelLabel: meta.channelLabel } : {}),
      ...(model.channelRouteKey
        ? {}
        : meta.channelRouteKey
          ? { channelRouteKey: meta.channelRouteKey }
          : {}),
      ...(model.channelBaseModel
        ? {}
        : meta.channelBaseModel
          ? { channelBaseModel: meta.channelBaseModel }
          : {}),
      ...(model.channelDescription
        ? {}
        : meta.channelDescription
          ? { channelDescription: meta.channelDescription }
          : {}),
      ...(model.isDefaultChannel !== undefined
        ? {}
        : meta.isDefaultChannel !== undefined
          ? { isDefaultChannel: meta.isDefaultChannel }
          : {}),
    };
  });
}

export function splitGetTokenModelsForProviders(
  models: ReadonlyArray<ParsedGetTokenChannelModel>,
): {
  readonly codexModels: ReadonlyArray<GetTokenModelPreviewItem>;
  readonly claudeModels: ReadonlyArray<GetTokenModelPreviewItem>;
} {
  const codexModels: GetTokenModelPreviewItem[] = [];
  const claudeModels: GetTokenModelPreviewItem[] = [];

  for (const model of models) {
    const preview: GetTokenModelPreviewItem = {
      slug: model.slug,
      name: model.name,
      ...(model.channel ? { channel: model.channel } : {}),
      isDefaultChannel: model.isDefaultChannel,
      platform: model.platform,
    };
    if (isClaudeModelSlug(model.slug, model.platform)) {
      claudeModels.push(preview);
    } else {
      codexModels.push(preview);
    }
  }

  return { codexModels, claudeModels };
}
