import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import { performanceLines, threadPerformance } from "./threadPerformance.ts";

const startedAt = DateTime.makeUnsafe(1000);
const completedAt = DateTime.makeUnsafe(2600);
const usage = {
  usageStatus: "complete",
  inputTokens: 120,
  outputTokens: 10,
  cachedInputTokens: 90,
};
const run = {
  id: "r",
  ordinal: 1,
  requestedAt: startedAt,
  completedAt,
  status: "completed",
  modelSelection: { model: "demo" },
};
const attempt = { id: "a", runId: "r", rootNodeId: "root" };
const turn = { id: "p", runAttemptId: "a", nodeId: "root", turnTokenUsage: usage };
const tool = {
  runId: "r",
  type: "dynamic_tool",
  status: "completed",
  startedAt,
  completedAt,
  toolName: "t3-code.botvis_recall_memory",
};
function sample(providerTurns: unknown[], turnItems: unknown[], attempts = [attempt]) {
  return threadPerformance({
    runs: [run],
    attempts,
    providerTurns,
    turnItems,
  } as unknown as Parameters<typeof threadPerformance>[0]);
}

it("counts main usage once across retries without adding cached tokens or child turns", () => {
  const data = sample(
    [
      turn,
      turn,
      { ...turn, id: "child", nodeId: "child" },
      { ...turn, id: "p2", runAttemptId: "retry", model: "second" },
    ],
    [],
    [attempt, { ...attempt, id: "retry" }],
  );
  expect(data.totals).toMatchObject({ input: 240, output: 20, cached: 180, turns: 2 });
  expect(data.rows[0]).toMatchObject({ wallMs: 1600, attempts: 2, chain: ["demo", "second"] });
  expect(performanceLines(data, false).title).toContain("260 tokens");
});

it("retains missing fields and never represents incomplete usage as measured zero", () => {
  const data = sample(
    [{ ...turn, turnTokenUsage: { usageStatus: "partial", inputTokens: 2 } }],
    [],
  );
  const lines = performanceLines(data, true);
  expect(lines.title).toContain("2* tokens");
  expect(lines.rows[0]?.tokens).toContain("2 / - / -");
  expect(performanceLines(sample([], []), false).title).toContain("- tokens");
});

it("decodes Codex and Claude memory results and flags missing output and deferred work", () => {
  const content = [{ type: "text", text: JSON.stringify({ items: [{}, {}] }) }];
  const data = sample(
    [turn],
    [
      { ...tool, output: content },
      { ...tool, toolName: "mcp__t3-code__botvis_read_memory", output: { content } },
      { ...tool, status: "failed", output: "malformed" },
      { ...tool, toolNonExecutionKind: "skipped" },
      { ...tool, type: "command_execution", exitCode: 1 },
      { type: "assistant_message", runId: "r", deferredWork: true },
    ],
  );
  expect(data.totals).toMatchObject({
    reads: 3,
    items: 4,
    unknownReads: 1,
    partialTools: true,
    tools: 4,
    failed: 2,
    toolMs: 6400,
  });
  expect(data.rows[0]?.wallMs).toBe(1600);
});

it("merges paged history performance without duplicating loaded runs and attributes paged turn items", () => {
  const olderRun = {
    id: "r-old",
    ordinal: 1,
    status: "completed",
    model: "older-model",
    requestedAt: DateTime.makeUnsafe(100),
    completedAt: DateTime.makeUnsafe(500),
    attempts: 1,
    turns: [
      {
        model: "older-model",
        turnTokenUsage: {
          usageStatus: "complete",
          inputTokens: 300,
          outputTokens: 40,
          cachedInputTokens: 100,
        },
      },
    ],
  };
  const liveRun = { ...run, id: "r-live", ordinal: 2 };
  const liveAttempt = { ...attempt, id: "a-live", runId: "r-live" };
  const liveTurn = { ...turn, id: "p-live", runAttemptId: "a-live" };
  const data = threadPerformance(
    {
      runs: [liveRun],
      attempts: [liveAttempt],
      providerTurns: [liveTurn],
      turnItems: [
        {
          ...tool,
          runId: "r-old",
          output: [{ type: "text", text: JSON.stringify({ items: [{}] }) }],
        },
      ],
    } as unknown as Parameters<typeof threadPerformance>[0],
    [olderRun, { ...olderRun, id: "r-live", ordinal: 2 }] as unknown as Parameters<
      typeof threadPerformance
    >[1],
  );
  expect(data.rows.map((r) => r.ordinal)).toEqual([2, 1]);
  expect(data.rows[1]).toMatchObject({
    ordinal: 1,
    model: "older-model",
    wallMs: 400,
    input: 300,
    output: 40,
    cached: 100,
    tools: 1,
    reads: 1,
    items: 1,
  });
  expect(data.totals).toMatchObject({
    input: 420,
    output: 50,
    cached: 190,
    tools: 1,
    reads: 1,
    items: 1,
  });
  expect(performanceLines(data, true).title).toBe("已加载轮次 2 · 470 tokens");
});
