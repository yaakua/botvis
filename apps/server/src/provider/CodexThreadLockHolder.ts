import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Stream from "effect/Stream";

const LOCK_INSPECT_TIMEOUT = "1500 millis" as const;
const MAX_PARENT_HOPS = 3;

export function identifyCodexLockHolderApp(commandLine: string): string | undefined {
  const normalized = commandLine.trim();
  if (normalized.length === 0) return undefined;

  if (/ChatGPT\.app/i.test(normalized) || /\/Codex\.app\//i.test(normalized)) {
    return "ChatGPT";
  }
  if (/Cursor\.app/i.test(normalized) || /\bcursor\b/i.test(normalized)) {
    return "Cursor";
  }
  if (
    /Visual Studio Code\.app/i.test(normalized) ||
    /\/Code\.app\//i.test(normalized) ||
    /\bcode-insiders\b/i.test(normalized)
  ) {
    return "VS Code";
  }
  if (/Windsurf\.app/i.test(normalized)) {
    return "Windsurf";
  }
  if (/Antigravity\.app/i.test(normalized)) {
    return "Antigravity";
  }
  return undefined;
}

export function formatCodexThreadInUseMessage(holderName: string | undefined): string {
  if (holderName !== undefined && holderName.trim().length > 0) {
    return `This conversation is currently open in ${holderName}. Only one app can send messages to it at a time. You can take over and continue here in Botvis with your full history, or close ${holderName} and try again.`;
  }
  return "This conversation is currently open in another app (such as ChatGPT, Codex CLI, or an IDE extension). Only one app can send messages to it at a time. You can take over and continue here in Botvis with your full history, or close that app and try again.";
}

export function parseLsofPids(stdout: string): ReadonlyArray<number> {
  const pids: Array<number> = [];
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith("p")) continue;
    const pid = Number.parseInt(line.slice(1), 10);
    if (Number.isFinite(pid) && pid > 0) pids.push(pid);
  }
  return pids;
}

function runCommandStdout(
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  command: string,
  args: ReadonlyArray<string>,
): Effect.Effect<string | undefined> {
  return Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(command, [...args]));
      const chunks = yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString);
      const exitCode = yield* handle.exitCode;
      return exitCode === 0 ? chunks : undefined;
    }),
  ).pipe(
    Effect.timeoutOption(LOCK_INSPECT_TIMEOUT),
    Effect.map((option) => (option._tag === "Some" ? option.value : undefined)),
    Effect.orElseSucceed(() => undefined),
  );
}

function readProcessInfo(
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  pid: number,
): Effect.Effect<{ readonly ppid: number; readonly command: string } | undefined> {
  return runCommandStdout(spawner, "ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)]).pipe(
    Effect.map((stdout) => {
      if (stdout === undefined) return undefined;
      const line = stdout
        .split(/\r?\n/u)
        .map((entry) => entry.trim())
        .find((entry) => entry.length > 0);
      if (line === undefined) return undefined;
      const match = /^(\d+)\s+(.+)$/u.exec(line);
      if (match === null) return undefined;
      const ppid = Number.parseInt(match[1] ?? "", 10);
      const command = match[2]?.trim() ?? "";
      if (!Number.isFinite(ppid) || command.length === 0) return undefined;
      return { ppid, command };
    }),
  );
}

/**
 * Best-effort read-only lookup of which external app currently holds Codex's
 * per-thread writer lock file. Never fails or modifies the lock file.
 */
export function detectCodexThreadLockHolder(input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly path: Path.Path;
  readonly sharedHomePath: string;
  readonly nativeThreadId: string;
  readonly platform: NodeJS.Platform;
  readonly currentPid: number;
}): Effect.Effect<string | undefined> {
  if (input.platform === "win32") return Effect.undefined;
  if (!/^[A-Za-z0-9._-]+$/u.test(input.nativeThreadId)) return Effect.undefined;

  const lockPath = input.path.join(
    input.sharedHomePath,
    "thread-writer-locks",
    `${input.nativeThreadId}.lock`,
  );
  return Effect.gen(function* () {
    const stdout = yield* runCommandStdout(input.spawner, "lsof", ["-F", "p", "--", lockPath]);
    if (stdout === undefined) return undefined;
    const pids = parseLsofPids(stdout).filter((pid) => pid !== input.currentPid);
    for (const pid of pids) {
      let currentPid = pid;
      let sawCodexBinary = false;
      for (let hop = 0; hop <= MAX_PARENT_HOPS && currentPid > 1; hop += 1) {
        const info = yield* readProcessInfo(input.spawner, currentPid);
        if (info === undefined) break;
        const app = identifyCodexLockHolderApp(info.command);
        if (app !== undefined) return app;
        if (/\bcodex\b/i.test(info.command)) sawCodexBinary = true;
        if (info.ppid === currentPid) break;
        currentPid = info.ppid;
      }
      if (sawCodexBinary) return "Codex CLI";
    }
    return undefined;
  });
}
