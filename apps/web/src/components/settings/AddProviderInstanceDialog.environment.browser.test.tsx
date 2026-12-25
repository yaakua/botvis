import {
  EnvironmentId,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  type AcpRegistrySearchAgent,
  type DiscoveredLocalProviderAccount,
  type GetTokenConnectImportResult,
  type GetTokenConnectPollResult,
  type GetTokenConnectStartResult,
  type ProviderImportCodexAccountsResult,
} from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
}));
const settingsHooks = vi.hoisted(() => {
  const state = {
    read: vi.fn(() => ({ providerInstances: {} as Record<string, unknown> })),
    mutate: vi.fn(),
    useMutation: vi.fn(),
    discoveredAccounts: [] as DiscoveredLocalProviderAccount[],
    discover: vi.fn(async () => ({
      _tag: "Success" as const,
      value: { accounts: [] as DiscoveredLocalProviderAccount[] },
    })),
    importCodex: vi.fn(
      async (): Promise<{ _tag: "Success"; value: ProviderImportCodexAccountsResult }> => ({
        _tag: "Success" as const,
        value: {
          total: NonNegativeInt.make(0),
          created: NonNegativeInt.make(0),
          updated: NonNegativeInt.make(0),
          failed: NonNegativeInt.make(0),
          items: [],
        },
      }),
    ),
    refreshProviders: vi.fn(async () => ({ _tag: "Success" as const, value: { providers: [] } })),
    startGetTokenConnect: vi.fn(
      async (): Promise<{ _tag: "Success"; value: GetTokenConnectStartResult }> => ({
        _tag: "Success" as const,
        value: {
          flowId: "gt-flow-1",
          authorizeUrl: "https://gettoken.dev/auth/client-connect?session=sess-1",
          expiresAt: "2099-01-01T00:00:00.000Z",
          pollIntervalMs: NonNegativeInt.make(50),
        },
      }),
    ),
    pollGetTokenConnect: vi.fn(
      async (): Promise<{ _tag: "Success"; value: GetTokenConnectPollResult }> => ({
        _tag: "Success" as const,
        value: {
          status: "approved",
          account: {
            userName: "Yang",
            userEmail: "yang@gettoken.dev",
            gatewayBaseUrl: "https://api.clawto.link",
            apiKeys: [
              {
                id: NonNegativeInt.make(10),
                name: "Codex++",
                masked: "sk-gt••••1234",
                isDefault: true,
              },
            ],
            selectedApiKeyId: NonNegativeInt.make(10),
            codexModels: [
              { slug: "gpt-5.4", name: "GPT-5.4", isDefaultChannel: true, platform: "openai" },
              {
                slug: "fast/gpt-5.4",
                name: "GPT-5.4 · Fast",
                channel: "Fast",
                isDefaultChannel: false,
                platform: "openai",
              },
            ],
            claudeModels: [
              {
                slug: "claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                isDefaultChannel: true,
                platform: "anthropic",
              },
            ],
          },
        },
      }),
    ),
    importGetTokenProviders: vi.fn(
      async (): Promise<{ _tag: "Success"; value: GetTokenConnectImportResult }> => ({
        _tag: "Success" as const,
        value: {
          codexInstanceId: ProviderInstanceId.make("codex_gettoken"),
          claudeInstanceId: ProviderInstanceId.make("claudeAgent_gettoken"),
          codexModelCount: NonNegativeInt.make(2),
          claudeModelCount: NonNegativeInt.make(1),
        },
      }),
    ),
    cancelGetTokenConnect: vi.fn(async () => ({
      _tag: "Success" as const,
      value: { cancelled: true },
    })),
  };
  return state;
});
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: unknown) => {
      if (command === serverEnvironment.importCodexAccounts) {
        return settingsHooks.importCodex;
      }
      if (command === serverEnvironment.refreshProviders) {
        return settingsHooks.refreshProviders;
      }
      if (command === serverEnvironment.startGetTokenConnect) {
        return settingsHooks.startGetTokenConnect;
      }
      if (command === serverEnvironment.pollGetTokenConnect) {
        return settingsHooks.pollGetTokenConnect;
      }
      if (command === serverEnvironment.importGetTokenProviders) {
        return settingsHooks.importGetTokenProviders;
      }
      if (command === serverEnvironment.cancelGetTokenConnect) {
        return settingsHooks.cancelGetTokenConnect;
      }
      if (
        command === serverEnvironment.discoverLocalProviderAccounts &&
        settingsHooks.discoveredAccounts.length > 0
      ) {
        return settingsHooks.discover;
      }
      return actual.useAtomCommand(command as never, options as never);
    }) as typeof actual.useAtomCommand,
  };
});
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (element) => element.textContent?.trim() === label,
  );
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

async function prepareCodexInstance() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(dialog()));
  stack.move();
  return screen;
}

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
  settingsHooks.discoveredAccounts = [];
  settingsHooks.discover.mockReset().mockImplementation(async () => ({
    _tag: "Success" as const,
    value: { accounts: settingsHooks.discoveredAccounts },
  }));
  settingsHooks.importCodex.mockReset().mockResolvedValue({
    _tag: "Success" as const,
    value: {
      total: NonNegativeInt.make(0),
      created: NonNegativeInt.make(0),
      updated: NonNegativeInt.make(0),
      failed: NonNegativeInt.make(0),
      items: [],
    },
  });
  settingsHooks.refreshProviders.mockReset().mockResolvedValue({
    _tag: "Success" as const,
    value: { providers: [] },
  });
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("offers Continue to sign-in for Codex without managed ChatGPT sign-in or manual config", async () => {
    setup();
    await using _screen = await render(dialog());
    expect(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Continue with ChatGPT",
      ),
    ).toBeUndefined();
    expect(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Configure manually",
      ),
    ).toBeUndefined();
    expect(document.body.textContent).not.toContain("We do not recommend managing multiple");
    await click("Continue to sign-in");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_2",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex2",
        config: { setupMode: "existing" },
      },
    });
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/codex_2");
  });

  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await click("Continue to sign-in");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex3",
        config: { setupMode: "existing" },
      },
    });
    expect(signInStep()?.textContent).toContain("remote-device/codex_3");
  });

  it("keeps fx and the ACP Registry under Show more", async () => {
    setup();
    await using _screen = await render(dialog());
    expect(radio("Codex")).toBeDefined();
    expect(radio("fx")).toBeUndefined();
    expect(document.body.textContent).not.toContain("Use Kilo Code");

    await click("Show more");
    button("Use Kilo Code");
    await act(async () => radio("fx")!.click());
    await click("Next");
    await click("Add instance");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "fx",
      instance: { driver: "fx", enabled: true, displayName: "fx" },
    });
  });

  it("awaits an atomic create before advancing straight to sign-in for prepared ACP agents", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use Kilo Code");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("guides Antigravity straight into the in-dialog sign-in step instead of closing prematurely", async () => {
    setup();
    await using _screen = await render(dialog());
    await act(async () => radio("Antigravity")!.click());
    expect(button("Configure manually")).toBeDefined();
    await click("Continue to sign-in");

    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "antigravity",
      instance: {
        driver: "antigravity",
        enabled: true,
        displayName: "Antigravity",
      },
    });
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/antigravity");
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use local command");
    await click("Add instance");
    expect(document.body.textContent).toContain("Executable is required.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-acpRegistry-manual-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Add instance");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_local_acp",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Local ACP",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(signInStep()).toBeNull();
  });

  it("rejects a queued save after the provider grant is revoked", async () => {
    setup();
    await using screen = await prepareCodexInstance();
    const save = button("Continue to sign-in");
    actions.canManageProviders = false;
    // Click before React renders the revoked grant.
    await act(async () => save.click());

    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(actions.toast).not.toHaveBeenCalled();
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    await screen.rerender(dialog());
    expect(button("Continue to sign-in").disabled).toBe(true);
  });

  it("separates local account import from new setup with a single primary footer action", async () => {
    setup();
    const codexDriver = ProviderDriverKind.make("codex");
    settingsHooks.discoveredAccounts = [
      {
        driver: codexDriver,
        homePath: "~/.codex",
        displayPath: "~/.codex",
        isDefaultHome: true,
        suggestedInstanceId: ProviderInstanceId.make("codex"),
        suggestedLabel: "Codex - primary@example.com",
        accountEmail: "primary@example.com",
        alreadyConfigured: true,
        instanceConfig: { driver: codexDriver, enabled: true },
      },
      {
        driver: codexDriver,
        homePath: "~/.codex-work",
        displayPath: "~/.codex-work",
        isDefaultHome: false,
        suggestedInstanceId: ProviderInstanceId.make("codex_work"),
        suggestedLabel: "Codex - work@example.com",
        accountEmail: "work@example.com",
        alreadyConfigured: false,
        instanceConfig: { driver: codexDriver, enabled: true, displayName: "Codex Work" },
      },
      {
        driver: codexDriver,
        homePath: "~/.codex-api",
        displayPath: "~/.codex-api",
        isDefaultHome: false,
        suggestedInstanceId: ProviderInstanceId.make("codex_api"),
        suggestedLabel: "Codex API",
        alreadyConfigured: false,
        instanceConfig: { driver: codexDriver, enabled: true, displayName: "Codex API" },
      },
    ];

    await using _screen = await render(dialog());
    await vi.waitFor(() => {
      expect(button("Import selected").disabled).toBe(true);
    });
    // No competing "Continue with ChatGPT" or "Configure manually" CTA in Import local mode.
    expect(
      [...document.querySelectorAll("button")].some(
        (element) => element.textContent?.trim() === "Configure manually",
      ),
    ).toBe(false);
    // Stepper is hidden during direct local import.
    expect(document.querySelector('[aria-label="Setup progress"]')).toBeNull();

    // Switching to Set up new restores the wizard steps and direct CLI sign-in CTA.
    await click("Set up new");
    expect(document.querySelector('[aria-label="Setup progress"]')).not.toBeNull();
    expect(button("Continue to sign-in")).toBeDefined();
    expect(
      [...document.querySelectorAll("button")].some(
        (element) => element.textContent?.trim() === "Configure manually",
      ),
    ).toBe(false);

    // Switching back to Import local lets the user check one account and import it via the single footer CTA.
    const importTab = [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("Import local"),
    );
    expect(importTab).toBeDefined();
    await act(async () => importTab!.click());
    await userEvent.click(page.getByText("Codex - work@example.com"));
    expect(button("Import selected (1)").disabled).toBe(false);

    await click("Import selected (1)");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_work",
      instance: { driver: codexDriver, enabled: true, displayName: "Codex Work" },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("previews, filters, and imports Codex JSON credentials in batch and shows the summary", async () => {
    setup();
    const codexDriver = ProviderDriverKind.make("codex");
    settingsHooks.read.mockReturnValue({
      providerInstances: {
        codex_alice: {
          driver: codexDriver,
          displayName: "Codex - alice@example.com",
          enabled: true,
        },
      },
    });
    settingsHooks.importCodex.mockResolvedValue({
      _tag: "Success",
      value: {
        total: NonNegativeInt.make(1),
        created: NonNegativeInt.make(1),
        updated: NonNegativeInt.make(0),
        failed: NonNegativeInt.make(0),
        items: [
          {
            status: "created",
            email: "bob@example.com",
            accountId: "acct-bob",
            planType: "team",
            instanceId: ProviderInstanceId.make("codex_bob_example"),
            displayName: "Codex - bob@example.com",
            homePath: "~/.codex-bob-example",
          },
        ],
      },
    });

    await using _screen = await render(dialog());

    // Switch Codex add mode to Import JSON.
    const jsonTab = [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("Import JSON"),
    );
    expect(jsonTab).toBeDefined();
    await act(async () => jsonTab!.click());
    expect(button("Import selected").disabled).toBe(true);

    // Paste a batch with one existing account, one new account, and one invalid entry.
    const futureExp = 4_102_444_800;
    const makeJwt = (payload: Record<string, unknown>) =>
      `${btoa(JSON.stringify({ alg: "RS256" }))}.${btoa(JSON.stringify(payload))}.sig`;
    const batchJson = JSON.stringify({
      accounts: [
        {
          platform: "openai",
          credentials: {
            email: "alice@example.com",
            chatgpt_account_id: "acct-alice",
            plan_type: "pro",
            access_token: makeJwt({ exp: futureExp }),
            refresh_token: "rt-alice",
          },
        },
        {
          platform: "openai",
          credentials: {
            email: "bob@example.com",
            chatgpt_account_id: "acct-bob",
            plan_type: "team",
            access_token: makeJwt({ exp: futureExp }),
            refresh_token: "rt-bob",
          },
        },
        {
          platform: "openai",
          credentials: {
            email: "broken@example.com",
          },
        },
      ],
    });

    const textarea = document.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea).not.toBeNull();
    await userEvent.fill(textarea!, batchJson);

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("alice@example.com");
      expect(document.body.textContent).toContain("bob@example.com");
      expect(document.body.textContent).toContain("Will update");
      expect(document.body.textContent).toContain("1 invalid");
      expect(button("Import selected (2)").disabled).toBe(false);
    });

    // Uncheck alice so only bob is imported.
    await userEvent.click(page.getByText("alice@example.com"));
    expect(button("Import selected (1)").disabled).toBe(false);

    await click("Import selected (1)");

    await vi.waitFor(() => {
      expect(settingsHooks.importCodex).toHaveBeenCalledTimes(1);
    });
    expect(settingsHooks.importCodex).toHaveBeenCalledWith({
      environmentId: remoteEnvironmentId,
      input: {
        accounts: [
          expect.objectContaining({
            email: "bob@example.com",
            accountId: "acct-bob",
            planType: "team",
            refreshToken: "rt-bob",
          }),
        ],
      },
    });
    expect(settingsHooks.refreshProviders).toHaveBeenCalledWith({
      environmentId: remoteEnvironmentId,
      input: { fresh: true },
    });

    // Summary panel shows imported account and Done closes the dialog.
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Import complete");
      expect(document.body.textContent).toContain("codex_bob_example");
      expect(document.body.textContent).toContain("~/.codex-bob-example");
    });

    await click("Done");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("supports selecting multiple Codex JSON files for batch import", async () => {
    setup();
    await using _screen = await render(dialog());

    const jsonTab = [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("Import JSON"),
    );
    expect(jsonTab).toBeDefined();
    await act(async () => jsonTab!.click());

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    expect(fileInput!.multiple).toBe(true);

    const futureExp = 4_102_444_800;
    const makeJwt = (payload: Record<string, unknown>) =>
      `${btoa(JSON.stringify({ alg: "RS256" }))}.${btoa(JSON.stringify(payload))}.sig`;

    const fileA = new File(
      [
        JSON.stringify({
          accounts: [
            {
              credentials: {
                email: "first@example.com",
                chatgpt_account_id: "acct-first",
                plan_type: "team",
                access_token: makeJwt({ exp: futureExp }),
                refresh_token: "rt-first",
              },
            },
          ],
        }),
      ],
      "first.json",
      { type: "application/json" },
    );
    const fileB = new File(
      [
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: {
            id_token: makeJwt({
              email: "second@example.com",
              "https://api.openai.com/auth": {
                chatgpt_account_id: "acct-second",
                chatgpt_plan_type: "pro",
              },
            }),
            access_token: makeJwt({ exp: futureExp }),
            refresh_token: "rt-second",
          },
        }),
      ],
      "second-auth.json",
      { type: "application/json" },
    );

    await userEvent.upload(fileInput!, [fileA, fileB]);

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("first.json");
      expect(document.body.textContent).toContain("second-auth.json");
      expect(document.body.textContent).toContain("first@example.com");
      expect(document.body.textContent).toContain("second@example.com");
      expect(button("Import selected (2)").disabled).toBe(false);
    });
  });

  it("lets users manually configure a custom API key and base URL for Codex and Claude without official sign-in", async () => {
    setup();
    await using _screen = await render(dialog());

    // Codex -> API key tab
    const apiKeyTab = [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("API key"),
    );
    expect(apiKeyTab).toBeDefined();
    await act(async () => apiKeyTab!.click());
    expect(button("Add instance").disabled).toBe(true);

    await type("#custom-api-name-codex", "GetToken Codex");
    await type("#custom-api-base-url-codex", "http://127.0.0.1:57331/v1");
    await type("#custom-api-key-codex", "sk-codex-relay-123");
    expect(button("Add instance").disabled).toBe(false);

    await click("Add instance");
    await vi.waitFor(() => {
      expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    });
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_gettoken_codex",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "GetToken Codex",
        config: {
          setupMode: "existing",
          apiBaseUrl: "http://127.0.0.1:57331/v1",
        },
        environment: [{ name: "OPENAI_API_KEY", value: "sk-codex-relay-123", sensitive: true }],
      },
    });
    expect(signInStep()).toBeNull();
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("lets users manually configure a custom API key and base URL for Claude", async () => {
    setup();
    await using _screen = await render(dialog());

    const claudeRadio = radio("Claude");
    expect(claudeRadio).toBeDefined();
    await act(async () => claudeRadio!.click());

    const apiKeyTab = [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.includes("API key"),
    );
    expect(apiKeyTab).toBeDefined();
    await act(async () => apiKeyTab!.click());

    await type("#custom-api-name-claudeAgent", "GetToken Claude");
    await type("#custom-api-base-url-claudeAgent", "http://127.0.0.1:57331");
    await type("#custom-api-key-claudeAgent", "sk-claude-relay-456");

    await click("Add instance");
    await vi.waitFor(() => {
      expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    });
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "claudeAgent_gettoken_claude",
      instance: {
        driver: "claudeAgent",
        enabled: true,
        displayName: "GetToken Claude",
        config: {
          apiBaseUrl: "http://127.0.0.1:57331",
        },
        environment: [
          { name: "ANTHROPIC_AUTH_TOKEN", value: "sk-claude-relay-456", sensitive: true },
        ],
      },
    });
    expect(signInStep()).toBeNull();
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("lets users sign in to GetToken under Third-party relays and import Codex and Claude Code", async () => {
    setup();
    settingsHooks.startGetTokenConnect.mockClear();
    settingsHooks.pollGetTokenConnect.mockClear();
    settingsHooks.importGetTokenProviders.mockClear();
    const onCreated = vi.fn();

    const remoteEnvironmentId = EnvironmentId.make("remote-device");

    await using _screen = await render(
      <AddProviderInstanceDialog
        open
        environmentId={remoteEnvironmentId}
        environmentLabel="Remote Box"
        onOpenChange={actions.onOpenChange}
        onCreated={onCreated}
      />,
    );

    const getTokenCard = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (element) => element.textContent?.includes("GetToken"),
    );
    expect(getTokenCard).toBeDefined();
    await act(async () => getTokenCard!.click());

    await click("Sign in with GetToken");
    await vi.waitFor(() => {
      expect(settingsHooks.startGetTokenConnect).toHaveBeenCalledTimes(1);
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("yang@gettoken.dev");
      expect(document.body.textContent).toContain("gpt-5.4");
      expect(document.body.textContent).toContain("fast/gpt-5.4");
      expect(document.body.textContent).toContain("claude-sonnet-4-6");
    });

    await click("Import providers");
    await vi.waitFor(() => {
      expect(settingsHooks.importGetTokenProviders).toHaveBeenCalledWith({
        environmentId: remoteEnvironmentId,
        input: {
          flowId: "gt-flow-1",
          apiKeyId: 10,
          importCodex: true,
          importClaude: true,
          codexDisplayName: "GetToken",
          claudeDisplayName: "GetToken",
        },
      });
    });
    expect(onCreated).toHaveBeenCalledWith("codex_gettoken", "codex");
    expect(onCreated).toHaveBeenCalledWith("claudeAgent_gettoken", "claudeAgent");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });
});
