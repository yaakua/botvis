// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import type {
  BotChoiceSelectionMode,
  BotProfile,
  BotProjectActionProposal,
  BotvisBotRole,
  Conversation,
  ProjectInstance,
  QuickCommandCategory,
  QuickCommandProposalItem,
  QuickCommandScope,
  Schedule,
  ScheduleConcurrencyPolicy,
  ScheduleMisfirePolicy,
  ScheduleProjectScopeMode,
  Task,
  ThreadTurnEnrichmentPayload,
} from "@botvis/contracts";
import {
  normalizeWorkspacePath,
  resolveSafeCommandCwd,
  type MemoryLookup,
} from "@botvis/execution";
import { OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import type * as JsonSchema from "effect/JsonSchema";

import {
  McpInvocationContext,
  McpToolAccess,
  ProjectStoreV2,
  ThreadManagementService,
  hiddenFromOutsideClients,
  resultToolkitRegistration,
} from "../../../apps/server/src/extensionApi.ts";
import {
  ensureBotvisConversationThread,
  launchBotvisChatTurn,
  launchBotvisTaskSession,
  patchTaskMetadata,
  safeTransitionTaskStatus,
} from "./chatBridge.ts";
import { BotvisControlPlaneService, type BotvisControlPlane } from "./runtime.ts";
import { searchThreadMemories, lookupThreadMemories } from "./turnContext.ts";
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
  readonly inheritBotMemory?: boolean | undefined;
  readonly inheritBotSkills?: boolean | undefined;
}

export interface BotvisDeleteScheduleArgs {
  readonly scheduleId: string;
}

export interface BotvisDispatchBotTaskArgs {
  readonly botId: string;
  readonly prompt: string;
  readonly title?: string | undefined;
  readonly projectIds?: ReadonlyArray<string> | undefined;
  readonly conversationId?: string | undefined;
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
    const conv = cp.store.inbox.listConversations().find((c) => c.id === convId);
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
  const executionMode: "single_session" | "per_project" =
    args.executionMode === "single_session" || resolvedProjects.length === 1
      ? "single_session"
      : "per_project";
  const requireConfirmation = args.requireConfirmation !== false;

  // By default, ask the user to confirm which projects to dispatch via the native
  // Bot chat confirmation dialog before spawning any project task sessions.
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
      status: "pending",
    };

    if (caller.isProjectThread && caller.threadId) {
      const targetMessageId = yield* resolveThreadContextMessageId(cp, caller.threadId);
      persistThreadEnrichmentAndPublish(cp, {
        threadId: caller.threadId,
        messageId: targetMessageId,
        botId: null,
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
    const recentMsgs = cp.store.inbox.listConversationMessages(targetConvId, 30);
    const activeReply = [...recentMsgs].reverse().find((m) => {
      if (m.senderType === "user") return false;
      const status = typeof m.metadata?.status === "string" ? m.metadata.status : "";
      return status === "pending" || status === "streaming";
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
      persistThreadEnrichmentAndPublish(cp, {
        threadId: caller.threadId,
        messageId,
        botId,
        projectId: caller.projectId,
        patch: { projectAction: proposal },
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
      targetCount: resolvedProjects.length,
      targetProjectIds: resolvedProjects.map((p) => p.id),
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
    }).pipe(Effect.orElseSucceed(() => false));
    if (launched) launchedCount = 1;
  }

  if (caller.threadId) {
    const targetMessageId = yield* resolveThreadContextMessageId(cp, caller.threadId);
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

function ensureConversationForBot(
  cp: BotvisControlPlane,
  bot: BotProfile,
  requestedConvId: string | undefined,
  targetProjects: ReadonlyArray<ProjectInstance>,
): Conversation {
  const allConvs = cp.store.inbox.listConversations();
  if (requestedConvId?.trim()) {
    const existing = allConvs.find((c) => c.id === requestedConvId.trim());
    if (!existing) {
      throw new Error(`Conversation "${requestedConvId.trim()}" not found.`);
    }
    if (existing.botId && existing.botId !== bot.id) {
      throw new Error(
        `Conversation "${existing.id}" belongs to Bot "${existing.botId}", not "${bot.id}".`,
      );
    }
    return existing;
  }

  const existingBotConv = allConvs
    .filter((c) => c.botId === bot.id && c.scope === "bot")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (existingBotConv) {
    return existingBotConv;
  }

  const created = cp.store.inbox.createConversation({
    title: bot.name,
    scope: "bot",
    botId: bot.id,
    projectId: targetProjects.length === 1 ? (targetProjects[0]?.id ?? null) : null,
  });
  cp.publishDomainEvent("conversation", created.id, "conversation.created", {
    conversation: created,
  });
  return created;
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
  const title =
    args.title?.trim() || prompt.split(/\r?\n/)[0]?.trim().slice(0, 80) || targetBot.name;

  const convRes = trySyncValue(() =>
    ensureConversationForBot(cp, targetBot, args.conversationId, targetProjects),
  );
  if (!convRes.ok) {
    return yield* Effect.fail(convRes.error);
  }
  const targetConversation = convRes.value;
  const ensuredThread = yield* ensureBotvisConversationThread(cp, targetConversation.id).pipe(
    Effect.orElseSucceed(() => null),
  );
  const targetThreadId = ensuredThread?.threadId ?? `botvis:conv:${targetConversation.id}`;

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
      targetBotId: targetBot.id,
      targetConversationId: targetConversation.id,
      threadId: targetThreadId,
      ...(caller.threadId ? { sourceThreadId: caller.threadId } : {}),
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

  let launched = false;
  if (targetProjects.length > 0) {
    launched = yield* launchBotvisTaskSession({
      cp,
      task,
      bot: targetBot,
      targetProjects,
      targetConversationId: targetConversation.id,
    }).pipe(Effect.orElseSucceed(() => false));
  } else {
    const userMsg = cp.store.inbox.addConversationMessage({
      conversationId: targetConversation.id,
      senderType: "user",
      senderId: "local-user",
      taskId: task.id,
      kind: "text",
      content: prompt,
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
      executorSpec: {},
      onComplete: (outcome) => {
        const summary = outcome.text.trim().slice(0, 240);
        if (outcome.status === "completed") {
          if (summary) {
            patchTaskMetadata(cp, task.id, { resultSummary: summary });
          }
          safeTransitionTaskStatus(cp, task.id, "done");
        } else {
          patchTaskMetadata(cp, task.id, {
            ...(summary ? { resultSummary: summary } : {}),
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

  return {
    ok: true as const,
    taskId: task.id,
    botId: targetBot.id,
    botName: targetBot.name,
    conversationId: targetConversation.id,
    threadId: targetThreadId,
    projectIds: targetProjects.map((p) => p.id),
    launched,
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

    if (caller.isProjectThread) {
      const proposalMessageId = caller.threadId
        ? yield* resolveThreadContextMessageId(cp, caller.threadId)
        : null;
      const proposalRes = trySyncValue(() =>
        cp.createQuickCommandProposal({
          scope: "project",
          botId: null,
          conversationId: null,
          threadId: caller.threadId,
          projectId: caller.projectId,
          workspaceRoot: caller.workspaceRoot,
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
          botId: null,
          projectId: caller.projectId,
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
        "Defaults to true: shows an interactive confirmation dialog so the user can check/uncheck which projects to dispatch before launching sessions. Set false only if the user explicitly asked to dispatch immediately without confirmation.",
    },
    botId: {
      type: "string",
      description:
        "Optional owning Bot ID (inferred automatically from the calling Botvis thread).",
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
    conversationId: {
      type: "string",
      description: "Optional existing Bot conversation ID to reuse.",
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
const readMemory = memoryTool(
  "botvis_read_memory",
  "Read a visible memory by ID. Continue long entries with nextOffset.",
  { id: topicField },
  ["id"],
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
      const request: MemoryLookup =
        kind === "read"
          ? { kind, offset, id: get("id") ?? "" }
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
    "Propose or dispatch a project-scoped sub-task to specific Botvis projects when you determine the work needs separate project execution. By default this opens a confirmation dialog so the user can choose which projects to dispatch before sessions are launched.",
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
    "Delegate a task directly to an enabled Botvis Bot, creating or reusing a Bot conversation and tracking the dispatched task against the calling thread.",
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

export const BotvisMcpToolkit = Toolkit.make(
  listTopics,
  getTopic,
  readMemory,
  relatedMemories,
  BotvisSearchMemoriesTool,
  BotvisListProjectsTool,
  BotvisDispatchProjectTaskTool,
  BotvisListBotsTool,
  BotvisDispatchBotTaskTool,
  BotvisListQuickCommandsTool,
  BotvisProposeQuickCommandsTool,
  BotvisListSchedulesTool,
  BotvisCreateScheduleTool,
  BotvisUpdateScheduleTool,
  BotvisDeleteScheduleTool,
  BotvisListSshHostsTool,
  BotvisSshExecTool,
  BotvisSshReadFileTool,
  BotvisSshWriteFileTool,
);

const BotvisMcpToolkitHandlersLive = McpToolAccess.toLayer(
  BotvisMcpToolkit,
  Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    return {
      botvis_list_memory_topics: memoryHandler(cp, "list"),
      botvis_get_memory_topic: memoryHandler(cp, "topic"),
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
            conversationId: typeof raw.conversationId === "string" ? raw.conversationId : undefined,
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
            requireConfirmation:
              typeof raw.requireConfirmation === "boolean" ? raw.requireConfirmation : undefined,
            botId: typeof raw.botId === "string" ? raw.botId : undefined,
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
    } as McpToolAccess.Handlers<typeof BotvisMcpToolkit.tools>;
  }),
);

export const BotvisMcpToolsLive = resultToolkitRegistration(
  BotvisMcpToolkit,
  BotvisMcpToolkitHandlersLive,
);
