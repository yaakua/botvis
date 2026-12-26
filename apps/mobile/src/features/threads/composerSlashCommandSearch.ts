import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";
import {
  buildLeadingSlashCommandEdit,
  detectComposerTrigger,
  replaceTextRange,
  type ComposerTrigger,
} from "@t3tools/shared/composerTrigger";
import type { ServerProviderSkill } from "@t3tools/contracts";

import type { ComposerCommandItem } from "./ComposerCommandSheet";

export type SlashCommandCategory = "all" | "builtin" | "provider" | "skill";

export type SlashMenuItem = Extract<
  ComposerCommandItem,
  { type: "slash-command" | "provider-slash-command" | "skill" }
>;

const SLASH_COMMAND_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  fleet: ["swarm", "parallel", "并行", "多智能体", "协同"],
  "publish-bot": ["上架", "发布", "商店", "store"],
  "update-bot": ["更新", "发新版", "版本", "升级"],
  model: ["模型", "切换模型"],
  clear: ["清空", "新会话", "重置"],
  side: ["旁白", "侧边", "分支"],
  btw: ["顺便", "旁白"],
};

export function classifySlashCommandCategory(
  item: ComposerCommandItem,
): Exclude<SlashCommandCategory, "all"> {
  if (item.type === "slash-command") return "builtin";
  if (item.type === "provider-slash-command") return "provider";
  return "skill";
}

export function countSlashCommandCategories(items: ReadonlyArray<ComposerCommandItem>): {
  readonly all: number;
  readonly builtin: number;
  readonly provider: number;
  readonly skill: number;
} {
  let builtin = 0;
  let provider = 0;
  let skill = 0;
  for (const item of items) {
    if (item.type === "slash-command") builtin += 1;
    else if (item.type === "provider-slash-command") provider += 1;
    else if (item.type === "skill") skill += 1;
  }
  return { all: items.length, builtin, provider, skill };
}

export function filterSlashItemsByCategory<T extends ComposerCommandItem>(
  items: ReadonlyArray<T>,
  category: SlashCommandCategory,
): T[] {
  if (category === "all") return [...items];
  return items.filter((item) => classifySlashCommandCategory(item) === category);
}

function scoreMobileProviderSkill(skill: ServerProviderSkill, query: string): number | null {
  if (!skill.enabled) return null;
  const displayLabel = (skill.displayName ?? skill.name).toLowerCase();
  const fuzzyBase = query.length >= 3 ? 100 : undefined;
  const displayFuzzyBase = query.length >= 3 ? 110 : undefined;
  const scores = [
    scoreQueryMatch({
      value: skill.name.toLowerCase(),
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      ...(fuzzyBase !== undefined ? { fuzzyBase } : {}),
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: displayLabel,
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      ...(displayFuzzyBase !== undefined ? { fuzzyBase: displayFuzzyBase } : {}),
      boundaryMarkers: ["-", "_", "/", " "],
    }),
    scoreQueryMatch({
      value: skill.shortDescription?.toLowerCase() ?? "",
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: skill.description?.toLowerCase() ?? "",
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) return null;
  return Math.min(...scores);
}

function scoreMobileSlashItem(item: SlashMenuItem, query: string): number | null {
  if (item.type === "skill") {
    if (query === "skill") {
      return 0;
    }
    const skillQuery = query.startsWith("skill:") ? query.slice("skill:".length) : query;
    const skillScore = skillQuery ? scoreMobileProviderSkill(item.skill, skillQuery) : 0;
    if (skillScore !== null) {
      // Slightly prefer direct slash commands over description-only skill matches on tie.
      return skillScore + 1;
    }
    return "skill".startsWith(query) ? Number.MAX_SAFE_INTEGER : null;
  }

  const primaryValue =
    item.type === "slash-command" ? item.command.toLowerCase() : item.command.name.toLowerCase();
  const description = item.description.toLowerCase();
  const aliases = item.type === "slash-command" ? (SLASH_COMMAND_ALIASES[item.command] ?? []) : [];

  const fuzzyBase = query.length >= 3 ? 100 : undefined;
  const scores = [
    scoreQueryMatch({
      value: primaryValue,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      ...(fuzzyBase !== undefined ? { fuzzyBase } : {}),
      boundaryMarkers: ["-", "_", "/"],
    }),
    ...aliases.map((alias) =>
      scoreQueryMatch({
        value: alias.toLowerCase(),
        query,
        exactBase: 1,
        prefixBase: 3,
        boundaryBase: 5,
        includesBase: 7,
      }),
    ),
    scoreQueryMatch({
      value: description,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) return null;
  return Math.min(...scores);
}

/**
 * Ranks Botvis built-in slash commands, provider native slash commands, and skills
 * by relevance so prefix/exact command matches always outrank description matches.
 */
export function rankMobileSlashCommandItems(
  items: ReadonlyArray<SlashMenuItem>,
  query: string,
): SlashMenuItem[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) {
    return [...items];
  }

  const ranked: Array<{
    item: SlashMenuItem;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const item of items) {
    const score = scoreMobileSlashItem(item, normalizedQuery);
    if (score === null) continue;
    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker:
          item.type === "slash-command"
            ? `0\u0000${item.command}`
            : item.type === "provider-slash-command"
              ? `1\u0000${item.command.name}`
              : `2\u0000${item.skill.name}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  return ranked.map((entry) => entry.item);
}

/**
 * Applies a slash command or skill chosen directly from the standalone command palette
 * (when the user tapped the `/ Commands` button without typing `/` first).
 */
export function applyStandaloneSlashPaletteItem(input: {
  readonly draftMessage: string;
  readonly cursor: number;
  readonly item: SlashMenuItem;
}): { readonly text: string; readonly cursor: number } {
  const safeCursor = Math.max(0, Math.min(input.draftMessage.length, input.cursor));
  if (input.item.type === "skill") {
    const before = input.draftMessage.slice(0, safeCursor);
    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const insertion = `${needsLeadingSpace ? " " : ""}$${input.item.skill.name} `;
    return replaceTextRange(input.draftMessage, safeCursor, safeCursor, insertion);
  }

  const commandName =
    input.item.type === "slash-command" ? input.item.command : input.item.command.name;
  const edit = buildLeadingSlashCommandEdit(
    input.draftMessage,
    safeCursor,
    safeCursor,
    commandName,
  );
  const result = replaceTextRange(
    input.draftMessage,
    edit.rangeStart,
    edit.rangeEnd,
    edit.replacement,
  );
  return { text: result.text, cursor: edit.cursor };
}

const TRIGGER_CHAR_RE = /(?:\/|@|#|\p{Sc})$/u;

/**
 * Detects when the user just typed a fresh composer trigger (`/`, `@`, `#`, `$`)
 * in a single keystroke (or short IME commit), while ignoring pastes, deletions,
 * cursor taps, and edits within an already-open trigger.
 */
export function detectNewlyTypedComposerTrigger(
  prevText: string,
  nextText: string,
): ComposerTrigger | null {
  if (nextText.length <= prevText.length) return null;

  let prefixLen = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefixLen < minLen && prevText.charCodeAt(prefixLen) === nextText.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }

  let prevTail = prevText.length;
  let nextTail = nextText.length;
  while (
    prevTail > prefixLen &&
    nextTail > prefixLen &&
    prevText.charCodeAt(prevTail - 1) === nextText.charCodeAt(nextTail - 1)
  ) {
    prevTail -= 1;
    nextTail -= 1;
  }

  const inserted = nextText.slice(prefixLen, nextTail);
  if (inserted.length === 0 || inserted.length > 2) return null;
  if (!TRIGGER_CHAR_RE.test(inserted)) return null;

  const nextCursor = nextTail;
  const nextTrigger = detectComposerTrigger(nextText, nextCursor);
  if (!nextTrigger) return null;

  const prevTrigger = detectComposerTrigger(prevText, prefixLen);
  if (
    prevTrigger !== null &&
    prevTrigger.kind === nextTrigger.kind &&
    prevTrigger.rangeStart === nextTrigger.rangeStart
  ) {
    return null;
  }

  return nextTrigger;
}
