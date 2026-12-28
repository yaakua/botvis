import { AuthSessionId, EnvironmentId, type AuthClientSession } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildConnectedDevicesList,
  buildFallbackPhonePairingResult,
  buildHostSwitcherState,
  parseGatewayConnectedDevices,
  resolveHostStatusLabel,
  shouldPinHostSwitcherInSidebar,
  type HostSwitcherSourceEnvironment,
} from "./SidebarHostSwitcher.logic";

const LOCAL_ID = EnvironmentId.make("env-local");
const MAC_MINI_ID = EnvironmentId.make("env-mac-mini");
const LINUX_BOX_ID = EnvironmentId.make("env-linux-box");

const localHost: HostSwitcherSourceEnvironment = {
  environmentId: LOCAL_ID,
  label: "MacBook Pro",
  isLocal: true,
  enabled: true,
  phase: "connected",
  displayUrl: null,
  machineKind: "desktop",
};

const remoteOnlineHost: HostSwitcherSourceEnvironment = {
  environmentId: MAC_MINI_ID,
  label: "Office Mac Studio",
  isLocal: false,
  enabled: true,
  phase: "connected",
  displayUrl: "https://hk.relay.botvis.dev/m/mac-studio",
  machineKind: "desktop",
};

const remoteOfflineHost: HostSwitcherSourceEnvironment = {
  environmentId: LINUX_BOX_ID,
  label: "Dev Linux",
  isLocal: false,
  enabled: true,
  phase: "offline",
  displayUrl: "https://cn.relay.botvis.dev/m/linux-box",
  machineKind: "server",
};

describe("buildHostSwitcherState", () => {
  it("handles a single local host", () => {
    const state = buildHostSwitcherState({
      environments: [localHost],
      preferredHostId: null,
    });

    expect(state.totalCount).toBe(1);
    expect(state.onlineCount).toBe(1);
    expect(state.hasMultipleHosts).toBe(false);
    expect(state.activeHost?.environmentId).toBe(LOCAL_ID);
    expect(state.hosts[0]?.active).toBe(true);
    expect(state.hosts[0]?.statusLabel).toBe("在线");
  });

  it("sorts local first, then online remotes, then offline remotes, and respects preferredHostId", () => {
    const state = buildHostSwitcherState({
      environments: [remoteOfflineHost, remoteOnlineHost, localHost],
      preferredHostId: MAC_MINI_ID,
    });

    expect(state.hosts.map((host) => host.environmentId)).toEqual([
      LOCAL_ID,
      MAC_MINI_ID,
      LINUX_BOX_ID,
    ]);
    expect(state.hasMultipleHosts).toBe(true);
    expect(state.onlineCount).toBe(2);
    expect(state.activeHost?.environmentId).toBe(MAC_MINI_ID);
    expect(state.hosts.find((host) => host.environmentId === MAC_MINI_ID)?.active).toBe(true);
    expect(state.hosts.find((host) => host.environmentId === LOCAL_ID)?.active).toBe(false);
  });

  it("falls back to local host when preferredHostId is removed or disabled", () => {
    const disabledRemote: HostSwitcherSourceEnvironment = {
      ...remoteOnlineHost,
      enabled: false,
    };

    const stateWhenDisabled = buildHostSwitcherState({
      environments: [disabledRemote, localHost],
      preferredHostId: MAC_MINI_ID,
    });
    expect(stateWhenDisabled.activeHost?.environmentId).toBe(LOCAL_ID);
    expect(stateWhenDisabled.onlineCount).toBe(1);

    const stateWhenMissing = buildHostSwitcherState({
      environments: [localHost],
      preferredHostId: LINUX_BOX_ID,
    });
    expect(stateWhenMissing.activeHost?.environmentId).toBe(LOCAL_ID);
  });

  it("returns null activeHost when no environments exist", () => {
    const state = buildHostSwitcherState({
      environments: [],
      preferredHostId: null,
    });
    expect(state.activeHost).toBeNull();
    expect(state.hosts).toEqual([]);
    expect(state.hasMultipleHosts).toBe(false);
  });
});

describe("resolveHostStatusLabel", () => {
  it.each([
    ["connected", true, "在线"],
    ["connecting", true, "连接中"],
    ["reconnecting", true, "重连中"],
    ["error", true, "连接异常"],
    ["unsupported", true, "版本不兼容"],
    ["offline", true, "离线"],
    ["available", true, "离线"],
    ["connected", false, "已停用"],
  ] as const)("maps (%s, enabled=%s) -> %s", (phase, enabled, expected) => {
    expect(resolveHostStatusLabel(phase, enabled)).toBe(expected);
  });
});

function makeUpstreamSession(
  overrides: Omit<Partial<AuthClientSession>, "sessionId"> & { sessionId: string },
): AuthClientSession {
  const now = DateTime.makeUnsafe("2026-12-10T03:00:00.000Z");
  return {
    sessionId: AuthSessionId.make(overrides.sessionId),
    subject: overrides.subject ?? "remote-device",
    scopes: overrides.scopes ?? [],
    method: overrides.method ?? "bearer-access-token",
    client: overrides.client ?? {
      deviceType: "mobile",
      os: "iOS",
      label: "iPhone 16 Pro",
    },
    issuedAt: overrides.issuedAt ?? now,
    expiresAt: overrides.expiresAt ?? now,
    lastConnectedAt: overrides.lastConnectedAt ?? now,
    connected: overrides.connected ?? true,
    current: overrides.current ?? false,
  };
}

describe("parseGatewayConnectedDevices", () => {
  it("parses active non-current gateway devices and filters out revoked/current entries", () => {
    const devices = parseGatewayConnectedDevices({
      devices: [
        {
          id: "sess-current",
          sessionId: "sess-current",
          deviceType: "desktop",
          clientLabel: "This Mac",
          connected: true,
          current: true,
        },
        {
          id: "sess-revoked",
          sessionId: "sess-revoked",
          deviceType: "mobile",
          clientLabel: "Old iPhone",
          revokedAt: "2026-12-09T10:00:00Z",
          connected: false,
          current: false,
        },
        {
          id: "sess-phone",
          sessionId: "sess-phone",
          deviceType: "iOS",
          clientLabel: "My iPhone",
          os: "iOS 18",
          ipAddress: "192.168.1.20",
          connected: true,
          current: false,
          lastConnectedAt: "2026-12-10T02:00:00Z",
        },
        {
          id: "sess-ipad",
          sessionId: "sess-ipad",
          deviceType: "iPad",
          os: "iPadOS",
          browser: "Safari",
          connected: false,
          current: false,
        },
      ],
    });

    expect(devices).toHaveLength(2);
    expect(devices[0]).toMatchObject({
      sessionId: "sess-phone",
      source: "gateway",
      label: "My iPhone",
      detail: "iOS 18 · 192.168.1.20",
      deviceType: "mobile",
      connected: true,
      statusLabel: "在线",
    });
    expect(devices[1]).toMatchObject({
      sessionId: "sess-ipad",
      source: "gateway",
      label: "iPadOS · Safari",
      detail: null,
      deviceType: "tablet",
      connected: false,
      statusLabel: "已配对",
    });
  });
});

describe("buildConnectedDevicesList", () => {
  it("merges upstream and gateway sessions, deduplicates by sessionId, excludes current, and sorts online & mobile first", () => {
    const upstreamSessions = [
      makeUpstreamSession({
        sessionId: "sess-self",
        current: true,
        connected: true,
        client: { deviceType: "desktop", label: "Current Browser" },
      }),
      makeUpstreamSession({
        sessionId: "sess-desktop-online",
        connected: true,
        client: { deviceType: "desktop", label: "Office Browser", os: "macOS" },
      }),
      makeUpstreamSession({
        sessionId: "sess-phone-offline",
        connected: false,
        client: { deviceType: "mobile", label: "Backup Android", os: "Android" },
      }),
      makeUpstreamSession({
        sessionId: "sess-shared",
        connected: true,
        client: { deviceType: "mobile", label: "Primary iPhone", os: "iOS" },
      }),
    ];

    const gatewayDevices = parseGatewayConnectedDevices({
      devices: [
        {
          sessionId: "sess-shared",
          deviceType: "mobile",
          clientLabel: "Duplicate Gateway Entry",
          connected: true,
          current: false,
        },
        {
          sessionId: "sess-gateway-only",
          deviceType: "tablet",
          clientLabel: "Studio iPad",
          connected: true,
          current: false,
        },
      ],
    });

    const list = buildConnectedDevicesList({ upstreamSessions, gatewayDevices });

    expect(list.map((d) => d.sessionId)).toEqual([
      "sess-shared",
      "sess-gateway-only",
      "sess-desktop-online",
      "sess-phone-offline",
    ]);
    expect(list[0]?.source).toBe("upstream");
    expect(list[0]?.label).toBe("Primary iPhone");
    expect(list[1]?.source).toBe("gateway");
  });
});

describe("buildFallbackPhonePairingResult", () => {
  it("builds a botvis://pair QR payload with encoded pairing URL", () => {
    const result = buildFallbackPhonePairingResult({
      credential: "ABCD1234EFGH5678",
      expiresAt: "2026-12-10T04:00:00.000Z",
      baseUrl: "http://192.168.1.5:3773/",
    });

    expect(result.code).toBe("ABCD1234EFGH5678");
    expect(result.pairingUrl).toBe("http://192.168.1.5:3773#token=ABCD1234EFGH5678");
    expect(result.qrPayload).toBe(
      `botvis://pair?pairingUrl=${encodeURIComponent("http://192.168.1.5:3773#token=ABCD1234EFGH5678")}`,
    );
    expect(result.publicUrl).toBe("http://192.168.1.5:3773");
  });
});

describe("shouldPinHostSwitcherInSidebar", () => {
  it("hides host switcher when running locally by default, but shows it automatically on remote hosts", () => {
    expect(
      shouldPinHostSwitcherInSidebar({
        hasBotvisFeature: true,
        sidebarHostSwitcherEnabled: false,
        isRemoteHostActive: false,
      }),
    ).toBe(false);

    expect(
      shouldPinHostSwitcherInSidebar({
        hasBotvisFeature: true,
        sidebarHostSwitcherEnabled: true,
        isRemoteHostActive: false,
      }),
    ).toBe(true);

    expect(
      shouldPinHostSwitcherInSidebar({
        hasBotvisFeature: true,
        sidebarHostSwitcherEnabled: false,
        isRemoteHostActive: true,
      }),
    ).toBe(true);

    expect(
      shouldPinHostSwitcherInSidebar({
        hasBotvisFeature: false,
        sidebarHostSwitcherEnabled: false,
        isRemoteHostActive: false,
      }),
    ).toBe(true);
  });
});
