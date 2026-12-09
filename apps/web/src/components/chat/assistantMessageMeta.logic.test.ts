import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  formatAssistantContextUsage,
  formatAssistantTurnDuration,
  resolveAssistantTurnHeader,
} from "./assistantMessageMeta.logic";

describe("assistantMessageMeta.logic", () => {
  it("resolves provider, display model, effort, and account label from run metadata", () => {
    const instanceId = ProviderInstanceId.make("antigravity-account-1");
    const provider: ServerProvider = {
      instanceId,
      driver: "antigravity",
      provider: "antigravity",
      displayName: "Antigravity (dichtlulla@gmail.com)",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "dichtlulla@gmail.com" },
      checkedAt: "2026-12-08T09:00:00.000Z",
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    };
    const entries = deriveProviderInstanceEntries([provider]);

    const header = resolveAssistantTurnHeader({
      run: {
        providerInstanceId: instanceId,
        modelSelection: {
          instanceId,
          provider: "antigravity",
          model: "gemini-4-neon",
          options: { reasoningEffort: "medium" },
        },
      },
      providerInstanceEntries: entries,
    });

    expect(header?.providerLabel).toBe("Antigravity");
    expect(header?.modelLabel).toBe("Gemini 4 Neon");
    expect(header?.effortLabel).toBe("medium");
    expect(header?.accountLabel).toBe("dichtlulla@gmail.com");
    expect(header?.providerEntry?.driverKind).toBe("antigravity");
  });

  it("formats turn durations concisely across seconds, minutes, and hours", () => {
    expect(
      formatAssistantTurnDuration({
        startedAt: DateTime.makeUnsafe("2026-12-08T09:00:00.000Z"),
        completedAt: DateTime.makeUnsafe("2026-12-08T09:00:14.000Z"),
      }),
    ).toBe("14s");
    expect(
      formatAssistantTurnDuration({
        startedAt: DateTime.makeUnsafe("2026-12-08T09:00:00.000Z"),
        completedAt: DateTime.makeUnsafe("2026-12-08T09:03:01.000Z"),
      }),
    ).toBe("3m01s");
    expect(
      formatAssistantTurnDuration({
        startedAt: "2026-12-08T09:00:00.000Z",
        completedAt: "2026-12-08T10:02:10.000Z",
      }),
    ).toBe("1h02m");
  });

  it("formats context usage percentage and tokens when available", () => {
    expect(
      formatAssistantContextUsage({
        usedTokens: 162_900,
        totalProcessedTokens: null,
        maxTokens: 1_050_000,
        remainingTokens: 887_100,
        usedPercentage: 15.514,
        remainingPercentage: 84.486,
        inputTokens: null,
        cachedInputTokens: null,
        outputTokens: null,
        reasoningOutputTokens: null,
        lastUsedTokens: null,
        lastInputTokens: null,
        lastCachedInputTokens: null,
        lastOutputTokens: null,
        lastReasoningOutputTokens: null,
        toolUses: null,
        durationMs: null,
        compactsAutomatically: true,
        autoCompactThreshold: null,
        cost: null,
        updatedAt: "2026-12-08T09:27:00.000Z",
      }),
    ).toEqual({
      percentageText: "15.5%",
      tokensText: "163k",
    });
    expect(formatAssistantContextUsage(null)).toBeNull();
  });
});
