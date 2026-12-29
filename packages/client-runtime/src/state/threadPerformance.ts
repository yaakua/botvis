import * as DateTime from "effect/DateTime";
import type { ThreadHistoryMeta } from "./threadHistoryMerge.ts";
import type { ThreadStructure } from "./models.ts";

type Source = Pick<ThreadStructure, "runs" | "attempts" | "turnItems" | "providerTurns">;
type UTC = DateTime.Utc;
function elapsed(from: UTC | null, to: UTC | null) {
  return from && to ? Math.max(0, DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from)) : null;
}
function counters() {
  return {
    inputReports: 0,
    outputReports: 0,
    input: 0,
    output: 0,
    cached: 0,
    cacheReports: 0,
    reported: 0,
    complete: 0,
    turns: 0,
    tools: 0,
    failed: 0,
    toolMs: 0,
    timed: 0,
    reads: 0,
    items: 0,
    unknownReads: 0,
    partialTools: false,
  };
}
function readCount(output: unknown) {
  try {
    const wrapper =
      output && typeof output === "object" && "content" in output ? output.content : output;
    const value = Array.isArray(wrapper) ? wrapper[0]?.text : wrapper;
    if (typeof value === "string" && value.length > 65536) return null;
    const data = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(data?.items) ? data.items.length : null;
  } catch {
    return null;
  }
}
// Use main-agent usage, never the context-window gauge or the last API call.
// Work and history can be paged. Sum observed events only, preserving gaps.
export function threadPerformance(source: Source, history: ThreadHistoryMeta["performance"] = []) {
  const rows = source.runs.map((run) => ({
    ...counters(),
    ordinal: run.ordinal,
    status: run.status,
    model: run.modelSelection.model,
    wallMs: elapsed(run.requestedAt, run.completedAt),
    attempts: 0,
    chain: [] as string[],
  }));
  const byRun = new Map(source.runs.map((r, i) => [r.id, rows[i]!]));
  const attempts = new Map(source.attempts.map((a) => [a.id, a]));
  for (const a of source.attempts) {
    const row = byRun.get(a.runId);
    if (row) row.attempts++;
  }
  const seen = new Set<string>();
  for (const turn of source.providerTurns) {
    const a = turn.runAttemptId && attempts.get(turn.runAttemptId);
    if (!a || turn.nodeId !== a.rootNodeId || seen.has(turn.id)) continue;
    const row = byRun.get(a.runId);
    if (!row) continue;
    seen.add(turn.id);
    addTurn(row, turn);
  }
  for (const run of history) {
    if (byRun.has(run.id)) continue;
    const row = {
      ...counters(),
      ordinal: run.ordinal,
      status: run.status,
      model: run.model,
      wallMs: elapsed(run.requestedAt, run.completedAt),
      attempts: run.attempts,
      chain: [] as string[],
    };
    for (const turn of run.turns) addTurn(row, turn);
    rows.push(row);
    byRun.set(run.id, row);
  }
  function addTurn(
    row: (typeof rows)[number],
    turn: Pick<Source["providerTurns"][number], "turnTokenUsage" | "model">,
  ) {
    const u = turn.turnTokenUsage;
    if (u?.localCommand) return;
    row.turns++;
    row.chain.push(turn.model ?? u?.models?.[0] ?? row.model);
    if (!u || u.usageStatus === "unavailable") return;
    if (u.inputTokens !== undefined || u.outputTokens !== undefined) row.reported++;
    if (u.inputTokens !== undefined) row.inputReports++;
    if (u.outputTokens !== undefined) row.outputReports++;
    if (u.usageStatus === "complete" && u.inputTokens !== undefined && u.outputTokens !== undefined)
      row.complete++;
    row.input += u.inputTokens ?? 0;
    row.output += u.outputTokens ?? 0;
    if (u.cachedInputTokens !== undefined) {
      row.cached += u.cachedInputTokens;
      row.cacheReports++;
    }
  }
  for (const item of source.turnItems) {
    if (!item.runId) continue;
    const row = byRun.get(item.runId);
    if (!row) continue;
    if (item.deferredWork) row.partialTools = true;
    if (
      item.toolNonExecutionKind ||
      (item.type !== "dynamic_tool" && item.type !== "command_execution")
    )
      continue;
    row.tools++;
    if (
      item.status === "failed" ||
      (item.type === "command_execution" && (item.outputIndicatesFailure || !!item.exitCode))
    )
      row.failed++;
    const ms = elapsed(item.startedAt, item.completedAt);
    if (ms !== null) {
      row.timed++;
      row.toolMs += ms;
    }
    if (
      item.type === "dynamic_tool" &&
      /(?:^|[._])botvis_(?:recall_memory|read_memory|search_memories|get_memory_topic|related_memories)$/u.test(
        item.toolName ?? "",
      )
    ) {
      row.reads++;
      const count = readCount(item.output);
      if (count === null) row.unknownReads++;
      else row.items += count;
    }
  }
  const totals = counters();
  for (const row of rows) {
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      if (key === "partialTools") totals.partialTools ||= row.partialTools;
      else totals[key] += row[key];
    }
  }
  const incomplete = rows.some((r) => !r.turns || r.complete !== r.turns || r.attempts > r.turns);
  return { rows: rows.sort((a, b) => b.ordinal - a.ordinal), totals, incomplete };
}
export type ConversationPerformance = ReturnType<typeof threadPerformance>;
export function performanceLines(data: ConversationPerformance, zh: boolean) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const number = (n: number) => n.toLocaleString(zh ? "zh-CN" : "en-US");
  const sec = (ms: number | null) => (ms === null ? "-" : (ms / 1000).toFixed(1) + " s");
  const tokens = (v: ReturnType<typeof counters>, partial: boolean) =>
    v.reported ? number(v.input + v.output) + (partial ? "*" : "") : "-";
  const total = data.totals;
  return {
    sectionTitle: t("Conversation performance", "会话性能"),
    toggleLabel: t("Usage and timing by turn", "逐轮用量与耗时"),
    retryLabel: t("Retry loading", "加载失败，重试"),
    loadEarlierLabel: t("Load earlier history", "加载更早记录并统计"),
    showEarlierLabel: t("Show earlier turns", "显示更早轮次"),
    title:
      t("Loaded turns", "已加载轮次") +
      " " +
      data.rows.length +
      " · " +
      tokens(total, data.incomplete) +
      " tokens",
    summary:
      t("Tools ", "工具 ") +
      total.tools +
      (total.partialTools ? "*" : "") +
      t(" · failed ", " · 失败 ") +
      total.failed +
      t(" · memory reads ", " · 记忆读取 ") +
      total.reads,
    note: t(
      "Main agent · * incomplete · - unknown. Tool durations can overlap. Memory results count explicit reads only, including summaries and repeats.",
      "主模型 · * 不完整 · - 未上报。工具耗时可重叠，只统计显式记忆读取，含摘要与重复项。",
    ),
    rows: data.rows.map((r) => ({
      id: r.ordinal,
      title:
        "#" +
        r.ordinal +
        " · " +
        sec(r.wallMs) +
        " · " +
        tokens(r, !r.turns || r.complete !== r.turns || r.attempts > r.turns) +
        " tokens",
      model:
        (r.chain.join(" → ") || r.model) +
        " · " +
        r.status +
        (r.attempts > 1 ? t(" · attempts ", " · 尝试 ") + r.attempts : ""),
      tokens:
        t("In / out / cache ", "输入 / 输出 / 缓存 ") +
        (r.inputReports ? number(r.input) + (r.inputReports < r.turns ? "*" : "") : "-") +
        " / " +
        (r.outputReports ? number(r.output) + (r.outputReports < r.turns ? "*" : "") : "-") +
        " / " +
        (r.cacheReports ? number(r.cached) + (r.cacheReports < r.turns ? "*" : "") : "-"),
      tools:
        t("Tools ", "工具 ") +
        r.tools +
        (r.partialTools ? "*" : "") +
        " · " +
        sec(r.timed ? r.toolMs : null) +
        (r.timed < r.tools ? "*" : "") +
        " · " +
        t("Failed ", "失败 ") +
        r.failed,
      memory:
        t("Memory reads ", "记忆读取 ") +
        r.reads +
        t(" · results ", " 次 · 返回 ") +
        (r.unknownReads === r.reads && r.reads ? "-" : r.items + (r.unknownReads ? "*" : "")) +
        t("", " 条"),
    })),
  };
}
