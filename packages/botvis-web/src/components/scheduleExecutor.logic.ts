import type { DynamicExecutorSpec } from "@botvis/contracts";
import type {
  ModelSelection,
  ProviderInstanceId,
  ProviderOptionSelection,
} from "@t3tools/contracts";
import {
  isAutoSwitchableDriver,
  summarizeProviderAccountQuota,
} from "@t3tools/shared/providerAccountSwitch";
import {
  modelPickerGroupKey,
  resolveModelPickerAccountDisplay,
  type ModelPickerAccountDisplay,
} from "~/components/chat/modelPickerGroups";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "~/providerInstances";

export function toBotvisProviderId(
  entry: ProviderInstanceEntry | null | undefined,
  fallback?: string,
): string {
  if (!entry) return fallback ?? "";
  return String(entry.driverKind) === "claudeAgent" ? "claude" : String(entry.driverKind);
}

export interface ScheduleExecutorSelection {
  readonly instanceId?: string | undefined;
  readonly provider?: string | undefined;
  readonly model: string;
  readonly modelOptions?:
    | ReadonlyArray<{
        readonly id: string;
        readonly value: string | boolean;
      }>
    | undefined;
}

const EFFORT_OPTION_IDS = new Set([
  "reasoningEffort",
  "reasoning_effort",
  "effort",
  "thinking_level",
  "thinkingLevel",
]);

const EFFORT_LABELS_ZH: Record<string, string> = {
  none: "无推理",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
  default: "默认",
};

const EFFORT_LABELS_EN: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  default: "Default",
};

export function executorSpecToSelection(
  spec: DynamicExecutorSpec | null | undefined,
): ScheduleExecutorSelection | null {
  if (!spec) return null;
  const instanceId = spec.instanceId?.trim() || undefined;
  const provider = spec.provider?.trim() || undefined;
  const model = spec.model?.trim() || "";
  if (!instanceId && !provider && !model) return null;
  return {
    ...(instanceId ? { instanceId } : {}),
    ...(provider ? { provider } : {}),
    model,
    ...(spec.modelOptions && spec.modelOptions.length > 0
      ? {
          modelOptions: spec.modelOptions.map((item) => ({
            id: item.id,
            value: item.value,
          })),
        }
      : {}),
  };
}

export function selectionToExecutorOverride(
  selection: ScheduleExecutorSelection | null,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  previousSpec?: DynamicExecutorSpec | null,
): DynamicExecutorSpec | null {
  const preserved: Partial<DynamicExecutorSpec> = {};
  if (previousSpec?.roleHint) preserved.roleHint = previousSpec.roleHint;
  if (previousSpec?.instructionsOverride) {
    preserved.instructionsOverride = previousSpec.instructionsOverride;
  }
  if (previousSpec?.runtimeMode) preserved.runtimeMode = previousSpec.runtimeMode;
  if (previousSpec?.permissionMode) preserved.permissionMode = previousSpec.permissionMode;
  if (previousSpec?.inheritBotPermission === true) {
    preserved.inheritBotPermission = true;
  }
  if (previousSpec?.skillIds && previousSpec.skillIds.length > 0) {
    preserved.skillIds = [...previousSpec.skillIds];
  }

  if (!selection || !selection.model.trim()) {
    return Object.keys(preserved).length > 0 ? preserved : null;
  }

  const matchedEntry = selection.instanceId
    ? entries.find((entry) => String(entry.instanceId) === selection.instanceId)
    : undefined;
  const provider =
    selection.provider?.trim() ||
    (matchedEntry ? toBotvisProviderId(matchedEntry, undefined) : undefined);

  return {
    ...preserved,
    ...(selection.instanceId ? { instanceId: selection.instanceId } : {}),
    ...(provider ? { provider } : {}),
    model: selection.model.trim(),
    ...(selection.modelOptions && selection.modelOptions.length > 0
      ? {
          modelOptions: selection.modelOptions.map((item) => ({
            id: item.id,
            value: item.value,
          })),
        }
      : {}),
  };
}

export function hostModelSelectionToSelection(
  modelSelection: ModelSelection | null | undefined,
): ScheduleExecutorSelection | null {
  if (!modelSelection || !modelSelection.model.trim()) return null;
  return {
    instanceId: String(modelSelection.instanceId),
    model: modelSelection.model,
    ...(modelSelection.options && modelSelection.options.length > 0
      ? {
          modelOptions: modelSelection.options.map((item) => ({
            id: item.id,
            value: item.value,
          })),
        }
      : {}),
  };
}

export function selectionToHostModelSelection(
  selection: ScheduleExecutorSelection | null,
): ModelSelection | null {
  if (!selection || !selection.instanceId || !selection.model.trim()) return null;
  const options: ProviderOptionSelection[] | undefined =
    selection.modelOptions && selection.modelOptions.length > 0
      ? selection.modelOptions.map((item) => ({
          id: item.id,
          value: item.value,
        }))
      : undefined;
  return {
    instanceId: selection.instanceId as ProviderInstanceId,
    model: selection.model.trim(),
    ...(options ? { options } : {}),
  };
}

export function isEntryMultiAccountAutoSwitchable(
  entry: ProviderInstanceEntry | null | undefined,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): boolean {
  if (!entry || !isAutoSwitchableDriver(entry.driverKind)) return false;
  if (entry.relayProvider !== undefined || entry.isCustomEndpoint === true) return false;
  const targetKey = modelPickerGroupKey(entry);
  let count = 0;
  for (const candidate of entries) {
    if (modelPickerGroupKey(candidate) === targetKey) {
      count += 1;
      if (count > 1) return true;
    }
  }
  return false;
}

export function findProviderEntryForSelection(
  selection: ScheduleExecutorSelection | null,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  now = Date.now(),
): ProviderInstanceEntry | null {
  if (!selection || entries.length === 0) return null;
  if (selection.instanceId) {
    const byId = entries.find((entry) => String(entry.instanceId) === selection.instanceId);
    if (byId) return byId;
  }
  if (selection.provider) {
    const target = selection.provider.trim().toLowerCase();
    const matching = entries.filter((entry) => {
      const driver = String(entry.driverKind).toLowerCase();
      const botvisId = toBotvisProviderId(entry, "").toLowerCase();
      return driver === target || botvisId === target;
    });
    if (matching.length > 0) {
      const readyNonExhausted = matching.filter(
        (entry) =>
          isProviderInstancePickerReady(entry) &&
          summarizeProviderAccountQuota(entry.snapshot, now, selection.model || undefined)
            ?.exhausted !== true,
      );
      const defaultReady = readyNonExhausted.find((entry) => entry.isDefault);
      if (defaultReady) return defaultReady;
      if (readyNonExhausted[0]) return readyNonExhausted[0];
      const anyReady = matching.find(isProviderInstancePickerReady);
      if (anyReady) return anyReady;
      return matching[0]!;
    }
  }
  return null;
}

export function extractEffortLabel(
  options: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined,
  entry: ProviderInstanceEntry | null,
  modelSlug: string,
  locale: "en" | "zh",
): string | null {
  const modelDescriptor = entry?.models.find((m) => m.slug === modelSlug);
  const optionDescriptors = modelDescriptor?.capabilities?.optionDescriptors ?? [];

  if (options && options.length > 0) {
    for (const opt of options) {
      const desc = optionDescriptors.find((d) => d.id === opt.id && d.type === "select");
      const isReasoning =
        EFFORT_OPTION_IDS.has(opt.id) || (desc?.type === "select" && desc.role === "reasoning");
      if (!isReasoning) continue;
      if (typeof opt.value !== "string" || !opt.value.trim()) continue;
      const raw = opt.value.trim();
      if (desc && desc.type === "select") {
        const choice = desc.options.find((c) => c.id === raw);
        if (choice) {
          const normalized = raw.toLowerCase();
          if (locale === "zh" && EFFORT_LABELS_ZH[normalized]) {
            return EFFORT_LABELS_ZH[normalized];
          }
          return choice.label;
        }
      }
      const normalized = raw.toLowerCase();
      return locale === "zh"
        ? (EFFORT_LABELS_ZH[normalized] ?? raw)
        : (EFFORT_LABELS_EN[normalized] ?? raw);
    }
  }

  // Fallback: inspect default effort option declared on the model descriptor if any.
  for (const desc of optionDescriptors) {
    if (desc.type !== "select") continue;
    if (desc.role !== "reasoning" && !EFFORT_OPTION_IDS.has(desc.id)) continue;
    const def = desc.options.find((c) => c.isDefault);
    if (def) {
      const normalized = def.id.toLowerCase();
      if (locale === "zh" && EFFORT_LABELS_ZH[normalized]) {
        return EFFORT_LABELS_ZH[normalized];
      }
      return def.label;
    }
  }

  return null;
}

export interface ResolvedScheduleExecutorDisplay {
  readonly isSystemDefault: boolean;
  readonly entry: ProviderInstanceEntry | null;
  readonly providerLabel: string | null;
  readonly modelLabel: string | null;
  readonly effortLabel: string | null;
  readonly accountDisplay: ModelPickerAccountDisplay | null;
}

export function resolveScheduleExecutorDisplay(input: {
  readonly selection: ScheduleExecutorSelection | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly systemDefaultSelection: ModelSelection | null;
  readonly fallbackEntry: ProviderInstanceEntry | null;
  readonly fallbackModel: string;
  readonly locale: "en" | "zh";
  readonly autoSwitchAccounts?: boolean | undefined;
}): ResolvedScheduleExecutorDisplay {
  const {
    selection,
    entries,
    systemDefaultSelection,
    fallbackEntry,
    fallbackModel,
    locale,
    autoSwitchAccounts,
  } = input;

  if (!selection) {
    const defaultSel = hostModelSelectionToSelection(systemDefaultSelection);
    const entry = defaultSel
      ? (findProviderEntryForSelection(defaultSel, entries) ?? fallbackEntry)
      : fallbackEntry;
    const modelSlug = defaultSel?.model || fallbackModel || "";
    const modelObj = entry?.models.find((m) => m.slug === modelSlug);
    const effortLabel = extractEffortLabel(defaultSel?.modelOptions, entry, modelSlug, locale);
    const accountDisplay = resolveModelPickerAccountDisplay({
      activeEntry: entry,
      entries,
      environmentAutoSwitch: autoSwitchAccounts ?? true,
    });
    return {
      isSystemDefault: true,
      entry,
      providerLabel: entry?.displayName ?? null,
      modelLabel: modelObj?.name ?? (modelSlug || null),
      effortLabel,
      accountDisplay,
    };
  }

  const entry = findProviderEntryForSelection(selection, entries);
  const modelSlug = selection.model || entry?.models[0]?.slug || "";
  const modelObj = entry?.models.find((m) => m.slug === modelSlug);
  const effortLabel = extractEffortLabel(selection.modelOptions, entry, modelSlug, locale);
  const accountDisplay = resolveModelPickerAccountDisplay({
    activeEntry: entry,
    entries,
    accountSelectionMode: selection.instanceId ? "manual" : "auto",
  });

  return {
    isSystemDefault: false,
    entry,
    providerLabel: entry?.displayName ?? selection.provider ?? selection.instanceId ?? null,
    modelLabel: modelObj?.name ?? (modelSlug || null),
    effortLabel,
    accountDisplay,
  };
}

export type SchedulePermissionSelectValue =
  | "full-access"
  | "inherit_bot"
  | "auto-accept-edits"
  | "approval-required";

export function executorSpecToSchedulePermission(
  spec: DynamicExecutorSpec | null | undefined,
): SchedulePermissionSelectValue {
  if (spec?.runtimeMode === "full-access") return "full-access";
  if (spec?.runtimeMode === "auto-accept-edits") return "auto-accept-edits";
  if (spec?.runtimeMode === "approval-required") return "approval-required";
  if (spec?.permissionMode === "full") return "full-access";
  if (spec?.permissionMode === "workspace_write") return "auto-accept-edits";
  if (spec?.permissionMode === "approval_required" || spec?.permissionMode === "read_only") {
    return "approval-required";
  }
  if (spec?.inheritBotPermission === true) return "inherit_bot";
  return "full-access";
}

export function applySchedulePermissionToExecutorOverride(
  previousSpec: DynamicExecutorSpec | null | undefined,
  permission: SchedulePermissionSelectValue,
): DynamicExecutorSpec | null {
  const next: DynamicExecutorSpec = { ...previousSpec };
  delete next.runtimeMode;
  delete next.permissionMode;
  delete next.inheritBotPermission;

  if (permission === "inherit_bot") {
    next.inheritBotPermission = true;
  } else if (permission === "auto-accept-edits" || permission === "approval-required") {
    next.runtimeMode = permission;
  } else {
    next.runtimeMode = "full-access";
  }

  return Object.keys(next).length > 0 ? next : null;
}

export function formatSchedulePermissionLabel(
  permission: SchedulePermissionSelectValue,
  t: (en: string, zh: string) => string,
): string {
  switch (permission) {
    case "full-access":
      return t("Full auto (no approval)", "免审批全自动（默认）");
    case "inherit_bot":
      return t("Follow Bot / global setting", "跟随 Bot / 全局权限");
    case "auto-accept-edits":
      return t("Auto-accept edits (approve commands)", "自动改文件（命令需审批）");
    case "approval-required":
      return t("Ask before every action", "每次操作均需审批");
  }
}
