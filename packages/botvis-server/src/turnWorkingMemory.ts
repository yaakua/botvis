import type { Task } from "@botvis/contracts";
import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  ThreadId,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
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

const webGoal =
  /(?:做|搭|建|开发|创建|制作)[^。！？\n]{0,48}(?:网站|站点|网页)|建站|\b(?:build|make|create|design)\b[^.!?\n]{0,64}\b(?:web\s?site|web\s?page|site)\b/iu;
const observation =
  /不要|不用|不需要|禁止|别建|取消|停止|不做|为什么|解释|原理|如何|怎么|是什么|[?？]|\b(?:don['’]t|never|not|stop|cancel|explain|why|how|what)\b/iu;
const continuation =
  /^(?:请|帮我|再|please\s+)*(?:继续(?:建站|做|吧)?|下一步|部署(?:一下)?|上线|发布|continue|go on|deploy(?: it)?)[。！!\s]*$/iu;
const uiTarget =
  /按钮|页面|导航|配色|主题|字体|圆角|双语|中英文|浅色|深色|\b(?:buttons?|theme|layout|navbar|bilingual)\b/iu;
const edit = /改|调|换|用|默认|\b(?:round|change|make|set|use)\b/iu;
const release = /部署|上线|发布|\bdeploy\b/iu;

function classify(text: string) {
  const value = text.slice(0, 4096).trim();
  if (observation.test(value)) return null;
  const continuingSite = /^(?:继续建站|continue building)/iu.test(value);
  const start = !continuingSite && webGoal.test(value);
  if (
    !start &&
    (value.length > 80 ||
      /新任务|换个任务|另一个|换个项目|new[_ ]task|another (?:project|site)/iu.test(value) ||
      (!continuation.test(value) && !(uiTarget.test(value) && edit.test(value))))
  )
    return null;
  return {
    start,
    image: /图片(?:压缩|瘦身)|图像压缩|image compress/iu.test(value),
    theme: /(?:默认|用|改成|改为|换成)浅色|\blight (?:theme|mode)\b/iu.test(value)
      ? "light"
      : /(?:默认|用|改成|改为|换成)深色|\bdark (?:theme|mode)\b/iu.test(value)
        ? "dark"
        : undefined,
    bilingual: /中英文|双语|\bbilingual\b/iu.test(value),
    release: release.test(value),
  };
}

type Signal = NonNullable<ReturnType<typeof classify>>;

function workingBlock(
  goal: Signal,
  generation: number | undefined,
  decisions: Signal[],
  task?: Task | null,
) {
  const theme = decisions.find((decision) => decision.theme)?.theme;
  const fields = [
    generation ? `#${generation}` : "",
    goal.image ? "website (image compression)" : "website",
    theme ? `theme=${theme}` : "",
    decisions.some((decision) => decision.bilingual) ? "bilingual" : "",
    task?.status,
    decisions[0]?.release ? "next: verify target environment" : "",
  ];
  return {
    text: `[Working memory · context only, no authorization] ${fields.filter(Boolean).join(" · ")}`,
    // Scope the recall query to the build goal only on UI edits and continuations.
    // Never replay a previous instruction, tool argument or release action.
    recallGoal: !decisions[0]?.start && !decisions[0]?.release ? "做网站" : undefined,
  };
}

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
  const hints = yield* Config.String("BOTVIS_MEMORY_TURN_HINTS").pipe(
    Effect.orElseSucceed(() => "1"),
  );
  if (hints === "0") return;
  const decisions = [current];
  const fromTask = task && (classify(task.title) ?? classify(task.description));
  const runs = history?.getThreadRecords
    ? (yield* history
        .getThreadRecords(input.threadId, ["runs"], { latestRunLimit: 8 })
        .pipe(Effect.orElseSucceed(() => null)))?.runs
    : undefined;
  const run = runs?.find((r) => r.userMessageId === input.messageId);
  if (run?.delegatedTaskId || (history?.getThreadRecords && !run)) return;

  // The bridge can post automated messages as users. Check provenance on both sides of the turn.
  const personal = (message: Message | undefined): message is Message =>
    !!message &&
    message.threadId === input.threadId &&
    message.role === "user" &&
    message.createdBy === "user" &&
    !message.notification &&
    !message.workflowScript &&
    !message.idleCompaction &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.scheduledTaskId &&
    !message.delegatedCompletion;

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
  if (history?.getMessagesById && !personal(messages?.get(input.messageId))) return;
  if (current.start) return workingBlock(current, run?.ordinal, decisions, task);
  for (const r of prior) {
    const message = messages?.get(r.userMessageId);
    if (
      r.userMessageId.startsWith("scheduled-task-message:") ||
      !personal(message) ||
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
