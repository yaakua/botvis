import { useLocale } from "gt-react";
import type { BotMemoryCategory } from "@botvis/contracts";

export type BotvisLocale = "en" | "zh";

const TRADITIONAL_CHINESE = /^zh[-_](hant|tw|hk|mo)\b/;

export function normalizeBotvisLocale(locale: string | undefined): BotvisLocale {
  if (!locale) return "en";
  const normalized = locale.trim().toLowerCase();
  if (TRADITIONAL_CHINESE.test(normalized)) return "en";
  if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) {
    return "zh";
  }
  return "en";
}

export function useBotvisLocale(): BotvisLocale {
  return normalizeBotvisLocale(useLocale());
}

export function useBotvisText() {
  const locale = useBotvisLocale();
  return (en: string, zh: string): string => (locale === "zh" ? zh : en);
}

const NO_ELIGIBLE_ACCOUNT_RE =
  /^No eligible account available(?:\s+for provider "([^"]+)")?(?:\s+\(model=([^)]+)\))?$/i;
const LEASE_RESERVE_FAILED_RE = /^Unable to reserve lease on account "([^"]+)":\s*(.+)$/i;
const ACCOUNT_NOT_FOUND_RE = /^Account "([^"]+)" not found$/i;
const CONCURRENCY_SKIP_RE =
  /^Skipped due to concurrencyPolicy=skip\s*\(active=(\d+),\s*max=(\d+)\)$/i;
const SCHEDULED_RUN_PREFIX_RE = /^Scheduled run\s+(.+)$/i;

/**
 * Localize known Botvis-generated execution/schedule/account error strings into the active UI
 * locale while leaving third-party or provider-native error messages untouched.
 */
export function localizeBotvisError(
  message: string | null | undefined,
  locale: BotvisLocale,
): string | null {
  const trimmed = message?.trim();
  if (!trimmed) return null;
  if (locale !== "zh") return trimmed;

  const noAccountMatch = NO_ELIGIBLE_ACCOUNT_RE.exec(trimmed);
  if (noAccountMatch) {
    const provider = noAccountMatch[1]?.trim();
    const model = noAccountMatch[2]?.trim();
    const base = provider
      ? `当前没有适用于「${provider}」的可用账号，请先在设置中配置或启用`
      : "当前没有可用的执行账号，请先在设置中配置或启用模型账号";
    return model ? `${base}（模型：${model}）` : base;
  }

  if (/^Failed to reserve lease on any eligible account$/i.test(trimmed)) {
    return "无法锁定任何可用账号的执行租约，请稍后重试";
  }

  const leaseMatch = LEASE_RESERVE_FAILED_RE.exec(trimmed);
  if (leaseMatch) {
    return `无法锁定账号「${leaseMatch[1]}」的执行租约（${leaseMatch[2]}）`;
  }

  const accountNotFoundMatch = ACCOUNT_NOT_FOUND_RE.exec(trimmed);
  if (accountNotFoundMatch) {
    return `未找到账号「${accountNotFoundMatch[1]}」`;
  }

  if (/^No available model provider configured to run schedule$/i.test(trimmed)) {
    return "未配置可用于运行定时任务的模型服务商，请先在设置中配置";
  }

  const skipMatch = CONCURRENCY_SKIP_RE.exec(trimmed);
  if (skipMatch) {
    return `因并发策略（跳过）本次未执行（运行中 ${skipMatch[1]} / 上限 ${skipMatch[2]}）`;
  }

  if (
    /^Root task no longer exists$/i.test(trimmed) ||
    /^Backing task ended or no longer exists$/i.test(trimmed)
  ) {
    return "关联任务已结束或不存在";
  }

  if (/^Previous run was inactive or interrupted$/i.test(trimmed)) {
    return "上次执行已中断或无响应";
  }

  if (/^Scheduled run timed out$/i.test(trimmed)) {
    return "定时任务执行超时";
  }

  if (/^Scheduled run cancelled$/i.test(trimmed)) {
    return "定时任务已取消";
  }

  if (/^Scheduled run failed$/i.test(trimmed)) {
    return "定时任务执行失败";
  }

  const scheduledRunMatch = SCHEDULED_RUN_PREFIX_RE.exec(trimmed);
  if (scheduledRunMatch?.[1]) {
    const inner = scheduledRunMatch[1].trim();
    if (/^timeout$/i.test(inner)) return "定时任务执行超时";
    if (/^cancelled$/i.test(inner)) return "定时任务已取消";
    const localizedInner = localizeBotvisError(inner, locale) ?? inner;
    return `定时任务执行失败：${localizedInner}`;
  }

  if (/^Task cancelled$/i.test(trimmed)) {
    return "任务已取消";
  }

  if (/^Task failed$/i.test(trimmed)) {
    return "任务执行失败";
  }

  if (/^Stopped by user$/i.test(trimmed)) {
    return "已由用户手动停止";
  }

  return trimmed;
}

export const MEMORY_CATEGORY_LABELS: Record<BotMemoryCategory, readonly [string, string]> = {
  fact: ["Fact", "事实"],
  preference: ["Preference", "偏好"],
  constraint: ["Constraint", "约束"],
  lesson: ["Lesson", "经验"],
};

export const BOTVIS_V02_LABELS = {
  hub: {
    emptyTitle: ["Create your first Bot", "创建你的第一个 Bot"] as const,
    emptySubtitle: [
      "No Bots exist yet. Create a Bot with its own instructions, skills, layered memory, and project scope, or quick-fill from an optional starter template.",
      "当前没有可用 Bot。按需创建拥有独立指令、技能、分层记忆与项目管辖范围的 Bot，或从可选预设模板快速填充。",
    ] as const,
    createBot: ["Create Bot", "创建 Bot"] as const,
    starterTemplates: ["Optional Starter Templates", "可选预设模板（快速填充）"] as const,
    unboundHint: [
      "Direct Bot chat requires no project binding. Mention @Project for single-project work or dispatch across all managed projects.",
      "支持不绑定项目的独立对话；输入 @Project 可定向单项目执行，或一键批量派发给全部管辖项目。",
    ] as const,
    dispatchAll: ["Dispatch to all managed projects", "批量派发给全部管辖项目"] as const,
  },
  tabs: {
    chat: ["Chat", "对话"] as const,
    tasks: ["Tasks", "任务"] as const,
    memories: ["Memories", "记忆"] as const,
    skills: ["Skills", "技能"] as const,
    projects: ["Projects", "项目"] as const,
    schedules: ["Schedules", "定时任务"] as const,
  },
  memoryScopes: {
    global: ["Global Shared", "全局共享"] as const,
    bot: ["Bot", "Bot 级"] as const,
    project: ["Project Shared", "项目共享"] as const,
    conversation: ["Conversation", "会话级"] as const,
    task: ["Task", "任务级"] as const,
  },
  memoryRecall: {
    always: ["Always", "常驻"],
    on_demand: ["On demand", "按需"],
  },
  proposalActions: {
    add: ["Add Memory", "新增记忆"] as const,
    update: ["Update Memory", "冲突更新"] as const,
    forget: ["Forget Memory", "主动遗忘"] as const,
    promote_memory: ["Promote Memory", "提升记忆层级"] as const,
    promote_to_skill: ["Promote to Skill", "沉淀为 Skill"] as const,
  },
  ontology: {
    title: ["Ontology & Shared Memory", "知识本体与共享记忆"] as const,
    navLabel: ["Ontology & Memory", "知识与本体"] as const,
  },
  ontologyEntityKinds: {
    product_line: ["Product Line", "产品线"] as const,
    project: ["Project", "项目"] as const,
    environment: ["Environment", "运行环境"] as const,
    bot: ["Bot", "Bot"] as const,
    conversation: ["Session", "会话"] as const,
    decision: ["Decision", "决策"] as const,
    concept: ["Concept", "概念"] as const,
  },
  ontologyRelationTypes: {
    depends_on: ["depends on", "依赖于"] as const,
    belongs_to: ["belongs to", "归属于"] as const,
    deploys_to: ["deploys to", "部署到"] as const,
    consumes_api: ["consumes API", "调用接口"] as const,
    shares_infra: ["shares infra", "共享基础设施"] as const,
    replaces: ["replaces", "替代"] as const,
    continues: ["continues", "延续自"] as const,
    discusses: ["discusses", "讨论项目"] as const,
    decided_in: ["decided in", "决策于"] as const,
    supersedes: ["supersedes", "覆盖旧方案"] as const,
    references: ["references", "引用"] as const,
    manages: ["manages", "管辖"] as const,
    related_to: ["related to", "关联"] as const,
  },
  ontologyOrigins: {
    discovered: ["Auto-discovered", "自动发现"] as const,
    inferred: ["Inferred", "自动推断"] as const,
    manual: ["Manual", "手动创建"] as const,
  },
  conflictChoices: {
    prefer_memory_update_skill: [
      "Prefer Memory & Update Skill",
      "以记忆为准，并同步更新 Skill",
    ] as const,
    prefer_skill_update_memory: [
      "Prefer Skill & Update Memory",
      "以 Skill 为准，更新或遗忘该记忆",
    ] as const,
    keep_both_once: ["Keep Both (One-time Exception)", "保留二者，仅本次按特例执行"] as const,
  },
  vault: {
    title: ["Secret Vault & Data Migration", "密钥库与数据迁移"] as const,
    navLabel: ["Vault", "密钥库"] as const,
    upgradeSafe: ["Upgrade-Safe (Outside App Bundle)", "升级安全（位于软件本体之外）"] as const,
  },
} as const;
