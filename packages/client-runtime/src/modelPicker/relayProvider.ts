import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

export type ModelPickerRelayKind = "botvis" | "gettoken";

const KNOWN_BOTVIS_INSTANCE_IDS = new Set<string>([
  "codex_botvis",
  "codex_botvis_official",
  "claudeAgent_botvis",
  "claudeAgent_botvis_official",
]);

const KNOWN_GETTOKEN_INSTANCE_IDS = new Set<string>(["codex_gettoken", "claudeAgent_gettoken"]);

function normalizeRelayProvider(value: unknown): ModelPickerRelayKind | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "botvis" || trimmed === "gettoken") return trimmed;
  return undefined;
}

function parseEndpointHostname(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function detectRelayProvider(input: {
  readonly instanceId: string;
  readonly configRelayProvider?: unknown;
  readonly endpointUrl?: unknown;
}): ModelPickerRelayKind | undefined {
  const explicit = normalizeRelayProvider(input.configRelayProvider);
  if (explicit) return explicit;

  const host = parseEndpointHostname(input.endpointUrl);
  if (host) {
    if (
      host === "tokenapi.youidian.com" ||
      host === "gateway.botvis.dev" ||
      host === "api.botvis.dev"
    ) {
      return "botvis";
    }
    if (
      host === "api.clawto.link" ||
      host === "api2.clawto.link" ||
      host === "api.gettoken.dev" ||
      host === "gettoken.dev" ||
      host.endsWith(".gettoken.dev")
    ) {
      return "gettoken";
    }
  }

  if (KNOWN_BOTVIS_INSTANCE_IDS.has(input.instanceId)) return "botvis";
  if (KNOWN_GETTOKEN_INSTANCE_IDS.has(input.instanceId)) return "gettoken";
  return undefined;
}

export function isCustomEndpointUrl(driverKind: string, endpointUrl: unknown): boolean {
  if (driverKind === "openaiCompatible") return true;
  const host = parseEndpointHostname(endpointUrl);
  if (!host) return false;
  if (
    driverKind === "codex" &&
    (host === "api.openai.com" || host === "chatgpt.com" || host.endsWith(".openai.com"))
  ) {
    return false;
  }
  if (
    driverKind === "claudeAgent" &&
    (host === "api.anthropic.com" || host.endsWith(".anthropic.com"))
  ) {
    return false;
  }
  return driverKind === "codex" || driverKind === "claudeAgent";
}

export function resolveProviderInstanceRelayMeta(
  provider: Pick<ServerProvider, "instanceId" | "driver"> & {
    readonly auth?: Pick<ServerProvider["auth"], "type" | "endpoint"> | undefined;
  },
  settings?: Pick<ServerSettings, "providerInstances"> | null | undefined,
): {
  readonly relayProvider?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpoint: boolean;
} {
  const explicitInstance =
    settings && Object.hasOwn(settings.providerInstances, provider.instanceId)
      ? settings.providerInstances[provider.instanceId]
      : undefined;
  const config =
    explicitInstance?.config !== null && typeof explicitInstance?.config === "object"
      ? (explicitInstance.config as Readonly<Record<string, unknown>>)
      : null;

  const endpointUrl = config?.apiBaseUrl ?? provider.auth?.endpoint;
  const relayProvider = detectRelayProvider({
    instanceId: String(provider.instanceId),
    configRelayProvider: config?.relayProvider,
    endpointUrl,
  });
  const isCustomEndpoint =
    relayProvider !== undefined ||
    provider.auth?.type === "customEndpoint" ||
    isCustomEndpointUrl(provider.driver, endpointUrl);

  return {
    ...(relayProvider ? { relayProvider } : {}),
    isCustomEndpoint,
  };
}

export function modelPickerGroupKeyForProvider(input: {
  readonly driverKind: string;
  readonly instanceId: string;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly acpRegistryAgentId?: string | undefined;
}): string {
  if (input.relayProvider === "botvis") {
    return "relay:botvis";
  }
  if (input.relayProvider === "gettoken") {
    return "relay:gettoken";
  }
  if (input.driverKind === "acpRegistry") {
    return input.acpRegistryAgentId
      ? `acp:${input.acpRegistryAgentId}`
      : `instance:${input.instanceId}`;
  }
  if (input.driverKind === "openaiCompatible" || input.isCustomEndpoint) {
    return `instance:${input.instanceId}`;
  }
  return `driver:${input.driverKind}`;
}

/**
 * Surfaces Botvis relay right after Favorites, followed by GetToken, then native providers,
 * and finally custom API endpoints.
 */
export function modelPickerGroupOrderWeight(input: {
  readonly relayKind?: ModelPickerRelayKind | undefined;
  readonly isCustomEndpointGroup?: boolean | undefined;
}): number {
  if (input.relayKind === "botvis") return 0;
  if (input.relayKind === "gettoken") return 1;
  if (input.isCustomEndpointGroup) return 3;
  return 2;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pushUniqueSourcePart(parts: string[], raw: string | null | undefined): void {
  const trimmed = raw?.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (parts.some((existing) => existing.toLowerCase() === lower)) return;
  parts.push(trimmed);
}

/**
 * Strips the redundant provider prefix (e.g. "Codex - ") when the user is already
 * inside that provider's account switcher, falling back to email or displayName.
 */
export function formatProviderAccountShortLabel(input: {
  readonly displayName: string;
  readonly email?: string | undefined;
  readonly groupLabel: string;
  readonly instanceId: string;
}): string {
  const rawName = input.displayName.trim();
  const email = input.email?.trim();
  const normalizedGroup = input.groupLabel.trim();

  if (rawName.toLowerCase() === normalizedGroup.toLowerCase()) {
    return email || rawName;
  }

  if (
    email &&
    normalizedGroup.length > 0 &&
    new RegExp(`^${escapeRegExp(normalizedGroup)}\\s*\\(\\.[^)]+\\)$`, "i").test(rawName)
  ) {
    return email;
  }

  if (normalizedGroup.length > 0) {
    const prefixPattern = new RegExp(
      `^${escapeRegExp(normalizedGroup)}\\s*[-·:\\u2013\\u2014]\\s*`,
      "i",
    );
    const stripped = rawName.replace(prefixPattern, "").trim();
    if (stripped.length > 0) {
      return stripped;
    }
  }

  return rawName || email || input.instanceId;
}

/**
 * Formats a concise agent / provider / account / channel subtitle for cross-agent views
 * (such as Favorites and global model search) so identically named models can be told apart.
 */
export function formatModelPickerSourceLabel(input: {
  readonly driverKind: string;
  readonly displayName: string;
  readonly instanceId: string;
  readonly email?: string | undefined;
  readonly relayProvider?: string | undefined;
  readonly isCustomEndpoint?: boolean | undefined;
  readonly hasMultipleAccountsInGroup?: boolean | undefined;
  readonly channelLabel?: string | undefined;
  readonly channelRouteKey?: string | undefined;
  readonly subProvider?: string | undefined;
  readonly slug?: string | undefined;
}): string {
  const parts: string[] = [];
  const driverLabel =
    input.driverKind !== "acpRegistry" && input.driverKind !== "openaiCompatible"
      ? PROVIDER_DISPLAY_NAMES[input.driverKind as ProviderDriverKind]
      : undefined;
  const slugRoute =
    input.relayProvider === "gettoken" && input.slug?.includes("/")
      ? input.slug.slice(0, input.slug.indexOf("/"))
      : undefined;
  const channel = input.channelLabel?.trim() || input.channelRouteKey?.trim() || slugRoute?.trim();

  if (input.relayProvider === "botvis") {
    pushUniqueSourcePart(parts, "Botvis");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.relayProvider === "gettoken") {
    pushUniqueSourcePart(parts, "GetToken");
    pushUniqueSourcePart(parts, driverLabel);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.driverKind === "openaiCompatible" || input.isCustomEndpoint === true) {
    const displayName = input.displayName.trim();
    pushUniqueSourcePart(parts, displayName);
    if (driverLabel && !displayName.toLowerCase().includes(driverLabel.toLowerCase())) {
      pushUniqueSourcePart(parts, driverLabel);
    }
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  if (input.driverKind === "acpRegistry") {
    pushUniqueSourcePart(parts, input.displayName);
    pushUniqueSourcePart(parts, channel);
    pushUniqueSourcePart(parts, input.subProvider);
    return parts.join(" · ");
  }

  const groupLabel = driverLabel ?? input.displayName.trim();
  pushUniqueSourcePart(parts, groupLabel);
  const shortAccount = formatProviderAccountShortLabel({
    displayName: input.displayName,
    email: input.email,
    groupLabel,
    instanceId: input.instanceId,
  });
  const hasCustomDisplayName = input.displayName.trim().toLowerCase() !== groupLabel.toLowerCase();
  if (input.hasMultipleAccountsInGroup || hasCustomDisplayName) {
    pushUniqueSourcePart(parts, shortAccount);
  }
  pushUniqueSourcePart(parts, channel);
  pushUniqueSourcePart(parts, input.subProvider);
  return parts.join(" · ");
}
