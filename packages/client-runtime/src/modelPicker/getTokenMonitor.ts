import type { GetTokenChannelStats, GetTokenChannelStatsItem } from "@t3tools/contracts";

export type GetTokenMonitorTone = "good" | "warn" | "bad" | "idle";
export type GetTokenLatencySeverity = "good" | "warn" | "slow" | "critical";
export type GetTokenMonitorStatusKey =
  | "loading"
  | "unavailable"
  | "no_data"
  | "partial"
  | "no_calls"
  | "stable"
  | "warn"
  | "bad";

export interface GetTokenMonitorTarget {
  readonly slug: string;
  readonly channelRouteKey?: string | undefined;
  readonly channelBaseModel?: string | undefined;
}

export interface GetTokenHealthSummary {
  readonly valid: boolean;
  readonly success: number;
  readonly failure: number;
  readonly total: number;
  readonly rate: number | null;
  readonly rateText: string;
  readonly statusKey: GetTokenMonitorStatusKey;
  readonly tone: GetTokenMonitorTone;
  readonly partial: boolean;
  readonly stale: boolean;
  readonly failed: boolean;
}

export interface GetTokenTtftSummary {
  readonly ms: number | null;
  readonly samples: number | null;
}

const DEFAULT_SNAPSHOT_MAX_AGE_MS = 180_000;
const EXPECTED_BIN_COUNT = 30;

const TIME_MINUTE_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

const TIME_SECOND_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function getTokenBaseModelName(model: GetTokenMonitorTarget): string {
  if (model.channelBaseModel) return model.channelBaseModel;
  if (model.channelRouteKey && !model.slug.startsWith(`${model.channelRouteKey}/`)) {
    return model.slug;
  }
  const slashIndex = model.slug.indexOf("/");
  return slashIndex >= 0 ? model.slug.slice(slashIndex + 1) : model.slug;
}

export function getTokenRoutedModelKey(model: GetTokenMonitorTarget): string {
  const base = getTokenBaseModelName(model);
  if (model.channelRouteKey) {
    return model.slug.startsWith(`${model.channelRouteKey}/`)
      ? model.slug
      : `${model.channelRouteKey}/${base}`;
  }
  return model.slug;
}

export function findGetTokenChannelStatsItem(
  stats: GetTokenChannelStats | null,
  model: GetTokenMonitorTarget,
): GetTokenChannelStatsItem | null {
  if (!stats || stats.items.length === 0) return null;
  const routed = getTokenRoutedModelKey(model);
  const exact = stats.items.find((item) => item.routedModel === routed);
  if (exact) return exact;

  const lowerRouted = routed.toLowerCase();
  const ciMatch = stats.items.find((item) => item.routedModel.toLowerCase() === lowerRouted);
  if (ciMatch) return ciMatch;

  // Fallback when routeKey is unavailable on a bare slug: match only if unambiguous.
  if (!model.channelRouteKey && !model.slug.includes("/")) {
    const baseLower = getTokenBaseModelName(model).toLowerCase();
    const candidates = stats.items.filter((item) => item.model.toLowerCase() === baseLower);
    if (candidates.length === 1) return candidates[0] ?? null;
  }
  return null;
}

function isGetTokenStatsItemValid(
  item: GetTokenChannelStatsItem | null,
): item is GetTokenChannelStatsItem {
  if (!item || !Array.isArray(item.bins) || item.bins.length !== EXPECTED_BIN_COUNT) {
    return false;
  }
  return item.bins.every(
    (bin) =>
      Number.isSafeInteger(bin.success) &&
      bin.success >= 0 &&
      Number.isSafeInteger(bin.failure) &&
      bin.failure >= 0 &&
      Number.isSafeInteger(bin.success + bin.failure),
  );
}

export function isGetTokenSnapshotStale(
  stats: GetTokenChannelStats | null,
  nowMs: number,
): boolean {
  if (!stats) return false;
  const generatedMs = Date.parse(stats.generatedAt);
  if (!Number.isFinite(generatedMs)) return false;
  const maxAgeMs =
    stats.maxAgeSeconds !== undefined && stats.maxAgeSeconds > 0
      ? stats.maxAgeSeconds * 1000
      : DEFAULT_SNAPSHOT_MAX_AGE_MS;
  return nowMs - generatedMs > maxAgeMs;
}

function formatGetTokenSuccessRate(success: number, total: number): string {
  if (total <= 0) return "-";
  const pct = (success / total) * 100;
  return pct === 100 ? "100%" : `${pct.toFixed(1)}%`;
}

export function summarizeGetTokenHealth(
  item: GetTokenChannelStatsItem | null,
  options: {
    readonly loading: boolean;
    readonly error: boolean;
    readonly stale: boolean;
  },
): GetTokenHealthSummary {
  const valid = isGetTokenStatsItemValid(item);
  if (!valid) {
    const statusKey: GetTokenMonitorStatusKey = options.error
      ? "unavailable"
      : options.loading
        ? "loading"
        : "no_data";
    return {
      valid: false,
      success: 0,
      failure: 0,
      total: 0,
      rate: null,
      rateText: "-",
      statusKey,
      tone: "idle",
      partial: false,
      stale: options.stale,
      failed: options.error,
    };
  }

  let success = 0;
  let failure = 0;
  for (const bin of item.bins) {
    success += bin.success;
    failure += bin.failure;
  }
  const total = success + failure;
  const partial = item.attribution !== "exact";
  const rate = !partial && total > 0 ? success / total : null;

  let statusKey: GetTokenMonitorStatusKey;
  let tone: GetTokenMonitorTone;
  if (partial) {
    statusKey = "partial";
    tone = "idle";
  } else if (total === 0) {
    statusKey = "no_calls";
    tone = "idle";
  } else if (failure === 0) {
    statusKey = "stable";
    tone = "good";
  } else if (success / total < 0.5) {
    statusKey = "bad";
    tone = "bad";
  } else {
    statusKey = "warn";
    tone = "warn";
  }

  return {
    valid: true,
    success,
    failure,
    total,
    rate,
    rateText: rate !== null ? formatGetTokenSuccessRate(success, total) : "-",
    statusKey,
    tone,
    partial,
    stale: options.stale,
    failed: options.error,
  };
}

export function extractGetTokenTtft(
  item: GetTokenChannelStatsItem | null,
): GetTokenTtftSummary | null {
  if (!item || item.avgTtftMs === undefined) return null;
  const ms =
    typeof item.avgTtftMs === "number" && Number.isFinite(item.avgTtftMs) && item.avgTtftMs >= 0
      ? item.avgTtftMs
      : null;
  const samples =
    typeof item.ttftSamples === "number" &&
    Number.isSafeInteger(item.ttftSamples) &&
    item.ttftSamples >= 0
      ? item.ttftSamples
      : null;
  return { ms, samples };
}

export function formatGetTokenMonitorMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function getGetTokenTtftSeverity(ms: number): GetTokenLatencySeverity {
  if (ms >= 60_000) return "critical";
  if (ms >= 30_000) return "slow";
  if (ms >= 10_000) return "warn";
  return "good";
}

export function formatGetTokenMonitorTime(value: string | number, withSeconds = false): string {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "-";
  return (withSeconds ? TIME_SECOND_FORMATTER : TIME_MINUTE_FORMATTER).format(ms);
}

export function sortGetTokenModelsByHealth<T>(
  models: ReadonlyArray<T>,
  getStatsItem: (model: T) => GetTokenChannelStatsItem | null,
): T[] {
  const rank = (item: GetTokenChannelStatsItem | null) => {
    const summary = summarizeGetTokenHealth(item, {
      loading: false,
      error: false,
      stale: false,
    });
    const ttft = extractGetTokenTtft(item);
    // Group 0: healthy/warn exact channels with calls; Group 1: no-calls/partial/unknown; Group 2: degraded (<50%)
    const bucket = summary.rate !== null ? (summary.rate >= 0.5 ? 0 : 2) : 1;
    return {
      bucket,
      rate: summary.rate ?? -1,
      ttftMs: ttft?.ms ?? Number.POSITIVE_INFINITY,
      success: summary.success,
    };
  };

  return models
    .map((model, index) => ({ model, index, key: rank(getStatsItem(model)) }))
    .sort((left, right) => {
      if (left.key.bucket !== right.key.bucket) return left.key.bucket - right.key.bucket;
      if (left.key.rate !== right.key.rate) return right.key.rate - left.key.rate;
      if (left.key.ttftMs !== right.key.ttftMs) return left.key.ttftMs - right.key.ttftMs;
      if (left.key.success !== right.key.success) return right.key.success - left.key.success;
      return left.index - right.index;
    })
    .map((entry) => entry.model);
}
