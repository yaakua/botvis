// @effect-diagnostics nodeBuiltinImport:off - Resolve the authority's canonical root before accepting provider paths.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { RemoteToolCall, RemoteToolResult } from "@t3tools/contracts";
import { withWorkspaceLease } from "../../workspace/workspaceLease.ts";
import {
  fileLimit,
  isWorkspaceError,
  outputLimit,
  readFiles,
  redact,
  relativePath,
  scan,
  WorkspaceError,
  write,
} from "./workspaceFiles.ts";
import { gitDiff, runCommand, type WorkspaceProcess } from "./workspaceProcess.ts";

const string = { type: "string" };
const path = { ...string, description: "Project-relative path using / separators." };
function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

const definitions = [
  tool("read_files", "Read 1-16 small UTF-8 files together (64 KiB total).", {
    paths: { type: "array", items: path, minItems: 1, maxItems: 16 },
  }),
  tool(
    "search",
    "Find literal, case-sensitive text in small UTF-8 files. Optionally scope to a file or directory.",
    { query: string, path },
    ["query"],
  ),
  tool(
    "list_files",
    "List accessible project files recursively, optionally under a directory.",
    { path },
    [],
  ),
  tool(
    "edit_file",
    "Replace one exact, unique nonempty oldText in a UTF-8 file. Preserve line endings.",
    { path, oldText: string, newText: string },
  ),
  tool(
    "write_file",
    "Create a new UTF-8 file and missing directories. Use edit_file for existing files.",
    { path, content: string },
  ),
  tool(
    "run_command",
    "Run a command on the project device in the project directory using PowerShell on Windows or /bin/sh on Unix.",
    { command: string },
  ),
  tool(
    "git_diff",
    "Show visible tracked working tree changes relative to HEAD, including staged changes.",
    {},
  ),
];
export const workspaceTools: readonly {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}[] = definitions;

function input(value: unknown, max = fileLimit, empty = false) {
  if (
    typeof value !== "string" ||
    (!empty && !value.length) ||
    value.length > max ||
    !value.isWellFormed() ||
    value.includes("\0") ||
    Buffer.byteLength(value) > max
  )
    throw WorkspaceError.makeMessage("Invalid or oversized text argument.");
  return value;
}

async function dispatch(ctx: WorkspaceProcess, call: RemoteToolCall) {
  const { name, args } = call;
  const { root, signal } = ctx;
  signal.throwIfAborted();
  const schema = definitions.find((entry) => entry.name === name)?.inputSchema;
  if (
    !schema ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((key) => !Object.hasOwn(schema.properties, key))
  )
    throw WorkspaceError.makeMessage("Unknown tool or arguments.");
  switch (name) {
    case "read_files":
      return readFiles(root, args.paths, signal);
    case "list_files":
      return scan(root, args.path, undefined, signal);
    case "search":
      return scan(root, args.path, input(args.query, 512), signal);
    case "edit_file":
      return write(
        root,
        relativePath(args.path),
        input(args.newText, fileLimit, true),
        signal,
        input(args.oldText),
      );
    case "write_file":
      return write(root, relativePath(args.path), input(args.content, fileLimit, true), signal);
    case "run_command":
      return runCommand(ctx, input(args.command, 16_384));
    case "git_diff":
      return gitDiff(ctx);
    default:
      throw WorkspaceError.makeMessage("Unknown workspace tool.");
  }
}

function safeOutput(text: string, root: string) {
  const filtered = redact(text).replaceAll(root, ".");
  if (Buffer.byteLength(filtered) <= outputLimit) return filtered;
  return (
    Buffer.from(filtered)
      .subarray(0, outputLimit - 32)
      .toString("utf8") + "\n[truncated]"
  );
}

interface Options {
  readonly cwd: string;
  readonly call: RemoteToolCall;
  readonly signal: AbortSignal;
}

const execute = Effect.fn("RemoteWorkspace.runTool")(function* ({ cwd, call, signal }: Options) {
  const env = yield* HostProcess.Environment;
  const windows = (yield* HostProcess.Platform) === "win32";
  const run = Effect.promise(async () => {
    const id = call.id;
    let root = cwd;
    try {
      signal.throwIfAborted();
      if (!NodePath.isAbsolute(cwd)) throw WorkspaceError.makeMessage("Invalid project root.");
      root = await NodeFSP.realpath(cwd);
      const text = await dispatch({ root, signal, env, windows }, call);
      return { id, success: true, text: safeOutput(text, root) };
    } catch (cause) {
      const text = signal.aborted
        ? "Cancelled."
        : isWorkspaceError(cause)
          ? cause.message
          : "Workspace operation failed. Check the path, permissions, encoding and file state.";
      return { id, success: false, text: safeOutput(text, root) };
    }
  });
  return yield* call.name === "edit_file" || call.name === "write_file"
    ? withWorkspaceLease(cwd, run)
    : run;
});

export async function runWorkspaceTool(options: Options): Promise<RemoteToolResult> {
  return Effect.runPromise(execute(options));
}
