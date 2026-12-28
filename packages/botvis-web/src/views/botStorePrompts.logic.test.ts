import { describe, expect, it } from "vite-plus/test";
import { buildBotStoreAssistantPrompt } from "./botStorePrompts.logic.ts";

describe("botStorePrompts.logic", () => {
  it("generates a Chinese first-time publish prompt for a single Bot with built-in tools and optional media policy", () => {
    const prompt = buildBotStoreAssistantPrompt({
      mode: "publish",
      recommendedModelHint: "gpt-6.3-astra",
      locale: "zh",
      selectedBots: [{ id: "bot_req", name: "需求收集与任务助手" }],
    });

    expect(prompt).toContain('recommendedModelHint="gpt-6.3-astra"');
    expect(prompt).toContain("需求收集与任务助手 (bot_req)");
    expect(prompt).toContain("botvis_store_publish_guide");
    expect(prompt).toContain("botvis_store_prepare_pack");
    expect(prompt).toContain("botvis_store_submit");
    expect(prompt).toContain("R2");
    expect(prompt).toContain("ImgTo.link");
    expect(prompt).toContain("演示视频不是必须的");
  });

  it("generates a multi-Bot cluster publish prompt when multiple Bots are selected", () => {
    const prompt = buildBotStoreAssistantPrompt({
      mode: "publish",
      locale: "zh",
      selectedBots: [
        { id: "bot_a", name: "选题专家" },
        { id: "bot_b", name: "视频制作专家" },
      ],
    });

    expect(prompt).toContain("多 Bot 集群");
    expect(prompt).toContain("选题专家 (bot_a)、视频制作专家 (bot_b)");
  });

  it("generates an automated version update prompt pre-targeted to an existing cloud listing", () => {
    const prompt = buildBotStoreAssistantPrompt({
      mode: "update",
      locale: "zh",
      selectedBots: [{ id: "bot_req", name: "需求收集与任务助手" }],
      targetListing: {
        slug: "requirement-collector",
        name: "需求收集与任务助手",
        latestVersion: "1.2.0",
        pendingVersion: "1.2.1",
      },
    });

    expect(prompt).toContain("版本更新与提审");
    expect(prompt).toContain("slug: requirement-collector");
    expect(prompt).toContain("当前线上版本 v1.2.0");
    expect(prompt).toContain("待审核版本 v1.2.1");
    expect(prompt).toContain("botvis_store_inspect_bot");
    expect(prompt).toContain("SemVer");
  });

  it("generates clean English publish and update prompts when locale is en", () => {
    const publishPrompt = buildBotStoreAssistantPrompt({
      mode: "publish",
      locale: "en",
      selectedBots: [],
    });
    expect(publishPrompt).toContain("list my exportable local Bots");
    expect(publishPrompt).toContain("demo video is NOT required");

    const updatePrompt = buildBotStoreAssistantPrompt({
      mode: "update",
      locale: "en",
      selectedBots: [{ id: "bot_ops", name: "Ops Bot" }],
      targetListing: {
        slug: "ops-bot",
        name: "Ops Bot",
        latestVersion: "2.0.0",
      },
    });
    expect(updatePrompt).toContain("slug: ops-bot, live v2.0.0");
    expect(updatePrompt).toContain("Linked local Bot(s): Ops Bot (bot_ops)");
    expect(updatePrompt).toContain("botvis_store_submit");
  });

  it("embeds single-language targetLocales instructions when publishing a market-specific app", () => {
    const zhOnly = buildBotStoreAssistantPrompt({
      mode: "publish",
      locale: "zh",
      selectedBots: [{ id: "bot_cn", name: "小红书助手" }],
      targetLocales: ["zh"],
    });
    expect(zhOnly).toContain("supportedLocales: ['zh']");
    expect(zhOnly).toContain("仅中文（中国市场");
    expect(zhOnly).toContain("1600×640");
    expect(zhOnly).toContain("严禁在图里塞密密麻麻的小字");

    const enOnly = buildBotStoreAssistantPrompt({
      mode: "publish",
      locale: "en",
      selectedBots: [{ id: "bot_en", name: "Global Growth App" }],
      targetLocales: ["en"],
    });
    expect(enOnly).toContain("supportedLocales: ['en']");
    expect(enOnly).toContain("English only");
    expect(enOnly).toContain("1600×640");
    expect(enOnly).toContain("NEVER cram dense tiny text");
  });
});
