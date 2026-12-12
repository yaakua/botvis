import type {
  BotMemoryCategory,
  BotMemoryEntry,
  BotProfile,
  MemoryProposal,
  Task,
} from "@botvis/contracts";
import {
  type BotvisProjectionsStore,
  normalizedMemoryText,
  PlaintextSecretError,
} from "@botvis/execution";

// Delegation can keep the scheduling task only in the source conversation or parent chain.
export function inheritedSchedulePolicy(
  store: BotvisProjectionsStore,
  task: Task | null,
  conversationId: string | null,
) {
  const disabled = { scheduled: true, includeMemories: false, includeSkills: false };
  const visited = new Set<string>();
  let current = task;
  while (current) {
    if (visited.has(current.id)) return disabled;
    visited.add(current.id);
    if (current.scheduleId) {
      const schedule = store.schedules.getSchedule(current.scheduleId);
      if (!schedule) return disabled;
      return {
        scheduled: true,
        includeMemories: schedule.inheritBotMemory !== false,
        includeSkills: schedule.inheritBotSkills !== false,
      };
    }
    if (current.source === "schedule") return disabled;
    const source = current.metadata?.sourceThreadId;
    const origin =
      typeof source === "string" && source.startsWith("botvis:conv:conv_sched_")
        ? source.slice("botvis:conv:".length).split(":")[0]
        : current.sourceConversationId;
    if (origin?.startsWith("conv_sched_")) {
      current = store.inbox.getTask(origin.slice("conv_sched_".length));
      if (!current) return disabled;
      continue;
    }
    current = current.parentTaskId ? store.inbox.getTask(current.parentTaskId) : null;
  }
  return conversationId?.startsWith("conv_sched_")
    ? disabled
    : { scheduled: false, includeMemories: true, includeSkills: true };
}

const GLOBAL_PREFIX =
  /^(?:please\s+|请\s*)?(?:全局记住|(?:让)?所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|remember\s+globally\b|global\s+memory\b|for\s+all\s+bots\b|all\s+bots\s+(?:should\s+)?(?:know|remember)(?:\s+that)?\b)\s*[:：,，]?\s*/iu;
const ROUTINE_PREFIX =
  /^(?:please\s+|请\s*)?(记住|我偏好|以后统一用|默认使用|remember(?:\s+that)?\b|note\s+that\b|always\s+use\b|(?:i|we)\s+prefer\b)\s*[:：,，]?\s*/iu;
const PREFERENCE = /^(?:我偏好|默认|以后|始终|优先|一律|(?:i|we)\s+prefer\b|always\b|prefer\b)/iu;
const CONSTRAINT = /必须|禁止|不得|绝不|务必|严禁|\b(?:never|must|do not)\b/iu;

export function userMemoryStatement(text: string) {
  const trimmed = text.trim();
  if (trimmed.length > 2000 || /[?？]$/u.test(trimmed)) return null;
  const global = GLOBAL_PREFIX.exec(trimmed);
  const prefix = global ?? ROUTINE_PREFIX.exec(trimmed);
  if (!prefix) return null;
  const content = trimmed.slice(prefix[0].length).trim();
  if (!content || /^(?:了吗|了没|吗|么|没有|什么|如何|怎么|whether\b)/iu.test(content)) return null;
  if (!global && /[\r\n]/u.test(content)) return null;
  const category: BotMemoryCategory = CONSTRAINT.test(content)
    ? "constraint"
    : PREFERENCE.test(prefix[1] ?? "") ||
        PREFERENCE.test(content) ||
        /统一用|统一使用|默认使用/u.test(content)
      ? "preference"
      : "fact";
  const instruction = /^(?:默认使用|以后统一用|always use)$/iu.test(prefix[1] ?? "");
  return { global: !!global, content: instruction ? trimmed : content, category, body: content };
}

interface CaptureInput {
  bot: BotProfile | null;
  projectId: string | null;
  conversationId: string | null;
  sourceRef: string;
  text: string;
}

export function captureUserMemory(
  store: BotvisProjectionsStore,
  input: CaptureInput,
): {
  recorded: BotMemoryEntry | null;
  proposal: MemoryProposal | null;
} {
  const empty = { recorded: null, proposal: null };
  const intent = userMemoryStatement(input.text);
  if (!intent) return empty;
  const { content, category } = intent;
  const { bot, projectId, conversationId, sourceRef } = input;
  const botId = bot?.id ?? "global";
  try {
    if (intent.global) {
      const proposal = store.governance.createMemoryProposal({
        botId,
        conversationId,
        sourceRef,
        action: "add",
        targetScope: "global",
        targetProjectId: projectId,
        proposedContent: content,
        proposedSummary: content.slice(0, 80),
        category,
        reason: "Explicit request to share a memory across Bots.",
      });
      return { recorded: null, proposal: proposal.status === "pending" ? proposal : null };
    }
    if (!bot) return empty;
    return store.governance.autoRecordRoutineMemory({
      botId,
      scope: projectId ? "project" : "bot",
      projectId,
      conversationId,
      sourceRef,
      content,
      category,
      memoryPolicy: bot.memoryPolicy,
    });
  } catch (error) {
    if (error instanceof PlaintextSecretError) return empty;
    throw error;
  }
}

export function completionMemoryStatement(raw: string) {
  const text = raw.replace(
    /(?:^[ \t]*```|^[ \t]*~~~)[\s\S]*?(?:^[ \t]*```|^[ \t]*~~~|$(?![\s\S]))/gmu,
    "",
  );
  const match =
    /^(?:[-*] )?(?:\*\*)?(经验教训|复盘结论|已验证事实|项目事实|最终决策|lesson learned|verified fact|project fact|final decision)(?:\*\*)?[ \t]*[:：](?:\*\*)?[ \t]*([^\r\n]{5,480})$/imu.exec(
      text,
    );
  if (!match) return null;
  const content = match[2]!.trim();
  if (!content || /[?？]$/u.test(content)) return null;
  return {
    global: false,
    content,
    category: /经验|复盘|lesson/iu.test(match[1]!) ? "lesson" : "fact",
  } as const;
}

// A completed reply is model output. Only propose a short, explicitly labelled finding for review.
export function proposeCompletionMemory(
  store: BotvisProjectionsStore,
  input: CaptureInput & { taskId?: string | null | undefined },
) {
  const { bot, projectId, conversationId, sourceRef } = input;
  if (!bot || bot.memoryPolicy?.autoRecordRoutineFacts === false) return null;
  const intent = completionMemoryStatement(input.text);
  if (!intent) return null;
  const { content, category } = intent;
  const scope = projectId ? "project" : "bot";
  const key = normalizedMemoryText(content);
  if (!key) return null;
  const existing = store.governance.listBotMemories({
    botId: bot.id,
    scope,
    projectId,
    sharedProject: bot.memoryPolicy?.shareProjectMemory,
  });
  if (existing.some((m) => normalizedMemoryText(m.content ?? m.summary ?? "") === key)) return null;
  if (
    store.governance
      .listMemoryProposals({ botId: bot.id, targetScope: scope })
      .some(
        (p) =>
          p.sourceRef === sourceRef ||
          (p.targetProjectId === projectId && normalizedMemoryText(p.proposedContent) === key),
      )
  )
    return null;
  try {
    return store.governance.createMemoryProposal({
      botId: bot.id,
      conversationId,
      sourceRef,
      taskId: input.taskId,
      action: "add",
      targetScope: scope,
      targetProjectId: projectId,
      proposedContent: content,
      proposedSummary: content.slice(0, 120),
      category,
      reason: "Suggested from a completed reply. Review before saving.",
    });
  } catch (error) {
    if (error instanceof PlaintextSecretError) return null;
    throw error;
  }
}
