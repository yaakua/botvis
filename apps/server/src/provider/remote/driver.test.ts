import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  ServerProvider,
  type RemoteSource,
  type RemoteTurn,
  type RemoteToolResult,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  ProviderAdapterV2Event,
  type ProviderAdapterV2Error,
  type ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { RemoteDriver } from "./RemoteDriver.ts";
import { RemoteTransport } from "./RemoteTransport.ts";
import { checkTool } from "./driverTools.ts";

vi.mock("./Workspace.ts", () => ({
  runWorkspaceTool: async ({ call }: { call: { id: string } }) => ({
    id: call.id,
    success: true,
    text: "workspace result",
  }),
}));

const policy = { runtimeMode: "full-access", interactionMode: "default", cwd: "/project" } as const;
const command = { id: "c", name: "run_command", args: { command: "git status" } };
const write = { id: "w", name: "edit_file", args: { path: "readme", oldText: "a", newText: "b" } };
it("rejects unsupported arguments, ambiguous paths, and policy violations before approval", () => {
  for (const call of [
    { ...command, args: { ...command.args, extra: true } },
    { ...command, args: { command: "git status\necho hidden" } },
    { ...write, args: { ...write.args, path: "..\\outside" } },
    { ...write, args: { ...write.args, path: "C:\\outside" } },
    { ...write, args: { ...write.args, path: "a\u202eb" } },
    { id: "bad", name: "git_diff", args: { path: "other" } },
  ])
    assert.isUndefined(checkTool(call, policy));
  for (const call of [command, write]) {
    assert.isUndefined(checkTool(call, { ...policy, interactionMode: "plan" }));
    assert.isUndefined(checkTool(call, { ...policy, sandboxPolicy: { type: "readOnly" } }));
    assert.isUndefined(checkTool(call, { ...policy, maxRuntimeMode: "approval-required" }));
    assert.isUndefined(checkTool(call, { ...policy, approvalPolicy: "never" }));
  }
  assert.isUndefined(checkTool(command, { ...policy, sandboxPolicy: "workspace-write" }));
  assert.equal(
    checkTool({ id: "l", name: "list_files", args: {} }, { ...policy, interactionMode: "plan" })
      ?.kind,
    "file-read",
  );
});

class Offline extends Schema.TaggedError<Offline>()("Offline", {}) {}
const encodeProvider = Schema.encodeEffect(ServerProvider);
const encodeEvent = Schema.encodeEffect(ProviderAdapterV2Event);
const instanceId = ProviderInstanceId.make("remote-test");
const threadId = ThreadId.make("thread");
const modelSelection = { instanceId, model: "model" };
const source: RemoteSource = {
  id: "source",
  driver: "claudeAgent",
  name: "Host",
  mode: "tools",
  models: [{ slug: "model", name: "Model" }],
};
const create = Effect.fn("test.create")(function* (
  run: RemoteTransport["Service"]["run"],
  mode: RemoteSource["mode"] = "tools",
  catalog: RemoteTransport["Service"]["catalog"] = () => Effect.fail(new Offline()),
) {
  const instance = yield* RemoteDriver.create({
    instanceId,
    enabled: true,
    displayName: undefined,
    environment: [],
    config: { connectionId: "link", source: { ...source, mode } },
  }).pipe(
    Effect.provideService(HostProcess.Platform, "win32"),
    Effect.provideService(RemoteTransport, {
      run,
      catalog,
      admin: () => Effect.die("unexpected admin"),
      serve: () => Effect.die("unexpected serve"),
    }),
  );
  const runtime = yield* instance.orchestrationAdapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("session"),
    modelSelection,
    runtimePolicy: policy,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy: policy,
  });
  const now = yield* DateTime.now;
  const input: ProviderAdapterV2TurnInput = {
    threadId,
    providerThread,
    modelSelection,
    runtimePolicy: policy,
    runId: RunId.make("run"),
    runOrdinal: 3,
    providerTurnOrdinal: 3,
    attemptId: RunAttemptId.make("attempt"),
    rootNodeId: NodeId.make("root"),
    message: {
      messageId: MessageId.make("message"),
      text: "question",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    appThread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Test",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: policy.runtimeMode,
      interactionMode: policy.interactionMode,
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThread.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  };
  const collect = (
    handle: (event: ProviderAdapterV2Event) => Effect.Effect<void, ProviderAdapterV2Error> = () =>
      Effect.void,
  ) =>
    runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.tap(encodeEvent),
      Stream.tap(handle),
      Stream.runCollect,
    );
  return { instance, runtime, input, collect };
});

it.layer(Layer.merge(IdAllocator.layer, Sqlite.layerMemory))("RemoteDriver", (it) => {
  it.effect(
    "starts from the saved model, refreshes only its source and fails closed when offline",
    () =>
      Effect.gen(function* () {
        let online = true;
        let requests = 0;
        const { instance, runtime, input } = yield* create(
          async () => {
            throw new Error("unexpected turn");
          },
          "tools",
          () => {
            requests++;
            return online
              ? Effect.succeed([
                  { ...source, id: "other" },
                  { ...source, models: [{ slug: "claude-opus-5[1m]", name: "Opus" }] },
                ])
              : Effect.fail(new Offline());
          },
        );
        const initial = yield* instance.snapshot.getSnapshot;
        yield* encodeProvider(initial);
        const attachmentError = yield* Effect.flip(
          runtime.startTurn({
            ...input,
            message: {
              ...input.message,
              attachments: [
                {
                  type: "file",
                  id: "attachment",
                  name: "local.txt",
                  mimeType: "text/plain",
                  sizeBytes: 1,
                },
              ],
            },
          }),
        );
        assert.include(attachmentError, { reason: "attachment_unreadable" });
        assert.equal(requests, 0);
        assert.equal(initial.models[0]?.slug, "model");
        assert.equal((yield* instance.snapshot.refresh).models[0]?.slug, "claude-opus-5[1m]");
        online = false;
        assert.equal((yield* instance.snapshot.refresh).status, "error");
        yield* Effect.flip(runtime.startTurn(input));
      }),
  );

  it.effect(
    "restores only the paired thread's prior user and assistant messages and streams patch text without tools",
    () =>
      Effect.gen(function* () {
        const turns: RemoteTurn[] = [];
        const results: RemoteToolResult[] = [];
        const { runtime, input, collect } = yield* create(async (_, turn, delta, tool) => {
          turns.push(turn);
          results.push(await tool(command));
          delta({ type: "text", text: "hello\u0000" });
          delta({ type: "text", text: " world" });
        }, "patch");
        const sql = yield* SqlClient.SqlClient;
        for (const n of [1, 2, 3]) {
          const run = "past" + n;
          yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,provider_instance_id,provider_thread_id,status,requested_at,payload_json)
        VALUES (${run},${threadId},${n},'remote',${n === 2 ? "other" : instanceId},${input.providerThread.id},'completed','2026-01-01','{}')`;
          for (const [index, role] of ["user", "assistant"].entries()) {
            const id = run + role;
            yield* sql`INSERT INTO orchestration_v2_projection_messages (message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
          VALUES (${id},${threadId},${role},0,'2026-01-01','2026-01-01',${JSON.stringify({ text: id })})`;
            yield* sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
          VALUES (${id},${threadId},${run},${index},${role + "_message"},'completed','2026-01-01',${JSON.stringify({ messageId: id })})`;
          }
        }
        yield* runtime.startTurn(input);
        const events = yield* collect();
        assert.equal(turns[0]?.platform, "win32");
        assert.deepEqual(turns[0]?.history, [
          { role: "user", text: "past1user" },
          { role: "assistant", text: "past1assistant" },
        ]);
        assert.equal(results[0]?.success, false);
        assert.isFalse(events.some((e) => e.type === "runtime_request.updated"));
        assert.deepEqual(
          events
            .filter((e) => e.type === "message.updated")
            .map((e) => [e.message.streaming, e.message.text]),
          [
            [true, "hello"],
            [false, "hello world"],
          ],
        );
        assert.include(events.at(-1), { type: "turn.terminal", status: "completed" });
      }),
  );

  it.effect(
    "requires a live approval for each tool even with full access and records approved edits",
    () =>
      Effect.gen(function* () {
        const results: RemoteToolResult[] = [];
        const { runtime, input, collect } = yield* create(async (_, __, ___, tool) => {
          for (const call of [
            command,
            write,
            write,
            { ...command, id: "allowed", args: { command: "git diff" } },
          ])
            results.push(await tool(call));
        });
        yield* runtime.startTurn(input);
        const events = yield* collect((event) => {
          if (
            event.type !== "turn_item.updated" ||
            event.turnItem.type !== "approval_request" ||
            event.turnItem.status !== "waiting"
          )
            return Effect.void;
          const item = event.turnItem;
          return runtime.respondToRuntimeRequest({
            requestId: item.requestId,
            decision: item.prompt === command.args.command ? "decline" : "accept",
          });
        });
        assert.deepEqual(
          results.map((r) => r.success),
          [false, true, false, true],
        );
        assert.deepEqual(
          events.flatMap((e) =>
            e.type === "turn_item.updated" &&
            e.turnItem.type === "command_execution" &&
            e.turnItem.status === "completed"
              ? [[e.turnItem.input, e.turnItem.output]]
              : [],
          ),
          [["git diff", "workspace result"]],
        );
        assert.isTrue(
          events.some(
            (e) =>
              e.type === "turn_item.updated" &&
              e.turnItem.type === "file_change" &&
              e.turnItem.oldStr === "a" &&
              e.turnItem.newStr === "b",
          ),
        );
      }),
  );

  it.effect(
    "interrupts a pending approval, rejects late decisions and redacts transport errors on reuse",
    () =>
      Effect.gen(function* () {
        let aborted = false;
        const { runtime, input, collect } = yield* create(async (_, turn, __, tool, signal) => {
          if (turn.prompt === "fail") throw new Error("private detail");
          signal.addEventListener("abort", () => {
            aborted = true;
          });
          await tool(command);
        });
        yield* runtime.startTurn(input);
        const events = yield* collect((event) => {
          if (
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.status === "pending" &&
            event.runtimeRequest.providerTurnId
          )
            return runtime.interruptTurn({
              providerThread: input.providerThread,
              providerTurnId: event.runtimeRequest.providerTurnId,
            });
          return Effect.void;
        });
        assert.isTrue(aborted);
        assert.include(events.at(-1), { type: "turn.terminal", status: "interrupted" });
        const request = events.find((e) => e.type === "runtime_request.updated");
        assert.isDefined(request);
        yield* Effect.flip(
          runtime.respondToRuntimeRequest({
            requestId: request.runtimeRequest.id,
            decision: "accept",
          }),
        );
        yield* runtime.startTurn({ ...input, message: { ...input.message, text: "fail" } });
        const failed = yield* collect();
        assert.include(failed.at(-1), { type: "turn.terminal", status: "failed" });
        assert.notInclude(JSON.stringify(failed), "private detail");
      }),
  );
});
