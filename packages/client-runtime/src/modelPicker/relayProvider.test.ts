import { describe, expect, it } from "vite-plus/test";

import {
  buildUnifiedRelayCatalog,
  getTokenBaseModelKey,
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

  it("never exposes non-Claude GetToken models under Claude even when only claudeAgent is present", () => {
    const { models } = buildUnifiedRelayCatalog({
      relayKind: "gettoken",
      models: [
        makeModel({
          slug: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "claude-stable",
          channelLabel: "稳定渠道",
        }),
        makeModel({
          slug: "gpt-6.3-astra",
          label: "GPT-6.3-Astra",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "default",
          channelLabel: "特惠渠道",
        }),
        makeModel({
          slug: "deepseek-v4.1-flash",
          label: "deepseek-v4.1-flash",
          instanceId: "claudeAgent",
          driverKind: "claudeAgent",
          channelRouteKey: "china",
          channelLabel: "国模特惠",
        }),
      ],
    });

    expect(models.map((item) => `${item.driverKind}:${item.slug}`)).toEqual([
      "claudeAgent:claude-opus-5-5",
    ]);
  });
});
