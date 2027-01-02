import { describe, expect, it } from "vite-plus/test";
import {
  BADGE_DRAG_CANCEL_VELOCITY,
  BADGE_DRAG_CLEAR_THRESHOLD,
  BADGE_DRAG_CLEAR_VELOCITY,
  BADGE_DRAG_MAX_OFFSET_Y,
  EMPTY_PHONE_DRAWER_TOUCH_CLAIM,
  LONG_PRESS_DRAG_SUPPRESS_DISTANCE,
  PHONE_DRAWER_EDGE_WIDTH,
  PHONE_DRAWER_LOCK_BLOCK,
  PHONE_DRAWER_LOCK_EDGE_ONLY,
  PHONE_DRAWER_LOCK_NONE,
  PHONE_DRAWER_SWR_STALE_MS,
  PULL_TO_SEARCH_CANCEL_VELOCITY,
  PULL_TO_SEARCH_COMMIT_PROGRESS,
  PULL_TO_SEARCH_COMMIT_VELOCITY,
  PULL_TO_SEARCH_DISTANCE,
  computeBadgeDragOffset,
  canDragClearPhoneRecentBadge,
  computePullToSearchProgress,
  decidePhoneDrawerPanMove,
  decidePullToSearchPanMove,
  isPhoneDrawerUiEventCurrent,
  matchesPhoneDrawerTouchClaim,
  matchesPhoneDrawerTransition,
  mergePhoneDrawerLockMode,
  resolveHorizontalScrollLockMode,
  shouldClearUnreadOnBadgeRelease,
  shouldCommitPullToSearch,
  shouldCommitSwipeUpSearch,
  SWIPE_UP_SEARCH_CANCEL_VELOCITY,
  SWIPE_UP_SEARCH_COMMIT_VELOCITY,
  SWIPE_UP_SEARCH_THRESHOLD,
  shouldSuppressLongPressAfterDrag,
  shouldTriggerDrawerSwrRefresh,
} from "./phoneSessionDrawer.logic";

describe("phoneSessionDrawer.logic", () => {
  describe("resolveHorizontalScrollLockMode", () => {
    it("returns NONE when content fits within the viewport", () => {
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 300, layoutWidth: 320, scrollX: 0 }),
      ).toBe(PHONE_DRAWER_LOCK_NONE);
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 321, layoutWidth: 320, scrollX: 0 }),
      ).toBe(PHONE_DRAWER_LOCK_NONE);
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 600, layoutWidth: 0, scrollX: 50 }),
      ).toBe(PHONE_DRAWER_LOCK_NONE);
    });

    it("returns EDGE_ONLY when overflowing container is settled at the far left", () => {
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 640, layoutWidth: 320, scrollX: 0 }),
      ).toBe(PHONE_DRAWER_LOCK_EDGE_ONLY);
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 640, layoutWidth: 320, scrollX: 0.5 }),
      ).toBe(PHONE_DRAWER_LOCK_EDGE_ONLY);
    });

    it("returns BLOCK when overflowing container is scrolled right", () => {
      expect(
        resolveHorizontalScrollLockMode({ contentWidth: 640, layoutWidth: 320, scrollX: 40 }),
      ).toBe(PHONE_DRAWER_LOCK_BLOCK);
    });
  });

  describe("mergePhoneDrawerLockMode", () => {
    it("prefers stricter lock modes (BLOCK > EDGE_ONLY > NONE)", () => {
      expect(mergePhoneDrawerLockMode(PHONE_DRAWER_LOCK_NONE, PHONE_DRAWER_LOCK_EDGE_ONLY)).toBe(
        PHONE_DRAWER_LOCK_EDGE_ONLY,
      );
      expect(mergePhoneDrawerLockMode(PHONE_DRAWER_LOCK_EDGE_ONLY, PHONE_DRAWER_LOCK_BLOCK)).toBe(
        PHONE_DRAWER_LOCK_BLOCK,
      );
      expect(mergePhoneDrawerLockMode(PHONE_DRAWER_LOCK_BLOCK, PHONE_DRAWER_LOCK_EDGE_ONLY)).toBe(
        PHONE_DRAWER_LOCK_BLOCK,
      );
      expect(mergePhoneDrawerLockMode(PHONE_DRAWER_LOCK_NONE, PHONE_DRAWER_LOCK_NONE)).toBe(
        PHONE_DRAWER_LOCK_NONE,
      );
    });
  });

  describe("matchesPhoneDrawerTouchClaim", () => {
    it("matches only the same touch id and starting position within tolerance", () => {
      const claim = {
        touchId: 7,
        absX: 120,
        absY: 340,
        mode: PHONE_DRAWER_LOCK_EDGE_ONLY,
      } as const;
      expect(matchesPhoneDrawerTouchClaim(claim, 7, 121.5, 338.5)).toBe(true);
      expect(matchesPhoneDrawerTouchClaim(claim, 8, 120, 340)).toBe(false);
      expect(matchesPhoneDrawerTouchClaim(claim, 7, 130, 340)).toBe(false);
      expect(matchesPhoneDrawerTouchClaim(EMPTY_PHONE_DRAWER_TOUCH_CLAIM, -1, 0, 0)).toBe(false);
    });
  });

  describe("decidePhoneDrawerPanMove", () => {
    it("opens from anywhere on non-scrollable prose when swiping right", () => {
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 180,
          dx: 16,
          dy: 3,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("activate");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 180,
          dx: 8,
          dy: 2,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("wait");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 180,
          dx: -12,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("fail");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 180,
          dx: 6,
          dy: 20,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("fail");
    });

    it("never activates when horizontal container is scrolled (LOCK_BLOCK)", () => {
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 10,
          dx: 30,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_BLOCK,
        }),
      ).toBe("fail");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 180,
          dx: 40,
          dy: 1,
          lockMode: PHONE_DRAWER_LOCK_BLOCK,
        }),
      ).toBe("fail");
    });

    it("rejects mid-container right-swipes over tables/code blocks (LOCK_EDGE_ONLY)", () => {
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: PHONE_DRAWER_EDGE_WIDTH + 12,
          dx: 36,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_EDGE_ONLY,
        }),
      ).toBe("fail");
    });

    it("allows explicit left-edge right-swipes when container is at far left (LOCK_EDGE_ONLY)", () => {
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: PHONE_DRAWER_EDGE_WIDTH,
          dx: 16,
          dy: 2,
          lockMode: PHONE_DRAWER_LOCK_EDGE_ONLY,
        }),
      ).toBe("activate");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 12,
          dx: 10,
          dy: 1,
          lockMode: PHONE_DRAWER_LOCK_EDGE_ONLY,
        }),
      ).toBe("wait");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 12,
          dx: 15,
          dy: 14,
          lockMode: PHONE_DRAWER_LOCK_EDGE_ONLY,
        }),
      ).toBe("wait");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: false,
          startX: 12,
          dx: -12,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_EDGE_ONLY,
        }),
      ).toBe("fail");
    });

    it("dismisses an open drawer on left swipe and ignores right/vertical drags", () => {
      expect(
        decidePhoneDrawerPanMove({
          isOpen: true,
          startX: 240,
          dx: -14,
          dy: 2,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("activate");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: true,
          startX: 240,
          dx: 12,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("fail");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: true,
          startX: 240,
          dx: -4,
          dy: 20,
          lockMode: PHONE_DRAWER_LOCK_NONE,
        }),
      ).toBe("fail");
      expect(
        decidePhoneDrawerPanMove({
          isOpen: true,
          startX: 240,
          dx: -20,
          dy: 0,
          lockMode: PHONE_DRAWER_LOCK_BLOCK,
        }),
      ).toBe("fail");
    });
  });

  describe("shouldTriggerDrawerSwrRefresh", () => {
    it("refreshes on cold open and once the SWR stale window has elapsed", () => {
      expect(shouldTriggerDrawerSwrRefresh({ lastRefreshAtMs: 0, nowMs: 1_000 })).toBe(true);
      expect(
        shouldTriggerDrawerSwrRefresh({
          lastRefreshAtMs: 10_000,
          nowMs: 10_000 + PHONE_DRAWER_SWR_STALE_MS - 1,
        }),
      ).toBe(false);
      expect(
        shouldTriggerDrawerSwrRefresh({
          lastRefreshAtMs: 10_000,
          nowMs: 10_000 + PHONE_DRAWER_SWR_STALE_MS,
        }),
      ).toBe(true);
    });
  });

  describe("shouldSuppressLongPressAfterDrag", () => {
    it("allows stationary long-presses and suppresses drags beyond threshold", () => {
      expect(shouldSuppressLongPressAfterDrag(0, 0)).toBe(false);
      expect(shouldSuppressLongPressAfterDrag(LONG_PRESS_DRAG_SUPPRESS_DISTANCE, 0)).toBe(false);
      expect(shouldSuppressLongPressAfterDrag(6, 7)).toBe(false);
      expect(shouldSuppressLongPressAfterDrag(LONG_PRESS_DRAG_SUPPRESS_DISTANCE + 1, 0)).toBe(true);
      expect(shouldSuppressLongPressAfterDrag(8, 8)).toBe(true);
    });
  });

  describe("pull-to-search gesture helpers", () => {
    it("activates only on downward pull at top and yields to scroll or horizontal swipe", () => {
      expect(decidePullToSearchPanMove({ allowed: false, atTop: true, dx: 0, dy: 20 })).toBe(
        "fail",
      );
      expect(decidePullToSearchPanMove({ allowed: true, atTop: false, dx: 0, dy: 20 })).toBe(
        "fail",
      );
      expect(decidePullToSearchPanMove({ allowed: true, atTop: true, dx: 0, dy: -6 })).toBe("fail");
      expect(decidePullToSearchPanMove({ allowed: true, atTop: true, dx: -12, dy: 4 })).toBe(
        "fail",
      );
      expect(decidePullToSearchPanMove({ allowed: true, atTop: true, dx: 2, dy: 5 })).toBe("wait");
      expect(decidePullToSearchPanMove({ allowed: true, atTop: true, dx: 2, dy: 10 })).toBe(
        "activate",
      );
    });

    it("clamps pull progress cleanly between 0 and 1", () => {
      expect(computePullToSearchProgress(-12)).toBe(0);
      expect(computePullToSearchProgress(0)).toBe(0);
      expect(computePullToSearchProgress(PULL_TO_SEARCH_DISTANCE / 2)).toBeCloseTo(0.5);
      expect(computePullToSearchProgress(PULL_TO_SEARCH_DISTANCE * 2)).toBe(1);
    });

    it("commits past threshold or on downward flick and cancels when flicked back up", () => {
      expect(
        shouldCommitPullToSearch({
          progress: PULL_TO_SEARCH_COMMIT_PROGRESS,
          velocityY: 0,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldCommitPullToSearch({
          progress: 0.25,
          velocityY: PULL_TO_SEARCH_COMMIT_VELOCITY,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldCommitPullToSearch({
          progress: 0.8,
          velocityY: PULL_TO_SEARCH_CANCEL_VELOCITY,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldCommitPullToSearch({
          progress: 0.3,
          velocityY: 120,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldCommitPullToSearch({
          progress: 0.9,
          velocityY: 500,
          canceled: true,
        }),
      ).toBe(false);
    });
  });

  describe("badge drag-to-clear helpers", () => {
    it("claims upward drag only when the Recent badge includes unread items", () => {
      expect(canDragClearPhoneRecentBadge({ hasBadge: true, unreadCount: 3 })).toBe(true);
      expect(canDragClearPhoneRecentBadge({ hasBadge: true, unreadCount: 0 })).toBe(false);
      expect(canDragClearPhoneRecentBadge({ hasBadge: false, unreadCount: 2 })).toBe(false);
      expect(canDragClearPhoneRecentBadge({ hasBadge: false, unreadCount: 0 })).toBe(false);
    });

    it("tracks upward badge drag with soft resistance past threshold and clamps horizontal travel", () => {
      expect(computeBadgeDragOffset(0, 0)).toEqual({ x: 0, y: 0, progress: 0 });
      expect(computeBadgeDragOffset(200, 20)).toEqual({ x: 28, y: 6, progress: 0 });

      const halfway = computeBadgeDragOffset(-20, -(BADGE_DRAG_CLEAR_THRESHOLD / 2));
      expect(halfway.x).toBeCloseTo(-7);
      expect(halfway.y).toBeCloseTo(-(BADGE_DRAG_CLEAR_THRESHOLD / 2));
      expect(halfway.progress).toBeCloseTo(0.5);

      const farUp = computeBadgeDragOffset(0, -400);
      expect(farUp.y).toBe(-BADGE_DRAG_MAX_OFFSET_Y);
      expect(farUp.progress).toBe(1);
    });

    it("clears unread on upward release past threshold or flick and cancels on downward flick", () => {
      expect(
        shouldClearUnreadOnBadgeRelease({
          dy: -BADGE_DRAG_CLEAR_THRESHOLD,
          velocityY: 0,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldClearUnreadOnBadgeRelease({
          dy: -20,
          velocityY: BADGE_DRAG_CLEAR_VELOCITY,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldClearUnreadOnBadgeRelease({
          dy: -55,
          velocityY: BADGE_DRAG_CANCEL_VELOCITY,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldClearUnreadOnBadgeRelease({
          dy: -24,
          velocityY: -80,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldClearUnreadOnBadgeRelease({
          dy: -60,
          velocityY: -500,
          canceled: true,
        }),
      ).toBe(false);
    });
  });

  describe("swipe-up-to-search helper", () => {
    it("commits search on upward release past threshold or fast flick and ignores canceled/downward releases", () => {
      expect(
        shouldCommitSwipeUpSearch({
          dy: -SWIPE_UP_SEARCH_THRESHOLD,
          velocityY: 0,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldCommitSwipeUpSearch({
          dy: -20,
          velocityY: SWIPE_UP_SEARCH_COMMIT_VELOCITY,
          canceled: false,
        }),
      ).toBe(true);
      expect(
        shouldCommitSwipeUpSearch({
          dy: -60,
          velocityY: SWIPE_UP_SEARCH_CANCEL_VELOCITY,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldCommitSwipeUpSearch({
          dy: -28,
          velocityY: -80,
          canceled: false,
        }),
      ).toBe(false);
      expect(
        shouldCommitSwipeUpSearch({
          dy: -64,
          velocityY: -500,
          canceled: true,
        }),
      ).toBe(false);
    });
  });

  describe("drawer transition guards", () => {
    it("rejects stale spring/timer completions superseded by a newer reveal or swipe", () => {
      const staleClose = { source: "js", seq: 1 } as const;
      const newerReveal = { source: "js", seq: 2 } as const;
      const newerSwipe = { source: "ui", seq: 1 } as const;

      expect(matchesPhoneDrawerTransition(null, staleClose)).toBe(false);
      expect(matchesPhoneDrawerTransition(staleClose, staleClose)).toBe(true);
      expect(matchesPhoneDrawerTransition(newerReveal, staleClose)).toBe(false);
      expect(matchesPhoneDrawerTransition(newerSwipe, newerReveal)).toBe(false);
      expect(matchesPhoneDrawerTransition(newerSwipe, { source: "ui", seq: 1 })).toBe(true);
      expect(matchesPhoneDrawerTransition(newerSwipe, { source: "ui", seq: 2 })).toBe(false);
    });

    it("drops queued UI gesture transitions superseded by a newer JS reveal or close", () => {
      expect(isPhoneDrawerUiEventCurrent(0, 0)).toBe(true);
      expect(isPhoneDrawerUiEventCurrent(2, 2)).toBe(true);
      expect(isPhoneDrawerUiEventCurrent(1, 2)).toBe(false);
    });
  });
});
