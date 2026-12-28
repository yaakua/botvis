import {
  AuthOrchestrationReadScope,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  type GetTokenBalance,
  type GetTokenChannelStats,
  type ModelSelection,
} from "@t3tools/contracts";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import {
  __resetBotvisAccountBalanceStoreForTests,
  BOTVIS_ACCOUNT_STATE_PATH,
  BOTVIS_ACCOUNT_WALLET_REFRESH_PATH,
} from "../../state/botvisAccountBalance";
import { serverEnvironment } from "../../state/server";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { __resetGetTokenChannelStatsCacheForTests } from "./GetTokenMonitor";
import { ProviderModelPicker } from "./ProviderModelPicker";

const getTokenMocks = vi.hoisted(() => ({
  balance: null as
    | null
    | (() => Promise<{ readonly _tag: "Success"; readonly value: GetTokenBalance | null }>),
  channelStats: null as
    | null
    | ((input: {
        readonly instanceId: ProviderInstanceId;
        readonly forceRefresh?: boolean;
      }) => Promise<{ readonly _tag: "Success"; readonly value: GetTokenChannelStats | null }>),
  refreshProviders: null as
    | null
    | ((req: {
        readonly environmentId: EnvironmentId;
        readonly input: Record<string, unknown>;
      }) => Promise<{ readonly _tag: "Success"; readonly value: { readonly providers: [] } }>),
}));

vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: unknown) => {
      if (command === serverEnvironment.getTokenBalance) {
        return async (...args: unknown[]) => {
          if (getTokenMocks.balance) return await getTokenMocks.balance();
          return await (
            actual.useAtomCommand(command as never, options as never) as (
              ...a: unknown[]
            ) => Promise<unknown>
          )(...args);
        };
      }
      if (command === serverEnvironment.getTokenChannelStats) {
        return async (req: {
          readonly input: {
            readonly instanceId: ProviderInstanceId;
            readonly forceRefresh?: boolean;
          };
        }) => {
          if (getTokenMocks.channelStats) return await getTokenMocks.channelStats(req.input);
          return { _tag: "Success" as const, value: null };
        };
      }
      if (command === serverEnvironment.refreshProviders) {
        return async (req: {
          readonly environmentId: EnvironmentId;
          readonly input: Record<string, unknown>;
        }) => {
          if (getTokenMocks.refreshProviders) return await getTokenMocks.refreshProviders(req);
          return await (
            actual.useAtomCommand(command as never, options as never) as (
              ...a: unknown[]
            ) => Promise<unknown>
          )(req);
        };
      }
      return actual.useAtomCommand(command as never, options as never);
    }) as typeof actual.useAtomCommand,
  };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (id, scope) => id !== null && scope === AuthOrchestrationReadScope,
}));

it("keeps each registry image when adding a model from another ACP agent", async () => {
  const icons = [
    "https://cdn.agentclientprotocol.com/registry/icons/picker-explicit.svg",
    "https://cdn.agentclientprotocol.com/registry/v1/latest/picker-by-id.svg",
  ];
  const cache = await caches.open("t3-acp-registry-icons-v1");
  await using _cachedIcons = {
    async [Symbol.asyncDispose]() {
      await Promise.all(icons.map((url) => cache.delete(url)));
    },
  };
  for (const [index, url] of icons.entries()) {
    await cache.put(
      url,
      new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${11 + index * 6}" height="10"><path d="M0 0h10v10H0z"/></svg>`,
        { headers: { "content-type": "image/svg+xml" } },
      ),
    );
  }
  const entries = deriveProviderInstanceEntries(
    ["First", "Second"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: `${name} agent`,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  ).map((entry, index) => ({
    ...entry,
    ...(index === 0 ? { acpRegistryIconUrl: icons[0] } : { acpRegistryAgentId: "picker-by-id" }),
  }));
  const first = { instanceId: entries[0]!.instanceId, model: "first" };
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function Picker() {
    const [selection, setSelection] = useState<ReadonlyArray<ModelSelection>>([first]);
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={first.instanceId}
        model={first.model}
        {...(selection.length > 1 ? { selectedModels: selection } : {})}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        onToggleModel={(instanceId, model) => setSelection([...selection, { instanceId, model }])}
        onInstanceModelChange={(instanceId, model) => setSelection([{ instanceId, model }])}
      />
    );
  }

  await using screen = await render(<Picker />);
  const imageWidths = () =>
    Array.from(
      screen.container.querySelectorAll<HTMLImageElement>("[data-chat-provider-model-picker] img"),
      (image) => image.naturalWidth,
    );
  await vi.waitFor(() => expect(imageWidths()).toEqual([11]));
  await screen.getByRole("button", { name: "First model", exact: true }).click();
  await page.getByRole("button", { name: "Second agent", exact: true }).click();
  await userEvent.keyboard("{Shift>}");
  try {
    await page.getByRole("option", { name: /Second model/ }).click();
  } finally {
    await userEvent.keyboard("{/Shift}");
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(imageWidths()).toEqual([11, 17]));
});

it("keeps a docked picker open after a pick and hands focus to that model's effort", async () => {
  const instanceId = ProviderInstanceId.make("codex");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      [
        { slug: "original", name: "Original model" },
        { slug: "second", name: "Second model" },
        { slug: "plain", name: "Plain model" },
      ],
    ],
  ]);
  // The last level is the selected one; "plain" has no effort to pick.
  const levels: Record<string, ReadonlyArray<string>> = {
    original: ["Low", "High"],
    second: ["Medium"],
    plain: [],
  };

  using _settings = vi.spyOn(serverEnvironment, "settingsValueAtom").mockReturnValue(
    Atom.make({
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: { instanceId, model: "second" },
    }),
  );

  function Picker() {
    const [model, setModel] = useState("original");
    return (
      <ProviderModelPicker
        environmentId={EnvironmentId.make("env-picker-default")}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
        effortColumn={(levels[model] ?? []).map((level, index, all) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={index === all.length - 1}
            data-effort-row
            data-effort-level
          >
            {level}
          </button>
        ))}
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("radio", { name: "High" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(search).toHaveFocus();

  await page.getByRole("button", { name: /Default model.*Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();

  await page.getByRole("option", { name: /Plain model/ }).click();
  await page.getByRole("option", { name: /Second model/ }).click();
  await expect.element(page.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("lists a model reported twice by one provider once, with contiguous jump shortcuts", async () => {
  const instanceId = ProviderInstanceId.make("claude");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map([
    [
      instanceId,
      ["a", "b", "c", "c", "d", "d"].map((slug) => ({
        slug,
        name: `Model ${slug.toUpperCase()}`,
      })),
    ],
  ]);
  const keybindings = compileResolvedKeybindingsConfig(
    ([1, 2, 3, 4, 5, 6] as const).map((index) => ({
      key: `mod+${index}`,
      command: `modelPicker.jump.${index}` as const,
      when: "modelPickerOpen",
    })),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model="a"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      keybindings={keybindings}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /Model A/ })).toBeVisible();
  await vi.waitFor(() =>
    expect(
      page
        .getByRole("option")
        .elements()
        .map((row) => [
          row.textContent?.match(/Model [A-Z]/)?.[0],
          row.querySelector("kbd")?.textContent?.slice(-1),
        ]),
    ).toEqual([
      ["Model A", "1"],
      ["Model B", "2"],
      ["Model C", "3"],
      ["Model D", "4"],
    ]),
  );
});

it.each([true, false])(
  "opens on the active provider with another provider favorited (enabled=%s)",
  async (enabled) => {
    const entries = deriveProviderInstanceEntries(
      ["Codex", "Claude"].map((name) => ({
        instanceId: ProviderInstanceId.make(name.toLowerCase()),
        driver: ProviderDriverKind.make(name.toLowerCase()),
        enabled: name === "Codex" || enabled,
        installed: true,
        version: null,
        status: "ready" as const,
        auth: { status: "authenticated" as const },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [
          ...Array.from({ length: name === "Codex" ? 30 : 0 }, (_, index) => ({
            slug: `other-${index}`,
            name: `Alternative ${index}`,
            isCustom: false,
            capabilities: {},
          })),
          { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
        ],
        slashCommands: [],
        skills: [],
      })),
    );
    const [codex, claude] = entries;
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      favorites: [{ provider: claude!.instanceId, model: "claude" }],
    });
    using _settings = {
      [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
    };

    await using screen = await render(
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={codex!.instanceId}
        model="codex"
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={() => {}}
      />,
    );
    await screen.getByRole("button", { name: "Choose model" }).click();
    await expect.element(page.getByRole("option", { name: /Codex model/ })).toBeInViewport();
  },
);

it("keeps the touch keyboard down while choosing a provider", async () => {
  const entries = deriveProviderInstanceEntries(
    ["Codex", "Claude"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make(name.toLowerCase()),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: name.toLowerCase(), name: `${name} model`, isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [codex] = entries;
  const matchMedia = window.matchMedia.bind(window);
  using _touch = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === "(pointer: coarse)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as MediaQueryList)
      : matchMedia(query),
  );

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex!.instanceId}
      model="codex"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  const popup = search.element().closest('[data-slot="popover-popup"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(popup));

  await page.getByRole("button", { name: /^Claude/ }).click();
  await expect.element(page.getByRole("option", { name: /Claude model/ })).toBeVisible();
  await expect.element(search).not.toHaveFocus();
});

it("groups multiple accounts of one provider under one sidebar icon and switches accounts in place", async () => {
  const codexPrimary = ProviderInstanceId.make("codex");
  const codexBackup = ProviderInstanceId.make("codex_backup");
  const claude = ProviderInstanceId.make("claudeAgent");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexPrimary,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - alpha@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "alpha@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: codexBackup,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - beta@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "beta@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: claude,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "claude@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "claude-opus", name: "Claude Opus", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function DockedPicker() {
    const [active, setActive] = useState<{ instanceId: ProviderInstanceId; model: string }>({
      instanceId: codexPrimary,
      model: "gpt-5.4",
    });
    return (
      <>
        <output aria-label="Active instance">{active.instanceId}</output>
        <ProviderModelPicker
          environmentId={EnvironmentId.make("env:test")}
          activeInstanceId={active.instanceId}
          model={active.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={options}
          triggerAriaLabel="Choose model"
          effortColumn={<div />}
          onToggleModel={vi.fn()}
          onInstanceModelChange={(instanceId, model) => setActive({ instanceId, model })}
        />
      </>
    );
  }

  await using screen = await render(<DockedPicker />);
  await screen.getByRole("button", { name: "Choose model" }).click();

  // Two Codex accounts collapse into a single Codex icon alongside Favorites and Claude.
  const providerButtons = document.querySelectorAll(
    "[data-model-picker-sidebar] [data-model-picker-provider] button",
  );
  expect(providerButtons.length).toBe(3);
  await expect
    .element(page.getByRole("button", { name: "Model setup", exact: true }))
    .toBeVisible();

  const accountTrigger = page.getByRole("button", { name: "Switch account for Codex" });
  await expect.element(accountTrigger.getByText("alpha@example.com")).toBeVisible();
  await accountTrigger.click();

  await page.getByRole("option", { name: /beta@example\.com/ }).click();
  await expect.element(accountTrigger.getByText("beta@example.com")).toBeVisible();
  await expect
    .element(screen.getByRole("status", { name: "Active instance" }))
    .toHaveTextContent("codex_backup");

  // A single account keeps its status row even before the first quota snapshot arrives.
  await page.getByRole("button", { name: "Claude", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /Claude Opus/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Refresh quota" })).toBeEnabled();
  await expect.element(page.getByText("claude@example.com")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Switch account/ }))
    .not.toBeInTheDocument();

  await page.getByRole("button", { name: "Model setup", exact: true }).click();
  await vi.waitFor(() => {
    expect(document.querySelector("[data-model-picker-content]")).toBeNull();
  });
});

it("explicitly distinguishes auto-switch account from a pinned account on the picker trigger", async () => {
  const codexPrimary = ProviderInstanceId.make("codex");
  const codexBackup = ProviderInstanceId.make("codex_backup");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexPrimary,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - alpha@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "alpha@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-6.3-astra", name: "6.3 Astra", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: codexBackup,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - beta@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "beta@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-6.3-astra", name: "6.3 Astra", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  function ControlledAccountPicker() {
    const [selection, setSelection] = useState<{
      instanceId: ProviderInstanceId;
      model: string;
      accountMode: "auto" | "manual";
    }>({
      instanceId: codexPrimary,
      model: "gpt-6.3-astra",
      accountMode: "auto",
    });

    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        accountSelectionMode={selection.accountMode}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        effortColumn={<div />}
        onToggleModel={vi.fn()}
        onAccountSelectionModeChange={(mode, instanceId, model) =>
          setSelection({ instanceId, model, accountMode: mode })
        }
        onInstanceModelChange={(instanceId, model, mode) =>
          setSelection({
            instanceId,
            model,
            accountMode: mode ?? selection.accountMode,
          })
        }
      />
    );
  }

  await using screen = await render(<ControlledAccountPicker />);
  const trigger = screen.container.querySelector<HTMLButtonElement>(
    "[data-chat-provider-model-picker]",
  )!;
  await expect
    .element(
      screen.container.querySelector<HTMLElement>('[data-model-picker-account-badge="auto"]')!,
    )
    .toHaveTextContent("Auto-switch account");

  await userEvent.click(trigger);
  await page.getByRole("button", { name: "Switch account for Codex" }).click();
  await page.getByRole("option", { name: /beta@example\.com/ }).click();

  await vi.waitFor(() => {
    const manualBadge = screen.container.querySelector(
      '[data-model-picker-account-badge="manual"]',
    );
    expect(manualBadge?.textContent).toBe("beta@example.com");
  });

  await page.getByRole("button", { name: "Switch account for Codex" }).click();
  await page.getByRole("option", { name: /Auto-switch account/ }).click();

  await vi.waitFor(() => {
    const autoBadge = screen.container.querySelector('[data-model-picker-account-badge="auto"]');
    expect(autoBadge?.textContent).toBe("Auto-switch account");
  });
});

it("auto-switches Antigravity account by the selected model pool when picking Claude from a Claude-exhausted account", async () => {
  const geminiHealthyId = ProviderInstanceId.make("antigravity_gemini");
  const claudeHealthyId = ProviderInstanceId.make("antigravity_claude");
  const models = [
    {
      slug: "gemini-4-neon",
      name: "Gemini 4 Neon",
      isDefault: true,
      isCustom: false,
      capabilities: {},
    },
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: {} },
  ];
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: geminiHealthyId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity - gemini@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "gemini@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 10 },
          { id: "3p-5h", kind: "session", label: "Claude & GPT · 5-hour", usedPercent: 100 },
        ],
      },
    },
    {
      instanceId: claudeHealthyId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity - claude@example.com",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "claude@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models,
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          { id: "gemini-weekly", kind: "weekly", label: "Gemini · Weekly", usedPercent: 100 },
          { id: "3p-5h", kind: "session", label: "Claude & GPT · 5-hour", usedPercent: 0 },
        ],
      },
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
  const onInstanceModelChange = vi.fn();

  function AutoAntigravityPicker() {
    const [selection, setSelection] = useState({
      instanceId: geminiHealthyId,
      model: "gemini-4-neon",
    });
    return (
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        accountSelectionMode="auto"
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        effortColumn={<div />}
        onAccountSelectionModeChange={(_mode, instanceId, model) =>
          setSelection({ instanceId, model })
        }
        onInstanceModelChange={(instanceId, model, mode) => {
          onInstanceModelChange(instanceId, model, mode);
          setSelection({ instanceId, model });
        }}
      />
    );
  }

  await using screen = await render(<AutoAntigravityPicker />);
  await userEvent.click(
    screen.container.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")!,
  );
  const accountButton = page.getByRole("button", { name: "Switch account for Antigravity" });
  await expect.element(accountButton.getByText("gemini@example.com")).toBeVisible();

  await page.getByRole("option", { name: /Claude Opus 5\.5/ }).click();
  expect(onInstanceModelChange).toHaveBeenCalledWith(claudeHealthyId, "claude-opus-5-5", "auto");
  await expect.element(accountButton.getByText("claude@example.com")).toBeVisible();
});

it("displays and refreshes user credits on the Botvis default agent header", async () => {
  __resetBotvisAccountBalanceStoreForTests();
  const envId = EnvironmentId.make("env-botvis-credits");
  let refreshCalls = 0;
  using _fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
      return new Response(
        JSON.stringify({
          account: {
            connected: true,
            authType: "desktop_oauth",
            user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
            wallet: { balanceCredits: 1200, frozenCredits: 0, spentTodayCredits: 35 },
            rechargeUrl: "https://botvis.dev/credits",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith(BOTVIS_ACCOUNT_WALLET_REFRESH_PATH)) {
      refreshCalls += 1;
      return new Response(
        JSON.stringify({
          account: {
            connected: true,
            authType: "desktop_oauth",
            user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
            wallet: {
              balanceCredits: refreshCalls === 1 ? 1185 : 1140,
              frozenCredits: 0,
              spentTodayCredits: 50,
            },
            rechargeUrl: "https://botvis.dev/credits",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  });

  const botvisCodexId = ProviderInstanceId.make("codex_botvis_official");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: botvisCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  await using screen = await render(
    <ProviderModelPicker
      environmentId={envId}
      activeInstanceId={botvisCodexId}
      model="gpt-5.4"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      onInstanceModelChange={vi.fn()}
    />,
  );

  await userEvent.click(
    screen.container.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")!,
  );

  await vi.waitFor(() => {
    expect(document.querySelector('[data-model-picker-relay-header="botvis"]')).not.toBeNull();
  });
  await expect.element(page.getByText("Available credits")).toBeVisible();
  await expect.element(page.getByText("1,185")).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Refresh credits" }));
  await expect.element(page.getByText("1,140")).toBeVisible();
});

it("keeps credits bar visible with retry when Botvis account state fails and hides wildcard or image models", async () => {
  __resetBotvisAccountBalanceStoreForTests();
  const envId = EnvironmentId.make("env-botvis-credits-fail");
  let stateCalls = 0;
  using _fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
      stateCalls += 1;
      if (stateCalls === 1) {
        return new Response("unauthorized", { status: 401 });
      }
      return new Response(
        JSON.stringify({
          account: {
            connected: true,
            authType: "desktop_oauth",
            user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
            wallet: { balanceCredits: 880, frozenCredits: 0, spentTodayCredits: 0 },
            rechargeUrl: "https://botvis.dev/credits",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  });

  const botvisCodexId = ProviderInstanceId.make("codex_botvis_official");
  const botvisClaudeId = ProviderInstanceId.make("claudeAgent_botvis_official");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: botvisCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", isCustom: false, capabilities: {} },
        { slug: "gpt-image-2.6-flare", name: "GPT Image 2.6", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: botvisClaudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Code - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: {} },
        { slug: "glm-*", name: "glm-*", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  await using screen = await render(
    <ProviderModelPicker
      environmentId={envId}
      activeInstanceId={botvisCodexId}
      model="gpt-6.3-astra"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      onInstanceModelChange={vi.fn()}
    />,
  );

  await userEvent.click(
    screen.container.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")!,
  );

  await expect.element(page.getByText("Available credits")).toBeVisible();
  await expect.element(page.getByText("Unavailable")).toBeVisible();
  await expect.element(page.getByRole("option", { name: /glm-\*/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: /GPT Image 2\.6/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /GLM/ })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Refresh credits" }));
  await expect.element(page.getByText("880")).toBeVisible();
});

it("filters each relay independently and jumps within the deduplicated family", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 720);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const entries = deriveProviderInstanceEntries(
    [
      { id: "codex_botvis", models: ["gpt-6", "claude-sonnet"] },
      { id: "claudeAgent_botvis", models: ["claude-sonnet", "claude-opus"] },
      {
        id: "codex_gettoken",
        models: ["china/glm-5.4", "global/hy4flash", "china/hy4flash"],
      },
      {
        id: "claudeAgent_gettoken",
        models: ["claude-opus"],
      },
    ].map(({ id, models }) => ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id.startsWith("codex") ? "codex" : "claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: {} })),
      slashCommands: [],
      skills: [],
    })),
  );
  const select = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={entries[0]!.instanceId}
      model="gpt-6"
      effortColumn={<div />}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      keybindings={compileResolvedKeybindingsConfig([
        { key: "mod+1", command: "modelPicker.jump.1", when: "modelPickerOpen" },
      ])}
      onInstanceModelChange={select}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("button", { name: /All\s*3/ })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("button", { name: "Botvis", exact: true })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await expect.element(search).toHaveFocus();
  await page.getByRole("button", { name: /Claude\s*2/ }).click();
  await expect.element(search).toHaveFocus();
  await expect.element(page.getByRole("option", { name: /gpt-6/ })).not.toBeInTheDocument();
  await search.fill("opus");
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  await search.clear();
  await page.getByRole("button", { name: "GetToken", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /glm-5/ })).toBeVisible();
  await page.viewport(390, 760);
  const family = page.getByRole("combobox", { name: "Model family" });
  await family.selectOptions("tencent");
  await vi.waitFor(() => {
    const picker = family.element().closest("[data-model-picker-content]")!;
    expect(picker.getBoundingClientRect().width).toBeGreaterThan(340);
  });
  await expect.element(page.getByRole("option", { name: /glm-5/ })).not.toBeInTheDocument();
  await page.viewport(1024, 720);
  await expect
    .element(page.getByRole("button", { name: /Hunyuan/ }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Botvis", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: /Claude\s*2/ }))
    .toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "GetToken", exact: true }).click();
  await expect.element(page.getByRole("button", { name: /Hunyuan\s*1/ })).toBeVisible();
  await search.fill("hy4");
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  const toggle = page.getByRole("button", { name: /Model channel.*hy4flash/i });
  await toggle.click();
  await expect.element(page.getByRole("option", { name: /china/i })).toBeVisible();
  await toggle.click();
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  await userEvent.keyboard(
    navigator.platform.startsWith("Mac") ? "{Meta>}1{/Meta}" : "{Control>}1{/Control}",
  );
  await vi.waitFor(() =>
    expect(select).toHaveBeenCalledWith(entries[2]!.instanceId, "global/hy4flash", undefined),
  );
});

it("shows 30-minute call monitoring only on GetToken, displays channel stats inline, and sorts by health", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };

  __resetGetTokenChannelStatsCacheForTests();
  const envId = EnvironmentId.make("env-gettoken-monitor");
  const allowAtom = Atom.make(true);
  using _balancePerm = vi
    .spyOn(serverEnvironment.getTokenBalance, "permissionAtom")
    .mockReturnValue(allowAtom);
  using _statsPerm = vi
    .spyOn(serverEnvironment.getTokenChannelStats, "permissionAtom")
    .mockReturnValue(allowAtom);

  const make30Bins = (okPerMin: number, failLast: number, ttftMs: number) =>
    Array.from({ length: 30 }, (_, index) => ({
      success: NonNegativeInt.make(okPerMin),
      failure: NonNegativeInt.make(index === 29 ? failLast : 0),
      ttftMsSum: okPerMin * ttftMs,
      ttftSamples: NonNegativeInt.make(okPerMin),
    }));

  const generatedAt = "2026-12-24T08:00:00Z";
  getTokenMocks.balance = async () => ({
    _tag: "Success" as const,
    value: { kind: "remaining", remaining: 26.2 },
  });
  getTokenMocks.channelStats = async () => ({
    _tag: "Success" as const,
    value: {
      generatedAt,
      windowStart: "2026-12-24T07:30:00Z",
      windowEnd: generatedAt,
      windowSeconds: NonNegativeInt.make(1800),
      bucketSeconds: NonNegativeInt.make(60),
      maxAgeSeconds: NonNegativeInt.make(180),
      source: "channel_monitor",
      items: [
        {
          model: "gpt-6.3-astra",
          routeKey: "main",
          routedModel: "main/gpt-6.3-astra",
          attribution: "exact",
          bins: make30Bins(2, 1, 920),
          success: NonNegativeInt.make(60),
          failure: NonNegativeInt.make(1),
          successRate: 60 / 61,
          avgTtftMs: 920,
          ttftSamples: NonNegativeInt.make(60),
        },
        {
          model: "gpt-6.3-astra",
          routeKey: "fast",
          routedModel: "fast/gpt-6.3-astra",
          attribution: "exact",
          bins: make30Bins(4, 0, 410),
          success: NonNegativeInt.make(120),
          failure: NonNegativeInt.make(0),
          successRate: 1,
          avgTtftMs: 410,
          ttftSamples: NonNegativeInt.make(120),
        },
        {
          model: "gpt-6.2-sol",
          routeKey: "main",
          routedModel: "main/gpt-6.2-sol",
          attribution: "exact",
          bins: make30Bins(3, 0, 620),
          success: NonNegativeInt.make(90),
          failure: NonNegativeInt.make(0),
          successRate: 1,
          avgTtftMs: 620,
          ttftSamples: NonNegativeInt.make(90),
        },
      ],
    },
  });
  using _resetMocks = {
    [Symbol.dispose]: () => {
      getTokenMocks.balance = null;
      getTokenMocks.channelStats = null;
      __resetGetTokenChannelStatsCacheForTests();
    },
  };

  const botvisId = ProviderInstanceId.make("codex_botvis");
  const getTokenId = ProviderInstanceId.make("codex_gettoken");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: botvisId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Botvis",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [{ slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: getTokenId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - GetToken",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://api.clawto.link/v1" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        {
          slug: "gpt-6.3-astra",
          name: "GPT-6.3-Astra",
          vendor: "openai",
          channelRouteKey: "main",
          channelLabel: "Official Direct",
          rateMultiplier: 1,
          isCustom: true,
          capabilities: {},
        },
        {
          slug: "fast/gpt-6.3-astra",
          name: "GPT-6.3-Astra · Fast Line",
          vendor: "openai",
          channelRouteKey: "fast",
          channelBaseModel: "gpt-6.3-astra",
          channelLabel: "Fast Line",
          rateMultiplier: 0.65,
          isCustom: true,
          capabilities: {},
        },
        {
          slug: "gpt-6.2-sol",
          name: "GPT-6.2-Sol",
          vendor: "openai",
          channelRouteKey: "main",
          channelLabel: "Official Direct",
          rateMultiplier: 1,
          isCustom: true,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
  const onSelect = vi.fn();

  function Picker() {
    const [active, setActive] = useState({
      instanceId: botvisId,
      model: "gpt-6.3-astra",
    });
    return (
      <ProviderModelPicker
        environmentId={envId}
        activeInstanceId={active.instanceId}
        model={active.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(instanceId, model) => {
          onSelect(instanceId, model);
          setActive({ instanceId, model });
        }}
      />
    );
  }

  await using screen = await render(<Picker />);
  await screen.getByRole("button", { name: "Choose model" }).click();

  // Botvis official tab must NOT show GetToken monitoring badges.
  await expect.element(page.getByRole("option", { name: /GPT-6\.3-Astra/ })).toBeVisible();
  expect(document.querySelector("[data-gettoken-monitor-badges]")).toBeNull();

  // Switch to GetToken tab: monitoring badges and TTFT appear inline without any floating detail popover.
  await page.getByRole("button", { name: "GetToken", exact: true }).click();
  await vi.waitFor(() => {
    expect(document.querySelectorAll("[data-gettoken-monitor-badges]").length).toBe(2);
  });
  await expect.element(page.getByText("98.4%")).toBeVisible();
  await expect.element(page.getByText("920ms")).toBeVisible();

  // Sort by Health puts the 100% GPT-6.2-Sol model ahead of 98.4% GPT-6.3-Astra.
  await page.getByRole("button", { name: "Sort by 30-minute success rate first" }).click();
  await vi.waitFor(() => {
    const names = page
      .getByRole("listbox")
      .getByRole("option")
      .elements()
      .map((el) => el.textContent ?? "");
    expect(names[0]).toContain("GPT-6.2-Sol");
    expect(names[1]).toContain("GPT-6.3-Astra");
  });

  // Expanding channels shows per-channel monitoring inline, and clicking a channel selects it directly.
  await page.getByRole("button", { name: /Model channel.*GPT-6\.3-Astra/ }).click();
  await expect.element(page.getByText("410ms")).toBeVisible();
  await page.getByRole("option", { name: /Fast Line/ }).click();
  await vi.waitFor(() => {
    expect(onSelect).toHaveBeenCalledWith(getTokenId, "fast/gpt-6.3-astra");
  });
});

it("scopes model search to the selected agent while keeping cross-agent search on Favorites", async () => {
  const codexC2 = ProviderInstanceId.make("codex_c2");
  const codexC3 = ProviderInstanceId.make("codex_c3");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const botvisCodexId = ProviderInstanceId.make("codex_botvis");
  const getTokenCodexId = ProviderInstanceId.make("codex_gettoken");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: codexC2,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - C2",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "c2@example.com" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        { slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isCustom: false, capabilities: {} },
        { slug: "gpt-6.2-astra", name: "GPT-6.2-Astra", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: codexC3,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - C3",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "c3@example.com" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        { slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isCustom: false, capabilities: {} },
        { slug: "gpt-6.2-astra", name: "GPT-6.2-Astra", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: claudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "claude@example.com" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        { slug: "claude-opus", name: "Claude Opus", isCustom: false, capabilities: {} },
        { slug: "claude-astra", name: "Claude Astra Helper", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: botvisCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Botvis",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        { slug: "gpt-6.3-astra", name: "GPT-6.3-Astra", isCustom: false, capabilities: {} },
        { slug: "claude-sonnet", name: "Claude Sonnet", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: getTokenCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - GetToken",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://api.clawto.link/v1" },
      checkedAt: "2026-12-24T08:00:00Z",
      models: [
        {
          slug: "fast/gpt-6.3-astra",
          name: "GPT-6.3-Astra · Fast Line",
          channelRouteKey: "fast",
          channelBaseModel: "gpt-6.3-astra",
          channelLabel: "Fast Line",
          isCustom: true,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codexC2}
      model="gpt-6.3-astra"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={vi.fn()}
    />,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("astra");

  const modelOptions = page.getByRole("listbox").getByRole("option");

  // Searching while on Codex (C2) must stay scoped to Codex C2 only: no C3 duplicates, no Claude, no Botvis.
  await vi.waitFor(() => expect(modelOptions.elements()).toHaveLength(2));
  expect(document.querySelector("[data-model-picker-sidebar]")).not.toBeNull();
  expect(document.querySelector("[data-model-picker-account-switcher]")).not.toBeNull();
  expect(document.querySelector("[data-model-source-label]")).toBeNull();
  await expect
    .element(modelOptions.filter({ hasText: "Claude Astra Helper" }))
    .not.toBeInTheDocument();

  // Switching to Botvis and searching stays scoped to Botvis and keeps its header and sidebar visible.
  await page.getByRole("button", { name: "Botvis", exact: true }).click();
  await search.fill("astra");
  await vi.waitFor(() => expect(modelOptions.elements()).toHaveLength(1));
  expect(document.querySelector("[data-model-picker-sidebar]")).not.toBeNull();
  expect(document.querySelector('[data-model-picker-relay-header="botvis"]')).not.toBeNull();
  expect(document.querySelector("[data-model-source-label]")).toBeNull();

  // Switching to Favorites allows searching across all agents and shows agent/provider/channel subtitles under each model.
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await search.fill("astra");
  await vi.waitFor(() => expect(modelOptions.elements()).toHaveLength(7));
  expect(document.querySelector("[data-model-picker-sidebar]")).not.toBeNull();
  const sourceLabels = Array.from(
    document.querySelectorAll("[data-model-source-label]"),
    (element) => element.textContent,
  );
  expect(sourceLabels).toContain("Codex · C2");
  expect(sourceLabels).toContain("Codex · C3");
  expect(sourceLabels).toContain("Botvis · Codex");
  expect(sourceLabels).toContain("GetToken · Codex · Fast Line");
  expect(sourceLabels).toContain("Claude");

  // Cross-agent global search also matches by channel / provider name.
  await search.fill("fast astra");
  await vi.waitFor(() => expect(modelOptions.elements()).toHaveLength(1));
  await expect
    .element(page.getByText("GetToken · Codex · Fast Line", { exact: true }))
    .toBeVisible();
});

it("defaults non-Claude GetToken models to Codex even when channel metadata reports anthropic", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 620);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const screenshotDir = import.meta.env.VITE_GETTOKEN_PICKER_SCREENSHOT_DIR as string | undefined;
  const getTokenClaudeId = ProviderInstanceId.make("claudeAgent_gettoken");
  const getTokenCodexId = ProviderInstanceId.make("codex_gettoken");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: getTokenClaudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude Code - GetToken",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
      checkedAt: "2026-12-25T06:00:00Z",
      models: [
        {
          slug: "claude-fable-5",
          name: "Claude Fable 5",
          vendor: "anthropic",
          channelLabel: "稳定渠道",
          channelRouteKey: "stable",
          rateMultiplier: 2.4,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          vendor: "anthropic",
          channelLabel: "稳定渠道",
          channelRouteKey: "stable",
          rateMultiplier: 2.4,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "deepseek-v4.1-flash",
          name: "deepseek-v4.1-flash",
          vendor: "anthropic",
          channelLabel: "国模特惠",
          channelRouteKey: "guomo",
          rateMultiplier: 0.17,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "custom-relay-model",
          name: "custom-relay-model",
          vendor: "anthropic",
          channelLabel: "默认渠道",
          channelRouteKey: "default",
          rateMultiplier: 1.0,
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: getTokenCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - GetToken",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
      checkedAt: "2026-12-25T06:00:00Z",
      models: [
        {
          slug: "deepseek-v4.1-flash",
          name: "deepseek-v4.1-flash",
          vendor: "anthropic",
          channelLabel: "国模特惠",
          channelRouteKey: "guomo",
          rateMultiplier: 0.17,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "backup/deepseek-v4.1-flash",
          name: "deepseek-v4.1-flash · 备用渠道",
          vendor: "openai",
          channelLabel: "备用渠道",
          channelRouteKey: "backup",
          channelBaseModel: "deepseek-v4.1-flash",
          rateMultiplier: 0.5,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "gemini-4-carbon",
          name: "Gemini 4 Carbon",
          vendor: "anthropic",
          channelLabel: "默认渠道",
          channelRouteKey: "default",
          rateMultiplier: 1.3,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "fast/gemini-4-carbon",
          name: "Gemini 4 Carbon · 高速渠道",
          vendor: "google",
          channelLabel: "高速渠道",
          channelRouteKey: "fast",
          channelBaseModel: "gemini-4-carbon",
          rateMultiplier: 1.5,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "custom-relay-model",
          name: "custom-relay-model",
          vendor: "anthropic",
          channelLabel: "默认渠道",
          channelRouteKey: "default",
          rateMultiplier: 1.0,
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);

  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={getTokenClaudeId}
      model="claude-opus-5-5"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();

  const claudeOption = page.getByRole("option", { name: /Claude Opus 5\.5/ });
  const deepseekOption = page.getByRole("option", { name: /deepseek-v4\.1-flash/ });
  const geminiOption = page.getByRole("option", { name: /Gemini 4 Carbon/ });
  const customOption = page.getByRole("option", { name: /custom-relay-model/ });

  await expect.element(claudeOption).toBeVisible();
  expect(
    claudeOption
      .element()
      .querySelector("[data-model-execution-agent]")
      ?.getAttribute("data-model-execution-agent"),
  ).toBe("claudeAgent");
  expect(
    deepseekOption
      .element()
      .querySelector("[data-model-execution-agent]")
      ?.getAttribute("data-model-execution-agent"),
  ).toBe("codex");
  expect(
    geminiOption
      .element()
      .querySelector("[data-model-execution-agent]")
      ?.getAttribute("data-model-execution-agent"),
  ).toBe("codex");
  expect(
    customOption
      .element()
      .querySelector("[data-model-execution-agent]")
      ?.getAttribute("data-model-execution-agent"),
  ).toBe("codex");

  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/gettoken-codex-default-picker.png`,
      element: page.getByRole("listbox").element().closest("[data-model-picker-content]")!,
      animations: "disabled",
    });
  }

  await deepseekOption.click();
  await vi.waitFor(() => {
    expect(onSelect).toHaveBeenCalledWith(getTokenCodexId, "deepseek-v4.1-flash", undefined);
  });
});

it("hides upstream channel source in Botvis model speed tooltips and source labels", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(960, 520);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const botvisCodexId = ProviderInstanceId.make("codex_botvis_official");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: botvisCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com/v1" },
      checkedAt: "2026-12-25T08:00:00Z",
      models: [
        {
          slug: "deepseek-v4.1-flash",
          name: "DeepSeek-V4.1-Flash（编码主力·峰谷）",
          vendor: "deepseek",
          channelLabel: "tencent_tokenhub",
          rateMultiplier: 0.0195,
          rateDescription: "0.02×",
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "gpt-6.3-astra",
          name: "GPT-6.3-Astra",
          vendor: "openai",
          channelLabel: "apimart",
          rateMultiplier: 1,
          rateDescription: "1×",
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={botvisCodexId}
      model="deepseek-v4.1-flash"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={vi.fn()}
    />,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();

  const deepseekOption = page.getByRole("option", { name: /DeepSeek-V4\.1-Flash/ });
  await expect.element(deepseekOption).toBeVisible();
  const speedBadge = deepseekOption.element().querySelector("[data-model-consumption-speed]");
  expect(speedBadge?.textContent).toBe("0.02×");
  const ariaLabel = speedBadge?.getAttribute("aria-label") ?? "";
  expect(ariaLabel).toContain("0.02×");
  expect(ariaLabel).not.toContain("tencent_tokenhub");
  expect(ariaLabel).not.toContain("Channel:");
  expect(ariaLabel).not.toContain("线路");

  const screenshotDir = import.meta.env.VITE_BOTVIS_PICKER_SCREENSHOT_DIR as string | undefined;
  if (screenshotDir && speedBadge instanceof HTMLElement) {
    await userEvent.hover(speedBadge);
    await expect.element(page.getByText(/Consumption speed 0\.02×/)).toBeVisible();
    await page.screenshot({
      path: `${screenshotDir}/botvis-model-picker-tooltip.png`,
      animations: "disabled",
    });
  }
});

it("shows single-channel Botvis route label and refreshes Botvis relay models on header button click", async () => {
  __resetBotvisAccountBalanceStoreForTests();
  const envId = EnvironmentId.make("env-botvis-refresh-and-route");
  const refreshCalls: Array<{
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, unknown>;
  }> = [];
  getTokenMocks.refreshProviders = async (req) => {
    refreshCalls.push(req);
    return { _tag: "Success", value: { providers: [] } };
  };
  using _resetRefreshMock = {
    [Symbol.dispose]: () => {
      getTokenMocks.refreshProviders = null;
    },
  };
  using _fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith(BOTVIS_ACCOUNT_STATE_PATH)) {
      return new Response(
        JSON.stringify({
          account: {
            connected: true,
            authType: "desktop_oauth",
            user: { id: "usr_1", name: "YangKui", email: "yk@botvis.dev", avatarUrl: null },
            wallet: { balanceCredits: 500, frozenCredits: 0, spentTodayCredits: 0 },
            rechargeUrl: "https://botvis.dev/credits",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  });

  const botvisCodexId = ProviderInstanceId.make("codex_botvis_official");
  const botvisClaudeId = ProviderInstanceId.make("claudeAgent_botvis_official");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: botvisCodexId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com/v1" },
      checkedAt: "2026-12-28T00:00:00Z",
      models: [
        {
          slug: "deepseek-v4.1-flash",
          name: "DeepSeek-V4.1-Flash",
          vendor: "deepseek",
          rateMultiplier: 0.25,
          rateDescription: "0.25×",
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: botvisClaudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude - Botvis 官方默认",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://tokenapi.youidian.com/v1" },
      checkedAt: "2026-12-28T00:00:00Z",
      models: [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          vendor: "anthropic",
          channelLabel: "经济线",
          channelRouteKey: "default",
          channelBaseModel: "claude-opus-5-5",
          isDefaultChannel: true,
          rateMultiplier: 0.75,
          rateDescription: "0.75×",
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "stable/claude-opus-5-5",
          name: "Claude Opus 5.5",
          vendor: "anthropic",
          channelLabel: "高稳线",
          channelRouteKey: "stable",
          channelBaseModel: "claude-opus-5-5",
          rateMultiplier: 7.48,
          rateDescription: "7.48×",
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "claude-opus-5-6",
          name: "Claude Opus 5.6",
          vendor: "anthropic",
          channelLabel: "高稳线",
          channelRouteKey: "stable",
          channelBaseModel: "claude-opus-5-6",
          rateMultiplier: 7.48,
          rateDescription: "7.48×",
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

  await using screen = await render(
    <ProviderModelPicker
      environmentId={envId}
      activeInstanceId={botvisClaudeId}
      model="claude-opus-5-6"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      onInstanceModelChange={vi.fn()}
    />,
  );

  await userEvent.click(
    screen.container.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]")!,
  );

  await vi.waitFor(() => {
    expect(document.querySelector('[data-model-picker-relay-header="botvis"]')).not.toBeNull();
  });

  // Single-channel model with explicit route metadata displays its channel label statically
  const opus56Option = page.getByRole("option", { name: /Claude Opus 5\.6/ });
  await expect.element(opus56Option).toBeVisible();
  expect(
    opus56Option.element().querySelector("[data-model-route-label]")?.textContent?.trim(),
  ).toBe("· 高稳线");
  expect(opus56Option.element().querySelector("button[aria-expanded]")).toBeNull();

  // Multi-channel model keeps its clickable channel switcher
  const opus55Option = page.getByRole("option", { name: /Claude Opus 5\.5/ });
  await expect.element(opus55Option).toBeVisible();
  expect(opus55Option.element().querySelector("button[aria-expanded]")?.textContent?.trim()).toBe(
    "经济线",
  );

  // Plain model without route metadata renders no channel label
  const deepseekOption = page.getByRole("option", { name: /DeepSeek-V4\.1-Flash/ });
  await expect.element(deepseekOption).toBeVisible();
  expect(deepseekOption.element().querySelector("[data-model-route-label]")).toBeNull();

  // Clicking the header refresh models button triggers refreshModels for both Botvis instances
  const refreshModelsButton = page.getByRole("button", { name: "Refresh models" });
  await expect.element(refreshModelsButton).toBeVisible();

  const screenshotDir = import.meta.env.VITE_BOTVIS_PICKER_SCREENSHOT_DIR as string | undefined;
  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/botvis-model-picker-refresh-and-route.png`,
      animations: "disabled",
    });
  }

  await userEvent.click(refreshModelsButton);

  await vi.waitFor(() => {
    const modelRefreshCalls = refreshCalls.filter((call) => call.input.refreshModels === true);
    expect(modelRefreshCalls).toHaveLength(2);
    expect(modelRefreshCalls.map((call) => call.input.instanceId).toSorted()).toEqual(
      [botvisClaudeId, botvisCodexId].toSorted(),
    );
  });
});

it("shows all model families and Default route badge for single-backend GetToken just like Botvis", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 620);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const getTokenClaudeId = ProviderInstanceId.make("claudeAgent");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: getTokenClaudeId,
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint: "https://api.clawto.link" },
      checkedAt: "2026-12-28T06:00:00Z",
      models: [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          vendor: "anthropic",
          channelLabel: "稳定渠道",
          channelRouteKey: "claude-stable",
          isDefaultChannel: true,
          rateMultiplier: 2.4,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "claude-base/claude-opus-5-5",
          name: "Claude Opus 5.5 · 特惠渠道",
          vendor: "anthropic",
          channelLabel: "特惠渠道",
          channelRouteKey: "claude-base",
          channelBaseModel: "claude-opus-5-5",
          rateMultiplier: 0.3,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "gpt-6.3-astra",
          name: "GPT-6.3-Astra",
          vendor: "openai",
          channelLabel: "默认渠道",
          channelRouteKey: "default",
          isDefaultChannel: true,
          rateMultiplier: 0.5,
          isCustom: false,
          capabilities: {},
        },
        {
          slug: "deepseek-v4.1-flash",
          name: "DeepSeek-V4.1-Flash",
          vendor: "deepseek",
          channelLabel: "国模特惠",
          channelRouteKey: "guomo",
          isDefaultChannel: true,
          rateMultiplier: 0.17,
          isCustom: false,
          capabilities: {},
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);

  const onSelect = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={getTokenClaudeId}
      model="claude-opus-5-5"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={onSelect}
    />,
  );

  await screen.getByRole("button", { name: "Choose model" }).click();

  // Family filter sidebar appears on the left just like Botvis.
  const familyToolbar = document.querySelector("[data-model-families]");
  expect(familyToolbar).not.toBeNull();
  expect(familyToolbar?.textContent).toContain("GPT");
  expect(familyToolbar?.textContent).toContain("Claude");
  expect(familyToolbar?.textContent).toContain("DeepSeek");

  // All 3 models across vendors remain selectable even with only claudeAgent enabled.
  const opusOption = page.getByRole("option", { name: /Claude Opus 5\.5/ });
  const gptOption = page.getByRole("option", { name: /GPT-6\.3-Astra/ });
  const deepseekOption = page.getByRole("option", { name: /DeepSeek-V4\.1-Flash/ });
  await expect.element(opusOption).toBeVisible();
  await expect.element(gptOption).toBeVisible();
  await expect.element(deepseekOption).toBeVisible();

  // Expanding multi-channel GetToken model shows the default channel first with Default badge.
  const expandButton = opusOption
    .element()
    .querySelector<HTMLButtonElement>("button[aria-expanded]");
  expect(expandButton).not.toBeNull();
  await userEvent.click(expandButton!);

  await vi.waitFor(() => {
    expect(document.body.textContent).toContain("特惠渠道");
    expect(document.body.textContent).toContain("Default");
  });

  const screenshotDir = import.meta.env.VITE_GETTOKEN_PICKER_SCREENSHOT_DIR as string | undefined;
  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/gettoken-unified-picker.png`,
      element: page.getByRole("listbox").element().closest("[data-model-picker-content]")!,
      animations: "disabled",
    });
  }
});
