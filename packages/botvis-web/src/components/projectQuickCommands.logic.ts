import type {
  QuickCommand,
  QuickCommandCategory,
  QuickCommandProposal,
  QuickCommandRun,
} from "@botvis/contracts";

import { isClientHighRiskCommand, sortQuickCommands } from "./quickCommands.logic.ts";
import type { SessionBackgroundTaskItem } from "./sessionBackgroundTasks.logic.ts";

export interface ProjectQuickCommandFocus {
  readonly kind?: "saved" | "background" | undefined;
  readonly commandId: string;
  readonly runId: string | null;
  readonly backgroundTaskId?: string | null | undefined;
  readonly backgroundTask?: SessionBackgroundTaskItem | null | undefined;
  readonly seq: number;
}

const focusedByThreadKey = new Map<string, ProjectQuickCommandFocus>();
const focusListenersByThreadKey = new Map<string, Set<() => void>>();
let nextFocusSeq = 0;

function emitFocusChange(threadKey: string): void {
  const listeners = focusListenersByThreadKey.get(threadKey);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Sets the focused quick command (and optional run) for a project chat thread so
 * clicking Run or Logs from ThreadDetailsPanel opens directly to it.
 */
export function focusProjectQuickCommand(
  threadKey: string,
  target: { readonly commandId: string; readonly runId?: string | null | undefined },
): void {
  const commandId = target.commandId.trim();
  if (!threadKey || !commandId) return;
  nextFocusSeq += 1;
  focusedByThreadKey.set(threadKey, {
    kind: "saved",
    commandId,
    runId: target.runId?.trim() || null,
    backgroundTaskId: null,
    seq: nextFocusSeq,
  });
  emitFocusChange(threadKey);
}

/**
 * Focuses an ephemeral session background task in the project Quick Commands right panel.
 */
export function focusProjectBackgroundTask(
  threadKey: string,
  taskId: string,
  taskSnapshot?: SessionBackgroundTaskItem | null,
): void {
  const trimmed = taskId.trim();
  if (!threadKey || !trimmed) return;
  nextFocusSeq += 1;
  focusedByThreadKey.set(threadKey, {
    kind: "background",
    commandId: "",
    runId: null,
    backgroundTaskId: trimmed,
    ...(taskSnapshot ? { backgroundTask: taskSnapshot } : {}),
    seq: nextFocusSeq,
  });
  emitFocusChange(threadKey);
}

/** Clears the focused quick command entry for a thread key. */
export function clearProjectQuickCommandFocus(threadKey: string): void {
  if (!focusedByThreadKey.delete(threadKey)) return;
  emitFocusChange(threadKey);
}

export function subscribeProjectQuickCommandFocus(
  threadKey: string | null,
  listener: () => void,
): () => void {
  if (!threadKey) return () => {};
  let listeners = focusListenersByThreadKey.get(threadKey);
  if (!listeners) {
    listeners = new Set();
    focusListenersByThreadKey.set(threadKey, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = focusListenersByThreadKey.get(threadKey);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      focusListenersByThreadKey.delete(threadKey);
    }
  };
}

export function getProjectQuickCommandFocusSnapshot(
  threadKey: string | null,
): ProjectQuickCommandFocus | null {
  if (!threadKey) return null;
  return focusedByThreadKey.get(threadKey) ?? null;
}

/**
 * Defense-in-depth client guard keeping project surfaces isolated to project-scoped commands.
 */
export function filterToProjectQuickCommands(
  commands: ReadonlyArray<QuickCommand>,
): QuickCommand[] {
  return sortQuickCommands(commands.filter((cmd) => cmd.scope === "project"));
}

/**
 * Defense-in-depth client guard keeping project surfaces isolated to pending project proposals.
 */
export function filterToProjectQuickCommandProposals(
  proposals: ReadonlyArray<QuickCommandProposal>,
): QuickCommandProposal[] {
  return proposals.filter(
    (proposal) => proposal.scope === "project" && proposal.status === "pending",
  );
}

export function countRunningQuickCommands(
  commands: ReadonlyArray<QuickCommand>,
  activeRuns: ReadonlyArray<QuickCommandRun>,
): number {
  const activeIds = new Set(
    activeRuns.filter((run) => run.status === "running").map((run) => run.commandId),
  );
  return commands.filter((cmd) => activeIds.has(cmd.id) || cmd.lastRunStatus === "running").length;
}

export interface ResolvedProjectQuickCommandSelection {
  readonly command: QuickCommand | null;
  readonly initialRunId: string | null;
}

/**
 * Resolves which command and run the bottom log viewer should display:
 * explicit focus first, then an actively running command, then most recently run,
 * then the first ordered command.
 */
export function resolveSelectedProjectQuickCommand(input: {
  readonly commands: ReadonlyArray<QuickCommand>;
  readonly activeRuns: ReadonlyArray<QuickCommandRun>;
  readonly focused: ProjectQuickCommandFocus | null;
}): ResolvedProjectQuickCommandSelection {
  const { commands, activeRuns, focused } = input;
  if (commands.length === 0) {
    return { command: null, initialRunId: null };
  }

  const activeRunByCommandId = new Map<string, QuickCommandRun>();
  for (const run of activeRuns) {
    if (run.status === "running" && !activeRunByCommandId.has(run.commandId)) {
      activeRunByCommandId.set(run.commandId, run);
    }
  }

  if (focused && focused.kind !== "background") {
    const matched = commands.find((cmd) => cmd.id === focused.commandId);
    if (matched) {
      const activeRun = activeRunByCommandId.get(matched.id);
      return {
        command: matched,
        initialRunId: focused.runId ?? activeRun?.id ?? matched.lastRunId ?? null,
      };
    }
  }

  const runningCmd = commands.find(
    (cmd) => activeRunByCommandId.has(cmd.id) || cmd.lastRunStatus === "running",
  );
  if (runningCmd) {
    const activeRun = activeRunByCommandId.get(runningCmd.id);
    return {
      command: runningCmd,
      initialRunId: activeRun?.id ?? runningCmd.lastRunId ?? null,
    };
  }

  const commandsWithRuns = commands.filter(
    (cmd) => cmd.lastRunId !== null || cmd.lastRunAt !== null,
  );
  if (commandsWithRuns.length > 0) {
    const latest = [...commandsWithRuns].sort((a, b) =>
      (b.lastRunAt ?? "").localeCompare(a.lastRunAt ?? ""),
    )[0]!;
    return {
      command: latest,
      initialRunId: latest.lastRunId ?? null,
    };
  }

  const first = commands[0]!;
  return {
    command: first,
    initialRunId: first.lastRunId ?? null,
  };
}

export interface UpstreamProjectScriptCandidate {
  readonly name: string;
  readonly command: string;
  readonly icon?: string | undefined;
}

export interface ImportableProjectScript {
  readonly name: string;
  readonly command: string;
  readonly category: QuickCommandCategory;
  readonly longRunning: boolean;
  readonly confirmBeforeRun: boolean;
}

export function inferQuickCommandCategoryFromScript(
  script: UpstreamProjectScriptCandidate,
): QuickCommandCategory {
  if (script.icon === "test") return "test";
  if (script.icon === "lint") return "lint";

  const haystack = `${script.name} ${script.command}`.toLowerCase();
  if (/\b(test|vitest|jest|pytest|mocha|ava|playwright|cypress)\b/.test(haystack)) {
    return "test";
  }
  if (/\b(lint|eslint|oxlint|clippy|ruff|flake8|prettier|fmt|format|typecheck)\b/.test(haystack)) {
    return "lint";
  }
  if (
    /\b(build|compile|bundle|tsc\s+-b|vite\s+build|next\s+build|cargo\s+build)\b/.test(haystack)
  ) {
    return "build";
  }
  if (/\b(deploy|release|publish|terraform|kubectl|helm)\b/.test(haystack)) {
    return "deploy";
  }
  if (/\b(docker|migrate|seed|ops|clean|prune)\b/.test(haystack)) {
    return "ops";
  }
  if (script.icon === "play" || /\b(dev|start|serve|watch|preview|storybook)\b/.test(haystack)) {
    return "dev";
  }
  return "custom";
}

export function inferQuickCommandLongRunningFromScript(input: {
  readonly name: string;
  readonly command: string;
  readonly category: QuickCommandCategory;
}): boolean {
  if (input.category === "dev") return true;
  const haystack = `${input.name} ${input.command}`.toLowerCase();
  return /\b(dev|serve|watch|tail|storybook)\b/.test(haystack) && !/\bbuild\b/.test(haystack);
}

/**
 * Collects upstream project/t3.json scripts whose command strings are not yet
 * present in the saved quick commands list.
 */
export function collectImportableProjectScripts(input: {
  readonly projectScripts?: ReadonlyArray<UpstreamProjectScriptCandidate> | undefined;
  readonly fileScripts?: ReadonlyArray<UpstreamProjectScriptCandidate> | undefined;
  readonly existingCommands: ReadonlyArray<Pick<QuickCommand, "command">>;
}): ImportableProjectScript[] {
  const existingCommandStrings = new Set(
    input.existingCommands.map((cmd) => cmd.command.trim()).filter(Boolean),
  );
  const seenCandidates = new Set<string>();
  const combined = [...(input.projectScripts ?? []), ...(input.fileScripts ?? [])];
  const importable: ImportableProjectScript[] = [];

  for (const script of combined) {
    const name = script.name.trim();
    const command = script.command.trim();
    if (!name || !command) continue;
    if (existingCommandStrings.has(command) || seenCandidates.has(command)) continue;
    seenCandidates.add(command);
    const category = inferQuickCommandCategoryFromScript(script);
    const longRunning = inferQuickCommandLongRunningFromScript({ name, command, category });
    importable.push({
      name,
      command,
      category,
      longRunning,
      confirmBeforeRun: isClientHighRiskCommand(command),
    });
  }

  return importable;
}
