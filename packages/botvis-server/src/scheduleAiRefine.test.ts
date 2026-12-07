import { describe, expect, it } from "vite-plus/test";
import {
  buildScheduleAiRefinePrompt,
  isPlausibleFiveFieldCron,
  parseScheduleAiRefineOutput,
} from "./scheduleAiRefine.ts";

describe("scheduleAiRefine", () => {
  it("validates 5-field cron expressions", () => {
    expect(isPlausibleFiveFieldCron("30 21 * * *")).toBe(true);
    expect(isPlausibleFiveFieldCron("0 9 * * 1-5")).toBe(true);
    expect(isPlausibleFiveFieldCron("*/15 * * * *")).toBe(true);
    expect(isPlausibleFiveFieldCron("0 9 * *")).toBe(false);
    expect(isPlausibleFiveFieldCron("every day at 9")).toBe(false);
  });

  it("parses fenced JSON patch and filters invalid cron or disallowed host fields", () => {
    const raw = [
      "```json",
      JSON.stringify({
        reply: "已调整为每天 21:30 执行。",
        summary: "修改时间为 21:30",
        patch: {
          name: "晚间汇报 (21:30)",
          cron: "30 21 * * *",
          timezone: "Asia/Shanghai",
          promptTemplate: "汇总今日数据并输出报告。",
          enabled: true,
        },
      }),
      "```",
    ].join("\n");

    const botvisParsed = parseScheduleAiRefineOutput(raw, "botvis");
    expect(botvisParsed.reply).toBe("已调整为每天 21:30 执行。");
    expect(botvisParsed.summary).toBe("修改时间为 21:30");
    expect(botvisParsed.patch).toEqual({
      name: "晚间汇报 (21:30)",
      cron: "30 21 * * *",
      timezone: "Asia/Shanghai",
      promptTemplate: "汇总今日数据并输出报告。",
      enabled: true,
    });

    // Host mode omits cron & timezone
    const hostParsed = parseScheduleAiRefineOutput(raw, "host");
    expect(hostParsed.patch).toEqual({
      name: "晚间汇报 (21:30)",
      promptTemplate: "汇总今日数据并输出报告。",
      enabled: true,
    });
  });

  it("falls back gracefully when AI replies with plain text", () => {
    const parsed = parseScheduleAiRefineOutput("建议先确认目标时区后再修改。", "botvis");
    expect(parsed.reply).toBe("建议先确认目标时区后再修改。");
    expect(parsed.summary).toBeNull();
    expect(parsed.patch).toEqual({});
  });

  it("includes conversation history and current draft in prompt", () => {
    const prompt = buildScheduleAiRefinePrompt({
      kind: "botvis",
      draft: {
        name: "Daily Check",
        cron: "0 9 * * *",
        timezone: "Asia/Shanghai",
        promptTemplate: "Check status.",
      },
      instruction: "改成工作日执行",
      history: [{ role: "user", content: "先帮我看下当前配置" }],
      locale: "zh",
    });
    expect(prompt).toContain("Daily Check");
    expect(prompt).toContain("0 9 * * *");
    expect(prompt).toContain("先帮我看下当前配置");
    expect(prompt).toContain("改成工作日执行");
  });
});
