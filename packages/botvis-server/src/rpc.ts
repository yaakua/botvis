import {
  BOTVIS_EXTENSION_OWNER_ID,
  BOTVIS_RPC_METHODS as M,
  BOTVIS_RPC_NAMESPACE,
  type ApprovalDecision,
  type BatchTaskAction,
  type ProjectKind,
  type ProjectStatus,
  type TaskStatus,
} from "@botvis/contracts";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import { defineNamespacedRpcContribution } from "../../../apps/server/src/extensionApi.ts";
import { cancelBotvisTaskSession, retryBotvisTaskSession } from "./chatBridge.ts";
import { mapErrorToHttp } from "./errors.ts";
import { BotvisControlPlaneService } from "./runtime.ts";

export class BotvisRpcError extends Schema.TaggedError<BotvisRpcError>()("BotvisRpcError", {
  code: Schema.String,
  status: Schema.Number,
  message: Schema.String,
}) {}

function runRpc<A>(fn: () => A | Promise<A>): Effect.Effect<A, BotvisRpcError> {
  return Effect.tryPromise({
    try: async () => await fn(),
    catch: (err) => {
      const mapped = mapErrorToHttp(err);
      return new BotvisRpcError({
        code: mapped.code,
        status: mapped.status,
        message: mapped.error,
      });
    },
  });
}

export const BotvisRpcGroup = RpcGroup.make(
  Rpc.make(M.botsList, {
    payload: Schema.Struct({}),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.rootGroupsList, {
    payload: Schema.Struct({}),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.rootGroupsScan, {
    payload: Schema.Struct({ rootGroupId: Schema.String }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.projectsList, {
    payload: Schema.Struct({ status: Schema.optional(Schema.String) }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.projectsSearch, {
    payload: Schema.Struct({
      q: Schema.optional(Schema.String),
      tag: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      rootGroupId: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.tasksInbox, {
    payload: Schema.Struct({
      filter: Schema.optional(Schema.Literals(["all", "unread"])),
      needsAction: Schema.optional(Schema.Boolean),
      status: Schema.optional(Schema.String),
      projectId: Schema.optional(Schema.String),
      botId: Schema.optional(Schema.String),
      q: Schema.optional(Schema.String),
      userId: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.tasksMarkRead, {
    payload: Schema.Struct({
      taskIds: Schema.Array(Schema.String),
      userId: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.tasksBatch, {
    payload: Schema.Struct({
      action: Schema.Literals([
        "mark_read",
        "dismiss_attention",
        "archive",
        "cancel",
        "retry",
        "delete",
      ]),
      taskIds: Schema.Array(Schema.String),
      userId: Schema.optional(Schema.String),
      idempotencyKey: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.routerRoute, {
    payload: Schema.Struct({
      text: Schema.String,
      currentProjectId: Schema.optional(Schema.NullOr(Schema.String)),
      currentBotId: Schema.optional(Schema.NullOr(Schema.String)),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.handoffsList, {
    payload: Schema.Struct({ taskId: Schema.String }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.handoffsCreate, {
    payload: Schema.Struct({
      taskId: Schema.String,
      sourceRunId: Schema.optional(Schema.NullOr(Schema.String)),
      targetProvider: Schema.optional(Schema.String),
      targetAccountId: Schema.optional(Schema.NullOr(Schema.String)),
      targetModel: Schema.optional(Schema.NullOr(Schema.String)),
      goal: Schema.optional(Schema.String),
      handoffRequestId: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.providersList, {
    payload: Schema.Struct({}),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.accountsList, {
    payload: Schema.Struct({ provider: Schema.optional(Schema.String) }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.usageSummary, {
    payload: Schema.Struct({}),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.approvalsList, {
    payload: Schema.Struct({
      status: Schema.optional(Schema.String),
      taskId: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.approvalsDecide, {
    payload: Schema.Struct({
      approvalId: Schema.String,
      decision: Schema.Literals(["approved", "rejected"]),
      note: Schema.optional(Schema.String),
      decidedBy: Schema.optional(Schema.String),
    }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.eventsList, {
    payload: Schema.Struct({ afterGlobalSeq: Schema.optional(Schema.Number) }),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
  Rpc.make(M.backupExport, {
    payload: Schema.Struct({}),
    success: Schema.Unknown,
    error: BotvisRpcError,
  }),
);

const read = AuthOrchestrationReadScope;
const operate = AuthOrchestrationOperateScope;

export const BOTVIS_RPC_CONTRIBUTION = defineNamespacedRpcContribution({
  id: "botvis-rpc-v1",
  ownerId: BOTVIS_EXTENSION_OWNER_ID,
  version: 1,
  namespace: BOTVIS_RPC_NAMESPACE,
  group: BotvisRpcGroup,
  requiredScopes: {
    [M.botsList]: read,
    [M.rootGroupsList]: read,
    [M.rootGroupsScan]: operate,
    [M.projectsList]: read,
    [M.projectsSearch]: read,
    [M.tasksInbox]: read,
    [M.tasksMarkRead]: read,
    [M.tasksBatch]: operate,
    [M.routerRoute]: operate,
    [M.handoffsList]: read,
    [M.handoffsCreate]: operate,
    [M.providersList]: read,
    [M.accountsList]: read,
    [M.usageSummary]: read,
    [M.approvalsList]: read,
    [M.approvalsDecide]: operate,
    [M.eventsList]: read,
    [M.backupExport]: operate,
  },
  handlers: () =>
    BotvisRpcGroup.toLayer(
      BotvisRpcGroup.of({
        [M.botsList]: () =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({ bots: cp.listBotRoster() })),
          ),
        [M.rootGroupsList]: () =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({ rootGroups: cp.store.listRootGroups() })),
          ),
        [M.rootGroupsScan]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => cp.applyIncrementalScan(input.rootGroupId)),
          ),
        [M.projectsList]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              projects: cp.store.listProjects(input.status as ProjectStatus | undefined),
            })),
          ),
        [M.projectsSearch]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              projects: cp.searchProjects({
                q: input.q,
                tag: input.tag,
                kind: input.kind as ProjectKind | undefined,
                status: input.status as ProjectStatus | undefined,
                rootGroupId: input.rootGroupId,
              }),
            })),
          ),
        [M.tasksInbox]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              tasks: cp.store.inbox.listInbox({
                filter: input.filter,
                needsAction: input.needsAction,
                status: input.status as TaskStatus | undefined,
                projectId: input.projectId,
                botId: input.botId,
                q: input.q,
                userId: input.userId,
              }),
            })),
          ),
        [M.tasksMarkRead]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({ receipts: cp.store.inbox.markRead([...input.taskIds], input.userId) })),
          ),
        [M.tasksBatch]: Effect.fn("BotvisRpc.tasksBatch")(function* (input) {
          const cp = yield* BotvisControlPlaneService;
          const action = input.action as BatchTaskAction;
          const result = yield* runRpc(() =>
            cp.store.inbox.batchTaskAction({
              action,
              taskIds: [...input.taskIds],
              userId: input.userId,
              idempotencyKey: input.idempotencyKey ?? null,
              reason: input.reason,
            }),
          );
          for (const item of result.items) {
            if (item.status !== "succeeded") continue;
            if (action === "cancel") {
              yield* cancelBotvisTaskSession(cp, item.taskId).pipe(Effect.ignore);
            } else if (action === "retry") {
              yield* retryBotvisTaskSession(cp, item.taskId).pipe(Effect.ignore);
            }
            if (action === "delete") {
              cp.publishDomainEvent("task", item.taskId, "task.deleted", {
                taskId: item.taskId,
              });
              continue;
            }
            const refreshed = cp.store.inbox.getTask(item.taskId);
            if (refreshed) {
              cp.publishDomainEvent("task", item.taskId, "task.updated", { task: refreshed });
            }
          }
          return result;
        }),
        [M.routerRoute]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() =>
              cp.supervisor.task_route({
                text: input.text,
                currentProjectId: input.currentProjectId ?? undefined,
                currentBotId: input.currentBotId ?? undefined,
              }),
            ),
          ),
        [M.handoffsList]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({ handoffs: cp.orchestrator.listTaskHandoffs(input.taskId) })),
          ),
        [M.handoffsCreate]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => cp.createTaskHandoff(input.taskId, input)),
          ),
        [M.providersList]: () =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(async () => ({ providers: await cp.orchestrator.listProviders() })),
          ),
        [M.accountsList]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              accounts: cp.orchestrator.accountBroker.listAccounts({ provider: input.provider }),
            })),
          ),
        [M.usageSummary]: () =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => cp.getUsageSummaryResponse()),
          ),
        [M.approvalsList]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              approvals: cp.store.governance.listApprovals({
                status: input.status as ApprovalDecision | undefined,
                taskId: input.taskId,
              }),
            })),
          ),
        [M.approvalsDecide]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() =>
              cp.store.governance.decideApproval(input.approvalId, input.decision, {
                note: input.note,
                decidedBy: input.decidedBy,
              }),
            ),
          ),
        [M.eventsList]: (input) =>
          Effect.flatMap(BotvisControlPlaneService, (cp) =>
            runRpc(() => ({
              events: cp.store.events.list({ afterGlobalSeq: input.afterGlobalSeq }),
            })),
          ),
        [M.backupExport]: () =>
          Effect.flatMap(BotvisControlPlaneService, (cp) => runRpc(() => cp.exportBackup())),
      }),
    ),
});
