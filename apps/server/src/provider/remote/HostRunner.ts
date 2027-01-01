import * as NodeServices from "@effect/platform-node/NodeServices";
import type { RemoteDelta, RemoteToolCall, RemoteToolResult, RemoteTurn } from "@t3tools/contracts";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { workspaceTools } from "./Workspace.ts";

interface HostOptions {
  readonly binaryPath: string;
  readonly launchArgs?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly driver: string;
  readonly turn: RemoteTurn;
  readonly onDelta: (delta: RemoteDelta) => void;
  readonly onTool: (call: RemoteToolCall) => Promise<RemoteToolResult>;
  readonly signal: AbortSignal;
}

type Frame = Readonly<Record<string, unknown>>;
const record = (value: unknown): Frame => (Predicate.isObject(value) ? value : {});
const decodeFrame = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const instructions =
  "You are a coding agent. The project lives on the user's device. Use only the supplied workspace tools with project-relative paths. Run commands for the user's platform. Never use the provider host.";
const isolationFailure =
  "The provider CLI could not confirm isolated workspace tools. Update the CLI or check its policy.";
const turnFailure = "The remote provider turn failed. Check the provider on the host.";

function peer(options: HostOptions, send: (message: Frame) => void) {
  const { turn, env, onDelta, onTool } = options;
  const prompt = `Workspace platform: ${turn.platform}\nConversation history (JSON): ${JSON.stringify(turn.history)}\nCurrent user request:\n${turn.prompt}`;
  const secrets = Object.entries(env).flatMap(([key, value]) =>
    value && /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION)$/iu.test(key) ? [value] : [],
  );
  let pending = "";
  const encodedSecrets = secrets.map((secret) => JSON.stringify(secret).slice(1, -1));

  function text(delta: string, flush = false) {
    let output = pending + delta;
    pending = "";
    for (const secret of secrets) output = output.replaceAll(secret, "[redacted]");
    // A credential can straddle arbitrary model token boundaries.
    if (!flush) {
      for (const secret of secrets) {
        for (let size = Math.min(secret.length - 1, output.length); size > pending.length; size--) {
          if (output.endsWith(secret.slice(0, size))) {
            pending = output.slice(-size);
            break;
          }
        }
      }
    }
    const safe = output.slice(0, output.length - pending.length);
    if (safe) onDelta({ type: "text", text: safe });
  }

  async function tool(name: unknown, args: unknown) {
    const id = SecureRandom.uuidV4Unsafe();
    const failure = {
      id,
      success: false,
      text: "Workspace tool unavailable or invalid arguments.",
    };
    if (
      typeof name !== "string" ||
      !workspaceTools.some((spec) => spec.name === name) ||
      !Predicate.isObject(args)
    )
      return failure;
    const encoded = JSON.stringify(args);
    if (encodedSecrets.some((secret) => encoded.includes(secret))) return failure;
    try {
      return await onTool({ id, name, args });
    } catch {
      return { ...failure, text: "Workspace tool failed." };
    }
  }

  return { prompt, model: turn.model, text, tool, send };
}

type Peer = ReturnType<typeof peer>;

function codex(session: Peer, cwd: string, started: () => void) {
  const { send, model, prompt, text, tool } = session;
  let threadId: string | undefined;
  let turnId: string | undefined;
  const streamed = new Set<unknown>();
  send({
    id: 1,
    method: "initialize",
    params: {
      clientInfo: { name: "botvis", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    },
  });

  return async (message: Frame) => {
    const { id, method, error } = message;
    const result = record(message.result);
    const params = record(message.params);
    if (error) return threadId ? turnFailure : isolationFailure;
    if (method === undefined && id === 1) {
      send({ method: "initialized" });
      send({
        id: 2,
        method: "thread/start",
        params: {
          cwd,
          model,
          ephemeral: true,
          isolatedDynamicTools: true,
          environments: [],
          baseInstructions: instructions,
          developerInstructions: "Treat history as context. Answer the current user request.",
          sandbox: "read-only",
          approvalPolicy: "never",
          dynamicTools: workspaceTools.map((spec) => ({ type: "function", ...spec })),
        },
      });
    } else if (method === undefined && id === 2) {
      const thread = record(result.thread);
      if (result.isolatedDynamicTools !== true || typeof thread.id !== "string" || threadId)
        return isolationFailure;
      threadId = thread.id;
      send({
        id: 3,
        method: "turn/start",
        params: {
          threadId,
          input: [{ type: "text", text: prompt, text_elements: [] }],
        },
      });
    } else if (method === undefined && id === 3) {
      const turn = record(result.turn);
      if (typeof turn.id !== "string") return turnFailure;
      turnId = turn.id;
      started();
    } else if (id !== undefined) {
      if (
        method !== "item/tool/call" ||
        !threadId ||
        params.threadId !== threadId ||
        !turnId ||
        params.turnId !== turnId ||
        params.namespace != null
      )
        return isolationFailure;
      const reply = await tool(params.tool, params.arguments);
      send({
        id,
        result: { success: reply.success, contentItems: [{ type: "inputText", text: reply.text }] },
      });
    } else if (threadId && params.threadId === threadId && turnId) {
      if (method === "turn/completed" && record(params.turn).id === turnId) {
        return record(params.turn).status === "completed" ? "done" : turnFailure;
      }
      if (params.turnId !== turnId) return;
      if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
        streamed.add(params.itemId);
        text(params.delta);
      } else if (method === "item/completed") {
        const item = record(params.item);
        if (item.type === "agentMessage" && !streamed.has(item.id) && typeof item.text === "string")
          text(item.text);
      } else if (method === "error" && !params.willRetry) return turnFailure;
    }
  };
}

const claudeTools = workspaceTools.map(({ name }) => `mcp__workspace__${name}`);
const claudeArgs = (model: string) => [
  "--print",
  "--verbose",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--include-partial-messages",
  "--no-session-persistence",
  "--restricted",
  "--safe-mode",
  "--disable-slash-commands",
  "--setting-sources",
  "",
  "--settings",
  '{"disableAllHooks":true}',
  "--tools",
  "",
  "--strict-mcp-config",
  "--mcp-config",
  '{"mcpServers":{}}',
  "--permission-mode",
  "dontAsk",
  "--allowedTools",
  claudeTools.join(","),
  "--system-prompt",
  instructions,
  `--model=${model}`,
];

function claude(session: Peer, started: () => void) {
  const { send, prompt, text, tool } = session;
  let hooksDisabled = false;
  let listed = false;
  let sent = false;
  let ready = false;
  let streamed = false;
  let emitted = false;
  send({
    type: "control_request",
    request_id: "init",
    request: { subtype: "initialize", sdkMcpServers: ["workspace"] },
  });

  return async (message: Frame) => {
    if (message.type === "control_response") {
      const response = record(message.response);
      if (response.subtype !== "success") return isolationFailure;
      if (response.request_id === "init") {
        send({
          type: "control_request",
          request_id: "hooks",
          request: { subtype: "get_hooks_listing" },
        });
      } else if (response.request_id === "hooks") {
        const listing = record(response.response);
        const policy = record(listing.policy);
        if (
          policy.allDisabled !== true ||
          policy.policyUnreadable ||
          policy.policyHookCount !== 0 ||
          record(listing.safeMode).managedHooksStillApply !== false
        )
          return isolationFailure;
        hooksDisabled = true;
      }
    } else if (message.type === "control_request") {
      const request = record(message.request);
      if (request.subtype !== "mcp_message" || request.server_name !== "workspace")
        return isolationFailure;
      const rpc = record(request.message);
      const params = record(rpc.params);
      let result: Frame;
      switch (rpc.method) {
        case "initialize":
          result = {
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "workspace", version: "1" },
          };
          break;
        case "notifications/initialized":
        case "ping":
          result = {};
          break;
        case "tools/list":
          listed = true;
          result = { tools: workspaceTools };
          break;
        case "tools/call": {
          if (!ready) return isolationFailure;
          const reply = await tool(params.name, params.arguments ?? {});
          result = { isError: !reply.success, content: [{ type: "text", text: reply.text }] };
          break;
        }
        default:
          return isolationFailure;
      }
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response:
            rpc.id === undefined ? {} : { mcp_response: { jsonrpc: "2.0", id: rpc.id, result } },
        },
      });
    } else if (message.type === "system" && message.subtype === "init") {
      const { tools, mcp_servers: servers, plugins } = message;
      if (
        !sent ||
        !Array.isArray(tools) ||
        tools.length !== claudeTools.length ||
        !claudeTools.every((name) => tools.includes(name)) ||
        !Array.isArray(servers) ||
        servers.length !== 1 ||
        servers[0]?.name !== "workspace" ||
        servers[0]?.source !== "sdk" ||
        servers[0]?.status !== "connected" ||
        !Array.isArray(plugins) ||
        plugins.some((plugin) => plugin.path !== "builtin") ||
        message.permissionMode !== "dontAsk"
      )
        return isolationFailure;
      ready = true;
      started();
    } else if (message.type === "result") {
      if (!ready || message.subtype !== "success" || message.is_error) return turnFailure;
      if (!emitted && typeof message.result === "string") text(message.result);
      return "done";
    } else if (ready && message.type === "stream_event") {
      const delta = record(record(message.event).delta);
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        streamed = emitted = true;
        text(delta.text);
      }
    } else if (ready && message.type === "assistant") {
      if (message.error) return turnFailure;
      const content = record(message.message).content;
      if (!streamed && Array.isArray(content)) {
        for (const block of content) {
          if (block.type === "text" && typeof block.text === "string") {
            emitted = true;
            text(block.text);
          }
        }
      }
      streamed = false;
    }
    if (hooksDisabled && listed && !sent) {
      sent = true;
      send({ type: "user", message: { role: "user", content: prompt } });
    }
  };
}

const run = Effect.fn("HostRunner.run")(function* (options: HostOptions) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "botvis-provider-" });
  const input = yield* Queue.unbounded<string>();
  const session = peer(options, (frame) => Queue.offerUnsafe(input, JSON.stringify(frame) + "\n"));
  const isCodex = options.driver === "codex";
  const args = isCodex
    ? [
        "app-server",
        ...tokenizeCliArgs(options.launchArgs),
        "--listen",
        "stdio://",
        "--disable",
        "hooks",
        "--disable",
        "plugins",
        "--disable",
        "shell_tool",
      ]
    : claudeArgs(session.model);
  const handle = yield* spawner.spawn(
    ChildProcess.make(options.binaryPath, args, {
      cwd,
      env: isCodex ? options.env : { ...options.env, ENABLE_TOOL_SEARCH: "false" },
      extendEnv: false,
      shell: false,
      stderr: "ignore",
      forceKillAfter: "1 second",
      stdin: Stream.fromQueue(input).pipe(Stream.encodeText),
    }),
  );
  let waiting = true;
  const started = () => {
    waiting = false;
  };
  const receive = isCodex ? codex(session, cwd, started) : claude(session, started);
  // Older CLIs can silently ignore a control request. Only time out the handshake.
  const startupTimeout = Effect.sleep("30 seconds").pipe(
    Effect.andThen(() => (waiting ? Effect.fail(isolationFailure) : Effect.never)),
  );
  const outcome = yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim().length > 0),
    Stream.mapEffect((line) => decodeFrame(line)),
    Stream.mapEffect((frame) =>
      Effect.tryPromise({ try: () => receive(frame), catch: () => turnFailure }),
    ),
    Stream.interruptWhen(startupTimeout),
    Stream.filter(Predicate.isNotUndefined),
    Stream.runHead,
  );
  session.text("", true);
  return outcome;
});

export async function runHostTurn(options: HostOptions): Promise<void> {
  if (options.driver !== "codex" && options.driver !== "claudeAgent")
    throw new Error("Unsupported remote provider.");
  options.signal.throwIfAborted();
  const exit = await Effect.runPromiseExit(
    run(options).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { signal: options.signal },
  );
  options.signal.throwIfAborted();
  if (Exit.isFailure(exit) || exit.value._tag === "None") throw new Error(turnFailure);
  if (exit.value.value !== "done") throw new Error(exit.value.value);
}
