// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeStringDecoder from "node:string_decoder";
import { id } from "./id.ts";
import { redactString } from "./keychain.ts";
import type {
  QuickCommand,
  QuickCommandRun,
  QuickCommandRunStatus,
  QuickCommandScope,
  QuickCommandStore,
  QuickCommandTriggeredBy,
} from "./quick-command-store.ts";

export const QUICK_COMMAND_MAX_LOG_BYTES = 10 * 1024 * 1024;
export const QUICK_COMMAND_MEMORY_TAIL_BYTES = 256 * 1024;
export const QUICK_COMMAND_SUMMARY_LINES = 12;
const MAX_EXITED_BACKGROUND_RUNS = 50;
const SIGKILL_FALLBACK_MS = 3000;
const DEFAULT_READ_LOGS_LIMIT = 64 * 1024;
const MAX_READ_LOGS_LIMIT = 1024 * 1024;

const EXTRA_LOG_SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // Redact JWTs first while Bearer prefix is still visible if present.
  {
    pattern: /\bBearer\s+eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/gi,
    replacement: "Bearer [REDACTED:TOKEN]",
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g,
    replacement: "[REDACTED:JWT]",
  },
  {
    pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{12,}\b/g,
    replacement: "[REDACTED:GITHUB_TOKEN]",
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED:AWS_KEY]",
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: "[REDACTED:API_KEY]",
  },
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: "[REDACTED:SLACK_TOKEN]",
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
    replacement: "Bearer [REDACTED:TOKEN]",
  },
];

export function redactQuickCommandLog(text: string, knownSecrets: readonly string[] = []): string {
  if (!text) return text;
  let output = text;
  for (const rule of EXTRA_LOG_SECRET_PATTERNS) {
    rule.pattern.lastIndex = 0;
    output = output.replace(rule.pattern, rule.replacement);
    rule.pattern.lastIndex = 0;
  }
  return redactString(output, knownSecrets).redacted;
}

export interface QuickCommandRunnerOptions {
  logsDir: string;
  store: QuickCommandStore;
  now?: (() => Date) | undefined;
}

export interface StartQuickCommandRunInput {
  command: QuickCommand;
  cwd: string;
  triggeredBy: QuickCommandTriggeredBy;
  env?: Record<string, string | undefined> | undefined;
}

export type QuickCommandRunEvent =
  | {
      type: "chunk";
      seq: number;
      text: string;
      offset: number;
    }
  | {
      type: "exit";
      run: QuickCommandRun;
    };

export type QuickCommandRunListener = (event: QuickCommandRunEvent) => void;

export type SessionBackgroundTriggeredBy = "user" | "bot_ui" | "project_ui" | "session_ai";

export interface SessionBackgroundRun {
  id: string;
  label: string;
  scope: QuickCommandScope;
  projectId: string | null;
  botId: string | null;
  conversationId: string | null;
  threadId: string | null;
  command: string;
  cwd: string;
  status: QuickCommandRunStatus;
  pid: number | null;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  summaryTail: string | null;
  triggeredBy: SessionBackgroundTriggeredBy;
}

export interface StartSessionBackgroundRunInput {
  label: string;
  scope: QuickCommandScope;
  projectId?: string | null | undefined;
  botId?: string | null | undefined;
  conversationId?: string | null | undefined;
  threadId?: string | null | undefined;
  command: string;
  cwd: string;
  triggeredBy: SessionBackgroundTriggeredBy;
  env?: Record<string, string | undefined> | undefined;
}

export interface ListSessionBackgroundRunsFilter {
  scope?: QuickCommandScope | undefined;
  projectId?: string | undefined;
  botId?: string | undefined;
  conversationId?: string | undefined;
  threadId?: string | undefined;
}

export type SessionBackgroundRunEvent =
  | {
      type: "chunk";
      seq: number;
      text: string;
      offset: number;
    }
  | {
      type: "exit";
      run: SessionBackgroundRun;
    };

export type SessionBackgroundRunListener = (event: SessionBackgroundRunEvent) => void;

export interface ReadQuickCommandLogsOptions {
  offset?: number | undefined;
  limit?: number | undefined;
}

export interface QuickCommandLogsResult {
  runId: string;
  content: string;
  offset: number;
  nextOffset: number;
  totalBytes: number;
  truncated: boolean;
  hasMore: boolean;
}

interface ManagedProcessState<TRun, TEvent> {
  run: TRun;
  child: NodeChildProcess.ChildProcess;
  pid: number | null;
  startedAtMs: number;
  logFd: number;
  logPath: string;
  bytesWrittenToFile: number;
  logTruncated: boolean;
  seq: number;
  tailBuffer: Buffer;
  subscribers: Set<(event: TEvent) => void>;
  stopRequested: boolean;
  killIssued: boolean;
  settled: boolean;
  sigkillTimer: ReturnType<typeof setTimeout> | null;
  exitPromise: Promise<TRun>;
  resolveExit: (run: TRun) => void;
}

type ActiveRunState = ManagedProcessState<QuickCommandRun, QuickCommandRunEvent>;
type ActiveBackgroundRunState = ManagedProcessState<
  SessionBackgroundRun,
  SessionBackgroundRunEvent
>;

interface ExitedBackgroundRunRecord {
  run: SessionBackgroundRun;
  logPath: string;
  logTruncated: boolean;
}

function sliceTailBuffer(buffer: Buffer, maxBytes: number): Buffer {
  if (buffer.byteLength <= maxBytes) return buffer;
  let start = buffer.byteLength - maxBytes;
  // Advance past UTF-8 continuation bytes so tail text does not begin mid-codepoint.
  while (start < buffer.byteLength && ((buffer[start] ?? 0) & 0xc0) === 0x80) {
    start += 1;
  }
  return buffer.subarray(start);
}

function buildSummaryTail(tailBuffer: Buffer): string | null {
  if (tailBuffer.byteLength === 0) return null;
  const trimmed = tailBuffer.toString("utf8").replace(/(?:\r?\n)+$/, "");
  if (trimmed.length === 0) return null;
  const lines = trimmed.split(/\r?\n/).slice(-QUICK_COMMAND_SUMMARY_LINES);
  const joined = lines.join("\n").trimEnd();
  return joined.length > 0 ? joined : null;
}

function sliceUtf8ToMaxBytes(text: string, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const full = Buffer.from(text, "utf8");
  if (full.byteLength <= maxBytes) return full;
  let end = maxBytes;
  while (end > 0 && ((full[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return full.subarray(0, end);
}

function readLogFileChunk(
  runId: string,
  logPath: string,
  logTruncatedHint: boolean | undefined,
  options: ReadQuickCommandLogsOptions = {},
): QuickCommandLogsResult {
  if (!NodeFS.existsSync(logPath)) {
    return {
      runId,
      content: "",
      offset: 0,
      nextOffset: 0,
      totalBytes: 0,
      truncated: false,
      hasMore: false,
    };
  }

  const stat = NodeFS.statSync(logPath);
  const totalBytes = stat.size;
  const rawOffset = options.offset ?? 0;
  const startOffset = Math.max(0, Math.min(totalBytes, Math.floor(rawOffset)));
  const rawLimit = options.limit ?? DEFAULT_READ_LOGS_LIMIT;
  const limit = Math.max(1, Math.min(MAX_READ_LOGS_LIMIT, Math.floor(rawLimit)));
  const bytesToRead = Math.min(limit, Math.max(0, totalBytes - startOffset));

  let content = "";
  let bytesRead = 0;
  if (bytesToRead > 0) {
    const buffer = Buffer.allocUnsafe(bytesToRead);
    const fd = NodeFS.openSync(logPath, "r");
    try {
      bytesRead = NodeFS.readSync(fd, buffer, 0, bytesToRead, startOffset);
    } finally {
      NodeFS.closeSync(fd);
    }
    content = buffer.toString("utf8", 0, bytesRead);
  }

  const nextOffset = startOffset + bytesRead;
  const truncated = logTruncatedHint ?? totalBytes >= QUICK_COMMAND_MAX_LOG_BYTES;
  return {
    runId,
    content,
    offset: startOffset,
    nextOffset,
    totalBytes,
    truncated,
    hasMore: nextOffset < totalBytes,
  };
}

export class QuickCommandRunner {
  readonly logsDir: string;
  private readonly store: QuickCommandStore;
  private readonly now: () => Date;
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeBackgroundRuns = new Map<string, ActiveBackgroundRunState>();
  private readonly exitedBackgroundRuns = new Map<string, ExitedBackgroundRunRecord>();
  private closed = false;

  constructor(options: QuickCommandRunnerOptions);
  constructor(logsDir: string, store: QuickCommandStore, now?: () => Date);
  constructor(
    logsDirOrOptions: string | QuickCommandRunnerOptions,
    store?: QuickCommandStore,
    now?: () => Date,
  ) {
    if (typeof logsDirOrOptions === "string") {
      if (!store) {
        throw new Error("QuickCommandRunner requires store");
      }
      this.logsDir = logsDirOrOptions;
      this.store = store;
      this.now = now ?? (() => new Date());
    } else {
      this.logsDir = logsDirOrOptions.logsDir;
      this.store = logsDirOrOptions.store;
      this.now = logsDirOrOptions.now ?? (() => new Date());
    }
  }

  startRun(input: StartQuickCommandRunInput): QuickCommandRun {
    if (this.closed) {
      throw new Error("QuickCommandRunner is closed");
    }

    NodeFS.mkdirSync(this.logsDir, { recursive: true });
    const runId = id("qcrun");
    const logPath = NodePath.join(this.logsDir, `${runId}.log`);
    const logFd = NodeFS.openSync(logPath, "a");

    const startedDate = this.now();
    const startedAt = startedDate.toISOString();
    const isWin = NodeProcess.platform === "win32";

    const child = NodeChildProcess.spawn(input.command.command, {
      cwd: input.cwd,
      shell: true,
      detached: !isWin,
      windowsHide: isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: input.env ? { ...NodeProcess.env, ...input.env } : NodeProcess.env,
    });

    const pid = child.pid ?? null;
    const initialRun = this.store.createRun({
      id: runId,
      commandId: input.command.id,
      commandName: input.command.name,
      scope: input.command.scope,
      projectId: input.command.projectId,
      botId: input.command.botId,
      commandSnapshot: input.command.command,
      cwd: input.cwd,
      status: "running",
      pid,
      startedAt,
      logPath,
      triggeredBy: input.triggeredBy,
    });

    let resolveExit!: (run: QuickCommandRun) => void;
    const exitPromise = new Promise<QuickCommandRun>((resolve) => {
      resolveExit = resolve;
    });

    const active: ActiveRunState = {
      run: initialRun,
      child,
      pid,
      startedAtMs: startedDate.getTime(),
      logFd,
      logPath,
      bytesWrittenToFile: 0,
      logTruncated: false,
      seq: 0,
      tailBuffer: Buffer.alloc(0),
      subscribers: new Set(),
      stopRequested: false,
      killIssued: false,
      settled: false,
      sigkillTimer: null,
      exitPromise,
      resolveExit,
    };
    this.activeRuns.set(runId, active);

    this.attachProcessStreams(
      active,
      ({ exitCode, forcedFailure, finishedAt, durationMs, summaryTail }) => {
        const status = active.stopRequested
          ? "stopped"
          : !forcedFailure && exitCode === 0
            ? "succeeded"
            : "failed";

        let finalizedRun: QuickCommandRun;
        try {
          finalizedRun = this.store.updateRun(runId, {
            status,
            exitCode,
            finishedAt,
            durationMs,
            summaryTail,
          });
        } catch {
          finalizedRun = {
            ...active.run,
            status,
            exitCode,
            finishedAt,
            durationMs,
            summaryTail,
          };
        }

        active.run = finalizedRun;
        this.activeRuns.delete(runId);

        const exitEvent: QuickCommandRunEvent = { type: "exit", run: finalizedRun };
        for (const listener of Array.from(active.subscribers)) {
          listener(exitEvent);
        }
        active.subscribers.clear();
        active.resolveExit(finalizedRun);
      },
    );

    return initialRun;
  }

  startBackgroundRun(input: StartSessionBackgroundRunInput): SessionBackgroundRun {
    if (this.closed) {
      throw new Error("QuickCommandRunner is closed");
    }

    const bgLogsDir = NodePath.join(this.logsDir, "bg");
    NodeFS.mkdirSync(bgLogsDir, { recursive: true });
    const runId = id("bgrun");
    const logPath = NodePath.join(bgLogsDir, `${runId}.log`);
    const logFd = NodeFS.openSync(logPath, "a");

    const startedDate = this.now();
    const startedAt = startedDate.toISOString();
    const isWin = NodeProcess.platform === "win32";

    const child = NodeChildProcess.spawn(input.command, {
      cwd: input.cwd,
      shell: true,
      detached: !isWin,
      windowsHide: isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: input.env ? { ...NodeProcess.env, ...input.env } : NodeProcess.env,
    });

    const pid = child.pid ?? null;
    const initialRun: SessionBackgroundRun = {
      id: runId,
      label: input.label.trim() || input.command,
      scope: input.scope,
      projectId: input.projectId ?? null,
      botId: input.botId ?? null,
      conversationId: input.conversationId ?? null,
      threadId: input.threadId ?? null,
      command: input.command,
      cwd: input.cwd,
      status: "running",
      pid,
      exitCode: null,
      startedAt,
      finishedAt: null,
      durationMs: null,
      summaryTail: null,
      triggeredBy: input.triggeredBy,
    };

    let resolveExit!: (run: SessionBackgroundRun) => void;
    const exitPromise = new Promise<SessionBackgroundRun>((resolve) => {
      resolveExit = resolve;
    });

    const active: ActiveBackgroundRunState = {
      run: initialRun,
      child,
      pid,
      startedAtMs: startedDate.getTime(),
      logFd,
      logPath,
      bytesWrittenToFile: 0,
      logTruncated: false,
      seq: 0,
      tailBuffer: Buffer.alloc(0),
      subscribers: new Set(),
      stopRequested: false,
      killIssued: false,
      settled: false,
      sigkillTimer: null,
      exitPromise,
      resolveExit,
    };
    this.activeBackgroundRuns.set(runId, active);

    this.attachProcessStreams(
      active,
      ({ exitCode, forcedFailure, finishedAt, durationMs, summaryTail }) => {
        const status: QuickCommandRunStatus = active.stopRequested
          ? "stopped"
          : !forcedFailure && exitCode === 0
            ? "succeeded"
            : "failed";

        const finalizedRun: SessionBackgroundRun = {
          ...active.run,
          status,
          exitCode,
          finishedAt,
          durationMs,
          summaryTail,
        };

        active.run = finalizedRun;
        // Remove immediately from active list on exit/stop; keep bounded ring for log viewing & restart.
        this.activeBackgroundRuns.delete(runId);
        this.recordExitedBackgroundRun({
          run: finalizedRun,
          logPath: active.logPath,
          logTruncated: active.logTruncated,
        });

        const exitEvent: SessionBackgroundRunEvent = { type: "exit", run: finalizedRun };
        for (const listener of Array.from(active.subscribers)) {
          listener(exitEvent);
        }
        active.subscribers.clear();
        active.resolveExit(finalizedRun);
      },
    );

    return initialRun;
  }

  private recordExitedBackgroundRun(record: ExitedBackgroundRunRecord): void {
    this.exitedBackgroundRuns.delete(record.run.id);
    this.exitedBackgroundRuns.set(record.run.id, record);
    while (this.exitedBackgroundRuns.size > MAX_EXITED_BACKGROUND_RUNS) {
      const oldestKey = this.exitedBackgroundRuns.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.exitedBackgroundRuns.get(oldestKey);
      this.exitedBackgroundRuns.delete(oldestKey);
      if (oldest) {
        try {
          if (NodeFS.existsSync(oldest.logPath)) {
            NodeFS.unlinkSync(oldest.logPath);
          }
        } catch {
          // Best-effort cleanup of evicted ephemeral logs.
        }
      }
    }
  }

  private attachProcessStreams<
    TRun,
    TEvent extends { type: "chunk"; seq: number; text: string; offset: number },
  >(
    active: ManagedProcessState<TRun, TEvent>,
    onFinalize: (summary: {
      exitCode: number | null;
      forcedFailure: boolean;
      finishedAt: string;
      durationMs: number;
      summaryTail: string | null;
    }) => void,
  ): void {
    const stdoutDecoder = new NodeStringDecoder.StringDecoder("utf8");
    const stderrDecoder = new NodeStringDecoder.StringDecoder("utf8");

    const appendText = (rawText: string) => {
      if (!rawText || active.settled) return;
      const redacted = redactQuickCommandLog(rawText);
      const chunkBuf = Buffer.from(redacted, "utf8");

      if (!active.logTruncated) {
        const remaining = QUICK_COMMAND_MAX_LOG_BYTES - active.bytesWrittenToFile;
        if (remaining > 0) {
          const toWrite =
            chunkBuf.byteLength <= remaining ? chunkBuf : sliceUtf8ToMaxBytes(redacted, remaining);
          if (toWrite.byteLength > 0) {
            NodeFS.writeSync(active.logFd, toWrite);
            active.bytesWrittenToFile += toWrite.byteLength;
          }
        }
        if (chunkBuf.byteLength > remaining) {
          active.logTruncated = true;
        }
      }

      active.tailBuffer = sliceTailBuffer(
        Buffer.concat([active.tailBuffer, chunkBuf]),
        QUICK_COMMAND_MEMORY_TAIL_BYTES,
      );

      active.seq += 1;
      const event = {
        type: "chunk" as const,
        seq: active.seq,
        text: redacted,
        offset: active.bytesWrittenToFile,
      } as TEvent;
      for (const listener of Array.from(active.subscribers)) {
        listener(event);
      }
    };

    const finalize = (exitCode: number | null, forcedFailure = false) => {
      if (active.settled) return;
      active.settled = true;

      if (active.sigkillTimer) {
        clearTimeout(active.sigkillTimer);
        active.sigkillTimer = null;
      }

      try {
        NodeFS.closeSync(active.logFd);
      } catch {
        // Ignore if already closed during shutdown.
      }

      const finishedDate = this.now();
      const finishedAt = finishedDate.toISOString();
      const durationMs = Math.max(0, finishedDate.getTime() - active.startedAtMs);
      const summaryTail = buildSummaryTail(active.tailBuffer);

      onFinalize({
        exitCode,
        forcedFailure,
        finishedAt,
        durationMs,
        summaryTail,
      });
    };

    active.child.stdout?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);
      appendText(text);
    });

    active.child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : stderrDecoder.write(chunk);
      appendText(text);
    });

    active.child.on("error", (err) => {
      appendText(`${stdoutDecoder.end()}${stderrDecoder.end()}[spawn error] ${err.message}\n`);
      finalize(null, true);
    });

    active.child.on("close", (code) => {
      appendText(`${stdoutDecoder.end()}${stderrDecoder.end()}`);
      finalize(code ?? null, false);
    });
  }

  async stopRun(runId: string): Promise<QuickCommandRun> {
    const active = this.activeRuns.get(runId);
    if (!active) {
      const stored = this.store.getRun(runId);
      if (!stored) {
        throw new Error(`Quick command run ${runId} not found`);
      }
      if (stored.status !== "running") {
        return stored;
      }
      const nowDate = this.now();
      const startedMs = Date.parse(stored.startedAt);
      return this.store.updateRun(runId, {
        status: "stopped",
        finishedAt: nowDate.toISOString(),
        durationMs: Number.isFinite(startedMs) ? Math.max(0, nowDate.getTime() - startedMs) : 0,
      });
    }

    active.stopRequested = true;
    if (active.pid !== null && !active.killIssued) {
      active.killIssued = true;
      this.terminateProcessTree(active);
    }

    return await active.exitPromise;
  }

  async stopBackgroundRun(runId: string): Promise<SessionBackgroundRun> {
    const active = this.activeBackgroundRuns.get(runId);
    if (!active) {
      const exited = this.exitedBackgroundRuns.get(runId);
      if (exited) {
        return exited.run;
      }
      throw new Error(`Session background run ${runId} not found`);
    }

    active.stopRequested = true;
    if (active.pid !== null && !active.killIssued) {
      active.killIssued = true;
      this.terminateProcessTree(active);
    }

    return await active.exitPromise;
  }

  async restartBackgroundRun(
    runId: string,
    override?: {
      triggeredBy?: SessionBackgroundTriggeredBy | undefined;
      env?: Record<string, string | undefined> | undefined;
    },
  ): Promise<SessionBackgroundRun> {
    const existing = this.getBackgroundRun(runId);
    if (!existing) {
      throw new Error(`Session background run ${runId} not found`);
    }

    if (this.activeBackgroundRuns.has(runId)) {
      await this.stopBackgroundRun(runId);
    }

    return this.startBackgroundRun({
      label: existing.label,
      scope: existing.scope,
      projectId: existing.projectId,
      botId: existing.botId,
      conversationId: existing.conversationId,
      threadId: existing.threadId,
      command: existing.command,
      cwd: existing.cwd,
      triggeredBy: override?.triggeredBy ?? existing.triggeredBy,
      env: override?.env,
    });
  }

  private terminateProcessTree<TRun, TEvent>(active: ManagedProcessState<TRun, TEvent>): void {
    const pid = active.pid;
    if (pid === null) return;

    if (NodeProcess.platform === "win32") {
      NodeChildProcess.execFile("taskkill", ["/T", "/F", "/PID", String(pid)], () => {
        // Ignore exit status if the process tree has already terminated.
      });
      return;
    }

    try {
      NodeProcess.kill(-pid, "SIGTERM");
    } catch {
      try {
        active.child.kill("SIGTERM");
      } catch {
        // Process already exited.
      }
    }

    active.sigkillTimer = setTimeout(() => {
      if (active.settled) return;
      try {
        NodeProcess.kill(-pid, "SIGKILL");
      } catch {
        try {
          active.child.kill("SIGKILL");
        } catch {
          // Process already exited.
        }
      }
    }, SIGKILL_FALLBACK_MS);
    active.sigkillTimer.unref();
  }

  subscribeRun(runId: string, listener: QuickCommandRunListener): () => void {
    const active = this.activeRuns.get(runId);
    if (active) {
      active.subscribers.add(listener);
      return () => {
        active.subscribers.delete(listener);
      };
    }

    const stored = this.store.getRun(runId);
    let unsubscribed = false;
    if (stored && stored.status !== "running") {
      queueMicrotask(() => {
        if (!unsubscribed) {
          listener({ type: "exit", run: stored });
        }
      });
    }
    return () => {
      unsubscribed = true;
    };
  }

  getActiveRunForCommand(commandId: string): QuickCommandRun | null {
    for (const active of this.activeRuns.values()) {
      if (active.run.commandId === commandId && !active.settled) {
        return active.run;
      }
    }
    return null;
  }

  getActiveRun(runId: string): QuickCommandRun | null {
    const active = this.activeRuns.get(runId);
    return active && !active.settled ? active.run : null;
  }

  listActiveBackgroundRuns(filter: ListSessionBackgroundRunsFilter = {}): SessionBackgroundRun[] {
    const results: SessionBackgroundRun[] = [];
    for (const active of this.activeBackgroundRuns.values()) {
      if (active.settled) continue;
      const run = active.run;
      if (filter.scope && run.scope !== filter.scope) continue;
      if (filter.projectId !== undefined && run.projectId !== filter.projectId) continue;
      if (filter.botId !== undefined && run.botId !== filter.botId) continue;
      if (filter.conversationId !== undefined && run.conversationId !== filter.conversationId) {
        continue;
      }
      if (filter.threadId !== undefined && run.threadId !== filter.threadId) continue;
      results.push(run);
    }
    results.sort((a, b) => (a.startedAt > b.startedAt ? -1 : a.startedAt < b.startedAt ? 1 : 0));
    return results;
  }

  getBackgroundRun(runId: string): SessionBackgroundRun | null {
    const active = this.activeBackgroundRuns.get(runId);
    if (active) return active.run;
    const exited = this.exitedBackgroundRuns.get(runId);
    return exited ? exited.run : null;
  }

  subscribeBackgroundRun(runId: string, listener: SessionBackgroundRunListener): () => void {
    const active = this.activeBackgroundRuns.get(runId);
    if (active) {
      active.subscribers.add(listener);
      return () => {
        active.subscribers.delete(listener);
      };
    }

    const exited = this.exitedBackgroundRuns.get(runId);
    let unsubscribed = false;
    if (exited) {
      queueMicrotask(() => {
        if (!unsubscribed) {
          listener({ type: "exit", run: exited.run });
        }
      });
    }
    return () => {
      unsubscribed = true;
    };
  }

  readLogs(runId: string, options: ReadQuickCommandLogsOptions = {}): QuickCommandLogsResult {
    const active = this.activeRuns.get(runId);
    const run = active?.run ?? this.store.getRun(runId);
    if (!run) {
      throw new Error(`Quick command run ${runId} not found`);
    }

    return readLogFileChunk(runId, run.logPath, active?.logTruncated, options);
  }

  readBackgroundRunLogs(
    runId: string,
    options: ReadQuickCommandLogsOptions = {},
  ): QuickCommandLogsResult {
    const active = this.activeBackgroundRuns.get(runId);
    if (active) {
      return readLogFileChunk(runId, active.logPath, active.logTruncated, options);
    }
    const exited = this.exitedBackgroundRuns.get(runId);
    if (!exited) {
      throw new Error(`Session background run ${runId} not found`);
    }
    return readLogFileChunk(runId, exited.logPath, exited.logTruncated, options);
  }

  private forceKillAndCloseActive<TRun, TEvent>(
    active: ManagedProcessState<TRun, TEvent>,
    finalizeRun: (run: TRun) => TRun,
  ): void {
    active.settled = true;
    active.stopRequested = true;
    if (active.sigkillTimer) {
      clearTimeout(active.sigkillTimer);
      active.sigkillTimer = null;
    }
    if (active.pid !== null) {
      if (NodeProcess.platform === "win32") {
        NodeChildProcess.execFile("taskkill", ["/T", "/F", "/PID", String(active.pid)], () => {
          // Best-effort cleanup on close.
        });
      } else {
        try {
          NodeProcess.kill(-active.pid, "SIGKILL");
        } catch {
          try {
            active.child.kill("SIGKILL");
          } catch {
            // Ignore if process already exited.
          }
        }
      }
    }
    try {
      NodeFS.closeSync(active.logFd);
    } catch {
      // Ignore if already closed.
    }
    active.subscribers.clear();
    active.resolveExit(finalizeRun(active.run));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    const closedAt = this.now().toISOString();
    for (const active of Array.from(this.activeRuns.values())) {
      this.forceKillAndCloseActive(active, (run) => ({
        ...run,
        status: "stopped" as const,
        finishedAt: run.finishedAt ?? closedAt,
      }));
    }
    this.activeRuns.clear();

    for (const active of Array.from(this.activeBackgroundRuns.values())) {
      this.forceKillAndCloseActive(active, (run) => ({
        ...run,
        status: "stopped" as const,
        finishedAt: run.finishedAt ?? closedAt,
      }));
      try {
        if (NodeFS.existsSync(active.logPath)) {
          NodeFS.unlinkSync(active.logPath);
        }
      } catch {
        // Best-effort cleanup of ephemeral logs on close.
      }
    }
    this.activeBackgroundRuns.clear();

    for (const exited of Array.from(this.exitedBackgroundRuns.values())) {
      try {
        if (NodeFS.existsSync(exited.logPath)) {
          NodeFS.unlinkSync(exited.logPath);
        }
      } catch {
        // Best-effort cleanup of ephemeral logs on close.
      }
    }
    this.exitedBackgroundRuns.clear();

    try {
      this.store.markStaleRunsStopped();
    } catch {
      // Store database may already be closed during teardown.
    }
  }
}
