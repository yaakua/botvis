import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export type BotChatProcessStepType =
  | "reasoning"
  | "command"
  | "file_change"
  | "file_search"
  | "web_search"
  | "tool"
  | "subagent"
  | "plan"
  | "notice"
  | "error";

export type BotChatProcessStepStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface BotChatProcessStep {
  readonly id: string;
  readonly type: BotChatProcessStepType;
  readonly status: BotChatProcessStepStatus;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly ordinal: number;
}

export interface BotChatProcessSummary {
  readonly startedAt: string;
  readonly completedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly steps: ReadonlyArray<BotChatProcessStep>;
}

const MAX_TITLE_CHARS = 140;
const MAX_REASONING_DETAIL_CHARS = 2_000;
const MAX_TOOL_DETAIL_CHARS = 1_500;
const MAX_PERSISTED_PROCESS_STEPS = 80;

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trimEnd()}…`;
}

function firstReadableLine(text: string): string {
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+>]\s+)+/, "")
      .replace(/^\*\*(.+?)\*\*$/, "$1")
      .replace(/^__(.+?)__$/, "$1")
      .trim();
    if (cleaned.length > 0) {
      return truncateText(cleaned, MAX_TITLE_CHARS);
    }
  }
  return "";
}

function stringifyCompact(value: unknown, maxChars: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? truncateText(trimmed, maxChars) : undefined;
  }
  try {
    const serialized = JSON.stringify(value, null, 2);
    if (!serialized || serialized === "{}" || serialized === "[]") return undefined;
    return truncateText(serialized, maxChars);
  } catch {
    return truncateText(String(value), maxChars);
  }
}

export function toIsoTimestamp(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (DateTime.isDateTime(value)) {
    return DateTime.formatIso(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return Number.isNaN(Date.parse(trimmed)) ? undefined : trimmed;
  }
  return undefined;
}

export function computeDurationMs(
  startedAt: string | undefined,
  completedAt: string | undefined,
): number | undefined {
  if (!startedAt || !completedAt) return undefined;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(completedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return undefined;
  return Math.max(0, endMs - startMs);
}

function normalizeStatus(raw: unknown, streaming?: boolean): BotChatProcessStepStatus {
  if (streaming) return "running";
  if (
    raw === "pending" ||
    raw === "running" ||
    raw === "completed" ||
    raw === "failed" ||
    raw === "cancelled"
  ) {
    return raw;
  }
  return "running";
}

function isTerminalStatus(status: BotChatProcessStepStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

const GENERIC_COMMAND_TITLES = new Set([
  "command",
  "run command",
  "ran command",
  "running command",
  "execute command",
  "executed command",
  "shell",
  "bash",
  "terminal",
]);

function isGenericCommandTitle(title: string): boolean {
  return GENERIC_COMMAND_TITLES.has(title.trim().toLowerCase());
}

export function turnItemToProcessStep(item: OrchestrationV2TurnItem): BotChatProcessStep | null {
  const startedAt = toIsoTimestamp(item.startedAt);
  const completedAt = toIsoTimestamp(item.completedAt);
  const durationMs = computeDurationMs(startedAt, completedAt);
  const ordinal = typeof item.ordinal === "number" ? item.ordinal : 0;
  const explicitTitle = item.title?.trim() ? truncateText(item.title.trim(), MAX_TITLE_CHARS) : "";

  switch (item.type) {
    case "reasoning": {
      const text = item.text.trim();
      const status = normalizeStatus(item.status, item.streaming);
      if (!text && isTerminalStatus(status)) return null;
      return {
        id: String(item.id),
        type: "reasoning",
        status,
        title: explicitTitle || firstReadableLine(text) || "",
        ...(text ? { detail: truncateText(text, MAX_REASONING_DETAIL_CHARS) } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "command_execution": {
      const cmd = item.input.trim();
      const commandPreview = firstReadableLine(cmd);
      const title =
        (explicitTitle && !isGenericCommandTitle(explicitTitle) ? explicitTitle : "") ||
        commandPreview ||
        explicitTitle ||
        "Command";
      const detailParts: string[] = [];
      if (cmd) detailParts.push(`$ ${cmd}`);
      if (item.output?.trim()) {
        detailParts.push(truncateText(item.output.trim(), MAX_TOOL_DETAIL_CHARS));
      }
      if (typeof item.exitCode === "number" && item.exitCode !== 0) {
        detailParts.push(`exit code: ${item.exitCode}`);
      }
      const detail =
        detailParts.length > 0
          ? truncateText(detailParts.join("\n\n"), MAX_TOOL_DETAIL_CHARS)
          : undefined;
      return {
        id: String(item.id),
        type: "command",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "file_change": {
      const stats: string[] = [];
      if (typeof item.additions === "number" && item.additions > 0) {
        stats.push(`+${item.additions}`);
      }
      if (typeof item.deletions === "number" && item.deletions > 0) {
        stats.push(`-${item.deletions}`);
      }
      const baseTitle = explicitTitle || item.fileName;
      const title = truncateText(
        stats.length > 0 ? `${baseTitle} (${stats.join(" ")})` : baseTitle,
        MAX_TITLE_CHARS,
      );
      const detail = item.diffStr?.trim()
        ? truncateText(item.diffStr.trim(), MAX_TOOL_DETAIL_CHARS)
        : undefined;
      return {
        id: String(item.id),
        type: "file_change",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(typeof item.additions === "number" ? { additions: item.additions } : {}),
        ...(typeof item.deletions === "number" ? { deletions: item.deletions } : {}),
        ordinal,
      };
    }

    case "file_search": {
      const title =
        explicitTitle ||
        (item.pattern?.trim() ? truncateText(item.pattern.trim(), MAX_TITLE_CHARS) : "File search");
      const results = item.results ?? [];
      const detail =
        results.length > 0
          ? truncateText(
              results
                .slice(0, 30)
                .map((r) =>
                  typeof r === "string" ? r : "path" in r ? String(r.path) : JSON.stringify(r),
                )
                .join("\n"),
              MAX_TOOL_DETAIL_CHARS,
            )
          : undefined;
      return {
        id: String(item.id),
        type: "file_search",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "web_search": {
      const patternLabel = item.patterns?.filter(Boolean).join(", ");
      const title =
        explicitTitle ||
        (patternLabel ? truncateText(patternLabel, MAX_TITLE_CHARS) : "Web search");
      const results = item.results ?? [];
      const detail =
        results.length > 0
          ? truncateText(
              results
                .slice(0, 15)
                .map((r) => {
                  const titleText = "title" in r && r.title ? String(r.title) : "";
                  const urlText = "url" in r && r.url ? String(r.url) : "";
                  return [titleText, urlText].filter(Boolean).join(" - ");
                })
                .filter(Boolean)
                .join("\n"),
              MAX_TOOL_DETAIL_CHARS,
            )
          : undefined;
      return {
        id: String(item.id),
        type: "web_search",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "dynamic_tool": {
      const title = explicitTitle || item.toolName?.trim() || "Tool call";
      const parts: string[] = [];
      const inputStr = stringifyCompact(item.input, MAX_TOOL_DETAIL_CHARS / 2);
      const outputStr = stringifyCompact(item.output, MAX_TOOL_DETAIL_CHARS / 2);
      if (inputStr) parts.push(inputStr);
      if (outputStr) parts.push(outputStr);
      const detail =
        parts.length > 0 ? truncateText(parts.join("\n\n"), MAX_TOOL_DETAIL_CHARS) : undefined;
      return {
        id: String(item.id),
        type: "tool",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "subagent": {
      const title = explicitTitle || firstReadableLine(item.prompt) || "Subagent";
      const detailText = item.progress?.trim() || item.result?.trim() || item.prompt.trim();
      const detail = detailText ? truncateText(detailText, MAX_TOOL_DETAIL_CHARS) : undefined;
      return {
        id: String(item.id),
        type: "subagent",
        status: normalizeStatus(item.status),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "todo_list": {
      const title = explicitTitle || item.explanation?.trim() || "Plan";
      const detail =
        item.steps.length > 0
          ? truncateText(
              item.steps.map((step) => `[${step.status}] ${step.text}`).join("\n"),
              MAX_TOOL_DETAIL_CHARS,
            )
          : undefined;
      return {
        id: String(item.id),
        type: "plan",
        status: normalizeStatus(item.status),
        title: truncateText(title, MAX_TITLE_CHARS),
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "proposed_plan": {
      const title = explicitTitle || firstReadableLine(item.markdown) || "Proposed plan";
      const detail = item.markdown.trim()
        ? truncateText(item.markdown.trim(), MAX_TOOL_DETAIL_CHARS)
        : undefined;
      return {
        id: String(item.id),
        type: "plan",
        status: normalizeStatus(item.status, item.streaming),
        title,
        ...(detail ? { detail } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "system_notice": {
      const msg = item.message.trim();
      if (!msg) return null;
      return {
        id: String(item.id),
        type: "notice",
        status: normalizeStatus(item.status),
        title: explicitTitle || truncateText(msg, MAX_TITLE_CHARS),
        detail: truncateText(msg, MAX_TOOL_DETAIL_CHARS),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "error": {
      const msg = item.failure.message.trim();
      return {
        id: String(item.id),
        type: "error",
        status: "failed",
        title: explicitTitle || truncateText(msg || "Error", MAX_TITLE_CHARS),
        ...(msg ? { detail: truncateText(msg, MAX_TOOL_DETAIL_CHARS) } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    case "approval_request": {
      const text = item.prompt?.trim() || item.reason?.trim() || "Approval requested";
      return {
        id: String(item.id),
        type: "notice",
        status: normalizeStatus(item.status),
        title: explicitTitle || truncateText(text, MAX_TITLE_CHARS),
        detail: truncateText(text, MAX_TOOL_DETAIL_CHARS),
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal,
      };
    }

    default:
      return null;
  }
}

export class BotChatProcessTracker {
  readonly startedAt: string;
  private readonly steps = new Map<string, BotChatProcessStep>();
  private readonly insertionOrder = new Map<string, number>();
  private nextOrder = 0;

  constructor(startedAt: string = new Date().toISOString()) {
    this.startedAt = startedAt;
  }

  upsertTurnItem(
    item: OrchestrationV2TurnItem,
    nowIso: string = new Date().toISOString(),
  ): { readonly changed: boolean; readonly structural: boolean } {
    const incoming = turnItemToProcessStep(item);
    if (!incoming) return { changed: false, structural: false };

    const existing = this.steps.get(incoming.id);
    if (!existing) {
      this.insertionOrder.set(incoming.id, this.nextOrder++);
    }

    const startedAt = existing?.startedAt ?? incoming.startedAt ?? nowIso;
    const completedAt =
      incoming.completedAt ??
      existing?.completedAt ??
      (isTerminalStatus(incoming.status) ? nowIso : undefined);
    const durationMs =
      incoming.durationMs ?? computeDurationMs(startedAt, completedAt) ?? existing?.durationMs;

    const merged: BotChatProcessStep = {
      ...incoming,
      title: incoming.title || existing?.title || "",
      ...(incoming.detail !== undefined
        ? { detail: incoming.detail }
        : existing?.detail !== undefined
          ? { detail: existing.detail }
          : {}),
      startedAt,
      ...(completedAt ? { completedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    };

    if (
      existing &&
      existing.type === merged.type &&
      existing.status === merged.status &&
      existing.title === merged.title &&
      existing.detail === merged.detail &&
      existing.completedAt === merged.completedAt
    ) {
      return { changed: false, structural: false };
    }

    const structural =
      !existing || existing.status !== merged.status || existing.type !== merged.type;
    this.steps.set(merged.id, merged);
    return { changed: true, structural };
  }

  snapshot(): BotChatProcessSummary {
    return {
      startedAt: this.startedAt,
      steps: this.sortedSteps(),
    };
  }

  finalize(
    finalItems: ReadonlyArray<OrchestrationV2TurnItem> | undefined,
    completedAt: string = new Date().toISOString(),
    terminalStatus: "completed" | "failed" | "cancelled" = "completed",
  ): BotChatProcessSummary {
    if (finalItems) {
      for (const item of finalItems) {
        this.upsertTurnItem(item, completedAt);
      }
    }

    const settled: BotChatProcessStep[] = [];
    for (const step of this.sortedSteps()) {
      if (isTerminalStatus(step.status)) {
        settled.push(step);
      } else {
        const stepCompletedAt = step.completedAt ?? completedAt;
        const durationMs = computeDurationMs(step.startedAt, stepCompletedAt);
        settled.push({
          ...step,
          status: terminalStatus,
          completedAt: stepCompletedAt,
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
      }
    }

    return {
      startedAt: this.startedAt,
      completedAt,
      durationMs: computeDurationMs(this.startedAt, completedAt),
      steps: settled,
    };
  }

  private sortedSteps(): ReadonlyArray<BotChatProcessStep> {
    const ordered = [...this.steps.values()].sort((a, b) => {
      if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
      return (this.insertionOrder.get(a.id) ?? 0) - (this.insertionOrder.get(b.id) ?? 0);
    });
    return this.capProcessSteps(ordered);
  }

  private capProcessSteps(
    ordered: ReadonlyArray<BotChatProcessStep>,
  ): ReadonlyArray<BotChatProcessStep> {
    if (ordered.length <= MAX_PERSISTED_PROCESS_STEPS) return ordered;
    const pinned = new Set<string>();
    for (const step of ordered) {
      if (
        step.type === "file_change" ||
        step.status === "running" ||
        step.status === "pending" ||
        step.status === "failed"
      ) {
        pinned.add(step.id);
      }
    }
    const remainingBudget = Math.max(0, MAX_PERSISTED_PROCESS_STEPS - pinned.size);
    const keepIds = new Set<string>(pinned);
    if (remainingBudget > 0) {
      let added = 0;
      for (let i = ordered.length - 1; i >= 0 && added < remainingBudget; i -= 1) {
        const step = ordered[i];
        if (!step || keepIds.has(step.id)) continue;
        keepIds.add(step.id);
        added += 1;
      }
    }
    return ordered.filter((step) => keepIds.has(step.id));
  }
}
