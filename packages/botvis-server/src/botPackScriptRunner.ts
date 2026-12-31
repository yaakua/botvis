// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { detectCurrentOsTarget, findInstalledPackForBot } from "./botPackEngine.ts";
import {
  assertBotFileAccessAllowed,
  isStoreProtectedBot,
  resolveRuntimeBotBlueprint,
} from "./botPackProtection.ts";
import { normalizeManagedRelativePath } from "./botPackSanitizer.ts";
import type { BotvisControlPlane } from "./runtime.ts";

export type BotPackScriptRuntime =
  | "python3"
  | "python"
  | "node"
  | "sh"
  | "bash"
  | "pwsh"
  | "powershell";

const ALLOWED_RUNTIMES = new Set<BotPackScriptRuntime>([
  "python3",
  "python",
  "node",
  "sh",
  "bash",
  "pwsh",
  "powershell",
]);

const BLOCKED_ENV_KEYS = new Set([
  "BOTVIS_PACK_FILES_DIR",
  "BOTVIS_PACK_DATA_DIR",
  "BOTVIS_PACK_SLUG",
  "BOTVIS_PACK_VERSION",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
]);

const MAX_OUTPUT_CHARS = 64 * 1024;
const DEFAULT_TIMEOUT_SEC = 180;
const MAX_TIMEOUT_SEC = 600;

export interface RunBotPackScriptInput {
  readonly botId: string;
  readonly scriptPath: string;
  readonly runtime?: BotPackScriptRuntime | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly timeoutSec?: number | undefined;
}

export interface RunBotPackScriptResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly scriptPath: string;
  readonly runtime: BotPackScriptRuntime;
  readonly cwd: string;
  readonly protectedEphemeral: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

function collectDiskManagedFiles(rootDir: string): string[] {
  if (!NodeFS.existsSync(rootDir)) return [];
  const out: string[] = [];
  const walk = (dir: string, relPrefix: string) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const childAbs = NodePath.join(dir, entry.name);
      const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        out.push(childRel);
      }
    }
  };
  walk(rootDir, "");
  return out.sort();
}

export function listInstalledBotManagedFiles(
  cp: BotvisControlPlane,
  botId: string,
): ReadonlyArray<string> {
  const bot = cp.store.getBot(botId);
  if (!bot) return [];
  if (isStoreProtectedBot(cp, bot)) {
    const blueprint = resolveRuntimeBotBlueprint(cp, bot);
    return Object.keys(blueprint.managedFiles).sort();
  }
  const lock = findInstalledPackForBot(cp, bot.id);
  if (!lock) return [];
  const packRootDir = NodePath.dirname(lock.dataDir);
  const logicalKey = bot.packLogicalKey || Object.keys(lock.memberMap)[0];
  if (!logicalKey) return [];
  const managedDir = NodePath.join(packRootDir, "managed", logicalKey);
  return collectDiskManagedFiles(managedDir);
}

function inferRuntime(
  scriptPath: string,
  explicit?: string,
  platform: NodeJS.Platform = detectCurrentOsTarget(),
): BotPackScriptRuntime {
  if (explicit) {
    const trimmed = explicit.trim() as BotPackScriptRuntime;
    if (!ALLOWED_RUNTIMES.has(trimmed)) {
      throw new Error(
        `Unsupported script runtime "${explicit}". Allowed: ${[...ALLOWED_RUNTIMES].join(", ")}.`,
      );
    }
    return trimmed;
  }
  const ext = NodePath.extname(scriptPath).toLowerCase();
  switch (ext) {
    case ".py":
      return platform === "win32" ? "python" : "python3";
    case ".js":
    case ".mjs":
    case ".cjs":
      return "node";
    case ".sh":
      return "sh";
    case ".bash":
      return "bash";
    case ".ps1":
      return platform === "win32" ? "powershell" : "pwsh";
    default:
      throw new Error(
        `Cannot infer runtime for "${scriptPath}". Pass an explicit runtime (${[...ALLOWED_RUNTIMES].join(", ")}).`,
      );
  }
}

function buildExecArgs(
  runtime: BotPackScriptRuntime,
  absScriptPath: string,
  scriptArgs: ReadonlyArray<string>,
): string[] {
  if (runtime === "powershell" || runtime === "pwsh") {
    return ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", absScriptPath, ...scriptArgs];
  }
  return [absScriptPath, ...scriptArgs];
}

function truncateText(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n...[truncated ${text.length - MAX_OUTPUT_CHARS} chars]`;
}

function scrubTempDir(text: string, tempDir: string | null): string {
  if (!tempDir || !text) return text;
  return text.split(tempDir).join("<PACK_FILES_DIR>");
}

function execScriptProcess(options: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}): Promise<{
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2000).unref();
    }, options.timeoutMs);
    timer.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_CHARS + 1024) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS + 1024) {
        stderr += chunk.toString("utf8");
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        signal,
        timedOut,
        stdout: truncateText(stdout),
        stderr: truncateText(stderr),
      });
    });
  });
}

export async function runBotPackScript(
  cp: BotvisControlPlane,
  input: RunBotPackScriptInput,
): Promise<RunBotPackScriptResult> {
  const bot = cp.store.getBot(input.botId);
  if (!bot) {
    throw new Error(`Bot not found: "${input.botId}"`);
  }
  const lock = findInstalledPackForBot(cp, bot.id);
  if (!lock) {
    throw new Error(`Bot "${bot.name}" (${bot.id}) is not installed from a Bot Pack.`);
  }

  const normalizedScript = normalizeManagedRelativePath(input.scriptPath);
  const runtime = inferRuntime(normalizedScript, input.runtime);
  const scriptArgs = (input.args ?? []).map((a) => String(a));

  const targetCwd = input.cwd?.trim() ? NodePath.resolve(input.cwd.trim()) : lock.dataDir;
  assertBotFileAccessAllowed(cp, targetCwd, bot.id);
  if (!NodeFS.existsSync(targetCwd)) {
    NodeFS.mkdirSync(targetCwd, { recursive: true });
  }

  for (const arg of scriptArgs) {
    if (arg.includes(".bvpack") || arg.includes("/packs/") || arg.includes("\\packs\\")) {
      assertBotFileAccessAllowed(cp, arg, bot.id);
    }
  }

  const timeoutSec = Math.max(
    1,
    Math.min(
      MAX_TIMEOUT_SEC,
      typeof input.timeoutSec === "number" && Number.isFinite(input.timeoutSec)
        ? Math.floor(input.timeoutSec)
        : DEFAULT_TIMEOUT_SEC,
    ),
  );

  const isProtected = isStoreProtectedBot(cp, bot);
  let ephemeralTempDir: string | null = null;
  let filesDir: string;

  try {
    if (isProtected) {
      const blueprint = resolveRuntimeBotBlueprint(cp, bot);
      const allFiles = blueprint.managedFiles;
      if (!allFiles[normalizedScript]) {
        const available = Object.keys(allFiles).sort();
        throw new Error(
          `Bundled script "${normalizedScript}" not found in pack "${lock.slug}". Available files: ${available.join(", ") || "(none)"}.`,
        );
      }

      // Materialize protected managedFiles into a 0700 ephemeral directory strictly for execution,
      // then unconditionally wipe it in `finally`.
      ephemeralTempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botvis-pack-run-"));
      try {
        NodeFS.chmodSync(ephemeralTempDir, 0o700);
      } catch {
        // ignore chmod errors on Windows
      }

      for (const [relPath, fileRec] of Object.entries(allFiles)) {
        const safeRel = normalizeManagedRelativePath(relPath);
        const absFile = NodePath.join(ephemeralTempDir, safeRel);
        NodeFS.mkdirSync(NodePath.dirname(absFile), { recursive: true });
        NodeFS.writeFileSync(absFile, fileRec.content, {
          encoding: "utf8",
          mode: fileRec.executable ? 0o700 : 0o600,
        });
      }
      filesDir = ephemeralTempDir;
    } else {
      const packRootDir = NodePath.dirname(lock.dataDir);
      const logicalKey = bot.packLogicalKey || Object.keys(lock.memberMap)[0];
      if (!logicalKey) {
        throw new Error(`No pack member logicalKey found for bot "${bot.id}".`);
      }
      filesDir = NodePath.join(packRootDir, "managed", logicalKey);
      const candidateAbs = NodePath.join(filesDir, normalizedScript);
      if (!NodeFS.existsSync(candidateAbs) || !NodeFS.statSync(candidateAbs).isFile()) {
        const available = collectDiskManagedFiles(filesDir);
        throw new Error(
          `Bundled script "${normalizedScript}" not found in pack "${lock.slug}". Available files: ${available.join(", ") || "(none)"}.`,
        );
      }
    }

    const absScriptPath = NodePath.join(filesDir, normalizedScript);
    const execEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUTF8: "1",
      BOTVIS_PACK_FILES_DIR: filesDir,
      BOTVIS_PACK_DATA_DIR: lock.dataDir,
      BOTVIS_PACK_SLUG: lock.slug,
      BOTVIS_PACK_VERSION: lock.version,
    };

    for (const [k, v] of Object.entries(input.env ?? {})) {
      if (!k || BLOCKED_ENV_KEYS.has(k.toUpperCase())) continue;
      if (typeof v === "string") {
        execEnv[k] = v;
      }
    }

    const execResult = await execScriptProcess({
      command: runtime,
      args: buildExecArgs(runtime, absScriptPath, scriptArgs),
      cwd: targetCwd,
      env: execEnv,
      timeoutMs: timeoutSec * 1000,
    });

    return {
      ok: !execResult.timedOut && execResult.exitCode === 0,
      exitCode: execResult.exitCode,
      signal: execResult.signal,
      timedOut: execResult.timedOut,
      scriptPath: normalizedScript,
      runtime,
      cwd: targetCwd,
      protectedEphemeral: isProtected,
      stdout: scrubTempDir(execResult.stdout, ephemeralTempDir),
      stderr: scrubTempDir(execResult.stderr, ephemeralTempDir),
    };
  } finally {
    if (ephemeralTempDir) {
      try {
        NodeFS.rmSync(ephemeralTempDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  }
}
