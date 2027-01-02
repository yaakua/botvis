import {
  buildComposerMentionCategoryTabs,
  filterComposerMentionItemsByCategory,
  groupComposerMentionItems,
  resolveActiveComposerMentionCategory,
  type ComposerMentionCategory,
  type GroupedComposerMentionItems,
} from "@t3tools/client-runtime/composer-mention-categories";

import type { ComposerCommandItem } from "./ComposerCommandSheet";

export type MentionSheetCategory = ComposerMentionCategory;
export type GroupedMentionSheetItems = GroupedComposerMentionItems<ComposerCommandItem>;

export function groupMentionSheetItems(
  items: ReadonlyArray<ComposerCommandItem>,
): GroupedMentionSheetItems {
  return groupComposerMentionItems(items);
}

export function buildMentionSheetTabs(input: {
  readonly grouped: GroupedMentionSheetItems;
  readonly isBotMode: boolean;
  readonly isLoadingProjects: boolean;
  readonly t: (en: string, zh: string) => string;
}): Array<{ readonly value: MentionSheetCategory; readonly label: string }> {
  const { grouped, isBotMode, isLoadingProjects, t } = input;
  return buildComposerMentionCategoryTabs({
    grouped,
    isBotMode,
    isLoadingProjects,
  }).map((tab) => {
    switch (tab.value) {
      case "all":
        return { value: "all", label: t("All", "全部") };
      case "project":
        return { value: "project", label: t("Projects", "项目") };
      case "file":
        return { value: "file", label: t("Files", "文件") };
      case "bot":
        return { value: "bot", label: t("Bots", "Bot") };
      case "schedule":
        return { value: "schedule", label: t("Schedules", "定时") };
      case "more":
        return {
          value: "more",
          label: tab.moreLabelKind === "devices" ? t("Devices", "电脑") : t("More", "更多"),
        };
    }
  });
}

export function resolveActiveMentionCategory(
  selected: MentionSheetCategory,
  tabs: ReadonlyArray<{ readonly value: MentionSheetCategory }>,
): MentionSheetCategory {
  return resolveActiveComposerMentionCategory(selected, tabs);
}

export function filterMentionSheetItemsByCategory(
  grouped: GroupedMentionSheetItems,
  category: MentionSheetCategory,
): ReadonlyArray<ComposerCommandItem> {
  return filterComposerMentionItemsByCategory(grouped, category);
}
