import { describe, expect, it } from "vite-plus/test";
import type { Schedule } from "@botvis/contracts";

import {
  applyAiPatchToScheduleDraft,
  createScheduleEditDraft,
  filterSchedulesByBot,
  hasAiRefinePatchChanges,
  matchesScheduleFilter,
  parseSchedulesBotFilterFromSearch,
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

  it("parses botId filter from URL search string and scopes Botvis + host schedules to that Bot", () => {
    expect(parseSchedulesBotFilterFromSearch("")).toBeNull();
    expect(parseSchedulesBotFilterFromSearch("?foo=bar")).toBeNull();
    expect(parseSchedulesBotFilterFromSearch("?botId=  ")).toBeNull();
    expect(parseSchedulesBotFilterFromSearch("?botId=bot-reddit&tab=all")).toBe("bot-reddit");

    const otherSchedule: Schedule = { ...sampleSchedule, id: "sched-2", botId: "bot-seo" };
    const hostTasks = [
      {
        id: "host-1",
        projectId: "proj-1",
        threadId: "botvis:conv:conv-reddit",
        title: "Reddit Host Task",
        prompt: "run",
        enabled: true,
        schedule: { type: "fixed_time" as const, timeOfDay: "09:00" },
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
        nextRunAt: null,
        lastRunAt: null,
        lastRunStatus: "never" as const,
        lastRunError: null,
        runCount: 0,
      },
      {
        id: "host-2",
        projectId: "proj-2",
        threadId: "botvis:conv:conv-seo",
        title: "SEO Host Task",
        prompt: "run",
        enabled: true,
        schedule: { type: "fixed_time" as const, timeOfDay: "09:00" },
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
        nextRunAt: null,
        lastRunAt: null,
        lastRunStatus: "never" as const,
        lastRunError: null,
        runCount: 0,
      },
    ];
    const context = {
      bots: [
        {
          id: "bot-reddit",
          name: "reddit养号",
          projectScopeMode: "explicit" as const,
          explicitProjectIds: [],
          projectFilterTags: [],
        },
        {
          id: "bot-seo",
          name: "SEO",
          projectScopeMode: "explicit" as const,
          explicitProjectIds: [],
          projectFilterTags: [],
        },
      ] as never,
      conversations: [
        { id: "conv-reddit", botId: "bot-reddit" },
        { id: "conv-seo", botId: "bot-seo" },
      ] as never,
    };

    const unfiltered = filterSchedulesByBot(
      [sampleSchedule, otherSchedule],
      hostTasks,
      null,
      context,
    );
    expect(unfiltered.schedules.map((s) => s.id)).toEqual(["sched-1", "sched-2"]);
    expect(unfiltered.hostTasks.map((t) => t.id)).toEqual(["host-1", "host-2"]);

    const scoped = filterSchedulesByBot(
      [sampleSchedule, otherSchedule],
      hostTasks,
      "bot-reddit",
      context,
    );
    expect(scoped.schedules.map((s) => s.id)).toEqual(["sched-1"]);
    expect(scoped.hostTasks.map((t) => t.id)).toEqual(["host-1"]);
  });
});
