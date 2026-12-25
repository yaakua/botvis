import { describe, expect, it } from "vite-plus/test";

import {
  inferModelVendor,
  resolveConsumptionSpeed,
  resolveRelayExecutionDriver,
  sortModelsByConsumptionSpeed,
} from "./modelVendor.logic";

describe("inferModelVendor", () => {
  it("prioritizes the model slug family over a generic proxy platform hint", () => {
    expect(inferModelVendor("deepseek-r1", "openai")).toBe("deepseek");
    expect(inferModelVendor("ds/deepseek-v3", "openai")).toBe("deepseek");
    expect(inferModelVendor("MiniMax-M4", "anthropic")).toBe("minimax");
    expect(inferModelVendor("fast/claude-sonnet-4-6", "openai")).toBe("anthropic");
    expect(inferModelVendor("gemini-2.5-pro", "openai")).toBe("google");
    expect(inferModelVendor("china/hy4flash", "openai")).toBe("tencent");
    expect(inferModelVendor("china/hy4std", "openai")).toBe("tencent");
    expect(inferModelVendor("hunyuan-turbo", "openai")).toBe("tencent");
    expect(inferModelVendor("glm-5", "openai")).toBe("zhipu");
    expect(inferModelVendor("qwen3-coder-plus", "openai")).toBe("qwen");
    expect(inferModelVendor("kimi-k2", "openai")).toBe("moonshot");
    expect(inferModelVendor("grok-4", "openai")).toBe("xai");
    expect(inferModelVendor("gpt-5.4", "openai")).toBe("openai");
    expect(inferModelVendor("o3-mini", "openai")).toBe("openai");
  });

  it("falls back to explicit vendor metadata when the slug does not name a known family", () => {
    expect(inferModelVendor("internal-fast-v1", "anthropic")).toBe("anthropic");
    expect(inferModelVendor("custom-model", "unknown-vendor")).toBe("unknown");
  });
});

describe("resolveConsumptionSpeed", () => {
  it("formats numeric multipliers and assigns WorkBuddy-style cost tiers", () => {
    expect(resolveConsumptionSpeed({ rateMultiplier: 0 })).toEqual({
      label: "0×",
      ratio: 0,
      tier: "free",
    });
    expect(resolveConsumptionSpeed({ rateMultiplier: 0.4 })).toEqual({
      label: "0.4×",
      ratio: 0.4,
      tier: "low",
    });
    expect(resolveConsumptionSpeed({ rateMultiplier: 1 })).toEqual({
      label: "1×",
      ratio: 1,
      tier: "normal",
    });
    expect(resolveConsumptionSpeed({ rateMultiplier: 1.5 })).toEqual({
      label: "1.5×",
      ratio: 1.5,
      tier: "high",
    });
    expect(resolveConsumptionSpeed({ rateMultiplier: 3 })).toEqual({
      label: "3×",
      ratio: 3,
      tier: "very_high",
    });
  });

  it("prefers gateway rateDescription ratio when parseable and keeps custom text otherwise", () => {
    expect(resolveConsumptionSpeed({ rateMultiplier: 1, rateDescription: "≈0.25x" })).toEqual({
      label: "0.25×",
      ratio: 0.25,
      tier: "low",
      rawDescription: "≈0.25x",
    });
    expect(resolveConsumptionSpeed({ rateMultiplier: 0.0195, rateDescription: "0.02×" })).toEqual({
      label: "0.02×",
      ratio: 0.02,
      tier: "low",
      rawDescription: "0.02×",
    });
    expect(resolveConsumptionSpeed({ rateDescription: "按次计费" })).toEqual({
      label: "按次计费",
      ratio: null,
      tier: "custom",
      rawDescription: "按次计费",
    });
    expect(resolveConsumptionSpeed({})).toBeNull();
  });
});

describe("sortModelsByConsumptionSpeed", () => {
  it("orders cheaper models first and leaves unknown rates at the end in original order", () => {
    const sorted = sortModelsByConsumptionSpeed([
      { slug: "a", rateMultiplier: 2 },
      { slug: "b" },
      { slug: "c", rateMultiplier: 0.3 },
      { slug: "d", rateDescription: "≈1x" },
      { slug: "e" },
    ]);
    expect(sorted.map((item) => item.slug)).toEqual(["c", "d", "a", "b", "e"]);
  });
});

describe("resolveRelayExecutionDriver", () => {
  it("routes Claude models to Claude Code and defaults all other models to Codex", () => {
    expect(resolveRelayExecutionDriver("claude-sonnet-4-6", "anthropic")).toBe("claudeAgent");
    expect(resolveRelayExecutionDriver("bedrock/claude-opus-4-6", "openai")).toBe("claudeAgent");
    expect(resolveRelayExecutionDriver("us.anthropic.claude-opus-4-6-v1", "anthropic")).toBe(
      "claudeAgent",
    );
    expect(resolveRelayExecutionDriver("gpt-5.4", "openai")).toBe("codex");
    expect(resolveRelayExecutionDriver("deepseek-v4.1-flash", "anthropic")).toBe("codex");
    expect(resolveRelayExecutionDriver("gemini-4-carbon", "anthropic")).toBe("codex");
    expect(resolveRelayExecutionDriver("MiniMax-M4", "anthropic")).toBe("codex");
    expect(resolveRelayExecutionDriver("internal-fast-v1", "anthropic")).toBe("codex");
  });
});
