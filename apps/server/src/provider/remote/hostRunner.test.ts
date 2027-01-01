import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { RemoteToolCall } from "@t3tools/contracts";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, vi } from "vite-plus/test";

import { runHostTurn } from "./HostRunner.ts";

vi.mock("./Workspace.ts", () => ({
  workspaceTools: [
    { name: "read_files", description: "Read files", inputSchema: { type: "object" } },
  ],
}));

const fake = String.raw`
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const args = process.argv.slice(2);
const { MODE, API_KEY, LOG } = process.env;
assert.equal(API_KEY, "host-credential");
assert.equal(process.env.VITEST, undefined);
writeFileSync(LOG, process.cwd());
const send = message => process.stdout.write(JSON.stringify(message) + "\n");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await lines.next()).value);
const checkPrompt = text => {
  for (const part of ["win32", "prior user", "prior assistant", "current request"]) assert.ok(text.includes(part));
  assert.ok(!text.includes(API_KEY));
};
const first = await receive();
if (MODE === "crash") {
  process.stderr.write(API_KEY);
  send({ error: { message: API_KEY }, id: first.id });
  process.exit(1);
}
if (args[0] === "app-server") {
  assert.ok(first.params.capabilities.experimentalApi);
  send({ id: first.id, result: { codexHome: API_KEY } });
  assert.equal((await receive()).method, "initialized");
  const start = await receive();
  assert.equal(start.method, "thread/start");
  const p = start.params;
  assert.ok(p.ephemeral && p.isolatedDynamicTools && p.baseInstructions && p.developerInstructions);
  assert.deepEqual(p.environments, []);
  assert.equal(p.model, "test-model");
  assert.deepEqual(p.dynamicTools.map(t => [t.type, t.name]), [["function", "read_files"]]);
  send({ id: start.id, result: { thread: { id: "thread" }, isolatedDynamicTools: MODE !== "old" } });
  const turn = await receive();
  assert.equal(turn.method, "turn/start");
  checkPrompt(turn.params.input[0].text);
  send({ id: turn.id, result: { turn: { id: "turn" } } });
  const ids = { threadId: "thread", turnId: "turn" };
  const emit = delta => send({ method: "item/agentMessage/delta", params: { ...ids, itemId: "i", delta } });
  emit("start ");
  emit("host-");
  emit("credential");
  const call = async (id, tool, path) => {
    send({ id, method: "item/tool/call", params: { ...ids, tool, arguments: { paths: [path] } } });
    const response = await receive();
    assert.equal(response.id, id);
    return response.result;
  };
  assert.equal((await call(4, "shell", "x")).success, false);
  assert.equal((await call(5, "read_files", API_KEY)).success, false);
  const reply = await call(6, "read_files", "test.ts");
  assert.equal(reply.success, false);
  assert.equal(reply.contentItems[0].text, "denied");
  emit(" end");
  send({ method: "item/completed", params: { ...ids, item: { type: "agentMessage", id: "i", text: "duplicate" } } });
  send({ method: "turn/completed", params: { ...ids, turn: { id: "turn", status: "completed" } } });
} else {
  for (const flag of ["--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(args.includes(flag));
  const value = flag => args[args.indexOf(flag) + 1];
  assert.equal(value("--tools"), "");
  assert.ok(JSON.parse(value("--settings")).disableAllHooks);
  assert.deepEqual(JSON.parse(value("--mcp-config")), { mcpServers: {} });
  assert.deepEqual(first.request.sdkMcpServers, ["workspace"]);
  const respond = (request, response) => send({ type: "control_response", response: { subtype: "success", request_id: request.request_id, response } });
  const mcp = async (method, params) => {
    send({ type: "control_request", request_id: method, request: { subtype: "mcp_message", server_name: "workspace", message: { method, id: 1, params } } });
    const { response } = await receive();
    assert.equal(response.request_id, method);
    return response.response.mcp_response.result;
  };
  await mcp("initialize", { protocolVersion: "2025-11-25" });
  respond(first, {});
  const hooks = await receive();
  assert.equal(hooks.request.subtype, "get_hooks_listing");
  respond(hooks, { policy: { allDisabled: true, policyHookCount: MODE === "hooks" ? 1 : 0 }, safeMode: { managedHooksStillApply: false } });
  const { tools } = await mcp("tools/list", {});
  checkPrompt((await receive()).message.content);
  const names = tools.map(t => "mcp__workspace__" + t.name);
  if (MODE === "builtin") names.push("Bash");
  send({ type: "system", subtype: "init", tools: names, permissionMode: "dontAsk", plugins: [], mcp_servers: [{ name: "workspace", source: "sdk", status: "connected" }] });
  const emit = text => send({ type: "stream_event", event: { delta: { type: "text_delta", text } } });
  emit("start ");
  emit(API_KEY);
  const reply = await mcp("tools/call", { name: "read_files", arguments: { paths: ["test.ts"] } });
  assert.ok(reply.isError);
  assert.equal(reply.content[0].text, "denied");
  emit(" end");
  send({ type: "assistant", message: { content: [{ type: "text", text: "duplicate" }] } });
  send({ type: "result", subtype: "success", result: "duplicate" });
}
`;

const exercise = (driver: string, mode: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const log = path.join(directory, "cwd");
    const binaryPath = writeFakeCli({ directory, name: "provider", source: fake });
    const calls: RemoteToolCall[] = [];
    const chunks: string[] = [];
    const env = {
      PATH: (yield* HostProcess.Environment).PATH,
      API_KEY: "host-credential",
      MODE: mode,
      LOG: log,
    };
    const result = yield* Effect.promise(async (signal) => {
      const controller = new AbortController();
      return runHostTurn({
        binaryPath,
        driver,
        env,
        signal: AbortSignal.any([signal, controller.signal]),
        turn: {
          model: "test-model",
          sourceId: "local",
          platform: "win32",
          prompt: "current request",
          history: [
            { role: "user", text: "prior user" },
            { role: "assistant", text: "prior assistant" },
          ],
        },
        onDelta: (delta) => chunks.push(delta.text),
        onTool: async (call) => {
          calls.push(call);
          expect(chunks.join("")).toBe("start [redacted]");
          if (mode === "abort") {
            controller.abort();
            return new Promise<never>(() => {});
          }
          return { id: call.id, success: false, text: "denied" };
        },
      }).then(
        () => "ok",
        (error: Error) => error.name + " " + error.message,
      );
    });
    const cwd = yield* fs.readFileString(log);
    expect(yield* fs.exists(cwd)).toBe(false);
    expect(result).not.toContain(env.API_KEY);
    return { result, calls, chunks };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe.runIf(HostProcess.Platform.defaultValue() !== "win32")("isolated provider host", () => {
  it.live.each(["codex", "claudeAgent"])(
    "streams %s and returns workspace failures to the CLI",
    (driver) =>
      Effect.gen(function* () {
        const { result, calls, chunks } = yield* exercise(driver, "ok");
        expect(result).toBe("ok");
        expect(calls).toEqual([
          { id: expect.any(String), name: "read_files", args: { paths: ["test.ts"] } },
        ]);
        expect(chunks.join("")).toBe("start [redacted] end");
      }),
  );

  it.live.each([
    { driver: "codex", mode: "old" },
    { driver: "codex", mode: "crash" },
    { driver: "claudeAgent", mode: "hooks" },
    { driver: "claudeAgent", mode: "builtin" },
  ] as const)("rejects $driver with $mode before dispatching tools", ({ driver, mode }) =>
    Effect.gen(function* () {
      const { result, calls, chunks } = yield* exercise(driver, mode);
      expect(result).toContain("isolated workspace tools");
      expect(calls).toEqual([]);
      expect(chunks).toEqual([]);
    }),
  );

  it.live("interrupts a process while its workspace tool is pending", () =>
    Effect.gen(function* () {
      const { result, calls } = yield* exercise("codex", "abort");
      expect(result).toContain("AbortError");
      expect(calls).toHaveLength(1);
    }),
  );
});
