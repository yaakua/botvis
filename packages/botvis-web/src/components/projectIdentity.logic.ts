import type { ProjectInstance, ProjectKind } from "@botvis/contracts";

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

export interface ProjectTagSource {
  readonly kind?: ProjectKind | string | null | undefined;
  readonly derivedTags?: ReadonlyArray<string> | undefined;
  readonly userTags?: ReadonlyArray<string> | undefined;
}

/**
 * Selects up to `maxTags` (default 3) meaningful tags for a project,
 * prioritizing user tags and core framework/platform tags over generic ones
 * and omitting `unknown` / empty values.
 */
export function selectCoreProjectTags(
  project: ProjectTagSource | Pick<ProjectInstance, "kind" | "derivedTags" | "userTags">,
  maxTags = 3,
): string[] {
  if (maxTags <= 0) return [];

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
    if (trimmed) allTagKeys.add(trimmed);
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
    if (accepted) userBucket.push(accepted.tag);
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

export function normalizeProjectRootPath(path: string | null | undefined): string {
  return (path ?? "").trim().replace(/[\\/]+$/, "");
}

const BOTVIS_CHAT_PROJECT_ID = "botvis-chat-project";

export function isInternalBotvisChatProject(input: {
  readonly id?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly realPath?: string | null | undefined;
}): boolean {
  if (input.id === BOTVIS_CHAT_PROJECT_ID) return true;
  const rawPath = input.path ?? input.workspaceRoot ?? input.realPath ?? "";
  const normalized = normalizeProjectRootPath(rawPath);
  if (!normalized) return false;
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  const basename = segments.at(-1)?.toLowerCase();
  if (basename !== "botvis-chat") return false;
  const parent = segments.at(-2)?.toLowerCase() ?? "";
  const name = (input.name ?? "").trim().toLowerCase();
  return name === "botvis" || parent.includes("botvis");
}

export interface WorkspaceProjectCandidate {
  readonly name: string;
  readonly path: string;
}

export function selectWorkspaceProjectsNeedingSync<T extends WorkspaceProjectCandidate>(
  existingProjects: ReadonlyArray<
    Pick<ProjectInstance, "realPath" | "scanFingerprint" | "kind" | "derivedTags">
  >,
  workspaceCandidates: ReadonlyArray<T>,
): T[] {
  const byPath = new Map<
    string,
    Pick<ProjectInstance, "realPath" | "scanFingerprint" | "kind" | "derivedTags">
  >();
  for (const project of existingProjects) {
    const normalized = normalizeProjectRootPath(project.realPath);
    if (normalized) byPath.set(normalized, project);
  }

  return workspaceCandidates.filter((candidate) => {
    if (isInternalBotvisChatProject({ name: candidate.name, path: candidate.path })) return false;
    const normalized = normalizeProjectRootPath(candidate.path);
    if (!normalized) return false;
    const existing = byPath.get(normalized);
    if (!existing) return true;
    if (existing.scanFingerprint.startsWith("workspace:")) return true;
    return (
      existing.kind === "unknown" &&
      existing.derivedTags.every((tag) => tag.trim().toLowerCase() === "workspace")
    );
  });
}
