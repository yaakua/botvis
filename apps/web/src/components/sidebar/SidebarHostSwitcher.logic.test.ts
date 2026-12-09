import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHostSwitcherState,
  resolveHostStatusLabel,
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
