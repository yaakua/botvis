import { useId } from "react";
import {
  resolveMemoryRecallMode,
  type BotMemoryCategory,
  type BotMemoryEntry,
  type BotMemoryRecallMode,
} from "@botvis/contracts";

import { Badge } from "~/components/ui/badge";
import { BOTVIS_V02_LABELS, MEMORY_CATEGORY_LABELS, useBotvisText } from "../i18n.ts";

export function MemoryCategoryBadge({ category }: Pick<BotMemoryEntry, "category">) {
  const t = useBotvisText();
  if (!category) return null;
  const label = MEMORY_CATEGORY_LABELS[category];
  return (
    <Badge size="sm" variant="secondary">
      {Array.isArray(label) ? t(label[0], label[1]) : category}
    </Badge>
  );
}

export function MemoryRecallBadge({ entry }: { readonly entry: BotMemoryEntry }) {
  const t = useBotvisText();
  if (entry.status && entry.status !== "active") return null;
  const mode = resolveMemoryRecallMode(entry);
  const label = BOTVIS_V02_LABELS.memoryRecall[mode];
  return (
    <Badge size="sm" variant={mode === "always" ? "info" : "outline"}>
      {t(label[0], label[1])}
    </Badge>
  );
}

export function MemoryRecallField({
  value,
  onChange,
  category,
  userLocked = false,
}: {
  readonly value: BotMemoryRecallMode;
  readonly onChange: (value: BotMemoryRecallMode) => void;
  readonly category?: BotMemoryCategory | undefined;
  readonly userLocked?: boolean;
}) {
  const t = useBotvisText();
  const hintId = useId();
  const forced = userLocked && category === "constraint";
  const automatic = resolveMemoryRecallMode({ category, userLocked, recallMode: "auto" });
  const label = BOTVIS_V02_LABELS.memoryRecall[automatic];
  const autoLabel = t(label[0], label[1]);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label className="flex items-center gap-2 text-xs font-medium text-foreground">
        {t("Recall", "加载方式")}
        <select
          className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground disabled:opacity-70"
          aria-describedby={hintId}
          disabled={forced}
          value={forced ? "always" : value}
          onChange={(event) => onChange(event.target.value as BotMemoryRecallMode)}
        >
          <option value="auto">{t(`Auto (${autoLabel})`, `自动（${autoLabel}）`)}</option>
          <option value="always">{t(...BOTVIS_V02_LABELS.memoryRecall.always)}</option>
          <option value="on_demand">{t(...BOTVIS_V02_LABELS.memoryRecall.on_demand)}</option>
        </select>
      </label>
      <span id={hintId} className="text-[11px] text-muted-foreground">
        {forced
          ? t(
              "Locked constraints are always included. Unlock to change this.",
              "锁定的约束始终常驻，解锁后可更改。",
            )
          : value === "auto"
            ? t(
                "Summary stays in the progressive index and full content loads on demand. Only locked constraints inline automatically.",
                "默认仅将摘要放入记忆索引，正文按需加载；仅锁定的约束会自动常驻。",
              )
            : value === "always"
              ? t(
                  "Include this memory whenever its scope applies.",
                  "在适用范围内始终带上这条记忆。",
                )
              : t("Load this memory only when relevant.", "仅在与当前问题相关时加载这条记忆。")}
      </span>
    </div>
  );
}
