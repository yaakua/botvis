// @effect-diagnostics globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { BotvisSshExecResult, BotvisSshHost } from "@botvis/contracts";

const SSH_HOSTS_FILENAME = "ssh-hosts.json";
const DEFAULT_EXEC_TIMEOUT_SECONDS = 30;
const MAX_EXEC_TIMEOUT_SECONDS = 300;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_READ_FILE_BYTES = 1024 * 1024;
const MAX_WRITE_FILE_BYTES = 2 * 1024 * 1024;

export interface UpsertSshHostInput {
  label?: string | undefined;
  alias: string;
  hostname?: string | undefined;
  username?: string | null | undefined;
  port?: number | null | undefined;
  description?: string | null | undefined;
  tags?: string[] | undefined;
  os?: string | null | undefined;
  arch?: string | null | undefined;
  hasBotvisServer?: boolean | null | undefined;
  lastCheckedAt?: string | null | undefined;
}

export interface UpdateSshHostPatch {
  label?: string | undefined;
  hostname?: string | undefined;
  username?: string | null | undefined;
  port?: number | null | undefined;
  description?: string | null | undefined;
  tags?: string[] | undefined;
  os?: string | null | undefined;
  arch?: string | null | undefined;
  hasBotvisServer?: boolean | null | undefined;
  lastCheckedAt?: string | null | undefined;
}

export interface SshHostProbeResult {
  ok: boolean;
  hostname?: string | undefined;
  os?: string | undefined;
  arch?: string | undefined;
  hasBotvisServer?: boolean | undefined;
  error?: string | undefined;
}

function storePath(dataDir: string): string {
  return NodePath.join(dataDir, SSH_HOSTS_FILENAME);
}

function normalizeHostKey(host: {
  alias: string;
  hostname: string;
  username: string | null;
  port: number | null;
}): string {
  const dest = (host.alias.trim() || host.hostname.trim()).toLowerCase();
  const user = (host.username ?? "").trim().toLowerCase();
  const port = host.port && host.port > 0 ? String(host.port) : "";
  return `${user}@${dest}:${port}`;
}

function readAllHosts(dataDir: string): BotvisSshHost[] {
  const filePath = storePath(dataDir);
  if (!NodeFS.existsSync(filePath)) return [];
  try {
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BotvisSshHost =>
        Boolean(item) && typeof item === "object" && typeof (item as BotvisSshHost).id === "string",
    );
  } catch {
    return [];
  }
}

function writeAllHosts(dataDir: string, hosts: readonly BotvisSshHost[]): void {
  NodeFS.mkdirSync(dataDir, { recursive: true });
  const filePath = storePath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  NodeFS.writeFileSync(tmpPath, `${JSON.stringify(hosts, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tmpPath, filePath);
}

export function listSshHosts(dataDir: string): BotvisSshHost[] {
  return readAllHosts(dataDir).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findSshHost(dataDir: string, idOrAlias: string): BotvisSshHost | null {
  const needle = idOrAlias.trim();
  if (!needle) return null;
  const lower = needle.toLowerCase();
  const hosts = readAllHosts(dataDir);
  return (
    hosts.find((h) => h.id === needle) ??
    hosts.find((h) => h.alias.toLowerCase() === lower) ??
    hosts.find((h) => h.label.toLowerCase() === lower) ??
    hosts.find((h) => h.hostname.toLowerCase() === lower) ??
    null
  );
}

export function upsertSshHost(dataDir: string, input: UpsertSshHostInput): BotvisSshHost {
  const alias = input.alias.trim();
  const hostname = (input.hostname?.trim() || alias).trim();
  if (!alias && !hostname) {
    throw new Error("SSH alias or hostname is required");
  }
  const username = input.username?.trim() ? input.username.trim() : null;
  const port =
    typeof input.port === "number" &&
    Number.isInteger(input.port) &&
    input.port > 0 &&
    input.port <= 65535
      ? input.port
      : null;
  const normalizedAlias = alias || hostname;
  const label = input.label?.trim() || normalizedAlias;
  const now = new Date().toISOString();
  const key = normalizeHostKey({ alias: normalizedAlias, hostname, username, port });

  const hosts = readAllHosts(dataDir);
  const existingIdx = hosts.findIndex((h) => normalizeHostKey(h) === key);
  if (existingIdx >= 0) {
    const existing = hosts[existingIdx]!;
    const updated: BotvisSshHost = {
      ...existing,
      label: input.label?.trim() ? input.label.trim() : existing.label,
      alias: normalizedAlias,
      hostname,
      username,
      port,
      description:
        input.description !== undefined ? input.description?.trim() || null : existing.description,
      tags: Array.isArray(input.tags)
        ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]
        : existing.tags,
      os: input.os !== undefined ? input.os : existing.os,
      arch: input.arch !== undefined ? input.arch : existing.arch,
      hasBotvisServer:
        input.hasBotvisServer !== undefined ? input.hasBotvisServer : existing.hasBotvisServer,
      lastCheckedAt:
        input.lastCheckedAt !== undefined ? input.lastCheckedAt : existing.lastCheckedAt,
      updatedAt: now,
    };
    hosts[existingIdx] = updated;
    writeAllHosts(dataDir, hosts);
    return updated;
  }

  const created: BotvisSshHost = {
    id: `ssh_host_${NodeCrypto.randomBytes(6).toString("hex")}`,
    label,
    alias: normalizedAlias,
    hostname,
    username,
    port,
    description: input.description?.trim() || null,
    tags: Array.isArray(input.tags)
      ? [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]
      : [],
    os: input.os ?? null,
    arch: input.arch ?? null,
    hasBotvisServer: input.hasBotvisServer ?? null,
    lastCheckedAt: input.lastCheckedAt ?? null,
    createdAt: now,
    updatedAt: now,
  };
  hosts.push(created);
  writeAllHosts(dataDir, hosts);
  return created;
}

export function updateSshHost(
  dataDir: string,
  hostId: string,
  patch: UpdateSshHostPatch,
): BotvisSshHost | null {
  const hosts = readAllHosts(dataDir);
  const idx = hosts.findIndex((h) => h.id === hostId);
  if (idx < 0) return null;
  const existing = hosts[idx]!;
  const updated: BotvisSshHost = {
    ...existing,
    label: patch.label?.trim() ? patch.label.trim() : existing.label,
    hostname: patch.hostname?.trim() ? patch.hostname.trim() : existing.hostname,
    username: patch.username !== undefined ? patch.username?.trim() || null : existing.username,
    port:
      patch.port !== undefined
        ? patch.port && Number.isInteger(patch.port) && patch.port > 0 && patch.port <= 65535
          ? patch.port
          : null
        : existing.port,
    description:
      patch.description !== undefined ? patch.description?.trim() || null : existing.description,
    tags: Array.isArray(patch.tags)
      ? [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))]
      : existing.tags,
    os: patch.os !== undefined ? patch.os : existing.os,
    arch: patch.arch !== undefined ? patch.arch : existing.arch,
    hasBotvisServer:
      patch.hasBotvisServer !== undefined ? patch.hasBotvisServer : existing.hasBotvisServer,
    lastCheckedAt: patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : existing.lastCheckedAt,
    updatedAt: new Date().toISOString(),
  };
  hosts[idx] = updated;
  writeAllHosts(dataDir, hosts);
  return updated;
}

export function deleteSshHost(dataDir: string, hostId: string): boolean {
  const hosts = readAllHosts(dataDir);
  const next = hosts.filter((h) => h.id !== hostId);
  if (next.length === hosts.length) return false;
  writeAllHosts(dataDir, next);
  return true;
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildSshCliArgs(
  host: Pick<BotvisSshHost, "alias" | "hostname" | "username" | "port">,
): string[] {
  const dest = host.alias.trim() || host.hostname.trim();
  const hostSpec = host.username?.trim() ? `${host.username.trim()}@${dest}` : dest;
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "StrictHostKeyChecking=accept-new",
  ];
  if (host.port && host.port > 0) {
    args.push("-p", String(host.port));
  }
  args.push("--", hostSpec);
  return args;
}

function runSshProcess(
  host: Pick<BotvisSshHost, "alias" | "hostname" | "username" | "port">,
  remoteArgs: readonly string[],
  options?: {
    stdin?: Buffer | string | undefined;
    timeoutSeconds?: number | undefined;
    maxOutputBytes?: number | undefined;
  },
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  durationMs: number;
}> {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- plain Node helper outside Effect runtime
  const sshBin = process.platform === "win32" ? "ssh.exe" : "ssh";
  const timeoutMs =
    Math.min(
      Math.max(options?.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS, 2),
      MAX_EXEC_TIMEOUT_SECONDS,
    ) * 1000;
  const maxBytes = options?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const args = [...buildSshCliArgs(host), ...remoteArgs];
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(sshBin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let truncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutLen < maxBytes) {
        const remaining = maxBytes - stdoutLen;
        if (chunk.length <= remaining) {
          stdoutChunks.push(chunk);
          stdoutLen += chunk.length;
        } else {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutLen += remaining;
          truncated = true;
        }
      } else {
        truncated = true;
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrLen < maxBytes) {
        const remaining = maxBytes - stderrLen;
        if (chunk.length <= remaining) {
          stderrChunks.push(chunk);
          stderrLen += chunk.length;
        } else {
          stderrChunks.push(chunk.subarray(0, remaining));
          stderrLen += remaining;
          truncated = true;
        }
      } else {
        truncated = true;
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (timedOut) {
        resolve({
          exitCode: 124,
          stdout,
          stderr: `${stderr}\nSSH command timed out after ${Math.round(timeoutMs / 1000)}s.`.trim(),
          truncated,
          durationMs,
        });
        return;
      }
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
        truncated,
        durationMs,
      });
    });

    if (options?.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

export async function testSshHostConnection(
  host: Pick<BotvisSshHost, "alias" | "hostname" | "username" | "port">,
): Promise<SshHostProbeResult> {
  const probeScript = [
    '_host="$(hostname 2>/dev/null || uname -n 2>/dev/null || echo "")"',
    '_os="$(uname -s 2>/dev/null || echo "")"',
    '_arch="$(uname -m 2>/dev/null || echo "")"',
    "_has=false",
    'if [ -x "$HOME/.botvis/bin/botvis-server" ] || command -v botvis-server >/dev/null 2>&1 || command -v botvis >/dev/null 2>&1 || command -v t3 >/dev/null 2>&1; then _has=true; fi',
    'printf \'{"hostname":"%s","os":"%s","arch":"%s","hasBotvisServer":%s}\\n\' "$(printf \'%s\' "$_host" | tr -d \'\\r\\n"\')" "$(printf \'%s\' "$_os" | tr -d \'\\r\\n"\')" "$(printf \'%s\' "$_arch" | tr -d \'\\r\\n"\')" "$_has"',
  ].join("\n");

  try {
    const res = await runSshProcess(host, ["sh", "-s"], {
      stdin: probeScript,
      timeoutSeconds: 15,
    });
    if (res.exitCode !== 0) {
      return {
        ok: false,
        error: res.stderr.trim() || res.stdout.trim() || `ssh exited with code ${res.exitCode}`,
      };
    }
    const lines = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = lines.at(-1) ?? "";
    try {
      const parsed = JSON.parse(lastLine) as {
        hostname?: string;
        os?: string;
        arch?: string;
        hasBotvisServer?: boolean;
      };
      return {
        ok: true,
        hostname: parsed.hostname || host.hostname,
        os: parsed.os || undefined,
        arch: parsed.arch || undefined,
        hasBotvisServer: Boolean(parsed.hasBotvisServer),
      };
    } catch {
      return { ok: true, hostname: host.hostname };
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function execOnSshHost(
  host: BotvisSshHost,
  input: {
    command: string;
    cwd?: string | undefined;
    timeoutSeconds?: number | undefined;
    maxOutputBytes?: number | undefined;
  },
): Promise<BotvisSshExecResult> {
  const command = input.command.trim();
  if (!command) {
    throw new Error("SSH command must be non-empty");
  }
  const script = input.cwd?.trim()
    ? `cd -- ${shellSingleQuote(input.cwd.trim())} && ${command}`
    : command;
  const res = await runSshProcess(host, ["sh", "-lc", script], {
    timeoutSeconds: input.timeoutSeconds,
    maxOutputBytes: input.maxOutputBytes,
  });
  return {
    hostId: host.id,
    ...res,
  };
}

export async function readFileOnSshHost(
  host: BotvisSshHost,
  input: {
    path: string;
    maxBytes?: number | undefined;
  },
): Promise<{ content: string; truncated: boolean; bytes: number }> {
  const remotePath = input.path.trim();
  if (!remotePath) {
    throw new Error("Remote file path is required");
  }
  const limit = Math.min(
    Math.max(input.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES, 1),
    MAX_READ_FILE_BYTES,
  );
  const res = await runSshProcess(host, ["cat", "--", remotePath], {
    timeoutSeconds: 20,
    maxOutputBytes: limit,
  });
  if (res.exitCode !== 0) {
    throw new Error(
      res.stderr.trim() || `Failed to read remote file "${remotePath}" (exit ${res.exitCode})`,
    );
  }
  return {
    content: res.stdout,
    truncated: res.truncated,
    bytes: Buffer.byteLength(res.stdout, "utf8"),
  };
}

export async function writeFileOnSshHost(
  host: BotvisSshHost,
  input: {
    path: string;
    content: string;
    createDirs?: boolean | undefined;
  },
): Promise<{ bytesWritten: number }> {
  const remotePath = input.path.trim();
  if (!remotePath) {
    throw new Error("Remote file path is required");
  }
  const bytes = Buffer.byteLength(input.content, "utf8");
  if (bytes > MAX_WRITE_FILE_BYTES) {
    throw new Error(`Content exceeds maximum allowed size of ${MAX_WRITE_FILE_BYTES} bytes`);
  }
  const quotedPath = shellSingleQuote(remotePath);
  const cmd = input.createDirs
    ? `mkdir -p -- "$(dirname -- ${quotedPath})" && cat > ${quotedPath}`
    : `cat > ${quotedPath}`;
  const res = await runSshProcess(host, ["sh", "-c", cmd], {
    stdin: input.content,
    timeoutSeconds: 30,
  });
  if (res.exitCode !== 0) {
    throw new Error(
      res.stderr.trim() || `Failed to write remote file "${remotePath}" (exit ${res.exitCode})`,
    );
  }
  return { bytesWritten: bytes };
}
