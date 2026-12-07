import { describe, expect, it } from "vite-plus/test";
import type { Schedule } from "@botvis/contracts";

import {
  applyAiPatchToScheduleDraft,
  createScheduleEditDraft,
  hasAiRefinePatchChanges,
  matchesScheduleFilter,
  partitionBatchScheduleKeys,
  toggleCheckAllVisibleKeys,
  toggleCheckedKey,
} from "./botvisSchedules.logic.ts";

const sampleSchedule: Schedule = {
  id: "sched-1",
  name: "Reddit 晚间轮 (22:23)",
  promptTemplate: "执行晚间轮汇报。",
  cron: "23 22 * * *",
  timezone: "Asia/Shanghai",
  enabled: true,
  targetScope: "portfolio",
  projectScopeMode: "inherit_bot",
  filterTags: ["reddit"],
  targetProjectIds: [],
  botId: "bot-reddit",
  inheritBotMemory: true,
  inheritBotSkills: true,
  concurrencyPolicy: "skip",
  misfirePolicy: "skip",
  maxActiveOccurrences: 1,
  nextRunAt: "2026-12-06T14:23:00.000Z",
  lastRunAt: null,
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
};

describe("botvisSchedules.logic", () => {
  it("toggles individual and visible-all checkboxes cleanly", () => {
    let checked = new Set<string>();
    checked = toggleCheckedKey(checked, "botvis:1");
    expect([...checked]).toEqual(["botvis:1"]);

    checked = toggleCheckAllVisibleKeys(checked, ["botvis:1", "botvis:2", "host:3"]);
    expect([...checked].sort()).toEqual(["botvis:1", "botvis:2", "host:3"]);

    checked = toggleCheckAllVisibleKeys(checked, ["botvis:1", "botvis:2"]);
    expect([...checked]).toEqual(["host:3"]);

    expect(partitionBatchScheduleKeys(["botvis:1", "host:3", "botvis:2"])).toEqual({
      botvisIds: ["1", "2"],
      hostIds: ["3"],
    });
  });

  it("filters schedules by enabled status and keyword across name/prompt/owner", () => {
    const item = {
      enabled: true,
      name: "Reddit 晚间轮",
      prompt: "检查 karma 与评论",
      ownerLabel: "reddit养号",
      scheduleText: "23 22 * * *",
    };
    expect(matchesScheduleFilter(item, "all", "")).toBe(true);
    expect(matchesScheduleFilter(item, "enabled", "karma")).toBe(true);
    expect(matchesScheduleFilter(item, "paused", "")).toBe(false);
    expect(matchesScheduleFilter(item, "all", "youtube")).toBe(false);
  });

  it("applies AI refine patches onto schedule edit drafts without clobbering untouched fields", () => {
    const draft = createScheduleEditDraft(sampleSchedule);
    expect(hasAiRefinePatchChanges({})).toBe(false);
    const patch = { cron: "30 21 * * *", promptTemplate: "执行 21:30 晚间轮汇报。" };
    expect(hasAiRefinePatchChanges(patch)).toBe(true);

    const next = applyAiPatchToScheduleDraft(draft, patch);
    expect(next.name).toBe("Reddit 晚间轮 (22:23)");
    expect(next.cron).toBe("30 21 * * *");
    expect(next.timezone).toBe("Asia/Shanghai");
    expect(next.promptTemplate).toBe("执行 21:30 晚间轮汇报。");
    expect(next.enabled).toBe(true);
  });
});
