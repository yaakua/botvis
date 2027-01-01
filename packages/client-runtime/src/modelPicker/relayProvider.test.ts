import { ProviderDriverKind, ProviderInstanceId, type ServerSettings } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  inferModelVendor,
  resolveConsumptionSpeed,
  resolveRelayExecutionDriver,
  sortModelsByConsumptionSpeed,
} from "./modelVendor.ts";
import {
  buildUnifiedRelayCatalog,
  detectRelayProvider,
  formatModelPickerSourceLabel,
  formatProviderAccountShortLabel,
  getTokenBaseModelKey,
  modelPickerGroupKeyForProvider,
  modelPickerGroupOrderWeight,
  resolveProviderInstanceRelayMeta,
  resolveRelayModelRouteLabel,
  type RelayCatalogModelLike,
} from "./relayProvider.ts";

function makeModel(
  overrides: Partial<RelayCatalogModelLike> & {
    slug: string;
    instanceId: string;
    driverKind: string;
  },
): RelayCatalogModelLike {
  return {
    label: overrides.label ?? overrides.slug,
    ...overrides,
  };
}

describe("buildUnifiedRelayCatalog", () => {
  it("enforces Codex for non-Claude models and Claude for Claude models when both backends exist", () => {
    const { models } = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      models: [
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
          vendor: "anthropic",
          rateMultiplier: 1.5,
        }),
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "anthropic",
        }),
        // Stale non-Claude aliases leaked by an older Claude cache must not show up under Claude.
        makeModel({
          slug: "deepseek-v4.1-flash-1214",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
        makeModel({
          slug: "deepseek-v4.1-flash-1017",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
        makeModel({
          slug: "gpt-5.4",
          label: "GPT-5.4",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "openai",
        }),
      ],
    });

    expect(
      models.map((item) => ({
        slug: item.slug,
        driverKind: item.driverKind,
        rateMultiplier: item.rateMultiplier,
      })),
    ).toEqual([
      { slug: "deepseek-v4.1-flash", driverKind: "codex", rateMultiplier: 0.02 },
      { slug: "claude-opus-5-5", driverKind: "claudeAgent", rateMultiplier: 1.5 },
    ]);
  });

  it("collapses duplicate alias slugs sharing the same Botvis display label even with a single backend", () => {
    const { models } = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      models: [
        makeModel({
          slug: "deepseek/deepseek-flash",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
        makeModel({
          slug: "deepseek-v4.1-flash-1214",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.02,
        }),
      ],
    });

    expect(models.map((item) => item.slug)).toEqual(["deepseek-v4.1-flash"]);
  });

  it("groups GetToken channels case-insensitively and collapses stale duplicate default routes", () => {
    const { models, channelsByBaseModel } = buildUnifiedRelayCatalog({
      relayKind: "gettoken",
      models: [
        makeModel({
          slug: "gpt-6-sol",
          label: "GPT-6-Sol",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "default",
          channelLabel: "特惠渠道",
          rateMultiplier: 0.2,
        }),
        makeModel({
          slug: "default/gpt-6-sol",
          label: "default/GPT-6-Sol",
          instanceId: "codex_gettoken",
          driverKind: "codex",
        }),
        makeModel({
          slug: "stable/gpt-6-sol",
          label: "GPT-6-Sol · 稳定渠道",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "stable",
          channelBaseModel: "GPT-6-Sol",
          channelLabel: "稳定渠道",
          rateMultiplier: 0.3,
        }),
      ],
    });

    expect(models.map((item) => item.slug)).toEqual(["gpt-6-sol"]);
    const baseKey = getTokenBaseModelKey(models[0]!);
    expect(baseKey).toBe("gpt-6-sol");
    expect(channelsByBaseModel.get(baseKey)?.map((item) => item.slug)).toEqual([
      "gpt-6-sol",
      "stable/gpt-6-sol",
    ]);
  });

  it("keeps all GetToken models when only a single backend is enabled, and splits drivers when both exist (matching Botvis)", () => {
    const singleBackend = buildUnifiedRelayCatalog({
      relayKind: "gettoken",
      models: [
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "claude-stable",
          channelLabel: "稳定渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "default",
          channelLabel: "特惠渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "deepseek-v4.1-flash",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "china",
          channelLabel: "国模特惠",
          isDefaultChannel: true,
        }),
      ],
    });

    expect(singleBackend.models.map((item) => `${item.driverKind}:${item.slug}`)).toEqual([
      "claudeAgent:claude-opus-5-5",
      "claudeAgent:gpt-6.3-astra",
      "claudeAgent:deepseek-v4.1-flash",
    ]);

    const dualBackend = buildUnifiedRelayCatalog({
      relayKind: "gettoken",
      models: [
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "claudeAgent_gettoken",
          driverKind: "claudeAgent",
          channelRouteKey: "claude-stable",
          channelLabel: "稳定渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "claude-stable",
          channelLabel: "稳定渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          instanceId: "claudeAgent_gettoken",
          driverKind: "claudeAgent",
          channelRouteKey: "default",
          channelLabel: "特惠渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "default",
          channelLabel: "特惠渠道",
          isDefaultChannel: true,
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "deepseek-v4.1-flash",
          instanceId: "claudeAgent_gettoken",
          driverKind: "claudeAgent",
          channelRouteKey: "china",
          channelLabel: "国模特惠",
          isDefaultChannel: true,
        }),
      ],
    });

    expect(dualBackend.models.map((item) => `${item.driverKind}:${item.slug}`)).toEqual([
      "claudeAgent:claude-opus-5-5",
      "codex:gpt-6.3-astra",
    ]);
  });

  it("enforces the execution driver contract matrix across Claude and non-Claude families", () => {
    const cases: ReadonlyArray<readonly [string, string, "claudeAgent" | "codex"]> = [
      ["claude-sonnet-4-6", "anthropic", "claudeAgent"],
      ["claude-opus-5-5", "anthropic", "claudeAgent"],
      ["anthropic/claude-3-7-sonnet", "openai", "claudeAgent"],
      ["bedrock/claude-opus-4-6", "openai", "claudeAgent"],
      ["us.anthropic.claude-opus-4-6-v1", "anthropic", "claudeAgent"],
      ["claude-stable/claude-sonnet-4-6", "anthropic", "claudeAgent"],
      ["gpt-5.4", "anthropic", "codex"],
      ["gpt-6.3-astra", "anthropic", "codex"],
      ["o3-pro", "anthropic", "codex"],
      ["deepseek-v4.1-flash", "anthropic", "codex"],
      ["deepseek/deepseek-r1", "anthropic", "codex"],
      ["china/deepseek-v4.1-flash", "anthropic", "codex"],
      ["gemini-4-carbon", "anthropic", "codex"],
      ["MiniMax-M4", "anthropic", "codex"],
      ["glm-5", "anthropic", "codex"],
      ["qwen3-coder", "anthropic", "codex"],
      ["kimi-k2.5", "anthropic", "codex"],
      ["grok-4", "anthropic", "codex"],
      ["doubao-seed-2", "anthropic", "codex"],
      ["hunyuan-t1", "anthropic", "codex"],
      ["custom-internal-v1", "anthropic", "codex"],
    ];

    for (const [slug, vendor, expectedDriver] of cases) {
      expect(resolveRelayExecutionDriver(slug, vendor), slug).toBe(expectedDriver);
    }
  });

  it("isolates single enabled backend models from stale wrong-driver cache entries", () => {
    const onlyDeepSeek = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      models: [
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
        }),
        makeModel({
          slug: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
        }),
      ],
    });
    expect(onlyDeepSeek.models.map((item) => `${item.instanceId}:${item.slug}`)).toEqual([
      "codex_botvis_official:deepseek-v4.1-flash",
    ]);

    const onlyClaude = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      models: [
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
        }),
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
        }),
      ],
    });
    expect(onlyClaude.models.map((item) => `${item.instanceId}:${item.slug}`)).toEqual([
      "claudeAgent_botvis_official:claude-opus-5-5",
    ]);
  });

  it("pins the active selection and merges donor metadata in both Botvis and GetToken relays", () => {
    const botvisAliasPinned = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      activeInstanceId: "codex_botvis_official",
      activeModelSlug: "deepseek-v4.1-flash-1214",
      models: [
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
          vendor: "deepseek",
          rateMultiplier: 0.05,
          rateDescription: "0.05x",
        }),
        makeModel({
          slug: "deepseek-v4.1-flash-1214",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
        }),
      ],
    });
    expect(botvisAliasPinned.models).toHaveLength(1);
    expect(botvisAliasPinned.models[0]).toMatchObject({
      slug: "deepseek-v4.1-flash-1214",
      instanceId: "codex_botvis_official",
      driverKind: "codex",
      vendor: "deepseek",
      rateMultiplier: 0.05,
      rateDescription: "0.05x",
    });

    const botvisPreferredMerge = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      activeInstanceId: "claudeAgent_botvis_official",
      activeModelSlug: "deepseek-v4.1-flash",
      models: [
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "deepseek",
          rateMultiplier: 0.05,
          rateDescription: "0.05x",
        }),
      ],
    });
    expect(botvisPreferredMerge.models).toHaveLength(1);
    expect(botvisPreferredMerge.models[0]).toMatchObject({
      instanceId: "codex_botvis_official",
      driverKind: "codex",
      vendor: "deepseek",
      rateMultiplier: 0.05,
      rateDescription: "0.05x",
    });

    const getToken = buildUnifiedRelayCatalog({
      relayKind: "gettoken",
      activeInstanceId: "codex_gettoken",
      activeModelSlug: "stable/gpt-6-sol",
      models: [
        makeModel({
          slug: "gpt-6-sol",
          label: "GPT-6-Sol",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "default",
          channelLabel: "Default",
          rateMultiplier: 0.2,
        }),
        makeModel({
          slug: "stable/gpt-6-sol",
          label: "GPT-6-Sol",
          instanceId: "codex_gettoken",
          driverKind: "codex",
          channelRouteKey: "stable",
          channelBaseModel: "GPT-6-Sol",
          rateDescription: "0.3x",
        }),
      ],
    });
    expect(getToken.models[0]).toMatchObject({
      slug: "stable/gpt-6-sol",
      channelRouteKey: "stable",
      channelBaseModel: "GPT-6-Sol",
      rateDescription: "0.3x",
    });
    expect(getToken.channelsByBaseModel.get("gpt-6-sol")).toHaveLength(2);
  });
  it("groups multi-route Botvis channels with default route first while keeping single-route alias collapse", () => {
    const result = buildUnifiedRelayCatalog({
      relayKind: "botvis",
      models: [
        {
          slug: "stable/claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "anthropic",
          rateMultiplier: 1.3,
          channelRouteKey: "stable",
          channelBaseModel: "claude-sonnet-4-6",
          channelLabel: "高稳线",
          channelDescription: "企业级高稳上游，成功率与响应更稳；适合长任务与关键交付",
          isDefaultChannel: false,
        },
        {
          slug: "claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          instanceId: "claudeAgent_botvis_official",
          driverKind: "claudeAgent",
          vendor: "anthropic",
          rateMultiplier: 0.6,
          channelRouteKey: "default",
          channelBaseModel: "claude-sonnet-4-6",
          channelLabel: "经济线",
          channelDescription: "价格更省，适合日常对话与开发；高峰期偶有排队或波动",
          isDefaultChannel: true,
        },
        {
          slug: "deepseek-v4.1-flash",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
          vendor: "deepseek",
          rateMultiplier: 0.2,
        },
        {
          slug: "deepseek-v4.1-flash-1214",
          label: "DeepSeek V4.1 Flash",
          instanceId: "codex_botvis_official",
          driverKind: "codex",
          vendor: "deepseek",
          rateMultiplier: 0.2,
        },
      ],
    });

    expect(result.models.map((m) => m.slug)).toEqual(["claude-sonnet-4-6", "deepseek-v4.1-flash"]);
    expect(
      result.channelsByBaseModel.get("claude-sonnet-4-6")?.map((m) => ({
        slug: m.slug,
        channelLabel: m.channelLabel,
        isDefaultChannel: m.isDefaultChannel,
        channelDescription: m.channelDescription,
      })),
    ).toEqual([
      {
        slug: "claude-sonnet-4-6",
        channelLabel: "经济线",
        isDefaultChannel: true,
        channelDescription: "价格更省，适合日常对话与开发；高峰期偶有排队或波动",
      },
      {
        slug: "stable/claude-sonnet-4-6",
        channelLabel: "高稳线",
        isDefaultChannel: false,
        channelDescription: "企业级高稳上游，成功率与响应更稳；适合长任务与关键交付",
      },
    ]);
  });
});

describe("relay detection, grouping, labels, and vendor sorting", () => {
  it("detects relay providers and custom endpoint status across known hosts and ids", () => {
    expect(
      detectRelayProvider({
        instanceId: "custom",
        endpointUrl: "https://tokenapi.youidian.com/v1",
      }),
    ).toBe("botvis");
    expect(
      detectRelayProvider({ instanceId: "custom", endpointUrl: "https://gateway.botvis.dev/v1" }),
    ).toBe("botvis");
    expect(
      detectRelayProvider({ instanceId: "custom", endpointUrl: "https://api.clawto.link/v1" }),
    ).toBe("gettoken");
    expect(
      detectRelayProvider({ instanceId: "custom", endpointUrl: "https://api2.clawto.link/v1" }),
    ).toBe("gettoken");
    expect(
      detectRelayProvider({ instanceId: "custom", endpointUrl: "https://sub.gettoken.dev/v1" }),
    ).toBe("gettoken");
    expect(detectRelayProvider({ instanceId: "codex_botvis_official" })).toBe("botvis");
    expect(detectRelayProvider({ instanceId: "claudeAgent_gettoken" })).toBe("gettoken");

    const settings: Pick<ServerSettings, "providerInstances"> = {
      providerInstances: {
        codex_relay: {
          driver: "codex",
          enabled: true,
          config: { apiBaseUrl: "https://proxy.example.com/v1" },
        },
      } as ServerSettings["providerInstances"],
    };

    expect(
      resolveProviderInstanceRelayMeta({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        auth: { type: "oauth", endpoint: "https://api.openai.com/v1" },
      }),
    ).toEqual({ isCustomEndpoint: false });
    expect(
      resolveProviderInstanceRelayMeta({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { type: "apiKey", endpoint: "https://api.anthropic.com" },
      }),
    ).toEqual({ isCustomEndpoint: false });
    expect(
      resolveProviderInstanceRelayMeta(
        {
          instanceId: ProviderInstanceId.make("codex_relay"),
          driver: ProviderDriverKind.make("codex"),
        },
        settings,
      ),
    ).toEqual({ isCustomEndpoint: true });
    expect(
      resolveProviderInstanceRelayMeta({
        instanceId: ProviderInstanceId.make("codex_botvis_official"),
        driver: ProviderDriverKind.make("codex"),
      }),
    ).toEqual({ relayProvider: "botvis", isCustomEndpoint: true });
  });

  it("maintains group key conventions and ordering weights", () => {
    expect(
      modelPickerGroupKeyForProvider({
        driverKind: "codex",
        instanceId: "codex_botvis",
        relayProvider: "botvis",
      }),
    ).toBe("relay:botvis");
    expect(
      modelPickerGroupKeyForProvider({
        driverKind: "codex",
        instanceId: "codex_gettoken",
        relayProvider: "gettoken",
      }),
    ).toBe("relay:gettoken");
    expect(
      modelPickerGroupKeyForProvider({
        driverKind: "acpRegistry",
        instanceId: "acp_1",
        acpRegistryAgentId: "kiro",
      }),
    ).toBe("acp:kiro");
    expect(
      modelPickerGroupKeyForProvider({
        driverKind: "codex",
        instanceId: "codex_custom",
        isCustomEndpoint: true,
      }),
    ).toBe("instance:codex_custom");
    expect(modelPickerGroupKeyForProvider({ driverKind: "codex", instanceId: "codex" })).toBe(
      "driver:codex",
    );

    expect(modelPickerGroupKeyForProvider({ driverKind: "remote", instanceId: "mac_codex" })).toBe(
      "instance:mac_codex",
    );
    expect(
      formatModelPickerSourceLabel({
        driverKind: "remote",
        instanceId: "mac_codex",
        displayName: "Mac · Codex",
      }),
    ).toBe("Mac · Codex");

    const weights = [
      modelPickerGroupOrderWeight({ relayKind: "botvis" }),
      modelPickerGroupOrderWeight({ relayKind: "gettoken" }),
      modelPickerGroupOrderWeight({}),
      modelPickerGroupOrderWeight({ isCustomEndpointGroup: true }),
    ];
    expect(weights).toEqual([0, 1, 2, 3]);
  });

  it("formats account short labels and disambiguated model picker source labels", () => {
    expect(
      formatProviderAccountShortLabel({
        displayName: "Codex - Team",
        groupLabel: "Codex",
        instanceId: "codex_team",
      }),
    ).toBe("Team");
    expect(
      formatProviderAccountShortLabel({
        displayName: "Codex (.com)",
        email: "dev@botvis.dev",
        groupLabel: "Codex",
        instanceId: "codex_1",
      }),
    ).toBe("dev@botvis.dev");
    expect(
      formatModelPickerSourceLabel({
        driverKind: "codex",
        displayName: "Botvis",
        instanceId: "codex_botvis",
        relayProvider: "botvis",
      }),
    ).toBe("Botvis · Codex");
    expect(
      formatModelPickerSourceLabel({
        driverKind: "codex",
        displayName: "GetToken",
        instanceId: "codex_gettoken",
        relayProvider: "gettoken",
        slug: "stable/gpt-6-sol",
      }),
    ).toBe("GetToken · Codex · stable");
    expect(
      formatModelPickerSourceLabel({
        driverKind: "codex",
        displayName: "Codex - Work",
        instanceId: "codex_work",
        hasMultipleAccountsInGroup: true,
      }),
    ).toBe("Codex · Work");
    expect(
      formatModelPickerSourceLabel({
        driverKind: "codex",
        displayName: "My Relay",
        instanceId: "codex_custom",
        isCustomEndpoint: true,
      }),
    ).toBe("My Relay · Codex");
  });

  it("resolves relay route labels for single-channel and multi-channel Botvis models while hiding legacy upstream group names", () => {
    // Single-channel Botvis model configured with an explicit route (e.g. only 高稳线)
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "botvis",
        model: {
          slug: "claude-opus-5-6",
          channelLabel: "高稳线",
          channelRouteKey: "stable",
          channelBaseModel: "claude-opus-5-6",
        },
        channelCount: 1,
        defaultLabel: "Default",
      }),
    ).toBe("高稳线");

    // Multi-channel Botvis model keeps its channel label and falls back to defaultLabel if unlabeled
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "botvis",
        model: {
          slug: "claude-opus-5-5",
          channelLabel: "经济线",
          channelRouteKey: "default",
          channelBaseModel: "claude-opus-5-5",
        },
        channelCount: 2,
        defaultLabel: "Default",
      }),
    ).toBe("经济线");
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "botvis",
        model: {
          slug: "claude-opus-5-5",
        },
        channelCount: 2,
        defaultLabel: "Default",
      }),
    ).toBe("Default");

    // Plain Botvis model without route metadata omits legacy upstream group names
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "botvis",
        model: {
          slug: "deepseek-v4.1-flash",
          channelLabel: "tencent_tokenhub",
        },
        channelCount: undefined,
        defaultLabel: "Default",
      }),
    ).toBeUndefined();

    // GetToken models always resolve a route label with default fallback
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "gettoken",
        model: {
          slug: "fast/gpt-5.4",
        },
        channelCount: 1,
        defaultLabel: "Default",
      }),
    ).toBe("fast");
    expect(
      resolveRelayModelRouteLabel({
        relayKind: "gettoken",
        model: {
          slug: "gpt-5.4",
        },
        channelCount: 1,
        defaultLabel: "Default",
      }),
    ).toBe("Default");
  });

  it("infers vendor families and sorts models by consumption speed", () => {
    expect(inferModelVendor("deepseek/deepseek-r1", "openai")).toBe("deepseek");
    expect(inferModelVendor("custom-model", "anthropic")).toBe("anthropic");
    expect(resolveConsumptionSpeed({ rateMultiplier: 0.05 })).toMatchObject({
      label: "0.05×",
      tier: "low",
    });
    expect(resolveConsumptionSpeed({ rateDescription: "2.5x peak" })).toMatchObject({
      ratio: 2.5,
      tier: "very_high",
    });
    expect(
      sortModelsByConsumptionSpeed([
        { slug: "slow", rateMultiplier: 2 },
        { slug: "unknown" },
        { slug: "free", rateMultiplier: 0 },
        { slug: "fast", rateMultiplier: 0.2 },
      ]).map((m) => m.slug),
    ).toEqual(["free", "fast", "slow", "unknown"]);
  });
});
