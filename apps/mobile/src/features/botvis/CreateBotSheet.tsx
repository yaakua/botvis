import type { EnvironmentId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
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

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { botvisMobileApi } from "./api";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import type { BotProjectScope, BotRosterItem, ProjectInstance } from "./types";

export interface CreateBotSheetProps {
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly onClose: () => void;
  readonly onCreated: (bot: BotRosterItem) => void | Promise<void>;
}

type ScopeMode = "all" | "explicit";

function resolveErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function CreateBotSheet(props: CreateBotSheetProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const [name, setName] = useState("");
  const [roleLabel, setRoleLabel] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [scopeMode, setScopeMode] = useState<ScopeMode>("all");
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<string>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!props.visible) return;
    setName("");
    setRoleLabel("");
    setDescription("");
    setInstructions("");
    setScopeMode("all");
    setSelectedProjectIds([]);
    setSubmitting(false);
    setErrorMessage(null);
  }, [props.visible]);

  const trimmedName = name.trim();
  const canSubmit =
    !submitting &&
    props.environmentId !== null &&
    trimmedName.length > 0 &&
    (scopeMode === "all" || selectedProjectIds.length > 0);

  const toggleProjectId = (projectId: string) => {
    void Haptics.selectionAsync();
    setSelectedProjectIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  const handleSubmit = async () => {
    if (!props.environmentId || !trimmedName || submitting) return;
    if (scopeMode === "explicit" && selectedProjectIds.length === 0) {
      setErrorMessage(t("Select at least one project.", "请至少选择一个关联项目。"));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const projectScope: BotProjectScope =
        scopeMode === "explicit"
          ? { mode: "explicit", projectIds: [...selectedProjectIds] }
          : { mode: "all" };
      const created = await botvisMobileApi.createBot(props.environmentId, {
        name: trimmedName,
        customRoleLabel: roleLabel.trim() || undefined,
        description: description.trim() || undefined,
        instructions: instructions.trim() || undefined,
        projectScope,
        autoOnboard: true,
        locale,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await props.onCreated(created);
    } catch (error) {
      setErrorMessage(resolveErrorMessage(error, t("Failed to create Bot", "创建 Bot 失败")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle={Platform.OS === "ios" ? "pageSheet" : "fullScreen"}
      onRequestClose={() => {
        if (!submitting) props.onClose();
      }}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-sheet">
          <SafeAreaView
            edges={Platform.OS === "ios" ? ["bottom"] : ["top", "bottom"]}
            style={{ flex: 1 }}
          >
          <SheetHeader
            title={t("New Bot", "创建 Bot")}
            subtitle={t(
              "Define a Bot for cross-project or domain collaboration",
              "创建一个负责跨项目或特定领域的专属 Bot",
            )}
            onClose={() => {
              if (!submitting) props.onClose();
            }}
          />

          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            className="flex-1"
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              className="flex-1"
              contentContainerClassName="gap-4 px-5 pt-4 pb-8"
            >
              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                  {t("Name *", "名称 *")}
                </Text>
                <TextInput
                  value={name}
                  onChangeText={(value) => {
                    setName(value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={t("e.g. Growth Ops, Code Reviewer", "例如：前端审查助手、增长运营")}
                  placeholderTextColor="#8e8e93"
                  editable={!submitting}
                  autoFocus
                  returnKeyType="next"
                  className="rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                  {t("Role label (optional)", "角色标签（可选）")}
                </Text>
                <TextInput
                  value={roleLabel}
                  onChangeText={setRoleLabel}
                  placeholder={t("e.g. Release Lead, SEO Analyst", "例如：发布负责人、数据分析")}
                  placeholderTextColor="#8e8e93"
                  editable={!submitting}
                  returnKeyType="next"
                  className="rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                  {t("Description (optional)", "简介（可选）")}
                </Text>
                <TextInput
                  value={description}
                  onChangeText={setDescription}
                  placeholder={t(
                    "What does this Bot focus on?",
                    "一句话描述这个 Bot 擅长处理的事务",
                  )}
                  placeholderTextColor="#8e8e93"
                  editable={!submitting}
                  multiline
                  numberOfLines={2}
                  textAlignVertical="top"
                  className="min-h-[72px] rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                />
              </View>

              <View className="gap-1.5">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
                  {t("Instructions (optional)", "工作指令（可选）")}
                </Text>
                <TextInput
                  value={instructions}
                  onChangeText={setInstructions}
                  placeholder={t(
                    "Standing rules, tone, or workflow preferences...",
                    "常驻规则、输出风格或默认工作流要求...",
                  )}
                  placeholderTextColor="#8e8e93"
                  editable={!submitting}
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                  className="min-h-[96px] rounded-2xl border border-border-subtle bg-grouped-card px-4 py-3 text-base text-foreground"
                />
              </View>

              <View className="gap-2">
                <Text textRole="caption" className="px-1 font-t3-medium text-foreground-muted">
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
                        disabled={submitting}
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
                          tintColorClassName={selected ? "accent-primary-text" : "accent-icon-muted"}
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
                            disabled={submitting}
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

              {errorMessage ? (
                <View className="rounded-2xl border border-danger/30 bg-danger/10 px-3.5 py-2.5">
                  <Text textRole="footnote" className="text-danger">
                    {errorMessage}
                  </Text>
                </View>
              ) : null}
            </ScrollView>

            <View className="border-t border-border-subtle px-5 py-3.5">
              <Button
                tone="primary"
                label={submitting ? t("Creating...", "创建中...") : t("Create Bot", "创建 Bot")}
                disabled={!canSubmit}
                onPress={() => void handleSubmit()}
              />
            </View>
          </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
