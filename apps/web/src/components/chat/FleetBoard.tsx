import { Link, useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ClockIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { cn, newMessageId } from "~/lib/utils";
import { useQuietThreadProjection, useQuietThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";
import {
  type FleetMember,
  formatFleetSlot,
  isFleetTaskStoppable,
  swarmBatches,
  swarmColors,
  swarmLabels,
  swarmPhase,
} from "./fleet";
import { requestLocateFleetBatch } from "./fleetLocate";
import { ParallelSubagentRunCard } from "./ParallelSubagentRunCard";
import type { ParallelBranchModel } from "./ParallelSubagentRunCard.logic";

type Batch = ReturnType<typeof swarmBatches>[number];

function NestedSubBatches({
  childBatches,
  environmentId,
  labels,
  stoppingId,
  onStopTask,
}: {
  readonly childBatches: readonly Batch[];
  readonly environmentId: EnvironmentId;
  readonly labels: ReturnType<typeof swarmLabels>;
  readonly stoppingId: string | null;
  readonly onStopTask?: ((task: FleetMember) => void) | undefined;
}) {
  const gt = useGT();
  if (childBatches.length === 0) return null;
  return (
    <div className="space-y-2 border-l-2 border-border pl-2.5">
      {childBatches.map((sub) => (
        <div
          key={sub.id}
          className="space-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-2"
        >
          <div className="flex flex-wrap items-center gap-1.5 text-2xs">
            <span className="rounded bg-info/12 px-1 py-0.5 font-mono text-info">L2</span>
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{sub.goal}</span>
            <span className={cn("shrink-0 font-mono tabular-nums", swarmColors[sub.phase])}>
              {labels[sub.phase]} · {sub.done}/{sub.count}
              {sub.queued > 0 ? ` · ${gt("{count} queued", { count: sub.queued })}` : ""}
            </span>
          </div>
          <div className="space-y-1">
            {sub.workers.map((child) => {
              const childPhase = swarmPhase(child);
              const attempt = child.swarm.attempt ?? 0;
              return (
                <div
                  key={child.id}
                  className="flex items-center gap-1.5 rounded-md border border-border/50 bg-background/70 px-2 py-1.5 text-2xs"
                >
                  <span
                    className={cn(
                      "shrink-0 rounded bg-current/10 px-1 py-0.5 font-mono",
                      swarmColors[childPhase],
                    )}
                  >
                    {formatFleetSlot(child.swarm.index)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {child.title}
                  </span>
                  {attempt > 0 && (
                    <span className="shrink-0 rounded bg-warning/15 px-1 py-0.5 font-mono text-warning">
                      #{attempt + 1}
                    </span>
                  )}
                  <span className={cn("shrink-0", swarmColors[childPhase])}>
                    {labels[childPhase]}
                  </span>
                  {onStopTask && isFleetTaskStoppable(child) && (
                    <button
                      type="button"
                      disabled={stoppingId === child.id}
                      onClick={() => onStopTask(child)}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border/70 px-1.5 py-0.5 text-muted-foreground hover:border-destructive/60 hover:text-destructive disabled:opacity-50"
                      aria-label={gt("Stop")}
                    >
                      <SquareIcon className="size-2.5" />
                    </button>
                  )}
                  {child.childThreadId && (
                    <Link
                      className="shrink-0 text-info hover:underline"
                      to="/$environmentId/$threadId"
                      params={buildThreadRouteParams(
                        scopeThreadRef(environmentId, child.childThreadId),
                      )}
                    >
                      {gt("Open")}
                    </Link>
                  )}
                </div>
              );
            })}
            {sub.queued > 0 && (
              <div className="flex items-center gap-1.5 px-1 text-2xs text-muted-foreground">
                <ClockIcon className="size-3 shrink-0" />
                <span>{gt("{count} queued", { count: sub.queued })}</span>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function LiveChildBatchLoader({
  environmentId,
  childThreadId,
  labels,
  stoppingId,
  onStopTask,
}: {
  readonly environmentId: EnvironmentId;
  readonly childThreadId: ThreadId;
  readonly labels: ReturnType<typeof swarmLabels>;
  readonly stoppingId: string | null;
  readonly onStopTask?: ((task: FleetMember) => void) | undefined;
}) {
  const childProjection = useQuietThreadProjection(scopeThreadRef(environmentId, childThreadId));
  const childBatches = swarmBatches(childProjection?.projection.subagents ?? []);
  return (
    <NestedSubBatches
      childBatches={childBatches}
      environmentId={environmentId}
      labels={labels}
      stoppingId={stoppingId}
      onStopTask={onStopTask}
    />
  );
}

function buildFleetBranchBadge(
  task: FleetMember,
  nestedChildCount: number,
  hasLiveChildren: boolean,
): string | undefined {
  const parts: string[] = [];
  const attempt = task.swarm.attempt ?? 0;
  if (attempt > 0) parts.push(`#${attempt + 1}`);
  if (nestedChildCount > 0) {
    parts.push(`L2 · ${nestedChildCount}`);
  } else if (hasLiveChildren) {
    parts.push("L2");
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function FleetBoard({
  batches,
  environmentId,
  childBatchesByThreadId,
  threadsWithNestedChildren,
  stoppingId = null,
  retryingBatchId = null,
  onStopTask,
  onStopBatch,
  onRetryTasks,
  onLocateBatch,
  onOpenThread,
}: {
  batches: Batch[];
  environmentId: EnvironmentId;
  childBatchesByThreadId?: ReadonlyMap<ThreadId, readonly Batch[]> | undefined;
  threadsWithNestedChildren?: ReadonlySet<ThreadId> | undefined;
  stoppingId?: string | null | undefined;
  retryingBatchId?: string | null | undefined;
  onStopTask?: ((task: FleetMember) => void) | undefined;
  onStopBatch?: ((batch: Batch) => void) | undefined;
  onRetryTasks?: ((batchId: string, indices: readonly number[]) => void) | undefined;
  onLocateBatch?: ((batchId: string) => void) | undefined;
  onOpenThread?: ((threadId: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<string>();
  const batch = batches.find((b) => b.id === selected) ?? batches[0]!;
  const labels = swarmLabels(gt);
  const canRetryBatch =
    onRetryTasks !== undefined &&
    batch.failedIndices.length > 0 &&
    batch.runningTasks.length === 0 &&
    retryingBatchId !== batch.id;
  const canStopBatch = onStopBatch !== undefined && batch.runningTasks.length > 0;

  const taskById = new Map<string, FleetMember>();
  const toBranchModel = (task: FleetMember, allowRetry: boolean): ParallelBranchModel => {
    taskById.set(task.id, task);
    const phase = swarmPhase(task);
    const staticChildren =
      task.childThreadId !== null ? childBatchesByThreadId?.get(task.childThreadId) : undefined;
    const hasLiveChildren =
      staticChildren === undefined &&
      task.childThreadId !== null &&
      (threadsWithNestedChildren?.has(task.childThreadId) ?? false);
    const nestedChildCount = staticChildren
      ? staticChildren.reduce((sum, sub) => sum + sub.count, 0)
      : 0;
    const canRetryWorker =
      allowRetry &&
      onRetryTasks !== undefined &&
      phase === "blocked" &&
      batch.runningTasks.length === 0 &&
      retryingBatchId !== batch.id;
    const canStopWorker = onStopTask !== undefined && isFleetTaskStoppable(task);
    return {
      id: task.id,
      subagentId: task.id,
      threadId: task.threadId,
      childThreadId: task.childThreadId,
      remote: task.remoteChild,
      providerInstanceId: task.providerInstanceId,
      driver: task.driver,
      title: formatSubagentDisplayTitle(task.title ?? gt("Subagent")),
      prompt: task.prompt || undefined,
      modelLabel: task.executedModel ?? task.model ?? task.modelSelection?.model ?? undefined,
      badgeLabel: buildFleetBranchBadge(task, nestedChildCount, hasLiveChildren),
      status: task.status,
      startedAt: task.startedAt ?? null,
      completedAt: task.completedAt ?? null,
      progress: task.progress ?? undefined,
      result: task.result ?? null,
      recentSteps: task.recentSteps,
      toolCallCount: task.toolCallCount,
      totalTokens: task.totalTokens,
      swarm: task.swarm,
      workflow: task.workflow,
      onStop: canStopWorker ? () => onStopTask(task) : undefined,
      stopping: stoppingId === task.id,
      onRetry: canRetryWorker ? () => onRetryTasks(batch.id, [task.swarm.index]) : undefined,
      retrying: retryingBatchId === batch.id,
    };
  };

  const workerBranches = batch.workers.map((task) => toBranchModel(task, true));
  const integrationBranches = batch.integrations.map((task) => toBranchModel(task, false));

  const renderBranchExtra = (branch: ParallelBranchModel) => {
    const task = taskById.get(branch.id);
    if (!task || task.childThreadId === null) return null;
    const staticChildren = childBatchesByThreadId?.get(task.childThreadId);
    if (staticChildren && staticChildren.length > 0) {
      return (
        <NestedSubBatches
          childBatches={staticChildren}
          environmentId={environmentId}
          labels={labels}
          stoppingId={stoppingId}
          onStopTask={onStopTask}
        />
      );
    }
    if (threadsWithNestedChildren?.has(task.childThreadId)) {
      return (
        <LiveChildBatchLoader
          environmentId={environmentId}
          childThreadId={task.childThreadId}
          labels={labels}
          stoppingId={stoppingId}
          onStopTask={onStopTask}
        />
      );
    }
    return null;
  };

  return (
    <section className="h-full space-y-3 overflow-x-hidden overflow-y-auto p-3 text-xs">
      {batches.length > 1 ? (
        <select
          aria-label={gt("Fleet Board")}
          className="w-full rounded-xl border border-border/75 bg-background px-2.5 py-1.5 text-xs text-foreground"
          value={batch.id}
          onChange={(e) => setSelected(e.target.value)}
        >
          {batches.map((b) => (
            <option value={b.id} key={b.id}>
              {b.goal} · {b.id.slice(0, 6)}
            </option>
          ))}
        </select>
      ) : null}

      <ParallelSubagentRunCard
        key={batch.id}
        branches={workerBranches}
        environmentId={environmentId}
        goalLabel={batch.goal}
        canStop={canStopBatch}
        stopping={stoppingId === batch.id}
        onStopAll={canStopBatch ? () => onStopBatch(batch) : undefined}
        onRetryFailed={
          canRetryBatch ? () => onRetryTasks(batch.id, batch.failedIndices) : undefined
        }
        retrying={retryingBatchId === batch.id}
        onLocateInChat={onLocateBatch ? () => onLocateBatch(batch.id) : undefined}
        onOpenThread={onOpenThread}
        renderBranchExtra={renderBranchExtra}
        className="my-0"
      />

      {integrationBranches.length > 0 ? (
        <ParallelSubagentRunCard
          key={`${batch.id}:integration`}
          branches={integrationBranches}
          environmentId={environmentId}
          goalLabel={gt("Integration")}
          canStop={canStopBatch}
          stopping={stoppingId === batch.id}
          onStopAll={canStopBatch ? () => onStopBatch(batch) : undefined}
          onOpenThread={onOpenThread}
          className="my-0"
        />
      ) : null}
    </section>
  );
}

export function FleetBoardPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const threadProjection = useQuietThreadProjection(threadRef)?.projection;
  const tasks = threadProjection?.subagents;
  const batches = swarmBatches(tasks ?? []);
  const shells = useQuietThreadShells();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const startTurn = useAtomCommand(threadEnvironment.startTurn);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [retryingBatchId, setRetryingBatchId] = useState<string | null>(null);

  const threadsWithNestedChildren = (() => {
    const childIds = new Set<ThreadId>();
    for (const batch of batches) {
      for (const worker of batch.workers) {
        if (worker.childThreadId !== null) childIds.add(worker.childThreadId);
      }
    }
    const parentsWithChildren = new Set<ThreadId>();
    if (childIds.size === 0) return parentsWithChildren;
    for (const shell of shells) {
      if (
        shell.environmentId === threadRef.environmentId &&
        shell.lineage.relationshipToParent === "subagent" &&
        shell.lineage.parentThreadId !== null &&
        childIds.has(shell.lineage.parentThreadId)
      ) {
        parentsWithChildren.add(shell.lineage.parentThreadId);
      }
    }
    return parentsWithChildren;
  })();

  const stopTask = async (task: FleetMember) => {
    if (stoppingId !== null) return;
    setStoppingId(task.id);
    const result = await interruptTurn({
      environmentId: threadRef.environmentId,
      input: { threadId: task.threadId, subagentId: task.id },
    });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
    }
  };

  const stopBatch = async (batch: Batch) => {
    if (stoppingId !== null || batch.runningTasks.length === 0) return;
    setStoppingId(batch.id);
    const results = await Promise.all(
      batch.runningTasks.map((task) =>
        interruptTurn({
          environmentId: threadRef.environmentId,
          input: { threadId: task.threadId, subagentId: task.id },
        }),
      ),
    );
    setStoppingId(null);
    if (results.some((result) => result._tag === "Failure")) {
      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
    }
  };

  const retryTasks = async (batchId: string, indices: readonly number[]) => {
    if (retryingBatchId !== null || !threadProjection || indices.length === 0) return;
    setRetryingBatchId(batchId);
    const indexList = indices.join(", ");
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: gt(
            "Retry failed Fleet tasks in batch {batchId} (botvis_swarm retryIndices=[{indices}]).",
            { batchId, indices: indexList },
          ),
          attachments: [],
        },
        ...(threadProjection.thread.modelSelection
          ? { modelSelection: threadProjection.thread.modelSelection }
          : {}),
        runtimeMode: threadProjection.thread.runtimeMode,
        interactionMode: threadProjection.thread.interactionMode,
      },
    });
    setRetryingBatchId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt("Could not retry Fleet tasks") });
    }
  };

  return batches.length ? (
    <FleetBoard
      environmentId={threadRef.environmentId}
      batches={batches}
      threadsWithNestedChildren={threadsWithNestedChildren}
      stoppingId={stoppingId}
      retryingBatchId={retryingBatchId}
      onStopTask={(task) => void stopTask(task)}
      onStopBatch={(batch) => void stopBatch(batch)}
      onRetryTasks={(batchId, indices) => void retryTasks(batchId, indices)}
      onLocateBatch={(batchId) => requestLocateFleetBatch(threadRef, batchId)}
      onOpenThread={(targetThreadId, targetEnvId) => {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(targetEnvId ?? threadRef.environmentId, targetThreadId),
          ),
        });
      }}
    />
  ) : (
    <p className="p-5 text-sm text-muted-foreground">
      {gt("Enter /fleet and a goal to start a batch.")}
    </p>
  );
}
