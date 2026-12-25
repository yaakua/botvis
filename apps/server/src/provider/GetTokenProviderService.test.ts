import { describe, expect, it, vi } from "vite-plus/test";
import {
  GETTOKEN_CLAUDE_INSTANCE_ID,
  GETTOKEN_CN_BASE_URL,
  GETTOKEN_CODEX_INSTANCE_ID,
  GETTOKEN_GLOBAL_BASE_URL,
  buildGetTokenClaudeInstanceConfig,
  buildGetTokenCodexInstanceConfig,
  buildGetTokenConfigureResult,
  exchangeGetTokenPortalCredential,
  inspectGetTokenIntegrationStatus,
  resolveGetTokenBaseUrl,
  testGetTokenConnectivity,
} from "./GetTokenProviderService.ts";

describe("GetTokenProviderService", () => {
  it("resolves China, Global, and custom relay URLs cleanly", () => {
    expect(resolveGetTokenBaseUrl("cn")).toBe(GETTOKEN_CN_BASE_URL);
    expect(resolveGetTokenBaseUrl("backup")).toBe("https://api2.clawto.link");
    expect(resolveGetTokenBaseUrl("global")).toBe(GETTOKEN_GLOBAL_BASE_URL);
    expect(resolveGetTokenBaseUrl("custom", "https://relay.example.com///")).toBe(
      "https://relay.example.com",
    );
    expect(() => resolveGetTokenBaseUrl("custom", "")).toThrow(/required/i);
  });

  it("builds isolated Codex and Claude Code provider instance configs", () => {
    const codex = buildGetTokenCodexInstanceConfig({
      baseUrl: GETTOKEN_CN_BASE_URL,
      apiKey: "sk-gt-test-123",
    });
    expect(codex.driver).toBe("codex");
    expect(codex.config).toMatchObject({
      enabled: true,
      setupMode: "existing",
      apiBaseUrl: GETTOKEN_CN_BASE_URL,
      customEndpointModelFilter: "non-claude",
      relayProvider: "gettoken",
    });
    expect(codex.environment).toEqual([
      { name: "OPENAI_API_KEY", value: "sk-gt-test-123", sensitive: true },
    ]);

    const claude = buildGetTokenClaudeInstanceConfig({
      baseUrl: GETTOKEN_GLOBAL_BASE_URL,
      apiKey: "sk-gt-test-456",
      claudeAuthHeader: "ANTHROPIC_API_KEY",
    });
    expect(claude.driver).toBe("claudeAgent");
    expect(claude.config).toMatchObject({
      enabled: true,
      apiBaseUrl: GETTOKEN_GLOBAL_BASE_URL,
      customEndpointModelFilter: "claude-only",
      relayProvider: "gettoken",
    });
    expect(claude.environment).toEqual([
      { name: "ANTHROPIC_API_KEY", value: "sk-gt-test-456", sensitive: true },
    ]);

    const configured = buildGetTokenConfigureResult(
      { apiKey: "sk-gt-test", routePreset: "cn", configureCodex: true, configureClaude: true },
      true,
    );
    expect(configured.codexInstanceId).toBe(GETTOKEN_CODEX_INSTANCE_ID);
    expect(configured.claudeInstanceId).toBe(GETTOKEN_CLAUDE_INSTANCE_ID);
    expect(configured.persistedToServerSettings).toBe(true);

    const status = inspectGetTokenIntegrationStatus(
      {
        [GETTOKEN_CODEX_INSTANCE_ID]: codex,
        [GETTOKEN_CLAUDE_INSTANCE_ID]: claude,
      },
      "/nonexistent-home-dir-for-test",
    );
    expect(status.configuredCodexInstanceId).toBe(GETTOKEN_CODEX_INSTANCE_ID);
    expect(status.configuredClaudeInstanceId).toBe(GETTOKEN_CLAUDE_INSTANCE_ID);
  });

  it("tests Codex and Claude Code relay connectivity and extracts model list", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/v1/models")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "gpt-5.6-sol" }, { id: "claude-sonnet-4-5" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const result = await testGetTokenConnectivity(
      { apiKey: "sk-gt-live", routePreset: "cn" },
      mockFetch,
    );
    expect(result.ok).toBe(true);
    expect(result.codexReachable).toBe(true);
    expect(result.claudeReachable).toBe(true);
    expect(result.modelsCount).toBe(2);
    expect(result.sampleModels).toEqual(["gpt-5.6-sol", "claude-sonnet-4-5"]);
  });

  it("exchanges GetToken desktop portal token for API key and relay gateway", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/desktop/auth/portal-login")) {
        return new Response(JSON.stringify({ data: { accessToken: "desktop_session_abc" } }), {
          status: 200,
        });
      }
      if (url.endsWith("/api/desktop/bootstrap")) {
        return new Response(
          JSON.stringify({
            data: {
              recommendedApiKeyId: 42,
              gateway: { baseUrl: "https://api.clawto.link", model: "gpt-5.6-sol" },
              user: { id: 7, name: "YangKui", email: "yk@gettoken.dev" },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/desktop/bootstrap/credential")) {
        return new Response(
          JSON.stringify({
            data: {
              user: { id: 7, name: "YangKui", email: "yk@gettoken.dev" },
              credential: {
                apiKey: "sk-gt-exchanged-key",
                baseUrl: "https://api.clawto.link",
                model: "gpt-5.6-sol",
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const exchanged = await exchangeGetTokenPortalCredential(
      { loginToken: "portal-tok-123" },
      mockFetch,
    );
    expect(exchanged.apiKey).toBe("sk-gt-exchanged-key");
    expect(exchanged.baseUrl).toBe("https://api.clawto.link");
    expect(exchanged.user.name).toBe("YangKui");
  });
});
