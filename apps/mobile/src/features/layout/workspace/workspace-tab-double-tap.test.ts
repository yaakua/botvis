import { describe, expect, it } from "vite-plus/test";

import {
  WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS,
  createTabDoubleTapDetector,
  normalizeScrollToTopTab,
} from "./workspace-tab-double-tap";

describe("createTabDoubleTapDetector", () => {
  it("triggers on a second tap of the same tab within the double-tap window", () => {
    const detector = createTabDoubleTapDetector(350);

    expect(detector.recordTap("threads", 1_000)).toBe(false);
    expect(detector.recordTap("threads", 1_250)).toBe(true);
  });

  it("resets after triggering so a triple-tap does not fire twice", () => {
    const detector = createTabDoubleTapDetector(350);

    expect(detector.recordTap("bots", 1_000)).toBe(false);
    expect(detector.recordTap("bots", 1_180)).toBe(true);
    expect(detector.recordTap("bots", 1_300)).toBe(false);
    expect(detector.recordTap("bots", 1_450)).toBe(true);
  });

  it("does not trigger when the second tap exceeds the window or targets another tab", () => {
    const detector = createTabDoubleTapDetector(WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS);

    expect(detector.recordTap("threads", 1_000)).toBe(false);
    expect(detector.recordTap("threads", 1_000 + WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS + 1)).toBe(
      false,
    );
    expect(detector.recordTap("bots", 1_000 + WORKSPACE_TAB_DOUBLE_TAP_WINDOW_MS + 100)).toBe(
      false,
    );
  });

  it("normalizes projects and threads to the same bottom tab", () => {
    const detector = createTabDoubleTapDetector(350);

    expect(normalizeScrollToTopTab("projects")).toBe("threads");
    expect(detector.recordTap("projects", 1_000)).toBe(false);
    expect(detector.recordTap("threads", 1_200)).toBe(true);
  });
});
