import type { BotProfile } from "@botvis/contracts";

import type { BotvisLocale } from "../i18n.ts";
import { DEFAULT_BOT_ID } from "../hubSelection.ts";

export type DefaultBotGuidedEntryId =
  | "sign-in-platform"
  | "connect-ai-model"
  | "configure-bot"
  | "build-system"
  | "build-support-bot"
  | "automate-work";

export type DefaultBotGuidedEntryAction =
  | { readonly kind: "open-login" }
  | { readonly kind: "open-provider-settings" }
  | { readonly kind: "prefill-prompt"; readonly prompt: string };

export interface DefaultBotGuidedEntry {
  readonly id: DefaultBotGuidedEntryId;
  readonly title: string;
  readonly description: string;
  readonly badge?: string | undefined;
  readonly highlight?: boolean | undefined;
  readonly action: DefaultBotGuidedEntryAction;
}

const BUILT_IN_DEFAULT_BOT_PREFIXES = [
  "your self-growing personal bot across managed projects",
  "your self-growing personal bot: remembers context",
  "flexible personal coding and project operations bot",
  "you are a self-growing personal agent independent of any single repository",
  "你好，我是你的个人总控助手 botvis",
  "你的个人 ai 总控助手",
  "hi, i am botvis, your personal ai assistant",
] as const;

export function isBuiltInDefaultBotText(raw: string | null | undefined): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return true;
  const normalized = trimmed.toLowerCase();
  return BUILT_IN_DEFAULT_BOT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Returns true when `bot-default` still uses untouched factory description and instructions. */
export function isDefaultBotUsingBuiltInCopy(
  bot: Pick<BotProfile, "id" | "description" | "instructions">,
): boolean {
  if (bot.id !== DEFAULT_BOT_ID) return false;
  return isBuiltInDefaultBotText(bot.description) && isBuiltInDefaultBotText(bot.instructions);
}

/**
 * Returns true only for the primary default Bot (`bot-default`, or the first
 * available Bot if `bot-default` is absent from the roster) so the empty-state
 * "Build Managed System" quick entry is not repeated on every specialist Bot.
 */
export function shouldShowManagedSystemQuickEntry(
  activeBot: Pick<BotProfile, "id">,
  bots?: ReadonlyArray<Pick<BotProfile, "id">> | undefined,
): boolean {
  if (activeBot.id === DEFAULT_BOT_ID) return true;
  if (bots && bots.length > 0 && !bots.some((bot) => bot.id === DEFAULT_BOT_ID)) {
    return bots[0]?.id === activeBot.id;
  }
  return false;
}

export function resolveDefaultBotWelcomeIntro(locale: BotvisLocale): string {
  if (locale === "zh") {
    return "让 Botvis 帮你配置专属智能体、搭建系统，或自动处理日常任务。";
  }
  return "Tell Botvis what you need, or start with a specialist Bot, a business system, or an automated task.";
}

export interface BuildDefaultBotGuidedEntriesInput {
  readonly locale: BotvisLocale;
  /**
   * `true` when logged into Botvis platform, `false` when explicitly logged out,
   * or `null` while account state is still loading / unavailable.
   */
  readonly accountConnected: boolean | null;
  /** Whether at least one non-replay AI model / agent provider is ready to run. */
  readonly hasReadyAgent: boolean;
  /** Whether provider readiness is still being probed. */
  readonly providersChecking?: boolean | undefined;
}

/** Builds 4 state-aware guided entries for the default Bot empty state (hiding sign-in once logged in). */
export function buildDefaultBotGuidedEntries(
  input: BuildDefaultBotGuidedEntriesInput,
): ReadonlyArray<DefaultBotGuidedEntry> {
  const isZh = input.locale === "zh";

  const signInEntry: DefaultBotGuidedEntry = {
    id: "sign-in-platform",
    title: isZh ? "登录 Botvis 平台" : "Sign in to Botvis",
    description: isZh
      ? "领取体验积分，直接使用 AI 模型、图像和视频工具"
      : "Claim starter credits for AI models, image and video tools.",
    badge: isZh ? "推荐" : "Recommended",
    highlight: true,
    action: { kind: "open-login" },
  };

  const connectModelEntry: DefaultBotGuidedEntry = {
    id: "connect-ai-model",
    title: isZh ? "配置 AI 模型与智能体" : "Connect an AI Model",
    description: isZh
      ? "连接模型账号或启用本地智能体"
      : "Connect a model account or enable a local agent.",
    badge: isZh ? "待配置" : "Setup",
    highlight: true,
    action: { kind: "open-provider-settings" },
  };

  const configureBotEntry: DefaultBotGuidedEntry = {
    id: "configure-bot",
    title: isZh ? "配置专属智能体" : "Create a Specialist Bot",
    description: isZh
      ? "设定职责、工作习惯和长期记忆"
      : "Choose a role and set its instructions and memory.",
    action: {
      kind: "prefill-prompt",
      prompt: isZh
        ? "我想配置一个专属智能体（Bot）。请先问我它要负责什么具体场景（例如运营、私人助理、数据分析或内容创作），然后一步步帮我创建并配好职责、记忆和常用能力。"
        : "I want to set up a specialist Bot. Ask what concrete role it should handle (such as ops, personal assistant, analyst, or content), then help me configure its instructions, memory, and tools step by step.",
    },
  };

  const buildSystemEntry: DefaultBotGuidedEntry = {
    id: "build-system",
    title: isZh ? "搭建业务管理系统" : "Build a Business System",
    description: isZh
      ? "管理客户、订单、库存或工单"
      : "Track customers, orders, inventory, or support tickets.",
    action: {
      kind: "prefill-prompt",
      prompt: isZh
        ? "我想搭建一套自己用的业务管理系统（例如客户跟进 CRM、订单与库存台账、工单处理或内部排期看板）。请先用几个简短的问题帮我梳理需求和核心页面，再一步步帮我搭建出来。"
        : "I want to build a business management system (such as a CRM, order and inventory tracker, ticket board, or internal portal). Ask a few short questions to clarify my workflow and core views, then build it step by step.",
    },
  };

  const buildSupportBotEntry: DefaultBotGuidedEntry = {
    id: "build-support-bot",
    title: isZh ? "搭建智能客服助手" : "Build a Support Assistant",
    description: isZh
      ? "根据产品文档回答常见问题，分流复杂咨询"
      : "Use product docs to answer questions and route requests.",
    action: {
      kind: "prefill-prompt",
      prompt: isZh
        ? "我想搭建一个智能客服或答疑助手，用来自动回复常见咨询、整理产品知识库并分流复杂问题。请先了解我的业务场景和常见客户问题，再帮我设计并配置好这套客服智能体。"
        : "I want to build a customer support and FAQ assistant that answers common questions, organizes product docs, and triages complex requests. Ask about my business and frequent questions, then help me design and set it up.",
    },
  };

  const automateWorkEntry: DefaultBotGuidedEntry = {
    id: "automate-work",
    title: isZh ? "自动处理日常与定时任务" : "Automate Everyday Work",
    description: isZh
      ? "定时整理资料、汇总日报或发送提醒"
      : "Schedule document sorting, daily reports, or reminders.",
    action: {
      kind: "prefill-prompt",
      prompt: isZh
        ? "我想把平时重复繁琐的工作交给 AI 自动处理（例如定时汇总进展、整理表格文档、信息监控或自动提醒）。请结合我的使用场景，给我几个立刻就能上手的自动化方案并帮我配置。"
        : "I want to automate repetitive everyday work (such as scheduled summaries, organizing docs or spreadsheets, monitoring updates, or reminders). Suggest a few practical automations I can set up right away.",
    },
  };

  const needsSignIn = input.accountConnected === false;
  const needsModelSetup = !input.hasReadyAgent && !input.providersChecking;

  if (needsSignIn) {
    return [signInEntry, configureBotEntry, buildSystemEntry, buildSupportBotEntry];
  }

  if (needsModelSetup) {
    return [connectModelEntry, configureBotEntry, buildSystemEntry, buildSupportBotEntry];
  }

  return [configureBotEntry, buildSystemEntry, buildSupportBotEntry, automateWorkEntry];
}
