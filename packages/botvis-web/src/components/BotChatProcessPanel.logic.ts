export type BotChatProcessStepType =
  | "reasoning"
  | "command"
  | "file_change"
  | "file_search"
  | "web_search"
  | "tool"
  | "subagent"
  | "plan"
  | "notice"
  | "error";

export type BotChatProcessStepStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface BotChatProcessStepView {
  readonly id: string;
  readonly type: BotChatProcessStepType;
  readonly status: BotChatProcessStepStatus;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly ordinal: number;
}

export interface BotChatProcessView {
  readonly startedAt?: string | undefined;
  readonly completedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly steps: ReadonlyArray<BotChatProcessStepView>;
}

export interface BotChatProcessStats {
  readonly stepCount: number;
  readonly reasoningCount: number;
  readonly filesChanged: number;
  readonly filesRead: number;
  readonly commandsRun: number;
  readonly searches: number;
  readonly otherTools: number;
  readonly additions: number;
  readonly deletions: number;
}

export type BotChatProcessDisplayItem =
  | {
      readonly kind: "step";
      readonly step: BotChatProcessStepView;
    }
  | {
      readonly kind: "action_group";
      readonly id: string;
      readonly steps: ReadonlyArray<BotChatProcessStepView>;
      readonly stats: BotChatProcessStats;
      readonly primaryType: BotChatProcessStepType;
      readonly isRunning: boolean;
      readonly isFailed: boolean;
      readonly startedAt?: string | undefined;
      readonly completedAt?: string | undefined;
      readonly durationMs?: number | undefined;
    };

const VALID_STEP_TYPES = new Set<string>([
  "reasoning",
  "command",
  "file_change",
  "file_search",
  "web_search",
  "tool",
  "subagent",
  "plan",
  "notice",
  "error",
]);

const VALID_STEP_STATUSES = new Set<string>([
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

function parseDiffStatsFromTitle(title: string): { additions?: number; deletions?: number } {
  const match = /\((?:\+(\d+))?\s*(?:-(\d+))?\)\s*$/.exec(title);
  if (!match) return {};
  const additions = match[1] ? Number(match[1]) : undefined;
  const deletions = match[2] ? Number(match[2]) : undefined;
  return {
    ...(additions !== undefined && Number.isFinite(additions) ? { additions } : {}),
    ...(deletions !== undefined && Number.isFinite(deletions) ? { deletions } : {}),
  };
}

export function extractBotChatProcess(
  metadata: Record<string, unknown> | null | undefined,
): BotChatProcessView | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = metadata.process;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;

  const startedAt = typeof record.startedAt === "string" ? record.startedAt : undefined;
  const completedAt = typeof record.completedAt === "string" ? record.completedAt : undefined;
  const durationMs =
    typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
      ? Math.max(0, record.durationMs)
      : undefined;

  const steps: BotChatProcessStepView[] = [];
  if (Array.isArray(record.steps)) {
    for (const item of record.steps) {
      if (!item || typeof item !== "object") continue;
      const s = item as Record<string, unknown>;
      if (typeof s.id !== "string" || !s.id) continue;
      const type =
        typeof s.type === "string" && VALID_STEP_TYPES.has(s.type)
          ? (s.type as BotChatProcessStepType)
          : "tool";
      const status =
        typeof s.status === "string" && VALID_STEP_STATUSES.has(s.status)
          ? (s.status as BotChatProcessStepStatus)
          : "completed";
      const title = typeof s.title === "string" ? s.title : "";
      const detail = typeof s.detail === "string" && s.detail.length > 0 ? s.detail : undefined;
      const stepStartedAt = typeof s.startedAt === "string" ? s.startedAt : undefined;
      const stepCompletedAt = typeof s.completedAt === "string" ? s.completedAt : undefined;
      const stepDurationMs =
        typeof s.durationMs === "number" && Number.isFinite(s.durationMs)
          ? Math.max(0, s.durationMs)
          : undefined;
      const fallbackDiff = type === "file_change" ? parseDiffStatsFromTitle(title) : {};
      const additions =
        typeof s.additions === "number" && Number.isFinite(s.additions)
          ? Math.max(0, s.additions)
          : fallbackDiff.additions;
      const deletions =
        typeof s.deletions === "number" && Number.isFinite(s.deletions)
          ? Math.max(0, s.deletions)
          : fallbackDiff.deletions;
      const ordinal = typeof s.ordinal === "number" && Number.isFinite(s.ordinal) ? s.ordinal : 0;

      steps.push({
        id: s.id,
        type,
        status,
        title,
        ...(detail ? { detail } : {}),
        ...(stepStartedAt ? { startedAt: stepStartedAt } : {}),
        ...(stepCompletedAt ? { completedAt: stepCompletedAt } : {}),
        ...(stepDurationMs !== undefined ? { durationMs: stepDurationMs } : {}),
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {}),
        ordinal,
      });
    }
  }

  if (!startedAt && !completedAt && durationMs === undefined && steps.length === 0) {
    return null;
  }

  return {
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    steps,
  };
}

export function formatProcessDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${String(remMinutes).padStart(2, "0")}m`;
}

export function deriveElapsedMs(
  options: {
    readonly startedAt?: string | undefined;
    readonly completedAt?: string | undefined;
    readonly durationMs?: number | undefined;
    readonly live: boolean;
  },
  nowMs: number,
): number | null {
  if (!options.live && options.durationMs !== undefined) {
    return Math.max(0, options.durationMs);
  }
  if (!options.startedAt) {
    return options.durationMs !== undefined ? Math.max(0, options.durationMs) : null;
  }
  const startMs = Date.parse(options.startedAt);
  if (Number.isNaN(startMs)) return null;
  if (!options.live && options.completedAt) {
    const endMs = Date.parse(options.completedAt);
    if (!Number.isNaN(endMs)) return Math.max(0, endMs - startMs);
  }
  if (!options.live) {
    return options.durationMs !== undefined ? Math.max(0, options.durationMs) : null;
  }
  return Math.max(0, nowMs - startMs);
}

function isReadFileTool(step: BotChatProcessStepView): boolean {
  if (step.type !== "tool") return false;
  return /^(?:read\b|read_file\b)/i.test(step.title.trim());
}

export function computeProcessStats(
  steps: ReadonlyArray<BotChatProcessStepView>,
): BotChatProcessStats {
  let reasoningCount = 0;
  let filesChanged = 0;
  let filesRead = 0;
  let commandsRun = 0;
  let searches = 0;
  let otherTools = 0;
  let additions = 0;
  let deletions = 0;

  for (const step of steps) {
    if (step.type === "reasoning") {
      reasoningCount += 1;
    } else if (step.type === "file_change") {
      filesChanged += 1;
      additions += step.additions ?? 0;
      deletions += step.deletions ?? 0;
    } else if (step.type === "command") {
      commandsRun += 1;
    } else if (step.type === "file_search" || step.type === "web_search") {
      searches += 1;
    } else if (isReadFileTool(step)) {
      filesRead += 1;
    } else if (step.type !== "error" && step.type !== "notice") {
      otherTools += 1;
    }
  }

  return {
    stepCount: steps.length,
    reasoningCount,
    filesChanged,
    filesRead,
    commandsRun,
    searches,
    otherTools,
    additions,
    deletions,
  };
}

export function formatActionStatsText(stats: BotChatProcessStats, isChinese: boolean): string {
  const parts: string[] = [];
  if (stats.filesChanged > 0) {
    parts.push(
      isChinese
        ? `改了 ${stats.filesChanged} 个文件`
        : `edited ${stats.filesChanged} ${stats.filesChanged === 1 ? "file" : "files"}`,
    );
  }
  if (stats.commandsRun > 0) {
    parts.push(
      isChinese
        ? `执行了 ${stats.commandsRun} 条命令`
        : `ran ${stats.commandsRun} ${stats.commandsRun === 1 ? "command" : "commands"}`,
    );
  }
  if (stats.filesRead > 0) {
    parts.push(
      isChinese
        ? `读取了 ${stats.filesRead} 个文件`
        : `read ${stats.filesRead} ${stats.filesRead === 1 ? "file" : "files"}`,
    );
  }
  if (stats.searches > 0) {
    parts.push(
      isChinese
        ? `搜索了 ${stats.searches} 次`
        : `${stats.searches} ${stats.searches === 1 ? "search" : "searches"}`,
    );
  }
  if (stats.otherTools > 0 && parts.length === 0) {
    parts.push(
      isChinese
        ? `调用了 ${stats.otherTools} 个工具`
        : `called ${stats.otherTools} ${stats.otherTools === 1 ? "tool" : "tools"}`,
    );
  }
  return parts.join(isChinese ? "，" : ", ");
}

export function summarizeProcessSteps(
  steps: ReadonlyArray<BotChatProcessStepView>,
  isChinese: boolean,
): string {
  const stats = computeProcessStats(steps);
  const actionText = formatActionStatsText(stats, isChinese);
  if (stats.stepCount === 0) {
    return isChinese ? "处理过程" : "Process";
  }
  const stepLabel = isChinese
    ? `${stats.stepCount} 个步骤`
    : `${stats.stepCount} ${stats.stepCount === 1 ? "step" : "steps"}`;
  if (actionText) {
    return `${stepLabel} · ${actionText}`;
  }
  if (stats.reasoningCount > 0) {
    return isChinese
      ? stats.reasoningCount > 1
        ? `思考过程（${stats.reasoningCount} 步）`
        : "思考过程"
      : stats.reasoningCount > 1
        ? `Thought (${stats.reasoningCount} steps)`
        : "Thought";
  }
  return stepLabel;
}

export function groupProcessSteps(
  steps: ReadonlyArray<BotChatProcessStepView>,
): ReadonlyArray<BotChatProcessDisplayItem> {
  const result: BotChatProcessDisplayItem[] = [];
  let buffer: BotChatProcessStepView[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      result.push({ kind: "step", step: buffer[0]! });
      buffer = [];
      return;
    }
    const groupSteps = buffer;
    buffer = [];
    const stats = computeProcessStats(groupSteps);
    const primaryType: BotChatProcessStepType =
      stats.commandsRun > 0
        ? "command"
        : stats.filesChanged > 0
          ? "file_change"
          : stats.searches > 0
            ? "file_search"
            : groupSteps[0]!.type;
    const isRunning = groupSteps.some((s) => s.status === "running" || s.status === "pending");
    const isFailed = groupSteps.some((s) => s.status === "failed");
    const startedAt = groupSteps.find((s) => s.startedAt)?.startedAt;
    const completedAt = [...groupSteps].reverse().find((s) => s.completedAt)?.completedAt;
    let durationMs: number | undefined;
    if (startedAt && completedAt) {
      const startMs = Date.parse(startedAt);
      const endMs = Date.parse(completedAt);
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
        durationMs = Math.max(0, endMs - startMs);
      }
    }
    if (durationMs === undefined) {
      const summed = groupSteps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
      if (summed > 0) durationMs = summed;
    }

    result.push({
      kind: "action_group",
      id: `group:${groupSteps[0]!.id}:${groupSteps.length}`,
      steps: groupSteps,
      stats,
      primaryType,
      isRunning,
      isFailed,
      ...(startedAt ? { startedAt } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
  };

  for (const step of steps) {
    if (step.type === "reasoning" || step.type === "error") {
      flushBuffer();
      result.push({ kind: "step", step });
    } else {
      buffer.push(step);
    }
  }
  flushBuffer();

  return result;
}
