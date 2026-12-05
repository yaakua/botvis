// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeUtil from "node:util";
import type {
  ProjectHealthAdapter,
  ProjectHealthObservation,
  ProjectHealthSource,
  ProjectHealthStatus,
  ProjectInstance,
} from "@botvis/contracts";
import { id } from "./id.ts";

const fs = NodeFS.promises;
const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const HEALTH_SEVERITY: Record<ProjectHealthStatus, number> = {
  failing: 3,
  warning: 2,
  healthy: 1,
  unknown: 0,
};

export interface HealthObservationSink {
  recordProjectHealth(observation: ProjectHealthObservation): Promise<ProjectHealthObservation>;
}

async function runGitSafe(cwd: string, args: string[], timeoutMs = 2000): Promise<string | null> {
  try {
    const result = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: timeoutMs,
      maxBuffer: 128 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      },
    });
    return result.stdout.trim();
  } catch {
    return null;
  }
}

export class GitHealthAdapter implements ProjectHealthAdapter {
  readonly source = "git" as const;

  canObserve(project: ProjectInstance): boolean {
    return project.status !== "ignored";
  }

  async observe(project: ProjectInstance): Promise<ProjectHealthObservation> {
    const observedAt = new Date().toISOString();

    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(project.realPath);
    } catch {
      return {
        id: id("health"),
        projectId: project.id,
        source: this.source,
        healthStatus: "failing",
        observedAt,
        lastError: `Project path not found: ${project.realPath}`,
        detailsRef: null,
        summary: "missing_path",
        metadata: { exists: false, isGitRepo: false },
      };
    }

    if (!stat.isDirectory()) {
      return {
        id: id("health"),
        projectId: project.id,
        source: this.source,
        healthStatus: "failing",
        observedAt,
        lastError: `Project path is not a directory: ${project.realPath}`,
        detailsRef: null,
        summary: "not_a_directory",
        metadata: { exists: true, isDirectory: false, isGitRepo: false },
      };
    }

    const insideWorkTree = await runGitSafe(project.realPath, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);
    if (insideWorkTree !== "true") {
      return {
        id: id("health"),
        projectId: project.id,
        source: this.source,
        healthStatus: "healthy",
        observedAt,
        lastError: null,
        detailsRef: null,
        summary: "path accessible (non-git)",
        metadata: { exists: true, isGitRepo: false },
      };
    }

    const [branchRaw, porcelainRaw, remoteUrl] = await Promise.all([
      runGitSafe(project.realPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGitSafe(project.realPath, ["status", "--porcelain=v1", "-b"]),
      runGitSafe(project.realPath, ["config", "--get", "remote.origin.url"]),
    ]);

    const branch = branchRaw || null;
    const detachedHead = branch === "HEAD";
    const lines = (porcelainRaw ?? "").split("\n").filter(Boolean);
    const firstLine = lines[0];
    const headerLine = firstLine?.startsWith("##") ? firstLine : "";
    const statusLines = headerLine ? lines.slice(1) : lines;

    let dirtyCount = 0;
    let untrackedCount = 0;
    let conflictCount = 0;

    for (const line of statusLines) {
      const code = line.slice(0, 2);
      if (code === "??") {
        untrackedCount += 1;
      } else if (["UU", "AA", "DD", "AU", "UA", "DU", "UD"].includes(code)) {
        conflictCount += 1;
      } else {
        dirtyCount += 1;
      }
    }

    const aheadMatch = headerLine.match(/ahead (\d+)/);
    const behindMatch = headerLine.match(/behind (\d+)/);
    const ahead = aheadMatch?.[1] ? Number(aheadMatch[1]) : 0;
    const behind = behindMatch?.[1] ? Number(behindMatch[1]) : 0;

    let healthStatus: ProjectHealthStatus = "healthy";
    let lastError: string | null = null;
    const notes: string[] = [];

    if (conflictCount > 0) {
      healthStatus = "failing";
      lastError = `Git merge conflicts detected (${conflictCount} file(s))`;
      notes.push(`${conflictCount} conflict(s)`);
    } else if (detachedHead) {
      healthStatus = "warning";
      lastError = "Git repository is in detached HEAD state";
      notes.push("detached HEAD");
    } else if (dirtyCount > 0 || untrackedCount > 0) {
      healthStatus = "warning";
      notes.push(`${dirtyCount} modified, ${untrackedCount} untracked`);
    } else if (behind > 0) {
      healthStatus = "warning";
      notes.push(`behind remote by ${behind}`);
    } else {
      notes.push(`clean on ${branch ?? "unknown"}`);
    }

    return {
      id: id("health"),
      projectId: project.id,
      source: this.source,
      healthStatus,
      observedAt,
      lastError,
      detailsRef: null,
      summary: notes.join("; "),
      metadata: {
        exists: true,
        isGitRepo: true,
        branch,
        detachedHead,
        dirtyCount,
        untrackedCount,
        conflictCount,
        ahead,
        behind,
        remoteUrl: remoteUrl || null,
      },
    };
  }
}

export function summarizeHealthObservations(observations: ProjectHealthObservation[]): {
  healthStatus: ProjectHealthStatus;
  source: ProjectHealthSource | null;
  lastError: string | null;
  summary: string | null;
  observedAt: string | null;
} {
  const first = observations[0];
  if (!first) {
    return {
      healthStatus: "unknown",
      source: null,
      lastError: null,
      summary: null,
      observedAt: null,
    };
  }

  let worst = first;
  for (const obs of observations.slice(1)) {
    const severityDiff = HEALTH_SEVERITY[obs.healthStatus] - HEALTH_SEVERITY[worst.healthStatus];
    if (severityDiff > 0 || (severityDiff === 0 && obs.observedAt > worst.observedAt)) {
      worst = obs;
    }
  }

  return {
    healthStatus: worst.healthStatus,
    source: worst.source,
    lastError: worst.lastError,
    summary: worst.summary ?? worst.lastError ?? worst.healthStatus,
    observedAt: worst.observedAt,
  };
}

export class ProjectHealthMonitor {
  private readonly adapters: ProjectHealthAdapter[];

  constructor(adapters: ProjectHealthAdapter[] = [new GitHealthAdapter()]) {
    this.adapters = [...adapters];
  }

  registerAdapter(adapter: ProjectHealthAdapter): void {
    this.adapters.push(adapter);
  }

  listAdapters(): ProjectHealthAdapter[] {
    return [...this.adapters];
  }

  async observeProject(project: ProjectInstance): Promise<ProjectHealthObservation[]> {
    const observations: ProjectHealthObservation[] = [];
    for (const adapter of this.adapters) {
      if (!adapter.canObserve(project)) continue;
      try {
        observations.push(await adapter.observe(project));
      } catch (error) {
        observations.push({
          id: id("health"),
          projectId: project.id,
          source: adapter.source,
          healthStatus: "unknown",
          observedAt: new Date().toISOString(),
          lastError: error instanceof Error ? error.message : String(error),
          detailsRef: null,
          summary: "adapter_error",
        });
      }
    }
    return observations;
  }

  async observeAndStore(
    project: ProjectInstance,
    sink: HealthObservationSink,
  ): Promise<{
    observations: ProjectHealthObservation[];
    summary: ReturnType<typeof summarizeHealthObservations>;
  }> {
    const observations = await this.observeProject(project);
    const saved: ProjectHealthObservation[] = [];
    for (const obs of observations) {
      saved.push(await sink.recordProjectHealth(obs));
    }
    return {
      observations: saved,
      summary: summarizeHealthObservations(saved),
    };
  }
}
