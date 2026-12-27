import type { BotProfile, BotStarterPrompt, ProjectInstance } from "@botvis/contracts";
import { resolveOnboardingLocale } from "./botOnboarding.ts";

export interface BotChatProfile {
  readonly chatIntro: string;
  readonly starterPrompts: ReadonlyArray<BotStarterPrompt>;
}

export const MAX_BOT_CHAT_STARTER_PROMPTS = 4 as const;

const JSON_FENCE_RE = /```(?:json|botvis-chat-profile)?\s*\n([\s\S]*?)```/i;

const LEGACY_FALLBACK_INTRO_PATTERNS: ReadonlyArray<RegExp> = [
  /关联项目覆盖\s*\S/,
  /managed projects include\s+\S/i,
  /重点覆盖：/,
  /Core focus:\s/i,
  /可协助你梳理当前状态、排查潜在风险与问题，并结合上下文给出可执行的处理与优化方案。/,
  /I can help review current status, diagnose risks or blockers, and propose concrete next steps and improvements\./i,
];

const LEGACY_FALLBACK_STARTER_LABEL_PATTERNS: ReadonlyArray<RegExp> = [
  /^梳理「.+」当前重点事项$/,
  /^排查「.+」潜在问题与优化项$/,
  /^Outline priorities for .+$/i,
  /^Review risks & quick wins for .+$/i,
];

export function isLegacyFallbackChatIntro(intro: string | null | undefined): boolean {
  if (typeof intro !== "string") return false;
  const trimmed = intro.trim();
  if (!trimmed) return false;
  return LEGACY_FALLBACK_INTRO_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isLegacyFallbackStarterPrompt(
  item: Pick<BotStarterPrompt, "label" | "prompt"> | null | undefined,
): boolean {
  if (!item) return false;
  const label = typeof item.label === "string" ? item.label.trim() : "";
  if (!label) return false;
  return LEGACY_FALLBACK_STARTER_LABEL_PATTERNS.some((pattern) => pattern.test(label));
}

export function hasLegacyFallbackChatProfile(
  bot:
    | {
        readonly chatIntro?: string | null | undefined;
        readonly starterPrompts?: ReadonlyArray<BotStarterPrompt> | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!bot) return false;
  if (isLegacyFallbackChatIntro(bot.chatIntro)) return true;
  if (Array.isArray(bot.starterPrompts) && bot.starterPrompts.length > 0) {
    return bot.starterPrompts.some((item) => isLegacyFallbackStarterPrompt(item));
  }
  return false;
}

export function hasBotChatProfile(
  bot:
    | {
        readonly chatIntro?: string | null | undefined;
        readonly starterPrompts?: ReadonlyArray<BotStarterPrompt> | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!bot) return false;
  if (hasLegacyFallbackChatProfile(bot)) return false;
  const intro = typeof bot.chatIntro === "string" ? bot.chatIntro.trim() : "";
  const prompts = Array.isArray(bot.starterPrompts)
    ? bot.starterPrompts.filter(
        (item) =>
          item &&
          typeof item.label === "string" &&
          item.label.trim().length > 0 &&
          typeof item.prompt === "string" &&
          item.prompt.trim().length > 0,
      )
    : [];
  return intro.length > 0 || prompts.length > 0;
}

export type BotResponsibilitySnapshot = Pick<
  BotProfile,
  | "name"
  | "description"
  | "instructions"
  | "customRoleLabel"
  | "role"
  | "tags"
  | "capabilities"
  | "skillIds"
  | "projectScope"
>;

function normalizeStringList(
  values: ReadonlyArray<string> | undefined,
  options?: { readonly excludeHostThreadTags?: boolean },
): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((item) => item.trim())
    .filter((item) => {
      if (!item) return false;
      if (options?.excludeHostThreadTags && item.startsWith("host-thread:")) return false;
      return true;
    });
}

function sameStringList(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function normalizeProjectScopeKey(scope: BotProfile["projectScope"] | undefined): string {
  if (!scope) return "mode:all";
  return JSON.stringify({
    mode: scope.mode ?? "all",
    projectIds: normalizeStringList(scope.projectIds),
    tags: normalizeStringList(scope.tags),
    rootGroupIds: normalizeStringList(scope.rootGroupIds),
    excludeProjectIds: normalizeStringList(scope.excludeProjectIds),
  });
}

export function hasBotResponsibilityChanged(
  prev: Partial<BotResponsibilitySnapshot>,
  next: Partial<BotResponsibilitySnapshot>,
): boolean {
  if ((prev.name ?? "").trim() !== (next.name ?? "").trim()) return true;
  if ((prev.description ?? "").trim() !== (next.description ?? "").trim()) return true;
  if ((prev.instructions ?? "").trim() !== (next.instructions ?? "").trim()) return true;
  if ((prev.customRoleLabel ?? "").trim() !== (next.customRoleLabel ?? "").trim()) return true;
  if ((prev.role ?? "").trim() !== (next.role ?? "").trim()) return true;
  if (
    !sameStringList(normalizeStringList(prev.capabilities), normalizeStringList(next.capabilities))
  ) {
    return true;
  }
  if (
    !sameStringList(
      normalizeStringList(prev.tags, { excludeHostThreadTags: true }),
      normalizeStringList(next.tags, { excludeHostThreadTags: true }),
    )
  ) {
    return true;
  }
  if (!sameStringList(normalizeStringList(prev.skillIds), normalizeStringList(next.skillIds))) {
    return true;
  }
  if (normalizeProjectScopeKey(prev.projectScope) !== normalizeProjectScopeKey(next.projectScope)) {
    return true;
  }
  return false;
}

export function hasBotResponsibilityPatchChanged(
  existing: BotResponsibilitySnapshot,
  patch: Partial<BotResponsibilitySnapshot>,
): boolean {
  return hasBotResponsibilityChanged(existing, {
    name: patch.name !== undefined ? patch.name : existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    instructions: patch.instructions !== undefined ? patch.instructions : existing.instructions,
    customRoleLabel:
      patch.customRoleLabel !== undefined ? patch.customRoleLabel : existing.customRoleLabel,
    role: patch.role !== undefined ? patch.role : existing.role,
    tags: patch.tags !== undefined ? patch.tags : existing.tags,
    capabilities: patch.capabilities !== undefined ? patch.capabilities : existing.capabilities,
    skillIds: patch.skillIds !== undefined ? patch.skillIds : existing.skillIds,
    projectScope: patch.projectScope !== undefined ? patch.projectScope : existing.projectScope,
  });
}

function summarizeText(text: string | undefined, maxLen: number): string {
  if (!text) return "";
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((line) => line.length > 0)
    .join(" ");
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen);
  const lastSentenceEnd = Math.max(
    sliced.lastIndexOf("。"),
    sliced.lastIndexOf("！"),
    sliced.lastIndexOf("？"),
    sliced.lastIndexOf(". "),
    sliced.lastIndexOf("! "),
    sliced.lastIndexOf("? "),
  );
  if (lastSentenceEnd >= Math.floor(maxLen * 0.45)) {
    return sliced.slice(0, lastSentenceEnd + 1).trim();
  }
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function ensureSentenceEnding(text: string, locale: "zh" | "en"): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (/[。.!?！？…]$/.test(trimmed)) return trimmed;
  return locale === "zh" ? `${trimmed}。` : `${trimmed}.`;
}

export function buildBotChatProfileAiPrompt(input: {
  readonly bot: Pick<
    BotProfile,
    "name" | "description" | "instructions" | "customRoleLabel" | "role" | "tags" | "capabilities"
  >;
  readonly managedProjects?: ReadonlyArray<Pick<ProjectInstance, "name" | "kind">>;
  readonly skills?: ReadonlyArray<{
    readonly name: string;
    readonly description?: string | undefined;
  }>;
  readonly preferredLocale?: "zh" | "en" | undefined;
}): string {
  const { bot } = input;
  const trimmedName = bot.name.trim() || "Bot";
  const locale = resolveOnboardingLocale(
    `${trimmedName} ${bot.description ?? ""} ${bot.instructions ?? ""}`,
    input.preferredLocale,
  );

  const contextLines: string[] = [`Bot Name: ${trimmedName}`];
  if (bot.customRoleLabel?.trim()) {
    contextLines.push(`Role Label: ${bot.customRoleLabel.trim()}`);
  }
  if (bot.description?.trim()) {
    contextLines.push(`Description: ${bot.description.trim()}`);
  }
  if (bot.instructions?.trim()) {
    contextLines.push(`Instructions: ${bot.instructions.trim().slice(0, 800)}`);
  }
  if (bot.capabilities && bot.capabilities.length > 0) {
    contextLines.push(`Capabilities: ${bot.capabilities.slice(0, 12).join(", ")}`);
  }
  if (bot.tags && bot.tags.length > 0) {
    const visibleTags = bot.tags.filter(
      (tag) => !tag.startsWith("host-thread:") && !tag.startsWith("pack-instance:"),
    );
    if (visibleTags.length > 0) {
      contextLines.push(`Tags: ${visibleTags.slice(0, 12).join(", ")}`);
    }
  }
  if (input.skills && input.skills.length > 0) {
    const skillText = input.skills
      .slice(0, 8)
      .map((s) => (s.description?.trim() ? `${s.name} (${s.description.trim()})` : s.name))
      .join("; ");
    contextLines.push(`Skills: ${skillText}`);
  }

  if (locale === "zh") {
    return [
      "你正在为 Botvis 中的一个智能助手（Bot）生成面向普通用户的「功能与特点介绍」和「2-4 个快捷功能入口」。",
      "",
      "助手信息：",
      ...contextLines,
      "",
      "要求：",
      "1. `chatIntro`：面向非技术背景的普通用户，用 1-2 句简单直白、亲切自然的话（40-90 字）介绍这个助手能帮用户做什么、有什么特点、适合怎么用。",
      "   - 严禁提及“关联项目”、代码仓库、目录名、内部配置或工程术语；",
      "   - 严禁直接照抄系统指令里的第二人称设定原文（如“你是我专属的……”）；",
      "   - 不要套用空泛的“支持独立对话/排查潜在问题”等模板套话。",
      "2. `starterPrompts`：输出 2-4 条互不重复、普通用户一看就懂的高频快捷功能入口（若定位较单一输出 2 条即可，最多 4 条）：",
      "   - `label`：简短直白的按钮标题（5-14 字），直接说明点下去能干什么；",
      "   - `prompt`：用户点击后填入输入框的一句自然、具体的开场指令。",
      "3. 不要调用任何工具或执行命令，只输出一个合法的 JSON 对象，不要输出额外解释文字或 Markdown 标题：",
      "",
      "```json",
      "{",
      '  "chatIntro": "用 1-2 句通俗的话介绍这个助手的核心功能和特点。",',
      '  "starterPrompts": [',
      '    { "label": "快捷入口标题一", "prompt": "具体可执行的第一条指令" },',
      '    { "label": "快捷入口标题二", "prompt": "具体可执行的第二条指令" }',
      "  ]",
      "}",
      "```",
    ].join("\n");
  }

  return [
    "Generate a plain-language feature overview and 2-4 quick-action starter prompts for a Bot in Botvis aimed at everyday, non-technical users.",
    "",
    "Bot profile:",
    ...contextLines,
    "",
    "Requirements:",
    "1. `chatIntro`: 1-2 simple, friendly, jargon-free sentences (20-45 words) explaining what this assistant helps with, its main strengths, and how to use it.",
    "   - Never mention managed projects, code repositories, folder names, or developer jargon.",
    "   - Never quote raw system prompt lines (such as 'You are my personal...').",
    "   - Avoid generic platform boilerplate.",
    "2. `starterPrompts`: 2 to 4 distinct, concrete, everyday quick-action entries (2 if focused, up to 4 max):",
    "   - `label`: Short, clear button title (3-7 words).",
    "   - `prompt`: Natural single-sentence prompt to prefill the chat composer when clicked.",
    "3. Do NOT invoke any tools or run commands. Output ONLY a valid JSON object matching this schema with no extra commentary:",
    "",
    "```json",
    "{",
    '  "chatIntro": "One or two plain-language sentences describing what this assistant helps you do.",',
    '  "starterPrompts": [',
    '    { "label": "Quick action 1", "prompt": "Concrete actionable prompt 1" },',
    '    { "label": "Quick action 2", "prompt": "Concrete actionable prompt 2" }',
    "  ]",
    "}",
    "```",
  ].join("\n");
}

function normalizeParsedStarterPrompts(raw: unknown): BotStarterPrompt[] {
  if (!Array.isArray(raw)) return [];
  const prompts: BotStarterPrompt[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    let label = "";
    let prompt = "";
    if (typeof item === "string") {
      const text = item.trim();
      if (!text) continue;
      prompt = text;
      label = text.length <= 24 ? text : `${text.slice(0, 22).trimEnd()}…`;
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const rawLabel =
        typeof rec.label === "string"
          ? rec.label.trim()
          : typeof rec.title === "string"
            ? rec.title.trim()
            : "";
      const rawPrompt =
        typeof rec.prompt === "string"
          ? rec.prompt.trim()
          : typeof rec.text === "string"
            ? rec.text.trim()
            : typeof rec.content === "string"
              ? rec.content.trim()
              : "";
      label =
        rawLabel || (rawPrompt.length <= 24 ? rawPrompt : `${rawPrompt.slice(0, 22).trimEnd()}…`);
      prompt = rawPrompt || rawLabel;
    }

    if (!label || !prompt) continue;
    if (isLegacyFallbackStarterPrompt({ label, prompt })) continue;
    const dedupeKey = `${label.toLowerCase()}::${prompt.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    prompts.push({
      label: label.slice(0, 80),
      prompt: prompt.slice(0, 400),
    });
    if (prompts.length >= MAX_BOT_CHAT_STARTER_PROMPTS) break;
  }

  return prompts;
}

function tryParseChatProfileJson(candidate: string): BotChatProfile | null {
  try {
    const parsed = JSON.parse(candidate.trim()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const rawIntro =
      typeof rec.chatIntro === "string"
        ? rec.chatIntro.trim()
        : typeof rec.intro === "string"
          ? rec.intro.trim()
          : typeof rec.summary === "string"
            ? rec.summary.trim()
            : "";
    const starterPrompts = normalizeParsedStarterPrompts(
      rec.starterPrompts ?? rec.prompts ?? rec.suggestions,
    );
    if (!rawIntro || isLegacyFallbackChatIntro(rawIntro)) return null;
    if (starterPrompts.length === 0) return null;
    return {
      chatIntro: rawIntro.replace(/\s+/g, " ").slice(0, 320),
      starterPrompts: starterPrompts.slice(0, MAX_BOT_CHAT_STARTER_PROMPTS),
    };
  } catch {
    return null;
  }
}

export function parseBotChatProfileResponse(rawText: string): BotChatProfile | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fenceMatch = JSON_FENCE_RE.exec(trimmed);
  if (fenceMatch?.[1]) {
    const fromFence = tryParseChatProfileJson(fenceMatch[1]);
    if (fromFence) return fromFence;
  }

  const direct = tryParseChatProfileJson(trimmed);
  if (direct) return direct;

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return tryParseChatProfileJson(trimmed.slice(firstBrace, lastBrace + 1));
  }

  return null;
}

const BUILT_IN_DEFAULT_DESC_PREFIXES = [
  "your self-growing personal bot across managed projects",
  "your self-growing personal bot: remembers context",
  "flexible personal coding and project operations bot",
] as const;

const BUILT_IN_DEFAULT_INSTR_PREFIX =
  "you are a self-growing personal agent independent of any single repository";

function isBuiltInDefaultPersonalBot(
  bot: Pick<BotProfile, "name" | "description" | "instructions"> & {
    readonly id?: string | undefined;
  },
): boolean {
  const desc = bot.description?.trim().toLowerCase() ?? "";
  const instr = bot.instructions?.trim().toLowerCase() ?? "";
  const isDefaultDesc =
    desc === "" || BUILT_IN_DEFAULT_DESC_PREFIXES.some((prefix) => desc.startsWith(prefix));
  const isDefaultInstr = instr === "" || instr.startsWith(BUILT_IN_DEFAULT_INSTR_PREFIX);
  if (bot.id === "bot-default") {
    return isDefaultDesc && isDefaultInstr;
  }
  return (
    desc.length > 0 &&
    BUILT_IN_DEFAULT_DESC_PREFIXES.some((prefix) => desc.startsWith(prefix)) &&
    isDefaultInstr
  );
}

export function buildFallbackBotChatProfile(
  bot: Pick<
    BotProfile,
    "name" | "description" | "instructions" | "customRoleLabel" | "role" | "tags" | "capabilities"
  > & { readonly id?: string | undefined },
  preferredLocale?: "zh" | "en",
  _context?: {
    readonly managedProjects?: ReadonlyArray<Pick<ProjectInstance, "name" | "kind">>;
    readonly skills?: ReadonlyArray<{
      readonly name: string;
      readonly description?: string | undefined;
    }>;
  },
): BotChatProfile {
  const trimmedName = bot.name.trim() || "Bot";
  const locale = resolveOnboardingLocale(
    `${trimmedName} ${bot.description ?? ""} ${bot.instructions ?? ""}`,
    preferredLocale,
  );

  if (isBuiltInDefaultPersonalBot(bot)) {
    if (locale === "zh") {
      return {
        chatIntro:
          "你好，我是你的个人总控助手 Botvis。直接告诉我你想做什么，无论是配置专属智能体、搭建业务系统或智能客服，还是自动处理日常工作，我都能一步步帮你落地。",
        starterPrompts: [
          {
            label: "配置专属智能体",
            prompt:
              "我想配置一个专属智能体（Bot）。请先问我它要负责什么具体场景（例如运营、私人助理、数据分析或内容创作），然后一步步帮我创建并配好职责、记忆和常用能力。",
          },
          {
            label: "搭建业务系统或客服助手",
            prompt:
              "我想搭建一套自己用的业务管理系统或智能客服助手。请先用几个简短的问题帮我梳理需求和核心功能，再一步步帮我搭建出来。",
          },
        ],
      };
    }

    return {
      chatIntro:
        "Hi, I am Botvis, your personal AI assistant. Tell me what you want to get done: configure a specialist Bot, build a business system or support assistant, or automate everyday work, and I will help you step by step.",
      starterPrompts: [
        {
          label: "Create a Specialist Bot",
          prompt:
            "I want to set up a specialist Bot. Ask what concrete role it should handle (such as ops, personal assistant, analyst, or content), then help me configure its instructions, memory, and tools step by step.",
        },
        {
          label: "Build a Business System or Support Bot",
          prompt:
            "I want to build a business management system or customer support assistant. Ask a few short questions to clarify my workflow and core features, then help me set it up step by step.",
        },
      ],
    };
  }

  const roleLabel = bot.customRoleLabel?.trim() || "";
  const descSummary = summarizeText(bot.description, locale === "zh" ? 110 : 180);

  if (locale === "zh") {
    const chatIntro = descSummary
      ? ensureSentenceEnding(descSummary, "zh")
      : roleLabel
        ? `我是「${trimmedName}」（${roleLabel}），直接告诉我你想处理的事项，我会一步步帮你完成。`
        : `我是「${trimmedName}」，直接告诉我你想做的事，我会一步步帮你搞定。`;
    return {
      chatIntro: chatIntro.slice(0, 220),
      starterPrompts: [],
    };
  }

  const chatIntro = descSummary
    ? ensureSentenceEnding(descSummary, "en")
    : roleLabel
      ? `I am ${trimmedName} (${roleLabel}). Tell me what you need help with and we can get started right away.`
      : `I am ${trimmedName}. Tell me what you want to get done and I will help you step by step.`;

  return {
    chatIntro: chatIntro.slice(0, 280),
    starterPrompts: [],
  };
}
