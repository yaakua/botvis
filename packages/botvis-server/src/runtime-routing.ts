// @effect-diagnostics globalDate:off
import type { ChatAttachment } from "@t3tools/contracts";
import type {
  ApprovalRequest,
  AssembledBotContext,
  BotMemoryEntry,
  ContextConflict,
  ConversationMessage,
  DynamicExecutorSpec,
  HandoffRecord,
  InboxTask,
  MemoryProposal,
  ProjectHealthObservation,
  ProjectInstance,
  RoutePlan,
  Run,
  Task,
  TaskProjectLink,
  TimelineEntry,
} from "@botvis/contracts";
import { buildRoutePlan, deriveDynamicExecutor, resolveBotProjectScope } from "@botvis/discovery";
import {
  BotContextAssembler,
  type BotvisProjectionsStore,
  type TaskOrchestrator,
} from "@botvis/execution";
import { buildOnboardingConfirmedReply } from "./botOnboarding.ts";
import { NotFoundError, ValidationError } from "./errors.ts";
import { normalizeProviderId } from "./routes-accounts.ts";
import { buildTaskTimeline } from "./runtime-helpers.ts";

export interface TaskDetailPayload {
  readonly task: InboxTask;
  readonly parentTask: Task | null;
  readonly childTasks: Task[];
  readonly linkedProjects: Array<TaskProjectLink & { readonly project: ProjectInstance | null }>;
  readonly runs: Run[];
  readonly handoffs: HandoffRecord[];
  readonly approvals: ApprovalRequest[];
  readonly timeline: TimelineEntry[];
}

const EXPLICIT_GLOBAL_MEMORY_RE =
  /(?:全局记住|让所有\s*(?:bot|机器人|助手)\s*(?:都)?记住|所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|记住我(?:.*?(?:所有|全局|跨))|remember\s+globally|global\s+memory|for\s+all\s+bots|all\s+bots\s+(?:should\s+)?(?:know|remember))/i;

const GLOBAL_MEMORY_PREFIX_RE =
  /^(?:please\s+|请\s*)?(?:全局记住|让所有\s*(?:bot|机器人|助手)\s*(?:都)?记住|所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|remember\s+globally|global\s+memory|for\s+all\s+bots|all\s+bots\s+(?:should\s+)?(?:know|remember)(?:\s+that)?)\s*[:：,，]?\s*/i;

const EXPLICIT_SESSION_DECISION_RE =
  /(?:决定|确定方案|最终采用|we\s+decided|decision\s*[:：]|架构决定)/i;

const ROUTINE_MEMORY_STATEMENT_RE =
  /^(?:please\s+)?(?:remember(?:\s+that)?|note(?:\s+that)?|always\s+use|i\s+prefer|we\s+prefer|请记住|记住|以后统一用|默认使用|我偏好)\s*[:：]?\s*(.+)$/i;

function extractGlobalMemoryIntent(text: string): { content: string; summary: string } | null {
  const trimmed = text.trim();
  if (!trimmed || !EXPLICIT_GLOBAL_MEMORY_RE.test(trimmed)) return null;
  const stripped = trimmed.replace(GLOBAL_MEMORY_PREFIX_RE, "").trim();
  const content = stripped.length > 0 ? stripped : trimmed;
  const firstLine = content.split(/\r?\n/)[0]?.trim() ?? content;
  const summary = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
  return { content, summary };
}

function extractRoutineMemoryStatement(text: string): string | null {
  const trimmed = text.trim();
  const match = trimmed.match(ROUTINE_MEMORY_STATEMENT_RE);
  if (!match?.[1]) return null;
  return match[1].trim();
}

function buildAssembledContextSummary(ctx: AssembledBotContext | null) {
  if (!ctx) return null;
  return {
    globalMemoryCount: ctx.globalMemories.length,
    globalMemoryIds: ctx.globalMemories.map((m) => m.id),
    projectMemoryCount: ctx.projectMemories.length,
    projectMemoryIds: ctx.projectMemories.map((m) => m.id),
    relatedProjectMemoryCount: ctx.relatedProjectMemories.length,
    relatedProjectMemoryIds: ctx.relatedProjectMemories.map((m) => m.id),
    botMemoryCount: ctx.botMemories.length,
    botMemoryIds: ctx.botMemories.map((m) => m.id),
    ontologyHighlightCount: ctx.ontologyHighlights.length,
    ontologyHighlights: ctx.ontologyHighlights.slice(0, 8).map((h) => ({
      entityId: h.entityId,
      entityKind: h.entityKind,
      entityName: h.entityName,
      relationType: h.relationType,
      hop: h.hop,
      summary: h.summary,
    })),
  };
}

export function dispatchConversationMessage(
  store: BotvisProjectionsStore,
  publishEvent: (
    aggType: string,
    aggId: string,
    type: string,
    payload: Record<string, unknown>,
  ) => void,
  conversationId: string,
  input: {
    content: string;
    senderId?: string | undefined;
    targetBotId?: string | null | undefined;
    projectId?: string | null | undefined;
    forceFanout?: boolean | undefined;
    executorSpec?: DynamicExecutorSpec | null | undefined;
    deferBotChatReply?: boolean | undefined;
    attachments?: ReadonlyArray<ChatAttachment> | undefined;
  },
): {
  message: ConversationMessage;
  reply: ConversationMessage;
  replies: ConversationMessage[];
  routePlan: RoutePlan;
  task: Task | null;
  childTasks: Task[];
  autoRecordedMemories: BotMemoryEntry[];
  memoryProposals: MemoryProposal[];
  conflicts: ContextConflict[];
  assembledContext: AssembledBotContext | null;
  timeline: ConversationMessage[];
} {
  const conv = store.inbox.listConversations().find((c) => c.id === conversationId);
  if (!conv) throw new NotFoundError(`Conversation "${conversationId}" not found`);
  const hasAttachments = Boolean(input.attachments && input.attachments.length > 0);
  if ((!input.content || !input.content.trim()) && !hasAttachments) {
    throw new ValidationError("Message content is required");
  }

  const projects = store.listProjects();
  const bots = store.listBots();
  const projectHealth: Record<string, ProjectHealthObservation> = {};
  for (const obs of store.listProjectHealth(undefined, 500)) {
    if (!projectHealth[obs.projectId]) projectHealth[obs.projectId] = obs;
  }

  const activeBotId = input.targetBotId ?? conv.botId;
  const activeBot = activeBotId ? (bots.find((b) => b.id === activeBotId) ?? null) : null;

  let routePlan: RoutePlan;
  if (input.forceFanout) {
    const managedProjects = resolveBotProjectScope(activeBot, projects);
    const derivedExec = input.executorSpec ?? deriveDynamicExecutor(activeBot, input.content, null);
    routePlan = {
      status: managedProjects.length > 0 ? "ready" : "no_match",
      intentKind: "portfolio_fanout",
      bot: activeBot ?? bots.find((b) => b.enabled) ?? null,
      workerBot: null,
      project: null,
      targetProjects: managedProjects,
      executorSpec: derivedExec,
      candidates: managedProjects.map((project) => ({
        project,
        score: 100,
        confidence: 1,
        reasons: ["in bot managed project scope"],
      })),
      taskScope: "portfolio",
      workerRole: "worker",
      reasons:
        managedProjects.length > 0
          ? [`fan-out across ${managedProjects.length} managed project(s)`]
          : ["no active projects in bot projectScope"],
      requiresConfirmation: managedProjects.length === 0,
    };
  } else {
    routePlan = buildRoutePlan({
      text: input.content,
      projects,
      bots,
      currentProjectId: input.projectId ?? conv.projectId,
      currentBotId: activeBotId,
      conversationScope: conv.scope,
      projectHealth,
    });
    if (input.executorSpec) {
      routePlan = {
        ...routePlan,
        executorSpec: { ...routePlan.executorSpec, ...input.executorSpec },
      };
    }
  }

  const resolvedBot = routePlan.bot ?? activeBot;
  const assignedBotId = resolvedBot?.id ?? input.targetBotId ?? conv.botId ?? "bot-unassigned";

  // Check if the user is replying to an active bot onboarding prompt before appending userMessage
  const priorMessages = store.inbox.listConversationMessages(conversationId, 20);
  const lastPriorMessage = priorMessages[priorMessages.length - 1];
  const isOnboardingReply =
    Boolean(resolvedBot) &&
    !resolvedBot?.instructions?.trim() &&
    lastPriorMessage?.senderType === "bot" &&
    lastPriorMessage.metadata?.kind === "bot_onboarding";

  const userMessage = store.inbox.addConversationMessage({
    conversationId,
    senderType: "user",
    senderId: input.senderId ?? "local-user",
    targetBotId: resolvedBot?.id ?? input.targetBotId ?? conv.botId,
    kind: "text",
    content: input.content.trim(),
    ...(hasAttachments ? { metadata: { attachments: input.attachments } } : {}),
  });

  const assembler = new BotContextAssembler(store.governance, store.ontology);
  const autoRecordedMemories: BotMemoryEntry[] = [];
  const memoryProposals: MemoryProposal[] = [];
  const replies: ConversationMessage[] = [];
  const referencedProjects = routePlan.project
    ? [routePlan.project]
    : (routePlan.targetProjects ?? []);
  const activeProjectId =
    routePlan.project?.id ?? referencedProjects[0]?.id ?? conv.projectId ?? null;

  // 1. Explicit global memory proposal gate (never auto-save to global without user confirmation)
  const globalMemoryIntent = resolvedBot ? extractGlobalMemoryIntent(input.content) : null;
  if (resolvedBot && globalMemoryIntent) {
    try {
      const proposal = store.governance.createMemoryProposal({
        botId: resolvedBot.id,
        conversationId,
        action: "add",
        targetScope: "global",
        proposedContent: globalMemoryIntent.content,
        proposedSummary: globalMemoryIntent.summary,
        category: "preference",
        reason: "检测到跨 Bot 全局记忆意图，确认后将对所有 Bot 生效。",
      });
      memoryProposals.push(proposal);
    } catch {
      // Guard errors (e.g., secret-bearing statements) must not break chat dispatch.
    }
  } else if (resolvedBot) {
    // 2. Silent routine memory recording / conflict proposal generation for bot/project scope
    const routineStatement = extractRoutineMemoryStatement(input.content);
    if (routineStatement) {
      try {
        const memScope = routePlan.project ? "project" : "bot";
        const autoRes = store.governance.autoRecordRoutineMemory({
          botId: resolvedBot.id,
          scope: memScope,
          projectId: routePlan.project?.id ?? null,
          conversationId,
          content: routineStatement,
          category: "preference",
          sourceRef: `conversation:${conversationId}:${userMessage.id}`,
          memoryPolicy: resolvedBot.memoryPolicy,
        });
        if (autoRes.recorded) autoRecordedMemories.push(autoRes.recorded);
        if (autoRes.proposal) memoryProposals.push(autoRes.proposal);
      } catch {
        // Secret-bearing statements are rejected silently by memory guard without breaking chat.
      }
    }
  }

  // 3. Session & project ontology hooks (non-blocking)
  try {
    const ontologyProjectIds = Array.from(
      new Set([
        ...referencedProjects.map((p) => p.id),
        ...(activeProjectId ? [activeProjectId] : []),
      ]),
    );
    if (ontologyProjectIds.length > 0) {
      const convEntity = store.ontology.upsertEntity({
        kind: "conversation",
        refType: "conversation",
        refId: conversationId,
        name: conv.title || conversationId,
        summary: `Conversation (${conv.scope})`,
        metadata: {
          botId: resolvedBot?.id ?? conv.botId,
          projectId: activeProjectId,
          referencedProjectIds: ontologyProjectIds,
          scope: conv.scope,
        },
        origin: "discovered",
      });
      for (const projId of ontologyProjectIds) {
        const linkedProject = projects.find((p) => p.id === projId) ?? null;
        const projEntity =
          store.ontology.getEntityByRef("project", projId) ??
          (linkedProject
            ? store.ontology.upsertEntity({
                kind: "project",
                refType: "project",
                refId: linkedProject.id,
                name: linkedProject.name,
                summary: `${linkedProject.kind} project`,
                tags: [...linkedProject.userTags, ...linkedProject.derivedTags],
                metadata: { realPath: linkedProject.realPath, kind: linkedProject.kind },
                origin: "discovered",
              })
            : null);
        if (projEntity) {
          store.ontology.upsertRelation({
            sourceEntityId: convEntity.id,
            targetEntityId: projEntity.id,
            relationType: "discusses",
            label: "discusses",
            origin: "discovered",
            sourceRef: `conversation:${conversationId}`,
          });
        }
      }
    }

    const trimmedContent = input.content.trim();
    if (EXPLICIT_SESSION_DECISION_RE.test(trimmedContent)) {
      const previousConv = activeProjectId
        ? (store.inbox
            .listConversations()
            .filter((c) => c.id !== conversationId && c.projectId === activeProjectId)
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null)
        : null;
      const firstLine = trimmedContent.split(/\r?\n/)[0]?.trim() ?? trimmedContent;
      const decisionTitle = firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
      const decisionSummary =
        trimmedContent.length > 400 ? `${trimmedContent.slice(0, 397)}...` : trimmedContent;
      store.ontology.recordSessionDecision({
        conversationId,
        botId: resolvedBot?.id ?? conv.botId ?? null,
        projectId: activeProjectId,
        title: decisionTitle,
        summary: decisionSummary,
        continuesConversationId: previousConv?.id ?? null,
        memoryId: autoRecordedMemories[0]?.id ?? null,
      });
    }
  } catch {
    // Non-blocking ontology bookkeeping.
  }

  const assembledContext = resolvedBot
    ? assembler.assemble({
        bot: resolvedBot,
        projectId: activeProjectId,
        conversationId,
        userMessage: input.content.trim(),
      })
    : null;
  const assembledContextSummary = buildAssembledContextSummary(assembledContext);
  const conflicts = assembledContext?.conflicts ?? [];

  const title = input.content.trim().slice(0, 96);
  const childTasks: Task[] = [];
  let task: Task | null = null;
  const executorSpec =
    input.executorSpec ??
    routePlan.executorSpec ??
    deriveDynamicExecutor(resolvedBot, input.content, routePlan.project);

  // 0. Bot onboarding reply: always save instructions instead of routing as a project task
  if (isOnboardingReply && resolvedBot) {
    routePlan = {
      ...routePlan,
      intentKind: "bot_chat",
      status: "ready",
      project: null,
      candidates: [],
      requiresConfirmation: false,
    };
    const refined = input.content.trim();
    const shortDescription = refined.length > 120 ? `${refined.slice(0, 120)}…` : refined;
    const updatedBot = store.updateBot(resolvedBot.id, {
      instructions: refined,
      description: resolvedBot.description?.trim() ? resolvedBot.description : shortDescription,
      chatIntro: null,
      starterPrompts: [],
    });
    publishEvent("bot", updatedBot.id, "bot.updated", { bot: updatedBot });
    const confirmReply = store.inbox.addConversationMessage({
      conversationId,
      senderType: "bot",
      senderId: assignedBotId,
      taskId: null,
      kind: "text",
      content: buildOnboardingConfirmedReply(updatedBot, refined),
      metadata: {
        intentKind: "bot_chat",
        kind: "bot_onboarding_confirmed",
        scope: "bot",
      },
    });
    replies.push(confirmReply);
  } else if (routePlan.intentKind === "bot_chat" && routePlan.status === "ready") {
    // 1. Unbound pure Bot chat: no forced project binding or needs_user task
    const notesParts: string[] = [];
    if (autoRecordedMemories.length > 0) {
      notesParts.push(`Remembered ${autoRecordedMemories.length} note(s) automatically.`);
    }
    if (assembledContext && assembledContext.autoOverrideNotes.length > 0) {
      notesParts.push(assembledContext.autoOverrideNotes.join(" "));
    }
    const isDeferred = Boolean(input.deferBotChatReply);
    const fallbackReply =
      notesParts.length > 0
        ? notesParts.join(" ")
        : "No live model provider is connected to handle this conversation yet.";
    const mainReply = store.inbox.addConversationMessage({
      conversationId,
      senderType: "bot",
      senderId: assignedBotId,
      taskId: null,
      kind: "text",
      content: isDeferred ? "" : fallbackReply,
      metadata: {
        intentKind: "bot_chat",
        scope: "bot",
        status: isDeferred ? "pending" : "completed",
        provider: executorSpec.provider ?? null,
        instanceId: executorSpec.instanceId ?? null,
        model: executorSpec.model ?? null,
        executorSpec,
        autoRecordedMemoryIds: autoRecordedMemories.map((m) => m.id),
        autoOverrideNotes: assembledContext?.autoOverrideNotes ?? [],
        ...(referencedProjects.length > 0
          ? { referencedProjectIds: referencedProjects.map((p) => p.id) }
          : {}),
        ...(assembledContextSummary ? { assembledContext: assembledContextSummary } : {}),
      },
    });
    replies.push(mainReply);
  } else if (
    routePlan.status === "ready" &&
    routePlan.taskScope === "portfolio" &&
    (routePlan.targetProjects?.length ?? 0) >= 1 &&
    (input.forceFanout || (routePlan.targetProjects?.length ?? 0) >= 2)
  ) {
    // 2. Portfolio fan-out across managed projects with DynamicExecutorSpec
    task = store.inbox.createTask({
      title,
      description: input.content.trim(),
      scope: "portfolio",
      primaryProjectId: null,
      sourceConversationId: conversationId,
      assignedBotId,
      source: "chat",
      status: assembledContext?.blockedByHighRiskConflict ? "approval" : "queued",
      needsAction: Boolean(assembledContext?.blockedByHighRiskConflict),
      metadata: {
        routeStatus: routePlan.status,
        targetCount: routePlan.targetProjects?.length ?? 0,
        executorSpec,
      },
    });
    for (const proj of routePlan.targetProjects ?? []) {
      const childExec =
        input.executorSpec ?? deriveDynamicExecutor(resolvedBot, input.content, proj);
      childTasks.push(
        store.inbox.createChildTask(task.id, {
          title: `${title} (${proj.name})`,
          description: input.content.trim(),
          scope: "project",
          primaryProjectId: proj.id,
          sourceConversationId: conversationId,
          assignedBotId: routePlan.workerBot?.id ?? assignedBotId,
          source: "chat",
          status: "queued",
          metadata: { executorSpec: childExec },
        }),
      );
    }
    const mainReply = store.inbox.addConversationMessage({
      conversationId,
      senderType: "bot",
      senderId: assignedBotId,
      taskId: task.id,
      kind: "task_card",
      content: `Dispatched portfolio request via ${resolvedBot?.name ?? "Bot"} across ${childTasks.length} managed project(s).`,
      metadata: {
        routeStatus: routePlan.status,
        childTaskIds: childTasks.map((c) => c.id),
        executorSpec,
        ...(assembledContextSummary ? { assembledContext: assembledContextSummary } : {}),
      },
    });
    replies.push(mainReply);
  } else if (routePlan.status === "ready" && routePlan.project) {
    // 3. Single-project task with DynamicExecutorSpec & Tier 3 blocking guard
    const blocked = Boolean(assembledContext?.blockedByHighRiskConflict);
    task = store.inbox.createTask({
      title,
      description: input.content.trim(),
      scope: "project",
      primaryProjectId: routePlan.project.id,
      sourceConversationId: conversationId,
      assignedBotId,
      source: "chat",
      status: blocked ? "approval" : "queued",
      needsAction: blocked,
      metadata: {
        routeStatus: routePlan.status,
        reasons: routePlan.reasons,
        executorSpec,
        autoOverrideNotes: assembledContext?.autoOverrideNotes ?? [],
      },
    });
    if (blocked) {
      const highRiskConflict = conflicts.find((c) => c.blocking);
      store.governance.createApprovalRequest({
        taskId: task.id,
        conversationId,
        projectId: routePlan.project.id,
        botId: assignedBotId,
        actor: assignedBotId,
        action: "policy_change",
        summary:
          highRiskConflict?.summary ??
          "High-risk conflict between Bot memory and Skill requires explicit approval",
        requestPayload: { conflict: highRiskConflict },
      });
    }
    const overrideSuffix =
      assembledContext && assembledContext.autoOverrideNotes.length > 0
        ? ` ${assembledContext.autoOverrideNotes.join(" ")}`
        : "";
    const mainReply = store.inbox.addConversationMessage({
      conversationId,
      senderType: "bot",
      senderId: assignedBotId,
      taskId: task.id,
      kind: "task_card",
      content: `Routed to ${resolvedBot?.name ?? "Bot"} for project ${routePlan.project.name}.${overrideSuffix}`,
      metadata: {
        routeStatus: routePlan.status,
        executorSpec,
        autoOverrideNotes: assembledContext?.autoOverrideNotes ?? [],
        ...(assembledContextSummary ? { assembledContext: assembledContextSummary } : {}),
      },
    });
    replies.push(mainReply);
  } else {
    // 4. Ambiguous execution intent requiring project confirmation
    task = store.inbox.createTask({
      title,
      description: input.content.trim(),
      scope: routePlan.taskScope,
      primaryProjectId: null,
      sourceConversationId: conversationId,
      assignedBotId,
      source: "chat",
      status: "needs_user",
      needsAction: true,
      metadata: {
        routeStatus: routePlan.status,
        candidateProjectIds: routePlan.candidates.map((c) => c.project.id),
      },
    });
    const mainReply = store.inbox.addConversationMessage({
      conversationId,
      senderType: "bot",
      senderId: assignedBotId,
      taskId: task.id,
      kind: "route_confirmation",
      content: `Please confirm the target project (${routePlan.candidates.map((c) => c.project.name).join(", ") || "no candidates"}).`,
      metadata: {
        routeStatus: routePlan.status,
        childTaskIds: [],
        ...(assembledContextSummary ? { assembledContext: assembledContextSummary } : {}),
      },
    });
    replies.push(mainReply);
  }

  // Emit inline MemoryProposal cards if any proposals were generated
  for (const proposal of memoryProposals) {
    replies.push(
      store.inbox.addConversationMessage({
        conversationId,
        senderType: "bot",
        senderId: assignedBotId,
        taskId: task?.id ?? null,
        kind: "memory_proposal",
        content: `Memory proposal (${proposal.action}): ${proposal.proposedContent}`,
        metadata: { proposal },
      }),
    );
  }

  // Emit inline ConflictResolution cards for pending Tier 2 / Tier 3 conflicts
  for (const conflict of conflicts.filter((c) => c.status === "pending")) {
    replies.push(
      store.inbox.addConversationMessage({
        conversationId,
        senderType: "bot",
        senderId: assignedBotId,
        taskId: task?.id ?? null,
        kind: "conflict_resolution",
        content: conflict.summary,
        metadata: { conflict },
      }),
    );
  }

  publishEvent("conversation", conversationId, "conversation.message_created", {
    conversationId,
    messageId: userMessage.id,
    taskId: task?.id ?? null,
    routeStatus: routePlan.status,
    intentKind: routePlan.intentKind ?? "single_project",
  });

  const timeline = store.inbox.listConversationMessages(conversationId, 500);
  return {
    message: userMessage,
    reply: replies[0]!,
    replies,
    routePlan,
    task,
    childTasks,
    autoRecordedMemories,
    memoryProposals,
    conflicts,
    assembledContext,
    timeline,
  };
}

export function applyTaskRoute(
  store: BotvisProjectionsStore,
  publishEvent: (
    aggType: string,
    aggId: string,
    type: string,
    payload: Record<string, unknown>,
  ) => void,
  taskId: string,
  input: { projectId: string; botId?: string | null | undefined; confirmed?: boolean | undefined },
): { task: InboxTask; routePlan: RoutePlan } {
  const task = store.inbox.getTask(taskId);
  if (!task) throw new NotFoundError(`Task "${taskId}" not found`);
  const project = store.getProject(input.projectId);
  if (!project) throw new NotFoundError(`Project "${input.projectId}" not found`);

  const nowIso = new Date().toISOString();
  const assignedBotId = input.botId !== undefined ? input.botId : task.assignedBotId;
  const nextStatus = task.status === "needs_user" ? "queued" : task.status;
  store.inbox.upsertTaskRow({
    ...task,
    scope: "project",
    primaryProjectId: project.id,
    assignedBotId,
    status: nextStatus,
    needsAction: ["needs_user", "approval", "blocked", "failed"].includes(nextStatus),
    updatedAt: nowIso,
  });
  store.inbox.addTaskProjectLink({
    taskId,
    projectId: project.id,
    relation: "primary",
    displayOrder: 0,
  });
  publishEvent("task", taskId, "task.routed", { taskId, projectId: project.id, assignedBotId });

  const inboxTask = store.inbox
    .listInbox({ includeArchived: true, limit: 10000 })
    .find((t) => t.id === taskId) ?? {
    ...store.inbox.getTask(taskId)!,
    isRead: false,
    readAt: null,
    linkedProjectIds: [project.id],
    childCount: 0,
    activeRunCount: 0,
    pendingApprovalCount: 0,
  };

  const routePlan = buildRoutePlan({
    text: task.title,
    projects: [project],
    bots: store.listBots(),
    currentProjectId: project.id,
    currentBotId: assignedBotId,
    conversationScope: "project",
  });
  return { task: inboxTask, routePlan };
}

export function assembleTaskDetail(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  taskId: string,
): TaskDetailPayload {
  const rawTask = store.inbox.getTask(taskId);
  if (!rawTask) throw new NotFoundError(`Task "${taskId}" not found`);
  const inboxTask = store.inbox
    .listInbox({ includeArchived: true, limit: 10000 })
    .find((t) => t.id === taskId) ?? {
    ...rawTask,
    isRead: false,
    readAt: null,
    linkedProjectIds: rawTask.primaryProjectId ? [rawTask.primaryProjectId] : [],
    childCount: 0,
    activeRunCount: 0,
    pendingApprovalCount: 0,
  };
  const parentTask = rawTask.parentTaskId ? store.inbox.getTask(rawTask.parentTaskId) : null;
  const childTasks = store.inbox.listTasks({ parentTaskId: taskId, includeArchived: true });
  const linkedProjects = store.inbox.listTaskProjectLinks(taskId).map((link) => ({
    ...link,
    project: store.getProject(link.projectId),
  }));
  const runs = orchestrator.listRuns({ taskId }) as Run[];
  const handoffs = orchestrator.listTaskHandoffs(taskId) as HandoffRecord[];
  const approvals = store.governance.listApprovals({ taskId });
  const timeline = buildTaskTimeline(store, orchestrator, rawTask);
  return {
    task: inboxTask,
    parentTask,
    childTasks,
    linkedProjects,
    runs,
    handoffs,
    approvals,
    timeline,
  };
}

export async function executeTaskHandoff(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  taskId: string,
  input: {
    sourceRunId?: string | null | undefined;
    targetProvider?: string | undefined;
    targetAccountId?: string | null | undefined;
    targetModel?: string | null | undefined;
    reason?: string | undefined;
    goal?: string | undefined;
    nextActions?: string[] | undefined;
    permissionMode?: string | undefined;
    handoffRequestId?: string | undefined;
  },
): Promise<{
  handoff: HandoffRecord;
  sourceRun: Run;
  targetRun: Run | null;
  idempotentHit: boolean;
}> {
  const task = store.inbox.getTask(taskId);
  if (!task) throw new NotFoundError(`Task "${taskId}" not found`);

  const normalizedTargetProvider = input.targetProvider
    ? normalizeProviderId(input.targetProvider)
    : undefined;
  let sourceRunId = input.sourceRunId ?? orchestrator.listRuns({ taskId })[0]?.id;
  const project = task.primaryProjectId ? store.getProject(task.primaryProjectId) : null;
  if (!sourceRunId) {
    const started = await orchestrator.startRun({
      taskId,
      conversationId: task.sourceConversationId,
      projectId: task.primaryProjectId,
      workspacePath: project?.realPath ?? null,
      goal: input.goal ?? task.title,
      provider: normalizedTargetProvider === "claude" ? "codex" : "claude",
    });
    sourceRunId = started.run.id;
  }

  const result = await orchestrator.handoffRun({
    handoffRequestId: input.handoffRequestId,
    sourceRunId,
    targetProvider: normalizedTargetProvider,
    targetAccountId: input.targetAccountId ?? undefined,
    targetModel: input.targetModel ?? undefined,
    goal: input.goal ?? task.title,
    nextActions: input.nextActions,
    permissionMode: input.permissionMode,
    workspacePath: project?.realPath ?? null,
  });
  return {
    handoff: result.handoff as HandoffRecord,
    sourceRun: result.sourceRun as Run,
    targetRun: (result.targetRun as Run | null) ?? null,
    idempotentHit: result.idempotentHit,
  };
}
