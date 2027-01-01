// @effect-diagnostics nodeBuiltinImport:off - Native process groups and Windows taskkill implement cancellation of shell descendants.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import { diffPathAllowed, outputLimit, WorkspaceError } from "./workspaceFiles.ts";

export interface WorkspaceProcess {
  readonly root: string;
  readonly signal: AbortSignal;
  readonly windows: boolean;
  readonly env: NodeJS.ProcessEnv;
}

export function shellCommand(command: string, windows: boolean, systemRoot: string) {
  return windows
    ? {
        file: NodePath.win32.join(
          systemRoot,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        args: [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n" +
            command +
            "\nif (!$?) { exit 1 }",
        ],
      }
    : { file: "/bin/sh", args: ["-c", command] };
}

function execute(ctx: WorkspaceProcess, file: string, args: string[], git = false) {
  const { root, windows, signal, env } = ctx;
  const childEnv: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "LANG",
    "LC_ALL",
    "TMP",
    "TEMP",
    "TMPDIR",
    "SystemRoot",
    "USERPROFILE",
    "PATHEXT",
    "APPDATA",
    "LOCALAPPDATA",
    "ComSpec",
  ]) {
    if (env[key]) childEnv[key] = env[key];
  }
  if (git) {
    childEnv.GIT_CONFIG_NOSYSTEM = "1";
    childEnv.GIT_CONFIG_GLOBAL = NodeOS.devNull;
    childEnv.GIT_TERMINAL_PROMPT = "0";
    childEnv.GIT_NO_LAZY_FETCH = "1";
  }
  signal.throwIfAborted();
  return new Promise<{ code: number | null; text: string }>((resolve, reject) => {
    const child = NodeChildProcess.spawn(file, args, {
      cwd: root,
      env: childEnv,
      detached: !windows,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const timeout = AbortSignal.timeout(git ? 20_000 : 120_000);
    const stop = AbortSignal.any([signal, timeout]);
    let failure: WorkspaceError | undefined;
    function terminate() {
      if (failure) return;
      failure = WorkspaceError.makeMessage(
        signal.aborted
          ? "Cancelled."
          : timeout.aborted
            ? "Command timed out."
            : "Command exceeded output limit.",
      );
      const pid = child.pid;
      if (!pid) return;
      if (windows) {
        const killer = NodeChildProcess.spawn(
          NodePath.win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
          ["/pid", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore", timeout: 5000 },
        );
        killer.on("error", () => child.kill());
        killer.on("exit", (code) => {
          if (code !== 0) child.kill();
        });
      } else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }
    function consume(chunk: Buffer) {
      size += chunk.length;
      if (size > outputLimit) terminate();
      else chunks.push(chunk);
    }
    child.stdout.on("data", consume);
    if (git) child.stderr.resume();
    else child.stderr.on("data", consume);
    child.on("error", () =>
      reject(WorkspaceError.makeMessage("Could not launch workspace command.")),
    );
    child.on("close", (code) => {
      stop.removeEventListener("abort", terminate);
      if (failure) reject(failure);
      else resolve({ code, text: Buffer.concat(chunks).toString("utf8") });
    });
    stop.addEventListener("abort", terminate, { once: true });
    if (stop.aborted) terminate();
  });
}

export async function runCommand(ctx: WorkspaceProcess, command: string) {
  const { file, args } = shellCommand(command, ctx.windows, ctx.env.SystemRoot ?? "C:\\Windows");
  const { code, text } = await execute(ctx, file, args);
  if (code !== 0)
    throw WorkspaceError.makeMessage("Command failed (exit " + (code ?? "signal") + ")\n" + text);
  return text || "Command succeeded.";
}

export async function gitDiff(ctx: WorkspaceProcess) {
  // A bare git.exe on Windows can resolve to an executable in the project.
  let git: string | undefined;
  for (const directory of (ctx.env.PATH ?? "").split(NodePath.delimiter)) {
    if (!NodePath.isAbsolute(directory)) continue;
    const candidate = NodePath.join(directory, ctx.windows ? "git.exe" : "git");
    if (
      await NodeFSP.access(candidate, NodeFSP.constants.X_OK).then(
        () => true,
        () => false,
      )
    ) {
      git = candidate;
      break;
    }
  }
  if (!git) throw WorkspaceError.makeMessage("Git unavailable.");
  // --no-ext-diff and --no-textconv still allow Git to execute clean filters.
  const filters = await execute(
    ctx,
    git,
    ["config", "--null", "--name-only", "--get-regexp", "^filter[.].*[.](clean|process|required)$"],
    true,
  );
  if (filters.code !== 0 && filters.code !== 1)
    throw WorkspaceError.makeMessage("Cannot inspect Git filters.");
  const overrides: string[] = [];
  for (const key of new Set(filters.text.split("\0"))) {
    if (!key) continue;
    if (!/^filter\.[a-zA-Z0-9._-]+\.(clean|process|required)$/.test(key))
      throw WorkspaceError.makeMessage("Unsupported Git filter.");
    overrides.push("-c", key + (key.endsWith(".required") ? "=false" : "="));
  }
  const flags = [
    "--no-pager",
    "--no-optional-locks",
    "--literal-pathspecs",
    "-c",
    "core.fsmonitor=false",
    ...overrides,
    "diff",
    "--relative",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--ignore-submodules=all",
  ];
  let revision = "HEAD";
  let raw = await execute(ctx, git, [...flags, "--raw", "-z", revision, "--", "."], true);
  if (raw.code !== 0) {
    revision = "--cached";
    raw = await execute(ctx, git, [...flags, "--raw", "-z", revision, "--", "."], true);
  }
  if (raw.code !== 0) throw WorkspaceError.makeMessage("Cannot inspect Git changes.");
  const fields = raw.text.split("\0");
  // Literal Git pathspecs also select descendants when a file has become a directory.
  const parents = new Set<string>();
  for (let i = 1; i < fields.length; i += 2) {
    const name = fields[i]!;
    for (let j = name.indexOf("/"); j >= 0; j = name.indexOf("/", j + 1))
      parents.add(name.slice(0, j));
  }
  const paths: string[] = [];
  let remaining = 20_000;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    ctx.signal.throwIfAborted();
    const header = fields[i]!;
    const name = fields[i + 1]!;
    if (
      parents.has(name) ||
      !/^:(?:100644|100755|000000) (?:100644|100755|000000) \w+ \w+ [AMD]$/.test(header) ||
      !(await diffPathAllowed(ctx.root, name, header.endsWith("D")))
    )
      continue;
    remaining -= name.length + 3;
    if (remaining < 0) throw WorkspaceError.makeMessage("Too many changed files.");
    paths.push(name);
  }
  if (!paths.length) return "No visible tracked changes.";
  const diff = await execute(ctx, git, [...flags, revision, "--", ...paths], true);
  if (diff.code !== 0) throw WorkspaceError.makeMessage("Cannot read Git changes.");
  return diff.text;
}
