import type { MouseEvent as ReactMouseEvent } from "react";

import { hastPlainTextDeep } from "./markdownHast.logic";

export const SANITIZED_FRAGMENT_PREFIX = "user-content-";

export const HEADING_IDS_FILE_DATA_KEY = "chatMarkdownHeadingIds";

interface RehypeHeadingIdsOptions {
  /** Precomputed document-order ids for headings with non-empty slugs in this block. */
  readonly headingIds?: ReadonlyArray<string> | undefined;
}

function decodeMarkdownFragmentId(href: string): string {
  const encodedId = href.slice(1);
  try {
    return decodeURIComponent(encodedId);
  } catch {
    return encodedId;
  }
}

function normalizeSanitizedFragmentId(id: string): string {
  let normalizedId = id;
  while (normalizedId.startsWith(SANITIZED_FRAGMENT_PREFIX)) {
    normalizedId = normalizedId.slice(SANITIZED_FRAGMENT_PREFIX.length);
  }
  return normalizedId;
}

function findMarkdownFragmentTarget(anchor: HTMLAnchorElement, href: string): HTMLElement | null {
  const decodedId = decodeMarkdownFragmentId(href);
  const normalizedId = normalizeSanitizedFragmentId(decodedId);
  const matchesFragment = (element: HTMLElement) =>
    element.id === decodedId || normalizeSanitizedFragmentId(element.id) === normalizedId;
  const markdownRoot = anchor.closest<HTMLElement>(".chat-markdown");
  if (markdownRoot) {
    const localTargets = Array.from(markdownRoot.querySelectorAll<HTMLElement>("[id]"));
    const localTarget = localTargets.find(matchesFragment);
    if (localTarget) return localTarget;
  }

  return (
    document.getElementById(decodedId) ??
    Array.from(document.querySelectorAll<HTMLElement>("[id]")).find(matchesFragment) ??
    null
  );
}

export function handleMarkdownFragmentClick(
  event: ReactMouseEvent<HTMLAnchorElement>,
  href: string,
) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  // Never let the browser follow the fragment or write it to the URL: desktop keeps
  // its route in the hash, so replacing the hash navigates away from the thread.
  event.preventDefault();
  findMarkdownFragmentTarget(event.currentTarget, href)?.scrollIntoView({ block: "start" });
}

type HeadingHastNode = {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HeadingHastNode[];
};

export function githubHeadingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

export function createHeadingIdAllocator(taken: Set<string> = new Set()) {
  const nextSuffix = new Map<string, number>();
  return {
    nextId(slug: string): string {
      let count = nextSuffix.get(slug) ?? 0;
      let id = `${SANITIZED_FRAGMENT_PREFIX}${slug}`;
      while (taken.has(id)) {
        count += 1;
        id = `${SANITIZED_FRAGMENT_PREFIX}${slug}-${count}`;
      }
      nextSuffix.set(slug, count);
      taken.add(id);
      return id;
    },
  };
}

/**
 * Like the sanitizer's ids, they carry the `user-content-` prefix so they cannot clobber app
 * element ids; fragment lookup strips it.
 */
export function rehypeHeadingIds(options?: RehypeHeadingIdsOptions) {
  return (tree: HeadingHastNode, file?: { data?: Record<string, unknown> }) => {
    const fileHeadingIds = file?.data?.[HEADING_IDS_FILE_DATA_KEY];
    const overrideIds =
      options?.headingIds ??
      (Array.isArray(fileHeadingIds) ? (fileHeadingIds as ReadonlyArray<string>) : undefined);
    const taken = new Set<string>();
    const collect = (node: HeadingHastNode) => {
      const id = node.properties?.id;
      if (typeof id === "string") taken.add(id);
      node.children?.forEach(collect);
    };
    collect(tree);
    const allocator = createHeadingIdAllocator(taken);
    let overrideIndex = 0;
    const visit = (node: HeadingHastNode) => {
      if (node.type === "element" && node.tagName && /^h[1-6]$/.test(node.tagName)) {
        const slug = githubHeadingSlug(hastPlainTextDeep(node));
        if (node.properties?.id === undefined && slug) {
          const overrideId = overrideIds?.[overrideIndex];
          overrideIndex += 1;
          const id = typeof overrideId === "string" ? overrideId : allocator.nextId(slug);
          taken.add(id);
          node.properties = { ...node.properties, id };
        }
        return;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}
