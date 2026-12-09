import { useSyncExternalStore } from "react";

import { applyProjectMentionsToMessage, isInternalBotvisChatProject } from "./projectIdentity";

export interface ProjectMentionCandidate {
  readonly id: string;
  readonly name: string;
  readonly realPath?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly status?: string | undefined;
  readonly kind?: string | undefined;
  readonly derivedTags?: ReadonlyArray<string> | undefined;
  readonly userTags?: ReadonlyArray<string> | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly lastSeenAt?: string | null | undefined;
  readonly updatedAt?: string | null | undefined;
}

export interface BotMentionCandidate {
  readonly id: string;
  readonly name: string;
  readonly enabled?: boolean | undefined;
  readonly role?: string | undefined;
  readonly customRoleLabel?: string | null | undefined;
  readonly description?: string | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
}

export interface ScheduleMentionCandidate {
  readonly id: string;
  readonly botId?: string | undefined;
  readonly name: string;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly promptTemplate?: string | undefined;
  readonly updatedAt?: string | undefined;
}

const EMPTY_SELECTED_MENTIONS: ReadonlyArray<string> = Object.freeze([]);
const selectedMentionsByThreadKey = new Map<string, ReadonlyArray<string>>();
const storeListeners = new Set<() => void>();
const MENTION_NEEDS_QUOTES_RE = /[\s,，。；;！!？?()（）[\]{}"']/u;

function notifySelectedMentionsStore(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

export function subscribeSelectedProjectMentions(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function cleanMentionTokenName(raw: string): string {
  return raw.trim().replace(/^@+/, "").trim();
}

export function normalizeProjectMentionNames(names: ReadonlyArray<string>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const cleaned = cleanMentionTokenName(raw);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

function sameStringList(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function getSelectedProjectMentions(threadKey: string): ReadonlyArray<string> {
  if (!threadKey) return EMPTY_SELECTED_MENTIONS;
  return selectedMentionsByThreadKey.get(threadKey) ?? EMPTY_SELECTED_MENTIONS;
}

export function setSelectedProjectMentions(
  threadKey: string,
  names: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (!threadKey) return EMPTY_SELECTED_MENTIONS;
  const normalized = normalizeProjectMentionNames(names);
  const current = selectedMentionsByThreadKey.get(threadKey) ?? EMPTY_SELECTED_MENTIONS;
  if (sameStringList(current, normalized)) {
    return current;
  }
  if (normalized.length === 0) {
    selectedMentionsByThreadKey.delete(threadKey);
    notifySelectedMentionsStore();
    return EMPTY_SELECTED_MENTIONS;
  }
  const frozen = Object.freeze(normalized);
  selectedMentionsByThreadKey.set(threadKey, frozen);
  notifySelectedMentionsStore();
  return frozen;
}

export function toggleProjectMentionName(
  selected: ReadonlyArray<string>,
  projectName: string,
): string[] {
  const cleaned = cleanMentionTokenName(projectName);
  const current = normalizeProjectMentionNames(selected);
  if (!cleaned) return current;
  const targetKey = cleaned.toLowerCase();
  const exists = current.some((entry) => entry.toLowerCase() === targetKey);
  if (exists) {
    return current.filter((entry) => entry.toLowerCase() !== targetKey);
  }
  return [...current, cleaned];
}

export function toggleProjectMention(
  threadKey: string,
  projectName: string,
): ReadonlyArray<string> {
  const next = toggleProjectMentionName(getSelectedProjectMentions(threadKey), projectName);
  return setSelectedProjectMentions(threadKey, next);
}

export function clearSelectedProjectMentions(threadKey: string): void {
  if (!threadKey || !selectedMentionsByThreadKey.has(threadKey)) return;
  selectedMentionsByThreadKey.delete(threadKey);
  notifySelectedMentionsStore();
}

export function consumeSelectedProjectMentions(threadKey: string): string[] {
  if (!threadKey) return [];
  const current = selectedMentionsByThreadKey.get(threadKey);
  if (!current || current.length === 0) return [];
  const consumed = [...current];
  selectedMentionsByThreadKey.delete(threadKey);
  notifySelectedMentionsStore();
  return consumed;
}

export function useSelectedProjectMentions(threadKey: string | null): ReadonlyArray<string> {
  return useSyncExternalStore(
    subscribeSelectedProjectMentions,
    () => (threadKey ? getSelectedProjectMentions(threadKey) : EMPTY_SELECTED_MENTIONS),
    () => EMPTY_SELECTED_MENTIONS,
  );
}

export function resetSelectedProjectMentionsStoreForTests(): void {
  selectedMentionsByThreadKey.clear();
  storeListeners.clear();
}

function isActiveMentionProject(project: ProjectMentionCandidate): boolean {
  return (
    (project.status === undefined || project.status === "active") &&
    !isInternalBotvisChatProject(project)
  );
}

export function partitionManagedProjects<T extends ProjectMentionCandidate>(input: {
  readonly allProjects: ReadonlyArray<T>;
  readonly managedProjects: ReadonlyArray<T>;
  readonly excludeInternal?: (project: T) => boolean;
}): { readonly managed: T[]; readonly unmanaged: T[] } {
  const exclude = input.excludeInternal;
  const isEligible = (project: T): boolean =>
    isActiveMentionProject(project) && (exclude === undefined || !exclude(project));

  const allById = new Map<string, T>();
  const dedupedAll: T[] = [];
  for (const project of input.allProjects) {
    if (!project.id || !project.name.trim() || allById.has(project.id)) continue;
    if (!isEligible(project)) continue;
    allById.set(project.id, project);
    dedupedAll.push(project);
  }

  const managed: T[] = [];
  const managedIds = new Set<string>();
  for (const project of input.managedProjects) {
    if (!project.id || managedIds.has(project.id)) continue;
    const canonical = allById.get(project.id) ?? project;
    if (!canonical.name.trim() || !isEligible(canonical)) continue;
    managedIds.add(canonical.id);
    managed.push(canonical);
  }

  const unmanaged = dedupedAll.filter((project) => !managedIds.has(project.id));
  return { managed, unmanaged };
}

function projectTimestampMs(project: ProjectMentionCandidate): number {
  const candidate = project.updatedAt ?? project.lastSeenAt;
  if (!candidate) return 0;
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function rankQuickTapProjectPills<T extends ProjectMentionCandidate>(input: {
  readonly managedProjects: ReadonlyArray<T>;
  readonly allProjects: ReadonlyArray<T>;
  readonly selectedNames?: ReadonlyArray<string> | undefined;
  readonly excludeSelected?: boolean | undefined;
  readonly includeUnmanagedFallback?: boolean | undefined;
  readonly excludeInternal?: ((project: T) => boolean) | undefined;
  readonly limit?: number | undefined;
}): T[] {
  const { managed, unmanaged } = partitionManagedProjects({
    allProjects: input.allProjects,
    managedProjects: input.managedProjects,
    ...(input.excludeInternal ? { excludeInternal: input.excludeInternal } : {}),
  });

  const selectedKeys = new Set(
    normalizeProjectMentionNames(input.selectedNames ?? []).map((name) => name.toLowerCase()),
  );
  const excludeSelected = input.excludeSelected ?? true;
  const includeUnmanagedFallback = input.includeUnmanagedFallback ?? managed.length === 0;
  const limit = input.limit ?? 8;
  if (limit <= 0) return [];

  const pool: Array<{ readonly project: T; readonly managedRank: number }> = [
    ...managed.map((project) => ({ project, managedRank: 0 })),
    ...(includeUnmanagedFallback ? unmanaged.map((project) => ({ project, managedRank: 1 })) : []),
  ];

  const filtered = excludeSelected
    ? pool.filter(({ project }) => !selectedKeys.has(project.name.trim().toLowerCase()))
    : pool;

  return [...filtered]
    .sort((a, b) => {
      if (!excludeSelected) {
        const aSel = selectedKeys.has(a.project.name.trim().toLowerCase()) ? 0 : 1;
        const bSel = selectedKeys.has(b.project.name.trim().toLowerCase()) ? 0 : 1;
        if (aSel !== bSel) return aSel - bSel;
      }
      if (a.managedRank !== b.managedRank) return a.managedRank - b.managedRank;
      const timeDiff = projectTimestampMs(b.project) - projectTimestampMs(a.project);
      if (timeDiff !== 0) return timeDiff;
      return a.project.name.localeCompare(b.project.name);
    })
    .slice(0, limit)
    .map((entry) => entry.project);
}

export function getProjectPathTail(
  project: Pick<ProjectMentionCandidate, "workspaceRoot" | "realPath">,
): string {
  const raw = (project.workspaceRoot ?? project.realPath ?? "").trim().replace(/[\\/]+$/, "");
  if (!raw) return "";
  const segments = raw.split(/[\\/]+/).filter(Boolean);
  if (segments.length <= 2) return raw;
  return `.../${segments.slice(-2).join("/")}`;
}

function getProjectDirName(
  project: Pick<ProjectMentionCandidate, "workspaceRoot" | "realPath">,
): string {
  const raw = (project.workspaceRoot ?? project.realPath ?? "").trim().replace(/[\\/]+$/, "");
  if (!raw) return "";
  const segments = raw.split(/[\\/]+/).filter(Boolean);
  return segments[segments.length - 1] ?? "";
}

function scoreProjectSearchMatch(project: ProjectMentionCandidate, needle: string): number | null {
  const lowerName = project.name.toLowerCase();
  if (lowerName.startsWith(needle)) return 0;
  if (lowerName.split(/[\s_-]+/u).some((word) => word.startsWith(needle))) return 1;
  if (lowerName.includes(needle)) return 2;

  const secondaryTerms = [getProjectDirName(project), ...(project.aliases ?? [])];
  for (const term of secondaryTerms) {
    const lowerTerm = term.trim().toLowerCase();
    if (!lowerTerm) continue;
    if (lowerTerm.startsWith(needle)) return 3;
    if (lowerTerm.includes(needle)) return 4;
  }

  // Match tags by word prefix so generic tags like "workspace" do not falsely match substrings like "pa".
  const tags = [...(project.userTags ?? []), ...(project.derivedTags ?? [])];
  for (const tag of tags) {
    const lowerTag = tag.trim().toLowerCase();
    if (!lowerTag) continue;
    if (
      lowerTag.startsWith(needle) ||
      lowerTag.split(/[\s_-]+/u).some((word) => word.startsWith(needle))
    ) {
      return 5;
    }
  }

  return null;
}

export function filterProjectsByQuery<T extends ProjectMentionCandidate>(
  projects: ReadonlyArray<T>,
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...projects];
  const scored: Array<{ readonly project: T; readonly score: number; readonly index: number }> = [];
  for (let index = 0; index < projects.length; index += 1) {
    const project = projects[index]!;
    const score = scoreProjectSearchMatch(project, needle);
    if (score !== null) {
      scored.push({ project, score, index });
    }
  }
  return scored
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map((entry) => entry.project);
}

export function filterBotsByQuery<T extends BotMentionCandidate>(
  bots: ReadonlyArray<T>,
  query: string,
  options?: { readonly excludeBotId?: string | null | undefined; readonly enabledOnly?: boolean },
): T[] {
  const needle = query.trim().toLowerCase();
  const enabledOnly = options?.enabledOnly ?? true;
  const seen = new Set<string>();
  const result: T[] = [];

  for (const bot of bots) {
    if (!bot.id || seen.has(bot.id)) continue;
    if (enabledOnly && bot.enabled === false) continue;
    if (options?.excludeBotId && bot.id === options.excludeBotId) continue;
    seen.add(bot.id);
    if (needle) {
      const fields = [
        bot.name,
        bot.id,
        bot.customRoleLabel,
        bot.role,
        bot.description,
        ...(bot.tags ?? []),
      ];
      if (
        !fields.some((field) => typeof field === "string" && field.toLowerCase().includes(needle))
      ) {
        continue;
      }
    }
    result.push(bot);
  }

  return result;
}

export function filterSchedulesByQuery<T extends ScheduleMentionCandidate>(
  schedules: ReadonlyArray<T>,
  query: string,
  options?: { readonly currentBotId?: string | null | undefined },
): { readonly owned: T[]; readonly other: T[] } {
  const needle = query.trim().toLowerCase();
  const seen = new Set<string>();
  const matched: T[] = [];

  for (const schedule of schedules) {
    if (!schedule.id || !schedule.name.trim() || seen.has(schedule.id)) continue;
    seen.add(schedule.id);
    if (needle) {
      const fields = [schedule.name, schedule.id, schedule.cron, schedule.promptTemplate];
      if (
        !fields.some((field) => typeof field === "string" && field.toLowerCase().includes(needle))
      ) {
        continue;
      }
    }
    matched.push(schedule);
  }

  const sortSchedules = (list: T[]) =>
    [...list].sort((a, b) => {
      const enabledDiff = Number(b.enabled !== false) - Number(a.enabled !== false);
      if (enabledDiff !== 0) return enabledDiff;
      const timeDiff = (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
      if (timeDiff !== 0) return timeDiff;
      return a.name.localeCompare(b.name);
    });

  if (!options?.currentBotId) {
    return { owned: sortSchedules(matched), other: [] };
  }

  return {
    owned: sortSchedules(
      matched.filter((item) => !item.botId || item.botId === options.currentBotId),
    ),
    other: sortSchedules(
      matched.filter((item) => Boolean(item.botId) && item.botId !== options.currentBotId),
    ),
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatInlineMentionToken(cleanName: string): string {
  if (MENTION_NEEDS_QUOTES_RE.test(cleanName)) {
    return `@"${cleanName.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return `@${cleanName}`;
}

function buildMentionBoundaryRegex(cleanName: string): RegExp {
  const quoted = escapeRegExp(cleanName.replace(/\\/g, "\\\\").replace(/"/g, '\\"'));
  const unquoted = escapeRegExp(cleanName);
  return new RegExp(`(^|\\s)@(?:"${quoted}"|${unquoted})(?=$|\\s|[.,!?;:，。；！？])`, "gi");
}

export function hasInlineMention(text: string, targetName: string): boolean {
  const cleaned = cleanMentionTokenName(targetName);
  if (!cleaned) return false;
  return buildMentionBoundaryRegex(cleaned).test(text);
}

export function addInlineMention(
  text: string,
  targetName: string,
  options?: { readonly position?: "append" | "prepend" | undefined },
): string {
  const cleaned = cleanMentionTokenName(targetName);
  if (!cleaned) return text;
  if (hasInlineMention(text, cleaned)) return text;

  const token = formatInlineMentionToken(cleaned);
  if (options?.position === "prepend") {
    const trimmedStart = text.trimStart();
    return trimmedStart ? `${token} ${trimmedStart}` : `${token} `;
  }

  if (text.trim().length === 0) {
    return `${token} `;
  }
  return /\s$/.test(text) ? `${text}${token} ` : `${text} ${token} `;
}

export function removeInlineMention(text: string, targetName: string): string {
  const cleaned = cleanMentionTokenName(targetName);
  if (!cleaned) return text;
  const pattern = buildMentionBoundaryRegex(cleaned);
  return text
    .replace(pattern, (_match, leading: string) => leading)
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+/gm, (spaces) => (text.startsWith(spaces) ? "" : spaces))
    .trim();
}

export function toggleInlineMention(
  text: string,
  targetName: string,
): { readonly text: string; readonly added: boolean } {
  if (hasInlineMention(text, targetName)) {
    return { text: removeInlineMention(text, targetName), added: false };
  }
  return { text: addInlineMention(text, targetName), added: true };
}

export function applyProjectMentions(text: string, projectNames: ReadonlyArray<string>): string {
  return applyProjectMentionsToMessage(text, normalizeProjectMentionNames(projectNames));
}
