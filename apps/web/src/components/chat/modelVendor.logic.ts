import { isClaudeModelSlug } from "@t3tools/shared/model";

export type ModelVendorKey =
  | "openai"
  | "anthropic"
  | "google"
  | "deepseek"
  | "minimax"
  | "zhipu"
  | "qwen"
  | "moonshot"
  | "tencent"
  | "xai"
  | "meta"
  | "mistral"
  | "bytedance"
  | "unknown";

export const MODEL_VENDOR_LABELS: Readonly<Record<ModelVendorKey, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  deepseek: "DeepSeek",
  minimax: "MiniMax",
  zhipu: "Zhipu GLM",
  qwen: "Qwen",
  moonshot: "Moonshot",
  tencent: "Tencent Hunyuan",
  xai: "xAI",
  meta: "Meta",
  mistral: "Mistral",
  bytedance: "ByteDance",
  unknown: "Model",
};

function stripRoutePrefix(slug: string): string {
  const trimmed = slug.trim().toLowerCase();
  const slashIndex = trimmed.lastIndexOf("/");
  return slashIndex >= 0 ? trimmed.slice(slashIndex + 1).trim() : trimmed;
}

function matchVendorByToken(value: string): ModelVendorKey | null {
  if (/^(?:claude|anthropic)/.test(value)) return "anthropic";
  if (/^(?:deepseek|ds[-_.])/.test(value)) return "deepseek";
  if (/^(?:minimax|abab)/.test(value)) return "minimax";
  if (/^(?:gemini|gemma|google|vertex)/.test(value)) return "google";
  if (/^(?:glm|chatglm|zhipu|cogview|bigmodel)/.test(value)) return "zhipu";
  if (/^(?:qwen|qwq|qvq|tongyi|dashscope|alibaba)/.test(value)) return "qwen";
  if (/^(?:kimi|moonshot)/.test(value)) return "moonshot";
  if (/^(?:hy[-_.]?\d|hunyuan|tencent)/.test(value)) return "tencent";
  if (/^(?:grok|xai|x-ai)/.test(value)) return "xai";
  if (/^(?:llama|meta)/.test(value)) return "meta";
  if (/^(?:mistral|mixtral|codestral|pixtral|ministral)/.test(value)) return "mistral";
  if (/^(?:doubao|seed[-_.]|volc|bytedance)/.test(value)) return "bytedance";
  if (/^(?:gpt|o[1-9](?:[-_.]|$)|codex|chatgpt|openai|davinci|sora)/.test(value)) return "openai";
  return null;
}

/**
 * Infers the upstream model vendor for logo display.
 * Checks the model slug family first so cross-routed models (e.g. `deepseek-r1` served over an
 * OpenAI-compatible `platform: "openai"` channel) still display their true vendor logo.
 */
export function inferModelVendor(
  slug: string,
  explicitVendor?: string | null | undefined,
): ModelVendorKey {
  const baseSlug = stripRoutePrefix(slug);
  const fromSlug = matchVendorByToken(baseSlug);
  if (fromSlug !== null) return fromSlug;

  const fullLower = slug.trim().toLowerCase();
  if (fullLower.includes("deepseek")) return "deepseek";
  if (fullLower.includes("claude") || fullLower.includes("anthropic")) return "anthropic";
  if (fullLower.includes("minimax")) return "minimax";
  if (fullLower.includes("gemini") || fullLower.includes("google")) return "google";
  if (fullLower.includes("glm") || fullLower.includes("zhipu")) return "zhipu";
  if (fullLower.includes("qwen") || fullLower.includes("qwq")) return "qwen";
  if (fullLower.includes("kimi") || fullLower.includes("moonshot")) return "moonshot";
  if (fullLower.includes("grok") || fullLower.includes("x-ai")) return "xai";
  if (fullLower.includes("llama")) return "meta";
  if (fullLower.includes("mistral") || fullLower.includes("mixtral")) return "mistral";
  if (fullLower.includes("doubao")) return "bytedance";

  const normalizedVendor = explicitVendor?.trim().toLowerCase();
  if (normalizedVendor) {
    const fromExplicit = matchVendorByToken(normalizedVendor);
    if (fromExplicit !== null) return fromExplicit;
  }

  return "unknown";
}

export type ConsumptionSpeedTier = "free" | "low" | "normal" | "high" | "very_high" | "custom";

export interface ConsumptionSpeedInfo {
  readonly label: string;
  readonly ratio: number | null;
  readonly tier: ConsumptionSpeedTier;
  readonly rawDescription?: string | undefined;
}

function parseNumericRatio(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/([0-9]+(?:\.[0-9]+)?)\s*[x×](?![a-z0-9_])/i);
  const numericText = match
    ? (match[1] ?? "")
    : /^[0-9]+(?:\.[0-9]+)?$/.test(trimmed)
      ? trimmed
      : "";
  if (!numericText) return null;
  const parsed = Number.parseFloat(numericText);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function formatRateMultiplierValue(ratio: number): string {
  if (ratio === 0) return "0×";
  if (ratio < 0.1) return `${Number(ratio.toFixed(3))}×`;
  if (ratio < 10) return `${Number(ratio.toFixed(2))}×`;
  return `${Number(ratio.toFixed(1))}×`;
}

function classifyConsumptionSpeedTier(ratio: number): Exclude<ConsumptionSpeedTier, "custom"> {
  if (ratio === 0) return "free";
  if (ratio <= 0.5) return "low";
  if (ratio <= 1.0) return "normal";
  if (ratio <= 2.0) return "high";
  return "very_high";
}

/**
 * Resolves a compact WorkBuddy / GetTokenSwitch-style consumption speed badge
 * from either numeric `rateMultiplier` or gateway-provided `rateDescription`.
 */
export function resolveConsumptionSpeed(input: {
  readonly rateMultiplier?: number | null | undefined;
  readonly rateDescription?: string | null | undefined;
}): ConsumptionSpeedInfo | null {
  const rawDescription = input.rateDescription?.trim() || undefined;
  const explicitRatio =
    typeof input.rateMultiplier === "number" &&
    Number.isFinite(input.rateMultiplier) &&
    input.rateMultiplier >= 0
      ? input.rateMultiplier
      : null;
  const parsedDescRatio = rawDescription ? parseNumericRatio(rawDescription) : null;
  const ratio = parsedDescRatio ?? explicitRatio;

  if (ratio !== null) {
    return {
      label: formatRateMultiplierValue(ratio),
      ratio,
      tier: classifyConsumptionSpeedTier(ratio),
      ...(rawDescription ? { rawDescription } : {}),
    };
  }

  if (rawDescription) {
    return {
      label: rawDescription.length > 10 ? `${rawDescription.slice(0, 9)}…` : rawDescription,
      ratio: null,
      tier: "custom",
      rawDescription,
    };
  }

  return null;
}

export type RelayExecutionDriver = "claudeAgent" | "codex";

/**
 * Determines the default execution agent inside a unified relay tab (Botvis / GetToken):
 * Claude models run on Claude Code; all other models default to Codex regardless of relay protocol.
 */
export function resolveRelayExecutionDriver(
  slug: string,
  _explicitVendor?: string | null | undefined,
): RelayExecutionDriver {
  return isClaudeModelSlug(slug) ? "claudeAgent" : "codex";
}

export function sortModelsByConsumptionSpeed<
  T extends {
    readonly rateMultiplier?: number | undefined;
    readonly rateDescription?: string | undefined;
  },
>(models: ReadonlyArray<T>): T[] {
  return models
    .map((model, index) => ({
      model,
      index,
      ratio: resolveConsumptionSpeed(model)?.ratio ?? Number.POSITIVE_INFINITY,
    }))
    .toSorted((left, right) => left.ratio - right.ratio || left.index - right.index)
    .map((entry) => entry.model);
}
