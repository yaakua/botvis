import { describe, expect, it } from "vite-plus/test";

import { localizeBotvisError } from "./i18n.ts";

describe("localizeBotvisError", () => {
  it("localizes known Botvis account and schedule error messages in zh", () => {
    expect(localizeBotvisError("No eligible account available", "zh")).toBe(
      "当前没有可用的执行账号，请先在设置中配置或启用模型账号",
    );
    expect(
      localizeBotvisError('No eligible account available for provider "antigravity"', "zh"),
    ).toBe("当前没有适用于「antigravity」的可用账号，请先在设置中配置或启用");
    expect(
      localizeBotvisError('No eligible account available for provider "codex" (model=gpt-5)', "zh"),
    ).toBe("当前没有适用于「codex」的可用账号，请先在设置中配置或启用（模型：gpt-5）");
    expect(
      localizeBotvisError("Skipped due to concurrencyPolicy=skip (active=1, max=1)", "zh"),
    ).toBe("因并发策略（跳过）本次未执行（运行中 1 / 上限 1）");
    expect(localizeBotvisError("Scheduled run timed out", "zh")).toBe("定时任务执行超时");
    expect(localizeBotvisError("Scheduled run No eligible account available", "zh")).toBe(
      "定时任务执行失败：当前没有可用的执行账号，请先在设置中配置或启用模型账号",
    );
    expect(
      localizeBotvisError("No available model provider configured to run schedule", "zh"),
    ).toBe("未配置可用于运行定时任务的模型服务商，请先在设置中配置");
  });

  it("keeps English messages in en locale and leaves unknown third-party errors untouched", () => {
    expect(localizeBotvisError("No eligible account available", "en")).toBe(
      "No eligible account available",
    );
    expect(localizeBotvisError("HTTP 502 Bad Gateway from upstream", "zh")).toBe(
      "HTTP 502 Bad Gateway from upstream",
    );
    expect(localizeBotvisError("   ", "zh")).toBeNull();
    expect(localizeBotvisError(null, "zh")).toBeNull();
  });
});
