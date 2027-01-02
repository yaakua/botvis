// @effect-diagnostics nodeBuiltinImport:off
import {
  COMPUTER_USE_DEFAULT_FAST_MODEL,
  COMPUTER_USE_DEFAULT_SLOW_MODEL,
  type ComputerUseFastExecutionSettings,
} from "@t3tools/computer-use-contracts/settings";
import type { ProviderInstanceConfig, TextGeneratorConfig } from "@t3tools/contracts";

export type FastComputerUseTransport =
  | "openrouter_decisions"
  | "openai_compatible"
  | "anthropic"
  | "tier0_only";

export interface FastComputerUseModelTarget {
  readonly transport: FastComputerUseTransport;
  readonly source:
    | "explicit_override"
    | "openrouter_text_generator"
    | "caller_provider_http"
    | "user_text_generator"
    | "other_provider_http"
    | "botvis_official_fallback"
    | "tier0_only";
  readonly providerLabel: string;
  readonly instanceId?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly fastModel?: string;
  readonly slowModel?: string;
  readonly reason: string;
}

export interface FastModelResolverSettingsInput {
  readonly providerInstances?: Readonly<Record<string, ProviderInstanceConfig>> | undefined;
  readonly textGenerators?: Readonly<Record<string, TextGeneratorConfig>> | undefined;
  /** Optional model slugs observed per provider instance from live snapshots. */
  readonly availableModelsByInstance?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
  readonly callerProviderInstanceId?: string | undefined;
  /** Optional saved fast-execution settings from computer-use.json. */
  readonly fastExecutionSettings?: ComputerUseFastExecutionSettings | undefined;
  /** Optional explicit override (e.g. user configured OpenRouter or fast HTTP endpoint). */
  readonly override?:
    | {
        readonly transport?: Exclude<FastComputerUseTransport, "tier0_only"> | undefined;
        readonly baseUrl?: string | undefined;
        readonly apiKey?: string | undefined;
        readonly fastModel?: string | undefined;
        readonly slowModel?: string | undefined;
        readonly label?: string | undefined;
      }
    | undefined;
  /** Environment variables (only checked for explicit OPENROUTER_API_KEY when no settings override exists). */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Optional resolver for `secret://` references in provider env or textGenerators. */
  readonly resolveSecret?: ((value: unknown) => string | undefined) | undefined;
}

const DEFAULT_OPENROUTER_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OPENROUTER_DECIDER = "perplexity/guardian-1-decider";
const DEFAULT_OPENROUTER_SLOW = "qwen/qwen3.8-flash";

/**
 * Drivers whose local OAuth tokens must NEVER be extracted for direct HTTP calls.
 * Antigravity internal CloudCode endpoints are strictly off-limits.
 */
const FORBIDDEN_DIRECT_TOKEN_DRIVERS = new Set(["antigravity"]);

const FAST_MODEL_PRIORITY_PATTERNS: ReadonlyArray<RegExp> = [
  /decider|decision/i,
  /^hy4[-_.]?flash/i,
  /flash[-_.]?lite/i,
  /deepseek[-_.]?v?[\d.]*[-_.]?flash/i,
  /qwen[\d.]*[-_.]?flash/i,
  /gemini[\d.-]*[-_.]?flash/i,
  /\bnano\b/i,
  /haiku/i,
  /\bmini\b/i,
  /\bturbo\b/i,
  /\bfast\b/i,
  /flash/i,
];

const SLOW_MODEL_PRIORITY_PATTERNS: ReadonlyArray<RegExp> = [
  /^hy4[-_.]?flash/i,
  /flash/i,
  /sonnet/i,
  /haiku/i,
  /mini/i,
  /deepseek/i,
  /gpt-4\.1|gpt-5|gpt-6/i,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/u, "");
}

function isOpenRouterUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function isBotvisOfficialInstance(instanceId: string, config: ProviderInstanceConfig): boolean {
  if (instanceId.includes("botvis_official")) return true;
  if (isRecord(config.config) && config.config.relayProvider === "botvis") return true;
  return false;
}

function extractCustomModelSlugs(config: unknown): string[] {
  if (!isRecord(config) || !Array.isArray(config.customModels)) return [];
  const out: string[] = [];
  for (const entry of config.customModels) {
    if (typeof entry === "string" && entry.trim()) {
      out.push(entry.trim());
    } else if (isRecord(entry)) {
      const slug = readString(entry.slug) ?? readString(entry.id) ?? readString(entry.model);
      if (slug) out.push(slug);
    }
  }
  return out;
}

export function pickFastestModel(
  models: ReadonlyArray<string>,
  fallback: string,
  preferredModel?: string,
): string {
  const unique = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  if (unique.length === 0) return preferredModel?.trim() || fallback;
  const preferred = preferredModel?.trim();
  if (preferred) {
    const exact = unique.find((m) => m.toLowerCase() === preferred.toLowerCase());
    if (exact) return exact;
  }
  for (const pattern of FAST_MODEL_PRIORITY_PATTERNS) {
    const hit = unique.find((m) => pattern.test(m));
    if (hit) return hit;
  }
  return unique[0] ?? preferred ?? fallback;
}

export function pickSlowModel(
  models: ReadonlyArray<string>,
  fallback: string,
  preferredModel?: string,
): string {
  const unique = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  if (unique.length === 0) return preferredModel?.trim() || fallback;
  const preferred = preferredModel?.trim();
  if (preferred) {
    const exact = unique.find((m) => m.toLowerCase() === preferred.toLowerCase());
    if (exact) return exact;
  }
  for (const pattern of SLOW_MODEL_PRIORITY_PATTERNS) {
    const hit = unique.find((m) => pattern.test(m));
    if (hit) return hit;
  }
  return unique[0] ?? preferred ?? fallback;
}

function readEnvMap(
  instance: ProviderInstanceConfig,
  resolveSecret?: (value: unknown) => string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of instance.environment ?? []) {
    const name = item.name.trim();
    if (!name) continue;
    const rawValue =
      typeof item.value === "string"
        ? item.value.trim()
        : (resolveSecret?.(item.value)?.trim() ?? "");
    if (rawValue) out[name] = rawValue;
  }
  return out;
}

interface ExtractedHttpEndpoint {
  readonly transport: Exclude<FastComputerUseTransport, "tier0_only">;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fastModel: string;
  readonly slowModel: string;
  readonly label: string;
}

function extractDirectHttpFromProviderInstance(
  instanceId: string,
  instance: ProviderInstanceConfig,
  knownModels: ReadonlyArray<string>,
  preferredFastModel: string,
  preferredSlowModel: string,
  resolveSecret?: (value: unknown) => string | undefined,
): ExtractedHttpEndpoint | null {
  if (instance.enabled === false || instance.removed === true) return null;
  const driver = String(instance.driver);
  if (FORBIDDEN_DIRECT_TOKEN_DRIVERS.has(driver)) return null;

  const envMap = readEnvMap(instance, resolveSecret);
  const cfg = isRecord(instance.config) ? instance.config : {};
  const modelPool = [...knownModels, ...extractCustomModelSlugs(cfg)];
  const label = instance.displayName?.trim() || instanceId;

  // 1. Anthropic-compatible provider instance (e.g. Claude Code custom relay / Botvis Official Claude)
  const anthropicKey = envMap.ANTHROPIC_AUTH_TOKEN || envMap.ANTHROPIC_API_KEY;
  const anthropicUrl =
    readString(cfg.apiBaseUrl) ||
    envMap.ANTHROPIC_BASE_URL ||
    (driver === "claudeAgent" && anthropicKey ? "https://api.anthropic.com" : undefined);
  if (anthropicKey && anthropicUrl) {
    const normalized = normalizeUrl(anthropicUrl);
    const baseUrl = normalized.endsWith("/v1") ? normalized : `${normalized}/v1`;
    return {
      transport: isOpenRouterUrl(baseUrl) ? "openrouter_decisions" : "anthropic",
      baseUrl,
      apiKey: anthropicKey,
      fastModel: isOpenRouterUrl(baseUrl)
        ? DEFAULT_OPENROUTER_DECIDER
        : pickFastestModel(modelPool, "claude-haiku-4-5", preferredFastModel),
      slowModel: isOpenRouterUrl(baseUrl)
        ? DEFAULT_OPENROUTER_SLOW
        : pickSlowModel(modelPool, "claude-haiku-4-5", preferredSlowModel),
      label,
    };
  }

  // 2. OpenAI-compatible / OpenRouter provider instance (e.g. Codex custom relay, OpenCode, GetToken, Botvis Official Codex)
  const openAiKey = envMap.OPENAI_API_KEY || envMap.OPENROUTER_API_KEY;
  const openAiUrl =
    readString(cfg.apiBaseUrl) ||
    envMap.OPENAI_BASE_URL ||
    envMap.OPENAI_API_BASE ||
    (envMap.OPENROUTER_API_KEY ? DEFAULT_OPENROUTER_URL : undefined);
  if (openAiKey && openAiUrl) {
    const normalized = normalizeUrl(openAiUrl);
    const baseUrl = normalized.endsWith("/v1") ? normalized : `${normalized}/v1`;
    const isOr = isOpenRouterUrl(baseUrl);
    return {
      transport: isOr ? "openrouter_decisions" : "openai_compatible",
      baseUrl,
      apiKey: openAiKey,
      fastModel: isOr
        ? DEFAULT_OPENROUTER_DECIDER
        : pickFastestModel(modelPool, preferredFastModel, preferredFastModel),
      slowModel: isOr
        ? DEFAULT_OPENROUTER_SLOW
        : pickSlowModel(modelPool, preferredSlowModel, preferredSlowModel),
      label,
    };
  }

  return null;
}

function extractDirectHttpFromTextGenerator(
  id: string,
  generator: TextGeneratorConfig,
  preferredFastModel: string,
  preferredSlowModel: string,
  resolveSecret?: (value: unknown) => string | undefined,
): ExtractedHttpEndpoint | null {
  if (!generator.enabled) return null;
  const apiKey =
    typeof generator.apiKey === "string"
      ? generator.apiKey.trim()
      : (resolveSecret?.(generator.apiKey)?.trim() ?? "");
  const baseUrl = normalizeUrl(generator.baseUrl);
  if (!baseUrl) return null;
  const isOr = isOpenRouterUrl(baseUrl);
  const label = generator.label?.trim() || id;
  if (isOr) {
    return {
      transport: "openrouter_decisions",
      baseUrl: baseUrl.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`,
      apiKey,
      fastModel: DEFAULT_OPENROUTER_DECIDER,
      slowModel: DEFAULT_OPENROUTER_SLOW,
      label,
    };
  }
  return {
    transport: generator.kind === "anthropic" ? "anthropic" : "openai_compatible",
    baseUrl,
    apiKey,
    fastModel: generator.kind === "anthropic" ? "claude-haiku-4-5" : preferredFastModel,
    slowModel: generator.kind === "anthropic" ? "claude-sonnet-4-5" : preferredSlowModel,
    label,
  };
}

/**
 * Picks the fastest direct-HTTP fast-brain route without requiring Botvis Official:
 * override -> OpenRouter /v1/decisions -> caller HTTP provider -> user textGenerator/HTTP provider -> optional Botvis Official -> tier0_only.
 */
export function resolveFastComputerUseModelTarget(
  input: FastModelResolverSettingsInput,
): FastComputerUseModelTarget {
  const fastSettings = input.fastExecutionSettings;
  const preferredFastModel =
    readString(fastSettings?.defaultFastModel) ?? COMPUTER_USE_DEFAULT_FAST_MODEL;
  const preferredSlowModel =
    readString(fastSettings?.defaultSlowModel) ?? COMPUTER_USE_DEFAULT_SLOW_MODEL;

  // 1a. Explicit programmatic override
  const ov = input.override;
  if (ov?.baseUrl && ov.apiKey) {
    const baseUrl = normalizeUrl(ov.baseUrl);
    const transport =
      ov.transport ?? (isOpenRouterUrl(baseUrl) ? "openrouter_decisions" : "openai_compatible");
    return {
      transport,
      source: "explicit_override",
      providerLabel: ov.label?.trim() || "Custom Fast Computer Use Model",
      baseUrl,
      apiKey: ov.apiKey.trim(),
      fastModel:
        ov.fastModel?.trim() ||
        (transport === "openrouter_decisions"
          ? DEFAULT_OPENROUTER_DECIDER
          : transport === "anthropic"
            ? "claude-haiku-4-5"
            : preferredFastModel),
      slowModel:
        ov.slowModel?.trim() ||
        (transport === "openrouter_decisions"
          ? DEFAULT_OPENROUTER_SLOW
          : ov.fastModel?.trim() || preferredSlowModel),
      reason: "Using explicit Fast Computer Use model configuration.",
    };
  }

  // 1b. Settings custom endpoint override (modelMode === "custom")
  const customBaseUrl = readString(fastSettings?.customBaseUrl);
  if (fastSettings?.modelMode === "custom" && customBaseUrl) {
    const baseUrl = normalizeUrl(customBaseUrl);
    const transport =
      fastSettings.customTransport !== "auto"
        ? fastSettings.customTransport
        : isOpenRouterUrl(baseUrl)
          ? "openrouter_decisions"
          : "openai_compatible";
    const apiKey = fastSettings.customApiKey.trim();
    return {
      transport,
      source: "explicit_override",
      providerLabel: "Custom Fast Computer Use Endpoint",
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      fastModel:
        transport === "openrouter_decisions" &&
        preferredFastModel === COMPUTER_USE_DEFAULT_FAST_MODEL
          ? DEFAULT_OPENROUTER_DECIDER
          : preferredFastModel,
      slowModel:
        transport === "openrouter_decisions" &&
        preferredSlowModel === COMPUTER_USE_DEFAULT_SLOW_MODEL
          ? DEFAULT_OPENROUTER_SLOW
          : preferredSlowModel,
      reason: `Using custom Fast Computer Use endpoint (${transport}) with ${preferredFastModel}.`,
    };
  }

  const envOpenRouterKey = readString(input.env?.OPENROUTER_API_KEY);
  if (envOpenRouterKey) {
    return {
      transport: "openrouter_decisions",
      source: "explicit_override",
      providerLabel: "OpenRouter (env)",
      baseUrl: DEFAULT_OPENROUTER_URL,
      apiKey: envOpenRouterKey,
      fastModel: DEFAULT_OPENROUTER_DECIDER,
      slowModel: DEFAULT_OPENROUTER_SLOW,
      reason: "Using OPENROUTER_API_KEY for /api/v1/decisions fast brain.",
    };
  }

  const textGenerators = Object.entries(input.textGenerators ?? {});
  const extractedGenerators = textGenerators
    .map(([id, cfg]) => ({
      id,
      endpoint: extractDirectHttpFromTextGenerator(
        id,
        cfg,
        preferredFastModel,
        preferredSlowModel,
        input.resolveSecret,
      ),
    }))
    .filter(
      (entry): entry is { readonly id: string; readonly endpoint: ExtractedHttpEndpoint } =>
        entry.endpoint !== null,
    );

  // 2. OpenRouter configured in Settings -> Providers -> Text Generators
  const openRouterGen = extractedGenerators.find(
    (entry) => entry.endpoint.transport === "openrouter_decisions",
  );
  if (openRouterGen) {
    return {
      transport: openRouterGen.endpoint.transport,
      source: "openrouter_text_generator",
      providerLabel: openRouterGen.endpoint.label,
      instanceId: openRouterGen.id,
      baseUrl: openRouterGen.endpoint.baseUrl,
      apiKey: openRouterGen.endpoint.apiKey,
      fastModel: openRouterGen.endpoint.fastModel,
      slowModel: openRouterGen.endpoint.slowModel,
      reason: "Selected user's OpenRouter text generator for specialized /v1/decisions routing.",
    };
  }

  const instances = input.providerInstances ?? {};
  const callerId = input.callerProviderInstanceId?.trim();

  // 3. Calling session's own provider instance (if it exposes a direct HTTP endpoint + key)
  if (callerId && Object.hasOwn(instances, callerId)) {
    const callerInstance = instances[callerId];
    if (callerInstance) {
      const endpoint = extractDirectHttpFromProviderInstance(
        callerId,
        callerInstance,
        input.availableModelsByInstance?.[callerId] ?? [],
        preferredFastModel,
        preferredSlowModel,
        input.resolveSecret,
      );
      if (endpoint) {
        return {
          transport: endpoint.transport,
          source: isBotvisOfficialInstance(callerId, callerInstance)
            ? "botvis_official_fallback"
            : "caller_provider_http",
          providerLabel: endpoint.label,
          instanceId: callerId,
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          fastModel: endpoint.fastModel,
          slowModel: endpoint.slowModel,
          reason: `Matched calling session's provider (${endpoint.label}) direct HTTP endpoint with fast model ${endpoint.fastModel}.`,
        };
      }
    }
  }

  // 4a. User's own configured direct HTTP text generators
  const userGen = extractedGenerators[0];
  if (userGen) {
    return {
      transport: userGen.endpoint.transport,
      source: "user_text_generator",
      providerLabel: userGen.endpoint.label,
      instanceId: userGen.id,
      baseUrl: userGen.endpoint.baseUrl,
      apiKey: userGen.endpoint.apiKey,
      fastModel: userGen.endpoint.fastModel,
      slowModel: userGen.endpoint.slowModel,
      reason: `Calling session provider is CLI/OAuth-only; using user's direct HTTP text generator (${userGen.endpoint.label}).`,
    };
  }

  // 4b. User's own non-official provider instances that have direct HTTP keys (e.g. custom Claude/Codex relay)
  let officialFallback: { readonly id: string; readonly endpoint: ExtractedHttpEndpoint } | null =
    null;
  for (const [instanceId, instance] of Object.entries(instances)) {
    if (instanceId === callerId) continue;
    const endpoint = extractDirectHttpFromProviderInstance(
      instanceId,
      instance,
      input.availableModelsByInstance?.[instanceId] ?? [],
      preferredFastModel,
      preferredSlowModel,
      input.resolveSecret,
    );
    if (!endpoint) continue;
    if (isBotvisOfficialInstance(instanceId, instance)) {
      officialFallback ??= { id: instanceId, endpoint };
      continue;
    }
    return {
      transport: endpoint.transport,
      source: "other_provider_http",
      providerLabel: endpoint.label,
      instanceId,
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      fastModel: endpoint.fastModel,
      slowModel: endpoint.slowModel,
      reason: `Calling session provider is CLI/OAuth-only; reused user's direct HTTP provider (${endpoint.label}) with fast model ${endpoint.fastModel}.`,
    };
  }

  // 5. Optional Botvis Official fallback (only when user has it enabled & no other direct HTTP route exists)
  if (officialFallback) {
    return {
      transport: officialFallback.endpoint.transport,
      source: "botvis_official_fallback",
      providerLabel: officialFallback.endpoint.label,
      instanceId: officialFallback.id,
      baseUrl: officialFallback.endpoint.baseUrl,
      apiKey: officialFallback.endpoint.apiKey,
      fastModel: officialFallback.endpoint.fastModel,
      slowModel: officialFallback.endpoint.slowModel,
      reason: `No custom direct HTTP fast model configured; falling back to enabled ${officialFallback.endpoint.label} (${officialFallback.endpoint.fastModel}).`,
    };
  }

  // 6. Zero-key Tier-0 local reflex + pruned candidate pass-through
  return {
    transport: "tier0_only",
    source: "tier0_only",
    providerLabel: "Local Tier-0 Reflex",
    reason:
      "No direct HTTP fast model configured (CLI/OAuth providers only). Running Tier-0 deterministic actions locally and returning pruned AX+OCR candidates for complex steps.",
  };
}
