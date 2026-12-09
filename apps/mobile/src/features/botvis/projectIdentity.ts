import type { ProjectInstance, ProjectKind } from "./types";

const IGNORED_PROJECT_TAGS = new Set(["unknown", "none", "null", "undefined"]);
const GENERIC_PROJECT_TAGS = new Set(["git", "workspace", "deployable", "worktree"]);

const FRAMEWORK_TAG_PRIORITY = [
  "nextjs",
  "nuxt",
  "astro",
  "remix",
  "svelte",
  "gatsby",
  "docusaurus",
  "vitepress",
  "angular",
  "vue",
  "solid",
  "qwik",
  "flutter",
  "expo",
  "react-native",
  "capacitor",
  "ionic",
  "uniapp",
  "taro",
  "miniprogram",
  "tauri",
  "wails",
  "electron",
  "unity",
  "spring-boot",
  "quarkus",
  "micronaut",
  "nestjs",
  "fastapi",
  "django",
  "flask",
  "laravel",
  "symfony",
  "wordpress",
  "rails",
  "phoenix",
  "aspnet",
  "gin",
  "fiber",
  "echo",
  "axum",
  "actix",
  "rocket",
  "hono",
  "fastify",
  "express",
  "koa",
  "trpc",
  "cloudflare-workers",
  "grpc",
  "streamlit",
  "gradio",
  "pytorch",
  "react",
  "vite",
  "ios",
  "android",
  "swift",
  "kotlin",
  "java",
  "python",
  "go",
  "rust",
  "csharp",
  "dotnet",
  "php",
  "ruby",
  "elixir",
  "cpp",
  "dart",
  "typescript",
  "deno",
  "bun",
  "apple",
  "kubernetes",
  "terraform",
  "docker",
  "cmake",
  "monorepo",
] as const;

const FRAMEWORK_PRIORITY_INDEX = new Map<string, number>(
  FRAMEWORK_TAG_PRIORITY.map((tag, idx) => [tag, idx]),
);

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";
const BOTVIS_CONV_PREFIX = "botvis:conv:";
const QUOTED_MENTION_RE = /(?:^|[^A-Za-z0-9_.+-])@"((?:\\.|[^"\\])+)"/gu;
const UNQUOTED_MENTION_RE = /(?:^|[^A-Za-z0-9_.+-])@([^\s,，。；;！!？?()（）[\]{}"']+)/gu;
const MENTION_NEEDS_QUOTES_RE = /[\s,，。；;！!？?()（）[\]{}"']/u;

export interface ProjectTagSource {
  readonly kind?: ProjectKind | string | null | undefined;
  readonly derivedTags?: ReadonlyArray<string> | undefined;
  readonly userTags?: ReadonlyArray<string> | undefined;
}

export interface InternalBotvisChatProjectInput {
  readonly id?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly realPath?: string | null | undefined;
}

export function normalizeProjectRootPath(path: string | null | undefined): string {
  return (path ?? "").trim().replace(/[\\/]+$/, "");
}

export function isInternalBotvisChatProject(input: InternalBotvisChatProjectInput): boolean {
  if (input.id === BOTVIS_CHAT_PROJECT_ID) {
    return true;
  }
  const rawPath = input.path ?? input.workspaceRoot ?? input.realPath ?? "";
  const normalized = normalizeProjectRootPath(rawPath);
  if (!normalized) {
    return false;
  }
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  const basename = segments[segments.length - 1]?.toLowerCase();
  if (basename !== "botvis-chat") {
    return false;
  }
  const parent = (segments[segments.length - 2] ?? "").toLowerCase();
  const name = (input.name ?? input.title ?? "").trim().toLowerCase();
  return name === "botvis" || parent.includes("botvis");
}

export function extractBotConversationIdFromThreadId(
  threadId: string | null | undefined,
): string | null {
  if (!threadId || !threadId.startsWith(BOTVIS_CONV_PREFIX)) {
    return null;
  }
  const rest = threadId.slice(BOTVIS_CONV_PREFIX.length).trim();
  if (!rest) {
    return null;
  }
  const colonIdx = rest.indexOf(":");
  const id = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim();
  return id.length > 0 ? id : null;
}

export function isBotConversationThreadId(threadId: string | null | undefined): boolean {
  return extractBotConversationIdFromThreadId(threadId) !== null;
}

export function selectCoreProjectTags(
  project: ProjectTagSource | Pick<ProjectInstance, "kind" | "derivedTags" | "userTags">,
  maxTags = 3,
): string[] {
  if (maxTags <= 0) {
    return [];
  }

  const seen = new Set<string>();
  const userBucket: string[] = [];
  const frameworkBucket: Array<{ tag: string; rank: number }> = [];
  const kindBucket: string[] = [];
  const otherBucket: string[] = [];
  const demotedParentBucket: string[] = [];
  const genericBucket: string[] = [];

  const allTagKeys = new Set<string>();
  for (const raw of [...(project.userTags ?? []), ...(project.derivedTags ?? [])]) {
    const trimmed = raw?.trim().toLowerCase();
    if (trimmed) {
      allTagKeys.add(trimmed);
    }
  }

  const isRedundantParent = (key: string): boolean => {
    if (
      key === "react" &&
      ["nextjs", "remix", "gatsby", "expo", "react-native"].some((child) => allTagKeys.has(child))
    ) {
      return true;
    }
    if (key === "vue" && allTagKeys.has("nuxt")) return true;
    if (key === "apple" && (allTagKeys.has("ios") || allTagKeys.has("swift"))) return true;
    if (key === "java" && allTagKeys.has("android") && allTagKeys.has("kotlin")) return true;
    if (key === "dotnet" && (allTagKeys.has("aspnet") || allTagKeys.has("csharp"))) return true;
    return false;
  };

  const tryAccept = (raw: string | null | undefined): { tag: string; key: string } | null => {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    const key = trimmed.toLowerCase();
    if (IGNORED_PROJECT_TAGS.has(key) || seen.has(key)) return null;
    seen.add(key);
    return { tag: trimmed, key };
  };

  for (const raw of project.userTags ?? []) {
    const accepted = tryAccept(raw);
    if (accepted) {
      userBucket.push(accepted.tag);
    }
  }

  for (const raw of project.derivedTags ?? []) {
    const accepted = tryAccept(raw);
    if (!accepted) continue;
    if (isRedundantParent(accepted.key)) {
      demotedParentBucket.push(accepted.tag);
      continue;
    }
    const fwRank = FRAMEWORK_PRIORITY_INDEX.get(accepted.key);
    if (fwRank !== undefined) {
      frameworkBucket.push({ tag: accepted.tag, rank: fwRank });
    } else if (GENERIC_PROJECT_TAGS.has(accepted.key)) {
      genericBucket.push(accepted.tag);
    } else {
      otherBucket.push(accepted.tag);
    }
  }

  if (project.kind && project.kind !== "unknown") {
    const accepted = tryAccept(project.kind);
    if (accepted) {
      kindBucket.push(accepted.tag);
    }
  }

  frameworkBucket.sort((a, b) => a.rank - b.rank);

  return [
    ...userBucket,
    ...frameworkBucket.map((item) => item.tag),
    ...kindBucket,
    ...otherBucket,
    ...demotedParentBucket,
    ...genericBucket,
  ].slice(0, maxTags);
}

function extractMentionedTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.matchAll(QUOTED_MENTION_RE)) {
    const raw = match[1]?.replace(/\\(.)/gu, "$1").trim().toLowerCase();
    if (raw) {
      tokens.add(raw);
    }
  }
  for (const match of text.matchAll(UNQUOTED_MENTION_RE)) {
    const raw = match[1]
      ?.replace(/[.,!?;:，。；！？]+$/u, "")
      .trim()
      .toLowerCase();
    if (raw) {
      tokens.add(raw);
    }
  }
  return tokens;
}

function formatProjectMentionToken(name: string): string {
  if (MENTION_NEEDS_QUOTES_RE.test(name)) {
    return `@"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return `@${name}`;
}

export function applyProjectMentionsToMessage(
  text: string,
  projectNames: ReadonlyArray<string>,
): string {
  const existing = extractMentionedTokens(text);
  const tokensToPrepend: string[] = [];

  for (const candidate of projectNames) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (existing.has(key)) continue;
    existing.add(key);
    tokensToPrepend.push(formatProjectMentionToken(trimmed));
  }

  if (tokensToPrepend.length === 0) {
    return text;
  }

  const prefix = tokensToPrepend.join(" ");
  const trimmedStart = text.replace(/^\s+/, "");
  return trimmedStart.length > 0 ? `${prefix} ${trimmedStart}` : prefix;
}
