import type { ThreadFeedEntry } from "../../lib/threadActivity";

/**
 * Thresholds for yielding one frame before handing a heavy feed to LegendList
 * so header/back taps stay responsive without post-reveal index-0 prepends.
 */
export const INITIAL_TAIL_FEED_LIMIT = 8;
export const MIN_TAIL_FEED_LIMIT = 2;
export const MIN_HEAVY_TAIL_FEED_LIMIT = 1;
export const INITIAL_TAIL_WEIGHT_BUDGET = 6_000;
export const SINGLE_ENTRY_HEAVY_WEIGHT_THRESHOLD = 7_000;

export const THREAD_FEED_SETTLING_DRAW_DISTANCE = 150;
export const THREAD_FEED_ANDROID_DRAW_DISTANCE = 900;
export const THREAD_FEED_DEFAULT_DRAW_DISTANCE = 400;

export const EMPTY_STAGED_THREAD_FEED: ReadonlyArray<ThreadFeedEntry> = Object.freeze([]);

export type ThreadFeedHydrationStage = "yield" | "full";

export interface ThreadFeedHydrationState {
  readonly key: string;
  readonly stage: ThreadFeedHydrationStage;
  readonly mountedCount: number;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/**
 * Estimates relative JS + native layout cost of one feed entry so heavy Markdown/image
 * replies yield one animation frame before mounting.
 */
export function estimateThreadFeedEntryRenderWeight(entry: ThreadFeedEntry): number {
  switch (entry.type) {
    case "message": {
      const text = entry.message.text;
      let weight = Math.max(250, text.length);
      if (text.includes("![")) {
        weight += countOccurrences(text, "![") * 1_500;
      }
      const attachmentCount = entry.message.attachments?.length ?? 0;
      if (attachmentCount > 0) {
        weight += attachmentCount * 1_200;
      }
      if (text.includes("\n|")) {
        const tableLines = Math.min(countOccurrences(text, "\n|"), 40);
        weight += Math.max(800, tableLines * 180);
      }
      if (text.includes("```")) {
        weight += 800;
      }
      if (text.includes("](")) {
        const linkCount = Math.min(countOccurrences(text, "]("), 40);
        weight += linkCount * 100;
      }
      return weight;
    }
    case "sent-message": {
      const text = entry.text;
      let weight = Math.max(250, text.length);
      if (text.includes("![")) {
        weight += countOccurrences(text, "![") * 1_500;
      }
      return weight;
    }
    case "html-render":
    case "mcp-app":
      return 3_000;
    case "viewed-images":
      return Math.max(400, entry.paths.length * 1_200);
    default:
      return 200;
  }
}

/**
 * Computes how many newest feed rows fit within the initial viewport render budget.
 */
export function computeInitialTailFeedLimit(feed: ReadonlyArray<ThreadFeedEntry>): number {
  if (feed.length === 0) return 0;
  const newestWeight = estimateThreadFeedEntryRenderWeight(feed[feed.length - 1]!);
  const maxRows = Math.min(feed.length, INITIAL_TAIL_FEED_LIMIT);
  const minRows = Math.min(
    feed.length,
    newestWeight >= SINGLE_ENTRY_HEAVY_WEIGHT_THRESHOLD
      ? MIN_HEAVY_TAIL_FEED_LIMIT
      : MIN_TAIL_FEED_LIMIT,
  );
  let count = 0;
  let weight = 0;
  for (let index = feed.length - 1; index >= 0 && count < maxRows; index -= 1) {
    const entryWeight = estimateThreadFeedEntryRenderWeight(feed[index]!);
    if (count >= minRows && weight + entryWeight > INITIAL_TAIL_WEIGHT_BUDGET) {
      break;
    }
    weight += entryWeight;
    count += 1;
  }
  return Math.max(minRows, count);
}

export function resolveInitialFeedHydrationState(input: {
  readonly key: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationState {
  if (input.feed.length === 0) {
    return { key: input.key, stage: "full", mountedCount: 0 };
  }
  const tailLimit = computeInitialTailFeedLimit(input.feed);
  if (!input.hasJumpTarget && tailLimit >= input.feed.length) {
    return { key: input.key, stage: "full", mountedCount: input.feed.length };
  }
  return { key: input.key, stage: "yield", mountedCount: 0 };
}

/**
 * Transitions directly from the 1-frame yield to the full virtualized feed;
 * post-reveal index-0 tail prepends fight Android MVCP + maintainScrollAtEnd.
 */
export function resolveStateAfterYield(input: {
  readonly key: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
}): ThreadFeedHydrationState {
  return { key: input.key, stage: "full", mountedCount: input.feed.length };
}

export function stepThreadFeedHydrationState(
  current: ThreadFeedHydrationState | null,
  input: {
    readonly key: string;
    readonly feed: ReadonlyArray<ThreadFeedEntry>;
    readonly hasJumpTarget: boolean;
  },
): ThreadFeedHydrationState {
  if (current === null || current.key !== input.key) {
    return resolveInitialFeedHydrationState(input);
  }
  // Cold-opened threads render once with an empty feed before the snapshot arrives;
  // stage that first populated snapshot instead of mounting all rows synchronously.
  if (current.stage === "full" && current.mountedCount === 0 && input.feed.length > 0) {
    return resolveInitialFeedHydrationState(input);
  }
  return current;
}

export function sliceStagedThreadFeed(
  feed: ReadonlyArray<ThreadFeedEntry>,
  state: Pick<ThreadFeedHydrationState, "stage" | "mountedCount">,
): ReadonlyArray<ThreadFeedEntry> {
  if (state.stage === "yield") {
    return EMPTY_STAGED_THREAD_FEED;
  }
  return feed;
}

export function isStagedFeedPending(feedLength: number, stage: ThreadFeedHydrationStage): boolean {
  return feedLength > 0 && stage === "yield";
}

/**
 * Keeps Android's post-settle drawDistance large enough so keyboard open/close
 * (~300dp) and small scrolls do not unmount and remount adjacent async-measured
 * EnrichedMarkdown rows right behind the viewport.
 */
export function resolveThreadFeedDrawDistance(input: {
  readonly settling: boolean;
  readonly platform: string;
}): number {
  if (input.settling) {
    return THREAD_FEED_SETTLING_DRAW_DISTANCE;
  }
  return input.platform === "android"
    ? THREAD_FEED_ANDROID_DRAW_DISTANCE
    : THREAD_FEED_DEFAULT_DRAW_DISTANCE;
}

/**
 * Rounds and epsilon-guards composer overlay heights before pushing them into
 * the shared inset value so sub-pixel Android density jitter never retriggers
 * KeyboardChatScrollView extra-padding scroll corrections.
 */
export function resolveComposerOverlayInsetHeight(current: number, measuredHeight: number): number {
  if (!Number.isFinite(measuredHeight) || measuredHeight < 0) {
    return current;
  }
  const rounded = Math.round(measuredHeight);
  return Math.abs(rounded - current) <= 1 ? current : rounded;
}

/**
 * Android can lose IME hide callbacks across backgrounding, so quarantine
 * sticky translation on resume only when a keyboard is still reported visible
 * or non-zero without an owned focused input.
 */
export function shouldQuarantineAndroidResumeKeyboard(input: {
  readonly ownedInputFocused: boolean;
  readonly keyboardVisible: boolean;
  readonly liveKeyboardHeight: number;
}): boolean {
  return !input.ownedInputFocused && (input.keyboardVisible || input.liveKeyboardHeight > 0);
}

/**
 * Skips LegendList's opacity-0 initial scroll settling for ready empty threads and single
 * newly-sent user messages so first messages paint immediately instead of flashing hidden.
 */
export function shouldBypassInitialFeedSettling(input: {
  readonly contentPresentationKind: "ready" | "loading" | "unavailable";
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasJumpTarget: boolean;
  readonly hasMoreHistory: boolean;
}): boolean {
  if (input.contentPresentationKind !== "ready" || input.hasJumpTarget || input.hasMoreHistory) {
    return false;
  }
  if (input.feed.length === 0) {
    return true;
  }
  if (input.feed.length === 1) {
    const only = input.feed[0];
    return only?.type === "message" && only.message.role === "user";
  }
  return false;
}
