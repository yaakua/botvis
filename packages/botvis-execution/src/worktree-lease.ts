// @effect-diagnostics nodeBuiltinImport:off globalDate:off extendsNativeError:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import { id } from "./id.ts";
import {
  MemoryExecutionPersistence,
  type ExecutionPersistence,
  type WorktreeLease,
} from "./types.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

export class WorktreeLeaseConflictError extends Error {
  readonly code = "WORKTREE_LEASE_CONFLICT";
  readonly projectId: string;
  readonly worktreeId: string;
  readonly conflictingRunId: string;
  readonly conflictingLeaseId: string;

  constructor(params: {
    projectId: string;
    worktreeId: string;
    conflictingRunId: string;
    conflictingLeaseId: string;
  }) {
    super(
      `Worktree (${params.projectId}, ${params.worktreeId}) is already exclusively leased by run ${params.conflictingRunId}`,
    );
    this.name = "WorktreeLeaseConflictError";
    this.projectId = params.projectId;
    this.worktreeId = params.worktreeId;
    this.conflictingRunId = params.conflictingRunId;
    this.conflictingLeaseId = params.conflictingLeaseId;
  }
}

export class WorktreeWriteBlockedError extends Error {
  readonly code = "WORKTREE_WRITE_BLOCKED";
  readonly projectId: string;
  readonly worktreeId: string;
  readonly runId: string;

  constructor(message: string, params: { projectId: string; worktreeId: string; runId: string }) {
    super(message);
    this.name = "WorktreeWriteBlockedError";
    this.projectId = params.projectId;
    this.worktreeId = params.worktreeId;
    this.runId = params.runId;
  }
}

export interface WorktreeLeaseManagerOptions {
  persistence?: ExecutionPersistence | undefined;
  defaultTtlMs?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface AcquireWorktreeLeaseInput {
  projectId: string;
  worktreeId: string;
  worktreePath?: string | null | undefined;
  runId: string;
  taskId: string;
  mode?: "write" | "read" | undefined;
  ttlMs?: number | undefined;
}

export interface TransferWorktreeLeaseInput {
  projectId: string;
  worktreeId: string;
  fromRunId: string;
  toRunId: string;
  toTaskId: string;
  ttlMs?: number | undefined;
}

export interface GitDiffSnapshot {
  isGitRepo: boolean;
  baseCommit: string | null;
  branch: string | null;
  diff: string;
  changedFiles: string[];
  summary: string;
}

export interface EnsureGitWorktreeResult {
  created: boolean;
  worktreePath: string;
  branch: string | null;
  baseCommit: string | null;
  fallbackUsed: boolean;
  reason?: string | undefined;
}

export async function isGitRepository(dirPath: string): Promise<boolean> {
  if (!dirPath || !NodeFS.existsSync(dirPath)) return false;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: dirPath,
      timeout: 5_000,
    });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function getGitHeadCommit(dirPath: string): Promise<string | null> {
  if (!dirPath || !NodeFS.existsSync(dirPath)) return null;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: dirPath,
      timeout: 5_000,
    });
    const commit = stdout.trim();
    return commit.length > 0 ? commit : null;
  } catch {
    return null;
  }
}

/**
 * Safely captures git metadata and working-tree diff when `dirPath` is a git repo.
 * Degrades cleanly for non-git or nonexistent directories.
 */
export async function captureGitDiff(dirPath: string | null | undefined): Promise<GitDiffSnapshot> {
  if (!dirPath || !NodeFS.existsSync(dirPath)) {
    return {
      isGitRepo: false,
      baseCommit: null,
      branch: null,
      diff: "",
      changedFiles: [],
      summary: "Workspace path unavailable or not a Git repository",
    };
  }

  const isGit = await isGitRepository(dirPath);
  if (!isGit) {
    return {
      isGitRepo: false,
      baseCommit: null,
      branch: null,
      diff: "",
      changedFiles: [],
      summary: `Non-git workspace at ${dirPath}`,
    };
  }

  const baseCommit = await getGitHeadCommit(dirPath);

  let branch: string | null = null;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dirPath,
      timeout: 5_000,
    });
    branch = stdout.trim() || null;
  } catch {
    branch = null;
  }

  let changedFiles: string[] = [];
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], {
      cwd: dirPath,
      timeout: 5_000,
    });
    changedFiles = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.slice(2).trim());
  } catch {
    changedFiles = [];
  }

  let diff = "";
  try {
    const { stdout } = await execFileAsync("git", ["diff", "HEAD"], {
      cwd: dirPath,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    diff = stdout.slice(0, 200_000);
  } catch {
    try {
      const { stdout } = await execFileAsync("git", ["diff"], {
        cwd: dirPath,
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      diff = stdout.slice(0, 200_000);
    } catch {
      diff = "";
    }
  }

  const summary =
    changedFiles.length > 0
      ? `Git repo (${branch ?? "detached"}@${baseCommit?.slice(0, 7) ?? "init"}): ${changedFiles.length} changed file(s)`
      : `Git repo (${branch ?? "detached"}@${baseCommit?.slice(0, 7) ?? "init"}): working tree clean`;

  return {
    isGitRepo: true,
    baseCommit,
    branch,
    diff,
    changedFiles,
    summary,
  };
}

/**
 * Ensures an isolated git worktree exists at `worktreePath` when `repoPath` is a git repository.
 * Degrades cleanly without crashing when `repoPath` is not a git repo or has no commits yet.
 */
export async function ensureGitWorktree(
  repoPath: string,
  worktreePath: string,
  branchName?: string,
): Promise<EnsureGitWorktreeResult> {
  const isGit = await isGitRepository(repoPath);
  if (!isGit) {
    return {
      created: false,
      worktreePath: repoPath,
      branch: null,
      baseCommit: null,
      fallbackUsed: true,
      reason: "Path is not a git repository; using project directory directly",
    };
  }

  const baseCommit = await getGitHeadCommit(repoPath);
  if (!baseCommit) {
    return {
      created: false,
      worktreePath: repoPath,
      branch: null,
      baseCommit: null,
      fallbackUsed: true,
      reason: "Git repository has no commits yet; using project directory directly",
    };
  }

  if (NodeFS.existsSync(worktreePath)) {
    return {
      created: false,
      worktreePath,
      branch: branchName ?? null,
      baseCommit,
      fallbackUsed: false,
    };
  }

  try {
    const args = branchName
      ? ["worktree", "add", "-b", branchName, worktreePath, "HEAD"]
      : ["worktree", "add", "--detach", worktreePath, "HEAD"];
    await execFileAsync("git", args, { cwd: repoPath, timeout: 15_000 });
    return {
      created: true,
      worktreePath,
      branch: branchName ?? null,
      baseCommit,
      fallbackUsed: false,
    };
  } catch (error) {
    if (branchName) {
      try {
        await execFileAsync("git", ["worktree", "add", "--detach", worktreePath, "HEAD"], {
          cwd: repoPath,
          timeout: 15_000,
        });
        return {
          created: true,
          worktreePath,
          branch: null,
          baseCommit,
          fallbackUsed: false,
        };
      } catch {
        // fall through to graceful degradation
      }
    }
    return {
      created: false,
      worktreePath: repoPath,
      branch: null,
      baseCommit,
      fallbackUsed: true,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Exclusive project & Git worktree lease manager.
 * Guarantees that two runs can never hold concurrent write leases on the same `(projectId, worktreeId)`.
 */
export class WorktreeLeaseManager {
  private readonly persistence: ExecutionPersistence;
  private readonly defaultTtlMs: number;
  private readonly now: () => Date;

  constructor(options: WorktreeLeaseManagerOptions = {}) {
    this.persistence = options.persistence ?? new MemoryExecutionPersistence();
    this.defaultTtlMs = options.defaultTtlMs ?? 30 * 60 * 1000;
    this.now = options.now ?? (() => new Date());
  }

  acquireLease(input: AcquireWorktreeLeaseInput): WorktreeLease {
    const now = this.now();
    const nowIso = now.toISOString();
    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    const result = this.persistence.acquireWorktreeLeaseAtomic({
      id: id("wtlease"),
      projectId: input.projectId,
      worktreeId: input.worktreeId,
      worktreePath: input.worktreePath ?? null,
      runId: input.runId,
      taskId: input.taskId,
      mode: input.mode ?? "write",
      acquiredAt: nowIso,
      expiresAt,
      nowIso,
    });

    if (!result.ok || !result.lease) {
      throw new WorktreeLeaseConflictError({
        projectId: input.projectId,
        worktreeId: input.worktreeId,
        conflictingRunId: result.conflict?.runId ?? "unknown",
        conflictingLeaseId: result.conflict?.id ?? "unknown",
      });
    }

    return result.lease;
  }

  renewLease(leaseId: string, ttlMs?: number): WorktreeLease {
    const existing = this.persistence.getWorktreeLease(leaseId);
    if (!existing) {
      throw new Error(`WorktreeLease ${leaseId} not found`);
    }
    if (existing.releasedAt !== null) {
      throw new Error(`WorktreeLease ${leaseId} is already released`);
    }
    const now = this.now();
    const updated: WorktreeLease = {
      ...existing,
      expiresAt: new Date(now.getTime() + (ttlMs ?? this.defaultTtlMs)).toISOString(),
    };
    this.persistence.updateWorktreeLease(updated);
    return updated;
  }

  releaseLease(leaseId: string): WorktreeLease | null {
    const existing = this.persistence.getWorktreeLease(leaseId);
    if (!existing) return null;
    if (existing.releasedAt !== null) return existing;
    const released: WorktreeLease = {
      ...existing,
      releasedAt: this.now().toISOString(),
    };
    this.persistence.updateWorktreeLease(released);
    return released;
  }

  releaseLeasesForRun(runId: string): number {
    const nowIso = this.now().toISOString();
    const active = this.persistence.listWorktreeLeases({ runId, activeOnly: true, nowIso });
    for (const lease of active) {
      this.persistence.updateWorktreeLease({ ...lease, releasedAt: nowIso });
    }
    return active.length;
  }

  /**
   * Immediately blocks new writes from `runId` on `(projectId, worktreeId)` while keeping the
   * exclusive lease held during `checkpointing`.
   */
  blockWrites(projectId: string, worktreeId: string, runId: string): WorktreeLease | null {
    const nowIso = this.now().toISOString();
    const active = this.persistence.getActiveWorktreeLease(projectId, worktreeId, nowIso);
    if (!active || active.runId !== runId) return null;
    const blocked: WorktreeLease = { ...active, writeBlocked: true };
    this.persistence.updateWorktreeLease(blocked);
    return blocked;
  }

  /**
   * Restores write permission on an active lease (used during handoff rollback).
   */
  unblockWrites(projectId: string, worktreeId: string, runId: string): WorktreeLease | null {
    const nowIso = this.now().toISOString();
    const active = this.persistence.getActiveWorktreeLease(projectId, worktreeId, nowIso);
    if (!active || active.runId !== runId) return null;
    const unblocked: WorktreeLease = { ...active, writeBlocked: false };
    this.persistence.updateWorktreeLease(unblocked);
    return unblocked;
  }

  /**
   * Enforces the worktree write invariant: only the run holding an active, unblocked write lease
   * may write to `(projectId, worktreeId)`.
   */
  assertCanWrite(projectId: string, worktreeId: string, runId: string): void {
    const nowIso = this.now().toISOString();
    const active = this.persistence.getActiveWorktreeLease(projectId, worktreeId, nowIso);
    if (!active) {
      throw new WorktreeWriteBlockedError(
        `Run ${runId} does not hold an active worktree lease on (${projectId}, ${worktreeId})`,
        { projectId, worktreeId, runId },
      );
    }
    if (active.runId !== runId) {
      throw new WorktreeWriteBlockedError(
        `Worktree (${projectId}, ${worktreeId}) is exclusively locked by run ${active.runId}, not ${runId}`,
        { projectId, worktreeId, runId },
      );
    }
    if (active.mode !== "write") {
      throw new WorktreeWriteBlockedError(
        `Run ${runId} only holds a read lease on (${projectId}, ${worktreeId})`,
        { projectId, worktreeId, runId },
      );
    }
    if (active.writeBlocked) {
      throw new WorktreeWriteBlockedError(
        `Writes are blocked for run ${runId} on (${projectId}, ${worktreeId}) while checkpointing/handing off`,
        { projectId, worktreeId, runId },
      );
    }
  }

  /**
   * Atomically transfers the exclusive write lease from `fromRunId` to `toRunId` with zero gap.
   */
  transferLease(input: TransferWorktreeLeaseInput): {
    previousLease: WorktreeLease;
    newLease: WorktreeLease;
  } {
    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + (input.ttlMs ?? this.defaultTtlMs)).toISOString();

    const result = this.persistence.transferWorktreeLeaseAtomic({
      projectId: input.projectId,
      worktreeId: input.worktreeId,
      fromRunId: input.fromRunId,
      toRunId: input.toRunId,
      toTaskId: input.toTaskId,
      newLeaseId: id("wtlease"),
      acquiredAt: nowIso,
      expiresAt,
      nowIso,
    });

    if (!result.ok || !result.previousLease || !result.newLease) {
      throw new WorktreeLeaseConflictError({
        projectId: input.projectId,
        worktreeId: input.worktreeId,
        conflictingRunId: input.fromRunId,
        conflictingLeaseId: "transfer_failed",
      });
    }

    return { previousLease: result.previousLease, newLease: result.newLease };
  }

  /**
   * Restores a write lease back to `runId` during rollback after releasing any failed target run lease.
   */
  restoreLease(input: {
    projectId: string;
    worktreeId: string;
    runId: string;
    taskId: string;
    worktreePath?: string | null | undefined;
    ttlMs?: number | undefined;
  }): WorktreeLease {
    const lease = this.acquireLease({
      projectId: input.projectId,
      worktreeId: input.worktreeId,
      worktreePath: input.worktreePath,
      runId: input.runId,
      taskId: input.taskId,
      mode: "write",
      ttlMs: input.ttlMs,
    });
    return this.unblockWrites(input.projectId, input.worktreeId, input.runId) ?? lease;
  }

  getActiveLease(projectId: string, worktreeId: string): WorktreeLease | null {
    return this.persistence.getActiveWorktreeLease(projectId, worktreeId, this.now().toISOString());
  }

  listActiveLeases(projectId?: string): WorktreeLease[] {
    return this.persistence.listWorktreeLeases({
      projectId,
      activeOnly: true,
      nowIso: this.now().toISOString(),
    });
  }

  cleanupExpiredLeases(nowIso?: string): number {
    return this.persistence.cleanupExpiredWorktreeLeases(nowIso ?? this.now().toISOString());
  }
}
