import { useLocale } from "gt-react-native";
import { useCallback } from "react";

export type BotvisMobileLocale = "zh" | "en";

const TRADITIONAL_CHINESE = /^zh[-_](hant|tw|hk|mo)\b/;

export function normalizeBotvisMobileLocale(locale: string | undefined): BotvisMobileLocale {
  if (!locale) return "en";
  const normalized = locale.trim().toLowerCase();
  if (TRADITIONAL_CHINESE.test(normalized)) return "en";
  if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) {
    return "zh";
  }
  return "en";
}

export function useBotvisMobileLocale(): BotvisMobileLocale {
  return normalizeBotvisMobileLocale(useLocale());
}

export function useBotvisMobileText(): (en: string, zh: string) => string {
  const locale = useBotvisMobileLocale();
  return useCallback((en: string, zh: string) => (locale === "zh" ? zh : en), [locale]);
}

export function resolveBotRoleLabel(
  bot: { readonly customRoleLabel?: string | null; readonly role?: string | null },
  t: (en: string, zh: string) => string,
  fallback?: string,
): string | null {
  const custom = bot.customRoleLabel?.trim();
  if (custom) {
    switch (custom.toLowerCase()) {
      case "personal agent":
      case "personal assistant":
        return t(custom, "个人助手");
      case "generalist":
        return t(custom, "通用助手");
      case "supervisor":
        return t(custom, "总控");
      case "domain":
        return t(custom, "领域");
      case "worker":
        return t(custom, "执行");
      case "reviewer":
        return t(custom, "审查");
      case "observer":
        return t(custom, "观察");
      default:
        return custom;
    }
  }
  switch (bot.role) {
    case "supervisor":
      return t("Supervisor", "总控");
    case "domain":
      return t("Domain", "领域");
    case "worker":
      return t("Worker", "执行");
    case "reviewer":
      return t("Reviewer", "审查");
    case "observer":
      return t("Observer", "观察");
    default:
      return fallback ?? null;
  }
}

export function localizeBuiltInBotDescription(
  rawText: string,
  t: (en: string, zh: string) => string,
): string {
  const trimmed = rawText.trim();
  if (trimmed.startsWith("Your self-growing personal Bot across managed projects")) {
    return t(
      rawText,
      "跨项目自演进个人总控 Bot，记忆全局上下文、统筹多项目任务，并持续沉淀可复用技能。",
    );
  }
  if (trimmed.startsWith("Your self-growing personal Bot: remembers context")) {
    return t(rawText, "跨项目自演进个人总控 Bot，记忆上下文、统筹多个项目协作。");
  }
  if (trimmed.startsWith("Flexible personal coding and project operations Bot")) {
    return t(rawText, "覆盖所有已纳管项目的全能个人编程与项目管理助手。");
  }
  return rawText;
}

export function formatRelativeTime(
  iso: string | null | undefined,
  locale: BotvisMobileLocale,
): string {
  if (!iso) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- explicit dual-locale formatter
    return locale === "zh" ? "从未" : "Never";
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 0) {
    const aheadMin = Math.ceil(Math.abs(diffSec) / 60);
    if (aheadMin < 60) {
      return locale === "zh" ? `${aheadMin} 分钟后` : `in ${aheadMin}m`;
    }
    const aheadHr = Math.ceil(aheadMin / 60);
    if (aheadHr < 24) {
      return locale === "zh" ? `${aheadHr} 小时后` : `in ${aheadHr}h`;
    }
    const aheadDays = Math.ceil(aheadHr / 24);
    return locale === "zh" ? `${aheadDays} 天后` : `in ${aheadDays}d`;
  }
  if (diffSec < 45) {
    return locale === "zh" ? "刚刚" : "just now";
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    return locale === "zh" ? `${mins} 分钟前` : `${mins}m ago`;
  }
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) {
    return locale === "zh" ? `${hrs} 小时前` : `${hrs}h ago`;
  }
  const days = Math.floor(hrs / 24);
  return locale === "zh" ? `${days} 天前` : `${days}d ago`;
}

export function formatShortTime(
  iso: string | null | undefined,
  locale: BotvisMobileLocale,
): string {
  if (!iso) {
    return "-";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
