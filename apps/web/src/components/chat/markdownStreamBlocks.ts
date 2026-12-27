import {
  createHeadingIdAllocator,
  githubHeadingSlug,
  SANITIZED_FRAGMENT_PREFIX,
} from "./markdownFragments";

// Definitions, footnotes, block raw HTML, container directives and display math can tie blocks together.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:\[[^\]\n]+\]:|<[A-Za-z!?/]|:::|\$\$)|\[\^/m;
// A later HTML id can reserve a heading's slug. Quoted attributes may contain ">" or line breaks.
const HTML_ID_ATTR_PATTERN = /[\s/]id\s*=/i;
// A backtick fence's info string cannot contain a backtick, so "```a``` is inline" is a code span.
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
// A fence inside a list item, blockquote, or 4+ space indent isn't tracked by FENCE_PATTERN
// and can hide 1-3 space `#` lines until a column-0 non-blank line closes the container.
const CONTAINER_FENCE_PATTERN =
  /^(?:(?: {4}|\t)[ \t]*|(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))+[ \t]*)(?:`{3,}(?![^`\n]*`)|~{3,})/;
// After a blank line these still continue the previous block: a list item or indented content.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;
// Claude insight fences render as one callout, so they stay in one block until the closing rule.
const INSIGHT_OPEN_PATTERN = /^( {0,3})(`?)★ Insight[ \t]+─{3,}\2[ \t]*$/u;
const INSIGHT_CLOSE_PATTERN = /^( {0,3})(`?)─{3,}\2[ \t]*$/u;
// A top-level ATX heading (0-3 spaces indent); group 1 is its text.
const TOP_LEVEL_ATX_HEADING_PATTERN = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
// Any ATX heading candidate, including inside blockquotes, lists, or >=4-space indentation.
const ATX_HEADING_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
// Inline syntax and path/directive colons need the renderer before their slug is known.
const COMPLEX_HEADING_TEXT_PATTERN = /[`*_~[\]<&\\!$]|:(?!\s|$)/;
// Setext headings may span a paragraph and containers, so leave their parsing to the renderer.
const SETEXT_UNDERLINE_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/;

export interface MarkdownStreamBlock {
  readonly text: string;
  /**
   * `\u0000`-joined document-order heading ids when a heading needs a numeric suffix.
   */
  readonly headingIds?: string | undefined;
}

function isPlainProseLead(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x4e00 && code <= 0x9fff) // CJK Unified Ideographs
  );
}

/**
 * Cuts Markdown at blank lines that close every open block, attaching document-order `headingIds`
 * for repeated plain ATX headings; returns null on cross-block or ambiguous heading syntax.
 */
export function splitMarkdownBlocks(text: string): MarkdownStreamBlock[] | null {
  // remark-parse strips a leading BOM before recognizing the first heading.
  if (text.startsWith("\ufeff") || text.includes("\r") || DOCUMENT_WIDE_SYNTAX.test(text))
    return null;

  if (text.includes("<") && /<[a-z]/i.test(text) && HTML_ID_ATTR_PATTERN.test(text)) return null;
  const hasInsightMarker = text.includes("★");
  const blocks: MarkdownStreamBlock[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlankLine = false;
  let afterContentLine = false;
  let insightIndent: string | null = null;
  let hasIndentedFence = false;

  const docTaken = new Set<string>();
  const documentIds = createHeadingIdAllocator(docTaken);
  // Ids that an uncertain heading candidate (e.g. inside a blockquote, list, or >=4-space indent)
  // might claim. If no real heading ever touches one, splitting stays exact without knowing
  // whether the candidate was a heading or indented code.
  const uncertainIds = new Set<string>();

  let blockHeadingIds: string[] = [];
  let blockNeedsOverride = false;
  let blockHasUncertainHeading = false;

  const flushBlock = (end: number): boolean => {
    if (blockNeedsOverride && blockHasUncertainHeading) return false;
    blocks.push(
      blockNeedsOverride
        ? { text: text.slice(blockStart, end), headingIds: blockHeadingIds.join("\u0000") }
        : { text: text.slice(blockStart, end) },
    );
    blockStart = end;
    blockHeadingIds = [];
    blockNeedsOverride = false;
    blockHasUncertainHeading = false;
    hasIndentedFence = false;
    return true;
  };

  const recordUncertainHeading = (headingText: string | undefined): boolean => {
    if (headingText === undefined) return true;
    if (COMPLEX_HEADING_TEXT_PATTERN.test(headingText)) return false;
    const slug = githubHeadingSlug(headingText);
    if (!slug) return true;
    const id = `${SANITIZED_FRAGMENT_PREFIX}${slug}`;
    if (docTaken.has(id) || uncertainIds.has(id)) return false;
    uncertainIds.add(id);
    blockHasUncertainHeading = true;
    return true;
  };

  const recordTopLevelHeading = (headingText: string | undefined): boolean => {
    if (headingText === undefined) return true;
    if (COMPLEX_HEADING_TEXT_PATTERN.test(headingText)) return false;
    const slug = githubHeadingSlug(headingText);
    if (!slug) return true;
    const docId = documentIds.nextId(slug);
    if (uncertainIds.has(docId)) return false;
    blockHeadingIds.push(docId);
    if (docId !== `${SANITIZED_FRAGMENT_PREFIX}${slug}`) blockNeedsOverride = true;
    return true;
  };

  const textLength = text.length;
  while (lineStart <= textLength) {
    const nextNewline = text.indexOf("\n", lineStart);
    const lineEnd = nextNewline === -1 ? textLength : nextNewline;

    if (fence === null && insightIndent === null) {
      if (lineEnd === lineStart) {
        afterBlankLine = true;
        afterContentLine = false;
        if (nextNewline === -1) break;
        lineStart = lineEnd + 1;
        continue;
      }

      const leadCode = text.charCodeAt(lineStart);
      if (isPlainProseLead(leadCode)) {
        if (afterBlankLine && lineStart > blockStart) {
          if (!flushBlock(lineStart)) return null;
        }
        afterBlankLine = false;
        afterContentLine = true;
        hasIndentedFence = false;
        if (nextNewline === -1) break;
        lineStart = lineEnd + 1;
        continue;
      }
    }

    const line = text.slice(lineStart, lineEnd);
    const opener = FENCE_PATTERN.exec(line)?.[1];
    const mayUnderline = afterContentLine;
    afterContentLine = false;

    if (fence !== null) {
      // A line left of an indented fence may end the list item holding it, which isn't tracked.
      if (/\S/.test(line.slice(0, fenceIndent))) {
        let restStart = lineStart;
        let restAfterContent = true;
        while (restStart <= textLength) {
          const restNl = text.indexOf("\n", restStart);
          const restEnd = restNl === -1 ? textLength : restNl;
          const restLine = text.slice(restStart, restEnd);
          const restMayUnderline = restAfterContent;
          restAfterContent = restLine.trim() !== "";
          if (restMayUnderline && SETEXT_UNDERLINE_PATTERN.test(restLine)) return null;
          const headingMatch = ATX_HEADING_PATTERN.exec(restLine);
          if (headingMatch && !recordUncertainHeading(headingMatch[1])) return null;
          if (restNl === -1) break;
          restStart = restEnd + 1;
        }
        break;
      }
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      ) {
        fence = null;
      }
    } else if (insightIndent !== null && INSIGHT_CLOSE_PATTERN.exec(line)?.[1] === insightIndent) {
      insightIndent = null;
      afterBlankLine = false;
    } else if (line.trim() === "") {
      afterBlankLine = true;
    } else {
      if (mayUnderline && SETEXT_UNDERLINE_PATTERN.test(line)) return null;

      if (
        afterBlankLine &&
        insightIndent === null &&
        lineStart > blockStart &&
        !CONTINUATION_PATTERN.test(line)
      ) {
        if (!flushBlock(lineStart)) return null;
      }
      afterBlankLine = false;

      const lead = line.charCodeAt(0);
      if (lead !== 32 && lead !== 9) {
        hasIndentedFence = false;
      }

      if (opener === undefined) {
        const topHeading =
          insightIndent === null && !(hasIndentedFence && (lead === 32 || lead === 9))
            ? TOP_LEVEL_ATX_HEADING_PATTERN.exec(line)
            : null;
        if (topHeading) {
          if (!recordTopLevelHeading(topHeading[1])) return null;
        } else {
          const anyHeading = ATX_HEADING_PATTERN.exec(line);
          if (anyHeading && !recordUncertainHeading(anyHeading[1])) return null;
        }
        if ((line.includes("```") || line.includes("~~~")) && CONTAINER_FENCE_PATTERN.test(line)) {
          hasIndentedFence = true;
        }
        afterContentLine = true;
      }

      if (insightIndent === null && hasInsightMarker) {
        insightIndent = INSIGHT_OPEN_PATTERN.exec(line)?.[1] ?? null;
      }
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }

    if (nextNewline === -1) break;
    lineStart = lineEnd + 1;
  }

  if (!flushBlock(textLength)) return null;
  return blocks;
}
