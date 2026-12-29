import {
  RunId,
  RunAttemptId,
  ProviderThreadId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import { expect, describe } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import {
  deliveredTurnContextMarker,
  registerTurnContextResolver,
  TurnContextError,
  TurnContextRefusal,
  turnContextFor,
  type TurnContextInput,
} from "./TurnContext.ts";

function makeInput(deliveredMarker?: string): TurnContextInput {
  return {
    threadId: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    messageId: MessageId.make("message-1"),
    text: "Hello",
    createdBy: "user",
    ...(deliveredMarker !== undefined ? { deliveredMarker } : {}),
  };
}

describe("TurnContext composable resolvers", () => {
  effectIt.effect("returns empty context when no resolvers are registered", () =>
    Effect.gen(function* () {
      const result = yield* turnContextFor(makeInput());
      expect(result).toEqual({ text: "" });
    }),
  );

  effectIt.effect("preserves single-resolver passthrough and wraps refusals", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const seenMarkers: Array<string | undefined> = [];
        yield* registerTurnContextResolver((input) => {
          seenMarkers.push(input.deliveredMarker);
          return Effect.succeed({
            text: "single-text",
            marker: "plain-marker",
            update: "single-update",
            notice: {
              code: "n1",
              title: "Single notice",
              message: "Message",
            },
          });
        });

        const result = yield* turnContextFor(makeInput("plain-marker"));
        expect(seenMarkers).toEqual(["plain-marker"]);
        expect(result).toEqual({
          text: "single-text",
          marker: "plain-marker",
          update: "single-update",
          notice: {
            code: "n1",
            title: "Single notice",
            message: "Message",
          },
        });
      }),
    ),
  );

  effectIt.effect("releases only the specific resolver reference on scope close", () =>
    Effect.gen(function* () {
      const scopeA = yield* Scope.make();
      const scopeB = yield* Scope.make();

      const resolverA = () => Effect.succeed({ text: "from-A", marker: "mA" });
      const resolverB = (input: TurnContextInput) =>
        Effect.succeed({
          text: `from-B:${input.deliveredMarker ?? "none"}`,
          marker: "mB",
        });

      yield* Effect.gen(function* () {
        yield* registerTurnContextResolver(resolverA).pipe(Scope.provide(scopeA));
        yield* registerTurnContextResolver(resolverB).pipe(Scope.provide(scopeB));

        const both = yield* turnContextFor(makeInput());
        expect(both.text).toBe("from-A\n\nfrom-B:none");
        expect(both.marker).toBe('composite:{"0":"mA","1":"mB"}');

        yield* Scope.close(scopeA, Exit.void);

        // Only B remains; single-resolver passthrough should resume cleanly.
        const onlyB = yield* turnContextFor(makeInput("plain-b"));
        expect(onlyB).toEqual({ text: "from-B:plain-b", marker: "mB" });
      }).pipe(
        Effect.ensuring(
          Effect.all([Scope.close(scopeA, Exit.void), Scope.close(scopeB, Exit.void)], {
            discard: true,
          }),
        ),
      );

      expect(yield* turnContextFor(makeInput())).toEqual({ text: "" });
    }),
  );

  effectIt.effect(
    "parses composite markers, joins text/update conditionally, and picks first notice",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const order: string[] = [];
          const receivedMarkers: Array<{ who: string; marker: string | undefined }> = [];

          yield* registerTurnContextResolver((input) => {
            order.push("first");
            receivedMarkers.push({ who: "first", marker: input.deliveredMarker });
            return Effect.succeed({
              text: "first body",
              marker: "m0-next",
              update: "delta-0",
              notice: {
                code: "notice-1",
                title: "First",
                message: "First notice",
              },
            });
          });

          // Middle resolver produces nothing; must not block delta `update` joining.
          yield* registerTurnContextResolver((input) => {
            order.push("silent");
            receivedMarkers.push({ who: "silent", marker: input.deliveredMarker });
            return Effect.succeed({ text: "" });
          });

          yield* registerTurnContextResolver((input) => {
            order.push("third");
            receivedMarkers.push({ who: "third", marker: input.deliveredMarker });
            return Effect.succeed({
              text: "third body",
              marker: "m2-next",
              update: "",
              notice: {
                code: "notice-2",
                title: "Second",
                message: "Second notice",
              },
            });
          });

          const result = yield* turnContextFor(
            makeInput('composite:{"0":"m0-prev","2":"m2-prev"}'),
          );

          expect(order).toEqual(["first", "silent", "third"]);
          expect(receivedMarkers).toEqual([
            { who: "first", marker: "m0-prev" },
            { who: "silent", marker: undefined },
            { who: "third", marker: "m2-prev" },
          ]);
          expect(result).toEqual({
            text: "first body\n\nthird body",
            marker: 'composite:{"0":"m0-next","2":"m2-next"}',
            update: "delta-0",
            notice: {
              code: "notice-1",
              title: "First",
              message: "First notice",
            },
          });
        }),
      ),
  );

  effectIt.effect(
    "omits update when any producing resolver lacks update and ignores malformed composite markers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const received: Array<string | undefined> = [];
          yield* registerTurnContextResolver((input) => {
            received.push(input.deliveredMarker);
            return Effect.succeed({
              text: "full-text-needed",
              marker: "m0",
            });
          });
          yield* registerTurnContextResolver((input) => {
            received.push(input.deliveredMarker);
            return Effect.succeed({
              text: "unchanged-part",
              marker: "m1",
              update: "",
            });
          });

          const result = yield* turnContextFor(makeInput("composite:{not-valid-json"));
          expect(received).toEqual([undefined, undefined]);
          expect(result.update).toBeUndefined();
          expect(result.text).toBe("full-text-needed\n\nunchanged-part");
          expect(result.marker).toBe('composite:{"0":"m0","1":"m1"}');
        }),
      ),
  );

  effectIt.effect(
    "returns empty update string when every producing resolver returns empty update",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* registerTurnContextResolver(() =>
            Effect.succeed({ text: "ctx-0", marker: "m0", update: "" }),
          );
          yield* registerTurnContextResolver(() =>
            Effect.succeed({ text: "ctx-1", marker: "m1", update: "" }),
          );

          const result = yield* turnContextFor(makeInput('composite:{"0":"m0","1":"m1"}'));
          expect(result.update).toBe("");
          expect(result.marker).toBe('composite:{"0":"m0","1":"m1"}');
        }),
      ),
  );

  effectIt.effect("propagates TurnContextRefusal immediately without calling later resolvers", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let calledSecond = false;
        yield* registerTurnContextResolver(() =>
          Effect.fail(
            new TurnContextRefusal({
              code: "refused",
              title: "Refused",
              message: "Stopped immediately",
            }),
          ),
        );
        yield* registerTurnContextResolver(() => {
          calledSecond = true;
          return Effect.succeed({ text: "should-not-run" });
        });

        const exit = yield* Effect.exit(turnContextFor(makeInput()));
        expect(calledSecond).toBe(false);
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const err = yield* Effect.flip(Effect.failCause(exit.cause));
          expect(err).toBeInstanceOf(TurnContextError);
          expect(err.refusal?.code).toBe("refused");
        }
      }),
    ),
  );
});

effectIt("only reuses accepted memory markers in the same uncompacted native history", () => {
  const runId = RunId.make("run");
  const providerThreadId = ProviderThreadId.make("provider");
  const id = RunAttemptId.make("attempt");
  const context = {
    providerThreadId,
    nativeThreadId: "one",
    runs: [{ id: runId, ordinal: 1, status: "completed" as const }],
    attempts: [
      {
        id,
        runId,
        attemptOrdinal: 1,
        providerThreadId,
        nativeThreadId: "one",
        turnContextMarker: "v3:accepted|ledger",
      },
    ],
    providerTurns: [{ runAttemptId: id }],
    turnItems: [],
  };
  expect(deliveredTurnContextMarker(context)).toBe("v3:accepted|ledger");
  expect(deliveredTurnContextMarker({ ...context, nativeThreadId: "other" })).toBeUndefined();
  expect(
    deliveredTurnContextMarker({ ...context, providerThreadId: ProviderThreadId.make("other") }),
  ).toBeUndefined();
  expect(deliveredTurnContextMarker({ ...context, providerTurns: [] })).toBeUndefined();
  expect(
    deliveredTurnContextMarker({
      ...context,
      runs: [{ id: runId, ordinal: 1, status: "rolled_back" }],
    }),
  ).toBeUndefined();
  expect(
    deliveredTurnContextMarker({
      ...context,
      turnItems: [{ type: "compaction", runId, providerThreadId }],
    }),
  ).toBeUndefined();
});
