import type {
  BotUiSurfaceConfig,
  BotUiSurfaceMode,
  BotvisBridgeAction,
  BotvisBridgeRequestMessage,
  BotvisBridgeResponseMessage,
  BotvisBridgeValidationResult,
  ManagedSystem,
} from "@botvis/contracts";

const ALLOWED_BRIDGE_ACTIONS = new Set<BotvisBridgeAction>([
  "capability.estimate",
  "capability.invoke",
  "mcp.list_tools",
  "mcp.call_tool",
  "send_to_ai",
]);

const FORBIDDEN_ACTION_RE =
  /(?:token|auth|secret|vault|keychain|credential|password|cookie|session|filesystem|\bfs\b|read_file|write_file|delete_file|exec|shell|spawn|env\b|system\.|admin\.)/i;

const SENSITIVE_KEY_RE =
  /(?:^|_|-)(?:token|accessToken|refreshToken|apiKey|api_key|secret|secretValue|password|passwd|passcode|authorization|cookie|set-cookie|databaseUrl|database_url|mcpToken|mcp_token|privateKey|private_key|credential|sessionToken)(?:$|_|-)/i;

function findForbiddenPayloadReason(value: unknown, depth = 0): string | null {
  if (depth > 6 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    if (/secret:\/\//i.test(value)) {
      return "Secret Vault references (secret://) are forbidden in botvisBridge.";
    }
    if (/(?:^|\s)(?:\/etc\/|\/Users\/|~\/\.botvis|botvis\.db|vault\.json)/i.test(value)) {
      return "Arbitrary filesystem paths are forbidden in botvisBridge.";
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const reason = findForbiddenPayloadReason(item, depth + 1);
      if (reason) return reason;
    }
    return null;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        /^(?:secretKey|secretRef|vaultKey|authToken|accessToken|refreshToken|fsPath|filePath|shellCommand|execCommand|envVar)$/i.test(
          k,
        )
      ) {
        return `Forbidden key "${k}" in botvisBridge payload.`;
      }
      const reason = findForbiddenPayloadReason(v, depth + 1);
      if (reason) return reason;
    }
  }
  return null;
}

/**
 * Validates incoming same-origin iframe postMessage calls to `botvisBridge`.
 * Hard security boundary: never exposes Botvis login tokens, Secret Vault plaintext,
 * arbitrary filesystem access, or cross-system unauthorized MCP tools.
 */
export function validateClientBridgeMessage(input: {
  readonly eventOrigin: string;
  readonly expectedOrigin: string;
  readonly data: unknown;
  readonly expectedAppSlug: string;
}): BotvisBridgeValidationResult {
  if (!input.eventOrigin || input.eventOrigin !== input.expectedOrigin) {
    return {
      allowed: false,
      code: "invalid_origin",
      reason: "Origin mismatch",
    };
  }
  if (!input.data || typeof input.data !== "object" || Array.isArray(input.data)) {
    return { allowed: false, code: "invalid_format", reason: "Payload is not an object" };
  }
  const rec = input.data as Record<string, unknown>;
  if (rec.type !== "botvis:bridge-request") {
    return { allowed: false, code: "invalid_format", reason: "Not a botvisBridge request" };
  }
  const requestId = typeof rec.requestId === "string" ? rec.requestId.trim() : "";
  const appSlug = typeof rec.appSlug === "string" ? rec.appSlug.trim() : "";
  const rawAction = typeof rec.action === "string" ? rec.action.trim() : "";
  if (!requestId || !appSlug || !rawAction) {
    return {
      allowed: false,
      code: "invalid_format",
      reason: "Missing requestId, appSlug, or action",
    };
  }
  if (appSlug !== input.expectedAppSlug) {
    return {
      allowed: false,
      code: "app_slug_mismatch",
      reason: `Mounted appSlug "${input.expectedAppSlug}" does not match "${appSlug}"`,
    };
  }
  if (FORBIDDEN_ACTION_RE.test(rawAction)) {
    return {
      allowed: false,
      code: "forbidden_privilege",
      reason: `Forbidden bridge action "${rawAction}"`,
    };
  }
  if (!ALLOWED_BRIDGE_ACTIONS.has(rawAction as BotvisBridgeAction)) {
    return {
      allowed: false,
      code: "action_not_whitelisted",
      reason: `Action "${rawAction}" is not whitelisted`,
    };
  }

  const payload =
    rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
      ? (rec.payload as Record<string, unknown>)
      : {};
  const forbidden = findForbiddenPayloadReason(payload);
  if (forbidden) {
    return { allowed: false, code: "forbidden_privilege", reason: forbidden };
  }

  if (rawAction === "mcp.call_tool" || rawAction === "mcp.list_tools") {
    const requestedSlug =
      typeof payload.appSlug === "string" && payload.appSlug.trim()
        ? payload.appSlug.trim()
        : appSlug;
    if (requestedSlug !== input.expectedAppSlug) {
      return {
        allowed: false,
        code: "cross_system_denied",
        reason: `Cross-system tool call to "${requestedSlug}" is denied`,
      };
    }
    const toolName = typeof payload.toolName === "string" ? payload.toolName.trim() : "";
    if (toolName.startsWith("app_")) {
      const expectedPrefix = `app_${input.expectedAppSlug.replace(/-/g, "_")}__`;
      if (!toolName.startsWith(expectedPrefix)) {
        return {
          allowed: false,
          code: "cross_system_denied",
          reason: `Cross-system qualified tool "${toolName}" is denied`,
        };
      }
    }
  }

  const request: BotvisBridgeRequestMessage = {
    type: "botvis:bridge-request",
    requestId,
    appSlug,
    action: rawAction as BotvisBridgeAction,
    payload,
  };
  return { allowed: true, request };
}

export function sanitizeBridgeResponsePayload(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (/^(?:Bearer\s+|bvmcp_|sk-|bv_live_|secret:\/\/)/i.test(value.trim())) {
      return "[REDACTED]";
    }
    return value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeBridgeResponsePayload(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = sanitizeBridgeResponsePayload(v, depth + 1);
  }
  return out;
}

export function createClientBridgeResponse(input: {
  readonly requestId: string;
  readonly appSlug: string;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string | undefined;
  readonly code?: string | undefined;
}): BotvisBridgeResponseMessage {
  return {
    type: "botvis:bridge-response",
    requestId: input.requestId,
    appSlug: input.appSlug,
    ok: input.ok,
    ...(input.data !== undefined ? { data: sanitizeBridgeResponsePayload(input.data) } : {}),
    ...(input.error ? { error: input.error } : {}),
    ...(input.code ? { code: input.code } : {}),
  };
}

export type ActiveBotUiSurfaceMode = "workspace_app" | "chat";

/**
 * Normalizes a persisted or configured surface mode for rendering.
 * Legacy `"split"` configs map to `"workspace_app"` so embedded systems always get
 * full horizontal space with a collapsible right-side AI chat drawer.
 */
export function normalizeBotUiSurfaceMode(
  mode: BotUiSurfaceMode | null | undefined,
  fallback: ActiveBotUiSurfaceMode = "workspace_app",
): ActiveBotUiSurfaceMode {
  if (mode === "chat") return "chat";
  if (mode === "workspace_app" || mode === "split") return "workspace_app";
  return fallback;
}

export interface ResolvedBotUiSurface {
  readonly hasCustomSurface: boolean;
  readonly defaultView: ActiveBotUiSurfaceMode;
  readonly kind: "declarative_schema" | "embedded_app" | null;
  readonly embeddedSystem: ManagedSystem | null;
  readonly allowViewSwitch: boolean;
}

export function resolveBotUiSurface(
  uiSurface: BotUiSurfaceConfig | null | undefined,
  botSystems: ReadonlyArray<ManagedSystem>,
): ResolvedBotUiSurface {
  if (uiSurface) {
    if (
      uiSurface.kind === "declarative_schema" &&
      uiSurface.declarativeSchema &&
      uiSurface.declarativeSchema.tabs.length > 0
    ) {
      return {
        hasCustomSurface: true,
        defaultView: normalizeBotUiSurfaceMode(uiSurface.defaultView, "workspace_app"),
        kind: "declarative_schema",
        embeddedSystem: null,
        allowViewSwitch: uiSurface.allowViewSwitch !== false,
      };
    }
    if (uiSurface.kind === "embedded_app") {
      const matched =
        (uiSurface.embeddedAppSlug
          ? botSystems.find((s) => s.slug === uiSurface.embeddedAppSlug)
          : null) ??
        botSystems.find((s) => s.embeddable) ??
        null;
      if (matched) {
        return {
          hasCustomSurface: true,
          defaultView: normalizeBotUiSurfaceMode(uiSurface.defaultView, "workspace_app"),
          kind: "embedded_app",
          embeddedSystem: matched,
          allowViewSwitch: uiSurface.allowViewSwitch !== false,
        };
      }
    }
  }

  // Fallback: if a Bot owns a running embeddable system, expose view switcher (default stays chat)
  const fallbackEmbedded = botSystems.find((s) => s.embeddable && s.status === "running") ?? null;
  if (fallbackEmbedded) {
    return {
      hasCustomSurface: true,
      defaultView: "chat",
      kind: "embedded_app",
      embeddedSystem: fallbackEmbedded,
      allowViewSwitch: true,
    };
  }

  return {
    hasCustomSurface: false,
    defaultView: "chat",
    kind: null,
    embeddedSystem: null,
    allowViewSwitch: false,
  };
}
