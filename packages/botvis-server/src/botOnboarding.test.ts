import { describe, expect, it } from "vite-plus/test";
import {
  buildBotOnboardingAiPrompt,
  buildBotOnboardingPrompt,
  buildOnboardingConfirmedReply,
  extractBotChoiceCard,
  stripIncompleteChoiceBlock,
} from "./botOnboarding.ts";

describe("botOnboarding", () => {
  it("builds a dynamic AI onboarding prompt from the Bot name without rigid personas", () => {
    const zhPrompt = buildBotOnboardingAiPrompt({ name: "网站运营", role: "worker" });
    expect(zhPrompt).toContain("网站运营");
    expect(zhPrompt).toContain("```botvis-choice");
    expect(zhPrompt).toContain("1 组核心选择题");

    const enPrompt = buildBotOnboardingAiPrompt({ name: "Release Manager", role: "worker" });
    expect(enPrompt).toContain("Release Manager");
    expect(enPrompt).toContain("```botvis-choice");
    expect(enPrompt).toContain("1 core question");
  });

  it("extracts single-select and multi-select choice cards and strips raw JSON fences", () => {
    const raw = [
      "你好！我是 **网站运营**，可以先明确我优先帮你负责哪些模块。",
      "",
      "```botvis-choice",
      JSON.stringify({
        question: "你希望我重点负责网站运营的哪些方向？",
        selectionMode: "multiple",
        allowCustomInput: true,
        options: [
          { id: "seo", label: "SEO 与自然流量", description: "关键词挖掘、收录追踪与站内优化" },
          { id: "conv", label: "转化与数据分析", description: "监控漏斗流失并提出落地页改进建议" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = extractBotChoiceCard(raw);
    expect(parsed.text).toBe("你好！我是 **网站运营**，可以先明确我优先帮你负责哪些模块。");
    expect(parsed.choiceCard?.selectionMode).toBe("multiple");
    expect(parsed.choiceCard?.question).toBe("你希望我重点负责网站运营的哪些方向？");
    expect(parsed.choiceCard?.options).toHaveLength(2);
    expect(parsed.choiceCard?.options[0]?.id).toBe("seo");

    const singleRaw = `请选择模式：\n\`\`\`json\n{"question":"协作模式？","selectionMode":"single","options":["先给方案再执行","直接执行"]}\n\`\`\``;
    const singleParsed = extractBotChoiceCard(singleRaw);
    expect(singleParsed.text).toBe("请选择模式：");
    expect(singleParsed.choiceCard?.selectionMode).toBe("single");
    expect(singleParsed.choiceCard?.options).toHaveLength(2);
  });

  it("hides incomplete choice fences while streaming", () => {
    const partial = '你好！我是网站运营。\n\n```botvis-choice\n{"question":"希望我重点负责';
    expect(stripIncompleteChoiceBlock(partial)).toBe("你好！我是网站运营。");
  });

  it("provides a neutral fallback onboarding prompt with a choiceCard when offline", () => {
    const zhFallback = buildBotOnboardingPrompt("网站运营");
    expect(zhFallback.locale).toBe("zh");
    expect(zhFallback.content).toContain("网站运营");
    expect(zhFallback.choiceCard.selectionMode).toBe("multiple");
    expect(zhFallback.choiceCard.options.length).toBe(3);

    const enFallback = buildBotOnboardingPrompt("Frontend Reviewer");
    expect(enFallback.locale).toBe("en");
    expect(enFallback.choiceCard.options.length).toBe(3);
  });

  it("formats confirmation reply matching language", () => {
    const reply = buildOnboardingConfirmedReply(
      { id: "bot-1", name: "网站运营", enabled: true },
      "SEO 与自然流量",
    );
    expect(reply).toContain("网站运营");
    expect(reply).toContain("SEO 与自然流量");
  });
});
