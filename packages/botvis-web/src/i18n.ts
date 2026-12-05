import { useLocale } from "gt-react";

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
