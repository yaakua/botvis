import {
  describeAutoMemoryNotice,
  formatAutoMemoryHeadline,
  formatAutoMemoryScopeLabel,
  formatAutoMemoryUndoLabel,
} from "@t3tools/shared/botvisAutoMemory";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useBotvisMobileLocale, useBotvisMobileText } from "./i18n";
import { formatChoiceCardSubmission } from "./threadContext.logic";
import type {
  BotAutoMemoryEntry,
  BotChoiceCard,
  BotProjectActionProposal,
  BotQuickCommandProposal,
  ProjectInstance,
} from "./types";

export interface BotProjectActionInlineCardMobileProps {
  readonly proposal: BotProjectActionProposal;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly busy?: boolean | undefined;
  readonly canOperateThread: boolean;
  readonly onOpenSheet: () => void;
  readonly onCancel: () => void;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
}

export function BotProjectActionInlineCardMobile({
  proposal,
  projectsById,
  busy = false,
  canOperateThread,
  onOpenSheet,
  onCancel,
  onOpenTask,
}: BotProjectActionInlineCardMobileProps) {
  const t = useBotvisMobileText();
  const displayIds =
    proposal.status === "confirmed"
      ? (proposal.confirmedProjectIds ?? [])
      : proposal.suggestedProjectIds;
  const displayNames = displayIds
    .map((id) => projectsById.get(id)?.name ?? id)
    .filter((name) => name.length > 0);

  if (proposal.status === "cancelled") {
    return (
      <View className="mt-2.5 flex-row items-center gap-1.5 self-start rounded-xl border border-border-subtle bg-subtle/60 px-3 py-2">
        <SymbolView name="folder" size={13} tintColorClassName="accent-icon-muted" />
        <Text textRole="micro" className="text-foreground-secondary">
          {t("Project operation cancelled. Continuing chat.", "已取消项目操作，继续当前对话。")}
        </Text>
      </View>
    );
  }

  if (proposal.status === "confirmed") {
    return (
      <View className="mt-2.5 flex-row flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-card px-3.5 py-2.5">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView name="checkmark.circle" size={15} tintColorClassName="accent-foreground" />
          <Text
            textRole="footnote"
            numberOfLines={2}
            className="min-w-0 flex-1 font-t3-medium text-foreground"
          >
            {t(
              `Confirmed for ${displayNames.length} project(s): ${displayNames.join(", ")}`,
              `已确认操作 ${displayNames.length} 个项目：${displayNames.join("、")}`,
            )}
          </Text>
        </View>
        {proposal.createdTaskId && onOpenTask ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void Haptics.selectionAsync();
              onOpenTask(proposal.createdTaskId!);
            }}
            className="shrink-0 rounded-lg border border-border bg-subtle px-2.5 py-1.5 active:opacity-80"
          >
            <Text textRole="micro" className="font-t3-medium text-foreground">
              {t("View task", "查看任务")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <View className="mt-2.5 gap-2.5 rounded-2xl border border-amber-500/40 bg-card p-3.5">
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView name="folder.fill" size={14} tintColor="#f59e0b" />
          <Text textRole="footnote" className="min-w-0 flex-1 font-t3-semibold text-foreground">
            {proposal.title}
          </Text>
        </View>
        <View className="shrink-0 rounded-full bg-adaptive-amber-500-a12-a16 px-2 py-0.5">
          <Text textRole="micro" className="font-t3-medium text-adaptive-amber-700-300">
            {t("Needs confirmation", "待确认项目")}
          </Text>
        </View>
      </View>

      {proposal.reason ? (
        <Text textRole="micro" className="leading-4 text-foreground-secondary">
          {proposal.reason}
        </Text>
      ) : null}

      {displayNames.length > 0 ? (
        <View className="flex-row flex-wrap gap-1.5">
          {displayNames.map((name) => (
            <View
              key={name}
              className="rounded-lg border border-border-subtle bg-subtle px-2 py-0.5"
            >
              <Text textRole="micro" className="font-t3-medium text-foreground">
                {name}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View className="flex-row flex-wrap items-center gap-2 pt-0.5">
        <Pressable
          accessibilityRole="button"
          disabled={!canOperateThread || busy}
          onPress={() => {
            void Haptics.selectionAsync();
            onOpenSheet();
          }}
          className={cn(
            "rounded-xl bg-amber-500 px-3.5 py-2 active:opacity-80",
            (!canOperateThread || busy) && "opacity-50",
          )}
        >
          <Text textRole="micro" className="font-t3-bold text-white">
            {t("Select & Confirm Projects", "确认要操作的项目")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canOperateThread || busy}
          onPress={() => {
            void Haptics.selectionAsync();
            onCancel();
          }}
          className={cn(
            "rounded-xl border border-border bg-subtle px-3.5 py-2 active:opacity-80",
            (!canOperateThread || busy) && "opacity-50",
          )}
        >
          <Text textRole="micro" className="font-t3-medium text-foreground">
            {t("Cancel", "取消")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export interface BotChoiceCardMobileProps {
  readonly card: BotChoiceCard;
  readonly disabled?: boolean | undefined;
  readonly onSubmit: (formattedReply: string) => void;
}

export function BotChoiceCardMobile({
  card,
  disabled = false,
  onSubmit,
}: BotChoiceCardMobileProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const isZh = locale === "zh";
  const isSingle = card.selectionMode === "single";
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [customText, setCustomText] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const toggleOption = (optionId: string) => {
    if (disabled || submitted) return;
    void Haptics.selectionAsync();
    if (isSingle) {
      setSelectedIds((prev) => (prev[0] === optionId ? [] : [optionId]));
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId],
    );
  };

  const canSubmit =
    !disabled && !submitted && (selectedIds.length > 0 || customText.trim().length > 0);

  const handleSubmit = () => {
    if (!canSubmit) return;
    const formatted = formatChoiceCardSubmission(card, selectedIds, customText, isZh);
    if (!formatted) return;
    void Haptics.selectionAsync();
    setSubmitted(true);
    onSubmit(formatted);
  };

  return (
    <View className="mt-2.5 gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
      <View className="flex-row items-start justify-between gap-2">
        <Text textRole="footnote" className="min-w-0 flex-1 font-t3-semibold text-foreground">
          {card.question}
        </Text>
        <View className="shrink-0 rounded-md border border-border-subtle bg-subtle px-1.5 py-0.5">
          <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
            {isSingle ? t("Single choice", "单选") : t("Multi-select", "多选")}
          </Text>
        </View>
      </View>

      <View className="gap-1.5">
        {card.options.map((option) => {
          const isSelected = selectedIds.includes(option.id);
          return (
            <Pressable
              key={option.id}
              accessibilityRole={isSingle ? "radio" : "checkbox"}
              accessibilityState={{ checked: isSelected, disabled: disabled || submitted }}
              disabled={disabled || submitted}
              onPress={() => toggleOption(option.id)}
              className={cn(
                "flex-row items-start gap-2.5 rounded-xl border px-3 py-2.5 active:opacity-80",
                isSelected
                  ? "border-amber-500/60 bg-amber-500/[0.08]"
                  : "border-border-subtle bg-sheet",
                (disabled || submitted) && "opacity-60",
              )}
            >
              <View
                className={cn(
                  "mt-0.5 size-4 shrink-0 items-center justify-center border",
                  isSingle ? "rounded-full" : "rounded-[4px]",
                  isSelected ? "border-amber-500 bg-amber-500" : "border-border bg-card",
                )}
              >
                {isSelected ? (
                  isSingle ? (
                    <View className="size-1.5 rounded-full bg-white" />
                  ) : (
                    <SymbolView name="checkmark" size={10} tintColor="#ffffff" />
                  )
                ) : null}
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text textRole="footnote" className="font-t3-medium text-foreground">
                  {option.label}
                </Text>
                {option.description ? (
                  <Text textRole="micro" className="leading-4 text-foreground-secondary">
                    {option.description}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>

      {card.allowCustomInput !== false ? (
        <TextInput
          value={customText}
          onChangeText={setCustomText}
          editable={!disabled && !submitted}
          placeholder={
            card.customInputPlaceholder ??
            t("Add custom goals or preferences (optional)…", "补充其他需求或偏好（可选）…")
          }
          placeholderTextColor="#8e8e93"
          className="rounded-xl border border-border-subtle bg-sheet px-3 py-2 text-xs text-foreground"
        />
      ) : null}

      <View className="flex-row items-center justify-between gap-2 pt-0.5">
        <Text textRole="micro" className="text-foreground-secondary">
          {submitted
            ? t("Sent", "已发送")
            : selectedIds.length > 0
              ? t(`Selected ${selectedIds.length}`, `已选 ${selectedIds.length} 项`)
              : isSingle
                ? t("Pick an option or enter a note", "选择一项或直接输入补充")
                : t("Pick one or more options", "可多选，或直接输入补充")}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={!canSubmit}
          onPress={handleSubmit}
          className={cn(
            "rounded-xl bg-amber-500 px-3.5 py-1.5 active:opacity-80",
            !canSubmit && "opacity-50",
          )}
        >
          <Text textRole="micro" className="font-t3-bold text-white">
            {card.submitLabel ?? t("Send selection", "发送选择")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export interface BotQuickCommandProposalCardMobileProps {
  readonly proposal: BotQuickCommandProposal;
  readonly busy?: boolean | undefined;
  readonly canOperateThread: boolean;
  readonly onResolve: (decision: "accept" | "reject") => void;
}

export function BotQuickCommandProposalCardMobile({
  proposal,
  busy = false,
  canOperateThread,
  onResolve,
}: BotQuickCommandProposalCardMobileProps) {
  const t = useBotvisMobileText();

  if (proposal.status === "accepted") {
    return (
      <View className="mt-2.5 flex-row items-center gap-1.5 self-start rounded-xl border border-border-subtle bg-card px-3 py-2">
        <SymbolView name="checkmark.circle" size={14} tintColorClassName="accent-foreground" />
        <Text textRole="micro" className="font-t3-medium text-foreground">
          {t("Quick command saved", "已保存快捷指令")} · {proposal.title}
        </Text>
      </View>
    );
  }

  if (proposal.status === "rejected") {
    return (
      <View className="mt-2.5 flex-row items-center gap-1.5 self-start rounded-xl border border-border-subtle bg-subtle/60 px-3 py-2">
        <Text textRole="micro" className="text-foreground-secondary">
          {t("Quick command proposal dismissed", "已忽略快捷指令提议")}
        </Text>
      </View>
    );
  }

  return (
    <View className="mt-2.5 gap-2.5 rounded-2xl border border-border-subtle bg-card p-3.5">
      <View className="flex-row items-start justify-between gap-2">
        <Text textRole="footnote" className="min-w-0 flex-1 font-t3-semibold text-foreground">
          {proposal.title}
        </Text>
        <View className="shrink-0 rounded-full bg-subtle px-2 py-0.5">
          <Text textRole="micro" className="font-t3-medium text-foreground-secondary">
            {t("Quick command", "快捷指令提议")}
          </Text>
        </View>
      </View>

      {proposal.reason ? (
        <Text textRole="micro" className="leading-4 text-foreground-secondary">
          {proposal.reason}
        </Text>
      ) : null}

      <View className="gap-1.5">
        {proposal.items.slice(0, 4).map((item) => (
          <View
            key={`${item.name}:${item.command}`}
            className="gap-0.5 rounded-xl border border-border-subtle bg-sheet px-2.5 py-2"
          >
            <Text textRole="micro" className="font-t3-semibold text-foreground">
              {item.name}
            </Text>
            <Text textRole="micro" numberOfLines={2} className="text-foreground-tertiary">
              {item.command}
            </Text>
          </View>
        ))}
      </View>

      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          disabled={!canOperateThread || busy}
          onPress={() => {
            void Haptics.selectionAsync();
            onResolve("accept");
          }}
          className={cn(
            "rounded-xl bg-amber-500 px-3.5 py-2 active:opacity-80",
            (!canOperateThread || busy) && "opacity-50",
          )}
        >
          <Text textRole="micro" className="font-t3-bold text-white">
            {busy ? t("Saving…", "保存中…") : t("Save", "保存")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canOperateThread || busy}
          onPress={() => {
            void Haptics.selectionAsync();
            onResolve("reject");
          }}
          className={cn(
            "rounded-xl border border-border bg-subtle px-3.5 py-2 active:opacity-80",
            (!canOperateThread || busy) && "opacity-50",
          )}
        >
          <Text textRole="micro" className="font-t3-medium text-foreground">
            {t("Dismiss", "忽略")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export interface BotAutoMemoryStripMobileProps {
  readonly memories: ReadonlyArray<BotAutoMemoryEntry>;
  readonly busyMemoryId: string | null;
  readonly canOperateThread: boolean;
  readonly onRevert: (memory: BotAutoMemoryEntry) => void;
  readonly onRestore: (memory: BotAutoMemoryEntry) => void;
}

export function BotAutoMemoryStripMobile({
  memories,
  busyMemoryId,
  canOperateThread,
  onRevert,
  onRestore,
}: BotAutoMemoryStripMobileProps) {
  const t = useBotvisMobileText();
  const locale = useBotvisMobileLocale();
  const isZh = locale === "zh";

  if (memories.length === 0) return null;

  return (
    <View className="mt-2 gap-1.5">
      {memories.map((memory) => {
        const notice = describeAutoMemoryNotice(memory);
        const busy = busyMemoryId === memory.id;
        return (
          <View
            key={memory.id}
            className={cn(
              "flex-row items-center justify-between gap-2 rounded-xl border px-3 py-2",
              notice.isReverted
                ? "border-border-subtle bg-subtle/50"
                : "border-emerald-500/30 bg-emerald-500/[0.06]",
            )}
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                <SymbolView
                  name={notice.isReverted ? "arrow.uturn.backward" : "brain"}
                  size={12}
                  tintColor={notice.isReverted ? "#8e8e93" : "#10b981"}
                />
                <Text
                  textRole="micro"
                  className={cn(
                    "font-t3-semibold",
                    notice.isReverted ? "text-foreground-secondary" : "text-foreground",
                  )}
                >
                  {formatAutoMemoryHeadline(notice.kind, isZh)}
                </Text>
                <View className="rounded-md border border-border-subtle bg-card/80 px-1.5 py-0.5">
                  <Text textRole="micro" className="text-foreground-secondary">
                    {formatAutoMemoryScopeLabel(notice.scope, isZh)}
                  </Text>
                </View>
              </View>
              <Text textRole="micro" numberOfLines={1} className="text-foreground-secondary">
                {notice.text}
              </Text>
            </View>

            {notice.canRevert ? (
              <Pressable
                accessibilityRole="button"
                disabled={!canOperateThread || busy}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onRevert(memory);
                }}
                className={cn(
                  "shrink-0 rounded-lg border border-border bg-card px-2.5 py-1.5 active:opacity-80",
                  (!canOperateThread || busy) && "opacity-50",
                )}
              >
                <Text textRole="micro" className="font-t3-medium text-foreground">
                  {busy
                    ? t("Undoing…", "撤销中…")
                    : formatAutoMemoryUndoLabel(notice.hasPreviousVersion, isZh)}
                </Text>
              </Pressable>
            ) : notice.canRestore ? (
              <Pressable
                accessibilityRole="button"
                disabled={!canOperateThread || busy}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onRestore(memory);
                }}
                className={cn(
                  "shrink-0 rounded-lg border border-border bg-card px-2.5 py-1.5 active:opacity-80",
                  (!canOperateThread || busy) && "opacity-50",
                )}
              >
                <Text textRole="micro" className="font-t3-medium text-foreground">
                  {busy ? t("Restoring…", "恢复中…") : t("Restore", "恢复")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
