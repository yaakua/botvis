// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  AssembledBotContext,
  BotProfile,
  DynamicExecutorSpec,
  ProjectInstance,
  Task,
  TaskStatus,
} from "@botvis/contracts";
import { formatAssembledContextPrompt } from "@botvis/execution";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ServerConfig } from "../../../apps/server/src/config.ts";
import {
  ProviderRegistry,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { extractBotChoiceCard, stripIncompleteChoiceBlock } from "./botOnboarding.ts";
import {
  buildBotProjectActionGuidance,
  extractBotProjectAction,
  stripIncompleteProjectActionBlock,
} from "./botProjectAction.ts";
import { normalizeProviderId } from "./routes-accounts.ts";
import {
  BotChatProcessTracker,
  computeDurationMs,
  type BotChatProcessSummary,
} from "./chatProcess.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const BOTVIS_CHAT_PROJECT_FOLDER = "botvis-chat";
const BOTVIS_CHAT_PROJECT_TITLE = "Botvis";
const BOTVIS_CHAT_TURN_TIMEOUT_MS = 300_000;
const PROCESS_BROADCAST_THROTTLE_MS = 180;

const VALID_RUNTIME_MODES = new Set<RuntimeMode>([
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

export function resolveRequestedRuntimeMode(
  executorSpec: DynamicExecutorSpec | undefined,
  fallback: RuntimeMode = "full-access",
): RuntimeMode {
  const requested = executorSpec?.runtimeMode;
  if (requested && VALID_RUNTIME_MODES.has(requested)) {
    return requested;
  }
  return fallback;
}

export interface BotvisChatTurnOutcome {
  readonly status: "completed" | "failed" | "cancelled";
  readonly text: string;
  readonly error?: string | undefined;
}

interface ActiveBotChatTurn {
  readonly conversationId: string;
  readonly replyMessageId: string;
  readonly processTracker: BotChatProcessTracker;
  readonly onComplete?: ((outcome: BotvisChatTurnOutcome) => void) | undefined;
  fiber: Fiber.Fiber<void, never> | null;
  projectId: ProjectId | null;
  threadId: ThreadId | null;
  runId: RunId | null;
  cancelled: boolean;
}

const activeChatTurns = new Map<string, ActiveBotChatTurn>();

function finalizeExistingProcessMetadata(
  rawProcess: unknown,
  fallbackStartedAt: string,
  completedAt: string,
  terminalStatus: "completed" | "failed" | "cancelled",
): BotChatProcessSummary {
  const rec =
    rawProcess && typeof rawProcess === "object" ? (rawProcess as Record<string, unknown>) : null;
  const startedAt = typeof rec?.startedAt === "string" ? rec.startedAt : fallbackStartedAt;
  const rawSteps = Array.isArray(rec?.steps) ? rec.steps : [];
  const steps = rawSteps
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((step) => {
      const status = typeof step.status === "string" ? step.status : "completed";
      const isTerminal = status === "completed" || status === "failed" || status === "cancelled";
      const stepStartedAt = typeof step.startedAt === "string" ? step.startedAt : startedAt;
      const stepCompletedAt =
        typeof step.completedAt === "string"
          ? step.completedAt
          : isTerminal
            ? undefined
            : completedAt;
      const durationMs =
        typeof step.durationMs === "number"
          ? step.durationMs
          : computeDurationMs(stepStartedAt, stepCompletedAt);
      return {
        id: String(step.id ?? ""),
        type: String(step.type ?? "tool"),
        status: isTerminal ? status : terminalStatus,
        title: String(step.title ?? ""),
        ...(typeof step.detail === "string" ? { detail: step.detail } : {}),
        startedAt: stepStartedAt,
        ...(stepCompletedAt ? { completedAt: stepCompletedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ordinal: typeof step.ordinal === "number" ? step.ordinal : 0,
      };
    }) as unknown as BotChatProcessSummary["steps"];

  return {
    startedAt,
    completedAt,
    durationMs: computeDurationMs(startedAt, completedAt),
    steps,
  };
}

export interface BotvisChatTurnInput {
  readonly cp: BotvisControlPlane;
  readonly conversationId: string;
  readonly replyMessageId: string;
  readonly bot: BotProfile | null;
  readonly userContent: string;
  readonly executorSpec: DynamicExecutorSpec;
  readonly assembledContext?: AssembledBotContext | null | undefined;
  readonly promptOverride?: string | undefined;
  readonly threadIdOverride?: string | undefined;
  readonly attempt?: number | undefined;
  readonly fallbackOnFailure?:
    | {
        readonly content: string;
        readonly metadata?: Record<string, unknown> | undefined;
      }
    | undefined;
  readonly onComplete?: ((outcome: BotvisChatTurnOutcome) => void) | undefined;
}

function isProviderHealthy(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.status !== "disabled" &&
    provider.status !== "error" &&
    provider.installed
  );
}

export function resolveHostModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  executorSpec: DynamicExecutorSpec,
  bot: BotProfile | null,
): {
  readonly modelSelection: ModelSelection;
  readonly providerId: string;
  readonly instanceId: string;
  readonly model: string;
} | null {
  if (providers.length === 0) return null;

  const requestedInstanceId = executorSpec.instanceId?.trim();
  const requestedProvider = executorSpec.provider?.trim() || bot?.defaultProvider || bot?.provider;
  const normalizedProvider = requestedProvider ? normalizeProviderId(requestedProvider) : null;

  let matched: ServerProvider | undefined;
  if (requestedInstanceId) {
    matched = providers.find((p) => String(p.instanceId) === requestedInstanceId);
  }
  if (!matched && normalizedProvider) {
    matched =
      providers.find(
        (p) => normalizeProviderId(String(p.driver)) === normalizedProvider && isProviderHealthy(p),
      ) ?? providers.find((p) => normalizeProviderId(String(p.driver)) === normalizedProvider);
  }
  if (!matched) {
    matched = providers.find(isProviderHealthy) ?? providers[0];
  }
  if (!matched) return null;

  const requestedModel = executorSpec.model?.trim();
  const botModel = bot?.defaultModel?.trim() || bot?.model?.trim();
  const matchedModel =
    (requestedModel && matched.models.some((m) => m.slug === requestedModel)
      ? requestedModel
      : null) ??
    requestedModel ??
    (botModel && matched.models.some((m) => m.slug === botModel) ? botModel : null) ??
    matched.models[0]?.slug ??
    botModel;

  if (!matchedModel) return null;

  const options =
    executorSpec.modelOptions && executorSpec.modelOptions.length > 0
      ? executorSpec.modelOptions.map((item) => ({
          id: item.id,
          value: item.value,
        }))
      : undefined;

  const instanceId = ProviderInstanceId.make(String(matched.instanceId));
  const modelSelection: ModelSelection = {
    instanceId,
    model: matchedModel,
    ...(options ? { options } : {}),
  };

  return {
    modelSelection,
    providerId: normalizeProviderId(String(matched.driver)),
    instanceId: String(matched.instanceId),
    model: matchedModel,
  };
}

function hasActiveMemoryOrOntologyContext(
  context: AssembledBotContext | null | undefined,
): boolean {
  if (!context) return false;
  return (
    context.globalMemories.length > 0 ||
    context.projectMemories.length > 0 ||
    context.relatedProjectMemories.length > 0 ||
    context.botMemories.length > 0 ||
    context.conversationMemories.length > 0 ||
    context.taskMemories.length > 0 ||
    context.ontologyHighlights.length > 0
  );
}

export function buildChatTurnPrompt(options: {
  readonly bot: BotProfile | null;
  readonly userContent: string;
  readonly managedProjects: ReadonlyArray<ProjectInstance>;
  readonly assembledContext?: AssembledBotContext | null | undefined;
  readonly isFollowUp: boolean;
}): string {
  const { bot, userContent, managedProjects, assembledContext, isFollowUp } = options;

  if (isFollowUp) {
    if (!hasActiveMemoryOrOntologyContext(assembledContext) || !assembledContext) {
      return userContent;
    }
    const compactContext = formatAssembledContextPrompt(assembledContext, {
      maxChars: 2400,
    }).trim();
    if (!compactContext) return userContent;
    return `[Active Memory & Ontology Context]\n${compactContext}\n\n---\n\n${userContent}`;
  }

  const sections: string[] = [];
  const instructions = bot?.instructions?.trim();
  if (instructions) {
    sections.push(`[Role: ${bot?.name ?? "Bot"}]\n${instructions}`);
  }
  if (assembledContext) {
    const contextPrompt = formatAssembledContextPrompt(assembledContext).trim();
    if (contextPrompt) {
      sections.push(contextPrompt);
    }
  }
  const projectGuidance = buildBotProjectActionGuidance(managedProjects);
  if (projectGuidance) {
    sections.push(projectGuidance);
  }
  if (sections.length === 0) return userContent;
  return `${sections.join("\n\n")}\n\n---\n\n${userContent}`;
}

function updateAndBroadcast(
  cp: BotvisControlPlane,
  conversationId: string,
  replyMessageId: string,
  patch: {
    content?: string | undefined;
    runId?: string | null | undefined;
    metadata?: Record<string, unknown> | undefined;
  },
): void {
  cp.store.inbox.updateConversationMessage(replyMessageId, patch);
  cp.publishDomainEvent("conversation", conversationId, "conversation.message_updated", {
    conversationId,
    messageId: replyMessageId,
    status: patch.metadata?.status ?? null,
  });
}

function formatErrorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) {
    return cause.message.trim();
  }
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    const msg = (cause as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return String(cause || "Provider execution failed.");
}

export const hasHostChatRuntime = Effect.gen(function* () {
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const projects = yield* Effect.serviceOption(ProjectService);
  const providers = yield* Effect.serviceOption(ProviderRegistry);
  return Option.isSome(threads) && Option.isSome(projects) && Option.isSome(providers);
});

export const launchBotvisChatTurn = Effect.fn("BotvisChatBridge.launch")(function* (
  input: BotvisChatTurnInput,
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const projectsOpt = yield* Effect.serviceOption(ProjectService);
  const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig);

  if (Option.isNone(threadsOpt) || Option.isNone(projectsOpt) || Option.isNone(providersOpt)) {
    return false;
  }

  const threads = threadsOpt.value;
  const projects = projectsOpt.value;
  const providers = providersOpt.value;

  let outcomeNotified = false;
  const notifyOutcome = (outcome: BotvisChatTurnOutcome) => {
    if (outcomeNotified) return;
    outcomeNotified = true;
    input.onComplete?.(outcome);
  };

  const availableProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
  const resolved = resolveHostModelSelection(availableProviders, input.executorSpec, input.bot);
  if (!resolved) {
    if (input.fallbackOnFailure) {
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: input.fallbackOnFailure.content,
        metadata: {
          status: "completed",
          ...input.fallbackOnFailure.metadata,
        },
      });
      notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
      return true;
    }
    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      content: "No available model provider is configured. Please check Providers in Settings.",
      metadata: { status: "failed", error: "no_provider_available" },
    });
    notifyOutcome({ status: "failed", text: "", error: "no_provider_available" });
    return true;
  }

  const processTracker = new BotChatProcessTracker();
  const activeTurn: ActiveBotChatTurn = {
    conversationId: input.conversationId,
    replyMessageId: input.replyMessageId,
    processTracker,
    onComplete: notifyOutcome,
    fiber: null,
    projectId: null,
    threadId: null,
    runId: null,
    cancelled: false,
  };
  activeChatTurns.set(input.replyMessageId, activeTurn);

  // Stamp resolved provider/instance/model immediately so the UI shows the actual model while waiting.
  updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
    metadata: {
      status: "streaming",
      error: null,
      provider: resolved.providerId,
      instanceId: resolved.instanceId,
      model: resolved.model,
      process: processTracker.snapshot(),
      executorSpec: {
        ...input.executorSpec,
        provider: resolved.providerId,
        instanceId: resolved.instanceId,
        model: resolved.model,
      },
    },
  });

  const baseDir = Option.isSome(serverConfigOpt)
    ? serverConfigOpt.value.baseDir
    : input.cp.dataDirLayout.dataDir;
  const workspaceRoot = NodePath.join(baseDir, BOTVIS_CHAT_PROJECT_FOLDER);

  const runInBackground = Effect.gen(function* () {
    NodeFS.mkdirSync(workspaceRoot, { recursive: true });
    const { project } = yield* projects.bootstrap({
      commandId: CommandId.make(`botvis:project:bootstrap`),
      projectId: ProjectId.make("botvis-chat-project"),
      title: BOTVIS_CHAT_PROJECT_TITLE,
      workspaceRoot,
    });
    activeTurn.projectId = project.id;

    const rawThreadKey = input.threadIdOverride ?? `botvis:conv:${input.conversationId}`;
    const threadId = ThreadId.make(rawThreadKey);
    activeTurn.threadId = threadId;
    const attemptSuffix =
      input.attempt && input.attempt > 1 ? `:attempt:${input.attempt}` : "";
    const runtimeMode = resolveRequestedRuntimeMode(input.executorSpec, "full-access");
    const createCommandId = CommandId.make(
      input.threadIdOverride
        ? `botvis:thread:create:${input.threadIdOverride}`
        : `botvis:thread:create:${input.conversationId}`,
    );
    const alreadyCreated = yield* threads.hasReceipt(createCommandId);
    if (!alreadyCreated) {
      yield* threads.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: createCommandId,
        threadId,
        projectId: project.id,
        title: input.bot?.name ?? "Botvis",
        modelSelection: resolved.modelSelection,
        runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
    } else if (input.executorSpec.runtimeMode && VALID_RUNTIME_MODES.has(input.executorSpec.runtimeMode)) {
      yield* threads.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`botvis:runtime-mode:${input.replyMessageId}${attemptSuffix}`),
        threadId,
        runtimeMode,
      });
    }

    const managedProjects = input.bot
      ? input.cp.store.resolveBotManagedProjects(input.bot)
      : input.cp.store.listProjects().filter((p) => p.status === "active");

    const promptText =
      input.promptOverride ??
      buildChatTurnPrompt({
        bot: input.bot,
        userContent: input.userContent,
        managedProjects,
        assembledContext: input.assembledContext,
        isFollowUp: alreadyCreated,
      });

    const turnCommandId = CommandId.make(`botvis:msg:${input.replyMessageId}${attemptSuffix}`);
    const turnMessageId = MessageId.make(`botvis:msg:${input.replyMessageId}${attemptSuffix}`);

    const sent = yield* threads.sendToThread({
      projectId: project.id,
      commandId: turnCommandId,
      threadId,
      messageId: turnMessageId,
      text: promptText,
      attachments: [],
      modelSelection: resolved.modelSelection,
      mode: "auto",
      createdBy: "user",
      creationSource: "web",
    });
    activeTurn.runId = sent.run.id;

    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      runId: String(sent.run.id),
      metadata: {
        status: "streaming",
        threadId: String(threadId),
        runId: String(sent.run.id),
      },
    });

    let lastStreamedText = "";
    let lastProcessBroadcastAt = 0;
    const streamWatcher = yield* threads.streamDomainEvents.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event.threadId !== threadId) return;

          if (event.type === "turn-item.updated") {
            const item = event.payload;
            if (item.runId !== null && item.runId !== sent.run.id) return;
            const result = processTracker.upsertTurnItem(item);
            if (!result.changed) return;
            const now = Date.now();
            if (result.structural || now - lastProcessBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS) {
              lastProcessBroadcastAt = now;
              updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
                metadata: {
                  status: "streaming",
                  process: processTracker.snapshot(),
                },
              });
            }
            return;
          }

          if (event.type !== "message.updated") return;
          const msg = event.payload;
          if (msg.role !== "assistant") return;
          if (msg.runId !== null && msg.runId !== sent.run.id) return;
          if (msg.text && msg.text !== lastStreamedText) {
            lastStreamedText = msg.text;
            lastProcessBroadcastAt = Date.now();
            const visibleText = stripIncompleteProjectActionBlock(
              stripIncompleteChoiceBlock(msg.text),
            );
            updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
              content: visibleText,
              metadata: {
                status: "streaming",
                process: processTracker.snapshot(),
              },
            });
          }
        }),
      ),
      Effect.ignore,
      Effect.forkDetach,
    );

    const waitResult = yield* threads
      .waitForThread({
        projectId: project.id,
        threadId,
        runId: sent.run.id,
        timeoutMs: BOTVIS_CHAT_TURN_TIMEOUT_MS,
      })
      .pipe(Effect.ensuring(Fiber.interrupt(streamWatcher)));

    const records = yield* threads.getThreadRecords(threadId, ["messages", "runs", "turnItems"]);
    const runTurnItems = (records.turnItems ?? []).filter(
      (item) => item.runId === null || item.runId === sent.run.id,
    );
    const runMessages = records.messages.filter(
      (m) => m.role === "assistant" && m.runId === sent.run.id && m.text.trim().length > 0,
    );
    const fallbackAssistant = [...records.messages]
      .reverse()
      .find((m) => m.role === "assistant" && m.text.trim().length > 0);
    const finalText =
      runMessages.length > 0
        ? runMessages.map((m) => m.text).join("\n\n")
        : lastStreamedText || fallbackAssistant?.text || "";

    const finalRun = waitResult.run ?? records.runs.find((r) => r.id === sent.run.id) ?? null;
    const completedAt = new Date().toISOString();
    if (activeTurn.cancelled) {
      return;
    }

    if (waitResult.timedOut) {
      const finalProcess = processTracker.finalize(runTurnItems, completedAt, "failed");
      if (input.fallbackOnFailure && !finalText) {
        updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
          content: input.fallbackOnFailure.content,
          metadata: {
            status: "completed",
            process: finalProcess,
            ...input.fallbackOnFailure.metadata,
          },
        });
        notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
        return;
      }
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: finalText || "Response timed out while waiting for the model.",
        metadata: { status: "failed", error: "timeout", process: finalProcess },
      });
      notifyOutcome({ status: "failed", text: finalText, error: "timeout" });
      return;
    }

    if (
      finalRun &&
      (finalRun.status === "failed" ||
        finalRun.status === "cancelled" ||
        finalRun.status === "interrupted") &&
      !finalText
    ) {
      const finalProcess = processTracker.finalize(
        runTurnItems,
        completedAt,
        finalRun.status === "cancelled" ? "cancelled" : "failed",
      );
      if (input.fallbackOnFailure) {
        updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
          content: input.fallbackOnFailure.content,
          metadata: {
            status: "completed",
            process: finalProcess,
            ...input.fallbackOnFailure.metadata,
          },
        });
        notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
        return;
      }
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: `Model turn ${finalRun.status} without a response.`,
        metadata: { status: "failed", error: finalRun.status, process: finalProcess },
      });
      notifyOutcome({
        status: finalRun.status === "cancelled" ? "cancelled" : "failed",
        text: "",
        error: finalRun.status,
      });
      return;
    }

    const finalProcess = processTracker.finalize(runTurnItems, completedAt, "completed");

    if (!finalText && input.fallbackOnFailure) {
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: input.fallbackOnFailure.content,
        metadata: {
          status: "completed",
          process: finalProcess,
          ...input.fallbackOnFailure.metadata,
        },
      });
      notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
      return;
    }

    const parsedAction = extractBotProjectAction(finalText, managedProjects);
    const parsedChoice = extractBotChoiceCard(parsedAction.text);
    const completionMetadata: Record<string, unknown> = {
      status: "completed",
      process: finalProcess,
      ...(parsedChoice.choiceCard ? { choiceCard: parsedChoice.choiceCard } : {}),
      ...(parsedAction.projectAction ? { projectAction: parsedAction.projectAction } : {}),
    };
    if (!parsedChoice.choiceCard && input.fallbackOnFailure?.metadata?.choiceCard) {
      completionMetadata.choiceCard = input.fallbackOnFailure.metadata.choiceCard;
    }

    const finalContent = parsedChoice.text || finalText || "(Empty response)";
    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      content: finalContent,
      metadata: completionMetadata,
    });
    notifyOutcome({ status: "completed", text: finalContent });
  }).pipe(
    Effect.catch((cause) =>
      Effect.sync(() => {
        if (activeTurn.cancelled) return;
        const finalProcess = processTracker.finalize(undefined, new Date().toISOString(), "failed");
        if (input.fallbackOnFailure) {
          updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
            content: input.fallbackOnFailure.content,
            metadata: {
              status: "completed",
              process: finalProcess,
              ...input.fallbackOnFailure.metadata,
            },
          });
          notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
          return;
        }
        const message = formatErrorMessage(cause);
        updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
          content: message,
          metadata: { status: "failed", error: message, process: finalProcess },
        });
        notifyOutcome({ status: "failed", text: "", error: message });
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (activeChatTurns.get(input.replyMessageId) === activeTurn) {
          activeChatTurns.delete(input.replyMessageId);
        }
      }),
    ),
  );

  activeTurn.fiber = yield* Effect.forkDetach(runInBackground);
  return true;
});

export const cancelBotvisChatTurn = Effect.fn("BotvisChatBridge.cancel")(function* (input: {
  readonly cp: BotvisControlPlane;
  readonly conversationId: string;
  readonly messageId: string;
}) {
  const existing = input.cp.store.inbox.getConversationMessage(input.messageId);
  if (!existing || existing.conversationId !== input.conversationId) {
    return null;
  }

  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const active = activeChatTurns.get(input.messageId);
  const completedAt = new Date().toISOString();

  let projectId: ProjectId | null = active?.projectId ?? ProjectId.make("botvis-chat-project");
  let threadId: ThreadId | null =
    active?.threadId ??
    (typeof existing.metadata?.threadId === "string"
      ? ThreadId.make(existing.metadata.threadId)
      : null);
  let runId: RunId | null =
    active?.runId ??
    (existing.runId
      ? RunId.make(existing.runId)
      : typeof existing.metadata?.runId === "string"
        ? RunId.make(existing.metadata.runId)
        : null);

  if (active) {
    active.cancelled = true;
    activeChatTurns.delete(input.messageId);
    if (active.fiber) {
      yield* Fiber.interrupt(active.fiber).pipe(Effect.ignore);
    }
  }

  if (Option.isSome(threadsOpt) && projectId && threadId) {
    yield* threadsOpt.value
      .interruptThread({
        projectId,
        commandId: CommandId.make(`botvis:cancel:${input.messageId}:${Date.now()}`),
        threadId,
        ...(runId ? { runId } : {}),
        reason: "Stopped by user",
      })
      .pipe(Effect.ignore);
  }

  const finalProcess = active
    ? active.processTracker.finalize(undefined, completedAt, "cancelled")
    : finalizeExistingProcessMetadata(
        existing.metadata?.process,
        existing.createdAt,
        completedAt,
        "cancelled",
      );

  updateAndBroadcast(input.cp, input.conversationId, input.messageId, {
    metadata: {
      status: "cancelled",
      error: "cancelled_by_user",
      process: finalProcess,
    },
  });
  active?.onComplete?.({ status: "cancelled", text: "", error: "cancelled_by_user" });

  return input.cp.store.inbox.getConversationMessage(input.messageId);
});

export const reconcileStaleBotvisChatMessages = Effect.fn("BotvisChatBridge.reconcileStale")(
  function* (cp: BotvisControlPlane) {
    const stale = cp.store.inbox.listInFlightConversationMessages(200);
    if (stale.length === 0) {
      return { recovered: 0, failed: 0 };
    }

    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const completedAt = new Date().toISOString();
    let recovered = 0;
    let failed = 0;

    for (const msg of stale) {
      if (activeChatTurns.has(msg.id)) continue;

      const rawThreadId =
        typeof msg.metadata?.threadId === "string" ? msg.metadata.threadId : null;
      const rawRunId =
        msg.runId ?? (typeof msg.metadata?.runId === "string" ? msg.metadata.runId : null);

      let didRecover = false;
      if (Option.isSome(threadsOpt) && rawThreadId) {
        const records = yield* threadsOpt.value
          .getThreadRecords(ThreadId.make(rawThreadId), ["messages", "runs", "turnItems"])
          .pipe(Effect.orElseSucceed(() => null));

        if (records) {
          const matchingRun = rawRunId
            ? records.runs.find((r) => String(r.id) === rawRunId) ?? null
            : records.runs.at(-1) ?? null;

          if (matchingRun && matchingRun.status === "completed") {
            const runMessages = records.messages.filter(
              (m) =>
                m.role === "assistant" &&
                (rawRunId ? String(m.runId) === rawRunId : m.runId === matchingRun.id) &&
                m.text.trim().length > 0,
            );
            const finalText = runMessages.map((m) => m.text).join("\n\n").trim();
            if (finalText) {
              const bot = msg.senderId ? cp.store.getBot(msg.senderId) : null;
              const managedProjects = bot
                ? cp.store.resolveBotManagedProjects(bot)
                : cp.store.listProjects().filter((p) => p.status === "active");
              const parsedAction = extractBotProjectAction(finalText, managedProjects);
              const parsedChoice = extractBotChoiceCard(parsedAction.text);

              const rawProcess =
                msg.metadata?.process && typeof msg.metadata.process === "object"
                  ? (msg.metadata.process as { startedAt?: string })
                  : null;
              const tracker = new BotChatProcessTracker(rawProcess?.startedAt ?? msg.createdAt);
              const runTurnItems = (records.turnItems ?? []).filter(
                (item) => item.runId === null || item.runId === matchingRun.id,
              );
              const finalProcess = tracker.finalize(runTurnItems, completedAt, "completed");

              updateAndBroadcast(cp, msg.conversationId, msg.id, {
                content: parsedChoice.text || finalText,
                metadata: {
                  status: "completed",
                  error: null,
                  process: finalProcess,
                  ...(parsedChoice.choiceCard ? { choiceCard: parsedChoice.choiceCard } : {}),
                  ...(parsedAction.projectAction
                    ? { projectAction: parsedAction.projectAction }
                    : {}),
                },
              });
              recovered += 1;
              didRecover = true;
            }
          }
        }
      }

      if (!didRecover) {
        const finalProcess = finalizeExistingProcessMetadata(
          msg.metadata?.process,
          msg.createdAt,
          completedAt,
          "failed",
        );
        updateAndBroadcast(cp, msg.conversationId, msg.id, {
          metadata: {
            status: "failed",
            error: "interrupted_by_restart",
            process: finalProcess,
          },
        });
        failed += 1;
      }
    }

    return { recovered, failed };
  },
);

export const retryBotvisChatMessage = Effect.fn("BotvisChatBridge.retry")(function* (input: {
  readonly cp: BotvisControlPlane;
  readonly conversationId: string;
  readonly messageId: string;
}) {
  const existing = input.cp.store.inbox.getConversationMessage(input.messageId);
  if (!existing || existing.conversationId !== input.conversationId) {
    return null;
  }
  if (existing.senderType === "user") {
    return null;
  }

  // Stop any lingering in-memory turn before retrying.
  if (activeChatTurns.has(input.messageId)) {
    yield* cancelBotvisChatTurn(input);
  }

  const timeline = input.cp.store.inbox.listConversationMessages(input.conversationId, 500);
  const targetIdx = timeline.findIndex((m) => m.id === existing.id);
  const priorUser = (targetIdx > 0 ? timeline.slice(0, targetIdx) : timeline)
    .reverse()
    .find((m) => m.senderType === "user");
  const userContent = (priorUser?.content ?? priorUser?.contentRef ?? "").trim();
  if (!userContent) {
    return null;
  }

  const conversation = input.cp.store.inbox
    .listConversations()
    .find((c) => c.id === input.conversationId);
  const botId = existing.senderId || conversation?.botId || null;
  const bot = botId ? input.cp.store.getBot(botId) : null;

  const prevRetryCount =
    typeof existing.metadata?.retryCount === "number" && Number.isFinite(existing.metadata.retryCount)
      ? existing.metadata.retryCount
      : 0;
  const nextRetryCount = prevRetryCount + 1;

  const prevSpec =
    existing.metadata?.executorSpec && typeof existing.metadata.executorSpec === "object"
      ? (existing.metadata.executorSpec as DynamicExecutorSpec)
      : {};
  const executorSpec: DynamicExecutorSpec = {
    provider: prevSpec.provider ?? bot?.defaultProvider ?? bot?.provider,
    instanceId: prevSpec.instanceId,
    model: prevSpec.model ?? bot?.defaultModel ?? bot?.model,
    modelOptions: prevSpec.modelOptions,
  };

  updateAndBroadcast(input.cp, input.conversationId, input.messageId, {
    content: "",
    metadata: {
      status: "pending",
      error: null,
      retryCount: nextRetryCount,
      process: null,
      choiceCard: null,
      projectAction: null,
    },
  });

  const launched = yield* launchBotvisChatTurn({
    cp: input.cp,
    conversationId: input.conversationId,
    replyMessageId: input.messageId,
    bot,
    userContent,
    executorSpec,
    attempt: nextRetryCount + 1,
  });

  if (!launched) {
    updateAndBroadcast(input.cp, input.conversationId, input.messageId, {
      content: "Host chat runtime is not available.",
      metadata: { status: "failed", error: "no_host_runtime" },
    });
  }

  return input.cp.store.inbox.getConversationMessage(input.messageId);
});

function patchTaskMetadata(
  cp: BotvisControlPlane,
  taskId: string,
  patch: Record<string, unknown>,
): Task | null {
  const existing = cp.store.inbox.getTask(taskId);
  if (!existing) return null;
  const updated: Task = {
    ...existing,
    metadata: {
      ...existing.metadata,
      ...patch,
    },
    updatedAt: new Date().toISOString(),
  };
  cp.store.inbox.upsertTaskRow(updated);
  cp.publishDomainEvent("task", taskId, "task.updated", { task: updated });
  return updated;
}

function safeTransitionTaskStatus(
  cp: BotvisControlPlane,
  taskId: string,
  nextStatus: TaskStatus,
  reason?: string,
): Task | null {
  try {
    let existing = cp.store.inbox.getTask(taskId);
    if (!existing) return null;
    if (existing.status === nextStatus) return existing;

    // Follow TASK_TRANSITIONS: queued -> in_progress -> to_verify -> done (or failed)
    if (nextStatus === "done") {
      if (existing.status === "queued") {
        existing = cp.store.inbox.updateTaskStatus(taskId, "in_progress");
      }
      if (existing.status === "in_progress") {
        existing = cp.store.inbox.updateTaskStatus(taskId, "to_verify");
      }
    } else if (nextStatus === "failed" && existing.status === "queued") {
      existing = cp.store.inbox.updateTaskStatus(taskId, "in_progress");
    }

    const updated = cp.store.inbox.updateTaskStatus(taskId, nextStatus, { reason });
    cp.publishDomainEvent("task", taskId, "task.updated", { task: updated });
    return updated;
  } catch {
    return cp.store.inbox.getTask(taskId);
  }
}

function syncParentPortfolioTaskStatus(cp: BotvisControlPlane, parentTaskId: string): void {
  const children = cp.store.inbox.listTasks({ parentTaskId, limit: 200 });
  if (children.length === 0) return;
  const anyActive = children.some(
    (c) =>
      c.status === "queued" ||
      c.status === "in_progress" ||
      c.status === "to_verify" ||
      c.status === "blocked",
  );
  if (anyActive) {
    safeTransitionTaskStatus(cp, parentTaskId, "in_progress");
    return;
  }
  const anyNeedsAction = children.some(
    (c) => c.status === "failed" || c.status === "needs_user" || c.status === "approval",
  );
  if (anyNeedsAction) {
    safeTransitionTaskStatus(
      cp,
      parentTaskId,
      "failed",
      "One or more child project sessions failed",
    );
    return;
  }
  safeTransitionTaskStatus(cp, parentTaskId, "done");
}

function buildProjectTaskPrompt(
  bot: BotProfile | null,
  task: Task,
  targetProjects: ReadonlyArray<ProjectInstance>,
): string {
  const sections: string[] = [];
  if (bot?.instructions?.trim()) {
    sections.push(`[Bot Role: ${bot.name}]\n${bot.instructions.trim()}`);
  }
  if (targetProjects.length > 1) {
    const list = targetProjects.map((p) => `- ${p.name}: ${p.realPath}`).join("\n");
    sections.push(
      `[Target Projects (Single Combined Session)]\nYou are handling this task across ${targetProjects.length} projects in a single session:\n${list}`,
    );
  } else if (targetProjects.length === 1) {
    const p = targetProjects[0]!;
    sections.push(`[Target Project]\n${p.name} (${p.realPath})`);
  }
  sections.push(`[Task: ${task.title}]\n${task.description || task.title}`);
  return sections.join("\n\n");
}

export interface BotvisTaskSessionInput {
  readonly cp: BotvisControlPlane;
  readonly task: Task;
  readonly bot: BotProfile | null;
  readonly targetProjects: ReadonlyArray<ProjectInstance>;
  readonly targetConversationId?: string | undefined;
  readonly executorSpec?: DynamicExecutorSpec | undefined;
}

export const launchBotvisTaskSession = Effect.fn("BotvisChatBridge.launchTaskSession")(function* (
  input: BotvisTaskSessionInput,
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const projectsOpt = yield* Effect.serviceOption(ProjectService);
  const providersOpt = yield* Effect.serviceOption(ProviderRegistry);

  if (Option.isNone(threadsOpt) || Option.isNone(projectsOpt) || Option.isNone(providersOpt)) {
    return false;
  }

  const primaryProject = input.targetProjects[0];
  if (!primaryProject) return false;

  const threads = threadsOpt.value;
  const projects = projectsOpt.value;
  const providers = providersOpt.value;

  const executorSpec: DynamicExecutorSpec = input.executorSpec ?? {
    provider: input.bot?.defaultProvider ?? input.bot?.provider,
    model: input.bot?.defaultModel ?? input.bot?.model,
  };

  const availableProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
  const resolved = resolveHostModelSelection(availableProviders, executorSpec, input.bot);
  if (!resolved) {
    safeTransitionTaskStatus(
      input.cp,
      input.task.id,
      "failed",
      "No available model provider configured",
    );
    if (input.task.parentTaskId) {
      syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
    }
    return false;
  }

  if (input.targetConversationId) {
    const targetConversationId = input.targetConversationId;
    const botId = input.task.assignedBotId ?? input.bot?.id ?? "bot-default";
    const projectNames = input.targetProjects.map((p) => p.name).join("、");
    const visiblePrompt =
      input.task.description && input.task.description !== input.task.title
        ? `${input.task.title}\n\n${input.task.description}\n\n目标项目（${input.targetProjects.length}）：${projectNames}`
        : `${input.task.title}\n\n目标项目（${input.targetProjects.length}）：${projectNames}`;

    input.cp.store.inbox.addConversationMessage({
      conversationId: targetConversationId,
      senderType: "user",
      senderId: "local-user",
      taskId: input.task.id,
      kind: "text",
      content: visiblePrompt,
    });
    const pendingReply = input.cp.store.inbox.addConversationMessage({
      conversationId: targetConversationId,
      senderType: "bot",
      senderId: botId,
      taskId: input.task.id,
      kind: "text",
      content: "",
      metadata: {
        status: "pending",
        provider: resolved.providerId,
        instanceId: resolved.instanceId,
        model: resolved.model,
      },
    });

    const convThreadId = `botvis:conv:${targetConversationId}`;
    patchTaskMetadata(input.cp, input.task.id, {
      targetConversationId,
      threadId: convThreadId,
      provider: resolved.providerId,
      instanceId: resolved.instanceId,
      model: resolved.model,
    });
    safeTransitionTaskStatus(input.cp, input.task.id, "in_progress");
    if (input.task.parentTaskId) {
      safeTransitionTaskStatus(input.cp, input.task.parentTaskId, "in_progress");
    }

    return yield* launchBotvisChatTurn({
      cp: input.cp,
      conversationId: targetConversationId,
      replyMessageId: pendingReply.id,
      bot: input.bot,
      userContent: visiblePrompt,
      executorSpec,
      promptOverride: buildProjectTaskPrompt(input.bot, input.task, input.targetProjects),
      onComplete: (outcome) => {
        const summary = outcome.text.trim().slice(0, 240);
        if (outcome.status === "completed") {
          if (summary) {
            patchTaskMetadata(input.cp, input.task.id, { resultSummary: summary });
          }
          safeTransitionTaskStatus(input.cp, input.task.id, "done");
        } else {
          patchTaskMetadata(input.cp, input.task.id, {
            ...(summary ? { resultSummary: summary } : {}),
            error: outcome.error ?? outcome.status,
          });
          safeTransitionTaskStatus(
            input.cp,
            input.task.id,
            "failed",
            outcome.error === "timeout"
              ? "Session timed out"
              : outcome.status === "cancelled"
                ? "Session cancelled"
                : `Session ${outcome.error ?? "failed"}`,
          );
        }
        if (input.task.parentTaskId) {
          syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
        }
      },
    });
  }

  const threadId = ThreadId.make(`botvis:task:${input.task.id}`);
  patchTaskMetadata(input.cp, input.task.id, {
    threadId: String(threadId),
    provider: resolved.providerId,
    instanceId: resolved.instanceId,
    model: resolved.model,
  });
  safeTransitionTaskStatus(input.cp, input.task.id, "in_progress");
  if (input.task.parentTaskId) {
    safeTransitionTaskStatus(input.cp, input.task.parentTaskId, "in_progress");
  }

  const runInBackground = Effect.gen(function* () {
    const { project } = yield* projects.bootstrap({
      commandId: CommandId.make(`botvis:task-project:${primaryProject.id}`),
      projectId: ProjectId.make(`botvis-proj-${primaryProject.id}`),
      title: primaryProject.name,
      workspaceRoot: primaryProject.realPath,
    });

    const createCommandId = CommandId.make(`botvis:thread:create:${String(threadId)}`);
    const alreadyCreated = yield* threads.hasReceipt(createCommandId);
    if (!alreadyCreated) {
      yield* threads.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: createCommandId,
        threadId,
        projectId: project.id,
        title: input.task.title,
        modelSelection: resolved.modelSelection,
        runtimeMode: resolveRequestedRuntimeMode(executorSpec, "approval-required"),
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
    }

    const promptText = buildProjectTaskPrompt(input.bot, input.task, input.targetProjects);
    const turnCommandId = CommandId.make(`botvis:task-turn:${input.task.id}`);
    const turnMessageId = MessageId.make(`botvis:task-msg:${input.task.id}`);

    const sent = yield* threads.sendToThread({
      projectId: project.id,
      commandId: turnCommandId,
      threadId,
      messageId: turnMessageId,
      text: promptText,
      attachments: [],
      modelSelection: resolved.modelSelection,
      mode: "auto",
      createdBy: "user",
      creationSource: "web",
    });

    patchTaskMetadata(input.cp, input.task.id, {
      threadId: String(threadId),
      runId: String(sent.run.id),
      hostProjectId: String(project.id),
    });

    const waitResult = yield* threads.waitForThread({
      projectId: project.id,
      threadId,
      runId: sent.run.id,
      timeoutMs: BOTVIS_CHAT_TURN_TIMEOUT_MS,
    });

    const records = yield* threads.getThreadRecords(threadId, ["messages", "runs"]);
    const runMessages = records.messages.filter(
      (m) => m.role === "assistant" && m.runId === sent.run.id && m.text.trim().length > 0,
    );
    const summary = runMessages
      .map((m) => m.text.trim())
      .join("\n")
      .slice(0, 240);
    const finalRun = waitResult.run ?? records.runs.find((r) => r.id === sent.run.id) ?? null;

    if (
      waitResult.timedOut ||
      (finalRun &&
        (finalRun.status === "failed" ||
          finalRun.status === "cancelled" ||
          finalRun.status === "interrupted"))
    ) {
      patchTaskMetadata(input.cp, input.task.id, {
        ...(summary ? { resultSummary: summary } : {}),
        error: waitResult.timedOut ? "timeout" : (finalRun?.status ?? "failed"),
      });
      safeTransitionTaskStatus(
        input.cp,
        input.task.id,
        "failed",
        waitResult.timedOut ? "Session timed out" : `Session ${finalRun?.status ?? "failed"}`,
      );
    } else {
      if (summary) {
        patchTaskMetadata(input.cp, input.task.id, { resultSummary: summary });
      }
      safeTransitionTaskStatus(input.cp, input.task.id, "done");
    }

    if (input.task.parentTaskId) {
      syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.sync(() => {
        const message = formatErrorMessage(cause);
        patchTaskMetadata(input.cp, input.task.id, { error: message });
        safeTransitionTaskStatus(input.cp, input.task.id, "failed", message);
        if (input.task.parentTaskId) {
          syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
        }
      }),
    ),
  );

  yield* Effect.forkDetach(runInBackground);
  return true;
});
