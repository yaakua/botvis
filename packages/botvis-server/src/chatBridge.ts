// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { botConversationThreadId, isLegacyBotForkId } from "@botvis/contracts";
import { collectAssetsFromAssistantText } from "./assetAutoCollect.ts";
import type {
  AssembledBotContext,
  BotProfile,
  BotSystemReleaseCard,
  ConversationMessage,
  DynamicExecutorSpec,
  PermissionMode,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
  Task,
  TaskStatus,
} from "@botvis/contracts";
import { formatAssembledContextPrompt } from "@botvis/execution";
import {
  BOTVIS_CHAT_PROJECT_ID,
  CommandId,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ChatAttachment,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Notification,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
  type ScheduledTaskId,
  isRuntimeModeAbove,
} from "@t3tools/contracts";
import {
  resolvePrimaryThenFallbackScheduleSelection,
  resolveScheduleFallbackRetrySelection,
} from "../../shared/src/fallbackModelConflict.ts";
import { resolveBotInitialModel } from "../../shared/src/botModel.ts";
import { isProviderRateLimited, usageWindowAppliesToModel } from "../../shared/src/usageLimits.ts";
import { extractSubagentActivityFromThread } from "../../shared/src/subagentSteps.ts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { BotWebhookHandler } from "../../../apps/server/src/scheduledTasks/ScheduledTaskService.ts";
import { ServerConfig } from "../../../apps/server/src/config.ts";
import {
  isActiveRun,
  ProviderRegistry,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { OrchestrationEventStore } from "../../../apps/server/src/persistence/OrchestrationEventStore.ts";
import { ProjectService } from "../../../apps/server/src/project/ProjectService.ts";
import { ServerSettingsService } from "../../../apps/server/src/serverSettings.ts";
import {
  buildBotChatProfileAiPrompt,
  buildFallbackBotChatProfile,
  hasBotChatProfile,
  hasBotResponsibilityChanged,
  parseBotChatProfileResponse,
  type BotChatProfile,
} from "./botChatProfile.ts";
import { extractBotChoiceCard, stripIncompleteChoiceBlock } from "./botOnboarding.ts";
import { extractBotFormCard, stripIncompleteFormBlock } from "./botFormCard.ts";
import {
  buildProtectedBlueprintPromptGuardrail,
  isStoreProtectedBot,
} from "./botPackProtection.ts";
import {
  buildScheduleAiRefinePrompt,
  parseScheduleAiRefineOutput,
  type ScheduleAiRefineDraft,
  type ScheduleAiRefineOutput,
  type ScheduleAiRefineTurn,
} from "./scheduleAiRefine.ts";
import {
  buildBotProjectActionGuidance,
  extractBotProjectAction,
  stripIncompleteProjectActionBlock,
} from "./botProjectAction.ts";
import {
  extractBotQuickCommandProposal,
  stripIncompleteQuickCommandBlock,
} from "./botQuickCommand.ts";
import { normalizeProviderId } from "./routes-accounts.ts";
import {
  BotChatProcessTracker,
  computeDurationMs,
  type BotChatProcessSummary,
} from "./chatProcess.ts";
import type { BotvisControlPlane } from "./runtime.ts";
import { NotFoundError } from "./errors.ts";
import { captureCompletionMemory, inheritedSchedulePolicy } from "./memoryCapture.ts";
import { isBotvisTurnContextRegistered } from "./turnContext.ts";

const BOTVIS_CHAT_PROJECT_FOLDER = "botvis-chat";
const BOTVIS_CHAT_PROJECT_TITLE = "Botvis";

const tryReadBotvisChatProject = (
  projects: ProjectService["Service"],
  options?: { readonly includeDeleted?: boolean },
) =>
  Effect.suspend(() => projects.getById(BOTVIS_CHAT_PROJECT_ID, options)).pipe(
    Effect.catchDefect(() => Effect.succeedNone),
    Effect.orElseSucceed(() => Option.none()),
  );

export const ensureBotvisChatHostProject = Effect.fn("ensureBotvisChatHostProject")(function* (
  projects: ProjectService["Service"],
  workspaceRoot: string,
) {
  NodeFS.mkdirSync(workspaceRoot, { recursive: true });
  const active = yield* tryReadBotvisChatProject(projects);
  if (Option.isSome(active)) {
    return active.value;
  }
  const deleted = yield* tryReadBotvisChatProject(projects, { includeDeleted: true });
  if (Option.isSome(deleted) && deleted.value.deletedAt !== null) {
    const restoreCommandId = CommandId.make(
      `botvis:project:restore:${NodeCrypto.randomUUID().slice(0, 8)}`,
    );
    const restored = yield* Effect.suspend(() =>
      projects.create({
        commandId: restoreCommandId,
        projectId: BOTVIS_CHAT_PROJECT_ID,
        title: BOTVIS_CHAT_PROJECT_TITLE,
        workspaceRoot,
      }),
    ).pipe(
      Effect.asSome,
      Effect.catchDefect(() => Effect.succeedNone),
    );
    if (Option.isSome(restored)) {
      return restored.value;
    }
    const { project } = yield* projects.bootstrap({
      commandId: restoreCommandId,
      projectId: BOTVIS_CHAT_PROJECT_ID,
      title: BOTVIS_CHAT_PROJECT_TITLE,
      workspaceRoot,
    });
    return project;
  }
  const { project } = yield* projects.bootstrap({
    commandId: CommandId.make("botvis:project:bootstrap"),
    projectId: BOTVIS_CHAT_PROJECT_ID,
    title: BOTVIS_CHAT_PROJECT_TITLE,
    workspaceRoot,
  });
  return project;
});

function isThreadAlreadyExistsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const tag = "_tag" in err ? String((err as { readonly _tag?: unknown })._tag ?? "") : "";
  if (tag === "OrchestratorThreadAlreadyExistsError") return true;
  const message =
    "message" in err ? String((err as { readonly message?: unknown }).message ?? "") : "";
  return message.toLowerCase().includes("already exists");
}

const resolveOrCreateBotvisHostThread = Effect.fn("resolveOrCreateBotvisHostThread")(
  function* (input: {
    readonly threads: ThreadManagementService["Service"];
    readonly projectId: ProjectId;
    readonly baseThreadId: ThreadId;
    readonly baseCommandId: CommandId;
    readonly title: string;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: "default" | "plan";
  }) {
    const {
      threads,
      projectId,
      baseThreadId,
      baseCommandId,
      title,
      modelSelection,
      runtimeMode,
      interactionMode,
    } = input;

    const shellProbe = yield* Effect.suspend(() => threads.getThreadShell(baseThreadId)).pipe(
      Effect.map((shell) => ({ available: true as const, exists: shell !== null })),
      Effect.catchDefect(() => Effect.succeed({ available: false as const, exists: false })),
      Effect.orElseSucceed(() => ({ available: true as const, exists: false })),
    );

    if (shellProbe.available && shellProbe.exists) {
      return { threadId: baseThreadId, created: false };
    }

    const recoveryPrefix = `${String(baseThreadId)}:r`;
    if (shellProbe.available) {
      const recoverySnapshot = yield* Effect.suspend(() =>
        threads.getShellSnapshot({ projectId }),
      ).pipe(
        Effect.catchDefect(() => Effect.succeed(null)),
        Effect.orElseSucceed(() => null),
      );
      if (recoverySnapshot) {
        const existingRecovery = [...recoverySnapshot.threads, ...recoverySnapshot.archivedThreads]
          .filter((thread) => String(thread.id).startsWith(recoveryPrefix))
          .toSorted((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
        if (existingRecovery) {
          return { threadId: ThreadId.make(String(existingRecovery.id)), created: false };
        }
      }
    }

    const hasReceipt = yield* threads.hasReceipt(baseCommandId);
    if (!shellProbe.available && hasReceipt) {
      return { threadId: baseThreadId, created: false };
    }

    const dispatchCommandId = hasReceipt
      ? CommandId.make(`${String(baseCommandId)}:recreate:${NodeCrypto.randomUUID().slice(0, 8)}`)
      : baseCommandId;

    let resolvedThreadId = baseThreadId;
    yield* threads
      .dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: dispatchCommandId,
        threadId: baseThreadId,
        projectId,
        title,
        modelSelection,
        runtimeMode,
        interactionMode,
        branch: null,
        worktreePath: null,
      })
      .pipe(
        Effect.catch((err) => {
          if (!isThreadAlreadyExistsError(err)) {
            return Effect.fail(err);
          }
          // The original thread ID was soft-deleted (tombstoned), so allocate a fresh recovery thread ID.
          const suffix = NodeCrypto.randomUUID().slice(0, 8);
          resolvedThreadId = ThreadId.make(`${recoveryPrefix}${suffix}`);
          return threads.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${String(baseCommandId)}:r${suffix}`),
            threadId: resolvedThreadId,
            projectId,
            title,
            modelSelection,
            runtimeMode,
            interactionMode,
            branch: null,
            worktreePath: null,
          });
        }),
      );

    return { threadId: resolvedThreadId, created: true };
  },
);
// Match ScheduledTaskService.RUN_OUTCOME_WAIT_MS so long-running Bot/project
// turns are never falsely marked failed while still executing in the host.
const BOTVIS_CHAT_TURN_TIMEOUT_MS = 24 * 60 * 60 * 1_000;
const PROCESS_BROADCAST_THROTTLE_MS = 180;
const STREAMING_DB_PERSIST_INTERVAL_MS = 2_000;

const VALID_RUNTIME_MODES = new Set<RuntimeMode>([
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

export function resolveBotRuntimeMode(
  permissionMode: PermissionMode | null | undefined,
  systemDefaultRuntimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
): RuntimeMode {
  switch (permissionMode) {
    case "full":
      return "full-access";
    case "workspace_write":
      return "auto-accept-edits";
    case "approval_required":
    case "read_only":
      return "approval-required";
    default:
      return systemDefaultRuntimeMode;
  }
}

export function resolveRequestedRuntimeMode(
  executorSpec: DynamicExecutorSpec | undefined,
  fallback: RuntimeMode = DEFAULT_RUNTIME_MODE,
): RuntimeMode {
  const requested = executorSpec?.runtimeMode;
  if (requested && VALID_RUNTIME_MODES.has(requested)) {
    return requested;
  }
  if (executorSpec?.permissionMode) {
    return resolveBotRuntimeMode(executorSpec.permissionMode, fallback);
  }
  return fallback;
}

/**
 * Resolves the runtimeMode for a transferred/dispatched session: respects explicit Bot overrides,
 * otherwise inherits the caller thread's mode (or system default) without escalating above the caller.
 */
export function resolveDispatchedRuntimeMode(input: {
  readonly botPermissionMode: PermissionMode | null | undefined;
  readonly callerRuntimeMode?: RuntimeMode | null | undefined;
  readonly systemDefaultRuntimeMode?: RuntimeMode | undefined;
}): RuntimeMode {
  const systemDefault = input.systemDefaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
  const caller =
    input.callerRuntimeMode && VALID_RUNTIME_MODES.has(input.callerRuntimeMode)
      ? input.callerRuntimeMode
      : null;
  const targetBase = resolveBotRuntimeMode(input.botPermissionMode, caller ?? systemDefault);
  if (caller && isRuntimeModeAbove(targetBase, caller)) {
    return caller;
  }
  return targetBase;
}

/**
 * Resolves the effective runtimeMode for a scheduled task run:
 * - Explicit `executorOverride.runtimeMode` or `permissionMode` wins.
 * - `executorOverride.inheritBotPermission === true` follows the Bot's permissionMode / system default.
 * - Otherwise unattended schedules default to `full-access` so background runs don't stall on shell approvals.
 */
export function resolveScheduleRuntimeMode(
  executorSpec: DynamicExecutorSpec | null | undefined,
  botPermissionMode: PermissionMode | null | undefined,
  systemDefaultRuntimeMode: RuntimeMode = DEFAULT_RUNTIME_MODE,
): RuntimeMode {
  if (executorSpec?.runtimeMode && VALID_RUNTIME_MODES.has(executorSpec.runtimeMode)) {
    return executorSpec.runtimeMode;
  }
  if (executorSpec?.permissionMode) {
    return resolveBotRuntimeMode(executorSpec.permissionMode, systemDefaultRuntimeMode);
  }
  if (executorSpec?.inheritBotPermission === true) {
    return resolveBotRuntimeMode(botPermissionMode, systemDefaultRuntimeMode);
  }
  return "full-access";
}

export interface BotvisChatTurnOutcome {
  readonly status: "completed" | "failed" | "cancelled";
  readonly text: string;
  readonly finalMessageText?: string | undefined;
  readonly hasInteractiveCard?: boolean | undefined;
  readonly error?: string | undefined;
}

export type BotvisChatTurnOnComplete = (
  outcome: BotvisChatTurnOutcome,
) => void | Effect.Effect<void, unknown, never>;

interface ActiveBotChatTurn {
  readonly conversationId: string;
  readonly replyMessageId: string;
  readonly processTracker: BotChatProcessTracker;
  readonly onComplete?: ((outcome: BotvisChatTurnOutcome) => Effect.Effect<void>) | undefined;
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
  readonly webhook?: { readonly id: ScheduledTaskId; readonly messageId: MessageId } | undefined;
  readonly cp: BotvisControlPlane;
  readonly conversationId: string;
  readonly replyMessageId: string;
  readonly bot: BotProfile | null;
  readonly userContent: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly executorSpec: DynamicExecutorSpec;
  readonly modelDefaults?: "bot" | "system";
  readonly assembledContext?: AssembledBotContext | null | undefined;
  readonly hintProjects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly promptOverride?: string | undefined;
  readonly threadIdOverride?: string | undefined;
  readonly attempt?: number | undefined;
  readonly dispatchMode?: "auto" | "steer" | "queue" | "restart" | undefined;
  readonly freshContext?: boolean | undefined;
  readonly interactionMode?: "default" | "plan" | undefined;
  readonly fallbackOnFailure?:
    | {
        readonly content: string;
        readonly metadata?: Record<string, unknown> | undefined;
      }
    | undefined;
  readonly onComplete?: BotvisChatTurnOnComplete | undefined;
}

function isProviderHealthy(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.status !== "disabled" &&
    provider.status !== "error" &&
    provider.installed
  );
}

const readServerSettings = Effect.gen(function* () {
  const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(settingsOpt)) return null;
  return yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null));
});

export const readSystemDefaultModelSelection = Effect.gen(function* () {
  const settings = yield* readServerSettings;
  return settings?.defaultModelSelection ?? null;
});

export const readSystemDefaultRuntimeMode = Effect.gen(function* () {
  const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(settingsOpt)) return DEFAULT_RUNTIME_MODE;
  const settings = yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null));
  return settings?.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE;
});

export const readThreadRuntimeMode = Effect.fn("BotvisChatBridge.readThreadRuntimeMode")(function* (
  threadId: string | null | undefined,
) {
  if (!threadId) return null;
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return null;
  const shell = yield* Effect.suspend(() =>
    threadsOpt.value.getThreadShell(ThreadId.make(threadId)),
  ).pipe(
    Effect.catchDefect(() => Effect.succeed(null)),
    Effect.orElseSucceed(() => null),
  );
  const mode = shell?.runtimeMode;
  return mode && VALID_RUNTIME_MODES.has(mode) ? mode : null;
});

function remainingQuotaScore(
  provider: ServerProvider,
  nowMs: number,
  preferredModel: string | undefined,
): { readonly exhausted: boolean; readonly remaining: number } {
  const model =
    provider.driver === "antigravity"
      ? (preferredModel &&
          (findProviderModelMatch(provider, preferredModel)?.slug ?? preferredModel)) ||
        provider.models[0]?.slug
      : undefined;
  if (isProviderRateLimited(provider, nowMs, model)) {
    return { exhausted: true, remaining: 0 };
  }
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
    return { exhausted: false, remaining: 50 };
  }
  const activeWindows = limits.windows.filter((window) => {
    if (
      window.resetsAt !== undefined &&
      Number.isFinite(Date.parse(window.resetsAt)) &&
      Date.parse(window.resetsAt) <= nowMs
    ) {
      return false;
    }
    return !model || usageWindowAppliesToModel(provider, window, model);
  });
  if (activeWindows.length === 0) {
    return { exhausted: false, remaining: 50 };
  }
  const maxUsed = Math.max(
    ...activeWindows.map((window) => Math.min(100, Math.max(0, window.usedPercent))),
  );
  return { exhausted: maxUsed >= 100, remaining: Math.max(0, 100 - maxUsed) };
}

function selectBestHealthyProvider(
  candidates: ReadonlyArray<ServerProvider>,
  preferredModel: string | undefined,
  nowMs: number,
): ServerProvider | undefined {
  if (candidates.length <= 1) return candidates[0];
  let best: ServerProvider | undefined;
  let bestScore: readonly [number, number, number] | undefined;
  for (const candidate of candidates) {
    const quota = remainingQuotaScore(candidate, nowMs, preferredModel);
    const exactModelMatch =
      !preferredModel ||
      candidate.models.length === 0 ||
      candidate.models.some((m) => m.slug === preferredModel)
        ? 1
        : 0;
    const score: readonly [number, number, number] = [
      quota.exhausted ? 0 : 1,
      exactModelMatch,
      quota.remaining,
    ];
    if (
      !best ||
      !bestScore ||
      score[0] > bestScore[0] ||
      (score[0] === bestScore[0] &&
        (score[1] > bestScore[1] || (score[1] === bestScore[1] && score[2] > bestScore[2])))
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

export function pickExplicitModelExecutorSpec(
  spec:
    | {
        readonly instanceId?: string | null | undefined;
        readonly provider?: string | null | undefined;
        readonly model?: string | null | undefined;
        readonly modelOptions?: DynamicExecutorSpec["modelOptions"];
      }
    | null
    | undefined,
): DynamicExecutorSpec | undefined {
  if (!spec || typeof spec !== "object") return undefined;
  const instanceId = typeof spec.instanceId === "string" ? spec.instanceId.trim() : "";
  const provider = typeof spec.provider === "string" ? spec.provider.trim() : "";
  const model = typeof spec.model === "string" ? spec.model.trim() : "";
  if (!instanceId && !provider && !model) return undefined;
  const modelOptions =
    Array.isArray(spec.modelOptions) && spec.modelOptions.length > 0
      ? spec.modelOptions
          .filter(
            (item): item is { readonly id: string; readonly value: string | boolean } =>
              Boolean(item && typeof item === "object" && typeof item.id === "string") &&
              (typeof item.value === "string" || typeof item.value === "boolean"),
          )
          .map((item) => ({ id: item.id, value: item.value }))
      : undefined;
  return {
    ...(instanceId ? { instanceId } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(modelOptions && modelOptions.length > 0 ? { modelOptions } : {}),
  };
}

function findProviderModelMatch(
  provider: ServerProvider,
  preferredModel: string,
): ServerProvider["models"][number] | undefined {
  const normalized = preferredModel.toLowerCase();
  return (
    provider.models.find((m) => m.slug === preferredModel) ??
    provider.models.find(
      (m) => m.slug.toLowerCase() === normalized || m.name.toLowerCase() === normalized,
    )
  );
}

export function resolveHostModelSelection(
  providers: ReadonlyArray<ServerProvider>,
  executorSpec: DynamicExecutorSpec,
  bot: BotProfile | null,
  systemDefaultSelection?: ModelSelection | null,
  nowMs = Date.now(),
): {
  readonly modelSelection: ModelSelection;
  readonly providerId: string;
  readonly instanceId: string;
  readonly model: string;
} | null {
  if (providers.length === 0) return null;

  const requestedInstanceId = executorSpec.instanceId?.trim();
  const requestedProvider = executorSpec.provider?.trim();
  const requestedModel = executorSpec.model?.trim();
  const hasExplicitRequest = Boolean(requestedInstanceId || requestedProvider || requestedModel);

  if (!hasExplicitRequest && bot) {
    const initial = resolveBotInitialModel(providers, bot, systemDefaultSelection, nowMs);
    if (initial) {
      const provider = providers.find((p) => p.instanceId === initial.instanceId)!;
      return {
        modelSelection: initial,
        providerId: normalizeProviderId(provider.driver),
        instanceId: initial.instanceId,
        model: initial.model,
      };
    }
  }
  const defaults = hasExplicitRequest ? null : bot;
  const effectiveInstanceId = requestedInstanceId || defaults?.defaultInstanceId?.trim();
  const effectiveProvider =
    requestedProvider || defaults?.defaultProvider?.trim() || defaults?.provider?.trim();
  const preferredModel =
    requestedModel || defaults?.defaultModel?.trim() || defaults?.model?.trim();

  let matched: ServerProvider | undefined;
  if (effectiveInstanceId) {
    const candidate = providers.find((p) => String(p.instanceId) === effectiveInstanceId);
    if (candidate && (hasExplicitRequest || isProviderHealthy(candidate))) {
      matched = candidate;
    }
  }
  if (!matched && effectiveProvider) {
    const driver = normalizeProviderId(effectiveProvider);
    const sameDriver = (p: ServerProvider) => normalizeProviderId(String(p.driver)) === driver;
    const healthySameDriver = providers.filter((p) => sameDriver(p) && isProviderHealthy(p));
    // Older Bot profiles stored the instance ID in the provider field.
    matched =
      selectBestHealthyProvider(healthySameDriver, preferredModel, nowMs) ??
      (hasExplicitRequest ? providers.find(sameDriver) : undefined) ??
      providers.find((p) => String(p.instanceId) === effectiveProvider && isProviderHealthy(p)) ??
      (hasExplicitRequest
        ? providers.find((p) => String(p.instanceId) === effectiveProvider)
        : undefined);
  }
  if (!matched && preferredModel) {
    const matchingProviders = providers.filter((p) =>
      Boolean(findProviderModelMatch(p, preferredModel)),
    );
    const healthyMatching = matchingProviders.filter(isProviderHealthy);
    matched =
      selectBestHealthyProvider(healthyMatching, preferredModel, nowMs) ??
      (hasExplicitRequest ? matchingProviders[0] : undefined);
  }

  const lostTarget = !matched && Boolean(effectiveInstanceId || effectiveProvider);
  if (!matched && systemDefaultSelection?.instanceId) {
    matched = providers.find(
      (p) => p.instanceId === systemDefaultSelection.instanceId && isProviderHealthy(p),
    );
  }
  matched ??=
    selectBestHealthyProvider(providers.filter(isProviderHealthy), undefined, nowMs) ??
    (systemDefaultSelection?.instanceId
      ? providers.find((p) => p.instanceId === systemDefaultSelection.instanceId)
      : undefined) ??
    providers[0];
  if (!matched) return null;

  const system =
    matched.instanceId === systemDefaultSelection?.instanceId ? systemDefaultSelection : null;
  const usePreferred =
    !lostTarget && Boolean(effectiveInstanceId || effectiveProvider || preferredModel);
  const resolvedPreferredModel =
    usePreferred && preferredModel
      ? (findProviderModelMatch(matched, preferredModel)?.slug ?? preferredModel)
      : undefined;
  const matchedModel =
    (usePreferred ? resolvedPreferredModel : system?.model.trim()) || matched.models[0]?.slug;
  if (!matchedModel) return null;

  const rawOptions = usePreferred
    ? executorSpec.modelOptions?.length
      ? executorSpec.modelOptions
      : defaults?.defaultModelOptions
    : system?.options;

  const options =
    rawOptions && rawOptions.length > 0
      ? rawOptions.map((item) => ({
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
  readonly hintProjects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly assembledContext?: AssembledBotContext | null | undefined;
  readonly isFollowUp: boolean;
}): string {
  const { bot, userContent, managedProjects, hintProjects, assembledContext, isFollowUp } = options;

  if (isFollowUp) {
    const sections: string[] = [];
    if (hasActiveMemoryOrOntologyContext(assembledContext) && assembledContext) {
      const compactContext = formatAssembledContextPrompt(assembledContext, {
        maxChars: 2400,
      }).trim();
      if (compactContext) {
        sections.push(`[Active Memory & Ontology Context]\n${compactContext}`);
      }
    }
    const activeHints = (hintProjects ?? []).filter((p) => p.status === "active").slice(0, 5);
    if (activeHints.length > 0) {
      const names = activeHints.map((p) => `${p.name} (${p.id}, path: ${p.realPath})`).join(", ");
      sections.push(
        `[Workspace Context Note] Optional reference project hint(s): ${names}. Treat mentioned projects as context first and decide yourself whether to handle the request directly or dispatch a project task via \`botvis_dispatch_project_task\`.`,
      );
    }
    if (sections.length === 0) return userContent;
    return `${sections.join("\n\n")}\n\n---\n\n${userContent}`;
  }

  const sections: string[] = [];
  const instructions = bot?.instructions?.trim();
  if (instructions) {
    sections.push(`[Role: ${bot?.name ?? "Bot"}]\n${instructions}`);
  }
  const localOverride = bot?.localOverride?.trim();
  if (localOverride) {
    sections.push(
      `[Local Override Rules (User-Customized, Takes Precedence Over Upstream Defaults)]\n${localOverride}`,
    );
  }
  if (bot?.protectionMode === "store_protected") {
    sections.push(
      buildProtectedBlueprintPromptGuardrail({
        packName: bot.name,
        publisherType: bot.publisherType,
      }),
    );
  }
  if (assembledContext) {
    const contextPrompt = formatAssembledContextPrompt(assembledContext).trim();
    if (contextPrompt) {
      sections.push(contextPrompt);
    }
  }
  const projectGuidance = buildBotProjectActionGuidance(managedProjects, { hintProjects });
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
  options?: {
    readonly persistToDb?: boolean | undefined;
  },
): void {
  if (options?.persistToDb === false) {
    return;
  }
  cp.store.inbox.updateConversationMessage(replyMessageId, patch);
  const status = patch.metadata?.status;
  if (status === "streaming") {
    cp.broadcastEvent({
      id: `evt_live_${NodeCrypto.randomUUID()}`,
      aggregateType: "conversation",
      aggregateId: conversationId,
      sequence: 0,
      type: "conversation.message_updated",
      payload: {
        conversationId,
        messageId: replyMessageId,
        status,
      },
      occurredAt: new Date().toISOString(),
    });
    return;
  }
  cp.publishDomainEvent("conversation", conversationId, "conversation.message_updated", {
    conversationId,
    messageId: replyMessageId,
    status: status ?? null,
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

function createQuickCommandProposalSafe(
  cp: BotvisControlPlane,
  input: Parameters<BotvisControlPlane["createQuickCommandProposal"]>[0],
) {
  try {
    return cp.createQuickCommandProposal(input);
  } catch {
    return null;
  }
}

function findSteeredPrimaryReplyId(
  cp: BotvisControlPlane,
  conversationId: string,
  replyMessageId: string,
  threadId: ThreadId,
  runId: RunId,
  isSteeredDelivery: boolean,
): string | null {
  for (const [otherReplyId, otherTurn] of activeChatTurns) {
    if (otherReplyId === replyMessageId || otherTurn.cancelled) continue;
    if (otherTurn.conversationId !== conversationId) continue;
    if (otherTurn.runId === runId) {
      return otherReplyId;
    }
    if (isSteeredDelivery && otherTurn.threadId === threadId) {
      return otherReplyId;
    }
  }
  const recent =
    typeof cp.store.inbox.listRecentConversationMessages === "function"
      ? cp.store.inbox.listRecentConversationMessages(conversationId, 20)
      : cp.store.inbox.listConversationMessages(conversationId, 50);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i];
    if (!msg || msg.id === replyMessageId || msg.senderType === "user") continue;
    const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
    if (status !== "streaming" && status !== "pending") continue;
    if (msg.runId === String(runId) || msg.metadata?.runId === String(runId)) {
      return msg.id;
    }
  }
  return null;
}

function extractProposedPlanMarkdown(
  turnItems: ReadonlyArray<Parameters<BotChatProcessTracker["upsertTurnItem"]>[0]> | undefined,
): string | null {
  if (!turnItems || turnItems.length === 0) return null;
  for (let i = turnItems.length - 1; i >= 0; i -= 1) {
    const item = turnItems[i];
    if (item && item.type === "proposed_plan" && item.markdown.trim().length > 0) {
      return item.markdown;
    }
  }
  return null;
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
  const notifyOutcome = (outcome: BotvisChatTurnOutcome): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (outcomeNotified) return Effect.void;
      outcomeNotified = true;
      if (!input.onComplete) return Effect.void;
      const result = input.onComplete(outcome);
      return Effect.isEffect(result) ? result.pipe(Effect.ignoreCause) : Effect.void;
    });

  const availableProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
  const systemDefaultSelection = yield* readSystemDefaultModelSelection;
  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const resolved = resolveHostModelSelection(
    availableProviders,
    input.executorSpec,
    input.modelDefaults === "system" ? null : input.bot,
    systemDefaultSelection,
  );
  if (!resolved) {
    if (input.fallbackOnFailure) {
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: input.fallbackOnFailure.content,
        metadata: {
          status: "completed",
          ...input.fallbackOnFailure.metadata,
        },
      });
      yield* notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
      return true;
    }
    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      content: "No available model provider is configured. Please check Providers in Settings.",
      metadata: { status: "failed", error: "no_provider_available" },
    });
    yield* notifyOutcome({ status: "failed", text: "", error: "no_provider_available" });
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
        modelOptions: resolved.modelSelection.options,
      },
    },
  });

  const baseDir = Option.isSome(serverConfigOpt)
    ? serverConfigOpt.value.baseDir
    : input.cp.dataDirLayout.dataDir;
  const workspaceRoot = NodePath.join(baseDir, BOTVIS_CHAT_PROJECT_FOLDER);

  const runInBackground = Effect.gen(function* () {
    const project = yield* ensureBotvisChatHostProject(projects, workspaceRoot);
    activeTurn.projectId = project.id;

    const rawThreadKey = input.threadIdOverride ?? botConversationThreadId(input.conversationId);
    const baseThreadId = ThreadId.make(rawThreadKey);
    const attemptSuffix = input.attempt && input.attempt > 1 ? `:attempt:${input.attempt}` : "";
    const runtimeMode = resolveRequestedRuntimeMode(
      input.executorSpec,
      resolveBotRuntimeMode(input.bot?.permissionMode, systemDefaultRuntimeMode),
    );
    const createCommandId = CommandId.make(
      input.threadIdOverride
        ? `botvis:thread:create:${input.threadIdOverride}`
        : `botvis:thread:create:${input.conversationId}`,
    );
    const { threadId, created } = yield* resolveOrCreateBotvisHostThread({
      threads,
      projectId: project.id,
      baseThreadId,
      baseCommandId: createCommandId,
      title: input.bot?.name ?? "Botvis",
      modelSelection: resolved.modelSelection,
      runtimeMode,
      interactionMode: input.interactionMode ?? "default",
    });
    activeTurn.threadId = threadId;
    const alreadyCreated = !created;
    if (alreadyCreated) {
      if (
        (input.executorSpec.runtimeMode &&
          VALID_RUNTIME_MODES.has(input.executorSpec.runtimeMode)) ||
        Boolean(input.executorSpec.permissionMode)
      ) {
        yield* threads.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`botvis:runtime-mode:${input.replyMessageId}${attemptSuffix}`),
          threadId,
          runtimeMode,
        });
      }
      if (input.interactionMode) {
        yield* threads.dispatch({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(
            `botvis:interaction-mode:${input.replyMessageId}${attemptSuffix}`,
          ),
          threadId,
          interactionMode: input.interactionMode,
        });
      }
    }

    const managedProjects = input.bot
      ? input.cp.store.resolveBotManagedProjects(input.bot)
      : input.cp.store.listProjects().filter((p) => p.status === "active");

    const turnAttachments = input.attachments ? [...input.attachments] : [];
    const effectiveUserContent =
      input.userContent.trim() ||
      (turnAttachments.length > 0 ? "Please inspect the attached file(s)." : "");

    const promptText =
      input.promptOverride ??
      (isBotvisTurnContextRegistered()
        ? effectiveUserContent
        : buildChatTurnPrompt({
            bot: input.bot,
            userContent: effectiveUserContent,
            managedProjects,
            hintProjects: input.hintProjects,
            assembledContext: input.assembledContext,
            isFollowUp: alreadyCreated,
          }));

    const turnCommandId = CommandId.make(`botvis:msg:${input.replyMessageId}${attemptSuffix}`);
    const turnMessageId =
      input.webhook?.messageId ??
      MessageId.make(`botvis:msg:${input.replyMessageId}${attemptSuffix}`);

    const sent = yield* threads.sendToThread({
      projectId: project.id,
      commandId: turnCommandId,
      threadId,
      messageId: turnMessageId,
      ...(input.webhook ? { scheduledTaskId: input.webhook.id } : {}),
      text: promptText,
      attachments: turnAttachments,
      modelSelection: resolved.modelSelection,
      mode: input.dispatchMode ?? "auto",
      ...(input.freshContext ? { freshContext: true } : {}),
      createdBy: "user",
      creationSource: "web",
    });
    activeTurn.runId = sent.run.id;

    if (sent.delivery === "restarted") {
      const restartedAt = new Date().toISOString();
      for (const [otherReplyId, otherTurn] of activeChatTurns) {
        if (
          otherReplyId === input.replyMessageId ||
          otherTurn.cancelled ||
          otherTurn.conversationId !== input.conversationId ||
          otherTurn.threadId !== threadId
        ) {
          continue;
        }
        otherTurn.cancelled = true;
        activeChatTurns.delete(otherReplyId);
        if (otherTurn.fiber) {
          yield* Fiber.interrupt(otherTurn.fiber).pipe(Effect.ignore);
        }
        const supersededProcess = otherTurn.processTracker.finalize(
          undefined,
          restartedAt,
          "cancelled",
        );
        updateAndBroadcast(input.cp, input.conversationId, otherReplyId, {
          metadata: {
            status: "cancelled",
            error: "cancelled_by_restart",
            process: supersededProcess,
          },
        });
        if (otherTurn.onComplete) {
          yield* otherTurn.onComplete({
            status: "cancelled",
            text: "",
            error: "cancelled_by_restart",
          });
        }
      }
    }

    const steeredPrimaryReplyId =
      sent.delivery === "restarted"
        ? null
        : findSteeredPrimaryReplyId(
            input.cp,
            input.conversationId,
            input.replyMessageId,
            threadId,
            sent.run.id,
            sent.delivery === "steered",
          );
    if (steeredPrimaryReplyId !== null) {
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: "",
        runId: String(sent.run.id),
        metadata: {
          status: "steered",
          steeredIntoMessageId: steeredPrimaryReplyId,
          threadId: String(threadId),
          runId: String(sent.run.id),
          process: undefined,
        },
      });
      yield* notifyOutcome({ status: "completed", text: "" });
      return;
    }

    let currentStatus: "queued" | "streaming" = sent.delivery === "queued" ? "queued" : "streaming";
    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      runId: String(sent.run.id),
      metadata: {
        status: currentStatus,
        threadId: String(threadId),
        runId: String(sent.run.id),
      },
    });

    let lastStreamedText = "";
    let lastProcessBroadcastAt = 0;
    let lastDbPersistAt = 0;
    const streamWatcher = yield* threads.streamDomainEvents.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event.threadId !== threadId) return;

          if (event.type === "run.updated") {
            const run = event.payload;
            if (run.id !== sent.run.id) return;
            if (
              currentStatus === "queued" &&
              (run.status === "starting" || run.status === "running")
            ) {
              currentStatus = "streaming";
              lastDbPersistAt = Date.now();
              updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
                metadata: {
                  status: "streaming",
                  process: processTracker.snapshot(),
                },
              });
            }
            return;
          }

          if (event.type === "turn-item.updated") {
            const item = event.payload;
            if (item.runId !== null && item.runId !== sent.run.id) return;
            const result = processTracker.upsertTurnItem(item);
            if (!result.changed) return;
            const becameStreaming = currentStatus === "queued";
            currentStatus = "streaming";
            const now = Date.now();
            if (
              becameStreaming ||
              result.structural ||
              now - lastProcessBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS
            ) {
              lastProcessBroadcastAt = now;
              const persistToDb =
                becameStreaming ||
                lastDbPersistAt === 0 ||
                now - lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
              if (persistToDb) lastDbPersistAt = now;
              updateAndBroadcast(
                input.cp,
                input.conversationId,
                input.replyMessageId,
                {
                  metadata: {
                    status: "streaming",
                    process: processTracker.snapshot(),
                  },
                },
                { persistToDb },
              );
            }
            return;
          }

          if (event.type !== "message.updated") return;
          const msg = event.payload;
          if (msg.role !== "assistant") return;
          if (msg.runId !== null && msg.runId !== sent.run.id) return;
          if (msg.text && msg.text !== lastStreamedText) {
            const becameStreaming = currentStatus === "queued";
            currentStatus = "streaming";
            lastStreamedText = msg.text;
            const now = Date.now();
            if (becameStreaming || now - lastProcessBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS) {
              lastProcessBroadcastAt = now;
              const persistToDb =
                becameStreaming ||
                lastDbPersistAt === 0 ||
                now - lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
              if (persistToDb) lastDbPersistAt = now;
              const visibleText = stripIncompleteQuickCommandBlock(
                stripIncompleteFormBlock(
                  stripIncompleteProjectActionBlock(stripIncompleteChoiceBlock(msg.text)),
                ),
              );
              updateAndBroadcast(
                input.cp,
                input.conversationId,
                input.replyMessageId,
                {
                  content: visibleText,
                  metadata: {
                    hostMessageId: String(msg.id),
                    status: "streaming",
                    process: processTracker.snapshot(),
                  },
                },
                { persistToDb },
              );
            }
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
      .find(
        (m) =>
          m.role === "assistant" &&
          (m.runId === null || m.runId === sent.run.id) &&
          m.text.trim().length > 0,
      );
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
        yield* notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
        return;
      }
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: finalText || "Response timed out while waiting for the model.",
        metadata: { status: "failed", error: "timeout", process: finalProcess },
      });
      yield* notifyOutcome({ status: "failed", text: finalText, error: "timeout" });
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
        yield* notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
        return;
      }
      updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
        content: `Model turn ${finalRun.status} without a response.`,
        metadata: {
          status: finalRun.status === "cancelled" ? "cancelled" : "failed",
          error: finalRun.status,
          process: finalProcess,
        },
      });
      yield* notifyOutcome({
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
      yield* notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
      return;
    }

    const hostAssistantMessage = runMessages.at(-1) ?? fallbackAssistant;
    const completion = finalizeBotAssistantCompletion({
      cp: input.cp,
      bot: input.bot,
      conversationId: input.conversationId,
      threadId: String(threadId),
      projectId: input.cp.store.inbox.getConversation(input.conversationId)?.projectId ?? null,
      memoryText:
        finalRun?.status === "completed"
          ? (runMessages.at(-1)?.text ?? lastStreamedText)
          : undefined,
      replyMessageId: input.replyMessageId,
      quickCommandMessageId: input.replyMessageId,
      enrichmentMessageId: hostAssistantMessage?.id
        ? String(hostAssistantMessage.id)
        : input.replyMessageId,
      rawText: finalText,
      managedProjects,
      turnItems: runTurnItems,
      finalProcess,
      existingMetadata: input.cp.store.inbox.getConversationMessage(input.replyMessageId)?.metadata,
      fallbackChoiceCard: input.fallbackOnFailure?.metadata?.choiceCard,
    });
    updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
      content: completion.finalContent,
      metadata: completion.completionMetadata,
    });
    const lastAssistantText =
      runMessages.at(-1)?.text ?? (lastStreamedText || fallbackAssistant?.text || "");
    const hasInteractiveCard = Boolean(
      completion.completionMetadata.choiceCard ||
      completion.completionMetadata.projectAction ||
      completion.completionMetadata.quickCommandProposal ||
      completion.completionMetadata.proposedPlanMarkdown,
    );
    const finalMessageText =
      runMessages.length > 1
        ? lastAssistantText
        : hasInteractiveCard && !completion.finalContent.trim()
          ? lastAssistantText
          : completion.finalContent;
    const runFailedOrInterrupted =
      finalRun?.status === "failed" || finalRun?.status === "interrupted";
    const runCancelled = finalRun?.status === "cancelled";
    yield* notifyOutcome(
      runCancelled
        ? {
            status: "cancelled",
            text: completion.finalContent,
            finalMessageText,
            hasInteractiveCard,
            error: "cancelled",
          }
        : runFailedOrInterrupted
          ? {
              status: "failed",
              text: completion.finalContent,
              finalMessageText,
              hasInteractiveCard,
              error: finalRun.status,
            }
          : {
              status: "completed",
              text: completion.finalContent,
              finalMessageText,
              hasInteractiveCard,
            },
    );
  }).pipe(
    Effect.catch((cause) =>
      Effect.gen(function* () {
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
          yield* notifyOutcome({ status: "completed", text: input.fallbackOnFailure.content });
          return;
        }
        const message = formatErrorMessage(cause);
        updateAndBroadcast(input.cp, input.conversationId, input.replyMessageId, {
          content: message,
          metadata: { status: "failed", error: message, process: finalProcess },
        });
        yield* notifyOutcome({ status: "failed", text: "", error: message });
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
    if (existing.metadata?.status === "queued" && runId) {
      yield* threadsOpt.value
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`botvis:cancel-queued:${input.messageId}:${Date.now()}`),
          threadId,
          runId,
        })
        .pipe(Effect.ignore);
    } else {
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
  if (active?.onComplete) {
    yield* active.onComplete({ status: "cancelled", text: "", error: "cancelled_by_user" });
  } else if (existing.taskId) {
    patchTaskMetadata(input.cp, existing.taskId, { error: "cancelled_by_user" });
    const cancelledTask = safeTransitionTaskStatus(
      input.cp,
      existing.taskId,
      "cancelled",
      "Session cancelled",
    );
    if (cancelledTask?.parentTaskId) {
      syncParentPortfolioTaskStatus(input.cp, cancelledTask.parentTaskId);
    }
  }

  return input.cp.store.inbox.getConversationMessage(input.messageId);
});

interface RunLike {
  readonly id: RunId;
  readonly status: string;
  readonly restartContinuationOfRunId?: RunId | undefined;
}

interface ThreadRecordsLike {
  readonly messages: ReadonlyArray<{
    readonly id?: string;
    readonly role: string;
    readonly runId: RunId | null;
    readonly text: string;
  }>;
  readonly runs: ReadonlyArray<RunLike>;
  readonly turnItems?:
    | ReadonlyArray<Parameters<BotChatProcessTracker["upsertTurnItem"]>[0]>
    | undefined;
}

function resolveContinuationRunChain<R extends RunLike>(
  runs: ReadonlyArray<R>,
  rawRunId: string | null,
): {
  readonly rootRun: R | null;
  readonly latestRun: R | null;
  readonly chainRunIds: ReadonlySet<string>;
} {
  const rootRun = rawRunId
    ? (runs.find((r) => String(r.id) === rawRunId) ?? null)
    : (runs.at(-1) ?? null);
  if (!rootRun) {
    return { rootRun: null, latestRun: null, chainRunIds: new Set() };
  }

  const chainRunIds = new Set<string>([String(rootRun.id)]);
  let current = rootRun;
  for (let hops = 0; hops < runs.length; hops += 1) {
    const next = runs.find(
      (candidate) =>
        candidate.restartContinuationOfRunId === current.id &&
        !chainRunIds.has(String(candidate.id)),
    );
    if (!next) break;
    chainRunIds.add(String(next.id));
    current = next;
  }

  return { rootRun, latestRun: current, chainRunIds };
}

function applyCompletedRunToConversationMessage(
  cp: BotvisControlPlane,
  msg: ConversationMessage,
  records: ThreadRecordsLike,
  latestRun: RunLike,
  chainRunIds: ReadonlySet<string>,
  completedAt: string,
): boolean {
  const latestRunMessages = records.messages.filter(
    (m) => m.role === "assistant" && m.runId === latestRun.id && m.text.trim().length > 0,
  );
  const chainMessages =
    latestRunMessages.length > 0
      ? latestRunMessages
      : records.messages.filter(
          (m) =>
            m.role === "assistant" &&
            m.runId !== null &&
            chainRunIds.has(String(m.runId)) &&
            m.text.trim().length > 0,
        );
  const finalText = chainMessages
    .map((m) => m.text)
    .join("\n\n")
    .trim();
  if (!finalText) {
    return false;
  }

  const bot = msg.senderId ? cp.store.getBot(msg.senderId) : null;
  const managedProjects = bot
    ? cp.store.resolveBotManagedProjects(bot)
    : cp.store.listProjects().filter((p) => p.status === "active");
  const parsedAction = extractBotProjectAction(finalText, managedProjects);
  const parsedQuickCommand = extractBotQuickCommandProposal(parsedAction.text, {
    defaultScope: "bot",
    defaultBotId: bot?.id ?? null,
    availableProjects: managedProjects,
  });
  const parsedChoice = extractBotChoiceCard(parsedQuickCommand.text);
  const parsedForm = extractBotFormCard(parsedChoice.text);

  const rawProcess =
    msg.metadata?.process && typeof msg.metadata.process === "object"
      ? (msg.metadata.process as { startedAt?: string })
      : null;
  const tracker = new BotChatProcessTracker(rawProcess?.startedAt ?? msg.createdAt);
  const runTurnItems = (records.turnItems ?? []).filter(
    (item) => item.runId === null || chainRunIds.has(String(item.runId)),
  );
  const finalProcess = tracker.finalize(runTurnItems, completedAt, "completed");

  const resolvedProjectAction =
    msg.metadata?.projectAction && typeof msg.metadata.projectAction === "object"
      ? msg.metadata.projectAction
      : parsedAction.projectAction;
  let resolvedQuickCommandProposal =
    msg.metadata?.quickCommandProposal && typeof msg.metadata.quickCommandProposal === "object"
      ? msg.metadata.quickCommandProposal
      : null;
  if (!resolvedQuickCommandProposal && parsedQuickCommand.proposal) {
    const uniqueProjIds = new Set(
      parsedQuickCommand.proposal.items
        .map((item) => item.projectId)
        .filter((v): v is string => Boolean(v)),
    );
    const proposalProjectId = uniqueProjIds.size === 1 ? [...uniqueProjIds][0]! : null;
    const proposalWorkspaceRoot = proposalProjectId
      ? (parsedQuickCommand.proposal.items.find((i) => i.projectId === proposalProjectId)
          ?.workspaceRoot ?? null)
      : null;
    try {
      resolvedQuickCommandProposal = cp.createQuickCommandProposal({
        scope: parsedQuickCommand.proposal.scope,
        botId: bot?.id ?? null,
        conversationId: msg.conversationId,
        threadId: typeof msg.metadata?.threadId === "string" ? msg.metadata.threadId : null,
        projectId: proposalProjectId,
        workspaceRoot: proposalWorkspaceRoot,
        messageId: msg.id,
        reason: parsedQuickCommand.proposal.reason,
        items: parsedQuickCommand.proposal.items,
      });
    } catch {
      // Ignore malformed fallback fence so the text response still completes cleanly.
    }
  }

  const fallbackProposalText =
    parsedQuickCommand.proposal && resolvedQuickCommandProposal
      ? parsedQuickCommand.proposal.reason || "Proposed quick commands"
      : "";

  const proposedPlanMarkdown = extractProposedPlanMarkdown(runTurnItems);
  updateAndBroadcast(cp, msg.conversationId, msg.id, {
    runId: String(latestRun.id),
    content: parsedForm.text || fallbackProposalText || finalText,
    metadata: {
      status: "completed",
      error: null,
      runId: String(latestRun.id),
      process: finalProcess,
      ...(proposedPlanMarkdown ? { proposedPlanMarkdown } : {}),
      ...(parsedChoice.choiceCard ? { choiceCard: parsedChoice.choiceCard } : {}),
      ...(parsedForm.formCard ? { formCard: parsedForm.formCard } : {}),
      ...(resolvedProjectAction
        ? { projectAction: resolvedProjectAction, hostMessageId: chainMessages.at(-1)?.id }
        : {}),
      ...(resolvedQuickCommandProposal
        ? { quickCommandProposal: resolvedQuickCommandProposal }
        : {}),
    },
  });
  return true;
}

const attachToContinuedBotChatRun = Effect.fn("BotvisChatBridge.attachContinuedRun")(function* (
  cp: BotvisControlPlane,
  msg: ConversationMessage,
  threadId: ThreadId,
  continuedRunId: RunId,
  chainRunIds: ReadonlySet<string>,
) {
  if (activeChatTurns.has(msg.id)) return;
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threads = threadsOpt.value;

  const rawProcess =
    msg.metadata?.process && typeof msg.metadata.process === "object"
      ? (msg.metadata.process as { startedAt?: string })
      : null;
  const processTracker = new BotChatProcessTracker(rawProcess?.startedAt ?? msg.createdAt);
  const trackedRunIds = new Set<string>(chainRunIds);
  trackedRunIds.add(String(continuedRunId));

  const activeTurn: ActiveBotChatTurn = {
    conversationId: msg.conversationId,
    replyMessageId: msg.id,
    processTracker,
    fiber: null,
    projectId: ProjectId.make("botvis-chat-project"),
    threadId,
    runId: continuedRunId,
    cancelled: false,
  };
  activeChatTurns.set(msg.id, activeTurn);

  updateAndBroadcast(cp, msg.conversationId, msg.id, {
    runId: String(continuedRunId),
    metadata: {
      status: "streaming",
      error: null,
      threadId: String(threadId),
      runId: String(continuedRunId),
      process: processTracker.snapshot(),
    },
  });

  const followInBackground = Effect.gen(function* () {
    let lastStreamedText = "";
    let lastProcessBroadcastAt = 0;
    let lastDbPersistAt = 0;

    const streamWatcher =
      typeof threads.streamDomainEvents !== "undefined"
        ? yield* threads.streamDomainEvents.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.threadId !== threadId) return;

                if (event.type === "run.created" || event.type === "run.updated") {
                  const run = event.payload;
                  if (
                    run.restartContinuationOfRunId !== undefined &&
                    trackedRunIds.has(String(run.restartContinuationOfRunId))
                  ) {
                    trackedRunIds.add(String(run.id));
                    activeTurn.runId = run.id;
                  }
                  return;
                }

                if (event.type === "turn-item.updated") {
                  const item = event.payload;
                  if (item.runId !== null && !trackedRunIds.has(String(item.runId))) return;
                  const result = processTracker.upsertTurnItem(item);
                  if (!result.changed) return;
                  const now = Date.now();
                  if (
                    result.structural ||
                    now - lastProcessBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS
                  ) {
                    lastProcessBroadcastAt = now;
                    const persistToDb =
                      lastDbPersistAt === 0 ||
                      now - lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
                    if (persistToDb) lastDbPersistAt = now;
                    updateAndBroadcast(
                      cp,
                      msg.conversationId,
                      msg.id,
                      {
                        metadata: {
                          status: "streaming",
                          process: processTracker.snapshot(),
                        },
                      },
                      { persistToDb },
                    );
                  }
                  return;
                }

                if (event.type !== "message.updated") return;
                const updated = event.payload;
                if (updated.role !== "assistant") return;
                if (updated.runId !== null && !trackedRunIds.has(String(updated.runId))) return;
                if (updated.text && updated.text !== lastStreamedText) {
                  lastStreamedText = updated.text;
                  const now = Date.now();
                  if (now - lastProcessBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS) {
                    lastProcessBroadcastAt = now;
                    const persistToDb =
                      lastDbPersistAt === 0 ||
                      now - lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
                    if (persistToDb) lastDbPersistAt = now;
                    const visibleText = stripIncompleteQuickCommandBlock(
                      stripIncompleteFormBlock(
                        stripIncompleteProjectActionBlock(stripIncompleteChoiceBlock(updated.text)),
                      ),
                    );
                    updateAndBroadcast(
                      cp,
                      msg.conversationId,
                      msg.id,
                      {
                        content: visibleText,
                        metadata: {
                          hostMessageId: String(updated.id),
                          status: "streaming",
                          process: processTracker.snapshot(),
                        },
                      },
                      { persistToDb },
                    );
                  }
                }
              }),
            ),
            Effect.ignore,
            Effect.forkDetach,
          )
        : null;

    yield* threads
      .waitForThread({
        projectId: ProjectId.make("botvis-chat-project"),
        threadId,
        runId: continuedRunId,
        timeoutMs: BOTVIS_CHAT_TURN_TIMEOUT_MS,
      })
      .pipe(Effect.ensuring(streamWatcher ? Fiber.interrupt(streamWatcher) : Effect.void));

    if (activeTurn.cancelled) return;

    const records = yield* threads
      .getThreadRecords(threadId, ["messages", "runs", "turnItems"])
      .pipe(Effect.orElseSucceed(() => null));
    const completedAt = new Date().toISOString();

    if (records) {
      const originRunId =
        msg.runId ??
        (typeof msg.metadata?.runId === "string" ? msg.metadata.runId : String(continuedRunId));
      const { latestRun, chainRunIds: finalChainIds } = resolveContinuationRunChain(
        records.runs,
        originRunId,
      );
      if (
        latestRun &&
        latestRun.status === "completed" &&
        applyCompletedRunToConversationMessage(
          cp,
          msg,
          records,
          latestRun,
          finalChainIds,
          completedAt,
        )
      ) {
        if (msg.taskId) {
          yield* reconcileBotvisTaskStatus(cp, msg.taskId).pipe(Effect.ignore);
        }
        return;
      }

      if (latestRun && !isActiveRun(latestRun as never)) {
        const finalProcess = processTracker.finalize(
          (records.turnItems ?? []).filter(
            (item) => item.runId === null || finalChainIds.has(String(item.runId)),
          ),
          completedAt,
          latestRun.status === "cancelled" ? "cancelled" : "failed",
        );
        updateAndBroadcast(cp, msg.conversationId, msg.id, {
          runId: String(latestRun.id),
          metadata: {
            status: "failed",
            error: latestRun.status === "cancelled" ? "interrupted_by_restart" : latestRun.status,
            runId: String(latestRun.id),
            process: finalProcess,
          },
        });
        if (msg.taskId) {
          yield* reconcileBotvisTaskStatus(cp, msg.taskId).pipe(Effect.ignore);
        }
      }
    }
  }).pipe(
    Effect.ignore,
    Effect.ensuring(
      Effect.sync(() => {
        if (activeChatTurns.get(msg.id) === activeTurn) {
          activeChatTurns.delete(msg.id);
        }
      }),
    ),
  );

  yield* Effect.forkDetach(followInBackground);
});

export const watchBotvisRestartContinuations = Effect.fn(
  "BotvisChatBridge.watchRestartContinuations",
)(function* (cp: BotvisControlPlane) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threads = threadsOpt.value;
  if (!threads.streamDomainEvents) return;

  yield* threads.streamDomainEvents.pipe(
    Stream.filter(
      (event) =>
        (event.type === "run.created" || event.type === "run.updated") &&
        event.payload.restartContinuationOfRunId !== undefined,
    ),
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        if (event.type !== "run.created" && event.type !== "run.updated") return;
        const run = event.payload;
        if (run.restartContinuationOfRunId === undefined) return;
        const candidates = cp.store.inbox.listRecoverableMessagesForThread(
          String(event.threadId),
          20,
        );
        if (candidates.length === 0) return;

        const records = yield* threads
          .getThreadRecords(event.threadId, ["messages", "runs", "turnItems"])
          .pipe(Effect.orElseSucceed(() => null));
        if (!records) return;

        const completedAt = new Date().toISOString();
        for (const msg of candidates) {
          if (activeChatTurns.has(msg.id)) continue;
          const rawRunId =
            msg.runId ?? (typeof msg.metadata?.runId === "string" ? msg.metadata.runId : null);
          const { latestRun, chainRunIds } = resolveContinuationRunChain(records.runs, rawRunId);
          if (!latestRun || !chainRunIds.has(String(run.id))) continue;

          if (latestRun.status === "completed") {
            if (
              applyCompletedRunToConversationMessage(
                cp,
                msg,
                records,
                latestRun,
                chainRunIds,
                completedAt,
              ) &&
              msg.taskId
            ) {
              yield* reconcileBotvisTaskStatus(cp, msg.taskId).pipe(Effect.ignore);
            }
            continue;
          }

          if (isActiveRun(latestRun as never)) {
            yield* attachToContinuedBotChatRun(cp, msg, event.threadId, latestRun.id, chainRunIds);
          }
        }
      }).pipe(Effect.ignore),
    ),
    Effect.ignore,
  );
});

export const reconcileStaleBotvisChatMessages = Effect.fn("BotvisChatBridge.reconcileStale")(
  function* (cp: BotvisControlPlane) {
    const stale = cp.store.inbox.listInFlightConversationMessages(200);
    const staleIds = new Set(stale.map((msg) => msg.id));
    const previouslyInterrupted = cp.store.inbox
      .listRestartInterruptedConversationMessages(100)
      .filter((msg) => !staleIds.has(msg.id));

    if (stale.length === 0 && previouslyInterrupted.length === 0) {
      return { recovered: 0, failed: 0 };
    }

    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const completedAt = new Date().toISOString();
    let recovered = 0;
    let failed = 0;

    const candidates = [
      ...stale.map((msg) => ({ msg, wasInFlight: true })),
      ...previouslyInterrupted.map((msg) => ({ msg, wasInFlight: false })),
    ];

    for (const { msg, wasInFlight } of candidates) {
      if (activeChatTurns.has(msg.id)) continue;

      const rawThreadId =
        typeof msg.metadata?.threadId === "string" && msg.metadata.threadId.trim().length > 0
          ? msg.metadata.threadId
          : botConversationThreadId(msg.conversationId);
      const rawRunId =
        msg.runId ?? (typeof msg.metadata?.runId === "string" ? msg.metadata.runId : null);

      let didRecover = false;
      if (Option.isSome(threadsOpt) && rawThreadId) {
        const threadId = ThreadId.make(rawThreadId);
        const records = yield* threadsOpt.value
          .getThreadRecords(threadId, ["messages", "runs", "turnItems"])
          .pipe(Effect.orElseSucceed(() => null));

        if (records) {
          const { latestRun, chainRunIds } = resolveContinuationRunChain(records.runs, rawRunId);

          if (latestRun && latestRun.status === "completed") {
            if (
              applyCompletedRunToConversationMessage(
                cp,
                msg,
                records,
                latestRun,
                chainRunIds,
                completedAt,
              )
            ) {
              recovered += 1;
              didRecover = true;
            }
          } else if (
            latestRun &&
            latestRun.restartContinuationOfRunId !== undefined &&
            isActiveRun(latestRun as never)
          ) {
            yield* attachToContinuedBotChatRun(cp, msg, threadId, latestRun.id, chainRunIds);
            didRecover = true;
          }
        }
      }

      if (!didRecover && wasInFlight) {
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

    const affectedTaskIds = new Set<string>();
    for (const msg of stale) {
      if (msg.taskId) affectedTaskIds.add(msg.taskId);
    }
    for (const msg of previouslyInterrupted) {
      if (msg.taskId) affectedTaskIds.add(msg.taskId);
    }
    for (const activeTask of cp.store.inbox.listTasks({ status: "in_progress", limit: 200 })) {
      affectedTaskIds.add(activeTask.id);
    }
    for (const queuedTask of cp.store.inbox.listTasks({ status: "queued", limit: 200 })) {
      affectedTaskIds.add(queuedTask.id);
    }
    for (const taskId of affectedTaskIds) {
      yield* reconcileBotvisTaskStatus(cp, taskId).pipe(Effect.ignore);
    }

    return { recovered, failed };
  },
);

const IN_FLIGHT_CHAT_STATUSES = new Set(["pending", "streaming", "thinking"]);

const ACTIVE_HOST_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

function hasActiveOrchestratorRun(cp: BotvisControlPlane, taskId: string): boolean {
  return cp.orchestrator
    .listRuns({ taskId })
    .some((r) => r.status === "running" || r.status === "queued" || r.status === "paused");
}

function extractScheduleOccurrenceIdFromConversationId(conversationId: string): string | null {
  if (!conversationId.startsWith(`${SCHEDULE_CHILD_CONVERSATION_PREFIX}occ_`)) return null;
  const occId = conversationId.slice(`${SCHEDULE_CHILD_CONVERSATION_PREFIX}occ_`.length).trim();
  return occId.length > 0 ? occId : null;
}

function extractScheduleTaskIdFromConversationId(conversationId: string): string | null {
  if (!conversationId.startsWith(SCHEDULE_CHILD_CONVERSATION_PREFIX)) return null;
  const suffix = conversationId.slice(SCHEDULE_CHILD_CONVERSATION_PREFIX.length).trim();
  if (!suffix || suffix.startsWith("occ_")) return null;
  return suffix;
}

function listTasksTargetingConversation(cp: BotvisControlPlane, conversationId: string): Task[] {
  const byId = new Map<string, Task>();
  for (const t of cp.store.inbox.listTasks({ limit: 200 })) {
    const targetConvId =
      typeof t.metadata?.targetConversationId === "string"
        ? t.metadata.targetConversationId.trim()
        : "";
    if (targetConvId === conversationId) {
      byId.set(t.id, t);
    }
  }

  // Schedule child conversations encode the root task (or occurrence) ID directly,
  // so look it up by ID even when the workspace has more than 200 recent tasks.
  const directTaskId = extractScheduleTaskIdFromConversationId(conversationId);
  if (directTaskId && !byId.has(directTaskId)) {
    const directTask = cp.store.inbox.getTask(directTaskId);
    if (directTask) {
      byId.set(directTask.id, directTask);
    }
  } else {
    const directOccId = extractScheduleOccurrenceIdFromConversationId(conversationId);
    if (directOccId) {
      const occ = cp.store.schedules.getScheduleOccurrence(directOccId);
      if (occ?.rootTaskId && !byId.has(occ.rootTaskId)) {
        const directTask = cp.store.inbox.getTask(occ.rootTaskId);
        if (directTask) {
          byId.set(directTask.id, directTask);
        }
      }
    }
  }

  return Array.from(byId.values()).toSorted((a, b) => {
    const byCreated = b.createdAt.localeCompare(a.createdAt);
    if (byCreated !== 0) return byCreated;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function syncStandaloneScheduleOccurrenceForConversation(
  cp: BotvisControlPlane,
  conversationId: string,
  status: "running" | "completed" | "failed",
  error?: string | null,
): ScheduleOccurrence | null {
  const occId = extractScheduleOccurrenceIdFromConversationId(conversationId);
  if (!occId) return null;
  const occ = cp.store.schedules.getScheduleOccurrence(occId);
  if (!occ) return null;
  if (status === "running") {
    if (occ.status !== "failed" && occ.status !== "pending") return null;
  } else if (status === "completed") {
    if (occ.status !== "running" && occ.status !== "failed" && occ.status !== "pending") {
      return null;
    }
  } else if (status === "failed") {
    if (occ.status !== "running" && occ.status !== "pending") return null;
  }
  const updated = cp.store.schedules.updateOccurrenceStatus(
    occ.id,
    status,
    status === "failed" ? (error ?? "failed") : null,
  );
  cp.publishDomainEvent("schedule", updated.scheduleId, "schedule.occurrence_updated", {
    occurrence: updated,
  });
  return updated;
}

export function beginConversationTaskSync(
  cp: BotvisControlPlane,
  conversationId: string,
): { readonly taskId: string | null } {
  const linkedTask = findSyncableTaskForConversation(cp, conversationId);
  if (linkedTask) {
    if (linkedTask.metadata?.error !== undefined && linkedTask.metadata?.error !== null) {
      patchTaskMetadata(cp, linkedTask.id, { error: null });
    }
    if (linkedTask.status !== "in_progress") {
      safeTransitionTaskStatus(cp, linkedTask.id, "in_progress");
    } else {
      syncScheduleOccurrencesForTask(cp, linkedTask);
    }
    if (linkedTask.parentTaskId) {
      syncParentPortfolioTaskStatus(cp, linkedTask.parentTaskId);
    }
    return { taskId: linkedTask.id };
  }
  syncStandaloneScheduleOccurrenceForConversation(cp, conversationId, "running");
  return { taskId: null };
}

export function finishConversationTaskSync(
  cp: BotvisControlPlane,
  conversationId: string,
  taskId: string | null,
  outcome: BotvisChatTurnOutcome,
): void {
  const targetTaskId = taskId ?? findSyncableTaskForConversation(cp, conversationId)?.id ?? null;
  if (outcome.status === "completed") {
    if (targetTaskId) {
      reconcileTaskFromSingleSession(
        cp,
        targetTaskId,
        "done",
        "Completed via Bot conversation",
        outcome.text,
      );
      return;
    }
    syncStandaloneScheduleOccurrenceForConversation(cp, conversationId, "completed");
    return;
  }
  const terminalStatus = outcome.status === "cancelled" ? "cancelled" : "failed";
  const errMsg = outcome.error ?? outcome.status;
  if (targetTaskId) {
    reconcileTaskFromSingleSession(
      cp,
      targetTaskId,
      terminalStatus,
      `Session ${outcome.status}`,
      outcome.text,
      errMsg,
    );
    return;
  }
  syncStandaloneScheduleOccurrenceForConversation(cp, conversationId, "failed", errMsg);
}

function findSyncableTaskForConversation(
  cp: BotvisControlPlane,
  conversationId: string,
): Task | null {
  const targeting = listTasksTargetingConversation(cp, conversationId);
  if (targeting.length === 0) return null;

  const active = targeting.find(
    (t) =>
      (t.status === "in_progress" || t.status === "queued") && !hasActiveOrchestratorRun(cp, t.id),
  );
  if (active) return active;

  const latest = targeting[0];
  if (
    latest &&
    (latest.status === "failed" || latest.status === "cancelled") &&
    !hasActiveOrchestratorRun(cp, latest.id)
  ) {
    return latest;
  }
  return null;
}

function reconcileTaskFromSingleSession(
  cp: BotvisControlPlane,
  taskId: string,
  targetStatus: "done" | "failed" | "cancelled",
  reason: string,
  summary?: string,
  error?: string,
  extraMeta?: Record<string, unknown>,
): Task | null {
  const patch: Record<string, unknown> = { ...extraMeta };
  if (summary && summary.trim().length > 0) {
    patch.resultSummary = summary.trim().slice(0, 240);
  }
  if (targetStatus === "done") {
    patch.error = null;
  } else if (error) {
    patch.error = error;
  }
  if (Object.keys(patch).length > 0) {
    patchTaskMetadata(cp, taskId, patch);
  }
  const updated = safeTransitionTaskStatus(cp, taskId, targetStatus, reason);
  if (updated?.parentTaskId) {
    syncParentPortfolioTaskStatus(cp, updated.parentTaskId);
  }
  return updated;
}

/**
 * Checks whether an active (`in_progress` / `queued`) or retryable (`failed` / `cancelled`)
 * task's underlying conversation or host thread has reached a newer state, and reconciles
 * the task status if a completion/failure callback was missed or the user manually retried
 * inside the dispatched session.
 */
export const reconcileBotvisTaskStatus = Effect.fn("BotvisChatBridge.reconcileTaskStatus")(
  function* (cp: BotvisControlPlane, taskId: string) {
    const task = cp.store.inbox.getTask(taskId);
    if (!task) {
      return { reconciled: false, task: null as Task | null };
    }
    if (task.status === "done") {
      if (task.scheduleId) {
        syncScheduleOccurrencesForTask(cp, task);
      }
      return { reconciled: false, task };
    }
    if (
      task.status !== "in_progress" &&
      task.status !== "queued" &&
      task.status !== "failed" &&
      task.status !== "cancelled"
    ) {
      return { reconciled: false, task };
    }

    // Do not override tasks with an actively managed orchestrator run.
    if (hasActiveOrchestratorRun(cp, taskId)) {
      return { reconciled: false, task };
    }

    // 1. Portfolio parent tasks reconcile via their child tasks.
    const children = cp.store.inbox.listTasks({ parentTaskId: task.id, limit: 200 });
    if (children.length > 0) {
      for (const child of children) {
        if (
          child.status === "in_progress" ||
          child.status === "queued" ||
          child.status === "failed" ||
          child.status === "cancelled"
        ) {
          yield* reconcileSingleTaskSession(cp, child);
        }
      }
      syncParentPortfolioTaskStatus(cp, task.id);
      const refreshed = cp.store.inbox.getTask(task.id);
      return { reconciled: refreshed?.status !== task.status, task: refreshed };
    }

    return yield* reconcileSingleTaskSession(cp, task);
  },
);

const reconcileSingleTaskSession = Effect.fn("BotvisChatBridge.reconcileSingleTask")(function* (
  cp: BotvisControlPlane,
  task: Task,
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const isTerminalRetryable = task.status === "failed" || task.status === "cancelled";
  const targetConversationId =
    typeof task.metadata?.targetConversationId === "string" &&
    task.metadata.targetConversationId.trim().length > 0
      ? task.metadata.targetConversationId.trim()
      : task.scheduleId
        ? buildScheduleChildConversationId(task.id)
        : null;

  // Case A: Task executed inside a spawned Bot conversation (`targetConversationId`).
  if (targetConversationId) {
    const messages = cp.store.inbox.listConversationMessages(targetConversationId, 200);
    const botMessages = messages.filter((m) => m.senderType !== "user");
    const taskReply =
      [...botMessages].reverse().find((m) => m.taskId === task.id) ?? botMessages.at(-1) ?? null;

    if (isTerminalRetryable) {
      // Only reconcile a failed/cancelled task when it is still the latest task targeting this conversation.
      if (listTasksTargetingConversation(cp, targetConversationId)[0]?.id !== task.id) {
        return { reconciled: false, task };
      }

      const taskUpdatedMs = Date.parse(task.updatedAt);
      const newerCompletedMsg = [...botMessages].reverse().find((m) => {
        if (m.id === taskReply?.id && m.metadata?.status === "failed") return false;
        const rawStatus = typeof m.metadata?.status === "string" ? m.metadata.status : null;
        if (rawStatus === "failed" || rawStatus === "cancelled") return false;
        if (rawStatus && IN_FLIGHT_CHAT_STATUSES.has(rawStatus)) return false;
        const msgTimeMs = Date.parse(m.createdAt);
        const isAfterTask =
          Number.isFinite(msgTimeMs) && Number.isFinite(taskUpdatedMs) && msgTimeMs > taskUpdatedMs;
        if (!isAfterTask) return false;
        return rawStatus === "completed" || (m.content ?? "").trim().length > 0;
      });

      if (newerCompletedMsg) {
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          "done",
          "Reconciled from manually retried session",
          (newerCompletedMsg.content ?? "").trim(),
          undefined,
          typeof newerCompletedMsg.runId === "string" && newerCompletedMsg.runId
            ? { runId: newerCompletedMsg.runId }
            : undefined,
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }

      const rawThreadId =
        typeof taskReply?.metadata?.threadId === "string"
          ? taskReply.metadata.threadId
          : typeof task.metadata?.threadId === "string"
            ? task.metadata.threadId
            : botConversationThreadId(targetConversationId);
      const prevRunId =
        taskReply?.runId ??
        (typeof taskReply?.metadata?.runId === "string" ? taskReply.metadata.runId : null) ??
        (typeof task.metadata?.runId === "string" ? task.metadata.runId : null);

      if (Option.isSome(threadsOpt) && rawThreadId) {
        const records = yield* threadsOpt.value
          .getThreadRecords(ThreadId.make(rawThreadId), ["messages", "runs"])
          .pipe(Effect.orElseSucceed(() => null));
        const latestRun = records?.runs.at(-1) ?? null;
        if (records && latestRun) {
          const prevIdx = prevRunId
            ? records.runs.findIndex((r) => String(r.id) === prevRunId)
            : -1;
          const isNewerRun = prevRunId
            ? String(latestRun.id) !== prevRunId &&
              (prevIdx < 0 || records.runs.length - 1 > prevIdx)
            : true;
          const isRestartInterrupted =
            task.status === "failed" &&
            (task.metadata?.error === "interrupted_by_restart" ||
              taskReply?.metadata?.error === "interrupted_by_restart");
          const isSameRunRecovered = Boolean(
            isRestartInterrupted && prevRunId && String(latestRun.id) === prevRunId,
          );
          if ((isNewerRun || isSameRunRecovered) && latestRun.status === "completed") {
            const runMessages = records.messages.filter(
              (m) => m.role === "assistant" && m.runId === latestRun.id && m.text.trim().length > 0,
            );
            const finalText = runMessages
              .map((m) => m.text)
              .join("\n\n")
              .trim();
            if (
              isSameRunRecovered &&
              taskReply &&
              taskReply.metadata?.error === "interrupted_by_restart"
            ) {
              updateAndBroadcast(cp, targetConversationId, taskReply.id, {
                ...(finalText ? { content: finalText } : {}),
                runId: String(latestRun.id),
                metadata: {
                  status: "completed",
                  error: null,
                  runId: String(latestRun.id),
                },
              });
            }
            const updated = reconcileTaskFromSingleSession(
              cp,
              task.id,
              "done",
              isSameRunRecovered
                ? "Reconciled from recovered host thread"
                : "Reconciled from manually retried host thread",
              finalText,
              undefined,
              { threadId: rawThreadId, runId: String(latestRun.id) },
            );
            return { reconciled: updated?.status !== task.status, task: updated };
          }
          if (
            (isNewerRun || isSameRunRecovered) &&
            ACTIVE_HOST_RUN_STATUSES.has(latestRun.status)
          ) {
            if (
              isSameRunRecovered &&
              taskReply &&
              taskReply.metadata?.error === "interrupted_by_restart"
            ) {
              updateAndBroadcast(cp, targetConversationId, taskReply.id, {
                runId: String(latestRun.id),
                metadata: {
                  status: "streaming",
                  error: null,
                  runId: String(latestRun.id),
                },
              });
            }
            patchTaskMetadata(cp, task.id, {
              threadId: rawThreadId,
              runId: String(latestRun.id),
              error: null,
            });
            const updated = safeTransitionTaskStatus(cp, task.id, "in_progress");
            if (updated?.parentTaskId) {
              syncParentPortfolioTaskStatus(cp, updated.parentTaskId);
            }
            return { reconciled: updated?.status !== task.status, task: updated };
          }
        }
      }

      return { reconciled: false, task };
    }

    if (taskReply) {
      if (activeChatTurns.has(taskReply.id)) {
        return { reconciled: false, task };
      }

      const rawStatus =
        typeof taskReply.metadata?.status === "string" ? taskReply.metadata.status : null;
      const contentText = (taskReply.content ?? "").trim();

      if (
        rawStatus === "completed" ||
        (rawStatus !== "failed" &&
          rawStatus !== "cancelled" &&
          (!rawStatus || !IN_FLIGHT_CHAT_STATUSES.has(rawStatus)) &&
          contentText.length > 0)
      ) {
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          "done",
          "Reconciled from completed session",
          contentText,
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }

      if (rawStatus === "cancelled") {
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          "cancelled",
          "Reconciled from cancelled session",
          contentText,
          typeof taskReply.metadata?.error === "string" ? taskReply.metadata.error : "cancelled",
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }

      if (rawStatus === "failed") {
        const errorText =
          typeof taskReply.metadata?.error === "string" ? taskReply.metadata.error : "failed";
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          "failed",
          `Reconciled from failed session (${errorText})`,
          contentText,
          errorText,
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }

      // Reply is still marked in-flight in DB, but not in activeChatTurns.
      // Check the underlying host thread if available.
      const rawThreadId =
        typeof taskReply.metadata?.threadId === "string"
          ? taskReply.metadata.threadId
          : typeof task.metadata?.threadId === "string"
            ? task.metadata.threadId
            : botConversationThreadId(targetConversationId);
      const rawRunId =
        taskReply.runId ??
        (typeof taskReply.metadata?.runId === "string" ? taskReply.metadata.runId : null);

      if (Option.isSome(threadsOpt) && rawThreadId) {
        const records = yield* threadsOpt.value
          .getThreadRecords(ThreadId.make(rawThreadId), ["messages", "runs", "turnItems"])
          .pipe(Effect.orElseSucceed(() => null));

        if (records) {
          const matchingRun = rawRunId
            ? (records.runs.find((r) => String(r.id) === rawRunId) ?? null)
            : (records.runs.at(-1) ?? null);

          if (matchingRun && matchingRun.status === "completed") {
            const runMessages = records.messages.filter(
              (m) =>
                m.role === "assistant" &&
                (rawRunId ? String(m.runId) === rawRunId : m.runId === matchingRun.id) &&
                m.text.trim().length > 0,
            );
            const finalText = runMessages
              .map((m) => m.text)
              .join("\n\n")
              .trim();
            const completedAt = new Date().toISOString();
            const finalProcess = finalizeExistingProcessMetadata(
              taskReply.metadata?.process,
              taskReply.createdAt,
              completedAt,
              "completed",
            );
            updateAndBroadcast(cp, targetConversationId, taskReply.id, {
              ...(finalText ? { content: finalText } : {}),
              metadata: {
                status: "completed",
                error: null,
                process: finalProcess,
              },
            });
            const updated = reconcileTaskFromSingleSession(
              cp,
              task.id,
              "done",
              "Reconciled from completed host thread",
              finalText || contentText,
            );
            return { reconciled: updated?.status !== task.status, task: updated };
          }

          if (
            matchingRun &&
            (matchingRun.status === "failed" ||
              matchingRun.status === "cancelled" ||
              matchingRun.status === "interrupted")
          ) {
            const completedAt = new Date().toISOString();
            const terminalStatus = matchingRun.status === "cancelled" ? "cancelled" : "failed";
            const finalProcess = finalizeExistingProcessMetadata(
              taskReply.metadata?.process,
              taskReply.createdAt,
              completedAt,
              terminalStatus,
            );
            updateAndBroadcast(cp, targetConversationId, taskReply.id, {
              metadata: {
                status: terminalStatus,
                error: matchingRun.status,
                process: finalProcess,
              },
            });
            const updated = reconcileTaskFromSingleSession(
              cp,
              task.id,
              terminalStatus,
              `Reconciled from ${matchingRun.status} host thread`,
              contentText,
              matchingRun.status,
            );
            return { reconciled: updated?.status !== task.status, task: updated };
          }
        }
      }
    }
    return { reconciled: false, task };
  }

  // Case B: Task executed directly in a host thread (`botvis:task:<taskId>`).
  const rawThreadId =
    typeof task.metadata?.threadId === "string" && task.metadata.threadId.trim().length > 0
      ? task.metadata.threadId.trim()
      : null;
  if (Option.isSome(threadsOpt) && rawThreadId) {
    const records = yield* threadsOpt.value
      .getThreadRecords(ThreadId.make(rawThreadId), ["messages", "runs"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records) {
      const rawRunId =
        typeof task.metadata?.runId === "string" && task.metadata.runId.trim().length > 0
          ? task.metadata.runId.trim()
          : null;
      const latestRun = records.runs.at(-1) ?? null;

      if (isTerminalRetryable) {
        const isRestartInterrupted =
          task.status === "failed" && task.metadata?.error === "interrupted_by_restart";
        const isSameRunRecovered = Boolean(
          isRestartInterrupted && rawRunId && latestRun && String(latestRun.id) === rawRunId,
        );
        if (latestRun && (!rawRunId || String(latestRun.id) !== rawRunId || isSameRunRecovered)) {
          if (latestRun.status === "completed") {
            const runMessages = records.messages.filter(
              (m) => m.role === "assistant" && m.runId === latestRun.id && m.text.trim().length > 0,
            );
            const summary = runMessages
              .map((m) => m.text.trim())
              .join("\n")
              .slice(0, 240);
            const updated = reconcileTaskFromSingleSession(
              cp,
              task.id,
              "done",
              isSameRunRecovered
                ? "Reconciled from recovered host thread"
                : "Reconciled from manually retried host thread",
              summary,
              undefined,
              { threadId: rawThreadId, runId: String(latestRun.id) },
            );
            return { reconciled: updated?.status !== task.status, task: updated };
          }
          if (ACTIVE_HOST_RUN_STATUSES.has(latestRun.status)) {
            patchTaskMetadata(cp, task.id, {
              threadId: rawThreadId,
              runId: String(latestRun.id),
              error: null,
            });
            const updated = safeTransitionTaskStatus(cp, task.id, "in_progress");
            if (updated?.parentTaskId) {
              syncParentPortfolioTaskStatus(cp, updated.parentTaskId);
            }
            return { reconciled: updated?.status !== task.status, task: updated };
          }
        }
        return { reconciled: false, task };
      }

      const matchingRun = rawRunId
        ? (records.runs.find((r) => String(r.id) === rawRunId) ?? null)
        : latestRun;

      if (matchingRun && matchingRun.status === "completed") {
        const runMessages = records.messages.filter(
          (m) =>
            m.role === "assistant" &&
            (rawRunId ? String(m.runId) === rawRunId : m.runId === matchingRun.id) &&
            m.text.trim().length > 0,
        );
        const summary = runMessages
          .map((m) => m.text.trim())
          .join("\n")
          .slice(0, 240);
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          "done",
          "Reconciled from completed host thread",
          summary,
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }

      if (
        matchingRun &&
        (matchingRun.status === "failed" ||
          matchingRun.status === "cancelled" ||
          matchingRun.status === "interrupted")
      ) {
        const targetStatus = matchingRun.status === "cancelled" ? "cancelled" : "failed";
        const updated = reconcileTaskFromSingleSession(
          cp,
          task.id,
          targetStatus,
          `Reconciled from ${matchingRun.status} host thread`,
          undefined,
          matchingRun.status,
        );
        return { reconciled: updated?.status !== task.status, task: updated };
      }
    }
  }

  return { reconciled: false, task };
});

/**
 * Reconciles any active tasks linked to a conversation (either as its target execution
 * conversation or spawned from it) when the user views that conversation.
 */
export const reconcileBotvisTasksForConversation = Effect.fn(
  "BotvisChatBridge.reconcileTasksForConversation",
)(function* (cp: BotvisControlPlane, conversationId: string, reconciledIds?: Set<string>) {
  const candidates =
    typeof cp.store.inbox.listReconcilableTasksForConversation === "function"
      ? cp.store.inbox.listReconcilableTasksForConversation(conversationId)
      : [
          ...cp.store.inbox.listTasks({ status: "in_progress", limit: 200 }),
          ...cp.store.inbox.listTasks({ status: "queued", limit: 200 }),
          ...cp.store.inbox.listTasks({ status: "failed", limit: 200 }),
          ...cp.store.inbox.listTasks({ status: "cancelled", limit: 200 }),
        ].filter(
          (t) =>
            t.sourceConversationId === conversationId ||
            t.metadata?.targetConversationId === conversationId,
        );
  let reconciledCount = 0;
  for (const candidate of candidates) {
    reconciledIds?.add(candidate.id);
    const res = yield* reconcileBotvisTaskStatus(cp, candidate.id).pipe(
      Effect.orElseSucceed(() => ({ reconciled: false, task: null })),
    );
    if (res.reconciled) reconciledCount += 1;
  }
  return reconciledCount;
});

/**
 * Stops any active chat turn or host thread associated with a task that was cancelled.
 */
export const cancelBotvisTaskSession = Effect.fn("BotvisChatBridge.cancelTaskSession")(function* (
  cp: BotvisControlPlane,
  taskId: string,
) {
  const task = cp.store.inbox.getTask(taskId);
  if (!task) return;

  const targetConversationId =
    typeof task.metadata?.targetConversationId === "string" &&
    task.metadata.targetConversationId.trim().length > 0
      ? task.metadata.targetConversationId.trim()
      : task.scheduleId
        ? buildScheduleChildConversationId(task.id)
        : null;

  if (targetConversationId) {
    const messages = cp.store.inbox.listConversationMessages(targetConversationId, 200);
    const inFlightReplies = messages.filter(
      (m) =>
        m.senderType !== "user" &&
        m.taskId === taskId &&
        (activeChatTurns.has(m.id) ||
          (typeof m.metadata?.status === "string" &&
            IN_FLIGHT_CHAT_STATUSES.has(m.metadata.status))),
    );
    for (const reply of inFlightReplies) {
      yield* cancelBotvisChatTurn({
        cp,
        conversationId: targetConversationId,
        messageId: reply.id,
      }).pipe(Effect.ignore);
    }
    return;
  }

  const rawThreadId =
    typeof task.metadata?.threadId === "string" && task.metadata.threadId.trim().length > 0
      ? task.metadata.threadId.trim()
      : null;
  const rawProjectId =
    typeof task.metadata?.hostProjectId === "string" &&
    task.metadata.hostProjectId.trim().length > 0
      ? task.metadata.hostProjectId.trim()
      : null;
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isSome(threadsOpt) && rawThreadId && rawProjectId) {
    const rawRunId =
      typeof task.metadata?.runId === "string" && task.metadata.runId.trim().length > 0
        ? RunId.make(task.metadata.runId.trim())
        : undefined;
    yield* threadsOpt.value
      .interruptThread({
        projectId: ProjectId.make(rawProjectId),
        commandId: CommandId.make(`botvis:task-cancel:${taskId}:${Date.now()}`),
        threadId: ThreadId.make(rawThreadId),
        ...(rawRunId ? { runId: rawRunId } : {}),
        reason: "Task abandoned by user",
      })
      .pipe(Effect.ignore);
  }
});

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
    typeof existing.metadata?.retryCount === "number" &&
    Number.isFinite(existing.metadata.retryCount)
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
      quickCommandProposal: null,
    },
  });

  const rawReferencedProjectIds = Array.isArray(existing.metadata?.referencedProjectIds)
    ? existing.metadata.referencedProjectIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
    : [];
  const hintProjects =
    rawReferencedProjectIds.length > 0
      ? input.cp.store.listProjects().filter((p) => rawReferencedProjectIds.includes(p.id))
      : undefined;

  const syncState = beginConversationTaskSync(input.cp, input.conversationId);
  const launched = yield* launchBotvisChatTurn({
    cp: input.cp,
    conversationId: input.conversationId,
    replyMessageId: input.messageId,
    bot,
    userContent,
    executorSpec,
    ...(hintProjects && hintProjects.length > 0 ? { hintProjects } : {}),
    attempt: nextRetryCount + 1,
    onComplete: (outcome) => {
      finishConversationTaskSync(input.cp, input.conversationId, syncState.taskId, outcome);
    },
  });

  if (!launched) {
    updateAndBroadcast(input.cp, input.conversationId, input.messageId, {
      content: "Host chat runtime is not available.",
      metadata: { status: "failed", error: "no_host_runtime" },
    });
    finishConversationTaskSync(input.cp, input.conversationId, syncState.taskId, {
      status: "failed",
      text: "",
      error: "no_host_runtime",
    });
  }

  return input.cp.store.inbox.getConversationMessage(input.messageId);
});

export function patchTaskMetadata(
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

const INACTIVE_SCHEDULE_ERROR = "Previous occurrence had no active execution and was cleared";
const activeScheduleTaskIds = new Set<string>();

function isBotvisScheduleTaskLive(taskId: string): boolean {
  return activeScheduleTaskIds.has(taskId);
}

function findOccurrenceForScheduleTask(
  cp: BotvisControlPlane,
  task: Task,
): ScheduleOccurrence | null {
  if (task.occurrenceId) {
    const direct = cp.store.schedules.getScheduleOccurrence(task.occurrenceId);
    if (direct && (!direct.rootTaskId || direct.rootTaskId === task.id)) {
      return direct;
    }
  }
  if (!task.scheduleId) return null;
  return (
    cp.store.schedules
      .listScheduleOccurrences(task.scheduleId, 50)
      .find((occ) => occ.rootTaskId === task.id) ?? null
  );
}

function syncScheduleOccurrencesForTask(cp: BotvisControlPlane, task: Task): void {
  if (!task.scheduleId) return;

  if (task.status === "in_progress") {
    const occurrence = findOccurrenceForScheduleTask(cp, task);
    if (occurrence && (occurrence.status === "failed" || occurrence.status === "pending")) {
      const updated = cp.store.schedules.updateOccurrenceStatus(occurrence.id, "running", null);
      cp.publishDomainEvent("schedule", updated.scheduleId, "schedule.occurrence_updated", {
        occurrence: updated,
      });
    }
    return;
  }

  if (task.status !== "done" && task.status !== "failed" && task.status !== "cancelled") return;
  activeScheduleTaskIds.delete(task.id);
  const reconciled = cp.store.schedules.reconcileActiveOccurrences(task.scheduleId);
  const reconciledIds = new Set(reconciled.map((occ) => occ.id));

  const occurrence = findOccurrenceForScheduleTask(cp, task);
  if (occurrence && !reconciledIds.has(occurrence.id)) {
    if (task.status === "done" && occurrence.status !== "completed") {
      reconciled.push(cp.store.schedules.updateOccurrenceStatus(occurrence.id, "completed", null));
    } else if (
      (task.status === "failed" || task.status === "cancelled") &&
      occurrence.status !== "failed"
    ) {
      const metaError =
        typeof task.metadata?.error === "string" && task.metadata.error.trim().length > 0
          ? task.metadata.error.trim()
          : task.status === "cancelled"
            ? "Task cancelled"
            : "Task failed";
      reconciled.push(
        cp.store.schedules.updateOccurrenceStatus(occurrence.id, "failed", metaError),
      );
    }
  }

  for (const occ of reconciled) {
    cp.publishDomainEvent("schedule", occ.scheduleId, "schedule.occurrence_updated", {
      occurrence: occ,
    });
  }

  if (reconciled.some((occ) => occ.status === "failed")) {
    evaluateScheduleFailureCircuitBreaker(cp, task.scheduleId);
  }
}

/**
 * B3 · Schedule Safety Circuit Breaker:
 * If a schedule fails N consecutive times (default 3, or Bot's guardrails.scheduleConsecutiveFailureLimit),
 * automatically pauses the schedule (`enabled: false`) and submits an Inbox finding alert.
 */
export function evaluateScheduleFailureCircuitBreaker(
  cp: BotvisControlPlane,
  scheduleId: string,
): { readonly tripped: boolean; readonly consecutiveFailures: number; readonly limit: number } {
  const schedule = cp.store.schedules.getSchedule(scheduleId);
  if (!schedule) return { tripped: false, consecutiveFailures: 0, limit: 3 };
  const bot = schedule.botId ? cp.store.getBot(schedule.botId) : null;
  const limit = Math.max(1, bot?.guardrails?.scheduleConsecutiveFailureLimit ?? 3);
  const recent = cp.store.schedules.listScheduleOccurrences(scheduleId, limit);
  let consecutiveFailures = 0;
  for (const occ of recent) {
    if (occ.status === "failed") {
      consecutiveFailures += 1;
    } else {
      break;
    }
  }
  if (consecutiveFailures < limit || !schedule.enabled) {
    return { tripped: false, consecutiveFailures, limit };
  }

  const paused = cp.store.schedules.updateSchedule(schedule.id, {
    enabled: false,
  });
  cp.publishDomainEvent("schedule", scheduleId, "schedule.circuit_breaker_tripped", {
    schedule: paused,
    consecutiveFailures,
    limit,
  });

  const dedupeKey = `schedule-circuit-breaker:${scheduleId}`;
  const existingAlert = cp.store.inbox
    .listTasks()
    .find(
      (t) =>
        t.status !== "done" &&
        t.status !== "cancelled" &&
        (t.metadata?.inboxProposal as { dedupeKey?: string } | undefined)?.dedupeKey === dedupeKey,
    );
  if (!existingAlert) {
    const lastError = recent[0]?.error ?? "未知错误";
    const alertTask = cp.store.inbox.createTask({
      title: `定时任务熔断暂停：${schedule.name}`,
      description: `定时任务「${schedule.name}」已连续失败 ${consecutiveFailures} 次（阈值 ${limit} 次），为防止持续消耗额度，系统已自动将其暂停。最近一次错误：${lastError}`,
      scope: "bot",
      assignedBotId: schedule.botId,
      scheduleId: schedule.id,
      source: "system",
      status: "needs_user",
      priority: "high",
      metadata: {
        inboxProposal: {
          kind: "finding",
          dedupeKey,
          sourceLabel: `Schedule Circuit Breaker · ${schedule.name}`,
          evidence: recent.map(
            (occ) => `${occ.scheduledAt}: failed (${occ.error ?? "no error detail"})`,
          ),
          recommendation:
            "请检查定时任务的连接器配置、模型额度或提示词错误，修复后再在定时任务面板重新启用。",
          targetBotId: schedule.botId,
        },
      },
    });
    cp.publishDomainEvent("task", alertTask.id, "task.created", { task: alertTask });
  }

  return { tripped: true, consecutiveFailures, limit };
}

export function safeTransitionTaskStatus(
  cp: BotvisControlPlane,
  taskId: string,
  nextStatus: TaskStatus,
  reason?: string,
): Task | null {
  try {
    let existing = cp.store.inbox.getTask(taskId);
    if (!existing) return null;
    if (existing.status === nextStatus) {
      syncScheduleOccurrencesForTask(cp, existing);
      return existing;
    }

    // Follow TASK_TRANSITIONS:
    // Reopenable/terminal states step through queued -> in_progress -> to_verify -> done (or failed).
    if (
      (nextStatus === "in_progress" || nextStatus === "done" || nextStatus === "failed") &&
      (existing.status === "idea" ||
        existing.status === "needs_user" ||
        existing.status === "approval" ||
        existing.status === "blocked" ||
        existing.status === "failed" ||
        existing.status === "cancelled" ||
        existing.status === "done")
    ) {
      existing = cp.store.inbox.updateTaskStatus(taskId, "queued");
    }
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
    syncScheduleOccurrencesForTask(cp, updated);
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

export function buildProjectTaskPrompt(
  bot: BotProfile | null,
  task: Task,
  targetProjects: ReadonlyArray<ProjectInstance>,
): string {
  const body = (task.description || task.title).trim();
  const sections: string[] = [];
  const instructions = bot?.instructions?.trim();
  if (instructions) {
    sections.push(instructions);
  }
  if (targetProjects.length > 1) {
    const paths = targetProjects.map((p) => `${p.name} (${p.realPath})`).join(", ");
    sections.push(`[Workspace Context Note] Target workspace paths: ${paths}.`);
  }
  sections.push(body);
  return sections.join("\n\n");
}

export interface BotvisTaskSessionInput {
  readonly cp: BotvisControlPlane;
  readonly task: Task;
  readonly bot: BotProfile | null;
  readonly targetProjects: ReadonlyArray<ProjectInstance>;
  readonly targetConversationId?: string | undefined;
  readonly executorSpec?: DynamicExecutorSpec | undefined;
  readonly modelDefaults?: "bot" | "system" | undefined;
  readonly onComplete?: BotvisChatTurnOnComplete | undefined;
}

const handledBotTaskWakesByControlPlane = new WeakMap<BotvisControlPlane, Set<string>>();

function getHandledBotTaskWakes(cp: BotvisControlPlane): Set<string> {
  let set = handledBotTaskWakesByControlPlane.get(cp);
  if (!set) {
    set = new Set<string>();
    handledBotTaskWakesByControlPlane.set(cp, set);
  }
  return set;
}

export function countDeliveredBotTaskAutoWakes(
  cp: BotvisControlPlane,
  sourceThreadId: string,
  targetBotId: string,
  excludeTaskId?: string,
): number {
  const tasks = cp.store.inbox.listTasksForThread(sourceThreadId);
  let count = 0;
  for (const existing of tasks) {
    if (excludeTaskId && existing.id === excludeTaskId) continue;
    const meta = existing.metadata;
    if (!meta || meta.sourceThreadId !== sourceThreadId) continue;
    const existingTargetBotId =
      typeof meta.targetBotId === "string" ? meta.targetBotId : existing.assignedBotId;
    if (existingTargetBotId !== targetBotId) continue;
    if (meta.wakeDelivered === true) {
      count += 1;
    }
  }
  return count;
}

export interface BotTaskCompletionWakeInput {
  readonly cp: BotvisControlPlane;
  readonly threads?: ThreadManagementService["Service"] | null | undefined;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly botId: string;
  readonly botName: string;
  readonly sourceThreadId: string;
  readonly sourceConversationId?: string | null | undefined;
  readonly targetConversationId: string;
  readonly targetThreadId: string;
  readonly wakeRound: number;
  readonly maxAutoWakeRounds: number;
  readonly inheritedWakeDepth?: number | undefined;
  readonly outcome: BotvisChatTurnOutcome;
}

export interface BotTaskCompletionWakeResult {
  readonly delivered: boolean;
  readonly skippedReason?: string | undefined;
  readonly wakeRound?: number | undefined;
  readonly messageId?: string | undefined;
}

export function formatBotTaskCompletionWake(input: {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly botId: string;
  readonly botName: string;
  readonly targetConversationId: string;
  readonly targetThreadId: string;
  readonly wakeRound: number;
  readonly maxAutoWakeRounds: number;
  readonly outcome: BotvisChatTurnOutcome;
}): {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
} {
  const { outcome } = input;
  const header =
    outcome.status === "completed"
      ? "[Bot Task Completed]"
      : outcome.status === "cancelled"
        ? "[Bot Task Cancelled]"
        : "[Bot Task Failed]";
  const statusLabel =
    outcome.status === "failed" && outcome.error === "timeout"
      ? "failed (timeout)"
      : outcome.status;
  const rawSummary = outcome.text.trim();
  const clippedSummary = rawSummary.length > 800 ? `${rawSummary.slice(0, 797)}...` : rawSummary;

  const lines = [
    `${header} Target Bot "${input.botName}" (${input.botId}) finished delegated task "${input.taskTitle}".`,
    `- taskId: ${input.taskId}`,
    `- botId: ${input.botId}`,
    `- botName: ${input.botName}`,
    `- status: ${statusLabel}`,
    `- conversationId: ${input.targetConversationId}`,
    `- threadId: ${input.targetThreadId}`,
    `- autoWakeRound: ${input.wakeRound}/${input.maxAutoWakeRounds}`,
  ];
  if (outcome.error) {
    lines.push(`- error: ${outcome.error}`);
  }
  if (clippedSummary) {
    lines.push(`- summary: ${clippedSummary}`);
  }
  if (input.wakeRound >= input.maxAutoWakeRounds) {
    lines.push(
      `Note: this reached the automatic wakeup cap (${input.wakeRound}/${input.maxAutoWakeRounds}) for this thread and Bot pair.`,
    );
  }
  lines.push(
    `Use t3_thread_read with threadId "${input.targetThreadId}" if you need the full conversation details.`,
  );

  const text = lines.join("\n");
  const notificationOutcome: OrchestrationV2Notification["outcome"] =
    outcome.status === "completed"
      ? "completed"
      : outcome.status === "cancelled"
        ? "cancelled"
        : "failed";
  const verb =
    outcome.status === "completed"
      ? "completed"
      : outcome.status === "cancelled"
        ? "cancelled"
        : outcome.error === "timeout"
          ? "timed out"
          : "failed";
  const clippedTitle = input.taskTitle.trim().slice(0, 80) || input.taskId;
  const notification: OrchestrationV2Notification = {
    source: {
      kind: "subagent",
      childThreadId: ThreadId.make(input.targetThreadId),
    },
    outcome: notificationOutcome,
    summary: `Bot "${input.botName}" ${verb}: ${clippedTitle}`,
    detail: text,
  };
  return { text, notification };
}

export const deliverBotTaskCompletionWake = Effect.fn(
  "BotvisChatBridge.deliverBotTaskCompletionWake",
)(function* (input: BotTaskCompletionWakeInput): Effect.fn.Return<BotTaskCompletionWakeResult> {
  const handled = getHandledBotTaskWakes(input.cp);
  if (handled.has(input.taskId)) {
    return { delivered: false, skippedReason: "already_handled" };
  }

  const existingTask = input.cp.store.inbox.getTask(input.taskId);
  if (existingTask?.metadata?.wakeDelivered === true) {
    handled.add(input.taskId);
    return { delivered: false, skippedReason: "already_delivered" };
  }
  if (
    typeof existingTask?.metadata?.wakeSkippedReason === "string" &&
    existingTask.metadata.wakeSkippedReason.length > 0
  ) {
    handled.add(input.taskId);
    return { delivered: false, skippedReason: existingTask.metadata.wakeSkippedReason };
  }

  handled.add(input.taskId);

  const pairDelivered = countDeliveredBotTaskAutoWakes(
    input.cp,
    input.sourceThreadId,
    input.botId,
    input.taskId,
  );
  const priorRounds = Math.max(pairDelivered, input.inheritedWakeDepth ?? 0);
  if (priorRounds >= input.maxAutoWakeRounds) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "max_auto_wake_rounds_exceeded",
    });
    return { delivered: false, skippedReason: "max_auto_wake_rounds_exceeded" };
  }
  const effectiveWakeRound = Math.max(input.wakeRound, priorRounds + 1);

  if (input.sourceConversationId) {
    const conv = input.cp.store.inbox.getConversation(input.sourceConversationId);
    if (!conv) {
      patchTaskMetadata(input.cp, input.taskId, {
        wakeDelivered: false,
        wakeSkippedReason: "source_thread_deleted",
      });
      return { delivered: false, skippedReason: "source_thread_deleted" };
    }
    if (conv.archivedAt) {
      patchTaskMetadata(input.cp, input.taskId, {
        wakeDelivered: false,
        wakeSkippedReason: "source_thread_archived",
      });
      return { delivered: false, skippedReason: "source_thread_archived" };
    }
  }

  const threads =
    input.threads ?? Option.getOrNull(yield* Effect.serviceOption(ThreadManagementService));
  if (!threads) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "host_runtime_unavailable",
    });
    return { delivered: false, skippedReason: "host_runtime_unavailable" };
  }

  const sourceThreadId = ThreadId.make(input.sourceThreadId);
  const shell = yield* Effect.suspend(() => threads.getThreadShell(sourceThreadId)).pipe(
    Effect.catchDefect(() => Effect.succeed(null)),
    Effect.orElseSucceed(() => null),
  );
  if (!shell || shell.deletedAt != null) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "source_thread_deleted",
    });
    return { delivered: false, skippedReason: "source_thread_deleted" };
  }
  if (shell.archivedAt != null) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "source_thread_archived",
    });
    return { delivered: false, skippedReason: "source_thread_archived" };
  }
  const interruptedByShell =
    shell.latestRunStopRequested === true ||
    shell.status === "interrupted" ||
    shell.status === "cancelled";
  let interruptedByInbox = false;
  if (!interruptedByShell && input.sourceConversationId && shell.status === undefined) {
    const recent = input.cp.store.inbox.listRecentConversationMessages(
      input.sourceConversationId,
      5,
    );
    const latest = recent.at(-1);
    interruptedByInbox = latest?.metadata?.error === "cancelled_by_user";
  }
  if (interruptedByShell || interruptedByInbox) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "source_thread_interrupted",
    });
    return { delivered: false, skippedReason: "source_thread_interrupted" };
  }

  const { text, notification } = formatBotTaskCompletionWake({
    taskId: input.taskId,
    taskTitle: input.taskTitle,
    botId: input.botId,
    botName: input.botName,
    targetConversationId: input.targetConversationId,
    targetThreadId: input.targetThreadId,
    wakeRound: effectiveWakeRound,
    maxAutoWakeRounds: input.maxAutoWakeRounds,
    outcome: input.outcome,
  });

  const commandId = CommandId.make(`botvis:bot-wake:${input.taskId}`);
  const messageId = MessageId.make(`botvis:bot-wake:${input.taskId}`);
  const dispatched = yield* Effect.suspend(() =>
    threads.dispatch({
      type: "message.dispatch",
      createdBy: "agent",
      creationSource: "server",
      commandId,
      threadId: sourceThreadId,
      messageId,
      senderThreadId: ThreadId.make(input.targetThreadId),
      text,
      attachments: [],
      notification,
      dispatchMode: { type: "queue_after_active" },
    }),
  ).pipe(
    Effect.as({ ok: true as const }),
    Effect.catchCause((cause) =>
      Effect.succeed({ ok: false as const, error: formatErrorMessage(cause) }),
    ),
  );

  if (!dispatched.ok) {
    patchTaskMetadata(input.cp, input.taskId, {
      wakeDelivered: false,
      wakeSkippedReason: "dispatch_failed",
      wakeError: dispatched.error,
    });
    return { delivered: false, skippedReason: "dispatch_failed" };
  }

  patchTaskMetadata(input.cp, input.taskId, {
    wakeRound: effectiveWakeRound,
    wakeDelivered: true,
    wakeDeliveredAt: new Date().toISOString(),
    wakeMessageId: String(messageId),
  });
  return {
    delivered: true,
    wakeRound: effectiveWakeRound,
    messageId: String(messageId),
  };
});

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

  const executorSpec: DynamicExecutorSpec = input.executorSpec ?? {};
  const modelDefaults = input.modelDefaults ?? "system";

  const availableProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
  const systemDefaultSelection = yield* readSystemDefaultModelSelection;
  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const resolved = resolveHostModelSelection(
    availableProviders,
    executorSpec,
    modelDefaults === "system" ? null : input.bot,
    systemDefaultSelection,
  );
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

    const sourceThreadIdMeta =
      typeof input.task.metadata?.sourceThreadId === "string"
        ? input.task.metadata.sourceThreadId
        : undefined;
    const sourceBotIdMeta =
      typeof input.task.metadata?.sourceBotId === "string"
        ? input.task.metadata.sourceBotId
        : undefined;
    input.cp.store.inbox.addConversationMessage({
      conversationId: targetConversationId,
      senderType: "user",
      senderId: "local-user",
      taskId: input.task.id,
      kind: "text",
      content: visiblePrompt,
      ...(sourceThreadIdMeta
        ? {
            metadata: {
              sourceThreadId: sourceThreadIdMeta,
              ...(sourceBotIdMeta ? { sourceBotId: sourceBotIdMeta } : {}),
            },
          }
        : {}),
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

    const convThreadId = botConversationThreadId(targetConversationId);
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
      modelDefaults,
      promptOverride: buildProjectTaskPrompt(input.bot, input.task, input.targetProjects),
      onComplete: (outcome) => {
        const trimmedFull = outcome.text.trim();
        const summary = trimmedFull.slice(0, 240);
        const fullResult = trimmedFull.slice(0, 8000);
        if (outcome.status === "completed") {
          if (summary) {
            patchTaskMetadata(input.cp, input.task.id, {
              resultSummary: summary,
              ...(fullResult.length > 0 ? { fullResult } : {}),
            });
          }
          safeTransitionTaskStatus(input.cp, input.task.id, "done");
        } else {
          patchTaskMetadata(input.cp, input.task.id, {
            ...(summary ? { resultSummary: summary } : {}),
            ...(fullResult.length > 0 ? { fullResult } : {}),
            error: outcome.error ?? outcome.status,
          });
          safeTransitionTaskStatus(
            input.cp,
            input.task.id,
            outcome.status === "cancelled" ? "cancelled" : "failed",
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
        return input.onComplete?.(outcome);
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

  let taskOutcomeNotified = false;
  const notifyTaskOutcome = (outcome: BotvisChatTurnOutcome): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (taskOutcomeNotified) return Effect.void;
      taskOutcomeNotified = true;
      if (!input.onComplete) return Effect.void;
      const result = input.onComplete(outcome);
      return Effect.isEffect(result) ? result.pipe(Effect.ignoreCause) : Effect.void;
    });

  const runInBackground = Effect.gen(function* () {
    const { project } = yield* projects.bootstrap({
      commandId: CommandId.make(`botvis:task-project:${primaryProject.id}`),
      projectId: ProjectId.make(`botvis-proj-${primaryProject.id}`),
      title: primaryProject.name,
      workspaceRoot: primaryProject.realPath,
    });

    const createCommandId = CommandId.make(`botvis:thread:create:${String(threadId)}`);
    const alreadyCreated = yield* threads.hasReceipt(createCommandId);
    const runtimeMode = resolveRequestedRuntimeMode(
      executorSpec,
      resolveBotRuntimeMode(input.bot?.permissionMode, systemDefaultRuntimeMode),
    );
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
        runtimeMode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        sidebarHidden: true,
      });
    } else if (
      (executorSpec.runtimeMode && VALID_RUNTIME_MODES.has(executorSpec.runtimeMode)) ||
      Boolean(executorSpec.permissionMode)
    ) {
      yield* threads.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(
          `botvis:task-runtime-mode:${input.task.id}:${NodeCrypto.randomUUID().slice(0, 8)}`,
        ),
        threadId,
        runtimeMode,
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

    const records = yield* threads.getThreadRecords(threadId, [
      "messages",
      "runs",
      "turnItems",
      "providerTurns",
    ]);
    const runMessages = records.messages.filter(
      (m) => m.role === "assistant" && m.runId === sent.run.id && m.text.trim().length > 0,
    );
    const fullSummaryText = runMessages.map((m) => m.text.trim()).join("\n");
    const summary = fullSummaryText.slice(0, 240);
    const fullResult = fullSummaryText.slice(0, 8000);
    const finalRun = waitResult.run ?? records.runs.find((r) => r.id === sent.run.id) ?? null;
    const finalSubagentStatus =
      waitResult.timedOut || finalRun?.status === "failed"
        ? "failed"
        : finalRun?.status === "cancelled" || finalRun?.status === "interrupted"
          ? "cancelled"
          : "completed";
    const activity = extractSubagentActivityFromThread({
      turnItems: records.turnItems ?? [],
      providerTurns: records.providerTurns ?? [],
      subagentStatus: finalSubagentStatus,
    });
    const telemetryPatch = {
      ...(fullResult.length > 0 ? { fullResult } : {}),
      ...(activity.steps.length > 0 ? { recentSteps: activity.steps } : {}),
      ...(activity.toolCallCount > 0 ? { toolCallCount: activity.toolCallCount } : {}),
      ...(activity.totalTokens > 0 ? { totalTokens: activity.totalTokens } : {}),
    };

    let outcome: BotvisChatTurnOutcome;
    if (
      waitResult.timedOut ||
      (finalRun &&
        (finalRun.status === "failed" ||
          finalRun.status === "cancelled" ||
          finalRun.status === "interrupted"))
    ) {
      const terminalStatus =
        !waitResult.timedOut && finalRun?.status === "cancelled" ? "cancelled" : "failed";
      const errorCode = waitResult.timedOut ? "timeout" : (finalRun?.status ?? "failed");
      patchTaskMetadata(input.cp, input.task.id, {
        ...(summary ? { resultSummary: summary } : {}),
        ...telemetryPatch,
        error: errorCode,
      });
      safeTransitionTaskStatus(
        input.cp,
        input.task.id,
        terminalStatus,
        waitResult.timedOut ? "Session timed out" : `Session ${finalRun?.status ?? "failed"}`,
      );
      outcome = { status: terminalStatus, text: fullSummaryText, error: errorCode };
    } else {
      if (summary || Object.keys(telemetryPatch).length > 0) {
        patchTaskMetadata(input.cp, input.task.id, {
          ...(summary ? { resultSummary: summary } : {}),
          ...telemetryPatch,
        });
      }
      safeTransitionTaskStatus(input.cp, input.task.id, "done");
      if (finalRun?.status === "completed")
        suggestTaskMemory(input.cp, input.task, runMessages.at(-1));
      outcome = { status: "completed", text: fullSummaryText };
    }

    if (input.task.parentTaskId) {
      syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
    }
    yield* notifyTaskOutcome(outcome);
  }).pipe(
    Effect.catch((cause) =>
      Effect.gen(function* () {
        const message = formatErrorMessage(cause);
        patchTaskMetadata(input.cp, input.task.id, { error: message });
        safeTransitionTaskStatus(input.cp, input.task.id, "failed", message);
        if (input.task.parentTaskId) {
          syncParentPortfolioTaskStatus(input.cp, input.task.parentTaskId);
        }
        yield* notifyTaskOutcome({ status: "failed", text: "", error: message });
      }),
    ),
  );

  yield* Effect.forkDetach(runInBackground);
  return true;
});

export const retryBotvisTaskSession = Effect.fn("BotvisChatBridge.retryTaskSession")(function* (
  cp: BotvisControlPlane,
  taskId: string,
) {
  const task = cp.store.inbox.getTask(taskId);
  if (!task) return false;

  const bot = task.assignedBotId ? cp.store.getBot(task.assignedBotId) : null;
  const linkedIds = new Set<string>();
  for (const link of cp.store.inbox.listTaskProjectLinks(task.id)) {
    linkedIds.add(link.projectId);
  }
  if (task.primaryProjectId) {
    linkedIds.add(task.primaryProjectId);
  }
  const metaProjectIds = task.metadata?.targetProjectIds;
  if (Array.isArray(metaProjectIds)) {
    for (const id of metaProjectIds) {
      if (typeof id === "string" && id.trim().length > 0) {
        linkedIds.add(id.trim());
      }
    }
  }
  const targetProjects: ProjectInstance[] = [];
  for (const projectId of linkedIds) {
    const project = cp.store.getProject(projectId);
    if (project) targetProjects.push(project);
  }

  let targetConversationId: string | null =
    task.sourceConversationId ??
    (typeof task.metadata?.targetConversationId === "string" &&
    task.metadata.targetConversationId.trim().length > 0
      ? task.metadata.targetConversationId.trim()
      : null);

  if (targetConversationId && !cp.store.inbox.getConversation(targetConversationId)) {
    targetConversationId = null;
  }

  // Clear stale error/summary from the previous attempt before re-launching.
  patchTaskMetadata(cp, task.id, {
    error: null,
    resultSummary: null,
  });

  const savedRuntimeMode =
    typeof task.metadata?.runtimeMode === "string" &&
    VALID_RUNTIME_MODES.has(task.metadata.runtimeMode as RuntimeMode)
      ? (task.metadata.runtimeMode as RuntimeMode)
      : null;
  const sourceThreadId =
    typeof task.metadata?.sourceThreadId === "string" &&
    task.metadata.sourceThreadId.trim().length > 0
      ? task.metadata.sourceThreadId.trim()
      : null;
  const retryRuntimeMode =
    savedRuntimeMode ??
    (sourceThreadId
      ? resolveDispatchedRuntimeMode({
          botPermissionMode: bot?.permissionMode,
          callerRuntimeMode: yield* readThreadRuntimeMode(sourceThreadId),
          systemDefaultRuntimeMode: yield* readSystemDefaultRuntimeMode,
        })
      : undefined);
  const explicitModelSpec = pickExplicitModelExecutorSpec(
    task.metadata?.requestedExecutorSpec && typeof task.metadata.requestedExecutorSpec === "object"
      ? (task.metadata.requestedExecutorSpec as DynamicExecutorSpec)
      : undefined,
  );
  const retryExecutorSpec: DynamicExecutorSpec = {
    ...explicitModelSpec,
    ...(retryRuntimeMode ? { runtimeMode: retryRuntimeMode } : {}),
  };

  if (targetProjects.length > 0) {
    return yield* launchBotvisTaskSession({
      cp,
      task,
      bot,
      targetProjects,
      targetConversationId: targetConversationId ?? undefined,
      executorSpec: retryExecutorSpec,
      modelDefaults: "system",
    });
  }

  if (!targetConversationId && bot) {
    const existingBotConv = cp.store.inbox
      .listConversations()
      .filter((c) => c.botId === bot.id && c.scope === "bot")
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (existingBotConv) {
      targetConversationId = existingBotConv.id;
    } else {
      const created = cp.store.inbox.createConversation({
        title: bot.name,
        scope: "bot",
        botId: bot.id,
        projectId: null,
      });
      cp.publishDomainEvent("conversation", created.id, "conversation.created", {
        conversation: created,
      });
      targetConversationId = created.id;
    }
  }

  if (!targetConversationId) {
    return false;
  }

  const prompt =
    task.description && task.description.trim().length > 0 ? task.description.trim() : task.title;
  const senderBotId = bot?.id ?? task.assignedBotId ?? "bot-default";

  const userMsg = cp.store.inbox.addConversationMessage({
    conversationId: targetConversationId,
    senderType: "user",
    senderId: "local-user",
    taskId: task.id,
    kind: "text",
    content: prompt,
  });
  const pendingReply = cp.store.inbox.addConversationMessage({
    conversationId: targetConversationId,
    senderType: "bot",
    senderId: senderBotId,
    taskId: task.id,
    kind: "text",
    content: "",
    metadata: { status: "pending" },
  });
  cp.publishDomainEvent("conversation", targetConversationId, "conversation.message_created", {
    conversationId: targetConversationId,
    messageId: userMsg.id,
  });
  cp.publishDomainEvent("conversation", targetConversationId, "conversation.message_created", {
    conversationId: targetConversationId,
    messageId: pendingReply.id,
  });

  const launched = yield* launchBotvisChatTurn({
    cp,
    conversationId: targetConversationId,
    replyMessageId: pendingReply.id,
    bot,
    userContent: prompt,
    executorSpec: retryExecutorSpec,
    modelDefaults: "system",
    onComplete: (outcome) => {
      const trimmedFull = outcome.text.trim();
      const summary = trimmedFull.slice(0, 240);
      const fullResult = trimmedFull.slice(0, 16_000);
      if (outcome.status === "completed") {
        if (summary) {
          patchTaskMetadata(cp, task.id, {
            resultSummary: summary,
            ...(fullResult.length > 0 ? { fullResult } : {}),
          });
        }
        safeTransitionTaskStatus(cp, task.id, "done");
      } else {
        patchTaskMetadata(cp, task.id, {
          ...(summary ? { resultSummary: summary } : {}),
          ...(fullResult.length > 0 ? { fullResult } : {}),
          error: outcome.error ?? outcome.status,
        });
        safeTransitionTaskStatus(
          cp,
          task.id,
          "failed",
          outcome.error === "timeout"
            ? "Session timed out"
            : outcome.status === "cancelled"
              ? "Session cancelled"
              : `Session ${outcome.error ?? "failed"}`,
        );
      }
      if (task.parentTaskId) {
        syncParentPortfolioTaskStatus(cp, task.parentTaskId);
      }
    },
  }).pipe(Effect.orElseSucceed(() => false));

  if (launched) {
    safeTransitionTaskStatus(cp, task.id, "in_progress");
    if (task.parentTaskId) {
      safeTransitionTaskStatus(cp, task.parentTaskId, "in_progress");
    }
  }
  return launched;
});

const BOTVIS_CHAT_PROFILE_TIMEOUT_MS = 45_000;
const inFlightChatProfileGenerations = new Map<string, Deferred.Deferred<BotProfile>>();
let chatProfileNonce = 0;

export const ensureBotChatProfile = Effect.fn("BotvisChatBridge.ensureBotChatProfile")(
  function* (input: {
    readonly cp: BotvisControlPlane;
    readonly botId: string;
    readonly locale?: "zh" | "en" | undefined;
    readonly force?: boolean | undefined;
    readonly background?: boolean | undefined;
    readonly preview?: boolean | undefined;
    readonly draft?:
      | {
          readonly name?: string | undefined;
          readonly description?: string | undefined;
          readonly instructions?: string | undefined;
          readonly customRoleLabel?: string | null | undefined;
        }
      | undefined;
  }) {
    const current = input.cp.store.getBot(input.botId);
    if (!current) return null;

    if (!input.force && !input.preview && hasBotChatProfile(current)) {
      return { bot: current, generated: false };
    }

    const existingDeferred = !input.preview
      ? inFlightChatProfileGenerations.get(input.botId)
      : null;
    if (existingDeferred && !input.force) {
      if (input.background) {
        return { bot: current, generated: false };
      }
      const resolvedBot = yield* Deferred.await(existingDeferred);
      return { bot: resolvedBot, generated: true };
    }

    const deferred = !input.preview ? yield* Deferred.make<BotProfile>() : null;
    if (deferred) {
      inFlightChatProfileGenerations.set(input.botId, deferred);
    }

    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const projectsOpt = yield* Effect.serviceOption(ProjectService);
    const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
    const serverConfigOpt = yield* Effect.serviceOption(ServerConfig);

    let resolvedBotRef = current;
    const runGeneration = Effect.gen(function* () {
      const latestBot = input.cp.store.getBot(input.botId);
      if (!latestBot) {
        return resolvedBotRef;
      }

      const candidateBot: BotProfile = input.draft
        ? {
            ...latestBot,
            ...(input.draft.name !== undefined && input.draft.name.trim()
              ? { name: input.draft.name.trim() }
              : {}),
            ...(input.draft.description !== undefined
              ? { description: input.draft.description.trim() }
              : {}),
            ...(input.draft.instructions !== undefined
              ? { instructions: input.draft.instructions.trim() }
              : {}),
            ...(input.draft.customRoleLabel !== undefined
              ? { customRoleLabel: input.draft.customRoleLabel?.trim() || null }
              : {}),
          }
        : latestBot;

      const isProtected = isStoreProtectedBot(input.cp, latestBot);
      const safeBotForProfile = isProtected ? { ...candidateBot, instructions: "" } : candidateBot;
      const skills = isProtected
        ? []
        : input.cp.store.governance.listBotSkills(latestBot.id, { enabledOnly: true });

      let generatedProfile: BotChatProfile | null = null;

      if (Option.isSome(threadsOpt) && Option.isSome(projectsOpt) && Option.isSome(providersOpt)) {
        const threads = threadsOpt.value;
        const projects = projectsOpt.value;
        const providers = providersOpt.value;
        const availableProviders = yield* providers.getProviders.pipe(
          Effect.orElseSucceed(() => []),
        );
        const systemDefaultSelection = yield* readSystemDefaultModelSelection;
        const resolved = resolveHostModelSelection(
          availableProviders,
          {},
          candidateBot,
          systemDefaultSelection,
        );

        if (resolved) {
          const baseDir = Option.isSome(serverConfigOpt)
            ? serverConfigOpt.value.baseDir
            : input.cp.dataDirLayout.dataDir;
          const workspaceRoot = NodePath.join(baseDir, BOTVIS_CHAT_PROJECT_FOLDER);
          const project = yield* ensureBotvisChatHostProject(projects, workspaceRoot);

          chatProfileNonce += 1;
          const nonce = `${Date.now()}-${chatProfileNonce}`;
          const threadId = ThreadId.make(`botvis:chat-profile:${latestBot.id}:${nonce}`);
          const createCommandId = CommandId.make(
            `botvis:thread:create:chat-profile:${latestBot.id}:${nonce}`,
          );
          const turnCommandId = CommandId.make(`botvis:msg:chat-profile:${latestBot.id}:${nonce}`);
          const turnMessageId = MessageId.make(`botvis:msg:chat-profile:${latestBot.id}:${nonce}`);

          yield* threads.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: createCommandId,
            threadId,
            projectId: project.id,
            title: `${candidateBot.name} Profile`,
            modelSelection: resolved.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });

          const promptText = buildBotChatProfileAiPrompt({
            bot: safeBotForProfile,
            skills,
            preferredLocale: input.locale,
          });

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

          const waitResult = yield* threads.waitForThread({
            projectId: project.id,
            threadId,
            runId: sent.run.id,
            timeoutMs: BOTVIS_CHAT_PROFILE_TIMEOUT_MS,
          });

          if (!waitResult.timedOut) {
            const records = yield* threads.getThreadRecords(threadId, ["messages", "runs"]);
            const runMessages = records.messages.filter(
              (m) => m.role === "assistant" && m.runId === sent.run.id && m.text.trim().length > 0,
            );
            const fallbackAssistant = [...records.messages]
              .reverse()
              .find((m) => m.role === "assistant" && m.text.trim().length > 0);
            const rawText =
              runMessages.length > 0
                ? runMessages.map((m) => m.text).join("\n\n")
                : (fallbackAssistant?.text ?? "");
            generatedProfile = parseBotChatProfileResponse(rawText);
          }
        }
      }

      const finalProfile =
        generatedProfile ??
        buildFallbackBotChatProfile(candidateBot, input.locale, {
          skills,
        });

      if (input.preview) {
        resolvedBotRef = {
          ...candidateBot,
          chatIntro: finalProfile.chatIntro,
          starterPrompts: [...finalProfile.starterPrompts],
        };
        return resolvedBotRef;
      }

      const stillExists = input.cp.store.getBot(latestBot.id);
      if (stillExists && !hasBotResponsibilityChanged(latestBot, stillExists)) {
        resolvedBotRef = input.cp.updateBot(latestBot.id, {
          chatIntro: finalProfile.chatIntro,
          starterPrompts: [...finalProfile.starterPrompts],
        });
      } else if (stillExists) {
        resolvedBotRef = stillExists;
      }
      return resolvedBotRef;
    }).pipe(
      Effect.catch(() =>
        Effect.sync(() => {
          if (input.preview) {
            const fallbackProfile = buildFallbackBotChatProfile(
              {
                ...current,
                ...(input.draft?.name?.trim() ? { name: input.draft.name.trim() } : {}),
                ...(input.draft?.description !== undefined
                  ? { description: input.draft.description.trim() }
                  : {}),
                ...(input.draft?.instructions !== undefined
                  ? { instructions: input.draft.instructions.trim() }
                  : {}),
                ...(input.draft?.customRoleLabel !== undefined
                  ? { customRoleLabel: input.draft.customRoleLabel?.trim() || null }
                  : {}),
              },
              input.locale,
            );
            resolvedBotRef = {
              ...current,
              chatIntro: fallbackProfile.chatIntro,
              starterPrompts: [...fallbackProfile.starterPrompts],
            };
            return resolvedBotRef;
          }
          const stillExists = input.cp.store.getBot(input.botId);
          if (stillExists && !hasBotResponsibilityChanged(current, stillExists)) {
            const fallbackProfile = buildFallbackBotChatProfile(stillExists, input.locale, {
              skills: input.cp.store.governance.listBotSkills(stillExists.id, {
                enabledOnly: true,
              }),
            });
            resolvedBotRef = input.cp.updateBot(stillExists.id, {
              chatIntro: fallbackProfile.chatIntro,
              starterPrompts: [...fallbackProfile.starterPrompts],
            });
          } else if (stillExists) {
            resolvedBotRef = stillExists;
          }
          return resolvedBotRef;
        }),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          if (deferred) {
            if (inFlightChatProfileGenerations.get(input.botId) === deferred) {
              inFlightChatProfileGenerations.delete(input.botId);
            }
            yield* Deferred.succeed(deferred, resolvedBotRef).pipe(Effect.ignore);
          }
        }),
      ),
    );

    if (input.background) {
      yield* Effect.forkDetach(runGeneration.pipe(Effect.ignore));
      return { bot: current, generated: false };
    }

    const savedBot = yield* runGeneration;
    return { bot: savedBot, generated: true };
  },
);

const BOTVIS_SCHEDULE_REFINE_TIMEOUT_MS = 60_000;
let scheduleRefineNonce = 0;

export const refineScheduleWithAi = Effect.fn("BotvisChatBridge.refineScheduleWithAi")(
  function* (input: {
    readonly cp: BotvisControlPlane;
    readonly kind: "botvis" | "host";
    readonly scheduleId?: string | undefined;
    readonly botId?: string | undefined;
    readonly draft: ScheduleAiRefineDraft;
    readonly instruction: string;
    readonly history?: ReadonlyArray<ScheduleAiRefineTurn> | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): Effect.fn.Return<ScheduleAiRefineOutput & { readonly modelLabel: string | null }, Error> {
    const existingSchedule =
      input.kind === "botvis" && input.scheduleId
        ? input.cp.store.schedules.getSchedule(input.scheduleId)
        : null;

    const resolvedBotId = input.botId ?? existingSchedule?.botId ?? null;
    const bot = resolvedBotId ? input.cp.store.getBot(resolvedBotId) : null;
    const managedProjects = bot ? input.cp.store.resolveBotManagedProjects(bot) : [];

    const mergedDraft: ScheduleAiRefineDraft = {
      name: input.draft.name ?? existingSchedule?.name,
      cron: input.draft.cron ?? existingSchedule?.cron,
      timezone: input.draft.timezone ?? existingSchedule?.timezone,
      promptTemplate: input.draft.promptTemplate ?? existingSchedule?.promptTemplate,
      enabled: input.draft.enabled ?? existingSchedule?.enabled,
      projectScopeMode: input.draft.projectScopeMode ?? existingSchedule?.projectScopeMode,
      concurrencyPolicy: input.draft.concurrencyPolicy ?? existingSchedule?.concurrencyPolicy,
      misfirePolicy: input.draft.misfirePolicy ?? existingSchedule?.misfirePolicy,
    };

    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const projectsOpt = yield* Effect.serviceOption(ProjectService);
    const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
    const serverConfigOpt = yield* Effect.serviceOption(ServerConfig);

    if (Option.isNone(threadsOpt) || Option.isNone(projectsOpt) || Option.isNone(providersOpt)) {
      return yield* Effect.fail(
        new Error(
          "AI schedule assistant is unavailable because no host provider runtime is active.",
        ),
      );
    }

    const threads = threadsOpt.value;
    const projects = projectsOpt.value;
    const providers = providersOpt.value;
    const availableProviders = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
    const systemDefaultSelection = yield* readSystemDefaultModelSelection;
    const resolved = resolveHostModelSelection(availableProviders, {}, bot, systemDefaultSelection);

    if (!resolved) {
      return yield* Effect.fail(
        new Error(
          "No AI provider or model is currently ready. Configure a provider in Settings first.",
        ),
      );
    }

    const baseDir = Option.isSome(serverConfigOpt)
      ? serverConfigOpt.value.baseDir
      : input.cp.dataDirLayout.dataDir;
    const workspaceRoot = NodePath.join(baseDir, BOTVIS_CHAT_PROJECT_FOLDER);
    const project = yield* ensureBotvisChatHostProject(projects, workspaceRoot);

    scheduleRefineNonce += 1;
    const key = (input.scheduleId ?? resolvedBotId ?? "draft").replace(/[^a-zA-Z0-9_-]/g, "_");
    const nonce = `${Date.now()}-${scheduleRefineNonce}`;
    const threadId = ThreadId.make(`botvis:schedule-refine:${key}:${nonce}`);
    const createCommandId = CommandId.make(`botvis:thread:create:schedule-refine:${key}:${nonce}`);
    const turnCommandId = CommandId.make(`botvis:msg:schedule-refine:${key}:${nonce}`);
    const turnMessageId = MessageId.make(`botvis:msg:schedule-refine:${key}:${nonce}`);

    yield* threads.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: createCommandId,
      threadId,
      projectId: project.id,
      title: `Schedule Refine: ${mergedDraft.name ?? key}`,
      modelSelection: resolved.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });

    const promptText = buildScheduleAiRefinePrompt({
      kind: input.kind,
      draft: mergedDraft,
      instruction: input.instruction,
      history: input.history,
      bot,
      managedProjects,
      locale: input.locale,
    });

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

    const waitResult = yield* threads.waitForThread({
      projectId: project.id,
      threadId,
      runId: sent.run.id,
      timeoutMs: BOTVIS_SCHEDULE_REFINE_TIMEOUT_MS,
    });

    if (waitResult.timedOut) {
      return yield* Effect.fail(new Error("AI schedule assistant timed out. Please try again."));
    }

    const records = yield* threads.getThreadRecords(threadId, ["messages", "runs"]);
    const runMessages = records.messages.filter(
      (m) => m.role === "assistant" && m.runId === sent.run.id && m.text.trim().length > 0,
    );
    const fallbackAssistant = [...records.messages]
      .reverse()
      .find(
        (m) =>
          m.role === "assistant" &&
          (m.runId === null || m.runId === sent.run.id) &&
          m.text.trim().length > 0,
      );
    const rawText =
      runMessages.length > 0
        ? runMessages.map((m) => m.text).join("\n\n")
        : (fallbackAssistant?.text ?? "");

    if (!rawText.trim()) {
      return yield* Effect.fail(new Error("AI returned an empty response. Please retry."));
    }

    const parsed = parseScheduleAiRefineOutput(rawText, input.kind);
    return {
      ...parsed,
      modelLabel: `${resolved.providerId} / ${resolved.model}`,
    };
  },
);

// Desktop and development hosts can share the schedule database but have separate thread stores.
function hasOtherScheduleOwner(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export const reconcileScheduleOccurrencesForHost = Effect.fn(
  "BotvisChatBridge.reconcileScheduleOccurrences",
)(function* (cp: BotvisControlPlane, scheduleId?: string) {
  const hasRuntime = yield* hasHostChatRuntime;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const confirmedInactive = new Map<string, string | null>();
  if (hasRuntime && Option.isSome(threads)) {
    const cutoff = Date.now() - 2 * BOTVIS_SCHEDULE_TICK_MS;
    for (const occ of cp.store.schedules.listActiveOccurrences(scheduleId)) {
      if (
        !occ.startedAt ||
        Date.parse(occ.startedAt) > cutoff ||
        activeScheduleTaskIds.has(occ.rootTaskId)
      )
        continue;
      const task = cp.store.inbox.getTask(occ.rootTaskId);
      if (!task || hasOtherScheduleOwner(task.metadata?.scheduleOwnerPid)) continue;
      const threadId =
        typeof task.metadata?.threadId === "string"
          ? task.metadata.threadId
          : botConversationThreadId(buildScheduleChildConversationId(task.id));
      const inactive = yield* threads.value.getThreadShell(ThreadId.make(threadId)).pipe(
        Effect.map((shell) => !shell?.activeRunId),
        Effect.orElseSucceed(() => false),
      );
      if (inactive) confirmedInactive.set(occ.id, occ.startedAt);
    }
  }
  const reconciled = cp.store.schedules.reconcileActiveOccurrences(
    scheduleId,
    hasRuntime
      ? {
          isTaskActive: isBotvisScheduleTaskLive,
          confirmedInactive,
          reason: INACTIVE_SCHEDULE_ERROR,
        }
      : undefined,
  );
  const completedAt = new Date().toISOString();
  for (const occ of reconciled) {
    if (occ.status === "failed" && occ.rootTaskId && !activeScheduleTaskIds.has(occ.rootTaskId)) {
      const task = cp.store.inbox.getTask(occ.rootTaskId);
      const targetConvIds = new Set<string>([buildScheduleChildConversationId(occ.rootTaskId)]);
      if (
        typeof task?.metadata?.targetConversationId === "string" &&
        task.metadata.targetConversationId.trim().length > 0
      ) {
        targetConvIds.add(task.metadata.targetConversationId.trim());
      }
      for (const convId of targetConvIds) {
        const messages = cp.store.inbox.listConversationMessages(convId);
        for (const msg of messages) {
          if (activeChatTurns.has(msg.id)) continue;
          if (msg.taskId && msg.taskId !== occ.rootTaskId) continue;
          const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
          if (status !== "streaming" && status !== "pending" && status !== "queued") continue;
          const finalProcess = finalizeExistingProcessMetadata(
            msg.metadata?.process,
            msg.createdAt,
            completedAt,
            "failed",
          );
          updateAndBroadcast(cp, convId, msg.id, {
            metadata: {
              status: "failed",
              error: occ.error ?? INACTIVE_SCHEDULE_ERROR,
              process: finalProcess,
            },
          });
        }
      }
    }
    cp.publishDomainEvent("schedule", occ.scheduleId, "schedule.occurrence_updated", {
      occurrence: occ,
    });
  }
  return reconciled;
});

const SCHEDULE_CHILD_CONVERSATION_PREFIX = "conv_sched_";

export function isScheduleChildConversationId(conversationId: string): boolean {
  return conversationId.startsWith(SCHEDULE_CHILD_CONVERSATION_PREFIX);
}

export function buildScheduleChildConversationId(taskId: string): string {
  return `${SCHEDULE_CHILD_CONVERSATION_PREFIX}${taskId}`;
}

function formatScheduleRunStamp(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp.slice(0, 16);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

type Automation = Pick<
  Schedule,
  | "id"
  | "name"
  | "botId"
  | "promptTemplate"
  | "reportConversationId"
  | "executorOverride"
  | "notifyPolicy"
>;
type AutomationRun = Pick<
  ScheduleOccurrence,
  "id" | "resolvedProjectIds" | "contextSummary" | "scheduledAt"
>;

const SILENT_SCHEDULE_REPLY_RE =
  /^(?:[`*_]{1,3})?\[?(?:SILENT|NO_REPORT|NO_REPLY)\]?(?:[`*_]{1,3})?[.!。！\s]*$/i;

export function isSilentScheduleReply(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return SILENT_SCHEDULE_REPLY_RE.test(trimmed);
}

export function appendSilentReportGuidance(prompt: string): string {
  return [
    prompt,
    "",
    "[Botvis Silent Schedule Protocol]",
    "This schedule runs silently and only alerts the user when there is an issue, anomaly, or actionable update.",
    "If everything is normal and requires no user feedback or attention, reply with exactly [SILENT] (or leave your reply empty).",
    "Only output a report when something needs the user's attention.",
  ].join("\n");
}

function resolveScheduleReportConversationId(cp: BotvisControlPlane, schedule: Automation): string {
  const allConversations = cp.store.inbox.listConversations();
  if (schedule.reportConversationId) {
    const existing = allConversations.find((c) => c.id === schedule.reportConversationId);
    if (existing) return existing.id;
  }
  const botConversation = allConversations.find(
    (c) =>
      c.botId === schedule.botId &&
      !isScheduleChildConversationId(c.id) &&
      !c.id.startsWith("conv_hook_"),
  );
  if (botConversation) {
    return botConversation.id;
  }
  const bot = cp.store.getBot(schedule.botId);
  const created = cp.store.inbox.createConversation({
    title: bot?.name ?? schedule.name,
    scope: "bot",
    botId: schedule.botId,
  });
  return created.id;
}

function ensureScheduleTriggerCardInReportConversation(input: {
  readonly cp: BotvisControlPlane;
  readonly reportConversationId: string;
  readonly childConversationId: string;
  readonly schedule: Automation;
  readonly occurrence: AutomationRun;
  readonly rootTask: Task;
}): void {
  const existingMessages = input.cp.store.inbox.listConversationMessages(
    input.reportConversationId,
  );
  const alreadyHasCard = existingMessages.some(
    (msg) => msg.taskId === input.rootTask.id && msg.kind === "task_card",
  );
  if (alreadyHasCard) return;

  const label = `${input.rootTask.source === "webhook" ? "Webhook" : "Schedule"} "${input.schedule.name}"`;
  input.cp.store.inbox.addConversationMessage({
    conversationId: input.reportConversationId,
    senderType: "bot",
    senderId: input.schedule.botId,
    taskId: input.rootTask.id,
    kind: "task_card",
    content: input.occurrence.contextSummary
      ? `${label} triggered. ${input.occurrence.contextSummary}`
      : `${label} triggered.`,
    metadata: {
      scheduleId: input.schedule.id,
      scheduleName: input.schedule.name,
      occurrenceId: input.occurrence.id,
      targetConversationId: input.childConversationId,
      resolvedProjectIds: input.occurrence.resolvedProjectIds ?? [],
      childTaskIds: [],
    },
  });
}

function postScheduleOutcomeReminder(input: {
  readonly cp: BotvisControlPlane;
  readonly reportConversationId: string;
  readonly childConversationId: string;
  readonly schedule: Automation;
  readonly occurrence: AutomationRun;
  readonly rootTask: Task;
  readonly status: "completed" | "failed" | "cancelled";
  readonly summary?: string | undefined;
  readonly error?: string | undefined;
}): void {
  const label = `${input.rootTask.source === "webhook" ? "Webhook" : "Schedule"} "${input.schedule.name}"`;
  const trimmedSummary = input.summary?.trim() ?? "";
  const content =
    input.status === "completed"
      ? trimmedSummary
        ? `${label} completed. ${trimmedSummary}`
        : `${label} completed.`
      : input.status === "cancelled"
        ? `${label} cancelled.`
        : trimmedSummary
          ? `${label} failed (${input.error ?? "error"}). ${trimmedSummary}`
          : `${label} failed (${input.error ?? "error"}).`;

  input.cp.store.inbox.addConversationMessage({
    conversationId: input.reportConversationId,
    senderType: "bot",
    senderId: input.schedule.botId,
    taskId: input.rootTask.id,
    kind: "task_card",
    content,
    metadata: {
      scheduleId: input.schedule.id,
      scheduleName: input.schedule.name,
      occurrenceId: input.occurrence.id,
      targetConversationId: input.childConversationId,
      scheduleOutcome: input.status,
      ...(input.error ? { error: input.error } : {}),
      ...(trimmedSummary ? { resultSummary: trimmedSummary } : {}),
    },
  });
}

export function makeBotWebhookHandler(cp: BotvisControlPlane): BotWebhookHandler {
  const running = new Map<string, Set<string>>();
  return {
    isRunning: (id) => running.has(id),
    enabled: (id) => cp.store.getBot(id)?.enabled === true,
    launch: Effect.fn("BotvisChatBridge.launchWebhook")(function* ({
      task,
      target,
      messageId,
      deliveryId,
      prompt,
      startedAt,
    }: Parameters<BotWebhookHandler["launch"]>[0]) {
      const bot = cp.store.getBot(target.id);
      if (!bot?.enabled) return yield* Effect.fail(new Error("Bot unavailable."));
      const key = NodeCrypto.createHash("sha256")
        .update(JSON.stringify([task.id, deliveryId]))
        .digest("hex");
      const id = "task_hook_" + key;
      const conversationId = "conv_hook_" + key;
      const threadId = ThreadId.make(botConversationThreadId(conversationId));
      if (cp.store.inbox.getTask(id)) return threadId;
      const active = running.get(task.id) ?? new Set<string>();
      const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
      const permission = resolveBotRuntimeMode(bot.permissionMode, systemDefaultRuntimeMode);
      const runtimeMode = isRuntimeModeAbove(task.runtimeMode, permission)
        ? permission
        : task.runtimeMode;
      const done = yield* Deferred.make<void>();
      const rootTask = cp.store.inbox.createTask({
        id,
        title: task.title,
        description: prompt,
        scope: "bot",
        assignedBotId: bot.id,
        source: "webhook",
        metadata: { webhookId: task.id, deliveryId, scheduledAt: startedAt },
      });
      const onSettled = () => {
        active.delete(id);
        if (!active.size && running.get(task.id) === active) running.delete(task.id);
        Deferred.doneUnsafe(done, Effect.void);
      };
      active.add(id);
      running.set(task.id, active);
      const launched = yield* launchBotvisScheduleOccurrence({
        cp,
        rootTask,
        childTasks: [],
        conversationId,
        webhook: { id: task.id, messageId, onSettled },
        schedule: {
          id: task.id,
          name: task.title,
          botId: bot.id,
          promptTemplate: prompt,
          executorOverride: {
            runtimeMode,
            ...(target.useBotModel
              ? {}
              : {
                  instanceId: task.modelSelection.instanceId,
                  model: task.modelSelection.model,
                  modelOptions: task.modelSelection.options,
                }),
          },
        },
        occurrence: { id: deliveryId, scheduledAt: startedAt },
      }).pipe(Effect.onError(() => Effect.sync(onSettled)));
      if (!launched) {
        onSettled();
        safeTransitionTaskStatus(cp, id, "failed", "Bot runtime unavailable");
        return yield* Effect.fail(new Error("Bot runtime unavailable."));
      }
      // The host holds its per-hook delivery permit until this effect finishes.
      if (target.concurrency === "queue") yield* Deferred.await(done);
      return threadId;
    }),
  };
}

const autoSettleCompletedSilentScheduleThread = Effect.fn(
  "BotvisChatBridge.autoSettleCompletedSilentScheduleThread",
)(function* (conversationId: string) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threadId = ThreadId.make(botConversationThreadId(conversationId));
  const shell = yield* threadsOpt.value
    .getThreadShell(threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (
    !shell ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    shell.settledOverride !== null ||
    shell.activeRunId !== null
  ) {
    return;
  }
  yield* threadsOpt.value
    .dispatch({
      type: "thread.auto-settle",
      commandId: CommandId.make(`botvis:sched:silent-settle:${conversationId}:${Date.now()}`),
      threadId: shell.id,
      snapshotAt: shell.updatedAt,
      settledAt: shell.latestRunCompletedAt ?? shell.updatedAt,
    })
    .pipe(Effect.ignore);
});

export const launchBotvisScheduleOccurrence = Effect.fn(
  "BotvisChatBridge.launchScheduleOccurrence",
)(function* (input: {
  readonly cp: BotvisControlPlane;
  readonly schedule: Automation;
  readonly occurrence: AutomationRun;
  readonly rootTask: Task;
  readonly childTasks: ReadonlyArray<Task>;
  readonly webhook?: {
    readonly id: ScheduledTaskId;
    readonly messageId: MessageId;
    readonly onSettled: () => void;
  };
  readonly conversationId?: string | undefined;
}) {
  const hasRuntime = yield* hasHostChatRuntime;
  if (!hasRuntime) return false;

  const { cp, schedule, occurrence, rootTask } = input;
  const bot = cp.store.getBot(schedule.botId);
  const executorSpec = schedule.executorOverride ?? undefined;

  // Always execute a scheduled run as 1 single Bot conversation turn inside an
  // isolated child conversation so the main Bot conversation only keeps concise
  // trigger/outcome summary cards.
  const hintProjectIds = (occurrence.resolvedProjectIds ?? []).slice(0, 5);
  const hintProjects = hintProjectIds
    .map((pid) => cp.store.getProject(pid))
    .filter((proj): proj is ProjectInstance => Boolean(proj && proj.status === "active"));

  const reportConversationId = resolveScheduleReportConversationId(cp, schedule);
  const existingTargetConvId =
    typeof rootTask.metadata?.targetConversationId === "string" &&
    rootTask.metadata.targetConversationId.trim().length > 0
      ? rootTask.metadata.targetConversationId.trim()
      : null;
  const childConversationId =
    input.conversationId?.trim() ||
    existingTargetConvId ||
    buildScheduleChildConversationId(rootTask.id);
  const childTitle = `${schedule.name} · ${formatScheduleRunStamp(occurrence.scheduledAt)}`;
  cp.store.inbox.createConversation({
    id: childConversationId,
    title: childTitle,
    scope: "bot",
    botId: schedule.botId,
  });

  const notifyPolicy = schedule.notifyPolicy ?? "always";
  const startsSilent = !input.webhook && notifyPolicy !== "always";
  const setOccurrenceSilent = (silent: boolean) => {
    if (input.webhook) return;
    if (!cp.store.schedules.getScheduleOccurrence(occurrence.id)) return;
    const updatedOcc = cp.store.schedules.updateOccurrenceSilent(occurrence.id, silent);
    cp.publishDomainEvent("schedule", updatedOcc.scheduleId, "schedule.occurrence_updated", {
      occurrence: updatedOcc,
    });
  };

  if (!startsSilent) {
    ensureScheduleTriggerCardInReportConversation({
      cp,
      reportConversationId,
      childConversationId,
      schedule,
      occurrence,
      rootTask,
    });
  }

  const promptBody = schedule.promptTemplate.trim() || schedule.name;
  const executionPrompt =
    notifyPolicy === "on_report" && !input.webhook
      ? appendSilentReportGuidance(promptBody)
      : promptBody;

  const userMessage = cp.store.inbox.addConversationMessage({
    conversationId: childConversationId,
    senderType: "user",
    senderId: "local-user",
    taskId: rootTask.id,
    kind: "text",
    content: promptBody,
    metadata: {
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      occurrenceId: occurrence.id,
      reportConversationId,
      source: input.webhook ? "webhook" : "schedule",
    },
  });

  const pendingReply = cp.store.inbox.addConversationMessage({
    conversationId: childConversationId,
    senderType: "bot",
    senderId: schedule.botId,
    taskId: rootTask.id,
    kind: "text",
    content: "",
    metadata: {
      status: "pending",
      scheduleId: schedule.id,
      occurrenceId: occurrence.id,
      reportConversationId,
    },
  });

  // BotvisBotChatView deduplicates the inbox row against the host thread by message id.
  cp.store.inbox.updateConversationMessage(userMessage.id, {
    metadata: {
      hostMessageId: input.webhook?.messageId ?? `botvis:msg:${pendingReply.id}`,
    },
  });

  patchTaskMetadata(cp, rootTask.id, {
    targetConversationId: childConversationId,
    reportConversationId,
    scheduleOwnerPid: process.pid,
    threadId: `botvis:conv:${childConversationId}`,
  });
  activeScheduleTaskIds.add(rootTask.id);
  safeTransitionTaskStatus(cp, rootTask.id, "in_progress");

  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const effectiveScheduleRuntimeMode = resolveScheduleRuntimeMode(
    executorSpec,
    bot?.permissionMode,
    systemDefaultRuntimeMode,
  );

  const hasExplicitScheduleModel = Boolean(pickExplicitModelExecutorSpec(executorSpec));
  const usesSystemScheduleDefaults = !input.webhook && !hasExplicitScheduleModel;
  const triedInstanceIds = new Set<ProviderInstanceId>();
  let fallbackAttempted = false;
  let initialModelOverride: DynamicExecutorSpec | undefined;

  if (usesSystemScheduleDefaults) {
    const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
    const availableProviders = Option.isSome(providersOpt)
      ? yield* providersOpt.value.getProviders.pipe(Effect.orElseSucceed(() => []))
      : [];
    const currentSettings: ServerSettings | null = yield* readServerSettings;
    const preResolved = resolvePrimaryThenFallbackScheduleSelection({
      primarySelection: currentSettings?.defaultModelSelection ?? null,
      primaryAccountMode: currentSettings?.defaultModelAccountMode ?? "auto",
      settings: currentSettings,
      providers: availableProviders,
      projectId: null,
      nowMs: Date.now(),
    });
    if (preResolved) {
      triedInstanceIds.add(preResolved.selection.instanceId);
      initialModelOverride = {
        instanceId: String(preResolved.selection.instanceId),
        model: preResolved.selection.model,
        ...(preResolved.selection.options && preResolved.selection.options.length > 0
          ? { modelOptions: preResolved.selection.options }
          : {}),
      };
      if (preResolved.tier === "fallback") {
        fallbackAttempted = true;
        patchTaskMetadata(cp, rootTask.id, {
          fallbackUsed: true,
          fallbackReason: preResolved.fallbackReason,
          fallbackFromInstanceId: currentSettings?.defaultModelSelection?.instanceId ?? null,
          fallbackFromModel: currentSettings?.defaultModelSelection?.model ?? null,
          fallbackToInstanceId: String(preResolved.selection.instanceId),
          fallbackToModel: preResolved.selection.model,
        });
      }
    }
  }

  const finalizeScheduleOutcome = (
    outcome: BotvisChatTurnOutcome,
    usedFallback: boolean,
  ): boolean => {
    let settledSilently = false;
    try {
      activeScheduleTaskIds.delete(rootTask.id);
      const silentCheckText = outcome.finalMessageText ?? outcome.text;
      const replyIsSilent = !outcome.hasInteractiveCard && isSilentScheduleReply(silentCheckText);
      const summarySource =
        outcome.finalMessageText && !outcome.finalMessageText.includes("<<<BOTVIS_")
          ? outcome.finalMessageText
          : outcome.text;
      const rawSummary = summarySource.trim().slice(0, 240);
      const summary = replyIsSilent ? "" : rawSummary;
      if (outcome.status === "completed") {
        const shouldRemainSilent =
          !input.webhook &&
          (notifyPolicy === "on_failure" || (notifyPolicy === "on_report" && replyIsSilent));
        if (summary || usedFallback) {
          patchTaskMetadata(cp, rootTask.id, {
            ...(summary ? { resultSummary: summary } : {}),
            ...(usedFallback ? { fallbackSucceeded: true } : {}),
          });
        }
        if (shouldRemainSilent) {
          setOccurrenceSilent(true);
          safeTransitionTaskStatus(cp, rootTask.id, "done");
          settledSilently = true;
        } else {
          if (startsSilent) {
            setOccurrenceSilent(false);
          }
          postScheduleOutcomeReminder({
            cp,
            reportConversationId,
            childConversationId,
            schedule,
            occurrence,
            rootTask,
            status: "completed",
            summary,
          });
          safeTransitionTaskStatus(cp, rootTask.id, "done");
        }
      } else {
        if (startsSilent) {
          setOccurrenceSilent(false);
        }
        const errMsg =
          outcome.error === "timeout"
            ? "Scheduled run timed out"
            : outcome.status === "cancelled"
              ? "Scheduled run cancelled"
              : `Scheduled run ${outcome.error ?? "failed"}`;
        patchTaskMetadata(cp, rootTask.id, {
          ...(summary ? { resultSummary: summary } : {}),
          ...(usedFallback ? { fallbackSucceeded: false } : {}),
          error: outcome.error ?? outcome.status,
        });
        postScheduleOutcomeReminder({
          cp,
          reportConversationId,
          childConversationId,
          schedule,
          occurrence,
          rootTask,
          status: outcome.status === "cancelled" ? "cancelled" : "failed",
          summary,
          error: outcome.error ?? outcome.status,
        });
        safeTransitionTaskStatus(cp, rootTask.id, "failed", errMsg);
      }
    } finally {
      input.webhook?.onSettled();
    }
    return settledSilently;
  };

  const launchFallbackRetry = Effect.fn("BotvisChatBridge.launchScheduleFallbackRetry")(function* (
    failureReason: string,
  ) {
    if (!usesSystemScheduleDefaults || fallbackAttempted) return false;
    const latestReply = cp.store.inbox.getConversationMessage(pendingReply.id);
    const triedFromMeta =
      typeof latestReply?.metadata?.instanceId === "string" &&
      latestReply.metadata.instanceId.trim().length > 0
        ? ProviderInstanceId.make(latestReply.metadata.instanceId.trim())
        : null;
    if (triedFromMeta) {
      triedInstanceIds.add(triedFromMeta);
    }
    const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
    const availableProviders = Option.isSome(providersOpt)
      ? yield* providersOpt.value.getProviders.pipe(Effect.orElseSucceed(() => []))
      : [];
    const currentSettings: ServerSettings | null = yield* readServerSettings;
    const fromModel =
      (typeof latestReply?.metadata?.model === "string" ? latestReply.metadata.model : null) ??
      initialModelOverride?.model ??
      currentSettings?.defaultModelSelection?.model ??
      null;

    const fallbackResolved = resolveScheduleFallbackRetrySelection({
      failedModel: fromModel,
      settings: currentSettings,
      providers: availableProviders,
      projectId: null,
      nowMs: Date.now(),
      excludedInstanceIds: triedInstanceIds,
    });
    if (!fallbackResolved) return false;

    fallbackAttempted = true;
    triedInstanceIds.add(fallbackResolved.selection.instanceId);
    const fromInstanceId =
      triedFromMeta ?? currentSettings?.defaultModelSelection?.instanceId ?? null;
    patchTaskMetadata(cp, rootTask.id, {
      fallbackUsed: true,
      fallbackReason: failureReason,
      fallbackFromInstanceId: fromInstanceId ? String(fromInstanceId) : null,
      fallbackFromModel: fromModel,
      fallbackToInstanceId: String(fallbackResolved.selection.instanceId),
      fallbackToModel: fallbackResolved.selection.model,
    });

    const fallbackReply = cp.store.inbox.addConversationMessage({
      conversationId: childConversationId,
      senderType: "bot",
      senderId: schedule.botId,
      taskId: rootTask.id,
      kind: "text",
      content: "",
      metadata: {
        status: "pending",
        scheduleId: schedule.id,
        occurrenceId: occurrence.id,
        reportConversationId,
        fallbackAttempt: true,
        fallbackReason: failureReason,
        fallbackFromInstanceId: fromInstanceId ? String(fromInstanceId) : null,
        fallbackFromModel: fromModel,
      },
    });
    cp.publishDomainEvent("conversation", childConversationId, "conversation.message_created", {
      conversationId: childConversationId,
      messageId: fallbackReply.id,
    });

    const launchedFallback = yield* launchBotvisChatTurn({
      cp,
      conversationId: childConversationId,
      replyMessageId: fallbackReply.id,
      bot,
      userContent: executionPrompt,
      hintProjects,
      attempt: 2,
      freshContext: true,
      modelDefaults: "system",
      executorSpec: {
        ...executorSpec,
        instanceId: String(fallbackResolved.selection.instanceId),
        model: fallbackResolved.selection.model,
        ...(fallbackResolved.selection.options && fallbackResolved.selection.options.length > 0
          ? { modelOptions: fallbackResolved.selection.options }
          : {}),
        runtimeMode: effectiveScheduleRuntimeMode,
      },
      onComplete: (fallbackOutcome) => {
        if (finalizeScheduleOutcome(fallbackOutcome, true)) {
          return autoSettleCompletedSilentScheduleThread(childConversationId);
        }
      },
    });
    return launchedFallback;
  });

  const launched = yield* launchBotvisChatTurn({
    cp,
    conversationId: childConversationId,
    replyMessageId: pendingReply.id,
    bot,
    userContent: executionPrompt,
    hintProjects,
    webhook: input.webhook,
    modelDefaults: input.webhook ? "bot" : "system",
    executorSpec: {
      ...executorSpec,
      ...initialModelOverride,
      runtimeMode: effectiveScheduleRuntimeMode,
    },
    onComplete: (outcome) => {
      if (outcome.status === "failed" && usesSystemScheduleDefaults && !fallbackAttempted) {
        return Effect.gen(function* () {
          const retried = yield* launchFallbackRetry(outcome.error ?? "failed");
          if (!retried) {
            finalizeScheduleOutcome(outcome, false);
          }
        });
      }
      if (finalizeScheduleOutcome(outcome, fallbackAttempted)) {
        return autoSettleCompletedSilentScheduleThread(childConversationId);
      }
    },
  });

  if (!launched) {
    const retried = yield* launchFallbackRetry("launch_failed");
    if (retried) return true;
    activeScheduleTaskIds.delete(rootTask.id);
    if (startsSilent) {
      setOccurrenceSilent(false);
    }
    const errMsg = "No available model provider configured to run schedule";
    cp.store.inbox.updateConversationMessage(pendingReply.id, {
      content: errMsg,
      metadata: {
        status: "error",
        scheduleId: schedule.id,
        occurrenceId: occurrence.id,
        reportConversationId,
        error: errMsg,
      },
    });
    patchTaskMetadata(cp, rootTask.id, { error: errMsg });
    postScheduleOutcomeReminder({
      cp,
      reportConversationId,
      childConversationId,
      schedule,
      occurrence,
      rootTask,
      status: "failed",
      error: errMsg,
    });
    safeTransitionTaskStatus(cp, rootTask.id, "failed", errMsg);
  }
  return launched;
});

function buildOccurrenceOutcomeMessageContent(input: {
  readonly scheduleName: string;
  readonly occurrence: ScheduleOccurrence;
  readonly rootTask: Task | null;
}): string {
  const { scheduleName, occurrence, rootTask } = input;
  const resultSummary =
    typeof rootTask?.metadata?.resultSummary === "string"
      ? rootTask.metadata.resultSummary.trim()
      : "";
  const errorText =
    occurrence.error?.trim() ||
    (typeof rootTask?.metadata?.error === "string" ? rootTask.metadata.error.trim() : "") ||
    "";

  if (occurrence.status === "failed") {
    const parts = [
      `定时任务「${scheduleName}」执行失败。`,
      errorText ? `失败原因：${errorText}` : "",
      resultSummary ? `摘要：${resultSummary}` : "",
    ].filter(Boolean);
    return parts.join("\n\n");
  }
  if (occurrence.status === "skipped") {
    return errorText
      ? `本次定时任务「${scheduleName}」已跳过：${errorText}`
      : `本次定时任务「${scheduleName}」已跳过。`;
  }
  if (occurrence.status === "completed") {
    if (resultSummary) return resultSummary;
    if (occurrence.contextSummary?.trim()) return occurrence.contextSummary.trim();
    return `定时任务「${scheduleName}」已执行完成。`;
  }
  if (occurrence.status === "pending") {
    return `定时任务「${scheduleName}」排队等待执行中…`;
  }
  return `定时任务「${scheduleName}」正在执行中…`;
}

export const ensureScheduleOccurrenceSession = Effect.fn(
  "BotvisChatBridge.ensureScheduleOccurrenceSession",
)(function* (cp: BotvisControlPlane, occurrenceId: string) {
  const occurrence = cp.store.schedules.getScheduleOccurrence(occurrenceId);
  if (!occurrence) {
    return null;
  }
  const schedule = cp.store.schedules.getSchedule(occurrence.scheduleId);
  const rootTask = occurrence.rootTaskId ? cp.store.inbox.getTask(occurrence.rootTaskId) : null;
  const botId = occurrence.botId ?? schedule?.botId ?? rootTask?.assignedBotId ?? "bot-default";
  const scheduleName =
    schedule?.name ?? rootTask?.title.replace(/^\[Schedule\]\s*/i, "") ?? occurrence.scheduleId;

  const recordedTargetConvId =
    typeof rootTask?.metadata?.targetConversationId === "string" &&
    rootTask.metadata.targetConversationId.trim().length > 0
      ? rootTask.metadata.targetConversationId.trim()
      : null;

  let conversation = recordedTargetConvId
    ? cp.store.inbox.getConversation(recordedTargetConvId)
    : null;

  const targetConvId =
    conversation?.id ??
    (occurrence.rootTaskId
      ? buildScheduleChildConversationId(occurrence.rootTaskId)
      : `${SCHEDULE_CHILD_CONVERSATION_PREFIX}occ_${occurrence.id}`);

  if (!conversation) {
    conversation = cp.store.inbox.getConversation(targetConvId);
  }

  let created = false;
  if (!conversation) {
    const title = `${scheduleName} · ${formatScheduleRunStamp(occurrence.scheduledAt)}`;
    conversation = cp.store.inbox.createConversation({
      id: targetConvId,
      title,
      scope: "bot",
      botId,
    });
    created = true;
  }

  const existingMessages = cp.store.inbox.listConversationMessages(conversation.id, 10);
  if (existingMessages.length === 0) {
    const promptBody =
      schedule?.promptTemplate.trim() || rootTask?.description?.trim() || scheduleName;
    cp.store.inbox.addConversationMessage({
      conversationId: conversation.id,
      senderType: "user",
      senderId: "local-user",
      taskId: rootTask?.id,
      kind: "text",
      content: promptBody,
      metadata: {
        scheduleId: occurrence.scheduleId,
        scheduleName,
        occurrenceId: occurrence.id,
        source: "schedule",
      },
    });
    cp.store.inbox.addConversationMessage({
      conversationId: conversation.id,
      senderType: "bot",
      senderId: botId,
      taskId: rootTask?.id,
      kind: "text",
      content: buildOccurrenceOutcomeMessageContent({ scheduleName, occurrence, rootTask }),
      metadata: {
        status: occurrence.status === "failed" ? "error" : occurrence.status,
        scheduleId: occurrence.scheduleId,
        scheduleName,
        occurrenceId: occurrence.id,
        ...(occurrence.error ? { error: occurrence.error } : {}),
      },
    });
  }

  if (rootTask) {
    patchTaskMetadata(cp, rootTask.id, {
      targetConversationId: conversation.id,
      threadId: botConversationThreadId(conversation.id),
    });
  }

  const hasRuntime = yield* hasHostChatRuntime;
  let threadId = botConversationThreadId(conversation.id);
  if (hasRuntime) {
    const ensured = yield* ensureBotvisConversationThread(cp, conversation.id).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (ensured?.threadId) {
      threadId = ensured.threadId;
    }
  }

  return {
    conversation,
    botId,
    threadId,
    created,
  };
});

const BOTVIS_SCHEDULE_TICK_MS = 30_000;

export const startBotvisScheduleRunner = Effect.fn("BotvisChatBridge.scheduleRunner")(function* (
  cp: BotvisControlPlane,
) {
  // Wait briefly for host services and provider registry to initialize.
  yield* Effect.sleep("5 seconds");

  while (true) {
    const hasRuntime = yield* hasHostChatRuntime;
    if (hasRuntime) {
      yield* reconcileScheduleOccurrencesForHost(cp).pipe(Effect.ignore);
      const dueResults = cp.store.schedules.evaluateDueSchedules();
      for (const due of dueResults) {
        const schedule = cp.store.schedules.getSchedule(due.scheduleId);
        if (!schedule) continue;
        for (const occ of due.triggeredOccurrences) {
          if (occ.status === "skipped" || !occ.rootTaskId) continue;
          const rootTask = cp.store.inbox.getTask(occ.rootTaskId);
          if (!rootTask) continue;
          const childTasks = cp.store.inbox.listTasks({
            parentTaskId: rootTask.id,
            includeArchived: true,
          });
          cp.publishDomainEvent("schedule", schedule.id, "schedule.triggered", {
            occurrenceId: occ.id,
            rootTaskId: rootTask.id,
            resolvedProjectIds: occ.resolvedProjectIds ?? [],
            childCount: childTasks.length,
          });
          yield* launchBotvisScheduleOccurrence({
            cp,
            schedule,
            occurrence: occ,
            rootTask,
            childTasks,
          }).pipe(Effect.ignore);
        }
      }
    }
    yield* Effect.sleep(`${BOTVIS_SCHEDULE_TICK_MS} millis`);
  }
});

export const stopAllActiveBotvisScheduleRuns = Effect.fn(
  "BotvisChatBridge.stopAllActiveScheduleRuns",
)(function* (
  cp: BotvisControlPlane,
  options: {
    readonly titleContains?: string | undefined;
    readonly archiveThreads?: boolean | undefined;
  } = {},
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  let interruptedThreads = 0;
  let archivedThreads = 0;
  let cancelledTasks = 0;

  // 1. Cancel any open schedule-originated Botvis tasks.
  const allOpenTasks = cp.store.inbox
    .listTasks({ limit: 500 })
    .filter(
      (task) =>
        (task.source === "schedule" || task.scheduleId !== null) &&
        task.status !== "done" &&
        task.status !== "failed" &&
        task.status !== "cancelled",
    );
  for (const task of allOpenTasks) {
    if (options.titleContains && !task.title.includes(options.titleContains)) continue;
    activeScheduleTaskIds.delete(task.id);
    yield* cancelBotvisTaskSession(cp, task.id).pipe(Effect.ignore);
    safeTransitionTaskStatus(cp, task.id, "cancelled", "Stopped by user");
    cancelledTasks += 1;
  }

  // 2. Interrupt (and optionally archive) active host threads spawned by Botvis task sessions.
  if (Option.isSome(threadsOpt)) {
    const threads = threadsOpt.value;
    const shell = yield* threads
      .getShellSnapshot({ location: "active" })
      .pipe(Effect.orElseSucceed(() => null));
    if (shell) {
      for (const thread of shell.threads) {
        const isBotvisTaskThread = String(thread.id).startsWith("botvis:task:");
        const matchesTitle = options.titleContains
          ? thread.title.includes(options.titleContains)
          : false;
        if (!isBotvisTaskThread && !matchesTitle) continue;
        if (options.titleContains && !thread.title.includes(options.titleContains)) continue;

        const hasLiveRun = thread.activeRunId !== null;
        if (hasLiveRun || isBotvisTaskThread) {
          yield* threads
            .interruptThread({
              projectId: thread.projectId,
              commandId: CommandId.make(`botvis:stop-sched:${String(thread.id)}:${Date.now()}`),
              threadId: thread.id,
              ...(thread.activeRunId ? { runId: thread.activeRunId } : {}),
              reason: "Scheduled task runs stopped by user",
            })
            .pipe(Effect.ignore);
          if (hasLiveRun) {
            interruptedThreads += 1;
          }
        }

        if (options.archiveThreads) {
          yield* threads
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`botvis:archive-sched:${String(thread.id)}:${Date.now()}`),
              threadId: thread.id,
            })
            .pipe(Effect.ignore);
          archivedThreads += 1;
        }
      }
    }
  }

  // 3. Reconcile all remaining active schedule occurrences.
  const reconciled = cp.store.schedules.reconcileActiveOccurrences(undefined, {
    clearInactive: true,
    reason: "Stopped by user",
  });
  for (const occ of reconciled) {
    cp.publishDomainEvent("schedule", occ.scheduleId, "schedule.occurrence_updated", {
      occurrence: occ,
    });
  }

  return {
    interruptedThreads,
    archivedThreads,
    cancelledTasks,
    reconciledOccurrences: reconciled.length,
  };
});

function suggestReplyMemory(
  cp: BotvisControlPlane,
  input: {
    bot: BotProfile | null;
    task: Task | null;
    conversationId: string | null;
    projectId: string | null;
    text: string;
    sourceRef: string;
  },
) {
  const { bot, task, conversationId } = input;
  if (!bot || !input.text.trim() || (task?.assignedBotId && task.assignedBotId !== bot.id))
    return null;
  if (!inheritedSchedulePolicy(cp.store, task, conversationId).includeMemories) return null;
  const ids = task?.metadata?.resolvedProjectIds;
  const projectId =
    task?.primaryProjectId ??
    input.projectId ??
    (Array.isArray(ids) && ids.length === 1 && typeof ids[0] === "string" ? ids[0] : null);
  if (projectId && !cp.store.resolveBotManagedProjects(bot).some((p) => p.id === projectId))
    return null;
  const recorded = captureCompletionMemory(cp.store, { ...input, projectId, taskId: task?.id });
  if (recorded) cp.publishDomainEvent("memory", recorded.id, "memory.saved", { memory: recorded });
  return recorded;
}

function suggestTaskMemory(
  cp: BotvisControlPlane,
  task: Task,
  reply: { id: string; text: string } | undefined,
) {
  if (!task.assignedBotId || !reply) return;
  suggestReplyMemory(cp, {
    bot: cp.store.getBot(task.assignedBotId),
    task,
    conversationId: task.sourceConversationId,
    projectId: task.primaryProjectId,
    text: reply.text,
    sourceRef: `reply:botvis:task:${task.id}:${reply.id}`,
  });
}

/**
 * Deterministic turn-end Git dirty check for a Bot's associated Managed Systems.
 * Whenever any owned system's `repo/` has uncommitted edits or unreleased commits relative to
 * `releases/current/`, returns a `BotSystemReleaseCard` so the UI renders `[Test & Release] / [View Diff] / [Revert]`
 * without relying on the AI remembering to call a release tool.
 */
export function detectBotDirtySystemsReleaseCard(
  cp: BotvisControlPlane,
  botId: string | null | undefined,
): BotSystemReleaseCard | null {
  if (!botId) return null;
  let ownedSystems;
  try {
    ownedSystems = cp.managedSystems.listSystems({ botId });
  } catch {
    return null;
  }
  if (ownedSystems.length === 0) return null;

  const dirtyItems: BotSystemReleaseCard["systems"] = [];
  for (const sys of ownedSystems) {
    try {
      const status = cp.managedSystems.getRepoDirtyStatus(sys.id);
      if (status.dirty) {
        dirtyItems.push({
          systemId: sys.id,
          slug: sys.slug,
          name: sys.name,
          changedFiles: status.changedFiles,
          hasUncommittedChanges: status.hasUncommittedChanges,
          hasUnreleasedCommits: status.hasUnreleasedCommits,
          activeReleaseId: status.activeReleaseId,
          summary: status.summary,
        });
      }
    } catch {
      // Ignore individual system git inspection errors so turn completion is never blocked.
    }
  }
  if (dirtyItems.length === 0) return null;
  return {
    id: `relcard_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
    systems: dirtyItems,
    detectedAt: cp.nowDate().toISOString(),
  };
}

function finalizeBotAssistantCompletion(input: {
  readonly memoryText: string | undefined;
  readonly cp: BotvisControlPlane;
  readonly bot: BotProfile | null;
  readonly conversationId: string;
  readonly threadId: string;
  readonly projectId: string | null;
  readonly replyMessageId: string;
  readonly quickCommandMessageId?: string | undefined;
  readonly enrichmentMessageId: string;
  readonly rawText: string;
  readonly managedProjects: ReadonlyArray<ProjectInstance>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly finalProcess: BotChatProcessSummary;
  readonly existingMetadata?: Record<string, unknown> | undefined;
  readonly fallbackChoiceCard?: unknown;
}): {
  readonly finalContent: string;
  readonly completionMetadata: Record<string, unknown>;
} {
  const parsedAction = extractBotProjectAction(input.rawText, input.managedProjects);
  const parsedQuickCommand = extractBotQuickCommandProposal(parsedAction.text, {
    defaultScope: "bot",
    defaultBotId: input.bot?.id ?? null,
    availableProjects: input.managedProjects,
  });
  const parsedChoice = extractBotChoiceCard(parsedQuickCommand.text);
  const parsedForm = extractBotFormCard(parsedChoice.text);
  const resolvedProjectAction =
    input.existingMetadata?.projectAction &&
    typeof input.existingMetadata.projectAction === "object"
      ? (input.existingMetadata.projectAction as NonNullable<
          ReturnType<typeof extractBotProjectAction>["projectAction"]
        >)
      : parsedAction.projectAction;
  let resolvedQuickCommandProposal =
    input.existingMetadata?.quickCommandProposal &&
    typeof input.existingMetadata.quickCommandProposal === "object"
      ? (input.existingMetadata.quickCommandProposal as NonNullable<
          ReturnType<typeof createQuickCommandProposalSafe>
        >)
      : null;

  if (!resolvedQuickCommandProposal && parsedQuickCommand.proposal) {
    const uniqueProjIds = new Set(
      parsedQuickCommand.proposal.items
        .map((item) => item.projectId)
        .filter((v): v is string => Boolean(v)),
    );
    const proposalProjectId = uniqueProjIds.size === 1 ? [...uniqueProjIds][0]! : null;
    const proposalWorkspaceRoot = proposalProjectId
      ? (parsedQuickCommand.proposal.items.find((i) => i.projectId === proposalProjectId)
          ?.workspaceRoot ?? null)
      : null;
    resolvedQuickCommandProposal = createQuickCommandProposalSafe(input.cp, {
      scope: parsedQuickCommand.proposal.scope,
      botId: input.bot?.id ?? null,
      conversationId: input.conversationId,
      threadId: input.threadId,
      projectId: proposalProjectId,
      workspaceRoot: proposalWorkspaceRoot,
      messageId: input.quickCommandMessageId ?? input.enrichmentMessageId,
      reason: parsedQuickCommand.proposal.reason,
      items: parsedQuickCommand.proposal.items,
    });
  }

  const proposedPlanMarkdown = extractProposedPlanMarkdown(input.turnItems);
  const choiceCard =
    parsedChoice.choiceCard ??
    (input.fallbackChoiceCard && typeof input.fallbackChoiceCard === "object"
      ? (input.fallbackChoiceCard as NonNullable<
          ReturnType<typeof extractBotChoiceCard>["choiceCard"]
        >)
      : null);

  const formCard =
    parsedForm.formCard ??
    (input.existingMetadata?.formCard && typeof input.existingMetadata.formCard === "object"
      ? (input.existingMetadata.formCard as NonNullable<
          ReturnType<typeof extractBotFormCard>["formCard"]
        >)
      : null);

  const systemReleaseCard = detectBotDirtySystemsReleaseCard(input.cp, input.bot?.id ?? null);

  const completionMetadata: Record<string, unknown> = {
    status: "completed",
    process: input.finalProcess,
    ...(proposedPlanMarkdown ? { proposedPlanMarkdown } : {}),
    ...(choiceCard ? { choiceCard } : {}),
    ...(formCard ? { formCard } : {}),
    ...(systemReleaseCard ? { systemReleaseCard } : {}),
    ...(resolvedProjectAction
      ? { projectAction: resolvedProjectAction, hostMessageId: input.enrichmentMessageId }
      : {}),
    ...(resolvedQuickCommandProposal ? { quickCommandProposal: resolvedQuickCommandProposal } : {}),
  };

  const taskId =
    input.cp.store.inbox.getConversationMessage(input.replyMessageId)?.taskId ??
    (input.conversationId.startsWith("conv_sched_")
      ? input.conversationId.slice("conv_sched_".length)
      : null);
  try {
    collectAssetsFromAssistantText(input.cp, {
      botId: input.bot?.id ?? null,
      conversationId: input.conversationId,
      messageId: input.enrichmentMessageId ?? input.replyMessageId,
      text: input.memoryText ?? "",
    });
  } catch {
    // Best-effort auto-collection must never block assistant message completion.
  }
  const autoRecordedMemory =
    !proposedPlanMarkdown && input.memoryText
      ? suggestReplyMemory(input.cp, {
          bot: input.bot,
          conversationId: input.conversationId,
          projectId: input.projectId,
          task: taskId ? input.cp.store.inbox.getTask(taskId) : null,
          sourceRef: `reply:${input.threadId}:${input.enrichmentMessageId}`,
          text: input.memoryText,
        })
      : null;
  if (
    autoRecordedMemory ||
    proposedPlanMarkdown ||
    choiceCard ||
    formCard ||
    systemReleaseCard ||
    resolvedQuickCommandProposal
  ) {
    input.cp.store.inbox.upsertThreadTurnContext({
      threadId: input.threadId,
      messageId: input.enrichmentMessageId,
      botId: input.bot?.id ?? null,
      projectId: input.projectId,
      patch: {
        ...(autoRecordedMemory ? { autoRecordedMemoryIds: [autoRecordedMemory.id] } : {}),
        ...(proposedPlanMarkdown ? { proposedPlanMarkdown } : {}),
        ...(choiceCard ? { choiceCard } : {}),
        ...(formCard ? { formCard } : {}),
        ...(systemReleaseCard ? { systemReleaseCard } : {}),
        ...(resolvedQuickCommandProposal
          ? {
              quickCommandProposal: resolvedQuickCommandProposal,
              quickCommandProposalIds: [resolvedQuickCommandProposal.id],
            }
          : {}),
      },
    });
    input.cp.publishDomainEvent("thread", input.threadId, "thread.context_updated", {
      threadId: input.threadId,
      messageId: input.enrichmentMessageId,
      conversationId: input.conversationId,
    });
  }

  const fallbackProposalText =
    parsedQuickCommand.proposal && resolvedQuickCommandProposal
      ? parsedQuickCommand.proposal.reason || "Proposed quick commands"
      : "";
  const finalContent =
    parsedForm.text || fallbackProposalText || input.rawText || "(Empty response)";

  return {
    finalContent,
    completionMetadata,
  };
}

function forkConversationId(threadId: string): string | null {
  if (isLegacyBotForkId(threadId)) return threadId;
  return /^botvis:conv:(conv_fork_[^:]+)$/u.exec(threadId)?.[1] ?? null;
}

function registerBotFork(
  cp: BotvisControlPlane,
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "id"
    | "projectId"
    | "title"
    | "lineage"
    | "createdAt"
    | "updatedAt"
    | "archivedAt"
    | "deletedAt"
  >,
) {
  const { lineage, id } = thread;
  if (
    thread.projectId !== BOTVIS_CHAT_PROJECT_ID ||
    thread.archivedAt ||
    thread.deletedAt ||
    lineage.relationshipToParent !== "fork" ||
    lineage.sideChat ||
    !lineage.parentThreadId
  )
    return null;
  const conversationId = forkConversationId(id);
  if (!conversationId) return null;
  const conversations = cp.store.inbox.listConversations();
  const existing = conversations.find((c) => c.id === conversationId);
  if (existing) return existing;
  const parent = lineage.parentThreadId;
  const sourceId = parent.startsWith("botvis:conv:")
    ? parent.slice("botvis:conv:".length).split(":")[0]
    : isLegacyBotForkId(parent)
      ? String(parent)
      : null;
  const source = conversations.find((c) => c.id === sourceId);
  if (!source?.botId) return null;
  const conversation = cp.store.inbox.createConversation({
    id: conversationId,
    title: thread.title,
    botId: source.botId,
    scope: source.scope,
    projectId: source.projectId,
    createdAt: DateTime.formatIso(thread.createdAt),
    updatedAt: DateTime.formatIso(thread.updatedAt),
  });
  cp.publishDomainEvent("conversation", conversation.id, "conversation.created", { conversation });
  return conversation;
}

export const ensureBotvisConversationThread = Effect.fn(
  "BotvisChatBridge.ensureConversationThread",
)(function* (
  cp: BotvisControlPlane,
  conversationId: string,
  options?: {
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly modelDefaults?: "bot" | "system" | undefined;
    readonly executorSpec?: DynamicExecutorSpec | undefined;
  },
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  // The client can see the committed fork before the event watcher consumes thread.created.
  if (conversationId.startsWith("conv_fork_") || isLegacyBotForkId(conversationId)) {
    const threadId = ThreadId.make(botConversationThreadId(conversationId));
    const shell = Option.isSome(threadsOpt)
      ? yield* threadsOpt.value.getThreadShell(threadId)
      : null;
    const conversation = shell && registerBotFork(cp, shell);
    if (!conversation || conversation.id !== conversationId) {
      return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found.`));
    }
    return {
      projectId: String(shell.projectId),
      threadId: String(threadId),
      created: false,
      conversation,
    };
  }
  const conv = cp.store.inbox.getConversation(conversationId);
  if (!conv) {
    return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found.`));
  }
  const bot = conv.botId ? cp.store.getBot(conv.botId) : null;

  const projectsOpt = yield* Effect.serviceOption(ProjectService);
  const providersOpt = yield* Effect.serviceOption(ProviderRegistry);
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig);

  if (Option.isNone(threadsOpt) || Option.isNone(projectsOpt)) {
    return yield* Effect.fail(new Error("Thread management service is unavailable."));
  }
  const threads = threadsOpt.value;
  const projects = projectsOpt.value;

  const baseDir = Option.isSome(serverConfigOpt)
    ? serverConfigOpt.value.baseDir
    : cp.dataDirLayout.dataDir;
  const workspaceRoot = NodePath.join(baseDir, BOTVIS_CHAT_PROJECT_FOLDER);
  const project = yield* ensureBotvisChatHostProject(projects, workspaceRoot);

  const availableProviders = Option.isSome(providersOpt)
    ? yield* providersOpt.value.getProviders.pipe(Effect.orElseSucceed(() => []))
    : [];
  const systemDefaultSelection = yield* readSystemDefaultModelSelection;
  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const modelDefaults = options?.modelDefaults ?? "bot";
  const resolved = resolveHostModelSelection(
    availableProviders,
    options?.executorSpec ?? {},
    modelDefaults === "system" ? null : bot,
    systemDefaultSelection,
  );
  const modelSelection: ModelSelection = resolved?.modelSelection ??
    systemDefaultSelection ?? {
      instanceId: ProviderInstanceId.make(
        normalizeProviderId(
          modelDefaults === "system" ? "codex" : bot?.defaultProvider || bot?.provider || "codex",
        ),
      ),
      model:
        modelDefaults === "system"
          ? "gpt-5.4"
          : bot?.defaultModel?.trim() || bot?.model?.trim() || "gpt-5.4",
    };
  const runtimeMode: RuntimeMode =
    options?.runtimeMode && VALID_RUNTIME_MODES.has(options.runtimeMode)
      ? options.runtimeMode
      : resolveBotRuntimeMode(bot?.permissionMode, systemDefaultRuntimeMode);
  const threadTitle =
    conv.title.trim() && conv.title.trim() !== "New Conversation"
      ? conv.title.trim()
      : (bot?.name ?? "Botvis");

  const baseThreadId = ThreadId.make(botConversationThreadId(conversationId));
  const baseCommandId = CommandId.make(`botvis:thread:create:${conversationId}`);
  const { threadId: resolvedThreadId, created } = yield* resolveOrCreateBotvisHostThread({
    threads,
    projectId: project.id,
    baseThreadId,
    baseCommandId,
    title: threadTitle,
    modelSelection,
    runtimeMode,
    interactionMode: "default",
  });

  return {
    projectId: String(project.id),
    threadId: String(resolvedThreadId),
    created,
  };
});

interface WatchedHostRunState {
  readonly conversationId: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly replyMessageId: string;
  readonly botId: string;
  readonly tracker: BotChatProcessTracker;
  hostAssistantMessageId: string | null;
  syncedTaskId: string | null | undefined;
  lastText: string;
  lastBroadcastAt: number;
  lastDbPersistAt: number;
  status: "queued" | "streaming" | "completed" | "failed" | "cancelled";
  completed: boolean;
}

interface WatchedHostThreadState {
  readonly legacyForkIds: Set<string>;
  readonly settledRuns: Set<string>;
  readonly mirroredRuns: Map<string, WatchedHostRunState>;
  readonly latestRunByThread: Map<string, RunId>;
}

function isThreadTrackedByActiveChatTurn(
  threadId: ThreadId,
  runId: RunId | null | undefined,
): boolean {
  for (const turn of activeChatTurns.values()) {
    if (turn.cancelled) continue;
    if (turn.threadId === threadId || (runId && turn.runId === runId)) {
      return true;
    }
  }
  return false;
}

export function createWatchedHostThreadState(): WatchedHostThreadState {
  return {
    legacyForkIds: new Set(),
    settledRuns: new Set(),
    mirroredRuns: new Map(),
    latestRunByThread: new Map(),
  };
}

// Late events need only a tombstone. Older replays are checked against the persisted reply.
function forgetSettledRun(state: WatchedHostThreadState, run: WatchedHostRunState) {
  const key = `${run.conversationId}:${run.runId}`;
  state.mirroredRuns.delete(key);
  if (state.latestRunByThread.get(String(run.threadId)) === run.runId) {
    state.latestRunByThread.delete(String(run.threadId));
  }
  state.settledRuns.add(key);
  if (state.settledRuns.size > 512) {
    const oldest = state.settledRuns.values().next();
    if (!oldest.done) state.settledRuns.delete(oldest.value);
  }
}

function ensureWatchedHostRun(
  cp: BotvisControlPlane,
  state: WatchedHostThreadState,
  input: {
    readonly conversationId: string;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly botId: string;
    readonly startedAt: string;
    readonly initialStatus: "queued" | "streaming";
  },
): WatchedHostRunState {
  const key = `${input.conversationId}:${String(input.runId)}`;
  const existing = state.mirroredRuns.get(key);
  if (existing) return existing;

  const existingRow = cp.store.inbox.findReplyForRun(input.conversationId, String(input.runId));

  const tracker = new BotChatProcessTracker(input.startedAt);
  let replyMessageId: string;
  if (existingRow) {
    replyMessageId = existingRow.id;
  } else {
    const created = cp.store.inbox.addConversationMessage({
      conversationId: input.conversationId,
      senderType: "bot",
      senderId: input.botId,
      runId: String(input.runId),
      kind: "text",
      content: "",
      metadata: {
        status: input.initialStatus,
        threadId: String(input.threadId),
        runId: String(input.runId),
        process: tracker.snapshot(),
      },
    });
    replyMessageId = created.id;
    cp.publishDomainEvent("conversation", input.conversationId, "conversation.message_created", {
      conversationId: input.conversationId,
      messageId: replyMessageId,
    });
  }

  const existingStatus =
    typeof existingRow?.metadata?.status === "string" ? existingRow.metadata.status : null;
  const existingTerminal =
    existingStatus === "completed" || existingStatus === "failed" || existingStatus === "cancelled";

  const runState: WatchedHostRunState = {
    conversationId: input.conversationId,
    threadId: input.threadId,
    runId: input.runId,
    replyMessageId,
    botId: input.botId,
    tracker,
    hostAssistantMessageId: null,
    syncedTaskId: undefined,
    lastText: existingRow?.content ?? "",
    lastBroadcastAt: 0,
    lastDbPersistAt: 0,
    status: existingTerminal ? existingStatus : input.initialStatus,
    completed: existingTerminal,
  };
  if (existingTerminal) {
    forgetSettledRun(state, runState);
    return runState;
  }
  state.mirroredRuns.set(key, runState);
  state.latestRunByThread.set(String(input.threadId), input.runId);
  return runState;
}

export const BOTVIS_BOT_READ_SYNC_COMMAND_PREFIX = "botvis:bot-read-sync:";
const syncingBotReadThreadIds = new Set<string>();
const lastBotReadSyncByControlPlane = new WeakMap<
  BotvisControlPlane,
  Map<string, { readonly unread: boolean; readonly visitedAt: string }>
>();

function recordBotReadSyncState(
  cp: BotvisControlPlane,
  threadIdKey: string,
  state: { readonly unread: boolean; readonly visitedAt: string },
): void {
  let byThread = lastBotReadSyncByControlPlane.get(cp);
  if (!byThread) {
    byThread = new Map();
    lastBotReadSyncByControlPlane.set(cp, byThread);
  }
  byThread.set(threadIdKey, state);
}

/**
 * Returns true when visiting `conversationId` may safely advance the Bot-wide
 * `lastReadAt` watermark. Schedule child runs (`conv_sched_*`) and older sibling
 * conversations must only update their own host thread's `lastVisitedAt` so they
 * never clear unread badges on newer sibling conversations of the same Bot.
 */
export function shouldAdvanceBotReadWatermarkForConversation(
  cp: BotvisControlPlane,
  botId: string,
  conversationId: string,
): boolean {
  const normalizedId = conversationId.trim();
  if (!normalizedId || normalizedId.startsWith("conv_sched_")) {
    return false;
  }
  const conversations = cp.store.inbox.listConversations({ botId });
  let latestId: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const conv of conversations) {
    if (conv.archivedAt || conv.silent || conv.id.startsWith("conv_sched_")) continue;
    const rawTs = conv.updatedAt ?? conv.createdAt;
    const ms = Date.parse(rawTs);
    if (!Number.isFinite(ms)) continue;
    if (ms > latestMs || (ms === latestMs && conv.id === normalizedId)) {
      latestMs = ms;
      latestId = conv.id;
    }
  }
  return latestId === null || latestId === normalizedId;
}

/**
 * Mirrors a Bot-level read/unread action (`markBotRead`) onto the Bot's mirrored
 * `botvis:conv:*` host threads so all connected web, desktop, and mobile clients
 * receive updated `lastVisitedAt` watermarks over the shared orchestration stream.
 */
export const syncBotReadWatermarkToHostThreads = Effect.fn(
  "BotvisChatBridge.syncBotReadWatermarkToHostThreads",
)(function* (
  cp: BotvisControlPlane,
  botId: string,
  options: {
    readonly readAt?: string | null | undefined;
    readonly unread?: boolean | undefined;
    readonly conversationId?: string | null | undefined;
    readonly syncThreads?: boolean | undefined;
  },
) {
  if (options.syncThreads === false) return;
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threads = threadsOpt.value;
  const targetConversationId = options.conversationId?.trim() || null;
  const target = targetConversationId ? cp.store.inbox.getConversation(targetConversationId) : null;
  const botConversations =
    targetConversationId === null
      ? cp.store.inbox.listConversations({ botId })
      : target?.botId === botId
        ? [target]
        : [];
  if (botConversations.length === 0) return;

  let lastBotReadSyncByThread = lastBotReadSyncByControlPlane.get(cp);
  if (!lastBotReadSyncByThread) {
    lastBotReadSyncByThread = new Map();
    lastBotReadSyncByControlPlane.set(cp, lastBotReadSyncByThread);
  }
  const nonce = Date.now().toString(36);
  const visitedAt = options.readAt ?? new Date().toISOString();
  const unread = Boolean(options.unread);
  for (const conv of botConversations) {
    const threadId = ThreadId.make(botConversationThreadId(conv.id));
    const threadIdKey = String(threadId);
    const prevSync = lastBotReadSyncByThread.get(threadIdKey);
    if (prevSync && prevSync.unread === unread && (unread || prevSync.visitedAt >= visitedAt)) {
      continue;
    }
    const commandId = CommandId.make(
      `${BOTVIS_BOT_READ_SYNC_COMMAND_PREFIX}${unread ? "unread" : "visit"}:${conv.id}:${nonce}`,
    );
    syncingBotReadThreadIds.add(threadIdKey);
    const dispatchEffect = unread
      ? threads.dispatch({
          type: "thread.mark-unread",
          commandId,
          threadId,
        })
      : threads.dispatch({
          type: "thread.visit",
          commandId,
          threadId,
          visitedAt,
        });
    yield* dispatchEffect.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          lastBotReadSyncByThread.set(threadIdKey, { unread, visitedAt });
        }),
      ),
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => void syncingBotReadThreadIds.delete(threadIdKey))),
    );
  }
});

const extractBotvisTaskIdFromHostThreadId = (threadIdStr: string): string | null => {
  if (!threadIdStr.startsWith("botvis:task:")) return null;
  const rest = threadIdStr.slice("botvis:task:".length).trim();
  if (!rest) return null;
  const colonIdx = rest.indexOf(":");
  const taskId = colonIdx >= 0 ? rest.slice(0, colonIdx).trim() : rest;
  return taskId.length > 0 ? taskId : null;
};

const syncWatchedBotvisTaskRunEvent = Effect.fn("BotvisChatBridge.syncWatchedTaskRunEvent")(
  function* (
    cp: BotvisControlPlane,
    threads: (typeof ThreadManagementService)["Service"],
    taskId: string,
    threadIdStr: string,
    event: OrchestrationV2DomainEvent,
  ) {
    if (event.type !== "run.created" && event.type !== "run.updated") return;
    const task = cp.store.inbox.getTask(taskId);
    if (!task) return;

    const run = event.payload;
    const runIdStr = String(run.id);

    if (
      run.status === "preparing" ||
      run.status === "queued" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting"
    ) {
      const metadataChanged =
        task.metadata?.threadId !== threadIdStr ||
        task.metadata?.runId !== runIdStr ||
        (task.metadata?.error !== undefined && task.metadata?.error !== null);
      if (metadataChanged) {
        patchTaskMetadata(cp, task.id, {
          threadId: threadIdStr,
          runId: runIdStr,
          error: null,
        });
      }
      if (task.status !== "in_progress") {
        safeTransitionTaskStatus(cp, task.id, "in_progress");
      }
      if (task.parentTaskId) {
        syncParentPortfolioTaskStatus(cp, task.parentTaskId);
      }
      return;
    }

    if (run.status === "completed") {
      const records = yield* threads
        .getThreadRecords(event.threadId, ["messages"])
        .pipe(Effect.orElseSucceed(() => null));
      const runMessages = (records?.messages ?? []).filter(
        (m) => m.role === "assistant" && m.runId === run.id && m.text.trim().length > 0,
      );
      const summary = runMessages
        .map((m) => m.text.trim())
        .join("\n")
        .slice(0, 240);
      patchTaskMetadata(cp, task.id, {
        threadId: threadIdStr,
        runId: runIdStr,
        ...(summary ? { resultSummary: summary } : {}),
        error: null,
      });
      suggestTaskMemory(cp, task, runMessages.at(-1));
      safeTransitionTaskStatus(cp, task.id, "done");
      if (task.parentTaskId) {
        syncParentPortfolioTaskStatus(cp, task.parentTaskId);
      }
      return;
    }

    if (run.status === "failed" || run.status === "cancelled" || run.status === "interrupted") {
      const targetStatus = run.status === "cancelled" ? "cancelled" : "failed";
      const records = yield* threads
        .getThreadRecords(event.threadId, ["messages"])
        .pipe(Effect.orElseSucceed(() => null));
      const runMessages = (records?.messages ?? []).filter(
        (m) => m.role === "assistant" && m.runId === run.id && m.text.trim().length > 0,
      );
      const summary = runMessages
        .map((m) => m.text.trim())
        .join("\n")
        .slice(0, 240);
      patchTaskMetadata(cp, task.id, {
        threadId: threadIdStr,
        runId: runIdStr,
        ...(summary ? { resultSummary: summary } : {}),
        error: run.status,
      });
      safeTransitionTaskStatus(cp, task.id, targetStatus, `Session ${run.status}`);
      if (task.parentTaskId) {
        syncParentPortfolioTaskStatus(cp, task.parentTaskId);
      }
    }
  },
);

const processWatchedHostThreadEvent = Effect.fn("BotvisChatBridge.processWatchedHostEvent")(
  function* (
    cp: BotvisControlPlane,
    threads: (typeof ThreadManagementService)["Service"],
    state: WatchedHostThreadState,
    event: OrchestrationV2DomainEvent,
  ) {
    const threadIdStr = String(event.threadId);
    const taskId = extractBotvisTaskIdFromHostThreadId(threadIdStr);
    if (taskId) {
      yield* syncWatchedBotvisTaskRunEvent(cp, threads, taskId, threadIdStr, event);
      return;
    }
    if (event.type === "thread.created") {
      const fork = registerBotFork(cp, event.payload);
      if (fork && fork.id === threadIdStr) state.legacyForkIds.add(threadIdStr);
      return;
    }
    const convId = threadIdStr.startsWith("botvis:conv:")
      ? threadIdStr.slice("botvis:conv:".length).split(":")[0]
      : state.legacyForkIds.has(threadIdStr)
        ? threadIdStr
        : null;
    if (!convId) return;
    const conv = cp.store.inbox.getConversation(convId);
    if (!conv) return;

    if (
      event.type === "thread.visited" ||
      event.type === "thread.visit-recorded" ||
      event.type === "thread.marked-unread"
    ) {
      if (syncingBotReadThreadIds.has(threadIdStr)) {
        return;
      }
      if (!conv.botId) return;
      if (event.type === "thread.marked-unread") {
        recordBotReadSyncState(cp, threadIdStr, {
          unread: true,
          visitedAt: new Date().toISOString(),
        });
        cp.markBotRead(conv.botId, { unread: true });
        return;
      }
      const lastVisitedAt = event.payload.lastVisitedAt;
      if (lastVisitedAt !== null) {
        const visitedAtIso = DateTime.formatIso(lastVisitedAt);
        recordBotReadSyncState(cp, threadIdStr, {
          unread: false,
          visitedAt: visitedAtIso,
        });
        if (shouldAdvanceBotReadWatermarkForConversation(cp, conv.botId, conv.id)) {
          cp.markBotRead(conv.botId, { readAt: visitedAtIso });
        }
      }
      return;
    }

    const eventRunId =
      event.type === "run.created" || event.type === "run.updated"
        ? event.payload.id
        : event.type === "message.updated" || event.type === "turn-item.updated"
          ? event.payload.runId
          : null;
    // A user message can arrive after its run has settled and still needs mirroring.
    if (
      eventRunId &&
      !(event.type === "message.updated" && event.payload.role === "user") &&
      state.settledRuns.has(`${convId}:${eventRunId}`)
    )
      return;
    if (isThreadTrackedByActiveChatTurn(event.threadId, eventRunId)) {
      return;
    }

    const bot = conv.botId ? cp.store.getBot(conv.botId) : null;
    const effectiveBotId = bot?.id ?? conv.botId ?? "bot-default";

    if (event.type === "message.updated" && event.payload.role === "user") {
      const msg = event.payload;
      const cleanText = msg.text.trim();
      if (cleanText.length > 0 && !cp.store.inbox.hasHostUserMessage(convId, String(msg.id))) {
        const userRow = cp.store.inbox.addConversationMessage({
          conversationId: convId,
          senderType: "user",
          senderId: "local-user",
          kind: "text",
          content: cleanText,
          metadata: {
            hostMessageId: String(msg.id),
            threadId: threadIdStr,
          },
        });
        cp.publishDomainEvent("conversation", convId, "conversation.message_created", {
          conversationId: convId,
          messageId: userRow.id,
        });
      }

      const currentTitle = conv.title.trim();
      const isUntitled =
        !currentTitle ||
        currentTitle === "New Conversation" ||
        currentTitle === "Untitled" ||
        (bot !== null && currentTitle === bot.name);
      if (isUntitled && cleanText.length > 0) {
        const nextTitle = cleanText.replace(/\s+/g, " ").trim().slice(0, 60);
        cp.store.inbox.createConversation({
          id: conv.id,
          botId: conv.botId,
          title: nextTitle,
          scope: conv.scope,
          projectId: conv.projectId,
        });
        cp.publishDomainEvent("conversation", convId, "conversation.updated", {
          conversationId: convId,
          title: nextTitle,
        });
      }
      return;
    }

    if (event.type === "run.created" || event.type === "run.updated") {
      const run = event.payload;
      const runState = ensureWatchedHostRun(cp, state, {
        conversationId: convId,
        threadId: event.threadId,
        runId: run.id,
        botId: effectiveBotId,
        startedAt: new Date().toISOString(),
        initialStatus:
          run.status === "preparing" || run.status === "queued" ? "queued" : "streaming",
      });
      if (runState.completed) return;

      if (
        run.status === "preparing" ||
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting"
      ) {
        const nextStatus: "queued" | "streaming" =
          run.status === "preparing" || run.status === "queued" ? "queued" : "streaming";
        if (runState.status !== nextStatus) {
          runState.status = nextStatus;
          runState.lastDbPersistAt = Date.now();
          updateAndBroadcast(cp, convId, runState.replyMessageId, {
            metadata: {
              status: nextStatus,
              process: runState.tracker.snapshot(),
            },
          });
        }
        if (runState.syncedTaskId === undefined) {
          runState.syncedTaskId = findSyncableTaskForConversation(cp, convId)?.id ?? null;
        }
        if (runState.syncedTaskId) {
          const linkedTask = cp.store.inbox.getTask(runState.syncedTaskId);
          if (linkedTask) {
            const runIdStr = String(run.id);
            const metadataChanged =
              linkedTask.metadata?.threadId !== threadIdStr ||
              linkedTask.metadata?.runId !== runIdStr ||
              (linkedTask.metadata?.error !== undefined && linkedTask.metadata?.error !== null);
            if (metadataChanged) {
              patchTaskMetadata(cp, linkedTask.id, {
                threadId: threadIdStr,
                runId: runIdStr,
                error: null,
              });
            }
            if (linkedTask.status !== "in_progress") {
              safeTransitionTaskStatus(cp, linkedTask.id, "in_progress");
            } else {
              syncScheduleOccurrencesForTask(cp, linkedTask);
            }
            if (linkedTask.parentTaskId) {
              syncParentPortfolioTaskStatus(cp, linkedTask.parentTaskId);
            }
          }
        } else {
          syncStandaloneScheduleOccurrenceForConversation(cp, convId, "running");
        }
        return;
      }

      if (run.status === "failed" || run.status === "cancelled" || run.status === "interrupted") {
        const terminalStatus = run.status === "cancelled" ? "cancelled" : "failed";
        runState.status = terminalStatus;
        const records = yield* threads
          .getThreadRecords(event.threadId, ["turnItems"])
          .pipe(Effect.orElseSucceed(() => null));
        const runTurnItems = (records?.turnItems ?? []).filter(
          (item) => item.runId === null || item.runId === run.id,
        );
        const finalProcess = runState.tracker.finalize(
          runTurnItems,
          new Date().toISOString(),
          terminalStatus,
        );
        updateAndBroadcast(cp, convId, runState.replyMessageId, {
          content: runState.lastText || `Model turn ${run.status} without a response.`,
          metadata: {
            status: terminalStatus,
            error: run.status,
            process: finalProcess,
          },
        });
        forgetSettledRun(state, runState);
        if (runState.syncedTaskId) {
          reconcileTaskFromSingleSession(
            cp,
            runState.syncedTaskId,
            terminalStatus,
            `Session ${run.status}`,
            runState.lastText,
            run.status,
            { threadId: threadIdStr, runId: String(run.id) },
          );
        } else {
          syncStandaloneScheduleOccurrenceForConversation(cp, convId, "failed", run.status);
        }
        return;
      }

      if (run.status === "completed") {
        runState.status = "completed";
        const records = yield* threads
          .getThreadRecords(event.threadId, ["messages", "turnItems"])
          .pipe(Effect.orElseSucceed(() => null));
        const runTurnItems = (records?.turnItems ?? []).filter(
          (item) => item.runId === null || item.runId === run.id,
        );
        const runMessages = (records?.messages ?? []).filter(
          (m) => m.role === "assistant" && m.runId === run.id && m.text.trim().length > 0,
        );
        const fallbackAssistant = [...(records?.messages ?? [])]
          .reverse()
          .find((m) => m.role === "assistant" && m.text.trim().length > 0);
        const rawFinalText =
          runMessages.length > 0
            ? runMessages.map((m) => m.text).join("\n\n")
            : runState.lastText || fallbackAssistant?.text || "";
        const hostAssistantMsgId =
          runMessages.at(-1)?.id ?? fallbackAssistant?.id ?? runState.hostAssistantMessageId;
        const managedProjects = bot
          ? cp.store.resolveBotManagedProjects(bot)
          : cp.store.listProjects().filter((p) => p.status === "active");
        const finalProcess = runState.tracker.finalize(
          runTurnItems,
          new Date().toISOString(),
          "completed",
        );

        const completion = finalizeBotAssistantCompletion({
          cp,
          bot,
          conversationId: convId,
          threadId: threadIdStr,
          projectId: conv.projectId ?? null,
          memoryText: runMessages.at(-1)?.text ?? runState.lastText,
          replyMessageId: runState.replyMessageId,
          enrichmentMessageId: hostAssistantMsgId
            ? String(hostAssistantMsgId)
            : runState.replyMessageId,
          rawText: rawFinalText,
          managedProjects,
          turnItems: runTurnItems,
          finalProcess,
          existingMetadata: cp.store.inbox.getConversationMessage(runState.replyMessageId)
            ?.metadata,
        });
        updateAndBroadcast(cp, convId, runState.replyMessageId, {
          content: completion.finalContent,
          metadata: completion.completionMetadata,
        });
        forgetSettledRun(state, runState);
        const targetTaskId =
          runState.syncedTaskId !== undefined
            ? runState.syncedTaskId
            : (findSyncableTaskForConversation(cp, convId)?.id ?? null);
        if (targetTaskId) {
          reconcileTaskFromSingleSession(
            cp,
            targetTaskId,
            "done",
            "Completed via Bot conversation",
            completion.finalContent,
            undefined,
            { threadId: threadIdStr, runId: String(run.id) },
          );
        } else {
          syncStandaloneScheduleOccurrenceForConversation(cp, convId, "completed");
        }
      }
      return;
    }

    if (event.type === "turn-item.updated") {
      const item = event.payload;
      const runId = item.runId ?? state.latestRunByThread.get(threadIdStr);
      if (!runId) return;
      const runKey = `${convId}:${String(runId)}`;
      if (!state.mirroredRuns.has(runKey) && typeof threads.getThreadShell === "function") {
        const shell = yield* threads
          .getThreadShell(event.threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (shell && shell.activeRunId !== runId) {
          return;
        }
      }
      const runState = ensureWatchedHostRun(cp, state, {
        conversationId: convId,
        threadId: event.threadId,
        runId,
        botId: effectiveBotId,
        startedAt: new Date().toISOString(),
        initialStatus: "streaming",
      });
      if (runState.completed) return;
      const result = runState.tracker.upsertTurnItem(item);
      if (!result.changed) return;
      const becameStreaming = runState.status === "queued";
      runState.status = "streaming";
      const now = Date.now();
      if (
        becameStreaming ||
        result.structural ||
        now - runState.lastBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS
      ) {
        runState.lastBroadcastAt = now;
        const persistToDb =
          becameStreaming ||
          runState.lastDbPersistAt === 0 ||
          now - runState.lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
        if (persistToDb) runState.lastDbPersistAt = now;
        updateAndBroadcast(
          cp,
          convId,
          runState.replyMessageId,
          {
            metadata: {
              status: "streaming",
              process: runState.tracker.snapshot(),
            },
          },
          { persistToDb },
        );
      }
      return;
    }

    if (event.type === "message.updated" && event.payload.role === "assistant") {
      const msg = event.payload;
      const runId = msg.runId ?? state.latestRunByThread.get(threadIdStr);
      if (!runId) return;
      const runKey = `${convId}:${String(runId)}`;
      if (!state.mirroredRuns.has(runKey) && typeof threads.getThreadShell === "function") {
        const shell = yield* threads
          .getThreadShell(event.threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (shell && shell.activeRunId !== runId) {
          return;
        }
      }
      const runState = ensureWatchedHostRun(cp, state, {
        conversationId: convId,
        threadId: event.threadId,
        runId,
        botId: effectiveBotId,
        startedAt: new Date().toISOString(),
        initialStatus: "streaming",
      });
      runState.hostAssistantMessageId = String(msg.id);
      if (runState.completed) return;
      if (msg.text && msg.text !== runState.lastText) {
        const becameStreaming = runState.status === "queued";
        runState.status = "streaming";
        runState.lastText = msg.text;
        const now = Date.now();
        if (becameStreaming || now - runState.lastBroadcastAt >= PROCESS_BROADCAST_THROTTLE_MS) {
          runState.lastBroadcastAt = now;
          const persistToDb =
            becameStreaming ||
            runState.lastDbPersistAt === 0 ||
            now - runState.lastDbPersistAt >= STREAMING_DB_PERSIST_INTERVAL_MS;
          if (persistToDb) runState.lastDbPersistAt = now;
          const visibleText = stripIncompleteQuickCommandBlock(
            stripIncompleteFormBlock(
              stripIncompleteProjectActionBlock(stripIncompleteChoiceBlock(msg.text)),
            ),
          );
          updateAndBroadcast(
            cp,
            convId,
            runState.replyMessageId,
            {
              content: visibleText,
              metadata: {
                hostMessageId: String(msg.id),
                status: "streaming",
                process: runState.tracker.snapshot(),
              },
            },
            { persistToDb },
          );
        }
      }
    }
  },
);

/**
 * Mirrors external `botvis:conv:*` host-thread user messages, live run/turn-item progress,
 * auto-titling, and structured completion blocks into Botvis conversations and turn context.
 */
export const watchBotvisHostThreads = Effect.fn("BotvisChatBridge.watchHostThreads")(function* (
  cp: BotvisControlPlane,
  state = createWatchedHostThreadState(),
) {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threads = threadsOpt.value;

  const restoreForks = Effect.gen(function* () {
    const active = yield* threads.listProjectThreads({
      projectId: BOTVIS_CHAT_PROJECT_ID,
      includeSubagents: false,
    });
    const missing: ThreadId[] = [];
    for (const thread of active) {
      if (thread.lineage.relationshipToParent !== "fork" || thread.lineage.sideChat) continue;
      const id = forkConversationId(thread.id);
      if (!id) continue;
      if (!cp.store.inbox.getConversationOwner(id)) missing.push(thread.id);
      else if (id === thread.id) state.legacyForkIds.add(id);
    }
    if (!missing.length) return;
    const snapshot = yield* threads.getShellSnapshot({ threadIds: missing });
    for (const thread of snapshot.threads.toSorted(
      (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
    )) {
      const conversation = registerBotFork(cp, thread);
      if (conversation?.id === thread.id) state.legacyForkIds.add(thread.id);
    }
  }).pipe(Effect.catch((cause) => Effect.logError("Could not restore Bot forks", { cause })));
  yield* Effect.all(
    [
      threads.streamDomainEvents.pipe(
        Stream.runForEach((event) =>
          processWatchedHostThreadEvent(cp, threads, state, event).pipe(Effect.ignore),
        ),
      ),
      restoreForks,
    ],
    { concurrency: "unbounded", discard: true },
  );
});

export const watchCoreProjectMetadataUpdates = Effect.fn(
  "BotvisChatBridge.watchCoreProjectMetadataUpdates",
)(function* (cp: BotvisControlPlane) {
  const eventStoreOpt = yield* Effect.serviceOption(OrchestrationEventStore);
  const projectServiceOpt = yield* Effect.serviceOption(ProjectService);
  if (Option.isNone(eventStoreOpt) || Option.isNone(projectServiceOpt)) return;
  const eventStore = eventStoreOpt.value;
  const projectService = projectServiceOpt.value;
  const afterSequence = yield* eventStore.latestApplicationSequence.pipe(
    Effect.orElseSucceed(() => 0),
  );

  yield* eventStore.streamApplicationEvents({ afterSequence }).pipe(
    Stream.runForEach((stored) =>
      Effect.gen(function* () {
        if (
          !("aggregateKind" in stored) ||
          stored.aggregateKind !== "project" ||
          stored.type !== "project.meta-updated"
        ) {
          return;
        }
        if (stored.commandId?.startsWith("botvis-meta-sync:")) return;
        const { faviconPath, userTags } = stored.payload;
        if (faviconPath === undefined && userTags === undefined) return;
        const coreProjectOpt = yield* projectService.getById(stored.payload.projectId);
        if (Option.isNone(coreProjectOpt)) return;
        const targetRoot = NodePath.resolve(coreProjectOpt.value.workspaceRoot);
        const botvisProjects = cp.store.listProjects();
        for (const bp of botvisProjects) {
          const bpRoot = NodePath.resolve(bp.workspaceRoot || bp.realPath);
          if (bpRoot !== targetRoot) continue;
          cp.updateProject(bp.id, {
            ...(faviconPath === undefined ? {} : { userLogoRef: faviconPath }),
            ...(userTags === undefined ? {} : { userTags: [...userTags] }),
          });
        }
      }).pipe(Effect.ignore),
    ),
  );
});
