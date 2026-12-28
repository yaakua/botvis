import { expect, it } from "vite-plus/test";
import { pendingProactiveChatItems, proactiveChatDraft } from "./botvisProactive.ts";

it("only carries the selected pending reminder into a fresh draft for the same Bot", () => {
  const item = {
    id: "s1",
    botId: "bot",
    conversationId: "conv",
    messageId: "m1",
    status: "pending",
    title: "Release",
    whatFound: "Build passed",
    whatCanDo: "Check site",
    actionPrompt: "Review release notes",
  };
  const items = pendingProactiveChatItems(
    [
      item,
      { ...item, status: "completed" },
      { ...item, botId: "other" },
      { ...item, conversationId: "other" },
      { ...item, messageId: null },
      null,
    ],
    "bot",
    "conv",
  );
  expect(items).toEqual([item]);
  expect(
    pendingProactiveChatItems(items, "bot", "conv", [
      { id: "m1", metadata: { proactiveCard: { suggestionIds: ["resolved", "s1"] } } },
    ]),
  ).toEqual([{ ...item, position: 2 }]);
  expect(proactiveChatDraft(items[0]!)).toBe("Release\n\nBuild passed\n\nReview release notes");
  expect(proactiveChatDraft({ ...item, actionPrompt: "" })).toContain("Check site");
});
