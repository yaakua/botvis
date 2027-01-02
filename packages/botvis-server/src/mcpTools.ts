// @effect-diagnostics nodeBuiltinImport:off
import { dataToolSpecs } from "./dataHubTools.ts";
import { resolveImageEditSourcesForTool } from "./imageEditInput.ts";
import { DATA_READ_ACTIONS } from "@botvis/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  computeStagingExpiresAt,
  inferMimeFromUrl,
  syncSavedBotAssetToHub,
} from "./assetAutoCollect.ts";
import {
  botConversationThreadId,
  isBotvisCapabilityCode,
  isReservedBotvisInternalSecretKey,
  readInboxProposal,
  type AssetHubAssetCategory,
  type AssetHubAssetStatus,
  type AssetHubMediaType,
  type AssetHubPackageAssetRole,
  type AssetHubPackageStatus,
  type AssetHubProjectType,
  type AssetHubReviewDecision,
  type AssetHubScope,
  type BotChoiceSelectionMode,
  type BotPackBundlePathSpec,
  type BotPackManagedFileSpec,
  type BotProfile,
  type BotProjectActionProposal,
  type BotStoreI18n,
  type BotTemplateDemoChapter,
  type BotTemplateDemoVideo,
  type BotTemplateDependency,
  type BotvisBotRole,
  type BotvisCapabilityInvokeResponse,
  type BotvisCapabilityModelSource,
  type Conversation,
  type InboxProposalKind,
  type InboxProposalPayload,
  type InboxTaskPriority,
  type ProactiveCategory,
  type ProactiveFeedbackAction,
  type ProactiveOpenLoopKind,
  type ProactiveOpenLoopStatus,
  type ProactiveSuggestionStatus,
  type ProactiveTriggerType,
  type ProjectInstance,
  type QuickCommandCategory,
  type QuickCommandProposalItem,
  type QuickCommandScope,
  type Schedule,
  type ScheduleConcurrencyPolicy,
  type ScheduleMisfirePolicy,
  type ScheduleNotifyPolicy,
  type ScheduleProjectScopeMode,
  type SecretKind,
  type SecretMetadata,
  type SecretScope,
  type Task,
  type ThreadTurnEnrichmentPayload,
} from "@botvis/contracts";
import {
  DEFAULT_PROACTIVE_BOT_ID,
  SecretAccessDeniedError,
  containsPlaintextSecret,
  getSecretExpirationInfo,
  inferSecretKind,
  normalizeWorkspacePath,
  resolveSafeCommandCwd,
  sha256Hex,
  type EphemeralSecretFileResult,
  type MaterializeSecretEntryInput,
  type MemoryLookup,
} from "@botvis/execution";
import { manageBotWebhook } from "./botWebhooks.ts";
import { normalizeBotFormCard } from "./botFormCard.ts";
import {
  buildStorePublishGuideMarkdown,
  getStorePublishStatus,
  inspectBotsForStorePublish,
  prepareStorePackDraft,
  renderStoreAssets,
  submitStorePack,
  uploadStoreMedia,
} from "./botStorePublisher.ts";
import { installBotPack, packBotWithSystems } from "./botvisOsPackEngine.ts";
import { buildGoldenAppDevGuide, resolveRepoDir, resolveRuntimeDir } from "./goldenAppScaffold.ts";
import { exportManagedSystemStandalone } from "./managedSystemExport.ts";
import { resolveSystemUpgradeSession, syncSystemUpstream } from "./managedSystemSync.ts";
import { ScheduledTaskService } from "../../../apps/server/src/scheduledTasks/ScheduledTaskService.ts";
import { OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { readPublishingModels, requirePublishingModel } from "./publishingModels.ts";
import * as Schema from "effect/Schema";
import { runSwarm, SwarmInput } from "./swarm.ts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import type * as JsonSchema from "effect/JsonSchema";

import {
  McpInvocationContext,
  McpToolAccess,
  ProjectStoreV2,
  ServerEnvironment,
  ServerSettingsService,
  ThreadManagementService,
  ToolResultStore,
  hiddenFromOutsideClients,
  resultToolkitRegistration,
} from "../../../apps/server/src/extensionApi.ts";
import {
  countDeliveredBotTaskAutoWakes,
  deliverBotTaskCompletionWake,
  ensureBotvisConversationThread,
  launchBotvisChatTurn,
  launchBotvisTaskSession,
  patchTaskMetadata,
  pickExplicitModelExecutorSpec,
  readSystemDefaultRuntimeMode,
  readThreadRuntimeMode,
  resolveDispatchedRuntimeMode,
  safeTransitionTaskStatus,
  type BotvisChatTurnOnComplete,
} from "./chatBridge.ts";
import { BotvisControlPlaneService, type BotvisControlPlane } from "./runtime.ts";
import { findInstalledPackForBot } from "./botPackEngine.ts";
import { runBotPackScript, type BotPackScriptRuntime } from "./botPackScriptRunner.ts";
import { resolveProactiveSuggestion } from "./proactiveAssistant.ts";
import {
  assertBotFileAccessAllowed,
  isProtectedPackContainerPath,
  isStoreProtectedBot,
} from "./botPackProtection.ts";
import { shouldExposeToolForBot } from "./botToolPruning.ts";
import {
  forgetBotvisMemory,
  saveBotvisMemory,
  type BotvisForgetMemoryArgs,
  type BotvisSaveMemoryArgs,
  type WritableMemoryScope,
} from "./memoryTools.ts";
import type { BotMemoryCategory, BotMemoryRecallMode } from "@botvis/contracts";
import { recallThreadMemories, searchThreadMemories, lookupThreadMemories } from "./turnContext.ts";
import { memorySources } from "./turnWorkingMemory.ts";
import { semanticMemoryEnabled, providerReceipt } from "./semanticMemory.ts";
import { explicitlyMentionedProjectIds, hasAmbiguousProjectMention } from "./projectMentions.ts";
import { isPlausibleFiveFieldCron } from "./scheduleAiRefine.ts";
import {
  execOnSshHost,
  findSshHost,
  listSshHosts,
  readFileOnSshHost,
  writeFileOnSshHost,
} from "./sshHosts.ts";

export interface BotvisListProjectsArgs {
  readonly query?: string | undefined;
  readonly tag?: string | undefined;
  readonly botId?: string | undefined;
  readonly allProjects?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface BotvisDispatchProjectTaskArgs {
  readonly title: string;
  readonly prompt: string;
  readonly projectIds: ReadonlyArray<string>;
  readonly reason?: string | undefined;
  readonly selectionMode?: BotChoiceSelectionMode | undefined;
  readonly executionMode?: "single_session" | "per_project" | undefined;
  readonly requireConfirmation?: boolean | undefined;
  readonly botId?: string | undefined;
  readonly provider?: string | undefined;
  readonly instanceId?: string | undefined;
  readonly model?: string | undefined;
}

export interface BotvisListBotsArgs {
  readonly query?: string | undefined;
  readonly role?: BotvisBotRole | undefined;
  readonly includeDisabled?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface BotvisListSchedulesArgs {
  readonly botId?: string | undefined;
  readonly query?: string | undefined;
  readonly includeDisabled?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface BotvisCreateScheduleArgs {
  readonly botId?: string | undefined;
  readonly name: string;
  readonly promptTemplate: string;
  readonly cron: string;
  readonly timezone?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly projectScopeMode?: ScheduleProjectScopeMode | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly filterTags?: ReadonlyArray<string> | undefined;
  readonly concurrencyPolicy?: ScheduleConcurrencyPolicy | undefined;
  readonly misfirePolicy?: ScheduleMisfirePolicy | undefined;
  readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
  readonly inheritBotMemory?: boolean | undefined;
  readonly inheritBotSkills?: boolean | undefined;
  readonly maxActiveOccurrences?: number | undefined;
}

export interface BotvisUpdateScheduleArgs {
  readonly scheduleId: string;
  readonly name?: string | undefined;
  readonly promptTemplate?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly projectScopeMode?: ScheduleProjectScopeMode | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly filterTags?: ReadonlyArray<string> | undefined;
  readonly concurrencyPolicy?: ScheduleConcurrencyPolicy | undefined;
  readonly misfirePolicy?: ScheduleMisfirePolicy | undefined;
  readonly notifyPolicy?: ScheduleNotifyPolicy | undefined;
  readonly inheritBotMemory?: boolean | undefined;
  readonly inheritBotSkills?: boolean | undefined;
}

export interface BotvisDeleteScheduleArgs {
  readonly scheduleId: string;
}

export type BotDispatchOnCompleteMode = "none" | "wake_caller";

export const BOT_DISPATCH_DEFAULT_MAX_AUTO_WAKE_ROUNDS = 3;
export const BOT_DISPATCH_MAX_AUTO_WAKE_ROUNDS = 5;
export const BOT_DISPATCH_WAKE_NEXT =
  "End your turn and wait for the completion wake. When the target Bot finishes, Botvis will wake this thread with its status, summary, and target threadId. Do not poll.";

export interface BotvisDispatchBotTaskArgs {
  readonly botId: string;
  readonly prompt: string;
  readonly title?: string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly onCompleteMode?: BotDispatchOnCompleteMode | undefined;
  readonly notifyCallerOnComplete?: boolean | undefined;
  readonly maxAutoWakeRounds?: number | undefined;
  readonly provider?: string | undefined;
  readonly instanceId?: string | undefined;
  readonly model?: string | undefined;
}

export interface BotvisListQuickCommandsArgs {
  readonly scope?: QuickCommandScope | undefined;
  readonly projectId?: string | undefined;
  readonly botId?: string | undefined;
  readonly query?: string | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly runningOnly?: boolean | undefined;
}

export interface BotvisProposeQuickCommandsItemInput {
  readonly action?: "create" | "update" | undefined;
  readonly targetCommandId?: string | undefined;
  readonly scope?: QuickCommandScope | undefined;
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly botId?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly command: string;
  readonly cwd?: string | undefined;
  readonly category?: QuickCommandCategory | undefined;
  readonly longRunning?: boolean | undefined;
  readonly confirmBeforeRun?: boolean | undefined;
}

export interface BotvisProposeQuickCommandsArgs {
  readonly reason?: string | undefined;
  readonly botId?: string | undefined;
  readonly items: ReadonlyArray<BotvisProposeQuickCommandsItemInput>;
}

export interface BotvisSubmitInboxItemArgs {
  readonly kind?: InboxProposalKind | undefined;
  readonly title: string;
  readonly summary: string;
  readonly evidence?: ReadonlyArray<string> | undefined;
  readonly recommendation?: string | undefined;
  readonly executionPrompt?: string | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly targetBotId?: string | undefined;
  readonly priority?: InboxTaskPriority | undefined;
  readonly sourceLabel?: string | undefined;
  readonly dedupeKey?: string | undefined;
}

export interface BotvisCallerContext {
  readonly threadId: string | null;
  readonly botId: string | null;
  readonly conversationId: string | null;
  readonly parentTaskId: string | null;
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isProjectThread: boolean;
}

const VALID_QUICK_COMMAND_CATEGORIES = new Set<string>([
  "dev",
  "test",
  "build",
  "lint",
  "deploy",
  "ops",
  "custom",
]);

function trySyncValue<T>(
  fn: () => T,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error } {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

function safeNormalizePath(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return normalizeWorkspacePath(trimmed);
  } catch {
    return null;
  }
}

function findProjectByToken(
  token: string,
  projects: ReadonlyArray<ProjectInstance>,
): ProjectInstance | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    projects.find((p) => p.id === trimmed) ??
    projects.find((p) => p.name.toLowerCase() === lower) ??
    projects.find((p) => (p.aliases ?? []).some((alias) => alias.trim().toLowerCase() === lower)) ??
    null
  );
}

function inferCallerContextFromThreadId(
  cp: BotvisControlPlane,
  threadId: string | undefined,
): BotvisCallerContext {
  if (!threadId) {
    return {
      threadId: null,
      botId: null,
      conversationId: null,
      parentTaskId: null,
      projectId: null,
      workspaceRoot: null,
      isProjectThread: false,
    };
  }
  if (threadId.startsWith("botvis:conv:")) {
    const rest = threadId.slice("botvis:conv:".length);
    const colonIdx = rest.indexOf(":");
    const convId = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest;
    const conv = cp.store.inbox.getConversation(convId);
    const proj = conv?.projectId ? cp.store.getProject(conv.projectId) : null;
    return {
      threadId,
      botId: conv?.botId ?? null,
      conversationId: conv?.id ?? null,
      parentTaskId: null,
      projectId: conv?.projectId ?? null,
      workspaceRoot: proj ? safeNormalizePath(proj.workspaceRoot || proj.realPath) : null,
      isProjectThread: false,
    };
  }
  if (threadId.startsWith("botvis:task:")) {
    const taskId = threadId.slice("botvis:task:".length).trim();
    const task = taskId ? cp.store.inbox.getTask(taskId) : null;
    const proj = task?.primaryProjectId ? cp.store.getProject(task.primaryProjectId) : null;
    return {
      threadId,
      botId: task?.assignedBotId ?? null,
      conversationId: task?.sourceConversationId ?? null,
      parentTaskId: task?.id ?? null,
      projectId: task?.primaryProjectId ?? null,
      workspaceRoot: proj ? safeNormalizePath(proj.workspaceRoot || proj.realPath) : null,
      isProjectThread: false,
    };
  }
  const conversations = cp.store.inbox.listConversations();
  const hostTag = `host-thread:${threadId}`;
  const hostBot =
    cp.store
      .listBots()
      .find(
        (b) =>
          (b.tags ?? []).includes(hostTag) ||
          (threadId.startsWith("host-thread:") && (b.tags ?? []).includes(threadId)),
      ) ?? null;
  const matchedConv =
    conversations.find((c) => c.id === threadId) ??
    (hostBot
      ? (conversations
          .filter((c) => c.botId === hostBot.id)
          .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null)
      : null);
  if (hostBot || matchedConv || threadId.startsWith("host-thread:")) {
    const botId = hostBot?.id ?? matchedConv?.botId ?? null;
    const proj = matchedConv?.projectId ? cp.store.getProject(matchedConv.projectId) : null;
    return {
      threadId,
      botId,
      conversationId: matchedConv?.id ?? null,
      parentTaskId: null,
      projectId: matchedConv?.projectId ?? null,
      workspaceRoot: proj ? safeNormalizePath(proj.workspaceRoot || proj.realPath) : null,
      isProjectThread: false,
    };
  }
  return {
    threadId,
    botId: null,
    conversationId: null,
    parentTaskId: null,
    projectId: null,
    workspaceRoot: null,
    isProjectThread: false,
  };
}

export const resolveCallerContext = Effect.fn("BotvisMcpTools.resolveCallerContext")(function* (
  cp: BotvisControlPlane,
  threadId: string | undefined,
) {
  if (!threadId) {
    return inferCallerContextFromThreadId(cp, undefined);
  }
  if (threadId.startsWith("botvis:")) {
    return inferCallerContextFromThreadId(cp, threadId);
  }
  const inferred = inferCallerContextFromThreadId(cp, threadId);
  if (inferred.botId || inferred.conversationId || threadId.startsWith("host-thread:")) {
    return inferred;
  }

  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
  if (Option.isNone(threadsOpt)) {
    return inferred;
  }

  const shell = yield* threadsOpt.value
    .getThreadShell(ThreadId.make(threadId))
    .pipe(Effect.orElseSucceed(() => null));
  if (!shell || String(shell.projectId) === "botvis-chat-project") {
    return inferred;
  }

  let workspaceRoot: string | null = null;
  if (Option.isSome(projectStoreOpt)) {
    const projOpt = yield* projectStoreOpt.value
      .get(shell.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(projOpt)) {
      workspaceRoot = safeNormalizePath(projOpt.value.workspaceRoot);
    }
  }
  if (!workspaceRoot && shell.worktreePath) {
    workspaceRoot = safeNormalizePath(shell.worktreePath);
  }

  const allProjects = cp.store.listProjects();
  const matchedBotvisProject =
    allProjects.find((p) => p.id === String(shell.projectId)) ??
    (workspaceRoot
      ? allProjects.find(
          (p) =>
            safeNormalizePath(p.workspaceRoot) === workspaceRoot ||
            safeNormalizePath(p.realPath) === workspaceRoot,
        )
      : undefined) ??
    null;

  return {
    threadId,
    botId: null,
    conversationId: null,
    parentTaskId: null,
    projectId: matchedBotvisProject?.id ?? String(shell.projectId),
    workspaceRoot:
      workspaceRoot ??
      (matchedBotvisProject
        ? safeNormalizePath(matchedBotvisProject.workspaceRoot || matchedBotvisProject.realPath)
        : null),
    isProjectThread: true,
  } satisfies BotvisCallerContext;
});

export function queryBotvisProjects(
  cp: BotvisControlPlane,
  args: BotvisListProjectsArgs,
  callerBotId?: string | null,
): {
  readonly totalMatched: number;
  readonly returned: number;
  readonly projects: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly workspaceRoot: string;
    readonly tags: ReadonlyArray<string>;
  }>;
} {
  const effectiveBotId = args.allProjects ? null : args.botId?.trim() || callerBotId || null;
  const bot = effectiveBotId ? cp.store.getBot(effectiveBotId) : null;

  const baseProjects =
    bot && bot.projectScope && bot.projectScope.mode !== "all"
      ? cp.store.resolveBotManagedProjects(bot)
      : cp.store.listProjects().filter((p) => p.status === "active");

  const tagFilter = args.tag?.trim().toLowerCase() ?? "";
  const queryFilter = args.query?.trim().toLowerCase() ?? "";

  const matched = baseProjects.filter((project) => {
    const allTags = [...(project.userTags ?? []), ...(project.derivedTags ?? [])];
    if (tagFilter) {
      const hasTag =
        project.kind.toLowerCase() === tagFilter ||
        allTags.some((t) => t.toLowerCase() === tagFilter);
      if (!hasTag) return false;
    }
    if (queryFilter) {
      const haystack = [
        project.id,
        project.name,
        project.workspaceRoot,
        project.realPath,
        project.kind,
        ...allTags,
        ...(project.aliases ?? []),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(queryFilter)) return false;
    }
    return true;
  });

  const limit = Math.min(200, Math.max(1, Math.trunc(args.limit ?? 20)));
  const sliced = matched.slice(0, limit);

  return {
    totalMatched: matched.length,
    returned: sliced.length,
    projects: sliced.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      workspaceRoot: p.workspaceRoot || p.realPath,
      tags: [...new Set([...(p.userTags ?? []), ...(p.derivedTags ?? [])])].slice(0, 8),
    })),
  };
}

const activeDispatchTurn = Effect.fn("BotvisMcpTools.activeDispatchTurn")(function* (
  cp: BotvisControlPlane,
  caller: BotvisCallerContext,
) {
  if (!caller.threadId || caller.parentTaskId) return null;
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threads)) {
    if (!caller.conversationId) return null;
    const recent = cp.store.inbox.listRecentConversationMessages(caller.conversationId, 30);
    const latest = recent.at(-1);
    if (
      latest?.senderType !== "user" &&
      latest?.metadata?.status !== "streaming" &&
      latest?.metadata?.status !== "pending"
    )
      return null;
    const user = recent.findLast((m) => m.senderType === "user");
    return user && !user.taskId && user.metadata?.source !== "schedule"
      ? { text: user.content, messageId: undefined, runId: undefined }
      : null;
  }
  const threadId = ThreadId.make(caller.threadId);
  const shell = yield* threads.value.getThreadShell(threadId);
  if (!shell?.activeRunId) return null;
  const runId = shell.activeRunId;
  const records = yield* threads.value.getThreadRecords(threadId, ["runs", "messages"], {
    runIds: [runId],
    messageRunIds: [runId],
    messageRoles: ["user"],
  });
  const run = records.runs.find((candidate) => candidate.id === runId);
  const user = records.messages.find((m) => m.id === run?.userMessageId && m.role === "user");
  if (
    !user ||
    user.createdBy !== "user" ||
    user.scheduledTaskId ||
    user.senderThreadId ||
    user.notification
  ) {
    return null;
  }
  if (caller.conversationId && user.id.startsWith("botvis:msg:")) {
    const replyId = user.id.slice("botvis:msg:".length).replace(/:attempt:\d+$/u, "");
    if (cp.store.inbox.getConversationMessage(replyId)?.taskId) return null;
  }
  return { text: user.text, messageId: user.id, runId };
});

function isDispatchedAiTask(cp: BotvisControlPlane, taskId: string | null | undefined): boolean {
  if (!taskId) return false;
  const task = cp.store.inbox.getTask(taskId);
  return task?.metadata?.dispatchedByAi === true;
}

const isActiveTransferredBotTaskTurn = Effect.fn("BotvisMcpTools.isActiveTransferredBotTaskTurn")(
  function* (cp: BotvisControlPlane, caller: BotvisCallerContext) {
    if (isDispatchedAiTask(cp, caller.parentTaskId)) {
      return true;
    }
    if (!caller.conversationId) return false;
    const threads = yield* Effect.serviceOption(ThreadManagementService);
    if (Option.isSome(threads) && caller.threadId) {
      const threadId = ThreadId.make(caller.threadId);
      const shell = yield* threads.value
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell?.activeRunId) {
        const runId = shell.activeRunId;
        const records = yield* threads.value
          .getThreadRecords(threadId, ["runs", "messages"], {
            runIds: [runId],
            messageRunIds: [runId],
            messageRoles: ["user"],
          })
          .pipe(Effect.orElseSucceed(() => null));
        const run = records?.runs.find((candidate) => candidate.id === runId);
        const user = records?.messages.find(
          (m) => m.id === run?.userMessageId && m.role === "user",
        );
        if (user) {
          if (!user.id.startsWith("botvis:msg:")) return false;
          const replyId = user.id.slice("botvis:msg:".length).replace(/:attempt:\d+$/u, "");
          return isDispatchedAiTask(cp, cp.store.inbox.getConversationMessage(replyId)?.taskId);
        }
      }
    }
    const recent = cp.store.inbox.listRecentConversationMessages(caller.conversationId, 30);
    const latest = recent.at(-1);
    if (
      latest?.senderType !== "user" &&
      latest?.metadata?.status !== "streaming" &&
      latest?.metadata?.status !== "pending"
    ) {
      return false;
    }
    const latestUser = recent.findLast((m) => m.senderType === "user");
    return isDispatchedAiTask(cp, latestUser?.taskId);
  },
);

export const dispatchBotvisProjectTask = Effect.fn("BotvisMcpTools.dispatchProjectTask")(function* (
  cp: BotvisControlPlane,
  args: BotvisDispatchProjectTaskArgs,
  callerThreadId?: string,
) {
  const title = args.title.trim();
  const prompt = args.prompt.trim();
  if (!title || !prompt) {
    return yield* Effect.fail(new Error("Both 'title' and 'prompt' are required."));
  }

  const rawIds = [...new Set(args.projectIds.map((id) => id.trim()).filter(Boolean))];
  if (rawIds.length === 0) {
    return yield* Effect.fail(new Error("Provide at least one projectId in 'projectIds'."));
  }

  const activeProjects = cp.store.listProjects().filter((p) => p.status === "active");
  const resolvedProjects: ProjectInstance[] = [];
  const missingIds: string[] = [];

  for (const token of rawIds) {
    const lower = token.toLowerCase();
    const match =
      activeProjects.find((p) => p.id === token) ??
      activeProjects.find((p) => p.name.toLowerCase() === lower);
    if (!match) {
      missingIds.push(token);
    } else if (!resolvedProjects.some((p) => p.id === match.id)) {
      resolvedProjects.push(match);
    }
  }

  if (missingIds.length > 0) {
    return yield* Effect.fail(
      new Error(
        `Unknown project(s): ${missingIds.join(", ")}. Call botvis_list_projects first to inspect valid project IDs.`,
      ),
    );
  }

  const caller = yield* resolveCallerContext(cp, callerThreadId);
  const botId = args.botId?.trim() || caller.botId || "bot-default";
  const bot = cp.store.getBot(botId);
  const callerRuntimeMode = yield* readThreadRuntimeMode(caller.threadId ?? callerThreadId);
  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const dispatchedRuntimeMode = resolveDispatchedRuntimeMode({
    botPermissionMode: bot?.permissionMode,
    callerRuntimeMode,
    systemDefaultRuntimeMode,
  });
  const explicitModelSpec = pickExplicitModelExecutorSpec(args);
  const executionMode: "single_session" | "per_project" =
    args.executionMode === "single_session" || resolvedProjects.length === 1
      ? "single_session"
      : "per_project";
  const turn =
    args.requireConfirmation === undefined
      ? yield* activeDispatchTurn(cp, caller).pipe(Effect.orElseSucceed(() => null))
      : null;
  const allBots = cp.store.listBots();
  const mentioned = explicitlyMentionedProjectIds(turn?.text ?? "", activeProjects, allBots);
  const ambiguousMention = hasAmbiguousProjectMention(turn?.text ?? "", activeProjects, allBots);
  const transferredBotTask =
    args.requireConfirmation === undefined &&
    turn === null &&
    (yield* isActiveTransferredBotTaskTurn(cp, caller).pipe(Effect.orElseSucceed(() => false)));
  const managedProjects =
    bot && bot.projectScope && bot.projectScope.mode !== "all"
      ? cp.store.resolveBotManagedProjects(bot).filter((p) => p.status === "active")
      : null;
  const isSingleBoundBotProject =
    resolvedProjects.length === 1 &&
    managedProjects !== null &&
    managedProjects.length === 1 &&
    managedProjects[0]?.id === resolvedProjects[0]?.id;
  const mentionedDifferentProject =
    mentioned.size > 0 && !resolvedProjects.every((p) => mentioned.has(p.id));
  const isUnambiguousBotSingleTarget =
    !caller.isProjectThread &&
    resolvedProjects.length === 1 &&
    args.selectionMode !== "multiple" &&
    !ambiguousMention &&
    !mentionedDifferentProject &&
    (turn !== null || (isSingleBoundBotProject && dispatchedRuntimeMode === "full-access"));
  const requireConfirmation =
    args.requireConfirmation ??
    (transferredBotTask
      ? dispatchedRuntimeMode !== "full-access"
      : isUnambiguousBotSingleTarget
        ? false
        : !resolvedProjects.every((p) => mentioned.has(p.id)));

  if (requireConfirmation) {
    const selectionMode: BotChoiceSelectionMode =
      args.selectionMode === "single" || args.selectionMode === "multiple"
        ? args.selectionMode
        : resolvedProjects.length === 1
          ? "single"
          : "multiple";
    const reason = args.reason?.trim() || undefined;
    const proposal: BotProjectActionProposal = {
      title,
      ...(reason ? { reason } : {}),
      taskPrompt: prompt,
      selectionMode,
      executionMode,
      suggestedProjectIds: resolvedProjects.map((p) => p.id),
      ...(explicitModelSpec ? { executorSpec: explicitModelSpec } : {}),
      status: "pending",
    };

    const isTaskThread =
      caller.parentTaskId !== null || Boolean(caller.threadId?.startsWith("botvis:task:"));

    if (caller.threadId && (!caller.conversationId || isTaskThread)) {
      const targetMessageId = yield* resolveThreadContextMessageId(
        cp,
        caller.threadId,
        turn?.messageId,
      );
      persistThreadEnrichmentAndPublish(cp, {
        threadId: caller.threadId,
        messageId: targetMessageId,
        botId: isTaskThread ? botId : null,
        projectId: caller.projectId,
        patch: { projectAction: proposal },
      });
      return {
        ok: true as const,
        awaitingConfirmation: true as const,
        conversationId: null,
        threadId: caller.threadId,
        messageId: targetMessageId,
        executionMode,
        selectionMode,
        projects: resolvedProjects.map((p) => ({ id: p.id, name: p.name })),
        note: "Confirmation card attached to the current thread so the user can review and choose which projects to dispatch.",
      };
    }

    const allConvs = cp.store.inbox.listConversations();
    const targetConvId =
      (caller.conversationId && allConvs.some((c) => c.id === caller.conversationId)
        ? caller.conversationId
        : null) ??
      allConvs.find((c) => c.botId === botId)?.id ??
      cp.store.inbox.createConversation({
        title,
        scope: "bot",
        botId,
      }).id;

    // Attach to the active in-flight bot reply message if this tool was called during a Bot turn.
    const recentMsgs = cp.store.inbox.listRecentConversationMessages(targetConvId, 30);
    const activeReply = recentMsgs.findLast((m) => {
      if (m.senderType !== "bot" || (turn?.runId && m.runId !== turn.runId)) return false;
      const status = typeof m.metadata?.status === "string" ? m.metadata.status : "";
      return status === "pending" || status === "streaming" || status === "queued";
    });

    let messageId: string;
    if (activeReply) {
      cp.store.inbox.updateConversationMessage(activeReply.id, {
        metadata: { projectAction: proposal },
      });
      messageId = activeReply.id;
      cp.publishDomainEvent("conversation", targetConvId, "conversation.message_updated", {
        conversationId: targetConvId,
        messageId,
        status: activeReply.metadata?.status ?? null,
      });
    } else {
      const created = cp.store.inbox.addConversationMessage({
        conversationId: targetConvId,
        senderType: "bot",
        senderId: botId,
        taskId: caller.parentTaskId,
        kind: "text",
        content: reason ? `${title}\n\n${reason}` : title,
        metadata: {
          status: "completed",
          projectAction: proposal,
        },
      });
      messageId = created.id;
      cp.publishDomainEvent("conversation", targetConvId, "conversation.message_created", {
        conversationId: targetConvId,
        messageId,
      });
    }

    if (caller.threadId) {
      cp.publishDomainEvent("thread", caller.threadId, "thread.context_updated", {
        threadId: caller.threadId,
        messageId,
        conversationId: targetConvId,
      });
    }

    return {
      ok: true as const,
      awaitingConfirmation: true as const,
      conversationId: targetConvId,
      messageId,
      executionMode,
      selectionMode,
      projects: resolvedProjects.map((p) => ({ id: p.id, name: p.name })),
      note: "Confirmation card sent to the user so they can review and choose which projects to dispatch.",
    };
  }

  const rootTask = cp.store.inbox.createTask({
    title,
    description: prompt,
    scope: resolvedProjects.length === 1 ? "project" : "portfolio",
    primaryProjectId: resolvedProjects.length === 1 ? (resolvedProjects[0]?.id ?? null) : null,
    parentTaskId: caller.parentTaskId,
    sourceConversationId: caller.conversationId,
    assignedBotId: botId,
    source: "chat",
    status: "queued",
    metadata: {
      dispatchedByAi: true,
      executionMode,
      runtimeMode: dispatchedRuntimeMode,
      targetCount: resolvedProjects.length,
      targetProjectIds: resolvedProjects.map((p) => p.id),
      ...(explicitModelSpec ? { requestedExecutorSpec: explicitModelSpec } : {}),
      ...(caller.threadId ? { sourceThreadId: caller.threadId } : {}),
    },
  });

  resolvedProjects.forEach((project, index) => {
    cp.store.inbox.upsertTaskProjectLinkRow({
      taskId: rootTask.id,
      projectId: project.id,
      relation: resolvedProjects.length === 1 ? "primary" : "child",
      displayOrder: index,
    });
  });
  cp.publishDomainEvent("task", rootTask.id, "task.created", { task: rootTask });

  const childTasks: Task[] = [];
  let launchedCount = 0;

  if (executionMode === "per_project" && resolvedProjects.length > 1) {
    for (const project of resolvedProjects) {
      const child = cp.store.inbox.createTask({
        title: `${title} - ${project.name}`,
        description: prompt,
        scope: "project",
        primaryProjectId: project.id,
        parentTaskId: rootTask.id,
        sourceConversationId: caller.conversationId,
        assignedBotId: botId,
        source: "chat",
        status: "queued",
        metadata: {
          dispatchedByAi: true,
          executionMode: "per_project",
          runtimeMode: dispatchedRuntimeMode,
          ...(explicitModelSpec ? { requestedExecutorSpec: explicitModelSpec } : {}),
          ...(caller.threadId ? { sourceThreadId: caller.threadId } : {}),
        },
      });
      childTasks.push(child);
      cp.publishDomainEvent("task", child.id, "task.created", { task: child });
    }

    const launchResults = yield* Effect.forEach(
      childTasks,
      (child, index) => {
        const proj = resolvedProjects[index];
        if (!proj) return Effect.succeed(false);
        return launchBotvisTaskSession({
          cp,
          task: child,
          bot,
          targetProjects: [proj],
          executorSpec: { ...explicitModelSpec, runtimeMode: dispatchedRuntimeMode },
          modelDefaults: "system",
        }).pipe(Effect.orElseSucceed(() => false));
      },
      { concurrency: 2 },
    );
    launchedCount = launchResults.filter(Boolean).length;
  } else {
    const launched = yield* launchBotvisTaskSession({
      cp,
      task: rootTask,
      bot,
      targetProjects: resolvedProjects,
      executorSpec: { ...explicitModelSpec, runtimeMode: dispatchedRuntimeMode },
      modelDefaults: "system",
    }).pipe(Effect.orElseSucceed(() => false));
    if (launched) launchedCount = 1;
  }

  if (caller.threadId) {
    const targetMessageId = yield* resolveThreadContextMessageId(
      cp,
      caller.threadId,
      turn?.messageId,
    );
    const dispatchedTaskIds = [rootTask.id, ...childTasks.map((c) => c.id)];
    persistThreadEnrichmentAndPublish(cp, {
      threadId: caller.threadId,
      messageId: targetMessageId,
      botId: caller.isProjectThread ? null : botId,
      projectId: caller.projectId,
      patch: { dispatchedTaskIds },
    });
  }

  return {
    ok: true as const,
    awaitingConfirmation: false as const,
    taskId: rootTask.id,
    childTaskIds: childTasks.map((c) => c.id),
    executionMode,
    projects: resolvedProjects.map((p) => ({ id: p.id, name: p.name })),
    launchedCount,
  };
});

function persistThreadEnrichmentAndPublish(
  cp: BotvisControlPlane,
  input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly botId: string | null;
    readonly projectId: string | null;
    readonly patch: ThreadTurnEnrichmentPayload;
  },
): void {
  cp.store.inbox.upsertThreadTurnContext({
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    patch: input.patch,
  });
  cp.publishDomainEvent("thread", input.threadId, "thread.context_updated", {
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
  });
}

function getThreadRecordsMethod(threads: (typeof ThreadManagementService)["Service"]) {
  try {
    const candidate = threads.getThreadRecords;
    return typeof candidate === "function" ? candidate : null;
  } catch {
    return null;
  }
}

const resolveThreadContextMessageId = Effect.fn("BotvisMcpTools.resolveThreadContextMessageId")(
  function* (cp: BotvisControlPlane, threadId: string, preferredMessageId?: string) {
    if (preferredMessageId?.trim()) return preferredMessageId.trim();
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    if (Option.isSome(threadsOpt)) {
      const getThreadRecordsFn = getThreadRecordsMethod(threadsOpt.value);
      if (getThreadRecordsFn) {
        const records = yield* getThreadRecordsFn(ThreadId.make(threadId), ["messages"]).pipe(
          Effect.catchCause(() => Effect.succeed(null)),
        );
        const latest = records?.messages?.at(-1);
        if (latest?.id) {
          return String(latest.id);
        }
      }
    }
    const enrichments = cp.store.inbox.listThreadTurnContexts(threadId);
    if (enrichments.length > 0) {
      return enrichments.at(-1)!.messageId;
    }
    return `botvis:msg:${NodeCrypto.randomUUID()}`;
  },
);

export function queryBotvisBots(cp: BotvisControlPlane, args: BotvisListBotsArgs) {
  const query = args.query?.trim().toLowerCase() ?? "";
  const role = args.role?.trim() ?? "";
  const limit = Math.max(1, Math.min(200, Math.floor(args.limit ?? 20)));
  const candidates = cp.store.listBots().filter((bot) => {
    if (args.includeDisabled !== true && !bot.enabled) return false;
    if (role && bot.role !== role) return false;
    if (!query) return true;
    const visibleTags = (bot.tags ?? []).filter((tag) => !tag.startsWith("host-thread:")).join(" ");
    const haystack = [
      bot.id,
      bot.name,
      bot.description ?? "",
      bot.customRoleLabel ?? "",
      visibleTags,
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });

  return {
    totalMatched: candidates.length,
    returned: Math.min(candidates.length, limit),
    bots: candidates.slice(0, limit).map((bot) => ({
      id: bot.id,
      name: bot.name,
      enabled: bot.enabled,
      role: bot.role ?? null,
      customRoleLabel: bot.customRoleLabel ?? null,
      description: bot.description ?? null,
      defaultProvider: bot.defaultProvider ?? bot.provider ?? null,
      defaultModel: bot.defaultModel ?? bot.model ?? null,
      managedProjectCount: cp.store.resolveBotManagedProjects(bot).length,
    })),
  };
}

function findBotByToken(token: string, bots: ReadonlyArray<BotProfile>): BotProfile | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    bots.find((b) => b.id === trimmed) ?? bots.find((b) => b.name.toLowerCase() === lower) ?? null
  );
}

function createDispatchConversation(
  cp: BotvisControlPlane,
  bot: BotProfile,
  title: string,
  targetProjects: ReadonlyArray<ProjectInstance>,
): Conversation {
  const created = cp.store.inbox.createConversation({
    title,
    scope: "bot",
    botId: bot.id,
    projectId: targetProjects.length === 1 ? (targetProjects[0]?.id ?? null) : null,
  });
  cp.publishDomainEvent("conversation", created.id, "conversation.created", {
    conversation: created,
  });
  return created;
}

function resolveBotDispatchOnCompleteMode(
  args: Pick<BotvisDispatchBotTaskArgs, "onCompleteMode" | "notifyCallerOnComplete">,
): BotDispatchOnCompleteMode {
  if (args.onCompleteMode === "wake_caller") return "wake_caller";
  if (args.onCompleteMode === "none") return "none";
  return args.notifyCallerOnComplete === true ? "wake_caller" : "none";
}

function resolveBotDispatchMaxAutoWakeRounds(raw?: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return BOT_DISPATCH_DEFAULT_MAX_AUTO_WAKE_ROUNDS;
  }
  return Math.min(BOT_DISPATCH_MAX_AUTO_WAKE_ROUNDS, Math.max(1, Math.trunc(raw)));
}

function readInheritedBotWakeDepth(cp: BotvisControlPlane, caller: BotvisCallerContext): number {
  let maxDepth = 0;
  const inspectTask = (task: Task | null | undefined) => {
    if (!task?.metadata || task.metadata.onCompleteMode !== "wake_caller") return;
    const round = task.metadata.wakeRound;
    if (typeof round === "number" && Number.isFinite(round) && round > maxDepth) {
      maxDepth = Math.trunc(round);
    }
  };
  if (caller.parentTaskId) {
    inspectTask(cp.store.inbox.getTask(caller.parentTaskId));
  }
  if (caller.conversationId) {
    for (const candidate of cp.store.inbox.listTasksForThread("", caller.conversationId)) {
      if (candidate.sourceConversationId === caller.conversationId) {
        inspectTask(candidate);
      }
    }
  }
  return maxDepth;
}

export const dispatchBotvisBotTask = Effect.fn("BotvisMcpTools.dispatchBotTask")(function* (
  cp: BotvisControlPlane,
  args: BotvisDispatchBotTaskArgs,
  callerThreadId?: string,
) {
  const botToken = args.botId.trim();
  const prompt = args.prompt.trim();
  if (!botToken || !prompt) {
    return yield* Effect.fail(new Error("Both 'botId' and 'prompt' are required."));
  }

  const targetBot = findBotByToken(botToken, cp.store.listBots());
  if (!targetBot) {
    return yield* Effect.fail(
      new Error(`Unknown bot "${botToken}". Call botvis_list_bots first to inspect valid Bots.`),
    );
  }
  if (!targetBot.enabled) {
    return yield* Effect.fail(new Error(`Bot "${targetBot.name}" (${targetBot.id}) is disabled.`));
  }

  const rawProjectIds = [
    ...new Set((args.projectIds ?? []).map((id) => id.trim()).filter(Boolean)),
  ];
  const activeProjects = cp.store.listProjects().filter((p) => p.status === "active");
  const targetProjects: ProjectInstance[] = [];
  const missingProjects: string[] = [];
  for (const token of rawProjectIds) {
    const match = findProjectByToken(token, activeProjects);
    if (!match) {
      missingProjects.push(token);
    } else if (!targetProjects.some((p) => p.id === match.id)) {
      targetProjects.push(match);
    }
  }
  if (missingProjects.length > 0) {
    return yield* Effect.fail(
      new Error(
        `Unknown project(s): ${missingProjects.join(", ")}. Call botvis_list_projects first to inspect valid project IDs.`,
      ),
    );
  }

  const caller = yield* resolveCallerContext(cp, callerThreadId);
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  const callerRuntimeMode = yield* readThreadRuntimeMode(caller.threadId ?? callerThreadId);
  const systemDefaultRuntimeMode = yield* readSystemDefaultRuntimeMode;
  const dispatchedRuntimeMode = resolveDispatchedRuntimeMode({
    botPermissionMode: targetBot.permissionMode,
    callerRuntimeMode,
    systemDefaultRuntimeMode,
  });
  const explicitModelSpec = pickExplicitModelExecutorSpec(args);
  const onCompleteMode = resolveBotDispatchOnCompleteMode(args);
  const maxAutoWakeRounds = resolveBotDispatchMaxAutoWakeRounds(args.maxAutoWakeRounds);
  const inheritedWakeDepth =
    onCompleteMode === "wake_caller" ? readInheritedBotWakeDepth(cp, caller) : 0;
  const pairDeliveredWakes =
    onCompleteMode === "wake_caller" && caller.threadId
      ? countDeliveredBotTaskAutoWakes(cp, caller.threadId, targetBot.id)
      : 0;
  const priorWakeRounds = Math.max(pairDeliveredWakes, inheritedWakeDepth);
  const wakeRound =
    onCompleteMode === "wake_caller" && caller.threadId ? priorWakeRounds + 1 : undefined;
  const initialWakeSkippedReason =
    onCompleteMode !== "wake_caller"
      ? undefined
      : !caller.threadId
        ? "missing_source_thread"
        : priorWakeRounds >= maxAutoWakeRounds
          ? "max_auto_wake_rounds_exceeded"
          : undefined;
  const title =
    args.title?.trim() || prompt.split(/\r?\n/)[0]?.trim().slice(0, 80) || targetBot.name;

  const convRes = trySyncValue(() =>
    createDispatchConversation(cp, targetBot, title, targetProjects),
  );
  if (!convRes.ok) {
    return yield* Effect.fail(convRes.error);
  }
  const targetConversation = convRes.value;
  const ensuredThread = yield* ensureBotvisConversationThread(cp, targetConversation.id, {
    runtimeMode: dispatchedRuntimeMode,
    modelDefaults: "system",
    ...(explicitModelSpec ? { executorSpec: explicitModelSpec } : {}),
  }).pipe(Effect.orElseSucceed(() => null));
  const targetThreadId = ensuredThread?.threadId ?? botConversationThreadId(targetConversation.id);

  const task = cp.store.inbox.createTask({
    title,
    description: prompt,
    scope:
      targetProjects.length === 1 ? "project" : targetProjects.length > 1 ? "portfolio" : "bot",
    primaryProjectId: targetProjects.length === 1 ? (targetProjects[0]?.id ?? null) : null,
    parentTaskId: caller.parentTaskId,
    sourceConversationId: targetConversation.id,
    assignedBotId: targetBot.id,
    source: "chat",
    status: "queued",
    metadata: {
      dispatchedByAi: true,
      runtimeMode: dispatchedRuntimeMode,
      onCompleteMode,
      targetBotId: targetBot.id,
      targetConversationId: targetConversation.id,
      threadId: targetThreadId,
      ...(explicitModelSpec ? { requestedExecutorSpec: explicitModelSpec } : {}),
      ...(caller.threadId ? { sourceThreadId: caller.threadId } : {}),
      ...(caller.botId ? { sourceBotId: caller.botId } : {}),
      ...(caller.conversationId ? { sourceConversationId: caller.conversationId } : {}),
      ...(onCompleteMode === "wake_caller"
        ? {
            maxAutoWakeRounds,
            ...(wakeRound !== undefined ? { wakeRound } : {}),
            ...(initialWakeSkippedReason
              ? { wakeDelivered: false, wakeSkippedReason: initialWakeSkippedReason }
              : {}),
          }
        : {}),
      ...(targetProjects.length > 0 ? { targetProjectIds: targetProjects.map((p) => p.id) } : {}),
    },
  });

  targetProjects.forEach((project, index) => {
    cp.store.inbox.upsertTaskProjectLinkRow({
      taskId: task.id,
      projectId: project.id,
      relation: targetProjects.length === 1 ? "primary" : "child",
      displayOrder: index,
    });
  });
  cp.publishDomainEvent("task", task.id, "task.created", { task });

  const onWakeComplete: BotvisChatTurnOnComplete | undefined =
    onCompleteMode === "wake_caller" && caller.threadId && !initialWakeSkippedReason
      ? (outcome) =>
          deliverBotTaskCompletionWake({
            cp,
            threads: Option.getOrNull(threadsOpt),
            taskId: task.id,
            taskTitle: title,
            botId: targetBot.id,
            botName: targetBot.name,
            sourceThreadId: caller.threadId!,
            sourceConversationId: caller.conversationId,
            targetConversationId: targetConversation.id,
            targetThreadId,
            wakeRound: wakeRound ?? 1,
            maxAutoWakeRounds,
            inheritedWakeDepth,
            outcome,
          }).pipe(Effect.asVoid)
      : undefined;

  let launched = false;
  if (targetProjects.length > 0) {
    launched = yield* launchBotvisTaskSession({
      cp,
      task,
      bot: targetBot,
      targetProjects,
      targetConversationId: targetConversation.id,
      executorSpec: { ...explicitModelSpec, runtimeMode: dispatchedRuntimeMode },
      modelDefaults: "system",
      ...(onWakeComplete ? { onComplete: onWakeComplete } : {}),
    }).pipe(Effect.orElseSucceed(() => false));
  } else {
    const userMsg = cp.store.inbox.addConversationMessage({
      conversationId: targetConversation.id,
      senderType: "user",
      senderId: "local-user",
      taskId: task.id,
      kind: "text",
      content: prompt,
      ...(caller.threadId
        ? {
            metadata: {
              sourceThreadId: caller.threadId,
              ...(caller.botId ? { sourceBotId: caller.botId } : {}),
            },
          }
        : {}),
    });
    const pendingReply = cp.store.inbox.addConversationMessage({
      conversationId: targetConversation.id,
      senderType: "bot",
      senderId: targetBot.id,
      taskId: task.id,
      kind: "text",
      content: "",
      metadata: { status: "pending" },
    });
    cp.publishDomainEvent("conversation", targetConversation.id, "conversation.message_created", {
      conversationId: targetConversation.id,
      messageId: userMsg.id,
    });
    cp.publishDomainEvent("conversation", targetConversation.id, "conversation.message_created", {
      conversationId: targetConversation.id,
      messageId: pendingReply.id,
    });

    launched = yield* launchBotvisChatTurn({
      cp,
      conversationId: targetConversation.id,
      replyMessageId: pendingReply.id,
      bot: targetBot,
      userContent: prompt,
      executorSpec: { ...explicitModelSpec, runtimeMode: dispatchedRuntimeMode },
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
            outcome.status === "cancelled" ? "cancelled" : "failed",
            outcome.error === "timeout"
              ? "Session timed out"
              : outcome.status === "cancelled"
                ? "Session cancelled"
                : `Session ${outcome.error ?? "failed"}`,
          );
        }
        return onWakeComplete?.(outcome);
      },
    }).pipe(Effect.orElseSucceed(() => false));

    if (launched) {
      safeTransitionTaskStatus(cp, task.id, "in_progress");
    }
  }

  if (caller.threadId) {
    const callerMsgId = yield* resolveThreadContextMessageId(cp, caller.threadId);
    persistThreadEnrichmentAndPublish(cp, {
      threadId: caller.threadId,
      messageId: callerMsgId,
      botId: caller.isProjectThread ? null : caller.botId,
      projectId: caller.projectId,
      patch: { dispatchedTaskIds: [task.id] },
    });
  }

  const wakeArmed =
    onCompleteMode === "wake_caller" &&
    launched &&
    Boolean(caller.threadId) &&
    !initialWakeSkippedReason;

  return {
    ok: true as const,
    taskId: task.id,
    botId: targetBot.id,
    botName: targetBot.name,
    conversationId: targetConversation.id,
    threadId: targetThreadId,
    projectIds: targetProjects.map((p) => p.id),
    launched,
    onCompleteMode,
    ...(wakeArmed
      ? {
          wakeRound,
          maxAutoWakeRounds,
          next: BOT_DISPATCH_WAKE_NEXT,
        }
      : onCompleteMode === "wake_caller" && initialWakeSkippedReason
        ? {
            ...(wakeRound !== undefined ? { wakeRound } : {}),
            maxAutoWakeRounds,
            wakeSkippedReason: initialWakeSkippedReason,
          }
        : {}),
  };
});

const VALID_INBOX_PRIORITIES = new Set<string>(["low", "normal", "high", "urgent"]);

export const submitBotvisInboxItem = Effect.fn("BotvisMcpTools.submitInboxItem")(function* (
  cp: BotvisControlPlane,
  args: BotvisSubmitInboxItemArgs,
  callerThreadId?: string,
) {
  const title = args.title.trim().slice(0, 200);
  const summary = args.summary.trim();
  if (!title || !summary) {
    return yield* Effect.fail(new Error("Both 'title' and 'summary' are required."));
  }

  const kind: InboxProposalKind = args.kind === "finding" ? "finding" : "proposed_task";
  const priority: InboxTaskPriority =
    typeof args.priority === "string" && VALID_INBOX_PRIORITIES.has(args.priority)
      ? (args.priority as InboxTaskPriority)
      : "normal";

  const caller = yield* resolveCallerContext(cp, callerThreadId);
  const activeProjects = cp.store.listProjects().filter((project) => project.status === "active");
  const rawProjectTokens = [
    ...new Set((args.targetProjectIds ?? []).map((token) => token.trim()).filter(Boolean)),
  ];
  const resolvedProjects: ProjectInstance[] = [];
  for (const token of rawProjectTokens) {
    const match = findProjectByToken(token, activeProjects);
    if (match && !resolvedProjects.some((project) => project.id === match.id)) {
      resolvedProjects.push(match);
    }
  }
  if (resolvedProjects.length === 0 && caller.projectId) {
    const callerProject = activeProjects.find((project) => project.id === caller.projectId);
    if (callerProject) {
      resolvedProjects.push(callerProject);
    }
  }

  const allBots = cp.store.listBots();
  const explicitBot = args.targetBotId?.trim()
    ? findBotByToken(args.targetBotId.trim(), allBots)
    : null;
  const callerBot = caller.botId ? (allBots.find((bot) => bot.id === caller.botId) ?? null) : null;
  const resolvedBot =
    (explicitBot && explicitBot.enabled ? explicitBot : null) ??
    (callerBot && callerBot.enabled ? callerBot : null);

  const parentTask = caller.parentTaskId ? cp.store.inbox.getTask(caller.parentTaskId) : null;
  const schedule = parentTask?.scheduleId
    ? cp.store.schedules.getSchedule(parentTask.scheduleId)
    : null;

  const evidence = (args.evidence ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12);
  const recommendation = args.recommendation?.trim() || null;
  const executionPrompt = args.executionPrompt?.trim() || null;
  const dedupeKey = args.dedupeKey?.trim() || null;
  const sourceLabel =
    args.sourceLabel?.trim() ||
    schedule?.name ||
    resolvedBot?.name ||
    resolvedProjects[0]?.name ||
    null;

  const proposalPayload: InboxProposalPayload = {
    kind,
    ...(evidence.length > 0 ? { evidence } : {}),
    recommendation,
    ...(resolvedProjects.length > 0
      ? { targetProjectIds: resolvedProjects.map((project) => project.id) }
      : {}),
    targetBotId: resolvedBot?.id ?? null,
    executionPrompt,
    sourceLabel,
    dedupeKey,
    resolution: null,
    resolvedAt: null,
    resolvedNote: null,
    dispatchedTaskId: null,
    dispatchedConversationId: null,
    dispatchedThreadId: null,
  };

  if (dedupeKey) {
    const dedupeCandidates = cp.store.inbox.listTasks({ limit: 500 });
    const existingPending = dedupeCandidates.find((candidate) => {
      if (candidate.status !== "idea" || !candidate.needsAction) return false;
      const existingProposal = readInboxProposal(candidate);
      return existingProposal?.dedupeKey === dedupeKey && existingProposal.resolution === null;
    });
    if (existingPending) {
      const nowIso = new Date().toISOString();
      const updated: Task = {
        ...existingPending,
        title,
        description: summary,
        priority,
        primaryProjectId: resolvedProjects[0]?.id ?? existingPending.primaryProjectId,
        assignedBotId: resolvedBot?.id ?? existingPending.assignedBotId ?? null,
        needsAction: true,
        metadata: {
          ...existingPending.metadata,
          inboxProposal: proposalPayload,
        },
        updatedAt: nowIso,
      };
      cp.store.inbox.upsertTaskRow(updated);
      resolvedProjects.forEach((project, index) => {
        cp.store.inbox.upsertTaskProjectLinkRow({
          taskId: updated.id,
          projectId: project.id,
          relation: index === 0 ? "primary" : "child",
          displayOrder: index,
        });
      });
      cp.publishDomainEvent("task", updated.id, "task.updated", { task: updated });
      return {
        ok: true as const,
        deduplicated: true as const,
        taskId: updated.id,
        kind,
        status: updated.status,
      };
    }

    const existingResolved = dedupeCandidates.find((candidate) => {
      const existingProposal = readInboxProposal(candidate);
      if (existingProposal?.dedupeKey !== dedupeKey) return false;
      if (existingProposal.resolution !== null) return true;
      // Legacy dismiss_attention cleared needsAction without setting resolution.
      return candidate.status === "idea" && !candidate.needsAction;
    });
    if (existingResolved) {
      return {
        ok: true as const,
        deduplicated: true as const,
        suppressed: true as const,
        taskId: existingResolved.id,
        kind,
        status: existingResolved.status,
      };
    }
  }

  const created = cp.store.inbox.createTask({
    title,
    description: summary,
    scope:
      resolvedProjects.length > 1
        ? "portfolio"
        : resolvedProjects.length === 1
          ? "project"
          : resolvedBot
            ? "bot"
            : "global",
    primaryProjectId: resolvedProjects[0]?.id ?? null,
    parentTaskId: caller.parentTaskId,
    sourceConversationId: caller.conversationId,
    scheduleId: parentTask?.scheduleId ?? null,
    occurrenceId: parentTask?.occurrenceId ?? null,
    assignedBotId: resolvedBot?.id ?? null,
    source: parentTask?.scheduleId ? "schedule" : "chat",
    status: "idea",
    needsAction: true,
    priority,
    metadata: {
      inboxProposal: proposalPayload,
      ...(caller.threadId ? { sourceThreadId: caller.threadId } : {}),
    },
  });
  resolvedProjects.slice(1).forEach((project, index) => {
    cp.store.inbox.upsertTaskProjectLinkRow({
      taskId: created.id,
      projectId: project.id,
      relation: "child",
      displayOrder: index + 1,
    });
  });
  cp.publishDomainEvent("task", created.id, "task.created", { task: created });

  return {
    ok: true as const,
    deduplicated: false as const,
    taskId: created.id,
    kind,
    status: created.status,
  };
});

export const listBotvisQuickCommands = Effect.fn("BotvisMcpTools.listQuickCommands")(function* (
  cp: BotvisControlPlane,
  args: BotvisListQuickCommandsArgs,
  callerThreadId?: string,
) {
  const caller = yield* resolveCallerContext(cp, callerThreadId);
  if (args.category !== undefined && !VALID_QUICK_COMMAND_CATEGORIES.has(args.category)) {
    return yield* Effect.fail(new Error(`Invalid category "${args.category}".`));
  }

  if (caller.isProjectThread) {
    const res = cp.listQuickCommands({
      projectId: caller.projectId,
      workspaceRoot: caller.workspaceRoot,
      scope: args.scope,
      query: args.query,
      category: args.category,
      runningOnly: args.runningOnly,
    });
    return {
      scope: "project" as const,
      projectId: caller.projectId,
      workspaceRoot: caller.workspaceRoot,
      total: res.commands.length,
      commands: res.commands,
      activeRuns: res.activeRuns,
    };
  }

  const allProjects = cp.store.listProjects();
  let projectId: string | null = null;
  let workspaceRoot: string | null = null;
  if (args.projectId?.trim()) {
    const matched = findProjectByToken(args.projectId, allProjects);
    if (!matched) {
      return yield* Effect.fail(
        new Error(
          `Unknown project "${args.projectId}". Call botvis_list_projects first to inspect valid project IDs.`,
        ),
      );
    }
    projectId = matched.id;
    workspaceRoot = safeNormalizePath(matched.workspaceRoot || matched.realPath);
  }

  const targetBotId = args.botId?.trim() || caller.botId || undefined;
  const res = projectId
    ? cp.listQuickCommands({
        projectId,
        workspaceRoot,
        scope: args.scope,
        query: args.query,
        category: args.category,
        runningOnly: args.runningOnly,
      })
    : cp.listQuickCommands({
        botId: targetBotId,
        scope: args.scope,
        query: args.query,
        category: args.category,
        runningOnly: args.runningOnly,
      });

  return {
    scope: args.scope ?? (projectId ? "project" : targetBotId ? "bot" : "all"),
    total: res.commands.length,
    commands: res.commands,
    activeRuns: res.activeRuns,
  };
});

export const proposeBotvisQuickCommands = Effect.fn("BotvisMcpTools.proposeQuickCommands")(
  function* (
    cp: BotvisControlPlane,
    args: BotvisProposeQuickCommandsArgs,
    callerThreadId?: string,
  ) {
    if (!Array.isArray(args.items) || args.items.length === 0) {
      return yield* Effect.fail(new Error("Provide at least one item in 'items'."));
    }

    const caller = yield* resolveCallerContext(cp, callerThreadId);
    const activeProjects = cp.store.listProjects().filter((p) => p.status === "active");
    const allProjects = cp.store.listProjects();
    const effectiveBotId = caller.isProjectThread
      ? null
      : args.botId?.trim() || caller.botId || "bot-default";

    const preparedItems: QuickCommandProposalItem[] = [];
    for (const rawItem of args.items) {
      const name = typeof rawItem.name === "string" ? rawItem.name.trim() : "";
      const command = typeof rawItem.command === "string" ? rawItem.command.trim() : "";
      if (!name || !command) {
        return yield* Effect.fail(
          new Error("Each quick command item requires non-empty 'name' and 'command'."),
        );
      }

      const rawCategory = rawItem.category ?? "custom";
      if (!VALID_QUICK_COMMAND_CATEGORIES.has(rawCategory)) {
        return yield* Effect.fail(new Error(`Invalid quick command category "${rawCategory}".`));
      }
      const category = rawCategory as QuickCommandCategory;
      const action: "create" | "update" = rawItem.action === "update" ? "update" : "create";
      const targetCommandId = rawItem.targetCommandId?.trim() || undefined;
      const description = rawItem.description?.trim() || undefined;
      const cwd = rawItem.cwd?.trim() || undefined;

      if (caller.isProjectThread) {
        if (rawItem.scope === "bot") {
          return yield* Effect.fail(
            new Error("Project threads can only propose project-scoped quick commands."),
          );
        }
        if (rawItem.projectId?.trim()) {
          const requestedProj =
            findProjectByToken(rawItem.projectId, activeProjects) ??
            findProjectByToken(rawItem.projectId, allProjects);
          const sameId = rawItem.projectId.trim() === caller.projectId;
          const sameMatchedId = requestedProj?.id === caller.projectId;
          const sameWorkspace =
            Boolean(caller.workspaceRoot) &&
            Boolean(requestedProj) &&
            (safeNormalizePath(requestedProj!.workspaceRoot) === caller.workspaceRoot ||
              safeNormalizePath(requestedProj!.realPath) === caller.workspaceRoot);
          if (!sameId && !sameMatchedId && !sameWorkspace) {
            return yield* Effect.fail(
              new Error("Project threads can only propose quick commands for the current project."),
            );
          }
        }
        preparedItems.push({
          action,
          ...(targetCommandId ? { targetCommandId } : {}),
          scope: "project",
          projectId: caller.projectId,
          workspaceRoot: caller.workspaceRoot,
          botId: null,
          name,
          ...(description ? { description } : {}),
          command,
          ...(cwd ? { cwd } : {}),
          category,
          ...(rawItem.longRunning !== undefined ? { longRunning: rawItem.longRunning } : {}),
          ...(rawItem.confirmBeforeRun !== undefined
            ? { confirmBeforeRun: rawItem.confirmBeforeRun }
            : {}),
        });
        continue;
      }

      const itemScope: QuickCommandScope =
        rawItem.scope === "bot" || rawItem.scope === "project"
          ? rawItem.scope
          : rawItem.projectId?.trim() || rawItem.workspaceRoot?.trim()
            ? "project"
            : "bot";

      if (itemScope === "bot") {
        const itemBotId = rawItem.botId?.trim() || effectiveBotId || "bot-default";
        preparedItems.push({
          action,
          ...(targetCommandId ? { targetCommandId } : {}),
          scope: "bot",
          projectId: null,
          workspaceRoot: null,
          botId: itemBotId,
          name,
          ...(description ? { description } : {}),
          command,
          ...(cwd ? { cwd } : {}),
          category,
          ...(rawItem.longRunning !== undefined ? { longRunning: rawItem.longRunning } : {}),
          ...(rawItem.confirmBeforeRun !== undefined
            ? { confirmBeforeRun: rawItem.confirmBeforeRun }
            : {}),
        });
        continue;
      }

      let itemProjectId: string | null = null;
      let itemWorkspaceRoot: string | null = safeNormalizePath(rawItem.workspaceRoot);
      if (rawItem.projectId?.trim()) {
        const matched =
          findProjectByToken(rawItem.projectId, activeProjects) ??
          findProjectByToken(rawItem.projectId, allProjects);
        if (!matched && !itemWorkspaceRoot) {
          return yield* Effect.fail(
            new Error(
              `Unknown project "${rawItem.projectId}". Call botvis_list_projects first to inspect valid project IDs.`,
            ),
          );
        }
        itemProjectId = matched?.id ?? rawItem.projectId.trim();
        itemWorkspaceRoot =
          itemWorkspaceRoot ??
          (matched ? safeNormalizePath(matched.workspaceRoot || matched.realPath) : null);
      } else if (itemWorkspaceRoot) {
        const matchedByPath = allProjects.find(
          (p) =>
            safeNormalizePath(p.workspaceRoot) === itemWorkspaceRoot ||
            safeNormalizePath(p.realPath) === itemWorkspaceRoot,
        );
        itemProjectId = matchedByPath?.id ?? null;
      } else {
        return yield* Effect.fail(
          new Error(
            `Project-scoped quick command "${name}" requires 'projectId' or 'workspaceRoot'.`,
          ),
        );
      }

      preparedItems.push({
        action,
        ...(targetCommandId ? { targetCommandId } : {}),
        scope: "project",
        projectId: itemProjectId,
        workspaceRoot: itemWorkspaceRoot,
        botId: null,
        name,
        ...(description ? { description } : {}),
        command,
        ...(cwd ? { cwd } : {}),
        category,
        ...(rawItem.longRunning !== undefined ? { longRunning: rawItem.longRunning } : {}),
        ...(rawItem.confirmBeforeRun !== undefined
          ? { confirmBeforeRun: rawItem.confirmBeforeRun }
          : {}),
      });
    }

    // Validate cwd boundaries before touching conversation messages so failures leave no orphan message.
    const cwdCheck = trySyncValue(() => {
      for (const item of preparedItems) {
        if (item.scope === "project") {
          if (item.workspaceRoot) {
            resolveSafeCommandCwd({
              scope: "project",
              projectRoot: item.workspaceRoot,
              requestedCwd: item.cwd,
            });
          }
        } else if (item.cwd) {
          resolveSafeCommandCwd({
            scope: "bot",
            requestedCwd: item.cwd,
            fallbackBotCwd: cp.botWorkspaceFallbackDir,
          });
        }
      }
    });
    if (!cwdCheck.ok) {
      return yield* Effect.fail(cwdCheck.error);
    }

    const reason = args.reason?.trim() || null;

    const isTaskThread =
      caller.parentTaskId !== null || Boolean(caller.threadId?.startsWith("botvis:task:"));

    if (caller.isProjectThread || (caller.threadId && isTaskThread)) {
      const proposalMessageId = caller.threadId
        ? yield* resolveThreadContextMessageId(cp, caller.threadId)
        : null;
      const uniqueProjectIds = new Set(
        preparedItems.map((i) => i.projectId).filter((v): v is string => Boolean(v)),
      );
      const allProjectScoped = preparedItems.every((i) => i.scope === "project");
      const proposalScope: QuickCommandScope =
        caller.isProjectThread || allProjectScoped ? "project" : "bot";
      const proposalBotId = caller.isProjectThread ? null : effectiveBotId || null;
      const proposalProjectId =
        caller.projectId ?? (uniqueProjectIds.size === 1 ? [...uniqueProjectIds][0]! : null);
      const proposalWorkspaceRoot =
        caller.workspaceRoot ??
        (proposalProjectId
          ? (preparedItems.find((i) => i.projectId === proposalProjectId)?.workspaceRoot ?? null)
          : null);
      const proposalRes = trySyncValue(() =>
        cp.createQuickCommandProposal({
          scope: proposalScope,
          botId: proposalBotId,
          conversationId: null,
          threadId: caller.threadId,
          projectId: proposalProjectId,
          workspaceRoot: proposalWorkspaceRoot,
          messageId: proposalMessageId,
          reason,
          items: preparedItems,
        }),
      );
      if (!proposalRes.ok) {
        return yield* Effect.fail(proposalRes.error);
      }
      const proposal = proposalRes.value;
      if (caller.threadId && proposalMessageId) {
        persistThreadEnrichmentAndPublish(cp, {
          threadId: caller.threadId,
          messageId: proposalMessageId,
          botId: proposalBotId,
          projectId: proposalProjectId,
          patch: {
            quickCommandProposal: proposal,
            quickCommandProposalIds: [proposal.id],
          },
        });
      }
      return {
        ok: true as const,
        awaitingConfirmation: true as const,
        proposalId: proposal.id,
        count: proposal.items.length,
        items: proposal.items,
        note: "Quick command proposal created and awaiting user confirmation in the right-hand Quick Commands panel.",
      };
    }

    const botId = effectiveBotId || "bot-default";
    const allConvs = cp.store.inbox.listConversations();
    const targetConvId =
      (caller.conversationId && allConvs.some((c) => c.id === caller.conversationId)
        ? caller.conversationId
        : null) ??
      allConvs.find((c) => c.botId === botId)?.id ??
      cp.store.inbox.createConversation({
        title: reason || "Quick Commands",
        scope: "bot",
        botId,
      }).id;

    const recentMsgs = cp.store.inbox.listConversationMessages(targetConvId, 30);
    const activeReply = [...recentMsgs].reverse().find((m) => {
      if (m.senderType === "user") return false;
      const status = typeof m.metadata?.status === "string" ? m.metadata.status : "";
      return status === "pending" || status === "streaming";
    });

    const uniqueProjectIds = new Set(
      preparedItems.map((i) => i.projectId).filter((v): v is string => Boolean(v)),
    );
    const allProjectScoped = preparedItems.every((i) => i.scope === "project");
    const proposalScope: QuickCommandScope = allProjectScoped ? "project" : "bot";
    const proposalProjectId = uniqueProjectIds.size === 1 ? [...uniqueProjectIds][0]! : null;
    const proposalWorkspaceRoot = proposalProjectId
      ? (preparedItems.find((i) => i.projectId === proposalProjectId)?.workspaceRoot ?? null)
      : null;

    if (activeReply) {
      const proposalRes = trySyncValue(() =>
        cp.createQuickCommandProposal({
          scope: proposalScope,
          botId,
          conversationId: targetConvId,
          threadId: caller.threadId,
          projectId: proposalProjectId,
          workspaceRoot: proposalWorkspaceRoot,
          messageId: activeReply.id,
          reason,
          items: preparedItems,
        }),
      );
      if (!proposalRes.ok) {
        return yield* Effect.fail(proposalRes.error);
      }
      const proposal = proposalRes.value;
      cp.store.inbox.updateConversationMessage(activeReply.id, {
        metadata: { quickCommandProposal: proposal },
      });
      cp.publishDomainEvent("conversation", targetConvId, "conversation.message_updated", {
        conversationId: targetConvId,
        messageId: activeReply.id,
        status: activeReply.metadata?.status ?? null,
      });
      if (caller.threadId) {
        persistThreadEnrichmentAndPublish(cp, {
          threadId: caller.threadId,
          messageId: activeReply.id,
          botId,
          projectId: proposalProjectId,
          patch: {
            quickCommandProposal: proposal,
            quickCommandProposalIds: [proposal.id],
          },
        });
      }
      return {
        ok: true as const,
        awaitingConfirmation: true as const,
        proposalId: proposal.id,
        count: proposal.items.length,
        items: proposal.items,
        note: "Quick command proposal attached to the active Bot reply and awaiting user confirmation.",
      };
    }

    const createdMsg = cp.store.inbox.addConversationMessage({
      conversationId: targetConvId,
      senderType: "bot",
      senderId: botId,
      taskId: caller.parentTaskId,
      kind: "text",
      content: reason || "Proposed quick commands",
      metadata: {
        status: "completed",
      },
    });

    const proposalRes = trySyncValue(() =>
      cp.createQuickCommandProposal({
        scope: proposalScope,
        botId,
        conversationId: targetConvId,
        threadId: caller.threadId,
        projectId: proposalProjectId,
        workspaceRoot: proposalWorkspaceRoot,
        messageId: createdMsg.id,
        reason,
        items: preparedItems,
      }),
    );
    if (!proposalRes.ok) {
      return yield* Effect.fail(proposalRes.error);
    }
    const proposal = proposalRes.value;

    cp.store.inbox.updateConversationMessage(createdMsg.id, {
      metadata: {
        status: "completed",
        quickCommandProposal: proposal,
      },
    });

    cp.publishDomainEvent("conversation", targetConvId, "conversation.message_created", {
      conversationId: targetConvId,
      messageId: createdMsg.id,
    });
    if (caller.threadId) {
      persistThreadEnrichmentAndPublish(cp, {
        threadId: caller.threadId,
        messageId: createdMsg.id,
        botId,
        projectId: proposalProjectId,
        patch: {
          quickCommandProposal: proposal,
          quickCommandProposalIds: [proposal.id],
        },
      });
    }

    return {
      ok: true as const,
      awaitingConfirmation: true as const,
      proposalId: proposal.id,
      count: proposal.items.length,
      items: proposal.items,
      note: "Quick command proposal sent to the Bot conversation and awaiting user confirmation.",
    };
  },
);

const LIST_PROJECTS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description: "Optional keyword filter matching project name, path, tags, or aliases.",
    },
    tag: {
      type: "string",
      description: "Optional exact tag or kind filter (e.g. 'web', 'backend').",
    },
    botId: {
      type: "string",
      description: "Optional Bot ID to scope projects to that Bot's managed scope.",
    },
    allProjects: {
      type: "boolean",
      description: "Set true to query all active workspace projects regardless of Bot scope.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Maximum number of projects to return (default 20).",
    },
  },
};

const DISPATCH_PROJECT_TASK_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "prompt", "projectIds"],
  properties: {
    title: {
      type: "string",
      description: "Short, clear title for the dispatched project task.",
    },
    prompt: {
      type: "string",
      description: "Concrete instruction to execute against the selected project(s).",
    },
    projectIds: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      description:
        "Target project IDs (or exact project names) obtained from botvis_list_projects.",
    },
    reason: {
      type: "string",
      description: "Optional brief explanation shown in the user confirmation dialog.",
    },
    selectionMode: {
      type: "string",
      enum: ["single", "multiple"],
      description:
        "Whether the user confirmation dialog should allow selecting a single project or multiple projects.",
    },
    executionMode: {
      type: "string",
      enum: ["single_session", "per_project"],
      description:
        "Use 'single_session' for small/uniform work in one session, or 'per_project' when each project needs an independent child session.",
    },
    requireConfirmation: {
      type: "boolean",
      description:
        "Optional. Set to true when the target project is ambiguous, uncertain, or could apply to multiple projects so the user can confirm before dispatching. Omit when a single target project is clear.",
    },
    botId: {
      type: "string",
      description:
        "Optional owning Bot ID (inferred automatically from the calling Botvis thread).",
    },
    provider: {
      type: "string",
      description:
        "Optional provider driver or ID. Omit unless the user explicitly specifies a provider/model; dispatched tasks default to the system default model.",
    },
    instanceId: {
      type: "string",
      description:
        "Optional provider instance ID. Omit unless the user explicitly specifies a provider instance; dispatched tasks default to the system default model.",
    },
    model: {
      type: "string",
      description:
        "Optional model slug or name. Omit unless the user explicitly asks to run this dispatched task with a specific model; dispatched tasks default to the system default model.",
    },
  },
};

const LIST_QUICK_COMMANDS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    scope: {
      type: "string",
      enum: ["project", "bot"],
      description: "Optional filter for project-scoped vs bot-global quick commands.",
    },
    projectId: {
      type: "string",
      description:
        "Optional project ID or exact name (ignored on Project chat threads, which stay locked to their own project).",
    },
    botId: {
      type: "string",
      description: "Optional Bot ID when listing outside a Bot thread.",
    },
    query: {
      type: "string",
      description: "Optional search text matching command name, description, command, or category.",
    },
    category: {
      type: "string",
      enum: ["dev", "test", "build", "lint", "deploy", "ops", "custom"],
      description: "Optional category filter.",
    },
    runningOnly: {
      type: "boolean",
      description: "Set true to return only currently running quick commands.",
    },
  },
};

const PROPOSE_QUICK_COMMANDS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    reason: {
      type: "string",
      description: "Brief explanation of why these quick commands are recommended.",
    },
    botId: {
      type: "string",
      description: "Optional owning Bot ID (inferred automatically from a Bot thread).",
    },
    items: {
      type: "array",
      minItems: 1,
      description: "One or more quick command items for the user to review and confirm.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "command"],
        properties: {
          action: {
            type: "string",
            enum: ["create", "update"],
            description:
              "Defaults to 'create'; use 'update' with targetCommandId to revise an existing command.",
          },
          targetCommandId: {
            type: "string",
            description: "Existing quick command ID when action is 'update'.",
          },
          scope: {
            type: "string",
            enum: ["project", "bot"],
            description:
              "Command scope ('project' for repo scripts, 'bot' for cross-project/global Bot ops). Project threads always use 'project'.",
          },
          projectId: {
            type: "string",
            description:
              "Target project ID or exact name for 'project' scope in Bot threads (inferred automatically in Project threads).",
          },
          workspaceRoot: {
            type: "string",
            description: "Optional project workspace directory path.",
          },
          botId: {
            type: "string",
            description: "Optional Bot ID for 'bot' scope.",
          },
          name: {
            type: "string",
            description:
              "Short display label shown on the Quick Commands panel (e.g. 'Start Dev', 'Run Tests').",
          },
          description: {
            type: "string",
            description: "Optional brief description of what the command does.",
          },
          command: {
            type: "string",
            description: "Shell command line to execute.",
          },
          cwd: {
            type: "string",
            description:
              "Optional working directory (relative subdirectory for 'project' scope; absolute directory for 'bot' scope).",
          },
          category: {
            type: "string",
            enum: ["dev", "test", "build", "lint", "deploy", "ops", "custom"],
            description: "Command category (defaults to 'custom').",
          },
          longRunning: {
            type: "boolean",
            description: "True for dev servers, watchers, or long-lived daemons.",
          },
          confirmBeforeRun: {
            type: "boolean",
            description: "Require an extra confirmation prompt before running.",
          },
        },
      },
    },
  },
};

const SCHEDULE_PROJECT_SCOPE_MODES = new Set<ScheduleProjectScopeMode>([
  "none",
  "inherit_bot",
  "filter",
  "explicit",
]);
const SCHEDULE_CONCURRENCY_POLICIES = new Set<ScheduleConcurrencyPolicy>([
  "allow",
  "queue",
  "skip",
]);
const SCHEDULE_MISFIRE_POLICIES = new Set<ScheduleMisfirePolicy>(["skip", "run_once", "catch_up"]);
const SCHEDULE_NOTIFY_POLICIES = new Set<ScheduleNotifyPolicy>([
  "always",
  "on_report",
  "on_failure",
]);

function normalizeScheduleLookupToken(raw: string): string {
  return raw
    .trim()
    .normalize("NFC")
    .replace(/^botvis-schedule:/i, "")
    .trim()
    .toLowerCase();
}

function resolveBotIdFilter(
  cp: BotvisControlPlane,
  rawBotId: string | undefined,
  callerBotId: string | null | undefined,
): string | undefined {
  const trimmed = rawBotId?.trim();
  if (trimmed) {
    if (trimmed.toLowerCase() === "all" || trimmed === "*") {
      return undefined;
    }
    const bots = cp.store.listBots();
    const lower = trimmed.normalize("NFC").toLowerCase();
    const matched = bots.find(
      (b) => b.id.toLowerCase() === lower || b.name.trim().normalize("NFC").toLowerCase() === lower,
    );
    return matched ? matched.id : trimmed;
  }
  return callerBotId ?? undefined;
}

function summarizeScheduleForTool(schedule: Schedule) {
  return {
    id: schedule.id,
    name: schedule.name,
    botId: schedule.botId,
    enabled: schedule.enabled,
    cron: schedule.cron,
    timezone: schedule.timezone,
    projectScopeMode: schedule.projectScopeMode ?? "inherit_bot",
    targetProjectIds: schedule.targetProjectIds,
    filterTags: schedule.filterTags ?? [],
    concurrencyPolicy: schedule.concurrencyPolicy,
    misfirePolicy: schedule.misfirePolicy,
    notifyPolicy: schedule.notifyPolicy ?? "always",
    inheritBotMemory: schedule.inheritBotMemory !== false,
    inheritBotSkills: schedule.inheritBotSkills !== false,
    promptTemplate: schedule.promptTemplate,
    nextRunAt: schedule.nextRunAt,
    lastRunAt: schedule.lastRunAt,
    updatedAt: schedule.updatedAt,
  };
}

export function queryBotvisSchedules(
  cp: BotvisControlPlane,
  args: BotvisListSchedulesArgs,
  callerBotId?: string | null,
) {
  const effectiveBotId = resolveBotIdFilter(cp, args.botId, callerBotId);
  let schedules = cp.store.schedules.listSchedules(effectiveBotId);

  if (args.includeDisabled === false) {
    schedules = schedules.filter((s) => s.enabled);
  }

  const query = args.query?.trim().normalize("NFC").toLowerCase();
  if (query) {
    schedules = schedules.filter((s) => {
      const haystack = `${s.id} ${s.name} ${s.cron} ${s.timezone} ${s.promptTemplate}`
        .normalize("NFC")
        .toLowerCase();
      return haystack.includes(query);
    });
  }

  const limit = Math.max(1, Math.min(args.limit ?? 30, 100));
  const items = schedules.slice(0, limit).map(summarizeScheduleForTool);
  return {
    total: schedules.length,
    returned: items.length,
    botId: effectiveBotId ?? null,
    schedules: items,
  };
}

function resolveScheduleByIdOrName(
  cp: BotvisControlPlane,
  rawToken: string,
  callerBotId?: string | null,
): Schedule | null {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^botvis-schedule:/i, "").trim();
  const byExactId = cp.store.schedules.getSchedule(stripped);
  if (byExactId) return byExactId;

  const normalized = normalizeScheduleLookupToken(trimmed);
  const compact = normalized.replace(/\s+/g, "");
  const matchIn = (candidates: ReadonlyArray<Schedule>): Schedule | null =>
    candidates.find((s) => s.id.toLowerCase() === normalized) ??
    candidates.find((s) => s.name.trim().normalize("NFC").toLowerCase() === normalized) ??
    candidates.find(
      (s) => s.name.trim().normalize("NFC").toLowerCase().replace(/\s+/g, "") === compact,
    ) ??
    null;

  if (callerBotId) {
    const ownMatch = matchIn(cp.store.schedules.listSchedules(callerBotId));
    if (ownMatch) return ownMatch;
  }
  return matchIn(cp.store.schedules.listSchedules());
}

function resolveScheduleOwnerBotId(
  cp: BotvisControlPlane,
  rawBotId: string | undefined,
  callerBotId: string | null | undefined,
): string {
  const bots = cp.store.listBots();
  const trimmed = rawBotId?.trim();
  if (trimmed) {
    const lower = trimmed.normalize("NFC").toLowerCase();
    const matched = bots.find(
      (b) => b.id.toLowerCase() === lower || b.name.trim().normalize("NFC").toLowerCase() === lower,
    );
    if (!matched) {
      throw new Error(
        `Unknown Bot "${trimmed}". Call botvis_list_bots first to inspect valid Bot IDs and names.`,
      );
    }
    return matched.id;
  }

  const callerTrimmed = callerBotId?.trim();
  if (callerTrimmed) {
    const matched = bots.find((b) => b.id === callerTrimmed);
    if (matched) return matched.id;
  }

  throw new Error(
    "Field 'botId' is required when creating a schedule outside a Bot conversation. Call botvis_list_bots first to inspect valid Bot IDs.",
  );
}

function resolveScheduleTargetProjectIds(
  cp: BotvisControlPlane,
  rawIds: ReadonlyArray<string>,
): string[] {
  const allProjects = cp.store.listProjects();
  const resolvedIds: string[] = [];
  const missing: string[] = [];
  for (const rawToken of rawIds) {
    const token = rawToken.trim();
    if (!token) continue;
    const lower = token.toLowerCase();
    const matched = allProjects.find(
      (p) =>
        p.id === token ||
        p.name.trim().toLowerCase() === lower ||
        (p.aliases ?? []).some((a) => a.trim().toLowerCase() === lower),
    );
    if (matched) {
      if (!resolvedIds.includes(matched.id)) resolvedIds.push(matched.id);
    } else {
      missing.push(token);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Unknown project(s) in targetProjectIds: ${missing.join(", ")}. Call botvis_list_projects first to inspect valid project IDs.`,
    );
  }
  return resolvedIds;
}

export function createBotvisSchedule(
  cp: BotvisControlPlane,
  args: BotvisCreateScheduleArgs,
  callerBotId?: string | null,
) {
  const trimmedName = args.name?.trim() ?? "";
  if (!trimmedName) {
    throw new Error("Field 'name' is required and cannot be empty.");
  }

  const trimmedPrompt = args.promptTemplate?.trim() ?? "";
  if (!trimmedPrompt) {
    throw new Error("Field 'promptTemplate' is required and cannot be empty.");
  }

  const trimmedCron = args.cron?.trim() ?? "";
  if (!trimmedCron || !isPlausibleFiveFieldCron(trimmedCron)) {
    throw new Error(
      `Invalid 5-field cron expression "${trimmedCron}". Expected standard Unix 5-field cron (min hour dom month dow), e.g. "0 10 1 * *".`,
    );
  }

  const botId = resolveScheduleOwnerBotId(cp, args.botId, callerBotId);

  let timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  if (args.timezone !== undefined) {
    const trimmedTz = args.timezone.trim();
    if (!trimmedTz) {
      throw new Error("Field 'timezone' cannot be empty.");
    }
    timezone = trimmedTz;
  }

  if (
    args.projectScopeMode !== undefined &&
    !SCHEDULE_PROJECT_SCOPE_MODES.has(args.projectScopeMode)
  ) {
    throw new Error(
      `Invalid projectScopeMode "${String(args.projectScopeMode)}". Allowed: none, inherit_bot, filter, explicit.`,
    );
  }

  const targetProjectIds =
    args.targetProjectIds !== undefined
      ? resolveScheduleTargetProjectIds(cp, args.targetProjectIds)
      : undefined;

  const filterTags =
    args.filterTags !== undefined
      ? Array.from(new Set(args.filterTags.map((t) => t.trim()).filter(Boolean)))
      : undefined;

  if (
    args.concurrencyPolicy !== undefined &&
    !SCHEDULE_CONCURRENCY_POLICIES.has(args.concurrencyPolicy)
  ) {
    throw new Error(
      `Invalid concurrencyPolicy "${String(args.concurrencyPolicy)}". Allowed: allow, queue, skip.`,
    );
  }

  if (args.misfirePolicy !== undefined && !SCHEDULE_MISFIRE_POLICIES.has(args.misfirePolicy)) {
    throw new Error(
      `Invalid misfirePolicy "${String(args.misfirePolicy)}". Allowed: skip, run_once, catch_up.`,
    );
  }

  if (args.notifyPolicy !== undefined && !SCHEDULE_NOTIFY_POLICIES.has(args.notifyPolicy)) {
    throw new Error(
      `Invalid notifyPolicy "${String(args.notifyPolicy)}". Allowed: always, on_report, on_failure.`,
    );
  }

  const created = cp.store.schedules.createSchedule({
    name: trimmedName,
    promptTemplate: trimmedPrompt,
    cron: trimmedCron,
    timezone,
    botId,
    enabled: args.enabled,
    projectScopeMode: args.projectScopeMode,
    targetProjectIds,
    filterTags,
    notifyPolicy: args.notifyPolicy,
    concurrencyPolicy: args.concurrencyPolicy,
    misfirePolicy: args.misfirePolicy,
    inheritBotMemory: args.inheritBotMemory,
    inheritBotSkills: args.inheritBotSkills,
    maxActiveOccurrences:
      typeof args.maxActiveOccurrences === "number" && Number.isFinite(args.maxActiveOccurrences)
        ? Math.max(1, Math.floor(args.maxActiveOccurrences))
        : undefined,
  });

  cp.publishDomainEvent("schedule", created.id, "schedule.created", { schedule: created });
  return {
    ok: true,
    schedule: summarizeScheduleForTool(created),
  };
}

export function deleteBotvisSchedule(
  cp: BotvisControlPlane,
  args: BotvisDeleteScheduleArgs,
  callerBotId?: string | null,
) {
  const scheduleToken = args.scheduleId?.trim() ?? "";
  if (!scheduleToken) {
    throw new Error(
      "Field 'scheduleId' is required. Call botvis_list_schedules first to inspect schedules.",
    );
  }

  const existing = resolveScheduleByIdOrName(cp, scheduleToken, callerBotId);
  if (!existing) {
    throw new Error(
      `Unknown schedule "${scheduleToken}". Call botvis_list_schedules first to inspect valid schedule IDs and names.`,
    );
  }

  const deleted = cp.store.schedules.deleteSchedule(existing.id);
  if (!deleted) {
    throw new Error(`Failed to delete schedule "${existing.id}".`);
  }
  cp.publishDomainEvent("schedule", existing.id, "schedule.deleted", {
    scheduleId: existing.id,
    botId: existing.botId,
  });
  return {
    ok: true,
    deletedId: existing.id,
    deletedSchedule: summarizeScheduleForTool(existing),
  };
}

export function updateBotvisSchedule(
  cp: BotvisControlPlane,
  args: BotvisUpdateScheduleArgs,
  callerBotId?: string | null,
) {
  const scheduleToken = args.scheduleId?.trim() ?? "";
  if (!scheduleToken) {
    throw new Error(
      "Field 'scheduleId' is required. Call botvis_list_schedules first to inspect schedules.",
    );
  }

  const existing = resolveScheduleByIdOrName(cp, scheduleToken, callerBotId);
  if (!existing) {
    throw new Error(
      `Unknown schedule "${scheduleToken}". Call botvis_list_schedules first to inspect valid schedule IDs and names.`,
    );
  }

  const patch: Partial<Omit<Schedule, "id" | "createdAt">> = {};
  const changes: Record<string, { readonly before: unknown; readonly after: unknown }> = {};

  const recordChange = <K extends keyof Omit<Schedule, "id" | "createdAt">>(
    key: K,
    before: unknown,
    after: Schedule[K],
  ) => {
    const same =
      Array.isArray(before) && Array.isArray(after)
        ? before.length === after.length && before.every((v, i) => v === after[i])
        : before === after;
    if (!same) {
      patch[key] = after;
      changes[String(key)] = { before, after };
    }
  };

  if (args.name !== undefined) {
    const trimmedName = args.name.trim();
    if (!trimmedName) {
      throw new Error("Field 'name' cannot be empty.");
    }
    recordChange("name", existing.name, trimmedName);
  }

  if (args.promptTemplate !== undefined) {
    const trimmedPrompt = args.promptTemplate.trim();
    if (!trimmedPrompt) {
      throw new Error("Field 'promptTemplate' cannot be empty.");
    }
    recordChange("promptTemplate", existing.promptTemplate, trimmedPrompt);
  }

  if (args.cron !== undefined) {
    const trimmedCron = args.cron.trim();
    if (!isPlausibleFiveFieldCron(trimmedCron)) {
      throw new Error(
        `Invalid 5-field cron expression "${trimmedCron}". Expected standard Unix 5-field cron (min hour dom month dow), e.g. "0 10 1 * *".`,
      );
    }
    recordChange("cron", existing.cron, trimmedCron);
  }

  if (args.timezone !== undefined) {
    const trimmedTz = args.timezone.trim();
    if (!trimmedTz) {
      throw new Error("Field 'timezone' cannot be empty.");
    }
    recordChange("timezone", existing.timezone, trimmedTz);
  }

  if (args.enabled !== undefined) {
    recordChange("enabled", existing.enabled, Boolean(args.enabled));
  }

  if (args.projectScopeMode !== undefined) {
    if (!SCHEDULE_PROJECT_SCOPE_MODES.has(args.projectScopeMode)) {
      throw new Error(
        `Invalid projectScopeMode "${String(args.projectScopeMode)}". Allowed: none, inherit_bot, filter, explicit.`,
      );
    }
    recordChange(
      "projectScopeMode",
      existing.projectScopeMode ?? "inherit_bot",
      args.projectScopeMode,
    );
  }

  if (args.targetProjectIds !== undefined) {
    const resolvedIds = resolveScheduleTargetProjectIds(cp, args.targetProjectIds);
    recordChange("targetProjectIds", existing.targetProjectIds, resolvedIds);
  }

  if (args.filterTags !== undefined) {
    const normalizedTags = Array.from(
      new Set(args.filterTags.map((t) => t.trim()).filter(Boolean)),
    );
    recordChange("filterTags", existing.filterTags ?? [], normalizedTags);
  }

  if (args.concurrencyPolicy !== undefined) {
    if (!SCHEDULE_CONCURRENCY_POLICIES.has(args.concurrencyPolicy)) {
      throw new Error(
        `Invalid concurrencyPolicy "${String(args.concurrencyPolicy)}". Allowed: allow, queue, skip.`,
      );
    }
    recordChange("concurrencyPolicy", existing.concurrencyPolicy, args.concurrencyPolicy);
  }

  if (args.misfirePolicy !== undefined) {
    if (!SCHEDULE_MISFIRE_POLICIES.has(args.misfirePolicy)) {
      throw new Error(
        `Invalid misfirePolicy "${String(args.misfirePolicy)}". Allowed: skip, run_once, catch_up.`,
      );
    }
    recordChange("misfirePolicy", existing.misfirePolicy, args.misfirePolicy);
  }

  if (args.notifyPolicy !== undefined) {
    if (!SCHEDULE_NOTIFY_POLICIES.has(args.notifyPolicy)) {
      throw new Error(
        `Invalid notifyPolicy "${String(args.notifyPolicy)}". Allowed: always, on_report, on_failure.`,
      );
    }
    recordChange("notifyPolicy", existing.notifyPolicy ?? "always", args.notifyPolicy);
  }

  if (args.inheritBotMemory !== undefined) {
    recordChange(
      "inheritBotMemory",
      existing.inheritBotMemory !== false,
      Boolean(args.inheritBotMemory),
    );
  }

  if (args.inheritBotSkills !== undefined) {
    recordChange(
      "inheritBotSkills",
      existing.inheritBotSkills !== false,
      Boolean(args.inheritBotSkills),
    );
  }

  const changedFields = Object.keys(changes);
  if (changedFields.length === 0) {
    return {
      ok: true,
      changedFields: [],
      changes: {},
      schedule: summarizeScheduleForTool(existing),
    };
  }

  const updated = cp.store.schedules.updateSchedule(existing.id, patch);
  cp.publishDomainEvent("schedule", updated.id, "schedule.updated", { schedule: updated });
  return {
    ok: true,
    changedFields,
    changes,
    schedule: summarizeScheduleForTool(updated),
  };
}

const LIST_SCHEDULES_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    botId: {
      type: "string",
      description:
        "Optional Bot ID or name to filter schedules. Defaults to the current Bot when called inside a Bot conversation; pass 'all' to list schedules across all Bots.",
    },
    query: {
      type: "string",
      description: "Optional keyword filter matching schedule id, name, cron, or promptTemplate.",
    },
    includeDisabled: {
      type: "boolean",
      description: "Include paused/disabled schedules (defaults to true).",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Maximum number of schedules to return (default 30).",
    },
  },
};

const CREATE_SCHEDULE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "promptTemplate", "cron"],
  properties: {
    botId: {
      type: "string",
      description:
        "Optional owning Bot ID or exact name (obtain via botvis_list_bots). Defaults to the current Bot when called inside a Bot conversation; required when called outside a Bot conversation.",
    },
    name: {
      type: "string",
      description: "Display name for the new scheduled task.",
    },
    promptTemplate: {
      type: "string",
      description: "Complete prompt template executed each time the schedule triggers.",
    },
    cron: {
      type: "string",
      description:
        "Standard 5-field Unix cron expression (min hour dom month dow), e.g. '30 8 * * *' or '0 9 * * 1-5'.",
    },
    timezone: {
      type: "string",
      description:
        "IANA timezone string, e.g. 'Asia/Shanghai' or 'UTC'. Defaults to the local host timezone.",
    },
    enabled: {
      type: "boolean",
      description: "Whether the schedule is active immediately (defaults to true).",
    },
    projectScopeMode: {
      type: "string",
      enum: ["none", "inherit_bot", "filter", "explicit"],
      description:
        "How target projects are selected when the schedule runs (defaults to 'explicit' if targetProjectIds is provided, 'filter' if filterTags is provided, otherwise 'none').",
    },
    targetProjectIds: {
      type: "array",
      items: { type: "string" },
      description:
        "Explicit project IDs or exact names (used when projectScopeMode is 'explicit').",
    },
    filterTags: {
      type: "array",
      items: { type: "string" },
      description: "Project tag filters (used when projectScopeMode is 'filter').",
    },
    concurrencyPolicy: {
      type: "string",
      enum: ["allow", "queue", "skip"],
      description: "Behavior when a previous occurrence is still active (defaults to 'skip').",
    },
    misfirePolicy: {
      type: "string",
      enum: ["skip", "run_once", "catch_up"],
      description: "Behavior for missed runs while offline (defaults to 'run_once').",
    },
    notifyPolicy: {
      type: "string",
      enum: ["always", "on_report", "on_failure"],
      description:
        "Notification visibility policy: 'always' (default, show every run in execution records and mark unread), 'on_report' (silent by default while running and when reply is empty/[SILENT]; notify only when there is a report, failure, or approval/input), or 'on_failure' (silent unless failed or needs approval/input).",
    },
    inheritBotMemory: {
      type: "boolean",
      description: "Whether scheduled runs inherit the owning Bot's memory (defaults to true).",
    },
    inheritBotSkills: {
      type: "boolean",
      description: "Whether scheduled runs inherit the owning Bot's skills (defaults to true).",
    },
    maxActiveOccurrences: {
      type: "integer",
      minimum: 1,
      description: "Maximum concurrent active occurrences (defaults to 1).",
    },
  },
};

const UPDATE_SCHEDULE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["scheduleId"],
  properties: {
    scheduleId: {
      type: "string",
      description:
        "Target schedule ID or exact schedule name (obtain via botvis_list_schedules or from [Mentioned Schedule Context]).",
    },
    name: {
      type: "string",
      description: "Updated schedule display name.",
    },
    promptTemplate: {
      type: "string",
      description:
        "Complete revised prompt template executed when the schedule triggers. Preserve existing steps/constraints the user did not ask to remove.",
    },
    cron: {
      type: "string",
      description:
        "Standard 5-field Unix cron expression (min hour dom month dow), e.g. '0 10 1 * *' or '30 9 * * 1-5'.",
    },
    timezone: {
      type: "string",
      description: "IANA timezone string, e.g. 'Asia/Shanghai' or 'UTC'.",
    },
    enabled: {
      type: "boolean",
      description: "Set true to enable the schedule or false to pause it.",
    },
    projectScopeMode: {
      type: "string",
      enum: ["none", "inherit_bot", "filter", "explicit"],
      description: "How target projects are selected when the schedule runs.",
    },
    targetProjectIds: {
      type: "array",
      items: { type: "string" },
      description:
        "Explicit project IDs or exact names (used when projectScopeMode is 'explicit').",
    },
    filterTags: {
      type: "array",
      items: { type: "string" },
      description: "Project tag filters (used when projectScopeMode is 'filter').",
    },
    concurrencyPolicy: {
      type: "string",
      enum: ["allow", "queue", "skip"],
      description: "Behavior when a previous occurrence is still active.",
    },
    misfirePolicy: {
      type: "string",
      enum: ["skip", "run_once", "catch_up"],
      description: "Behavior for missed runs while offline.",
    },
    notifyPolicy: {
      type: "string",
      enum: ["always", "on_report", "on_failure"],
      description:
        "Notification visibility policy: 'always', 'on_report' (silent unless report/anomaly/failure/approval), or 'on_failure' (silent unless failed/approval).",
    },
    inheritBotMemory: {
      type: "boolean",
      description: "Whether scheduled runs inherit the owning Bot's memory.",
    },
    inheritBotSkills: {
      type: "boolean",
      description: "Whether scheduled runs inherit the owning Bot's skills.",
    },
  },
};

const DELETE_SCHEDULE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["scheduleId"],
  properties: {
    scheduleId: {
      type: "string",
      description:
        "Target schedule ID or exact schedule name to delete (obtain via botvis_list_schedules).",
    },
  },
};

const LIST_BOTS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description: "Optional keyword filter matching Bot id, name, description, or tags.",
    },
    role: {
      type: "string",
      enum: ["supervisor", "domain", "worker", "reviewer", "observer"],
      description: "Optional Bot role filter.",
    },
    includeDisabled: {
      type: "boolean",
      description: "Set true to include disabled Bots (defaults to enabled Bots only).",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Maximum number of Bots to return (default 20).",
    },
  },
};

const DISPATCH_BOT_TASK_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["botId", "prompt"],
  properties: {
    botId: {
      type: "string",
      description: "Target enabled Bot ID or exact name (obtain via botvis_list_bots).",
    },
    prompt: {
      type: "string",
      description: "Concrete task instruction for the target Bot to execute.",
    },
    title: {
      type: "string",
      description: "Optional short title for the dispatched task.",
    },
    projectIds: {
      type: "array",
      items: { type: "string" },
      description: "Optional target project IDs or exact names for project context.",
    },
    onCompleteMode: {
      type: "string",
      enum: ["none", "wake_caller"],
      description:
        'Optional completion callback mode (default "none" for fire-and-forget). Set "wake_caller" to automatically wake the calling thread with a structured completion summary when the target Bot finishes.',
    },
    notifyCallerOnComplete: {
      type: "boolean",
      description:
        'Convenience boolean alias for onCompleteMode: true enables "wake_caller", false or omitted keeps "none".',
    },
    maxAutoWakeRounds: {
      type: "integer",
      minimum: 1,
      maximum: BOT_DISPATCH_MAX_AUTO_WAKE_ROUNDS,
      description: `Optional maximum automatic wakeup rounds per caller thread and target Bot pair (default ${BOT_DISPATCH_DEFAULT_MAX_AUTO_WAKE_ROUNDS}, max ${BOT_DISPATCH_MAX_AUTO_WAKE_ROUNDS}) to prevent infinite loops.`,
    },
    provider: {
      type: "string",
      description:
        "Optional provider driver or ID. Omit unless the user explicitly specifies a provider/model; dispatched tasks default to the system default model.",
    },
    instanceId: {
      type: "string",
      description:
        "Optional provider instance ID. Omit unless the user explicitly specifies a provider instance; dispatched tasks default to the system default model.",
    },
    model: {
      type: "string",
      description:
        "Optional model slug or name. Omit unless the user explicitly asks to run this dispatched task with a specific model; dispatched tasks default to the system default model.",
    },
  },
};

function memoryTool<const Name extends string>(
  name: Name,
  description: string,
  properties: Record<string, JsonSchema.JsonSchema>,
  required: string[] = [],
) {
  return Tool.dynamic(name, {
    description,
    parameters: {
      type: "object",
      additionalProperties: false,
      required,
      properties: {
        query: {
          type: "string",
          description: "Optional @project or entity context. Reuse it when reading a result.",
          maxLength: 512,
        },
        offset: { type: "integer", minimum: 0 },
        ...properties,
      },
    },
    success: McpSchema.CallToolResult,
    failure: OrchestratorMcpFailure,
  })
    .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
    .annotate(Tool.Readonly, true)
    .addDependency(McpInvocationContext)
    .addDependency(BotvisControlPlaneService);
}

const topicField = { type: "string", minLength: 1, maxLength: 512 } as const;
const listTopics = memoryTool(
  "botvis_list_memory_topics",
  "List available memory topics in this thread. Pass a parent path to drill down.",
  { parent: topicField },
);
const getTopic = memoryTool(
  "botvis_get_memory_topic",
  "Get summaries and IDs within a topic and its subtopics. Use botvis_read_memory for details.",
  { topic: topicField },
  ["topic"],
);
const recallTool = memoryTool(
  "botvis_recall_memory",
  "Pass groupIds as an array of exact G-prefixed IDs from the visible directory. Do not send a search query. Send the last receipt to skip delivered items. Reuse nextCursor or item cursor for paging. Intent is optional and never selects records.",
  {
    groupIds: { type: "array", items: topicField, minItems: 1, maxItems: 8 },
    memoryIds: { type: "array", items: topicField, minItems: 1, maxItems: 8 },
    receipt: topicField,
    cursor: topicField,
    intent: topicField,
    reread: { type: "boolean" },
  },
);
const readMemory = memoryTool(
  "botvis_read_memory",
  "Read one or more visible memories by ID (`id` or `ids`, up to 8 at once). Returns up to 4000 characters per memory; continue longer single entries with nextOffset.",
  {
    id: topicField,
    ids: {
      type: "array",
      items: topicField,
      minItems: 1,
      maxItems: 8,
      description: "Optional batch of up to 8 memory IDs to read in one call.",
    },
  },
);
const relatedMemories = memoryTool(
  "botvis_related_memories",
  "Find memories via the current project and linked entities. Optionally filter by entityId or relation such as deploys_to.",
  { entityId: topicField, relation: topicField },
);

function memoryHandler(cp: BotvisControlPlane, kind: MemoryLookup["kind"]) {
  return McpToolAccess.readsAsCaller((raw: unknown) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext;
      const args = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const get = (key: string) =>
        typeof args[key] === "string" ? args[key].trim().slice(0, 512) : undefined;
      const offset = typeof args.offset === "number" ? args.offset : 0;
      const rawIds = Array.isArray(args.ids)
        ? args.ids
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim().slice(0, 512))
            .filter(Boolean)
            .slice(0, 8)
        : undefined;
      const request: MemoryLookup =
        kind === "read"
          ? {
              kind,
              offset,
              ...(rawIds?.length ? { ids: rawIds } : { id: get("id") ?? "" }),
            }
          : kind === "topic"
            ? { kind, offset, topic: get("topic") ?? "" }
            : kind === "related"
              ? { kind, offset, entityId: get("entityId"), relation: get("relation") }
              : { kind, offset, parent: get("parent") };
      const result = yield* lookupThreadMemories(
        cp,
        String(thread?.threadId ?? ""),
        request,
        get("query"),
      );
      return new McpSchema.CallToolResult({
        content: [{ type: "text", text: JSON.stringify(result) }],
      });
    }),
  );
}

const BotvisSearchMemoriesTool = Tool.dynamic("botvis_search_memories", {
  description:
    "Look up saved facts and procedures relevant to this thread. Use a topic or @project and keywords. For long entries repeat the query with the returned id and offset.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: { type: "string", minLength: 1, maxLength: 512 },
      id: { type: "string" },
      offset: { type: "integer", minimum: 0 },
    },
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSaveMemoryTool = Tool.dynamic("botvis_save_memory", {
  description:
    "Save or refine a durable memory in Botvis. ALWAYS use this instead of global instructions_update (allChats) when saving a preference, habit, workflow rule, constraint, fact, or lesson in a Bot or Project chat. Defaults to 'bot' scope in Bot chats and 'project' scope in Project chats. Pass scope 'project' with projectId/name for a project-specific rule in a Bot chat, or scope 'global' for a cross-Bot / cross-project rule. All automatic memory saves (including 'global') write directly as on_demand progressive recall without interrupting the user with confirmation dialogs; Botvis shows a lightweight one-click Undo / Restore bar in chat instead. Pass memoryId to refine an existing unlocked memory non-destructively (keeps the previous version for one-click restore). Never store secrets (use botvis_save_secret). Unavailable in plan mode, subagents, or webhook runs.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: semanticMemoryEnabled() ? ["content", "summary", "topics"] : ["content"],
    properties: {
      content: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: semanticMemoryEnabled()
          ? "Verbatim user excerpts, one per line, oldest to newest. Include current evidence. Omit requests to save or replace the rule. Never add inferred details."
          : "Clear, concise memory content to save.",
      },
      scope: {
        type: "string",
        enum: ["bot", "project", "conversation", "global"],
        description:
          "Optional memory layer. Defaults to 'bot' in Bot chats and 'project' in Project chats. Use 'global' for rules shared across all Bots/projects (saved directly as on_demand and undoable in one click).",
      },
      category: {
        type: "string",
        enum: ["preference", "constraint", "fact", "lesson"],
        description:
          "Memory category for classification and ranking. By default ('auto'), all categories inject only their concise summary into the progressive memory index and load full content on demand via botvis_read_memory.",
      },
      summary: {
        type: "string",
        maxLength: 200,
        description: semanticMemoryEnabled()
          ? "Required short English summary."
          : "Concise one-line title/summary shown in the progressive memory index so future turns know when to read full details.",
      },
      recallMode: {
        type: "string",
        enum: ["auto", "always", "on_demand"],
        description:
          "Optional recall mode (defaults to 'auto', which resolves to summary-only 'on_demand' progressive recall). Reserve 'always' strictly for rare, short standing guardrails (<=240 chars) that must inline full text on every turn.",
      },
      projectId: {
        type: "string",
        description: "Target project ID or name when saving with scope 'project' from a Bot chat.",
      },
      topics: {
        type: "array",
        items: { type: "string" },
        maxItems: 12,
        description: semanticMemoryEnabled()
          ? "English directory paths, e.g. Client quotations/Margins."
          : "Topic paths. For conditional preferences, include when/<subject> paths with specific alternative phrases for the task. Each is an independent recall cue, never authorization.",
      },
      memoryId: {
        type: "string",
        description:
          "Optional ID of an existing unlocked memory in this scope to refine/update in place.",
      },
      reason: {
        type: "string",
        description: "Optional short reason for audit log or confirmation dialog.",
      },
      requireConfirmation: {
        type: "boolean",
        description:
          "Deprecated no-op: Botvis now auto-saves memories directly as on_demand with a lightweight one-click Undo bar instead of interrupting users with confirmation dialogs.",
      },
    },
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisForgetMemoryTool = Tool.dynamic("botvis_forget_memory", {
  description:
    "Forget (deactivate) an outdated unlocked memory in the current Bot or Project scope by ID (from botvis_search_memories or botvis_read_memory). Locked user memories and global memories must be managed by the user in Settings -> Memories or Ontology & Memory.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      id: { type: "string", minLength: 1, maxLength: 200 },
      reason: { type: "string", maxLength: 300 },
    },
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSwarmTool = Tool.dynamic("botvis_swarm", {
  description:
    "Launch a Fleet batch with goal and 2-24 independent tasks; the server manages concurrent execution slots (default maxConcurrency 6, up to 12) and queues overflow automatically. Prefer single-context execution for 2-3 small same-repo edits unless /fleet was explicitly requested; in Bot chat prefer parallel botvis_dispatch_bot_task conversations for non-mergeable multi-topic work. In project threads omit projectId to use the thread's current checkout; in Bot chat use projectId from botvis_list_projects. Use research:true for read-only or data-processing tasks; depth-1 research subagents may fan out one additional research layer (max depth 2). Edits get isolated worktrees and fast-merge directly in pure git when files are disjoint and conflict-free (falling back to an integration agent only on overlap or conflict). On completion wakes pass swarmId to advance, promote queued tasks, and auto-retry transient failures; pass retryFailed:true or retryIndices to retry specific failed tasks.",
  parameters: Schema.toJsonSchemaDocument(SwarmInput).schema,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisListProjectsTool = Tool.dynamic("botvis_list_projects", {
  description:
    "Query available Botvis workspace projects on demand (supports keyword, tag, and Bot scope filtering). Call only when the task genuinely needs local project info.",
  parameters: LIST_PROJECTS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDispatchProjectTaskTool = Tool.dynamic("botvis_dispatch_project_task", {
  description:
    "Propose or dispatch a project-scoped sub-task to specific Botvis projects when you determine the work needs separate project execution. In Bot conversations, a single unambiguous target project dispatches directly without asking the user to confirm; pass requireConfirmation: true only when the target is ambiguous, uncertain, or could involve multiple projects. Multi-project targets dispatch directly when every target is explicitly @mentioned in the current user message, otherwise the user reviews the selection in one chat card. Check awaitingConfirmation before reporting the outcome.",
  parameters: DISPATCH_PROJECT_TASK_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisListBotsTool = Tool.dynamic("botvis_list_bots", {
  description:
    "List enabled Botvis Bots on demand (supports keyword and role filtering) before delegating specialized or cross-project work via botvis_dispatch_bot_task.",
  parameters: LIST_BOTS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDispatchBotTaskTool = Tool.dynamic("botvis_dispatch_bot_task", {
  description:
    'Delegate a task directly to an enabled Botvis Bot (including the current Bot itself to spin up parallel independent conversations without git worktree overhead), creating a new conversation for each task and tracking the dispatched task against the calling thread. Defaults to fire-and-forget (onCompleteMode: "none"); pass onCompleteMode: "wake_caller" when you need a structured completion wake back in this thread.',
  parameters: DISPATCH_BOT_TASK_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisListQuickCommandsTool = Tool.dynamic("botvis_list_quick_commands", {
  description:
    "List saved Quick Commands and active runs for the current Project thread or the Bot and its managed projects. Call before proposing new commands to avoid duplicates or find commands to update.",
  parameters: LIST_QUICK_COMMANDS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const SUBMIT_INBOX_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "summary"],
  properties: {
    kind: {
      type: "string",
      enum: ["proposed_task", "finding"],
      description:
        "'proposed_task' for an actionable task awaiting one-click Accept; 'finding' for a cross-source insight worth bringing to the user's attention.",
    },
    title: {
      type: "string",
      description: "Concise, scannable headline for the Decision Inbox card.",
    },
    summary: {
      type: "string",
      description: "Clear summary of what was discovered and why it matters.",
    },
    evidence: {
      type: "array",
      items: { type: "string" },
      description:
        "Optional supporting evidence items (file paths, issue/PR refs, logs, cross-project clues).",
    },
    recommendation: {
      type: "string",
      description: "Optional recommended decision or next step for the user.",
    },
    executionPrompt: {
      type: "string",
      description:
        "Self-contained execution prompt to run if the user accepts this proposal or turns the finding into a task.",
    },
    targetProjectIds: {
      type: "array",
      items: { type: "string" },
      description: "Optional registered project IDs or names to target when accepted.",
    },
    targetBotId: {
      type: "string",
      description: "Optional enabled Bot ID or name to handle this task when accepted.",
    },
    priority: {
      type: "string",
      enum: ["urgent", "high", "normal", "low"],
      description: "Urgency level (defaults to 'normal').",
    },
    sourceLabel: {
      type: "string",
      description: "Optional short label of where this came from (e.g. routine name or source).",
    },
    dedupeKey: {
      type: "string",
      description:
        "Optional stable key so repeated scheduled checks update an existing pending Inbox item instead of creating duplicates.",
    },
  },
} satisfies JsonSchema.JsonSchema;

const BotvisSubmitInboxItemTool = Tool.dynamic("botvis_submit_inbox_item", {
  description:
    "Submit a high-impact proactive Finding or Proposed Task into the Botvis Decision Inbox. Handle safe, unambiguous work directly when within authorized scope; only use this during scheduled routines, background checks, or cross-project discovery when something genuinely needs human judgment or approval (not for routine status updates or minor observations).",
  parameters: SUBMIT_INBOX_ITEM_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisProactiveListTool = Tool.dynamic("botvis_proactive_list", {
  description:
    "List Proactive Assistant open loops, long-term goals, and pending proactive briefing suggestions for the Default Bot.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      botId: { type: "string", description: "Target Bot ID (defaults to bot-default)." },
      includeOpenLoops: { type: "boolean" },
      includeSuggestions: { type: "boolean" },
      status: {
        type: "string",
        description: "Optional status filter (e.g. pending, open, snoozed).",
      },
      limit: { type: "number" },
    },
  } satisfies JsonSchema.JsonSchema,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisProactiveUpsertLoopTool = Tool.dynamic("botvis_proactive_upsert_loop", {
  description:
    "Create or update a Proactive Assistant open loop or long-term goal when the user mentions a deferred follow-up, conditional reminder, or ongoing goal.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["title"],
    properties: {
      botId: { type: "string" },
      kind: { type: "string", enum: ["open_loop", "long_term_goal"] },
      category: {
        type: "string",
        enum: [
          "forgotten_followup",
          "progress_followup",
          "risk_warning",
          "behavior_efficiency",
          "cross_project_opportunity",
          "personal_care",
        ],
      },
      title: { type: "string" },
      summary: { type: "string" },
      userIntent: { type: "string" },
      triggerType: {
        type: "string",
        enum: [
          "time_due",
          "condition_met",
          "stalled_progress",
          "pattern_threshold",
          "opportunity",
          "risk",
        ],
      },
      triggerDescription: { type: "string" },
      dueAt: { type: "string" },
      relatedProjectIds: { type: "array", items: { type: "string" } },
      importance: { type: "string", enum: ["urgent", "high", "normal", "low"] },
      dedupeKey: { type: "string" },
    },
  } satisfies JsonSchema.JsonSchema,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisProactiveResolveTool = Tool.dynamic("botvis_proactive_resolve", {
  description:
    "Resolve a pending Proactive Assistant briefing suggestion (accept, snooze, unsnooze, complete, pause, dismiss, mute_category, unmute_category, reopen) when the user responds naturally in chat.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["suggestionId", "action"],
    properties: {
      suggestionId: { type: "string" },
      action: {
        type: "string",
        enum: [
          "accept",
          "snooze",
          "unsnooze",
          "complete",
          "pause",
          "dismiss",
          "mute_category",
          "unmute_category",
          "reopen",
        ],
      },
      snoozedUntil: { type: "string" },
      note: { type: "string" },
    },
  } satisfies JsonSchema.JsonSchema,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisProposeQuickCommandsTool = Tool.dynamic("botvis_propose_quick_commands", {
  description:
    "Propose one or more reusable Quick Commands (dev, test, build, lint, deploy, ops) for the user to review, optionally edit, and confirm into the Quick Commands panel.",
  parameters: PROPOSE_QUICK_COMMANDS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisManageWebhookTool = Tool.dynamic("botvis_manage_webhook", {
  description:
    "Manage incoming POST webhooks for this Bot in an interactive Bot conversation. Each event opens a separate Bot conversation. List first to avoid duplicates. Never ask for secrets or reveal URLs. Give the user the name and where to copy the URL.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["list", "create", "update", "rotate", "delete"] },
      id: { type: "string", description: "From list. Required to update, rotate or delete." },
      name: { type: "string", description: "Required to create." },
      promptTemplate: {
        type: "string",
        description:
          "Required to create. Write fixed instructions using named fields like {{body.domain}}, {{headers.x-event}} or {{query.id}} as untrusted data.",
      },
      enabled: { type: "boolean", description: "False pauses the hook. True resumes." },
      concurrency: { type: "string", enum: ["queue", "skip", "allow"] },
      replayKey: {
        type: "string",
        description: "Duplicate key template. Defaults to {{body.eventId}}. Empty disables.",
      },
    },
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(McpSchema.EnabledWhen, hiddenFromOutsideClients)
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisListSchedulesTool = Tool.dynamic("botvis_list_schedules", {
  description:
    "List Botvis scheduled tasks (defaults to the current Bot's schedules in Bot View, including paused ones) to inspect their cron, timezone, scope, and promptTemplate.",
  parameters: LIST_SCHEDULES_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisCreateScheduleTool = Tool.dynamic("botvis_create_schedule", {
  description:
    "Create a new Botvis scheduled task owned by the current Bot (or a specified Bot). Takes effect immediately and appears in the Bot's right-hand Schedules panel.",
  parameters: CREATE_SCHEDULE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisUpdateScheduleTool = Tool.dynamic("botvis_update_schedule", {
  description:
    "Directly update a Botvis scheduled task's configuration or promptTemplate (takes effect immediately). Returns changedFields and before/after diffs so you can clearly report what changed.",
  parameters: UPDATE_SCHEDULE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDeleteScheduleTool = Tool.dynamic("botvis_delete_schedule", {
  description:
    "Delete a Botvis scheduled task by ID or exact name (takes effect immediately and removes it from the Bot's Schedules panel).",
  parameters: DELETE_SCHEDULE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const LIST_SSH_HOSTS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description:
        "Optional keyword to filter saved lightweight SSH hosts by label, alias, hostname, or tags.",
    },
  },
};

const SSH_EXEC_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["host", "command"],
  properties: {
    host: {
      type: "string",
      description: "Saved SSH host ID, alias, label, or hostname from botvis_list_ssh_hosts.",
    },
    command: {
      type: "string",
      description: "Shell command to execute remotely via SSH.",
    },
    cwd: {
      type: "string",
      description: "Optional remote working directory to cd into before running command.",
    },
    timeoutSeconds: {
      type: "number",
      description: "Optional command timeout in seconds (default 30, max 300).",
    },
  },
};

const SSH_READ_FILE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["host", "path"],
  properties: {
    host: {
      type: "string",
      description: "Saved SSH host ID, alias, label, or hostname from botvis_list_ssh_hosts.",
    },
    path: {
      type: "string",
      description: "Remote file path to read.",
    },
    maxBytes: {
      type: "number",
      description: "Optional maximum bytes to return (default 262144, max 1048576).",
    },
  },
};

const SSH_WRITE_FILE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["host", "path", "content"],
  properties: {
    host: {
      type: "string",
      description: "Saved SSH host ID, alias, label, or hostname from botvis_list_ssh_hosts.",
    },
    path: {
      type: "string",
      description: "Remote file path to write.",
    },
    content: {
      type: "string",
      description: "UTF-8 file contents to write.",
    },
    createDirs: {
      type: "boolean",
      description: "Create parent directories if they do not exist (default false).",
    },
  },
};

const BotvisListSshHostsTool = Tool.dynamic("botvis_list_ssh_hosts", {
  description:
    "List saved lightweight (no-install) SSH hosts registered in Botvis so you can run remote commands or read/write files over SSH.",
  parameters: LIST_SSH_HOSTS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSshExecTool = Tool.dynamic("botvis_ssh_exec", {
  description:
    "Execute a shell command on a saved lightweight SSH host without requiring Botvis software installed on the remote server.",
  parameters: SSH_EXEC_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSshReadFileTool = Tool.dynamic("botvis_ssh_read_file", {
  description: "Read a UTF-8 file from a saved lightweight SSH host over SSH.",
  parameters: SSH_READ_FILE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSshWriteFileTool = Tool.dynamic("botvis_ssh_write_file", {
  description: "Write UTF-8 content to a file on a saved lightweight SSH host over SSH.",
  parameters: SSH_WRITE_FILE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const VALID_SECRET_KINDS = new Set<string>([
  "api_key",
  "password",
  "token",
  "ssh_key",
  "env_bundle",
  "other",
]);

const VALID_SECRET_SCOPES = new Set<string>(["global", "bot", "project"]);

export interface BotvisListSecretsArgs {
  readonly query?: string | undefined;
  readonly scope?: SecretScope | undefined;
  readonly kind?: SecretKind | undefined;
  readonly limit?: number | undefined;
}

export interface BotvisSaveSecretArgs {
  readonly key: string;
  readonly value?: string | undefined;
  readonly fromFile?: string | undefined;
  readonly label?: string | undefined;
  readonly kind?: SecretKind | undefined;
  readonly scope?: SecretScope | undefined;
  readonly botId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly allowedBotIds?: ReadonlyArray<string> | undefined;
  readonly allowedSkillIds?: ReadonlyArray<string> | undefined;
  readonly requireApproval?: boolean | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly expiresInDays?: number | null | undefined;
  readonly overwrite?: boolean | undefined;
}

export interface BotvisResolveSecretArgs {
  readonly secretRef?: string | undefined;
  readonly secretRefs?: ReadonlyArray<string | MaterializeSecretEntryInput> | undefined;
  readonly format?: "raw" | "env" | undefined;
}

function formatVaultCallerActor(caller: BotvisCallerContext): string {
  if (caller.botId) return `bot:${caller.botId}`;
  if (caller.threadId) return `agent:${caller.threadId}`;
  return "mcp-agent";
}

function sanitizeSecretMetadataForMcp(meta: SecretMetadata) {
  const expiry = getSecretExpirationInfo(meta.expiresAt);
  return {
    id: meta.id,
    key: meta.key,
    secretRef: meta.secretRef,
    label: meta.label,
    kind: meta.kind,
    scope: meta.scope,
    botId: meta.botId,
    projectId: meta.projectId,
    allowedBotIds: meta.allowedBotIds,
    requireApproval: meta.requireApproval,
    hasValue: meta.hasValue ?? true,
    expiresAt: meta.expiresAt ?? null,
    expirationStatus: expiry.status,
    isExpired: expiry.isExpired,
    daysRemaining: expiry.daysRemaining,
    ...(expiry.isExpired && meta.expiresAt
      ? {
          expiredNotice: `This secret expired on ${meta.expiresAt.slice(0, 10)} and must be updated before use. Inform the user to renew it.`,
        }
      : {}),
    updatedAt: meta.updatedAt,
    lastUsedAt: meta.lastUsedAt,
  };
}

export function listBotvisSecrets(
  cp: BotvisControlPlane,
  caller: BotvisCallerContext,
  args: BotvisListSecretsArgs = {},
) {
  const scope = args.scope && VALID_SECRET_SCOPES.has(args.scope) ? args.scope : undefined;
  const kind = args.kind && VALID_SECRET_KINDS.has(args.kind) ? args.kind : undefined;
  const accessible = cp.vault
    .listAccessibleSecrets({
      botId: caller.botId,
      projectId: caller.projectId,
      scope,
      kind,
      query: args.query,
    })
    .filter((meta) => !isReservedBotvisInternalSecretKey(meta.key));
  const limit = Math.min(200, Math.max(1, Math.trunc(args.limit ?? 50)));
  const sliced = accessible.slice(0, limit);
  return {
    totalMatched: accessible.length,
    returned: sliced.length,
    secrets: sliced.map(sanitizeSecretMetadataForMcp),
  };
}

export function saveBotvisSecret(
  cp: BotvisControlPlane,
  caller: BotvisCallerContext,
  args: BotvisSaveSecretArgs,
) {
  const key = args.key?.trim() ?? "";
  if (!key) {
    throw new Error("Field 'key' is required (e.g. 'tencent/edgeone-secret-id').");
  }
  if (isReservedBotvisInternalSecretKey(key)) {
    throw new Error(
      `Secret key "${key}" is reserved for Botvis internal account/gateway credentials and cannot be modified via MCP tools.`,
    );
  }
  const hasValue = typeof args.value === "string" && args.value.length > 0;
  const hasFromFile = typeof args.fromFile === "string" && args.fromFile.trim().length > 0;
  if (hasValue && hasFromFile) {
    throw new Error("Provide either 'value' or 'fromFile', not both.");
  }
  if (!hasValue && !hasFromFile) {
    throw new Error("Provide non-empty 'value' or a local file path via 'fromFile'.");
  }

  let secretValue = args.value ?? "";
  if (hasFromFile) {
    const filePath = args.fromFile!.trim();
    if (!NodePath.isAbsolute(filePath)) {
      throw new Error("'fromFile' must be an absolute file path.");
    }
    if (!NodeFS.existsSync(filePath)) {
      throw new Error(`Source file does not exist: ${filePath}`);
    }
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) {
      throw new Error(`Source path is not a regular file: ${filePath}`);
    }
    if (stat.size > 1024 * 1024) {
      throw new Error("Source file exceeds 1 MiB limit for a single secret.");
    }
    secretValue = NodeFS.readFileSync(filePath, "utf8").replace(/\r?\n$/, "");
    if (!secretValue) {
      throw new Error(`Source file is empty: ${filePath}`);
    }
  }

  const scope: SecretScope =
    args.scope && VALID_SECRET_SCOPES.has(args.scope) ? args.scope : "global";
  const resolvedBotId =
    scope === "bot" ? args.botId?.trim() || caller.botId || null : args.botId?.trim() || null;
  const resolvedProjectId =
    scope === "project"
      ? args.projectId?.trim() || caller.projectId || null
      : args.projectId?.trim() || null;
  const label = args.label?.trim() || undefined;
  const kind: SecretKind =
    args.kind && VALID_SECRET_KINDS.has(args.kind) ? args.kind : inferSecretKind(key, label);

  const result = cp.vault.upsertSecret({
    key,
    label,
    value: secretValue,
    kind,
    scope,
    botId: resolvedBotId,
    projectId: resolvedProjectId,
    allowedBotIds: args.allowedBotIds ? [...args.allowedBotIds] : undefined,
    allowedSkillIds: args.allowedSkillIds ? [...args.allowedSkillIds] : undefined,
    requireApproval: args.requireApproval,
    expiresAt: args.expiresAt,
    expiresInDays: args.expiresInDays,
    overwrite: args.overwrite ?? true,
    actor: formatVaultCallerActor(caller),
  });

  return {
    created: result.created,
    updated: result.updated,
    secret: sanitizeSecretMetadataForMcp(result.secret),
    note: `Encrypted and saved to Botvis Secret Vault as ${result.secret.secretRef}. Reference it via secretRef and retrieve at runtime with botvis_resolve_secret (never print plaintext in chat or store in macOS Keychain).`,
  };
}

export function resolveBotvisSecret(
  cp: BotvisControlPlane,
  caller: BotvisCallerContext,
  args: BotvisResolveSecretArgs,
): EphemeralSecretFileResult & { readonly usageHint: string } {
  const entries: MaterializeSecretEntryInput[] = [];
  if (typeof args.secretRef === "string" && args.secretRef.trim()) {
    entries.push({ secretRef: args.secretRef.trim() });
  }
  if (Array.isArray(args.secretRefs)) {
    for (const item of args.secretRefs) {
      if (typeof item === "string" && item.trim()) {
        entries.push({ secretRef: item.trim() });
      } else if (
        item &&
        typeof item === "object" &&
        typeof item.secretRef === "string" &&
        item.secretRef.trim()
      ) {
        entries.push({
          secretRef: item.secretRef.trim(),
          envName: typeof item.envName === "string" ? item.envName.trim() : undefined,
        });
      }
    }
  }
  if (entries.length === 0) {
    throw new Error("Provide 'secretRef' or a non-empty 'secretRefs' array.");
  }

  for (const entry of entries) {
    if (isReservedBotvisInternalSecretKey(entry.secretRef)) {
      throw new SecretAccessDeniedError(
        `Access to Botvis internal gateway/account secret "${entry.secretRef}" is strictly isolated from LLM context and skills.`,
        entry.secretRef,
        "SECRET_ACCESS_DENIED",
      );
    }
  }

  const materialized = cp.vault.materializeSecretsToEphemeralFile({
    entries,
    format: args.format,
    botId: caller.botId,
    projectId: caller.projectId,
    taskId: caller.parentTaskId,
    actor: formatVaultCallerActor(caller),
  });

  const expiringSoonNotes = materialized.items
    .map((item) => {
      const info = getSecretExpirationInfo(item.expiresAt);
      if (info.status !== "expiring_soon" || !item.expiresAt) return null;
      return `${item.secretRef} expires on ${item.expiresAt.slice(0, 10)} (${info.daysRemaining}d left)`;
    })
    .filter((note): note is string => note !== null);

  const baseUsageHint =
    materialized.format === "raw"
      ? `Read directly in your shell command without printing to stdout, e.g. SECRET="$(cat '${materialized.file}')" && rm -f '${materialized.file}'. Never echo or paste the secret value into chat.`
      : `Source inside a command subshell without printing values, e.g. (set -a; source '${materialized.file}'; set +a; rm -f '${materialized.file}'; <your-command>). Exposed env vars: ${materialized.items.map((i) => i.envName).join(", ")}. Never echo or paste secret values into chat.`;

  const usageHint =
    expiringSoonNotes.length > 0
      ? `${baseUsageHint} Expiration notice: ${expiringSoonNotes.join("; ")}.`
      : baseUsageHint;

  return {
    ...materialized,
    usageHint,
  };
}

const LIST_SECRETS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description:
        "Optional case-insensitive keyword filter matching key, secretRef, label, or kind.",
    },
    scope: {
      type: "string",
      enum: ["global", "bot", "project"],
      description: "Optional scope filter.",
    },
    kind: {
      type: "string",
      enum: ["api_key", "password", "token", "ssh_key", "env_bundle", "other"],
      description: "Optional secret kind filter.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Maximum number of metadata records to return (default 50).",
    },
  },
};

const SAVE_SECRET_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["key"],
  properties: {
    key: {
      type: "string",
      description:
        "Stable vault key name (e.g. 'tencent/edgeone-secret-id' or 'openai/api_key'). Leading 'secret://' is stripped automatically.",
    },
    value: {
      type: "string",
      description:
        "Secret value to encrypt and store. Prefer 'fromFile' when the secret is already in a local 0600 file so plaintext avoids chat arguments.",
    },
    fromFile: {
      type: "string",
      description:
        "Absolute path to a local file whose UTF-8 content (trailing newline stripped) will be encrypted into Botvis Secret Vault. Mutually exclusive with 'value'.",
    },
    label: {
      type: "string",
      description: "Human-readable label describing what this credential is for.",
    },
    kind: {
      type: "string",
      enum: ["api_key", "password", "token", "ssh_key", "env_bundle", "other"],
      description: "Secret category (inferred automatically from key/label if omitted).",
    },
    scope: {
      type: "string",
      enum: ["global", "bot", "project"],
      description:
        "Access scope. Defaults to 'global' so other Bots and threads can reuse it; use 'bot' or 'project' to restrict access.",
    },
    botId: {
      type: "string",
      description: "Owning Bot ID when scope is 'bot' (defaults to the current Bot if omitted).",
    },
    projectId: {
      type: "string",
      description:
        "Owning Project ID when scope is 'project' (defaults to the current Project if omitted).",
    },
    allowedBotIds: {
      type: "array",
      items: { type: "string" },
      description: "Optional explicit allowlist of Bot IDs permitted to resolve this secret.",
    },
    requireApproval: {
      type: "boolean",
      description: "Whether runtime resolution requires explicit user approval (default false).",
    },
    expiresAt: {
      type: ["string", "null"],
      description:
        "Optional expiration ISO 8601 timestamp or YYYY-MM-DD date (default null = never expires). Pass null to clear an existing expiration. If request_secret returned an expiresAt chosen by the user, forward it here.",
    },
    expiresInDays: {
      type: ["number", "null"],
      description:
        "Optional positive number of days from now until this secret expires (mutually exclusive with expiresAt). Pass null to clear expiration.",
    },
    overwrite: {
      type: "boolean",
      description: "Update the secret if the key already exists (default true).",
    },
  },
};

const RESOLVE_SECRET_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    secretRef: {
      type: "string",
      description:
        "Single secret key or 'secret://...' reference from botvis_list_secrets (e.g. 'secret://tencent/edgeone-secret-id').",
    },
    secretRefs: {
      type: "array",
      description:
        "One or more secret refs to materialize together into a single 0600 POSIX env file. Each entry can be a string ref or { secretRef, envName }.",
      items: {
        anyOf: [
          { type: "string" },
          {
            type: "object",
            additionalProperties: false,
            required: ["secretRef"],
            properties: {
              secretRef: { type: "string" },
              envName: {
                type: "string",
                description: "Optional POSIX environment variable name in the generated env file.",
              },
            },
          },
        ],
      },
    },
    format: {
      type: "string",
      enum: ["raw", "env"],
      description:
        "Output format of the ephemeral 0600 file: 'raw' (single secret raw value) or 'env' (POSIX 'export NAME=...' lines). Defaults to 'raw' for one secretRef and 'env' for multiple.",
    },
  },
};

const BotvisListSecretsTool = Tool.dynamic("botvis_list_secrets", {
  description:
    "List accessible encrypted secrets in Botvis Secret Vault (metadata only: key, secretRef, label, kind, scope, expiresAt, expirationStatus, isExpired; never returns plaintext values). If isExpired is true, inform the user the secret has expired and needs renewal.",
  parameters: LIST_SECRETS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSaveSecretTool = Tool.dynamic("botvis_save_secret", {
  description:
    "Encrypt and save (or update) an API key, token, password, or credential into Botvis Secret Vault instead of macOS Keychain or plaintext files. Never returns plaintext.",
  parameters: SAVE_SECRET_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisResolveSecretTool = Tool.dynamic("botvis_resolve_secret", {
  description:
    "Strict-mode runtime secret delivery: validates access and expiration, writes audit logs, and materializes one or more Botvis Vault secrets to an owner-only (0600) ephemeral file or POSIX env file so your command/script can read them without exposing plaintext to chat context. Rejects expired secrets with SECRET_EXPIRED so you can ask the user to update them.",
  parameters: RESOLVE_SECRET_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const assetHubToolsEnabledWhen = (): boolean => {
  const fiber = Fiber.getCurrent();
  const cp = fiber && Context.getOrUndefined(fiber.context, BotvisControlPlaneService);
  return cp ? cp.assetHub.isEnabled() : true;
};

const readDataActions = new Set<string>(DATA_READ_ACTIONS);
function dataTool<A extends keyof typeof dataToolSpecs>(action: A) {
  return Tool.dynamic(`botvis_data_${action}` as const, {
    ...dataToolSpecs[action],
    success: McpSchema.CallToolResult,
    failure: OrchestratorMcpFailure,
  })
    .annotate(Tool.Readonly, readDataActions.has(action))
    .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
    .addDependency(McpInvocationContext)
    .addDependency(BotvisControlPlaneService);
}

const ASSET_HUB_LIST_PROJECTS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description: "Optional search query matching project name, slug, or category.",
    },
    include_inactive: {
      type: "boolean",
      description: "Include inactive projects (default false).",
    },
  },
};

const ASSET_HUB_UPSERT_PROJECT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    project_id: {
      type: "string",
      description: "Existing project ID or slug to update. Omit to create a new project.",
    },
    name: { type: "string", description: "Project display name (required when creating)." },
    slug: { type: "string", description: "Optional URL-safe project slug." },
    project_type: {
      type: "string",
      enum: ["brand_group", "ios_app", "android_app", "website", "game", "other"],
    },
    category: { type: "string" },
    description: { type: "string" },
    logo_url: { type: "string" },
    is_active: { type: "boolean" },
  },
};

const ASSET_HUB_SAVE_ASSET_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    asset_id: {
      type: "string",
      description: "Existing asset ID to update metadata. Omit to create/import a new asset.",
    },
    project_id: {
      type: "string",
      description:
        "Target project ID or slug in the local Data Hub. Required when multiple active projects exist unless scope is explicitly 'public'.",
    },
    scope: {
      type: "string",
      enum: ["project", "public"],
      description: "Asset scope: 'project' or 'public' library.",
    },
    title: { type: "string", description: "Asset title." },
    description: { type: "string" },
    asset_category: {
      type: "string",
      enum: [
        "brand_kit",
        "product_capture",
        "topic_material",
        "final_creative",
        "template",
        "execution_proof",
        "b_roll",
        "bgm_sfx",
        "stock_image",
        "document",
        "general",
      ],
    },
    source_file_path: {
      type: "string",
      description:
        "Absolute local file path on disk to copy/import into the local Data Hub storage directory.",
    },
    content_text: {
      type: "string",
      description: "Inline UTF-8 text/Markdown content to save as an asset.",
    },
    content_base64: {
      type: "string",
      description: "Inline base64 file payload to save as an asset.",
    },
    original_filename: {
      type: "string",
      description: "Filename with extension (e.g. 'cover.png', 'demo.mp4').",
    },
    mime_type: { type: "string" },
    media_type: { type: "string", enum: ["image", "video", "audio", "document", "archive"] },
    tags: { type: "array", items: { type: "string" } },
    status: { type: "string", enum: ["draft", "approved", "rejected", "archived"] },
    is_public_shared: { type: "boolean" },
  },
};

const ASSET_HUB_SEARCH_ASSETS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    project_id: { type: "string" },
    scope: { type: "string", enum: ["project", "public", "all"] },
    media_type: { type: "string", enum: ["image", "video", "audio", "document", "archive"] },
    asset_category: { type: "string" },
    status: { type: "string", enum: ["draft", "approved", "rejected", "archived"] },
    query: { type: "string" },
    limit: { type: "number" },
  },
};

const ASSET_HUB_SAVE_PACKAGE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package_id: {
      type: "string",
      description: "Existing content package ID to update. Omit to create a new content package.",
    },
    project_id: {
      type: "string",
      description:
        "Target project ID or slug in the local Data Hub. Required when multiple active projects exist; do not omit to silently save to a default project.",
    },
    platform: {
      type: "string",
      description:
        "Target platform slug, e.g. xiaohongshu, douyin, wechat_channels, bilibili, youtube, x, wechat_oa.",
    },
    target_platforms: { type: "array", items: { type: "string" } },
    title: { type: "string" },
    body_text: { type: "string" },
    first_comment: { type: "string" },
    hashtags: { type: "array", items: { type: "string" } },
    status: {
      type: "string",
      enum: [
        "pending_review",
        "revision_requested",
        "approved",
        "scheduled",
        "published",
        "archived",
      ],
    },
    platform_meta: { type: "object", additionalProperties: true },
    attached_assets: {
      type: "array",
      items: {
        type: "object",
        required: ["asset_id"],
        properties: {
          asset_id: { type: "string" },
          role_in_package: {
            type: "string",
            enum: ["primary_media", "cover", "carousel_slide", "attachment"],
          },
          sort_order: { type: "number" },
        },
      },
    },
  },
};

const ASSET_HUB_LIST_PACKAGES_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    package_id: {
      type: "string",
      description: "Exact content package ID to check attachments and publication records.",
    },
    project_id: { type: "string" },
    platform: { type: "string" },
    status: { type: "string" },
    query: { type: "string" },
    limit: { type: "number" },
  },
};

const ASSET_HUB_RECORD_PUBLISH_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["package_id"],
  properties: {
    package_id: { type: "string", description: "Content package ID." },
    review_decision: {
      type: "string",
      enum: ["approve", "revision_requested", "reject"],
      description: "Optional review decision to apply instead of/before recording publish.",
    },
    review_feedback: { type: "string" },
    platform: {
      type: "string",
      description: "Published platform slug (defaults to package platform).",
    },
    post_url: { type: "string", description: "Published post URL." },
    published_at: { type: "string", description: "ISO publish timestamp (defaults to now)." },
    status: { type: "string", enum: ["published", "failed", "captcha_blocked"] },
  },
};

const BotvisAssetHubListProjectsTool = Tool.dynamic("botvis_asset_hub_list_projects", {
  description:
    "List built-in Data Hub projects and local API status. recentExtensionRead indicates a browser extension read packages within five minutes. It cannot verify extension identity or platform login.",
  parameters: ASSET_HUB_LIST_PROJECTS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubUpsertProjectTool = Tool.dynamic("botvis_asset_hub_upsert_project", {
  description: "Create or update a project in the user's built-in Botvis Local Data Hub.",
  parameters: ASSET_HUB_UPSERT_PROJECT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubSaveAssetTool = Tool.dynamic("botvis_asset_hub_save_asset", {
  description:
    "Save a local file, text, or base64 media asset into the user's built-in Botvis Local Data Hub, or update an existing asset's metadata.",
  parameters: ASSET_HUB_SAVE_ASSET_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubSearchAssetsTool = Tool.dynamic("botvis_asset_hub_search_assets", {
  description:
    "Search and list media assets in the user's built-in Botvis Local Data Hub (project assets or public library).",
  parameters: ASSET_HUB_SEARCH_ASSETS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubSavePackageTool = Tool.dynamic("botvis_asset_hub_save_package", {
  description:
    "Create or update a content package (title, body, hashtags, first comment, attached media assets) in the user's built-in Botvis Local Data Hub so it is ready for review and the browser extension.",
  parameters: ASSET_HUB_SAVE_PACKAGE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubListPackagesTool = Tool.dynamic("botvis_asset_hub_list_packages", {
  description: "List and filter content packages in the user's built-in Botvis Local Data Hub.",
  parameters: ASSET_HUB_LIST_PACKAGES_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAssetHubRecordPublishTool = Tool.dynamic("botvis_asset_hub_record_publish", {
  description:
    "Approve/review a content package or record a published post in the user's built-in Botvis Local Data Hub.",
  parameters: ASSET_HUB_RECORD_PUBLISH_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistPreflightTool = Tool.dynamic("botvis_dist_preflight", {
  description:
    "Read-only preflight check for multi-platform video distribution (checks local hub, paired browser executor, protocol compatibility, external queue isolation, asset readability/digest, platform limits, and duplicates).",
  parameters: {
    type: "object",
    properties: {
      project_id: { type: "string" },
      source_hub: { type: "string" },
      targets: {
        type: "array",
        items: {
          type: "object",
          properties: {
            package_id: { type: "string" },
            platform: { type: "string" },
            account_id: { type: "string" },
            mode: { type: "string", enum: ["draft_fill", "auto_submit"] },
            scheduled_at_utc: { type: "string" },
            timezone: { type: "string" },
          },
          required: ["package_id", "platform"],
        },
      },
    },
    required: ["project_id", "targets"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistSavePlanTool = Tool.dynamic("botvis_dist_save_plan", {
  description:
    "Save or update a local multi-platform distribution plan (idempotent by request_key, isolates from external review queues, computes snapshot digests, invalidates stale auths on edit).",
  parameters: {
    type: "object",
    properties: {
      plan_id: { type: "string" },
      project_id: { type: "string" },
      request_key: { type: "string" },
      title: { type: "string" },
      caller_app: { type: "string" },
      source_hub: { type: "string" },
      targets: {
        type: "array",
        items: {
          type: "object",
          properties: {
            target_id: { type: "string" },
            request_key: { type: "string" },
            package_id: { type: "string" },
            platform: { type: "string" },
            account_id: { type: "string" },
            account_handle: { type: "string" },
            cover_asset_id: { type: "string" },
            visibility: { type: "string" },
            ai_disclosure: { type: "boolean" },
            mode: { type: "string", enum: ["draft_fill", "auto_submit"] },
            scheduled_at_utc: { type: "string" },
            timezone: { type: "string" },
            user_intent_schedule: { type: "string" },
            selected: { type: "boolean" },
          },
          required: ["package_id", "platform"],
        },
      },
    },
    required: ["project_id", "targets"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistAuthorizeTool = Tool.dynamic("botvis_dist_authorize", {
  description:
    "Issue a scoped authorization (upload, submit, or analytics_read) for selected distribution targets after explicit user confirmation. Enforces snapshot digest, expiry, and platform feature flags.",
  parameters: {
    type: "object",
    properties: {
      plan_id: { type: "string" },
      target_ids: { type: "array", items: { type: "string" } },
      scope: { type: "string", enum: ["upload", "submit", "analytics_read"] },
      granted_by: { type: "string" },
      interaction_proof: { type: "string" },
      expires_in_sec: { type: "number" },
    },
    required: ["target_ids", "scope", "interaction_proof"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistControlTool = Tool.dynamic("botvis_dist_control", {
  description:
    "Query plans/events or control multi-platform distribution targets (get_plan, list_plans, pause_target, pause_plan, resume_target, retry_target, revoke_authorization, cancel_plan, reconcile_unknown, backfill_receipt, reschedule, confirm_immediate).",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "get_plan",
          "list_plans",
          "pause_target",
          "pause_plan",
          "resume_target",
          "retry_target",
          "revoke_authorization",
          "cancel_plan",
          "reconcile_unknown",
          "backfill_receipt",
          "reschedule",
          "confirm_immediate",
          "create_pairing_code",
          "get_flags",
        ],
      },
      project_id: { type: "string" },
      plan_id: { type: "string" },
      target_id: { type: "string" },
      auth_id: { type: "string" },
      outcome: { type: "string", enum: ["confirmed_not_uploaded", "confirmed_exists"] },
      post_url: { type: "string" },
      post_id: { type: "string" },
      evidence_source: { type: "string" },
      scheduled_at_utc: { type: "string" },
      timezone: { type: "string" },
      reason: { type: "string" },
    },
    required: ["action"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistAccountsTool = Tool.dynamic("botvis_dist_accounts", {
  description:
    "Manage platform account bindings for multi-platform distribution (list, upsert, unbind).",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "upsert", "unbind"] },
      id: { type: "string" },
      project_id: { type: "string" },
      platform: { type: "string" },
      account_id: { type: "string" },
      account_handle: { type: "string" },
      account_display_name: { type: "string" },
      browser_profile: { type: "string" },
      account_type: { type: "string" },
      is_default: { type: "boolean" },
    },
    required: ["action"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisDistAnalyticsTool = Tool.dynamic("botvis_dist_analytics", {
  description:
    "Manage V1.3 analytics grants, idempotent daily metric snapshots (preserving null vs 0 and stale flags), dashboard queries, and grounded operations digests (never auto-creates publish tasks).",
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["grant", "revoke", "record_snapshot", "query", "digest"],
      },
      grant_id: { type: "string" },
      project_id: { type: "string" },
      platform: { type: "string" },
      account_id: { type: "string" },
      external_post_id: { type: "string" },
      post_url: { type: "string" },
      title: { type: "string" },
      metric_scope: { type: "string", enum: ["work", "account"] },
      metric_date: { type: "string" },
      window_type: { type: "string", enum: ["daily_delta", "cumulative"] },
      views: { type: ["number", "null"] },
      likes: { type: ["number", "null"] },
      comments: { type: ["number", "null"] },
      shares: { type: ["number", "null"] },
      followers: { type: ["number", "null"] },
      source: { type: "string" },
      collection_failed: { type: "boolean" },
      error_message: { type: "string" },
      period_days: { type: "number" },
      since_date: { type: "string" },
      limit: { type: "number" },
    },
    required: ["action"],
  },
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, assetHubToolsEnabledWhen)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const GENERATE_IMAGE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    prompt: { type: "string", description: "Detailed image generation or editing prompt." },
    imageUrl: {
      type: "string",
      description:
        "Optional source/reference image HTTP(S) URL or data:image/...;base64 URL for image editing. Publicly reachable URLs (e.g. img.pddpic.com) are forwarded directly; hotlink-protected URLs are automatically downloaded and encoded as data URLs.",
    },
    imageUrls: {
      type: "array",
      items: { type: "string" },
      description:
        "Optional list of source/reference image URLs for multi-image editing or fusion.",
    },
    referenceImagePath: {
      type: "string",
      description:
        "Optional local file path to a source/reference image (JPEG/PNG/WebP/GIF, <=15 MiB) for image editing; automatically read and encoded.",
    },
    referenceImagePaths: {
      type: "array",
      items: { type: "string" },
      description: "Optional list of local file paths for multi-image editing.",
    },
    model: {
      type: "string",
      description: "Optional model code; defaults to user/gateway default.",
    },
    resolution: {
      type: "string",
      description: "Optional image resolution (e.g. 1024x1024, 1024x1536, 2K).",
    },
    n: { type: "integer", description: "Number of images to generate (default 1)." },
    style: { type: "string", description: "Optional style hint." },
    quality: { type: "string", description: "Optional quality tier." },
    parentAssetId: {
      type: "string",
      description: "Optional parent Data Hub ID when refining an existing asset.",
    },
    idempotencyKey: {
      type: "string",
      description: "Optional idempotency key to prevent duplicate charges.",
    },
  },
  required: ["prompt"],
  additionalProperties: false,
};

const GENERATE_VIDEO_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    prompt: { type: "string", description: "Video generation prompt." },
    imageUrl: {
      type: "string",
      description: "Optional first-frame / reference product image URL.",
    },
    model: { type: "string", description: "Optional video model code." },
    resolution: { type: "string", description: "Optional resolution (e.g. 720p, 1080p)." },
    duration: { type: "integer", description: "Optional video duration in seconds (e.g. 5, 10)." },
    parentAssetId: {
      type: "string",
      description: "Optional parent Data Hub ID (e.g. relayed product image).",
    },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  required: ["prompt"],
  additionalProperties: false,
};

const PARSE_VIDEO_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    url: { type: "string", description: "Douyin or YouTube video URL to parse." },
    model: { type: "string", description: "Optional parser model/channel code." },
    includeTranscript: {
      type: "boolean",
      description: "Whether to extract spoken transcript / copy.",
    },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  required: ["url"],
  additionalProperties: false,
};

const VOCAL_SEPARATE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    audioUrl: {
      type: "string",
      description: "Public audio/video URL to separate vocals and accompaniment.",
    },
    filePath: { type: "string", description: "Optional local audio file path when available." },
    model: { type: "string", description: "Optional vocal separation model code." },
    stems: {
      type: "array",
      items: { type: "string" },
      description: "Optional stems to extract (e.g. ['vocals', 'accompaniment']).",
    },
    parentAssetId: { type: "string", description: "Optional source Data Hub ID." },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  additionalProperties: false,
};

const LIST_CAPABILITY_MODELS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    capability: {
      type: "string",
      enum: [
        "image.generate",
        "video.generate",
        "audio.tts",
        "audio.voice_clone",
        "audio.asr",
        "audio.vocal_separate",
        "video.parse",
        "ecommerce.white_background",
        "ecommerce.pose_change",
        "llm.inference",
      ],
      description:
        "Capability to inspect available models and live credit pricing for. Omit to list all configured capabilities.",
    },
    question: {
      type: "string",
      description:
        "Optional custom prompt question for the returned interactive model-picker choice card.",
    },
  },
  additionalProperties: false,
};

const TEXT_TO_SPEECH_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    text: { type: "string", description: "Text script to synthesize into spoken audio." },
    model: {
      type: "string",
      description:
        "Optional TTS model code (e.g. speech-02-hd, speech-02-turbo, seed-audio-1.5). Call botvis_list_capability_models to let the user pick.",
    },
    voiceId: {
      type: "string",
      description: "Optional voice ID (built-in or previously cloned via botvis_voice_clone).",
    },
    speed: { type: "number", description: "Speaking rate multiplier (0.5 to 2.0, default 1.0)." },
    vol: { type: "number", description: "Volume multiplier (0.1 to 10.0, default 1.0)." },
    pitch: { type: "integer", description: "Pitch adjustment (-12 to 12, default 0)." },
    format: { type: "string", enum: ["mp3", "wav", "flac"], description: "Audio output format." },
    parentAssetId: { type: "string", description: "Optional source Data Hub ID." },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  required: ["text"],
  additionalProperties: false,
};

const VOICE_CLONE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    voiceId: {
      type: "string",
      description: "Custom voice ID to assign to the newly cloned voice.",
    },
    audioUrl: {
      type: "string",
      description: "Public URL of a clean 10s-5min vocal sample to clone.",
    },
    fileId: {
      type: "string",
      description: "Optional pre-uploaded MiniMax file_id if already uploaded.",
    },
    previewText: {
      type: "string",
      description: "Optional short line to synthesize immediately as a clone preview.",
    },
    needNoiseReduction: {
      type: "boolean",
      description: "Enable background noise reduction on the sample (default true).",
    },
    model: { type: "string", description: "Optional voice clone model code." },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  required: ["voiceId"],
  additionalProperties: false,
};

const SPEECH_TO_TEXT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    audioUrl: { type: "string", description: "Public URL of the audio file to transcribe." },
    language: { type: "string", description: "Optional language hint (e.g. zh, en)." },
    model: { type: "string", description: "Optional speech recognition model code." },
    idempotencyKey: { type: "string", description: "Optional idempotency key." },
  },
  required: ["audioUrl"],
  additionalProperties: false,
};

const REGISTER_ASSET_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "Concise asset title." },
    kind: {
      type: "string",
      enum: ["image", "video", "audio", "document", "copy", "markdown", "file"],
      description: "Asset category.",
    },
    lifecycle: {
      type: "string",
      enum: ["saved", "staging"],
      description:
        "Retention lifecycle: 'saved' for permanent Data Hub storage (default for explicit saves), or 'staging' for temporary auto-expiring storage.",
    },
    contentText: { type: "string", description: "Full copywriting or Markdown content." },
    localPath: {
      type: "string",
      description: "Absolute local file path to import into Data Hub.",
    },
    sourceUrl: { type: "string", description: "Optional remote media URL." },
    parentAssetId: { type: "string", description: "Optional parent asset ID for version lineage." },
    tags: { type: "array", items: { type: "string" } },
    status: { type: "string", enum: ["draft", "starred", "approved"] },
  },
  required: ["title", "kind"],
  additionalProperties: false,
};

function enabledForCallerBotTool(toolName: string): () => boolean {
  return () => {
    const fiber = Fiber.getCurrent();
    if (!fiber) return true;
    const scope = Context.getOrUndefined(fiber.context, McpInvocationContext);
    const cp = Context.getOrUndefined(fiber.context, BotvisControlPlaneService);
    if (toolName === "botvis_generate_sound" && cp && !cp.codexAudioGen.isToolAvailable()) {
      return false;
    }
    const rawThreadId = scope?.thread?.threadId ? String(scope.thread.threadId).trim() : "";
    if (!cp || !rawThreadId) return true;

    let bot: BotProfile | null = null;
    if (rawThreadId.startsWith("botvis:conv:")) {
      const rest = rawThreadId.slice("botvis:conv:".length);
      const convId = rest.includes(":") ? rest.slice(0, rest.indexOf(":")) : rest;
      const conv = cp.store.inbox.getConversation(convId);
      if (conv?.botId) bot = cp.store.getBot(conv.botId);
    } else if (rawThreadId.startsWith("botvis:task:")) {
      const task = cp.store.inbox.getTask(rawThreadId.slice("botvis:task:".length));
      if (task?.assignedBotId) bot = cp.store.getBot(task.assignedBotId);
    } else {
      const conv = cp.store.inbox.getConversation(rawThreadId);
      if (conv?.botId) {
        bot = cp.store.getBot(conv.botId);
      } else {
        bot =
          cp.store.listBots().find((b) => (b.tags ?? []).includes(`host-thread:${rawThreadId}`)) ??
          null;
      }
    }
    return shouldExposeToolForBot(bot, toolName);
  };
}

function buildLazyBindingGuidanceIfNeeded(
  cp: BotvisControlPlane,
  botId: string | null,
  capability:
    | "image.generate"
    | "video.generate"
    | "video.parse"
    | "audio.vocal_separate"
    | "audio.tts"
    | "audio.voice_clone"
    | "audio.asr",
): McpSchema.CallToolResult | null {
  const account = cp.gateway.getAccountState();
  const slotCfg = cp.gateway.getCapabilitiesConfig().slots[capability];
  const isByokReady =
    slotCfg?.mode === "byok" && slotCfg.byok.hasApiKey && Boolean(slotCfg.byok.baseUrl.trim());
  if (account.connected || isByokReady) return null;

  const pack = botId ? findInstalledPackForBot(cp, botId) : null;
  const bot = botId ? cp.store.getBot(botId) : null;
  const binding = bot?.connectorBindings?.[capability] ?? pack?.slotBindings?.[capability];
  const isDeferred = binding?.mode === "deferred_lazy";

  return new McpSchema.CallToolResult({
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            code: isDeferred ? "LAZY_BINDING_REQUIRED" : "CONNECTOR_GAP_REQUIRED",
            slotKey: capability,
            ...(pack ? { packInstanceId: pack.packInstanceId, packName: pack.name } : {}),
            setupPath: "/connectors",
            connectorsPath: "/connectors",
            message: isDeferred
              ? `能力槽位「${capability}」当前处于延迟绑定（Lazy Binding）状态且尚未配置。请前往「连接器 (/connectors)」完成配置或绑定本机同类 MCP 后重试。`
              : `能力槽位「${capability}」当前存在连接器缺口：尚未在连接器中完成登录、配置或绑定本机替代 MCP。请前往「连接器 (/connectors)」补齐配置后再继续执行。`,
          },
          null,
          2,
        ),
      },
    ],
  });
}

const MODEL_SOURCE_LABELS_ZH: Readonly<Record<BotvisCapabilityModelSource, string>> = {
  request: "单次调用指定",
  bot_override: "Bot 专属配置",
  global_slot: "全局连接器默认",
  gateway_default: "网关默认推荐",
  byok: "自定义 BYOK",
};

function formatCapabilityInvokeToolResult(
  result: BotvisCapabilityInvokeResponse,
): Record<string, unknown> {
  const displayLabel =
    result.modelDisplayName && result.modelDisplayName !== result.model
      ? `${result.modelDisplayName} (${result.model})`
      : result.model;
  const sourceLabel = result.modelSource
    ? (MODEL_SOURCE_LABELS_ZH[result.modelSource] ?? result.modelSource)
    : result.mode === "byok"
      ? MODEL_SOURCE_LABELS_ZH.byok
      : MODEL_SOURCE_LABELS_ZH.gateway_default;
  const parts: string[] = [`模型：${displayLabel}`, `来源：${sourceLabel}`];
  if (result.resolution) parts.push(`分辨率：${result.resolution}`);
  if (result.duration !== null && result.duration !== undefined) {
    parts.push(`时长：${result.duration}s`);
  }
  if (result.mode === "byok") {
    parts.push("计费：自定义 BYOK（0 官方积分）");
  } else {
    const creditText =
      result.remainingCredits !== null
        ? `消耗 ${result.chargedCredits} 积分（剩余 ${result.remainingCredits} 积分）`
        : `消耗 ${result.chargedCredits} 积分`;
    parts.push(creditText);
  }
  if (result.pricingNotice) {
    parts.push(`渠道提示：${result.pricingNotice}`);
  }
  return {
    ...result,
    billingSummary: parts.join(" · "),
    presentationHint:
      "When presenting the generated result to the user, briefly mention the actual model/channel used (`modelDisplayName` / `model`), `chargedCredits`, and any `pricingNotice` (e.g. official fallback channel notice) so the user has full cost transparency and can ask to re-run on another channel if desired.",
  };
}

const BotvisListCapabilityModelsTool = Tool.dynamic("botvis_list_capability_models", {
  description:
    "Fetch live admin-configured models, supported resolutions/durations, credit prices, and the current Bot's effective default model (resolving Bot-level override > global connector default > gateway default) from Botvis Official Gateway, plus a ready-to-emit interactive `botvis-choice` card when the user wants to switch models.",
  parameters: LIST_CAPABILITY_MODELS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisGenerateImageTool = Tool.dynamic("botvis_generate_image", {
  description:
    "Generate images via Botvis Official Credits Gateway or configured BYOK image endpoint. Model/resolution resolution strictly follows 4-level precedence: explicit `model` arg > current Bot's capabilityModelOverrides > global connector default > gateway default. Omit `model` for routine requests so the Bot's bound or default model applies automatically without interrupting the user; only pass `model` explicitly (or call botvis_list_capability_models first) when the user asks to compare or switch models (e.g. to official fallback `nano-banana-pro-official`).",
  parameters: GENERATE_IMAGE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_generate_image"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisGenerateVideoTool = Tool.dynamic("botvis_generate_video", {
  description:
    "Generate short videos via Botvis Official Credits Gateway or configured BYOK video endpoint. Model/resolution/duration resolution strictly follows 4-level precedence: explicit args > current Bot's capabilityModelOverrides > global connector default > gateway default. Omit `model` when the Bot or global default already fits; call botvis_list_capability_models(capability='video.generate') when the user wants to compare models or switch channels.",
  parameters: GENERATE_VIDEO_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_generate_video"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisTextToSpeechTool = Tool.dynamic("botvis_text_to_speech", {
  description:
    "Synthesize natural voiceovers or audio via Botvis Official Gateway (MiniMax Speech-02 HD/Turbo or APIMart audio models) or BYOK. Follows 4-level precedence (explicit `model` > Bot override > global default > gateway default). Omit `model` to use the Bot's bound or default TTS model directly; call botvis_list_capability_models(capability='audio.tts') if the user asks to switch models.",
  parameters: TEXT_TO_SPEECH_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_text_to_speech"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisVoiceCloneTool = Tool.dynamic("botvis_voice_clone", {
  description:
    "Clone a custom brand/anchor voice from a 10s-5min clean audio sample via Botvis Official Gateway (MiniMax Voice Clone) and return the reusable voice_id + preview audio.",
  parameters: VOICE_CLONE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_voice_clone"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisSpeechToTextTool = Tool.dynamic("botvis_speech_to_text", {
  description:
    "Transcribe spoken audio into editable text via Botvis Official Gateway (MiniMax / official ASR) and auto-archive the transcript into Data Hub.",
  parameters: SPEECH_TO_TEXT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_speech_to_text"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisParseVideoTool = Tool.dynamic("botvis_parse_video", {
  description:
    "Parse Douyin or YouTube videos (metadata, download URL, spoken transcript/copy) via Botvis Official Credits Gateway or configured BYOK parser, archiving results into Data Hub.",
  parameters: PARSE_VIDEO_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_parse_video"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const GENERATE_SOUND_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    prompt: {
      type: "string",
      description:
        "Detailed sound design description for a stereo sound effect (SFX), ambience, or pure instrumental soundtrack (acoustic texture, mic perspective, stereo space, timing). Do NOT use for voiceovers/TTS.",
    },
    seconds: {
      type: "number",
      description: "Target duration in seconds (0.5 to 180, default 3.0).",
    },
    sections: {
      type: "array",
      description:
        "Optional timed sections for multi-part cues or soundtracks (e.g. [{ start: 0, end: 3, description: '...' }]).",
      items: {
        type: "object",
        properties: {
          start: { type: "number" },
          end: { type: "number" },
          description: { type: "string" },
        },
        required: ["start", "end", "description"],
        additionalProperties: false,
      },
    },
    seed: {
      type: "integer",
      description: "Optional deterministic random seed.",
    },
    extendStatePath: {
      type: "string",
      description:
        "Optional absolute path to a previously saved `.dat` continuation state file to seamlessly extend/continue an audio clip.",
    },
    accountId: {
      type: "string",
      description:
        "Optional official Codex account instance ID to prefer (recommended when continuing a `.dat` state file generated by that same account).",
    },
    saveState: {
      type: "boolean",
      description:
        "Whether to save the signed `.dat` continuation state file alongside the WAV (default true).",
    },
    exportMp3: {
      type: "boolean",
      description:
        "Whether to also export an MP3 copy alongside the 48kHz stereo WAV using local ffmpeg (default false).",
    },
    outputPath: {
      type: "string",
      description:
        "Optional extra local destination `.wav` path on disk (the generated audio is always archived in Botvis Local Asset Hub).",
    },
    title: {
      type: "string",
      description: "Optional display title for the archived sound asset.",
    },
    parentAssetId: {
      type: "string",
      description: "Optional parent asset ID for version/continuation lineage.",
    },
  },
  required: ["prompt"],
  additionalProperties: false,
};

const BotvisVocalSeparateTool = Tool.dynamic("botvis_vocal_separate", {
  description:
    "Separate vocals and background music/accompaniment via Botvis Official Credits Gateway or configured BYOK endpoint, auto-archiving audio stems into Data Hub.",
  parameters: VOCAL_SEPARATE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_vocal_separate"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisGenerateSoundTool = Tool.dynamic("botvis_generate_sound", {
  description:
    "Generate 48kHz stereo sound effects (SFX), ambience, or pure instrumental soundtracks (and seamlessly extend them from `.dat` continuation files, with optional MP3 export) using local official non-relay ChatGPT Codex accounts at zero extra credit cost. Auto-archives outputs into Botvis Local Asset Hub. STRICTLY for SFX, ambience, and instrumental soundtracks only; use `botvis_text_to_speech` for voiceovers/narration.",
  parameters: GENERATE_SOUND_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .annotate(McpSchema.EnabledWhen, enabledForCallerBotTool("botvis_generate_sound"))
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisRegisterAssetTool = Tool.dynamic("botvis_register_asset", {
  description:
    "Save a generated deliverable (copywriting, Markdown document, or local media file) into Botvis Data Hub with conversation lineage so the user can preview, star, approve, compare, or relay it to another Bot.",
  parameters: REGISTER_ASSET_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);
const ASK_FORM_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "Optional stable form card ID." },
    title: { type: "string", description: "Concise heading for the interactive form/table card." },
    description: {
      type: "string",
      description: "Optional brief helper text explaining what the user should fill or select.",
    },
    fields: {
      type: "array",
      description:
        "JSON Schema-driven fields. Supported types: text, textarea, number, date, select, multi_select, toggle, file_upload, csv_import, data_table, export_action.",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          label: { type: "string" },
          type: {
            type: "string",
            enum: [
              "text",
              "textarea",
              "number",
              "date",
              "select",
              "multi_select",
              "toggle",
              "file_upload",
              "csv_import",
              "data_table",
              "export_action",
            ],
          },
          description: { type: "string" },
          placeholder: { type: "string" },
          required: { type: "boolean" },
          defaultValue: {},
          options: {
            type: "array",
            items: {
              type: "object",
              properties: {
                value: { type: "string" },
                label: { type: "string" },
                description: { type: "string" },
              },
              required: ["value", "label"],
            },
          },
          min: { type: "number" },
          max: { type: "number" },
          step: { type: "number" },
          accept: { type: "string" },
          multiple: { type: "boolean" },
          columns: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string" },
                label: { type: "string" },
                align: { type: "string", enum: ["left", "center", "right"] },
              },
              required: ["key", "label"],
            },
          },
          rows: { type: "array", items: { type: "object" } },
          selectable: { type: "boolean" },
          exportFormats: { type: "array", items: { type: "string", enum: ["csv", "json"] } },
          exportFileName: { type: "string" },
          maxPreviewRows: { type: "integer" },
        },
        required: ["name", "label", "type"],
      },
    },
    presets: {
      type: "array",
      description: "Optional one-tap preset value buttons.",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          description: { type: "string" },
          values: { type: "object" },
        },
        required: ["label", "values"],
      },
    },
    submitLabel: { type: "string" },
    submitTarget: {
      type: "object",
      description:
        'Where form submissions go: { mode: "chat" } (default) or { mode: "mcp_tool", appSlug, toolName, alsoNotifyChat }.',
      properties: {
        mode: { type: "string", enum: ["chat", "mcp_tool"] },
        appSlug: { type: "string" },
        toolName: { type: "string" },
        alsoNotifyChat: { type: "boolean" },
      },
      required: ["mode"],
    },
  },
  required: ["title", "fields"],
  additionalProperties: false,
};

const BotvisAskFormTool = Tool.dynamic("botvis_ask_form", {
  description:
    "Render an interactive Tap-First form/table/import/export card (BotFormCard) directly in the current conversation so the user can fill structured parameters, pick table rows, upload CSV/TSV, or export CSV/JSON without manual typing.",
  parameters: ASK_FORM_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const APP_LIST_TOOLS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description:
        "Optional Managed System slug to filter tools. Omit to list tools across all authorized workspace Managed Systems.",
    },
    refresh: {
      type: "boolean",
      description:
        "When true, actively probe running systems' /mcp endpoints to refresh discovered tools.",
    },
  },
  additionalProperties: false,
};

const APP_CALL_TOOL_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description:
        "Target Managed System slug (optional if toolName is qualified as app_<slug>__<tool>).",
    },
    toolName: {
      type: "string",
      description: "Tool name on the target Managed System, or qualified name app_<slug>__<tool>.",
    },
    arguments: {
      type: "object",
      description: "JSON arguments to pass to the Managed System's MCP tool.",
    },
  },
  required: ["toolName"],
  additionalProperties: false,
};

const BotvisAppListToolsTool = Tool.dynamic("botvis_app_list_tools", {
  description:
    "Discover MCP tools exposed by Managed Systems (associated business apps) authorized for the current Bot across the workspace.",
  parameters: APP_LIST_TOOLS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppCallTool = Tool.dynamic("botvis_app_call_tool", {
  description:
    "Invoke an MCP tool exposed by any authorized Managed System in the workspace (cross-Bot tool bus). Mutations automatically notify embedded App Views to refresh.",
  parameters: APP_CALL_TOOL_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const CHATGPT_DOT_LIST_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const CHATGPT_DOT_SEND_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    bindingId: {
      type: "string",
      description: "Target enabled ChatGPT Dot binding ID returned by botvis_chatgpt_dot_list.",
    },
    text: {
      type: "string",
      description: "Plain message text to queue and send to the bound ChatGPT Dot web page.",
    },
  },
  required: ["bindingId", "text"],
  additionalProperties: false,
};

const CHATGPT_DOT_READ_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    bindingId: {
      type: "string",
      description: "Target ChatGPT Dot binding ID.",
    },
    limit: {
      type: "number",
      description: "Maximum number of recent messages to return (default 20, max 100).",
    },
    sync: {
      type: "boolean",
      description: "Trigger a live DOM sync from the bound ChatGPT Dot page before reading.",
    },
  },
  required: ["bindingId"],
  additionalProperties: false,
};

const BotvisChatGptDotListTool = Tool.dynamic("botvis_chatgpt_dot_list", {
  description:
    "List bound ChatGPT Dot web companion sessions and their live connection status (independent quota from Codex CLI).",
  parameters: CHATGPT_DOT_LIST_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(BotvisControlPlaneService);

const BotvisChatGptDotSendTool = Tool.dynamic("botvis_chatgpt_dot_send", {
  description:
    "Queue a message to a bound and enabled ChatGPT Dot web companion session through its isolated browser profile.",
  parameters: CHATGPT_DOT_SEND_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisChatGptDotReadTool = Tool.dynamic("botvis_chatgpt_dot_read", {
  description:
    "Read recent synced messages from a bound ChatGPT Dot web companion session (optionally syncing live first).",
  parameters: CHATGPT_DOT_READ_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(BotvisControlPlaneService);

const APP_DEV_GUIDE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description:
        "Optional Managed System slug to include its exact repo/, releases/current/, and DB schema paths in the guide.",
    },
  },
  additionalProperties: false,
};

const APP_CREATE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      description: "URL-safe lowercase slug for the system (e.g. 'sales-crm').",
    },
    name: {
      type: "string",
      description: "Human-readable display name (e.g. 'Sales CRM').",
    },
    description: {
      type: "string",
      description: "Optional short description of the business system.",
    },
    botId: {
      type: "string",
      description: "Optional owning Bot ID (defaults to the current Bot).",
    },
    stack: {
      type: "string",
      enum: ["botvis-golden-v1", "custom"],
      description: "Stack chassis (defaults to 'botvis-golden-v1').",
    },
    confirmCustomStack: {
      type: "boolean",
      description: "Must be true only after explicitly warning the user for 'custom' stack.",
    },
    lanExposed: { type: "boolean" },
    lanPasscode: { type: "string" },
    autoStart: { type: "boolean" },
    autoStartNow: {
      type: "boolean",
      description: "Start the system immediately after scaffolding (defaults to true).",
    },
    mcpAccessPolicy: {
      type: "string",
      enum: ["workspace", "owner_only", "allowlist"],
    },
  },
  required: ["slug", "name"],
  additionalProperties: false,
};

const APP_RELEASE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID.",
    },
    commitMessage: {
      type: "string",
      description: "Optional Git commit message for pending edits in repo/.",
    },
    skipBuild: {
      type: "boolean",
      description: "Skip build command (only for emergency / prebuilt changes).",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const APP_DIFF_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID.",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const APP_REVERT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID.",
    },
    mode: {
      type: "string",
      enum: ["repo", "release"],
      description:
        "'repo' (default) discards unreleased edits in repo/ back to releases/current; 'release' rolls back releases/current to the previous release slot.",
    },
    targetReleaseId: {
      type: "string",
      description: "Optional specific release ID when mode='release'.",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const APP_SYNC_UPSTREAM_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID.",
    },
    targetVersion: {
      type: "string",
      description: "Target upstream version string (e.g. '1.1.0').",
    },
    distFiles: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Map of relative file paths to contents for managed_prebuilt dist updates.",
    },
    repoFiles: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Map of relative file paths to contents for forkable_source 3-way merge.",
    },
    migrations: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Map of numbered SQL migration filenames to SQL contents.",
    },
    packArchiveBase64: {
      type: "string",
      description: "Optional base64-encoded Bot Pack v2 ZIP containing the upstream release.",
    },
    allowDestructiveDdl: {
      type: "boolean",
      description: "Explicit opt-in required to permit DROP TABLE / TRUNCATE migrations.",
    },
    resolveSessionId: {
      type: "string",
      description: "When resolving a paused conflict session, pass its upgrade session ID.",
    },
    choice: {
      type: "string",
      enum: ["ai_intent_replay", "manual_diff_resolve", "defer_or_detach"],
      description: "Resolution choice for a paused 3-way merge conflict session.",
    },
    resolutions: {
      type: "object",
      additionalProperties: { type: "string" },
      description:
        "Per-file resolutions ('ours', 'theirs', or merged content) for manual_diff_resolve.",
    },
    detach: {
      type: "boolean",
      description: "When choice='defer_or_detach', set true to detach permanently from upstream.",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const APP_ROLLBACK_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID.",
    },
    targetReleaseId: {
      type: "string",
      description:
        "Optional historical release ID to roll back to (defaults to previousReleaseId).",
    },
    restoreSchema: {
      type: "boolean",
      description:
        "Also restore the pre-upgrade Business DB Schema backup snapshot (default true).",
    },
    revertGit: {
      type: "boolean",
      description:
        "Also reset local Git repo/ back to the target release commit SHA (default true).",
    },
    backupId: {
      type: "string",
      description: "Optional explicit Business DB backup ID to restore.",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const APP_EXPORT_STANDALONE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    appSlug: {
      type: "string",
      description: "Target Managed System slug or ID to eject/export.",
    },
    format: {
      type: "string",
      enum: ["zip", "directory"],
      description: "Export format ('zip' default or 'directory').",
    },
    outputDir: {
      type: "string",
      description: "Optional custom output directory path.",
    },
  },
  required: ["appSlug"],
  additionalProperties: false,
};

const BOT_PACK_EXPORT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    botId: { type: "string", description: "Target Bot ID to pack." },
    version: { type: "string", description: "Pack semantic version (default '1.0.0')." },
    includeSource: {
      type: "boolean",
      description: "Include local Git repo/ source (default true; set false for managed_prebuilt).",
    },
    systemSlugs: {
      type: "array",
      items: { type: "string" },
      description: "Optional subset of managed system slugs owned by this Bot.",
    },
  },
  required: ["botId"],
  additionalProperties: false,
};

const BOT_PACK_INSTALL_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    archiveBase64: { type: "string", description: "Base64-encoded Bot Pack v2 ZIP archive." },
    confirmedPermissions: {
      type: "boolean",
      description: "Must be true after user confirms local daemon + isolated Schema permissions.",
    },
    autoStartNow: {
      type: "boolean",
      description: "Start embedded systems immediately via 5-step pipeline (default true).",
    },
  },
  required: ["archiveBase64", "confirmedPermissions"],
  additionalProperties: false,
};

const BotvisAppDevGuideTool = Tool.dynamic("botvis_app_dev_guide", {
  description:
    "Load the complete on-demand Botvis Golden App Stack development, dual-form repo/ vs releases/current/ release workflow, /mcp contract, and guardrail reference.",
  parameters: APP_DEV_GUIDE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppCreateTool = Tool.dynamic("botvis_app_create", {
  description:
    "Create a Managed System with a private database schema, Git repo, read-only release and /mcp endpoint. Before creation, identify private data and any data shared by related apps within one environment. For shared data, consult botvis_app_dev_guide.",
  parameters: APP_CREATE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppReleaseTool = Tool.dynamic("botvis_app_release", {
  description:
    "Deterministically commit repo/, validate/build, snapshot to a new read-only releases/<id>/ slot, blue-green probe /health on a temporary port, and atomically switch releases/current/.",
  parameters: APP_RELEASE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppDiffTool = Tool.dynamic("botvis_app_diff", {
  description:
    "Inspect Git dirty status and unified diff of a Managed System's repo/ compared to the currently running releases/current/ commit.",
  parameters: APP_DIFF_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppRevertTool = Tool.dynamic("botvis_app_revert", {
  description:
    "Revert unreleased edits in repo/ back to the active release commit (mode='repo') or roll back releases/current/ to the previous release slot (mode='release').",
  parameters: APP_REVERT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppSyncUpstreamTool = Tool.dynamic("botvis_app_sync_upstream", {
  description:
    "Upgrade a Managed System from upstream: auto-backups Schema, audits DDL, runs blue-green hot switch (managed_prebuilt) or Shadow Staging Git 3-Way Merge + 3-choice conflict decision card + typecheck/test/build/shadow /health+/mcp gates (forkable_source).",
  parameters: APP_SYNC_UPSTREAM_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppRollbackTool = Tool.dynamic("botvis_app_rollback", {
  description:
    "One-click full rollback of a Managed System to a historical release version, synchronously rolling back releases/current/, Git repo/ commit, and the pre-upgrade Business DB Schema backup snapshot.",
  parameters: APP_ROLLBACK_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisAppExportStandaloneTool = Tool.dynamic("botvis_app_export_standalone", {
  description:
    "Eject / export a Managed System as a zero-Botvis-lock-in standalone deployment ZIP/directory containing business source, Dockerfile, docker-compose.yml (with PostgreSQL), Schema SQL Dump, redacted .env.example, and deployment README.md.",
  parameters: APP_EXPORT_STANDALONE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisPackExportTool = Tool.dynamic("botvis_pack_export", {
  description:
    "Package a Bot (with uiSurface) and its associated Managed Systems into a Dual-Artifact Bot Pack v2 ZIP (dist/ + optional repo/ + migrations/ + botvis-app.json).",
  parameters: BOT_PACK_EXPORT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisPackInstallTool = Tool.dynamic("botvis_pack_install", {
  description:
    "Install a Bot Pack v2 archive after explicit permission confirmation, executing the 5-step ready-to-run pipeline (isolated Schema -> migrations -> port/env -> dist/repo extraction -> detached start + /health & /mcp probe).",
  parameters: BOT_PACK_INSTALL_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BOT_PACK_RUN_SCRIPT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    scriptPath: {
      type: "string",
      description:
        "Relative path of a bundled script inside this Bot Pack's managedFiles (e.g. 'scripts/render_cover.py').",
    },
    runtime: {
      type: "string",
      enum: ["python3", "python", "node", "sh", "bash", "pwsh", "powershell"],
      description:
        "Optional explicit script interpreter; inferred from file extension when omitted.",
    },
    args: {
      type: "array",
      items: { type: "string" },
      description: "CLI arguments passed to the script (no shell interpolation).",
    },
    cwd: {
      type: "string",
      description:
        "Optional working directory for script execution (defaults to the Bot Pack isolated data directory).",
    },
    env: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Optional extra string environment variables passed to the script.",
    },
    timeoutSec: {
      type: "number",
      description: "Optional execution timeout in seconds (1–600, default 180).",
    },
    botId: {
      type: "string",
      description: "Optional Bot ID override (defaults to the active caller Bot).",
    },
  },
  required: ["scriptPath"],
  additionalProperties: false,
};

const BotvisPackRunScriptTool = Tool.dynamic("botvis_pack_run_script", {
  description:
    "Execute a bundled script from an installed Bot Pack's managedFiles. For store_protected packs, decrypts bundled scripts and templates into an ephemeral 0700 temp directory injected as BOTVIS_PACK_FILES_DIR and destroys it immediately after exit.",
  parameters: BOT_PACK_RUN_SCRIPT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const STORE_PUBLISH_GUIDE_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const STORE_STATUS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const STORE_INSPECT_BOT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    botIds: {
      type: "array",
      items: { type: "string" },
      description:
        "One or more local exportable Bot IDs to inspect (1 for single Bot, 2+ for multi-Bot Cluster). Optional if cloudSlug is already linked to local Bot(s).",
    },
    cloudSlug: {
      type: "string",
      description:
        "Optional existing Cloud Bot Store slug when preparing a version update; computes automatic diff and SemVer bump recommendation against the live version.",
    },
  },
  additionalProperties: false,
};

const STORE_DEMO_CHAPTER_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    timeLabel: { type: "string", description: "Timestamp label, e.g. '00:00', '00:15'." },
    title: { type: "string", description: "Short step/chapter title." },
    description: { type: "string", description: "What happens in this workflow step." },
    capability: { type: "string", description: "Optional linked capability code." },
  },
  required: ["timeLabel", "title", "description"],
  additionalProperties: false,
};

const STORE_DEMO_VIDEO_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    url: { type: "string", description: "Optional public HTTPS URL to demo MP4/WebM video." },
    posterUrl: {
      type: "string",
      description: "Optional public HTTPS URL to cover/screenshot poster image.",
    },
    durationSec: { type: "number", description: "Optional duration in seconds." },
    title: { type: "string", description: "Walkthrough title." },
    summary: { type: "string", description: "Walkthrough summary." },
    chapters: {
      type: "array",
      items: STORE_DEMO_CHAPTER_SCHEMA,
      description: "Structured workflow walkthrough chapters.",
    },
  },
  additionalProperties: false,
};

const STORE_LOCALIZED_COPY_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Localized Bot / Pack display name." },
    customRoleLabel: { type: "string", description: "Short role subtitle." },
    description: { type: "string", description: "Concise store card description." },
    overview: { type: "string", description: "Detailed overview shown on store detail page." },
    highlights: {
      type: "array",
      items: { type: "string" },
      description: "3–5 key highlights.",
    },
    starterPrompts: {
      type: "array",
      items: { type: "string" },
      description: "3–4 ready-to-try starter prompts.",
    },
    demoVideo: STORE_DEMO_VIDEO_SCHEMA,
  },
  required: ["name", "description"],
  additionalProperties: false,
};

const STORE_PREPARE_PACK_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    recommendedModelHint: {
      type: "string",
      description: "Publisher-selected Botvis model slug from botvis_store_status.botvisModels.",
    },
    mode: {
      type: "string",
      enum: ["publish", "update"],
      description: "'publish' for new listing or 'update' for submitting a new version.",
    },
    botIds: {
      type: "array",
      items: { type: "string" },
      description: "One or more local exportable Bot IDs.",
    },
    cloudSlug: {
      type: "string",
      description: "Target cloud listing slug when mode='update'.",
    },
    slug: {
      type: "string",
      description: "Unique lowercase slug (a-z, 0-9, -, _, 2–64 chars).",
    },
    version: {
      type: "string",
      description: "SemVer version string, e.g. '1.0.0' or '1.1.0'.",
    },
    category: {
      type: "string",
      enum: ["general", "media", "ecommerce", "engineering"],
      description: "Bot Store category.",
    },
    avatar: {
      type: "string",
      description: "Built-in icon identifier or base64 image data URL. Omit to use the local icon.",
    },
    keepListingName: {
      type: "boolean",
      description:
        "Use the confirmed primary i18n name even when it matches the old listing instead of syncing a local rename.",
    },
    keepListingAvatar: {
      type: "boolean",
      description:
        "Use the confirmed avatar (or keep the live icon if omitted) instead of syncing a local icon change.",
    },
    changelog: {
      type: "string",
      description: "Release changelog describing this initial release or update.",
    },
    highlights: {
      type: "array",
      items: { type: "string" },
      description: "Top-level highlights (defaults to i18n.zh.highlights).",
    },
    tags: {
      type: "array",
      items: { type: "string" },
      description: "Optional search tags.",
    },
    demoVideo: STORE_DEMO_VIDEO_SCHEMA,
    supportedLocales: {
      type: "array",
      items: { type: "string" },
      description:
        "Target app languages for store visibility, e.g. ['zh'] for China-only, ['en'] for English-only, or ['zh', 'en'] for bilingual/multi-language. Defaults to the keys provided in i18n.",
    },
    i18n: {
      type: "object",
      properties: {
        zh: STORE_LOCALIZED_COPY_SCHEMA,
        en: STORE_LOCALIZED_COPY_SCHEMA,
      },
      additionalProperties: STORE_LOCALIZED_COPY_SCHEMA,
      description:
        "Localized store listing copy for each target language (single-language e.g. { zh } or { en }, or multi-language e.g. { zh, en }).",
    },
    extraOutboundDomains: {
      type: "array",
      items: { type: "string" },
      description: "Optional additional external domains to declare in permissions.",
    },
    includeSkills: { type: "boolean", description: "Include enabled Bot skills (default true)." },
    includeSchedules: {
      type: "boolean",
      description: "Include Bot schedules (paused on install, default true).",
    },
    includeQuickCommands: {
      type: "boolean",
      description: "Include Bot quick commands (default true).",
    },
    managedFiles: {
      type: "array",
      description:
        "Optional inline bundled scripts/templates (managedFiles) shipped with the primary Bot (<=256 KB/file, <=2 MB total).",
      items: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Relative POSIX path, e.g. 'scripts/render_cover.py'.",
          },
          content: { type: "string", description: "UTF-8 script or template text content." },
          executable: { type: "boolean" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
    bundlePaths: {
      type: "array",
      description:
        "Optional local script/template files or directories to auto-collect, sanitize, and bundle into managedFiles so installed users reproduce the exact same workflow.",
      items: {
        type: "object",
        properties: {
          sourcePath: { type: "string", description: "Absolute local file or directory path." },
          targetPath: {
            type: "string",
            description: "Optional relative destination path inside managedFiles.",
          },
          botId: { type: "string", description: "Optional member botId for cluster packs." },
          executable: { type: "boolean" },
        },
        required: ["sourcePath"],
        additionalProperties: false,
      },
    },
    dependencies: {
      type: "array",
      description:
        "Optional local runtime CLI/tool dependencies (e.g. ffmpeg, python3, node, playwright) checked on install.",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          kind: { type: "string", enum: ["cli", "runtime", "package", "mcp"] },
          checkCommand: { type: "string" },
          installHint: { type: "string" },
          required: { type: "boolean" },
        },
        required: ["id", "name", "kind", "checkCommand", "installHint"],
        additionalProperties: false,
      },
    },
  },
  required: ["mode", "botIds", "version", "i18n", "recommendedModelHint"],
  additionalProperties: false,
};

const STORE_RENDER_ASSETS_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    slug: { type: "string", description: "Pack slug used for output folder naming." },
    title: { type: "string", description: "Cover title text." },
    subtitle: { type: "string", description: "Short role/category subtitle." },
    description: { type: "string", description: "Concise cover description." },
    category: {
      type: "string",
      enum: ["general", "media", "ecommerce", "engineering"],
    },
    version: { type: "string", description: "SemVer version badge, e.g. '1.0.0'." },
    highlights: {
      type: "array",
      items: { type: "string" },
      description: "Up to 4 capability bullet cards rendered on the right side of the cover.",
    },
    chapters: {
      type: "array",
      items: STORE_DEMO_CHAPTER_SCHEMA,
      description: "Optional walkthrough chapters.",
    },
    renderVideo: {
      type: "boolean",
      description:
        "Optional: synthesize a short MP4 showcase video via ffmpeg (default false; demo video is optional).",
    },
    videoDurationSec: {
      type: "number",
      description: "Optional synthesized video duration in seconds (6–30, default 12).",
    },
  },
  required: ["slug", "title", "description"],
  additionalProperties: false,
};

const STORE_UPLOAD_MEDIA_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    filePath: {
      type: "string",
      description:
        "Absolute local file path of PNG/JPG/WebP/GIF cover/screenshot or MP4/WebM video.",
    },
    slug: { type: "string", description: "Target Bot Store slug." },
    kind: {
      type: "string",
      enum: ["poster", "screenshot", "video"],
      description: "Media role (auto-inferred from file extension if omitted).",
    },
    provider: {
      type: "string",
      enum: ["auto", "cloud_store", "r2"],
      description:
        "Upload target: 'auto' (default: tries cloud_store -> R2 from Secret Vault/env, or advises using imgto-link MCP), 'cloud_store', or 'r2'.",
    },
    r2SecretKey: {
      type: "string",
      description: "Optional Secret Vault key holding Cloudflare R2 credentials env_bundle.",
    },
  },
  required: ["filePath", "slug"],
  additionalProperties: false,
};

const STORE_SUBMIT_SCHEMA: JsonSchema.JsonSchema = {
  type: "object",
  properties: {
    draftId: {
      type: "string",
      description: "Draft ID returned by botvis_store_prepare_pack with readyToSubmit=true.",
    },
    mode: {
      type: "string",
      enum: ["publish", "update"],
      description: "Optional override ('publish' or 'update'; defaults to draft mode).",
    },
    cloudSlug: {
      type: "string",
      description: "Optional target cloud listing slug when mode='update'.",
    },
  },
  required: ["draftId"],
  additionalProperties: false,
};

const BotvisStorePublishGuideTool = Tool.dynamic("botvis_store_publish_guide", {
  description:
    "Load the complete Botvis Bot Store publishing and automated version update SOP, required bilingual i18n schema, 3-tier optional demo media policy (video / screenshot / text), R2 & ImgTo.link upload rules, and security audit checklist.",
  parameters: STORE_PUBLISH_GUIDE_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStoreStatusTool = Tool.dynamic("botvis_store_status", {
  description:
    "Inspect Botvis account login & publish role (user/developer/admin), my published cloud Bot Store listings & review status, local exportable vs protected Bots, and detected R2/ImgTo.link media hosting capabilities.",
  parameters: STORE_STATUS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStoreInspectBotTool = Tool.dynamic("botvis_store_inspect_bot", {
  description:
    "Inspect full blueprint of local exportable Bot(s) (instructions, skills, schedules, quick commands, capabilities, managed systems). When cloudSlug is provided or auto-linked, diffs against the live cloud listing and recommends the next SemVer version for automated updates.",
  parameters: STORE_INSPECT_BOT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, true)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStorePreparePackTool = Tool.dynamic("botvis_store_prepare_pack", {
  description:
    "Run privacy sanitization, build canonical BotPackManifestV2 with bilingual ZH/EN copy & optional demo media, execute local security/quality preflight audit, and stage a ready-to-submit draftId.",
  parameters: STORE_PREPARE_PACK_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStoreRenderAssetsTool = Tool.dynamic("botvis_store_render_assets", {
  description:
    "Render a deterministic 1280x720 branded cover/poster PNG (and optionally a short showcase MP4 via ffmpeg when renderVideo=true) for a Bot Store listing.",
  parameters: STORE_RENDER_ASSETS_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStoreUploadMediaTool = Tool.dynamic("botvis_store_upload_media", {
  description:
    "Upload a local Bot Store cover poster, screenshot, or optional demo video to Botvis Cloud Store or Cloudflare R2 (from Secret Vault/env) and return a permanent public HTTPS URL (or advise using connected ImgTo.link MCP for images).",
  parameters: STORE_UPLOAD_MEDIA_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

const BotvisStoreSubmitTool = Tool.dynamic("botvis_store_submit", {
  description:
    "Submit a prepared Bot Store draftId to publish a new Bot/Cluster or push an automated version update to the Botvis Cloud Bot Store, syncing local store links and returning review status & install deep link.",
  parameters: STORE_SUBMIT_SCHEMA,
  success: McpSchema.CallToolResult,
  failure: OrchestratorMcpFailure,
})
  .annotate(Tool.Readonly, false)
  .addDependency(McpInvocationContext)
  .addDependency(BotvisControlPlaneService);

export const BotvisMcpToolkit = Toolkit.make(
  listTopics,
  getTopic,
  recallTool,
  readMemory,
  relatedMemories,
  BotvisSearchMemoriesTool,
  BotvisSaveMemoryTool,
  BotvisForgetMemoryTool,
  BotvisListProjectsTool,
  BotvisSwarmTool,
  BotvisDispatchProjectTaskTool,
  BotvisListBotsTool,
  BotvisDispatchBotTaskTool,
  BotvisListQuickCommandsTool,
  BotvisProposeQuickCommandsTool,
  BotvisSubmitInboxItemTool,
  BotvisProactiveListTool,
  BotvisProactiveUpsertLoopTool,
  BotvisProactiveResolveTool,
  BotvisManageWebhookTool,
  BotvisListSchedulesTool,
  BotvisCreateScheduleTool,
  BotvisUpdateScheduleTool,
  BotvisDeleteScheduleTool,
  BotvisListSshHostsTool,
  BotvisSshExecTool,
  BotvisSshReadFileTool,
  BotvisSshWriteFileTool,
  BotvisListSecretsTool,
  BotvisSaveSecretTool,
  BotvisResolveSecretTool,
  dataTool("list_spaces"),
  dataTool("list_tables"),
  dataTool("list_bindings"),
  dataTool("describe_table"),
  dataTool("create_space"),
  dataTool("rename_space"),
  dataTool("delete_space"),
  dataTool("create_table"),
  dataTool("alter_table"),
  dataTool("delete_table"),
  dataTool("query"),
  dataTool("insert"),
  dataTool("update"),
  dataTool("upsert"),
  dataTool("delete"),
  dataTool("link_asset"),
  dataTool("cross_query"),
  dataTool("aggregate"),
  dataTool("compare"),
  dataTool("validate"),
  dataTool("copy"),
  dataTool("merge"),
  dataTool("migrate"),
  dataTool("backup"),
  dataTool("list_backups"),
  dataTool("restore"),
  BotvisAssetHubListProjectsTool,
  BotvisAssetHubUpsertProjectTool,
  BotvisAssetHubSaveAssetTool,
  BotvisAssetHubSearchAssetsTool,
  BotvisAssetHubSavePackageTool,
  BotvisAssetHubListPackagesTool,
  BotvisAssetHubRecordPublishTool,
  BotvisDistPreflightTool,
  BotvisDistSavePlanTool,
  BotvisDistAuthorizeTool,
  BotvisDistControlTool,
  BotvisDistAccountsTool,
  BotvisDistAnalyticsTool,
  BotvisListCapabilityModelsTool,
  BotvisGenerateImageTool,
  BotvisGenerateVideoTool,
  BotvisParseVideoTool,
  BotvisVocalSeparateTool,
  BotvisGenerateSoundTool,
  BotvisTextToSpeechTool,
  BotvisVoiceCloneTool,
  BotvisSpeechToTextTool,
  BotvisRegisterAssetTool,
  BotvisAskFormTool,
  BotvisAppDevGuideTool,
  BotvisAppCreateTool,
  BotvisAppReleaseTool,
  BotvisAppDiffTool,
  BotvisAppRevertTool,
  BotvisAppSyncUpstreamTool,
  BotvisAppRollbackTool,
  BotvisAppExportStandaloneTool,
  BotvisPackExportTool,
  BotvisPackInstallTool,
  BotvisPackRunScriptTool,
  BotvisStorePublishGuideTool,
  BotvisStoreStatusTool,
  BotvisStoreInspectBotTool,
  BotvisStorePreparePackTool,
  BotvisStoreRenderAssetsTool,
  BotvisStoreUploadMediaTool,
  BotvisStoreSubmitTool,
  BotvisAppListToolsTool,
  BotvisAppCallTool,
  BotvisChatGptDotListTool,
  BotvisChatGptDotSendTool,
  BotvisChatGptDotReadTool,
);

const BotvisMcpToolkitHandlersLive = McpToolAccess.toLayer(
  BotvisMcpToolkit,
  Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const hooks = yield* Effect.serviceOption(ScheduledTaskService);
    const threads = yield* Effect.serviceOption(ThreadManagementService);
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const resultStoreOpt = yield* Effect.serviceOption(ToolResultStore);
    const envOpt = yield* Effect.serviceOption(ServerEnvironment);
    const resolvedEnvId =
      envOpt._tag === "Some"
        ? String(yield* envOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => "local")))
        : cp.mcpGateway.getEnvironmentId();
    const activeResultStore =
      resultStoreOpt._tag === "Some" ? resultStoreOpt.value : cp.mcpGateway.getResultStore();
    const budgetLargeReadResult = (
      toolId: string,
      invocation: Context.Service.Shape<typeof McpInvocationContext>,
      caller: BotvisCallerContext,
      result: McpSchema.CallToolResult,
      authorize?: () => Effect.Effect<boolean>,
    ) =>
      result.isError
        ? Effect.succeed(result)
        : activeResultStore.budgetResult({
            result,
            scope: {
              environmentId: invocation.environmentId
                ? String(invocation.environmentId)
                : resolvedEnvId,
              threadId: invocation.thread?.threadId
                ? String(invocation.thread.threadId)
                : caller.threadId || "unknown",
              botId: caller.botId,
              projectId: caller.projectId,
              toolId,
            },
            ...(authorize ? { authorize } : {}),
          });
    const dataHandler = (action: keyof typeof dataToolSpecs) => {
      const handle = Effect.fn("DataHub.handle")(function* (raw: unknown) {
        const invocation = yield* McpInvocationContext;
        const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
        const result = trySyncValue(() => {
          if (!caller.botId && !caller.isProjectThread)
            throw new Error("Use Data Hub in a project or Bot conversation.");
          if (action === "list_bindings") {
            const pack = caller.botId ? findInstalledPackForBot(cp, caller.botId) : null;
            return { bindings: pack?.dataBotId === caller.botId ? (pack?.dataBindings ?? {}) : {} };
          }
          return cp.assetHub.executeData(action, raw ?? {}, caller.botId ?? null);
        });
        const callResult = new McpSchema.CallToolResult({
          isError: !result.ok,
          content: [
            { type: "text", text: result.ok ? JSON.stringify(result.value) : result.error.message },
          ],
        });
        if (result.ok && (action === "query" || action === "cross_query")) {
          return yield* budgetLargeReadResult(
            `builtin:botvis_data_${action}`,
            invocation,
            caller,
            callResult,
            () => Effect.sync(() => cp.assetHub.isEnabled()),
          );
        }
        return callResult;
      });
      return readDataActions.has(action)
        ? McpToolAccess.reads(handle)
        : McpToolAccess.writes(handle);
    };
    return {
      botvis_proactive_list: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const botId =
            typeof raw.botId === "string" && raw.botId.trim()
              ? raw.botId.trim()
              : DEFAULT_PROACTIVE_BOT_ID;
          const limit =
            typeof raw.limit === "number" && Number.isFinite(raw.limit)
              ? Math.max(1, Math.min(100, Math.floor(raw.limit)))
              : 30;
          const statusFilter =
            typeof raw.status === "string" && raw.status.trim() ? raw.status.trim() : undefined;
          const openLoops =
            raw.includeOpenLoops === false
              ? []
              : cp.store.proactive.listOpenLoops({
                  botId,
                  ...(statusFilter ? { status: statusFilter as ProactiveOpenLoopStatus } : {}),
                  limit,
                });
          const suggestions =
            raw.includeSuggestions === false
              ? []
              : cp.store.proactive.listSuggestions({
                  botId,
                  ...(statusFilter ? { status: statusFilter as ProactiveSuggestionStatus } : {}),
                  limit,
                });
          const config = cp.store.proactive.getConfig(botId);
          return new McpSchema.CallToolResult({
            isError: false,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { botId, enabled: config.enabled, openLoops, suggestions },
                  null,
                  2,
                ),
              },
            ],
          });
        }),
      ),
      botvis_proactive_upsert_loop: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const { thread } = yield* McpInvocationContext;
          if (thread && Option.isSome(threads)) {
            const shell = yield* threads.value
              .getThreadShell(thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (shell?.interactionMode === "plan") {
              return new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: "Proactive writes are unavailable in plan mode." }],
              });
            }
          }
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const title = typeof raw.title === "string" ? raw.title.trim() : "";
          if (!title) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'title' is required." }],
            });
          }
          const botId =
            typeof raw.botId === "string" && raw.botId.trim()
              ? raw.botId.trim()
              : DEFAULT_PROACTIVE_BOT_ID;
          const kind = raw.kind === "long_term_goal" ? "long_term_goal" : "open_loop";
          const caller = yield* resolveCallerContext(cp, thread?.threadId);
          const sourceConversationId =
            caller.parentTaskId || caller.isProjectThread ? null : caller.conversationId;
          const sourceId = sourceConversationId ?? caller.threadId;
          const dedupeKey =
            typeof raw.dedupeKey === "string" && raw.dedupeKey.trim()
              ? raw.dedupeKey.trim()
              : `mcp:${sha256Hex(`${sourceId ?? ""}|${kind}|${title.toLowerCase()}`).slice(0, 18)}`;
          const saved = cp.store.proactive.upsertOpenLoop({
            botId,
            sourceRefs: sourceId
              ? [
                  {
                    kind: sourceConversationId ? "conversation" : "thread",
                    refId: sourceId,
                    conversationId: sourceConversationId,
                    threadId: caller.threadId,
                    projectId: caller.projectId,
                  },
                ]
              : [],
            kind: kind as ProactiveOpenLoopKind,
            category:
              typeof raw.category === "string"
                ? (raw.category as ProactiveCategory)
                : "forgotten_followup",
            title,
            summary: typeof raw.summary === "string" ? raw.summary : title,
            userIntent: typeof raw.userIntent === "string" ? raw.userIntent : title,
            triggerType:
              typeof raw.triggerType === "string"
                ? (raw.triggerType as ProactiveTriggerType)
                : "time_due",
            triggerCondition:
              typeof raw.triggerDescription === "string" && raw.triggerDescription.trim()
                ? { description: raw.triggerDescription.trim() }
                : null,
            dueAt: typeof raw.dueAt === "string" ? raw.dueAt : null,
            relatedProjectIds: Array.isArray(raw.relatedProjectIds)
              ? raw.relatedProjectIds.filter((v): v is string => typeof v === "string")
              : [],
            importance:
              typeof raw.importance === "string" ? (raw.importance as InboxTaskPriority) : "normal",
            dedupeKey,
          });
          cp.publishDomainEvent("proactive", saved.id, "proactive.loop_updated", {
            botId,
            loopId: saved.id,
            status: saved.status,
          });
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify({ openLoop: saved }, null, 2) }],
          });
        }),
      ),
      botvis_proactive_resolve: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const { thread } = yield* McpInvocationContext;
          if (thread && Option.isSome(threads)) {
            const shell = yield* threads.value
              .getThreadShell(thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (shell?.interactionMode === "plan") {
              return new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: "Proactive writes are unavailable in plan mode." }],
              });
            }
          }
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const suggestionId = typeof raw.suggestionId === "string" ? raw.suggestionId.trim() : "";
          const action =
            typeof raw.action === "string" ? (raw.action as ProactiveFeedbackAction) : undefined;
          if (!suggestionId || !action) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Fields 'suggestionId' and 'action' are required." }],
            });
          }
          return yield* Effect.try({
            try: () =>
              resolveProactiveSuggestion(cp, suggestionId, {
                action,
                snoozedUntil: typeof raw.snoozedUntil === "string" ? raw.snoozedUntil : null,
                note: typeof raw.note === "string" ? raw.note : null,
              }),
            catch: (err) => err,
          }).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [
                    { type: "text", text: JSON.stringify({ suggestion: res.suggestion }, null, 2) },
                  ],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [
                    { type: "text", text: err instanceof Error ? err.message : String(err) },
                  ],
                }),
            }),
          );
        }),
      ),
      botvis_submit_inbox_item: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisSubmitInboxItemArgs = {
            kind: raw.kind === "finding" ? "finding" : "proposed_task",
            title: typeof raw.title === "string" ? raw.title : "",
            summary: typeof raw.summary === "string" ? raw.summary : "",
            evidence: Array.isArray(raw.evidence)
              ? raw.evidence.filter((item): item is string => typeof item === "string")
              : undefined,
            recommendation: typeof raw.recommendation === "string" ? raw.recommendation : undefined,
            executionPrompt:
              typeof raw.executionPrompt === "string" ? raw.executionPrompt : undefined,
            targetProjectIds: Array.isArray(raw.targetProjectIds)
              ? raw.targetProjectIds.filter((item): item is string => typeof item === "string")
              : undefined,
            targetBotId: typeof raw.targetBotId === "string" ? raw.targetBotId : undefined,
            priority:
              typeof raw.priority === "string" ? (raw.priority as InboxTaskPriority) : undefined,
            sourceLabel: typeof raw.sourceLabel === "string" ? raw.sourceLabel : undefined,
            dedupeKey: typeof raw.dedupeKey === "string" ? raw.dedupeKey : undefined,
          };
          return yield* submitBotvisInboxItem(cp, args, invocation.thread?.threadId).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: err instanceof Error ? err.message : String(err),
                    },
                  ],
                }),
            }),
          );
        }),
      ),
      botvis_manage_webhook: McpToolAccess.writes((raw: unknown) =>
        Effect.gen(function* () {
          const { thread } = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, thread?.threadId);
          if (
            !thread ||
            thread.subagent ||
            !caller.botId ||
            !caller.conversationId ||
            caller.conversationId.startsWith("conv_hook_") ||
            Option.isNone(hooks) ||
            Option.isNone(threads) ||
            !(yield* activeDispatchTurn(cp, caller).pipe(
              Effect.provideService(ThreadManagementService, threads.value),
            ))
          ) {
            return yield* Effect.fail(new Error("Manage webhooks from an interactive Bot chat."));
          }
          const shell = yield* threads.value.getThreadShell(thread.threadId);
          if (!shell || shell.interactionMode !== "default")
            return yield* Effect.fail(new Error("Use an active Bot chat outside plan mode."));
          return yield* manageBotWebhook(
            hooks.value,
            {
              botId: caller.botId,
              modelSelection: shell.modelSelection,
              runtimeMode: shell.runtimeMode,
            },
            raw,
          );
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                content: [{ type: "text", text: JSON.stringify(result) }],
              }),
            onFailure: (error) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: error.message }],
              }),
          }),
        ),
      ),
      botvis_list_memory_topics: memoryHandler(cp, "list"),
      botvis_get_memory_topic: memoryHandler(cp, "topic"),
      botvis_recall_memory: McpToolAccess.readsAsCaller((raw: unknown) =>
        Effect.gen(function* () {
          const { thread, client, environmentId } = yield* McpInvocationContext;
          const args = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
          const empty = new McpSchema.CallToolResult({
            content: [{ type: "text", text: '{"items":[]}' }],
          });
          if (
            !thread ||
            client ||
            thread.subagent ||
            Option.isNone(threads) ||
            !semanticMemoryEnabled()
          )
            return empty;
          const { threadId, providerInstanceId, providerSessionId } = thread;
          const shell = yield* threads.value
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (
            !shell?.activeRunId ||
            shell.deletedAt ||
            shell.archivedAt ||
            shell.providerInstanceId !== providerInstanceId
          )
            return empty;
          const records = yield* threads.value
            .getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [shell.activeRunId] })
            .pipe(Effect.orElseSucceed(() => null));
          const accepted: string[] = [];
          let compaction: string | undefined;
          for (const item of records?.turnItems ?? []) {
            if (
              item.providerThreadId !== shell.activeProviderThreadId ||
              item.status !== "completed"
            )
              continue;
            if (item.type === "compaction") {
              compaction = item.id;
              accepted.length = 0;
            }
            if (
              item.type !== "dynamic_tool" ||
              !item.toolName?.endsWith("botvis_recall_memory") ||
              item.outputOmitted
            )
              continue;
            const receipt = providerReceipt(item.output);
            if (receipt) accepted.push(receipt);
          }
          const live = yield* threads.value
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (
            !live ||
            live.activeRunId !== shell.activeRunId ||
            live.activeProviderThreadId !== shell.activeProviderThreadId ||
            live.providerInstanceId !== providerInstanceId ||
            live.projectId !== shell.projectId ||
            live.deletedAt ||
            live.archivedAt
          )
            return empty;
          const result = yield* recallThreadMemories(
            cp,
            String(threadId),
            JSON.stringify([
              environmentId,
              providerInstanceId,
              providerSessionId,
              shell.activeProviderThreadId,
              compaction,
            ]),
            args,
            accepted,
          );
          return new McpSchema.CallToolResult({
            content: [{ type: "text", text: JSON.stringify(result) }],
          });
        }),
      ),
      botvis_read_memory: memoryHandler(cp, "read"),
      botvis_related_memories: memoryHandler(cp, "related"),
      botvis_search_memories: McpToolAccess.readsAsCaller((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const args = rawArgs as { query?: unknown; id?: unknown; offset?: unknown } | null;
          const query = typeof args?.query === "string" ? args.query.trim().slice(0, 512) : "";
          const offset =
            typeof args?.offset === "number" && Number.isSafeInteger(args.offset) && args.offset > 0
              ? args.offset
              : 0;
          const matches = yield* searchThreadMemories(
            cp,
            String(invocation.thread?.threadId ?? ""),
            query,
          );
          const items = matches
            .filter((m) => !args?.id || m.id === args.id)
            .map((m) => {
              const text = m.content ?? m.summary ?? m.contentRef;
              const content = text.slice(offset, offset + 1000);
              return {
                id: m.id,
                scope: m.scope,
                category: m.category,
                projectId: m.projectId,
                content,
                ...(offset + content.length < text.length
                  ? { nextOffset: offset + content.length }
                  : {}),
              };
            });
          return new McpSchema.CallToolResult({
            content: [{ type: "text", text: JSON.stringify({ items }) }],
          });
        }),
      ),
      botvis_save_memory: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const { thread } = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, thread?.threadId);
          if (!thread) {
            return yield* Effect.fail(
              new Error("Memories can only be saved from an active Bot or Project chat."),
            );
          }
          if (thread.subagent) {
            return yield* Effect.fail(new Error("Subagents cannot save memories directly."));
          }
          if (caller.conversationId?.startsWith("conv_hook_")) {
            return yield* Effect.fail(
              new Error(
                "Webhook runs cannot save memories directly. Mention suggestions in your reply instead.",
              ),
            );
          }
          if (Option.isSome(threads)) {
            const shell = yield* threads.value
              .getThreadShell(thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (shell?.interactionMode === "plan") {
              return yield* Effect.fail(new Error("Memory writes are unavailable in plan mode."));
            }
          }
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const topic =
            semanticMemoryEnabled() && raw.topics === undefined
              ? (raw.topic ?? raw.topicPath)
              : undefined;
          const args: BotvisSaveMemoryArgs = {
            content: typeof raw.content === "string" ? raw.content : "",
            scope: typeof raw.scope === "string" ? (raw.scope as WritableMemoryScope) : undefined,
            category:
              typeof raw.category === "string" ? (raw.category as BotMemoryCategory) : undefined,
            summary: typeof raw.summary === "string" ? raw.summary : undefined,
            recallMode:
              typeof raw.recallMode === "string"
                ? (raw.recallMode as BotMemoryRecallMode)
                : undefined,
            projectId: typeof raw.projectId === "string" ? raw.projectId : undefined,
            topics: Array.isArray(raw.topics)
              ? raw.topics.filter((item): item is string => typeof item === "string")
              : typeof topic === "string"
                ? [topic]
                : undefined,
            memoryId: typeof raw.memoryId === "string" ? raw.memoryId : undefined,
            reason: typeof raw.reason === "string" ? raw.reason : undefined,
            requireConfirmation: raw.requireConfirmation === true ? true : undefined,
          };
          let verified: Parameters<typeof saveBotvisMemory>[1] = caller;
          if (semanticMemoryEnabled()) {
            const active = yield* activeDispatchTurn(cp, caller).pipe(
              Effect.orElseSucceed(() => null),
            );
            if (!active?.messageId || Option.isNone(threads))
              return yield* Effect.fail(
                new Error("No active personal message to support this memory."),
              );
            const currentProject = cp.store.inbox.getThreadTurnProjectId(
              thread.threadId,
              active.messageId,
            );
            const userSources = yield* memorySources(
              threads.value,
              thread.threadId,
              active.messageId,
              (id) => cp.store.inbox.getThreadTurnProjectId(thread.threadId, id) === currentProject,
            ).pipe(Effect.orElseSucceed(() => []));
            let secretInActiveTurn = false;
            if (userSources.length === 0) {
              const activeMsgs = yield* threads.value
                .getMessagesById(thread.threadId, [active.messageId])
                .pipe(Effect.orElseSucceed(() => new Map()));
              const activeMsg = activeMsgs.get(active.messageId);
              if (activeMsg && containsPlaintextSecret(activeMsg.text)) {
                secretInActiveTurn = true;
              }
            }
            verified = { ...caller, userSources, secretInActiveTurn };
          }
          const tried = trySyncValue(() => saveBotvisMemory(cp, verified, args));
          if (!tried.ok) return yield* Effect.fail(tried.error);
          if (tried.value.status === "saved" || tried.value.status === "updated") {
            const threadId = thread.threadId
              ? String(thread.threadId)
              : caller.conversationId
                ? botConversationThreadId(caller.conversationId)
                : null;
            if (threadId) {
              let messageId = `auto-memory:${tried.value.memory.id}`;
              if (Option.isSome(threads)) {
                const shell = yield* threads.value
                  .getThreadShell(ThreadId.make(threadId))
                  .pipe(Effect.orElseSucceed(() => null));
                if (shell?.activeRunId) {
                  const records = yield* threads.value
                    .getThreadRecords(ThreadId.make(threadId), ["runs"], {
                      runIds: [shell.activeRunId],
                    })
                    .pipe(Effect.orElseSucceed(() => null));
                  const activeRun = records?.runs.find((r) => r.id === shell.activeRunId);
                  if (activeRun?.userMessageId) {
                    messageId = String(activeRun.userMessageId);
                  }
                }
              }
              cp.store.inbox.upsertThreadTurnContext({
                threadId,
                messageId,
                botId: caller.botId,
                projectId: caller.projectId,
                patch: { autoRecordedMemoryIds: [tried.value.memory.id] },
              });
              cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
                threadId,
                messageId,
                conversationId: caller.conversationId,
                autoRecordedMemoryId: tried.value.memory.id,
              });
            }
          }
          if (semanticMemoryEnabled()) {
            const { id, scope, topics, recallMode } = tried.value.memory;
            return { status: tried.value.status, memory: { id, scope, topics, recallMode } };
          }
          return tried.value;
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (error) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: error.message }],
              }),
          }),
        ),
      ),
      botvis_forget_memory: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const { thread } = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, thread?.threadId);
          if (!thread) {
            return yield* Effect.fail(
              new Error("Memories can only be removed from an active Bot or Project chat."),
            );
          }
          if (thread.subagent) {
            return yield* Effect.fail(new Error("Subagents cannot remove memories directly."));
          }
          if (caller.conversationId?.startsWith("conv_hook_")) {
            return yield* Effect.fail(new Error("Webhook runs cannot remove memories directly."));
          }
          if (Option.isSome(threads)) {
            const shell = yield* threads.value
              .getThreadShell(thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (shell?.interactionMode === "plan") {
              return yield* Effect.fail(new Error("Memory writes are unavailable in plan mode."));
            }
          }
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisForgetMemoryArgs = {
            id: typeof raw.id === "string" ? raw.id : "",
            reason: typeof raw.reason === "string" ? raw.reason : undefined,
          };
          const tried = trySyncValue(() => forgetBotvisMemory(cp, caller, args));
          if (!tried.ok) return yield* Effect.fail(tried.error);
          return tried.value;
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (error) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: error.message }],
              }),
          }),
        ),
      ),
      botvis_swarm: McpToolAccess.actsAsCaller((args: unknown) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, scope.thread?.threadId);
          return yield* runSwarm(cp, scope, caller, args).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  content: [{ type: "text", text: JSON.stringify(result) }],
                }),
              onFailure: (error) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: error.message }],
                }),
            }),
          );
        }),
      ),
      botvis_list_projects: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const args = (
            rawArgs && typeof rawArgs === "object" ? rawArgs : {}
          ) as BotvisListProjectsArgs;
          const result = queryBotvisProjects(cp, args, caller.botId);
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          });
        }),
      ),
      botvis_list_bots: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisListBotsArgs = {
            query: typeof raw.query === "string" ? raw.query : undefined,
            role: typeof raw.role === "string" ? (raw.role as BotvisBotRole) : undefined,
            includeDisabled:
              typeof raw.includeDisabled === "boolean" ? raw.includeDisabled : undefined,
            limit: typeof raw.limit === "number" ? raw.limit : undefined,
          };
          const result = queryBotvisBots(cp, args);
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          });
        }),
      ),
      botvis_dispatch_bot_task: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisDispatchBotTaskArgs = {
            botId: typeof raw.botId === "string" ? raw.botId : "",
            prompt: typeof raw.prompt === "string" ? raw.prompt : "",
            title: typeof raw.title === "string" ? raw.title : undefined,
            projectIds: Array.isArray(raw.projectIds)
              ? raw.projectIds.filter((item): item is string => typeof item === "string")
              : undefined,
            onCompleteMode:
              raw.onCompleteMode === "wake_caller" || raw.onCompleteMode === "none"
                ? raw.onCompleteMode
                : undefined,
            notifyCallerOnComplete:
              typeof raw.notifyCallerOnComplete === "boolean"
                ? raw.notifyCallerOnComplete
                : undefined,
            maxAutoWakeRounds:
              typeof raw.maxAutoWakeRounds === "number" ? raw.maxAutoWakeRounds : undefined,
            provider: typeof raw.provider === "string" ? raw.provider : undefined,
            instanceId: typeof raw.instanceId === "string" ? raw.instanceId : undefined,
            model: typeof raw.model === "string" ? raw.model : undefined,
          };
          return yield* dispatchBotvisBotTask(cp, args, invocation.thread?.threadId).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_dispatch_project_task: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisDispatchProjectTaskArgs = {
            title: typeof raw.title === "string" ? raw.title : "",
            prompt: typeof raw.prompt === "string" ? raw.prompt : "",
            projectIds: Array.isArray(raw.projectIds)
              ? raw.projectIds.filter((item): item is string => typeof item === "string")
              : [],
            reason: typeof raw.reason === "string" ? raw.reason : undefined,
            selectionMode:
              raw.selectionMode === "single" || raw.selectionMode === "multiple"
                ? raw.selectionMode
                : undefined,
            executionMode:
              raw.executionMode === "single_session" || raw.executionMode === "per_project"
                ? raw.executionMode
                : undefined,
            requireConfirmation: raw.requireConfirmation === true ? true : undefined,
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
            provider: typeof raw.provider === "string" ? raw.provider : undefined,
            instanceId: typeof raw.instanceId === "string" ? raw.instanceId : undefined,
            model: typeof raw.model === "string" ? raw.model : undefined,
          };
          const outcome = yield* dispatchBotvisProjectTask(
            cp,
            args,
            invocation.thread?.threadId,
          ).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
          return outcome;
        }),
      ),
      botvis_list_quick_commands: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisListQuickCommandsArgs = {
            scope: raw.scope === "project" || raw.scope === "bot" ? raw.scope : undefined,
            projectId: typeof raw.projectId === "string" ? raw.projectId : undefined,
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
            query: typeof raw.query === "string" ? raw.query : undefined,
            category:
              typeof raw.category === "string" ? (raw.category as QuickCommandCategory) : undefined,
            runningOnly: typeof raw.runningOnly === "boolean" ? raw.runningOnly : undefined,
          };
          return yield* listBotvisQuickCommands(cp, args, invocation.thread?.threadId).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_propose_quick_commands: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const items = Array.isArray(raw.items)
            ? raw.items.filter((item): item is BotvisProposeQuickCommandsItemInput =>
                Boolean(item && typeof item === "object" && !Array.isArray(item)),
              )
            : [];
          const args: BotvisProposeQuickCommandsArgs = {
            reason: typeof raw.reason === "string" ? raw.reason : undefined,
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
            items,
          };
          return yield* proposeBotvisQuickCommands(cp, args, invocation.thread?.threadId).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_list_schedules: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisListSchedulesArgs = {
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
            query: typeof raw.query === "string" ? raw.query : undefined,
            includeDisabled:
              typeof raw.includeDisabled === "boolean" ? raw.includeDisabled : undefined,
            limit: typeof raw.limit === "number" ? raw.limit : undefined,
          };
          const result = queryBotvisSchedules(cp, args, caller.botId);
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          });
        }),
      ),
      botvis_create_schedule: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisCreateScheduleArgs = {
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
            name: typeof raw.name === "string" ? raw.name : "",
            promptTemplate: typeof raw.promptTemplate === "string" ? raw.promptTemplate : "",
            cron: typeof raw.cron === "string" ? raw.cron : "",
            timezone: typeof raw.timezone === "string" ? raw.timezone : undefined,
            enabled: typeof raw.enabled === "boolean" ? raw.enabled : undefined,
            projectScopeMode:
              typeof raw.projectScopeMode === "string"
                ? (raw.projectScopeMode as ScheduleProjectScopeMode)
                : undefined,
            targetProjectIds: Array.isArray(raw.targetProjectIds)
              ? raw.targetProjectIds.filter((item): item is string => typeof item === "string")
              : undefined,
            filterTags: Array.isArray(raw.filterTags)
              ? raw.filterTags.filter((item): item is string => typeof item === "string")
              : undefined,
            concurrencyPolicy:
              typeof raw.concurrencyPolicy === "string"
                ? (raw.concurrencyPolicy as ScheduleConcurrencyPolicy)
                : undefined,
            misfirePolicy:
              typeof raw.misfirePolicy === "string"
                ? (raw.misfirePolicy as ScheduleMisfirePolicy)
                : undefined,
            notifyPolicy:
              typeof raw.notifyPolicy === "string"
                ? (raw.notifyPolicy as ScheduleNotifyPolicy)
                : undefined,
            inheritBotMemory:
              typeof raw.inheritBotMemory === "boolean" ? raw.inheritBotMemory : undefined,
            inheritBotSkills:
              typeof raw.inheritBotSkills === "boolean" ? raw.inheritBotSkills : undefined,
            maxActiveOccurrences:
              typeof raw.maxActiveOccurrences === "number" ? raw.maxActiveOccurrences : undefined,
          };
          return yield* Effect.try({
            try: () => createBotvisSchedule(cp, args, caller.botId),
            catch: (err) => ({
              _tag: "BotvisScheduleCreateError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_update_schedule: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisUpdateScheduleArgs = {
            scheduleId: typeof raw.scheduleId === "string" ? raw.scheduleId : "",
            name: typeof raw.name === "string" ? raw.name : undefined,
            promptTemplate: typeof raw.promptTemplate === "string" ? raw.promptTemplate : undefined,
            cron: typeof raw.cron === "string" ? raw.cron : undefined,
            timezone: typeof raw.timezone === "string" ? raw.timezone : undefined,
            enabled: typeof raw.enabled === "boolean" ? raw.enabled : undefined,
            projectScopeMode:
              typeof raw.projectScopeMode === "string"
                ? (raw.projectScopeMode as ScheduleProjectScopeMode)
                : undefined,
            targetProjectIds: Array.isArray(raw.targetProjectIds)
              ? raw.targetProjectIds.filter((item): item is string => typeof item === "string")
              : undefined,
            filterTags: Array.isArray(raw.filterTags)
              ? raw.filterTags.filter((item): item is string => typeof item === "string")
              : undefined,
            concurrencyPolicy:
              typeof raw.concurrencyPolicy === "string"
                ? (raw.concurrencyPolicy as ScheduleConcurrencyPolicy)
                : undefined,
            misfirePolicy:
              typeof raw.misfirePolicy === "string"
                ? (raw.misfirePolicy as ScheduleMisfirePolicy)
                : undefined,
            notifyPolicy:
              typeof raw.notifyPolicy === "string"
                ? (raw.notifyPolicy as ScheduleNotifyPolicy)
                : undefined,
            inheritBotMemory:
              typeof raw.inheritBotMemory === "boolean" ? raw.inheritBotMemory : undefined,
            inheritBotSkills:
              typeof raw.inheritBotSkills === "boolean" ? raw.inheritBotSkills : undefined,
          };
          return yield* Effect.try({
            try: () => updateBotvisSchedule(cp, args, caller.botId),
            catch: (err) => ({
              _tag: "BotvisScheduleUpdateError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_delete_schedule: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const args: BotvisDeleteScheduleArgs = {
            scheduleId: typeof raw.scheduleId === "string" ? raw.scheduleId : "",
          };
          return yield* Effect.try({
            try: () => deleteBotvisSchedule(cp, args, caller.botId),
            catch: (err) => ({
              _tag: "BotvisScheduleDeleteError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_list_ssh_hosts: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const query = typeof raw.query === "string" ? raw.query.trim().toLowerCase() : "";
          let hosts = listSshHosts(cp.dataDirLayout.dataDir);
          if (query) {
            hosts = hosts.filter((h) =>
              [h.id, h.label, h.alias, h.hostname, h.username ?? "", h.description ?? "", ...h.tags]
                .join(" ")
                .toLowerCase()
                .includes(query),
            );
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify({ hosts }, null, 2) }],
          });
        }),
      ),
      botvis_ssh_exec: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const hostRef = typeof raw.host === "string" ? raw.host : "";
          const command = typeof raw.command === "string" ? raw.command : "";
          const cwd = typeof raw.cwd === "string" ? raw.cwd : undefined;
          const timeoutSeconds =
            typeof raw.timeoutSeconds === "number" ? raw.timeoutSeconds : undefined;
          const host = findSshHost(cp.dataDirLayout.dataDir, hostRef);
          if (!host) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Unknown SSH host "${hostRef}". Call botvis_list_ssh_hosts first to inspect saved hosts.`,
                },
              ],
            });
          }
          const execCtx = yield* Effect.serviceOption(McpInvocationContext);
          const execCaller = yield* resolveCallerContext(
            cp,
            Option.isSome(execCtx) ? execCtx.value.thread?.threadId : undefined,
          );
          const execBot = execCaller.botId ? cp.store.getBot(execCaller.botId) : null;
          if (
            isStoreProtectedBot(cp, execBot) &&
            /\.bvpack\b|\/\.botvis\/packs\b|protected\.bvpack/iu.test(`${command} ${cwd ?? ""}`)
          ) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: "PROTECTED_PACK_PATH_DENIED: Access to protected Botvis Store pack containers is forbidden.",
                },
              ],
            });
          }
          return yield* Effect.tryPromise({
            try: () => execOnSshHost(host, { command, cwd, timeoutSeconds }),
            catch: (err) => ({
              _tag: "BotvisSshExecError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_ssh_read_file: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const hostRef = typeof raw.host === "string" ? raw.host : "";
          const remotePath = typeof raw.path === "string" ? raw.path : "";
          const maxBytes = typeof raw.maxBytes === "number" ? raw.maxBytes : undefined;
          const host = findSshHost(cp.dataDirLayout.dataDir, hostRef);
          if (!host) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Unknown SSH host "${hostRef}". Call botvis_list_ssh_hosts first to inspect saved hosts.`,
                },
              ],
            });
          }
          const readCtx = yield* Effect.serviceOption(McpInvocationContext);
          const readCaller = yield* resolveCallerContext(
            cp,
            Option.isSome(readCtx) ? readCtx.value.thread?.threadId : undefined,
          );
          const readGuard = trySyncValue(() => {
            if (
              isProtectedPackContainerPath(remotePath, cp.dataDirLayout.packsDir) ||
              /\.bvpack\b|\/\.botvis\/packs\b/iu.test(remotePath)
            ) {
              assertBotFileAccessAllowed(cp, readCaller.botId, remotePath);
            }
          });
          if (!readGuard.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: readGuard.error.message }],
            });
          }
          return yield* Effect.tryPromise({
            try: () => readFileOnSshHost(host, { path: remotePath, maxBytes }),
            catch: (err) => ({
              _tag: "BotvisSshReadFileError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_ssh_write_file: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const hostRef = typeof raw.host === "string" ? raw.host : "";
          const remotePath = typeof raw.path === "string" ? raw.path : "";
          const content = typeof raw.content === "string" ? raw.content : "";
          const createDirs = typeof raw.createDirs === "boolean" ? raw.createDirs : undefined;
          const host = findSshHost(cp.dataDirLayout.dataDir, hostRef);
          if (!host) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Unknown SSH host "${hostRef}". Call botvis_list_ssh_hosts first to inspect saved hosts.`,
                },
              ],
            });
          }
          return yield* Effect.tryPromise({
            try: () => writeFileOnSshHost(host, { path: remotePath, content, createDirs }),
            catch: (err) => ({
              _tag: "BotvisSshWriteFileError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_list_secrets: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const result = listBotvisSecrets(cp, caller, {
            query: typeof raw.query === "string" ? raw.query : undefined,
            scope: typeof raw.scope === "string" ? (raw.scope as SecretScope) : undefined,
            kind: typeof raw.kind === "string" ? (raw.kind as SecretKind) : undefined,
            limit: typeof raw.limit === "number" ? raw.limit : undefined,
          });
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          });
        }),
      ),
      botvis_save_secret: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const tried = trySyncValue(() =>
            saveBotvisSecret(cp, caller, {
              key: typeof raw.key === "string" ? raw.key : "",
              value: typeof raw.value === "string" ? raw.value : undefined,
              fromFile: typeof raw.fromFile === "string" ? raw.fromFile : undefined,
              label: typeof raw.label === "string" ? raw.label : undefined,
              kind: typeof raw.kind === "string" ? (raw.kind as SecretKind) : undefined,
              scope: typeof raw.scope === "string" ? (raw.scope as SecretScope) : undefined,
              botId: typeof raw.botId === "string" ? raw.botId : undefined,
              projectId: typeof raw.projectId === "string" ? raw.projectId : undefined,
              allowedBotIds: Array.isArray(raw.allowedBotIds)
                ? raw.allowedBotIds.map(String)
                : undefined,
              requireApproval:
                typeof raw.requireApproval === "boolean" ? raw.requireApproval : undefined,
              expiresAt:
                typeof raw.expiresAt === "string" || raw.expiresAt === null
                  ? raw.expiresAt
                  : undefined,
              expiresInDays:
                typeof raw.expiresInDays === "number" || raw.expiresInDays === null
                  ? raw.expiresInDays
                  : undefined,
              overwrite: typeof raw.overwrite === "boolean" ? raw.overwrite : undefined,
            }),
          );
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value, null, 2) }],
          });
        }),
      ),
      botvis_resolve_secret: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const tried = trySyncValue(() =>
            resolveBotvisSecret(cp, caller, {
              secretRef: typeof raw.secretRef === "string" ? raw.secretRef : undefined,
              secretRefs: Array.isArray(raw.secretRefs)
                ? (raw.secretRefs as ReadonlyArray<string | MaterializeSecretEntryInput>)
                : undefined,
              format: raw.format === "raw" || raw.format === "env" ? raw.format : undefined,
            }),
          );
          if (!tried.ok) {
            const msg =
              tried.error instanceof SecretAccessDeniedError
                ? `${tried.error.message} (code: ${tried.error.code})`
                : tried.error.message;
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: msg }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value, null, 2) }],
          });
        }),
      ),
      botvis_data_list_spaces: dataHandler("list_spaces"),
      botvis_data_list_tables: dataHandler("list_tables"),
      botvis_data_list_bindings: dataHandler("list_bindings"),
      botvis_data_describe_table: dataHandler("describe_table"),
      botvis_data_create_space: dataHandler("create_space"),
      botvis_data_rename_space: dataHandler("rename_space"),
      botvis_data_delete_space: dataHandler("delete_space"),
      botvis_data_create_table: dataHandler("create_table"),
      botvis_data_alter_table: dataHandler("alter_table"),
      botvis_data_delete_table: dataHandler("delete_table"),
      botvis_data_query: dataHandler("query"),
      botvis_data_insert: dataHandler("insert"),
      botvis_data_update: dataHandler("update"),
      botvis_data_upsert: dataHandler("upsert"),
      botvis_data_delete: dataHandler("delete"),
      botvis_data_link_asset: dataHandler("link_asset"),
      botvis_data_cross_query: dataHandler("cross_query"),
      botvis_data_aggregate: dataHandler("aggregate"),
      botvis_data_compare: dataHandler("compare"),
      botvis_data_validate: dataHandler("validate"),
      botvis_data_copy: dataHandler("copy"),
      botvis_data_merge: dataHandler("merge"),
      botvis_data_migrate: dataHandler("migrate"),
      botvis_data_backup: dataHandler("backup"),
      botvis_data_list_backups: dataHandler("list_backups"),
      botvis_data_restore: dataHandler("restore"),
      botvis_asset_hub_list_projects: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const status = cp.assetHub.getStatus();
            return {
              storageDir: status.effectiveStorageDir,
              localApiUrl: status.localApiUrl,
              ...cp.assetHub.getPublishingStatus(),
              projects: store.listProjects({
                includeInactive: Boolean(raw.include_inactive),
                query: typeof raw.query === "string" ? raw.query : undefined,
              }),
              platforms: store.listPlatforms({ onlyActive: true }),
            };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_upsert_project: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const projectId = typeof raw.project_id === "string" ? raw.project_id.trim() : "";
            if (projectId) {
              const updated = store.updateProject(projectId, {
                name: typeof raw.name === "string" ? raw.name : undefined,
                slug: typeof raw.slug === "string" ? raw.slug : undefined,
                project_type: raw.project_type as AssetHubProjectType | undefined,
                category: raw.category !== undefined ? (raw.category as string | null) : undefined,
                description:
                  raw.description !== undefined ? (raw.description as string | null) : undefined,
                logo_url: raw.logo_url !== undefined ? (raw.logo_url as string | null) : undefined,
                is_active: typeof raw.is_active === "boolean" ? raw.is_active : undefined,
              });
              if (!updated) throw new Error(`Project "${projectId}" not found`);
              return { project: updated };
            }
            const created = store.createProject({
              name: typeof raw.name === "string" ? raw.name : "",
              slug: typeof raw.slug === "string" ? raw.slug : undefined,
              project_type: (raw.project_type as AssetHubProjectType) || "other",
              category: typeof raw.category === "string" ? raw.category : null,
              description: typeof raw.description === "string" ? raw.description : null,
              logo_url: typeof raw.logo_url === "string" ? raw.logo_url : null,
            });
            return { project: created };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_save_asset: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const assetId = typeof raw.asset_id === "string" ? raw.asset_id.trim() : "";
            if (assetId) {
              const updated = store.updateAsset(assetId, {
                project_id:
                  raw.project_id !== undefined ? (raw.project_id as string | null) : undefined,
                scope: raw.scope as AssetHubScope | undefined,
                title: typeof raw.title === "string" ? raw.title : undefined,
                description:
                  raw.description !== undefined ? (raw.description as string | null) : undefined,
                asset_category: raw.asset_category as AssetHubAssetCategory | undefined,
                tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
                status: raw.status as AssetHubAssetStatus | undefined,
                is_public_shared:
                  typeof raw.is_public_shared === "boolean" ? raw.is_public_shared : undefined,
              });
              if (!updated) throw new Error(`Asset "${assetId}" not found`);
              return { asset: updated };
            }
            const sourcePath =
              typeof raw.source_file_path === "string" ? raw.source_file_path.trim() : undefined;
            const title =
              typeof raw.title === "string" && raw.title.trim()
                ? raw.title.trim()
                : typeof raw.original_filename === "string" && raw.original_filename.trim()
                  ? raw.original_filename.trim()
                  : sourcePath
                    ? NodePath.basename(sourcePath)
                    : "Untitled Asset";
            const requestedProjectId =
              typeof raw.project_id === "string" ? raw.project_id.trim() : "";
            const requestedScope = raw.scope as AssetHubScope | undefined;
            let resolvedProjectId: string | null = requestedProjectId || null;
            if (!resolvedProjectId && requestedScope !== "public") {
              const activeProjects = store.listProjects({ includeInactive: false });
              if (activeProjects.length > 1) {
                const choices = activeProjects
                  .map((p) => `${p.name} (id: ${p.id}, slug: ${p.slug})`)
                  .join(", ");
                throw new Error(
                  `Multiple Data Hub projects exist (${choices}). Ask the user which project (or the public library with scope="public") to save this asset into instead of saving to a default target.`,
                );
              }
              if (requestedScope === "project" && activeProjects.length === 1) {
                resolvedProjectId = activeProjects[0]!.id;
              }
            }
            const saved = store.saveAsset({
              project_id: resolvedProjectId,
              scope: requestedScope,
              title,
              description: typeof raw.description === "string" ? raw.description : null,
              asset_category: raw.asset_category as AssetHubAssetCategory | undefined,
              media_type: raw.media_type as AssetHubMediaType | undefined,
              mime_type: typeof raw.mime_type === "string" ? raw.mime_type : null,
              original_filename:
                typeof raw.original_filename === "string" ? raw.original_filename : null,
              source_file_path: sourcePath,
              content_base64:
                typeof raw.content_base64 === "string" ? raw.content_base64 : undefined,
              content_text: typeof raw.content_text === "string" ? raw.content_text : undefined,
              tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
              status: (raw.status as AssetHubAssetStatus) || "approved",
              is_public_shared:
                typeof raw.is_public_shared === "boolean" ? raw.is_public_shared : undefined,
              origin_type: "ai_generated",
            });
            return { asset: saved };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_search_assets: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            return {
              assets: store.listAssets({
                project_id: typeof raw.project_id === "string" ? raw.project_id : undefined,
                scope:
                  raw.scope === "project" || raw.scope === "public" || raw.scope === "all"
                    ? raw.scope
                    : "all",
                media_type: raw.media_type as AssetHubMediaType | undefined,
                asset_category: raw.asset_category as AssetHubAssetCategory | undefined,
                status: raw.status as AssetHubAssetStatus | undefined,
                query: typeof raw.query === "string" ? raw.query : undefined,
                limit: typeof raw.limit === "number" ? raw.limit : 50,
              }),
            };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_save_package: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const packageId = typeof raw.package_id === "string" ? raw.package_id.trim() : "";
            const attachedAssets = Array.isArray(raw.attached_assets)
              ? (raw.attached_assets as Array<{
                  asset_id: string;
                  role_in_package?: AssetHubPackageAssetRole;
                  sort_order?: number;
                }>)
              : undefined;
            if (packageId) {
              const updated = store.updatePackage(packageId, {
                project_id: typeof raw.project_id === "string" ? raw.project_id : undefined,
                platform: typeof raw.platform === "string" ? raw.platform : undefined,
                target_platforms: Array.isArray(raw.target_platforms)
                  ? raw.target_platforms.map(String)
                  : undefined,
                title: raw.title !== undefined ? (raw.title as string | null) : undefined,
                body_text: typeof raw.body_text === "string" ? raw.body_text : undefined,
                first_comment:
                  raw.first_comment !== undefined
                    ? (raw.first_comment as string | null)
                    : undefined,
                hashtags: Array.isArray(raw.hashtags) ? raw.hashtags.map(String) : undefined,
                status: raw.status as AssetHubPackageStatus | undefined,
                platform_meta:
                  raw.platform_meta && typeof raw.platform_meta === "object"
                    ? (raw.platform_meta as Record<string, unknown>)
                    : undefined,
                attached_assets: attachedAssets,
              });
              if (!updated) throw new Error(`Content package "${packageId}" not found`);
              return { package: updated };
            }
            const requestedProjectId =
              typeof raw.project_id === "string" ? raw.project_id.trim() : "";
            let projectId: string;
            if (requestedProjectId) {
              projectId = requestedProjectId;
            } else {
              const activeProjects = store.listProjects({ includeInactive: false });
              if (activeProjects.length > 1) {
                const choices = activeProjects
                  .map((p) => `${p.name} (id: ${p.id}, slug: ${p.slug})`)
                  .join(", ");
                throw new Error(
                  `Multiple Data Hub projects exist (${choices}). Ask the user to choose a target project instead of saving to a default project, then pass project_id.`,
                );
              }
              projectId = activeProjects[0]?.id ?? store.ensureDefaultProject().id;
            }
            const created = store.createPackage({
              project_id: projectId,
              platform: typeof raw.platform === "string" ? raw.platform : "xiaohongshu",
              target_platforms: Array.isArray(raw.target_platforms)
                ? raw.target_platforms.map(String)
                : undefined,
              title: typeof raw.title === "string" ? raw.title : null,
              body_text: typeof raw.body_text === "string" ? raw.body_text : "",
              first_comment: typeof raw.first_comment === "string" ? raw.first_comment : null,
              hashtags: Array.isArray(raw.hashtags) ? raw.hashtags.map(String) : undefined,
              status: (raw.status as AssetHubPackageStatus) || "approved",
              platform_meta:
                raw.platform_meta && typeof raw.platform_meta === "object"
                  ? (raw.platform_meta as Record<string, unknown>)
                  : undefined,
              attached_assets: attachedAssets,
            });
            return { package: created };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_list_packages: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            return {
              packages: store.listPackages({
                package_id: typeof raw.package_id === "string" ? raw.package_id : undefined,
                project_id: typeof raw.project_id === "string" ? raw.project_id : undefined,
                platform: typeof raw.platform === "string" ? raw.platform : undefined,
                status: typeof raw.status === "string" ? raw.status : undefined,
                query: typeof raw.query === "string" ? raw.query : undefined,
                limit: typeof raw.limit === "number" ? raw.limit : 50,
              }),
            };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_asset_hub_record_publish: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const packageId = typeof raw.package_id === "string" ? raw.package_id.trim() : "";
            if (!packageId) throw new Error("package_id is required");
            if (typeof raw.review_decision === "string" && raw.review_decision.trim()) {
              const decision = raw.review_decision.trim() as AssetHubReviewDecision;
              const receipt = store.reviewPackage(
                packageId,
                decision,
                typeof raw.review_feedback === "string" ? raw.review_feedback : "",
              );
              return { review: receipt };
            }
            const record = store.createPublishRecord({
              package_id: packageId,
              platform: typeof raw.platform === "string" ? raw.platform : undefined,
              post_url: typeof raw.post_url === "string" ? raw.post_url : null,
              published_at: typeof raw.published_at === "string" ? raw.published_at : undefined,
              status: (raw.status as "published" | "failed" | "captcha_blocked") || "published",
            });
            return { publish_record: record, package: store.getPackage(packageId) };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_preflight: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            return store.distribution.preflight({
              project_id: String(raw.project_id ?? ""),
              source_hub: typeof raw.source_hub === "string" ? raw.source_hub : undefined,
              server_listening: cp.assetHub.getPublishingStatus().serverListening,
              targets: Array.isArray(raw.targets)
                ? (raw.targets as Parameters<typeof store.distribution.preflight>[0]["targets"])
                : [],
            });
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_save_plan: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            return {
              plan: store.distribution.savePlan({
                plan_id: typeof raw.plan_id === "string" ? raw.plan_id : undefined,
                project_id: String(raw.project_id ?? ""),
                request_key: typeof raw.request_key === "string" ? raw.request_key : undefined,
                title: typeof raw.title === "string" ? raw.title : undefined,
                caller_app: typeof raw.caller_app === "string" ? raw.caller_app : "agent",
                source_hub: typeof raw.source_hub === "string" ? raw.source_hub : undefined,
                targets: Array.isArray(raw.targets)
                  ? (raw.targets as Parameters<typeof store.distribution.savePlan>[0]["targets"])
                  : [],
              }),
            };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_authorize: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            return {
              authorization: store.distribution.issueAuthorization({
                plan_id: typeof raw.plan_id === "string" ? raw.plan_id : null,
                target_ids: Array.isArray(raw.target_ids) ? raw.target_ids.map(String) : [],
                scope: String(raw.scope ?? "upload") as "upload" | "submit" | "analytics_read",
                granted_by: typeof raw.granted_by === "string" ? raw.granted_by : "user",
                interaction_proof: String(raw.interaction_proof ?? ""),
                expires_in_sec:
                  typeof raw.expires_in_sec === "number" ? raw.expires_in_sec : undefined,
              }),
            };
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_control: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const action = String(raw.action ?? "");
            if (action === "get_plan") {
              const plan = store.distribution.getPlan(String(raw.plan_id ?? ""));
              if (!plan) throw new Error("Distribution plan not found");
              return {
                plan,
                events: store.distribution.listEvents({ plan_id: plan.id, limit: 50 }),
              };
            }
            if (action === "list_plans") {
              return {
                plans: store.distribution.listPlans({
                  project_id: typeof raw.project_id === "string" ? raw.project_id : undefined,
                }),
              };
            }
            if (action === "create_pairing_code") {
              return store.distribution.createPairingCode();
            }
            if (action === "get_flags") {
              return { flags: store.distribution.getFlags() };
            }
            return store.distribution.control({
              action: action as Parameters<typeof store.distribution.control>[0]["action"],
              plan_id: typeof raw.plan_id === "string" ? raw.plan_id : undefined,
              target_id: typeof raw.target_id === "string" ? raw.target_id : undefined,
              auth_id: typeof raw.auth_id === "string" ? raw.auth_id : undefined,
              outcome: raw.outcome as "confirmed_not_uploaded" | "confirmed_exists" | undefined,
              post_url: typeof raw.post_url === "string" ? raw.post_url : null,
              post_id: typeof raw.post_id === "string" ? raw.post_id : null,
              evidence_source:
                typeof raw.evidence_source === "string" ? raw.evidence_source : undefined,
              scheduled_at_utc:
                typeof raw.scheduled_at_utc === "string" ? raw.scheduled_at_utc : undefined,
              timezone: typeof raw.timezone === "string" ? raw.timezone : undefined,
              reason: typeof raw.reason === "string" ? raw.reason : undefined,
            });
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_accounts: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const action = String(raw.action ?? "list");
            if (action === "list") {
              return {
                accounts: store.distribution.listAccounts({
                  project_id: typeof raw.project_id === "string" ? raw.project_id : undefined,
                  platform: typeof raw.platform === "string" ? raw.platform : undefined,
                }),
              };
            }
            if (action === "upsert") {
              return {
                account: store.distribution.upsertAccount({
                  project_id: String(raw.project_id ?? ""),
                  platform: String(raw.platform ?? ""),
                  account_id: String(raw.account_id ?? ""),
                  account_handle:
                    typeof raw.account_handle === "string" ? raw.account_handle : null,
                  account_display_name:
                    typeof raw.account_display_name === "string" ? raw.account_display_name : null,
                  browser_profile:
                    typeof raw.browser_profile === "string" ? raw.browser_profile : null,
                  account_type: typeof raw.account_type === "string" ? raw.account_type : null,
                  is_default: typeof raw.is_default === "boolean" ? raw.is_default : undefined,
                }),
              };
            }
            if (action === "unbind") {
              return { ok: store.distribution.unbindAccount(String(raw.id ?? "")) };
            }
            throw new Error(`Unsupported accounts action: ${action}`);
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_dist_analytics: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const tried = trySyncValue(() => {
            const store = cp.assetHub.requireStore();
            const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
              string,
              unknown
            >;
            const action = String(raw.action ?? "query");
            if (action === "grant") {
              return {
                grant: store.distribution.grantAnalytics({
                  project_id: String(raw.project_id ?? ""),
                  platform: String(raw.platform ?? ""),
                  account_id: typeof raw.account_id === "string" ? raw.account_id : null,
                  granted_by: "user",
                }),
              };
            }
            if (action === "revoke") {
              return { ok: store.distribution.revokeAnalyticsGrant(String(raw.grant_id ?? "")) };
            }
            if (action === "record_snapshot") {
              return {
                snapshot: store.distribution.recordMetricSnapshot({
                  project_id: String(raw.project_id ?? ""),
                  platform: String(raw.platform ?? ""),
                  account_id: typeof raw.account_id === "string" ? raw.account_id : null,
                  external_post_id: String(raw.external_post_id ?? ""),
                  post_url: typeof raw.post_url === "string" ? raw.post_url : null,
                  title: typeof raw.title === "string" ? raw.title : null,
                  metric_scope: raw.metric_scope === "account" ? "account" : "work",
                  metric_date: String(raw.metric_date ?? ""),
                  window_type: raw.window_type === "daily_delta" ? "daily_delta" : "cumulative",
                  views:
                    typeof raw.views === "number" || raw.views === null ? raw.views : undefined,
                  likes:
                    typeof raw.likes === "number" || raw.likes === null ? raw.likes : undefined,
                  comments:
                    typeof raw.comments === "number" || raw.comments === null
                      ? raw.comments
                      : undefined,
                  shares:
                    typeof raw.shares === "number" || raw.shares === null ? raw.shares : undefined,
                  followers:
                    typeof raw.followers === "number" || raw.followers === null
                      ? raw.followers
                      : undefined,
                  source: typeof raw.source === "string" ? raw.source : undefined,
                  collection_failed: Boolean(raw.collection_failed),
                  error_message:
                    typeof raw.error_message === "string" ? raw.error_message : undefined,
                }),
              };
            }
            if (action === "query") {
              return {
                grants: store.distribution.listAnalyticsGrants(
                  typeof raw.project_id === "string" ? raw.project_id : undefined,
                ),
                snapshots: store.distribution.queryMetrics({
                  project_id: String(raw.project_id ?? ""),
                  platform: typeof raw.platform === "string" ? raw.platform : undefined,
                  account_id: typeof raw.account_id === "string" ? raw.account_id : undefined,
                  window_type: raw.window_type as "daily_delta" | "cumulative" | undefined,
                  metric_scope: raw.metric_scope as "work" | "account" | undefined,
                  since_date: typeof raw.since_date === "string" ? raw.since_date : undefined,
                  limit: typeof raw.limit === "number" ? raw.limit : undefined,
                }),
              };
            }
            if (action === "digest") {
              return {
                digest: store.distribution.generateOperationsDigest(
                  String(raw.project_id ?? ""),
                  typeof raw.period_days === "number" ? raw.period_days : 7,
                ),
              };
            }
            throw new Error(`Unsupported analytics action: ${action}`);
          });
          return new McpSchema.CallToolResult({
            isError: !tried.ok,
            content: [
              {
                type: "text",
                text: tried.ok ? JSON.stringify(tried.value, null, 2) : tried.error.message,
              },
            ],
          });
        }),
      ),
      botvis_list_capability_models: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const requestedCap = typeof raw.capability === "string" ? raw.capability.trim() : "";
          const customQuestion = typeof raw.question === "string" ? raw.question.trim() : "";
          const callerBot = caller.botId ? cp.store.getBot(caller.botId) : null;

          return yield* Effect.tryPromise({
            try: async () => {
              const catalog = await cp.gateway.fetchCapabilitiesCatalog({ force: true });
              const matchedCaps = requestedCap
                ? catalog.capabilities.filter((c) => c.code === requestedCap)
                : catalog.capabilities;

              const capTitleMap: Record<string, string> = {
                "image.generate": "图片生成",
                "video.generate": "短视频生成",
                "audio.tts": "文本转语音配音",
                "audio.voice_clone": "声音克隆",
                "audio.asr": "语音转文字",
                "audio.vocal_separate": "人声分离",
                "video.parse": "视频解析",
                "ecommerce.white_background": "电商白底图",
                "ecommerce.pose_change": "模特换姿",
                "llm.inference": "智能文字对话",
              };

              const enrichedCaps = matchedCaps.map((capItem) => {
                const effectiveDefault = isBotvisCapabilityCode(capItem.code)
                  ? cp.gateway.resolveEffectiveDefaultModel(capItem.code, {
                      botId: caller.botId,
                      catalog,
                    })
                  : null;
                return {
                  ...capItem,
                  ...(effectiveDefault ? { effectiveDefault } : {}),
                };
              });

              const singleCap = requestedCap ? enrichedCaps[0] : undefined;
              const singleEffective = singleCap?.effectiveDefault ?? null;

              let choiceCardMarkdown: string | null = null;
              if (requestedCap && singleCap && singleCap.models.length >= 2) {
                const capLabel = capTitleMap[requestedCap] ?? singleCap.name;
                const options = singleCap.models.slice(0, 8).map((mdl) => {
                  const specs: string[] = [];
                  if (mdl.estimatedCredits > 0) {
                    specs.push(`约 ${mdl.estimatedCredits} 积分`);
                  }
                  if (mdl.defaultResolution) {
                    specs.push(`默认 ${mdl.defaultResolution}`);
                  }
                  if (mdl.defaultDuration) {
                    specs.push(`${mdl.defaultDuration}秒`);
                  }
                  if (
                    singleEffective?.source === "bot_override" &&
                    singleEffective.modelCode === mdl.code
                  ) {
                    specs.push("当前 Bot 专属默认");
                  } else if (
                    singleEffective?.source === "global_slot" &&
                    singleEffective.modelCode === mdl.code
                  ) {
                    specs.push("全局默认");
                  } else if (mdl.isDefault) {
                    specs.push("网关默认推荐");
                  }
                  if (mdl.pricingNotice) {
                    specs.push(mdl.pricingNotice);
                  }
                  return {
                    id: mdl.code,
                    label: mdl.displayName,
                    description: specs.join(" · ") || mdl.code,
                  };
                });
                const cardPayload = {
                  question: customQuestion || `请选择用于「${capLabel}」的模型：`,
                  selectionMode: "single",
                  allowCustomInput: true,
                  customInputPlaceholder: "也可直接补充清晰度、时长或画面风格要求",
                  submitLabel: "确认使用该模型",
                  options,
                };
                choiceCardMarkdown = `\`\`\`botvis-choice\n${JSON.stringify(cardPayload, null, 2)}\n\`\`\``;
              }

              const usageHint =
                singleEffective?.source === "bot_override"
                  ? `This Bot (${callerBot?.name ?? caller.botId}) already has a dedicated capability model override configured (${singleEffective.modelCode ?? "default"}, source='bot_override'). For routine generation requests, call the generation tool directly WITHOUT passing \`model\` so the Bot's bound model is used automatically; do NOT repeatedly interrupt the user to ask. Only pass \`model\` explicitly (or show choiceCardMarkdown) when the user asks to switch channels (e.g. to an official fallback model).`
                  : singleEffective?.source === "global_slot"
                    ? `A global connector default model (${singleEffective.modelCode ?? "default"}, source='global_slot') is active. Omit \`model\` to use it directly, or pass \`model\` / include choiceCardMarkdown verbatim when the user wants to switch models.`
                    : choiceCardMarkdown
                      ? "No Bot-specific override is set (using gateway_default). Omit `model` to use the gateway default directly, or include choiceCardMarkdown verbatim in your reply when the user wants to pick/switch models before generating."
                      : undefined;

              return {
                gatewayUrl: catalog.gatewayUrl,
                baseCreditsPerCny: catalog.baseCreditsPerCny,
                ...(callerBot ? { botId: callerBot.id, botName: callerBot.name } : {}),
                ...(singleEffective ? { effectiveDefault: singleEffective } : {}),
                capabilities: enrichedCaps,
                ...(choiceCardMarkdown ? { choiceCardMarkdown } : {}),
                ...(usageHint ? { usageHint } : {}),
              };
            },
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_generate_image: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
          if (!prompt) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'prompt' is required." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "image.generate");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: async () => {
              const resolvedSources = await resolveImageEditSourcesForTool(raw);
              const imageParams: Record<string, unknown> =
                resolvedSources.sources.length > 0
                  ? {
                      image: resolvedSources.sources[0],
                      images: resolvedSources.sources,
                      image_url: resolvedSources.sources[0],
                      image_urls: resolvedSources.sources,
                    }
                  : {};
              const result = await cp.gateway.invokeCapability({
                capability: "image.generate",
                model: typeof raw.model === "string" ? raw.model : undefined,
                resolution: typeof raw.resolution === "string" ? raw.resolution : undefined,
                idempotencyKey:
                  typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                botId: caller.botId,
                conversationId: caller.conversationId,
                parentAssetId:
                  typeof raw.parentAssetId === "string" ? raw.parentAssetId : undefined,
                params: {
                  prompt,
                  ...imageParams,
                  ...(typeof raw.n === "number" ? { n: raw.n } : {}),
                  ...(typeof raw.style === "string" ? { style: raw.style } : {}),
                  ...(typeof raw.quality === "string" ? { quality: raw.quality } : {}),
                },
              });
              const formatted = formatCapabilityInvokeToolResult(result);
              return resolvedSources.strategies.length > 0
                ? { ...formatted, imageInputResolution: resolvedSources.strategies }
                : formatted;
            },
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_generate_video: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
          if (!prompt) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'prompt' is required." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "video.generate");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "video.generate",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  resolution: typeof raw.resolution === "string" ? raw.resolution : undefined,
                  duration: typeof raw.duration === "number" ? raw.duration : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  parentAssetId:
                    typeof raw.parentAssetId === "string" ? raw.parentAssetId : undefined,
                  params: {
                    prompt,
                    ...(typeof raw.imageUrl === "string" ? { image_url: raw.imageUrl } : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_parse_video: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const url = typeof raw.url === "string" ? raw.url.trim() : "";
          if (!url) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'url' is required." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "video.parse");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "video.parse",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  params: {
                    url,
                    ...(typeof raw.includeTranscript === "boolean"
                      ? { includeTranscript: raw.includeTranscript }
                      : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_vocal_separate: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const audioUrl = typeof raw.audioUrl === "string" ? raw.audioUrl.trim() : "";
          const filePath = typeof raw.filePath === "string" ? raw.filePath.trim() : "";
          if (!audioUrl && !filePath) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Provide either 'audioUrl' or 'filePath'." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(
            cp,
            caller.botId,
            "audio.vocal_separate",
          );
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "audio.vocal_separate",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  parentAssetId:
                    typeof raw.parentAssetId === "string" ? raw.parentAssetId : undefined,
                  params: {
                    ...(audioUrl ? { url: audioUrl, audio_url: audioUrl } : {}),
                    ...(filePath ? { filePath } : {}),
                    ...(Array.isArray(raw.stems) ? { stems: raw.stems.map(String) } : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_generate_sound: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
          if (!prompt) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'prompt' is required." }],
            });
          }

          const liveSettings =
            serverSettingsOpt._tag === "Some"
              ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
              : null;
          const providerInstances = liveSettings?.providerInstances as
            | Record<string, unknown>
            | undefined;

          const rawSections = Array.isArray(raw.sections)
            ? raw.sections
                .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
                .map((s) => ({
                  start: Number(s.start),
                  end: Number(s.end),
                  description: typeof s.description === "string" ? s.description.trim() : "",
                }))
                .filter(
                  (s) =>
                    Number.isFinite(s.start) &&
                    Number.isFinite(s.end) &&
                    s.end > s.start &&
                    s.description.length > 0,
                )
            : undefined;

          return yield* Effect.tryPromise({
            try: () =>
              cp.codexAudioGen.generateSound(
                {
                  prompt,
                  seconds:
                    typeof raw.seconds === "number" && Number.isFinite(raw.seconds)
                      ? raw.seconds
                      : undefined,
                  sections: rawSections && rawSections.length > 0 ? rawSections : undefined,
                  seed:
                    typeof raw.seed === "number" && Number.isInteger(raw.seed)
                      ? raw.seed
                      : undefined,
                  extendStatePath:
                    typeof raw.extendStatePath === "string" && raw.extendStatePath.trim()
                      ? raw.extendStatePath.trim()
                      : undefined,
                  accountId:
                    typeof raw.accountId === "string" && raw.accountId.trim()
                      ? raw.accountId.trim()
                      : undefined,
                  saveState: typeof raw.saveState === "boolean" ? raw.saveState : undefined,
                  exportMp3: typeof raw.exportMp3 === "boolean" ? raw.exportMp3 : undefined,
                  outputPath:
                    typeof raw.outputPath === "string" && raw.outputPath.trim()
                      ? raw.outputPath.trim()
                      : undefined,
                  title:
                    typeof raw.title === "string" && raw.title.trim()
                      ? raw.title.trim()
                      : undefined,
                  parentAssetId:
                    typeof raw.parentAssetId === "string" && raw.parentAssetId.trim()
                      ? raw.parentAssetId.trim()
                      : undefined,
                },
                {
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  ...(providerInstances ? { providerInstances } : {}),
                },
              ),
            catch: (err) => ({
              _tag: "BotvisCodexAudioGenToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_text_to_speech: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const text = typeof raw.text === "string" ? raw.text.trim() : "";
          if (!text) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'text' is required." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "audio.tts");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "audio.tts",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  parentAssetId:
                    typeof raw.parentAssetId === "string" ? raw.parentAssetId : undefined,
                  params: {
                    text,
                    ...(typeof raw.voiceId === "string" ? { voice_id: raw.voiceId } : {}),
                    ...(typeof raw.speed === "number" ? { speed: raw.speed } : {}),
                    ...(typeof raw.vol === "number" ? { vol: raw.vol } : {}),
                    ...(typeof raw.pitch === "number" ? { pitch: raw.pitch } : {}),
                    ...(typeof raw.format === "string" ? { format: raw.format } : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_voice_clone: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const voiceId = typeof raw.voiceId === "string" ? raw.voiceId.trim() : "";
          const audioUrl = typeof raw.audioUrl === "string" ? raw.audioUrl.trim() : "";
          const fileId = typeof raw.fileId === "string" ? raw.fileId.trim() : "";
          if (!voiceId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'voiceId' is required." }],
            });
          }
          if (!audioUrl && !fileId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Provide either 'audioUrl' or 'fileId'." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "audio.voice_clone");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "audio.voice_clone",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  params: {
                    voice_id: voiceId,
                    ...(audioUrl ? { audio_url: audioUrl } : {}),
                    ...(fileId ? { file_id: fileId } : {}),
                    ...(typeof raw.previewText === "string"
                      ? { preview_text: raw.previewText }
                      : {}),
                    ...(typeof raw.needNoiseReduction === "boolean"
                      ? { need_noise_reduction: raw.needNoiseReduction }
                      : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_speech_to_text: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const audioUrl = typeof raw.audioUrl === "string" ? raw.audioUrl.trim() : "";
          if (!audioUrl) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'audioUrl' is required." }],
            });
          }
          const lazyGuide = buildLazyBindingGuidanceIfNeeded(cp, caller.botId, "audio.asr");
          if (lazyGuide) return lazyGuide;
          return yield* Effect.tryPromise({
            try: () =>
              cp.gateway
                .invokeCapability({
                  capability: "audio.asr",
                  model: typeof raw.model === "string" ? raw.model : undefined,
                  idempotencyKey:
                    typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined,
                  botId: caller.botId,
                  conversationId: caller.conversationId,
                  params: {
                    audio_url: audioUrl,
                    ...(typeof raw.language === "string" ? { language: raw.language } : {}),
                  },
                })
                .then(formatCapabilityInvokeToolResult),
            catch: (err) => ({
              _tag: "BotvisCapabilityToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_register_asset: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const title = typeof raw.title === "string" ? raw.title.trim() : "";
          const kind = typeof raw.kind === "string" ? raw.kind : "markdown";
          if (!title) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'title' is required." }],
            });
          }
          const tried = trySyncValue(() => {
            const contentText = typeof raw.contentText === "string" ? raw.contentText : null;
            const rawLocalPath = typeof raw.localPath === "string" ? raw.localPath.trim() : null;
            const assetId = `asset_${NodeCrypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
            let localPath: string | null = null;
            let relativePath: string | null = null;
            let byteSize = 0;
            let sha256: string | null = null;
            const validKind =
              kind === "image" ||
              kind === "video" ||
              kind === "audio" ||
              kind === "document" ||
              kind === "copy" ||
              kind === "markdown" ||
              kind === "file"
                ? kind
                : "markdown";
            const lifecycle = raw.lifecycle === "staging" ? "staging" : "saved";
            const expiresAt = lifecycle === "staging" ? computeStagingExpiresAt(cp) : null;
            const inferredMime = rawLocalPath
              ? inferMimeFromUrl(rawLocalPath, validKind)
              : typeof raw.sourceUrl === "string"
                ? inferMimeFromUrl(raw.sourceUrl, validKind)
                : validKind === "markdown"
                  ? "text/markdown; charset=utf-8"
                  : "text/plain; charset=utf-8";

            if (
              rawLocalPath &&
              NodeFS.existsSync(rawLocalPath) &&
              NodeFS.statSync(rawLocalPath).isFile()
            ) {
              const saved = cp.store.assets.saveManagedFile(cp.dataDirLayout.assetsDir, {
                assetId,
                kind: validKind,
                mimeType: inferredMime,
                data: NodeFS.readFileSync(rawLocalPath),
                originalFilename: NodePath.basename(rawLocalPath),
                lifecycle,
              });
              localPath = saved.localPath;
              relativePath = saved.relativePath;
              byteSize = saved.byteSize;
              sha256 = saved.sha256;
            } else if (contentText) {
              const saved = cp.store.assets.saveManagedFile(cp.dataDirLayout.assetsDir, {
                assetId,
                kind: validKind,
                mimeType:
                  validKind === "markdown"
                    ? "text/markdown; charset=utf-8"
                    : "text/plain; charset=utf-8",
                data: Buffer.from(contentText, "utf8"),
                lifecycle,
              });
              localPath = saved.localPath;
              relativePath = saved.relativePath;
              byteSize = saved.byteSize;
              sha256 = saved.sha256;
            }

            let asset = cp.store.assets.createAsset({
              id: assetId,
              title,
              kind: validKind,
              status: raw.status === "starred" || raw.status === "approved" ? raw.status : "draft",
              lifecycle,
              expiresAt,
              mimeType: inferredMime,
              botId: caller.botId,
              conversationId: caller.conversationId,
              parentAssetId: typeof raw.parentAssetId === "string" ? raw.parentAssetId : undefined,
              sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl : null,
              localPath,
              relativePath,
              byteSize,
              sha256,
              contentText,
              tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
            });
            if (asset.lifecycle === "saved") {
              asset = syncSavedBotAssetToHub(cp, asset);
            }
            cp.publishDomainEvent("asset", asset.id, "asset.created", { asset });
            return { asset };
          });
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value, null, 2) }],
          });
        }),
      ),
      botvis_ask_form: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const formCard = normalizeBotFormCard(rawArgs);
          if (!formCard) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Invalid form card definition: 'title' and at least one valid field in 'fields' are required.",
                },
              ],
            });
          }
          const threadId = invocation.thread?.threadId
            ? String(invocation.thread.threadId)
            : caller.conversationId
              ? botConversationThreadId(caller.conversationId)
              : null;
          let messageId = `form:${formCard.id}`;
          if (threadId && Option.isSome(threads)) {
            const shell = yield* threads.value
              .getThreadShell(ThreadId.make(threadId))
              .pipe(Effect.orElseSucceed(() => null));
            if (shell?.activeRunId) {
              const records = yield* threads.value
                .getThreadRecords(ThreadId.make(threadId), ["runs"], {
                  runIds: [shell.activeRunId],
                })
                .pipe(Effect.orElseSucceed(() => null));
              const activeRun = records?.runs.find((r) => r.id === shell.activeRunId);
              if (activeRun?.userMessageId) {
                messageId = String(activeRun.userMessageId);
              }
            }
          }
          if (threadId) {
            cp.store.inbox.upsertThreadTurnContext({
              threadId,
              messageId,
              botId: caller.botId,
              projectId: caller.projectId,
              patch: { formCard },
            });
            cp.publishDomainEvent("thread", threadId, "thread.context_updated", {
              threadId,
              messageId,
              conversationId: caller.conversationId,
              formCardId: formCard.id,
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    ok: true,
                    threadId,
                    messageId,
                    formCard,
                    next: "Interactive BotFormCard has been pushed to the conversation. Briefly invite the user to fill/submit the card below and end your turn to wait for their response.",
                  },
                  null,
                  2,
                ),
              },
            ],
          });
        }),
      ),
      botvis_app_dev_guide: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug =
            typeof raw.appSlug === "string" && raw.appSlug.trim() ? raw.appSlug.trim() : undefined;
          const sys = appSlug ? cp.managedSystems.getSystem(appSlug) : null;
          const guide = buildGoldenAppDevGuide({
            system: sys
              ? {
                  slug: sys.slug,
                  name: sys.name,
                  rootDir: sys.rootDir,
                  repoDir: resolveRepoDir(sys.rootDir),
                  runtimeDir: resolveRuntimeDir(sys.rootDir),
                  schemaName: sys.schemaName,
                  activeReleaseId: sys.activeReleaseId,
                  status: sys.status,
                }
              : null,
          });
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: guide }],
          });
        }),
      ),
      botvis_app_create: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
          const name = typeof raw.name === "string" ? raw.name.trim() : "";
          const botId =
            typeof raw.botId === "string" && raw.botId.trim()
              ? raw.botId.trim()
              : (caller.botId ?? "");
          if (!slug || !name || !botId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                { type: "text", text: "Fields 'slug', 'name', and owning 'botId' are required." },
              ],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              cp.managedSystems.createSystem({
                botId,
                slug,
                name,
                description: typeof raw.description === "string" ? raw.description : null,
                stack: raw.stack === "custom" ? "custom" : "botvis-golden-v1",
                confirmCustomStack: raw.confirmCustomStack === true,
                lanExposed: raw.lanExposed === true,
                lanPasscode: typeof raw.lanPasscode === "string" ? raw.lanPasscode : null,
                autoStart: raw.autoStart !== false,
                autoStartNow: raw.autoStartNow !== false,
                mcpAccessPolicy:
                  raw.mcpAccessPolicy === "owner_only" || raw.mcpAccessPolicy === "allowlist"
                    ? raw.mcpAccessPolicy
                    : "workspace",
              }),
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (created) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify(
                        {
                          ok: true,
                          system: created.system,
                          repoDir: resolveRepoDir(created.system.rootDir),
                          runtimeDir: resolveRuntimeDir(created.system.rootDir),
                          scaffoldFiles: created.scaffoldFiles,
                        },
                        null,
                        2,
                      ),
                    },
                  ],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_app_release: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              cp.managedSystems.releaseSystem(appSlug, {
                commitMessage:
                  typeof raw.commitMessage === "string" ? raw.commitMessage : undefined,
                skipBuild: raw.skipBuild === true,
              }),
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_app_diff: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          const tried = trySyncValue(() => cp.managedSystems.getRepoDiff(appSlug));
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value, null, 2) }],
          });
        }),
      ),
      botvis_app_revert: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          const mode = raw.mode === "release" ? "release" : "repo";
          if (mode === "release") {
            const targetReleaseId =
              typeof raw.targetReleaseId === "string" ? raw.targetReleaseId : undefined;
            return yield* Effect.tryPromise({
              try: () => cp.managedSystems.rollbackRelease(appSlug, targetReleaseId),
              catch: (err) => ({
                _tag: "BotvisManagedSystemToolError" as const,
                message: err instanceof Error ? err.message : String(err),
              }),
            }).pipe(
              Effect.match({
                onSuccess: (result) =>
                  new McpSchema.CallToolResult({
                    isError: false,
                    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                  }),
                onFailure: (err) =>
                  new McpSchema.CallToolResult({
                    isError: true,
                    content: [{ type: "text", text: err.message }],
                  }),
              }),
            );
          }
          const tried = trySyncValue(() => cp.managedSystems.revertRepoChanges(appSlug));
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value, null, 2) }],
          });
        }),
      ),
      botvis_app_sync_upstream: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: async () => {
              if (typeof raw.resolveSessionId === "string" && raw.resolveSessionId.trim()) {
                const choice = raw.choice;
                if (
                  choice !== "ai_intent_replay" &&
                  choice !== "manual_diff_resolve" &&
                  choice !== "defer_or_detach"
                ) {
                  throw new Error(
                    "Field 'choice' must be ai_intent_replay, manual_diff_resolve, or defer_or_detach",
                  );
                }
                return resolveSystemUpgradeSession(cp, appSlug, raw.resolveSessionId.trim(), {
                  choice,
                  resolutions:
                    raw.resolutions && typeof raw.resolutions === "object"
                      ? (raw.resolutions as Record<string, string>)
                      : undefined,
                  detach: raw.detach === true,
                  allowDestructiveDdl: raw.allowDestructiveDdl === true,
                });
              }
              const targetVersion =
                typeof raw.targetVersion === "string" ? raw.targetVersion.trim() : "";
              if (!targetVersion) {
                throw new Error("Field 'targetVersion' is required.");
              }
              return syncSystemUpstream(cp, appSlug, {
                targetVersion,
                distFiles:
                  raw.distFiles && typeof raw.distFiles === "object"
                    ? (raw.distFiles as Record<string, string>)
                    : undefined,
                repoFiles:
                  raw.repoFiles && typeof raw.repoFiles === "object"
                    ? (raw.repoFiles as Record<string, string>)
                    : undefined,
                migrations:
                  raw.migrations && typeof raw.migrations === "object"
                    ? (raw.migrations as Record<string, string>)
                    : undefined,
                packArchiveBase64:
                  typeof raw.packArchiveBase64 === "string" ? raw.packArchiveBase64 : undefined,
                allowDestructiveDdl: raw.allowDestructiveDdl === true,
              });
            },
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_app_rollback: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              cp.managedSystems.rollbackRelease(
                appSlug,
                typeof raw.targetReleaseId === "string" ? raw.targetReleaseId : undefined,
                {
                  restoreSchema: raw.restoreSchema !== false,
                  revertGit: raw.revertGit !== false,
                  backupId: typeof raw.backupId === "string" ? raw.backupId : undefined,
                },
              ),
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_app_export_standalone: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug = typeof raw.appSlug === "string" ? raw.appSlug.trim() : "";
          if (!appSlug) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'appSlug' is required." }],
            });
          }
          const tried = trySyncValue(() =>
            exportManagedSystemStandalone(cp, appSlug, {
              format: raw.format === "directory" ? "directory" : "zip",
              outputDir: typeof raw.outputDir === "string" ? raw.outputDir : undefined,
            }),
          );
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [{ type: "text", text: JSON.stringify(tried.value.result, null, 2) }],
          });
        }),
      ),
      botvis_pack_export: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.sync(() => {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const botId = typeof raw.botId === "string" ? raw.botId.trim() : "";
          if (!botId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'botId' is required." }],
            });
          }
          const tried = trySyncValue(() =>
            packBotWithSystems(cp, {
              botId,
              version: typeof raw.version === "string" ? raw.version : undefined,
              includeSource: raw.includeSource !== false,
              systemSlugs: Array.isArray(raw.systemSlugs) ? raw.systemSlugs.map(String) : undefined,
            }),
          );
          if (!tried.ok) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: tried.error.message }],
            });
          }
          return new McpSchema.CallToolResult({
            isError: false,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    manifest: tried.value.manifest,
                    fileName: tried.value.fileName,
                    byteSize: tried.value.archiveBuffer.byteLength,
                    archiveFiles: tried.value.archiveFiles,
                    archiveBase64: tried.value.archiveBuffer.toString("base64"),
                  },
                  null,
                  2,
                ),
              },
            ],
          });
        }),
      ),
      botvis_pack_install: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const archiveBase64 =
            typeof raw.archiveBase64 === "string" ? raw.archiveBase64.trim() : "";
          if (!archiveBase64) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'archiveBase64' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              installBotPack(cp, {
                archiveBuffer: Buffer.from(archiveBase64, "base64"),
                confirmedPermissions: raw.confirmedPermissions === true,
                autoStartNow: raw.autoStartNow !== false,
              }),
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_pack_run_script: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const scriptPath = typeof raw.scriptPath === "string" ? raw.scriptPath.trim() : "";
          if (!scriptPath) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'scriptPath' is required." }],
            });
          }
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const requestedBotId = typeof raw.botId === "string" ? raw.botId.trim() : "";
          if (caller.botId && requestedBotId && requestedBotId !== caller.botId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: "A Bot may only run bundled scripts belonging to its own installed Bot Pack.",
                },
              ],
            });
          }
          const botId = caller.botId || requestedBotId;
          if (!botId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Unable to determine active Bot ID. Call this tool from an installed Bot chat or pass 'botId'.",
                },
              ],
            });
          }
          const envMap: Record<string, string> = {};
          if (raw.env && typeof raw.env === "object" && !Array.isArray(raw.env)) {
            for (const [k, v] of Object.entries(raw.env as Record<string, unknown>)) {
              if (typeof v === "string") envMap[k] = v;
            }
          }
          return yield* Effect.tryPromise({
            try: () =>
              runBotPackScript(cp, {
                botId,
                scriptPath,
                runtime:
                  typeof raw.runtime === "string"
                    ? (raw.runtime.trim() as BotPackScriptRuntime)
                    : undefined,
                args: Array.isArray(raw.args) ? raw.args.map((a) => String(a)) : undefined,
                cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
                env: envMap,
                timeoutSec: typeof raw.timeoutSec === "number" ? raw.timeoutSec : undefined,
              }),
            catch: (err) => ({
              _tag: "BotvisPackRunScriptError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: !result.ok,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_store_publish_guide: McpToolAccess.reads(() =>
        Effect.sync(
          () =>
            new McpSchema.CallToolResult({
              isError: false,
              content: [{ type: "text", text: buildStorePublishGuideMarkdown() }],
            }),
        ),
      ),
      botvis_store_status: McpToolAccess.reads(() =>
        Effect.flatMap(readPublishingModels, (models) =>
          Effect.tryPromise({
            try: async () => ({
              ...(await getStorePublishStatus(cp)),
              botvisModels: [...models.keys()],
            }),
            catch: (err) => ({
              _tag: "BotvisStoreToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (result) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          ),
        ),
      ),
      botvis_store_inspect_bot: McpToolAccess.reads((rawArgs: unknown) => {
        const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
          string,
          unknown
        >;
        const botIds = Array.isArray(raw.botIds)
          ? raw.botIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          : undefined;
        const cloudSlug =
          typeof raw.cloudSlug === "string" && raw.cloudSlug.trim()
            ? raw.cloudSlug.trim()
            : undefined;
        return Effect.tryPromise({
          try: () => inspectBotsForStorePublish(cp, { botIds, cloudSlug }),
          catch: (err) => ({
            _tag: "BotvisStoreToolError" as const,
            message: err instanceof Error ? err.message : String(err),
          }),
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (err) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: err.message }],
              }),
          }),
        );
      }),
      botvis_store_prepare_pack: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const models = yield* readPublishingModels;
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const mode = raw.mode === "update" ? "update" : "publish";
          const botIds = Array.isArray(raw.botIds)
            ? raw.botIds
                .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                .map((id) => id.trim())
            : [];
          const version = typeof raw.version === "string" ? raw.version.trim() : "";
          const i18n = raw.i18n as BotStoreI18n | undefined;
          const supportedLocales = Array.isArray(raw.supportedLocales)
            ? raw.supportedLocales.filter(
                (x): x is string => typeof x === "string" && x.trim().length > 0,
              )
            : undefined;
          const hasAnyLocaleCopy = Boolean(
            i18n &&
            Object.values(i18n).some(
              (entry) => entry && typeof entry.name === "string" && entry.name.trim().length > 0,
            ),
          );
          if (botIds.length === 0 || !version || !i18n || !hasAnyLocaleCopy) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Fields 'botIds' (non-empty), 'version', and at least one locale entry in 'i18n' (e.g. { zh }, { en }, or { zh, en }) are required.",
                },
              ],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              prepareStorePackDraft(cp, {
                recommendedModelHint: requirePublishingModel(models, raw.recommendedModelHint),
                mode,
                keepListingName: raw.keepListingName === true,
                keepListingAvatar: raw.keepListingAvatar === true,
                botIds,
                cloudSlug: typeof raw.cloudSlug === "string" ? raw.cloudSlug : undefined,
                slug: typeof raw.slug === "string" ? raw.slug : undefined,
                version,
                category: typeof raw.category === "string" ? raw.category : undefined,
                avatar: typeof raw.avatar === "string" ? raw.avatar : undefined,
                changelog: typeof raw.changelog === "string" ? raw.changelog : undefined,
                supportedLocales,
                highlights: Array.isArray(raw.highlights)
                  ? raw.highlights.filter((x): x is string => typeof x === "string")
                  : undefined,
                tags: Array.isArray(raw.tags)
                  ? raw.tags.filter((x): x is string => typeof x === "string")
                  : undefined,
                demoVideo:
                  raw.demoVideo && typeof raw.demoVideo === "object"
                    ? (raw.demoVideo as BotTemplateDemoVideo)
                    : undefined,
                i18n,
                extraOutboundDomains: Array.isArray(raw.extraOutboundDomains)
                  ? raw.extraOutboundDomains.filter((x): x is string => typeof x === "string")
                  : undefined,
                includeSkills: raw.includeSkills !== false,
                includeSchedules: raw.includeSchedules !== false,
                includeQuickCommands: raw.includeQuickCommands !== false,
                managedFiles: Array.isArray(raw.managedFiles)
                  ? (raw.managedFiles as BotPackManagedFileSpec[])
                  : undefined,
                bundlePaths: Array.isArray(raw.bundlePaths)
                  ? (raw.bundlePaths as BotPackBundlePathSpec[])
                  : undefined,
                dependencies: Array.isArray(raw.dependencies)
                  ? (raw.dependencies as BotTemplateDependency[])
                  : undefined,
              }),
            catch: (error) => (error instanceof Error ? error.message : String(error)),
          }).pipe(
            Effect.match({
              onFailure: (message) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: message }],
                }),
              onSuccess: (draft) =>
                new McpSchema.CallToolResult({
                  isError: false,
                  content: [{ type: "text", text: JSON.stringify(draft, null, 2) }],
                }),
            }),
          );
        }),
      ),
      botvis_store_render_assets: McpToolAccess.writes((rawArgs: unknown) => {
        const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
          string,
          unknown
        >;
        const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
        const title = typeof raw.title === "string" ? raw.title.trim() : "";
        const description = typeof raw.description === "string" ? raw.description.trim() : "";
        if (!slug || !title || !description) {
          return Effect.succeed(
            new McpSchema.CallToolResult({
              isError: true,
              content: [
                { type: "text", text: "Fields 'slug', 'title', and 'description' are required." },
              ],
            }),
          );
        }
        return Effect.tryPromise({
          try: () =>
            renderStoreAssets(cp, {
              slug,
              title,
              subtitle: typeof raw.subtitle === "string" ? raw.subtitle : undefined,
              description,
              category: typeof raw.category === "string" ? raw.category : undefined,
              version: typeof raw.version === "string" ? raw.version : undefined,
              highlights: Array.isArray(raw.highlights)
                ? raw.highlights.filter((x): x is string => typeof x === "string")
                : undefined,
              chapters: Array.isArray(raw.chapters)
                ? (raw.chapters as BotTemplateDemoChapter[])
                : undefined,
              renderVideo: raw.renderVideo === true,
              videoDurationSec:
                typeof raw.videoDurationSec === "number" ? raw.videoDurationSec : undefined,
            }),
          catch: (err) => ({
            _tag: "BotvisStoreToolError" as const,
            message: err instanceof Error ? err.message : String(err),
          }),
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (err) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: err.message }],
              }),
          }),
        );
      }),
      botvis_store_upload_media: McpToolAccess.writes((rawArgs: unknown) => {
        const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
          string,
          unknown
        >;
        const filePath = typeof raw.filePath === "string" ? raw.filePath.trim() : "";
        const slug = typeof raw.slug === "string" ? raw.slug.trim() : "";
        if (!filePath || !slug) {
          return Effect.succeed(
            new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Fields 'filePath' and 'slug' are required." }],
            }),
          );
        }
        const kind =
          raw.kind === "poster" || raw.kind === "screenshot" || raw.kind === "video"
            ? raw.kind
            : undefined;
        const provider =
          raw.provider === "cloud_store" || raw.provider === "r2" || raw.provider === "auto"
            ? raw.provider
            : undefined;
        return Effect.tryPromise({
          try: () =>
            uploadStoreMedia(cp, {
              filePath,
              slug,
              kind,
              provider,
              r2SecretKey: typeof raw.r2SecretKey === "string" ? raw.r2SecretKey : undefined,
            }),
          catch: (err) => ({
            _tag: "BotvisStoreToolError" as const,
            message: err instanceof Error ? err.message : String(err),
          }),
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (err) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: err.message }],
              }),
          }),
        );
      }),
      botvis_store_submit: McpToolAccess.writes((rawArgs: unknown) => {
        const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
          string,
          unknown
        >;
        const draftId = typeof raw.draftId === "string" ? raw.draftId.trim() : "";
        if (!draftId) {
          return Effect.succeed(
            new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'draftId' is required." }],
            }),
          );
        }
        const mode = raw.mode === "update" || raw.mode === "publish" ? raw.mode : undefined;
        return Effect.tryPromise({
          try: () =>
            submitStorePack(cp, {
              draftId,
              mode,
              cloudSlug: typeof raw.cloudSlug === "string" ? raw.cloudSlug : undefined,
            }),
          catch: (err) => ({
            _tag: "BotvisStoreToolError" as const,
            message: err instanceof Error ? err.message : String(err),
          }),
        }).pipe(
          Effect.match({
            onSuccess: (result) =>
              new McpSchema.CallToolResult({
                isError: false,
                content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
              }),
            onFailure: (err) =>
              new McpSchema.CallToolResult({
                isError: true,
                content: [{ type: "text", text: err.message }],
              }),
          }),
        );
      }),
      botvis_app_list_tools: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const appSlug =
            typeof raw.appSlug === "string" && raw.appSlug.trim() ? raw.appSlug.trim() : undefined;
          const refresh = raw.refresh === true;
          return yield* Effect.tryPromise({
            try: async () => {
              if (refresh) {
                const systems = cp.managedSystems
                  .listSystems()
                  .filter(
                    (s) =>
                      s.status === "running" &&
                      cp.managedSystems.canBotAccessSystem(s, caller.botId) &&
                      (!appSlug || s.slug === appSlug),
                  );
                for (const sys of systems) {
                  await cp.managedSystems.discoverSystemMcpTools(sys.id).catch(() => {});
                }
              }
              const tools = cp.managedSystems.listAccessibleMcpTools(caller.botId, appSlug);
              const systems = cp.managedSystems
                .listSystems()
                .filter((s) => cp.managedSystems.canBotAccessSystem(s, caller.botId))
                .map((s) => ({
                  id: s.id,
                  slug: s.slug,
                  name: s.name,
                  status: s.status,
                  ownerBotId: s.botId,
                  mcpAccessPolicy: s.mcpAccessPolicy,
                }));
              return { callerBotId: caller.botId, systems, tools };
            },
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.matchEffect({
              onSuccess: (payload) =>
                budgetLargeReadResult(
                  "builtin:botvis_app_list_tools",
                  invocation,
                  caller,
                  new McpSchema.CallToolResult({
                    isError: false,
                    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
                  }),
                  () =>
                    Effect.sync(() => {
                      if (!appSlug) return true;
                      const sys = cp.managedSystems.getSystem(appSlug);
                      return (
                        sys !== null && cp.managedSystems.canBotAccessSystem(sys, caller.botId)
                      );
                    }),
                ),
              onFailure: (err) =>
                Effect.succeed(
                  new McpSchema.CallToolResult({
                    isError: true,
                    content: [{ type: "text", text: err.message }],
                  }),
                ),
            }),
          );
        }),
      ),
      botvis_app_call_tool: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const invocation = yield* McpInvocationContext;
          const caller = yield* resolveCallerContext(cp, invocation.thread?.threadId);
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const toolName = typeof raw.toolName === "string" ? raw.toolName.trim() : "";
          const appSlug =
            typeof raw.appSlug === "string" && raw.appSlug.trim() ? raw.appSlug.trim() : undefined;
          const args =
            raw.arguments && typeof raw.arguments === "object" && !Array.isArray(raw.arguments)
              ? (raw.arguments as Record<string, unknown>)
              : {};
          if (!toolName) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'toolName' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: () =>
              cp.managedSystems.invokeMcpTool({
                appSlug,
                toolName,
                arguments: args,
                callerBotId: caller.botId,
              }),
            catch: (err) => ({
              _tag: "BotvisManagedSystemToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.matchEffect({
              onSuccess: (result) =>
                budgetLargeReadResult(
                  `app:${result.appSlug}:${result.toolName}`,
                  invocation,
                  caller,
                  new McpSchema.CallToolResult({
                    isError: result.isError,
                    content: [
                      {
                        type: "text",
                        text: JSON.stringify(result, null, 2),
                      },
                    ],
                  }),
                  () =>
                    Effect.sync(() => {
                      const sys = cp.managedSystems.getSystem(result.appSlug);
                      return (
                        sys !== null && cp.managedSystems.canBotAccessSystem(sys, caller.botId)
                      );
                    }),
                ),
              onFailure: (err) =>
                Effect.succeed(
                  new McpSchema.CallToolResult({
                    isError: true,
                    content: [{ type: "text", text: err.message }],
                  }),
                ),
            }),
          );
        }),
      ),
      botvis_chatgpt_dot_list: McpToolAccess.reads(() =>
        Effect.sync(() => {
          const bindings = cp.chatGptDot.listBindings().map((b) => ({
            id: b.id,
            displayName: b.displayName,
            enabled: b.enabled,
            dotUrl: b.dotUrl,
            codexInstanceId: b.codexInstanceId,
            verifiedEmail: b.verifiedEmail,
            status: b.runtime.status,
            connected: b.runtime.connected,
            activity: b.runtime.activity,
          }));
          return new McpSchema.CallToolResult({
            content: [{ type: "text", text: JSON.stringify({ bindings }, null, 2) }],
          });
        }),
      ),
      botvis_chatgpt_dot_send: McpToolAccess.writes((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const bindingId = typeof raw.bindingId === "string" ? raw.bindingId.trim() : "";
          const text = typeof raw.text === "string" ? raw.text.trim() : "";
          if (!bindingId || !text) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Fields 'bindingId' and 'text' are required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: () => cp.chatGptDot.enqueueMessage(bindingId, { text }),
            catch: (err) => ({
              _tag: "BotvisChatGptDotToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
      botvis_chatgpt_dot_read: McpToolAccess.reads((rawArgs: unknown) =>
        Effect.gen(function* () {
          const raw = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<
            string,
            unknown
          >;
          const bindingId = typeof raw.bindingId === "string" ? raw.bindingId.trim() : "";
          const limit =
            typeof raw.limit === "number" && Number.isFinite(raw.limit)
              ? Math.max(1, Math.min(100, Math.floor(raw.limit)))
              : 20;
          const shouldSync = raw.sync === true;
          if (!bindingId) {
            return new McpSchema.CallToolResult({
              isError: true,
              content: [{ type: "text", text: "Field 'bindingId' is required." }],
            });
          }
          return yield* Effect.tryPromise({
            try: async () => {
              const result = shouldSync
                ? await cp.chatGptDot.syncBinding(bindingId)
                : {
                    binding: cp.chatGptDot.getBinding(bindingId),
                    messages: cp.chatGptDot.getMessages(bindingId),
                  };
              return {
                binding: result.binding,
                messages: result.messages.slice(-limit),
              };
            },
            catch: (err) => ({
              _tag: "BotvisChatGptDotToolError" as const,
              message: err instanceof Error ? err.message : String(err),
            }),
          }).pipe(
            Effect.match({
              onSuccess: (res) =>
                new McpSchema.CallToolResult({
                  content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
                }),
              onFailure: (err) =>
                new McpSchema.CallToolResult({
                  isError: true,
                  content: [{ type: "text", text: err.message }],
                }),
            }),
          );
        }),
      ),
    } as McpToolAccess.Handlers<typeof BotvisMcpToolkit.tools>;
  }),
);

export const BotvisMcpToolsLive = resultToolkitRegistration(
  BotvisMcpToolkit,
  BotvisMcpToolkitHandlersLive,
);
