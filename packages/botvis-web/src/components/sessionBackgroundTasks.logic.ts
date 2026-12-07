import type {
  QuickCommandCategory,
  QuickCommandScope,
  SessionBackgroundRun,
} from "@botvis/contracts";
import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type { QuickCommandEditorDraft } from "./QuickCommandEditorDialog.tsx";

const PULL_REQUEST_WATCH_TASK_ID = "pull-request-watch:";

function isPullRequestWatchTask(
  task: Pick<OrchestrationV2PendingBackgroundTask, "taskId">,
): boolean {
  return task.taskId.startsWith(PULL_REQUEST_WATCH_TASK_ID);
}

export interface ProviderTurnItemLike {
  readonly id: TurnItemId;
  readonly threadId: ThreadId;
  readonly type: string;
  readonly nativeItemRef?: { readonly nativeId?: string | null | undefined } | null | undefined;
  readonly input?: unknown;
  readonly title?: string | null | undefined;
  readonly startedAt?: unknown;
  readonly updatedAt?: unknown;
}

export type SessionBackgroundTaskItem =
  | {
      readonly kind: "managed";
      readonly id: string;
      readonly runId: string;
      readonly label: string;
      readonly command: string;
      readonly cwd: string;
      readonly startedAt: string;
      readonly scope: QuickCommandScope;
      readonly projectId: string | null;
      readonly botId: string | null;
      readonly conversationId: string | null;
      readonly threadId: string | null;
      readonly pid: number | null;
      readonly run: SessionBackgroundRun;
    }
  | {
      readonly kind: "provider";
      readonly id: string;
      readonly taskId: string;
      readonly taskKind: "command" | "monitor" | "background_task";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly sourceThreadId: ThreadId;
      readonly itemId: TurnItemId | null;
      readonly label: string;
      readonly command: string | null;
      readonly cwd: string | null;
      readonly startedAt: string | null;
      readonly projectId: string | null;
      readonly projectName: string | null;
      readonly awaited: boolean;
    };

export function toIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === "object" && "epochMillis" in value) {
    const epochMillis = (value as { epochMillis?: unknown }).epochMillis;
    if (typeof epochMillis === "number" && Number.isFinite(epochMillis)) {
      return new Date(epochMillis).toISOString();
    }
  }
  return null;
}

function summarizeCommandLabel(command: string): string {
  const firstLine = command.split(/\r?\n/)[0]?.trim() ?? command.trim();
  if (firstLine.length <= 64) return firstLine;
  return `${firstLine.slice(0, 61)}...`;
}

function findLastTurnItem(
  turnItems: ReadonlyArray<ProviderTurnItemLike>,
  task: OrchestrationV2PendingBackgroundTask,
): ProviderTurnItemLike | undefined {
  for (let i = turnItems.length - 1; i >= 0; i -= 1) {
    const candidate = turnItems[i];
    if (!candidate) continue;
    if (task.itemId !== undefined) {
      if (candidate.id === task.itemId) return candidate;
    } else if ((candidate.nativeItemRef?.nativeId || candidate.id) === task.taskId) {
      return candidate;
    }
  }
  return undefined;
}

export function extractProviderSessionBackgroundTasks(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly pendingTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ReadonlyArray<ProviderTurnItemLike>;
  readonly projectId?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly cwd?: string | null | undefined;
}): SessionBackgroundTaskItem[] {
  const results: SessionBackgroundTaskItem[] = [];
  const seenIds = new Set<string>();

  for (const task of input.pendingTasks) {
    if (task.kind !== "command" && task.kind !== "monitor" && task.kind !== "background_task") {
      continue;
    }
    if (isPullRequestWatchTask(task)) {
      continue;
    }

    const item = findLastTurnItem(input.turnItems, task);
    const command =
      task.command?.trim() ||
      (item?.type === "command_execution" && typeof item.input === "string"
        ? item.input.trim()
        : "") ||
      null;
    const itemId = task.itemId ?? (item?.type === "command_execution" ? item.id : null);
    const sourceThreadId = task.sourceThreadId ?? item?.threadId ?? input.threadId;
    const id = `provider:${input.environmentId}:${sourceThreadId}:${task.taskId}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const description = task.description?.trim() || item?.title?.trim() || "";
    const label =
      description ||
      (command ? summarizeCommandLabel(command) : undefined) ||
      (task.kind === "monitor"
        ? "Background Monitor"
        : task.kind === "command"
          ? "Background Command"
          : "Background Task");

    const startedAt = toIsoTimestamp(item?.startedAt) ?? toIsoTimestamp(item?.updatedAt) ?? null;

    results.push({
      kind: "provider",
      id,
      taskId: task.taskId,
      taskKind: task.kind,
      environmentId: input.environmentId,
      threadId: input.threadId,
      sourceThreadId,
      itemId,
      label,
      command,
      cwd: input.cwd ?? null,
      startedAt,
      projectId: input.projectId ?? null,
      projectName: input.projectName ?? null,
      awaited: task.awaited === true,
    });
  }

  return results;
}

export function managedRunToSessionBackgroundTask(
  run: SessionBackgroundRun,
): SessionBackgroundTaskItem {
  return {
    kind: "managed",
    id: `managed:${run.id}`,
    runId: run.id,
    label: run.label,
    command: run.command,
    cwd: run.cwd,
    startedAt: run.startedAt,
    scope: run.scope,
    projectId: run.projectId,
    botId: run.botId,
    conversationId: run.conversationId,
    threadId: run.threadId,
    pid: run.pid,
    run,
  };
}

export function mergeSessionBackgroundTasks(
  managedRuns: ReadonlyArray<SessionBackgroundRun>,
  providerTasks: ReadonlyArray<SessionBackgroundTaskItem>,
): SessionBackgroundTaskItem[] {
  const managedItems = managedRuns
    .filter((run) => run.status === "running")
    .map(managedRunToSessionBackgroundTask);

  const combined = [...managedItems, ...providerTasks];
  combined.sort((a, b) => {
    const aMs = a.startedAt ? Date.parse(a.startedAt) : 0;
    const bMs = b.startedAt ? Date.parse(b.startedAt) : 0;
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return bMs - aMs;
    }
    return a.id.localeCompare(b.id);
  });
  return combined;
}

export function filterSessionBackgroundTasks(
  tasks: ReadonlyArray<SessionBackgroundTaskItem>,
  filter: {
    readonly query?: string | undefined;
    readonly scopeMode?: "all" | "bot" | undefined;
    readonly selectedProjectIds?: ReadonlyArray<string> | undefined;
  } = {},
): SessionBackgroundTaskItem[] {
  const query = filter.query?.trim().toLowerCase() ?? "";
  const scopeMode = filter.scopeMode ?? "all";
  const selectedProjectIds = filter.selectedProjectIds ?? [];
  const selectedSet = selectedProjectIds.length > 0 ? new Set(selectedProjectIds) : null;

  return tasks.filter((task) => {
    if (scopeMode === "bot") {
      if (task.kind !== "managed" || task.scope !== "bot") {
        return false;
      }
    } else if (selectedSet !== null) {
      if (!task.projectId || !selectedSet.has(task.projectId)) {
        return false;
      }
    }

    if (query) {
      const haystack = `${task.label}\n${task.command ?? ""}\n${task.cwd ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }

    return true;
  });
}

export function formatSessionBackgroundElapsed(startedAt: string | null, nowMs: number): string {
  if (!startedAt) return "";
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "";
  const totalSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h${String(remMinutes).padStart(2, "0")}m`;
}

function inferCategoryFromCommand(command: string): QuickCommandCategory {
  const lower = command.toLowerCase();
  if (/\b(?:vitest|jest|pytest|test)\b/.test(lower)) return "test";
  if (/\b(?:build|compile|vite build|tsc)\b/.test(lower)) return "build";
  if (/\b(?:lint|oxlint|eslint|fmt|format)\b/.test(lower)) return "lint";
  if (/\b(?:deploy|release|publish)\b/.test(lower)) return "deploy";
  if (/\b(?:dev|serve|watch|start)\b/.test(lower)) return "dev";
  return "custom";
}

export function buildSessionBackgroundSaveDraft(
  task: SessionBackgroundTaskItem,
): QuickCommandEditorDraft {
  const command = task.command ?? "";
  if (task.kind === "managed") {
    return {
      scope: task.scope,
      projectId: task.projectId,
      name: task.label,
      command,
      cwd: task.cwd,
      category: inferCategoryFromCommand(command),
      longRunning: true,
    };
  }
  return {
    scope: task.projectId ? "project" : "bot",
    projectId: task.projectId,
    name: task.label,
    command,
    cwd: task.cwd,
    category: inferCategoryFromCommand(command),
    longRunning: true,
  };
}
