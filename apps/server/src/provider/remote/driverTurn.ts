import {
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type ProviderApprovalDecision,
  type ProviderDriverKind,
  type OrchestrationV2ProviderSession,
  type RemoteDelta,
  type RemoteSource,
  type RemoteToolCall,
  type RemoteToolResult,
  RuntimeRequestId,
} from "@t3tools/contracts";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { checkTool } from "./driverTools.ts";

type Tool = NonNullable<ReturnType<typeof checkTool>>;
type Status = "running" | "completed" | "failed" | "waiting" | "cancelled" | "interrupted";

function clean(text: string) {
  return text.replace(/(?![\n\r\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");
}

export function makeTurn({
  driver,
  input,
  nativeTurnId,
  providerSession,
  derive,
  now,
  source,
  emit,
  onEnd,
}: {
  driver: ProviderDriverKind;
  input: ProviderAdapterV2TurnInput;
  nativeTurnId: string;
  providerSession: OrchestrationV2ProviderSession;
  derive: IdAllocatorV2Derive;
  now: () => DateTime.Utc;
  source: RemoteSource;
  emit: (event: ProviderAdapterV2Event) => void;
  onEnd: () => void;
}) {
  const { threadId, runId, runOrdinal, rootNodeId, providerThread } = input;
  const providerSessionId = providerSession.id;
  const providerThreadId = providerThread.id;
  const providerTurnId = derive.providerTurn({ driver, nativeTurnId });
  const startedAt = now();
  const controller = new AbortController();
  const { signal } = controller;
  const seen = new Set<string>();
  let ordinal = input.providerTurnOrdinal * 100;
  let pending:
    | { id: RuntimeRequestId; resolve: (decision: ProviderApprovalDecision) => void }
    | undefined;
  let executing: ((result?: RemoteToolResult) => void) | undefined;
  let done: (() => void) | undefined;

  function update(status: OrchestrationV2ProviderTurn["status"]) {
    const updatedAt = now();
    emit({
      type: "provider_turn.updated",
      driver,
      threadId,
      providerTurn: {
        id: providerTurnId,
        providerThreadId,
        nodeId: rootNodeId,
        runAttemptId: input.attemptId,
        nativeTurnRef: { driver, nativeId: nativeTurnId, strength: "weak" },
        ordinal: input.providerTurnOrdinal,
        status,
        startedAt,
        completedAt: status === "running" ? null : updatedAt,
        model: input.modelSelection.model,
      },
    });
    emit({
      type: "provider_thread.updated",
      driver,
      providerThread: {
        ...providerThread,
        providerSessionId,
        status: status === "running" ? "active" : "idle",
        firstRunOrdinal: providerThread.firstRunOrdinal ?? runOrdinal,
        lastRunOrdinal: runOrdinal,
        updatedAt,
      },
    });
    emit({
      type: "provider_session.updated",
      driver,
      threadId,
      providerSession: {
        ...providerSession,
        model: input.modelSelection.model,
        status: status === "running" ? "running" : "ready",
        updatedAt,
      },
    });
  }

  // Only local ids enter the projection, never the peer's tool ids.
  function activity(
    kind: OrchestrationV2ExecutionNode["kind"],
    title: string | null,
    requestId?: RuntimeRequestId,
  ) {
    const index = ++ordinal;
    const nativeItemId = `${nativeTurnId}:${index}`;
    const createdAt = now();
    const id = requestId
      ? derive.approvalTurnItem({ requestId })
      : derive.turnItemFromProviderItem({ driver, nativeItemId });
    const nodeId = requestId
      ? derive.approvalNode({ requestId })
      : derive.nodeFromProviderItem({ driver, nativeItemId });
    let previous: Status | undefined;
    return {
      nativeItemId,
      fields(status: Status) {
        const updatedAt = now();
        const common = {
          threadId,
          runId,
          providerThreadId,
          providerTurnId,
          status,
          nativeItemRef: null,
          startedAt: createdAt,
          completedAt: status === "running" || status === "waiting" ? null : updatedAt,
        };
        if (previous !== status) {
          previous = status;
          emit({
            type: "node.updated",
            driver,
            node: {
              ...common,
              id: nodeId,
              parentNodeId: rootNodeId,
              rootNodeId,
              kind,
              countsForRun: false,
              runtimeRequestId: requestId ?? null,
              checkpointScopeId: null,
            },
          });
        }
        return { ...common, id, nodeId, title, ordinal: index, parentItemId: null, updatedAt };
      },
    };
  }

  let segment: ReturnType<typeof activity> | undefined;
  let text = "";
  let size = 0;
  let lastSent = 0;
  function publish(status: Status) {
    if (!segment) return;
    const fields = segment.fields(status);
    const messageId = derive.messageFromProviderItem({
      driver,
      nativeItemId: segment.nativeItemId,
    });
    const streaming = status === "running";
    emit({
      type: "message.updated",
      driver,
      message: {
        id: messageId,
        createdBy: "agent",
        creationSource: "provider",
        threadId,
        runId,
        nodeId: fields.nodeId,
        role: "assistant",
        text,
        attachments: [],
        streaming,
        createdAt: fields.startedAt,
        updatedAt: fields.updatedAt,
      },
    });
    emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...fields,
        type: "assistant_message",
        messageId,
        text,
        streaming,
      },
    });
    lastSent = text.length;
    if (!streaming) {
      segment = undefined;
      text = "";
      lastSent = 0;
    }
  }

  function approve(tool: Tool) {
    const id = RuntimeRequestId.make(`remote:${nativeTurnId}:${ordinal + 1}`);
    const row = activity("approval_request", tool.call.name, id);
    const fields = row.fields("waiting");
    const runtimeRequest: OrchestrationV2RuntimeRequest = {
      id,
      nodeId: fields.nodeId,
      providerTurnId,
      nativeRequestRef: null,
      kind: tool.kind,
      status: "pending",
      responseCapability: { type: "live", providerSessionId },
      createdAt: fields.startedAt,
      resolvedAt: null,
    };
    const approval = {
      type: "approval_request" as const,
      requestId: id,
      requestKind: tool.kind,
      prompt: tool.prompt,
      reason: `Remote request: ${tool.call.name}`,
      fullAccessOverride: "provider_check" as const,
      options: [
        { decision: "accept", label: "Allow once" },
        { decision: "decline", label: "Deny" },
      ] as const,
    };
    return new Promise<boolean>((resolve) => {
      pending = {
        id,
        resolve: (decision) => {
          pending = undefined;
          const cancelled = decision === "cancel";
          // The orchestration command persists the user's resolution before calling the adapter.
          if (cancelled)
            emit({
              type: "runtime_request.updated",
              driver,
              threadId,
              runtimeRequest: { ...runtimeRequest, status: "cancelled", resolvedAt: now() },
            });
          emit({
            type: "turn_item.updated",
            driver,
            turnItem: {
              ...row.fields(cancelled ? "cancelled" : "completed"),
              ...approval,
            },
          });
          resolve(decision === "accept");
        },
      };
      emit({ type: "runtime_request.updated", driver, threadId, runtimeRequest });
      emit({ type: "turn_item.updated", driver, turnItem: { ...fields, ...approval } });
    });
  }

  function startTool({ call, kind }: Tool) {
    const row = activity("tool_call", call.name);
    const send = (status: Status, output?: string) => {
      const fields = row.fields(status);
      const args = call.args;
      if (kind === "command") {
        emit({
          type: "turn_item.updated",
          driver,
          turnItem: {
            ...fields,
            type: "command_execution",
            input: String(args.command),
            output,
            outputIndicatesFailure: status === "failed",
          },
        });
      } else if (kind === "file-change") {
        emit({
          type: "turn_item.updated",
          driver,
          turnItem: {
            ...fields,
            type: "file_change",
            fileName: String(args.path),
            ...(status === "completed"
              ? {
                  ...(call.name === "edit_file" ? { oldStr: String(args.oldText) } : {}),
                  newStr: String(args.newText ?? args.content),
                }
              : {}),
          },
        });
      } else {
        emit({
          type: "turn_item.updated",
          driver,
          turnItem: {
            ...fields,
            type: "dynamic_tool",
            toolName: call.name,
            input: args,
            output,
          },
        });
      }
    };
    send("running");
    return (result?: RemoteToolResult) => {
      executing = undefined;
      send(
        !result ? "cancelled" : result.success ? "completed" : "failed",
        result && clean(result.text.slice(0, 16_384)),
      );
    };
  }

  async function onTool(call: RemoteToolCall): Promise<RemoteToolResult> {
    const denied = { id: call.id, success: false, text: "Local workspace access denied." };
    if (
      signal.aborted ||
      source.mode !== "tools" ||
      executing ||
      pending ||
      !call.id ||
      call.id.length > 256 ||
      seen.has(call.id) ||
      seen.size >= 32
    )
      return denied;
    seen.add(call.id);
    const tool = checkTool(call, input.runtimePolicy);
    if (!tool) return denied;
    publish("completed");
    if (!(await approve(tool)) || signal.aborted) return denied;
    executing = startTool(tool);
    let result: RemoteToolResult;
    try {
      const { runWorkspaceTool } = await import("./Workspace.ts");
      if (signal.aborted) return denied;
      result = await runWorkspaceTool({ cwd: tool.cwd, call: tool.call, signal });
    } catch {
      result = { id: call.id, success: false, text: "Local workspace tool failed." };
    }
    if (signal.aborted) return denied;
    executing(result);
    return { id: call.id, success: result.success, text: result.text };
  }

  function finish(status: "completed" | "failed" | "interrupted") {
    if (signal.aborted) return;
    controller.abort();
    pending?.resolve("cancel");
    executing?.();
    publish(status);
    update(status);
    onEnd();
    const terminal = {
      type: "turn.terminal" as const,
      driver,
      providerThreadId,
      providerTurnId,
      runOrdinal,
      threadDisposition: "reusable" as const,
    };
    emit(
      status === "failed"
        ? {
            ...terminal,
            status,
            failureItemOrdinal: ++ordinal,
            failure: {
              class: "transport_error",
              message: "Remote turn failed. Check the paired provider and connection.",
              code: null,
              retryable: false,
            },
          }
        : { ...terminal, status, failure: null },
    );
    done?.();
  }

  function onDelta(delta: RemoteDelta) {
    if (signal.aborted || delta.type !== "text") return;
    size += delta.text.length;
    if (size > 512_000) return finish("failed");
    const chunk = clean(delta.text);
    if (!chunk) return;
    segment ??= activity("assistant_message", null);
    text += chunk;
    // Events hold the whole message. Bound copying even for one-character network chunks.
    if (lastSent === 0 || text.length - lastSent >= Math.max(48, lastSent / 32)) publish("running");
  }

  return {
    id: providerTurnId,
    run: (
      send: (delta: typeof onDelta, tool: typeof onTool, signal: AbortSignal) => Promise<void>,
    ) =>
      Effect.callback<void>((resume) => {
        done = () => resume(Effect.void);
        update("running");
        void Promise.resolve()
          .then(() => (signal.aborted ? undefined : send(onDelta, onTool, signal)))
          .then(
            () => finish(pending || executing ? "failed" : "completed"),
            () => finish("failed"),
          );
        return Effect.sync(() => finish("interrupted"));
      }),
    interrupt: () => finish("interrupted"),
    respond(requestId: RuntimeRequestId, decision: ProviderApprovalDecision) {
      if (pending?.id !== requestId) return false;
      pending.resolve(decision);
      return true;
    },
  };
}
