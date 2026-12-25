import { describe, expect, it } from "vite-plus/test";
import type { ProactiveOpenLoop } from "@botvis/contracts";
import {
  filterProactiveOpenLoops,
  formatFeedbackWeightLabel,
  formatQuietHoursSummary,
} from "./BotProactiveTab.logic.ts";

function makeLoop(overrides: Partial<ProactiveOpenLoop>): ProactiveOpenLoop {
  return {
    id: "loop_1",
    botId: "bot-default",
    kind: "open_loop",
    category: "forgotten_followup",
    title: "Follow up",
    summary: "",
    userIntent: "Follow up",
    triggerType: "time_due",
    triggerCondition: null,
    dueAt: null,
    relatedProjectIds: [],
    relatedTaskIds: [],
    sourceRefs: [],
    confidence: 0.8,
    importance: "normal",
    status: "open",
    snoozedUntil: null,
    remindCount: 0,
    lastRemindedAt: null,
    lastEvaluatedAt: null,
    resolutionNote: null,
    dedupeKey: "k",
    metadata: {},
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    closedAt: null,
    ...overrides,
  };
}

describe("BotProactiveTab.logic", () => {
  it("filters open loops across active, goals, snoozed, and closed tabs", () => {
    const loops = [
      makeLoop({ id: "a", kind: "open_loop", status: "open" }),
      makeLoop({ id: "g", kind: "long_term_goal", status: "open" }),
      makeLoop({ id: "s", kind: "open_loop", status: "snoozed" }),
      makeLoop({ id: "c", kind: "open_loop", status: "completed" }),
    ];
    expect(filterProactiveOpenLoops(loops, "active").map((l) => l.id)).toEqual(["a"]);
    expect(filterProactiveOpenLoops(loops, "goals").map((l) => l.id)).toEqual(["g"]);
    expect(filterProactiveOpenLoops(loops, "snoozed").map((l) => l.id)).toEqual(["s"]);
    expect(filterProactiveOpenLoops(loops, "closed").map((l) => l.id)).toEqual(["c"]);
  });

  it("formats quiet hours and feedback weight labels cleanly", () => {
    expect(
      formatQuietHoursSummary(
        { enabled: true, start: "22:00", end: "08:00", timezone: "Asia/Shanghai" },
        true,
      ),
    ).toBe("22:00 - 08:00 (Asia/Shanghai)");
    expect(
      formatQuietHoursSummary(
        { enabled: false, start: "22:00", end: "08:00", timezone: "UTC" },
        false,
      ),
    ).toBe("Quiet hours off");
    expect(
      formatFeedbackWeightLabel(
        {
          category: "personal_care",
          acceptedCount: 0,
          completedCount: 0,
          snoozedCount: 0,
          pausedCount: 0,
          dismissedCount: 2,
          muted: true,
          weight: 0.64,
          lastFeedbackAt: null,
        },
        true,
      ),
    ).toBe("已静音");
  });
});
