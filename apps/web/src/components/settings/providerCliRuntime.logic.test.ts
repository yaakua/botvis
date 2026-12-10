import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";

import {
  hasManagedCliUpdate,
  resolveCategoryCliBarAction,
  resolveProviderCliAction,
  resolveProviderGroupCliAction,
  supportsManagedCliInstall,
} from "./providerCliRuntime.logic";

const codexDriver = ProviderDriverKind.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const antigravityDriver = ProviderDriverKind.make("antigravity");
const opencodeDriver = ProviderDriverKind.make("opencode");

function makeProvider(
  driver: ProviderDriverKind,
  instanceId: string,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    driver,
    instanceId: ProviderInstanceId.make(instanceId),
    enabled: true,
    installed: false,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    checkedAt: "2026-12-09T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("supportsManagedCliInstall", () => {
  it("enables managed CLI installation for Codex local/default instances without custom binaryPath", () => {
    expect(
      supportsManagedCliInstall({
        driver: codexDriver,
        instanceId: ProviderInstanceId.make("codex_fourth"),
        binaryPath: "",
      }),
    ).toBe(true);
    expect(
      supportsManagedCliInstall({
        driver: codexDriver,
        instanceId: ProviderInstanceId.make("codex"),
        binaryPath: "codex",
      }),
    ).toBe(true);
    expect(
      supportsManagedCliInstall({
        driver: codexDriver,
        instanceId: ProviderInstanceId.make("codex_custom"),
        binaryPath: "/opt/bin/codex",
      }),
    ).toBe(false);
  });

  it("enables managed CLI installation for Antigravity and default OpenCode", () => {
    expect(
      supportsManagedCliInstall({
        driver: antigravityDriver,
        instanceId: ProviderInstanceId.make("antigravity_work"),
        binaryPath: "",
      }),
    ).toBe(true);
    expect(
      supportsManagedCliInstall({
        driver: opencodeDriver,
        instanceId: ProviderInstanceId.make("opencode"),
        binaryPath: "",
      }),
    ).toBe(true);
    expect(
      supportsManagedCliInstall({
        driver: opencodeDriver,
        instanceId: ProviderInstanceId.make("opencode_extra"),
        binaryPath: "",
      }),
    ).toBe(false);
    expect(
      supportsManagedCliInstall({
        driver: claudeDriver,
        instanceId: ProviderInstanceId.make("claudeAgent"),
        binaryPath: "",
      }),
    ).toBe(false);
  });
});

describe("resolveProviderCliAction", () => {
  it("returns install_managed for missing Codex CLI and install_terminal for missing Claude CLI", () => {
    expect(
      resolveProviderCliAction({
        provider: makeProvider(codexDriver, "codex_fourth", { installed: false }),
        instanceId: ProviderInstanceId.make("codex_fourth"),
        driver: codexDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
      }),
    ).toEqual({ kind: "install_managed" });

    expect(
      resolveProviderCliAction({
        provider: makeProvider(claudeDriver, "claudeAgent", { installed: false }),
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: claudeDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
      }),
    ).toEqual({
      kind: "install_terminal",
      command: "curl -fsSL https://downloads.botvis.dev/cli/claude/install.sh | bash",
    });
  });

  it("returns sign_in_terminal for installed but unauthenticated Claude and local Codex accounts", () => {
    expect(
      resolveProviderCliAction({
        provider: makeProvider(claudeDriver, "claudeAgent", {
          installed: true,
          version: "2.1.0",
          auth: { status: "unauthenticated" },
        }),
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: claudeDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
      }),
    ).toEqual({
      kind: "sign_in_terminal",
      command: "claude auth login",
    });

    expect(
      resolveProviderCliAction({
        provider: makeProvider(codexDriver, "codex_fourth", {
          installed: true,
          version: "0.166.0",
          auth: { status: "unauthenticated" },
        }),
        instanceId: ProviderInstanceId.make("codex_fourth"),
        driver: codexDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
      }),
    ).toEqual({
      kind: "sign_in_terminal",
      command: "codex login",
    });

    expect(
      resolveProviderCliAction({
        provider: makeProvider(antigravityDriver, "antigravity", {
          installed: true,
          version: "1.5.24",
          status: "warning",
          auth: { status: "unknown", type: "oauth-personal" },
          setup: { canAuthenticate: true, canInstall: true },
        }),
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: antigravityDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
      }),
    ).toEqual({
      kind: "sign_in_oauth",
    });
  });

  it("detects managed CLI updates when a newer version is available", () => {
    const installState: ProviderInstallState = {
      driver: codexDriver,
      operationId: null,
      phase: "succeeded",
      source: "managed",
      downloadedBytes: 0,
      totalBytes: null,
      version: "0.170.0",
      installedVersion: "0.166.0",
      executablePath: "/home/.botvis/tools/codex/0.166.0/bin/codex",
      canRemove: true,
      message: null,
    };
    const { source: _source, ...installStateWithoutSource } = installState;
    expect(hasManagedCliUpdate(installState)).toBe(true);
    expect(
      hasManagedCliUpdate({
        ...installStateWithoutSource,
        driver: antigravityDriver,
        installedVersion: "1.5.27",
        version: "1.5.28",
      }),
    ).toBe(true);
    expect(
      hasManagedCliUpdate({
        ...installState,
        source: "local",
      }),
    ).toBe(false);
    expect(
      hasManagedCliUpdate({
        ...installState,
        version: "0.166.0",
      }),
    ).toBe(false);
    expect(
      resolveProviderCliAction({
        provider: makeProvider(codexDriver, "codex_fourth", {
          installed: true,
          status: "ready",
          version: "0.166.0",
          auth: { status: "authenticated" },
        }),
        instanceId: ProviderInstanceId.make("codex_fourth"),
        driver: codexDriver,
        binaryPath: "",
        enabled: true,
        settings: DEFAULT_SERVER_SETTINGS,
        platformOs: "darwin",
        installation: installState,
      }),
    ).toEqual({ kind: "update_managed", targetVersion: "0.170.0" });
  });
});

describe("resolveProviderGroupCliAction", () => {
  it("prioritizes missing CLI install over sign-in and surfaces sign-in when installed but signed out", () => {
    const missingCodex = resolveProviderGroupCliAction({
      driver: codexDriver,
      items: [
        {
          instanceId: ProviderInstanceId.make("codex_fourth"),
          binaryPath: "",
          enabled: true,
          liveProvider: makeProvider(codexDriver, "codex_fourth", { installed: false }),
        },
      ],
      settings: DEFAULT_SERVER_SETTINGS,
      platformOs: "darwin",
    });
    expect(missingCodex?.action.kind).toBe("install_managed");

    const signedOutClaude = resolveProviderGroupCliAction({
      driver: claudeDriver,
      items: [
        {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          binaryPath: "",
          enabled: true,
          liveProvider: makeProvider(claudeDriver, "claudeAgent", {
            installed: true,
            version: "2.1.0",
            auth: { status: "unauthenticated" },
          }),
        },
      ],
      settings: DEFAULT_SERVER_SETTINGS,
      platformOs: "darwin",
    });
    expect(signedOutClaude?.action.kind).toBe("sign_in_terminal");
  });
});

describe("resolveCategoryCliBarAction", () => {
  it("hides install prompt once CLI is installed and only surfaces updates when available", () => {
    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: true,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: false,
        hasRunUpdate: false,
      }),
    ).toBeNull();

    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: true,
        managedUpdateAvailable: true,
        installActive: false,
        hasNativeInstallCommand: false,
        hasRunUpdate: true,
      }),
    ).toBe("managed_update");

    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: true,
        managedUpdateAvailable: false,
        installActive: true,
        hasNativeInstallCommand: false,
        hasRunUpdate: false,
      }),
    ).toBe("managed_update");

    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: true,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: false,
        hasRunUpdate: true,
      }),
    ).toBe("run_update");

    expect(
      resolveCategoryCliBarAction({
        installed: false,
        managedSupported: true,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: false,
        hasRunUpdate: false,
      }),
    ).toBe("managed_install");

    expect(
      resolveCategoryCliBarAction({
        installed: false,
        managedSupported: false,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: true,
        hasRunUpdate: false,
      }),
    ).toBe("terminal_install");

    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: false,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: true,
        hasRunUpdate: false,
      }),
    ).toBeNull();

    expect(
      resolveCategoryCliBarAction({
        installed: true,
        managedSupported: false,
        managedUpdateAvailable: false,
        installActive: false,
        hasNativeInstallCommand: true,
        hasRunUpdate: true,
      }),
    ).toBe("run_update");
  });
});
