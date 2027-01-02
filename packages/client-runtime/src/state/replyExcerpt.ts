export interface SearchMatchSnippet {
  readonly prefixEllipsis: boolean;
  readonly before: string;
  readonly match: string;
  readonly after: string;
}

export function normalizeReplyExcerptText(raw: string | null | undefined, maxChars = 1200): string {
  if (typeof raw !== "string") return "";
  let text = raw
    // Strip fenced code block markers while keeping their readable content inline.
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/`([^`\n]+)`/g, "$1")
    // Convert markdown links [label](url) to label.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Strip leading heading / quote / bullet noise.
    .replace(/^\s{0,3}(?:#{1,6}|>+)\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    // Strip emphasis markers.
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }
  return text;
}

export function clipSearchMatchSnippet(
  text: string,
  query: string,
  maxChars = 120,
): SearchMatchSnippet | null {
  const plain = normalizeReplyExcerptText(text);
  const term = query.trim();
  if (!plain || !term) return null;
  const index = plain.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0) return null;

  let start = 0;
  let prefixEllipsis = false;
  if (index > 18) {
    const roughStart = Math.max(0, index - 16);
    const boundary = Math.max(
      plain.lastIndexOf("。", index - 1),
      plain.lastIndexOf("？", index - 1),
      plain.lastIndexOf("！", index - 1),
      plain.lastIndexOf(". ", index - 1),
      plain.lastIndexOf("? ", index - 1),
      plain.lastIndexOf("! ", index - 1),
    );
    if (boundary >= roughStart) {
      start =
        boundary +
        (plain[boundary] === "." || plain[boundary] === "?" || plain[boundary] === "!" ? 2 : 1);
      prefixEllipsis = false;
    } else {
      start = roughStart;
      prefixEllipsis = start > 0;
    }
  }
  const end = Math.min(plain.length, Math.max(index + term.length + 24, start + maxChars));
  const suffixEllipsis = end < plain.length;
  return {
    prefixEllipsis,
    before: plain.slice(start, index),
    match: plain.slice(index, index + term.length),
    after: `${plain.slice(index + term.length, end)}${suffixEllipsis ? "…" : ""}`,
  };
}
