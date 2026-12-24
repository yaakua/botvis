import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import { AsyncResult, type Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  providerAuthQuery: null as unknown,
  providerAuth: null as ProviderAuthState | null,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  canWriteSettings: true,
  searchTargetId: null as string | null,
  readEnvironmentIds: [] as string[],
  updateEnvironmentIds: [] as string[],
  mutationEnvironmentIds: [] as string[],
  refresh: vi.fn(),
  updateProvider: vi.fn(),
  uninstall: vi.fn(),
  acceptUrlAuth: vi.fn(),
  updateSettings: vi.fn(),
  updateModelPreferences: vi.fn(),
  toggleFavorite: vi.fn(),
  mutateProviderInstance: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const config = Atom.make(null);
  const providerAuth = Atom.make(null);
  state.providerAuthQuery = providerAuth;
  const commandLabels = {
    refreshProviders: "refresh",
    updateProvider: "update",
    uninstallAcpRegistryManagedBinary: "uninstall",
    acceptAcpRegistryUrlAuth: "accept-url-auth",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      configValueAtom: (() => config) as never,
      providerAuthState: (() => providerAuth) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      update: state.updateProvider,
      uninstall: state.uninstall,
      "accept-url-auth": state.acceptUrlAuth,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));
vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === state.providerAuthQuery ? state.providerAuth : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((environmentId: string) => {
    state.readEnvironmentIds.push(environmentId);
    return state.settings;
  }) as never,
  useUpdateEnvironmentSettings: ((environmentId: string) => {
    state.updateEnvironmentIds.push(environmentId);
    return state.updateSettings;
  }) as never,
  useUpdateEnvironmentModelPreferences: (() => state.updateModelPreferences) as never,
  useToggleEnvironmentModelFavorite: (() => state.toggleFavorite) as never,
  usePersistEnvironmentProviderInstanceMutation: ((environmentId: string) => {
    state.mutationEnvironmentIds.push(environmentId);
    return state.mutateProviderInstance;
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const scope = (environmentId: string, requested: string) =>
    environmentId === "remote-device" &&
    (requested === "providers:manage"
      ? state.canManageProviders
      : requested === "settings:write"
        ? state.canWriteSettings
        : requested === "orchestration:read");
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => []) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
  SettingsRow: (({
    id,
    title,
    description,
    status,
    resetAction,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    status?: ReactNode;
    resetAction?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h4>{title}</h4>
      {resetAction}
      {description}
      {status}
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("./UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("../ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EnvironmentProviderSettings } from "./ProviderSettingsPanel";

const environmentId = EnvironmentId.make("remote-device");
const codexId = ProviderInstanceId.make("codex");
const customId = ProviderInstanceId.make("codex_work");

function provider(): ServerProvider {
  return {
    instanceId: codexId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-07-24T12:00:00.000Z",
    models: [{ slug: "chosen", name: "Chosen", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      updateCommand: "pnpm add -g @openai/codex@latest",
      canUpdate: true,
      checkedAt: "2026-07-24T12:00:00.000Z",
      message: "Update available.",
    },
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

function panel(options?: {
  readonly readOnly?: boolean;
  readonly targetInstanceId?: ProviderInstanceId;
}) {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={environmentId}
          environmentLabel="Remote device"
          {...(options?.readOnly === undefined ? {} : { readOnly: options.readOnly })}
          {...(options?.targetInstanceId === undefined
            ? {}
            : { targetInstanceId: options.targetInstanceId })}
        />
      </div>
    </RegistryContext.Provider>
  );
}

// The section header and the end of the provider list both offer Add provider.

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canManageProviders = true;
  state.canWriteSettings = true;
  state.searchTargetId = null;
  state.providerAuth = null;
  state.readEnvironmentIds = [];
  state.updateEnvironmentIds = [];
  state.mutationEnvironmentIds = [];
  state.updateSettings.mockReset();
  state.updateModelPreferences.mockReset();
  state.toggleFavorite.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.updateProvider.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.uninstall.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.acceptUrlAuth.mockReset().mockResolvedValue(AsyncResult.success({ accepted: true }));
  await setProviders([]);
}

describe("EnvironmentProviderSettings routing", () => {
  it("does not substitute another account when the requested instance was removed", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: customId }));
    await expect
      .element(page.getByText("This provider instance is no longer available on this device."))
      .toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();
  });

  it("updates one provider instance without sending a stale whole map", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Work",
        },
      },
    };
    await using _screen = await render(panel());
    await userEvent.click(page.getByRole("button", { name: "Open Codex" }));
    await userEvent.click(page.getByRole("switch", { name: "Enable Work" }).first());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      {
        operation: "upsert",
        instanceId: customId,
        instance: { driver: ProviderDriverKind.make("codex"), enabled: false, displayName: "Work" },
      },
      {},
    );
  });

  it.each([false, true])(
    "builds a custom model save on the last one before its config echo (replied %s)",
    async (replied) => {
      await setup();
      const first = { slug: "model-a", name: "Original A" };
      const second = { slug: "model-b", name: "Original B" };
      const stored = (customModels: ReadonlyArray<{ slug: string; name: string }>) => ({
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [customId]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
      });
      state.settings = stored([first, second]);
      const replies: Array<() => void> = [];
      state.mutateProviderInstance.mockImplementation(
        () => new Promise((resolve) => replies.push(() => resolve(AsyncResult.success({})))),
      );
      await using screen = await render(panel({ targetInstanceId: customId }));
      const rename = async (slug: string, name: string) => {
        await userEvent.click(screen.getByRole("button", { name: `Edit ${slug}`, exact: true }));
        await userEvent.fill(
          screen.getByRole("textbox", { name: "Display name", exact: true }),
          name,
        );
        await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
      };

      await rename("model-a", "Entered A");
      if (replied) await act(() => replies[0]!());
      await rename("model-b", "Entered B");

      expect(state.mutateProviderInstance.mock.calls[1]?.[0]).toEqual({
        operation: "upsert",
        instanceId: customId,
        instance: {
          driver: ProviderDriverKind.make("codex"),
          config: {
            customModels: [
              { ...first, name: "Entered A" },
              { ...second, name: "Entered B" },
            ],
          },
        },
      });

      // The first save's echo lands after both replied, ahead of the second's.
      await act(() => replies.forEach((reply) => reply()));
      state.settings = stored([{ ...first, name: "Entered A" }, second]);
      await screen.rerender(panel({ targetInstanceId: customId }));
      await rename("model-a", "Again A");
      expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
        { ...first, name: "Again A" },
        { ...second, name: "Entered B" },
      ]);
    },
  );

  it("preserves a failed model draft for retry without including it in another edit", async () => {
    await setup();
    const first = { slug: "model-a", name: "Original A" };
    const second = { slug: "model-b", name: "Original B" };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: {
          driver: ProviderDriverKind.make("codex"),
          config: { customModels: [first, second] },
        },
      },
    };
    state.mutateProviderInstance
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Save failed"))))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Still offline"))));
    await using screen = await render(panel({ targetInstanceId: customId }));
    await screen.getByRole("button", { name: "Edit model-a", exact: true }).click();
    const displayName = screen.getByRole("textbox", { name: "Display name", exact: true });
    await userEvent.fill(displayName, "Entered A");
    const save = screen.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect.element(save).toBeEnabled();
    await expect.element(displayName).toHaveValue("Entered A");
    await save.click();
    await expect.element(save).toBeEnabled();
    expect(state.mutateProviderInstance.mock.calls[1]?.[0].instance.config.customModels).toEqual([
      { ...first, name: "Entered A" },
      second,
    ]);
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.getByRole("button", { name: "Edit model-b", exact: true }).click();
    await userEvent.fill(displayName, "Entered B");
    await save.click();
    await expect.element(displayName).not.toBeInTheDocument();
    expect(state.mutateProviderInstance.mock.calls[2]?.[0].instance.config.customModels).toEqual([
      first,
      { ...second, name: "Entered B" },
    ]);
  });

  it("routes explicit ACP browser authentication consent to the selected environment", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
    const action = {
      elicitationId: "google-login-1",
      url: "https://accounts.google.com/login",
      message: "Continue with Google",
    };
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          config: { agentId: "antigravity" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId,
        driver: ProviderDriverKind.make("acpRegistry"),
        auth: { status: "unauthenticated", action },
      },
    ]);
    await using _screen = await render(panel({ targetInstanceId: instanceId }));
    const link = page.getByRole("link", { name: "Continue authentication" });
    link.element().addEventListener("click", (event) => event.preventDefault());
    await userEvent.click(link);

    expect(state.acceptUrlAuth).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, elicitationId: action.elicitationId },
    });
  });
});

describe("EnvironmentProviderSettings provider list", () => {
  it("opens a single-account provider directly into its detail page when clicked near the edge", async () => {
    await setup();
    await setProviders([provider()]);
    await using _screen = await render(panel());
    const openClaude = page.getByRole("button", { name: "Open Claude" });
    const row = page.elementLocator(openClaude.element().closest('[data-slot="settings-row"]')!);

    await userEvent.click(row, { position: { x: 3, y: 3 } });

    await expect.element(page.getByRole("button", { name: "Back to Model Setup" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Advanced & runtime settings/ }))
      .toBeVisible();
  });
});

describe("EnvironmentProviderSettings account email", () => {
  it("keeps the real email until the hide blur finishes", async () => {
    await setup();
    const email = "developer@example.com";
    await setProviders([{ ...provider(), auth: { status: "authenticated", email } }]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    const toggle = page.getByRole("button", { name: "Toggle account email visibility" });
    const button = toggle.element() as HTMLButtonElement;

    await act(() => button.click());
    for (const animation of button.getAnimations()) animation.finish();
    await expect.element(toggle).toHaveTextContent(email);

    await act(() => button.click());
    const blur = button
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === "filter",
      )!;
    blur.pause();
    expect(button.textContent).toBe(email);

    await act(() => blur.finish());
    await expect.element(toggle).not.toHaveTextContent(email);
  });
});

describe("EnvironmentProviderSettings instance removal", () => {
  it("resets a configured default instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          config: { binaryPath: "/opt/codex/bin/codex" },
        },
      },
    };
    await setProviders([provider()]);
    await using _screen = await render(panel({ targetInstanceId: codexId }));
    const reset = page.getByRole("button", { name: "Reset Codex provider settings to default" });
    await userEvent.click(reset);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(reset);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: codexId,
      }),
    );
  });

  it("warns that resetting an enabled default-off provider turns it off", async () => {
    await setup();
    const antigravityId = ProviderInstanceId.make("antigravity");
    const antigravity = ProviderDriverKind.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityId]: {
          driver: antigravity,
          enabled: true,
          config: { binaryPath: "/opt/antigravity/bin/agy" },
        },
      },
    };
    await setProviders([{ ...provider(), instanceId: antigravityId, driver: antigravity }]);
    await using _screen = await render(panel({ targetInstanceId: antigravityId }));
    await userEvent.click(page.getByRole("button", { name: /^Reset .* provider settings/ }));

    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining("It will also be turned off."),
      {
        variant: "destructive",
      },
    );
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it("deletes a custom instance only once the user confirms", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [customId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
    };
    await using _screen = await render(panel({ targetInstanceId: customId }));
    const remove = page.getByRole("button", { name: `Delete instance ${customId}` });
    await userEvent.click(remove);

    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledOnce();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(remove);
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: customId,
      }),
    );
  });

  it("shows account emails, per-provider counts, and deletes an added default-off provider from the list", async () => {
    await setup();
    const antigravityId = ProviderInstanceId.make("antigravity");
    const antigravityExtraId = ProviderInstanceId.make("antigravity_extra");
    const antigravity = ProviderDriverKind.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityId]: {
          driver: antigravity,
          enabled: false,
        },
        [antigravityExtraId]: {
          driver: antigravity,
          enabled: true,
          displayName: "Antigravity - Work",
          config: { enabled: true, homePath: "~/.gemini-work" },
        },
      },
    };
    await setProviders([
      { ...provider(), auth: { status: "authenticated", email: "codex@example.com" } },
      {
        ...provider(),
        instanceId: antigravityId,
        driver: antigravity,
        enabled: false,
        status: "disabled",
        auth: { status: "unknown" },
      },
      {
        ...provider(),
        instanceId: antigravityExtraId,
        driver: antigravity,
        enabled: true,
        auth: { status: "authenticated", email: "work@gmail.com" },
      },
    ]);

    await using screen = await render(panel());
    await expect.element(screen.getByText("4 accounts")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open Antigravity" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Open Antigravity" }));
    await expect.element(screen.getByText("work@gmail.com")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Select Claude" }))
      .not.toBeInTheDocument();

    state.confirm.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Remove Antigravity" }));
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: antigravityId,
      }),
    );

    // Removing an instance with an isolated local config directory asks whether to delete it too.
    state.mutateProviderInstance.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Remove Antigravity - Work" }));
    await expect.element(page.getByText("Also delete local config directory")).toBeVisible();
    await expect.element(page.getByText("~/.gemini-work")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Delete provider" }));
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: antigravityExtraId,
        deleteLocalConfigDir: false,
      }),
    );

    state.mutateProviderInstance.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Remove Antigravity - Work" }));
    await userEvent.click(page.getByText("Also delete local config directory"));
    await userEvent.click(page.getByRole("button", { name: "Delete provider" }));
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: antigravityExtraId,
        deleteLocalConfigDir: true,
      }),
    );
  });

  it("shows 5h and 7d remaining quota windows on the category page and refreshes quota on demand", async () => {
    await setup();
    const codexId = ProviderInstanceId.make("codex");
    const antigravityPrimaryId = ProviderInstanceId.make("antigravity_primary");
    const antigravityBackupId = ProviderInstanceId.make("antigravity_backup");
    const antigravity = ProviderDriverKind.make("antigravity");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [antigravityPrimaryId]: {
          driver: antigravity,
          enabled: true,
          displayName: "Antigravity Primary",
        },
        [antigravityBackupId]: {
          driver: antigravity,
          enabled: true,
          displayName: "Antigravity Backup",
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId: codexId,
        auth: { status: "authenticated", email: "solo@example.com" },
      },
      {
        ...provider(),
        instanceId: antigravityPrimaryId,
        driver: antigravity,
        auth: { status: "authenticated", email: "primary@gmail.com" },
        usageLimits: {
          checkedAt: "2026-07-24T12:00:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              label: "Gemini · 5-hour",
              kind: "session",
              usedPercent: 4,
              windowDurationMins: 300,
              resetsAt: "2026-07-24T16:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              label: "Gemini · Weekly",
              kind: "weekly",
              usedPercent: 25,
              windowDurationMins: 10080,
              resetsAt: "2026-07-30T12:00:00.000Z",
            },
          ],
        },
      },
      {
        ...provider(),
        instanceId: antigravityBackupId,
        driver: antigravity,
        auth: { status: "authenticated", email: "backup@gmail.com" },
        usageLimits: {
          checkedAt: "2026-07-24T12:00:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              label: "Gemini · 5-hour",
              kind: "session",
              usedPercent: 100,
              windowDurationMins: 300,
              resetsAt: "2026-07-24T15:00:00.000Z",
            },
          ],
        },
      },
    ]);

    await using screen = await render(panel());
    // Overview shows 5h and 7d remaining quota bars inline for multi-account providers.
    await expect.element(screen.getByText("96% left")).toBeVisible();
    await expect.element(screen.getByText("75% left")).toBeVisible();
    await expect.element(screen.getByText("Limit reached")).toBeVisible();

    // A single-account provider also keeps a Refresh quota button on the overview row.
    await userEvent.click(screen.getByRole("button", { name: "Refresh Codex quota" }));
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId: codexId },
    });
    state.refresh.mockClear();

    // Entering an account directly from overview returns to overview on Back.
    await userEvent.click(screen.getByRole("button", { name: "Select Antigravity Primary" }));
    await expect.element(screen.getByRole("button", { name: "Back to Model Setup" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Back to Model Setup" }));

    // Entering the category page and drilling into an account returns to the category page on Back.
    await userEvent.click(screen.getByRole("button", { name: "Open Antigravity" }));
    await expect.element(screen.getByText("96% left")).toBeVisible();
    await expect.element(screen.getByText("75% left")).toBeVisible();
    await expect.element(screen.getByText("Limit reached")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Select Antigravity Primary" }));
    await expect.element(screen.getByRole("button", { name: "Back to Antigravity" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Back to Antigravity" }));

    await userEvent.click(screen.getByRole("button", { name: "Refresh quota" }));
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId: antigravityPrimaryId },
    });
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId: antigravityBackupId },
    });

    state.refresh.mockClear();
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh Antigravity Primary quota" }),
    );
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.refresh).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId: antigravityPrimaryId },
    });
  });
});

describe("EnvironmentProviderSettings health check interval", () => {
  it("keeps global maintenance collapsed by default, then commits interval drafts and allows retrying rejected edits", async () => {
    await setup();
    await using _screen = await render(panel());
    await userEvent.click(
      page.getByRole("button", { name: /Global auxiliary models & maintenance/ }),
    );
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{ArrowUp}{ArrowDown}");
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([330, 300]);
    state.updateSettings.mockClear();

    // Replacing 300 with 120 passes through 30, 3, an empty field, 1 and 12.
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    await expect.element(input).toHaveValue("120");
    expect(state.updateSettings).not.toHaveBeenCalled();

    await userEvent.tab();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120]);

    await act(() => state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed?.());
    await expect.element(input).toHaveValue("300");
    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}120");
    await userEvent.tab();
    expect(
      state.updateSettings.mock.calls.map(([patch]) =>
        Duration.toSeconds(patch.backgroundActivity.overrides.providerHealthRefreshInterval),
      ),
    ).toEqual([120, 120]);

    const rejectPrevious = state.updateSettings.mock.calls.at(-1)?.[1]?.onFailed;
    await userEvent.type(input, "{ArrowUp}");
    await act(() => rejectPrevious?.());
    await expect.element(input).toHaveValue("150");
  });

  it("restores the saved interval when a cleared field loses focus", async () => {
    await setup();
    await using _screen = await render(panel());
    await userEvent.click(
      page.getByRole("button", { name: /Global auxiliary models & maintenance/ }),
    );
    const input = page.getByRole("textbox", { name: "Provider health check interval in seconds" });

    await userEvent.type(input, "{Backspace}{Backspace}{Backspace}");
    await userEvent.tab();

    await expect.element(input).toHaveValue("300");
    expect(state.updateSettings).not.toHaveBeenCalled();
  });
});

describe("EnvironmentProviderSettings default agent", () => {
  it("shows the default badge on the active agent and lets the user switch agent, model, and reset", async () => {
    const claudeId = ProviderInstanceId.make("claudeAgent");
    const claudeWorkId = ProviderInstanceId.make("claudeAgent_work");
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      defaultModelSelection: { instanceId: claudeId, model: "claude-sonnet-4-5" },
      providerInstances: {
        [claudeWorkId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude Work",
          enabled: true,
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId: codexId,
        driver: ProviderDriverKind.make("codex"),
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
      {
        ...provider(),
        instanceId: claudeId,
        driver: ProviderDriverKind.make("claudeAgent"),
        models: [
          {
            slug: "claude-sonnet-4-5",
            name: "Claude Sonnet 4.5",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
          {
            slug: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            isCustom: false,
            capabilities: null,
          },
        ],
      },
      {
        ...provider(),
        instanceId: claudeWorkId,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude Work",
        models: [
          {
            slug: "claude-sonnet-4-5",
            name: "Claude Sonnet 4.5",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
    ]);

    await using screen = await render(panel());

    const claudeGroup = screen.container.querySelector('[data-provider-group="claudeAgent"]');
    expect(claudeGroup?.textContent).toContain("Default");
    const codexGroup = screen.container.querySelector('[data-provider-group="codex"]');
    expect(codexGroup?.textContent).not.toContain("Default");

    const trigger = screen.getByRole("combobox", { name: "Default agent" });
    await expect.element(trigger).toHaveTextContent("Claude");

    await expect
      .element(screen.getByRole("combobox", { name: "Default account" }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open Claude" }));
    state.confirm.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Remove Claude", exact: true }));
    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "upsert",
        instanceId: claudeId,
        instance: { driver: "claudeAgent", enabled: false, removed: true },
      }),
    );
    const previousSettings = state.settings;
    state.settings = {
      ...previousSettings,
      providerInstances: {
        ...previousSettings.providerInstances,
        [claudeId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
          removed: true,
        },
      },
    };
    await screen.rerender(panel());
    await expect
      .element(screen.getByRole("button", { name: "Remove Claude", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Remove Claude Work" })).toBeVisible();
    state.settings = previousSettings;
    await screen.rerender(panel());
    await userEvent.click(screen.getByRole("button", { name: "Back to Model Setup" }));
    const modelTrigger = screen.getByRole("combobox", { name: "Default model" });
    await expect.element(modelTrigger).toHaveTextContent("Claude Sonnet 4.5");
    await userEvent.click(modelTrigger);
    await userEvent.click(page.getByRole("option", { name: "Claude Opus 4.6" }));
    expect(state.updateSettings).toHaveBeenCalledWith({
      defaultModelSelection: { instanceId: claudeId, model: "claude-opus-4-6" },
    });

    state.updateSettings.mockClear();
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("option", { name: "Codex" }));

    expect(state.updateSettings).toHaveBeenCalledWith({
      defaultModelSelection: { instanceId: codexId, model: "gpt-5.4" },
    });

    state.updateSettings.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Reset default agent to default" }));
    expect(state.updateSettings).toHaveBeenCalledWith({
      defaultModelSelection: null,
    });
  });

  it.each([
    {
      primarySlug: "gemini-4-neon",
      primaryName: "Gemini Neon",
      secondarySlug: "claude-opus-5-5",
      secondaryName: "Claude Opus 5.5",
    },
    {
      primarySlug: "claude-opus-5-5",
      primaryName: "Claude Opus 5.5",
      secondarySlug: "gemini-4-neon",
      secondaryName: "Gemini Neon",
    },
  ])(
    "offers Antigravity as its own secondary agent ($primarySlug -> $secondarySlug) and disables same-pool models",
    async ({ primarySlug, primaryName, secondarySlug, secondaryName }) => {
      await setup();
      const instanceId = ProviderInstanceId.make("antigravity");
      const backupId = ProviderInstanceId.make("antigravity_backup");
      const driver = ProviderDriverKind.make("antigravity");
      state.settings = {
        ...DEFAULT_UNIFIED_SETTINGS,
        defaultModelSelection: { instanceId, model: primarySlug },
        defaultModelAccountMode: "auto",
        providerInstances: {
          [instanceId]: { driver, enabled: true },
          [backupId]: { driver, enabled: true, displayName: "Antigravity Backup" },
        },
      };
      const models = [
        {
          slug: "gemini-4-neon",
          name: "Gemini Neon",
          isDefault: true,
          isCustom: false,
          capabilities: null,
        },
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
      ];
      await setProviders([
        { ...provider(), instanceId, driver, models },
        { ...provider(), instanceId: backupId, driver, models },
      ]);
      await using screen = await render(panel());
      await expect
        .element(screen.getByRole("combobox", { name: "Default agent account", exact: true }))
        .toHaveTextContent("Auto-switch account");
      await userEvent.click(
        screen.getByRole("combobox", { name: "Secondary default agent", exact: true }),
      );
      await userEvent.click(page.getByRole("option", { name: "Antigravity", exact: true }));
      const patch = {
        fallbackModelSelection: { instanceId, model: secondarySlug },
        fallbackModelAccountMode: "auto",
      } as const;
      expect(state.updateSettings).toHaveBeenCalledWith(patch);
      state.settings = { ...state.settings, ...patch };
      await screen.rerender(panel());
      await expect
        .element(
          screen.getByRole("combobox", { name: "Secondary default agent account", exact: true }),
        )
        .toHaveTextContent("Auto-switch account");
      await userEvent.click(screen.getByRole("combobox", { name: "Secondary default model" }));
      await expect
        .element(page.getByRole("option", { name: primaryName }))
        .toHaveAttribute("aria-disabled", "true");
      await expect
        .element(page.getByRole("option", { name: secondaryName }))
        .toHaveAttribute("aria-selected", "true");
    },
  );

  it("keeps AddProviderInstanceDialog on the sign-in step when creating navigates to the new instance", async () => {
    await setup();
    await setProviders([provider()]);
    await using screen = await render(panel());

    await userEvent.click(screen.getByRole("button", { name: "Add provider" }).first());
    await expect.element(page.getByRole("button", { name: "Continue to sign-in" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Continue to sign-in" }));

    await vi.waitFor(() =>
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "create",
        instanceId: ProviderInstanceId.make("codex_2"),
        instance: {
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          displayName: "Codex",
          config: { setupMode: "existing" },
        },
      }),
    );

    // The dialog must stay mounted on step 2 (Sign in) instead of remounting back to step 1.
    await expect
      .element(page.getByRole("button", { name: "Continue to sign-in" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
  });

  it("renders GetToken as a peer provider group that can be disabled and selected as default agent", async () => {
    await setup();
    const getTokenCodexId = ProviderInstanceId.make("codex_gettoken");
    const getTokenClaudeId = ProviderInstanceId.make("claudeAgent_gettoken");
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [getTokenCodexId]: {
          driver: ProviderDriverKind.make("codex"),
          displayName: "Codex - GetToken",
          enabled: true,
          config: { apiBaseUrl: "https://api.clawto.link", relayProvider: "gettoken" },
        },
        [getTokenClaudeId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Claude Code - GetToken",
          enabled: true,
          config: { apiBaseUrl: "https://api.clawto.link", relayProvider: "gettoken" },
        },
      },
    };
    await setProviders([
      {
        ...provider(),
        instanceId: codexId,
        driver: ProviderDriverKind.make("codex"),
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
      {
        ...provider(),
        instanceId: getTokenCodexId,
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
        models: [
          {
            slug: "gpt-5.4",
            name: "GPT-5.4",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
      {
        ...provider(),
        instanceId: getTokenClaudeId,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude Code - GetToken",
        auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
        models: [
          {
            slug: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      },
    ]);

    await using screen = await render(panel());

    // No standalone top-level integration banner.
    await expect.element(screen.getByText("One-click Relay")).not.toBeInTheDocument();

    // GetToken renders as its own peer group in the providers list.
    const getTokenGroup = screen.container.querySelector('[data-provider-group="relay:gettoken"]');
    expect(getTokenGroup).not.toBeNull();
    expect(getTokenGroup?.textContent).toContain("GetToken");

    // GetToken is selectable as Default agent.
    await userEvent.click(screen.getByRole("combobox", { name: "Default agent" }));
    await userEvent.click(page.getByRole("option", { name: "GetToken", exact: true }));
    expect(state.updateSettings).toHaveBeenCalledWith({
      defaultModelSelection: { instanceId: getTokenCodexId, model: "gpt-5.4" },
      defaultModelAccountMode: "manual",
    });

    // Updating state to GetToken as default shows Default badge on GetToken and merges both Codex & Claude models.
    state.settings = {
      ...state.settings,
      defaultModelSelection: { instanceId: getTokenCodexId, model: "gpt-5.4" },
      defaultModelAccountMode: "manual",
    };
    await screen.rerender(panel());
    expect(
      screen.container.querySelector('[data-provider-group="relay:gettoken"]')?.textContent,
    ).toContain("Default");
    expect(
      screen.container.querySelector('[data-provider-group="codex"]')?.textContent,
    ).not.toContain("Default");

    state.updateSettings.mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Default model" }));
    await userEvent.click(page.getByRole("option", { name: "Claude Sonnet 4.6" }));
    expect(state.updateSettings).toHaveBeenCalledWith({
      defaultModelSelection: { instanceId: getTokenClaudeId, model: "claude-sonnet-4-6" },
    });

    // GetToken group can be turned off with its group switch.
    state.mutateProviderInstance.mockClear();
    await userEvent.click(screen.getByRole("switch", { name: "Enable all GetToken accounts" }));
    await vi.waitFor(() => {
      expect(state.mutateProviderInstance).toHaveBeenCalledWith(
        {
          operation: "upsert",
          instanceId: getTokenCodexId,
          instance: expect.objectContaining({ enabled: false }),
        },
        {},
      );
      expect(state.mutateProviderInstance).toHaveBeenCalledWith(
        {
          operation: "upsert",
          instanceId: getTokenClaudeId,
          instance: expect.objectContaining({ enabled: false }),
        },
        {},
      );
    });
  });
});
