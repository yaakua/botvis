import { composerRecipientMention } from "../../composerRecipients/composerRecipients.logic";
import type { ExperimentalWebComposerRecipient } from "../../product/WebFeature";

export type MobileMentionGroupKey = "project" | "bot" | "schedule";

/** Quick buttons shown directly above the composer on mobile viewports. */
export const MOBILE_MENTION_QUICK_GROUPS: ReadonlyArray<
  Exclude<MobileMentionGroupKey, "schedule">
> = ["project", "bot"];

const ALL_MOBILE_MENTION_GROUPS: ReadonlyArray<MobileMentionGroupKey> = [
  "project",
  "bot",
  "schedule",
];

const fold = (text: string) => text.normalize("NFC").toLowerCase();

export interface MobileMentionGroupBucket {
  readonly group: MobileMentionGroupKey;
  readonly recipients: ReadonlyArray<ExperimentalWebComposerRecipient>;
  readonly enabledCount: number;
}

/**
 * Partitions composer recipients into mobile picker groups while preserving upstream ranking
 * order and deduplicating by recipient id.
 */
export function groupMobileMentionRecipients(
  recipients: ReadonlyArray<ExperimentalWebComposerRecipient>,
): ReadonlyArray<MobileMentionGroupBucket> {
  const seenIds = new Set<string>();
  const buckets = new Map<MobileMentionGroupKey, ExperimentalWebComposerRecipient[]>();
  for (const group of ALL_MOBILE_MENTION_GROUPS) {
    buckets.set(group, []);
  }

  for (const recipient of recipients) {
    if (seenIds.has(recipient.id)) continue;
    seenIds.add(recipient.id);

    const group = normalizeMobileMentionGroup(recipient.group);
    if (!group) continue;
    buckets.get(group)?.push(recipient);
  }

  return ALL_MOBILE_MENTION_GROUPS.flatMap((group) => {
    const items = buckets.get(group) ?? [];
    if (items.length === 0) return [];
    const enabledCount = items.reduce((count, item) => count + (item.disabled ? 0 : 1), 0);
    return [{ group, recipients: items, enabledCount }];
  });
}

function normalizeMobileMentionGroup(group: string | undefined): MobileMentionGroupKey | null {
  if (group === "project" || group === "bot" || group === "schedule") {
    return group;
  }
  return null;
}

function scoreRecipient(
  recipient: ExperimentalWebComposerRecipient,
  needle: string,
): number | null {
  if (needle.length === 0) return 0;
  const lowerName = fold(recipient.name);
  if (lowerName.startsWith(needle)) return 0;
  if (lowerName.split(/[\s_-]+/u).some((word) => word.startsWith(needle))) return 1;
  if (lowerName.includes(needle)) return 2;

  for (const term of recipient.searchTerms ?? []) {
    const lowerTerm = fold(term.trim());
    if (!lowerTerm) continue;
    if (lowerTerm.startsWith(needle)) return 3;
    if (lowerTerm.includes(needle)) return 4;
  }

  const lowerDescription = fold(recipient.description);
  if (lowerDescription.includes(needle)) return 5;
  return null;
}

/**
 * Filters and ranks recipients inside a mobile picker group. Enabled items stay ahead of
 * disabled items so selectable targets are always reached first.
 */
export function filterMobileMentionRecipients(
  recipients: ReadonlyArray<ExperimentalWebComposerRecipient>,
  query: string,
): ReadonlyArray<ExperimentalWebComposerRecipient> {
  const needle = fold(query.trim());
  const scored: Array<{
    readonly recipient: ExperimentalWebComposerRecipient;
    readonly score: number;
    readonly disabledRank: number;
    readonly index: number;
  }> = [];

  for (let index = 0; index < recipients.length; index += 1) {
    const recipient = recipients[index]!;
    const score = scoreRecipient(recipient, needle);
    if (score === null) continue;
    scored.push({
      recipient,
      score,
      disabledRank: recipient.disabled ? 1 : 0,
      index,
    });
  }

  return scored
    .toSorted(
      (left, right) =>
        left.disabledRank - right.disabledRank ||
        left.score - right.score ||
        left.index - right.index,
    )
    .map(({ recipient }) => recipient);
}

/**
 * Computes the text replacement needed to insert a picked `@` mention at `cursor`, adding a
 * leading space when needed and avoiding duplicate trailing spaces.
 */
export function buildMobileMentionInsertion(
  currentText: string,
  cursor: number,
  recipient: Pick<ExperimentalWebComposerRecipient, "id" | "name" | "behavior">,
): {
  readonly rangeStart: number;
  readonly rangeEnd: number;
  readonly replacement: string;
} {
  const safeCursor = Math.max(0, Math.min(currentText.length, cursor));
  const target = recipient.behavior === "inline-mention" ? recipient.name : recipient.id;
  const baseMention = composerRecipientMention(target);
  const charBefore = safeCursor > 0 ? currentText[safeCursor - 1] : undefined;
  const needsLeadingSpace = charBefore !== undefined && !/\s/u.test(charBefore);
  const replacement = needsLeadingSpace ? ` ${baseMention}` : baseMention;
  const hasTrailingSpace = currentText[safeCursor] === " ";
  const rangeEnd = hasTrailingSpace && replacement.endsWith(" ") ? safeCursor + 1 : safeCursor;

  return {
    rangeStart: safeCursor,
    rangeEnd,
    replacement,
  };
}
