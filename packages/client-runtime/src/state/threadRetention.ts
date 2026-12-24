// @effect-diagnostics globalTimers:off globalDate:off - Shared React subscriptions and atom finalizers run outside the Effect runtime.
import {
  memoryPressure,
  type MemoryPressure,
  type MemorySample,
} from "@t3tools/shared/memoryPressure";

export const THREAD_SNAPSHOT_IDLE_TTL_MS = 90_000;
const MiB = 1024 ** 2;
const normal = { count: 8, ttl: THREAD_SNAPSHOT_IDLE_TTL_MS, bytes: 24 * MiB };
const medium = { count: 3, ttl: 30_000, bytes: 8 * MiB };
const small = { count: 1, ttl: 15_000, bytes: 2 * MiB };
const critical = { count: 0, ttl: 0, bytes: 0 };

let budget = normal;
let pressure: MemoryPressure = "normal";
const activePools = new Set<() => void>();

/** Only the desktop's local host drives UI retention. Each pool has its own byte budget. */
export function updateThreadMemoryBudget(sample: MemorySample | null) {
  pressure = sample ? memoryPressure(sample, pressure) : "normal";
  const total = sample && sample.totalMemoryBytes > 0 ? sample.totalMemoryBytes : Infinity;
  const next =
    pressure === "critical"
      ? critical
      : pressure === "low" || total <= 4096 * MiB
        ? small
        : total <= 8192 * MiB
          ? medium
          : normal;
  if (next === budget) return pressure;
  budget = next;
  for (const trim of activePools) trim();
  return pressure;
}

// Estimate on unmount only. Avoid serializing a second copy of large tool results.
// Count shared records once and reject pathological graphs instead of blocking the UI.
function retainedBytes(value: unknown, limit: number) {
  let bytes = 0;
  const seen = new WeakSet<object>();
  function visit(item: unknown, depth: number) {
    if (typeof item === "string") {
      bytes += 16 + item.length * 2;
      return;
    }
    if (!item || typeof item !== "object") {
      bytes += 8;
      return;
    }
    if (seen.has(item)) return;
    if (depth > 48) {
      bytes = limit + 1;
      return;
    }
    seen.add(item);
    bytes += 32;
    for (const key in item) {
      if (!Object.hasOwn(item, key)) continue;
      bytes += 16;
      visit((item as Record<string, unknown>)[key], depth + 1);
      if (bytes > limit) return;
    }
  }
  visit(value, 0);
  return bytes;
}

/** remove() detaches a remounted entry without evicting its data. Only nonempty pools are observed. */
export function createIdleThreadPool<K>(evict: (key: K) => void) {
  const idle = new Map<K, { since: number; bytes: number }>();
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function remove(key: K) {
    const entry = idle.get(key);
    if (!entry) return;
    bytes -= entry.bytes;
    idle.delete(key);
    if (!idle.size) {
      activePools.delete(trim);
      clearTimeout(timer);
      timer = undefined;
    }
  }
  function trim() {
    clearTimeout(timer);
    timer = undefined;
    const now = Date.now();
    for (const [key, entry] of idle) {
      const delay = Math.min(budget.ttl, entry.since + budget.ttl - now);
      if (delay > 0 && idle.size <= budget.count && bytes <= budget.bytes) {
        timer = setTimeout(trim, delay);
        break;
      }
      remove(key);
      evict(key);
    }
  }
  function retain(key: K, value: unknown) {
    remove(key);
    const size = budget.count === 0 ? Infinity : retainedBytes(value, budget.bytes);
    if (size > budget.bytes) {
      evict(key);
      return;
    }
    idle.set(key, { since: Date.now(), bytes: size });
    bytes += size;
    activePools.add(trim);
    trim();
  }
  return { remove, retain };
}
