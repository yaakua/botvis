import { describe, expect, it } from "vite-plus/test";
import {
  EMPTY_PHONE_DRAWER_TOUCH_CLAIM,
  LONG_PRESS_DRAG_SUPPRESS_DISTANCE,
  PHONE_DRAWER_EDGE_WIDTH,
  PHONE_DRAWER_LOCK_BLOCK,
  PHONE_DRAWER_LOCK_EDGE_ONLY,
  PHONE_DRAWER_LOCK_NONE,
  PHONE_DRAWER_SWR_STALE_MS,
  decidePhoneDrawerPanMove,
  matchesPhoneDrawerTouchClaim,
  mergePhoneDrawerLockMode,
  resolveHorizontalScrollLockMode,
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
});
