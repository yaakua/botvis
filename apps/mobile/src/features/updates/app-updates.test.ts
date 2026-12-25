import { AppState, Platform } from "react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyRelayUpdateUrlOverride,
  buildRelayUpdateManifestUrl,
  createAppUpdateDeferral,
  extractRelayOriginFromEnvironmentUrl,
  getAppUpdateStatus,
  installAppUpdateChecks,
  isBackgroundUpdateRestartSupported,
  isReloadWithoutLaunchedUpdateError,
  resetAppliedRelayUpdateUrlForTests,
  runAppUpdateCheck,
  type AppUpdateCheckState,
  type AppUpdateClient,
  type AppUpdateEnvironment,
} from "./app-updates";

vi.mock("expo-updates", () => ({
  isEnabled: true,
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  Platform: {
    OS: "ios",
  },
}));

function makeUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return {
    isEnabled: true,
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: false,
      isRollBackToEmbedded: false,
    })),
    fetchUpdateAsync: vi.fn(async () => ({
      isNew: true,
      isRollBackToEmbedded: false,
    })),
    reloadAsync: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeUpdateEnvironment(overrides: Partial<AppUpdateEnvironment> = {}): {
  readonly backgroundCallbacks: Array<() => void>;
  readonly environment: AppUpdateEnvironment;
  readonly foregroundStayCallbacks: Array<() => void>;
} {
  const backgroundCallbacks: Array<() => void> = [];
  const foregroundStayCallbacks: Array<() => void> = [];
  return {
    backgroundCallbacks,
    foregroundStayCallbacks,
    environment: {
      confirmInstallNow: vi.fn(async () => true),
      flushPendingWrites: vi.fn(async () => {}),
      isSafeToRestartInBackground: vi.fn(async () => true),
      onNextBackground: vi.fn((apply: () => void, _includeCurrent: boolean) => {
        backgroundCallbacks.push(apply);
      }),
      onForegroundStay: vi.fn((apply: () => void) => {
        foregroundStayCallbacks.push(apply);
      }),
      ...overrides,
    },
  };
}

function makeAvailableUpdateClient(overrides: Partial<AppUpdateClient> = {}): AppUpdateClient {
  return makeUpdateClient({
    checkForUpdateAsync: vi.fn(async () => ({
      isAvailable: true,
      isRollBackToEmbedded: false,
    })),
    ...overrides,
  });
}

describe("getAppUpdateStatus", () => {
  const idle = {
    isRestarting: false,
    isUpdatePending: false,
    isUpdateAvailable: false,
    isChecking: false,
    isDownloading: false,
    isStartupProcedureRunning: false,
  };
  const checked = { ...idle, lastCheckForUpdateTimeSinceRestart: new Date("2026-12-12T09:10:21Z") };

  it("requires a completed check before confirming the running version", () => {
    expect(getAppUpdateStatus(false, checked)).toBe("disabled");
    expect(getAppUpdateStatus(true, idle)).toBe("idle");
    expect(getAppUpdateStatus(true, checked)).toBe("current");
    expect(getAppUpdateStatus(true, { ...checked, checkError: new Error("offline") })).toBe(
      "failed",
    );
    expect(getAppUpdateStatus(true, { ...checked, isChecking: true })).toBe("checking");
  });

  it("keeps native downloads and pending installs visible across checks", () => {
    const available = { ...checked, isUpdateAvailable: true };
    expect(getAppUpdateStatus(true, available)).toBe("available");
    const failed = { ...available, downloadError: new Error("offline") };
    expect(getAppUpdateStatus(true, failed)).toBe("failed");
    expect(getAppUpdateStatus(true, { ...failed, isDownloading: true })).toBe("downloading");
    expect(getAppUpdateStatus(true, { ...checked, isUpdatePending: true })).toBe("ready");
    expect(
      getAppUpdateStatus(true, { ...checked, isUpdatePending: true, isRestarting: true }),
    ).toBe("restarting");
  });
});

describe("runAppUpdateCheck", () => {
  it("flushes pending writes before restarting", async () => {
    const client = makeAvailableUpdateClient();
    const { environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral: createAppUpdateDeferral(),
      environment,
    });

    const flushOrder = vi.mocked(environment.flushPendingWrites).mock.invocationCallOrder[0]!;
    const reloadOrder = vi.mocked(client.reloadAsync).mock.invocationCallOrder[0]!;
    expect(flushOrder).toBeLessThan(reloadOrder);
  });

  it.each(["native", "deferred"])(
    "installs a pending %s download without another network check",
    async (source) => {
      const client = makeUpdateClient();
      const { environment } = makeUpdateEnvironment();
      const deferral = createAppUpdateDeferral();
      deferral.pendingInstall = source === "deferred";

      await runAppUpdateCheck({
        applyMode: "immediate",
        nativeUpdatePending: source === "native",
        client,
        deferral,
        environment,
      });

      expect(client.checkForUpdateAsync).not.toHaveBeenCalled();
      expect(client.reloadAsync).toHaveBeenCalledOnce();
    },
  );

  it("honors an immediate request that joined an in-flight background check", async () => {
    let resolveCheck!: (result: {
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }) => void;
    const checkResult = new Promise<{
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }>((resolve) => {
      resolveCheck = resolve;
    });
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(() => checkResult),
    });
    const { environment } = makeUpdateEnvironment();
    const deferral = createAppUpdateDeferral();

    const backgroundCheck = runAppUpdateCheck({ client, deferral, environment });
    const manualCheck = runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral,
      environment,
    });

    resolveCheck({ isAvailable: true, isRollBackToEmbedded: false });
    await Promise.all([backgroundCheck, manualCheck]);

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it("holds the deferred restart and re-arms when the pre-restart flush fails", async () => {
    const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = makeAvailableUpdateClient();
    const { backgroundCallbacks, environment } = makeUpdateEnvironment({
      flushPendingWrites: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    const deferral = createAppUpdateDeferral();

    await runAppUpdateCheck({ client, deferral, environment });
    backgroundCallbacks[0]!();

    await vi.waitFor(() => expect(backgroundCallbacks).toHaveLength(2));
    expect(client.reloadAsync).not.toHaveBeenCalled();
    expect(deferral.pendingInstall).toBe(true);
    reportError.mockRestore();
  });

  it("still restarts a user-requested install when the flush fails", async () => {
    const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = makeAvailableUpdateClient();
    const { environment } = makeUpdateEnvironment({
      flushPendingWrites: vi.fn(async () => {
        throw new Error("storage unavailable");
      }),
    });

    await runAppUpdateCheck({
      applyMode: "immediate",
      client,
      deferral: createAppUpdateDeferral(),
      environment,
    });

    expect(client.reloadAsync).toHaveBeenCalledOnce();
    reportError.mockRestore();
  });

  it("restarts into the embedded bundle for a rollback directive", async () => {
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(async () => ({
        isAvailable: false,
        isRollBackToEmbedded: true,
      })),
      fetchUpdateAsync: vi.fn(async () => ({
        isNew: false,
        isRollBackToEmbedded: true,
      })),
    });
    const { environment } = makeUpdateEnvironment();

    await runAppUpdateCheck({ client, deferral: createAppUpdateDeferral(), environment });

    expect(client.fetchUpdateAsync).toHaveBeenCalledOnce();
    expect(environment.confirmInstallNow).not.toHaveBeenCalled();
    expect(client.reloadAsync).toHaveBeenCalledOnce();
  });

  it.each(["ERR_NOT_AVAILABLE_IN_DEV_CLIENT", "ERR_UPDATES_DISABLED"])(
    "treats Expo's %s failure as an unavailable update check",
    async (code) => {
      const reportError = vi.spyOn(console, "error").mockImplementation(() => {});
      const error = Object.assign(new Error("Updates are unavailable"), { code });
      const client = makeUpdateClient({
        checkForUpdateAsync: vi.fn(async () => {
          throw error;
        }),
      });
      const failures: string[] = [];
      const states: AppUpdateCheckState[] = [];

      await runAppUpdateCheck({
        client,
        onFailure: (message) => failures.push(message),
        onStateChange: (state) => states.push(state),
      });

      expect(reportError).not.toHaveBeenCalled();
      expect(failures).toEqual([]);
      expect(states).toEqual(["checking", "idle"]);
      reportError.mockRestore();
    },
  );

  it("coalesces overlapping launch and manual checks", async () => {
    let resolveCheck!: (result: {
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }) => void;
    const checkResult = new Promise<{
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }>((resolve) => {
      resolveCheck = resolve;
    });
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(() => checkResult),
    });
    const manualStates: AppUpdateCheckState[] = [];

    const launchCheck = runAppUpdateCheck({ client });
    const manualCheck = runAppUpdateCheck({
      client,
      onStateChange: (state) => manualStates.push(state),
    });

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(manualStates).toEqual(["checking"]);

    resolveCheck({
      isAvailable: false,
      isRollBackToEmbedded: false,
    });
    await Promise.all([launchCheck, manualCheck]);

    expect(manualStates).toEqual(["checking", "current"]);

    await runAppUpdateCheck({ client });
    expect(client.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });

  it("publishes the in-flight check before a state callback can re-enter", async () => {
    let resolveCheck!: (result: {
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }) => void;
    const checkResult = new Promise<{
      readonly isAvailable: boolean;
      readonly isRollBackToEmbedded: boolean;
    }>((resolve) => {
      resolveCheck = resolve;
    });
    const client = makeUpdateClient({
      checkForUpdateAsync: vi.fn(() => checkResult),
    });
    const reentrantStates: AppUpdateCheckState[] = [];
    let reentrantCheck: Promise<void> | undefined;
    let didReenter = false;

    const initialCheck = runAppUpdateCheck({
      client,
      onStateChange: (state) => {
        if (state !== "checking" || didReenter) return;
        didReenter = true;
        reentrantCheck = runAppUpdateCheck({
          client,
          onStateChange: (reentrantState) => reentrantStates.push(reentrantState),
        });
      },
    });

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(reentrantCheck).toBeDefined();
    expect(reentrantStates).toEqual(["checking"]);

    resolveCheck({
      isAvailable: false,
      isRollBackToEmbedded: false,
    });
    await Promise.all([initialCheck, reentrantCheck]);

    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    expect(reentrantStates).toEqual(["checking", "current"]);
  });
  it.each(["ios", "android"] as const)(
    "skips automatic background reloadAsync on %s so backgrounded sessions are not restarted",
    async (os) => {
      expect(isBackgroundUpdateRestartSupported(os)).toBe(false);

      const originalOs = Platform.OS;
      const listeners: Array<(state: string) => void> = [];
      const addListenerSpy = vi
        .mocked(AppState.addEventListener)
        .mockImplementation((_type, listener) => {
          listeners.push(listener as (state: string) => void);
          return { remove: vi.fn() };
        });
      const client = makeAvailableUpdateClient();
      const deferral = createAppUpdateDeferral();

      try {
        Object.defineProperty(Platform, "OS", { configurable: true, value: os });
        Object.defineProperty(AppState, "currentState", {
          configurable: true,
          value: "background",
        });

        await runAppUpdateCheck({ client, deferral });
        for (const listener of listeners) listener("background");
        await Promise.resolve();

        expect(deferral.pendingInstall).toBe(true);
        expect(client.reloadAsync).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(Platform, "OS", { configurable: true, value: originalOs });
        Object.defineProperty(AppState, "currentState", { configurable: true, value: "active" });
        addListenerSpy.mockReset();
        addListenerSpy.mockReturnValue({ remove: vi.fn() });
      }
    },
  );
});

describe("installAppUpdateChecks", () => {
  it("checks once at launch and stops listening for foregrounds when disposed", () => {
    const remove = vi.fn();
    vi.mocked(AppState.addEventListener).mockReturnValueOnce({ remove });
    const client = makeUpdateClient();

    const dispose = installAppUpdateChecks(client);
    expect(client.checkForUpdateAsync).toHaveBeenCalledOnce();
    dispose();

    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("relay OTA update URL override", () => {
  it("extracts relay origin from /m/<machineId> URLs and known relay nodes", () => {
    expect(extractRelayOriginFromEnvironmentUrl("https://botvis.youidian.com/m/mac-studio-1")).toBe(
      "https://botvis.youidian.com",
    );
    expect(extractRelayOriginFromEnvironmentUrl("http://192.168.1.20:8080/m/dev-box")).toBe(
      "http://192.168.1.20:8080",
    );
    expect(
      extractRelayOriginFromEnvironmentUrl("https://hk-relay.botvis.dev", [
        "https://hk-relay.botvis.dev",
      ]),
    ).toBe("https://hk-relay.botvis.dev");
    expect(extractRelayOriginFromEnvironmentUrl("http://192.168.1.20:3773")).toBeNull();
  });

  it("guides the user to restart manually when Android emergency launch rejects reloadAsync", async () => {
    const client = makeUpdateClient({
      reloadAsync: vi.fn(async () => {
        throw Object.assign(
          new Error(
            "Call to function 'ExpoUpdates.reload' has been rejected.\n→ Caused by: Cannot relaunch without a launched update.",
          ),
          { code: "ERR_UPDATES_RELOAD" },
        );
      }),
    });
    const { environment } = makeUpdateEnvironment();
    const deferral = createAppUpdateDeferral();
    deferral.pendingInstall = true;
    const failures: string[] = [];
    const manualRestarts: string[] = [];
    const states: AppUpdateCheckState[] = [];

    await runAppUpdateCheck({
      applyMode: "immediate",
      nativeUpdatePending: true,
      client,
      deferral,
      environment,
      onFailure: (message) => failures.push(message),
      onManualRestartRequired: (message) => manualRestarts.push(message),
      onStateChange: (state) => states.push(state),
    });

    expect(
      isReloadWithoutLaunchedUpdateError(new Error("Cannot relaunch without a launched update.")),
    ).toBe(true);
    expect(failures).toEqual([]);
    expect(manualRestarts).toHaveLength(1);
    expect(states).toEqual(["restarting", "ready"]);
    expect(deferral.pendingInstall).toBe(true);
    expect(deferral.installInProgress).toBe(false);
  });

  it("applies non-default relay overrides and clears the override when returning to the embedded default", () => {
    resetAppliedRelayUpdateUrlForTests();
    const setOverride = vi.fn();
    const client = makeUpdateClient({
      setUpdateURLAndRequestHeadersOverride: setOverride,
    });

    const first = applyRelayUpdateUrlOverride("https://hk-relay.botvis.dev", client);
    const second = applyRelayUpdateUrlOverride("https://hk-relay.botvis.dev", client);
    const third = applyRelayUpdateUrlOverride("https://botvis.youidian.com", client);
    const fourth = applyRelayUpdateUrlOverride("https://botvis.youidian.com", client);

    expect(first).toBe(buildRelayUpdateManifestUrl("https://hk-relay.botvis.dev"));
    expect(second).toBe(first);
    expect(third).toBe("https://botvis.youidian.com/v1/mobile/updates/manifest");
    expect(fourth).toBe(third);
    expect(setOverride).toHaveBeenCalledTimes(2);
    expect(setOverride).toHaveBeenNthCalledWith(1, {
      updateUrl: "https://hk-relay.botvis.dev/v1/mobile/updates/manifest",
      requestHeaders: {},
    });
    expect(setOverride).toHaveBeenNthCalledWith(2, null);
  });
});
