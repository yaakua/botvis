// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import {
  swarmVerifiedResult,
  TrimmedNonEmptyString,
  CommandId,
  ProjectId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import { ValidationError } from "./errors.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { McpInvocationScope } from "../../../apps/server/src/mcp/McpInvocationContext.ts";
import { OrchestratorMcpService } from "../../../apps/server/src/mcp/OrchestratorMcpService.ts";
import {
  ThreadManagementService,
  latestActiveRun,
} from "../../../apps/server/src/orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import type { BotvisCallerContext } from "./mcpTools.ts";
import type { BotvisControlPlane } from "./runtime.ts";
import { fastForward, readBase, readContribution, tryFastMerge } from "./swarmGit.ts";

type Assignment = NonNullable<OrchestrationV2Subagent["swarm"]>;
type Member = OrchestrationV2Subagent & { readonly swarm: Assignment };

export const FLEET_MIN_TASKS = 2;
export const FLEET_MAX_TASKS = 24;
export const FLEET_DEFAULT_CONCURRENCY = 6;
export const FLEET_MAX_CONCURRENCY = 12;
export const FLEET_MAX_DEPTH = 2;
export const FLEET_MAX_TREE_TASKS = 48;
export const FLEET_MAX_AUTO_RETRIES = 1;
export const FLEET_MAX_TOTAL_ATTEMPTS = 3;

const ACTIVE_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
  "idle",
]);

interface PlannedFleetItem {
  readonly index: number;
  readonly title: string;
  readonly task: string;
  readonly assignment: Assignment;
}

interface QueuedFleetEntry {
  readonly index: number;
  readonly attempt: number;
  readonly retryReason?: string;
}

interface FleetBatchPlan {
  readonly swarmId: string;
  readonly parentThreadId: ThreadId;
  readonly rootThreadId: ThreadId;
  readonly depth: number;
  readonly parentSwarmId: string | undefined;
  readonly parentSlotIndex: number | undefined;
  readonly goal: string;
  readonly totalCount: number;
  readonly maxConcurrency: number;
  readonly items: Map<number, PlannedFleetItem>;
  readonly queued: QueuedFleetEntry[];
  readonly activeIndices: Set<number>;
}

interface FleetSchedulerState {
  readonly batches: Map<string, FleetBatchPlan>;
}

const schedulerByControlPlane = new WeakMap<BotvisControlPlane, FleetSchedulerState>();

function getScheduler(cp: BotvisControlPlane): FleetSchedulerState {
  let state = schedulerByControlPlane.get(cp);
  if (!state) {
    state = { batches: new Map() };
    schedulerByControlPlane.set(cp, state);
  }
  return state;
}

export function resolveGlobalFleetMaxConcurrency(): number {
  const raw = process.env.BOTVIS_FLEET_MAX_CONCURRENCY?.trim();
  if (!raw) return FLEET_DEFAULT_CONCURRENCY;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return FLEET_DEFAULT_CONCURRENCY;
  return Math.max(1, Math.min(FLEET_MAX_CONCURRENCY, parsed));
}

function isActiveStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return ACTIVE_STATUSES.has(status);
}

function isTransientFailure(member: Member): boolean {
  return member.status === "failed" || member.status === "interrupted";
}

function latestWorkersByIndex(members: readonly Member[]): Map<number, Member> {
  const latest = new Map<number, Member>();
  for (const member of members) {
    if (member.swarm.role === "integration") continue;
    const prev = latest.get(member.swarm.index);
    const prevAttempt = prev?.swarm.attempt ?? 0;
    const nextAttempt = member.swarm.attempt ?? 0;
    if (!prev || nextAttempt >= prevAttempt) {
      latest.set(member.swarm.index, member);
    }
  }
  return latest;
}

function latestIntegrationByProject(members: readonly Member[]): Map<ProjectId, Member> {
  const latest = new Map<ProjectId, Member>();
  for (const member of members) {
    if (member.swarm.role !== "integration") continue;
    const prev = latest.get(member.swarm.projectId);
    const prevAttempt = prev?.swarm.attempt ?? 0;
    const nextAttempt = member.swarm.attempt ?? 0;
    if (!prev || nextAttempt >= prevAttempt) {
      latest.set(member.swarm.projectId, member);
    }
  }
  return latest;
}

function countOtherActiveLeafWorkers(
  scheduler: FleetSchedulerState,
  excludeParentSwarmId?: string,
  excludeParentSlotIndex?: number,
): number {
  // Slots that currently own an active L2 child batch are parked waiting for children,
  // so they do not consume an active leaf worker slot.
  const parkedParentSlots = new Set<string>();
  for (const batch of scheduler.batches.values()) {
    if (
      batch.parentSwarmId !== undefined &&
      batch.parentSlotIndex !== undefined &&
      (batch.activeIndices.size > 0 || batch.queued.length > 0)
    ) {
      parkedParentSlots.add(`${batch.parentSwarmId}:${batch.parentSlotIndex}`);
    }
  }
  if (excludeParentSwarmId !== undefined && excludeParentSlotIndex !== undefined) {
    parkedParentSlots.add(`${excludeParentSwarmId}:${excludeParentSlotIndex}`);
  }
  let count = 0;
  for (const batch of scheduler.batches.values()) {
    for (const index of batch.activeIndices) {
      if (!parkedParentSlots.has(`${batch.swarmId}:${index}`)) {
        count += 1;
      }
    }
  }
  return count;
}

function countTreeTasks(scheduler: FleetSchedulerState, rootThreadId: ThreadId): number {
  let total = 0;
  for (const batch of scheduler.batches.values()) {
    if (batch.rootThreadId === rootThreadId) {
      total += batch.totalCount;
    }
  }
  return total;
}

function findBotIdForThread(cp: BotvisControlPlane, threadId: string): string | null {
  if (threadId.startsWith("botvis:conv:")) {
    const convId = threadId.slice("botvis:conv:".length).trim();
    return convId ? (cp.store.inbox.getConversation(convId)?.botId ?? null) : null;
  }
  if (threadId.startsWith("botvis:task:")) {
    const taskId = threadId.slice("botvis:task:".length).trim();
    return taskId ? (cp.store.inbox.getTask(taskId)?.assignedBotId ?? null) : null;
  }
  const hostTag = `host-thread:${threadId}`;
  const hostBot = cp.store
    .listBots()
    .find(
      (b) =>
        (b.tags ?? []).includes(hostTag) ||
        (threadId.startsWith("host-thread:") && (b.tags ?? []).includes(threadId)),
    );
  if (hostBot) return hostBot.id;
  const matchedConv = cp.store.inbox.getConversation(threadId);
  return matchedConv?.botId ?? null;
}

const label = TrimmedNonEmptyString.check(Schema.isMaxLength(160));
export const SwarmInput = Schema.Struct({
  swarmId: Schema.optionalKey(label),
  goal: Schema.optionalKey(label),
  tasks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        title: label,
        task: TrimmedNonEmptyString.check(Schema.isMaxLength(12000)),
        projectId: Schema.optionalKey(label),
        research: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(Schema.isMinLength(FLEET_MIN_TASKS), Schema.isMaxLength(FLEET_MAX_TASKS)),
  ),
  maxConcurrency: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(FLEET_MAX_CONCURRENCY),
    ),
  ),
  retryFailed: Schema.optionalKey(Schema.Boolean),
  retryIndices: Schema.optionalKey(
    Schema.Array(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(FLEET_MAX_TASKS)),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(FLEET_MAX_TASKS)),
  ),
});

const decodeSwarm = Schema.decodeUnknownEffect(SwarmInput);
const digest = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
const fail = (message: string) => Effect.fail(new ValidationError(message));
const next =
  "Completion wakes this thread. On each wake call botvis_swarm with only swarmId. Do not poll or report success until complete.";

function buildWorkerPrompt(input: {
  readonly research: boolean;
  readonly depth: number;
  readonly task: string;
  readonly retryReason?: string;
  readonly attempt?: number;
}): string {
  const instructions = input.research
    ? input.depth === 1
      ? "Research or batch processing only. Do not modify repository files. If you discover a large dataset or many independent items that benefit from parallel processing, you may call botvis_swarm once (with research: true) to fan out one additional layer of workers; otherwise complete the task yourself."
      : "Research or batch processing only. Do not modify repository files. Do not delegate or call botvis_swarm."
    : "Edit only your isolated checkout. Run focused tests and commit your own changes locally. Do not merge or push.";
  const delegateRule =
    input.research && input.depth === 1
      ? "Fleet assignment (depth 1)."
      : input.depth >= 2
        ? "Fleet assignment (depth 2). Do not delegate."
        : "Fleet assignment. Do not delegate.";
  const retryHeader =
    input.attempt && input.attempt > 0
      ? `\n[Retry attempt ${input.attempt}/${FLEET_MAX_TOTAL_ATTEMPTS - 1}${input.retryReason ? `: ${input.retryReason}` : ""}]`
      : "";
  return `${delegateRule} ${instructions} Report evidence. End with ${input.research ? "SWARM_OK" : "SWARM_OK <full HEAD commit hash from git rev-parse HEAD>"} on a separate line only if fully successful, otherwise report the blocker.${retryHeader}\n\n${input.task}`;
}

export const runSwarm = Effect.fn("Botvis.runSwarm")(function* (
  cp: BotvisControlPlane,
  scope: McpInvocationScope,
  caller: BotvisCallerContext,
  raw: unknown,
) {
  const input = yield* decodeSwarm(raw);
  if (!scope.thread || !scope.capabilities.has("orchestration")) {
    return yield* fail("Fleet requires an orchestration-enabled parent thread.");
  }
  const parentThreadId = scope.thread.threadId;
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const orchestrator = yield* OrchestratorMcpService;
  const scheduler = getScheduler(cp);
  const records = yield* threads.getThreadRecords(parentThreadId, ["runs", "subagents"]);
  const parent = records.thread;
  const run = latestActiveRun(records);
  if (
    !run ||
    run.providerInstanceId !== scope.thread.providerInstanceId ||
    parent.interactionMode === "plan"
  ) {
    return yield* fail("Start Fleet from an active parent in execution mode.");
  }

  const isSubagentCaller =
    scope.thread.subagent === true || parent.lineage.relationshipToParent === "subagent";
  let callerDepth = 0;
  let parentSwarmId: string | undefined;
  let parentSlotIndex: number | undefined;
  let rootThreadId: ThreadId = parentThreadId;

  if (isSubagentCaller) {
    const parentOfCallerId = parent.lineage.parentThreadId;
    if (!parentOfCallerId) {
      return yield* fail("Fleet requires an orchestration-enabled parent thread.");
    }
    const parentOfCaller = yield* threads.getThreadRecords(parentOfCallerId, ["subagents"]);
    const selfSubagent = parentOfCaller.subagents.find((s) => s.childThreadId === parentThreadId);
    const parentIsSubagent = parentOfCaller.thread.lineage.relationshipToParent === "subagent";
    const selfDepth = selfSubagent?.swarm?.depth ?? (parentIsSubagent ? 2 : 1);
    if (parentIsSubagent || selfDepth >= FLEET_MAX_DEPTH) {
      return yield* fail(
        `Fleet nesting limit reached: subagents may only spawn one additional layer (max depth ${FLEET_MAX_DEPTH}).`,
      );
    }
    if (selfSubagent?.swarm?.role === "integration") {
      return yield* fail("Integration agents cannot spawn additional Fleet batches.");
    }
    callerDepth = 1;
    parentSwarmId = selfSubagent?.swarm?.id;
    parentSlotIndex = selfSubagent?.swarm?.index;
    rootThreadId = parent.lineage.rootThreadId ?? parentOfCallerId;
  }

  const resolvedBotId =
    caller.botId ?? (callerDepth > 0 ? findBotIdForThread(cp, rootThreadId) : null);
  const bot = resolvedBotId ? cp.store.getBot(resolvedBotId) : null;
  if (callerDepth === 0) {
    if (
      caller.botId
        ? !bot?.enabled
        : !caller.isProjectThread || parent.projectId === "botvis-chat-project"
    ) {
      return yield* fail("Fleet requires an enabled Bot or an active project thread.");
    }
  } else if (resolvedBotId && !bot?.enabled) {
    return yield* fail("Fleet requires an enabled Bot or an active project thread.");
  }

  const allowed = bot
    ? cp.store.resolveBotManagedProjects(bot).filter((p) => p.status === "active")
    : null;
  const current = yield* projects.getById(parent.projectId);
  if (Option.isNone(current)) return yield* fail("Current project unavailable.");
  const rootOf = (project: { id: ProjectId; workspaceRoot: string }) =>
    project.id === parent.projectId
      ? (parent.worktreePath ?? project.workspaceRoot)
      : project.workspaceRoot;

  const swarmId = input.swarmId ?? digest(parentThreadId + ":" + run.id);
  const members = records.subagents.filter((task): task is Member => task.swarm?.id === swarmId);
  const modifiesFiles =
    input.tasks?.some((item) => !item.research) || members.some((m) => m.swarm.role !== "research");

  if (callerDepth >= 1 && modifiesFiles) {
    return yield* fail(
      "Subagent Fleet fission only supports read-only or data-processing tasks (research: true). File-editing worktree tasks must run from the root thread.",
    );
  }
  if (
    modifiesFiles &&
    (!scope.capabilities.has("worktree") || parent.runtimeMode !== "full-access")
  ) {
    return yield* fail(
      "Automatic worktree integration requires worktree access and a full-access parent. No permissions were changed.",
    );
  }

  const dispatch = Effect.fn("Swarm.dispatch")(function* (
    assignment: Assignment,
    title: string,
    task: string,
  ) {
    const attempt = assignment.attempt ?? 0;
    const suffix = attempt > 0 ? `-r${attempt}` : "";
    return yield* orchestrator.delegateTask(
      scope,
      {
        clientRequestId: `swarm-${assignment.id}-${assignment.role}-${assignment.index}${suffix}`,
        mode: "async",
        isolation: assignment.role === "research" ? "shared" : "worktree",
        title,
        task,
      },
      assignment,
    );
  });

  const globalCap = resolveGlobalFleetMaxConcurrency();

  if (!input.swarmId) {
    const { goal, tasks } = input;
    if (!goal || !tasks) {
      return yield* fail(
        `Provide goal and ${FLEET_MIN_TASKS}-${FLEET_MAX_TASKS} independent tasks.`,
      );
    }
    if (input.retryFailed || input.retryIndices) {
      return yield* fail("Provide swarmId when retrying failed Fleet tasks.");
    }
    if (members.length) return { swarmId, next, existing: members.map((m) => m.id) };

    const existingTreeCount = countTreeTasks(scheduler, rootThreadId);
    if (existingTreeCount + tasks.length > FLEET_MAX_TREE_TASKS) {
      const remaining = Math.max(0, FLEET_MAX_TREE_TASKS - existingTreeCount);
      return yield* fail(
        `Fleet tree budget exceeded (max ${FLEET_MAX_TREE_TASKS} tasks per thread tree, ${remaining} remaining). Consolidate shards or run batch work inside fewer workers.`,
      );
    }

    const targets = new Map<string, typeof current.value>();
    if (!bot || (callerDepth >= 1 && parent.projectId !== "botvis-chat-project")) {
      targets.set("", current.value);
      targets.set(parent.projectId, current.value);
      if (caller.projectId) targets.set(caller.projectId, current.value);
    }

    const targetDepth = callerDepth + 1;
    const batchConcurrency = Math.min(
      input.maxConcurrency ?? FLEET_DEFAULT_CONCURRENCY,
      globalCap,
      tasks.length,
    );

    const seen = new Set<string>();
    const bases = new Map<ProjectId, { base: string; branch: string }>();
    const items = new Map<number, PlannedFleetItem>();
    for (const [index, item] of tasks.entries()) {
      const id = item.projectId ?? "";
      let project = targets.get(id);
      if (!project) {
        if (!id) return yield* fail("Select a managed projectId for every Bot task.");
        const target = allowed ? allowed.find((p) => p.id === id) : cp.store.getProject(id);
        if (!target || target.status !== "active") {
          return yield* fail(`Unknown or out-of-scope project ${id}. Use botvis_list_projects.`);
        }
        project = (yield* projects.bootstrap({
          commandId: CommandId.make(`botvis:task-project:${target.id}`),
          projectId: ProjectId.make(`botvis-proj-${target.id}`),
          title: target.name,
          workspaceRoot: target.realPath,
        })).project;
        targets.set(id, project);
      }
      const key = JSON.stringify([project.id, item.task]);
      if (seen.has(key)) return yield* fail("Duplicate task.");
      seen.add(key);
      if (!item.research && !bases.has(project.id)) {
        bases.set(project.id, yield* readBase(rootOf(project)));
      }
      const assignment: Assignment = {
        id: swarmId,
        goal,
        count: tasks.length,
        index,
        projectId: project.id,
        projectName: project.title,
        checkoutKey: digest(rootOf(project)),
        role: item.research ? "research" : "worker",
        depth: targetDepth,
        maxConcurrency: batchConcurrency,
        attempt: 0,
        ...(parentSwarmId ? { parentSwarmId } : {}),
        ...(bases.get(project.id) ?? { base: "", branch: "" }),
      };
      items.set(index, {
        index,
        title: item.title,
        task: item.task,
        assignment,
      });
    }

    const otherActive = countOtherActiveLeafWorkers(scheduler, parentSwarmId, parentSlotIndex);
    const availableGlobal = Math.max(1, globalCap - otherActive);
    const initialDispatchCount = Math.min(batchConcurrency, availableGlobal, tasks.length);

    const batchPlan: FleetBatchPlan = {
      swarmId,
      parentThreadId,
      rootThreadId,
      depth: targetDepth,
      parentSwarmId,
      parentSlotIndex,
      goal,
      totalCount: tasks.length,
      maxConcurrency: batchConcurrency,
      items,
      queued: Array.from({ length: tasks.length - initialDispatchCount }, (_, offset) => ({
        index: initialDispatchCount + offset,
        attempt: 0,
      })),
      activeIndices: new Set(),
    };

    const initialItems = Array.from({ length: initialDispatchCount }, (_, idx) => items.get(idx)!);
    const children = yield* Effect.forEach(
      initialItems,
      (item) =>
        dispatch(
          item.assignment,
          item.title,
          buildWorkerPrompt({
            research: item.assignment.role === "research",
            depth: targetDepth,
            task: item.task,
            attempt: 0,
          }),
        ).pipe(
          Effect.tap(() => Effect.sync(() => batchPlan.activeIndices.add(item.index))),
          Effect.catch((error) => Effect.succeed({ error: error.message, title: item.title })),
        ),
      { concurrency: batchConcurrency },
    );
    if (children.every((child) => "error" in child)) {
      return yield* fail(children.map((child) => child.error).join("\n"));
    }
    scheduler.batches.set(swarmId, batchPlan);
    return {
      swarmId,
      depth: targetDepth,
      maxConcurrency: batchConcurrency,
      children,
      ...(batchPlan.queued.length > 0
        ? {
            queuedCount: batchPlan.queued.length,
            queuedTitles: batchPlan.queued.map((entry) => items.get(entry.index)!.title),
          }
        : {}),
      next,
    };
  }

  if (input.tasks || input.goal || !members.length) {
    return yield* fail("Pass only a known swarmId for this thread.");
  }

  const latestWorkerMap = latestWorkersByIndex(members);
  const workers = Array.from(latestWorkerMap.values()).sort(
    (a, b) => a.swarm.index - b.swarm.index,
  );
  const first = workers[0];
  const integrationMap = latestIntegrationByProject(members);
  const integrations = Array.from(integrationMap.values());
  const latestMembers = [...workers, ...integrations];

  const batchPlan = scheduler.batches.get(swarmId);
  if (batchPlan) {
    batchPlan.activeIndices.clear();
    for (const worker of workers) {
      if (isActiveStatus(worker.status)) {
        batchPlan.activeIndices.add(worker.swarm.index);
      }
    }
  }

  const batchDepth = first?.swarm.depth ?? callerDepth + 1;
  const batchConcurrency = Math.min(
    batchPlan?.maxConcurrency ?? first?.swarm.maxConcurrency ?? FLEET_DEFAULT_CONCURRENCY,
    globalCap,
  );

  const enqueueEntry = (entry: QueuedFleetEntry, prioritize: boolean) => {
    if (!batchPlan) return;
    if (batchPlan.queued.some((q) => q.index === entry.index)) return;
    if (prioritize) batchPlan.queued.unshift(entry);
    else batchPlan.queued.push(entry);
  };

  const reconstructPlanItem = (member: Member): PlannedFleetItem => {
    const existing = batchPlan?.items.get(member.swarm.index);
    if (existing) return existing;
    const { outcome: _outcome, ...assignment } = member.swarm;
    return {
      index: member.swarm.index,
      title: member.title ?? `Task ${member.swarm.index + 1}`,
      task: member.prompt,
      assignment,
    };
  };

  const manualRetries: QueuedFleetEntry[] = [];
  const exhaustedRetries: Array<{ readonly index: number; readonly attempts: number }> = [];

  if (input.retryFailed || input.retryIndices) {
    const targetIndices = input.retryIndices
      ? Array.from(new Set(input.retryIndices))
      : workers
          .filter((m) => !isActiveStatus(m.status) && !swarmVerifiedResult(m))
          .map((m) => m.swarm.index);

    if (targetIndices.length === 0) {
      return yield* fail("No failed or blocked Fleet tasks available to retry.");
    }

    for (const index of targetIndices) {
      const prev = latestWorkerMap.get(index);
      if (!prev) {
        return yield* fail(`Task index ${index} has not been dispatched yet.`);
      }
      if (isActiveStatus(prev.status)) {
        return yield* fail(`Task index ${index} (${prev.title ?? index}) is still running.`);
      }
      const nextAttempt = (prev.swarm.attempt ?? 0) + 1;
      if (nextAttempt >= FLEET_MAX_TOTAL_ATTEMPTS) {
        exhaustedRetries.push({ index, attempts: nextAttempt });
        continue;
      }
      const entry: QueuedFleetEntry = {
        index,
        attempt: nextAttempt,
        retryReason: `manual retry after ${prev.status}`,
      };
      if (batchPlan) {
        enqueueEntry(entry, true);
      } else {
        manualRetries.push(entry);
      }
    }

    if (
      exhaustedRetries.length > 0 &&
      manualRetries.length === 0 &&
      (!batchPlan || batchPlan.queued.length === 0)
    ) {
      return yield* fail(
        `Retry limit reached (max ${FLEET_MAX_TOTAL_ATTEMPTS} attempts) for task indices: ${exhaustedRetries.map((r) => r.index).join(", ")}.`,
      );
    }
  } else {
    // Automatic retry for transient runtime failures (failed / interrupted), up to FLEET_MAX_AUTO_RETRIES.
    for (const worker of workers) {
      if (!isTransientFailure(worker)) continue;
      const nextAttempt = (worker.swarm.attempt ?? 0) + 1;
      if (nextAttempt > FLEET_MAX_AUTO_RETRIES) continue;
      const entry: QueuedFleetEntry = {
        index: worker.swarm.index,
        attempt: nextAttempt,
        retryReason: `automatic retry after transient ${worker.status}`,
      };
      if (batchPlan) {
        enqueueEntry(entry, true);
      } else {
        manualRetries.push(entry);
      }
    }
  }

  const activeWorkersNow = workers.filter((m) => isActiveStatus(m.status));
  const otherActive = countOtherActiveLeafWorkers(
    scheduler,
    batchPlan?.parentSwarmId ?? parentSwarmId,
    batchPlan?.parentSlotIndex ?? parentSlotIndex,
  );
  // Exclude this batch's own active slots from otherActive so we compute remaining global headroom cleanly.
  const otherBatchesActive = Math.max(0, otherActive - (batchPlan?.activeIndices.size ?? 0));
  const batchHeadroom = Math.max(0, batchConcurrency - activeWorkersNow.length);
  const globalHeadroom = Math.max(
    activeWorkersNow.length === 0 ? 1 : 0,
    globalCap - otherBatchesActive - activeWorkersNow.length,
  );
  const slotsToOpen = Math.min(batchHeadroom, globalHeadroom);

  const toDispatchNow: QueuedFleetEntry[] = [];
  if (batchPlan) {
    while (toDispatchNow.length < slotsToOpen && batchPlan.queued.length > 0) {
      const entry = batchPlan.queued.shift()!;
      toDispatchNow.push(entry);
    }
  } else if (manualRetries.length > 0) {
    toDispatchNow.push(...manualRetries.slice(0, Math.max(1, slotsToOpen)));
  }

  const dispatchedNow: Array<Record<string, unknown>> = [];
  const autoRetried: Array<{
    readonly index: number;
    readonly title: string;
    readonly attempt: number;
  }> = [];

  if (toDispatchNow.length > 0) {
    const results = yield* Effect.forEach(
      toDispatchNow,
      (entry) => {
        const planned =
          batchPlan?.items.get(entry.index) ??
          reconstructPlanItem(latestWorkerMap.get(entry.index)!);
        const { outcome: _outcome, ...baseAssignment } = planned.assignment;
        const assignment: Assignment = {
          ...baseAssignment,
          attempt: entry.attempt,
          depth: baseAssignment.depth ?? batchDepth,
          maxConcurrency: baseAssignment.maxConcurrency ?? batchConcurrency,
        };
        const prompt =
          entry.attempt > 0 && !batchPlan?.items.has(entry.index)
            ? `${planned.task}\n\n[Retry attempt ${entry.attempt}/${FLEET_MAX_TOTAL_ATTEMPTS - 1}${entry.retryReason ? `: ${entry.retryReason}` : ""}]`
            : buildWorkerPrompt({
                research: assignment.role === "research",
                depth: assignment.depth ?? batchDepth,
                task: planned.task,
                attempt: entry.attempt,
                ...(entry.retryReason ? { retryReason: entry.retryReason } : {}),
              });
        return dispatch(assignment, planned.title, prompt).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              batchPlan?.activeIndices.add(entry.index);
              if (entry.attempt > 0 && !input.retryFailed && !input.retryIndices) {
                autoRetried.push({
                  index: entry.index,
                  title: planned.title,
                  attempt: entry.attempt,
                });
              }
            }),
          ),
          Effect.map((res) => ({
            index: entry.index,
            title: planned.title,
            attempt: entry.attempt,
            taskId: res.taskId,
          })),
          Effect.catch((error) =>
            Effect.succeed({
              index: entry.index,
              title: planned.title,
              attempt: entry.attempt,
              error: error.message,
            }),
          ),
        );
      },
      { concurrency: Math.max(1, toDispatchNow.length) },
    );
    dispatchedNow.push(...results);
  }

  const pendingMembers = latestMembers.filter((m) => isActiveStatus(m.status));
  const remainingQueued = batchPlan?.queued.length ?? 0;
  if (pendingMembers.length > 0 || dispatchedNow.length > 0 || remainingQueued > 0) {
    const pendingTitles = [
      ...pendingMembers.map((m) => m.title),
      ...dispatchedNow.filter((item) => !("error" in item)).map((item) => String(item.title ?? "")),
    ];
    return {
      swarmId,
      pending: pendingTitles,
      ...(dispatchedNow.length > 0 ? { dispatched: dispatchedNow } : {}),
      ...(autoRetried.length > 0 ? { autoRetried } : {}),
      ...(exhaustedRetries.length > 0 ? { exhaustedRetries } : {}),
      ...(remainingQueued > 0 ? { queuedCount: remainingQueued } : {}),
      next,
    };
  }

  const record = Effect.fn("Swarm.record")(function* (
    member: Member,
    status: "merged" | "blocked",
    detail: string,
  ) {
    if (member.swarm.outcome?.status === status && member.swarm.outcome.detail === detail) return;
    yield* threads.dispatch({
      type: "swarm.outcome",
      parentThreadId,
      taskId: member.id,
      commandId: CommandId.make(`swarm:${member.id}:${digest(status + detail)}`),
      outcome: { status, detail },
    });
  });

  if (!first || workers.length !== first.swarm.count) {
    const detail = batchPlan
      ? "Incomplete dispatch. No integration allowed. Review the launch errors."
      : "Incomplete dispatch (remaining queued tasks were lost across restart or failed to launch). Start a new batch for unfinished items.";
    if (first) yield* record(first, "blocked", detail);
    return yield* fail(detail);
  }

  const unsuccessful = latestMembers.filter((m) => !swarmVerifiedResult(m));
  if (unsuccessful.length) {
    for (const task of unsuccessful) {
      yield* record(task, "blocked", "Missing successful completion or verification.");
    }
    const retryableIndices = unsuccessful
      .filter(
        (m) =>
          m.swarm.role !== "integration" && (m.swarm.attempt ?? 0) + 1 < FLEET_MAX_TOTAL_ATTEMPTS,
      )
      .map((m) => m.swarm.index);
    return {
      swarmId,
      blocked: unsuccessful.map((m) => ({
        index: m.swarm.index,
        title: m.title,
        taskId: m.id,
        status: m.status,
        attempt: m.swarm.attempt ?? 0,
        retryable:
          m.swarm.role !== "integration" && (m.swarm.attempt ?? 0) + 1 < FLEET_MAX_TOTAL_ATTEMPTS,
        result: m.result,
      })),
      ...(retryableIndices.length > 0
        ? {
            retryableIndices,
            hint: "Inspect blockers. Call botvis_swarm with swarmId and retryFailed: true (or retryIndices) to retry recoverable failures, or report the blockers honestly.",
          }
        : {}),
    };
  }

  const contribution = Effect.fn("Swarm.contribution")(function* (
    member: Member,
    required: string[] = [],
  ) {
    const child = member.childThreadId ? yield* threads.getThreadShell(member.childThreadId) : null;
    if (!child?.worktreePath || child.projectId !== member.swarm.projectId || child.activeRunId) {
      return yield* fail(`Missing or busy worktree for ${member.title}.`);
    }
    const head = yield* readContribution(child.worktreePath, member.swarm.base, required);
    if (head !== swarmVerifiedResult(member)) {
      return yield* fail("Worktree changed since verification.");
    }
    return head;
  });

  const groups = Map.groupBy(
    workers.filter((m) => m.swarm.role === "worker"),
    (m) => m.swarm.projectId,
  );
  const results = [];
  for (const [projectId, group] of groups) {
    const lead = group[0]!;
    const integration = integrationMap.get(projectId);
    if (integration?.swarm.outcome?.status === "merged") {
      results.push({ projectId, merged: integration.swarm.outcome.detail });
      continue;
    }
    if (!integration && group.every((m) => m.swarm.outcome?.status === "merged")) {
      results.push({ projectId, merged: lead.swarm.outcome!.detail, fastMerged: true });
      continue;
    }
    const result = yield* Effect.gen(function* () {
      const project = yield* projects.getById(projectId);
      if (
        Option.isNone(project) ||
        (allowed && !allowed.some((p) => p.realPath === project.value.workspaceRoot))
      ) {
        return yield* fail("Target project unavailable or outside Bot scope.");
      }
      if (digest(rootOf(project.value)) !== lead.swarm.checkoutKey) {
        return yield* fail("Target checkout changed since dispatch.");
      }
      const commits = yield* Effect.forEach(group, (m) => contribution(m));
      if (!integration) {
        const fastMerge = yield* tryFastMerge(
          rootOf(project.value),
          lead.swarm.base,
          commits,
          lead.swarm.goal,
        );
        if (fastMerge.ok) {
          const merged = yield* fastForward(rootOf(project.value), lead.swarm, fastMerge.head);
          for (const member of group) {
            yield* record(member, "merged", merged);
          }
          return { projectId, merged, fastMerged: true };
        }
        const { outcome: _outcome, ...assignment } = lead.swarm;
        const task = yield* dispatch(
          { ...assignment, role: "integration", attempt: 0 },
          `Merge · ${lead.swarm.projectName}`,
          `Fleet integration for ${lead.swarm.goal}. Work only in this isolated checkout. Do not delegate, push or change another checkout. Merge each of these commits in order with git merge --no-edit: ${commits.join(", ")}. Resolve conflicts preserving all intended changes, stage only resolved files and finish each merge. If ambiguous, stop and explain. Review the combined diff, run relevant tests, fix regressions and commit fixes. Report evidence. End with SWARM_OK <full HEAD commit hash from git rev-parse HEAD> on its own line only if all merges and verification passed.`,
        );
        return { projectId, integrating: task.taskId };
      }
      const head = yield* contribution(integration, commits);
      const merged = yield* fastForward(rootOf(project.value), lead.swarm, head);
      yield* record(integration, "merged", merged);
      return { projectId, merged };
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* record(integration ?? lead, "blocked", error.message);
          return { projectId, blocked: error.message };
        }),
      ),
    );
    results.push(result);
  }

  const integrating = results.some((r) => "integrating" in r);
  const complete = !integrating && results.every((r) => "merged" in r);
  if (complete) {
    scheduler.batches.delete(swarmId);
  }
  return {
    swarmId,
    projects: results,
    ...(integrating ? { next } : { complete }),
  };
});
