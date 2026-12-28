import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_CLIENT_RELAY_NODES,
  applyRelayNodeToHost,
  detectSelectedRelayRegion,
  formatClientRelayLatency,
  pickFastestRelayNode,
  probeClientRelayNodes,
} from "./clientRelayNodes";

describe("web client relay nodes", () => {
  it("switches relay host while preserving /m/<machineId>", () => {
    expect(
      applyRelayNodeToHost(
        "https://hk-relay.botvis.dev/m/dev-box-1",
        "https://global-relay.botvis.dev",
      ),
    ).toBe("https://global-relay.botvis.dev/m/dev-box-1");
  });

  it("detects selected region from relay URL", () => {
    expect(detectSelectedRelayRegion("https://global-relay.botvis.dev/m/abc")).toBe("global");
    expect(detectSelectedRelayRegion("https://botvis.youidian.com/m/abc")).toBe("cn");
    expect(detectSelectedRelayRegion("http://127.0.0.1:3773")).toBeNull();
  });

  it("probes nodes and picks the lowest latency online node", async () => {
    const startTimes = [1000, 1000, 1000];
    const endTimes = [1080, 1035, 1190];
    let callIdx = 0;

    const probed = await probeClientRelayNodes(DEFAULT_CLIENT_RELAY_NODES, {
      now: () => {
        const idx = callIdx++;
        if (idx < 3) return startTimes[idx]!;
        return endTimes[idx - 3]!;
      },
      fetchImpl: (async () => {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    expect(pickFastestRelayNode(probed)?.region).toBe("hk");
    expect(formatClientRelayLatency({ status: "online", latencyMs: 35 })).toBe("35 ms");
    expect(formatClientRelayLatency({ status: "probing", latencyMs: null })).toBe("Testing…");
    expect(formatClientRelayLatency({ status: "offline", latencyMs: null })).toBe("Unreachable");
  });
});
