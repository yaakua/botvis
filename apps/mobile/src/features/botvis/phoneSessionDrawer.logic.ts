/**
 * Pure worklet-compatible gesture conflict resolution and SWR caching policy
 * for the mobile phone sidebar drawer (`PhoneSessionDrawer`).
 */

/** Touch is outside any horizontally scrollable region. */
export const PHONE_DRAWER_LOCK_NONE = 0;
/**
 * Touch landed inside a horizontally scrollable container that can currently
 * scroll rightward (e.g. `scrollX > 1`) or explicitly owns horizontal drags
 * (e.g. horizontally overflowing WebView / zoomed image). Never open the drawer.
 */
export const PHONE_DRAWER_LOCK_BLOCK = 1;
/**
 * Touch landed inside a horizontally scrollable container that is at its far-left
 * edge (`scrollX <= 1`) or inside a native horizontal scroll block (Markdown table,
 * fenced code block, math block). Only allow opening the drawer when the user
 * starts an explicit left-edge gesture (`startX <= PHONE_DRAWER_EDGE_WIDTH`).
 */
export const PHONE_DRAWER_LOCK_EDGE_ONLY = 2;

export type PhoneDrawerLockMode =
  | typeof PHONE_DRAWER_LOCK_NONE
  | typeof PHONE_DRAWER_LOCK_BLOCK
  | typeof PHONE_DRAWER_LOCK_EDGE_ONLY;

export interface PhoneDrawerTouchClaim {
  readonly touchId: number;
  readonly absX: number;
  readonly absY: number;
  readonly mode: PhoneDrawerLockMode;
}

export const EMPTY_PHONE_DRAWER_TOUCH_CLAIM: PhoneDrawerTouchClaim = {
  touchId: -1,
  absX: 0,
  absY: 0,
  mode: PHONE_DRAWER_LOCK_NONE,
};

/**
 * Maximum distance from the left screen edge (in pt/dp) where a right-swipe
 * over a far-left horizontal scroll container is treated as an intentional
 * drawer edge gesture.
 */
export const PHONE_DRAWER_EDGE_WIDTH = 28;

/**
 * Pixel tolerance for considering a horizontal scroll container settled at its
 * far-left edge (`scrollX <= 1`).
 */
export const PHONE_DRAWER_LEFT_EDGE_SCROLL_TOLERANCE = 1;

/**
 * Minimum overflow (in pt/dp) required before a JS horizontal ScrollView counts
 * as horizontally scrollable.
 */
export const PHONE_DRAWER_SCROLL_OVERFLOW_TOLERANCE = 1;

/** Movement threshold (in pt/dp) beyond which a touch counts as a drag, not a long-press. */
export const LONG_PRESS_DRAG_SUPPRESS_DISTANCE = 10;

/** Returns true once pointer movement exceeds the drag threshold and must not open a long-press menu. */
export function shouldSuppressLongPressAfterDrag(dx: number, dy: number): boolean {
  "worklet";
  return dx * dx + dy * dy > LONG_PRESS_DRAG_SUPPRESS_DISTANCE * LONG_PRESS_DRAG_SUPPRESS_DISTANCE;
}

/** Default SWR stale window for silent background refresh on drawer open. */
export const PHONE_DRAWER_SWR_STALE_MS = 15_000;

/** Default delay (ms) after drawer open animation before triggering SWR refresh. */
export const PHONE_DRAWER_SWR_REFRESH_DELAY_MS = 220;

/** Vertical drag distance (in pt/dp) mapped to full pull-to-search progress (`1.0`). */
export const PULL_TO_SEARCH_DISTANCE = 92;

/** Progress threshold (`0..1`) at which releasing commits the search overlay open. */
export const PULL_TO_SEARCH_COMMIT_PROGRESS = 0.52;

/** Lower hysteresis threshold (`0..1`) for resetting pull-to-search haptic feedback. */
export const PULL_TO_SEARCH_HYSTERESIS_PROGRESS = 0.4;

/** Downward flick velocity (pt/s) that commits search open after a brief intentional pull. */
export const PULL_TO_SEARCH_COMMIT_VELOCITY = 420;

/** Upward flick velocity (pt/s) that cancels search even if pulled past commit progress. */
export const PULL_TO_SEARCH_CANCEL_VELOCITY = -260;

/** Upward drag distance (in pt/dp) on the Recent unread badge to clear all unread items. */
export const BADGE_DRAG_CLEAR_THRESHOLD = 38;

/** Lower hysteresis distance (in pt/dp) for resetting badge drag-clear haptic feedback. */
export const BADGE_DRAG_HYSTERESIS_THRESHOLD = 28;

/** Maximum upward visual travel (in pt/dp) while dragging the unread badge. */
export const BADGE_DRAG_MAX_OFFSET_Y = 84;

/** Upward flick velocity (pt/s) that commits unread clear after a short intentional pull. */
export const BADGE_DRAG_CLEAR_VELOCITY = -360;

/** Downward flick velocity (pt/s) that cancels unread clear even if dragged past threshold. */
export const BADGE_DRAG_CANCEL_VELOCITY = 220;

export type PhoneDrawerPanDecision = "activate" | "fail" | "wait";

/**
 * Computes the horizontal-scroll lock mode for a JS horizontal ScrollView
 * based on its measured content/viewport widths and current horizontal offset.
 */
export function resolveHorizontalScrollLockMode(input: {
  readonly contentWidth: number;
  readonly layoutWidth: number;
  readonly scrollX: number;
}): PhoneDrawerLockMode {
  "worklet";
  if (
    input.layoutWidth <= 0 ||
    input.contentWidth <= input.layoutWidth + PHONE_DRAWER_SCROLL_OVERFLOW_TOLERANCE
  ) {
    return PHONE_DRAWER_LOCK_NONE;
  }
  if (input.scrollX > PHONE_DRAWER_LEFT_EDGE_SCROLL_TOLERANCE) {
    return PHONE_DRAWER_LOCK_BLOCK;
  }
  return PHONE_DRAWER_LOCK_EDGE_ONLY;
}

/**
 * Returns the stricter of two lock modes when nested horizontal scroll guards
 * both observe the same `DOWN` touch (`BLOCK > EDGE_ONLY > NONE`).
 */
export function mergePhoneDrawerLockMode(
  current: PhoneDrawerLockMode,
  incoming: PhoneDrawerLockMode,
): PhoneDrawerLockMode {
  "worklet";
  if (current === PHONE_DRAWER_LOCK_BLOCK || incoming === PHONE_DRAWER_LOCK_BLOCK) {
    return PHONE_DRAWER_LOCK_BLOCK;
  }
  if (current === PHONE_DRAWER_LOCK_EDGE_ONLY || incoming === PHONE_DRAWER_LOCK_EDGE_ONLY) {
    return PHONE_DRAWER_LOCK_EDGE_ONLY;
  }
  return PHONE_DRAWER_LOCK_NONE;
}

/**
 * Checks whether a touch claim recorded by a child horizontal-scroll guard
 * matches the active pointer tracked by `PhoneSessionDrawer`.
 */
export function matchesPhoneDrawerTouchClaim(
  claim: PhoneDrawerTouchClaim,
  touchId: number,
  startX: number,
  startY: number,
): boolean {
  "worklet";
  if (claim.mode === PHONE_DRAWER_LOCK_NONE || claim.touchId !== touchId) {
    return false;
  }
  return Math.abs(claim.absX - startX) <= 2 && Math.abs(claim.absY - startY) <= 2;
}

/**
 * UI-thread activation decision for `PhoneSessionDrawer`'s manual pan gesture.
 * Yields immediately inside scrolled horizontal regions and mid-container tables/code.
 */
export function decidePhoneDrawerPanMove(input: {
  readonly isOpen: boolean;
  readonly startX: number;
  readonly dx: number;
  readonly dy: number;
  readonly lockMode: PhoneDrawerLockMode;
}): PhoneDrawerPanDecision {
  "worklet";
  const absDy = Math.abs(input.dy);

  if (input.isOpen) {
    if (input.lockMode === PHONE_DRAWER_LOCK_BLOCK) {
      return "fail";
    }
    if (absDy >= 18 || input.dx >= 10) {
      return "fail";
    }
    if (input.dx <= -10 && -input.dx > absDy * 1.15) {
      return "activate";
    }
    return "wait";
  }

  if (input.lockMode === PHONE_DRAWER_LOCK_BLOCK) {
    return "fail";
  }
  if (input.lockMode === PHONE_DRAWER_LOCK_EDGE_ONLY && input.startX > PHONE_DRAWER_EDGE_WIDTH) {
    return "fail";
  }
  if (absDy >= 18 || input.dx <= -10) {
    return "fail";
  }
  if (input.lockMode === PHONE_DRAWER_LOCK_EDGE_ONLY) {
    return input.dx >= 14 && input.dx > absDy * 1.25 ? "activate" : "wait";
  }
  return input.dx >= 10 && input.dx > absDy * 1.15 ? "activate" : "wait";
}

/**
 * Determines whether opening the phone sidebar drawer should trigger an SWR
 * silent background refresh. Keeps cached data visible immediately and skips
 * redundant network requests while the snapshot is still fresh.
 */
export function shouldTriggerDrawerSwrRefresh(input: {
  readonly lastRefreshAtMs: number;
  readonly nowMs: number;
  readonly staleMs?: number | undefined;
}): boolean {
  const staleMs = input.staleMs ?? PHONE_DRAWER_SWR_STALE_MS;
  if (input.lastRefreshAtMs <= 0) {
    return true;
  }
  return input.nowMs - input.lastRefreshAtMs >= staleMs;
}

/**
 * UI-thread activation decision for the phone sidebar pull-down-to-search gesture.
 * Activates only on an intentional downward pull while the active list is settled at top,
 * yielding immediately to upward scrolling and horizontal drawer-dismiss swipes.
 */
export function decidePullToSearchPanMove(input: {
  readonly allowed: boolean;
  readonly atTop: boolean;
  readonly dx: number;
  readonly dy: number;
}): PhoneDrawerPanDecision {
  "worklet";
  if (!input.allowed || !input.atTop) {
    return "fail";
  }
  const absDx = Math.abs(input.dx);
  if (input.dy <= -6) {
    return "fail";
  }
  if (absDx >= 10 && absDx > Math.max(0, input.dy) * 1.05) {
    return "fail";
  }
  if (input.dy >= 8 && input.dy > absDx * 1.25) {
    return "activate";
  }
  return "wait";
}

/** Maps downward pull offset (in pt/dp) to normalized `[0, 1]` morph progress. */
export function computePullToSearchProgress(dy: number): number {
  "worklet";
  if (dy <= 0) {
    return 0;
  }
  if (dy >= PULL_TO_SEARCH_DISTANCE) {
    return 1;
  }
  return dy / PULL_TO_SEARCH_DISTANCE;
}

/**
 * Decides on touch release whether an interactive pull-to-search drag should commit
 * open (and focus the keyboard) or spring back to the normal sidebar.
 */
export function shouldCommitPullToSearch(input: {
  readonly progress: number;
  readonly velocityY: number;
  readonly canceled: boolean;
}): boolean {
  "worklet";
  if (input.canceled) {
    return false;
  }
  if (input.velocityY <= PULL_TO_SEARCH_CANCEL_VELOCITY) {
    return false;
  }
  if (input.progress >= PULL_TO_SEARCH_COMMIT_PROGRESS) {
    return true;
  }
  return input.progress >= 0.16 && input.velocityY >= PULL_TO_SEARCH_COMMIT_VELOCITY;
}

/**
 * Returns true when upward drags on the phone sidebar's Recent tab should be
 * claimed by the unread-badge drag-to-clear gesture (blocking the parent
 * bottom-bar swipe-up-to-search gesture).
 */
export function canDragClearPhoneRecentBadge(input: {
  readonly hasBadge: boolean;
  readonly unreadCount: number;
}): boolean {
  return input.hasBadge && input.unreadCount > 0;
}

/**
 * Computes clamped visual translation and normalized clear progress `[0, 1]`
 * while dragging the bottom Recent unread badge upward.
 */
export function computeBadgeDragOffset(
  dx: number,
  dy: number,
): { readonly x: number; readonly y: number; readonly progress: number } {
  "worklet";
  const clampedX = Math.max(-28, Math.min(28, dx * 0.35));
  let y = dy;
  if (y > 6) {
    y = 6;
  } else if (y < -BADGE_DRAG_CLEAR_THRESHOLD) {
    const extra = -y - BADGE_DRAG_CLEAR_THRESHOLD;
    const damped = BADGE_DRAG_CLEAR_THRESHOLD + extra * 0.48;
    y = -Math.min(BADGE_DRAG_MAX_OFFSET_Y, damped);
  }
  const progress = Math.max(0, Math.min(1, -y / BADGE_DRAG_CLEAR_THRESHOLD));
  return { x: clampedX, y, progress };
}

/**
 * Decides on touch release whether dragging the bottom Recent unread badge upward
 * should mark all unread items as read or spring the badge back into place.
 */
export function shouldClearUnreadOnBadgeRelease(input: {
  readonly dy: number;
  readonly velocityY: number;
  readonly canceled: boolean;
}): boolean {
  "worklet";
  if (input.canceled) {
    return false;
  }
  if (input.velocityY >= BADGE_DRAG_CANCEL_VELOCITY) {
    return false;
  }
  const upwardDistance = -input.dy;
  if (upwardDistance >= BADGE_DRAG_CLEAR_THRESHOLD) {
    return true;
  }
  return upwardDistance >= 16 && input.velocityY <= BADGE_DRAG_CLEAR_VELOCITY;
}

export type PhoneDrawerTransitionSource = "js" | "ui";

export interface PhoneDrawerTransitionToken {
  readonly source: PhoneDrawerTransitionSource;
  readonly seq: number;
}

/**
 * Returns true when a UI-thread gesture transition observed at `seenJsEpoch`
 * has not been superseded by a newer JS-initiated `reveal()` or `close()`.
 */
export function isPhoneDrawerUiEventCurrent(seenJsEpoch: number, currentJsEpoch: number): boolean {
  return seenJsEpoch >= currentJsEpoch;
}

/**
 * Returns true only when a settled spring callback or fallback timer still owns
 * the drawer's latest active transition. Prevents stale close callbacks from
 * clobbering `open`/`active` after a newer `reveal()` or swipe-open.
 */
export function matchesPhoneDrawerTransition(
  active: PhoneDrawerTransitionToken | null,
  incoming: PhoneDrawerTransitionToken,
): boolean {
  return active !== null && active.source === incoming.source && active.seq === incoming.seq;
}

export const SWIPE_UP_SEARCH_THRESHOLD = 44;
export const SWIPE_UP_SEARCH_COMMIT_VELOCITY = -360;
export const SWIPE_UP_SEARCH_CANCEL_VELOCITY = 220;

/**
 * Decides on touch release whether an upward swipe on the bottom tab bar or
 * chat quick dock should open focused search.
 */
export function shouldCommitSwipeUpSearch(input: {
  readonly dy: number;
  readonly velocityY: number;
  readonly canceled: boolean;
}): boolean {
  "worklet";
  if (input.canceled) {
    return false;
  }
  if (input.velocityY >= SWIPE_UP_SEARCH_CANCEL_VELOCITY) {
    return false;
  }
  const upwardDistance = -input.dy;
  if (upwardDistance >= SWIPE_UP_SEARCH_THRESHOLD) {
    return true;
  }
  return upwardDistance >= 18 && input.velocityY <= SWIPE_UP_SEARCH_COMMIT_VELOCITY;
}
