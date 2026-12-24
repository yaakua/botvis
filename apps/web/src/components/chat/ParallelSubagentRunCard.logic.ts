import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type NodeId,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2SubagentStep,
  type OrchestrationV2TurnItemStatus,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import {
  classifySubagentStepKind,
  type ExtractedSubagentActivity,
} from "@t3tools/shared/subagentSteps";
import * as DateTime from "effect/DateTime";

const MAX_AUTO_EXPANDED_ACTIVE_BRANCHES = 3;
const MAX_VISIBLE_LIVE_STEPS = 4;

export type ParallelBranchPhase =
  | "working"
  | "approval"
  | "retrying"
  | "done"
  | "failed"
  | "stopped"
  | "queued";

export interface ParallelBranchBotContext {
  readonly botId: string;
  readonly conversationId: string | null;
  readonly botName: string;
}

export interface ParallelBranchModel {
  readonly id: string;
  readonly subagentId: NodeId;
  readonly threadId: ThreadId;
  readonly childThreadId: ThreadId | null;
  readonly remote?: OrchestrationV2RemoteTaskChild | undefined;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly title: string;
  readonly prompt?: string | undefined;
  readonly modelLabel?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly targetKind?: "bot" | "project" | undefined;
  readonly badgeLabel?: string | undefined;
  readonly botContext?: ParallelBranchBotContext | undefined;
  readonly status: OrchestrationV2TurnItemStatus;
  readonly startedAt: DateTime.Utc | string | null;
  readonly completedAt: DateTime.Utc | string | null;
  readonly progress?: string | undefined;
  readonly result: string | null;
  readonly recentSteps?: ReadonlyArray<OrchestrationV2SubagentStep> | undefined;
  readonly toolCallCount?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly swarm?: OrchestrationV2Subagent["swarm"] | undefined;
  readonly workflow?: OrchestrationV2Subagent["workflow"] | undefined;
  readonly onOpen?: (() => void) | undefined;
  readonly onStop?: (() => void) | undefined;
  readonly stopping?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly retrying?: boolean | undefined;
}

export interface ResolvedParallelBranch {
  readonly branch: ParallelBranchModel;
  readonly phase: ParallelBranchPhase;
  readonly active: boolean;
  readonly steps: ReadonlyArray<OrchestrationV2SubagentStep>;
  readonly visibleSteps: ReadonlyArray<OrchestrationV2SubagentStep>;
  readonly outcomeSummary: string | null;
  readonly actionCount: number;
  readonly tokenCount: number;
  readonly hasPendingApproval: boolean;
}

export type ParallelRunHeaderState =
  | { readonly kind: "approval"; readonly count: number }
  | { readonly kind: "working"; readonly count: number }
  | { readonly kind: "failed"; readonly failedCount: number; readonly doneCount: number }
  | { readonly kind: "stopped" }
  | { readonly kind: "done" };

export interface ParallelRunSummary {
  readonly branches: ReadonlyArray<ResolvedParallelBranch>;
  readonly headerState: ParallelRunHeaderState;
  readonly activeCount: number;
  readonly doneCount: number;
  readonly failedCount: number;
  readonly approvalCount: number;
  readonly totalActions: number;
  readonly totalTokens: number;
  readonly isActive: boolean;
  readonly fleetBatchId: string | null;
  readonly fleetGoal: string | null;
  readonly fleetQueuedCount: number;
  readonly hasFleet: boolean;
}

function isoOrNull(value: DateTime.Utc | string | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : DateTime.formatIso(value);
}

export function branchTiming(
  branch: Pick<ParallelBranchModel, "status" | "startedAt" | "completedAt">,
) {
  return {
    status: branch.status,
    startedAt: isoOrNull(branch.startedAt),
    completedAt: isoOrNull(branch.completedAt),
  };
}

function fallbackStepsFromProgress(
  branch: ParallelBranchModel,
): ReadonlyArray<OrchestrationV2SubagentStep> {
  const cleaned = subagentCardDetail(branch.progress);
  if (!cleaned) return [];
  const kind = classifySubagentStepKind(cleaned);
  const active = isOrchestrationV2WorkActive(branch.status);
  return [
    {
      id: `progress-fallback:${branch.subagentId}`,
      kind,
      label: cleaned,
      status: active
        ? kind === "retry"
          ? "retrying"
          : "running"
        : branch.status === "failed"
          ? "failed"
          : "completed",
    },
  ];
}

export function stripSwarmSentinel(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const lines = trimmed
    .split(/\r?\n/u)
    .filter((line) => !/^SWARM_OK(?:\s+[0-9a-f]{40,64})?$/u.test(line.trim()));
  const joined = lines.join("\n").trim();
  return joined.length > 0 ? joined : trimmed;
}

export function resolveBranchOutcome(branch: ParallelBranchModel): string | null {
  if (branch.status === "completed") {
    const cleaned = stripSwarmSentinel(branch.result);
    if (!cleaned) return null;
    const firstLine = cleaned
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return subagentCardDetail(firstLine ?? cleaned);
  }
  if (branch.status === "failed") {
    return subagentCardDetail(branch.result) ?? subagentCardDetail(branch.progress);
  }
  return null;
}

export function resolveParallelBranch(
  branch: ParallelBranchModel,
  liveActivity?: ExtractedSubagentActivity | undefined,
): ResolvedParallelBranch {
  const active = isOrchestrationV2WorkActive(branch.status);
  const liveSteps = liveActivity?.steps ?? [];
  const persistedSteps = branch.recentSteps ?? [];
  const steps =
    liveSteps.length > 0
      ? liveSteps
      : persistedSteps.length > 0
        ? persistedSteps
        : fallbackStepsFromProgress(branch);

  const hasPendingApproval =
    liveActivity?.hasPendingApproval === true ||
    (active && steps.some((step) => step.kind === "approval" && step.status === "running"));
  const isRetrying = active && steps.at(-1)?.status === "retrying";

  let phase: ParallelBranchPhase;
  if (hasPendingApproval) {
    phase = "approval";
  } else if (isRetrying) {
    phase = "retrying";
  } else if (branch.status === "pending") {
    phase = "queued";
  } else if (active) {
    phase = "working";
  } else if (branch.status === "completed") {
    phase = "done";
  } else if (branch.status === "failed") {
    phase = "failed";
  } else {
    phase = "stopped";
  }

  const actionCount = Math.max(
    liveActivity?.toolCallCount ?? 0,
    branch.toolCallCount ?? 0,
    branch.workflow?.toolCalls ?? 0,
    steps.filter((step) => step.kind !== "retry" && step.kind !== "thinking").length,
  );
  const tokenCount = Math.max(
    liveActivity?.totalTokens ?? 0,
    branch.totalTokens ?? 0,
    branch.workflow?.totalTokens ?? 0,
  );

  return {
    branch,
    phase,
    active,
    steps,
    visibleSteps: active ? steps.slice(-MAX_VISIBLE_LIVE_STEPS) : steps,
    outcomeSummary: resolveBranchOutcome(branch),
    actionCount,
    tokenCount,
    hasPendingApproval,
  };
}

export function summarizeParallelRun(
  branches: ReadonlyArray<ParallelBranchModel>,
  liveActivityById?: ReadonlyMap<string, ExtractedSubagentActivity> | undefined,
): ParallelRunSummary {
  const resolved = branches.map((branch) =>
    resolveParallelBranch(branch, liveActivityById?.get(branch.id)),
  );
  let activeCount = 0;
  let doneCount = 0;
  let failedCount = 0;
  let stoppedCount = 0;
  let approvalCount = 0;
  let totalActions = 0;
  let totalTokens = 0;
  let fleetBatchId: string | null = null;
  let fleetGoal: string | null = null;
  let fleetCount = 0;
  let hasFleet = false;

  for (const item of resolved) {
    if (item.active) activeCount += 1;
    if (item.phase === "approval") approvalCount += 1;
    if (item.phase === "done") doneCount += 1;
    if (item.phase === "failed") failedCount += 1;
    if (item.phase === "stopped") stoppedCount += 1;
    totalActions += item.actionCount;
    totalTokens += item.tokenCount;
    if (item.branch.swarm) {
      hasFleet = true;
      if (fleetBatchId === null) fleetBatchId = item.branch.swarm.id;
      if (fleetGoal === null) fleetGoal = item.branch.swarm.goal;
      fleetCount = Math.max(fleetCount, item.branch.swarm.count);
    }
  }

  const fleetQueuedCount = hasFleet ? Math.max(0, fleetCount - resolved.length) : 0;

  let headerState: ParallelRunHeaderState;
  if (approvalCount > 0) {
    headerState = { kind: "approval", count: approvalCount };
  } else if (activeCount > 0) {
    headerState = { kind: "working", count: activeCount };
  } else if (failedCount > 0) {
    headerState = { kind: "failed", failedCount, doneCount };
  } else if (stoppedCount > 0 && doneCount === 0) {
    headerState = { kind: "stopped" };
  } else {
    headerState = { kind: "done" };
  }

  return {
    branches: resolved,
    headerState,
    activeCount,
    doneCount,
    failedCount,
    approvalCount,
    totalActions,
    totalTokens,
    isActive: activeCount > 0,
    fleetBatchId,
    fleetGoal,
    fleetQueuedCount,
    hasFleet,
  };
}

/**
 * Default expansion rule:
 * - User manual toggle always wins (keyed per branch id).
 * - While running, auto-expand up to the first 3 active branches (plus any branch needing approval).
 * - Once completed, auto-collapse steps so the single-line outcome takes center stage.
 */
export function isParallelBranchExpanded(input: {
  readonly branchId: string;
  readonly resolved: ResolvedParallelBranch;
  readonly activeRank: number;
  readonly userOverrides: ReadonlyMap<string, boolean>;
}): boolean {
  const override = input.userOverrides.get(input.branchId);
  if (override !== undefined) return override;
  if (input.resolved.hasPendingApproval) return true;
  if (!input.resolved.active) return false;
  return input.activeRank < MAX_AUTO_EXPANDED_ACTIVE_BRANCHES;
}

export function canOpenParallelBranch(
  branch: Pick<ParallelBranchModel, "childThreadId" | "remote">,
): { readonly threadId: ThreadId; readonly environmentId?: EnvironmentId } | null {
  if (branch.childThreadId !== null) {
    return { threadId: branch.childThreadId };
  }
  if (branch.remote !== undefined) {
    return { threadId: branch.remote.threadId, environmentId: branch.remote.environmentId };
  }
  return null;
}

export interface EmbeddedBranchThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export function resolveBranchEmbeddedTarget(
  branch: Pick<ParallelBranchModel, "childThreadId" | "remote">,
  environmentId: EnvironmentId | undefined,
): EmbeddedBranchThreadTarget | null {
  if (branch.remote !== undefined) {
    return {
      environmentId: branch.remote.environmentId,
      threadId: branch.remote.threadId,
    };
  }
  if (branch.childThreadId !== null && environmentId !== undefined) {
    return {
      environmentId,
      threadId: branch.childThreadId,
    };
  }
  return null;
}

export function mapOrchestrationRunStatusToBranchStatus(
  status: OrchestrationV2Run["status"] | undefined,
): OrchestrationV2TurnItemStatus | null {
  switch (status) {
    case "queued":
      return "pending";
    case "preparing":
    case "starting":
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    default:
      return null;
  }
}

export function resolveBranchDialogLiveState(input: {
  readonly resolved: ResolvedParallelBranch;
  readonly latestRunStatus?: OrchestrationV2Run["status"] | undefined;
  readonly latestRunStartedAt?: DateTime.Utc | null | undefined;
  readonly latestRunCompletedAt?: DateTime.Utc | null | undefined;
  readonly liveActivity?: ExtractedSubagentActivity | undefined;
}): {
  readonly phase: ParallelBranchPhase;
  readonly timing: ReturnType<typeof branchTiming>;
  readonly actionCount: number;
  readonly tokenCount: number;
} {
  const { resolved, latestRunStatus, latestRunStartedAt, latestRunCompletedAt, liveActivity } =
    input;
  const mappedStatus = mapOrchestrationRunStatusToBranchStatus(latestRunStatus);
  if (mappedStatus === null && liveActivity === undefined) {
    return {
      phase: resolved.phase,
      timing: branchTiming(resolved.branch),
      actionCount: resolved.actionCount,
      tokenCount: resolved.tokenCount,
    };
  }
  const effectiveStatus = mappedStatus ?? resolved.branch.status;
  const active = isOrchestrationV2WorkActive(effectiveStatus);
  const merged = resolveParallelBranch(
    {
      ...resolved.branch,
      status: effectiveStatus,
      startedAt:
        active && latestRunStartedAt
          ? latestRunStartedAt
          : (resolved.branch.startedAt ?? latestRunStartedAt ?? null),
      completedAt: active ? null : (latestRunCompletedAt ?? resolved.branch.completedAt),
    },
    liveActivity,
  );
  return {
    phase: merged.phase,
    timing: branchTiming(merged.branch),
    actionCount: Math.max(resolved.actionCount, merged.actionCount),
    tokenCount: Math.max(resolved.tokenCount, merged.tokenCount),
  };
}
