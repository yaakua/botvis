import { useState } from "react";
import { CheckIcon } from "lucide-react";
import type { BotChoiceCard, BotChoiceOption, BotChoiceSelectionMode } from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AnimatedNumber } from "~/components/ui/motion";
import { useBotvisText } from "../i18n.ts";

export function extractMessageChoiceCard(
  meta: Record<string, unknown> | undefined,
): BotChoiceCard | null {
  if (!meta) return null;

  const rawCard = meta.choiceCard;
  if (rawCard && typeof rawCard === "object" && !Array.isArray(rawCard)) {
    const record = rawCard as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.trim() : "";
    const rawOptions = Array.isArray(record.options) ? record.options : [];
    const options: BotChoiceOption[] = [];
    for (let i = 0; i < rawOptions.length; i += 1) {
      const item = rawOptions[i];
      if (!item || typeof item !== "object") continue;
      const opt = item as Record<string, unknown>;
      const label = typeof opt.label === "string" ? opt.label.trim() : "";
      if (!label) continue;
      const id = typeof opt.id === "string" && opt.id.trim() ? opt.id.trim() : `opt-${i + 1}`;
      const description =
        typeof opt.description === "string" && opt.description.trim()
          ? opt.description.trim()
          : undefined;
      options.push(description ? { id, label, description } : { id, label });
    }
    if (question && options.length >= 2) {
      const selectionMode: BotChoiceSelectionMode =
        record.selectionMode === "single" ? "single" : "multiple";
      return {
        question,
        selectionMode,
        options,
        allowCustomInput:
          typeof record.allowCustomInput === "boolean" ? record.allowCustomInput : true,
        ...(typeof record.customInputPlaceholder === "string" &&
        record.customInputPlaceholder.trim()
          ? { customInputPlaceholder: record.customInputPlaceholder.trim() }
          : {}),
        ...(typeof record.submitLabel === "string" && record.submitLabel.trim()
          ? { submitLabel: record.submitLabel.trim() }
          : {}),
      };
    }
  }

  // Backward compatibility for existing onboarding messages created before choiceCard existed.
  if (meta.kind === "bot_onboarding" && Array.isArray(meta.suggestedDirections)) {
    const directions = meta.suggestedDirections.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    if (directions.length >= 2) {
      const isEn = meta.locale === "en";
      return {
        question: isEn
          ? "Which directions would you like me to focus on?"
          : "你希望我重点负责哪些方向？",
        selectionMode: "multiple",
        options: directions.map((dir, index) => ({
          id: `legacy-${index + 1}`,
          label: dir.trim(),
        })),
        allowCustomInput: true,
      };
    }
  }

  return null;
}

export function formatChoiceCardSubmission(
  card: BotChoiceCard,
  selectedIds: ReadonlyArray<string>,
  customText: string,
  isZh: boolean,
): string {
  const selectedOptions = card.options.filter((opt) => selectedIds.includes(opt.id));
  const trimmedCustom = customText.trim();
  const sep = isZh ? "：" : ": ";

  if (selectedOptions.length === 0) {
    return trimmedCustom;
  }

  if (selectedOptions.length === 1 && !trimmedCustom) {
    const only = selectedOptions[0]!;
    return only.description ? `${only.label}${sep}${only.description}` : only.label;
  }

  const lines = selectedOptions.map((opt) =>
    opt.description ? `- ${opt.label}${sep}${opt.description}` : `- ${opt.label}`,
  );
  if (trimmedCustom) {
    lines.push(isZh ? `补充：${trimmedCustom}` : `Note: ${trimmedCustom}`);
  }
  return lines.join("\n");
}

interface BotChoiceCardViewProps {
  readonly card: BotChoiceCard;
  readonly disabled?: boolean;
  readonly onSubmit: (formattedReply: string) => void;
}

export function BotChoiceCardView({ card, disabled = false, onSubmit }: BotChoiceCardViewProps) {
  const t = useBotvisText();
  const isZh = t("en", "zh") === "zh";
  const isSingle = card.selectionMode === "single";
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [customText, setCustomText] = useState("");

  const toggleOption = (optionId: string) => {
    if (disabled) return;
    if (isSingle) {
      setSelectedIds((prev) => (prev[0] === optionId ? [] : [optionId]));
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId],
    );
  };

  const canSubmit = selectedIds.length > 0 || customText.trim().length > 0;

  const handleSubmit = () => {
    if (disabled || !canSubmit) return;
    const formatted = formatChoiceCardSubmission(card, selectedIds, customText, isZh);
    if (!formatted) return;
    onSubmit(formatted);
  };

  return (
    <div
      className="mt-3 space-y-3 rounded-xl border border-border bg-card p-3.5"
      data-botvis-choice-card=""
      data-selection-mode={card.selectionMode}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold text-foreground">{card.question}</p>
        <span className="shrink-0 rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
          {isSingle ? t("Single choice", "单选") : t("Multi-select", "多选")}
        </span>
      </div>

      <div
        className="space-y-1.5"
        role={isSingle ? "radiogroup" : "group"}
        aria-label={card.question}
      >
        {card.options.map((option) => {
          const isSelected = selectedIds.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role={isSingle ? "radio" : "checkbox"}
              aria-checked={isSelected}
              disabled={disabled}
              onClick={() => toggleOption(option.id)}
              className={`flex w-full cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,transform] duration-200 ease-(--ease-spring-snappy) active:scale-[0.99] motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 ${
                isSelected
                  ? "border-primary/50 bg-primary/6 text-foreground"
                  : "border-border/70 bg-background/40 text-foreground hover:border-border hover:bg-accent/40"
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-[border-color,background-color,transform] duration-240 ease-(--ease-spring-bouncy) motion-reduce:transition-none ${
                  isSingle ? "rounded-full" : "rounded-[4px]"
                } ${
                  isSelected
                    ? "scale-100 border-primary bg-primary text-primary-foreground"
                    : "border-muted-foreground/40 bg-background"
                }`}
              >
                {isSelected ? (
                  isSingle ? (
                    <span className="motion-blur-pop size-1.5 rounded-full bg-current" />
                  ) : (
                    <CheckIcon className="motion-blur-pop size-3 stroke-[2.5]" />
                  )
                ) : null}
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-[13px] font-medium leading-snug text-foreground">
                  {option.label}
                </span>
                {option.description ? (
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      {card.allowCustomInput !== false ? (
        <Input
          size="sm"
          value={customText}
          disabled={disabled}
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder={
            card.customInputPlaceholder ??
            t("Add custom goals or preferences (optional)...", "补充其他需求或偏好（可选）...")
          }
        />
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          {selectedIds.length > 0 ? (
            isZh ? (
              <>
                已选{" "}
                <AnimatedNumber
                  value={selectedIds.length}
                  className="font-medium text-foreground"
                />{" "}
                项
              </>
            ) : (
              <>
                Selected{" "}
                <AnimatedNumber
                  value={selectedIds.length}
                  className="font-medium text-foreground"
                />
              </>
            )
          ) : isSingle ? (
            t("Pick an option or enter a note", "选择一项或直接输入补充")
          ) : (
            t("Pick one or more options", "可多选，或直接输入补充")
          )}
        </span>
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={disabled || !canSubmit}
          onClick={handleSubmit}
        >
          {card.submitLabel ?? t("Confirm", "确认选择")}
        </Button>
      </div>
    </div>
  );
}
