import {
  ProviderDriverKind,
  ProviderInstanceId,
  type DiscoveredLocalProviderAccount,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveAcpRegistryWizardNavigation,
  resolveWizardNavigation,
} from "./AddProviderInstanceDialog.logic";
import {
  computeInitialSelectedLocalAccountKeys,
  discoveredLocalAccountKey,
  sortDiscoveredLocalAccounts,
} from "./DiscoveredLocalAccountsSection";

describe("resolveWizardNavigation", () => {
  it("clamps navigation within the available step bounds", () => {
    expect(resolveWizardNavigation(0, 1, 2)).toEqual({ kind: "navigate", step: 1 });
    expect(resolveWizardNavigation(0, 5, 2)).toEqual({ kind: "navigate", step: 1 });
    expect(resolveWizardNavigation(1, -1, 2)).toEqual({ kind: "navigate", step: 0 });
  });
});

describe("ACP Registry wizard", () => {
  it("requires a prepared result or valid manual configuration before Sign in", () => {
    expect(
      resolveAcpRegistryWizardNavigation(0, 1, {
        selectionError: "Select an ACP or configure one manually.",
      }),
    ).toEqual({
      kind: "blocked",
      step: 0,
      error: "Select an ACP or configure one manually.",
    });

    expect(
      resolveAcpRegistryWizardNavigation(0, 1, {
        selectionError: null,
      }),
    ).toEqual({ kind: "navigate", step: 1 });
  });
});

function makeLocalAccount(overrides: {
  homePath: string;
  alreadyConfigured?: boolean;
  isDefaultHome?: boolean;
  driver?: ProviderDriverKind;
}): DiscoveredLocalProviderAccount {
  const driver = overrides.driver ?? ProviderDriverKind.make("codex");
  return {
    driver,
    homePath: overrides.homePath,
    displayPath: overrides.homePath,
    isDefaultHome: overrides.isDefaultHome ?? false,
    suggestedInstanceId: ProviderInstanceId.make("codex_local"),
    suggestedLabel: "Codex Local",
    alreadyConfigured: overrides.alreadyConfigured ?? false,
    instanceConfig: { driver, enabled: true },
  };
}

describe("local account selection and sorting for AddProviderInstanceDialog", () => {
  it("single-only mode auto-selects a single ready account or the default home when none are configured", () => {
    const singleReady = [makeLocalAccount({ homePath: "~/.codex" })];
    expect(computeInitialSelectedLocalAccountKeys(singleReady, "single-only")).toEqual(
      new Set([discoveredLocalAccountKey(singleReady[0]!)]),
    );

    const multipleReady = [
      makeLocalAccount({ homePath: "~/.codex-1" }),
      makeLocalAccount({ homePath: "~/.codex-2" }),
    ];
    expect(computeInitialSelectedLocalAccountKeys(multipleReady, "single-only")).toEqual(new Set());

    const defaultHomeWithSibling = [
      makeLocalAccount({ homePath: "~/.gemini", isDefaultHome: true }),
      makeLocalAccount({ homePath: "~/.upcomputer/providers/antigravity/1", isDefaultHome: false }),
    ];
    expect(computeInitialSelectedLocalAccountKeys(defaultHomeWithSibling, "single-only")).toEqual(
      new Set([discoveredLocalAccountKey(defaultHomeWithSibling[0]!)]),
    );

    const oneAlreadyConfigured = [
      makeLocalAccount({ homePath: "~/.codex", alreadyConfigured: true }),
      makeLocalAccount({ homePath: "~/.codex-2", alreadyConfigured: false }),
    ];
    expect(computeInitialSelectedLocalAccountKeys(oneAlreadyConfigured, "single-only")).toEqual(
      new Set(),
    );
  });

  it("sorts ready accounts before already-configured accounts", () => {
    const configured = makeLocalAccount({ homePath: "~/.codex", alreadyConfigured: true });
    const readyA = makeLocalAccount({ homePath: "~/.codex-a", alreadyConfigured: false });
    const readyB = makeLocalAccount({ homePath: "~/.codex-b", alreadyConfigured: false });
    expect(sortDiscoveredLocalAccounts([configured, readyA, readyB])).toEqual([
      readyA,
      readyB,
      configured,
    ]);
  });
});
