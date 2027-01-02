import { describe, expect, it } from "vite-plus/test";

import {
  buildComposerMentionCategoryTabs,
  buildComposerMentionSections,
  filterComposerMentionItemsByCategory,
  groupComposerMentionItems,
  resolveActiveComposerMentionCategory,
  stepComposerMentionCategory,
  type ComposerMentionCategorizableItem,
} from "./composerMentionCategories.ts";

interface TestItem extends ComposerMentionCategorizableItem {
  readonly id: string;
}

const sampleItems: ReadonlyArray<TestItem> = [
  { id: "bot-1", type: "recipient", group: "bot" },
  { id: "bot-legacy", type: "recipient" },
  { id: "proj-1", type: "recipient", group: "project" },
  { id: "sched-1", type: "recipient", group: "schedule" },
  { id: "file-1", type: "path" },
  { id: "env-1", type: "environment" },
  { id: "thread-1", type: "thread" },
  { id: "model-1", type: "model" },
];

describe("composerMentionCategories", () => {
  it("groups items with projects first in all-view and maps ungrouped recipients to bots", () => {
    const grouped = groupComposerMentionItems(sampleItems);

    expect(grouped.projects.map((i) => i.id)).toEqual(["proj-1"]);
    expect(grouped.bots.map((i) => i.id)).toEqual(["bot-1", "bot-legacy"]);
    expect(grouped.files.map((i) => i.id)).toEqual(["file-1"]);
    expect(grouped.schedules.map((i) => i.id)).toEqual(["sched-1"]);
    expect(grouped.more.map((i) => i.id)).toEqual(["env-1", "thread-1", "model-1"]);

    expect(filterComposerMentionItemsByCategory(grouped, "all").map((i) => i.id)).toEqual([
      "proj-1",
      "bot-1",
      "bot-legacy",
      "file-1",
      "sched-1",
      "env-1",
      "thread-1",
      "model-1",
    ]);
    expect(filterComposerMentionItemsByCategory(grouped, "project").map((i) => i.id)).toEqual([
      "proj-1",
    ]);
    expect(filterComposerMentionItemsByCategory(grouped, "bot").map((i) => i.id)).toEqual([
      "bot-1",
      "bot-legacy",
    ]);
  });

  it("builds category tabs and sections for Project Mode and Bot Mode", () => {
    const grouped = groupComposerMentionItems(sampleItems);

    const projectTabs = buildComposerMentionCategoryTabs({
      grouped,
      isBotMode: false,
    });
    expect(projectTabs).toEqual([
      { value: "all", count: 7 },
      { value: "project", count: 1 },
      { value: "file", count: 1 },
      { value: "bot", count: 2 },
      { value: "more", count: 3, moreLabelKind: "more" },
    ]);

    const projectSections = buildComposerMentionSections({ grouped, isBotMode: false });
    expect(projectSections.map((s) => `${s.key}:${s.items.length}`)).toEqual([
      "project:1",
      "bot:2",
      "file:1",
      "more:3",
    ]);

    const botOnlyGrouped = groupComposerMentionItems(
      sampleItems.filter(
        (item) => item.type !== "path" && item.type !== "thread" && item.type !== "model",
      ),
    );
    const botTabs = buildComposerMentionCategoryTabs({
      grouped: botOnlyGrouped,
      isBotMode: true,
    });
    expect(botTabs).toEqual([
      { value: "all", count: 5 },
      { value: "project", count: 1 },
      { value: "bot", count: 2 },
      { value: "schedule", count: 1 },
      { value: "more", count: 1, moreLabelKind: "devices" },
    ]);
    expect(resolveActiveComposerMentionCategory("file", botTabs)).toBe("all");
    expect(resolveActiveComposerMentionCategory("project", botTabs)).toBe("project");
  });

  it("cycles tabs with wrap-around", () => {
    const tabs = [
      { value: "all" as const },
      { value: "project" as const },
      { value: "bot" as const },
    ];
    expect(stepComposerMentionCategory(tabs, "all", "next")).toBe("project");
    expect(stepComposerMentionCategory(tabs, "bot", "next")).toBe("all");
    expect(stepComposerMentionCategory(tabs, "all", "prev")).toBe("bot");
  });
});
