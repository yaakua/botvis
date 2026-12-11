import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceEntry } from "~/providerInstances";
import {
  applySchedulePermissionToExecutorOverride,
  executorSpecToSchedulePermission,
  executorSpecToSelection,
  extractEffortLabel,
  hostModelSelectionToSelection,
  resolveScheduleExecutorDisplay,
  selectionToExecutorOverride,
  selectionToHostModelSelection,
} from "./scheduleExecutor.logic.ts";

function makeEntry(
  instanceId: string,
  driverKind: string,
  displayName: string,
  models: Array<{
    slug: string;
    name: string;
    capabilities?: {
      optionDescriptors?: Array<{
        id: string;
        type: "select";
        label: string;
        role?: "reasoning";
        options: Array<{ id: string; label: string; isDefault?: boolean }>;
      }>;
    };
  }>,
): ProviderInstanceEntry {
  return {
    instanceId,
    driverKind,
    displayName,
    models,
  } as unknown as ProviderInstanceEntry;
}

describe("scheduleExecutor logic", () => {
  const entries: ReadonlyArray<ProviderInstanceEntry> = [
    makeEntry("codex-main", "codex", "Codex", [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              type: "select",
              label: "Effort",
              role: "reasoning",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
    ]),
    makeEntry("claude-main", "claudeAgent", "Claude", [
      {
        slug: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              type: "select",
              label: "Effort",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "max", label: "Max" },
              ],
            },
          ],
        },
      },
    ]),
  ];

  it("converts executorOverride to selection and back while preserving non-model fields", () => {
    const previous = {
      roleHint: "auditor",
      permissionMode: "read_only" as const,
      provider: "codex",
      instanceId: "codex-main",
      model: "gpt-5.4",
      modelOptions: [{ id: "reasoningEffort", value: "high" }],
    };

    const sel = executorSpecToSelection(previous);
    expect(sel).toEqual({
      instanceId: "codex-main",
      provider: "codex",
      model: "gpt-5.4",
      modelOptions: [{ id: "reasoningEffort", value: "high" }],
    });

    // Clearing selection to null ("follow system default") strips model fields but preserves roleHint/permissionMode
    const reset = selectionToExecutorOverride(null, entries, previous);
    expect(reset).toEqual({
      roleHint: "auditor",
      permissionMode: "read_only",
    });

    // Clearing when no non-model fields exist returns null
    expect(selectionToExecutorOverride(null, entries, null)).toBeNull();

    // Setting a custom selection fills provider from matching entry
    const updated = selectionToExecutorOverride(
      {
        instanceId: "claude-main",
        model: "claude-sonnet-4-6",
        modelOptions: [{ id: "effort", value: "max" }],
      },
      entries,
      null,
    );
    expect(updated).toEqual({
      instanceId: "claude-main",
      provider: "claude",
      model: "claude-sonnet-4-6",
      modelOptions: [{ id: "effort", value: "max" }],
    });
  });

  it("converts host ModelSelection to ScheduleExecutorSelection and back", () => {
    const sel = hostModelSelectionToSelection({
      instanceId: "codex-main" as never,
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(sel).toEqual({
      instanceId: "codex-main",
      model: "gpt-5.4",
      modelOptions: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(selectionToHostModelSelection(sel)).toEqual({
      instanceId: "codex-main",
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    expect(selectionToHostModelSelection(null)).toBeNull();
  });

  it("resolves display info for both system default and explicit override with effort label", () => {
    const systemDefault = resolveScheduleExecutorDisplay({
      selection: null,
      entries,
      systemDefaultSelection: {
        instanceId: "codex-main" as never,
        model: "gpt-5.4",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
      fallbackEntry: entries[1] ?? null,
      fallbackModel: "claude-sonnet-4-6",
      locale: "zh",
    });
    expect(systemDefault.isSystemDefault).toBe(true);
    expect(systemDefault.entry?.instanceId).toBe("codex-main");
    expect(systemDefault.modelLabel).toBe("GPT-5.4");
    expect(systemDefault.effortLabel).toBe("高");

    const explicit = resolveScheduleExecutorDisplay({
      selection: {
        instanceId: "claude-main",
        model: "claude-sonnet-4-6",
        modelOptions: [{ id: "effort", value: "max" }],
      },
      entries,
      systemDefaultSelection: null,
      fallbackEntry: entries[0] ?? null,
      fallbackModel: "gpt-5.4",
      locale: "en",
    });
    expect(explicit.isSystemDefault).toBe(false);
    expect(explicit.entry?.instanceId).toBe("claude-main");
    expect(explicit.modelLabel).toBe("Claude Sonnet 4.6");
    expect(explicit.effortLabel).toBe("Max");

    // Falls back to model's declared default effort when no explicit option is stored
    expect(extractEffortLabel(undefined, entries[0] ?? null, "gpt-5.4", "zh")).toBe("中");
  });

  it("maps and updates schedule permission mode on executorOverride", () => {
    expect(executorSpecToSchedulePermission(null)).toBe("full-access");
    expect(executorSpecToSchedulePermission({ inheritBotPermission: true })).toBe("inherit_bot");
    expect(executorSpecToSchedulePermission({ runtimeMode: "approval-required" })).toBe(
      "approval-required",
    );

    const inherited = applySchedulePermissionToExecutorOverride(
      { model: "gpt-5.4", runtimeMode: "full-access" },
      "inherit_bot",
    );
    expect(inherited).toEqual({ model: "gpt-5.4", inheritBotPermission: true });

    const autoEdits = applySchedulePermissionToExecutorOverride(inherited, "auto-accept-edits");
    expect(autoEdits).toEqual({ model: "gpt-5.4", runtimeMode: "auto-accept-edits" });
  });
});
