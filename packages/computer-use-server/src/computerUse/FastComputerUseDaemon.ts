// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

export interface FastCuWindowRecord {
  readonly app: string;
  readonly bundleId: string;
  readonly title: string;
  readonly pid: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FastCuCandidateRecord {
  readonly cid: string;
  readonly action: "click" | "focus_window";
  readonly kind: string;
  readonly label: string;
  readonly score: number;
  readonly elementId?: string | null;
  readonly x?: number | null;
  readonly y?: number | null;
  readonly secure: boolean;
}

export interface FastCuSnapshotResponse {
  readonly ok: boolean;
  readonly version: number;
  readonly app: string;
  readonly bundleId: string;
  readonly pid: number;
  readonly windowTitle: string;
  readonly elapsedMs: number;
  readonly nodesVisited: number;
  readonly axCount: number;
  readonly ocrCount: number;
  readonly windows: ReadonlyArray<FastCuWindowRecord>;
  readonly candidates: ReadonlyArray<FastCuCandidateRecord>;
  readonly payloadBytesEstimate: number;
  readonly note?: string | null;
}

export interface FastCuCaptureJpegResponse {
  readonly ok: boolean;
  readonly app: string;
  readonly bundleId: string;
  readonly jpegBase64?: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly elapsedMs: number;
  readonly note?: string | null;
}

export interface FastCuActionRequest {
  readonly action:
    | "open_app"
    | "focus_window"
    | "open_url"
    | "click"
    | "key_combo"
    | "type_text"
    | "scroll";
  readonly app?: string;
  readonly url?: string;
  readonly x?: number;
  readonly y?: number;
  readonly double?: boolean;
  readonly expectFocus?: boolean;
  readonly key?: string;
  readonly modifiers?: ReadonlyArray<string>;
  readonly text?: string;
  readonly direction?: "up" | "down" | "left" | "right";
  readonly amount?: number;
  readonly bundleId?: string;
  readonly secure?: boolean;
  readonly dryRun?: boolean;
}

export interface FastCuActionResponse {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly blocked: boolean;
  readonly reason?: string | null;
  readonly action: string;
  readonly verified?: boolean | null;
  readonly elapsedMs: number;
}

export interface FastCuPingResponse {
  readonly ok: boolean;
  readonly axTrusted: boolean;
  readonly screenCapture: boolean;
  readonly elapsedMs: number;
}

export interface FastCuDaemonDriver {
  readonly ping: () => Promise<FastCuPingResponse>;
  readonly snapshot: (input: {
    readonly app?: string;
    readonly goal?: string;
    readonly limit?: number;
    readonly enableOcr?: boolean;
  }) => Promise<FastCuSnapshotResponse>;
  readonly captureWindowJpeg?: (input?: {
    readonly app?: string;
    readonly maxSide?: number;
  }) => Promise<FastCuCaptureJpegResponse>;
  readonly act: (input: FastCuActionRequest) => Promise<FastCuActionResponse>;
  readonly stop: () => Promise<void>;
}

const DEFAULT_SWIFT_SOURCE = NodePath.resolve(
  import.meta.dirname,
  "..",
  "..",
  "native",
  "fast-cu-macos",
  "fast-cu-daemon.swift",
);

export function ensureFastCuDaemonBinary(options: {
  readonly stateDir: string;
  readonly sourcePath?: string;
  readonly binaryPathOverride?: string;
}): string {
  const override = options.binaryPathOverride?.trim();
  if (override && NodeFS.existsSync(override)) {
    return override;
  }
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Platform gate for macOS native Swift helper.
  if (process.platform !== "darwin") {
    throw new Error("Fast Computer Use native daemon is currently only available on macOS.");
  }
  const sourcePath = options.sourcePath ?? DEFAULT_SWIFT_SOURCE;
  if (!NodeFS.existsSync(sourcePath)) {
    throw new Error(`Fast Computer Use Swift source not found: ${sourcePath}`);
  }
  const binDir = NodePath.join(options.stateDir, "bin");
  const binPath = NodePath.join(binDir, "fast-cu-daemon");
  const sourceMtime = NodeFS.statSync(sourcePath).mtimeMs;
  const needsBuild = !NodeFS.existsSync(binPath) || NodeFS.statSync(binPath).mtimeMs < sourceMtime;

  if (needsBuild) {
    NodeFS.mkdirSync(binDir, { recursive: true });
    const tmpBin = `${binPath}.tmp-${process.pid}`;
    const result = NodeChildProcess.spawnSync("swiftc", ["-O", sourcePath, "-o", tmpBin], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.status !== 0) {
      try {
        NodeFS.rmSync(tmpBin, { force: true });
      } catch {
        // ignore cleanup errors
      }
      throw new Error(
        `Failed to compile fast-cu-daemon: ${(result.stderr || result.stdout || "swiftc error").trim()}`,
      );
    }
    NodeFS.renameSync(tmpBin, binPath);
  }
  return binPath;
}

/** Persistent NDJSON stdio client for the clean-room Swift Fast Computer Use daemon. */
export class FastComputerUseDaemonClient implements FastCuDaemonDriver {
  private readonly stateDir: string;
  private readonly binaryPathOverride: string | undefined;
  private proc: NodeChildProcess.ChildProcessWithoutNullStreams | null = null;
  private readline: NodeReadline.Interface | null = null;
  private pending: Array<{
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
  }> = [];

  constructor(options: { readonly stateDir: string; readonly binaryPathOverride?: string }) {
    this.stateDir = options.stateDir;
    this.binaryPathOverride = options.binaryPathOverride;
  }

  private ensureStarted(): NodeChildProcess.ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.proc;
    }
    const binaryPath = ensureFastCuDaemonBinary({
      stateDir: this.stateDir,
      ...(this.binaryPathOverride ? { binaryPathOverride: this.binaryPathOverride } : {}),
    });
    const proc = NodeChildProcess.spawn(binaryPath, [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rl = NodeReadline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      const next = this.pending.shift();
      if (!next) return;
      try {
        next.resolve(JSON.parse(line));
      } catch (error) {
        next.reject(new Error(`Invalid JSON from fast-cu-daemon: ${String(error)}`));
      }
    });
    const failAll = (reason: string) => {
      const queued = this.pending.splice(0, this.pending.length);
      for (const item of queued) {
        item.reject(new Error(reason));
      }
      if (this.proc === proc) {
        this.proc = null;
        this.readline = null;
      }
    };
    proc.on("exit", (code, signal) => {
      failAll(`fast-cu-daemon exited (code=${String(code)}, signal=${String(signal)})`);
    });
    proc.on("error", (err) => {
      failAll(`fast-cu-daemon error: ${err.message}`);
    });
    this.proc = proc;
    this.readline = rl;
    return proc;
  }

  private request<T>(payload: Record<string, unknown>): Promise<T> {
    const proc = this.ensureStarted();
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        resolve: (value) => resolve(value as T),
        reject,
      });
      proc.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
        if (err) {
          const idx = this.pending.findIndex((p) => p.reject === reject);
          if (idx >= 0) this.pending.splice(idx, 1);
          reject(err);
        }
      });
    });
  }

  ping(): Promise<FastCuPingResponse> {
    return this.request<FastCuPingResponse>({ cmd: "ping" });
  }

  snapshot(input: {
    readonly app?: string;
    readonly goal?: string;
    readonly limit?: number;
    readonly enableOcr?: boolean;
  }): Promise<FastCuSnapshotResponse> {
    return this.request<FastCuSnapshotResponse>({
      cmd: "snapshot",
      ...(input.app ? { app: input.app } : {}),
      goal: input.goal ?? "",
      limit: input.limit ?? 40,
      enableOcr: input.enableOcr ?? true,
    });
  }

  captureWindowJpeg(input?: {
    readonly app?: string;
    readonly maxSide?: number;
  }): Promise<FastCuCaptureJpegResponse> {
    return this.request<FastCuCaptureJpegResponse>({
      cmd: "capture_window_jpeg",
      ...(input?.app ? { app: input.app } : {}),
      maxSide: input?.maxSide ?? 1280,
    });
  }

  act(input: FastCuActionRequest): Promise<FastCuActionResponse> {
    return this.request<FastCuActionResponse>({
      cmd: "act",
      ...input,
    });
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    const rl = this.readline;
    this.proc = null;
    this.readline = null;
    rl?.close();
    if (proc && !proc.killed) {
      try {
        proc.stdin.write('{"cmd":"quit"}\n');
      } catch {
        // ignore
      }
      proc.kill();
    }
  }
}
