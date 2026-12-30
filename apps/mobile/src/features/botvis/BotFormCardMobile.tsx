import {
  buildInitialFormValues,
  collectFormAttachments,
  extractSelectedDataTableIds,
  formatFormSubmissionForChat,
  normalizeSubmittedValues,
  parseDelimitedText,
  serializeTableToCsv,
  serializeTableToJson,
  validateFormValues,
  type BotFormCard,
  type BotFormCsvImportValue,
  type BotFormField,
  type BotFormOption,
  type BotFormTableRow,
  type BotFormUploadedFileValue,
} from "@t3tools/client-runtime/bot-form-card";
import { pickComposerFiles, type DraftComposerAttachment } from "../../lib/composerImages";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Pressable, Share, TextInput, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { DrawerSafeHorizontalScrollView } from "./PhoneDrawerHorizontalScrollGuard";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";

export interface BotFormCardMobileProps {
  readonly card: BotFormCard;
  readonly disabled?: boolean | undefined;
  readonly onSubmitChat: (
    formattedReply: string,
    values: Record<string, unknown>,
    attachments?: DraftComposerAttachment[],
  ) => Promise<void> | void;
  readonly onSubmitMcpTool?:
    | ((input: {
        card: BotFormCard;
        values: Record<string, unknown>;
      }) => Promise<{ summary?: string | undefined; notifyChatText?: string | undefined }>)
    | undefined;
}

function formatUnknownError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function shouldRenderCompactChips(options: ReadonlyArray<BotFormOption>): boolean {
  return (
    options.length > 0 &&
    options.length <= 4 &&
    options.every((opt) => !opt.description && opt.label.length <= 12)
  );
}

async function pickBotFormFiles(
  multiple: boolean,
): Promise<ReadonlyArray<BotFormUploadedFileValue> | null> {
  const [{ getDocumentAsync }, { File }] = await Promise.all([
    import("expo-document-picker"),
    import("expo-file-system"),
  ]);
  const result = await getDocumentAsync({
    copyToCacheDirectory: true,
    multiple,
  });
  if (result.canceled || !result.assets?.length) return null;
  const picked: BotFormUploadedFileValue[] = [];
  for (const asset of result.assets) {
    const mimeType = asset.mimeType ?? "application/octet-stream";
    const isText =
      mimeType.startsWith("text/") || /\.(json|csv|tsv|md|txt|xml|yaml|yml)$/i.test(asset.name);
    const file = new File(asset.uri);
    if (isText) {
      const contentText = await file.text();
      picked.push({
        name: asset.name,
        size: asset.size ?? contentText.length,
        mimeType: mimeType || "text/plain",
        contentText: contentText.slice(0, 200_000),
      });
    } else {
      const dataBase64 = await file.base64();
      picked.push({
        name: asset.name,
        size: asset.size ?? Math.round((dataBase64.length * 3) / 4),
        mimeType,
        dataBase64: dataBase64.slice(0, 700_000),
      });
    }
  }
  return picked;
}

async function pickBotFormCsv(): Promise<{
  readonly text: string;
  readonly parsed: BotFormCsvImportValue;
} | null> {
  const [{ getDocumentAsync }, { File }] = await Promise.all([
    import("expo-document-picker"),
    import("expo-file-system"),
  ]);
  const result = await getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
  });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return null;
  const text = await new File(asset.uri).text();
  return { text, parsed: parseDelimitedText(text, asset.name) };
}

async function exportContentOnMobile(
  fileName: string,
  content: string,
  mimeType: string,
): Promise<void> {
  try {
    const [{ File, Paths }, Sharing] = await Promise.all([
      import("expo-file-system"),
      import("expo-sharing"),
    ]);
    const available = await Sharing.isAvailableAsync();
    if (available) {
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const file = new File(Paths.cache, safeName);
      file.write(content);
      await Sharing.shareAsync(file.uri, {
        mimeType,
        dialogTitle: fileName,
      });
      return;
    }
  } catch {
    // Fall back to system Share sheet with text payload.
  }
  await Share.share({
    title: fileName,
    message: content,
  });
}

export function BotFormCardMobile({
  card,
  disabled = false,
  onSubmitChat,
  onSubmitMcpTool,
}: BotFormCardMobileProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const isZh = locale === "zh";

  const [attachments] = useState(() => new WeakMap<object, DraftComposerAttachment>());
  const [values, setValues] = useState<Record<string, unknown>>(() => buildInitialFormValues(card));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [lockedSubmitted, setLockedSubmitted] = useState(Boolean(card.submitted));
  const [submitSummary, setSubmitSummary] = useState<string | null>(card.submissionSummary ?? null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState<Record<string, string>>({});
  const [csvRawText, setCsvRawText] = useState<Record<string, string>>({});

  const isSubmitted = Boolean(card.submitted) || lockedSubmitted;
  const effectiveSummary =
    card.submissionSummary === "Submitted" ? null : (card.submissionSummary ?? submitSummary);
  const displayedValues =
    card.submitted && card.submittedValues && !lockedSubmitted ? card.submittedValues : values;
  const isLocked = disabled || isSubmitted || submitting;

  const hasInteractiveInputs = useMemo(
    () => card.fields.some((f) => f.type !== "export_action"),
    [card.fields],
  );

  const setFieldValue = (name: string, nextValue: unknown) => {
    setActivePresetId(null);
    setValues((prev) => ({ ...prev, [name]: nextValue }));
    setErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  };

  const applyPreset = (presetId: string, presetValues: Record<string, unknown>) => {
    if (isLocked) return;
    void Haptics.selectionAsync();
    setActivePresetId(presetId);
    setValues((prev) => ({ ...prev, ...presetValues }));
    setErrors({});
  };

  const handlePickFiles = async (field: BotFormField) => {
    if (isLocked) return;
    const multiple = Boolean(field.multiple);
    const isToolSubmission = card.submitTarget?.mode === "mcp_tool";
    let picked: ReadonlyArray<BotFormUploadedFileValue> | null = null;
    try {
      if (!isToolSubmission) {
        const result = await pickComposerFiles({ existingCount: 0, multiple });
        setSubmitError(result.error);
        if (!result.files.length) return;
        picked = result.files.map((file) => {
          const item = { name: file.name, size: file.sizeBytes, mimeType: file.mimeType };
          attachments.set(item, file);
          return item;
        });
      } else {
        picked = await pickBotFormFiles(multiple);
      }
    } catch (err) {
      setSubmitError(formatUnknownError(err));
      return;
    }
    if (!picked) return;
    void Haptics.selectionAsync();
    setFieldValue(field.name, multiple ? picked : picked.slice(0, 1));
  };

  const handlePickCsv = async (field: BotFormField) => {
    if (isLocked) return;
    let picked: { readonly text: string; readonly parsed: BotFormCsvImportValue } | null = null;
    try {
      picked = await pickBotFormCsv();
    } catch (err) {
      setSubmitError(formatUnknownError(err));
      return;
    }
    if (!picked) return;
    void Haptics.selectionAsync();
    setCsvRawText((prev) => ({ ...prev, [field.name]: picked.text }));
    setFieldValue(field.name, picked.parsed.totalRows > 0 ? picked.parsed : null);
  };

  const handleSubmit = async () => {
    if (isLocked) return;
    const validationErrors = validateFormValues(card, displayedValues, isZh);
    if (Object.keys(validationErrors).length > 0) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setErrors(validationErrors);
      return;
    }

    const normalized = normalizeSubmittedValues(card, displayedValues);
    const mcpTarget =
      card.submitTarget?.mode === "mcp_tool" && onSubmitMcpTool ? card.submitTarget : null;
    const fallbackMcpSummary = mcpTarget
      ? t(
          `Submitted to ${mcpTarget.appSlug}.${mcpTarget.toolName}`,
          `已提交到关联系统 ${mcpTarget.appSlug}.${mcpTarget.toolName}`,
        )
      : "";
    const alsoNotifyChat = Boolean(mcpTarget?.alsoNotifyChat);
    const formattedChat = mcpTarget ? "" : formatFormSubmissionForChat(card, normalized, isZh);
    const chatSummary = t("Submitted to conversation", "已提交并回传给 AI");

    const submitMcp = mcpTarget ? onSubmitMcpTool : undefined;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (submitMcp) {
        const result = await submitMcp({ card, values: normalized });
        setLockedSubmitted(true);
        let summaryText = fallbackMcpSummary;
        if (result.summary) {
          summaryText = result.summary;
        }
        setSubmitSummary(summaryText);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        if (alsoNotifyChat) {
          const notifyText = result.notifyChatText;
          if (notifyText) {
            await onSubmitChat(notifyText, normalized);
          }
        }
      } else {
        await onSubmitChat(
          formattedChat,
          normalized,
          collectFormAttachments(card, displayedValues, attachments),
        );
        setLockedSubmitted(true);
        setSubmitSummary(chatSummary);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    } catch (err) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setSubmitError(formatUnknownError(err));
    }
    setSubmitting(false);
  };

  return (
    <View
      testID={`botvis-form-card-${card.id}`}
      className="mt-2.5 gap-3 rounded-2xl border border-border-subtle bg-card p-3.5"
    >
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1 gap-1">
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="slider.horizontal.3" size={14} tintColor="#f59e0b" />
            <Text textRole="footnote" className="min-w-0 flex-1 font-t3-semibold text-foreground">
              {card.title}
            </Text>
          </View>
          {card.description ? (
            <Text textRole="micro" className="leading-4 text-foreground-secondary">
              {card.description}
            </Text>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-1.5">
          {card.submitTarget?.mode === "mcp_tool" ? (
            <View className="rounded-md border border-border-subtle bg-subtle px-1.5 py-0.5">
              <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
                {t(`MCP · ${card.submitTarget.appSlug}`, `MCP · ${card.submitTarget.appSlug}`)}
              </Text>
            </View>
          ) : null}
          {isSubmitted ? (
            <View className="flex-row items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5">
              <SymbolView
                name={{ ios: "lock.fill", android: "lock" }}
                size={10}
                tintColor="#10b981"
              />
              <Text textRole="micro" className="font-t3-medium text-emerald-500">
                {t("Submitted", "已提交锁定")}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {card.presets && card.presets.length > 0 && !isSubmitted ? (
        <View className="gap-1.5">
          <View className="flex-row items-center gap-1">
            <SymbolView name="bolt.circle" size={12} tintColor="#f59e0b" />
            <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
              {t("Quick presets", "快捷预设")}
            </Text>
          </View>
          <View className="flex-row flex-wrap gap-1.5">
            {card.presets.map((preset) => {
              const isPresetActive = activePresetId === preset.id;
              return (
                <Pressable
                  key={preset.id}
                  accessibilityRole="button"
                  disabled={isLocked}
                  onPress={() => applyPreset(preset.id, preset.values)}
                  className={cn(
                    "rounded-xl border px-2.5 py-1.5 active:opacity-80",
                    isPresetActive
                      ? "border-amber-500/70 bg-amber-500/[0.12]"
                      : "border-border-subtle bg-sheet",
                    isLocked && "opacity-60",
                  )}
                >
                  <Text
                    textRole="micro"
                    className={cn(
                      "font-t3-semibold",
                      isPresetActive ? "text-amber-500" : "text-foreground",
                    )}
                  >
                    {preset.label}
                  </Text>
                  {preset.description ? (
                    <Text textRole="micro" className="mt-0.5 text-foreground-secondary">
                      {preset.description}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View className="gap-3">
        {card.fields.map((field) => {
          const val = displayedValues[field.name];
          const fieldError = errors[field.name];

          return (
            <View key={field.name} className="gap-1.5">
              <View className="gap-0.5">
                <Text textRole="micro" className="font-t3-semibold text-foreground">
                  {field.label}
                  {field.required ? <Text className="text-rose-500"> *</Text> : null}
                </Text>
                {field.description ? (
                  <Text textRole="micro" className="leading-4 text-foreground-secondary">
                    {field.description}
                  </Text>
                ) : null}
              </View>

              {field.type === "text" || field.type === "date" || field.type === "number" ? (
                <TextInput
                  editable={!isLocked}
                  keyboardType={field.type === "number" ? "numeric" : "default"}
                  value={val === null || val === undefined ? "" : String(val)}
                  placeholder={
                    field.placeholder ??
                    (field.type === "date" ? t("YYYY-MM-DD", "YYYY-MM-DD") : undefined)
                  }
                  placeholderTextColor="#8e8e93"
                  onChangeText={(text) => setFieldValue(field.name, text)}
                  className={cn(
                    "rounded-xl border border-border-subtle bg-sheet px-3 py-2 text-xs text-foreground",
                    isLocked && "opacity-60",
                  )}
                />
              ) : null}

              {field.type === "textarea" ? (
                <TextInput
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                  editable={!isLocked}
                  value={typeof val === "string" ? val : ""}
                  placeholder={field.placeholder}
                  placeholderTextColor="#8e8e93"
                  onChangeText={(text) => setFieldValue(field.name, text)}
                  className={cn(
                    "min-h-[72px] rounded-xl border border-border-subtle bg-sheet px-3 py-2 text-xs text-foreground",
                    isLocked && "opacity-60",
                  )}
                />
              ) : null}

              {field.type === "select"
                ? (() => {
                    const options = field.options ?? [];
                    const compact = card.fields.length > 1 && shouldRenderCompactChips(options);
                    return (
                      <View
                        accessibilityRole="radiogroup"
                        accessibilityLabel={field.label}
                        className={compact ? "flex-row flex-wrap gap-1.5" : "gap-1.5"}
                      >
                        {options.map((opt) => {
                          const active = val === opt.value;
                          if (compact) {
                            return (
                              <Pressable
                                key={opt.value}
                                accessibilityRole="radio"
                                accessibilityState={{ checked: active, disabled: isLocked }}
                                disabled={isLocked}
                                onPress={() => {
                                  void Haptics.selectionAsync();
                                  setFieldValue(field.name, opt.value);
                                }}
                                className={cn(
                                  "rounded-xl border px-3 py-1.5 active:opacity-80",
                                  active
                                    ? "border-amber-500/70 bg-amber-500/[0.12]"
                                    : "border-border-subtle bg-sheet",
                                  isLocked && "opacity-60",
                                )}
                              >
                                <Text
                                  textRole="micro"
                                  className={cn(
                                    "font-t3-medium",
                                    active ? "text-amber-500" : "text-foreground",
                                  )}
                                >
                                  {opt.label}
                                </Text>
                              </Pressable>
                            );
                          }
                          return (
                            <Pressable
                              key={opt.value}
                              accessibilityRole="radio"
                              accessibilityState={{ checked: active, disabled: isLocked }}
                              disabled={isLocked}
                              onPress={() => {
                                void Haptics.selectionAsync();
                                setFieldValue(field.name, opt.value);
                              }}
                              className={cn(
                                "flex-row items-start gap-2.5 rounded-xl border px-3 py-2.5 active:opacity-80",
                                active
                                  ? "border-amber-500/60 bg-amber-500/[0.08]"
                                  : "border-border-subtle bg-sheet",
                                isLocked && "opacity-60",
                              )}
                            >
                              <View
                                className={cn(
                                  "mt-0.5 size-4 shrink-0 items-center justify-center rounded-full border",
                                  active
                                    ? "border-amber-500 bg-amber-500"
                                    : "border-border bg-card",
                                )}
                              >
                                {active ? (
                                  <View className="size-1.5 rounded-full bg-white" />
                                ) : null}
                              </View>
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text
                                  textRole="footnote"
                                  className="font-t3-medium text-foreground"
                                >
                                  {opt.label}
                                </Text>
                                {opt.description ? (
                                  <Text
                                    textRole="micro"
                                    className="leading-4 text-foreground-secondary"
                                  >
                                    {opt.description}
                                  </Text>
                                ) : null}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>
                    );
                  })()
                : null}

              {field.type === "multi_select"
                ? (() => {
                    const options = field.options ?? [];
                    const compact = card.fields.length > 1 && shouldRenderCompactChips(options);
                    const selectedList = Array.isArray(val) ? (val as string[]) : [];
                    return (
                      <View
                        accessibilityLabel={field.label}
                        className={compact ? "flex-row flex-wrap gap-1.5" : "gap-1.5"}
                      >
                        {options.map((opt) => {
                          const selected = selectedList.includes(opt.value);
                          const toggleItem = () => {
                            void Haptics.selectionAsync();
                            const next = selected
                              ? selectedList.filter((item) => item !== opt.value)
                              : [...selectedList, opt.value];
                            setFieldValue(field.name, next);
                          };
                          if (compact) {
                            return (
                              <Pressable
                                key={opt.value}
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: selected, disabled: isLocked }}
                                disabled={isLocked}
                                onPress={toggleItem}
                                className={cn(
                                  "flex-row items-center gap-1.5 rounded-xl border px-3 py-1.5 active:opacity-80",
                                  selected
                                    ? "border-amber-500/70 bg-amber-500/[0.12]"
                                    : "border-border-subtle bg-sheet",
                                  isLocked && "opacity-60",
                                )}
                              >
                                {selected ? (
                                  <SymbolView name="checkmark" size={11} tintColor="#f59e0b" />
                                ) : null}
                                <Text
                                  textRole="micro"
                                  className={cn(
                                    "font-t3-medium",
                                    selected ? "text-amber-500" : "text-foreground",
                                  )}
                                >
                                  {opt.label}
                                </Text>
                              </Pressable>
                            );
                          }
                          return (
                            <Pressable
                              key={opt.value}
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: selected, disabled: isLocked }}
                              disabled={isLocked}
                              onPress={toggleItem}
                              className={cn(
                                "flex-row items-start gap-2.5 rounded-xl border px-3 py-2.5 active:opacity-80",
                                selected
                                  ? "border-amber-500/60 bg-amber-500/[0.08]"
                                  : "border-border-subtle bg-sheet",
                                isLocked && "opacity-60",
                              )}
                            >
                              <View
                                className={cn(
                                  "mt-0.5 size-4 shrink-0 items-center justify-center rounded-[4px] border",
                                  selected
                                    ? "border-amber-500 bg-amber-500"
                                    : "border-border bg-card",
                                )}
                              >
                                {selected ? (
                                  <SymbolView name="checkmark" size={10} tintColor="#ffffff" />
                                ) : null}
                              </View>
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text
                                  textRole="footnote"
                                  className="font-t3-medium text-foreground"
                                >
                                  {opt.label}
                                </Text>
                                {opt.description ? (
                                  <Text
                                    textRole="micro"
                                    className="leading-4 text-foreground-secondary"
                                  >
                                    {opt.description}
                                  </Text>
                                ) : null}
                              </View>
                            </Pressable>
                          );
                        })}
                      </View>
                    );
                  })()
                : null}

              {field.type === "toggle" ? (
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: Boolean(val), disabled: isLocked }}
                  disabled={isLocked}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setFieldValue(field.name, !val);
                  }}
                  className={cn(
                    "flex-row items-center justify-between self-start gap-3 rounded-xl border px-3 py-2 active:opacity-80",
                    val
                      ? "border-amber-500/60 bg-amber-500/[0.1]"
                      : "border-border-subtle bg-sheet",
                    isLocked && "opacity-60",
                  )}
                >
                  <Text
                    textRole="micro"
                    className={cn(
                      "font-t3-medium",
                      val ? "text-amber-500" : "text-foreground-secondary",
                    )}
                  >
                    {val ? t("Enabled", "已开启") : t("Disabled", "已关闭")}
                  </Text>
                  <View
                    className={cn(
                      "h-5 w-9 justify-center rounded-full px-0.5",
                      val ? "items-end bg-amber-500" : "items-start bg-border",
                    )}
                  >
                    <View className="size-4 rounded-full bg-white" />
                  </View>
                </Pressable>
              ) : null}

              {field.type === "file_upload" ? (
                <View className="gap-1.5">
                  <Pressable
                    accessibilityRole="button"
                    disabled={isLocked}
                    onPress={() => void handlePickFiles(field)}
                    className={cn(
                      "flex-row items-center gap-1.5 self-start rounded-xl border border-dashed border-border bg-sheet px-3 py-2 active:opacity-80",
                      isLocked && "opacity-60",
                    )}
                  >
                    <SymbolView
                      name="tray.and.arrow.up"
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                    <Text textRole="micro" className="font-t3-medium text-foreground">
                      {t("Choose file(s)", "选择文件")}
                    </Text>
                  </Pressable>
                  {Array.isArray(val) && val.length > 0 ? (
                    <View className="flex-row flex-wrap gap-1.5">
                      {(val as BotFormUploadedFileValue[]).map((file) => (
                        <View
                          key={`${file.name}-${file.size}-${file.mimeType}`}
                          className="rounded-lg border border-border-subtle bg-subtle px-2 py-1"
                        >
                          <Text textRole="micro" className="text-foreground">
                            {t(
                              `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`,
                              `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`,
                            )}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {field.type === "csv_import" ? (
                <View className="gap-2 rounded-xl border border-border-subtle bg-sheet p-2.5">
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Pressable
                      accessibilityRole="button"
                      disabled={isLocked}
                      onPress={() => void handlePickCsv(field)}
                      className={cn(
                        "flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 active:opacity-80",
                        isLocked && "opacity-60",
                      )}
                    >
                      <SymbolView name="doc.text" size={13} tintColor="#f59e0b" />
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("Import CSV / TSV", "导入 CSV / TSV 文件")}
                      </Text>
                    </Pressable>
                    <Text textRole="micro" className="text-foreground-secondary">
                      {t("or paste below", "或直接粘贴表格文本")}
                    </Text>
                  </View>
                  <TextInput
                    multiline
                    numberOfLines={3}
                    textAlignVertical="top"
                    editable={!isLocked}
                    value={csvRawText[field.name] ?? ""}
                    placeholder={
                      field.placeholder ??
                      t(
                        "name,amount,status\nAcme,1200,active",
                        "名称,金额,状态\n示例客户,1200,跟进中",
                      )
                    }
                    placeholderTextColor="#8e8e93"
                    onChangeText={(text) => {
                      setCsvRawText((prev) => ({ ...prev, [field.name]: text }));
                      const parsed = parseDelimitedText(text, null);
                      setFieldValue(field.name, parsed.totalRows > 0 ? parsed : null);
                    }}
                    className={cn(
                      "min-h-[68px] rounded-lg border border-border-subtle bg-card px-2.5 py-2 text-xs text-foreground",
                      isLocked && "opacity-60",
                    )}
                  />
                  {val && typeof val === "object" && "headers" in val
                    ? (() => {
                        const csv = val as BotFormCsvImportValue;
                        const previewRows = csv.rows.slice(0, field.maxPreviewRows ?? 5);
                        return (
                          <View className="gap-1.5">
                            <Text textRole="micro" className="text-foreground-secondary">
                              {csv.fileName ? `${csv.fileName} · ` : ""}
                              {t(
                                `Parsed ${csv.totalRows} row(s), ${csv.headers.length} column(s)`,
                                `已解析 ${csv.totalRows} 行 · ${csv.headers.length} 列`,
                              )}
                            </Text>
                            <DrawerSafeHorizontalScrollView showsHorizontalScrollIndicator>
                              <View className="rounded-lg border border-border-subtle bg-card">
                                <View className="flex-row border-b border-border-subtle bg-subtle/60">
                                  {csv.headers.map((header) => (
                                    <Text
                                      key={header}
                                      textRole="micro"
                                      numberOfLines={1}
                                      className="w-24 px-2 py-1.5 font-t3-semibold text-foreground"
                                    >
                                      {header}
                                    </Text>
                                  ))}
                                </View>
                                {previewRows.map((row) => (
                                  <View
                                    key={csv.headers.map((h) => row[h] ?? "").join("\u001f")}
                                    className="flex-row border-b border-border-subtle/50 last:border-b-0"
                                  >
                                    {csv.headers.map((header) => (
                                      <Text
                                        key={header}
                                        textRole="micro"
                                        numberOfLines={1}
                                        className="w-24 px-2 py-1.5 text-foreground"
                                      >
                                        {row[header] ?? ""}
                                      </Text>
                                    ))}
                                  </View>
                                ))}
                              </View>
                            </DrawerSafeHorizontalScrollView>
                          </View>
                        );
                      })()
                    : null}
                </View>
              ) : null}

              {field.type === "data_table"
                ? (() => {
                    const rows: ReadonlyArray<BotFormTableRow> = field.rows ?? [];
                    const cols =
                      field.columns && field.columns.length > 0
                        ? field.columns
                        : rows.length > 0
                          ? Object.keys(rows[0]!)
                              .filter((k) => k !== "id")
                              .map((key) => ({ key, label: key }))
                          : [];
                    const selectedIds = new Set(extractSelectedDataTableIds(val));
                    const selectable = field.selectable !== false;
                    const query = (tableFilter[field.name] ?? "").trim().toLowerCase();
                    const filteredRows = query
                      ? rows.filter((row) =>
                          cols.some((col) =>
                            String(row[col.key] ?? "")
                              .toLowerCase()
                              .includes(query),
                          ),
                        )
                      : rows;
                    const allFilteredSelected =
                      filteredRows.length > 0 &&
                      filteredRows.every((row) => selectedIds.has(String(row.id)));

                    return (
                      <View className="gap-1.5">
                        {rows.length > 5 ? (
                          <View className="flex-row items-center gap-2 rounded-xl border border-border-subtle bg-sheet px-2.5 py-1.5">
                            <SymbolView
                              name="magnifyingglass"
                              size={12}
                              tintColorClassName="accent-icon-muted"
                            />
                            <TextInput
                              value={tableFilter[field.name] ?? ""}
                              placeholder={t("Filter rows...", "筛选表格行...")}
                              placeholderTextColor="#8e8e93"
                              onChangeText={(text) =>
                                setTableFilter((prev) => ({ ...prev, [field.name]: text }))
                              }
                              className="min-w-0 flex-1 text-xs text-foreground"
                            />
                          </View>
                        ) : null}
                        <DrawerSafeHorizontalScrollView showsHorizontalScrollIndicator>
                          <View className="rounded-xl border border-border-subtle bg-sheet">
                            <View className="flex-row items-center border-b border-border-subtle bg-subtle/60 px-2 py-1.5">
                              {selectable ? (
                                <Pressable
                                  accessibilityRole="checkbox"
                                  accessibilityLabel={t("Select all rows", "全选当前行")}
                                  accessibilityState={{
                                    checked: allFilteredSelected,
                                    disabled: isLocked,
                                  }}
                                  disabled={isLocked}
                                  onPress={() => {
                                    void Haptics.selectionAsync();
                                    const next = new Set(selectedIds);
                                    if (allFilteredSelected) {
                                      for (const r of filteredRows) next.delete(String(r.id));
                                    } else {
                                      for (const r of filteredRows) next.add(String(r.id));
                                    }
                                    setFieldValue(field.name, Array.from(next));
                                  }}
                                  className="mr-2 size-5 items-center justify-center"
                                >
                                  <View
                                    className={cn(
                                      "size-4 items-center justify-center rounded-[4px] border",
                                      allFilteredSelected
                                        ? "border-amber-500 bg-amber-500"
                                        : "border-border bg-card",
                                    )}
                                  >
                                    {allFilteredSelected ? (
                                      <SymbolView name="checkmark" size={10} tintColor="#ffffff" />
                                    ) : null}
                                  </View>
                                </Pressable>
                              ) : null}
                              {cols.map((col) => (
                                <Text
                                  key={col.key}
                                  textRole="micro"
                                  numberOfLines={1}
                                  className="w-28 px-1.5 font-t3-semibold text-foreground"
                                >
                                  {col.label}
                                </Text>
                              ))}
                            </View>
                            {filteredRows.map((row) => {
                              const checked = selectedIds.has(String(row.id));
                              return (
                                <Pressable
                                  key={row.id}
                                  disabled={!selectable || isLocked}
                                  onPress={() => {
                                    if (!selectable || isLocked) return;
                                    void Haptics.selectionAsync();
                                    const next = new Set(selectedIds);
                                    if (checked) next.delete(String(row.id));
                                    else next.add(String(row.id));
                                    setFieldValue(field.name, Array.from(next));
                                  }}
                                  className={cn(
                                    "flex-row items-center border-b border-border-subtle/50 px-2 py-2 last:border-b-0",
                                    checked && "bg-amber-500/[0.08]",
                                  )}
                                >
                                  {selectable ? (
                                    <View className="mr-2 size-5 items-center justify-center">
                                      <View
                                        className={cn(
                                          "size-4 items-center justify-center rounded-[4px] border",
                                          checked
                                            ? "border-amber-500 bg-amber-500"
                                            : "border-border bg-card",
                                        )}
                                      >
                                        {checked ? (
                                          <SymbolView
                                            name="checkmark"
                                            size={10}
                                            tintColor="#ffffff"
                                          />
                                        ) : null}
                                      </View>
                                    </View>
                                  ) : null}
                                  {cols.map((col) => (
                                    <Text
                                      key={col.key}
                                      textRole="micro"
                                      numberOfLines={2}
                                      className="w-28 px-1.5 text-foreground"
                                    >
                                      {row[col.key] === null || row[col.key] === undefined
                                        ? ""
                                        : String(row[col.key])}
                                    </Text>
                                  ))}
                                </Pressable>
                              );
                            })}
                          </View>
                        </DrawerSafeHorizontalScrollView>
                        {selectable ? (
                          <Text textRole="micro" className="text-foreground-secondary">
                            {t(
                              `Selected ${selectedIds.size} of ${rows.length} row(s)`,
                              `已勾选 ${selectedIds.size} / ${rows.length} 行`,
                            )}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })()
                : null}

              {field.type === "export_action" ? (
                <View className="flex-row flex-wrap items-center gap-2">
                  {(field.exportFormats ?? ["csv", "json"]).includes("csv") ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        const csv = serializeTableToCsv(field.columns, field.rows ?? []);
                        const base = field.exportFileName ?? field.name;
                        void exportContentOnMobile(`${base}.csv`, csv, "text/csv");
                      }}
                      className="flex-row items-center gap-1.5 rounded-xl border border-border bg-subtle px-3 py-1.5 active:opacity-80"
                    >
                      <SymbolView
                        name="tray.and.arrow.down"
                        size={12}
                        tintColorClassName="accent-foreground"
                      />
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("Export CSV", "一键导出 CSV")}
                      </Text>
                    </Pressable>
                  ) : null}
                  {(field.exportFormats ?? ["csv", "json"]).includes("json") ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void Haptics.selectionAsync();
                        const json = serializeTableToJson(field.rows ?? []);
                        const base = field.exportFileName ?? field.name;
                        void exportContentOnMobile(`${base}.json`, json, "application/json");
                      }}
                      className="flex-row items-center gap-1.5 rounded-xl border border-border bg-subtle px-3 py-1.5 active:opacity-80"
                    >
                      <SymbolView
                        name="tray.and.arrow.down"
                        size={12}
                        tintColorClassName="accent-foreground"
                      />
                      <Text textRole="micro" className="font-t3-medium text-foreground">
                        {t("Export JSON", "一键导出 JSON")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {fieldError ? (
                <Text textRole="micro" className="font-t3-medium text-rose-500">
                  {fieldError}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>

      {submitError ? (
        <View className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2">
          <Text textRole="micro" className="text-rose-500">
            {submitError}
          </Text>
        </View>
      ) : null}

      {isSubmitted ? (
        <View className="flex-row items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.08] px-3 py-2">
          <SymbolView name="checkmark.circle" size={14} tintColor="#10b981" />
          <Text textRole="micro" className="min-w-0 flex-1 font-t3-medium text-emerald-500">
            {effectiveSummary ?? t("Form submitted and locked", "表单已提交并锁定")}
          </Text>
        </View>
      ) : hasInteractiveInputs ? (
        <View className="flex-row items-center justify-end pt-0.5">
          <Pressable
            accessibilityRole="button"
            disabled={isLocked}
            onPress={() => void handleSubmit()}
            className={cn(
              "rounded-xl bg-amber-500 px-4 py-2 active:opacity-80",
              isLocked && "opacity-50",
            )}
          >
            <Text textRole="micro" className="font-t3-bold text-white">
              {submitting
                ? t("Submitting...", "提交中...")
                : (card.submitLabel ?? t("Submit", "确认提交"))}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
