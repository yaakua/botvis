import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createIdleThreadPool, updateThreadMemoryBudget } from "./threadRetention.ts";

const GiB = 1024 ** 3;
const sample = (total: number, available: number) =>
  updateThreadMemoryBudget({
    totalMemoryBytes: total * GiB,
    availableMemoryBytes: available * GiB,
  });

describe("idle thread memory", () => {
  afterEach(() => {
    sample(16, 0.1);
    updateThreadMemoryBudget(null);
    vi.useRealTimers();
  });
  it("reports rendering pressure even when the device budget stays small", () => {
    expect(sample(4, 2)).toBe("normal");
    expect(sample(4, 0.4)).toBe("low");
    expect(sample(4, 0.55)).toBe("low");
    expect(sample(4, 0.1)).toBe("critical");
    expect(sample(4, 2)).toBe("normal");
  });
  it("shrinks existing caches, respects remounts and expires from the original idle time", () => {
    vi.useFakeTimers();
    const evicted: string[] = [];
    const pool = createIdleThreadPool<string>((key) => evicted.push(key));
    for (const key of ["a", "b", "c", "d", "e"]) pool.retain(key, { text: "hello" });
    pool.remove("a");
    vi.advanceTimersByTime(10_000);
    sample(8, 3);
    expect(evicted).toEqual(["b"]);
    sample(4, 2);
    expect(evicted).toEqual(["b", "c", "d"]);
    vi.advanceTimersByTime(5_000);
    expect(evicted).toEqual(["b", "c", "d", "e"]);
  });
  it("drops large idle entries, flushes on pressure and waits for recovery", () => {
    vi.useFakeTimers();
    const evicted: string[] = [];
    const pool = createIdleThreadPool<string>((key) => evicted.push(key));
    sample(4, 2);
    pool.retain("big", { nested: ["x".repeat(3 * 1024 ** 2)] });
    expect(evicted).toEqual(["big"]);
    pool.retain("warm", {});
    sample(8, 0.1);
    sample(8, 0.5);
    pool.retain("still-low", {});
    expect(evicted).toEqual(["big", "warm", "still-low"]);
    sample(8, 3);
    pool.retain("ok", {});
    expect(evicted).toHaveLength(3);
  });
});
