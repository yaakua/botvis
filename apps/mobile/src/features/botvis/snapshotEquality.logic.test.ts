import { describe, expect, it } from "vite-plus/test";

import { isJsonValueEqual } from "./snapshotEquality.logic";

describe("isJsonValueEqual", () => {
  it("matches identical primitives, nested arrays, and objects regardless of explicit undefined keys", () => {
    expect(isJsonValueEqual(null, null)).toBe(true);
    expect(isJsonValueEqual("abc", "abc")).toBe(true);
    expect(isJsonValueEqual(42, 42)).toBe(true);
    expect(
      isJsonValueEqual(
        { id: "b1", running: 1, tags: ["ops", "prod"], extra: undefined },
        { id: "b1", running: 1, tags: ["ops", "prod"] },
      ),
    ).toBe(true);
  });

  it("detects structural and value differences without stringifying", () => {
    expect(isJsonValueEqual({ id: "b1", running: 1 }, { id: "b1", running: 2 })).toBe(false);
    expect(isJsonValueEqual(["a", "b"], ["a", "b", "c"])).toBe(false);
    expect(isJsonValueEqual([], {})).toBe(false);
    expect(isJsonValueEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isJsonValueEqual({ a: 1, b: null }, { a: 1 })).toBe(false);
  });
});
