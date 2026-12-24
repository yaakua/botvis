import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  isOrchestrationV2WorkActive,
  NodeId,
  ProviderDriverKind,
  type EnvironmentId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItemStatus,
  type ThreadId,
} from "@t3tools/contracts";
import {
  extractSubagentActivityFromThread,
  type ExtractedSubagentActivity,
} from "@t3tools/shared/subagentSteps";
import type * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { memo, use, useState } from "react";
import { useRightPanelStore } from "../../rightPanelStore";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { LinkRequestCard } from "./LinkRequestCard";
import { ParallelSubagentRunCard } from "./ParallelSubagentRunCard";
import type { ParallelBranchModel } from "./ParallelSubagentRunCard.logic";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { WorkLogBlock } from "./WorkLog";

const MAX_LIVE_CHILD_SUBSCRIPTIONS = 4;

const EMPTY_LIVE_ACTIVITY = new Map<string, ExtractedSubagentActivity>();
const EMPTY_LIVE_ACTIVITY_ATOM = Atom.make<ReadonlyMap<string, ExtractedSubagentActivity>>(
  EMPTY_LIVE_ACTIVITY,
).pipe(Atom.withLabel("parallel-subagent:empty-live-activity"));

const liveChildActivityAtomFamily = Atom.family((cacheKey: string) => {
  const [environmentId, targetsJson] = cacheKey.split("\u001f");
  const targets = JSON.parse(targetsJson ?? "[]") as ReadonlyArray<
    readonly [string, ThreadId, OrchestrationV2TurnItemStatus]
  >;
  if (!environmentId || targets.length === 0) return EMPTY_LIVE_ACTIVITY_ATOM;
  return Atom.make((get) => {
    const next = new Map<string, ExtractedSubagentActivity>();
    for (const [id, childThreadId, status] of targets) {
      const structure = get(
        environmentThreadDetails.quietThreadAtom(
          scopeThreadRef(environmentId as EnvironmentId, childThreadId),
        ),
      );
      if (!structure) continue;
      next.set(
        id,
        extractSubagentActivityFromThread({
          turnItems: structure.projection.turnItems,
          providerTurns: structure.projection.providerTurns,
          runtimeRequests: structure.projection.runtimeRequests,
          subagentStatus: status,
        }),
      );
    }
    return next;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`parallel-subagent:live:${environmentId}`));
});

export interface ThreadSessionLiveSnapshot {
  readonly status: OrchestrationV2TurnItemStatus | null;
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
  readonly title: string | null;
  readonly prompt: string | undefined;
  readonly result: string | null;
  readonly activity: ExtractedSubagentActivity;
}

const EMPTY_CREATED_THREADS_SNAPSHOT = new Map<string, ThreadSessionLiveSnapshot>();
const EMPTY_CREATED_THREADS_ATOM = Atom.make<ReadonlyMap<string, ThreadSessionLiveSnapshot>>(
  EMPTY_CREATED_THREADS_SNAPSHOT,
).pipe(Atom.withLabel("parallel-created-threads:empty"));

function mapRunStatusToTurnItemStatus(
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

const createdThreadsLiveAtomFamily = Atom.family((cacheKey: string) => {
  const [environmentId, targetsJson] = cacheKey.split("\u001f");
  const targets = JSON.parse(targetsJson ?? "[]") as ReadonlyArray<readonly [string, ThreadId]>;
  if (!environmentId || targets.length === 0) return EMPTY_CREATED_THREADS_ATOM;
  return Atom.make((get) => {
    const next = new Map<string, ThreadSessionLiveSnapshot>();
    for (const [id, targetThreadId] of targets) {
      const ref = scopeThreadRef(environmentId as EnvironmentId, targetThreadId);
      const structure = get(environmentThreadDetails.quietThreadAtom(ref));
      const full = get(environmentThreadDetails.threadAtom(ref));
      const projection = full?.projection;
      if (!structure && !projection) continue;
      const latestRun = projection?.runs.at(-1) ?? structure?.projection.runs.at(-1);
      const status = mapRunStatusToTurnItemStatus(latestRun?.status);
      const promptMessage = projection?.messages.find(
        (message) => message.role === "user" && message.text.trim().length > 0,
      );
      const assistantMessage = projection?.messages.findLast(
        (message) => message.role === "assistant" && message.text.trim().length > 0,
      );
      const activity = extractSubagentActivityFromThread({
        turnItems: structure?.projection.turnItems ?? projection?.turnItems ?? [],
        providerTurns: structure?.projection.providerTurns ?? projection?.providerTurns,
        runtimeRequests: structure?.projection.runtimeRequests ?? projection?.runtimeRequests,
        subagentStatus: status ?? "running",
      });
      next.set(id, {
        status,
        startedAt: latestRun?.startedAt ?? null,
        completedAt: latestRun?.completedAt ?? null,
        title: projection?.thread.title ?? structure?.projection.thread.title ?? null,
        prompt: promptMessage?.text.trim() || undefined,
        result: assistantMessage?.text.trim() || null,
        activity,
      });
    }
    return next;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`parallel-created-threads:${environmentId}`));
});

export function useLiveThreadSessionSnapshots(
  environmentId: EnvironmentId,
  targets: ReadonlyArray<readonly [string, ThreadId]>,
): ReadonlyMap<string, ThreadSessionLiveSnapshot> {
  const capped = targets.slice(0, MAX_LIVE_CHILD_SUBSCRIPTIONS);
  const targetsKey = JSON.stringify(capped);
  return useAtomValue(
    capped.length === 0
      ? EMPTY_CREATED_THREADS_ATOM
      : createdThreadsLiveAtomFamily(`${environmentId}\u001f${targetsKey}`),
  );
}

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const { item, visibility } = row.projectedItem;
  if (item.type === "subagent") {
    if ((row.subagents?.length ?? 1) > 1) {
      return <V2SubagentGroup key={row.id} row={row} />;
    }
    return <V2SingleSubagentRow key={row.id} row={row} />;
  }
  if (item.type === "thread_created" && (row.createdThreads?.length ?? 1) > 1) {
    return <V2CreatedThreadsGroup key={row.id} row={row} />;
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  return (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
    />
  );
}

const V2SingleSubagentRow = memo(function V2SingleSubagentRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { item } = row.projectedItem;
  const isFleet = useAtomValue(
    environmentThreadDetails.threadAtom(
      scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId),
    ),
    (thread) =>
      item.type === "subagent" &&
      thread?.projection.subagents.some(
        (agent) => agent.id === item.subagentId && agent.swarm !== undefined,
      ) === true,
  );
  if (isFleet) {
    return <V2SubagentGroup row={row} />;
  }
  return (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
    />
  );
});

const V2SubagentGroup = memo(function V2SubagentGroup({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const [stopping, setStopping] = useState(false);

  const members = (row.subagents ?? [row.projectedItem]).flatMap(({ item }) =>
    item.type === "subagent" ? [item] : [],
  );
  const liveAgents = useAtomValue(
    environmentThreadDetails.threadAtom(
      scopeThreadRef(ctx.activeThreadEnvironmentId, row.projectedItem.item.threadId),
    ),
    (thread) => thread?.projection.subagents,
  );

  const branches: ReadonlyArray<ParallelBranchModel> = members.map((item) => {
    const live = liveAgents?.find((agent) => agent.id === item.subagentId);
    const status = live?.status ?? item.status;
    return {
      id: item.id,
      subagentId: item.subagentId,
      threadId: item.threadId,
      childThreadId: live?.childThreadId ?? item.childThreadId,
      remote: live?.remoteChild ?? item.remoteChild,
      providerInstanceId: live?.providerInstanceId ?? item.providerInstanceId,
      driver: live?.driver ?? item.driver,
      title: formatSubagentDisplayTitle(live?.title ?? item.title ?? gt("Subagent")),
      prompt: live?.prompt || item.prompt || undefined,
      modelLabel: live?.executedModel ?? live?.model ?? live?.modelSelection?.model ?? undefined,
      status,
      startedAt: live?.startedAt ?? item.startedAt,
      completedAt: live?.completedAt ?? item.completedAt,
      progress: live?.progress ?? item.progress,
      result: live?.result ?? item.result,
      recentSteps: live?.recentSteps,
      toolCallCount: live?.toolCallCount,
      totalTokens: live?.totalTokens,
      swarm: live?.swarm,
      workflow: live?.workflow,
    };
  });

  // Subscribe only to live local child threads (capped) so settled parallel runs open zero subscriptions.
  const activeLocalChildren = branches
    .filter(
      (branch): branch is ParallelBranchModel & { readonly childThreadId: ThreadId } =>
        isOrchestrationV2WorkActive(branch.status) && branch.childThreadId !== null,
    )
    .slice(0, MAX_LIVE_CHILD_SUBSCRIPTIONS);

  const activeChildrenKey = JSON.stringify(
    activeLocalChildren.map((branch) => [branch.id, branch.childThreadId, branch.status] as const),
  );

  const liveActivityAtom =
    activeLocalChildren.length === 0
      ? EMPTY_LIVE_ACTIVITY_ATOM
      : liveChildActivityAtomFamily(`${ctx.activeThreadEnvironmentId}\u001f${activeChildrenKey}`);

  const liveActivityById = useAtomValue(liveActivityAtom);

  const activeBranches = branches.filter((branch) => isOrchestrationV2WorkActive(branch.status));

  const handleStopAll = async () => {
    if (stopping || activeBranches.length === 0 || !ctx.canOperateThread) return;
    setStopping(true);
    const results = await Promise.all(
      activeBranches.map((branch) =>
        interruptTurn({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { threadId: branch.threadId, subagentId: branch.subagentId },
        }),
      ),
    );
    setStopping(false);
    if (results.some((result) => result._tag === "Failure")) {
      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
    }
  };

  const handleOpenFleetBoard = ctx.threadRef
    ? () => {
        if (!ctx.threadRef) return;
        useRightPanelStore.getState().toggle(ctx.threadRef, "fleet");
      }
    : undefined;

  return (
    <WorkLogBlock continues={row.continuesWorkLog}>
      <ParallelSubagentRunCard
        branches={branches}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        liveActivityById={liveActivityById}
        canStop={ctx.canOperateThread}
        stopping={stopping}
        onStopAll={() => void handleStopAll()}
        onOpenThread={ctx.onOpenThread}
        onOpenFleetBoard={handleOpenFleetBoard}
        onLayoutChange={() => ctx.onToggleWorkEntry(row.id, false)}
      />
    </WorkLogBlock>
  );
});

const V2CreatedThreadsGroup = memo(function V2CreatedThreadsGroup({
  row,
}: {
  row: Extract<TimelineRow, { kind: "event" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const [stopping, setStopping] = useState(false);

  const members = (row.createdThreads ?? [row.projectedItem]).flatMap(({ item }) =>
    item.type === "thread_created" ? [item] : [],
  );

  const liveSnapshots = useLiveThreadSessionSnapshots(
    ctx.activeThreadEnvironmentId,
    members.map((item) => [item.id, item.targetThreadId] as const),
  );

  const liveActivityById = new Map<string, ExtractedSubagentActivity>();
  const branches: ReadonlyArray<ParallelBranchModel> = members.map((item) => {
    const live = liveSnapshots.get(item.id);
    if (live) {
      liveActivityById.set(item.id, live.activity);
    }
    const status: OrchestrationV2TurnItemStatus = live?.status ?? "running";
    return {
      id: item.id,
      subagentId: NodeId.make(item.id),
      threadId: item.threadId,
      childThreadId: item.targetThreadId,
      providerInstanceId: item.targetProviderInstanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      title: live?.title ?? item.title ?? gt("Created thread"),
      prompt: live?.prompt,
      modelLabel: item.targetModel,
      status,
      startedAt: live?.startedAt ?? item.startedAt,
      completedAt: live?.completedAt ?? null,
      result: live?.result ?? null,
    };
  });

  const activeTargets = branches.filter(
    (branch): branch is ParallelBranchModel & { readonly childThreadId: ThreadId } =>
      isOrchestrationV2WorkActive(branch.status) && branch.childThreadId !== null,
  );

  const handleStopAll = async () => {
    if (stopping || activeTargets.length === 0 || !ctx.canOperateThread) return;
    setStopping(true);
    const results = await Promise.all(
      activeTargets.map((branch) =>
        interruptTurn({
          environmentId: ctx.activeThreadEnvironmentId,
          input: { threadId: branch.childThreadId },
        }),
      ),
    );
    setStopping(false);
    if (results.some((result) => result._tag === "Failure")) {
      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
    }
  };

  return (
    <WorkLogBlock continues={row.continuesWorkLog}>
      <ParallelSubagentRunCard
        branches={branches}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        liveActivityById={liveActivityById}
        presentation="sessions"
        canStop={ctx.canOperateThread}
        stopping={stopping}
        onStopAll={() => void handleStopAll()}
        onOpenThread={ctx.onOpenThread}
        onLayoutChange={() => ctx.onToggleWorkEntry(row.id, false)}
      />
    </WorkLogBlock>
  );
});
