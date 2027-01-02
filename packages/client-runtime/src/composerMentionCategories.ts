export type ComposerMentionCategory = "all" | "project" | "bot" | "file" | "schedule" | "more";

export interface ComposerMentionCategorizableItem {
  readonly type: string;
  readonly group?: string | undefined;
}

export interface GroupedComposerMentionItems<T extends ComposerMentionCategorizableItem> {
  readonly projects: ReadonlyArray<T>;
  readonly bots: ReadonlyArray<T>;
  readonly files: ReadonlyArray<T>;
  readonly schedules: ReadonlyArray<T>;
  readonly environments: ReadonlyArray<T>;
  readonly threads: ReadonlyArray<T>;
  readonly models: ReadonlyArray<T>;
  readonly more: ReadonlyArray<T>;
}

export interface ComposerMentionCategoryTabDescriptor {
  readonly value: ComposerMentionCategory;
  readonly count: number;
  readonly moreLabelKind?: "devices" | "more" | undefined;
}

export interface ComposerMentionSection<T extends ComposerMentionCategorizableItem> {
  readonly key: Exclude<ComposerMentionCategory, "all">;
  readonly items: ReadonlyArray<T>;
  readonly moreLabelKind?: "devices" | "more" | undefined;
}

/**
 * Partitions `@` menu items into canonical mention categories (Projects, Bots, Files, Schedules,
 * and More: environments/threads/models). Recipients without an explicit group default to Bots
 * so legacy/tasks bot recipients remain selectable.
 */
export function groupComposerMentionItems<T extends ComposerMentionCategorizableItem>(
  items: ReadonlyArray<T>,
): GroupedComposerMentionItems<T> {
  const projects: T[] = [];
  const bots: T[] = [];
  const files: T[] = [];
  const schedules: T[] = [];
  const environments: T[] = [];
  const threads: T[] = [];
  const models: T[] = [];

  for (const item of items) {
    if (item.type === "recipient") {
      if (item.group === "project") {
        projects.push(item);
      } else if (item.group === "schedule") {
        schedules.push(item);
      } else {
        bots.push(item);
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

/**
 * Builds the ordered mention category tab descriptors shared by desktop and mobile `@` menus.
 * Only non-empty categories (plus `project` while projects are still loading) are included.
 */
export function buildComposerMentionCategoryTabs<
  T extends ComposerMentionCategorizableItem,
>(input: {
  readonly grouped: GroupedComposerMentionItems<T>;
  readonly isBotMode: boolean;
  readonly isLoadingProjects?: boolean | undefined;
}): Array<ComposerMentionCategoryTabDescriptor> {
  const { grouped, isBotMode, isLoadingProjects = false } = input;
  const totalCount =
    grouped.projects.length +
    grouped.bots.length +
    (!isBotMode ? grouped.files.length : 0) +
    (isBotMode ? grouped.schedules.length : 0) +
    grouped.more.length;

  const tabs: Array<ComposerMentionCategoryTabDescriptor> = [{ value: "all", count: totalCount }];

  if (grouped.projects.length > 0 || isLoadingProjects) {
    tabs.push({ value: "project", count: grouped.projects.length });
  }
  if (!isBotMode && grouped.files.length > 0) {
    tabs.push({ value: "file", count: grouped.files.length });
  }
  if (grouped.bots.length > 0) {
    tabs.push({ value: "bot", count: grouped.bots.length });
  }
  if (isBotMode && grouped.schedules.length > 0) {
    tabs.push({ value: "schedule", count: grouped.schedules.length });
  }
  if (grouped.more.length > 0) {
    tabs.push({
      value: "more",
      count: grouped.more.length,
      moreLabelKind:
        isBotMode && grouped.threads.length === 0 && grouped.models.length === 0
          ? "devices"
          : "more",
    });
  }

  return tabs;
}

/** Keeps the user's selected category when still available; otherwise falls back to `"all"`. */
export function resolveActiveComposerMentionCategory(
  selected: ComposerMentionCategory,
  tabs: ReadonlyArray<{ readonly value: ComposerMentionCategory }>,
): ComposerMentionCategory {
  if (selected === "all") return "all";
  return tabs.some((tab) => tab.value === selected) ? selected : "all";
}

/** Cycles to the next or previous mention category tab (wrapping around). */
export function stepComposerMentionCategory(
  tabs: ReadonlyArray<{ readonly value: ComposerMentionCategory }>,
  current: ComposerMentionCategory,
  direction: "next" | "prev" = "next",
): ComposerMentionCategory {
  if (tabs.length === 0) return "all";
  const index = tabs.findIndex((tab) => tab.value === current);
  const startIndex = index >= 0 ? index : 0;
  const offset = direction === "next" ? 1 : -1;
  return tabs[(startIndex + offset + tabs.length) % tabs.length]?.value ?? "all";
}

/**
 * Returns the flat ordered item list for the active mention category.
 * In `"all"`, Projects are listed ahead of Bots, Files, Schedules, and More.
 */
export function filterComposerMentionItemsByCategory<T extends ComposerMentionCategorizableItem>(
  grouped: GroupedComposerMentionItems<T>,
  category: ComposerMentionCategory,
): ReadonlyArray<T> {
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

/**
 * Builds ordered non-empty sections for grouped display in the `"all"` view.
 * Preserves the exact order of `filterComposerMentionItemsByCategory(grouped, "all")`.
 */
export function buildComposerMentionSections<T extends ComposerMentionCategorizableItem>(input: {
  readonly grouped: GroupedComposerMentionItems<T>;
  readonly isBotMode: boolean;
}): Array<ComposerMentionSection<T>> {
  const { grouped, isBotMode } = input;
  const sections: Array<ComposerMentionSection<T>> = [];

  if (grouped.projects.length > 0) {
    sections.push({ key: "project", items: grouped.projects });
  }
  if (grouped.bots.length > 0) {
    sections.push({ key: "bot", items: grouped.bots });
  }
  if (!isBotMode && grouped.files.length > 0) {
    sections.push({ key: "file", items: grouped.files });
  }
  if (isBotMode && grouped.schedules.length > 0) {
    sections.push({ key: "schedule", items: grouped.schedules });
  }
  if (grouped.more.length > 0) {
    sections.push({
      key: "more",
      items: grouped.more,
      moreLabelKind:
        isBotMode && grouped.threads.length === 0 && grouped.models.length === 0
          ? "devices"
          : "more",
    });
  }

  return sections;
}
