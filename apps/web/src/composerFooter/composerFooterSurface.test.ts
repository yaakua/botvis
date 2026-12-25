import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { gtFallback } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../providerInstances";
import { composerModelPickerLabel, composerModelPickerParts } from "./composerFooterSurface";

const instanceId = ProviderInstanceId.make("opencode");
const glm = "opencode/glm-5.3-flash-free";

function label(input: {
  readonly statusPending?: boolean;
  readonly options: ReadonlyArray<{ slug: string; name: string; isUnavailable?: boolean }>;
}) {
  const snapshot: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("opencode"),
    enabled: true,
    installed: true,
    version: "1.19.3",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-22T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...(input.statusPending ? { statusPending: true } : {}),
  };
  const entry: ProviderInstanceEntry = {
    instanceId,
    driverKind: snapshot.driver,
    displayName: "OpenCode",
    enabled: true,
    installed: true,
    status: snapshot.status,
    isDefault: true,
    isAvailable: true,
    snapshot,
    models: [],
  };
  return composerModelPickerLabel(
    {
      activeInstanceId: instanceId,
      model: glm,
      instanceEntries: [entry],
      modelOptionsByInstance: new Map([
        [instanceId, input.options.map((option) => ({ ...option, isCustom: false }))],
      ]),
    },
    gtFallback,
  );
}

describe("composerModelPickerLabel", () => {
  it("names only the provider while its first check has not listed the saved model", () => {
    expect(label({ statusPending: true, options: [] })).toBe("OpenCode");
    expect(
      label({ statusPending: true, options: [{ slug: glm, name: glm, isUnavailable: true }] }),
    ).toBe("OpenCode");
  });

  it("shows the model once listed, and an unlisted one as unavailable after the check", () => {
    expect(label({ options: [{ slug: glm, name: "GLM-5.3-Flash Free" }] })).toBe(
      "OpenCode · GLM-5.3-Flash Free",
    );
    expect(label({ options: [{ slug: glm, name: glm, isUnavailable: true }] })).toBe(
      `OpenCode · ${glm} (Unavailable)`,
    );
  });
});

describe("composerModelPickerParts", () => {
  it("splits provider account suffixes while preserving plain providers", () => {
    const agId = ProviderInstanceId.make("antigravity_work");
    const agSnapshot: ServerProvider = {
      instanceId: agId,
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity - dichtlulla@gmail.com",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "dichtlulla@gmail.com" },
      checkedAt: "2026-10-22T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const agEntry: ProviderInstanceEntry = {
      instanceId: agId,
      driverKind: agSnapshot.driver,
      displayName: "Antigravity - dichtlulla@gmail.com",
      enabled: true,
      installed: true,
      status: agSnapshot.status,
      isDefault: false,
      isAvailable: true,
      snapshot: agSnapshot,
      models: [],
    };
    expect(
      composerModelPickerParts(
        {
          activeInstanceId: agId,
          model: "gemini-4-neon",
          instanceEntries: [agEntry],
          modelOptionsByInstance: new Map([
            [agId, [{ slug: "gemini-4-neon", name: "4 Neon", isCustom: false }]],
          ]),
        },
        gtFallback,
      ),
    ).toEqual({
      providerLabel: "Antigravity",
      accountLabel: "dichtlulla@gmail.com",
      modelLabel: "4 Neon",
      fullText: "Antigravity - dichtlulla@gmail.com · 4 Neon",
    });

    const ocSnapshot: ServerProvider = {
      instanceId,
      driver: ProviderDriverKind.make("opencode"),
      enabled: true,
      installed: true,
      version: "1.19.3",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-22T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const ocEntry: ProviderInstanceEntry = {
      instanceId,
      driverKind: ocSnapshot.driver,
      displayName: "OpenCode",
      enabled: true,
      installed: true,
      status: ocSnapshot.status,
      isDefault: true,
      isAvailable: true,
      snapshot: ocSnapshot,
      models: [],
    };
    expect(
      composerModelPickerParts(
        {
          activeInstanceId: instanceId,
          model: glm,
          instanceEntries: [ocEntry],
          modelOptionsByInstance: new Map([
            [instanceId, [{ slug: glm, name: "GLM-5.3-Flash Free", isCustom: false }]],
          ]),
        },
        gtFallback,
      ),
    ).toEqual({
      providerLabel: "OpenCode",
      accountLabel: null,
      modelLabel: "GLM-5.3-Flash Free",
      fullText: "OpenCode · GLM-5.3-Flash Free",
    });

    const codexApiId = ProviderInstanceId.make("codex_api_gettoken");
    const codexApiSnapshot: ServerProvider = {
      instanceId: codexApiId,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex API (.codex-gettoken)",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-22T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const codexApiEntry: ProviderInstanceEntry = {
      instanceId: codexApiId,
      driverKind: codexApiSnapshot.driver,
      displayName: "Codex API (.codex-gettoken)",
      enabled: true,
      installed: true,
      status: codexApiSnapshot.status,
      isDefault: false,
      isAvailable: true,
      snapshot: codexApiSnapshot,
      models: [],
    };
    expect(
      composerModelPickerParts(
        {
          activeInstanceId: codexApiId,
          model: "china/deepseek-v3",
          instanceEntries: [codexApiEntry],
          modelOptionsByInstance: new Map([
            [
              codexApiId,
              [{ slug: "china/deepseek-v3", name: "china/deepseek-v3", isCustom: false }],
            ],
          ]),
        },
        gtFallback,
      ),
    ).toEqual({
      providerLabel: "Codex",
      accountLabel: "API (.codex-gettoken)",
      modelLabel: "china/deepseek-v3",
      fullText: "Codex API (.codex-gettoken) · china/deepseek-v3",
    });

    const codex4Id = ProviderInstanceId.make("codex_4");
    const codex4Snapshot: ServerProvider = {
      instanceId: codex4Id,
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex4",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated", email: "sniff_sea8g@icloud.com" },
      checkedAt: "2026-10-22T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const codex4Entry: ProviderInstanceEntry = {
      instanceId: codex4Id,
      driverKind: codex4Snapshot.driver,
      displayName: "Codex4",
      enabled: true,
      installed: true,
      status: codex4Snapshot.status,
      isDefault: false,
      isAvailable: true,
      snapshot: codex4Snapshot,
      models: [],
    };
    expect(
      composerModelPickerParts(
        {
          activeInstanceId: codex4Id,
          model: "gpt-5.4",
          instanceEntries: [codex4Entry],
          modelOptionsByInstance: new Map([
            [codex4Id, [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }]],
          ]),
        },
        gtFallback,
      ),
    ).toEqual({
      providerLabel: "Codex",
      accountLabel: "sniff_sea8g@icloud.com",
      modelLabel: "GPT-5.4",
      fullText: "Codex4 · GPT-5.4",
    });

    // Legacy spaced numbered names ("Codex 4") without email fall back cleanly to "Codex4" without duplicating provider.
    const codexSpacedEntry: ProviderInstanceEntry = {
      ...codex4Entry,
      displayName: "Codex 4",
      snapshot: { ...codex4Snapshot, displayName: "Codex 4", auth: { status: "authenticated" } },
    };
    expect(
      composerModelPickerParts(
        {
          activeInstanceId: codex4Id,
          model: "gpt-5.4",
          instanceEntries: [codexSpacedEntry],
          modelOptionsByInstance: new Map([
            [codex4Id, [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false }]],
          ]),
        },
        gtFallback,
      ),
    ).toEqual({
      providerLabel: "Codex",
      accountLabel: "Codex4",
      modelLabel: "GPT-5.4",
      fullText: "Codex 4 · GPT-5.4",
    });
  });
});
