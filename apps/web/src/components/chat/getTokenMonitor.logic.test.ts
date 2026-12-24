import {
  NonNegativeInt,
  type GetTokenChannelStats,
  type GetTokenChannelStatsItem,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  extractGetTokenTtft,
  findGetTokenChannelStatsItem,
  formatGetTokenMonitorMs,
  getGetTokenTtftSeverity,
  getTokenRoutedModelKey,
  isGetTokenSnapshotStale,
  sortGetTokenModelsByHealth,
  summarizeGetTokenHealth,
} from "./getTokenMonitor.logic";

function makeBins(success: number, failure: number) {
  return Array.from({ length: 30 }, (_, index) => ({
    success: NonNegativeInt.make(index === 29 ? success : 0),
    failure: NonNegativeInt.make(index === 29 ? failure : 0),
  }));
}

function makeItem(
  overrides: Partial<GetTokenChannelStatsItem> & {
    model: string;
    routeKey: string;
  },
): GetTokenChannelStatsItem {
  const bins = overrides.bins ?? makeBins(10, 0);
  const success = bins.reduce((sum, b) => sum + b.success, 0);
  const failure = bins.reduce((sum, b) => sum + b.failure, 0);
  const total = success + failure;
  return {
    routedModel: `${overrides.routeKey}/${overrides.model}`,
    attribution: "exact",
    bins,
    success: NonNegativeInt.make(success),
    failure: NonNegativeInt.make(failure),
    successRate: total > 0 ? success / total : null,
    ...overrides,
  };
}

describe("getTokenMonitor.logic", () => {
  it("resolves routed model keys for bare default slugs and prefixed channel slugs", () => {
    expect(getTokenRoutedModelKey({ slug: "gpt-6.3-astra", channelRouteKey: "main" })).toBe(
      "main/gpt-6.3-astra",
    );
    expect(
      getTokenRoutedModelKey({
        slug: "fast/gpt-6.3-astra",
        channelRouteKey: "fast",
        channelBaseModel: "gpt-6.3-astra",
      }),
    ).toBe("fast/gpt-6.3-astra");
    expect(getTokenRoutedModelKey({ slug: "china/glm-5.4" })).toBe("china/glm-5.4");
  });

  it("matches channel stats by routedModel and avoids ambiguous bare-slug guesses", () => {
    const mainItem = makeItem({ model: "gpt-6.3-astra", routeKey: "main" });
    const fastItem = makeItem({ model: "gpt-6.3-astra", routeKey: "fast" });
    const singleItem = makeItem({ model: "deepseek-v4", routeKey: "china" });
    const stats: GetTokenChannelStats = {
      generatedAt: "2026-10-09T12:30:00Z",
      windowStart: "2026-10-09T12:00:00Z",
      windowEnd: "2026-10-09T12:30:00Z",
      windowSeconds: NonNegativeInt.make(1800),
      bucketSeconds: NonNegativeInt.make(60),
      source: "channel_monitor",
      items: [mainItem, fastItem, singleItem],
    };

    expect(
      findGetTokenChannelStatsItem(stats, { slug: "gpt-6.3-astra", channelRouteKey: "main" }),
    ).toBe(mainItem);
    expect(
      findGetTokenChannelStatsItem(stats, { slug: "fast/gpt-6.3-astra", channelRouteKey: "fast" }),
    ).toBe(fastItem);
    // Ambiguous bare slug without routeKey returns null instead of guessing.
    expect(findGetTokenChannelStatsItem(stats, { slug: "gpt-6.3-astra" })).toBeNull();
    // Unambiguous single-channel bare slug matches cleanly.
    expect(findGetTokenChannelStatsItem(stats, { slug: "deepseek-v4" })).toBe(singleItem);
  });

  it("summarizes health tones, partial attribution, and TTFT null semantics accurately", () => {
    const healthy = makeItem({
      model: "gpt-6.3-astra",
      routeKey: "main",
      bins: makeBins(20, 0),
      avgTtftMs: 850,
      ttftSamples: NonNegativeInt.make(18),
    });
    expect(
      summarizeGetTokenHealth(healthy, { loading: false, error: false, stale: true }),
    ).toMatchObject({
      valid: true,
      tone: "good",
      statusKey: "stable",
      rateText: "100%",
      stale: true,
    });
    expect(extractGetTokenTtft(healthy)).toEqual({ ms: 850, samples: 18 });

    const partial = makeItem({
      model: "gpt-6.3-astra",
      routeKey: "shared",
      attribution: "partial",
      bins: makeBins(5, 1),
      avgTtftMs: null,
      ttftSamples: NonNegativeInt.make(0),
    });
    expect(
      summarizeGetTokenHealth(partial, { loading: false, error: false, stale: false }),
    ).toMatchObject({
      valid: true,
      tone: "idle",
      statusKey: "partial",
      rate: null,
      rateText: "-",
    });
    expect(extractGetTokenTtft(partial)).toEqual({ ms: null, samples: 0 });

    const degraded = makeItem({
      model: "gpt-6.3-astra",
      routeKey: "bad",
      bins: makeBins(1, 3),
    });
    expect(
      summarizeGetTokenHealth(degraded, { loading: false, error: false, stale: false }),
    ).toMatchObject({
      tone: "bad",
      statusKey: "bad",
      rateText: "25.0%",
    });
    // Missing avgTtftMs field returns null so the UI hides the latency chip.
    expect(extractGetTokenTtft(degraded)).toBeNull();
  });

  it("formats latency, severity thresholds, staleness, and relative age", () => {
    expect(formatGetTokenMonitorMs(null)).toBe("-");
    expect(formatGetTokenMonitorMs(412.6)).toBe("413ms");
    expect(formatGetTokenMonitorMs(2450)).toBe("2.5s");
    expect(formatGetTokenMonitorMs(75_000)).toBe("1m 15s");

    expect(getGetTokenTtftSeverity(9_999)).toBe("good");
    expect(getGetTokenTtftSeverity(10_000)).toBe("warn");
    expect(getGetTokenTtftSeverity(30_000)).toBe("slow");
    expect(getGetTokenTtftSeverity(60_000)).toBe("critical");

    const baseMs = Date.parse("2026-10-09T12:30:00Z");
    const stats: GetTokenChannelStats = {
      generatedAt: "2026-10-09T12:30:00Z",
      windowStart: "2026-10-09T12:00:00Z",
      windowEnd: "2026-10-09T12:30:00Z",
      windowSeconds: NonNegativeInt.make(1800),
      bucketSeconds: NonNegativeInt.make(60),
      maxAgeSeconds: NonNegativeInt.make(180),
      source: "channel_monitor",
      items: [],
    };
    expect(isGetTokenSnapshotStale(stats, baseMs + 120_000)).toBe(false);
    expect(isGetTokenSnapshotStale(stats, baseMs + 181_000)).toBe(true);
  });

  it("sorts models by success rate descending, then TTFT ascending, with degraded models last", () => {
    const items = new Map<string, GetTokenChannelStatsItem>([
      [
        "slow-ok",
        makeItem({
          model: "slow-ok",
          routeKey: "main",
          bins: makeBins(10, 0),
          avgTtftMs: 4200,
        }),
      ],
      [
        "fast-ok",
        makeItem({
          model: "fast-ok",
          routeKey: "main",
          bins: makeBins(10, 0),
          avgTtftMs: 650,
        }),
      ],
      [
        "warn",
        makeItem({
          model: "warn",
          routeKey: "main",
          bins: makeBins(8, 2),
          avgTtftMs: 500,
        }),
      ],
      [
        "idle",
        makeItem({
          model: "idle",
          routeKey: "main",
          bins: makeBins(0, 0),
        }),
      ],
      [
        "down",
        makeItem({
          model: "down",
          routeKey: "main",
          bins: makeBins(1, 9),
          avgTtftMs: 300,
        }),
      ],
    ]);

    const sorted = sortGetTokenModelsByHealth(
      ["down", "idle", "warn", "slow-ok", "fast-ok"],
      (id) => items.get(id) ?? null,
    );
    expect(sorted).toEqual(["fast-ok", "slow-ok", "warn", "idle", "down"]);
  });
});
