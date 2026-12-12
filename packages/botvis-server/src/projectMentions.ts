// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import type { BotProfile, ProjectInstance } from "@botvis/contracts";
import { parseMentionsAndPaths } from "@botvis/discovery";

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

export function extractInlineMentionTokens(text: string): string[] {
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

export function extractProjectHintsFromText(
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
