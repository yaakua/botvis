import { describe, expect, it } from "vite-plus/test";

import {
  clampProgress,
  computeNumberRollDirection,
  computeRelativeIndicatorRect,
  diffAnimatedNumberCharacters,
} from "./motion.logic";

describe("motion.logic", () => {
  it("computes roll direction for number changes", () => {
    expect(computeNumberRollDirection(2, 5)).toBe("up");
    expect(computeNumberRollDirection(16, 15)).toBe("down");
    expect(computeNumberRollDirection(4, 4)).toBeNull();
    expect(computeNumberRollDirection(Number.NaN, 1)).toBeNull();
  });

  it("diffs only changed digits aligned from the right place value", () => {
    const initial = diffAnimatedNumberCharacters(null, "16");
    expect(initial.every((part) => !part.changed)).toBe(true);

    const decremented = diffAnimatedNumberCharacters("16", "15");
    expect(decremented.map((part) => ({ char: part.char, changed: part.changed }))).toEqual([
      { char: "1", changed: false },
      { char: "5", changed: true },
    ]);

    const crossedTen = diffAnimatedNumberCharacters("9", "10");
    expect(crossedTen.map((part) => ({ char: part.char, changed: part.changed }))).toEqual([
      { char: "1", changed: true },
      { char: "0", changed: true },
    ]);

    const preservedPrefix = diffAnimatedNumberCharacters("+12", "+14");
    expect(preservedPrefix.map((part) => ({ char: part.char, changed: part.changed }))).toEqual([
      { char: "+", changed: false },
      { char: "1", changed: false },
      { char: "4", changed: true },
    ]);
  });

  it("clamps radial progress values to [0, 1]", () => {
    expect(clampProgress(-0.2)).toBe(0);
    expect(clampProgress(0.45)).toBe(0.45);
    expect(clampProgress(1.8)).toBe(1);
    expect(clampProgress(Number.NaN)).toBe(0);
  });

  it("computes sliding indicator geometry relative to container scroll and border", () => {
    expect(
      computeRelativeIndicatorRect(
        { left: 100, top: 20 },
        { left: 164, top: 23, width: 72, height: 24 },
        { scrollLeft: 12, scrollTop: 0 },
        { clientLeft: 1, clientTop: 1 },
      ),
    ).toEqual({
      left: 75,
      top: 2,
      width: 72,
      height: 24,
    });

    expect(
      computeRelativeIndicatorRect(
        { left: 0, top: 0 },
        { left: 0, top: 0, width: 0, height: 24 },
        { scrollLeft: 0, scrollTop: 0 },
        { clientLeft: 0, clientTop: 0 },
      ),
    ).toBeNull();
  });
});
