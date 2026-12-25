import type {
  ProactiveCategory,
  ProactiveCategoryFeedbackStat,
  ProactiveLevel,
  ProactiveOpenLoop,
  ProactiveQuietHoursConfig,
} from "@botvis/contracts";

export type ProactiveLoopFilterTab = "active" | "goals" | "snoozed" | "closed";

export const PROACTIVE_LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: ProactiveLevel;
  readonly labelEn: string;
  readonly labelZh: string;
  readonly descEn: string;
  readonly descZh: string;
}> = [
  {
    value: "quiet",
    labelEn: "Quiet",
    labelZh: "安静",
    descEn: "Only clear omissions and urgent risks.",
    descZh: "仅提醒明确遗漏和重要风险。",
  },
  {
    value: "balanced",
    labelEn: "Balanced",
    labelZh: "适中",
    descEn: "Adds progress follow-ups and efficiency insights.",
    descZh: "增加进度跟进与效率优化建议。",
  },
  {
    value: "proactive",
    labelEn: "Proactive",
    labelZh: "积极",
    descEn: "Also analyzes habits, cross-project opportunities, and deeper hints.",
    descZh: "进一步分析行为规律、跨项目机会和潜在需求。",
  },
];

export const PROACTIVE_CATEGORY_DESCRIPTIONS: Readonly<
  Record<ProactiveCategory, readonly [string, string]>
> = {
  forgotten_followup: [
    "Remind when an earlier commitment or conditional task has not been done yet.",
    "识别你提过但可能忘记完成的约定或后续事项。",
  ],
  progress_followup: [
    "Check in on active tasks or goals with no updates for several days.",
    "跟进已经开始但连续几天没有新进展的任务与目标。",
  ],
  risk_warning: [
    "Alert on expiring secrets, failing schedules, failing project health, or skipped tests.",
    "预警即将过期密钥、连续失败的定时任务、异常项目或缺少回归测试的发布。",
  ],
  behavior_efficiency: [
    "Spot repeated manual workflows and offer Skills, Quick Commands, or Schedules.",
    "识别高频重复操作，建议沉淀为 Skill、快捷命令或定时任务。",
  ],
  cross_project_opportunity: [
    "Connect proven workflows in one authorized project with needs in another.",
    "在已授权项目间关联可复用能力，发现增长与效率机会。",
  ],
  personal_care: [
    "Optional (off by default): gently check schedule conflicts with notes you explicitly shared.",
    "可选（默认关闭）：仅在开启后结合你主动透露的日程/出差/作息偏好给出克制提醒。",
  ],
};

export function filterProactiveOpenLoops(
  loops: ReadonlyArray<ProactiveOpenLoop>,
  tab: ProactiveLoopFilterTab,
): ProactiveOpenLoop[] {
  return loops.filter((loop) => {
    switch (tab) {
      case "active":
        return loop.kind === "open_loop" && (loop.status === "open" || loop.status === "reminded");
      case "goals":
        return (
          loop.kind === "long_term_goal" &&
          (loop.status === "open" ||
            loop.status === "reminded" ||
            loop.status === "snoozed" ||
            loop.status === "paused")
        );
      case "snoozed":
        return loop.status === "snoozed" || loop.status === "paused";
      case "closed":
        return (
          loop.status === "completed" || loop.status === "dismissed" || loop.status === "expired"
        );
    }
  });
}

export function formatQuietHoursSummary(
  quietHours: ProactiveQuietHoursConfig,
  isZh: boolean,
): string {
  if (!quietHours.enabled) {
    return isZh ? "未启用免打扰" : "Quiet hours off";
  }
  return `${quietHours.start} - ${quietHours.end} (${quietHours.timezone})`;
}

export function formatFeedbackWeightLabel(
  stat: ProactiveCategoryFeedbackStat,
  isZh: boolean,
): string {
  if (stat.muted) return isZh ? "已静音" : "Muted";
  const pct = Math.round(stat.weight * 100);
  if (pct === 100) return isZh ? "默认权重 100%" : "Default 100%";
  return isZh ? `学习权重 ${pct}%` : `Weight ${pct}%`;
}
