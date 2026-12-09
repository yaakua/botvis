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
  updateSettings: vi.fn(),
}));

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentAutoSwitchAccounts: () => mockState.autoSwitch,
  useEnvironmentProviderInstances: () => ({}),
  useUpdateEnvironmentSettings: () => mockState.updateSettings,
}));

vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => mockState.canWriteSettings,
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
      auth: { status: "authenticated", email: "alpha@example.com" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 100 }],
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
        windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 12 }],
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
