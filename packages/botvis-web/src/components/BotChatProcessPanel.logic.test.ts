import { describe, expect, it } from "vite-plus/test";
import {
  computeProcessStats,
  deriveElapsedMs,
  extractBotChatProcess,
  formatProcessDuration,
  groupProcessSteps,
  summarizeProcessSteps,
} from "./BotChatProcessPanel.logic.ts";

describe("BotChatProcessPanel logic", () => {
  it("extracts valid process metadata including diff stats and ignores malformed step entries", () => {
    const parsed = extractBotChatProcess({
      process: {
        startedAt: "2026-12-05T08:00:00.000Z",
        completedAt: "2026-12-05T08:00:21.000Z",
        durationMs: 21000,
        steps: [
          {
            id: "step-1",
            type: "reasoning",
            status: "completed",
            title: "Inspect chat pipeline",
            detail: "Full reasoning text",
            durationMs: 5000,
            ordinal: 1,
          },
          { id: "", type: "command" },
          {
            id: "step-2",
            type: "file_change",
            status: "completed",
            title: "BotChatTab.tsx (+23 -52)",
            additions: 23,
            deletions: 52,
            ordinal: 2,
          },
        ],
      },
    });

    expect(parsed).toEqual({
      startedAt: "2026-12-05T08:00:00.000Z",
      completedAt: "2026-12-05T08:00:21.000Z",
      durationMs: 21000,
      steps: [
        {
          id: "step-1",
          type: "reasoning",
          status: "completed",
          title: "Inspect chat pipeline",
          detail: "Full reasoning text",
          durationMs: 5000,
          ordinal: 1,
        },
        {
          id: "step-2",
          type: "file_change",
          status: "completed",
          title: "BotChatTab.tsx (+23 -52)",
          additions: 23,
          deletions: 52,
          ordinal: 2,
        },
      ],
    });
    expect(extractBotChatProcess({})).toBeNull();
  });

  it("formats durations cleanly in seconds, minutes, and hours", () => {
    expect(formatProcessDuration(0)).toBe("0s");
    expect(formatProcessDuration(21_400)).toBe("21s");
    expect(formatProcessDuration(65_000)).toBe("1m 05s");
    expect(formatProcessDuration(3_720_000)).toBe("1h 02m");
  });

  it("derives live and settled elapsed durations", () => {
    const startIso = "2026-12-05T08:00:00.000Z";
    const endIso = "2026-12-05T08:00:15.000Z";
    const nowMs = Date.parse("2026-12-05T08:00:09.000Z");

    expect(deriveElapsedMs({ startedAt: startIso, live: true }, nowMs)).toBe(9000);
    expect(deriveElapsedMs({ startedAt: startIso, completedAt: endIso, live: false }, nowMs)).toBe(
      15000,
    );
    expect(deriveElapsedMs({ durationMs: 4200, live: false }, nowMs)).toBe(4200);
  });

  it("summarizes steps and diff stats in Mira style and groups consecutive actions", () => {
    const steps = [
      {
        id: "1",
        type: "reasoning" as const,
        status: "completed" as const,
        title: "Plan",
        ordinal: 1,
      },
      {
        id: "2",
        type: "file_change" as const,
        status: "completed" as const,
        title: "a.ts",
        additions: 10,
        deletions: 2,
        ordinal: 2,
      },
      {
        id: "3",
        type: "file_change" as const,
        status: "completed" as const,
        title: "b.ts",
        additions: 14,
        deletions: 53,
        ordinal: 3,
      },
      {
        id: "4",
        type: "reasoning" as const,
        status: "completed" as const,
        title: "Check",
        ordinal: 4,
      },
      {
        id: "5",
        type: "file_change" as const,
        status: "completed" as const,
        title: "c.ts",
        additions: 1,
        deletions: 0,
        ordinal: 5,
      },
      {
        id: "6",
        type: "command" as const,
        status: "completed" as const,
        title: "vp test",
        ordinal: 6,
      },
    ];

    const stats = computeProcessStats(steps);
    expect(stats).toMatchObject({
      stepCount: 6,
      filesChanged: 3,
      commandsRun: 1,
      additions: 25,
      deletions: 55,
    });

    expect(summarizeProcessSteps(steps, true)).toBe("6 个步骤 · 改了 3 个文件，执行了 1 条命令");
    expect(summarizeProcessSteps(steps, false)).toBe("6 steps · edited 3 files, ran 1 command");

    const grouped = groupProcessSteps(steps);
    expect(grouped).toHaveLength(4);
    expect(grouped[0]?.kind).toBe("step");
    expect(grouped[1]?.kind).toBe("action_group");
    expect(grouped[2]?.kind).toBe("step");
    expect(grouped[3]?.kind).toBe("action_group");
    if (grouped[1]?.kind === "action_group") {
      expect(grouped[1].steps).toHaveLength(2);
      expect(grouped[1].stats.additions).toBe(24);
      expect(grouped[1].stats.deletions).toBe(55);
    }
  });
});
