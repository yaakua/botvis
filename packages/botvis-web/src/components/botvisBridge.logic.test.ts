import type { BotUiSurfaceConfig, ManagedSystem } from "@botvis/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildWorkbenchExecutionPrompt,
  estimateWorkbenchTabCredits,
} from "./BotDeclarativeWorkbench.logic.ts";
import {
  createClientBridgeResponse,
  resolveBotUiSurface,
  sanitizeBridgeResponsePayload,
  validateClientBridgeMessage,
} from "./botvisBridge.logic.ts";

function makeSystem(overrides: Partial<ManagedSystem> = {}): ManagedSystem {
  return {
    id: "sys_crm",
    botId: "bot_1",
    slug: "sales-crm",
    name: "Sales CRM",
    stack: "botvis-golden-v1",
    rootDir: "/tmp/sales-crm",
    schemaName: "app_sales_crm",
    databaseSecretKey: "botvis/apps/sales-crm/database-url",
    mcpTokenSecretKey: "botvis/apps/sales-crm/mcp-token",
    buildCommand: "npm run build",
    startCommand: "node runtime/boot.mjs",
    healthPath: "/health",
    mcpPath: "/mcp",
    port: 19101,
    pid: 12345,
    status: "running",
    reattached: false,
    embeddable: true,
    autoStart: true,
    lanExposed: false,
    lanPasscodeEnabled: false,
    mcpAccessPolicy: "workspace",
    mcpAllowedBotIds: [],
    discoveredTools: [],
    proxyBasePath: "/api/extensions/botvis.core/apps/sales-crm",
    lanUrls: [],
    lastError: null,
    lastHealthAt: null,
    startedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  };
}

describe("P3-1 uiSurface resolution & controlled botvisBridge security", () => {
  it("resolves declarative_schema, embedded_app, and fallback chat modes accurately", () => {
    const declarativeSurface: BotUiSurfaceConfig = {
      defaultView: "workspace_app",
      kind: "declarative_schema",
      allowViewSwitch: true,
      declarativeSchema: {
        title: "电商商品视觉出图工作台",
        tabs: [
          {
            id: "scene",
            label: "场景主图",
            capabilityCode: "image.generate",
            estimatedCredits: 12,
            modelCreditsMap: { "flux-pro-1.1": 12, "gpt-image-1": 18 },
            resolutionCreditsMap: { "1024x1536": 4 },
            fields: [{ name: "prompt", label: "提示词", type: "textarea", required: true }],
          },
        ],
      },
    };

    const resolvedDecl = resolveBotUiSurface(declarativeSurface, []);
    expect(resolvedDecl.hasCustomSurface).toBe(true);
    expect(resolvedDecl.defaultView).toBe("workspace_app");
    expect(resolvedDecl.kind).toBe("declarative_schema");

    const tab = declarativeSurface.declarativeSchema!.tabs[0]!;
    expect(
      estimateWorkbenchTabCredits(tab, { model: "gpt-image-1", resolution: "1024x1536" }),
    ).toBe(22);
    expect(
      buildWorkbenchExecutionPrompt(
        tab,
        { prompt: "磨砂玻璃香薰蜡烛" },
        { id: "warm", label: "暖光", promptFragment: "原木桌面暖光" },
      ),
    ).toContain("原木桌面暖光");

    const embeddedSurface: BotUiSurfaceConfig = {
      defaultView: "split",
      kind: "embedded_app",
      embeddedAppSlug: "sales-crm",
    };
    const resolvedEmb = resolveBotUiSurface(embeddedSurface, [makeSystem()]);
    expect(resolvedEmb.hasCustomSurface).toBe(true);
    // Legacy "split" configs normalize to full-width workspace_app with right-side chat drawer
    expect(resolvedEmb.defaultView).toBe("workspace_app");
    expect(resolvedEmb.kind).toBe("embedded_app");
    expect(resolvedEmb.embeddedSystem?.slug).toBe("sales-crm");

    // Fallback: no explicit uiSurface, but running embeddable system enables view switcher (default chat)
    const fallback = resolveBotUiSurface(null, [makeSystem()]);
    expect(fallback.hasCustomSurface).toBe(true);
    expect(fallback.defaultView).toBe("chat");
    expect(fallback.embeddedSystem?.slug).toBe("sales-crm");

    // Plain chat Bot with no systems
    const plain = resolveBotUiSurface(null, []);
    expect(plain.hasCustomSurface).toBe(false);
    expect(plain.defaultView).toBe("chat");
  });

  it("enforces strict botvisBridge whitelist and prevents token, secret, filesystem, and cross-system leaks", () => {
    const origin = "http://127.0.0.1:3773";

    // Allowed same-origin whitelisted actions
    expect(
      validateClientBridgeMessage({
        eventOrigin: origin,
        expectedOrigin: origin,
        expectedAppSlug: "sales-crm",
        data: {
          type: "botvis:bridge-request",
          requestId: "req-1",
          appSlug: "sales-crm",
          action: "capability.estimate",
          payload: { capability: "image.generate", resolution: "1024x1024" },
        },
      }).allowed,
    ).toBe(true);

    expect(
      validateClientBridgeMessage({
        eventOrigin: origin,
        expectedOrigin: origin,
        expectedAppSlug: "sales-crm",
        data: {
          type: "botvis:bridge-request",
          requestId: "req-2",
          appSlug: "sales-crm",
          action: "mcp.call_tool",
          payload: { toolName: "list_records", arguments: {} },
        },
      }).allowed,
    ).toBe(true);

    // Denied: cross-origin
    const crossOrigin = validateClientBridgeMessage({
      eventOrigin: "https://evil.example.com",
      expectedOrigin: origin,
      expectedAppSlug: "sales-crm",
      data: {
        type: "botvis:bridge-request",
        requestId: "req-3",
        appSlug: "sales-crm",
        action: "capability.estimate",
      },
    });
    expect(crossOrigin.allowed).toBe(false);
    expect(crossOrigin.code).toBe("invalid_origin");

    // Denied: login token / Secret Vault / filesystem privilege escalation
    for (const forbiddenAction of [
      "auth.get_token",
      "vault.resolve_secret",
      "fs.read_file",
      "shell.exec",
    ]) {
      const denied = validateClientBridgeMessage({
        eventOrigin: origin,
        expectedOrigin: origin,
        expectedAppSlug: "sales-crm",
        data: {
          type: "botvis:bridge-request",
          requestId: `req-${forbiddenAction}`,
          appSlug: "sales-crm",
          action: forbiddenAction,
        },
      });
      expect(denied.allowed).toBe(false);
      expect(denied.code).toBe("forbidden_privilege");
    }

    // Denied: secret:// reference or filesystem path smuggled in payload
    const secretRefAttempt = validateClientBridgeMessage({
      eventOrigin: origin,
      expectedOrigin: origin,
      expectedAppSlug: "sales-crm",
      data: {
        type: "botvis:bridge-request",
        requestId: "req-sec",
        appSlug: "sales-crm",
        action: "mcp.call_tool",
        payload: { toolName: "list_records", arguments: { note: "secret://openai/api-key" } },
      },
    });
    expect(secretRefAttempt.allowed).toBe(false);
    expect(secretRefAttempt.code).toBe("forbidden_privilege");

    const fsPathAttempt = validateClientBridgeMessage({
      eventOrigin: origin,
      expectedOrigin: origin,
      expectedAppSlug: "sales-crm",
      data: {
        type: "botvis:bridge-request",
        requestId: "req-fs",
        appSlug: "sales-crm",
        action: "mcp.call_tool",
        payload: {
          toolName: "list_records",
          arguments: { target: "~/.botvis/userdata/botvis.db" },
        },
      },
    });
    expect(fsPathAttempt.allowed).toBe(false);
    expect(fsPathAttempt.code).toBe("forbidden_privilege");

    // Denied: cross-system unauthorized MCP call
    const crossSys = validateClientBridgeMessage({
      eventOrigin: origin,
      expectedOrigin: origin,
      expectedAppSlug: "sales-crm",
      data: {
        type: "botvis:bridge-request",
        requestId: "req-x",
        appSlug: "sales-crm",
        action: "mcp.call_tool",
        payload: { appSlug: "finance-erp", toolName: "delete_all" },
      },
    });
    expect(crossSys.allowed).toBe(false);
    expect(crossSys.code).toBe("cross_system_denied");

    const crossQualified = validateClientBridgeMessage({
      eventOrigin: origin,
      expectedOrigin: origin,
      expectedAppSlug: "sales-crm",
      data: {
        type: "botvis:bridge-request",
        requestId: "req-xq",
        appSlug: "sales-crm",
        action: "mcp.call_tool",
        payload: { toolName: "app_finance_erp__list_invoices" },
      },
    });
    expect(crossQualified.allowed).toBe(false);
    expect(crossQualified.code).toBe("cross_system_denied");

    // Response sanitizer strips any leaked token/secret/password/db URL keys
    const sanitized = sanitizeBridgeResponsePayload({
      ok: true,
      estimatedCredits: 12,
      accessToken: "bv_live_topsecret",
      secretValue: "my-secret",
      nested: {
        apiKey: "sk-123456789",
        databaseUrl: "postgres://user:pass@localhost/db",
        mcpToken: "bvmcp_abcdef",
        safeNote: "Bearer should-be-redacted",
        title: "Visible title",
      },
    }) as Record<string, unknown>;
    expect(sanitized.accessToken).toBeUndefined();
    expect(sanitized.secretValue).toBeUndefined();
    const nested = sanitized.nested as Record<string, unknown>;
    expect(nested.apiKey).toBeUndefined();
    expect(nested.databaseUrl).toBeUndefined();
    expect(nested.mcpToken).toBeUndefined();
    expect(nested.safeNote).toBe("[REDACTED]");
    expect(nested.title).toBe("Visible title");

    const resp = createClientBridgeResponse({
      requestId: "r1",
      appSlug: "sales-crm",
      ok: true,
      data: { password: "leaked", count: 3 },
    });
    expect((resp.data as Record<string, unknown>).password).toBeUndefined();
    expect((resp.data as Record<string, unknown>).count).toBe(3);
  });
});
