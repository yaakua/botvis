import { createContext } from "react";

/**
 * Notifies the enclosing EnrichedMarkdown host on Android that a custom block
 * slot child (e.g. a Markdown image after decoding its natural dimensions) has
 * changed height so Fabric invalidates its cached slot measurement instead of
 * overflowing into the following block.
 */
export const MarkdownBlockSlotLayoutContext = createContext<(() => void) | null>(null);
