import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_FAST_EXECUTION_SETTINGS } from "@t3tools/computer-use-contracts/settings";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  type TextGeneratorConfig,
} from "@t3tools/contracts";

import {
  pickFastestModel,
  resolveFastComputerUseModelTarget,
} from "./FastComputerUseModelResolver.ts";

function makeInstance(
  driver: string,
  options?: {
    readonly displayName?: string;
    readonly enabled?: boolean;
    readonly apiBaseUrl?: string;
    readonly relayProvider?: string;
    readonly env?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    readonly customModels?: ReadonlyArray<string>;
  },
): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make(driver),
    ...(options?.displayName ? { displayName: options.displayName } : {}),
    enabled: options?.enabled ?? true,
    ...(options?.env
      ? {
          environment: options.env.map((e) => ({
            name: e.name,
            value: e.value,
            sensitive: true,
          })),
        }
      : {}),
    config: {
      ...(options?.apiBaseUrl ? { apiBaseUrl: options.apiBaseUrl } : {}),
      ...(options?.relayProvider ? { relayProvider: options.relayProvider } : {}),
      ...(options?.customModels ? { customModels: options.customModels } : {}),
    },
  };
}

describe("FastComputerUseModelResolver", () => {
  it("prefers hy4-flash over other flash/haiku models and deciders above hy4-flash", () => {
    expect(
      pickFastestModel(
        ["claude-opus-5-5", "claude-haiku-5-5", "deepseek-v4.1-flash", "hy4-flash"],
        "fallback",
      ),
    ).toBe("hy4-flash");
    expect(
      pickFastestModel(
        ["claude-opus-5-5", "claude-sonnet-4-6", "claude-haiku-5-5", "deepseek-v4.1-flash"],
        "fallback",
      ),
    ).toBe("deepseek-v4.1-flash");
    expect(
      pickFastestModel(["hy4-flash", "gpt-5-mini", "perplexity/guardian-1-decider"], "fallback"),
    ).toBe("perplexity/guardian-1-decider");
  });

  it("defaults to hy4-flash on OpenAI-compatible text generators and Botvis Official", () => {
    const result = resolveFastComputerUseModelTarget({
      textGenerators: {
        tokenhub: {
          kind: "openaiCompatible",
          label: "TokenHub",
          baseUrl: "https://tokenhub.tencentmaas.com/v1",
          apiKey: "sk-th-test",
          enabled: true,
        },
      },
      callerProviderInstanceId: "antigravity_2",
    });
    expect(result.transport).toBe("openai_compatible");
    expect(result.source).toBe("user_text_generator");
    expect(result.fastModel).toBe("hy4-flash");
    expect(result.slowModel).toBe("hy4-flash");
  });

  it("respects custom endpoint override from fastExecutionSettings", () => {
    const result = resolveFastComputerUseModelTarget({
      fastExecutionSettings: {
        ...DEFAULT_FAST_EXECUTION_SETTINGS,
        modelMode: "custom",
        customBaseUrl: "https://tokenhub.tencentmaas.com/v1",
        customApiKey: "sk-custom-key",
        customTransport: "openai_compatible",
        defaultFastModel: "hy4-flash",
        defaultSlowModel: "deepseek-v4.1-flash",
      },
      textGenerators: {
        openrouter: {
          kind: "openaiCompatible",
          label: "OpenRouter",
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: "sk-or-test",
          enabled: true,
        },
      },
    });
    expect(result.source).toBe("explicit_override");
    expect(result.transport).toBe("openai_compatible");
    expect(result.baseUrl).toBe("https://tokenhub.tencentmaas.com/v1");
    expect(result.fastModel).toBe("hy4-flash");
    expect(result.slowModel).toBe("deepseek-v4.1-flash");
  });

  it("prefers OpenRouter textGenerator for specialized /v1/decisions routing", () => {
    const textGenerators: Record<string, TextGeneratorConfig> = {
      openrouter: {
        kind: "openaiCompatible",
        label: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-test",
        enabled: true,
      },
    };
    const result = resolveFastComputerUseModelTarget({
      textGenerators,
      callerProviderInstanceId: "claudeAgent",
    });
    expect(result.transport).toBe("openrouter_decisions");
    expect(result.source).toBe("openrouter_text_generator");
    expect(result.fastModel).toBe("perplexity/guardian-1-decider");
  });

  it("matches the calling session's own direct HTTP provider without requiring Botvis Official", () => {
    const result = resolveFastComputerUseModelTarget({
      callerProviderInstanceId: "claudeAgent",
      providerInstances: {
        claudeAgent: makeInstance("claudeAgent", {
          displayName: "My Claude Relay",
          apiBaseUrl: "https://my-relay.example.com",
          env: [{ name: "ANTHROPIC_AUTH_TOKEN", value: "sk-user-claude" }],
          customModels: ["claude-opus-5-5", "claude-haiku-5-5"],
        }),
        codex_botvis_official: makeInstance("codex", {
          displayName: "Codex - Botvis Official",
          apiBaseUrl: "https://tokenapi.youidian.com/v1",
          relayProvider: "botvis",
          env: [{ name: "OPENAI_API_KEY", value: "sk-botvis" }],
        }),
      },
    });
    expect(result.source).toBe("caller_provider_http");
    expect(result.transport).toBe("anthropic");
    expect(result.baseUrl).toBe("https://my-relay.example.com/v1");
    expect(result.fastModel).toBe("claude-haiku-5-5");
  });

  it("never extracts Antigravity OAuth tokens and prefers user's direct HTTP provider over Botvis Official", () => {
    const result = resolveFastComputerUseModelTarget({
      callerProviderInstanceId: "antigravity_2",
      providerInstances: {
        antigravity_2: makeInstance("antigravity", {
          displayName: "Antigravity",
          apiBaseUrl: "https://cloudcode-pa.googleapis.com",
          env: [{ name: "OPENAI_API_KEY", value: "should-never-be-used" }],
        }),
        claudeAgent: makeInstance("claudeAgent", {
          displayName: "User Custom Claude",
          apiBaseUrl: "https://custom.example.com",
          env: [{ name: "ANTHROPIC_API_KEY", value: "sk-user-custom" }],
        }),
        codex_botvis_official: makeInstance("codex", {
          displayName: "Codex - Botvis Official",
          apiBaseUrl: "https://tokenapi.youidian.com/v1",
          relayProvider: "botvis",
          env: [{ name: "OPENAI_API_KEY", value: "sk-botvis" }],
        }),
      },
      availableModelsByInstance: {
        claudeAgent: ["claude-opus-5-5", "deepseek-v4.1-flash"],
      },
    });
    expect(result.source).toBe("other_provider_http");
    expect(result.instanceId).toBe("claudeAgent");
    expect(result.fastModel).toBe("deepseek-v4.1-flash");
  });

  it("uses Botvis Official only as optional fallback and defaults to hy4-flash when offered", () => {
    const result = resolveFastComputerUseModelTarget({
      callerProviderInstanceId: "antigravity_2",
      providerInstances: {
        antigravity_2: makeInstance("antigravity"),
        codex_botvis_official: makeInstance("codex", {
          displayName: "Codex - Botvis Official",
          apiBaseUrl: "https://tokenapi.youidian.com/v1",
          relayProvider: "botvis",
          env: [{ name: "OPENAI_API_KEY", value: "sk-botvis" }],
        }),
      },
      availableModelsByInstance: {
        codex_botvis_official: ["claude-opus-5-5", "deepseek-v4.1-flash", "hy4-flash"],
      },
    });
    expect(result.source).toBe("botvis_official_fallback");
    expect(result.transport).toBe("openai_compatible");
    expect(result.fastModel).toBe("hy4-flash");
    expect(result.slowModel).toBe("hy4-flash");
  });

  it("falls back cleanly to tier0_only when only CLI/OAuth providers exist", () => {
    const result = resolveFastComputerUseModelTarget({
      callerProviderInstanceId: "codex_2",
      providerInstances: {
        codex_2: makeInstance("codex"),
        antigravity_2: makeInstance("antigravity"),
      },
    });
    expect(result.transport).toBe("tier0_only");
    expect(result.source).toBe("tier0_only");
  });
});
