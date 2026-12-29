import type { Root, RootContent } from "mdast";
import { unified, type Processor } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { remarkKeepWindowsProsePaths } from "@t3tools/shared/markdownWindowsPaths";
import {
  absoluteFilePathMatches,
  extractMarkdownLinkHrefs,
  inlineCodeFilePathCandidate,
  parseMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import { hasRightToLeftLetter, textDirection } from "@t3tools/shared/textDirection";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsProsePaths);
export type MarkdownNode = Root | RootContent;

const PARSED_AST_CACHE_LIMIT = 32;
const parsedAstCache = new Map<string, Root>();

/**
 * Small LRU cache for read-only remark/GFM ASTs so sibling callers (such as
 * `markdownImageSources` and `prepareNativeMarkdown*`) share one parse per message.
 */
function parseMarkdownAstCached(markdown: string): Root {
  const cached = parsedAstCache.get(markdown);
  if (cached !== undefined) {
    parsedAstCache.delete(markdown);
    parsedAstCache.set(markdown, cached);
    return cached;
  }
  const ast = parser.parse(markdown);
  parsedAstCache.set(markdown, ast);
  if (parsedAstCache.size > PARSED_AST_CACHE_LIMIT) {
    const oldestKey = parsedAstCache.keys().next().value;
    if (oldestKey !== undefined) {
      parsedAstCache.delete(oldestKey);
    }
  }
  return ast;
}

interface MarkdownEdit {
  readonly start: number;
  readonly end: number;
  readonly content: string;
}

function applyMarkdownEdits(markdown: string, edits: MarkdownEdit[]): string {
  if (edits.length === 0) return markdown;
  const parts: string[] = [];
  let offset = 0;
  // AST traversal emits disjoint edits in source order.
  for (const edit of edits) {
    parts.push(markdown.slice(offset, edit.start), edit.content);
    offset = edit.end;
  }
  parts.push(markdown.slice(offset));
  return parts.join("");
}

function decodeCodePoint(codePoint: number, entity: string): string {
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return entity;
  }
  return String.fromCodePoint(codePoint);
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|amp|apos|gt|lt|nbsp|quot);/gi,
    (entity, decimal: string | undefined, hexadecimal: string | undefined) => {
      if (decimal) {
        return decodeCodePoint(Number.parseInt(decimal, 10), entity);
      }
      if (hexadecimal) {
        return decodeCodePoint(Number.parseInt(hexadecimal, 16), entity);
      }
      switch (entity.toLowerCase()) {
        case "&amp;":
          return "&";
        case "&apos;":
          return "'";
        case "&gt;":
          return ">";
        case "&lt;":
          return "<";
        case "&nbsp;":
          return "\u00a0";
        case "&quot;":
          return '"';
        default:
          return entity;
      }
    },
  );
}

const HTML_TAG = /<!--[\s\S]*?-->|<\/?[a-z](?:[^>"']|"[^"]*"|'[^']*')*>/gi;

function attribute(tag: string, name: string): string | null {
  const attributes = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of tag.matchAll(attributes)) {
    if (match[1]?.toLowerCase() === name) {
      return decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
    }
  }
  return null;
}

function markdownDestination(url: string): string {
  return `<${url.replace(/&/g, "\\&").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\|/g, "%7C").replace(/\n/g, "")}>`;
}

const ANCHOR_TAG = /^<\/?a[\s/>]/i;

/** Replacements for the anchor tags still ahead, and how many emitted links are open. */
type AnchorState = { readonly pending: string[]; open: number };

// Code spans keep their text; an odd trailing backslash would escape the closing "]".
function escapeLinkLabel(text: string): string {
  return text
    .replace(/(`+)[\s\S]*?\1|\\*[[\]]/g, (match) =>
      match.startsWith("`") || match.length % 2 === 0
        ? match
        : `${match.slice(0, -1)}\\${match.slice(-1)}`,
    )
    .replace(/\\+$/, (slashes) => (slashes.length % 2 ? `${slashes}\\` : slashes));
}

// An unescaped "!" before the inserted "[" would turn the link into an image.
function bangBefore(text: string, index: number): boolean {
  if (text[index - 1] !== "!") return false;
  let backslashes = 0;
  while (text[index - 2 - backslashes] === "\\") backslashes += 1;
  return backslashes % 2 === 0;
}

/**
 * Pairs `<a>` tags in order. Only a closed anchor with an http(s) or mailto href becomes a
 * Markdown link; any other anchor keeps its text unlinked.
 */
function anchorMarkdown(tags: readonly string[]): AnchorState {
  const replacements = tags.map(() => "");
  const open: Array<{ index: number; href: string | undefined }> = [];
  tags.forEach((tag, index) => {
    if (tag[1] !== "/") {
      const href = attribute(tag, "href")?.trim();
      open.push({ index, href: href && /^(?:https?|mailto):/i.test(href) ? href : undefined });
      return;
    }
    const opening = open.pop();
    if (!opening?.href) return;
    replacements[opening.index] = "[";
    replacements[index] = `](${markdownDestination(opening.href)})`;
  });
  return { pending: replacements, open: 0 };
}

export function markdownHtmlTags(content: string): RegExpExecArray[] {
  // An HTML block such as <details> can also contain Markdown fences and code spans.
  const codeRanges: Array<{ start: number; end: number }> = [];
  const tags = [...content.matchAll(HTML_TAG)];
  let tagIndex = 0;
  const delimiters = [...content.matchAll(/`+|~{3,}/g)].filter((delimiter) => {
    while (tags[tagIndex] && tags[tagIndex]!.index + tags[tagIndex]![0].length <= delimiter.index)
      tagIndex += 1;
    const tag = tags[tagIndex];
    return !tag || delimiter.index < tag.index;
  });
  // Pre-track the last index of each inline backtick run length so unmatched
  // backticks skip in O(1) instead of scanning all remaining delimiters.
  const lastInlineDelimiterByLength = new Map<number, number>();
  for (let index = 0; index < delimiters.length; index += 1) {
    const token = delimiters[index]![0];
    if (token[0] === "`") {
      lastInlineDelimiterByLength.set(token.length, index);
    }
  }
  for (let index = 0; index < delimiters.length; index += 1) {
    const opening = delimiters[index]!;
    const lineStart = content.lastIndexOf("\n", opening.index - 1) + 1;
    const fenced =
      opening[0].length >= 3 && /^ {0,3}$/.test(content.slice(lineStart, opening.index));
    if (opening[0][0] === "~" && !fenced) continue;
    if (!fenced && (lastInlineDelimiterByLength.get(opening[0].length) ?? -1) <= index) continue;
    let closingIndex = -1;
    for (let candidate = index + 1; candidate < delimiters.length; candidate += 1) {
      const closing = delimiters[candidate]!;
      if (!fenced && closing[0] === opening[0]) {
        closingIndex = candidate;
        break;
      }
      if (!fenced || closing[0][0] !== opening[0][0] || closing[0].length < opening[0].length)
        continue;
      const start = content.lastIndexOf("\n", closing.index - 1) + 1;
      const nextLine = content.indexOf("\n", closing.index);
      const end = nextLine === -1 ? content.length : nextLine;
      if (
        /^ {0,3}$/.test(content.slice(start, closing.index)) &&
        /^\s*$/.test(content.slice(closing.index + closing[0].length, end))
      ) {
        closingIndex = candidate;
        break;
      }
    }
    if (closingIndex === -1) {
      if (!fenced) continue;
      // An unclosed fence runs to the end of the content, so no later opener matters.
      codeRanges.push({ start: opening.index, end: content.length });
      break;
    }
    const closing = delimiters[closingIndex]!;
    codeRanges.push({ start: opening.index, end: closing.index + closing[0].length });
    index = closingIndex;
  }
  if (codeRanges.length === 0) return tags;
  const visibleTags: RegExpExecArray[] = [];
  let rangeIndex = 0;
  for (const tag of tags) {
    while (rangeIndex < codeRanges.length && codeRanges[rangeIndex]!.end <= tag.index) {
      rangeIndex += 1;
    }
    const range = codeRanges[rangeIndex];
    if (!range || tag.index < range.start) {
      visibleTags.push(tag);
    }
  }
  return visibleTags;
}

/**
 * Called only for parsed HTML nodes, so Markdown code examples keep their literal tags.
 * `anchors` is shared across sibling inline HTML nodes because each of those carries a single tag.
 */
export function markdownHtmlContent(
  content: string,
  options: { readonly anchors?: AnchorState; readonly inTableCell?: boolean } = {},
): string {
  const tags = markdownHtmlTags(content);
  const anchors =
    options.anchors ??
    anchorMarkdown(tags.map((tag) => tag[0]).filter((tag) => ANCHOR_TAG.test(tag)));
  let result = "";
  let end = 0;
  for (const match of tags) {
    const text = content.slice(end, match.index);
    result += anchors.open > 0 ? escapeLinkLabel(text) : text;
    const replacement = htmlTagMarkdown(match[0], anchors, options);
    if (replacement === "[" && bangBefore(result, result.length))
      result = `${result.slice(0, -1)}\\!`;
    result +=
      anchors.open > 0 && /[\s[]/.test(result.at(-1) ?? "")
        ? replacement.replace(/^ /, "")
        : replacement;
    end = match.index + match[0].length;
  }
  const text = content.slice(end);
  return result + (anchors.open > 0 ? escapeLinkLabel(text) : text);
}

function htmlTagMarkdown(
  tag: string,
  anchors: AnchorState,
  options: { readonly inTableCell?: boolean },
): string {
  if (tag.startsWith("<!--")) return "";
  if (ANCHOR_TAG.test(tag)) {
    const replacement = anchors.pending.shift() ?? "";
    if (replacement === "[") anchors.open += 1;
    else if (replacement) anchors.open -= 1;
    return replacement;
  }
  if (/^<img\b/i.test(tag)) {
    const src = attribute(tag, "src");
    if (!src) return "";
    const alt = (attribute(tag, "alt") ?? "").replace(/[\\[\]&]/g, "\\$&");
    return `![${alt}](${markdownDestination(src)})`;
  }
  // A raw newline would end the table row; both parsers decode this reference to one inside the cell.
  const cellBreak = "&#10;";
  // A blank line inside an open link label would end the paragraph before its "]".
  const blockBreak = anchors.open > 0 ? " " : options.inTableCell ? cellBreak : "\n\n";
  if (/^<summary\b/i.test(tag)) return `${blockBreak}**`;
  if (/^<\/summary\s*>/i.test(tag)) return `**${blockBreak}`;
  if (/^<br\b/i.test(tag)) return options.inTableCell ? cellBreak : "  \n";
  if (/^<\/?(?:p|div|details)\b/i.test(tag)) return blockBreak;
  return "";
}

export function markdownWithHtml(markdown: string): string {
  if (!/<(?:!--|\/?[a-z])/i.test(markdown)) return markdown;
  const edits: Array<{ start: number; end: number; content: string }> = [];
  const visit = (node: MarkdownNode, inTableCell: boolean, inLink: boolean) => {
    if (!("children" in node)) return;
    inTableCell ||= node.type === "tableCell";
    const children: readonly MarkdownNode[] = node.children;
    // Inline HTML arrives one tag per node, so anchors pair across phrasing siblings.
    const anchors =
      node.type === "root" || node.type === "blockquote" || node.type === "listItem"
        ? undefined
        : anchorMarkdown(
            children.flatMap((child) =>
              child.type === "html"
                ? markdownHtmlTags(child.value)
                    .map((tag) => tag[0])
                    .filter((tag) => ANCHOR_TAG.test(tag))
                : [],
            ),
          );
    for (const child of children) {
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      const linkLabel = inLink || (anchors?.open ?? 0) > 0;
      if (child.type === "text") {
        if (linkLabel && start !== undefined && end !== undefined) {
          const content = escapeLinkLabel(markdown.slice(start, end));
          if (content !== markdown.slice(start, end)) edits.push({ start, end, content });
        }
        continue;
      }
      if (child.type !== "html") {
        visit(child, inTableCell, linkLabel);
        continue;
      }
      const content = markdownHtmlContent(child.value, { anchors, inTableCell });
      if (start === undefined || end === undefined) continue;
      // Text before an outermost link is never edited, so this edit cannot overlap another.
      if (content.startsWith("[") && !linkLabel && bangBefore(markdown, start))
        edits.push({ start: start - 1, end: start, content: "\\!" });
      edits.push({ start, end, content });
    }
  };
  visit(parser.parse(markdown), false, false);
  return applyMarkdownEdits(markdown, edits);
}

/** Reference definitions as authored, one line each, so a Windows destination keeps its backslashes. */
export function markdownReferenceDefinitions(markdown: string): string[] {
  if (!markdown.includes("]:")) return [];
  // Flattened as the renderer does it: a raw HTML block hides the definitions inside it.
  const flattened = markdownWithHtml(markdown);
  const definitions: string[] = [];
  const visit = (node: MarkdownNode, quotes: number) => {
    if (node.type === "definition") {
      // A wrapped definition drops its indent and the enclosing quotes' markers, not a literal ">".
      const wrap = new RegExp(`(?:\\r\\n|\\r|\\n)(?:[ \\t]*>){0,${quotes}}[ \\t]*`, "g");
      definitions.push(
        flattened.slice(node.position?.start.offset, node.position?.end.offset).replace(wrap, " "),
      );
    }
    if (!("children" in node)) return;
    for (const child of node.children) visit(child, quotes + (node.type === "blockquote" ? 1 : 0));
  };
  visit(parser.parse(flattened), 0);
  return definitions;
}

/**
 * A reply split into folds and cards renders each fragment as its own document, so each one
 * carries the reply's definitions. The first definition of a label wins, so the fragment's own
 * lead: the renderer then prefers them by its own label matching, with none reimplemented here.
 */
export function withReferenceDefinitions(
  fragment: string,
  replyDefinitions: ReadonlyArray<string>,
): string {
  if (replyDefinitions.length === 0 || !fragment.includes("[")) return fragment;
  const definitions = new Set([...markdownReferenceDefinitions(fragment), ...replyDefinitions]);
  return `${[...definitions].join("\n")}\n\n${fragment}`;
}

// Start only at the beginning of a backtick run to avoid retrying every suffix.
const INLINE_CODE_SPAN = /(?<!`)`+([^`\r\n]+)`+/g;

const INLINE_URL_PATTERN = /(?<![A-Za-z0-9+.-])https?:\/\/[^\s<>\u3000-\u303F\uFF00-\uFFEF]+/gi;
const TRAILING_URL_PUNCTUATION = /[.,;:!?'"`]+$/;
const CLOSING_TO_OPENING_BRACKET: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

/**
 * Equivalent to `/<[a-z][^>]*$/i.test(markdown.slice(0, offset))`, scanning only
 * back to the nearest `>` so long messages with many URLs stay linear.
 */
function hasUnclosedHtmlTagBefore(markdown: string, offset: number): boolean {
  if (offset <= 1) return false;
  const lastClose = markdown.lastIndexOf(">", offset - 1);
  let lt = markdown.indexOf("<", lastClose + 1);
  while (lt !== -1 && lt < offset - 1) {
    const next = markdown.charCodeAt(lt + 1);
    if ((next >= 65 && next <= 90) || (next >= 97 && next <= 122)) {
      return true;
    }
    lt = markdown.indexOf("<", lt + 1);
  }
  return false;
}

function isValidHttpUrl(candidate: string): boolean {
  if (!/^https?:\/\/[^\s<>]+$/i.test(candidate)) return false;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname;
    if (host.length === 0) return false;
    // Require a dotted host, localhost, IPv6 literal, or explicit port so partial streaming prefixes
    // like `https://e` do not prematurely turn into links.
    return (
      host === "localhost" || host.includes(".") || host.startsWith("[") || parsed.port.length > 0
    );
  } catch {
    return false;
  }
}

function trimTrailingUrlPunctuation(candidate: string): string {
  let value = candidate;
  while (value.length > 0) {
    const trimmed = value.replace(TRAILING_URL_PUNCTUATION, "");
    if (trimmed !== value) {
      value = trimmed;
      continue;
    }
    const last = value.at(-1);
    const opener = last ? CLOSING_TO_OPENING_BRACKET[last] : undefined;
    if (opener !== undefined) {
      let opens = 0;
      let closes = 0;
      for (const ch of value) {
        if (ch === opener) opens += 1;
        else if (ch === last) closes += 1;
      }
      if (closes > opens) {
        value = value.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return value;
}

function proseUrlMatches(text: string): Array<{ readonly index: number; readonly url: string }> {
  if (!/https?:\/\//i.test(text)) return [];
  const matches: Array<{ readonly index: number; readonly url: string }> = [];
  for (const match of text.matchAll(INLINE_URL_PATTERN)) {
    const url = trimTrailingUrlPunctuation(match[0]);
    if (url.length > 0 && isValidHttpUrl(url)) {
      matches.push({ index: match.index, url });
    }
  }
  return matches;
}

// The native regex stops at whitespace; the shared classifier decides paths with spaces.
function isInlineCodeFileLink(code: string, fileLink: RegExp): boolean {
  return fileLink.test(code) || (/\s/.test(code) && inlineCodeFilePathCandidate(code) !== null);
}

export function markdownWithInlineFileLinks(markdown: string, fileLink: RegExp): string {
  return transformNativeMarkdown(markdown, fileLink, false).markdown;
}

function transformNativeMarkdown(
  markdown: string,
  fileLink: RegExp | undefined,
  tableBreaks: boolean,
  embedLabel?: (href: string, standalone: boolean) => string | null,
): { readonly markdown: string; readonly fileHrefs: ReadonlySet<string> } {
  const fileHrefs = new Set<string>();
  const breakTables = tableBreaks && mayHaveTableUnderText(markdown);
  const hasHttpUrl = fileLink !== undefined && /https?:\/\//i.test(markdown);
  const checkEmbeds = embedLabel !== undefined && markdown.includes("![");
  let linkFiles = false;
  let linkInlineUrls = false;
  if (fileLink) {
    for (const [, code] of markdown.matchAll(INLINE_CODE_SPAN)) {
      const trimmed = code!.trim();
      if (!linkFiles && isInlineCodeFileLink(trimmed, fileLink)) {
        linkFiles = true;
      }
      if (hasHttpUrl && !linkInlineUrls && isValidHttpUrl(trimmed)) {
        linkInlineUrls = true;
      }
      if (linkFiles && (!hasHttpUrl || linkInlineUrls)) break;
    }
  }
  const linkProseFiles = fileLink !== undefined && absoluteFilePathMatches(markdown).length > 0;
  const linkProseUrls = hasHttpUrl;
  if (
    !linkFiles &&
    !linkInlineUrls &&
    !linkProseFiles &&
    !linkProseUrls &&
    !breakTables &&
    !checkEmbeds
  ) {
    return { markdown, fileHrefs };
  }
  const root = parseMarkdownAstCached(markdown);
  const topLevelBlocks = checkEmbeds ? new Set<MarkdownNode>(root.children) : null;
  const definitions = new Map<string, string>();
  if (checkEmbeds && markdown.includes("]:")) {
    const collectDefinitions = (node: MarkdownNode) => {
      if (node.type === "definition") {
        const identifier = node.identifier.toUpperCase();
        if (!definitions.has(identifier)) definitions.set(identifier, node.url);
      }
      if ("children" in node) node.children.forEach(collectDefinitions);
    };
    collectDefinitions(root);
  }
  const edits: MarkdownEdit[] = [];
  const fileEdits: MarkdownEdit[] = [];
  let rewritesPipe = false;
  const visit = (node: MarkdownNode, standalone = false, insideLink = false) => {
    if (checkEmbeds && (node.type === "image" || node.type === "imageReference")) {
      const href =
        node.type === "image" ? node.url : definitions.get(node.identifier.toUpperCase());
      const name = href === undefined ? null : embedLabel(href, standalone);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (href !== undefined && name !== null && start !== undefined && end !== undefined) {
        const text = name.replace(/[\\[\]`*_~|&<>]/g, "\\$&");
        const url = href.replace(/[\\&]/g, "\\$&").replace(/</g, "%3C").replace(/>/g, "%3E");
        const content = insideLink ? text : `[${text}](<${url}>)`;
        const edit = { start, end, content };
        edits.push(edit);
        fileEdits.push(edit);
        fileHrefs.add(href);
        if (content.includes("|")) rewritesPipe = true;
      }
      return;
    }
    if (!insideLink && (linkFiles || linkInlineUrls) && node.type === "inlineCode") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const escaped = node.value.replace(/[\\[\]&]/g, "\\$&");
      if (
        start !== undefined &&
        end !== undefined &&
        fileLink !== undefined &&
        ((linkFiles &&
          isInlineCodeFileLink(node.value, fileLink) &&
          parseMarkdownFileLink(node.value) !== null &&
          !/[<>]/.test(node.value)) ||
          (linkInlineUrls && isValidHttpUrl(node.value)))
      ) {
        const destination = isValidHttpUrl(node.value)
          ? markdownDestination(node.value)
          : `<${escaped}>`;
        const edit = {
          start,
          end,
          content: `[${escaped}](${destination})`,
        };
        edits.push(edit);
        fileEdits.push(edit);
        if (node.value.includes("|")) rewritesPipe = true;
      }
    } else if (
      !insideLink &&
      (linkProseFiles || linkProseUrls) &&
      node.type === "text" &&
      node.position?.start.offset !== undefined
    ) {
      const start = node.position.start.offset;
      const raw = markdown.slice(start, node.position.end.offset);
      const urlMatches = linkProseUrls ? proseUrlMatches(raw) : [];
      const textEdits: MarkdownEdit[] = [];
      for (const { index, url } of urlMatches) {
        if (raw !== node.value && /[\\&]/.test(url)) continue;
        if (bangBefore(markdown, start + index)) continue;
        if (hasUnclosedHtmlTagBefore(markdown, start + index)) continue;
        const escaped = url.replace(/[\\[\]&]/g, "\\$&");
        textEdits.push({
          start: start + index,
          end: start + index + url.length,
          content: `[${escaped}](${markdownDestination(url)})`,
        });
      }
      if (linkProseFiles) {
        for (const { index, path } of absoluteFilePathMatches(raw)) {
          // Source offsets stay valid for paths whose own text needs no Markdown decoding.
          if (raw !== node.value && /[\\&]/.test(path)) continue;
          const pathEnd = index + path.length;
          if (urlMatches.some((u) => index < u.index + u.url.length && pathEnd > u.index)) {
            continue;
          }
          const escaped = path.replace(/[\\[\]&]/g, "\\$&");
          textEdits.push({
            start: start + index,
            end: start + pathEnd,
            content: `[${escaped}](<${escaped}>)`,
          });
        }
      }
      textEdits.sort((a, b) => a.start - b.start);
      for (const edit of textEdits) {
        edits.push(edit);
        fileEdits.push(edit);
      }
    } else if (node.type === "link" || node.type === "linkReference") {
      let replacedAutolink = false;
      if (
        !insideLink &&
        linkProseUrls &&
        node.type === "link" &&
        node.position?.start.offset !== undefined &&
        node.position?.end.offset !== undefined
      ) {
        // remarkGfm parses bare `http://localhost:...` and CJK-adjacent URLs as autolink literals,
        // while md4c requires an explicit Markdown link for them to be clickable.
        const start = node.position.start.offset;
        const raw = markdown.slice(start, node.position.end.offset);
        if (
          /^https?:\/\//i.test(raw) &&
          !bangBefore(markdown, start) &&
          !hasUnclosedHtmlTagBefore(markdown, start)
        ) {
          const match = proseUrlMatches(raw)[0];
          if (match && match.index === 0) {
            const escaped = match.url.replace(/[\\[\]&]/g, "\\$&");
            const edit = {
              start,
              end: start + match.url.length,
              content: `[${escaped}](${markdownDestination(match.url)})`,
            };
            edits.push(edit);
            fileEdits.push(edit);
            replacedAutolink = true;
          }
        }
      }
      // Still inspect nested image embeds inside links so non-image file embeds become plain text.
      if (!replacedAutolink && checkEmbeds && "children" in node) {
        for (const child of node.children) {
          visit(child, false, true);
        }
      }
    } else if ("children" in node) {
      const childStandalone =
        checkEmbeds &&
        node.type === "paragraph" &&
        node.children.length === 1 &&
        topLevelBlocks!.has(node);
      node.children.forEach((child, index) => {
        const previous = node.children[index - 1];
        const start = child.position?.start;
        if (
          !insideLink &&
          breakTables &&
          child.type === "table" &&
          previous?.type === "paragraph" &&
          start?.offset !== undefined &&
          previous.position?.end.line === start.line - 1
        ) {
          let lineStart = start.offset;
          while (lineStart > 0 && !/[\r\n]/.test(markdown[lineStart - 1]!)) lineStart -= 1;
          // Replace only the container prefix, leaving cell edits disjoint from the table break.
          const [, header = "", , ending = "\n", markers = ""] =
            /^([ \t>]*)([^\r\n]*)(\r\n|\r|\n)([ \t>]*)/.exec(markdown.slice(lineStart)) ?? [];
          edits.push({
            start: lineStart,
            end: lineStart + header.length,
            content: `${markers.trimEnd()}${ending}${markers}`,
          });
        }
        visit(child, childStandalone, insideLink);
      });
    }
  };
  visit(root);
  // Rewritten pipes can change table structure, so preserve the original pass ordering.
  if (breakTables && rewritesPipe) {
    return {
      markdown: markdownWithTableBreaks(applyMarkdownEdits(markdown, fileEdits)),
      fileHrefs,
    };
  }
  return { markdown: applyMarkdownEdits(markdown, edits), fileHrefs };
}

// A delimiter row such as `|---|:--:|`, possibly inside a blockquote or list item.
function isTableDelimiterRow(line: string): boolean {
  if (!line.includes("-")) return false;
  const row = line.replace(/^[ \t>]+/, "").trim();
  return row
    .replace(/^\||\|$/g, "")
    .split("|")
    .every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function mayHaveTableUnderText(markdown: string): boolean {
  if (!markdown.includes("|")) return false;
  const lines = markdown.split(/\r\n|\r|\n/);
  for (let index = 2; index < lines.length; index += 1) {
    if (isTableDelimiterRow(lines[index]!) && /[^\s>]/.test(lines[index - 2]!)) return true;
  }
  return false;
}

/** md4c starts tables only at paragraph starts; insert breaks to match GFM. */
export function markdownWithTableBreaks(markdown: string): string {
  return transformNativeMarkdown(markdown, undefined, true).markdown;
}

// `>` covers a destination continued on a blockquote line.
const WINDOWS_DESTINATION = /\](?:\(|:)[\s>]*<?(?:[A-Za-z]:[\\/]|\\\\)/;

interface DestinationToken {
  readonly start: { readonly offset: number };
  readonly end: { readonly offset: number };
}

/**
 * Markdown reads `C:\work\.t3` as `C:\work.t3`. Web keeps authored Windows destinations
 * literally (see `remarkKeepWindowsPaths` in shared), so escape their backslashes to give
 * both parsers here the same path. `\&` stays an escape, as `markdownWithHtml` emits it.
 * Expects authored Markdown: already escaped output would be escaped twice.
 */
function markdownWithWindowsPathDestinations(markdown: string): string {
  // Skips the extra parse for the common message that has no Windows destination.
  if (!WINDOWS_DESTINATION.test(markdown)) return markdown;
  const edits: MarkdownEdit[] = [];
  function record(
    this: { resume(): string; sliceSerialize(token: DestinationToken): string },
    token: DestinationToken,
  ) {
    this.resume();
    const authored = this.sliceSerialize(token);
    if (!isWindowsAbsolutePath(authored) || !authored.includes("\\") || /[<>]/.test(authored))
      return;
    const start = token.start.offset;
    const end = token.end.offset;
    const escaped = authored.replace(/\\(?!&)/g, "\\\\");
    // A bare destination ends at an unescaped `)`, so wrap it to keep `\)` inside.
    const angled = markdown[start - 1] === "<";
    edits.push({ start, end, content: angled ? escaped : `<${escaped}>` });
  }
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(function (this: Processor) {
      (this.data().fromMarkdownExtensions ??= []).push({
        exit: { resourceDestinationString: record, definitionDestinationString: record },
      });
    })
    .parse(markdown);
  return applyMarkdownEdits(markdown, edits);
}

// HTML wrappers can expose Markdown that wasn't in the first AST, so normalize them first.
export function markdownForNativeParsing(markdown: string): string {
  return markdownWithWindowsPathDestinations(markdownWithHtml(markdown));
}

export function parseMarkdownDocument(markdown: string): Root {
  return parseMarkdownAstCached(markdownForNativeParsing(markdown));
}

export function markdownForNativeRendering(markdown: string, fileLink: RegExp): string {
  return transformNativeMarkdown(markdownForNativeParsing(markdown), fileLink, true).markdown;
}

const NATIVE_MARKDOWN_CACHE_LIMIT = 128;
const nativeMarkdownRenderCache = new Map<string, string>();
const EMPTY_EMBED_FILE_HREFS: ReadonlySet<string> = new Set();

interface CachedNativeMarkdownWithEmbeds {
  readonly markdown: string;
  readonly fileHrefs: ReadonlySet<string>;
  readonly decisions: ReadonlyArray<
    readonly [href: string, standalone: boolean, label: string | null]
  >;
}

const nativeMarkdownEmbedCache = new Map<string, CachedNativeMarkdownWithEmbeds>();
const COMMONMARK_BACKSLASH_ESCAPE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

/**
 * Cached single-pass preprocessing for messages without image/file embeds.
 * Avoids re-running remark/GFM AST parses when rows remount or re-render.
 */
export function prepareNativeMarkdownCached(markdown: string, fileLink: RegExp): string {
  const cached = nativeMarkdownRenderCache.get(markdown);
  if (cached !== undefined) {
    nativeMarkdownRenderCache.delete(markdown);
    nativeMarkdownRenderCache.set(markdown, cached);
    return cached;
  }
  const rendered = markdownWithTextDirection(markdownForNativeRendering(markdown, fileLink));
  nativeMarkdownRenderCache.set(markdown, rendered);
  if (nativeMarkdownRenderCache.size > NATIVE_MARKDOWN_CACHE_LIMIT) {
    const oldestKey = nativeMarkdownRenderCache.keys().next().value;
    if (oldestKey !== undefined) {
      nativeMarkdownRenderCache.delete(oldestKey);
    }
  }
  return rendered;
}

/**
 * Single-pass cached preprocessing for messages that may contain image/file embeds (`![`).
 * Reuses the parsed remark AST across link/table/embed rewrites and validates cached embed
 * labels in O(embeds) so remounting or recycling image-heavy rows skips all AST parsing.
 */
export function prepareNativeMarkdownWithEmbedsCached(
  markdown: string,
  fileLink: RegExp,
  fileEmbedLabel: ((href: string, standalone: boolean) => string | null) | undefined,
): { readonly markdown: string; readonly fileHrefs: ReadonlySet<string> } {
  if (!fileEmbedLabel || !markdown.includes("![")) {
    return {
      markdown: prepareNativeMarkdownCached(markdown, fileLink),
      fileHrefs: EMPTY_EMBED_FILE_HREFS,
    };
  }
  const cached = nativeMarkdownEmbedCache.get(markdown);
  if (
    cached !== undefined &&
    cached.decisions.every(
      ([href, standalone, label]) => fileEmbedLabel(href, standalone) === label,
    )
  ) {
    nativeMarkdownEmbedCache.delete(markdown);
    nativeMarkdownEmbedCache.set(markdown, cached);
    return { markdown: cached.markdown, fileHrefs: cached.fileHrefs };
  }
  const decisions: Array<readonly [href: string, standalone: boolean, label: string | null]> = [];
  const recordingLabel = (href: string, standalone: boolean) => {
    const label = fileEmbedLabel(href, standalone);
    decisions.push([href, standalone, label]);
    return label;
  };
  const normalized = markdownForNativeParsing(markdown);
  const transformed = transformNativeMarkdown(normalized, fileLink, true, recordingLabel);
  const rendered = markdownWithTextDirection(transformed.markdown);
  const fileHrefs =
    transformed.fileHrefs.size === 0 ? EMPTY_EMBED_FILE_HREFS : transformed.fileHrefs;
  const entry: CachedNativeMarkdownWithEmbeds = {
    markdown: rendered,
    fileHrefs,
    decisions,
  };
  nativeMarkdownEmbedCache.set(markdown, entry);
  if (nativeMarkdownEmbedCache.size > NATIVE_MARKDOWN_CACHE_LIMIT) {
    const oldestKey = nativeMarkdownEmbedCache.keys().next().value;
    if (oldestKey !== undefined) {
      nativeMarkdownEmbedCache.delete(oldestKey);
    }
  }
  return { markdown: rendered, fileHrefs };
}

/**
 * Extracts inline link destinations already present in preprocessed Markdown so native
 * link pill styles are supplied on the first render instead of waiting for `onLinksChange`
 * to trigger a full second parse, layout pass, and native view recreation.
 */
export function extractInitialEnrichedLinkUrls(markdown: string): ReadonlyArray<string> {
  if (!markdown.includes("](")) return [];
  const rawHrefs = extractMarkdownLinkHrefs(markdown);
  if (rawHrefs.length === 0) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawHrefs) {
    const unescaped = raw.includes("\\") ? raw.replace(COMMONMARK_BACKSLASH_ESCAPE, "$1") : raw;
    if (!unescaped || seen.has(unescaped)) continue;
    seen.add(unescaped);
    urls.push(unescaped);
  }
  return urls;
}

/** Native media slots only cover standalone images; nested file embeds must become links. */
export function markdownWithFileEmbeds(
  markdown: string,
  label: (href: string, standalone: boolean) => string | null,
): { markdown: string; fileHrefs: ReadonlySet<string> } {
  const fileHrefs = new Set<string>();
  if (!markdown.includes("![")) return { markdown, fileHrefs };
  const root = parser.parse(markdown);
  const topLevelBlocks = new Set<MarkdownNode>(root.children);
  const definitions = new Map<string, string>();
  const collect = (node: MarkdownNode) => {
    if (node.type === "definition") {
      const identifier = node.identifier.toUpperCase();
      if (!definitions.has(identifier)) definitions.set(identifier, node.url);
    }
    if ("children" in node) node.children.forEach(collect);
  };
  collect(root);
  const edits: Array<{ start: number; end: number; content: string }> = [];
  const visit = (node: MarkdownNode, standalone = false, insideLink = false) => {
    if (node.type === "image" || node.type === "imageReference") {
      const href =
        node.type === "image" ? node.url : definitions.get(node.identifier.toUpperCase());
      const name = href === undefined ? null : label(href, standalone);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (href !== undefined && name !== null && start !== undefined && end !== undefined) {
        const text = name.replace(/[\\[\]`*_~|&<>]/g, "\\$&");
        const url = href.replace(/[\\&]/g, "\\$&").replace(/</g, "%3C").replace(/>/g, "%3E");
        edits.push({ start, end, content: insideLink ? text : `[${text}](<${url}>)` });
        fileHrefs.add(href);
      }
    }
    if ("children" in node)
      node.children.forEach((child) =>
        visit(
          child,
          node.type === "paragraph" && node.children.length === 1 && topLevelBlocks.has(node),
          insideLink || node.type === "link" || node.type === "linkReference",
        ),
      );
  };
  visit(root);
  const parts: string[] = [];
  let offset = 0;
  for (const edit of edits) {
    parts.push(markdown.slice(offset, edit.start), edit.content);
    offset = edit.end;
  }
  parts.push(markdown.slice(offset));
  return { markdown: parts.join(""), fileHrefs };
}

export type StandaloneMarkdownMediaSegment =
  | { readonly kind: "markdown"; readonly markdown: string; readonly sourceOffset: number }
  | {
      readonly kind: "media";
      readonly mediaKind: ReturnType<typeof mediaKindFromPath>;
      readonly href: string;
      readonly alt: string | null;
      readonly title: string | null;
      readonly sourceOffset: number;
    };

const standaloneMediaSegmentsCache = new Map<
  string,
  ReadonlyArray<StandaloneMarkdownMediaSegment> | null
>();

function splitStandaloneMarkdownEmbedBlocks(
  markdown: string,
  includeHref: (href: string) => boolean,
): ReadonlyArray<StandaloneMarkdownMediaSegment> | null {
  const root = parseMarkdownAstCached(markdown);
  const definitions = new Map<string, { readonly url: string; readonly title: string | null }>();
  const collectDefinitions = (node: MarkdownNode) => {
    if (node.type === "definition") {
      const identifier = node.identifier.toUpperCase();
      if (!definitions.has(identifier)) {
        definitions.set(identifier, { url: node.url, title: node.title ?? null });
      }
    }
    if ("children" in node) node.children.forEach(collectDefinitions);
  };
  collectDefinitions(root);

  const mediaBlocks: Array<{
    readonly start: number;
    readonly end: number;
    readonly href: string;
    readonly alt: string | null;
    readonly title: string | null;
  }> = [];

  for (const block of root.children) {
    if (block.type !== "paragraph" || block.children.length !== 1) continue;
    const child = block.children[0]!;
    if (child.type !== "image" && child.type !== "imageReference") continue;
    const definition =
      child.type === "imageReference" ? definitions.get(child.identifier.toUpperCase()) : undefined;
    const href = child.type === "image" ? child.url : definition?.url;
    if (!href || !includeHref(href)) continue;
    const start = block.position?.start.offset;
    const end = block.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    mediaBlocks.push({
      start,
      end,
      href,
      alt: child.alt || null,
      title: child.type === "image" ? (child.title ?? null) : (definition?.title ?? null),
    });
  }

  if (mediaBlocks.length === 0) {
    return null;
  }

  const replyDefinitions = definitions.size > 0 ? markdownReferenceDefinitions(markdown) : [];
  const hasVisibleMarkdown = (slice: string) => {
    if (slice.trim().length === 0) return false;
    if (replyDefinitions.length === 0) return true;
    return parser.parse(slice).children.some((node) => node.type !== "definition");
  };

  const segments: StandaloneMarkdownMediaSegment[] = [];
  let cursor = 0;
  for (const block of mediaBlocks) {
    const before = markdown.slice(cursor, block.start);
    if (hasVisibleMarkdown(before)) {
      segments.push({
        kind: "markdown",
        markdown: withReferenceDefinitions(before.trim(), replyDefinitions),
        sourceOffset: cursor,
      });
    }
    segments.push({
      kind: "media",
      mediaKind: mediaKindFromPath(block.href),
      href: block.href,
      alt: block.alt,
      title: block.title,
      sourceOffset: block.start,
    });
    cursor = block.end;
  }
  const trailing = markdown.slice(cursor);
  if (hasVisibleMarkdown(trailing)) {
    segments.push({
      kind: "markdown",
      markdown: withReferenceDefinitions(trailing.trim(), replyDefinitions),
      sourceOffset: cursor,
    });
  }
  return segments;
}

/**
 * Splits standalone top-level media embeds (`![alt](...)`) out of Markdown so mobile renders
 * them in flex layout instead of native block slots whose Android height/y-offset can overlap prose.
 */
export function splitStandaloneMarkdownMediaEmbeds(
  markdown: string,
): ReadonlyArray<StandaloneMarkdownMediaSegment> | null {
  if (!markdown.includes("![")) return null;
  const cached = standaloneMediaSegmentsCache.get(markdown);
  if (cached !== undefined) {
    standaloneMediaSegmentsCache.delete(markdown);
    standaloneMediaSegmentsCache.set(markdown, cached);
    return cached;
  }
  const segments = splitStandaloneMarkdownEmbedBlocks(markdown, () => true);
  standaloneMediaSegmentsCache.set(markdown, segments);
  if (standaloneMediaSegmentsCache.size > NATIVE_MARKDOWN_CACHE_LIMIT) {
    const oldestKey = standaloneMediaSegmentsCache.keys().next().value;
    if (oldestKey !== undefined) standaloneMediaSegmentsCache.delete(oldestKey);
  }
  return segments;
}

export interface MobileMarkdownChunk {
  readonly markdown: string;
  readonly sourceOffset: number;
}

export interface MarkdownHorizontalScrollSegment {
  readonly kind: "prose" | "horizontal_scroll";
  readonly markdown: string;
  readonly sourceOffset: number;
}

const horizontalScrollSegmentsCache = new Map<
  string,
  ReadonlyArray<MarkdownHorizontalScrollSegment> | null
>();

const INDENTED_CODE_BLOCK_RE = /(?:^|\n)(?: {4}|\t)\S/;

function nodeHasHorizontalScrollBlock(node: MarkdownNode, markdown: string): boolean {
  if (node.type === "table" || node.type === "code") {
    return true;
  }
  if (node.type === "paragraph") {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const slice = markdown.slice(start, end).trim();
      if (slice.startsWith("$$") && slice.endsWith("$$") && slice.length > 4) {
        return true;
      }
    }
  }
  if ("children" in node) {
    for (const child of node.children) {
      if (nodeHasHorizontalScrollBlock(child, markdown)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Splits Markdown into prose vs horizontally scrollable blocks (tables, code blocks,
 * display math) so phone drawer horizontal-scroll guards only wrap scrollable blocks.
 */
export function splitMarkdownHorizontalScrollBlocks(
  markdown: string,
): ReadonlyArray<MarkdownHorizontalScrollSegment> | null {
  if (
    !markdown.includes("|") &&
    !markdown.includes("```") &&
    !markdown.includes("~~~") &&
    !markdown.includes("$$") &&
    !INDENTED_CODE_BLOCK_RE.test(markdown)
  ) {
    return null;
  }

  const cached = horizontalScrollSegmentsCache.get(markdown);
  if (cached !== undefined) {
    horizontalScrollSegmentsCache.delete(markdown);
    horizontalScrollSegmentsCache.set(markdown, cached);
    return cached;
  }

  const root = parseMarkdownAstCached(markdown);
  let hasHorizontalScroll = false;
  const blocks: Array<{
    readonly kind: "prose" | "horizontal_scroll";
    readonly start: number;
    readonly end: number;
  }> = [];

  for (const child of root.children) {
    if (child.type === "definition") continue;
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start === undefined || end === undefined || end <= start) continue;
    const isScrollable = nodeHasHorizontalScrollBlock(child, markdown);
    if (isScrollable) hasHorizontalScroll = true;
    blocks.push({
      kind: isScrollable ? "horizontal_scroll" : "prose",
      start,
      end,
    });
  }

  let result: ReadonlyArray<MarkdownHorizontalScrollSegment> | null = null;
  if (hasHorizontalScroll && blocks.length > 0) {
    const replyDefinitions = markdown.includes("]:") ? markdownReferenceDefinitions(markdown) : [];
    const segments: MarkdownHorizontalScrollSegment[] = [];
    for (const block of blocks) {
      const prev = segments[segments.length - 1];
      if (prev && prev.kind === block.kind && prev.kind === "prose") {
        // Merge consecutive prose blocks into a single EnrichedMarkdownText chunk.
        const mergedEnd = block.end;
        const rawSlice = markdown.slice(prev.sourceOffset, mergedEnd).trim();
        segments[segments.length - 1] = {
          kind: "prose",
          markdown: withReferenceDefinitions(rawSlice, replyDefinitions),
          sourceOffset: prev.sourceOffset,
        };
      } else {
        const rawSlice = markdown.slice(block.start, block.end).trim();
        if (rawSlice.length > 0) {
          segments.push({
            kind: block.kind,
            markdown: withReferenceDefinitions(rawSlice, replyDefinitions),
            sourceOffset: block.start,
          });
        }
      }
    }
    result = segments.length > 0 ? segments : null;
  }

  horizontalScrollSegmentsCache.set(markdown, result);
  if (horizontalScrollSegmentsCache.size > NATIVE_MARKDOWN_CACHE_LIMIT) {
    const oldestKey = horizontalScrollSegmentsCache.keys().next().value;
    if (oldestKey !== undefined) horizontalScrollSegmentsCache.delete(oldestKey);
  }
  return result;
}

export const MOBILE_OVERSIZED_MARKDOWN_THRESHOLD = 6_000;
export const MOBILE_MARKDOWN_CHUNK_TARGET_CHARS = 4_000;
const MOBILE_MARKDOWN_HEADING_SPLIT_MIN_CHARS = 2_000;
const oversizedMarkdownChunksCache = new Map<string, ReadonlyArray<MobileMarkdownChunk> | null>();

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING_LINE_RE = /^ {0,3}#{1,6}[ \t]/;
const LIST_OR_QUOTE_OR_INDENT_RE = /^(?: {4,}|\t| {0,3}(?:>|[-+*][ \t]|\d{1,9}[.)][ \t]))/;
const TABLE_LINE_RE = /^ {0,3}\|/;

/**
 * Splits oversized Markdown at top-level blank lines outside code fences, tables,
 * and list/blockquote continuations so mobile views stay small and isolated.
 */
export function splitOversizedMarkdownForMobile(
  markdown: string,
  options?: {
    readonly thresholdChars?: number;
    readonly targetChars?: number;
  },
): ReadonlyArray<MobileMarkdownChunk> | null {
  const threshold = options?.thresholdChars ?? MOBILE_OVERSIZED_MARKDOWN_THRESHOLD;
  const target = options?.targetChars ?? MOBILE_MARKDOWN_CHUNK_TARGET_CHARS;
  if (markdown.length <= threshold) return null;

  const isDefaultOptions =
    threshold === MOBILE_OVERSIZED_MARKDOWN_THRESHOLD &&
    target === MOBILE_MARKDOWN_CHUNK_TARGET_CHARS;
  if (isDefaultOptions) {
    const cached = oversizedMarkdownChunksCache.get(markdown);
    if (cached !== undefined) {
      oversizedMarkdownChunksCache.delete(markdown);
      oversizedMarkdownChunksCache.set(markdown, cached);
      return cached;
    }
  }

  const lineStarts: number[] = [];
  const lines: string[] = [];
  let pos = 0;
  while (pos <= markdown.length) {
    const nl = markdown.indexOf("\n", pos);
    if (nl === -1) {
      lineStarts.push(pos);
      lines.push(markdown.slice(pos));
      break;
    }
    lineStarts.push(pos);
    lines.push(markdown.slice(pos, nl));
    pos = nl + 1;
  }

  // Track safe split offsets (character offset of the first non-blank line after a top-level blank line).
  const safeSplits: Array<{ readonly offset: number; readonly beforeHeading: boolean }> = [];
  let openFenceChar: string | null = null;
  let openFenceLen = 0;
  let sawBlankLine = false;
  let prevNonBlankWasTable = false;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();

    if (openFenceChar !== null) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch &&
        closeMatch[1]![0] === openFenceChar &&
        closeMatch[1]!.length >= openFenceLen
      ) {
        openFenceChar = null;
        openFenceLen = 0;
      }
      sawBlankLine = false;
      prevNonBlankWasTable = false;
      continue;
    }

    if (trimmed.length === 0) {
      sawBlankLine = true;
      continue;
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line);
    const isHeading = HEADING_LINE_RE.test(line);
    const isContinuation = LIST_OR_QUOTE_OR_INDENT_RE.test(line);
    const isTableLine = TABLE_LINE_RE.test(line);

    if (sawBlankLine && i > 0 && !isContinuation && !(prevNonBlankWasTable && isTableLine)) {
      safeSplits.push({ offset: lineStarts[i]!, beforeHeading: isHeading });
    }

    if (fenceOpen) {
      openFenceChar = fenceOpen[1]![0]!;
      openFenceLen = fenceOpen[1]!.length;
    }
    sawBlankLine = false;
    prevNonBlankWasTable = isTableLine;
  }

  if (safeSplits.length === 0) {
    if (isDefaultOptions) oversizedMarkdownChunksCache.set(markdown, null);
    return null;
  }

  const splitPoints: number[] = [];
  let chunkStart = 0;
  const headingMin = Math.min(MOBILE_MARKDOWN_HEADING_SPLIT_MIN_CHARS, Math.floor(target * 0.5));
  for (const candidate of safeSplits) {
    const chunkLen = candidate.offset - chunkStart;
    if (chunkLen >= target || (candidate.beforeHeading && chunkLen >= headingMin)) {
      splitPoints.push(candidate.offset);
      chunkStart = candidate.offset;
    }
  }

  if (splitPoints.length === 0) {
    if (isDefaultOptions) oversizedMarkdownChunksCache.set(markdown, null);
    return null;
  }

  const replyDefinitions = markdown.includes("]:") ? markdownReferenceDefinitions(markdown) : [];
  const chunks: MobileMarkdownChunk[] = [];
  let cursor = 0;
  for (const end of [...splitPoints, markdown.length]) {
    const slice = markdown.slice(cursor, end).trim();
    if (slice.length > 0) {
      chunks.push({
        markdown: withReferenceDefinitions(slice, replyDefinitions),
        sourceOffset: cursor,
      });
    }
    cursor = end;
  }

  const result = chunks.length > 1 ? chunks : null;
  if (isDefaultOptions) {
    oversizedMarkdownChunksCache.set(markdown, result);
    if (oversizedMarkdownChunksCache.size > NATIVE_MARKDOWN_CACHE_LIMIT) {
      const oldestKey = oversizedMarkdownChunksCache.keys().next().value;
      if (oldestKey !== undefined) oversizedMarkdownChunksCache.delete(oldestKey);
    }
  }
  return result;
}

const DIRECTION_MARK = { ltr: "‎", rtl: "‏" } as const;

function proseText(node: MarkdownNode): string {
  if (node.type === "text") return node.value;
  if (node.type === "inlineCode" || node.type === "code") return " ";
  if (!("children" in node)) return "";
  const text = node.children.map(proseText).join("");
  return node.type === "paragraph" || node.type === "heading" || node.type === "tableCell"
    ? ` ${text} `
    : text;
}

// The native renderer scans inline code too when it picks a paragraph's direction.
function renderedText(node: MarkdownNode): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (!("children" in node)) return "";
  return node.children.map(renderedText).join("");
}

// A mark inside `[label]` or `<url>` would break the reference or autolink.
function firstLeafOffset(node: MarkdownNode): number | undefined {
  if (
    !("children" in node) ||
    node.children.length === 0 ||
    node.type === "link" ||
    node.type === "linkReference"
  ) {
    return node.position?.start.offset;
  }
  return firstLeafOffset(node.children[0]!);
}

/**
 * The native renderer gives each paragraph the direction of its first letter, so an Arabic
 * line that opens with an English name renders left to right. Like the web's
 * `rehypeTextDirection`, each top-level block follows the majority of its words, and a
 * paragraph whose first letter disagrees gets a direction mark that the renderer reads first.
 */
export function markdownWithTextDirection(markdown: string): string {
  if (!hasRightToLeftLetter(markdown)) return markdown;
  const edits: MarkdownEdit[] = [];
  for (const block of parser.parse(markdown).children) {
    if (block.type === "code" || block.type === "html") continue;
    const direction = textDirection(proseText(block));
    if (!direction) continue;
    const mark = (node: MarkdownNode) => {
      if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") {
        const offset = firstLeafOffset(node);
        const first = renderedText(node).match(/\p{L}/u)?.[0];
        if (offset !== undefined && first && textDirection(first) !== direction) {
          edits.push({ start: offset, end: offset, content: DIRECTION_MARK[direction] });
        }
        return;
      }
      if ("children" in node) node.children.forEach(mark);
    };
    mark(block);
  }
  return applyMarkdownEdits(markdown, edits);
}
