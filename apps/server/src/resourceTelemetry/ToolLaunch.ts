import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  memoryPressure,
  type MemoryPressure,
  type MemorySample,
} from "@t3tools/shared/memoryPressure";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { shellCode } from "../utils/shellCode.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as HostResources from "./HostResources.ts";
import * as ResourceTelemetry from "./ResourceTelemetry.ts";

const MiB = 1024 ** 2;
const reservationMiB = { build: 1536, test: 1024, browser: 512 };
export type ToolKind = keyof typeof reservationMiB;

// Only explicit launch sites call this. Do not interpret arbitrary shell data or
// change an agent's environment, interactive terminal input or worker count.
export function heavyCommand(command: string, category?: string): ToolKind | null {
  if (category === "build" || category === "test") return category;
  for (const segment of shellCode(command).split(/[;&|\n]/)) {
    const line = segment
      .trim()
      .replace(/^(?:(?:env|exec|[A-Za-z_]\w*=\S+)\s+)+/, "")
      .replace(/^(?:\S*\/)?(?=[\w.-]+(?:\s|$))/, "");
    if (
      /^(?:xcodebuild|swift build|make|ninja|go build|cargo (?:build|check)|cmake --build|gradle|gradlew|mvn|docker (?:build|compose build)|tsc|tsgo|rustc)(?=\s|$)/i.test(
        line,
      )
    )
      return "build";
    if (
      /^(?:pytest|python3? -m pytest|cargo test|go test|swift test|node --test|vitest|playwright test|jest|cypress run)(?=\s|$)/i.test(
        line,
      )
    )
      return "test";
    const [runner, ...args] = line.split(/\s+/);
    if (!/^(?:npm|pnpm|yarn|bun|bunx|npx|vp|turbo|vite|next)$/i.test(runner ?? "")) continue;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (/^(?:--filter|--prefix|--workspace|-w|-C|--dir|--cwd)$/.test(arg)) {
        i++;
        continue;
      }
      if (arg.startsWith("-") || /^(?:run|exec|x|turbo|vite|next)$/.test(arg)) continue;
      if (/^(?:build|compile|typecheck|tsc|tsgo)(?=:|$)/i.test(arg)) return "build";
      if (/^(?:test|vitest|jest|playwright|e2e)(?=:|$)/i.test(arg)) return "test";
      break;
    }
  }
  return null;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  name: string;
  residentBytes: number;
}
export function parseProcessRows(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m)
      rows.push({
        pid: Number(m[1]),
        ppid: Number(m[2]),
        residentBytes: Number(m[3]) * 1024,
        name: m[4]!,
      });
  }
  return rows;
}

// A provider is a container, not a tool. Count each child subtree once, even
// for nested node workers and Chromium renderers. Never retain command lines.
export function toolTotals(rows: readonly ProcessRow[], serverPid: number) {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const seen = new Set([serverPid]);
  let total = 0,
    largest = 0,
    heavy = 0;
  for (const direct of children.get(serverPid) ?? []) {
    if (/^t3-resource-mon/.test(direct.name)) continue;
    const provider =
      /^(?:codex|claude|agy|gemini|antigravity|opencode|cursor-agent|grok)(?:[.-].*)?$/i.test(
        direct.name,
      );
    if (provider) seen.add(direct.pid);
    for (const root of provider ? (children.get(direct.pid) ?? []) : [direct]) {
      const stack = [root];
      let bytes = 0;
      while (stack.length) {
        const entry = stack.pop()!;
        if (seen.has(entry.pid)) continue;
        seen.add(entry.pid);
        bytes += entry.residentBytes;
        for (const child of children.get(entry.pid) ?? []) stack.push(child);
      }
      total += bytes;
      largest = Math.max(largest, bytes);
      if (bytes >= 512 * MiB) heavy++;
    }
  }
  return { total, largest, heavy };
}

export class ToolLaunch extends Context.Service<
  ToolLaunch,
  {
    readonly admit: (kind: ToolKind) => Effect.Effect<boolean>;
  }
>()("t3/resourceTelemetry/ToolLaunch") {}

interface Sample extends MemorySample {
  readonly tools: ReturnType<typeof toolTotals>;
  readonly kernelLevel: number;
}

export const makeGate = Effect.fn("ToolLaunch.gate")(function* (read: Effect.Effect<Sample>) {
  const lock = yield* Semaphore.make(1);
  let pressure: MemoryPressure = "normal";
  let recent: Array<{ time: number; bytes: number }> = [];
  const admit = (kind: ToolKind) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          let notified = false;
          while (true) {
            const sample = yield* read;
            const now = yield* Clock.currentTimeMillis;
            pressure = memoryPressure(sample, pressure);
            if (sample.kernelLevel >= 4) pressure = "critical";
            else if (sample.kernelLevel === 2 && pressure === "normal") pressure = "low";
            const { availableMemoryBytes: free, tools } = sample;
            const tight = pressure === "low" || (tools.heavy > 0 && free < 3 * 1024 * MiB);
            // Reserve only during startup. Thereafter the OS already accounts for the
            // process in available memory; subtracting the full RSS again double-counts it.
            recent = recent.filter((r) => now - r.time < (tight ? 10000 : 6000));
            const reserved = recent.reduce((sum, r) => sum + r.bytes, 0);
            const bytes = reservationMiB[kind] * MiB;
            if (
              pressure !== "critical" &&
              (!recent.length || (!tight && free >= reserved + bytes + 768 * MiB))
            ) {
              recent.push({ time: now, bytes });
              return true;
            }
            if (!notified) {
              yield* Effect.logInfo("Staggering heavy tool startup", {
                kind,
                pressure,
                availableMiB: Math.floor(free / MiB),
                heavyTrees: tools.heavy,
              });
              notified = true;
            }
            yield* Effect.sleep("1 second");
          }
        }),
      )
      .pipe(Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed(false) }));
  return { admit };
});

const rss = Metric.gauge("botvis_tool_subtree_resident_bytes");
const largest = Metric.gauge("botvis_largest_tool_subtree_resident_bytes");

export const layer = Layer.effect(
  ToolLaunch,
  Effect.gen(function* () {
    const host = yield* HostResources.HostResources;
    const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
    const platform = yield* HostProcess.Platform;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const system = (binary: string, args: string[]) =>
      spawner.string(ChildProcess.make(binary, args, { stdin: "ignore", stderr: "ignore" })).pipe(
        Effect.timeout("1 second"),
        Effect.orElseSucceed(() => ""),
      );
    const rows =
      platform === "darwin"
        ? system("/bin/ps", ["-axo", "pid=,ppid=,rss=,ucomm="]).pipe(Effect.map(parseProcessRows))
        : telemetry.refresh.pipe(
            Effect.timeout("1 second"),
            Effect.map((s) =>
              s.processes.map((p) => ({
                pid: p.identity.pid,
                ppid: p.ppid,
                name: p.name,
                residentBytes: p.residentBytes,
              })),
            ),
            Effect.orElseSucceed(() => []),
          );
    let previous = 0;
    const sampleTrees = yield* Effect.cachedWithTTL(
      rows.pipe(
        Effect.map((values) => toolTotals(values, process.pid)),
        Effect.tap((tools) =>
          Effect.gen(function* () {
            yield* Metric.update(rss, tools.total);
            yield* Metric.update(largest, tools.largest);
            const level = Math.floor(tools.largest / (1024 * MiB));
            if (level > previous)
              yield* Effect.logInfo("Heavy tool process tree", {
                largestMiB: Math.round(tools.largest / MiB),
                totalMiB: Math.round(tools.total / MiB),
                heavyTrees: tools.heavy,
              });
            previous = level;
          }),
        ),
      ),
      "5 seconds",
    );
    const kernel =
      platform === "darwin"
        ? system("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]).pipe(
            Effect.map(Number),
          )
        : Effect.succeed(0);
    const sample = yield* Effect.cachedWithTTL(
      Effect.all([host.read, sampleTrees, kernel], { concurrency: "unbounded" }).pipe(
        Effect.map(([memory, tools, kernelLevel]) => ({ ...memory, tools, kernelLevel })),
      ),
      "2 seconds",
    );
    const gate = yield* makeGate(sample);
    const turns = yield* (yield* PreviewAgentActivity.PreviewAgentActivity).changes;
    const active = new Set<string>();
    let watchUntil = 0;
    yield* Stream.fromSubscription(turns).pipe(
      Stream.runForEach((change) =>
        Effect.gen(function* () {
          if (change.active) active.add(change.threadId);
          else {
            active.delete(change.threadId);
            watchUntil = Math.max(watchUntil, (yield* Clock.currentTimeMillis) + 30000);
          }
        }),
      ),
      Effect.forkScoped,
    );
    // No process table walks on an idle server. Keep observing background
    // workers briefly after their parent returns.
    yield* Effect.gen(function* () {
      yield* Effect.sleep("10 seconds");
      const now = yield* Clock.currentTimeMillis;
      if (active.size || now < watchUntil) yield* sampleTrees;
    }).pipe(Effect.forever, Effect.forkScoped);
    return {
      admit: Effect.fn("ToolLaunch.admit")(function* (kind: ToolKind) {
        const ok = yield* gate.admit(kind);
        if (ok) watchUntil = (yield* Clock.currentTimeMillis) + 60000;
        return ok;
      }),
    };
  }),
);
