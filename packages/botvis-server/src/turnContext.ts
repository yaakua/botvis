// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type {
  AssembledBotContext,
  BotMemoryEntry,
  BotProfile,
  Conversation,
  ProjectInstance,
  Schedule,
  Task,
  ThreadMemoryCitation,
  ThreadProjectHint,
} from "@botvis/contracts";
import { parseMentionsAndPaths } from "@botvis/discovery";
import { normalizeWorkspacePath, type MemoryLookup } from "@botvis/execution";
import { effectiveMemoryTopics, memoryBrief } from "@botvis/contracts/memory-topics";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  ProjectStoreV2,
  ThreadManagementService,
  registerTurnContextResolver,
} from "../../../apps/server/src/extensionApi.ts";
import type {
  TurnContext,
  TurnContextInput,
} from "../../../apps/server/src/orchestration-v2/TurnContext.ts";
import { buildBotProjectActionGuidance } from "./botProjectAction.ts";
import { captureUserMemory, inheritedSchedulePolicy } from "./memoryCapture.ts";
import { BotvisControlPlaneService, type BotvisControlPlane } from "./runtime.ts";

export type TurnContextProjectStoreLike = {
  readonly get: (
    projectId: ProjectId,
  ) => Effect.Effect<
    Option.Option<{ readonly workspaceRoot: string; readonly title?: string }>,
    unknown
  >;
};

export type TurnContextThreadsLike = {
  readonly getThreadShell: (threadId: ThreadId) => Effect.Effect<
    {
      readonly id?: ThreadId;
      readonly projectId: ProjectId;
      readonly worktreePath: string | null;
    } | null,
    unknown
  >;
};

export type ResolvedBotvisThreadTarget =
  | {
      readonly kind: "bot";
      readonly task?: Task | null;
      readonly bot: BotProfile | null;
      readonly conversation: Conversation | null;
      readonly project: ProjectInstance | null;
    }
  | {
      readonly kind: "project";
      readonly project: ProjectInstance | null;
      readonly projectId: string;
      readonly workspaceRoot: string | null;
    }
  | {
      readonly kind: "none";
    };

const HOST_THREAD_TAG_PREFIX = "host-thread:";
const BOTVIS_CHAT_HOST_PROJECT_ID = "botvis-chat-project";
const SYNTHETIC_PROJECT_THREAD_BOT_ID = "__botvis_project_thread__";

let registeredResolverCount = 0;

/** Returns whether `BotvisTurnContextLive` is currently registered with TurnContext. */
export function isBotvisTurnContextRegistered(): boolean {
  return registeredResolverCount > 0;
}

function safeNormalizePath(rawPath: string | null | undefined): string | null {
  if (!rawPath || !rawPath.trim()) return null;
  try {
    return normalizeWorkspacePath(rawPath);
  } catch {
    return rawPath.trim().replace(/\/+$/, "");
  }
}

function hashText(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function composeMarker(stableText: string, dynamicText: string): string {
  return `${hashText(stableText)}:${hashText(dynamicText)}`;
}

function splitMarker(marker: string | undefined): readonly [string, string] | null {
  if (!marker) return null;
  const parts = marker.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

function resolveDeltaUpdate(
  deliveredMarker: string | undefined,
  stableText: string,
  dynamicText: string,
): string | undefined {
  const previous = splitMarker(deliveredMarker);
  if (!previous) return undefined;
  const [prevStable, prevDynamic] = previous;
  const nextStable = hashText(stableText);
  const nextDynamic = hashText(dynamicText);
  if (prevStable !== nextStable)
    return [
      "[Botvis] Replace previous instructions and memories from Botvis with this context.",
      stableText,
      dynamicText,
    ]
      .filter(Boolean)
      .join("\n\n");
  if (prevDynamic === nextDynamic) return "";
  return dynamicText || "[Botvis] No additional task-specific context applies to this turn.";
}

function memoryOverflowNotice(overflow: boolean) {
  return overflow
    ? {
        notice: {
          code: "botvis_memory_budget",
          title: "Some saved memories did not fit",
          message:
            "Locked constraints were kept. Shorten other always-loaded entries or change their loading mode to on demand.",
        },
      }
    : {};
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .replace(/^@/, "")
    .replace(/[.,!?;:]+$/, "")
    .toLocaleLowerCase();
}

function projectMatchesToken(project: ProjectInstance, token: string): boolean {
  const normalized = normalizeToken(token);
  if (!normalized) return false;
  const candidates = [
    project.id,
    project.name,
    ...project.aliases,
    NodePath.basename(project.realPath),
  ].map((entry) => entry.trim().toLocaleLowerCase());
  return candidates.includes(normalized);
}

const QUOTED_MENTION_RE = /(?:^|[^A-Za-z0-9_.+-])@"((?:\\.|[^"\\])+)"/gu;
const UNQUOTED_MENTION_RE = /(?:^|[^A-Za-z0-9_.+-])@([^\s,，。；;！!？?()（）[\]{}"']+)/gu;

function extractInlineMentionTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(QUOTED_MENTION_RE)) {
    const raw = match[1]?.replace(/\\(.)/gu, "$1").trim();
    if (raw) tokens.push(raw);
  }
  for (const match of text.matchAll(UNQUOTED_MENTION_RE)) {
    const raw = match[1]?.replace(/[.,!?;:，。；！？]+$/u, "").trim();
    if (raw) tokens.push(raw);
  }
  return tokens;
}

function botMatchesToken(bot: BotProfile, token: string): boolean {
  const normalized = token.trim().toLocaleLowerCase();
  if (!normalized) return false;
  const compact = normalized.replace(/\s+/g, "");
  const nameLower = bot.name.trim().toLocaleLowerCase();
  const idLower = bot.id.trim().toLocaleLowerCase();
  return (
    nameLower === normalized || nameLower.replace(/\s+/g, "") === compact || idLower === normalized
  );
}

function extractProjectHintsFromText(
  text: string,
  bots: BotProfile[],
  projects: ProjectInstance[],
): ProjectInstance[] {
  const activeProjects = projects.filter((p) => p.status === "active");
  if (!text.trim() || activeProjects.length === 0) return [];
  const mentions = parseMentionsAndPaths(text, bots, activeProjects);
  const candidateTokens = [...(mentions.projectTokens ?? []), ...extractInlineMentionTokens(text)];
  const matched: ProjectInstance[] = [];
  const seen = new Set<string>();
  for (const token of candidateTokens) {
    for (const proj of activeProjects) {
      if (!seen.has(proj.id) && projectMatchesToken(proj, token)) {
        seen.add(proj.id);
        matched.push(proj);
      }
    }
  }
  return matched;
}

function extractBotHintsFromText(
  text: string,
  bots: BotProfile[],
  projects: ProjectInstance[],
  excludeBotId?: string | null,
): BotProfile[] {
  const enabledBots = bots.filter((b) => b.enabled && b.id !== excludeBotId);
  if (!text.trim() || enabledBots.length === 0) return [];
  const mentions = parseMentionsAndPaths(text, enabledBots, projects);
  const candidateTokens = [...(mentions.botTokens ?? []), ...extractInlineMentionTokens(text)];
  const matched: BotProfile[] = [];
  const seen = new Set<string>();
  for (const token of candidateTokens) {
    for (const bot of enabledBots) {
      if (!seen.has(bot.id) && botMatchesToken(bot, token)) {
        seen.add(bot.id);
        matched.push(bot);
      }
    }
  }
  return matched;
}

function formatMentionedBotHintSection(mentionedBots: ReadonlyArray<BotProfile>): string {
  const details = mentionedBots
    .slice(0, 5)
    .map((bot) => {
      const desc = bot.description?.trim() ? `, role: ${bot.description.trim()}` : "";
      return `${bot.name} (id: ${bot.id}${desc})`;
    })
    .join("; ");
  return `[Mentioned Bot Context] Referenced Bot(s): ${details}. Handle the user's request directly in this conversation first using the full current context. If the user wants to sync information, collaborate, or delegate work to a mentioned Bot, synthesize the relevant self-contained context and call \`botvis_dispatch_bot_task\` with that Bot's id.`;
}

function scheduleMatchesToken(schedule: Schedule, token: string): boolean {
  const normalized = token
    .trim()
    .normalize("NFC")
    .replace(/^botvis-schedule:/i, "")
    .trim()
    .toLocaleLowerCase();
  if (!normalized) return false;
  const compact = normalized.replace(/\s+/g, "");
  const nameLower = schedule.name.trim().normalize("NFC").toLocaleLowerCase();
  const idLower = schedule.id.trim().toLocaleLowerCase();
  return (
    nameLower === normalized || nameLower.replace(/\s+/g, "") === compact || idLower === normalized
  );
}

function extractScheduleHintsFromText(
  text: string,
  schedules: ReadonlyArray<Schedule>,
): Schedule[] {
  if (!text.trim() || schedules.length === 0) return [];
  const candidateTokens = extractInlineMentionTokens(text);
  const matched: Schedule[] = [];
  const seen = new Set<string>();
  for (const token of candidateTokens) {
    for (const schedule of schedules) {
      if (!seen.has(schedule.id) && scheduleMatchesToken(schedule, token)) {
        seen.add(schedule.id);
        matched.push(schedule);
      }
    }
  }
  return matched;
}

function formatMentionedScheduleHintSection(mentionedSchedules: ReadonlyArray<Schedule>): string {
  const blocks = mentionedSchedules.slice(0, 5).map((schedule) => {
    const promptBody =
      schedule.promptTemplate.length > 4000
        ? `${schedule.promptTemplate.slice(0, 4000)}\n...(truncated; call botvis_list_schedules for full template)`
        : schedule.promptTemplate;
    return [
      `- ${schedule.name} (id: ${schedule.id})`,
      `  status: ${schedule.enabled ? "enabled" : "paused"}, cron: ${schedule.cron}, timezone: ${schedule.timezone}, projectScopeMode: ${schedule.projectScopeMode ?? "inherit_bot"}`,
      `  policy: concurrency=${schedule.concurrencyPolicy}, misfire=${schedule.misfirePolicy}, inheritBotMemory=${schedule.inheritBotMemory !== false}, inheritBotSkills=${schedule.inheritBotSkills !== false}`,
      `  promptTemplate:\n${promptBody}`,
    ].join("\n");
  });
  return [
    "[Mentioned Schedule Context] Referenced scheduled task(s) managed by this Bot:",
    ...blocks,
    "Decide yourself how to fulfill the user's request: update the schedule configuration or promptTemplate directly via `botvis_update_schedule` (takes effect immediately; report clearly which fields changed), dispatch a project sub-task via `botvis_dispatch_project_task` if referenced repository files/scripts need changes, or do both.",
  ].join("\n");
}

function collectCitations(assembled: AssembledBotContext | null): ThreadMemoryCitation[] {
  if (!assembled) return [];
  const entries: BotMemoryEntry[] = [
    ...assembled.globalMemories,
    ...assembled.botMemories,
    ...assembled.projectMemories,
    ...assembled.relatedProjectMemories,
    ...assembled.conversationMemories,
    ...assembled.taskMemories,
  ];
  const deduped = new Map<string, ThreadMemoryCitation>();
  for (const mem of entries) {
    if (deduped.has(mem.id)) continue;
    const content =
      mem.recallReason === "always"
        ? (mem.content ?? mem.summary ?? mem.contentRef).trim()
        : memoryBrief(mem);
    if (!content) continue;
    deduped.set(mem.id, {
      id: mem.id,
      scope: mem.scope,
      topics: effectiveMemoryTopics(mem),
      recallReason: mem.recallReason,
      ...(mem.category !== undefined ? { category: mem.category } : {}),
      ...(mem.summary !== undefined
        ? { summary: mem.recallReason === "always" ? (mem.summary ?? null) : content }
        : {}),
      content,
      ...(mem.projectId !== undefined ? { projectId: mem.projectId ?? null } : {}),
    });
  }
  return Array.from(deduped.values());
}

function findConversationForBot(conversations: Conversation[], botId: string): Conversation | null {
  const byBot = conversations
    .filter((conv) => conv.botId === botId)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return byBot[0] ?? null;
}

/** Resolves whether a thread belongs to a Bot conversation, a repo Project View, or neither. */
export const resolveBotvisThreadTarget = Effect.fn("BotvisTurnContext.resolveTarget")(function* (
  cp: BotvisControlPlane,
  rawThreadId: string,
  fallbackProjectId?: string | null,
  projectStoreOpt: Option.Option<TurnContextProjectStoreLike> = Option.none(),
  threadsOpt: Option.Option<TurnContextThreadsLike> = Option.none(),
): Effect.fn.Return<ResolvedBotvisThreadTarget> {
  const threadId = rawThreadId.trim();
  if (threadId.startsWith("botvis:task:")) {
    const task = cp.store.inbox.getTask(threadId.slice("botvis:task:".length));
    if (!task) return { kind: "none" } satisfies ResolvedBotvisThreadTarget;
    return {
      kind: "bot",
      task,
      bot: task.assignedBotId ? cp.store.getBot(task.assignedBotId) : null,
      conversation: null,
      project: task.primaryProjectId ? cp.store.getProject(task.primaryProjectId) : null,
    } satisfies ResolvedBotvisThreadTarget;
  }
  if (!threadId) {
    return { kind: "none" } satisfies ResolvedBotvisThreadTarget;
  }

  const conversations = cp.store.inbox.listConversations();
  const bots = cp.store.listBots();
  const allProjects = cp.store.listProjects();

  if (threadId.startsWith("botvis:conv:")) {
    const rest = threadId.slice("botvis:conv:".length);
    const colonIdx = rest.indexOf(":");
    const convId = colonIdx >= 0 ? rest.slice(0, colonIdx) : rest;
    const conversation = conversations.find((conv) => conv.id === convId) ?? null;
    if (!conversation) return { kind: "none" } satisfies ResolvedBotvisThreadTarget;
    const bot = conversation?.botId ? cp.store.getBot(conversation.botId) : null;
    const boundProject = conversation?.projectId
      ? (allProjects.find((p) => p.id === conversation.projectId) ?? null)
      : null;
    return {
      kind: "bot",
      bot,
      conversation,
      project: boundProject,
    } satisfies ResolvedBotvisThreadTarget;
  }

  const hostTaggedBot =
    bots.find((b) => {
      const tags = b.tags ?? [];
      return (
        tags.includes(`${HOST_THREAD_TAG_PREFIX}${threadId}`) ||
        (threadId.startsWith(HOST_THREAD_TAG_PREFIX) &&
          (tags.includes(threadId) ||
            tags.includes(
              `${HOST_THREAD_TAG_PREFIX}${threadId.slice(HOST_THREAD_TAG_PREFIX.length)}`,
            )))
      );
    }) ?? null;

  if (hostTaggedBot || threadId.startsWith(HOST_THREAD_TAG_PREFIX)) {
    const conversation = hostTaggedBot
      ? findConversationForBot(conversations, hostTaggedBot.id)
      : (conversations.find((conv) => conv.id === threadId) ?? null);
    const bot = hostTaggedBot ?? (conversation?.botId ? cp.store.getBot(conversation.botId) : null);
    const boundProject = conversation?.projectId
      ? (allProjects.find((p) => p.id === conversation.projectId) ?? null)
      : null;
    return {
      kind: "bot",
      bot,
      conversation,
      project: boundProject,
    } satisfies ResolvedBotvisThreadTarget;
  }

  const matchingConversation = conversations.find((conv) => conv.id === threadId) ?? null;
  if (matchingConversation) {
    const bot = matchingConversation.botId ? cp.store.getBot(matchingConversation.botId) : null;
    const boundProject = matchingConversation.projectId
      ? (allProjects.find((p) => p.id === matchingConversation.projectId) ?? null)
      : null;
    return {
      kind: "bot",
      bot,
      conversation: matchingConversation,
      project: boundProject,
    } satisfies ResolvedBotvisThreadTarget;
  }

  // Project View threads
  const shell = Option.isSome(threadsOpt)
    ? yield* threadsOpt.value
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.orElseSucceed(() => null))
    : null;

  const effectiveProjectId = shell?.projectId
    ? String(shell.projectId)
    : (fallbackProjectId?.trim() ?? "");

  if (!effectiveProjectId || effectiveProjectId === BOTVIS_CHAT_HOST_PROJECT_ID) {
    return { kind: "none" } satisfies ResolvedBotvisThreadTarget;
  }

  let workspaceRoot: string | null = null;
  let hasKnownHostProjectRow = false;
  if (Option.isSome(projectStoreOpt)) {
    const rowOpt = yield* projectStoreOpt.value
      .get(ProjectId.make(effectiveProjectId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(rowOpt)) {
      hasKnownHostProjectRow = true;
      workspaceRoot = safeNormalizePath(rowOpt.value.workspaceRoot);
    }
  }
  if (!workspaceRoot && shell?.worktreePath) {
    workspaceRoot = safeNormalizePath(shell.worktreePath);
  }

  const matchedBotvisProject =
    allProjects.find((p) => p.id === effectiveProjectId) ??
    (workspaceRoot
      ? allProjects.find(
          (p) =>
            safeNormalizePath(p.workspaceRoot) === workspaceRoot ||
            safeNormalizePath(p.realPath) === workspaceRoot,
        )
      : undefined) ??
    null;

  if (!shell && !hasKnownHostProjectRow && !matchedBotvisProject) {
    return { kind: "none" } satisfies ResolvedBotvisThreadTarget;
  }

  return {
    kind: "project",
    project: matchedBotvisProject,
    projectId: matchedBotvisProject?.id ?? effectiveProjectId,
    workspaceRoot:
      workspaceRoot ??
      (matchedBotvisProject
        ? safeNormalizePath(matchedBotvisProject.workspaceRoot || matchedBotvisProject.realPath)
        : null),
  } satisfies ResolvedBotvisThreadTarget;
});

function buildProjectViewBasePrompt(input: {
  readonly project: ProjectInstance | null;
  readonly projectId: string;
  readonly workspaceRoot: string | null;
}): string {
  const locationLine = input.project
    ? `Project: ${input.project.name} (${input.project.id}, path: ${input.project.realPath})`
    : input.workspaceRoot
      ? `Workspace: ${input.workspaceRoot} (${input.projectId})`
      : `Project ID: ${input.projectId}`;

  return [
    "[Botvis Project Memory, Ontology & Cross-Project Dispatch]",
    locationLine,
    "Botvis tools available in this session:",
    "- `botvis_list_projects`: discover registered local workspace projects across this environment.",
    "- `botvis_list_bots`: discover enabled Bots you can collaborate with or delegate specialized work to.",
    "- `botvis_dispatch_project_task`: dispatch or propose cross-project work to one or more registered projects.",
    "- `botvis_dispatch_bot_task`: delegate a task directly to an enabled Bot in its own conversation.",
    "- `botvis_list_schedules` / `botvis_create_schedule` / `botvis_update_schedule` / `botvis_delete_schedule`: inspect, create, update, or delete Bot scheduled tasks.",
    "- `botvis_list_quick_commands` / `botvis_propose_quick_commands`: inspect existing Quick Commands or propose new reusable commands.",
    "- `botvis_list_ssh_hosts` / `botvis_ssh_exec` / `botvis_ssh_read_file` / `botvis_ssh_write_file`: inspect and operate on saved lightweight (no-install) SSH servers.",
  ].join("\n");
}

function makeSyntheticProjectThreadBot(): BotProfile {
  return {
    id: SYNTHETIC_PROJECT_THREAD_BOT_ID,
    name: "Project Assistant",
    enabled: true,
    tags: [],
    createdAt: "",
    updatedAt: "",
    memoryPolicy: {
      inheritGlobalMemory: true,
      shareProjectMemory: true,
      autoRecordRoutineFacts: false,
      confirmOnConflictUpdate: true,
      confirmOnForget: true,
      confirmOnCrossProjectPromote: true,
    },
  };
}

function persistAndBroadcastTurnEnrichment(
  cp: BotvisControlPlane,
  input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly botId: string | null;
    readonly projectId: string | null;
    readonly conversationId: string | null;
    readonly assembled: AssembledBotContext | null;
    readonly hintProjects: ProjectInstance[];
    readonly proposalIds: string[];
  },
): void {
  const citations = collectCitations(input.assembled);
  const ontologyHighlights = input.assembled?.ontologyHighlights.slice(0, 12) ?? [];
  const projectHints: ThreadProjectHint[] = input.hintProjects.map((p) => ({
    id: p.id,
    name: p.name,
    workspaceRoot: p.workspaceRoot || p.realPath,
  }));
  const referencedProjectIds = input.hintProjects.map((p) => p.id);

  if (
    citations.length === 0 &&
    ontologyHighlights.length === 0 &&
    projectHints.length === 0 &&
    input.proposalIds.length === 0
  ) {
    return;
  }

  cp.store.inbox.upsertThreadTurnContext({
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    patch: {
      ...(citations.length > 0 ? { citations } : {}),
      ...(ontologyHighlights.length > 0 ? { ontologyHighlights } : {}),
      ...(projectHints.length > 0 ? { projectHints } : {}),
      ...(referencedProjectIds.length > 0 ? { referencedProjectIds } : {}),
      ...(input.proposalIds.length > 0 ? { memoryProposalIds: input.proposalIds } : {}),
    },
  });

  cp.publishDomainEvent("thread", input.threadId, "thread.context_updated", {
    threadId: input.threadId,
    messageId: input.messageId,
    botId: input.botId,
    projectId: input.projectId,
    conversationId: input.conversationId,
  });
}

function recordTurnMemory(
  cp: BotvisControlPlane,
  input: TurnContextInput,
  bot: BotProfile | null,
  conversationId: string | null,
  projectId: string | null,
) {
  // The bridge submits scheduled, delegated and already-captured HTTP messages as user turns.
  if (
    input.createdBy !== "user" ||
    input.interactionMode === "plan" ||
    /^(?:botvis:|scheduled-task-message:)/u.test(String(input.messageId)) ||
    String(input.threadId).startsWith("botvis:task:")
  )
    return [];
  if (
    bot?.tags?.includes("source:tasks-bot") &&
    !String(input.threadId).startsWith("botvis:conv:") &&
    /^remember\s*:/iu.test(input.text.trim())
  )
    return [];
  const { recorded, proposal } = captureUserMemory(cp.store, {
    bot,
    projectId,
    conversationId,
    text: input.text,
    sourceRef: `turn:${input.threadId}:${input.messageId}`,
  });
  if (recorded) {
    cp.publishDomainEvent("memory", recorded.id, "memory.saved", { memory: recorded });
  }
  if (!proposal) return [];
  cp.publishDomainEvent("memory_proposal", proposal.id, "memory_proposal.created", { proposal });
  return [proposal.id];
}

function resolveBotMemoryScope(
  cp: BotvisControlPlane,
  target: Extract<ResolvedBotvisThreadTarget, { kind: "bot" }>,
  query: string,
  messageId?: string,
) {
  const bot = target.bot;
  const managedProjects = bot
    ? cp.store.resolveBotManagedProjects(bot)
    : cp.store.listProjects("active");
  const hintProjects = extractProjectHintsFromText(query, cp.store.listBots(), managedProjects);
  const conversationId = target.conversation?.id ?? null;
  const reply = messageId?.startsWith("botvis:msg:")
    ? cp.store.inbox.getConversationMessage(
        messageId.slice("botvis:msg:".length).replace(/:attempt:\d+$/u, ""),
      )
    : null;
  const taskId =
    target.task?.id ??
    (reply?.conversationId === conversationId ? reply?.taskId : null) ??
    (conversationId?.startsWith("conv_sched_") ? conversationId.slice("conv_sched_".length) : null);
  const candidate = taskId ? cp.store.inbox.getTask(taskId) : null;
  const task =
    candidate && (candidate.assignedBotId ?? null) === (bot?.id ?? null) ? candidate : null;
  const { scheduled, includeMemories, includeSkills } = inheritedSchedulePolicy(
    cp.store,
    task,
    conversationId,
  );
  const resolvedIds = task?.metadata?.resolvedProjectIds;
  const explicitProject =
    task?.primaryProjectId ??
    target.project?.id ??
    target.conversation?.projectId ??
    (Array.isArray(resolvedIds) && resolvedIds.length === 1 && typeof resolvedIds[0] === "string"
      ? resolvedIds[0]
      : null) ??
    (hintProjects.length === 1 ? hintProjects[0]!.id : null);
  const allowedProjectIds = new Set(managedProjects.map((p) => p.id));
  const selected =
    explicitProject ?? (!scheduled && managedProjects.length === 1 ? managedProjects[0]!.id : null);
  const projectId = selected && allowedProjectIds.has(selected) ? selected : null;
  return {
    managedProjects,
    hintProjects,
    scheduled,
    ambiguousProject:
      !!(explicitProject && !projectId) ||
      (!explicitProject &&
        (hintProjects.length > 1 || extractInlineMentionTokens(query).length > 0)),
    captureProjectId: explicitProject ? projectId : null,
    scope: {
      bot: bot ?? makeSyntheticProjectThreadBot(),
      projectId,
      conversationId,
      taskId: task?.id ?? null,
      userMessage: query,
      allowedProjectIds,
      includeMemories,
      includeSkills: !!bot && includeSkills,
    },
  };
}

const threadMemoryScope = Effect.fn("BotvisTurnContext.memoryScope")(function* (
  cp: BotvisControlPlane,
  threadId: string,
  query: string,
) {
  const projects = yield* Effect.serviceOption(ProjectStoreV2);
  const threads = yield* Effect.serviceOption(ThreadManagementService);
  const target = yield* resolveBotvisThreadTarget(cp, threadId, null, projects, threads);
  if (target.kind === "none") return null;
  // A Bot conversation can temporarily run a delegated task with stricter memory settings.
  let messageId: string | undefined;
  if (target.kind === "bot" && target.conversation && Option.isSome(threads)) {
    const id = ThreadId.make(threadId);
    const shell = yield* threads.value.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
    if (!shell) return null;
    if (shell.activeRunId) {
      const records = yield* threads.value
        .getThreadRecords(id, ["runs"], { runIds: [shell.activeRunId] })
        .pipe(Effect.orElseSucceed(() => null));
      messageId = records?.runs.find((run) => run.id === shell.activeRunId)?.userMessageId;
      if (!messageId) return null;
    }
  }
  if (target.kind === "bot") {
    const { scope, ambiguousProject } = resolveBotMemoryScope(cp, target, query, messageId);
    // A read by ID can omit the @project that selected this turn's summary.
    if (messageId && !scope.projectId && scope.includeMemories && !ambiguousProject) {
      const projectId = cp.store.inbox.getThreadTurnProjectId(threadId, messageId);
      if (projectId && scope.allowedProjectIds.has(projectId)) return { ...scope, projectId };
    }
    return scope;
  }
  return {
    bot: makeSyntheticProjectThreadBot(),
    projectId: target.project?.id,
    userMessage: query,
    allowedProjectIds: new Set(target.project ? [target.project.id] : []),
  };
});

export const searchThreadMemories = Effect.fn("BotvisTurnContext.searchMemories")(function* (
  cp: BotvisControlPlane,
  threadId: string,
  query: string,
) {
  if (!query.trim()) return [];
  const scope = yield* threadMemoryScope(cp, threadId, query);
  return scope ? cp.contextAssembler.search(scope) : [];
});

export const lookupThreadMemories = Effect.fn("BotvisTurnContext.lookupMemories")(function* (
  cp: BotvisControlPlane,
  threadId: string,
  request: MemoryLookup,
  query = "",
) {
  const scope = yield* threadMemoryScope(cp, threadId, query);
  return scope ? cp.contextAssembler.lookup(scope, request) : { items: [] };
});

/**
 * Resolves turn context for Botvis Bot threads and Project View threads.
 * Exposed directly for focused unit testing alongside `BotvisTurnContextLive`.
 */
export const resolveBotvisTurnContext = Effect.fn("BotvisTurnContext.resolve")(function* (
  cp: BotvisControlPlane,
  input: TurnContextInput,
  projectStoreOpt: Option.Option<TurnContextProjectStoreLike> = Option.none(),
  threadsOpt: Option.Option<TurnContextThreadsLike> = Option.none(),
): Effect.fn.Return<TurnContext, Error> {
  const threadId = String(input.threadId);
  const target = yield* resolveBotvisThreadTarget(
    cp,
    threadId,
    String(input.projectId),
    projectStoreOpt,
    threadsOpt,
  );

  if (target.kind === "none") {
    return { text: "" };
  }

  const allBots = cp.store.listBots();
  const allProjects = cp.store.listProjects();

  if (target.kind === "bot") {
    const activeProjects = allProjects.filter((p) => p.status === "active");
    const { scope, scheduled, ambiguousProject, captureProjectId, managedProjects, hintProjects } =
      resolveBotMemoryScope(cp, target, input.text, String(input.messageId));
    const mentionedBots = extractBotHintsFromText(
      input.text,
      allBots,
      activeProjects,
      target.bot?.id ?? null,
    );
    const botSchedules = target.bot ? cp.store.schedules.listSchedules(target.bot.id) : [];
    const mentionedSchedules = extractScheduleHintsFromText(input.text, botSchedules);
    const activeProjectId = scope.projectId;
    const proposalIds =
      scheduled || ambiguousProject
        ? []
        : recordTurnMemory(cp, input, target.bot, scope.conversationId, captureProjectId);
    const rendered = cp.contextAssembler.assembleForTurn(scope);
    const assembled = rendered.context;

    persistAndBroadcastTurnEnrichment(cp, {
      threadId,
      messageId: String(input.messageId),
      botId: target.bot?.id ?? null,
      projectId: activeProjectId,
      conversationId: target.conversation?.id ?? null,
      assembled,
      hintProjects,
      proposalIds,
    });

    const stableSections: string[] = [];
    const instructions = target.bot?.instructions?.trim();
    if (instructions) {
      stableSections.push(`[Role: ${target.bot?.name ?? "Bot"}]\n${instructions}`);
    }
    const baseGuidance = buildBotProjectActionGuidance(managedProjects);
    if (baseGuidance) {
      stableSections.push(baseGuidance);
    }

    if (rendered.stableText) stableSections.push(rendered.stableText);
    const dynamicSections: string[] = [];
    if (rendered.dynamicText) dynamicSections.push(rendered.dynamicText);
    const activeHints = hintProjects.filter((p) => p.status === "active").slice(0, 5);
    if (activeHints.length > 0) {
      const names = activeHints.map((p) => `${p.name} (${p.id}, path: ${p.realPath})`).join(", ");
      dynamicSections.push(
        `[Workspace Context Note] Optional reference project hint(s): ${names}. Treat mentioned projects as context first and decide yourself whether to handle the request directly or dispatch a project task via \`botvis_dispatch_project_task\`.`,
      );
    }
    if (mentionedBots.length > 0) {
      dynamicSections.push(formatMentionedBotHintSection(mentionedBots));
    }
    if (mentionedSchedules.length > 0) {
      dynamicSections.push(formatMentionedScheduleHintSection(mentionedSchedules));
    }

    const stableText = stableSections.join("\n\n");
    const dynamicText = dynamicSections.join("\n\n");
    const text = [stableText, dynamicText].filter((s) => s.length > 0).join("\n\n");
    if (!text && !input.deliveredMarker) return { text: "" };

    const marker = composeMarker(stableText, dynamicText);
    const update = resolveDeltaUpdate(input.deliveredMarker, stableText, dynamicText);
    return {
      text,
      marker,
      ...memoryOverflowNotice(rendered.permanentOverflow),
      ...(update !== undefined ? { update } : {}),
    };
  }

  // Project View thread
  const activeProjectId = target.project?.id ?? null;
  const activeProjects = allProjects.filter((p) => p.status === "active");
  const hintProjects = extractProjectHintsFromText(input.text, allBots, activeProjects).filter(
    (p) => p.id !== activeProjectId,
  );
  const mentionedBots = extractBotHintsFromText(input.text, allBots, activeProjects);

  const proposalIds = recordTurnMemory(cp, input, null, null, activeProjectId);
  const rendered = cp.contextAssembler.assembleForTurn({
    bot: makeSyntheticProjectThreadBot(),
    projectId: activeProjectId,
    userMessage: input.text,
    includeSkills: false,
    maxChars: 3000,
    allowedProjectIds: new Set(activeProjectId ? [activeProjectId] : []),
  });
  const assembled = rendered.context;

  persistAndBroadcastTurnEnrichment(cp, {
    threadId,
    messageId: String(input.messageId),
    botId: null,
    projectId: activeProjectId,
    conversationId: null,
    assembled,
    hintProjects,
    proposalIds,
  });

  const baseText = buildProjectViewBasePrompt({
    project: target.project,
    projectId: target.projectId,
    workspaceRoot: target.workspaceRoot,
  });

  const stableText = [baseText, rendered.stableText].filter(Boolean).join("\n\n");
  const dynamicSections: string[] = [];
  if (rendered.dynamicText) dynamicSections.push(rendered.dynamicText);
  const activeHints = hintProjects.slice(0, 5);
  if (activeHints.length > 0) {
    const names = activeHints.map((p) => `${p.name} (${p.id}, path: ${p.realPath})`).join(", ");
    dynamicSections.push(`[Cross-Project Reference Hint(s)] ${names}`);
  }
  if (mentionedBots.length > 0) {
    dynamicSections.push(formatMentionedBotHintSection(mentionedBots));
  }

  const dynamicText = dynamicSections.join("\n\n");
  const text = [stableText, dynamicText].filter((s) => s.length > 0).join("\n\n");
  const marker = composeMarker(stableText, dynamicText);
  const update = resolveDeltaUpdate(input.deliveredMarker, stableText, dynamicText);

  return {
    text,
    marker,
    ...memoryOverflowNotice(rendered.permanentOverflow),
    ...(update !== undefined ? { update } : {}),
  };
});

/** Registers the Botvis TurnContext resolver inside the server runtime. */
export const BotvisTurnContextLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const cp = yield* BotvisControlPlaneService;
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStoreV2);
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        registeredResolverCount += 1;
      }),
      () =>
        Effect.sync(() => {
          registeredResolverCount = Math.max(0, registeredResolverCount - 1);
        }),
    );

    yield* registerTurnContextResolver((input) =>
      resolveBotvisTurnContext(cp, input, projectStoreOpt, threadsOpt),
    );
  }),
);
