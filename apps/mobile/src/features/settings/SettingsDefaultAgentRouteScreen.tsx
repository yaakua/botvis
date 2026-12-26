import {
  AuthSettingsWriteScope,
  type ModelSelection,
  type ProviderOptionSelection,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, useGT } from "gt-react-native";

import { inferModelVendor } from "@t3tools/client-runtime/model-vendor";
import { ModelVendorIcon } from "../../components/ModelVendorIcon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import {
  buildModelOptions,
  describeUnavailableModelSelection,
  groupByProvider,
  isModelSelectionUnavailable,
} from "../../lib/modelOptions";
import {
  buildRelayCatalogModels,
  groupProviderGroupsByAgent,
} from "../threads/thread-settings-sheet-state";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  formatDefaultModelSummaryLabel,
  resolveMobileDefaultModelSummary,
} from "./defaultAgentSettings.logic";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

export function useDefaultAgentSummaryValue(): string | undefined {
  const gt = useGT();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const summary = resolveMobileDefaultModelSummary(targets);
  const representative = targets[0] ?? null;
  const representativeConfig = useEnvironmentServerConfig(
    representative?.environment.environmentId ?? null,
  );

  return formatDefaultModelSummaryLabel({
    summary,
    config: representativeConfig,
    projectId: representative?.projectId ?? null,
    labels: {
      automatic: gt("Automatic"),
      mixed: gt("Mixed"),
    },
  });
}

export function SettingsDefaultAgentRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const writeSettings = useSettingsWriter();

  const [pendingSelection, setPendingSelection] = useState<
    { readonly active: true; readonly value: ModelSelection | null } | { readonly active: false }
  >({ active: false });
  const writeInFlight = useRef(false);
  const queuedSelection = useRef<ModelSelection | null | undefined>(undefined);

  const hasConnectedSelection = targets.length > 0;
  const managedReason = managedSettingReason(targets, ["defaultModelSelection"]);
  const canWrite =
    hasConnectedSelection &&
    managedReason === undefined &&
    targets.every((target) => writableEnvironments.has(target.environment.environmentId));

  const serverSummary = resolveMobileDefaultModelSummary(targets);
  const isMixed = !pendingSelection.active && serverSummary.kind === "mixed";
  const currentSelection: ModelSelection | null = pendingSelection.active
    ? pendingSelection.value
    : serverSummary.selection;

  const representative = targets[0] ?? null;
  const representativeConfig = useEnvironmentServerConfig(
    representative?.environment.environmentId ?? null,
  );
  const representativeProjectId = representative?.projectId ?? null;

  const modelOptions = buildModelOptions(
    representativeConfig,
    currentSelection,
    undefined,
    representativeProjectId,
  );
  const providerGroups = groupByProvider(modelOptions);
  const orderedSections = groupProviderGroupsByAgent(
    providerGroups,
    representativeConfig,
    undefined,
    currentSelection,
  ).flatMap((agent) => {
    if (agent.relayKind) {
      const { models } = buildRelayCatalogModels({
        agent,
        activeModelSelection: currentSelection,
      });
      return [
        {
          key: agent.key,
          title: agent.label,
          useVendorIcon: true,
          models,
        },
      ];
    }
    return agent.accounts.map((account) => ({
      key: account.providerKey,
      title: account.group.providerLabel,
      useVendorIcon: agent.isCustomEndpointGroup === true,
      models: account.group.models,
    }));
  });

  const selectedOption = currentSelection
    ? (modelOptions.find(
        (option) =>
          option.selection.instanceId === currentSelection.instanceId &&
          option.selection.model === currentSelection.model,
      ) ?? null)
    : null;

  const optionDescriptors =
    currentSelection && selectedOption
      ? resolveProviderOptionDescriptors({
          capabilities: selectedOption.capabilities,
          selections: currentSelection.options,
        })
      : [];

  const unavailableNotice =
    currentSelection &&
    !isMixed &&
    isModelSelectionUnavailable(representativeConfig, currentSelection, representativeProjectId)
      ? describeUnavailableModelSelection(
          representativeConfig,
          currentSelection,
          representativeProjectId,
        )
      : null;

  const commitSelection = (nextValue: ModelSelection | null) => {
    if (!canWrite) return;
    if (
      !targets.every((target) =>
        readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    ) {
      return;
    }
    void Haptics.selectionAsync().catch(() => {});
    setPendingSelection({ active: true, value: nextValue });

    if (writeInFlight.current) {
      queuedSelection.current = nextValue;
      return;
    }

    const patch: ServerSettingsPatch = { defaultModelSelection: nextValue };
    const writes = planMobileScopedSettingsPatch(targets, projectSelected, patch);
    if (writes.length === 0) {
      setPendingSelection({ active: false });
      return;
    }

    writeInFlight.current = true;
    void writeSettings(targets, writes).finally(() => {
      writeInFlight.current = false;
      const nextQueued = queuedSelection.current;
      queuedSelection.current = undefined;
      if (nextQueued !== undefined) {
        commitSelection(nextQueued);
      } else {
        setPendingSelection({ active: false });
      }
    });
  };

  const handleOptionChange = (change: ProviderOptionSelection) => {
    if (!currentSelection) return;
    const nextOptions = applyProviderOptionSelection(optionDescriptors, change);
    if (nextOptions === null) return;
    commitSelection({
      instanceId: currentSelection.instanceId,
      model: currentSelection.model,
      ...(nextOptions.length > 0 ? { options: [...nextOptions] } : {}),
    });
  };

  return (
    <SettingsScreen title={gt("Default agent")} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!hasConnectedSelection ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          <>
            {managedReason ? (
              <Text className="px-1 text-sm text-foreground-muted">{managedReason}</Text>
            ) : !canWrite ? (
              <Text className="px-1 text-sm text-foreground-muted">
                <T>This session can view default agent settings but can't change them.</T>
              </Text>
            ) : null}

            {unavailableNotice ? (
              <View className="gap-1 rounded-2xl border border-warning bg-warning/15 px-4 py-3">
                <Text textRole="footnote" className="font-t3-semibold text-warning-foreground">
                  {unavailableNotice.title}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  {unavailableNotice.detail}
                </Text>
              </View>
            ) : null}

            <SettingsSection
              footer={
                projectSelected
                  ? gt("Default agent and model used for new threads in this project.")
                  : gt(
                      "Default agent and model used for new threads, Bots, and scheduled tasks that follow system defaults.",
                    )
              }
            >
              <SettingsChoiceRow
                label={gt("Automatic")}
                description={
                  isMixed
                    ? gt("Different environments use different defaults. Tap to reset all.")
                    : gt("Automatically choose an available agent and model.")
                }
                selected={!isMixed && currentSelection === null}
                disabled={!canWrite}
                onPress={() => commitSelection(null)}
              />
            </SettingsSection>

            {currentSelection && !isMixed && optionDescriptors.length > 0
              ? optionDescriptors.map((descriptor) =>
                  descriptor.type === "select" ? (
                    <SettingsSection key={descriptor.id} title={descriptor.label}>
                      {descriptor.options.map((choice, index) => (
                        <SettingsChoiceRow
                          key={choice.id}
                          label={choice.label}
                          description={choice.description}
                          selected={descriptor.currentValue === choice.id}
                          separated={index > 0}
                          disabled={!canWrite}
                          onPress={() =>
                            handleOptionChange({ id: descriptor.id, value: choice.id })
                          }
                        />
                      ))}
                    </SettingsSection>
                  ) : (
                    <SettingsSection key={descriptor.id}>
                      <SettingsSwitchRow
                        label={descriptor.label}
                        subtitle={descriptor.description}
                        value={Boolean(descriptor.currentValue)}
                        disabled={!canWrite}
                        onValueChange={(value) => handleOptionChange({ id: descriptor.id, value })}
                      />
                    </SettingsSection>
                  ),
                )
              : null}

            {orderedSections.length === 0 ? (
              <SettingsSection>
                <Text className="p-4 text-sm text-foreground-muted">
                  <T>No available agents found on this environment.</T>
                </Text>
              </SettingsSection>
            ) : (
              orderedSections.map((section) => (
                <SettingsSection key={section.key} title={section.title}>
                  {section.models.map((option, index) => {
                    const selected =
                      !isMixed &&
                      currentSelection !== null &&
                      currentSelection.instanceId === option.selection.instanceId &&
                      currentSelection.model === option.selection.model;
                    const unavailable = Boolean(option.isUnavailable);
                    return (
                      <SettingsChoiceRow
                        key={option.key}
                        leading={
                          section.useVendorIcon ? (
                            <ModelVendorIcon
                              vendor={inferModelVendor(option.selection.model, option.vendor)}
                              fallbackLabel={option.label}
                              size={18}
                            />
                          ) : (
                            <ProviderIcon
                              iconUrl={option.providerIconUrl}
                              provider={option.providerDriver}
                              relayProvider={option.relayProvider}
                              size={18}
                            />
                          )
                        }
                        label={option.label}
                        description={unavailable ? gt("Unavailable") : option.subtitle || undefined}
                        selected={selected}
                        separated={index > 0}
                        disabled={!canWrite || unavailable}
                        onPress={() => commitSelection(option.selection)}
                      />
                    );
                  })}
                </SettingsSection>
              ))
            )}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
