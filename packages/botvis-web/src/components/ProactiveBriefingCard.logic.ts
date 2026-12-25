import {
  extractProactiveBriefingCard,
  type ProactiveBriefingCard,
  type ProactiveCategory,
  type ProactiveFeedbackAction,
  type ProactiveSourceRef,
  type ProactiveSuggestion,
  type ProactiveSuggestionStatus,
} from "@botvis/contracts";

export { extractProactiveBriefingCard };

export const PROACTIVE_CATEGORY_LABELS: Readonly<
  Record<ProactiveCategory, readonly [string, string]>
> = {
  forgotten_followup: ["Forgotten Follow-up", "遗忘提醒"],
  progress_followup: ["Progress Follow-up", "进度跟进"],
  risk_warning: ["Risk Warning", "风险预警"],
  behavior_efficiency: ["Efficiency Insight", "效率建议"],
  cross_project_opportunity: ["Cross-Project Opportunity", "跨项目机会"],
  personal_care: ["Personal Care", "个人关怀"],
};

export const PROACTIVE_STATUS_LABELS: Readonly<
  Record<ProactiveSuggestionStatus, readonly [string, string]>
> = {
  pending: ["Pending", "待处理"],
  accepted: ["In Progress", "已开始处理"],
  snoozed: ["Snoozed", "已稍后提醒"],
  completed: ["Done", "已完成"],
  paused: ["Paused", "已搁置"],
  dismissed: ["Dismissed", "已忽略"],
  muted_category: ["Category Muted", "已不再提醒此类"],
};

export const PROACTIVE_PASS_LABELS: Readonly<Record<string, readonly [string, string]>> = {
  post_turn: ["Post-turn analysis", "对话后分析"],
  periodic: ["Periodic check", "定期检查"],
  daily_deep: ["Daily deep pass", "每日深度分析"],
  manual: ["Manual run", "手动分析"],
};

export type SnoozePresetId = "3h" | "tomorrow_9am" | "next_monday_9am";

export interface SnoozePreset {
  readonly id: SnoozePresetId;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly untilIso: string;
}

export function computeSnoozePresets(now: Date = new Date()): ReadonlyArray<SnoozePreset> {
  const threeHours = new Date(now.getTime() + 3 * 3_600_000);

  const tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  if (tomorrow.getTime() <= now.getTime()) {
    tomorrow.setDate(tomorrow.getDate() + 1);
  }

  const nextMonday = new Date(now.getTime());
  const day = nextMonday.getDay(); // 0 = Sun, 1 = Mon, ...
  const daysUntilMonday = day === 0 ? 1 : 8 - day;
  nextMonday.setDate(nextMonday.getDate() + daysUntilMonday);
  nextMonday.setHours(9, 0, 0, 0);

  return [
    {
      id: "3h",
      labelEn: "In 3 hours",
      labelZh: "3 小时后",
      untilIso: threeHours.toISOString(),
    },
    {
      id: "tomorrow_9am",
      labelEn: "Tomorrow 09:00",
      labelZh: "明天 09:00",
      untilIso: tomorrow.toISOString(),
    },
    {
      id: "next_monday_9am",
      labelEn: "Next Monday 09:00",
      labelZh: "下周一 09:00",
      untilIso: nextMonday.toISOString(),
    },
  ];
}

export function mergeProactiveBriefingCardWithLiveSuggestions(
  card: ProactiveBriefingCard,
  liveSuggestions?: ReadonlyArray<ProactiveSuggestion> | undefined,
): ProactiveBriefingCard {
  if (!liveSuggestions || liveSuggestions.length === 0) return card;
  const liveById = new Map(liveSuggestions.map((item) => [item.id, item] as const));
  let changed = false;
  const mergedItems = card.items.map((item) => {
    const live = liveById.get(item.id);
    if (!live) return item;
    changed = true;
    return live;
  });
  return changed ? { ...card, items: mergedItems } : card;
}

export function getReverseActionForSuggestionStatus(status: ProactiveSuggestionStatus): {
  readonly action: ProactiveFeedbackAction;
  readonly labelEn: string;
  readonly labelZh: string;
} | null {
  switch (status) {
    case "snoozed":
      return { action: "unsnooze", labelEn: "Unsnooze", labelZh: "取消推迟" };
    case "muted_category":
      return { action: "unmute_category", labelEn: "Unmute type", labelZh: "恢复此类提醒" };
    case "accepted":
    case "completed":
    case "paused":
    case "dismissed":
      return { action: "reopen", labelEn: "Reopen", labelZh: "撤销/重新开启" };
    case "pending":
      return null;
  }
}

export type ProactiveEvidenceTarget =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "memories" }
  | { readonly kind: "vault" }
  | { readonly kind: "schedules" }
  | { readonly kind: "none" };

export function resolveProactiveEvidenceTarget(ref: ProactiveSourceRef): ProactiveEvidenceTarget {
  if (ref.kind === "conversation" && ref.conversationId) {
    return { kind: "conversation", conversationId: ref.conversationId };
  }
  if (ref.kind === "thread" && ref.threadId) {
    if (ref.threadId.startsWith("botvis:conv:")) {
      const convId = ref.threadId.slice("botvis:conv:".length).split(":")[0];
      if (convId) return { kind: "conversation", conversationId: convId };
    }
    return { kind: "thread", threadId: ref.threadId };
  }
  if (ref.kind === "task" && ref.refId) {
    return { kind: "task", taskId: ref.refId };
  }
  if (ref.kind === "memory") return { kind: "memories" };
  if (ref.kind === "secret") return { kind: "vault" };
  if (ref.kind === "schedule") return { kind: "schedules" };
  return { kind: "none" };
}
