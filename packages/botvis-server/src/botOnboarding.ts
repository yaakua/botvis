// @effect-diagnostics globalDate:off
import type {
  BotChoiceCard,
  BotChoiceOption,
  BotChoiceSelectionMode,
  BotProfile,
} from "@botvis/contracts";

export interface BotOnboardingPrompt {
  readonly content: string;
  readonly choiceCard: BotChoiceCard;
  readonly suggestedDirections: ReadonlyArray<string>;
  readonly locale: "zh" | "en";
}

const CJK_RE = /[\u3400-\u9fff]/;

const CHOICE_FENCE_RE = /```botvis-choice\s*\n([\s\S]*?)```/i;
const JSON_FENCE_RE = /```json\s*\n([\s\S]*?)```/i;
const INCOMPLETE_CHOICE_FENCE_RE = /```(?:botvis-choice|json)\b[\s\S]*$/i;

export function resolveOnboardingLocale(
  botName: string,
  preferredLocale?: "zh" | "en",
): "zh" | "en" {
  return preferredLocale ?? (CJK_RE.test(botName) ? "zh" : "en");
}

export function buildBotOnboardingAiPrompt(
  bot: Pick<BotProfile, "name" | "description" | "role">,
  preferredLocale?: "zh" | "en",
): string {
  const trimmedName = bot.name.trim() || "Bot";
  const locale = resolveOnboardingLocale(trimmedName, preferredLocale);
  const roleHint = bot.role ? ` (role: ${bot.role})` : "";
  const descHint = bot.description?.trim() ? `\nDescription: ${bot.description.trim()}` : "";

  if (locale === "zh") {
    return [
      `当前用户刚刚创建了一个名为「${trimmedName}」的新 Bot${roleHint}。${descHint}`,
      "",
      "请你作为这个 Bot 主动向用户发出第一条开场消息，并提出 **1 组核心选择题**，帮助用户快速确定你的核心职责或工作方向。",
      "",
      "要求：",
      "1. 用自然、简洁的中文打招呼（1-2 句话），贴合「" +
        trimmedName +
        "」的真实业务语境，不要套用固定模板或生硬人设。",
      "2. 不要在正文里用 1. 2. 3. 重复列出选项，选项会由下方的结构化选择框直接渲染。",
      "3. 根据「" +
        trimmedName +
        "」这个名字的真实含义，推断 4 个左右具体、贴切且互不重复的选项，每项包含简短标题（4-12 字）和一句具体说明（12-28 字）。",
      '4. 根据问题本身决定 "selectionMode"：适合组合多项职责时用 "multiple"，互斥二选一/多选一时用 "single"。',
      "5. 在开场白后紧跟且仅输出一个 ```botvis-choice 代码块，严格使用如下 JSON 格式：",
      "",
      "```botvis-choice",
      "{",
      '  "question": "1 句简短明确的核心问题",',
      '  "selectionMode": "multiple",',
      '  "allowCustomInput": true,',
      '  "customInputPlaceholder": "也可以补充具体目标、范围或偏好...",',
      '  "options": [',
      '    { "id": "opt-1", "label": "简短标题", "description": "一句话说明具体做什么" }',
      "  ]",
      "}",
      "```",
    ].join("\n");
  }

  return [
    `The user just created a new Bot named "${trimmedName}"${roleHint}.${descHint}`,
    "",
    "Send a brief, natural first greeting as this Bot and ask **1 core question** with structured choices to help the user define your focus.",
    "",
    "Requirements:",
    `1. Write 1-2 natural sentences tailored to what "${trimmedName}" actually does. Avoid rigid templates.`,
    "2. Do NOT repeat the options as a numbered list in the prose; the UI renders them in an interactive selection box.",
    `3. Infer 4 concrete, distinct, domain-accurate options directly from the name "${trimmedName}". Each option should have a concise label (2-6 words) and a one-line description.`,
    '4. Choose "selectionMode": "multiple" when directions can be combined, or "single" when mutually exclusive.',
    "5. Immediately after the greeting, output exactly one ```botvis-choice fenced JSON block in this schema:",
    "",
    "```botvis-choice",
    "{",
    '  "question": "One concise core question",',
    '  "selectionMode": "multiple",',
    '  "allowCustomInput": true,',
    '  "customInputPlaceholder": "Add specific goals, scope, or preferences...",',
    '  "options": [',
    '    { "id": "opt-1", "label": "Short title", "description": "One-line concrete description" }',
    "  ]",
    "}",
    "```",
  ].join("\n");
}

function normalizeChoiceOptions(raw: unknown): BotChoiceOption[] {
  if (!Array.isArray(raw)) return [];
  const options: BotChoiceOption[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    let id = `opt-${i + 1}`;
    let label = "";
    let description: string | undefined;

    if (typeof item === "string") {
      label = item.trim();
    } else if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      if (typeof record.id === "string" && record.id.trim()) {
        id = record.id.trim();
      }
      if (typeof record.label === "string" && record.label.trim()) {
        label = record.label.trim();
      } else if (typeof record.title === "string" && record.title.trim()) {
        label = record.title.trim();
      }
      if (typeof record.description === "string" && record.description.trim()) {
        description = record.description.trim();
      }
    }

    if (!label) continue;
    const dedupeKey = label.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    options.push(description ? { id, label, description } : { id, label });
    if (options.length >= 6) break;
  }

  return options;
}

function parseChoiceCardJson(jsonText: string): BotChoiceCard | null {
  try {
    const parsed = JSON.parse(jsonText.trim()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const options = normalizeChoiceOptions(record.options);
    if (options.length < 2) return null;

    const rawQuestion = typeof record.question === "string" ? record.question.trim() : "";
    if (!rawQuestion) return null;

    const rawMode = record.selectionMode ?? record.mode;
    const selectionMode: BotChoiceSelectionMode =
      rawMode === "single" || rawMode === "radio" ? "single" : "multiple";

    return {
      question: rawQuestion,
      selectionMode,
      options,
      allowCustomInput:
        typeof record.allowCustomInput === "boolean" ? record.allowCustomInput : true,
      ...(typeof record.customInputPlaceholder === "string" && record.customInputPlaceholder.trim()
        ? { customInputPlaceholder: record.customInputPlaceholder.trim() }
        : {}),
      ...(typeof record.submitLabel === "string" && record.submitLabel.trim()
        ? { submitLabel: record.submitLabel.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

export function extractBotChoiceCard(rawText: string): {
  readonly text: string;
  readonly choiceCard: BotChoiceCard | null;
} {
  const choiceMatch = CHOICE_FENCE_RE.exec(rawText);
  if (choiceMatch && choiceMatch[1]) {
    const card = parseChoiceCardJson(choiceMatch[1]);
    if (card) {
      const cleaned = rawText.replace(choiceMatch[0], "").trim();
      return { text: cleaned, choiceCard: card };
    }
  }

  const jsonMatch = JSON_FENCE_RE.exec(rawText);
  if (jsonMatch && jsonMatch[1]) {
    const card = parseChoiceCardJson(jsonMatch[1]);
    if (card) {
      const cleaned = rawText.replace(jsonMatch[0], "").trim();
      return { text: cleaned, choiceCard: card };
    }
  }

  return { text: rawText.trim(), choiceCard: null };
}

export function stripIncompleteChoiceBlock(streamingText: string): string {
  const extracted = extractBotChoiceCard(streamingText);
  if (extracted.choiceCard) return extracted.text;
  return streamingText.replace(INCOMPLETE_CHOICE_FENCE_RE, "").trimEnd();
}

export function buildBotOnboardingPrompt(
  botName: string,
  preferredLocale?: "zh" | "en",
): BotOnboardingPrompt {
  const trimmedName = botName.trim() || "Bot";
  const locale = resolveOnboardingLocale(trimmedName, preferredLocale);

  const options: BotChoiceOption[] =
    locale === "zh"
      ? [
          {
            id: "research-plan",
            label: "资料调研与方案梳理",
            description: `围绕「${trimmedName}」做信息整理、分析并输出可执行方案`,
          },
          {
            id: "execution",
            label: "日常任务执行与落地",
            description: `按你派发的目标直接推进「${trimmedName}」相关具体任务`,
          },
          {
            id: "tracking",
            label: "定期跟踪与复盘汇报",
            description: `持续关注「${trimmedName}」进展，主动汇总关键结论与下一步建议`,
          },
        ]
      : [
          {
            id: "research-plan",
            label: "Research & planning",
            description: `Gather context and draft actionable plans for "${trimmedName}"`,
          },
          {
            id: "execution",
            label: "Hands-on execution",
            description: `Carry out concrete tasks related to "${trimmedName}" as assigned`,
          },
          {
            id: "tracking",
            label: "Tracking & summaries",
            description: `Monitor progress for "${trimmedName}" and share concise updates`,
          },
        ];

  const choiceCard: BotChoiceCard = {
    question:
      locale === "zh"
        ? `你希望「${trimmedName}」重点负责哪些方向？`
        : `What should "${trimmedName}" focus on first?`,
    selectionMode: "multiple",
    options,
    allowCustomInput: true,
    customInputPlaceholder:
      locale === "zh"
        ? "也可以补充具体目标、项目范围或协作偏好..."
        : "Add specific goals, scope, or working preferences...",
  };

  const content =
    locale === "zh"
      ? `你好！我是 **${trimmedName}**。在开始之前，先确认一下你最希望我负责的方向（也可以跳过，直接给我派发任务）。`
      : `Hi! I'm **${trimmedName}**. Pick what you'd like me to focus on below, or skip and start assigning tasks right away.`;

  return {
    content,
    choiceCard,
    suggestedDirections: options.map((opt) =>
      opt.description ? `${opt.label}：${opt.description}` : opt.label,
    ),
    locale,
  };
}

export function buildOnboardingConfirmedReply(
  bot: BotProfile,
  instructionsSummary: string,
): string {
  const isZh = CJK_RE.test(bot.name) || CJK_RE.test(instructionsSummary);
  if (isZh) {
    return `已记住我的核心职责并写入「${bot.name}」的设定中：\n\n> ${instructionsSummary}\n\n现在你可以直接派发任务或继续补充规则，随时都可以在右上角「设置」里微调。`;
  }
  return `Got it! I've saved these responsibilities for **${bot.name}**:\n\n> ${instructionsSummary}\n\nYou can start assigning tasks right away or adjust my settings anytime from the top-right Settings button.`;
}
