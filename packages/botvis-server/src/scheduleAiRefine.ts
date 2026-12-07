import type { BotProfile, ProjectInstance } from "@botvis/contracts";

export interface ScheduleAiRefineDraft {
  readonly name?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly promptTemplate?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly projectScopeMode?: string | undefined;
  readonly concurrencyPolicy?: string | undefined;
  readonly misfirePolicy?: string | undefined;
}

export interface ScheduleAiRefineTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface ScheduleAiRefinePatch {
  readonly name?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly promptTemplate?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface ScheduleAiRefineOutput {
  readonly reply: string;
  readonly summary: string | null;
  readonly patch: ScheduleAiRefinePatch;
}

const JSON_FENCE_RE = /```(?:json|botvis-schedule-refine)?\s*\n([\s\S]*?)```/i;
const CRON_FIELD_RE = /^[\d*,/-]+$/;

export function isPlausibleFiveFieldCron(raw: string): boolean {
  const fields = raw.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return fields.every((field) => CRON_FIELD_RE.test(field));
}

export function buildScheduleAiRefinePrompt(input: {
  readonly kind: "botvis" | "host";
  readonly draft: ScheduleAiRefineDraft;
  readonly instruction: string;
  readonly history?: ReadonlyArray<ScheduleAiRefineTurn> | undefined;
  readonly bot?:
    | Pick<BotProfile, "name" | "description" | "instructions" | "role" | "customRoleLabel">
    | null
    | undefined;
  readonly managedProjects?: ReadonlyArray<Pick<ProjectInstance, "name">> | undefined;
  readonly locale?: "zh" | "en" | undefined;
}): string {
  const locale = input.locale ?? (/[\u4e00-\u9fff]/.test(input.instruction) ? "zh" : "en");

  const scheduleLines: string[] = [
    `Name / Title: ${input.draft.name ?? "(untitled)"}`,
    `Enabled: ${input.draft.enabled !== false ? "true" : "false"}`,
  ];
  if (input.kind === "botvis") {
    scheduleLines.push(`Cron (5-field): ${input.draft.cron ?? ""}`);
    scheduleLines.push(`Timezone: ${input.draft.timezone ?? "UTC"}`);
    if (input.draft.projectScopeMode) {
      scheduleLines.push(`Project Scope Mode: ${input.draft.projectScopeMode}`);
    }
    if (input.draft.concurrencyPolicy || input.draft.misfirePolicy) {
      scheduleLines.push(
        `Policy: concurrency=${input.draft.concurrencyPolicy ?? "skip"}, misfire=${input.draft.misfirePolicy ?? "run_once"}`,
      );
    }
  }
  scheduleLines.push("Prompt Template:");
  scheduleLines.push(input.draft.promptTemplate ?? "");

  const botLines: string[] = [];
  if (input.bot) {
    botLines.push(`Owning Bot: ${input.bot.name}`);
    if (input.bot.description?.trim()) {
      botLines.push(`Bot Description: ${input.bot.description.trim()}`);
    }
    if (input.bot.instructions?.trim()) {
      botLines.push(`Bot Instructions: ${input.bot.instructions.trim().slice(0, 600)}`);
    }
  }
  if (input.managedProjects && input.managedProjects.length > 0) {
    botLines.push(
      `Managed Projects: ${input.managedProjects
        .slice(0, 8)
        .map((p) => p.name)
        .join(", ")}`,
    );
  }

  const recentHistory = (input.history ?? []).slice(-8);
  const historyBlock =
    recentHistory.length > 0
      ? recentHistory
          .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.content}`)
          .join("\n")
      : "";

  const editableFieldsDesc =
    input.kind === "botvis"
      ? '"name", "cron", "timezone", "promptTemplate", "enabled"'
      : '"name", "promptTemplate", "enabled"';

  if (locale === "zh") {
    return [
      "你是 Botvis 定时任务配置助手。用户正在通过对话调整一个已有的定时任务。",
      "",
      "当前定时任务配置：",
      ...scheduleLines,
      ...(botLines.length > 0 ? ["", "关联上下文：", ...botLines] : []),
      ...(historyBlock ? ["", "此前对话记录：", historyBlock] : []),
      "",
      `用户最新调整需求：${input.instruction.trim()}`,
      "",
      "要求：",
      "1. 不要调用任何工具或执行命令，直接输出一个合法的 JSON 对象。",
      `2. patch 中仅包含需要修改的字段（允许字段：${editableFieldsDesc}）；未要求修改的字段请省略。`,
      "3. 如果修改 promptTemplate，请返回完整、可直接执行的修订后模板，保留原模板中用户未要求删除的关键步骤和约束。",
      input.kind === "botvis"
        ? "4. 如果修改 cron，请务必给出标准 5 段 Unix Cron 表达式（分 时 日 月 周，例如每天 21:30 为 `30 21 * * *`，工作日 09:00 为 `0 9 * * 1-5`）。"
        : "4. 当前为宿主定时任务，只需调整名称、指令内容或启停状态，无需返回 cron。",
      "5. 如果用户只是提问或讨论而不需要改配置，将 patch 设为 `{}` 并在 reply 中清晰回答。",
      "",
      "请严格按如下 JSON 结构输出（不要输出 JSON 以外的多余内容）：",
      "```json",
      "{",
      '  "reply": "用简洁中文告诉用户你做了哪些调整或直接回答问题。",',
      '  "summary": "一句话改动摘要（若无改动可为 null）",',
      '  "patch": {',
      '    "name": "仅需修改时填写",',
      ...(input.kind === "botvis"
        ? ['    "cron": "仅需修改时填写标准5段Cron",', '    "timezone": "仅需修改时填写IANA时区",']
        : []),
      '    "promptTemplate": "仅需修改时填写完整修订后的定时指令模板",',
      '    "enabled": true',
      "  }",
      "}",
      "```",
    ].join("\n");
  }

  return [
    "You are the Botvis Schedule Configuration Assistant. The user is refining an existing scheduled task through chat.",
    "",
    "Current Schedule Configuration:",
    ...scheduleLines,
    ...(botLines.length > 0 ? ["", "Context:", ...botLines] : []),
    ...(historyBlock ? ["", "Conversation History:", historyBlock] : []),
    "",
    `Latest User Instruction: ${input.instruction.trim()}`,
    "",
    "Requirements:",
    "1. Do NOT call any tools or run commands. Output a single valid JSON object.",
    `2. Include only changed fields inside \`patch\` (allowed keys: ${editableFieldsDesc}). Omit unchanged fields.`,
    "3. When modifying `promptTemplate`, return the complete revised prompt preserving existing steps and constraints the user did not ask to remove.",
    input.kind === "botvis"
      ? "4. When modifying `cron`, output a valid 5-field Unix cron expression (min hour dom month dow)."
      : "4. This is a host scheduled task; do not return `cron` or `timezone`.",
    "5. If the user is only asking a question, return `patch: {}` and answer concisely in `reply`.",
    "",
    "Return strictly this JSON structure:",
    "```json",
    "{",
    '  "reply": "Concise explanation of the adjustments made.",',
    '  "summary": "One-line summary of changes (or null)",',
    '  "patch": {}',
    "}",
    "```",
  ].join("\n");
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const fenceMatch = JSON_FENCE_RE.exec(trimmed);
  if (fenceMatch?.[1]) {
    candidates.push(fenceMatch[1].trim());
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  candidates.push(trimmed);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function parseScheduleAiRefineOutput(
  rawText: string,
  kind: "botvis" | "host",
): ScheduleAiRefineOutput {
  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    return {
      reply: rawText.trim() || "No response from AI.",
      summary: null,
      patch: {},
    };
  }

  const reply =
    typeof parsed.reply === "string" && parsed.reply.trim().length > 0
      ? parsed.reply.trim()
      : typeof parsed.summary === "string" && parsed.summary.trim().length > 0
        ? parsed.summary.trim()
        : "Updated schedule draft.";

  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim().length > 0
      ? parsed.summary.trim()
      : null;

  const rawPatch =
    parsed.patch && typeof parsed.patch === "object" && !Array.isArray(parsed.patch)
      ? (parsed.patch as Record<string, unknown>)
      : {};

  const patch: {
    name?: string;
    cron?: string;
    timezone?: string;
    promptTemplate?: string;
    enabled?: boolean;
  } = {};

  if (typeof rawPatch.name === "string" && rawPatch.name.trim().length > 0) {
    patch.name = rawPatch.name.trim();
  }
  if (typeof rawPatch.promptTemplate === "string" && rawPatch.promptTemplate.trim().length > 0) {
    patch.promptTemplate = rawPatch.promptTemplate.trim();
  }
  if (typeof rawPatch.enabled === "boolean") {
    patch.enabled = rawPatch.enabled;
  }
  if (kind === "botvis") {
    if (
      typeof rawPatch.cron === "string" &&
      rawPatch.cron.trim().length > 0 &&
      isPlausibleFiveFieldCron(rawPatch.cron)
    ) {
      patch.cron = rawPatch.cron.trim();
    }
    if (typeof rawPatch.timezone === "string" && rawPatch.timezone.trim().length > 0) {
      patch.timezone = rawPatch.timezone.trim();
    }
  }

  return {
    reply,
    summary,
    patch,
  };
}
