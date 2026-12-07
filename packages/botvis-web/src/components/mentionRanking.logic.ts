import type { Conversation, InboxTask, ProjectInstance } from "@botvis/contracts";

import type { BotRosterItem } from "../api.ts";

export interface MentionUsageEntry {
  readonly count: number;
  readonly lastUsedAt: number;
}

export type MentionUsageMap = Readonly<Record<string, MentionUsageEntry>>;

const STORAGE_KEY = "botvis:mention-usage:v1";
const MAX_TRACKED_ENTRIES = 200;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function mentionUsageKey(kind: "bot" | "project", id: string): string {
  return `${kind}:${id}`;
}

export function loadMentionUsage(): MentionUsageMap {
  if (typeof globalThis.localStorage === "undefined") return {};
  try {
    const raw = globalThis.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, MentionUsageEntry> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const rec = value as Record<string, unknown>;
      const count = typeof rec.count === "number" && Number.isFinite(rec.count) ? rec.count : 0;
      const lastUsedAt =
        typeof rec.lastUsedAt === "number" && Number.isFinite(rec.lastUsedAt) ? rec.lastUsedAt : 0;
      if (count > 0 && lastUsedAt > 0) {
        result[key] = { count: Math.trunc(count), lastUsedAt };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveMentionUsage(usage: MentionUsageMap): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    const entries = Object.entries(usage)
      .sort(([, a], [, b]) => b.lastUsedAt - a.lastUsedAt)
      .slice(0, MAX_TRACKED_ENTRIES);
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function recordMentionUsage(
  usage: MentionUsageMap,
  kind: "bot" | "project",
  id: string,
  now = Date.now(),
): MentionUsageMap {
  const key = mentionUsageKey(kind, id);
  const prev = usage[key];
  const next: MentionUsageMap = {
    ...usage,
    [key]: {
      count: (prev?.count ?? 0) + 1,
      lastUsedAt: Math.max(now, prev?.lastUsedAt ?? 0),
    },
  };
  saveMentionUsage(next);
  return next;
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function recencyDecay(timestampMs: number, now: number): number {
  if (timestampMs <= 0) return 0;
  const ageMs = Math.max(0, now - timestampMs);
  return 0.5 ** (ageMs / SEVEN_DAYS_MS);
}

function newlyAddedBoost(createdAtMs: number, now: number): number {
  if (createdAtMs <= 0) return 0;
  const ageMs = Math.max(0, now - createdAtMs);
  if (ageMs >= SEVEN_DAYS_MS) return 0;
  return 18 * (1 - ageMs / SEVEN_DAYS_MS);
}

export interface MentionRankingContext {
  readonly usage: MentionUsageMap;
  readonly tasks: ReadonlyArray<
    Pick<
      InboxTask,
      "assignedBotId" | "primaryProjectId" | "linkedProjectIds" | "updatedAt" | "createdAt"
    >
  >;
  readonly conversations: ReadonlyArray<Pick<Conversation, "botId" | "updatedAt" | "createdAt">>;
  readonly now: number;
}

export function buildMentionActivityIndex(context: MentionRankingContext): {
  readonly botActivityScore: ReadonlyMap<string, number>;
  readonly projectActivityScore: ReadonlyMap<string, number>;
} {
  const botActivityScore = new Map<string, number>();
  const projectActivityScore = new Map<string, number>();

  for (const task of context.tasks) {
    const ts = parseTimestampMs(task.updatedAt || task.createdAt);
    const weight = 6 * recencyDecay(ts, context.now);
    if (weight <= 0.01) continue;

    if (task.assignedBotId) {
      botActivityScore.set(
        task.assignedBotId,
        Math.min(40, (botActivityScore.get(task.assignedBotId) ?? 0) + weight),
      );
    }

    const projectIds = new Set<string>();
    if (task.primaryProjectId) projectIds.add(task.primaryProjectId);
    for (const pid of task.linkedProjectIds ?? []) {
      if (pid) projectIds.add(pid);
    }
    for (const pid of projectIds) {
      projectActivityScore.set(pid, Math.min(40, (projectActivityScore.get(pid) ?? 0) + weight));
    }
  }

  for (const conv of context.conversations) {
    if (!conv.botId) continue;
    const ts = parseTimestampMs(conv.updatedAt || conv.createdAt);
    const weight = 4 * recencyDecay(ts, context.now);
    if (weight <= 0.01) continue;
    botActivityScore.set(
      conv.botId,
      Math.min(40, (botActivityScore.get(conv.botId) ?? 0) + weight),
    );
  }

  return { botActivityScore, projectActivityScore };
}

export function scoreMentionItem(input: {
  readonly kind: "bot" | "project";
  readonly id: string;
  readonly createdAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
  readonly usage: MentionUsageMap;
  readonly activityScore: number;
  readonly now: number;
}): { readonly score: number; readonly recencyMs: number } {
  const usageEntry = input.usage[mentionUsageKey(input.kind, input.id)];
  const usageDecay = usageEntry ? recencyDecay(usageEntry.lastUsedAt, input.now) : 0;
  const frecencyScore = usageEntry ? Math.min(200, usageEntry.count * (10 + 25 * usageDecay)) : 0;

  const createdAtMs = parseTimestampMs(input.createdAt);
  const updatedAtMs = parseTimestampMs(input.updatedAt);
  const freshnessScore = newlyAddedBoost(createdAtMs, input.now);

  const score = frecencyScore + input.activityScore + freshnessScore;
  const recencyMs = Math.max(usageEntry?.lastUsedAt ?? 0, createdAtMs, updatedAtMs);
  return { score, recencyMs };
}

export function compareRankedMentionCandidates(
  a: { readonly score: number; readonly recencyMs: number; readonly label: string },
  b: { readonly score: number; readonly recencyMs: number; readonly label: string },
): number {
  if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
  if (b.recencyMs !== a.recencyMs) return b.recencyMs - a.recencyMs;
  return a.label.localeCompare(b.label);
}

export function rankBotCandidates(
  bots: ReadonlyArray<BotRosterItem>,
  context: MentionRankingContext,
  activityScoreByBot: ReadonlyMap<string, number>,
): Array<{ readonly bot: BotRosterItem; readonly score: number; readonly recencyMs: number }> {
  return bots
    .map((bot) => {
      const ranked = scoreMentionItem({
        kind: "bot",
        id: bot.id,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
        usage: context.usage,
        activityScore: activityScoreByBot.get(bot.id) ?? 0,
        now: context.now,
      });
      return { bot, ...ranked };
    })
    .sort((a, b) =>
      compareRankedMentionCandidates(
        { score: a.score, recencyMs: a.recencyMs, label: a.bot.name },
        { score: b.score, recencyMs: b.recencyMs, label: b.bot.name },
      ),
    );
}

export function rankProjectCandidates(
  projects: ReadonlyArray<ProjectInstance>,
  context: MentionRankingContext,
  activityScoreByProject: ReadonlyMap<string, number>,
): Array<{
  readonly project: ProjectInstance;
  readonly score: number;
  readonly recencyMs: number;
}> {
  return projects
    .map((project) => {
      const ranked = scoreMentionItem({
        kind: "project",
        id: project.id,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt ?? project.lastSeenAt,
        usage: context.usage,
        activityScore: activityScoreByProject.get(project.id) ?? 0,
        now: context.now,
      });
      return { project, ...ranked };
    })
    .sort((a, b) =>
      compareRankedMentionCandidates(
        { score: a.score, recencyMs: a.recencyMs, label: a.project.name },
        { score: b.score, recencyMs: b.recencyMs, label: b.project.name },
      ),
    );
}
