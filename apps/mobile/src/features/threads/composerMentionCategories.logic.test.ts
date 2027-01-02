import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ComposerCommandItem } from "./ComposerCommandSheet";
import {
  buildMentionSheetTabs,
  filterMentionSheetItemsByCategory,
  groupMentionSheetItems,
  resolveActiveMentionCategory,
} from "./composerMentionCategories.logic";

const t = (_en: string, zh: string) => zh;

const sampleItems: ReadonlyArray<ComposerCommandItem> = [
  {
    id: "recipient:botvis-bot:b-1",
    type: "recipient",
    recipientId: "Planner",
    targetId: "b-1",
    name: "Planner",
    group: "bot",
    label: "Planner",
    description: "提及此 Bot 协作或同步任务",
  },
  {
    id: "recipient:botvis-project:p-1",
    type: "recipient",
    recipientId: "other-app",
    targetId: "p-1",
    name: "other-app",
    group: "project",
    label: "other-app",
    description: "/work/other-app",
  },
  {
    id: "recipient:botvis-schedule:s-1",
    type: "recipient",
    recipientId: "Daily Check",
    targetId: "s-1",
    name: "Daily Check",
    group: "schedule",
    label: "Daily Check",
    description: "定时任务 · 已启用",
  },
  {
    id: "path:src/index.ts",
    type: "path",
    path: "src/index.ts",
    kind: "file",
    label: "index.ts",
    description: "src",
  },
  {
    id: "env:env-2",
    type: "environment",
    environmentId: EnvironmentId.make("env-2"),
    machine: "laptop",
    label: "Studio Mac",
    description: "Remote machine",
  },
  {
    id: "thread:t-1",
    type: "thread",
    thread: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") },
    label: "Fix auth",
    description: "2h ago",
  },
];

describe("composerMentionCategories.logic", () => {
  it("groups items by category and orders projects ahead of bots/files/more in the all view", () => {
    const grouped = groupMentionSheetItems(sampleItems);

    expect(grouped.projects.map((i) => i.id)).toEqual(["recipient:botvis-project:p-1"]);
    expect(grouped.bots.map((i) => i.id)).toEqual(["recipient:botvis-bot:b-1"]);
    expect(grouped.files.map((i) => i.id)).toEqual(["path:src/index.ts"]);
    expect(grouped.schedules.map((i) => i.id)).toEqual(["recipient:botvis-schedule:s-1"]);
    expect(grouped.more.map((i) => i.id)).toEqual(["env:env-2", "thread:t-1"]);

    expect(filterMentionSheetItemsByCategory(grouped, "all").map((i) => i.id)).toEqual([
      "recipient:botvis-project:p-1",
      "recipient:botvis-bot:b-1",
      "path:src/index.ts",
      "recipient:botvis-schedule:s-1",
      "env:env-2",
      "thread:t-1",
    ]);
    expect(filterMentionSheetItemsByCategory(grouped, "project").map((i) => i.id)).toEqual([
      "recipient:botvis-project:p-1",
    ]);
  });

  it("builds Project Mode tabs with Projects, Files, Bots, More (no Schedules) and keeps Projects visible while loading", () => {
    const grouped = groupMentionSheetItems(sampleItems);
    const tabs = buildMentionSheetTabs({
      grouped,
      isBotMode: false,
      isLoadingProjects: false,
      t,
    });
    expect(tabs.map((tab) => `${tab.value}:${tab.label}`)).toEqual([
      "all:全部",
      "project:项目",
      "file:文件",
      "bot:Bot",
      "more:更多",
    ]);

    const loadingGrouped = groupMentionSheetItems([sampleItems[3]!]);
    const loadingTabs = buildMentionSheetTabs({
      grouped: loadingGrouped,
      isBotMode: false,
      isLoadingProjects: true,
      t,
    });
    expect(loadingTabs.map((tab) => tab.value)).toEqual(["all", "project", "file"]);
  });

  it("builds Bot Mode tabs with Projects, Bots, Schedules, Devices (no Files) and falls back removed active tab to all", () => {
    const botItems = sampleItems.filter((item) => item.type !== "path" && item.type !== "thread");
    const grouped = groupMentionSheetItems(botItems);
    const tabs = buildMentionSheetTabs({
      grouped,
      isBotMode: true,
      isLoadingProjects: false,
      t,
    });
    expect(tabs.map((tab) => `${tab.value}:${tab.label}`)).toEqual([
      "all:全部",
      "project:项目",
      "bot:Bot",
      "schedule:定时",
      "more:电脑",
    ]);
    expect(resolveActiveMentionCategory("file", tabs)).toBe("all");
    expect(resolveActiveMentionCategory("project", tabs)).toBe("project");
  });
});
