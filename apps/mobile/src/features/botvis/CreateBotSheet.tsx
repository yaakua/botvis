import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import {
  buildBotDeleteConfirmationCopy,
  formatBotDeleteConfirmationMessage,
} from "@t3tools/client-runtime/bot-source";
import { inferModelVendor } from "@t3tools/client-runtime/model-vendor";
import { ModelVendorIcon } from "../../components/ModelVendorIcon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { buildModelOptions, groupByProvider, type ModelOption } from "../../lib/modelOptions";
import {
  buildRelayCatalogModels,
  groupProviderGroupsByAgent,
} from "../threads/thread-settings-sheet-state";
import {
  applyProviderOptionSelection,
  resolveProviderOptionDescriptors,
} from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { botvisMobileApi } from "./api";
import {
  BOT_MOBILE_COLORS,
  BOT_MOBILE_SHAPES,
  BotvisMobileBotAvatar,
  encodeBotMobileAvatar,
  getDefaultNewBotMobileAvatar,
  getRandomBotMobileAvatar,
  isCustomBotAvatar,
  resolveBotAppearance,
  type BotMobileColor,
  type BotMobileShape,
} from "./BotvisMobileBotAvatar";
import {
  buildCreateBotInput,
  flattenBotGroupOptions,
  normalizeBotvisProviderDriver,
  type CreateBotGroupSelection,
  type CreateBotScopeMode,
} from "./createBot.logic";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import type { BotRosterItem, BotSidebarGroup, ProjectInstance } from "./types";

export interface CreateBotSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly groups?: ReadonlyArray<BotSidebarGroup> | undefined;
  readonly editingBot?: BotRosterItem | null | undefined;
  readonly hideGroupPicker?: boolean | undefined;
  readonly initialGroupId?: string | null | undefined;
  readonly isDefaultBot?: boolean | undefined;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onCreated: (
    bot: BotRosterItem,
    groupSelection: CreateBotGroupSelection,
  ) => void | Promise<void>;
  readonly onUpdated?:
    | ((bot: BotRosterItem, groupSelection: CreateBotGroupSelection) => void | Promise<void>)
    | undefined;
  readonly onDeleted?: ((bot: BotRosterItem) => void | Promise<void>) | undefined;
}

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function CreateBotSheet(props: CreateBotSheetProps) {
  const [submitting, setSubmitting] = useState(false);

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={() => {
        if (!submitting) props.onClose();
      }}
      onDismiss={props.onDismiss}
    >
      {props.visible ? (
        <CreateBotSheetContent
          key={props.editingBot ? `edit:${props.editingBot.id}` : "create"}
          environmentId={props.environmentId}
          projects={props.projects}
          groups={props.groups ?? []}
          editingBot={props.editingBot ?? null}
          hideGroupPicker={props.hideGroupPicker === true}
          initialGroupId={props.initialGroupId ?? null}
          isDefaultBot={props.isDefaultBot === true}
          submitting={submitting}
          setSubmitting={setSubmitting}
          onClose={props.onClose}
          onCreated={props.onCreated}
          onUpdated={props.onUpdated}
          onDeleted={props.onDeleted}
        />
      ) : null}
    </Modal>
  );
}

function CreateBotSheetContent(props: {
  readonly environmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly groups: ReadonlyArray<BotSidebarGroup>;
  readonly editingBot: BotRosterItem | null;
  readonly hideGroupPicker: boolean;
  readonly initialGroupId: string | null;
  readonly isDefaultBot: boolean;
  readonly submitting: boolean;
  readonly setSubmitting: (submitting: boolean) => void;
  readonly onClose: () => void;
  readonly onCreated: (
    bot: BotRosterItem,
    groupSelection: CreateBotGroupSelection,
  ) => void | Promise<void>;
  readonly onUpdated?:
    | ((bot: BotRosterItem, groupSelection: CreateBotGroupSelection) => void | Promise<void>)
    | undefined;
  readonly onDeleted?: ((bot: BotRosterItem) => void | Promise<void>) | undefined;
}) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const serverConfig = useEnvironmentServerConfig(props.environmentId);
  const editingBot = props.editingBot;
  const isEditing = editingBot !== null;
  const isProtectedInstructions = editingBot?.protectionMode === "store_protected";

  const initialAppearance = useMemo(
    () =>
      editingBot
        ? resolveBotAppearance(editingBot.avatar, editingBot.id)
        : getDefaultNewBotMobileAvatar(),
    [editingBot],
  );
  const hasCustomInitialAvatar = Boolean(editingBot && isCustomBotAvatar(editingBot.avatar));
  const [avatarModified, setAvatarModified] = useState(false);
  const [shape, setShape] = useState<BotMobileShape>(initialAppearance.shape);
  const [color, setColor] = useState<BotMobileColor>(initialAppearance.color);
  const [name, setName] = useState(editingBot?.name ?? "");

  // Default Agent & Model (null = follow system default)
  const initialModelSelection = useMemo<ModelSelection | null>(() => {
    if (!editingBot?.defaultModel) return null;
    const rawOptions = editingBot.defaultModelOptions;
    return {
      instanceId: (editingBot.defaultInstanceId ?? editingBot.defaultProvider ?? "") as any,
      model: editingBot.defaultModel,
      ...(rawOptions && rawOptions.length > 0
        ? { options: rawOptions.map((item) => ({ id: item.id, value: item.value })) }
        : {}),
    } as ModelSelection;
  }, [editingBot]);
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    initialModelSelection,
  );
  const [modelPickerExpanded, setModelPickerExpanded] = useState(false);

  // Bot Group selection
  const [groupMode, setGroupMode] = useState<"none" | "existing" | "new">(
    props.initialGroupId ? "existing" : "none",
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(props.initialGroupId);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupParentId, setNewGroupParentId] = useState<string | null>(null);

  // Collapsible advanced fields
  const [advancedExpanded, setAdvancedExpanded] = useState(isEditing);
  const [roleLabel, setRoleLabel] = useState(editingBot?.customRoleLabel ?? "");
  const [description, setDescription] = useState(editingBot?.description ?? "");
  const [instructions, setInstructions] = useState(editingBot?.instructions ?? "");
  const [scopeMode, setScopeMode] = useState<CreateBotScopeMode>(
    editingBot?.projectScope?.mode === "explicit" ? "explicit" : "all",
  );
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<string>>(
    editingBot?.projectScope?.mode === "explicit" ? (editingBot.projectScope.projectIds ?? []) : [],
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const modelOptions = useMemo(
    () => buildModelOptions(serverConfig, modelSelection, undefined, null),
    [serverConfig, modelSelection],
  );
  const providerGroups = useMemo(() => groupByProvider(modelOptions), [modelOptions]);
  const orderedModelSections = useMemo(() => {
    const sections: Array<{
      readonly key: string;
      readonly label: string;
      readonly driver: string;
      readonly iconUrl: string | undefined;
      readonly relayKind: "botvis" | "gettoken" | undefined;
      readonly useVendorIcon: boolean;
      readonly models: ReadonlyArray<ModelOption>;
    }> = [];
    for (const agent of groupProviderGroupsByAgent(
      providerGroups,
      serverConfig,
      undefined,
      modelSelection,
    )) {
      if (agent.relayKind) {
        const { models } = buildRelayCatalogModels({
          agent,
          activeModelSelection: modelSelection,
        });
        sections.push({
          key: agent.key,
          label: agent.label,
          driver: agent.driver,
          iconUrl: agent.iconUrl,
          relayKind: agent.relayKind,
          useVendorIcon: true,
          models,
        });
      } else {
        for (const account of agent.accounts) {
          sections.push({
            key: account.providerKey,
            label: account.group.providerLabel,
            driver: account.driver,
            iconUrl: account.group.models[0]?.providerIconUrl,
            relayKind: undefined,
            useVendorIcon: agent.isCustomEndpointGroup === true,
            models: account.group.models,
          });
        }
      }
    }
    return sections;
  }, [modelSelection, providerGroups, serverConfig]);

  const selectedModelOption: ModelOption | null = useMemo(() => {
    if (!modelSelection) return null;
    return (
      modelOptions.find(
        (opt) =>
          opt.selection.instanceId === modelSelection.instanceId &&
          opt.selection.model === modelSelection.model,
      ) ?? null
    );
  }, [modelOptions, modelSelection]);

  const systemDefaultLabel = useMemo(() => {
    const sysDefault = serverConfig?.settings.defaultModelSelection ?? null;
    if (!sysDefault) return null;
    const matched = modelOptions.find(
      (opt) =>
        opt.selection.instanceId === sysDefault.instanceId &&
        opt.selection.model === sysDefault.model,
    );
    if (matched) {
      return `${matched.providerLabel} · ${matched.shortName ?? matched.label}`;
    }
    return sysDefault.model;
  }, [modelOptions, serverConfig]);

  const optionDescriptors = useMemo(
    () =>
      selectedModelOption
        ? resolveProviderOptionDescriptors({
            capabilities: selectedModelOption.capabilities,
            selections: modelSelection?.options,
          })
        : [],
    [modelSelection?.options, selectedModelOption],
  );

  const groupOptions = useMemo(() => flattenBotGroupOptions(props.groups), [props.groups]);
  const level1Groups = useMemo(
    () => groupOptions.filter((group) => group.depth === 1),
    [groupOptions],
  );

  const avatarCode =
    hasCustomInitialAvatar && !avatarModified && editingBot?.avatar
      ? editingBot.avatar
      : encodeBotMobileAvatar(shape, color);
  const trimmedName = name.trim();
  const isNewGroupValid =
    props.hideGroupPicker || groupMode !== "new" || newGroupName.trim().length > 0;
  const canSubmit =
    !props.submitting &&
    props.environmentId !== null &&
    trimmedName.length > 0 &&
    isNewGroupValid &&
    (scopeMode === "all" || selectedProjectIds.length > 0);

  const handleRandomizeAvatar = () => {
    void Haptics.selectionAsync();
    const next = getRandomBotMobileAvatar();
    setAvatarModified(true);
    setShape(next.shape);
    setColor(next.color);
  };

  const toggleProjectId = (projectId: string) => {
    void Haptics.selectionAsync();
    setSelectedProjectIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  const handleSelectModelOption = (option: ModelOption) => {
    void Haptics.selectionAsync();
    setModelSelection(option.selection);
    setModelPickerExpanded(false);
  };

  const handleSelectSystemDefault = () => {
    void Haptics.selectionAsync();
    setModelSelection(null);
    setModelPickerExpanded(false);
  };

  const handleSubmit = async () => {
    if (!props.environmentId || !trimmedName || props.submitting) return;
    if (scopeMode === "explicit" && selectedProjectIds.length === 0) {
      setErrorMessage(t("Select at least one project.", "请至少选择一个关联项目。"));
      return;
    }
    if (!props.hideGroupPicker && groupMode === "new" && !newGroupName.trim()) {
      setErrorMessage(t("Enter a name for the new group.", "请输入新建分组名称。"));
      return;
    }

    props.setSubmitting(true);
    setErrorMessage(null);

    const payload = buildCreateBotInput({
      name: trimmedName,
      shape,
      color,
      roleLabel,
      description,
      instructions,
      scopeMode,
      selectedProjectIds,
      modelSelection,
      providerDriver: selectedModelOption?.providerDriver,
      locale,
    });

    const groupSelection: CreateBotGroupSelection = props.hideGroupPicker
      ? { kind: "none" }
      : groupMode === "existing" && selectedGroupId
        ? { kind: "existing", groupId: selectedGroupId }
        : groupMode === "new" && newGroupName.trim()
          ? { kind: "new", name: newGroupName.trim(), parentId: newGroupParentId }
          : { kind: "none" };

    const defaultProvider = normalizeBotvisProviderDriver(selectedModelOption?.providerDriver);
    const defaultModelOptions =
      modelSelection?.options && modelSelection.options.length > 0
        ? modelSelection.options.map((opt) => ({ id: opt.id, value: opt.value }))
        : [];
    const updatePayload = {
      name: trimmedName,
      avatar: avatarCode,
      customRoleLabel: roleLabel.trim() || null,
      description: description.trim(),
      ...(!isProtectedInstructions ? { instructions: instructions.trim() } : {}),
      projectScope:
        scopeMode === "explicit"
          ? { mode: "explicit" as const, projectIds: [...selectedProjectIds] }
          : { mode: "all" as const },
      defaultInstanceId: modelSelection?.instanceId ? String(modelSelection.instanceId) : null,
      defaultProvider: modelSelection ? (defaultProvider ?? null) : null,
      defaultModel: modelSelection?.model ?? null,
      defaultModelOptions: modelSelection ? defaultModelOptions : [],
    };
    const saveFailedFallback = editingBot
      ? t("Failed to save Bot", "保存 Bot 失败")
      : t("Failed to create Bot", "创建 Bot 失败");

    try {
      if (editingBot) {
        const updated = await botvisMobileApi.updateBot(
          props.environmentId,
          editingBot.id,
          updatePayload,
        );
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        if (props.onUpdated) {
          await props.onUpdated(updated, groupSelection);
        }
        props.setSubmitting(false);
        return;
      }
      const created = await botvisMobileApi.createBot(props.environmentId, payload);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await props.onCreated(created, groupSelection);
      props.setSubmitting(false);
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, saveFailedFallback));
      props.setSubmitting(false);
    }
  };

  const handleDelete = () => {
    if (!editingBot || !props.environmentId || props.submitting || props.isDefaultBot) return;
    const copy = buildBotDeleteConfirmationCopy(editingBot, m);
    Dialog.confirm({
      title: copy.title,
      message: formatBotDeleteConfirmationMessage(copy),
      cancelText: t("Cancel", "取消"),
      confirmText: copy.confirmLabel,
      destructive: true,
      onConfirm: () => {
        if (!props.environmentId) return;
        props.setSubmitting(true);
        setErrorMessage(null);
        void botvisMobileApi
          .deleteBot(props.environmentId, editingBot.id)
          .then(async () => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            await props.onDeleted?.(editingBot);
          })
          .catch((error) => {
            setErrorMessage(resolveErrorMessage(error, t("Failed to delete Bot", "删除 Bot 失败")));
          })
          .finally(() => {
            props.setSubmitting(false);
          });
      },
    });
  };

  return (
    <SafeAreaProvider style={{ flex: 1 }}>
      <View className="flex-1 bg-sheet">
        <SafeAreaView
          edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
          style={{ flex: 1 }}
        >
          <SheetHeader
            presentation="inline"
            title={isEditing ? t("Edit Bot", "编辑 Bot") : t("Create New Bot", "新建 Bot")}
            onClose={() => {
              if (!props.submitting) props.onClose();
            }}
            dismissDisabled={props.submitting}
          />

          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            className="flex-1"
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              className="flex-1"
              contentContainerClassName="gap-4 px-5 pt-2 pb-8"
            >
              {errorMessage ? (
                <View className="rounded-2xl border border-danger/30 bg-danger/10 px-3.5 py-2.5">
                  <Text textRole="footnote" className="text-danger">
                    {errorMessage}
                  </Text>
                </View>
              ) : null}

              {/* Centered animated Bot avatar preview + randomize button */}
              <View className="items-center justify-center pt-1 pb-1">
                <View className="relative items-center justify-center px-10">
                  <BotvisMobileBotAvatar
                    avatar={avatarCode}
                    botId="create-bot-preview"
                    size={96}
                    state="idle"
                    active
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Randomize appearance", "随机外观")}
                    disabled={props.submitting}
                    hitSlop={8}
                    onPress={handleRandomizeAvatar}
                    className="absolute right-0 bottom-1 size-8 items-center justify-center rounded-full border border-border bg-grouped-card active:opacity-75"
                  >
                    <SymbolView
                      name="arrow.clockwise"
                      size={14}
                      tintColorClassName="accent-icon-muted"
                    />
                  </Pressable>
                </View>
              </View>

              {/* Bot Name Input */}
              <View className="gap-1.5">
                <TextInput
                  value={name}
                  onChangeText={(value) => {
                    setName(value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={t("Give your Bot a name", "给你的 Bot 起个名字")}
                  placeholderTextColor="#8e8e93"
                  editable={!props.submitting}
                  returnKeyType="done"
                  className="rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                />
              </View>

              {/* Shape Picker (6x2 grid) */}
              <View className="flex-row flex-wrap justify-between gap-y-2">
                {BOT_MOBILE_SHAPES.map((item) => {
                  const selected = shape === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={item.id}
                      accessibilityState={{ selected }}
                      disabled={props.submitting}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setAvatarModified(true);
                        setShape(item.id);
                      }}
                      style={{ width: "15.5%" }}
                      className={cn(
                        "aspect-square items-center justify-center rounded-2xl border active:opacity-80",
                        selected
                          ? "border-foreground/45 bg-subtle"
                          : "border-transparent bg-grouped-card/70",
                      )}
                    >
                      <BotvisMobileBotAvatar
                        avatar={encodeBotMobileAvatar(item.id, color)}
                        botId={`shape-opt-${item.id}`}
                        size={34}
                        state="idle"
                      />
                    </Pressable>
                  );
                })}
              </View>

              {/* Color Swatch Picker (6x2 grid) */}
              <View className="flex-row flex-wrap justify-between gap-y-3 px-2 pt-0.5">
                {BOT_MOBILE_COLORS.map((item) => {
                  const selected = color === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={item.id}
                      accessibilityState={{ selected }}
                      disabled={props.submitting}
                      hitSlop={6}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setAvatarModified(true);
                        setColor(item.id);
                      }}
                      style={{ width: "16.6%" }}
                      className="items-center justify-center py-0.5 active:opacity-80"
                    >
                      <View
                        className={cn(
                          "size-7 items-center justify-center rounded-full",
                          selected && "border-2 border-foreground",
                        )}
                      >
                        <View
                          className="size-5.5 rounded-full"
                          style={{ backgroundColor: item.fill }}
                        />
                      </View>
                    </Pressable>
                  );
                })}
              </View>

              {/* Default Agent & Model */}
              <View className="gap-2 border-t border-border-subtle pt-4">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                  {t("Default Agent & Model", "默认智能体与模型")}
                </Text>

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: modelPickerExpanded }}
                  disabled={props.submitting}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setModelPickerExpanded((prev) => !prev);
                  }}
                  className="flex-row items-center gap-2.5 rounded-2xl border border-border-subtle bg-grouped-card px-3.5 py-3 active:opacity-80"
                >
                  {selectedModelOption ? (
                    <ProviderIcon
                      provider={selectedModelOption.providerDriver}
                      relayProvider={selectedModelOption.relayProvider}
                      iconUrl={selectedModelOption.providerIconUrl}
                      size={18}
                    />
                  ) : (
                    <SymbolView name="robot" size={17} tintColorClassName="accent-icon-muted" />
                  )}
                  <View className="min-w-0 flex-1">
                    <Text
                      textRole="footnote"
                      numberOfLines={1}
                      className="font-t3-medium text-foreground"
                    >
                      {selectedModelOption
                        ? `${selectedModelOption.providerLabel} · ${selectedModelOption.shortName ?? selectedModelOption.label}`
                        : t("Follow system default", "跟随系统默认")}
                    </Text>
                    {!selectedModelOption && systemDefaultLabel ? (
                      <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                        {systemDefaultLabel}
                      </Text>
                    ) : null}
                  </View>
                  <SymbolView
                    name={modelPickerExpanded ? "chevron.up" : "chevron.down"}
                    size={12}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>

                {modelPickerExpanded ? (
                  <View className="overflow-hidden rounded-2xl border border-border-subtle bg-grouped-card">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: modelSelection === null }}
                      onPress={handleSelectSystemDefault}
                      className={cn(
                        "flex-row items-center justify-between px-3.5 py-2.5 active:bg-subtle",
                        modelSelection === null && "bg-primary/10",
                      )}
                    >
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="footnote"
                          className={cn(
                            "font-t3-medium",
                            modelSelection === null ? "text-primary-text" : "text-foreground",
                          )}
                        >
                          {t("Follow system default", "跟随系统默认")}
                        </Text>
                        {systemDefaultLabel ? (
                          <Text textRole="micro" className="text-foreground-muted">
                            {systemDefaultLabel}
                          </Text>
                        ) : null}
                      </View>
                      {modelSelection === null ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary-text"
                        />
                      ) : null}
                    </Pressable>

                    {orderedModelSections.length === 0 ? (
                      <View className="border-t border-border-subtle px-3.5 py-2.5">
                        <Text textRole="caption" className="text-foreground-muted">
                          {t(
                            "No provider models loaded yet. System default will be used.",
                            "暂未获取到可用模型列表，将使用系统默认设置。",
                          )}
                        </Text>
                      </View>
                    ) : (
                      orderedModelSections.map((section) => (
                        <View key={section.key} className="border-t border-border-subtle">
                          <View className="flex-row items-center gap-1.5 bg-subtle/40 px-3.5 py-1.5">
                            <ProviderIcon
                              provider={section.driver}
                              relayProvider={section.relayKind}
                              iconUrl={section.iconUrl}
                              size={13}
                            />
                            <Text
                              textRole="micro"
                              className="font-t3-semibold text-foreground-muted"
                            >
                              {section.label}
                            </Text>
                          </View>
                          {section.models
                            .filter((opt) => !opt.isHidden && !opt.isUnavailable)
                            .map((opt) => {
                              const isPicked =
                                modelSelection !== null &&
                                modelSelection.instanceId === opt.selection.instanceId &&
                                modelSelection.model === opt.selection.model;
                              return (
                                <Pressable
                                  key={opt.key}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: isPicked }}
                                  onPress={() => handleSelectModelOption(opt)}
                                  className={cn(
                                    "flex-row items-center justify-between gap-2 border-t border-border-subtle/60 px-3.5 py-2.5 active:bg-subtle",
                                    isPicked && "bg-primary/10",
                                  )}
                                >
                                  {section.useVendorIcon ? (
                                    <ModelVendorIcon
                                      vendor={inferModelVendor(opt.selection.model, opt.vendor)}
                                      fallbackLabel={opt.label}
                                      size={14}
                                    />
                                  ) : null}
                                  <Text
                                    textRole="footnote"
                                    numberOfLines={1}
                                    className={cn(
                                      "min-w-0 flex-1 pr-2",
                                      isPicked
                                        ? "font-t3-semibold text-primary-text"
                                        : "text-foreground",
                                    )}
                                  >
                                    {opt.label}
                                  </Text>
                                  {isPicked ? (
                                    <SymbolView
                                      name="checkmark"
                                      size={14}
                                      tintColorClassName="accent-primary-text"
                                    />
                                  ) : null}
                                </Pressable>
                              );
                            })}
                        </View>
                      ))
                    )}
                  </View>
                ) : null}

                {/* Reasoning / Model Option Pills when an explicit model is chosen */}
                {modelSelection && optionDescriptors.length > 0 ? (
                  <View className="gap-2 pt-0.5">
                    {optionDescriptors.map((descriptor) => {
                      if (descriptor.type === "select") {
                        return (
                          <View key={descriptor.id} className="gap-1.5">
                            <Text textRole="micro" className="px-1 text-foreground-muted">
                              {descriptor.label}
                            </Text>
                            <View className="flex-row flex-wrap gap-1.5">
                              {descriptor.options.map((opt) => {
                                const isSelected = descriptor.currentValue === opt.id;
                                return (
                                  <Pressable
                                    key={opt.id}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected: isSelected }}
                                    onPress={() => {
                                      void Haptics.selectionAsync();
                                      const nextOptions = applyProviderOptionSelection(
                                        optionDescriptors,
                                        { id: descriptor.id, value: opt.id },
                                      );
                                      if (nextOptions) {
                                        setModelSelection({
                                          ...modelSelection,
                                          options: nextOptions,
                                        });
                                      }
                                    }}
                                    className={cn(
                                      "rounded-full border px-3 py-1 active:opacity-80",
                                      isSelected
                                        ? "border-primary bg-primary/10"
                                        : "border-border-subtle bg-grouped-card",
                                    )}
                                  >
                                    <Text
                                      textRole="caption"
                                      className={cn(
                                        "font-t3-medium",
                                        isSelected ? "text-primary-text" : "text-foreground",
                                      )}
                                    >
                                      {opt.label}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                            </View>
                          </View>
                        );
                      }
                      if (descriptor.type === "boolean") {
                        const enabled = descriptor.currentValue === true;
                        return (
                          <Pressable
                            key={descriptor.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: enabled }}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              const nextOptions = applyProviderOptionSelection(optionDescriptors, {
                                id: descriptor.id,
                                value: !enabled,
                              });
                              if (nextOptions) {
                                setModelSelection({ ...modelSelection, options: nextOptions });
                              }
                            }}
                            className="flex-row items-center justify-between rounded-xl border border-border-subtle bg-grouped-card px-3 py-2 active:opacity-80"
                          >
                            <Text textRole="caption" className="font-t3-medium text-foreground">
                              {descriptor.label}
                            </Text>
                            <SymbolView
                              name={enabled ? "checkmark.circle.fill" : "circle"}
                              size={16}
                              tintColorClassName={
                                enabled ? "accent-primary-text" : "accent-icon-muted"
                              }
                            />
                          </Pressable>
                        );
                      }
                      return null;
                    })}
                  </View>
                ) : null}
              </View>

              {/* Bot Group Picker */}
              {!props.hideGroupPicker ? (
                <View className="gap-2 border-t border-border-subtle pt-4">
                  <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                    {t("Group", "所属分组")}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: groupMode === "none" }}
                      disabled={props.submitting}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setGroupMode("none");
                        setSelectedGroupId(null);
                      }}
                      className={cn(
                        "rounded-full border px-3 py-1.5 active:opacity-80",
                        groupMode === "none"
                          ? "border-primary bg-primary/10"
                          : "border-border-subtle bg-grouped-card",
                      )}
                    >
                      <Text
                        textRole="caption"
                        className={cn(
                          "font-t3-medium",
                          groupMode === "none" ? "text-primary-text" : "text-foreground",
                        )}
                      >
                        {t("Ungrouped", "未分组")}
                      </Text>
                    </Pressable>

                    {groupOptions.map((group) => {
                      const isPicked = groupMode === "existing" && selectedGroupId === group.id;
                      return (
                        <Pressable
                          key={group.id}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isPicked }}
                          disabled={props.submitting}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setGroupMode("existing");
                            setSelectedGroupId(group.id);
                          }}
                          className={cn(
                            "flex-row items-center gap-1 rounded-full border px-3 py-1.5 active:opacity-80",
                            isPicked
                              ? "border-primary bg-primary/10"
                              : "border-border-subtle bg-grouped-card",
                          )}
                        >
                          <SymbolView
                            name="folder"
                            size={12}
                            tintColorClassName={
                              isPicked ? "accent-primary-text" : "accent-icon-muted"
                            }
                          />
                          <Text
                            textRole="caption"
                            numberOfLines={1}
                            className={cn(
                              "max-w-[180px] font-t3-medium",
                              isPicked ? "text-primary-text" : "text-foreground",
                            )}
                          >
                            {group.parentName ? `${group.parentName} / ${group.name}` : group.name}
                          </Text>
                        </Pressable>
                      );
                    })}

                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: groupMode === "new" }}
                      disabled={props.submitting}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setGroupMode("new");
                        setSelectedGroupId(null);
                      }}
                      className={cn(
                        "flex-row items-center gap-1 rounded-full border px-3 py-1.5 active:opacity-80",
                        groupMode === "new"
                          ? "border-primary bg-primary/10"
                          : "border-dashed border-border bg-grouped-card",
                      )}
                    >
                      <SymbolView
                        name="folder.badge.plus"
                        size={12}
                        tintColorClassName={
                          groupMode === "new" ? "accent-primary-text" : "accent-icon-muted"
                        }
                      />
                      <Text
                        textRole="caption"
                        className={cn(
                          "font-t3-medium",
                          groupMode === "new" ? "text-primary-text" : "text-foreground-muted",
                        )}
                      >
                        {t("New Group", "新建分组")}
                      </Text>
                    </Pressable>
                  </View>

                  {groupMode === "new" ? (
                    <View className="gap-2 pt-1">
                      <TextInput
                        value={newGroupName}
                        onChangeText={(value) => {
                          setNewGroupName(value);
                          if (errorMessage) setErrorMessage(null);
                        }}
                        placeholder={t("New group name", "输入新分组名称")}
                        placeholderTextColor="#8e8e93"
                        editable={!props.submitting}
                        maxLength={40}
                        className="rounded-xl border border-border-subtle bg-grouped-card px-3.5 py-2.5 text-sm text-foreground"
                      />
                      {level1Groups.length > 0 ? (
                        <View className="flex-row flex-wrap items-center gap-1.5">
                          <Text textRole="micro" className="text-foreground-muted">
                            {t("Parent:", "父分组：")}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setNewGroupParentId(null);
                            }}
                            className={cn(
                              "rounded-full border px-2.5 py-1",
                              newGroupParentId === null
                                ? "border-primary bg-primary/10"
                                : "border-border-subtle bg-grouped-card",
                            )}
                          >
                            <Text
                              textRole="micro"
                              className={
                                newGroupParentId === null
                                  ? "font-t3-medium text-primary-text"
                                  : "text-foreground-muted"
                              }
                            >
                              {t("Top level", "一级分组")}
                            </Text>
                          </Pressable>
                          {level1Groups.map((parent) => {
                            const picked = newGroupParentId === parent.id;
                            return (
                              <Pressable
                                key={parent.id}
                                accessibilityRole="button"
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  setNewGroupParentId(parent.id);
                                }}
                                className={cn(
                                  "rounded-full border px-2.5 py-1",
                                  picked
                                    ? "border-primary bg-primary/10"
                                    : "border-border-subtle bg-grouped-card",
                                )}
                              >
                                <Text
                                  textRole="micro"
                                  numberOfLines={1}
                                  className={
                                    picked
                                      ? "font-t3-medium text-primary-text"
                                      : "text-foreground-muted"
                                  }
                                >
                                  {parent.name}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {/* Collapsible Advanced Options */}
              <View className="border-t border-border-subtle pt-3">
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: advancedExpanded }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setAdvancedExpanded((prev) => !prev);
                  }}
                  className="flex-row items-center justify-between px-1 py-1 active:opacity-75"
                >
                  <View className="flex-row items-center gap-1.5">
                    <SymbolView
                      name="slider.horizontal.3"
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                    <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                      {t("More options (optional)", "更多选项（可选）")}
                    </Text>
                  </View>
                  <SymbolView
                    name={advancedExpanded ? "chevron.up" : "chevron.down"}
                    size={12}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>

                {advancedExpanded ? (
                  <View className="gap-3.5 pt-3">
                    <View className="gap-1.5">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-medium text-foreground-muted"
                      >
                        {t("Role label", "角色标签")}
                      </Text>
                      <TextInput
                        value={roleLabel}
                        onChangeText={setRoleLabel}
                        placeholder={t(
                          "e.g. Release Lead, SEO Analyst",
                          "例如：发布负责人、数据分析",
                        )}
                        placeholderTextColor="#8e8e93"
                        editable={!props.submitting}
                        returnKeyType="next"
                        className="rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                      />
                    </View>

                    <View className="gap-1.5">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-medium text-foreground-muted"
                      >
                        {t("Description", "简介")}
                      </Text>
                      <TextInput
                        value={description}
                        onChangeText={setDescription}
                        placeholder={t(
                          "What does this Bot focus on?",
                          "一句话描述这个 Bot 擅长处理的事务",
                        )}
                        placeholderTextColor="#8e8e93"
                        editable={!props.submitting}
                        multiline
                        numberOfLines={2}
                        textAlignVertical="top"
                        className="min-h-[68px] rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                      />
                    </View>

                    <View className="gap-1.5">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-medium text-foreground-muted"
                      >
                        {t("Instructions", "工作指令")}
                      </Text>
                      <TextInput
                        value={instructions}
                        onChangeText={setInstructions}
                        placeholder={
                          isProtectedInstructions
                            ? t(
                                "This store app's core instructions are maintained by the developer and cannot be edited directly.",
                                "该商店应用的核心工作流由开发者维护，暂不支持直接修改。",
                              )
                            : t(
                                "Standing rules, tone, or workflow preferences...",
                                "常驻规则、输出风格或默认工作流要求...",
                              )
                        }
                        placeholderTextColor="#8e8e93"
                        editable={!props.submitting && !isProtectedInstructions}
                        multiline
                        numberOfLines={3}
                        textAlignVertical="top"
                        className={cn(
                          "min-h-[88px] rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground",
                          isProtectedInstructions && "opacity-60",
                        )}
                      />
                    </View>

                    <View className="gap-2">
                      <Text
                        textRole="caption"
                        className="px-1 font-t3-medium text-foreground-muted"
                      >
                        {t("Project scope", "作用项目范围")}
                      </Text>
                      <View className="flex-row gap-2">
                        {(
                          [
                            {
                              mode: "all",
                              label: t("All projects", "全部项目"),
                              icon: "globe",
                            },
                            {
                              mode: "explicit",
                              label: t("Selected projects", "指定项目"),
                              icon: "folder",
                            },
                          ] as const
                        ).map((option) => {
                          const selected = scopeMode === option.mode;
                          return (
                            <Pressable
                              key={option.mode}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                              disabled={props.submitting}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setScopeMode(option.mode);
                                if (errorMessage) setErrorMessage(null);
                              }}
                              className={cn(
                                "flex-1 flex-row items-center justify-center gap-1.5 rounded-2xl border px-3 py-2.5 active:opacity-80",
                                selected
                                  ? "border-primary bg-primary/10"
                                  : "border-border-subtle bg-grouped-card",
                              )}
                            >
                              <SymbolView
                                name={option.icon}
                                size={14}
                                tintColorClassName={
                                  selected ? "accent-primary-text" : "accent-icon-muted"
                                }
                              />
                              <Text
                                textRole="footnote"
                                className={cn(
                                  "font-t3-medium",
                                  selected ? "text-primary-text" : "text-foreground",
                                )}
                              >
                                {option.label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      {scopeMode === "explicit" ? (
                        props.projects.length === 0 ? (
                          <Text textRole="caption" className="px-1 text-foreground-muted">
                            {t(
                              "No projects available yet. Switch to All projects to continue.",
                              "当前环境暂无可选项目，请切回“全部项目”。",
                            )}
                          </Text>
                        ) : (
                          <View className="flex-row flex-wrap gap-2 pt-1">
                            {props.projects.map((project) => {
                              const isPicked = selectedProjectIds.includes(project.id);
                              return (
                                <Pressable
                                  key={project.id}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: isPicked }}
                                  disabled={props.submitting}
                                  onPress={() => toggleProjectId(project.id)}
                                  className={cn(
                                    "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-80",
                                    isPicked
                                      ? "border-primary bg-primary/10"
                                      : "border-border-subtle bg-grouped-card",
                                  )}
                                >
                                  <SymbolView
                                    name={isPicked ? "checkmark.circle.fill" : "folder"}
                                    size={13}
                                    tintColorClassName={
                                      isPicked ? "accent-primary-text" : "accent-icon-muted"
                                    }
                                  />
                                  <Text
                                    textRole="caption"
                                    numberOfLines={1}
                                    className={cn(
                                      "max-w-[180px] font-t3-medium",
                                      isPicked ? "text-primary-text" : "text-foreground",
                                    )}
                                  >
                                    {project.name}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        )
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </View>

              {!isEditing ? (
                <Text textRole="micro" className="px-2 text-center text-foreground-muted">
                  {t(
                    "After creating, AI will guide you to refine its role.",
                    "创建后 AI 会根据名称自动提问引导你完善职责。",
                  )}
                </Text>
              ) : !props.isDefaultBot ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={props.submitting}
                  onPress={handleDelete}
                  className="mt-2 items-center justify-center rounded-2xl border border-danger-border bg-danger py-3 active:opacity-75"
                >
                  <Text textRole="footnote" className="font-t3-semibold text-danger-foreground">
                    {t("Delete Bot", "删除 Bot")}
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>

            <View className="border-t border-border-subtle px-5 py-3.5">
              <Button
                tone="primary"
                label={
                  props.submitting
                    ? isEditing
                      ? t("Saving...", "保存中...")
                      : t("Creating...", "创建中...")
                    : isEditing
                      ? t("Save Changes", "保存修改")
                      : t("Create Bot", "创建 Bot")
                }
                disabled={!canSubmit}
                onPress={() => void handleSubmit()}
              />
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}
