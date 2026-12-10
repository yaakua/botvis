import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { groupModelPickerInstances } from "./modelPickerGroups";

const mockState = vi.hoisted(() => ({
  autoSwitch: true,
  canWriteSettings: true,
  canReadOrchestration: true,
  updateSettings: vi.fn(),
  refreshProviders: vi.fn<
    (input: {
      environmentId: EnvironmentId;
      input: { instanceId: ProviderInstanceId };
    }) => Promise<void>
  >(async () => {}),
}));

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentAutoSwitchAccounts: () => mockState.autoSwitch,
  useEnvironmentProviderInstances: () => ({}),
  useUpdateEnvironmentSettings: () => mockState.updateSettings,
}));

vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_envId: unknown, scope: string) =>
    scope === "settings:write" ? mockState.canWriteSettings : mockState.canReadOrchestration,
}));

vi.mock("../../state/server", () => ({
  serverEnvironment: {
    refreshProviders: "refreshProviders",
  },
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mockState.refreshProviders,
}));

import { ModelPickerAccountSwitcher } from "./ModelPickerAccountSwitcher";

const ENV_ID = EnvironmentId.make("env:test");

function makeGroup() {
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
      auth: {
        status: "authenticated",
        email: "alpha@example.com",
        label: "ChatGPT Plus Subscription",
      },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 100,
            windowDurationMins: 300,
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "7d",
            usedPercent: 40,
            windowDurationMins: 10080,
          },
        ],
      },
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
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "5h",
            usedPercent: 12,
            windowDurationMins: 300,
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "7d",
            usedPercent: 25,
            windowDurationMins: 10080,
          },
        ],
      },
    },
  ]);
  return {
    codexPrimary,
    codexBackup,
    group: groupModelPickerInstances(entries)[0]!,
  };
}

it("shows Auto as a selectable option and distinguishes auto mode from a pinned account", async () => {
  mockState.autoSwitch = true;
  mockState.canWriteSettings = true;
  mockState.updateSettings.mockReset();

  const { codexPrimary, codexBackup, group } = makeGroup();
  const onSelectAccount = vi.fn();

  await using screen = await render(
    <ModelPickerAccountSwitcher
      environmentId={ENV_ID}
      group={group}
      selectedInstanceId={codexPrimary}
      onSelectAccount={onSelectAccount}
    />,
  );

  const trigger = screen.getByRole("button", { name: "Switch account for Codex" });
  await expect.element(trigger).toHaveAttribute("data-account-selection-mode", "auto");
  await expect.element(trigger.getByText("Auto")).toBeVisible();
  await expect.element(trigger.getByText("alpha@example.com")).toBeVisible();

  await trigger.click();
  const autoOption = page.getByRole("option", { name: /Auto-switch account/ });
  const alphaOption = page.getByRole("option", { name: /alpha@example\.com/ });
  const betaOption = page.getByRole("option", { name: /beta@example\.com/ });

  await expect.element(autoOption).toHaveAttribute("aria-selected", "true");
  await expect.element(alphaOption).toHaveAttribute("aria-selected", "false");
  await expect.element(alphaOption.getByText("Active")).toBeVisible();
  await expect.element(betaOption).toHaveAttribute("aria-selected", "false");

  // Selecting a specific account pins it and turns auto-switch off.
  await betaOption.click();
  expect(mockState.updateSettings).toHaveBeenCalledWith({ autoSwitchProviderAccounts: false });
  expect(onSelectAccount).toHaveBeenCalledWith(codexBackup);

  mockState.autoSwitch = false;
  mockState.updateSettings.mockReset();
  const onSelectAccountAfterPin = vi.fn();

  await screen.rerender(
    <ModelPickerAccountSwitcher
      environmentId={ENV_ID}
      group={group}
      selectedInstanceId={codexPrimary}
      onSelectAccount={onSelectAccountAfterPin}
    />,
  );

  await expect.element(trigger).toHaveAttribute("data-account-selection-mode", "manual");
  await trigger.click();
  await expect
    .element(page.getByRole("option", { name: /Auto-switch account/ }))
    .toHaveAttribute("aria-selected", "false");
  await expect
    .element(page.getByRole("option", { name: /alpha@example\.com/ }))
    .toHaveAttribute("aria-selected", "true");

  // Re-enabling Auto from an exhausted account immediately switches to the healthy sibling.
  await page.getByRole("option", { name: /Auto-switch account/ }).click();
  expect(mockState.updateSettings).toHaveBeenCalledWith({ autoSwitchProviderAccounts: true });
  expect(onSelectAccountAfterPin).toHaveBeenCalledWith(codexBackup);
});

it("shows 5h and 7d remaining quota windows and refreshes all enabled accounts on demand", async () => {
  mockState.autoSwitch = true;
  mockState.canWriteSettings = true;
  mockState.canReadOrchestration = true;
  mockState.refreshProviders.mockReset();
  mockState.refreshProviders.mockResolvedValue(undefined);

  const { codexPrimary, codexBackup, group } = makeGroup();

  await using screen = await render(
    <ModelPickerAccountSwitcher
      environmentId={ENV_ID}
      group={group}
      selectedInstanceId={codexPrimary}
      onSelectAccount={vi.fn()}
    />,
  );

  // Header shows remaining percentages for both 5h (0%) and 7d (60%).
  const trigger = screen.getByRole("button", { name: "Switch account for Codex" });
  await expect.element(trigger.getByText("5h 0%")).toBeVisible();
  await expect.element(trigger.getByText("7d 60%")).toBeVisible();

  // Header refresh icon refreshes both accounts in the provider group.
  await screen.getByRole("button", { name: "Refresh quota" }).click();
  await vi.waitFor(() => {
    expect(mockState.refreshProviders).toHaveBeenCalledTimes(2);
  });
  expect(mockState.refreshProviders).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { instanceId: codexPrimary },
  });
  expect(mockState.refreshProviders).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { instanceId: codexBackup },
  });

  // Dropdown shows 5h on the right, 7d below the account (without redundant subscription label), and a Refresh quota button that keeps the menu open.
  mockState.refreshProviders.mockClear();
  await trigger.click();
  const alphaOption = page.getByRole("option", { name: /alpha@example\.com/ });
  const betaOption = page.getByRole("option", { name: /beta@example\.com/ });
  await expect.element(alphaOption.getByText("Plus")).toBeVisible();
  await expect.element(alphaOption.getByText("5h 0%")).toBeVisible();
  await expect.element(alphaOption.getByText("7d 60%")).toBeVisible();
  await expect.element(alphaOption.getByText("ChatGPT Plus Subscription")).not.toBeInTheDocument();
  await expect.element(betaOption.getByText("5h 88%")).toBeVisible();
  await expect.element(betaOption.getByText("7d 75%")).toBeVisible();

  const menuRefreshButton = page
    .getByRole("listbox", { name: "Accounts for Codex" })
    .getByRole("button", { name: "Refresh quota" });
  await menuRefreshButton.click();
  await vi.waitFor(() => {
    expect(mockState.refreshProviders).toHaveBeenCalledTimes(2);
  });
  // Menu stays open so users can observe updated quotas live.
  await expect.element(page.getByRole("listbox", { name: "Accounts for Codex" })).toBeVisible();
});

it("shows 5h/7d remaining quota and refresh button for a single-account provider", async () => {
  mockState.canReadOrchestration = true;
  mockState.refreshProviders.mockReset();
  mockState.refreshProviders.mockResolvedValue(undefined);

  const agyId = ProviderInstanceId.make("antigravity");
  const entries = deriveProviderInstanceEntries([
    {
      instanceId: agyId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", email: "user@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gemini-3", name: "Gemini 3", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 4,
            windowDurationMins: 300,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT (shared) · Weekly",
            usedPercent: 30,
            windowDurationMins: 10080,
          },
        ],
      },
    },
  ]);
  const singleGroup = groupModelPickerInstances(entries)[0]!;

  await using screen = await render(
    <ModelPickerAccountSwitcher
      environmentId={ENV_ID}
      group={singleGroup}
      selectedInstanceId={agyId}
      onSelectAccount={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("user@example.com")).toBeVisible();
  await expect.element(screen.getByText("5h 96%")).toBeVisible();
  await expect.element(screen.getByText("7d 70%")).toBeVisible();
  await screen.getByRole("button", { name: "Refresh quota" }).click();
  await vi.waitFor(() => {
    expect(mockState.refreshProviders).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { instanceId: agyId },
    });
  });
});
