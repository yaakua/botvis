// @effect-diagnostics globalDate:off
import {
  resolveMemoryRecallMode,
  type BotMemoryEntry,
  type BotMemoryRecallMode,
  type MemoryOptimizationSuggestionKind,
  type MemoryProposalAction,
  type MemoryProposalDiagnostic,
} from "@botvis/contracts";
import { ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ProjectStoreV2,
  ThreadManagementService,
  defineHttpRouteContribution,
  type HttpRouteContribution,
} from "../../../apps/server/src/extensionApi.ts";
import { BOTVIS_HTTP_ROUTES, BOTVIS_EXTENSION_OWNER_ID } from "@botvis/contracts";
import { getHeader, getQueryParams, jsonResponse, requireParam } from "./httpHelpers.ts";
import { BotvisControlPlaneService, type BotvisControlPlane } from "./runtime.ts";
import { resolveBotvisThreadTarget } from "./turnContext.ts";

export type HeavyActivityCategory =
  | "browser_screenshot"
  | "full_test_or_check"
  | "heavy_media_or_publish";

export interface DiagnosticTurnItemLike {
  readonly id?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly type: string;
  readonly title?: string | null | undefined;
  readonly input?: unknown;
  readonly text?: string | null | undefined;
  readonly startedAt?: unknown;
  readonly completedAt?: unknown;
  readonly updatedAt?: unknown;
}

export interface DiagnosticRunLike {
  readonly id: string;
  readonly status: string;
  readonly requestedAt?: unknown;
  readonly startedAt?: unknown;
  readonly completedAt?: unknown;
}

export interface AnalyzeRunInput {
  readonly threadId: string;
  readonly run: DiagnosticRunLike;
  readonly userPrompt: string;
  readonly turnItems: ReadonlyArray<DiagnosticTurnItemLike>;
  readonly injectedMemories: ReadonlyArray<BotMemoryEntry>;
  readonly historicalDurationMs?: ReadonlyArray<number> | undefined;
  readonly nowMs?: number | undefined;
}

export interface MemoryAnomalyCandidate {
  readonly culprit: BotMemoryEntry;
  readonly action: MemoryProposalAction;
  readonly proposedRecallMode: BotMemoryRecallMode;
  readonly proposedContent: string;
  readonly proposedSummary: string;
  readonly reason: string;
  readonly diagnostic: MemoryProposalDiagnostic;
  readonly score: number;
  readonly matchedCategories: ReadonlyArray<HeavyActivityCategory>;
  readonly heavyActivityCounts: Readonly<Record<HeavyActivityCategory, number>>;
}

export interface LlmRefinementResult {
  readonly culpritMemoryId: string | null;
  readonly confidence: "high" | "medium" | "low";
  readonly action?: MemoryProposalAction | undefined;
  readonly suggestionKind?: MemoryOptimizationSuggestionKind | undefined;
  readonly proposedRecallMode?: BotMemoryRecallMode | null | undefined;
  readonly proposedContent?: string | undefined;
  readonly proposedSummary?: string | undefined;
  readonly reason?: string | undefined;
}

export type AnomalyLlmRefiner = (context: {
  readonly candidate: MemoryAnomalyCandidate;
  readonly userPrompt: string;
  readonly injectedAlwaysMemories: ReadonlyArray<BotMemoryEntry>;
  readonly heavyActivities: ReadonlyArray<HeavyActivityCategory>;
}) => Promise<LlmRefinementResult | null> | Effect.Effect<LlmRefinementResult | null, unknown>;

const LONG_DURATION_THRESHOLD_MS = 5 * 60_000;
const RELATIVE_DURATION_FLOOR_MS = 2 * 60_000;
const RELATIVE_DURATION_MULTIPLIER = 2.5;
const MIN_HISTORICAL_SAMPLES = 4;
const HIGH_TOOL_COUNT_THRESHOLD = 45;
const HIGH_TOOL_COUNT_DURATION_FLOOR_MS = 90_000;
const SILENCE_BEFORE_REPLY_THRESHOLD_MS = 4 * 60_000;
const SILENCE_TOOL_COUNT_FLOOR = 25;
const HEAVY_ACTIVITY_DURATION_FLOOR_MS = 90_000;
const HEAVY_ACTIVITY_COUNT_THRESHOLD = 2;
const MIN_ATTRIBUTION_SCORE = 4;
const MAX_ANALYZED_RUNS = 512;

const IMPERATIVE_CUE_RE =
  /必须|务必|一律|每次|始终|不得|不能只|禁止|不要只|都要|都要先|交付前|\bmust\b|\balways\b|every\s+time|never\s+skip|before\s+delivering|required\b/iu;

const CJK_RE = /[\u4e00-\u9fff]/u;

const ACTIVITY_TOOL_PATTERNS: Readonly<Record<HeavyActivityCategory, RegExp>> = {
  browser_screenshot:
    /browser\.test|playwright|chromium|screenshot|screenshot_dir|tmp_shot_dir|ego-browser|preview_screenshot|capture_tools/iu,
  full_test_or_check:
    /check:changed|\bvp\s+test\b|\bvitest\b|\btypecheck\b|i18n:check|\btsc\b|\beslint\b|\boxlint\b|\bpytest\b|cargo\s+test|\bgo\s+test\b/iu,
  heavy_media_or_publish: /\bffmpeg\b|colab-tts|\brender\b|\bpublish\b|upload_media|\bvideo\b/iu,
};

const ACTIVITY_MEMORY_PATTERNS: Readonly<Record<HeavyActivityCategory, RegExp>> = {
  browser_screenshot:
    /截图|截屏|浏览器测试|效果图|视觉验证|screenshot|browser\s+test|playwright|chromium|capture/iu,
  full_test_or_check:
    /全量测试|完整检查|所有测试|回归测试|类型检查|check:changed|full\s+test|all\s+tests|regression\s+test|typecheck|i18n:check/iu,
  heavy_media_or_publish:
    /视频|配音|渲染|发布|投稿|video|voiceover|tts|render|publish|upload\s+media/iu,
};

const ACTIVITY_USER_REQUEST_PATTERNS: Readonly<Record<HeavyActivityCategory, RegExp>> = {
  browser_screenshot:
    /截图|截屏|截个图|截张图|效果图|浏览器验证|screenshot|screen\s*shot|capture|playwright|chromium/iu,
  full_test_or_check:
    /全量测试|完整测试|跑测试|跑一下测试|检查一下|回归测试|check:changed|full\s+test|run\s+tests|typecheck|lint/iu,
  heavy_media_or_publish:
    /做视频|生成视频|配音|渲染|发布|投稿|ffmpeg|colab-tts|render|publish|upload/iu,
};

const ACTIVITY_LABELS_ZH: Readonly<Record<HeavyActivityCategory, string>> = {
  browser_screenshot: "浏览器截图测试",
  full_test_or_check: "全量测试/检查",
  heavy_media_or_publish: "媒体渲染/发布",
};

const ACTIVITY_LABELS_EN: Readonly<Record<HeavyActivityCategory, string>> = {
  browser_screenshot: "browser screenshot runs",
  full_test_or_check: "full test/check suites",
  heavy_media_or_publish: "media render/publish steps",
};

function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "object") {
    if (
      "epochMillis" in value &&
      typeof (value as { epochMillis?: unknown }).epochMillis === "number"
    ) {
      return (value as { epochMillis: number }).epochMillis;
    }
    try {
      return DateTime.toEpochMillis(value as DateTime.Utc);
    } catch {
      return null;
    }
  }
  return null;
}

function formatDurationCompact(durationMs: number, zh: boolean): string {
  const totalSec = Math.max(1, Math.round(durationMs / 1000));
  if (totalSec < 60) return zh ? `${totalSec} 秒` : `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (sec === 0 || min >= 10) return zh ? `${min} 分钟` : `${min}m`;
  return zh ? `${min} 分 ${sec} 秒` : `${min}m ${sec}s`;
}

function stringifyTurnItemSignal(item: DiagnosticTurnItemLike): string {
  const parts: string[] = [];
  if (item.title) parts.push(item.title);
  if (typeof item.input === "string") {
    parts.push(item.input.slice(0, 600));
  } else if (item.input !== null && item.input !== undefined) {
    try {
      parts.push(JSON.stringify(item.input).slice(0, 600));
    } catch {
      // Ignore unserializable tool payloads.
    }
  }
  return parts.join(" ");
}

function isToolTurnItem(item: DiagnosticTurnItemLike): boolean {
  return (
    item.type === "command_execution" || item.type === "dynamic_tool" || item.type === "file_change"
  );
}

export function computeP75(values: ReadonlyArray<number>): number | null {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).toSorted((a, b) => a - b);
  if (valid.length < MIN_HISTORICAL_SAMPLES) return null;
  const idx = Math.min(valid.length - 1, Math.floor((valid.length - 1) * 0.75));
  return valid[idx] ?? null;
}

function buildNarrowedRuleText(
  category: HeavyActivityCategory | null,
  originalContent: string,
  zh: boolean,
): { readonly content: string; readonly summary: string } {
  if (category === "browser_screenshot") {
    return zh
      ? {
          content:
            "仅在代码改完且确实涉及页面视觉或交互 UI 调整，或用户明确要求截图时，最后截 1 张最终效果图展示；纯逻辑、后端或排查类任务不启动浏览器截图，也不要为截图反复重跑整套浏览器测试。",
          summary: "按需：仅在涉及 UI 调整或用户要求时截最终效果图",
        }
      : {
          content:
            "Only capture one final UI screenshot after edits that affect visual or interactive UI, or when the user explicitly asks for one. Skip browser screenshots for logic, backend, or investigation tasks.",
          summary: "On-demand: capture a final screenshot only for UI changes",
        };
  }
  if (category === "full_test_or_check") {
    return zh
      ? {
          content:
            "日常修改优先只运行与改动直接相关的最小单测；仅在用户明确要求、发布前或跨模块大改时再运行全量测试或完整检查。",
          summary: "按需：平时跑最小相关单测，必要时再跑全量检查",
        }
      : {
          content:
            "Prefer running only the minimal tests directly tied to the change. Run full test suites or broad checks only when requested, before release, or for large cross-module changes.",
          summary: "On-demand: run minimal targeted tests by default",
        };
  }
  if (category === "heavy_media_or_publish") {
    return zh
      ? {
          content:
            "仅在用户明确要求渲染、配音、视频生成或发布交付时再执行相关重流程，避免在普通排查或草稿讨论中提前触发。",
          summary: "按需：仅在明确要求时执行渲染或发布流程",
        }
      : {
          content:
            "Run rendering, TTS, video generation, or publish workflows only when explicitly requested, avoiding heavy runs during ordinary investigation or drafts.",
          summary: "On-demand: run media or publish workflows only on request",
        };
  }
  const softened = originalContent
    .trim()
    .replace(/必须|务必|一律/gu, "按需在明确需要时")
    .replace(/\bmust\b/giu, "should when explicitly needed")
    .replace(/\balways\b/giu, "when relevant");
  const content =
    softened !== originalContent.trim()
      ? softened
      : zh
        ? `仅在与当前任务明确相关或用户要求时执行：${originalContent.trim()}`
        : `Apply only when explicitly relevant or requested: ${originalContent.trim()}`;
  return {
    content,
    summary: content.slice(0, 80),
  };
}

export function analyzeRunForMemoryAnomalies(
  input: AnalyzeRunInput,
): MemoryAnomalyCandidate | null {
  const alwaysMemories = input.injectedMemories.filter(
    (entry) =>
      entry.status !== "forgotten" &&
      entry.status !== "superseded" &&
      resolveMemoryRecallMode(entry) === "always",
  );
  if (alwaysMemories.length === 0) return null;

  const startMs = toEpochMs(input.run.startedAt) ?? toEpochMs(input.run.requestedAt);
  const endMs = toEpochMs(input.run.completedAt) ?? input.nowMs ?? Date.now();
  const durationMs = startMs !== null && endMs >= startMs ? endMs - startMs : 0;

  const scopedItems = input.turnItems.filter(
    (item) =>
      item.runId === null || item.runId === undefined || String(item.runId) === input.run.id,
  );
  const toolItems = scopedItems.filter(isToolTurnItem);
  const toolCallCount = toolItems.length;

  let firstAssistantMs: number | null = null;
  for (const item of scopedItems) {
    if (item.type !== "assistant_message") continue;
    if (!item.text || !item.text.trim()) continue;
    const ts =
      toEpochMs(item.startedAt) ?? toEpochMs(item.completedAt) ?? toEpochMs(item.updatedAt);
    if (ts !== null && (firstAssistantMs === null || ts < firstAssistantMs)) {
      firstAssistantMs = ts;
    }
  }
  const firstAssistantTextDelayMs =
    startMs !== null && firstAssistantMs !== null && firstAssistantMs >= startMs
      ? firstAssistantMs - startMs
      : startMs !== null
        ? durationMs
        : null;

  const heavyActivityCounts: Record<HeavyActivityCategory, number> = {
    browser_screenshot: 0,
    full_test_or_check: 0,
    heavy_media_or_publish: 0,
  };
  for (const item of toolItems) {
    if (item.type === "file_change") continue;
    const signalText = stringifyTurnItemSignal(item);
    if (!signalText) continue;
    for (const category of Object.keys(ACTIVITY_TOOL_PATTERNS) as HeavyActivityCategory[]) {
      if (ACTIVITY_TOOL_PATTERNS[category].test(signalText)) {
        heavyActivityCounts[category] += 1;
      }
    }
  }

  const allHeavyActivities = (Object.keys(heavyActivityCounts) as HeavyActivityCategory[]).filter(
    (cat) => heavyActivityCounts[cat] > 0,
  );
  const unrequestedHeavyActivities = allHeavyActivities.filter(
    (cat) => !ACTIVITY_USER_REQUEST_PATTERNS[cat].test(input.userPrompt),
  );
  const unrequestedHeavyCount = unrequestedHeavyActivities.reduce(
    (sum, cat) => sum + heavyActivityCounts[cat],
    0,
  );

  const signals: string[] = [];
  const p75 = input.historicalDurationMs ? computeP75(input.historicalDurationMs) : null;
  if (
    durationMs >= LONG_DURATION_THRESHOLD_MS ||
    (durationMs >= RELATIVE_DURATION_FLOOR_MS &&
      p75 !== null &&
      durationMs >= p75 * RELATIVE_DURATION_MULTIPLIER)
  ) {
    signals.push("long_duration");
  }
  if (
    toolCallCount >= HIGH_TOOL_COUNT_THRESHOLD &&
    durationMs >= HIGH_TOOL_COUNT_DURATION_FLOOR_MS
  ) {
    signals.push("high_tool_count");
  }
  if (
    firstAssistantTextDelayMs !== null &&
    firstAssistantTextDelayMs >= SILENCE_BEFORE_REPLY_THRESHOLD_MS &&
    toolCallCount >= SILENCE_TOOL_COUNT_FLOOR
  ) {
    signals.push("long_silence_before_reply");
  }
  if (
    unrequestedHeavyCount >= HEAVY_ACTIVITY_COUNT_THRESHOLD &&
    durationMs >= HEAVY_ACTIVITY_DURATION_FLOOR_MS
  ) {
    signals.push("heavy_unrequested_activity");
  }

  if (signals.length === 0) return null;
  if (unrequestedHeavyActivities.length === 0) return null;

  let best: {
    entry: BotMemoryEntry;
    score: number;
    matchedCategories: HeavyActivityCategory[];
  } | null = null;

  for (const entry of alwaysMemories) {
    const memoryText = [entry.summary ?? "", entry.content ?? "", ...(entry.topics ?? [])].join(
      " ",
    );
    if (!memoryText.trim()) continue;
    let score = 0;
    const matchedCategories: HeavyActivityCategory[] = [];
    for (const category of unrequestedHeavyActivities) {
      if (ACTIVITY_MEMORY_PATTERNS[category].test(memoryText)) {
        score += 4;
        if (heavyActivityCounts[category] >= 3) score += 1;
        matchedCategories.push(category);
      }
    }
    if (IMPERATIVE_CUE_RE.test(memoryText)) {
      score += 2;
    }
    if (matchedCategories.length === 0) continue;
    if (score < MIN_ATTRIBUTION_SCORE) continue;
    if (!best || score > best.score) {
      best = { entry, score, matchedCategories };
    }
  }

  if (!best) return null;

  const originalContent = (best.entry.content ?? best.entry.summary ?? "").trim();
  const zh = CJK_RE.test(originalContent) || CJK_RE.test(input.userPrompt);
  const primaryCategory = best.matchedCategories[0] ?? null;
  const activityNames = best.matchedCategories
    .map((cat) => (zh ? ACTIVITY_LABELS_ZH[cat] : ACTIVITY_LABELS_EN[cat]))
    .join(zh ? "、" : ", ");
  const durationLabel = formatDurationCompact(durationMs, zh);
  const silencePart =
    firstAssistantTextDelayMs !== null &&
    firstAssistantTextDelayMs >= SILENCE_BEFORE_REPLY_THRESHOLD_MS
      ? zh
        ? `，前 ${formatDurationCompact(firstAssistantTextDelayMs, true)} 未输出正文`
        : `, ${formatDurationCompact(firstAssistantTextDelayMs, false)} before first reply`
      : "";
  const reason = zh
    ? `本轮耗时 ${durationLabel}（${toolCallCount} 次工具调用${silencePart}），期间执行了未在本轮明确要求的「${activityNames}」，可能由常驻记忆触发。建议改为按需加载并收窄触发条件。`
    : `This run took ${durationLabel} (${toolCallCount} tool calls${silencePart}) and ran unrequested ${activityNames}, likely triggered by an always-loaded memory. Consider switching it to on-demand and narrowing its condition.`;

  const narrowed = buildNarrowedRuleText(primaryCategory, originalContent, zh);
  const diagnostic: MemoryProposalDiagnostic = {
    kind: "session_anomaly",
    threadId: input.threadId,
    runId: input.run.id,
    durationMs,
    toolCallCount,
    firstAssistantTextDelayMs,
    heavyActivities: best.matchedCategories,
    signals,
    originalContent,
    originalRecallMode: "always",
    suggestionKind: "downgrade_recall",
  };

  return {
    culprit: best.entry,
    action: "update",
    proposedRecallMode: "on_demand",
    proposedContent: narrowed.content,
    proposedSummary: narrowed.summary,
    reason,
    diagnostic,
    score: best.score,
    matchedCategories: best.matchedCategories,
    heavyActivityCounts,
  };
}

function isInternalOrSkippedThreadId(threadIdStr: string): boolean {
  return (
    threadIdStr.startsWith("botvis:schedule-refine:") || threadIdStr.startsWith("botvis:diag:")
  );
}

function resolveCandidateMemoriesForThread(
  cp: BotvisControlPlane,
  input: {
    readonly threadId: string;
    readonly botId: string | null;
    readonly projectId: string | null;
  },
): BotMemoryEntry[] {
  const enrichments = cp.store.inbox.listThreadTurnContexts(input.threadId);
  const citedIds = new Set<string>();
  for (const enrichment of enrichments) {
    for (const citation of enrichment.citations ?? []) {
      if (citation.id) citedIds.add(citation.id);
    }
  }
  if (citedIds.size > 0) {
    const resolved: BotMemoryEntry[] = [];
    for (const memoryId of citedIds) {
      const mem = cp.store.governance.getBotMemory(memoryId);
      if (mem && mem.status === "active") resolved.push(mem);
    }
    if (resolved.length > 0) return resolved;
  }

  const fallback = new Map<string, BotMemoryEntry>();
  for (const entry of cp.store.governance.listBotMemories({
    scope: "global",
    status: "active",
  })) {
    fallback.set(entry.id, entry);
  }
  if (input.projectId) {
    for (const entry of cp.store.governance.listBotMemories({
      scope: "project",
      projectId: input.projectId,
      status: "active",
    })) {
      fallback.set(entry.id, entry);
    }
  }
  if (input.botId) {
    for (const entry of cp.store.governance.listBotMemories({
      botId: input.botId,
      scope: "bot",
      status: "active",
    })) {
      fallback.set(entry.id, entry);
    }
  }
  return Array.from(fallback.values());
}

export interface DiagnoseRunPersistInput extends AnalyzeRunInput {
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly conversationId: string | null;
  readonly messageId: string;
  readonly refineWithLlm?: AnomalyLlmRefiner | undefined;
  readonly cooldownMs?: number | undefined;
  readonly rejectCooldownMs?: number | undefined;
}

export async function diagnoseRunAndProposeMemoryOptimization(
  cp: BotvisControlPlane,
  input: DiagnoseRunPersistInput,
): Promise<BotMemoryEntry | null> {
  const candidate = analyzeRunForMemoryAnomalies(input);
  if (!candidate) return null;

  let finalCulprit = candidate.culprit;
  let finalAction: MemoryProposalAction = candidate.action;
  let finalRecallMode: BotMemoryRecallMode = candidate.proposedRecallMode;
  let finalContent = candidate.proposedContent;
  let finalSummary = candidate.proposedSummary;
  let finalReason = candidate.reason;

  if (input.refineWithLlm) {
    const alwaysMemories = input.injectedMemories.filter(
      (entry) =>
        entry.status !== "forgotten" &&
        entry.status !== "superseded" &&
        resolveMemoryRecallMode(entry) === "always",
    );
    try {
      const outcome = input.refineWithLlm({
        candidate,
        userPrompt: input.userPrompt,
        injectedAlwaysMemories: alwaysMemories,
        heavyActivities: candidate.matchedCategories,
      });
      const refined = Effect.isEffect(outcome) ? await Effect.runPromise(outcome) : await outcome;
      if (refined !== null) {
        if (refined.culpritMemoryId === null || refined.confidence === "low") {
          return null;
        }
        const matched = alwaysMemories.find((entry) => entry.id === refined.culpritMemoryId);
        if (matched) {
          finalCulprit = matched;
          if (refined.action) finalAction = refined.action;
          if (
            refined.proposedRecallMode === "auto" ||
            refined.proposedRecallMode === "always" ||
            refined.proposedRecallMode === "on_demand"
          ) {
            finalRecallMode = refined.proposedRecallMode;
          }
          if (refined.proposedContent?.trim()) finalContent = refined.proposedContent.trim();
          if (refined.proposedSummary?.trim()) finalSummary = refined.proposedSummary.trim();
          if (refined.reason?.trim()) finalReason = refined.reason.trim();
        }
      }
    } catch {
      // Fall back to deterministic high-confidence optimization if LLM refinement fails or times out.
    }
  }

  // Never automatically mutate a memory the user explicitly locked.
  const latestCulprit = cp.store.governance.getBotMemory(finalCulprit.id);
  if (!latestCulprit || latestCulprit.status !== "active" || latestCulprit.userLocked) {
    return null;
  }

  if (
    cp.store.governance.hasRecentDiagnosticProposalForMemory(latestCulprit.id, {
      ...(input.cooldownMs === undefined ? {} : { cooldownMs: input.cooldownMs }),
      ...(input.rejectCooldownMs === undefined ? {} : { rejectCooldownMs: input.rejectCooldownMs }),
    })
  ) {
    return null;
  }

  const sourceRef = `anomaly:${input.threadId}:${input.run.id}:${latestCulprit.id}`;
  let appliedMemory: BotMemoryEntry;
  if (finalAction === "forget") {
    appliedMemory = cp.store.governance.updateBotMemory(
      latestCulprit.id,
      { status: "forgotten" },
      { actor: "proactive_auto" },
    );
    cp.store.governance.recordAudit({
      actor: "proactive_auto",
      botId: appliedMemory.sourceBotId ?? appliedMemory.botId,
      projectId: appliedMemory.projectId,
      action: "memory.anomaly_forgotten",
      originalRequest: finalReason,
      result: appliedMemory.id,
    });
    cp.publishDomainEvent("memory", appliedMemory.id, "memory.updated", { memory: appliedMemory });
  } else {
    const { memory, superseded } = cp.store.governance.supersedeBotMemory(latestCulprit.id, {
      content: finalContent,
      summary: finalSummary,
      recallMode: finalRecallMode === "always" ? "on_demand" : finalRecallMode,
      sourceRef,
      createdBy: "proactive_auto",
      actor: "proactive_auto",
      reason: finalReason,
    });
    appliedMemory = memory;
    cp.publishDomainEvent("memory", memory.id, "memory.saved", { memory });
    cp.publishDomainEvent("memory", superseded.id, "memory.updated", { memory: superseded });
  }

  cp.store.inbox.upsertThreadTurnContext({
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    patch: { autoRecordedMemoryIds: [appliedMemory.id] },
  });

  cp.publishDomainEvent("thread", input.threadId, "thread.context_updated", {
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    conversationId: input.conversationId,
  });

  return appliedMemory;
}

export const diagnoseThreadRun = Effect.fn("SessionAnomalyDiagnostics.diagnoseThreadRun")(
  function* (
    cp: BotvisControlPlane,
    threads: (typeof ThreadManagementService)["Service"],
    input: {
      readonly threadId: ThreadId;
      readonly runId?: string | undefined;
      readonly projectIdHint?: string | null | undefined;
      readonly refineWithLlm?: AnomalyLlmRefiner | undefined;
    },
  ) {
    const threadIdStr = String(input.threadId);
    if (isInternalOrSkippedThreadId(threadIdStr)) return null;

    const shell = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell && shell.lineage.parentThreadId !== null) return null;

    const records = yield* threads
      .getThreadRecords(input.threadId, ["messages", "turnItems", "runs"])
      .pipe(Effect.orElseSucceed(() => null));
    if (!records || records.runs.length === 0) return null;

    const targetRun = input.runId
      ? records.runs.find((run) => String(run.id) === input.runId)
      : [...records.runs]
          .reverse()
          .find(
            (run) =>
              run.status === "completed" || run.status === "failed" || run.status === "interrupted",
          );
    if (!targetRun) return null;

    const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
    const target = yield* resolveBotvisThreadTarget(
      cp,
      threadIdStr,
      input.projectIdHint ?? null,
      projectStoreOpt,
      Option.some(threads),
    ).pipe(Effect.orElseSucceed(() => null));

    const botId = target?.kind === "bot" ? (target.bot?.id ?? null) : null;
    const projectId =
      target?.kind === "bot"
        ? (target.project?.id ?? null)
        : target?.kind === "project"
          ? (target.project?.id ?? null)
          : null;
    const conversationId =
      target?.kind === "bot"
        ? (target.conversation?.id ??
          (threadIdStr.startsWith("botvis:conv:")
            ? threadIdStr.slice("botvis:conv:".length).split(":")[0] || null
            : null))
        : null;

    const userMsg =
      records.messages.find((m) => String(m.id) === String(targetRun.userMessageId)) ??
      records.messages.find((m) => m.role === "user" && String(m.runId) === String(targetRun.id));
    const userPrompt = userMsg?.text ?? "";
    const messageId = userMsg ? String(userMsg.id) : `diag:${String(targetRun.id)}`;

    const historicalDurationMs = records.runs
      .filter((r) => String(r.id) !== String(targetRun.id))
      .map((r) => {
        const s = toEpochMs(r.startedAt) ?? toEpochMs(r.requestedAt);
        const e = toEpochMs(r.completedAt);
        return s !== null && e !== null && e >= s ? e - s : 0;
      })
      .filter((ms) => ms > 0)
      .slice(-20);

    const injectedMemories = resolveCandidateMemoriesForThread(cp, {
      threadId: threadIdStr,
      botId,
      projectId,
    });

    return yield* Effect.tryPromise({
      try: () =>
        diagnoseRunAndProposeMemoryOptimization(cp, {
          threadId: threadIdStr,
          run: {
            id: String(targetRun.id),
            status: targetRun.status,
            requestedAt: targetRun.requestedAt,
            startedAt: targetRun.startedAt,
            completedAt: targetRun.completedAt,
          },
          userPrompt,
          turnItems: records.turnItems.map((item) => ({
            id: String(item.id),
            runId: item.runId === null ? null : String(item.runId),
            type: item.type,
            title: item.title,
            input: "input" in item ? item.input : undefined,
            text: "text" in item ? item.text : undefined,
            startedAt: item.startedAt,
            completedAt: item.completedAt,
            updatedAt: item.updatedAt,
          })),
          injectedMemories,
          historicalDurationMs,
          botId,
          projectId,
          conversationId,
          messageId,
          refineWithLlm: input.refineWithLlm,
        }),
      catch: (cause) => cause,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Session anomaly diagnostic failed", {
          threadId: threadIdStr,
          runId: String(targetRun.id),
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
  },
);

export const watchSessionAnomalyDiagnostics = Effect.fn("BotvisSessionAnomalyDiagnostics.watch")(
  function* (cp: BotvisControlPlane) {
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    if (Option.isNone(threadsOpt)) return;
    const threads = threadsOpt.value;
    const analyzedRunIds = new Set<string>();

    const rememberRun = (runId: string) => {
      analyzedRunIds.add(runId);
      if (analyzedRunIds.size > MAX_ANALYZED_RUNS) {
        const oldest = analyzedRunIds.values().next();
        if (!oldest.done) analyzedRunIds.delete(oldest.value);
      }
    };

    yield* threads.streamDomainEvents.pipe(
      Stream.runForEach((event: OrchestrationV2DomainEvent) => {
        if (event.type !== "run.updated") return Effect.void;
        const run = event.payload;
        if (run.status !== "completed" && run.status !== "failed" && run.status !== "interrupted") {
          return Effect.void;
        }
        const runIdStr = String(run.id);
        if (analyzedRunIds.has(runIdStr)) return Effect.void;
        rememberRun(runIdStr);
        const threadIdStr = String(event.threadId);
        if (isInternalOrSkippedThreadId(threadIdStr)) return Effect.void;
        return diagnoseThreadRun(cp, threads, {
          threadId: event.threadId,
          runId: runIdStr,
        }).pipe(Effect.forkDetach, Effect.asVoid);
      }),
    );
  },
);

export const THREAD_DIAGNOSE_MEMORY_ROUTE: HttpRouteContribution = defineHttpRouteContribution({
  id: "threads.diagnose-memory",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  method: "POST",
  path: BOTVIS_HTTP_ROUTES.threadDiagnoseMemory,
  handler: Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const requestId = getHeader(request, "x-request-id");
    const response = yield* Effect.gen(function* () {
      const rawThreadId = yield* Effect.try({
        try: () => requireParam(params, "threadId"),
        catch: (err) => err,
      });
      if (Option.isNone(threadsOpt)) {
        return jsonResponse(
          { memory: null, proposal: null, reason: "thread_service_unavailable" },
          200,
        );
      }
      const query = getQueryParams(request);
      const memory = yield* diagnoseThreadRun(cp, threadsOpt.value, {
        threadId: ThreadId.make(rawThreadId),
        projectIdHint: query.get("projectId"),
      });
      return jsonResponse({ memory, proposal: null }, 200);
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400),
        ),
      ),
    );
    return requestId ? HttpServerResponse.setHeader(response, "x-request-id", requestId) : response;
  }) as unknown as HttpRouteContribution["handler"],
});
