import { describe, expect, it } from "vite-plus/test";
import { extractMessageChoiceCard, formatChoiceCardSubmission } from "./BotChoiceCard.tsx";

describe("BotChoiceCard logic", () => {
  it("extracts a valid structured choiceCard from message metadata", () => {
    const card = extractMessageChoiceCard({
      choiceCard: {
        question: "你希望我重点负责哪些方向？",
        selectionMode: "multiple",
        options: [
          { id: "seo", label: "SEO 与自然流量", description: "关键词挖掘与收录优化" },
          { id: "cro", label: "转化与数据分析" },
        ],
      },
    });
    expect(card?.question).toBe("你希望我重点负责哪些方向？");
    expect(card?.selectionMode).toBe("multiple");
    expect(card?.options).toHaveLength(2);
    expect(card?.allowCustomInput).toBe(true);
  });

  it("upgrades legacy onboarding suggestedDirections into a multi-select choiceCard", () => {
    const card = extractMessageChoiceCard({
      kind: "bot_onboarding",
      locale: "zh",
      suggestedDirections: ["方向一", "方向二"],
    });
    expect(card?.selectionMode).toBe("multiple");
    expect(card?.options.map((o) => o.label)).toEqual(["方向一", "方向二"]);
  });

  it("formats single, multiple, and custom submissions cleanly", () => {
    const card = {
      question: "重点方向？",
      selectionMode: "multiple" as const,
      options: [
        { id: "seo", label: "SEO", description: "自然搜索流量" },
        { id: "cro", label: "转化优化", description: "落地页漏斗" },
      ],
    };

    expect(formatChoiceCardSubmission(card, ["seo"], "", true)).toBe("SEO：自然搜索流量");
    expect(formatChoiceCardSubmission(card, ["seo", "cro"], "优先看中文站", true)).toBe(
      "- SEO：自然搜索流量\n- 转化优化：落地页漏斗\n补充：优先看中文站",
    );
    expect(formatChoiceCardSubmission(card, [], "仅关注海外站点", true)).toBe("仅关注海外站点");
  });
});
