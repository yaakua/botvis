import { useMemo } from "react";
import { useMessages } from "gt-react";
import { BotIcon, RotateCcwIcon } from "lucide-react";
import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";

import {
  ComposerEffortColumn,
  describeComposerEffort,
} from "~/components/chat/ComposerModelEffort";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "~/components/chat/TraitsPicker";
import { Button } from "~/components/ui/button";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "~/providerInstances";
import { useEnvironmentProviders } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";

import { useBotvisEnvironment } from "../context/BotvisContext.tsx";

import { pickFirstValidModelWithQuota } from "../defaultAgentModel.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  findProviderEntryForSelection,
  resolveScheduleExecutorDisplay,
  toBotvisProviderId,
  type ScheduleExecutorSelection,
} from "./scheduleExecutor.logic.ts";

export interface ScheduleExecutorContextValue {
  readonly environmentId: ReturnType<typeof useBotvisEnvironment> extends infer E
    ? E extends { readonly environmentId: infer Id }
      ? Id | null
      : null
    : null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly systemDefaultSelection: ModelSelection | null;
  readonly fallbackEntry: ProviderInstanceEntry | null;
  readonly fallbackModel: string;
}

export function useScheduleExecutorContext() {
  const primaryEnvironment = useBotvisEnvironment();
  const primarySettings = useEnvironmentSettings(primaryEnvironment?.environmentId ?? null);
  const providersByEnvironment = useEnvironmentProviders();

  const serverProviders =
    (primaryEnvironment?.serverConfig
      ? providersByEnvironment.get(primaryEnvironment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const entries = useMemo(
    () => providerInstanceEntriesFor(serverProviders, primarySettings, null),
    [primarySettings, serverProviders],
  );

  const systemDefaultSelection = primarySettings.defaultModelSelection ?? null;
  const fallback = useMemo(() => pickFirstValidModelWithQuota(entries), [entries]);

  return {
    environmentId: primaryEnvironment?.environmentId ?? null,
    primarySettings,
    serverProviders,
    entries,
    systemDefaultSelection,
    fallbackEntry: fallback?.entry ?? entries[0] ?? null,
    fallbackModel: fallback?.model ?? entries[0]?.models[0]?.slug ?? "",
  };
}

interface ScheduleExecutorBadgeProps {
  readonly selection: ScheduleExecutorSelection | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly systemDefaultSelection: ModelSelection | null;
  readonly fallbackEntry: ProviderInstanceEntry | null;
  readonly fallbackModel: string;
  readonly compact?: boolean | undefined;
}

export function ScheduleExecutorBadge({
  selection,
  entries,
  systemDefaultSelection,
  fallbackEntry,
  fallbackModel,
  compact = false,
}: ScheduleExecutorBadgeProps) {
  const t = useBotvisText();
  const locale = useBotvisLocale();

  const resolved = useMemo(
    () =>
      resolveScheduleExecutorDisplay({
        selection,
        entries,
        systemDefaultSelection,
        fallbackEntry,
        fallbackModel,
        locale,
      }),
    [entries, fallbackEntry, fallbackModel, locale, selection, systemDefaultSelection],
  );

  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/75 bg-card/80 px-1.5 py-0.5 text-foreground ${
        compact ? "text-[10.5px]" : "text-[11px]"
      }`}
      aria-label={
        resolved.isSystemDefault
          ? t(
              `Follows system default${resolved.modelLabel ? `: ${resolved.modelLabel}` : ""}${resolved.effortLabel ? ` · ${resolved.effortLabel}` : ""}`,
              `跟随系统默认${resolved.modelLabel ? `：${resolved.modelLabel}` : ""}${resolved.effortLabel ? ` · ${resolved.effortLabel}` : ""}`,
            )
          : `${resolved.providerLabel ?? ""}${resolved.modelLabel ? ` · ${resolved.modelLabel}` : ""}${resolved.effortLabel ? ` · ${resolved.effortLabel}` : ""}`
      }
    >
      {resolved.entry ? (
        <ProviderInstanceIcon
          driverKind={resolved.entry.driverKind}
          displayName={resolved.entry.displayName}
          accentColor={resolved.entry.accentColor}
          acpRegistryAgentId={resolved.entry.acpRegistryAgentId}
          acpRegistryIconUrl={resolved.entry.acpRegistryIconUrl}
          size="compact"
          iconClassName="size-3.5"
        />
      ) : (
        <BotIcon className="size-3 shrink-0 text-muted-foreground" />
      )}

      <span className="truncate font-medium">
        {resolved.modelLabel ?? t("System Default", "跟随系统默认")}
      </span>

      {resolved.effortLabel ? (
        <span className="shrink-0 rounded bg-muted px-1 py-px font-mono text-[10px] text-muted-foreground">
          {resolved.effortLabel}
        </span>
      ) : null}

      {resolved.isSystemDefault ? (
        <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-[10px] text-muted-foreground">
          {t("Default", "默认")}
        </span>
      ) : null}
    </span>
  );
}

interface ScheduleExecutorPickerProps {
  readonly value: ScheduleExecutorSelection | null;
  readonly onChange: (next: ScheduleExecutorSelection | null) => void;
  readonly disabled?: boolean | undefined;
  readonly triggerAriaLabel?: string | undefined;
  readonly systemDefaultDescription?: string | undefined;
}

export function ScheduleExecutorPicker({
  value,
  onChange,
  disabled = false,
  triggerAriaLabel,
  systemDefaultDescription,
}: ScheduleExecutorPickerProps) {
  const t = useBotvisText();
  const resolveMessage = useMessages();
  const ctx = useScheduleExecutorContext();

  const isCustom = value !== null;

  const activeEntry = useMemo(() => {
    if (value) {
      return findProviderEntryForSelection(value, ctx.entries) ?? ctx.fallbackEntry;
    }
    if (ctx.systemDefaultSelection) {
      const byDefault = ctx.entries.find(
        (entry) => String(entry.instanceId) === String(ctx.systemDefaultSelection?.instanceId),
      );
      if (byDefault) return byDefault;
    }
    return ctx.fallbackEntry;
  }, [ctx.entries, ctx.fallbackEntry, ctx.systemDefaultSelection, value]);

  const activeInstanceId = (activeEntry?.instanceId ?? null) as ProviderInstanceId | null;
  const activeModel =
    value?.model ||
    ctx.systemDefaultSelection?.model ||
    activeEntry?.models[0]?.slug ||
    ctx.fallbackModel;
  const activeOptions = value?.modelOptions ?? [];

  const modelOptionsByInstance = useMemo(
    () =>
      activeInstanceId
        ? getCustomModelOptionsByInstance(
            ctx.primarySettings,
            ctx.serverProviders,
            activeInstanceId,
            activeModel || undefined,
          )
        : undefined,
    [activeInstanceId, activeModel, ctx.primarySettings, ctx.serverProviders],
  );

  const traitsInput: TraitsSelectionInput | null = useMemo(() => {
    if (!activeEntry || !activeInstanceId) return null;
    return {
      provider: activeEntry.driverKind,
      instanceId: activeInstanceId,
      models: activeEntry.models,
      model: activeModel,
      modelOptions: activeOptions.map((item) => ({ id: item.id, value: item.value })),
      allowPromptInjectedEffort: false,
      onModelOptionsChange: (next) => {
        onChange({
          instanceId: String(activeInstanceId),
          provider: toBotvisProviderId(activeEntry, undefined),
          model: activeModel,
          ...(next && next.length > 0
            ? { modelOptions: next.map((item) => ({ id: item.id, value: item.value })) }
            : {}),
        });
      },
    };
  }, [activeEntry, activeInstanceId, activeModel, activeOptions, onChange]);

  const effort = describeComposerEffort(
    traitsInput,
    ctx.primarySettings.effortDisplay,
    "sm",
    resolveMessage,
  );

  const handleSelectCustomMode = () => {
    if (!activeEntry || !activeInstanceId) return;
    const defaultOptions =
      ctx.systemDefaultSelection &&
      String(ctx.systemDefaultSelection.instanceId) === String(activeInstanceId) &&
      ctx.systemDefaultSelection.options &&
      ctx.systemDefaultSelection.options.length > 0
        ? ctx.systemDefaultSelection.options.map((item) => ({
            id: item.id,
            value: item.value,
          }))
        : undefined;
    onChange({
      instanceId: String(activeInstanceId),
      provider: toBotvisProviderId(activeEntry, undefined),
      model: activeModel,
      ...(defaultOptions ? { modelOptions: defaultOptions } : {}),
    });
  };

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card/60 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-md border border-border/80 bg-muted/40 p-0.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(null)}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              !isCustom
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("Follow System Default", "跟随系统默认")}
          </button>
          <button
            type="button"
            disabled={disabled || !activeInstanceId}
            onClick={handleSelectCustomMode}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              isCustom
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("Custom Agent & Model", "手动指定")}
          </button>
        </div>

        {isCustom ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <RotateCcwIcon className="size-3" />
            {t("Reset to Default", "恢复默认")}
          </Button>
        ) : null}
      </div>

      {!isCustom ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>
            {systemDefaultDescription ??
              t(
                "Automatically uses the global default agent & model at run time:",
                "运行时自动跟随系统默认智能体与模型：",
              )}
          </span>
          <ScheduleExecutorBadge
            selection={null}
            entries={ctx.entries}
            systemDefaultSelection={ctx.systemDefaultSelection}
            fallbackEntry={ctx.fallbackEntry}
            fallbackModel={ctx.fallbackModel}
            compact
          />
        </div>
      ) : activeInstanceId && modelOptionsByInstance ? (
        <div className="flex flex-wrap items-center gap-2">
          <ProviderModelPicker
            environmentId={ctx.environmentId}
            activeInstanceId={activeInstanceId}
            model={activeModel}
            lockedProvider={null}
            instanceEntries={ctx.entries}
            modelOptionsByInstance={modelOptionsByInstance}
            triggerSuffix={effort.suffix}
            triggerDetail={effort.detail}
            effortColumn={<ComposerEffortColumn traits={traitsInput} />}
            triggerAriaLabel={
              triggerAriaLabel ??
              t("Select agent and model for schedule", "选择定时任务的智能体与模型")
            }
            onInstanceModelChange={(instanceId, model) => {
              const nextEntry = ctx.entries.find(
                (entry) => String(entry.instanceId) === String(instanceId),
              );
              const keepOptions =
                value?.instanceId === String(instanceId) && value?.model === model
                  ? value.modelOptions
                  : undefined;
              onChange({
                instanceId: String(instanceId),
                provider: nextEntry ? toBotvisProviderId(nextEntry, undefined) : undefined,
                model,
                ...(keepOptions && keepOptions.length > 0 ? { modelOptions: keepOptions } : {}),
              });
            }}
          />
        </div>
      ) : (
        <div className="text-[11px] text-muted-foreground">
          {t("No available coding agent providers configured.", "暂未检测到可用的智能体。")}
        </div>
      )}
    </div>
  );
}
