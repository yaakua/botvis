import type { BotMemoryEntry } from "./types.ts";

const createSite =
  /建站|(?:做|搭建?|新建|创建|建设|建|开发|制作|设计|生成|写|构建).{0,32}?(?:网站|站点|网页|官网|落地页|着陆页|主页|web\s*应用)|\b(?:build|create|make|design|develop|implement|generate)\b.{0,64}?\b(?:web\s*sites?|sites?|web\s*pages?|landing pages?|web apps?)\b/u;
const excludedPrefix =
  /不要|不用|不必|无需|不想|不打算|不希望|不需要|别|禁止|取消|停止|不是|不$|解释|说明|介绍|讲讲|讨论|什么|如何|怎么|为何|为什么|原理|是否|\b(?:not|never|no|avoid|without|stop|cancel|explain|describe|what|why|how|whether|should)\b|don['’]t/u;

const questionOrReference =
  /多少|哪些|什么|为何|为什么|怎么|如何|是否|原理|教程|流程|的意思|\b(?:tutorial|guide|mean)\b/u;

export function webCreateRequested(query: string) {
  return query
    .slice(0, 4096)
    .normalize("NFKC")
    .toLowerCase()
    .split(/[,。.!?;\n]|\bbut\b/u)
    .some((part) => {
      const action = createSite.exec(part);
      if (!action) return false;
      return (
        !excludedPrefix.test(part.slice(0, action.index).trimEnd()) &&
        !questionOrReference.test(part.slice(action.index + action[0].length))
      );
    });
}

const site = /网站|站点|网页|官网|页面|落地页|\b(?:web|websites?|sites?|webpages?|landing page)\b/u;
const defaults =
  /偏好|规范|规则|默认|多语言|双语|中英|配色|深色|浅色|主题|\b(?:preferences?|defaults?|bilingual|i18n|dark|light|theme)\b/u;

// Derive applicability from the same index fields for new and legacy rows, never the SQL preview.
export function webCreateRule(entry: BotMemoryEntry) {
  const text = [...(entry.topics ?? []), entry.summary ?? ""]
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  if (/\bweb[./:_ -]create\b/u.test(text)) return true;
  if (
    /部署|上线|发布|移动端|小程序|历史决策|\b(?:deploy(?:ment)?|release|mobile|ios|android|history)\b/u.test(
      text,
    )
  )
    return false;
  return (
    /建站|网站建设|网站创建|网站开发|网页制作|\bwebsite creation\b/u.test(text) ||
    (site.test(text) && (defaults.test(text) || entry.category === "preference"))
  );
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
