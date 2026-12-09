import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_CLIENT_RELAY_NODES,
  applyRelayNodeToHost,
  detectSelectedRelayRegion,
  formatRelayLatency,
  pickFastestRelayNode,
  probeClientRelayNodes,
} from "./relayNodes";

describe("mobile client relay nodes", () => {
  it("preserves /m/<machineId> path when switching relay regions", () => {
    expect(
      applyRelayNodeToHost(
        "https://botvis.youidian.com/m/machine-42",
        "https://hk-relay.botvis.dev",
      ),
    ).toBe("https://hk-relay.botvis.dev/m/machine-42");

    expect(applyRelayNodeToHost("", "https://global-relay.botvis.dev")).toBe(
      "https://global-relay.botvis.dev",
    );
  });

  it("detects which relay region is currently selected", () => {
    expect(detectSelectedRelayRegion("https://hk-relay.botvis.dev/m/mac-1")).toBe("hk");
    expect(detectSelectedRelayRegion("https://botvis.youidian.com")).toBe("cn");
    expect(detectSelectedRelayRegion("http://192.168.1.10:3773")).toBeNull();
  });

  it("probes nodes concurrently and recommends the fastest reachable node", async () => {
    const startTimes = [1000, 1000, 1000];
    const endTimes = [1025, 1048, 1100];
    let callIdx = 0;
    const latencies = new Map<string, number>([
      ["https://botvis.youidian.com/v1/ping", 25],
      ["https://hk-relay.botvis.dev/v1/ping", 48],
    ]);

    const results = await probeClientRelayNodes(DEFAULT_CLIENT_RELAY_NODES, {
      now: () => {
        const idx = callIdx++;
        if (idx < 3) return startTimes[idx]!;
        return endTimes[idx - 3]!;
      },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!latencies.has(url)) {
          throw new Error("timeout");
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    expect(results.map((r) => [r.region, r.status])).toEqual([
      ["cn", "online"],
      ["hk", "online"],
      ["global", "offline"],
    ]);
    expect(pickFastestRelayNode(results)?.region).toBe("cn");
    expect(formatRelayLatency({ status: "online", latencyMs: 25 })).toBe("25 ms");
    expect(formatRelayLatency({ status: "offline", latencyMs: null })).toBe("Unreachable");
  });
});
