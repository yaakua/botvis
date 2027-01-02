import type { DesktopBridge, DesktopUpdateState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { UPDATE_PROMPT_SNOOZE_STORAGE_KEY } from "./desktopUpdatePrompt.logic";

const mockState = vi.hoisted(() => ({
  updateState: null as DesktopUpdateState | null,
  threads: [] as Array<{ readonly runtime?: { readonly status?: string } }>,
  isRemoteHostActive: false,
  hasRemoteHosts: false,
}));

vi.mock("../../state/activeHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/activeHost")>()),
  useIsRemoteHostActive: () => mockState.isRemoteHostActive,
  useHasRemoteHosts: () => mockState.hasRemoteHosts,
}));

vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: () => mockState.updateState,
}));

vi.mock("../../state/entities", () => ({
  useServerConfigs: () => new Map(),
  useVisibleThreadShells: () => mockState.threads,
}));

import { DesktopUpdatePromptCoordinator } from "./DesktopUpdatePromptCoordinator";

function makeUpdateState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
  return {
    enabled: true,
    status: "downloaded",
    channel: "latest",
    currentVersion: "1.1.28",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "1.1.29",
    downloadedVersion: "1.1.29",
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 100,
    checkedAt: "2026-12-18T01:00:00Z",
    message: null,
    errorContext: null,
    canRetry: false,
    autoDownload: true,
    autoInstallOnIdle: true,
    installPendingIdle: false,
    installing: false,
    ...overrides,
  };
}

function setup(
  updateState: DesktopUpdateState | null,
  overrides: {
    readonly threads?: Array<{ readonly runtime?: { readonly status?: string } }>;
    readonly installUpdate?: DesktopBridge["installUpdate"];
    readonly isRemoteHostActive?: boolean;
    readonly hasRemoteHosts?: boolean;
  } = {},
) {
  window.localStorage.removeItem(UPDATE_PROMPT_SNOOZE_STORAGE_KEY);
  mockState.updateState = updateState;
  mockState.threads = overrides.threads ?? [];
  mockState.isRemoteHostActive = overrides.isRemoteHostActive ?? false;
  mockState.hasRemoteHosts = overrides.hasRemoteHosts ?? false;

  const installUpdate =
    overrides.installUpdate ??
    vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: makeUpdateState({ installing: true }),
    }));
  const previousBridge = window.desktopBridge;
  window.desktopBridge = {
    installUpdate,
    downloadUpdate: vi.fn(async () => ({
      accepted: true,
      completed: true,
      state: makeUpdateState(),
    })),
    scheduleInstallWhenIdle: vi.fn(async () => makeUpdateState({ installPendingIdle: true })),
    reportUserActivity: vi.fn(async () => undefined),
    openExternal: vi.fn(async () => true),
  } as unknown as DesktopBridge;

  return {
    installUpdate,
    [Symbol.dispose]() {
      if (previousBridge === undefined) {
        delete window.desktopBridge;
      } else {
        window.desktopBridge = previousBridge;
      }
      window.localStorage.removeItem(UPDATE_PROMPT_SNOOZE_STORAGE_KEY);
    },
  };
}

it("shows a non-blocking toast instead of a modal dialog when a downloaded update is ready", async () => {
  using ctx = setup(makeUpdateState());
  await using _screen = await render(
    <ToastProvider>
      <DesktopUpdatePromptCoordinator />
    </ToastProvider>,
  );

  await expect.element(page.getByText("Update 1.1.29 ready to install")).toBeVisible();
  await expect
    .element(page.getByText(/Will install automatically when idle, or restart now to update\./))
    .toBeVisible();
  expect(document.querySelector('[data-slot="dialog-popup"], [aria-modal="true"]')).toBeNull();

  await userEvent.click(page.getByRole("button", { name: "Update now" }));
  await vi.waitFor(() => {
    expect(ctx.installUpdate).toHaveBeenCalledWith("1.1.29");
  });
});

it("shows a non-blocking installing toast with live progress bar instead of a modal dialog while installing", async () => {
  using _ctx = setup(
    makeUpdateState({
      installing: true,
      installPhase: "extracting",
      installPercent: 62,
    }),
  );
  await using _screen = await render(
    <ToastProvider>
      <DesktopUpdatePromptCoordinator />
    </ToastProvider>,
  );

  await expect.element(page.getByText("Updating…")).toBeVisible();
  await expect
    .element(page.getByText("Installing update 1.1.29… Botvis will restart automatically."))
    .toBeVisible();
  await expect.element(page.getByText("Extracting new version… · 62%")).toBeVisible();
  const progressbar = page.getByRole("progressbar");
  await expect.element(progressbar).toBeInTheDocument();
  await expect.element(progressbar).toHaveAttribute("aria-valuenow", "62");
  expect(document.querySelector('[data-slot="dialog-popup"], [aria-modal="true"]')).toBeNull();
});

it("offers a manual download fallback action when update download fails", async () => {
  using _ctx = setup(
    makeUpdateState({
      status: "error",
      availableVersion: "2.0.11",
      downloadedVersion: null,
      downloadUrl: "https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-arm64.dmg",
      errorContext: "download",
      message: "HTTP/1.x transport connection broken",
      canRetry: true,
    }),
  );
  await using _screen = await render(
    <ToastProvider>
      <DesktopUpdatePromptCoordinator />
    </ToastProvider>,
  );

  await expect.element(page.getByText("Download failed")).toBeVisible();
  await expect.element(page.getByText(/HTTP\/1\.x transport connection broken/)).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Manual download" }).first());
  await vi.waitFor(() => {
    expect(window.desktopBridge?.openExternal).toHaveBeenCalledWith(
      "https://downloads.botvis.dev/v2.0.11/Botvis-2.0.11-darwin-arm64.dmg",
    );
  });
});

it("labels the local client explicitly in update toasts when a remote host is active", async () => {
  using ctx = setup(
    makeUpdateState({
      status: "available",
      autoDownload: false,
      currentVersion: "26.1228.2",
      availableVersion: "26.1228.3",
      downloadedVersion: null,
      downloadPercent: null,
    }),
    { isRemoteHostActive: true, hasRemoteHosts: true },
  );
  await using _screen = await render(
    <ToastProvider>
      <DesktopUpdatePromptCoordinator />
    </ToastProvider>,
  );

  await expect.element(page.getByText(/: update available/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Update client" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Manual download" }))
    .not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Update client" }));
  await vi.waitFor(() => {
    expect(window.desktopBridge?.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(ctx.installUpdate).toHaveBeenCalledWith("1.1.29");
  });
});
