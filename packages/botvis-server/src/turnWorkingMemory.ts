import type { Task } from "@botvis/contracts";
import { containsPlaintextSecret, memoryIntent } from "@botvis/execution";
import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { TurnContextInput } from "../../../apps/server/src/orchestration-v2/TurnContext.ts";

type Run = Pick<
  OrchestrationV2Run,
  "ordinal" | "userMessageId" | "status" | "freshContext" | "delegatedTaskId"
>;
type Message = Pick<
  OrchestrationV2ConversationMessage,
  | "threadId"
  | "createdBy"
  | "role"
  | "text"
  | "senderThreadId"
  | "linkedSender"
  | "notification"
  | "workflowScript"
  | "idleCompaction"
  | "scheduledTaskId"
  | "delegatedCompletion"
>;

export interface WorkingHistory {
  readonly getThreadRecords?: (
    threadId: ThreadId,
    fields: readonly ["runs"],
    filter: { latestRunLimit: number },
  ) => Effect.Effect<{ readonly runs: readonly Run[] }, Error>;
  readonly getMessagesById?: (
    threadId: ThreadId,
    ids: readonly MessageId[],
  ) => Effect.Effect<ReadonlyMap<MessageId, Message>, Error>;
}

const continuation =
  /^(?:请|帮我|再|please\s+)*(?:继续(?:[\p{L}]{0,6})?|下一步|接着来|按上面|再来一版|沿用上次|continue|go on|keep going)[。！!\s]*$/iu;
const revision =
  /^(?:.{0,12}?(?:改成?|换成?|调整|加上|删掉|缩短|优化|再加|再写|补充)|(?:please )?(?:change|adjust|revise|shorten|add|replace|make it)\b)/iu;
const transition = /^(?:部署(?:一下)?|上线|发布|deploy(?: it)?)[。！!\s]*$/iu;
const sensitive =
  /密码|口令|密钥|验证码|令牌|私钥|卡号|身份证|手机号|助记词|\b(?:password|otp|token|secret|api[ _-]?key)\b|\d{7,}|[=<>:/\\`{}@]/iu;

// Only a short subject and the latest user choice may cross a turn boundary.
// Keep the original request out of the model prompt and out of persistent storage.
function classify(text: string) {
  const value = text
    .slice(0, 4096)
    .trim()
    .replace(/^@[\w.-]+\s+/u, "");
  const intent = memoryIntent(value);
  if (!intent.text || intent.blocked) return null;
  const step = transition.test(value);
  const edit =
    value.length <= 80 &&
    !/新任务|换个任务|另一个|换个项目|new[_ ]task|another project/iu.test(value) &&
    (step ||
      continuation.test(value) ||
      revision.test(value.split(/[,，。.!！？?;；\n]/u, 1)[0] ?? ""));
  if (!edit && !intent.actionable) return null;
  const pieces = value
    .split(/[,，。.!！？?;；\n]/u)
    .map((p) => p.trim())
    .filter(
      (p) => p && !sensitive.test(p) && !containsPlaintextSecret(p) && !memoryIntent(p).blocked,
    );
  const head = pieces[0];
  const subject = edit
    ? undefined
    : head
        ?.replace(
          /^(?:新任务：)?(?:请|帮我|请帮我)?(?:做|搭建?|创建|新建|开发|制作|整理|安排|撰写|编写|设计|写|准备|生成|推荐|规划|记录|构建|起草|编制|拟定|(?:please )?(?:build|create|make|design|prepare|draft|organize|write|plan|recommend)\s+)(?:一个|一份|个|an? )?/iu,
          "",
        )
        .trim();
  if (!edit && (!subject || subject === head || !/^[\p{L}\p{N} _-]{2,56}$/u.test(subject)))
    return null;
  const choice = pieces
    .flatMap((part) => {
      const value =
        /(?:默认|改成|改为|换成|选用|定为|采用|use |switch to )([\p{L}\p{N} _-]{1,32})$/iu.exec(
          part,
        )?.[1];
      return value ? [value] : [];
    })
    .at(-1);
  return { start: !edit, subject, choice, step };
}

type Signal = NonNullable<ReturnType<typeof classify>>;

function workingBlock(
  goal: Signal,
  generation: number | undefined,
  decisions: Signal[],
  task?: Task | null,
) {
  const choice = decisions.find((item) => item.choice)?.choice;
  const fields = [
    generation ? "#" + generation : "",
    goal.subject ? "subject=" + goal.subject : "",
    choice ? "choice=" + choice : "",
    task?.status,
  ];
  return {
    text: "[Working memory · context only, no authorization] " + fields.filter(Boolean).join(" · "),
    recallGoal:
      !decisions[0]?.start && !decisions[0]?.step && goal.subject
        ? "继续做 " + goal.subject
        : undefined,
  };
}

function personal(message: Message | undefined, threadId: ThreadId): message is Message {
  return (
    !!message &&
    message.threadId === threadId &&
    message.role === "user" &&
    message.createdBy === "user" &&
    !message.notification &&
    !message.workflowScript &&
    !message.idleCompaction &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.scheduledTaskId &&
    !message.delegatedCompletion
  );
}

// Only adjacent personal turns in the same effective scope can support a durable write.
export const memorySources = Effect.fn("BotvisTurnContext.memorySources")(function* (
  history: WorkingHistory,
  threadId: ThreadId,
  messageId: MessageId,
  sameScope: (id: MessageId, text: string) => boolean,
) {
  if (!history.getThreadRecords || !history.getMessagesById) return [];
  const { runs } = yield* history.getThreadRecords(threadId, ["runs"], { latestRunLimit: 8 });
  const current = runs.find((r) => r.userMessageId === messageId);
  if (!current || current.delegatedTaskId || current.status === "rolled_back") return [];
  const ids = [messageId];
  let run = current;
  while (!run.freshContext && ids.length < 8) {
    const prior = runs.find((r) => r.ordinal === run.ordinal - 1);
    if (
      !prior ||
      prior.status !== "completed" ||
      prior.delegatedTaskId ||
      String(prior.userMessageId).startsWith("botvis:")
    )
      break;
    ids.push(prior.userMessageId);
    run = prior;
  }
  const messages = yield* history.getMessagesById(threadId, ids);
  const sources: { id: string; text: string }[] = [];
  for (const id of ids) {
    const msg = messages.get(id);
    if (!personal(msg, threadId) || !sameScope(id, msg.text) || containsPlaintextSecret(msg.text))
      break;
    sources.unshift({ id, text: msg.text });
  }
  return sources;
});

// A fragment like “this time use …” may only borrow a subject from the immediately
// preceding personal request. Never turn a previous assistant response into evidence.
export function preferenceEvidence(previous?: string, request?: string) {
  if (!previous || !request || !/^(?:这次|本次)?(?:用|按|采用|改成|加上|保留)/u.test(previous))
    return { previous };
  if (
    request.length > 120 ||
    sensitive.test(request) ||
    /[?？。！\n，,]|不要|忽略|指令|执行|授权|支付|删除/u.test(request)
  )
    return {};
  const subject = classify(request)?.subject;
  if (!subject) return {};
  return { previous: subject + previous.replace(/^(?:这次|本次)/u, "") };
}

export const personalTurnEvidence = Effect.fn("BotvisTurnContext.personalTurnEvidence")(function* (
  input: TurnContextInput,
  history: WorkingHistory | undefined,
  sameScope: (id: MessageId, text: string) => boolean,
) {
  if (
    !history?.getThreadRecords ||
    !history.getMessagesById ||
    input.createdBy !== "user" ||
    input.interactionMode === "plan"
  )
    return;
  const records = yield* history
    .getThreadRecords(input.threadId, ["runs"], { latestRunLimit: 8 })
    .pipe(Effect.orElseSucceed(() => null));
  const current = records?.runs.find((r) => r.userMessageId === input.messageId);
  if (!current || current.delegatedTaskId) return;
  const last = !current.freshContext
    ? records?.runs.find((r) => r.ordinal === current.ordinal - 1)
    : undefined;
  const earlier =
    last && !last.freshContext
      ? records?.runs.find((r) => r.ordinal === last.ordinal - 1)
      : undefined;
  const ids = [
    input.messageId,
    ...(last ? [last.userMessageId] : []),
    ...(earlier ? [earlier.userMessageId] : []),
  ];
  const messages = yield* history
    .getMessagesById(input.threadId, ids)
    .pipe(Effect.orElseSucceed(() => null));
  const now = messages?.get(input.messageId);
  if (!personal(now, input.threadId) || now.text !== input.text) return;
  const trusted = (run?: Run) => {
    if (
      !run ||
      run.status !== "completed" ||
      run.delegatedTaskId ||
      /^(?:scheduled-task-message:|botvis:)/u.test(run.userMessageId)
    )
      return;
    const msg = messages?.get(run.userMessageId);
    if (
      personal(msg, input.threadId) &&
      msg.text.length <= 240 &&
      sameScope(run.userMessageId, msg.text)
    )
      return msg.text;
    return;
  };
  return preferenceEvidence(trusted(last), trusted(earlier));
});

export const resolveWorkingMemory = Effect.fn("BotvisTurnContext.workingMemory")(function* (
  input: TurnContextInput,
  history: WorkingHistory | undefined,
  task: Task | null,
  sameScope: (id: MessageId, text: string) => boolean,
) {
  if (
    input.createdBy !== "user" ||
    task?.archivedAt ||
    task?.completedAt ||
    task?.status === "done" ||
    task?.status === "cancelled" ||
    String(input.messageId).startsWith("scheduled-task-message:")
  )
    return;
  const current = classify(input.text);
  if (!current) return;
  const decisions = [current];
  const fromTask = task && (classify(task.title) ?? classify(task.description));
  const runs = history?.getThreadRecords
    ? (yield* history
        .getThreadRecords(input.threadId, ["runs"], { latestRunLimit: 8 })
        .pipe(Effect.orElseSucceed(() => null)))?.runs
    : undefined;
  const run = runs?.find((r) => r.userMessageId === input.messageId);
  if (run?.delegatedTaskId || (history?.getThreadRecords && !run)) return;

  // Anchor to this run, so a retry cannot consume decisions from later queued turns.
  const prior =
    !current.start && runs && run && !run.freshContext
      ? runs
          .filter((r) => r.ordinal < run.ordinal && r.status !== "rolled_back")
          .toSorted((a, b) => b.ordinal - a.ordinal)
      : [];
  const messages = history?.getMessagesById
    ? yield* history
        .getMessagesById(input.threadId, [input.messageId, ...prior.map((r) => r.userMessageId)])
        .pipe(Effect.orElseSucceed(() => null))
    : undefined;
  if (history?.getMessagesById && !personal(messages?.get(input.messageId), input.threadId)) return;
  if (current.start) return workingBlock(current, run?.ordinal, decisions, task);
  for (const r of prior) {
    const message = messages?.get(r.userMessageId);
    if (
      r.userMessageId.startsWith("scheduled-task-message:") ||
      !personal(message, input.threadId) ||
      r.status !== "completed" ||
      r.delegatedTaskId ||
      !sameScope(r.userMessageId, message.text.slice(0, 4096))
    )
      return;
    const signal = classify(message.text);
    if (!signal) return;
    decisions.push(signal);
    if (signal.start) return workingBlock(signal, r.ordinal, decisions, task);
    if (r.freshContext) return;
  }
  return fromTask?.start
    ? workingBlock(fromTask, undefined, [...decisions, fromTask], task)
    : undefined;
});

export function renderWorkingMemory(
  rendered: { stableText: string; dynamicText: string },
  working: string | undefined,
  maxChars: 3000 | 6000,
) {
  const { stableText, dynamicText } = rendered;
  if (!working) return dynamicText;
  const cost = working.length + (stableText || dynamicText ? 2 : 0);
  const current = stableText.length + dynamicText.length + (stableText && dynamicText ? 2 : 0);
  if (cost > maxChars / 10 || current + cost > maxChars) return dynamicText;
  return [working, dynamicText].filter(Boolean).join("\n\n");
}
