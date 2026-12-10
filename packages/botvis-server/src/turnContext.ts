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
  ThreadMemoryCitation,
  ThreadProjectHint,
} from "@botvis/contracts";
import { parseMentionsAndPaths } from "@botvis/discovery";
import { formatAssembledContextPrompt, normalizeWorkspacePath } from "@botvis/execution";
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

const EXPLICIT_GLOBAL_MEMORY_RE =
  /(?:全局记住|让所有\s*(?:bot|机器人|助手)\s*(?:都)?记住|所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|记住我(?:.*?(?:所有|全局|跨))|remember\s+globally|global\s+memory|for\s+all\s+bots|all\s+bots\s+(?:should\s+)?(?:know|remember))/i;

const GLOBAL_MEMORY_PREFIX_RE =
  /^(?:please\s+|请\s*)?(?:全局记住|让所有\s*(?:bot|机器人|助手)\s*(?:都)?记住|所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|remember\s+globally|global\s+memory|for\s+all\s+bots|all\s+bots\s+(?:should\s+)?(?:know|remember)(?:\s+that)?)\s*[:：,，]?\s*/i;

let registeredResolverCount = 0;

/** Returns whether `BotvisTurnContextLive` is currently registered with TurnContext. */
export function isBotvisTurnContextRegistered(): boolean {
  return registeredResolverCount > 0;
}

/** Detects explicit user requests to persist a preference across all Bots. */
export function extractGlobalMemoryIntent(
  text: string,
): { readonly content: string; readonly summary: string } | null {
  const trimmed = text.trim();
  if (!trimmed || !EXPLICIT_GLOBAL_MEMORY_RE.test(trimmed)) return null;
  const stripped = trimmed.replace(GLOBAL_MEMORY_PREFIX_RE, "").trim();
  const content = stripped.length > 0 ? stripped : trimmed;
  const firstLine = content.split(/\r?\n/)[0]?.trim() ?? content;
  const summary = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
  return { content, summary };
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
  if (prevStable !== nextStable) return undefined;
  if (prevDynamic === nextDynamic) return "";
  return dynamicText;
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
    const content = (mem.content ?? mem.summary ?? mem.contentRef).trim();
    if (!content) continue;
    deduped.set(mem.id, {
      id: mem.id,
      scope: mem.scope,
      ...(mem.category !== undefined ? { category: mem.category } : {}),
      ...(mem.summary !== undefined ? { summary: mem.summary ?? null } : {}),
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
) {
  const threadId = rawThreadId.trim();
  if (!threadId || threadId.startsWith("botvis:task:")) {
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

function tryCreateGlobalMemoryProposal(
  cp: BotvisControlPlane,
  input: {
    readonly turnInput: TurnContextInput;
    readonly botId: string;
    readonly conversationId: string | null;
    readonly projectId: string | null;
  },
): string[] {
  if (input.turnInput.createdBy !== "user") return [];
  const intent = extractGlobalMemoryIntent(input.turnInput.text);
  if (!intent) return [];
  try {
    const proposal = cp.store.governance.createMemoryProposal({
      botId: input.botId,
      conversationId: input.conversationId,
      taskId: null,
      action: "add",
      targetScope: "global",
      targetProjectId: input.projectId,
      proposedContent: intent.content,
      proposedSummary: intent.summary,
      category: "preference",
      reason: "Detected explicit global memory request in conversation.",
    });
    cp.publishDomainEvent("memory_proposal", proposal.id, "memory_proposal.created", {
      proposal,
    });
    return [proposal.id];
  } catch {
    return [];
  }
}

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
    const managedProjects = target.bot
      ? cp.store.resolveBotManagedProjects(target.bot)
      : activeProjects;
    const hintProjects = extractProjectHintsFromText(input.text, allBots, activeProjects);
    const mentionedBots = extractBotHintsFromText(
      input.text,
      allBots,
      activeProjects,
      target.bot?.id ?? null,
    );
    const botSchedules = target.bot ? cp.store.schedules.listSchedules(target.bot.id) : [];
    const mentionedSchedules = extractScheduleHintsFromText(input.text, botSchedules);
    const activeProjectId =
      target.project?.id ??
      target.conversation?.projectId ??
      (hintProjects.length === 1 ? hintProjects[0]!.id : null) ??
      (managedProjects.length === 1 ? managedProjects[0]!.id : null);

    const assembledBot = target.bot ?? makeSyntheticProjectThreadBot();
    const rawAssembled = cp.contextAssembler.assemble({
      bot: assembledBot,
      projectId: activeProjectId,
      conversationId: target.conversation?.id ?? null,
      userMessage: input.text,
      includeMemories: true,
      includeSkills: target.bot !== null,
    });
    const assembled: AssembledBotContext = target.bot
      ? rawAssembled
      : { ...rawAssembled, botMemories: [], skills: [] };

    const proposalIds = tryCreateGlobalMemoryProposal(cp, {
      turnInput: input,
      botId: target.bot?.id ?? target.conversation?.botId ?? "global",
      conversationId: target.conversation?.id ?? null,
      projectId: activeProjectId,
    });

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

    const dynamicSections: string[] = [];
    const formattedMemory = formatAssembledContextPrompt(assembled, { maxChars: 6000 }).trim();
    if (formattedMemory) {
      dynamicSections.push(formattedMemory);
    }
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
    if (!text) {
      return { text: "" };
    }

    const marker = composeMarker(stableText, dynamicText);
    const update = resolveDeltaUpdate(input.deliveredMarker, stableText, dynamicText);
    return {
      text,
      marker,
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

  const rawAssembled = cp.contextAssembler.assemble({
    bot: makeSyntheticProjectThreadBot(),
    projectId: activeProjectId,
    userMessage: input.text,
    includeMemories: true,
    includeSkills: false,
  });
  const assembled: AssembledBotContext = {
    ...rawAssembled,
    botId: "",
    botMemories: [],
    skills: [],
  };

  const proposalIds = tryCreateGlobalMemoryProposal(cp, {
    turnInput: input,
    botId: "global",
    conversationId: null,
    projectId: activeProjectId,
  });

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

  const stableText = buildProjectViewBasePrompt({
    project: target.project,
    projectId: target.projectId,
    workspaceRoot: target.workspaceRoot,
  });

  const dynamicSections: string[] = [];
  const formattedMemory = formatAssembledContextPrompt(assembled, { maxChars: 3000 }).trim();
  if (formattedMemory) {
    dynamicSections.push(formattedMemory);
  }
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
