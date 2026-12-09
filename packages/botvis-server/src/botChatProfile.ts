import type { BotProfile, BotStarterPrompt, ProjectInstance } from "@botvis/contracts";
import { resolveOnboardingLocale } from "./botOnboarding.ts";

export interface BotChatProfile {
  readonly chatIntro: string;
  readonly starterPrompts: ReadonlyArray<BotStarterPrompt>;
}

const JSON_FENCE_RE = /```(?:json|botvis-chat-profile)?\s*\n([\s\S]*?)```/i;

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
  return intro.length > 0 && prompts.length >= 2;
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
    !sameStringList(
      normalizeStringList(prev.capabilities),
      normalizeStringList(next.capabilities),
    )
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
  } else if (bot.role) {
    contextLines.push(`Role: ${bot.role}`);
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
    const visibleTags = bot.tags.filter((tag) => !tag.startsWith("host-thread:"));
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
  if (input.managedProjects && input.managedProjects.length > 0) {
    const projectText = input.managedProjects
      .slice(0, 6)
      .map((p) => p.name)
      .join(", ");
    contextLines.push(`Managed Projects: ${projectText}`);
  }

  if (locale === "zh") {
    return [
      "你正在为 Botvis 中的一个 Bot 生成进入新对话时展示的「职责与能力范围简介」和「2 条推荐提示词」。",
      "",
      "Bot 信息：",
      ...contextLines,
      "",
      "要求：",
      "1. `chatIntro`：用 2-3 句自然清晰的话（60-130 字）向用户说明这个 Bot 的核心定位与具体功能范围：包括它负责什么领域、能帮用户完成哪些具体任务或排查/分析工作，以及覆盖的技能或项目范围（如有），让用户一眼看懂它的能力边界。不要套用“支持独立对话/批量派发”这类通用平台说明。",
      "2. `starterPrompts`：必须严格输出 2 条互不重复、具体且实用的开场提示，紧密贴合该 Bot 当前的职责与高频场景：",
      "   - `label`：简短可点击的提示标题（6-16 字），一眼能看懂要做什么。",
      "   - `prompt`：用户点击后填入输入框的完整指令（1 句话，具体可执行）。",
      "3. 不要调用任何工具或执行命令，只输出一个合法的 JSON 对象，不要输出任何额外解释文字或 Markdown 标题，严格遵循如下结构：",
      "",
      "```json",
      "{",
      '  "chatIntro": "用 2-3 句话说明这个 Bot 的核心职责、覆盖的功能范围与典型可协助处理的任务。",',
      '  "starterPrompts": [',
      '    { "label": "简短标题一", "prompt": "具体可执行的第一条指令" },',
      '    { "label": "简短标题二", "prompt": "具体可执行的第二条指令" }',
      "  ]",
      "}",
      "```",
    ].join("\n");
  }

  return [
    "Generate a clear chat welcome overview and exactly 2 tailored starter prompts for a Bot in Botvis.",
    "",
    "Bot profile:",
    ...contextLines,
    "",
    "Requirements:",
    "1. `chatIntro`: 2-3 clear, natural sentences (30-65 words) telling the user this Bot's core role and concrete functional scope: what domain it owns, what specific tasks, checks, or analyses it can handle, and any relevant skills or managed projects. Make its scope obvious at a glance. Avoid generic platform boilerplate.",
    "2. `starterPrompts`: Exactly 2 distinct, concrete, actionable starter prompts tailored to this Bot's current responsibilities and common workflows:",
    "   - `label`: Short clickable title (3-8 words).",
    "   - `prompt`: Full single-sentence prompt to prefill the chat composer when clicked.",
    "3. Do NOT invoke any tools or run commands. Output ONLY a valid JSON object matching this schema with no extra commentary:",
    "",
    "```json",
    "{",
    '  "chatIntro": "Two to three sentences explaining this Bot\'s core role, functional scope, and typical tasks it can help with.",',
    '  "starterPrompts": [',
    '    { "label": "Short title 1", "prompt": "Concrete actionable prompt 1" },',
    '    { "label": "Short title 2", "prompt": "Concrete actionable prompt 2" }',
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
      label = rawLabel || (rawPrompt.length <= 24 ? rawPrompt : `${rawPrompt.slice(0, 22).trimEnd()}…`);
      prompt = rawPrompt || rawLabel;
    }

    if (!label || !prompt) continue;
    const dedupeKey = `${label.toLowerCase()}::${prompt.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    prompts.push({
      label: label.slice(0, 80),
      prompt: prompt.slice(0, 400),
    });
    if (prompts.length >= 2) break;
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
    if (!rawIntro || starterPrompts.length < 2) return null;
    return {
      chatIntro: rawIntro.replace(/\s+/g, " ").slice(0, 420),
      starterPrompts: starterPrompts.slice(0, 2),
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

export function buildFallbackBotChatProfile(
  bot: Pick<
    BotProfile,
    "name" | "description" | "instructions" | "customRoleLabel" | "role" | "tags" | "capabilities"
  >,
  preferredLocale?: "zh" | "en",
  context?: {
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
  const roleLabel = bot.customRoleLabel?.trim() || "";
  const descSummary = summarizeText(bot.description, locale === "zh" ? 110 : 180);
  const instrSummary = summarizeText(bot.instructions, locale === "zh" ? 110 : 180);
  const distinctInstr =
    instrSummary &&
    (!descSummary ||
      (!descSummary.toLowerCase().includes(instrSummary.toLowerCase()) &&
        !instrSummary.toLowerCase().includes(descSummary.toLowerCase())))
      ? instrSummary
      : "";
  const skillNames = (context?.skills ?? [])
    .map((s) => s.name.trim())
    .filter(Boolean)
    .slice(0, 4);
  const capabilityNames = normalizeStringList(bot.capabilities).slice(0, 5);
  const projectNames = (context?.managedProjects ?? [])
    .map((p) => p.name.trim())
    .filter(Boolean)
    .slice(0, 4);

  if (locale === "zh") {
    const parts: string[] = [];
    if (descSummary) {
      parts.push(ensureSentenceEnding(descSummary, "zh"));
    } else if (roleLabel) {
      parts.push(`我是「${trimmedName}」（${roleLabel}），专注于该领域的日常分析、排查与执行支持。`);
    } else {
      parts.push(`我是「${trimmedName}」，专注于围绕你的目标提供分析建议、方案整理与具体任务执行。`);
    }

    if (distinctInstr) {
      parts.push(`重点覆盖：${ensureSentenceEnding(distinctInstr, "zh")}`);
    }

    const scopeDetails: string[] = [];
    if (skillNames.length > 0) {
      scopeDetails.push(`可用技能包括 ${skillNames.join("、")}`);
    } else if (capabilityNames.length > 0) {
      scopeDetails.push(`能力范围涵盖 ${capabilityNames.join("、")}`);
    }
    if (projectNames.length > 0) {
      scopeDetails.push(`关联项目覆盖 ${projectNames.join("、")}`);
    }
    if (scopeDetails.length > 0) {
      parts.push(`${scopeDetails.join("，")}。`);
    } else if (parts.length === 1) {
      parts.push("可协助你梳理当前状态、排查潜在风险与问题，并结合上下文给出可执行的处理与优化方案。");
    }

    const chatIntro = parts.join("").slice(0, 320);
    return {
      chatIntro,
      starterPrompts: [
        {
          label: `梳理「${trimmedName}」当前重点事项`,
          prompt: `请围绕「${trimmedName}」的职责，帮我梳理当前最值得优先推进的事项并给出行动计划。`,
        },
        {
          label: `排查「${trimmedName}」潜在问题与优化项`,
          prompt: `请结合「${trimmedName}」相关上下文，帮我检查当前存在的风险、阻塞项或可优化点，并提出具体建议。`,
        },
      ],
    };
  }

  const parts: string[] = [];
  if (descSummary) {
    parts.push(ensureSentenceEnding(descSummary, "en"));
  } else if (roleLabel) {
    parts.push(
      `I am ${trimmedName} (${roleLabel}), focused on analysis, troubleshooting, and execution in this domain.`,
    );
  } else {
    parts.push(
      `I am ${trimmedName}, focused on helping you plan, investigate, and execute tasks tailored to your goals.`,
    );
  }

  if (distinctInstr) {
    parts.push(`Core focus: ${ensureSentenceEnding(distinctInstr, "en")}`);
  }

  const scopeDetails: string[] = [];
  if (skillNames.length > 0) {
    scopeDetails.push(`skills include ${skillNames.join(", ")}`);
  } else if (capabilityNames.length > 0) {
    scopeDetails.push(`capabilities cover ${capabilityNames.join(", ")}`);
  }
  if (projectNames.length > 0) {
    scopeDetails.push(`managed projects include ${projectNames.join(", ")}`);
  }
  if (scopeDetails.length > 0) {
    const joined = scopeDetails.join("; ");
    parts.push(`${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`);
  } else if (parts.length === 1) {
    parts.push(
      "I can help review current status, diagnose risks or blockers, and propose concrete next steps and improvements.",
    );
  }

  const chatIntro = parts.join(" ").slice(0, 420);
  return {
    chatIntro,
    starterPrompts: [
      {
        label: `Outline priorities for ${trimmedName}`,
        prompt: `Based on ${trimmedName}'s responsibilities, outline the highest-priority next steps and propose an action plan.`,
      },
      {
        label: `Review risks & quick wins for ${trimmedName}`,
        prompt: `Review the current state for ${trimmedName}, highlight key risks or blockers, and suggest concrete improvements.`,
      },
    ],
  };
}
