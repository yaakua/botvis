// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  GETTOKEN_GATEWAYS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts";

export type GetTokenRoutePreset = "cn" | "backup" | "global" | "custom";

export interface GetTokenIntegrationStatus {
  configuredCodexInstanceId: string | null;
  configuredClaudeInstanceId: string | null;
  detectedLocalGetTokenSwitch: {
    codex: boolean;
    claude: boolean;
    codexBaseUrl?: string | null | undefined;
    claudeBaseUrl?: string | null | undefined;
  };
  defaultCnBaseUrl: string;
  defaultGlobalBaseUrl: string;
  consoleUrl: string;
  webOrigin: string;
}

export interface GetTokenTestInput {
  apiKey: string;
  routePreset?: GetTokenRoutePreset | undefined;
  baseUrl?: string | undefined;
  claudeAuthHeader?: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | undefined;
}

export interface GetTokenTestResult {
  ok: boolean;
  baseUrl: string;
  latencyMs: number;
  codexReachable: boolean;
  claudeReachable: boolean;
  modelsCount: number;
  sampleModels: string[];
  error: string | null;
}

export interface GetTokenConfigureInput {
  apiKey: string;
  routePreset?: GetTokenRoutePreset | undefined;
  baseUrl?: string | undefined;
  configureCodex?: boolean | undefined;
  configureClaude?: boolean | undefined;
  claudeAuthHeader?: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | undefined;
  displayNamePrefix?: string | undefined;
}

export interface GetTokenConfigureResult {
  ok: boolean;
  baseUrl: string;
  codexInstanceId: string | null;
  claudeInstanceId: string | null;
  codexBaseUrl: string | null;
  claudeBaseUrl: string | null;
  codexConfig: Record<string, unknown> | null;
  claudeConfig: Record<string, unknown> | null;
  persistedToServerSettings: boolean;
}

const GETTOKEN_WEB_ORIGIN = "https://gettoken.dev";
const GETTOKEN_CONSOLE_URL = "https://gettoken.dev/zh-CN/console/api-keys";
export const GETTOKEN_CN_BASE_URL = GETTOKEN_GATEWAYS.cn;
export const GETTOKEN_GLOBAL_BASE_URL = GETTOKEN_GATEWAYS.global;

export const GETTOKEN_CODEX_INSTANCE_ID = ProviderInstanceId.make("codex_gettoken");
export const GETTOKEN_CLAUDE_INSTANCE_ID = ProviderInstanceId.make("claudeAgent_gettoken");

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

export function resolveGetTokenBaseUrl(
  routePreset: GetTokenRoutePreset = "cn",
  customBaseUrl?: string | undefined,
): string {
  if (routePreset === "backup") return GETTOKEN_GATEWAYS.backup;
  if (routePreset === "global") {
    return GETTOKEN_GLOBAL_BASE_URL;
  }
  if (routePreset === "custom" || (customBaseUrl && customBaseUrl.trim().length > 0)) {
    const trimmed = customBaseUrl?.trim() ?? "";
    if (!trimmed) {
      throw new Error("Custom GetToken base URL is required when routePreset is 'custom'");
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Invalid GetToken base URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("GetToken base URL must use http:// or https://");
    }
    return parsed.toString().replace(/\/+$/, "");
  }
  return GETTOKEN_CN_BASE_URL;
}

export function buildGetTokenCodexInstanceConfig(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly displayName?: string | undefined;
}): ProviderInstanceConfig {
  const cleanBaseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const cleanKey = input.apiKey.trim();
  return {
    driver: CODEX_DRIVER,
    displayName: input.displayName?.trim() || "Codex - GetToken",
    enabled: true,
    config: {
      enabled: true,
      setupMode: "existing",
      apiBaseUrl: cleanBaseUrl,
      customEndpointModelFilter: "non-claude",
      relayProvider: "gettoken",
    },
    environment: [
      {
        name: "OPENAI_API_KEY",
        value: cleanKey,
        sensitive: true,
      },
    ],
  };
}

export function buildGetTokenClaudeInstanceConfig(input: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly claudeAuthHeader?: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY" | undefined;
  readonly displayName?: string | undefined;
}): ProviderInstanceConfig {
  const cleanBaseUrl = input.baseUrl.trim().replace(/\/+$/, "");
  const cleanKey = input.apiKey.trim();
  const envVarName =
    input.claudeAuthHeader === "ANTHROPIC_API_KEY" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
  return {
    driver: CLAUDE_DRIVER,
    displayName: input.displayName?.trim() || "Claude Code - GetToken",
    enabled: true,
    config: {
      enabled: true,
      apiBaseUrl: cleanBaseUrl,
      customEndpointModelFilter: "claude-only",
      relayProvider: "gettoken",
    },
    environment: [
      {
        name: envVarName,
        value: cleanKey,
        sensitive: true,
      },
    ],
  };
}

function isGetTokenUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const lower = raw.toLowerCase();
  return (
    lower.includes("clawto.link") || lower.includes("gettoken.dev") || lower.includes("gettoken")
  );
}

function detectLocalGetTokenSwitch(homeDir = NodeOS.homedir()): {
  codex: boolean;
  claude: boolean;
  codexBaseUrl: string | null;
  claudeBaseUrl: string | null;
} {
  const gtsRoot = NodePath.join(homeDir, ".gettokenswitch");
  let codex = false;
  let codexBaseUrl: string | null = null;
  let claude = false;
  let claudeBaseUrl: string | null = null;

  try {
    const codexDocPath = NodePath.join(gtsRoot, "codex-instance.json");
    if (NodeFS.existsSync(codexDocPath)) {
      const parsed = JSON.parse(NodeFS.readFileSync(codexDocPath, "utf8")) as {
        codexHome?: string;
      };
      if (parsed.codexHome) {
        const homePath = parsed.codexHome.startsWith("~/")
          ? NodePath.join(homeDir, parsed.codexHome.slice(2))
          : parsed.codexHome;
        const authPath = NodePath.join(homePath, "auth.json");
        const cfgPath = NodePath.join(homePath, "config.toml");
        if (NodeFS.existsSync(authPath) && NodeFS.existsSync(cfgPath)) {
          const toml = NodeFS.readFileSync(cfgPath, "utf8");
          const match = /base_url\s*=\s*["']([^"']+)["']/.exec(toml);
          if (match?.[1]) {
            codex = true;
            codexBaseUrl = match[1].trim().replace(/\/+$/, "");
          }
        }
      }
    }
  } catch {
    // Best-effort local detection only.
  }

  try {
    const claudeConnPath = NodePath.join(gtsRoot, "claude", "runtime-connection.json");
    if (NodeFS.existsSync(claudeConnPath)) {
      const parsed = JSON.parse(NodeFS.readFileSync(claudeConnPath, "utf8")) as {
        native?: { inferenceGatewayBaseUrl?: string; inferenceGatewayApiKey?: string };
      };
      if (parsed.native?.inferenceGatewayBaseUrl && parsed.native?.inferenceGatewayApiKey) {
        claude = true;
        claudeBaseUrl = parsed.native.inferenceGatewayBaseUrl.trim().replace(/\/+$/, "");
      }
    }
  } catch {
    // Best-effort local detection only.
  }

  return { codex, claude, codexBaseUrl, claudeBaseUrl };
}

export function inspectGetTokenIntegrationStatus(
  providerInstances: ProviderInstanceConfigMap | undefined,
  homeDir?: string,
): GetTokenIntegrationStatus {
  let configuredCodexInstanceId: string | null = null;
  let configuredClaudeInstanceId: string | null = null;

  if (providerInstances) {
    for (const [instanceId, instance] of Object.entries(providerInstances)) {
      if (instance.removed || instance.enabled === false) continue;
      const baseUrl =
        instance.config && typeof instance.config === "object"
          ? (instance.config as Record<string, unknown>).apiBaseUrl
          : undefined;
      const isMatch =
        instanceId === GETTOKEN_CODEX_INSTANCE_ID ||
        instanceId === GETTOKEN_CLAUDE_INSTANCE_ID ||
        isGetTokenUrl(baseUrl) ||
        (instance.displayName ?? "").toLowerCase().includes("gettoken");
      if (!isMatch) continue;
      if (instance.driver === "codex" && !configuredCodexInstanceId) {
        configuredCodexInstanceId = instanceId;
      }
      if (instance.driver === "claudeAgent" && !configuredClaudeInstanceId) {
        configuredClaudeInstanceId = instanceId;
      }
    }
  }

  return {
    configuredCodexInstanceId,
    configuredClaudeInstanceId,
    detectedLocalGetTokenSwitch: detectLocalGetTokenSwitch(homeDir),
    defaultCnBaseUrl: GETTOKEN_CN_BASE_URL,
    defaultGlobalBaseUrl: GETTOKEN_GLOBAL_BASE_URL,
    consoleUrl: GETTOKEN_CONSOLE_URL,
    webOrigin: GETTOKEN_WEB_ORIGIN,
  };
}

function extractModelIdsFromPayload(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const rec = payload as Record<string, unknown>;
  const list = Array.isArray(rec.data) ? rec.data : Array.isArray(rec.models) ? rec.models : [];
  const ids: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const slug =
      typeof obj.id === "string"
        ? obj.id.trim()
        : typeof obj.slug === "string"
          ? obj.slug.trim()
          : "";
    if (slug && !ids.includes(slug)) {
      ids.push(slug);
    }
  }
  return ids;
}

export async function testGetTokenConnectivity(
  input: GetTokenTestInput,
  fetchImpl: typeof fetch = fetch,
): Promise<GetTokenTestResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      baseUrl: "",
      latencyMs: 0,
      codexReachable: false,
      claudeReachable: false,
      modelsCount: 0,
      sampleModels: [],
      error: "请输入 GetToken API Key",
    };
  }

  const baseUrl = resolveGetTokenBaseUrl(input.routePreset ?? "cn", input.baseUrl);
  const candidateUrls = baseUrl.endsWith("/v1")
    ? [`${baseUrl}/models`]
    : [`${baseUrl}/v1/models`, `${baseUrl}/models`];
  const startedAt = Date.now();
  let codexReachable = false;
  let claudeReachable = false;
  let models: string[] = [];
  let lastError: string | null = null;

  // 1. Probe Codex / OpenAI-compatible /v1/models
  for (const url of candidateUrls) {
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        models = extractModelIdsFromPayload(json);
        codexReachable = true;
        break;
      }
      lastError = `HTTP ${res.status} (${url})`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Probe Claude Code header compatibility
  const claudeHeaders: Record<string, string> = {
    Accept: "application/json",
    "anthropic-version": "2023-06-01",
  };
  if (input.claudeAuthHeader === "ANTHROPIC_API_KEY") {
    claudeHeaders["x-api-key"] = apiKey;
  } else {
    claudeHeaders.Authorization = `Bearer ${apiKey}`;
  }
  for (const url of candidateUrls) {
    try {
      const res = await fetchImpl(url, { method: "GET", headers: claudeHeaders });
      if (res.ok) {
        if (models.length === 0) {
          const json = await res.json().catch(() => null);
          models = extractModelIdsFromPayload(json);
        }
        claudeReachable = true;
        break;
      }
      if (!lastError) lastError = `HTTP ${res.status} (${url})`;
    } catch (err) {
      if (!lastError) lastError = err instanceof Error ? err.message : String(err);
    }
  }

  const ok = codexReachable || claudeReachable;
  return {
    ok,
    baseUrl,
    latencyMs: Math.max(0, Date.now() - startedAt),
    codexReachable,
    claudeReachable,
    modelsCount: models.length,
    sampleModels: models.slice(0, 8),
    error: ok ? null : (lastError ?? "无法连接 GetToken 中转端点"),
  };
}

export interface GetTokenPortalExchangeResult {
  readonly user: {
    readonly id: number | string;
    readonly name: string;
    readonly email: string | null;
  };
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly defaultModel: string | null;
}

export async function exchangeGetTokenPortalCredential(
  input: {
    readonly loginToken: string;
    readonly deviceName?: string | undefined;
    readonly webOrigin?: string | undefined;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<GetTokenPortalExchangeResult> {
  const origin = (input.webOrigin?.trim() || GETTOKEN_WEB_ORIGIN).replace(/\/+$/, "");
  const loginRes = await fetchImpl(`${origin}/api/desktop/auth/portal-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      loginToken: input.loginToken.trim(),
      deviceName: input.deviceName?.trim() || `Botvis (${NodeOS.hostname()})`,
    }),
  });
  const loginBody = (await loginRes.json().catch(() => null)) as {
    data?: { accessToken?: string };
    accessToken?: string;
    error?: { message?: string } | string;
  } | null;
  const sessionToken = loginBody?.data?.accessToken ?? loginBody?.accessToken;
  if (!loginRes.ok || !sessionToken) {
    const errMsg =
      typeof loginBody?.error === "string"
        ? loginBody.error
        : loginBody?.error?.message || `GetToken 登录失败 (HTTP ${loginRes.status})`;
    throw new Error(errMsg);
  }

  const bootRes = await fetchImpl(`${origin}/api/desktop/bootstrap`, {
    method: "GET",
    headers: { Authorization: `Bearer ${sessionToken}`, Accept: "application/json" },
  });
  const bootBody = (await bootRes.json().catch(() => null)) as {
    data?: {
      recommendedApiKeyId?: number | null;
      apiKeys?: Array<{ id: number }>;
      gateway?: { baseUrl?: string; model?: string };
      user?: { id: number | string; name?: string; email?: string | null };
    };
  } | null;
  const bootData = bootBody?.data;
  const apiKeyId = bootData?.recommendedApiKeyId ?? bootData?.apiKeys?.[0]?.id;
  if (!bootRes.ok || !apiKeyId) {
    throw new Error("GetToken 账号下未找到可用 API Key，请先在官网控制台创建或领取额度。");
  }

  const credRes = await fetchImpl(`${origin}/api/desktop/bootstrap/credential`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ apiKeyId }),
  });
  const credBody = (await credRes.json().catch(() => null)) as {
    data?: {
      user?: { id: number | string; name?: string; email?: string | null };
      credential?: { apiKey?: string; baseUrl?: string; model?: string };
    };
  } | null;
  const apiKey = credBody?.data?.credential?.apiKey?.trim();
  if (!credRes.ok || !apiKey) {
    throw new Error("获取 GetToken API Key 凭证失败");
  }

  const baseUrl = (
    credBody?.data?.credential?.baseUrl ??
    bootData?.gateway?.baseUrl ??
    GETTOKEN_CN_BASE_URL
  )
    .trim()
    .replace(/\/+$/, "");

  const user = credBody?.data?.user ?? bootData?.user;
  return {
    user: {
      id: user?.id ?? "",
      name: user?.name ?? user?.email ?? "GetToken User",
      email: user?.email ?? null,
    },
    apiKey,
    baseUrl,
    defaultModel: credBody?.data?.credential?.model ?? bootData?.gateway?.model ?? null,
  };
}

export function buildGetTokenConfigureResult(
  input: GetTokenConfigureInput,
  persistedToServerSettings: boolean,
): GetTokenConfigureResult {
  const baseUrl = resolveGetTokenBaseUrl(input.routePreset ?? "cn", input.baseUrl);
  const configureCodex = input.configureCodex !== false;
  const configureClaude = input.configureClaude !== false;
  const prefix = input.displayNamePrefix?.trim() || "GetToken";

  const codexConfig = configureCodex
    ? buildGetTokenCodexInstanceConfig({
        baseUrl,
        apiKey: input.apiKey,
        displayName: `Codex - ${prefix}`,
      })
    : null;

  const claudeConfig = configureClaude
    ? buildGetTokenClaudeInstanceConfig({
        baseUrl,
        apiKey: input.apiKey,
        claudeAuthHeader: input.claudeAuthHeader,
        displayName: `Claude Code - ${prefix}`,
      })
    : null;

  return {
    ok: true,
    baseUrl,
    codexInstanceId: configureCodex ? GETTOKEN_CODEX_INSTANCE_ID : null,
    claudeInstanceId: configureClaude ? GETTOKEN_CLAUDE_INSTANCE_ID : null,
    codexBaseUrl: configureCodex ? baseUrl : null,
    claudeBaseUrl: configureClaude ? baseUrl : null,
    codexConfig: codexConfig ? (codexConfig as unknown as Record<string, unknown>) : null,
    claudeConfig: claudeConfig ? (claudeConfig as unknown as Record<string, unknown>) : null,
    persistedToServerSettings,
  };
}
