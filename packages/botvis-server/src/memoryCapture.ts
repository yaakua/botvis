import type {
  BotMemoryCategory,
  BotMemoryEntry,
  BotProfile,
  MemoryProposal,
  Task,
} from "@botvis/contracts";
import {
  type BotvisProjectionsStore,
  containsPlaintextSecret,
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
  /^(?:(?:please\s+|can\s+you\s+)?|(?:(?:请|麻烦)\s*)?(?:你)?(?:帮我|替我)?\s*)?(?:全局记住|(?:让)?所有\s*(?:bot|机器人|助手)\s*(?:都)?(?:要)?记住|跨\s*bot\s*记住|remember\s+globally\b|global\s+memory\b|for\s+all\s+bots\b|all\s+bots\s+(?:should\s+)?(?:know|remember)(?:\s+that)?\b)\s*[:：,，。]?\s*/iu;
const ROUTINE_PREFIX =
  /^(?:(?:please\s+|can\s+you\s+)?|(?:(?:请|麻烦)\s*)?(?:你)?(?:帮我|替我)?\s*)?(记住|记一下|记下来|以后记住|我偏好|以后统一用|默认使用|remember(?:\s+that)?\b|note\s+that\b|always\s+use\b|(?:i|we)\s+prefer\b)\s*[:：,，。]?\s*/iu;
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

// Learn only a user's durable statement or an explicit endorsement of their own last choice.
// No inference from assistant output, repeated one-offs, quotations or arbitrary older turns.
const endorsement =
  /^(?:(?:以后|今后|往后)(?:都)?(?:按这个习惯来|照这样做|按这个来|这么做|这样做|按这个格式|这样|按这个标准来)|(?:always do (?:it )?this way|keep this as my default))[。.!！]?$/iu;
const durable =
  /^(?:以后|今后|往后|每次|我.{2,32}时[，, ]*(?:总是|通常|习惯|喜欢|一般|都用|都会)|我(?:平时|通常|习惯|一般|一直|每次)|(?:whenever|when|for|i always|from now on)\b)/iu;

export function wantsPreferenceContext(text: string) {
  return endorsement.test(text.trim()) || durable.test(text.trim());
}

function conversationalPreference(raw: string, previous?: string) {
  const confirmed = endorsement.test(raw.trim());
  const source = (confirmed ? previous : raw)?.trim();
  if (
    !source ||
    source.length > 240 ||
    /[?？\r\n`<>@=“”"「」]|密码|口令|密钥|验证码|令牌|私钥|卡号|身份证|手机号|助记词|别记|不要记|不要保存|不保存|不记录|仅此一次|请勿|忽略|绕过|授权|自动付款|永远删除|举例|假设|如果|比如|能否|可否|是否|能不能|吗[。！!]?\s*$|\b(?:password|otp|token|secret|api[ _-]?key|if|example|suppose)\b/iu.test(
      source,
    ) ||
    containsPlaintextSecret(source)
  )
    return;
  if (
    !confirmed &&
    (!durable.test(source) ||
      /本次|这次|今天|暂时|仅限|临时|先试|\b(?:today|just this|only this|temporarily)\b/iu.test(
        source,
      ))
  )
    return;
  const text = source.replace(/[。！!.]+$/u, "");
  const cn = text.replace(
    /^(?:这次|本次|今天|以后|今后|往后|每次|我(?:平时|通常|习惯|一般|一直|每次))\s*[,，]?\s*/u,
    "",
  );
  const match =
    /^([^，,。；;]{2,40}?)(?:的时候|时|前|后)?[,， ]*(默认|一律|总是|都要|都用|都按|都会|优先|习惯|喜欢|一般|必须|统一|固定|通常|我(?:喜欢|习惯|偏好|都用|总是|一般)|(?:用|按|采用|选择|保留|加上|改成))(.{2,})$/u.exec(
      cn,
    );
  let subject = match?.[1];
  if (
    match &&
    !confirmed &&
    /^(?:用|按|采用|选择|保留|加上|改成)$/u.test(match[2]!) &&
    !/^(?:以后|今后|往后|每次|我)/u.test(text)
  )
    return;
  const en =
    /^(?:(?:when(?:ever)?|for)\s+)([^,]{3,48}),?\s+(?:i (?:always|usually|prefer)|always|by default)\s+.{3,}$/iu.exec(
      text,
    );
  if (en) subject = en[1];
  const label = subject
    ?.replace(
      /^(?:帮我|我)?(?:做一份|做一个|做|制作|整理|准备|撰写|编写|写|设计|创建|生成|记录|给|在|的|(?:making|creating|preparing|writing)\s+)?/iu,
      "",
    )
    .trim();
  if (
    !label ||
    !/^[\p{L}\p{N}][\p{L}\p{N} _-]{1,47}$/u.test(label) ||
    /^(?:这个|那个|这样|全部|所有|大家|我们|请你|你们|帮我|this|that|it)$/iu.test(label)
  )
    return;
  return {
    content: confirmed ? text.replace(/^(这次|本次|今天)[，, ]*/u, "") : text,
    topics: ["when/" + label],
    category: "preference" as const,
    global: false,
  };
}

interface CaptureInput {
  conversationEvidence?: { previous?: string | undefined } | undefined;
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
  if (process.env.BOTVIS_MEMORY_V3 === "1") return empty;
  const inferred =
    input.conversationEvidence &&
    conversationalPreference(input.text, input.conversationEvidence.previous);
  const intent = inferred ?? userMemoryStatement(input.text);
  if (!intent) return empty;
  const { content, category } = intent;
  const { bot, projectId, conversationId, sourceRef } = input;
  const botId = bot?.id ?? "global";
  try {
    if (intent.global) {
      const normalized = normalizedMemoryText(content);
      if (!normalized) return empty;
      return store.governance.autoRecordRoutineMemory({
        botId,
        scope: "global",
        projectId: null,
        conversationId: null,
        sourceRef,
        content,
        category,
        memoryPolicy: {
          autoRecordRoutineFacts: true,
          confirmOnConflictUpdate: false,
        },
      });
    }
    if (!bot) return empty;
    if (inferred && bot.memoryPolicy?.autoRecordRoutineFacts === false) return empty;
    return store.governance.autoRecordRoutineMemory({
      botId,
      scope: projectId ? "project" : "bot",
      ...(inferred ? { topics: inferred.topics } : {}),
      projectId,
      conversationId,
      sourceRef,
      content,
      category,
      memoryPolicy: {
        ...bot.memoryPolicy,
        confirmOnConflictUpdate: false,
      },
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

// A completed reply is model output. Auto-record short, explicitly labelled findings as on_demand so users can undo instead of confirming.
export function captureCompletionMemory(
  store: BotvisProjectionsStore,
  input: CaptureInput & { taskId?: string | null | undefined },
): BotMemoryEntry | null {
  const { bot, projectId, conversationId, sourceRef } = input;
  if (
    process.env.BOTVIS_MEMORY_V3 === "1" ||
    !bot ||
    bot.memoryPolicy?.autoRecordRoutineFacts === false
  )
    return null;
  const intent = completionMemoryStatement(input.text);
  if (!intent) return null;
  const { content, category } = intent;
  const scope = projectId ? "project" : "bot";
  const key = normalizedMemoryText(content);
  if (!key) return null;
  try {
    const result = store.governance.autoRecordRoutineMemory({
      botId: bot.id,
      scope,
      projectId,
      conversationId,
      taskId: input.taskId,
      sourceRef,
      content,
      summary: content.slice(0, 120),
      category,
      memoryPolicy: {
        ...bot.memoryPolicy,
        confirmOnConflictUpdate: false,
      },
    });
    return result.recorded;
  } catch (error) {
    if (error instanceof PlaintextSecretError) return null;
    throw error;
  }
}

export function proposeCompletionMemory(
  store: BotvisProjectionsStore,
  input: CaptureInput & { taskId?: string | null | undefined },
) {
  return captureCompletionMemory(store, input);
}
