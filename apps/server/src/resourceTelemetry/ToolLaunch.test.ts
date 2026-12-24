import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as HostResources from "./HostResources.ts";
import * as ResourceTelemetry from "./ResourceTelemetry.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ToolLaunch from "./ToolLaunch.ts";

const { heavyCommand, makeGate, parseProcessRows, toolTotals } = ToolLaunch;

const MiB = 1024 ** 2;
const sample = (availableMiB: number, kernelLevel = 0, heavy = 0) => ({
  availableMemoryBytes: availableMiB * MiB,
  totalMemoryBytes: 16 * 1024 * MiB,
  tools: { total: heavy * 512 * MiB, largest: heavy ? 512 * MiB : 0, heavy },
  kernelLevel,
});

describe("heavy tool starts", () => {
  it("recognizes build and test launchers without treating quoted text as a launch", () => {
    assert.equal(heavyCommand("cd app && CI=1 /opt/bin/pnpm --filter web run build:prod"), "build");
    assert.equal(heavyCommand("echo ok; npx playwright test"), "test");
    assert.equal(heavyCommand("vp test run packages"), "test");
    assert.equal(heavyCommand("./ci.sh", "build"), "build");
    assert.equal(heavyCommand("git status && git diff"), null);
    assert.equal(heavyCommand("echo 'notes; npm run build'"), null);
    assert.equal(heavyCommand("cat <<'EOF'\ncargo build\nEOF"), null);
    assert.equal(heavyCommand("make-believe"), null);
    assert.equal(heavyCommand("node -e 'console.log(1)'"), null);
  });

  it("sums nested worker RSS once, excluding provider parents, the monitor and unrelated processes", () => {
    const rows = parseProcessRows(`
       1  0  23456 node
       2  1  123456 codex
       3  2  1024 zsh
       4  3  524288 node
       5  2  2048 git
       6  1  4096 chrome
       7  6  8192 Renderer Helper
       8  1  50000 t3-resource-mon
       9  0  600000 node
       invalid
    `);
    assert.deepStrictEqual(toolTotals(rows, 1), { total: 527 * MiB, largest: 513 * MiB, heavy: 1 });
  });

  it.effect(
    "allows parallel launches with headroom and delays a burst until reservations expire",
    () =>
      Effect.gen(function* () {
        const gate = yield* makeGate(Effect.succeed(sample(4096)));
        const starts: number[] = [];
        const burst = yield* Effect.forkChild(
          Effect.forEach(
            [1, 2, 3],
            (i) => gate.admit("build").pipe(Effect.tap(() => Effect.sync(() => starts.push(i)))),
            { concurrency: "unbounded" },
          ),
        );
        yield* TestClock.adjust("5 seconds");
        assert.strictEqual(starts.length, 2);
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(yield* Fiber.join(burst), [true, true, true]);
      }),
  );

  it.effect("staggering responds to existing heavy children and a kernel warning", () =>
    Effect.gen(function* () {
      for (const current of [sample(2600, 1, 1), sample(8192, 2), sample(1200)]) {
        const gate = yield* makeGate(Effect.succeed(current));
        assert.isTrue(yield* gate.admit("browser"));
        const task = yield* Effect.forkChild(gate.admit("test"));
        yield* TestClock.adjust("9 seconds");
        assert.isUndefined(task.pollUnsafe());
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* Fiber.join(task));
      }
    }),
  );

  it.effect("a kernel warning cannot override critically low available memory", () =>
    Effect.gen(function* () {
      let current = sample(450, 2);
      const gate = yield* makeGate(Effect.sync(() => current));
      const task = yield* Effect.forkChild(gate.admit("build"));
      yield* TestClock.adjust("2 seconds");
      assert.isUndefined(task.pollUnsafe());
      current = sample(950, 1);
      yield* TestClock.adjust("2 seconds");
      assert.isUndefined(task.pollUnsafe());
      current = sample(6000, 1);
      yield* TestClock.adjust("1 second");
      assert.isTrue(yield* Fiber.join(task));
    }),
  );

  it.effect("bounds the entire queue wait and releases the lock on interruption or timeout", () =>
    Effect.gen(function* () {
      let current = sample(8192, 4);
      const gate = yield* makeGate(Effect.sync(() => current));
      const canceled = yield* Effect.forkChild(gate.admit("build"));
      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(canceled);
      const pending = yield* Effect.forkChild(
        Effect.all([gate.admit("browser"), gate.admit("test")], { concurrency: "unbounded" }),
      );
      yield* TestClock.adjust("20 seconds");
      assert.deepStrictEqual(yield* Fiber.join(pending), [false, false]);
      current = sample(4096, 1);
      assert.isTrue(yield* gate.admit("browser"));
    }),
  );
});

it.effect("samples tool trees during turns and for a limited time after activity ends", () =>
  Effect.gen(function* () {
    let samples = 0;
    const unused = Effect.die("unexpected telemetry operation");
    const telemetry = ResourceTelemetry.ResourceTelemetry.of({
      latest: unused,
      changes: Stream.empty,
      subscribe: unused,
      readHistory: () => unused,
      retry: unused,
      refresh: Effect.suspend(() => {
        samples++;
        return Effect.fail(
          new ResourceTelemetry.ResourceTelemetryRefreshFailed({
            operation: "refresh",
            cause: new Error("monitor unavailable"),
          }),
        );
      }),
    });
    const dependencies = Layer.mergeAll(
      PreviewAgentActivity.layer,
      Layer.succeed(HostProcess.Platform, "linux"),
      Layer.succeed(ResourceTelemetry.ResourceTelemetry, telemetry),
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("unexpected spawn")),
      ),
      Layer.succeed(HostResources.HostResources, {
        read: Effect.succeed({ ...sample(8192), cpuCount: 8, cpuUtilization: 0, sampledAt: 0 }),
      }),
    );
    yield* Effect.gen(function* () {
      const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
      const gate = yield* ToolLaunch.ToolLaunch;
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(samples, 0);
      const end = yield* activity.begin(ThreadId.make("tool-test"));
      yield* TestClock.adjust("10 seconds");
      assert.strictEqual(samples, 1);
      yield* end;
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(samples, 3);
      assert.isTrue(yield* gate.admit("build"));
      assert.strictEqual(samples, 4);
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual(samples, 9);
    }).pipe(Effect.provide(ToolLaunch.layer.pipe(Layer.provideMerge(dependencies))));
  }),
);
