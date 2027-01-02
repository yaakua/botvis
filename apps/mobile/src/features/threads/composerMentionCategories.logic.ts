import type { ComposerCommandItem } from "./ComposerCommandSheet";

export type MentionSheetCategory = "all" | "project" | "bot" | "file" | "schedule" | "more";

export interface GroupedMentionSheetItems {
  readonly projects: ReadonlyArray<ComposerCommandItem>;
  readonly bots: ReadonlyArray<ComposerCommandItem>;
  readonly files: ReadonlyArray<ComposerCommandItem>;
  readonly schedules: ReadonlyArray<ComposerCommandItem>;
  readonly environments: ReadonlyArray<ComposerCommandItem>;
  readonly threads: ReadonlyArray<ComposerCommandItem>;
  readonly models: ReadonlyArray<ComposerCommandItem>;
  readonly more: ReadonlyArray<ComposerCommandItem>;
}

export function groupMentionSheetItems(
  items: ReadonlyArray<ComposerCommandItem>,
): GroupedMentionSheetItems {
  const projects: ComposerCommandItem[] = [];
  const bots: ComposerCommandItem[] = [];
  const files: ComposerCommandItem[] = [];
  const schedules: ComposerCommandItem[] = [];
  const environments: ComposerCommandItem[] = [];
  const threads: ComposerCommandItem[] = [];
  const models: ComposerCommandItem[] = [];

  for (const item of items) {
    if (item.type === "recipient") {
      if (item.group === "project") {
        projects.push(item);
      } else if (item.group === "bot") {
        bots.push(item);
      } else if (item.group === "schedule") {
        schedules.push(item);
      }
      continue;
    }
    if (item.type === "path") {
      files.push(item);
      continue;
    }
    if (item.type === "environment") {
      environments.push(item);
      continue;
    }
    if (item.type === "thread") {
      threads.push(item);
      continue;
    }
    if (item.type === "model") {
      models.push(item);
    }
  }

  return {
    projects,
    bots,
    files,
    schedules,
    environments,
    threads,
    models,
    more: [...environments, ...threads, ...models],
  };
}

export function buildMentionSheetTabs(input: {
  readonly grouped: GroupedMentionSheetItems;
  readonly isBotMode: boolean;
  readonly isLoadingProjects: boolean;
  readonly t: (en: string, zh: string) => string;
}): Array<{ readonly value: MentionSheetCategory; readonly label: string }> {
  const { grouped, isBotMode, isLoadingProjects, t } = input;
  const tabs: Array<{ readonly value: MentionSheetCategory; readonly label: string }> = [
    { value: "all", label: t("All", "全部") },
  ];

  if (grouped.projects.length > 0 || isLoadingProjects) {
    tabs.push({ value: "project", label: t("Projects", "项目") });
  }
  if (!isBotMode && grouped.files.length > 0) {
    tabs.push({ value: "file", label: t("Files", "文件") });
  }
  if (grouped.bots.length > 0) {
    tabs.push({ value: "bot", label: t("Bots", "Bot") });
  }
  if (isBotMode && grouped.schedules.length > 0) {
    tabs.push({ value: "schedule", label: t("Schedules", "定时") });
  }
  if (grouped.more.length > 0) {
    tabs.push({
      value: "more",
      label:
        isBotMode && grouped.threads.length === 0 && grouped.models.length === 0
          ? t("Devices", "电脑")
          : t("More", "更多"),
    });
  }

  return tabs;
}

export function resolveActiveMentionCategory(
  selected: MentionSheetCategory,
  tabs: ReadonlyArray<{ readonly value: MentionSheetCategory }>,
): MentionSheetCategory {
  if (selected === "all") return "all";
  return tabs.some((tab) => tab.value === selected) ? selected : "all";
}

export function filterMentionSheetItemsByCategory(
  grouped: GroupedMentionSheetItems,
  category: MentionSheetCategory,
): ReadonlyArray<ComposerCommandItem> {
  switch (category) {
    case "project":
      return grouped.projects;
    case "bot":
      return grouped.bots;
    case "file":
      return grouped.files;
    case "schedule":
      return grouped.schedules;
    case "more":
      return grouped.more;
    case "all":
    default:
      return [
        ...grouped.projects,
        ...grouped.bots,
        ...grouped.files,
        ...grouped.schedules,
        ...grouped.more,
      ];
  }
}
