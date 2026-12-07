import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isLoopbackHostname, resolveNativeProjectFolderPickerMode } from "./CommandPalette.logic";

const primaryEnvId = EnvironmentId.make("env-primary");
const localWslEnvId = EnvironmentId.make("env-wsl");
const remoteEnvId = EnvironmentId.make("env-remote");

describe("isLoopbackHostname", () => {
  it.each([
    ["localhost", true],
    ["LOCALHOST", true],
    ["127.0.0.1", true],
    ["::1", true],
    ["[::1]", true],
    ["app.localhost", true],
    ["192.168.1.25", false],
    ["mac.tailnet.ts.net", false],
    ["botvis.dev", false],
    ["", false],
  ])("classifies %s as loopback=%s", (hostname, expected) => {
    expect(isLoopbackHostname(hostname)).toBe(expected);
  });
});

describe("resolveNativeProjectFolderPickerMode", () => {
  it("uses desktop bridge for primary and desktop-local environments", () => {
    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: primaryEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: false,
        desktopInstanceId: null,
        hasDesktopBridge: true,
        canPickServerDirectory: false,
        isLoopbackOrigin: false,
      }),
    ).toBe("desktop");

    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: localWslEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: true,
        desktopInstanceId: "wsl:ubuntu",
        hasDesktopBridge: true,
        canPickServerDirectory: false,
        isLoopbackOrigin: false,
      }),
    ).toBe("desktop");
  });

  it("uses server RPC picker on local web origins when permitted", () => {
    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: primaryEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: false,
        desktopInstanceId: null,
        hasDesktopBridge: false,
        canPickServerDirectory: true,
        isLoopbackOrigin: true,
      }),
    ).toBe("server");
  });

  it("disables native picker for remote environments, remote web origins, or missing permissions", () => {
    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: remoteEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: false,
        desktopInstanceId: null,
        hasDesktopBridge: true,
        canPickServerDirectory: true,
        isLoopbackOrigin: true,
      }),
    ).toBeNull();

    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: primaryEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: false,
        desktopInstanceId: null,
        hasDesktopBridge: false,
        canPickServerDirectory: true,
        isLoopbackOrigin: false,
      }),
    ).toBeNull();

    expect(
      resolveNativeProjectFolderPickerMode({
        environmentId: primaryEnvId,
        primaryEnvironmentId: primaryEnvId,
        isDesktopLocal: false,
        desktopInstanceId: null,
        hasDesktopBridge: false,
        canPickServerDirectory: false,
        isLoopbackOrigin: true,
      }),
    ).toBeNull();
  });
});
