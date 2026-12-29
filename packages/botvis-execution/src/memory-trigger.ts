import type { BotMemoryEntry } from "./types.ts";

// A condition is an ordinary topic path. No schema upgrade, tool grant or implicit scope.
export function memoryConditions(topics?: readonly string[]) {
  return (topics ?? []).flatMap((path) => {
    const label = /^when\/([^/]{2,48})$/iu.exec(path)?.[1]?.trim();
    return label && /[\p{L}\p{N}]/u.test(label) ? [label] : [];
  });
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const excluded =
  /不要|不用|不必|无需|不想|不打算|不希望|不需要|别做|别建|禁止|取消|停止|不是|不做|不建|解释|说明一下|介绍一下|讲讲|讨论|如何|怎么|为何|为什么|是否|\b(?:not|never|no|avoid|without|stop|cancel|explain|describe|what|why|how|whether|should)\b|don['’]t/u;
const question = /多少|哪些|什么|的意思|要不要|[吗么]$|\b(?:tutorial|guide|mean)\b/u;
const action =
  /建站|整理|制作|做|搭建?|创建|新建|建设|建|开发|设计|生成|写|构建|准备|安排|规划|推荐|起草|编制|拟定|记录|\b(?:build|create|make|design|develop|implement|generate|prepare|draft|plan|organize|recommend|write|continue)\b/u;

export function memoryIntent(raw: string) {
  const parts = normalize(raw.slice(0, 4096)).split(/[,。.!?;]|\bbut\b/u);
  const positive = parts.filter((part) => {
    const start = action.exec(part);
    if (question.test(part) || /(?:原理|流程|教程)$/u.test(part)) return false;
    if (!start) return !excluded.test(part);
    return (
      !excluded.test(part.slice(0, start.index + start[0].length)) &&
      !/不$|别$/u.test(part.slice(0, start.index).trimEnd())
    );
  });
  const text = positive.join(" ").trim();
  return { text, actionable: action.test(text), blocked: positive.length < parts.length && !text };
}

export function conditionMatches(text: string, condition: string) {
  const label = normalize(condition);
  if (label.length < 2) return false;
  if (/\p{Script=Han}/u.test(label)) return text.includes(label);
  return (" " + text.replace(/[^\p{L}\p{N}]+/gu, " ") + " ").includes(
    " " + label.replace(/[^\p{L}\p{N}]+/gu, " ") + " ",
  );
}

// Compatibility vocabulary for pre-condition records, independent of user-defined topics.
const aliases = [
  {
    term: /网站|站点|建站|网页|官网|页面|落地页|着陆页|主页|\b(?:web|websites?|sites?|webpages?|landing pages?)\b/u,
    qualifier:
      /建站|偏好|默认|双语|中英|深色|多语言|规范|网站开发|\b(?:preferences?|defaults?|bilingual|create|creation|theme)\b/u,
    other:
      /部署|上线|发布|移动端|小程序|历史决策|\b(?:deploy(?:s|ed|ing|ment)?|release|mobile|ios|android|history)\b/u,
  },
];

export function matchTurnMemory(
  entry: BotMemoryEntry,
  intent: ReturnType<typeof memoryIntent>,
  score: number,
) {
  const conditions = memoryConditions(entry.topics);
  if (conditions.length)
    return conditions.some((c) => conditionMatches(intent.text, c)) ? "full" : "omit";
  const index = normalize([...(entry.topics ?? []), entry.summary ?? ""].join(" "));
  const rule = entry.category === "preference" || entry.category === "constraint";
  for (const alias of aliases) {
    if (
      !alias.term.test(index) ||
      alias.other.test(index) ||
      (!rule && !alias.qualifier.test(index))
    )
      continue;
    return intent.actionable && alias.term.test(intent.text) ? "full" : "omit";
  }
  if (intent.blocked && rule) return "omit";
  if (!score || !rule || !intent.text) return "legacy";
  const matchedTopic = entry.topics?.some((t) => conditionMatches(intent.text, t));
  return matchedTopic || (intent.actionable && score >= 0.2) ? "full" : "legacy";
}

export function sameVisibleRevision(
  entry: BotMemoryEntry,
  detail: BotMemoryEntry | null,
): detail is BotMemoryEntry {
  return (
    detail?.status === "active" &&
    detail.id === entry.id &&
    detail.updatedAt === entry.updatedAt &&
    detail.scope === entry.scope &&
    detail.ownerId === entry.ownerId &&
    detail.botId === entry.botId &&
    detail.projectId === entry.projectId &&
    detail.conversationId === entry.conversationId &&
    detail.taskId === entry.taskId
  );
}
