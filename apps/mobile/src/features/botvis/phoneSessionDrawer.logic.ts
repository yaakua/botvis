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
