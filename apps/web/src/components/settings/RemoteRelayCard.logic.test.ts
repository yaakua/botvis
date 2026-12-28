import { describe, expect, it } from "vite-plus/test";

import {
  classifyRelayLatency,
  formatPairingCodeDisplay,
  formatRelayLatency,
  parseRemotePairingResult,
  parseRemoteRelayStatus,
  resolveRelayApiUrl,
  resolveRelayConnectionBadge,
  resolveRelayRegionLabel,
  sortRelayNodes,
  type RemoteRelayNode,
} from "./RemoteRelayCard.logic";

describe("parseRemoteRelayStatus", () => {
  it("parses a complete multi-region relay status payload", () => {
    const parsed = parseRemoteRelayStatus({
      enabled: true,
      mode: "auto",
      selectedRegion: "hk",
      activeNode: {
        id: "hk-1",
        region: "hk",
        label: "香港",
        url: "https://hk.relay.botvis.dev",
        latencyMs: 38.4,
        status: "online",
      },
      nodes: [
        {
          id: "cn-1",
          region: "cn",
          label: "中国",
          url: "https://cn.relay.botvis.dev",
          latencyMs: 65,
          status: "online",
        },
        {
          id: "hk-1",
          region: "hk",
          label: "香港",
          url: "https://hk.relay.botvis.dev",
          latencyMs: 38,
          status: "online",
        },
      ],
      publicUrl: "https://hk.relay.botvis.dev/m/machine-abc",
      machineId: "machine-abc",
      connected: true,
      error: null,
    });

    expect(parsed).toEqual({
      enabled: true,
      mode: "auto",
      selectedRegion: "hk",
      activeNode: {
        id: "hk-1",
        region: "hk",
        label: "香港",
        url: "https://hk.relay.botvis.dev",
        latencyMs: 38,
        status: "online",
      },
      nodes: [
        {
          id: "cn-1",
          region: "cn",
          label: "中国",
          url: "https://cn.relay.botvis.dev",
          latencyMs: 65,
          status: "online",
        },
        {
          id: "hk-1",
          region: "hk",
          label: "香港",
          url: "https://hk.relay.botvis.dev",
          latencyMs: 38,
          status: "online",
        },
      ],
      publicUrl: "https://hk.relay.botvis.dev/m/machine-abc",
      machineId: "machine-abc",
      connected: true,
      error: null,
    });
  });

  it("gracefully handles legacy disabled status and invalid inputs", () => {
    expect(parseRemoteRelayStatus(null)).toBeNull();
    expect(parseRemoteRelayStatus("invalid")).toBeNull();

    expect(parseRemoteRelayStatus({ status: "disabled" })).toEqual({
      enabled: false,
      mode: "auto",
      selectedRegion: null,
      activeNode: null,
      nodes: [],
      publicUrl: null,
      machineId: null,
      connected: false,
      error: null,
    });
  });
});

describe("sortRelayNodes", () => {
  it("sorts available nodes by lowest latency, then offline nodes by region priority", () => {
    const nodes: RemoteRelayNode[] = [
      {
        id: "global-1",
        region: "global",
        label: "海外",
        url: "https://global.relay.botvis.dev",
        latencyMs: 185,
        status: "online",
      },
      {
        id: "cn-offline",
        region: "cn",
        label: "中国",
        url: "https://cn.relay.botvis.dev",
        latencyMs: null,
        status: "offline",
      },
      {
        id: "hk-1",
        region: "hk",
        label: "香港",
        url: "https://hk.relay.botvis.dev",
        latencyMs: 42,
        status: "online",
      },
      {
        id: "jp-offline",
        region: "global",
        label: "海外备用",
        url: "https://global2.relay.botvis.dev",
        latencyMs: null,
        status: "offline",
      },
    ];

    expect(sortRelayNodes(nodes).map((node) => node.id)).toEqual([
      "hk-1",
      "global-1",
      "cn-offline",
      "jp-offline",
    ]);
  });

  it("breaks latency ties using activeNodeId and region priority", () => {
    const nodes: RemoteRelayNode[] = [
      {
        id: "global-1",
        region: "global",
        label: "海外",
        url: "https://global.relay.botvis.dev",
        latencyMs: 50,
        status: "online",
      },
      {
        id: "hk-1",
        region: "hk",
        label: "香港",
        url: "https://hk.relay.botvis.dev",
        latencyMs: 50,
        status: "online",
      },
    ];

    expect(sortRelayNodes(nodes, "global-1").map((node) => node.id)).toEqual(["global-1", "hk-1"]);
    expect(sortRelayNodes(nodes).map((node) => node.id)).toEqual(["hk-1", "global-1"]);
  });
});

describe("latency classification and formatting", () => {
  it.each([
    [32, "online", "good", "32 ms"],
    [80, "healthy", "good", "80 ms"],
    [140, "online", "fair", "140 ms"],
    [280, "online", "slow", "280 ms"],
    [null, "unknown", "offline", "--"],
    [40, "offline", "offline", "Offline"],
    [null, "error", "offline", "Offline"],
  ] as const)("maps (%j, %s) -> (%s, %s)", (latencyMs, status, expectedTone, expectedLabel) => {
    expect(classifyRelayLatency(latencyMs, status)).toBe(expectedTone);
    expect(formatRelayLatency(latencyMs, status)).toBe(expectedLabel);
  });
});

describe("resolveRelayConnectionBadge", () => {
  it("maps relay status states to badge tones", () => {
    expect(resolveRelayConnectionBadge(null)).toEqual({ tone: "idle", label: "Disabled" });
    expect(
      resolveRelayConnectionBadge({
        enabled: true,
        mode: "auto",
        selectedRegion: "hk",
        activeNode: null,
        nodes: [],
        publicUrl: "https://hk.relay.botvis.dev/m/m1",
        machineId: "m1",
        connected: true,
        error: null,
      }),
    ).toEqual({ tone: "connected", label: "Connected" });
    expect(
      resolveRelayConnectionBadge({
        enabled: true,
        mode: "manual",
        selectedRegion: "cn",
        activeNode: null,
        nodes: [],
        publicUrl: null,
        machineId: "m1",
        connected: false,
        error: "dial timeout",
      }),
    ).toEqual({ tone: "error", label: "Connection error" });
    expect(
      resolveRelayConnectionBadge({
        enabled: true,
        mode: "auto",
        selectedRegion: null,
        activeNode: null,
        nodes: [],
        publicUrl: null,
        machineId: "m1",
        connected: false,
        error: null,
      }),
    ).toEqual({ tone: "connecting", label: "Connecting" });
  });
});

describe("pairing helpers and region labels", () => {
  it("formats 16-char pairing codes in 4-char groups and parses pairing results", () => {
    expect(formatPairingCodeDisplay("abcd1234efgh5678")).toBe("ABCD-1234-EFGH-5678");
    expect(formatPairingCodeDisplay("short")).toBe("short");

    expect(
      parseRemotePairingResult({
        code: "ABCD1234EFGH5678",
        pairingUrl: "https://hk.relay.botvis.dev/m/m1#token=ABCD1234EFGH5678",
        qrPayload:
          "botvis://pair?pairingUrl=https%3A%2F%2Fhk.relay.botvis.dev%2Fm%2Fm1%23token%3DABCD1234EFGH5678",
        expiresAt: "2026-12-08T12:00:00Z",
        publicUrl: "https://hk.relay.botvis.dev/m/m1",
      }),
    ).toEqual({
      code: "ABCD1234EFGH5678",
      pairingUrl: "https://hk.relay.botvis.dev/m/m1#token=ABCD1234EFGH5678",
      qrPayload:
        "botvis://pair?pairingUrl=https%3A%2F%2Fhk.relay.botvis.dev%2Fm%2Fm1%23token%3DABCD1234EFGH5678",
      expiresAt: "2026-12-08T12:00:00Z",
      publicUrl: "https://hk.relay.botvis.dev/m/m1",
    });

    expect(parseRemotePairingResult({})).toBeNull();
  });

  it("resolves region labels and API URLs", () => {
    expect(resolveRelayRegionLabel("cn")).toBe("Mainland China (CN)");
    expect(resolveRelayRegionLabel("hk")).toBe("Hong Kong (HK)");
    expect(resolveRelayRegionLabel("global")).toBe("Global");
    expect(resolveRelayRegionLabel("cn", "上海节点")).toBe("上海节点");

    expect(resolveRelayApiUrl(null, "/api/botvis/v1/remote/status")).toBe(
      "/api/botvis/v1/remote/status",
    );
    expect(resolveRelayApiUrl("http://127.0.0.1:3773/", "/api/botvis/v1/remote/status")).toBe(
      "http://127.0.0.1:3773/api/botvis/v1/remote/status",
    );
  });
});
