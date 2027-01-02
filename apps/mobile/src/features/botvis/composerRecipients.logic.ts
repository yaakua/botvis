import type { ProjectIconOverride } from "@t3tools/contracts";

import type { BotvisMobileLocale } from "./i18n";
import {
  isBotConversationThreadId,
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
} from "./projectIdentity";
import type { BotRosterItem, ProjectInstance, Schedule } from "./types";

const MAX_MENU_RECIPIENTS = 8;
const MAX_MENU_RECIPIENTS_PER_GROUP = 6;
const BOTVIS_INTERNAL_THREAD_PREFIX = "botvis:";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type MobileComposerRecipientGroup = "bot" | "project" | "schedule";
export type MobileComposerRecipientBehavior = "inline-mention" | "reroute";

export interface MobileWorkspaceProjectIconSource {
  readonly workspaceRoot: string;
  readonly faviconPath?: string | null | undefined;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}

export interface MobileComposerRecipient {
  readonly id: string;
  readonly targetId: string;
  readonly name: string;
  readonly description: string;
  readonly group: MobileComposerRecipientGroup;
  readonly searchTerms?: ReadonlyArray<string> | undefined;
  readonly behavior: MobileComposerRecipientBehavior;
  readonly disabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly botAvatar?: string | null | undefined;
  readonly projectWorkspaceRoot?: string | null | undefined;
  readonly projectFaviconPath?: string | null | undefined;
  readonly projectIcon?: ProjectIconOverride | null | undefined;
}

export interface BuildMobileBotvisComposerRecipientsInput {
  readonly threadId: string | null | undefined;
  readonly isBotMode?: boolean | undefined;
  readonly currentProjectId?: string | null | undefined;
  readonly currentProjectWorkspaceRoot?: string | null | undefined;
  readonly currentBotId?: string | null | undefined;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly workspaceProjects?: ReadonlyArray<MobileWorkspaceProjectIconSource> | undefined;
  readonly managedProjectIds?: ReadonlySet<string> | null | undefined;
  readonly schedules?: ReadonlyArray<Schedule> | undefined;
  readonly locale: BotvisMobileLocale;
  readonly now?: number | undefined;
}

export function isBotModeThreadId(threadId: string | null | undefined): boolean {
  if (!threadId) return false;
  return isBotConversationThreadId(threadId) || threadId.startsWith("botvis:draft:");
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function newlyAddedBoost(createdAtMs: number, now: number): number {
  if (createdAtMs <= 0) return 0;
  const ageMs = Math.max(0, now - createdAtMs);
  if (ageMs >= SEVEN_DAYS_MS) return 0;
  return 18 * (1 - ageMs / SEVEN_DAYS_MS);
}

function compareRankedCandidates(
  left: { readonly score: number; readonly recencyMs: number; readonly label: string },
  right: { readonly score: number; readonly recencyMs: number; readonly label: string },
): number {
  if (Math.abs(right.score - left.score) > 0.001) return right.score - left.score;
  if (right.recencyMs !== left.recencyMs) return right.recencyMs - left.recencyMs;
  return left.label.localeCompare(right.label);
}

function rankBots(bots: ReadonlyArray<BotRosterItem>, now: number): BotRosterItem[] {
  return bots
    .map((bot) => {
      const createdAtMs = parseTimestampMs(bot.createdAt);
      const updatedAtMs = parseTimestampMs(bot.updatedAt);
      const lastMessageMs = parseTimestampMs(bot.lastMessageAt);
      return {
        bot,
        score: newlyAddedBoost(createdAtMs, now),
        recencyMs: Math.max(createdAtMs, updatedAtMs, lastMessageMs),
      };
    })
    .sort((left, right) =>
      compareRankedCandidates(
        { score: left.score, recencyMs: left.recencyMs, label: left.bot.name },
        { score: right.score, recencyMs: right.recencyMs, label: right.bot.name },
      ),
    )
    .map((entry) => entry.bot);
}

function rankProjects(projects: ReadonlyArray<ProjectInstance>, now: number): ProjectInstance[] {
  return projects
    .map((project) => {
      const createdAtMs = parseTimestampMs(project.createdAt);
      const updatedAtMs = parseTimestampMs(project.updatedAt ?? project.lastSeenAt);
      return {
        project,
        score: newlyAddedBoost(createdAtMs, now),
        recencyMs: Math.max(createdAtMs, updatedAtMs),
      };
    })
    .sort((left, right) =>
      compareRankedCandidates(
        { score: left.score, recencyMs: left.recencyMs, label: left.project.name },
        { score: right.score, recencyMs: right.recencyMs, label: right.project.name },
      ),
    )
    .map((entry) => entry.project);
}

function isSameProject(
  project: ProjectInstance,
  currentProjectId: string | null | undefined,
  currentWorkspaceRoot: string | null | undefined,
): boolean {
  if (currentProjectId && project.id === currentProjectId) return true;
  const trimmedRoot = currentWorkspaceRoot?.trim();
  if (!trimmedRoot) return false;
  return project.workspaceRoot === trimmedRoot || project.realPath === trimmedRoot;
}

function buildProjectSearchTerms(project: ProjectInstance): string[] {
  const terms = new Set<string>();
  if (project.id) terms.add(project.id);
  for (const alias of project.aliases ?? []) {
    if (alias.trim()) terms.add(alias.trim());
  }
  const dirName = (project.workspaceRoot || project.realPath || "")
    .split(/[\\/]/)
    .filter(Boolean)
    .at(-1);
  if (dirName) terms.add(dirName);
  return Array.from(terms);
}

/** Mirrors desktop `buildBotvisComposerRecipients` (`packages/botvis-web`): inline mentions for Bots/Projects (plus Schedules in Bot Mode). */
function pickLocaleText(locale: BotvisMobileLocale, en: string, zh: string): string {
  return locale === "zh" ? zh : en;
}

export function buildMobileBotvisComposerRecipients(
  input: BuildMobileBotvisComposerRecipientsInput,
): MobileComposerRecipient[] {
  const isBotMode = input.isBotMode ?? isBotModeThreadId(input.threadId);
  const now = input.now ?? Date.now();
  const recipients: MobileComposerRecipient[] = [];

  const uniqueEnabledBots: BotRosterItem[] = [];
  const seenBotIds = new Set<string>();
  for (const bot of input.bots) {
    if (!bot.enabled || seenBotIds.has(bot.id)) continue;
    if (isBotMode && input.currentBotId && bot.id === input.currentBotId) continue;
    seenBotIds.add(bot.id);
    uniqueEnabledBots.push(bot);
  }
  const rankedBots = rankBots(uniqueEnabledBots, now);

  const botDescription = pickLocaleText(
    input.locale,
    "Mention this Bot to collaborate or delegate",
    "提及此 Bot 协作或同步任务",
  );
  for (const bot of rankedBots) {
    recipients.push({
      id: `botvis-bot:${bot.id}`,
      targetId: bot.id,
      name: bot.name,
      description: botDescription,
      group: "bot",
      searchTerms: [bot.id],
      behavior: "inline-mention",
      ...(bot.avatar !== undefined ? { botAvatar: bot.avatar } : {}),
    });
  }

  const workspaceProjectByRoot = new Map<string, MobileWorkspaceProjectIconSource>();
  for (const wp of input.workspaceProjects ?? []) {
    const key = normalizeProjectRootPath(wp.workspaceRoot);
    if (key) workspaceProjectByRoot.set(key, wp);
  }

  const resolveProjectIconFields = (project: ProjectInstance) => {
    const matched =
      workspaceProjectByRoot.get(normalizeProjectRootPath(project.workspaceRoot)) ??
      workspaceProjectByRoot.get(normalizeProjectRootPath(project.realPath)) ??
      null;
    const projectWorkspaceRoot =
      matched?.workspaceRoot || project.workspaceRoot || project.realPath || null;
    const projectFaviconPath =
      matched?.faviconPath ?? project.userLogoRef ?? project.logoRef ?? null;
    const projectIcon = matched?.projectIcon ?? null;
    return {
      ...(projectWorkspaceRoot ? { projectWorkspaceRoot } : {}),
      ...(projectFaviconPath ? { projectFaviconPath } : {}),
      ...(projectIcon ? { projectIcon } : {}),
    };
  };

  const uniqueActiveProjects: ProjectInstance[] = [];
  const seenProjectIds = new Set<string>();
  for (const project of input.projects) {
    if (
      project.status !== "active" ||
      seenProjectIds.has(project.id) ||
      isInternalBotvisChatProject(project)
    ) {
      continue;
    }
    seenProjectIds.add(project.id);
    uniqueActiveProjects.push(project);
  }

  if (isBotMode) {
    const managedSet = input.managedProjectIds ?? null;
    const managedProjects = managedSet
      ? uniqueActiveProjects.filter((project) => managedSet.has(project.id))
      : uniqueActiveProjects;
    const otherProjects = managedSet
      ? uniqueActiveProjects.filter((project) => !managedSet.has(project.id))
      : [];
    const unmanagedProjectReason =
      input.locale === "zh"
        ? "当前项目不属于当前 Bot 管辖"
        : "This project is not managed by the current Bot";

    for (const project of rankProjects(managedProjects, now)) {
      recipients.push({
        id: `botvis-project:${project.id}`,
        targetId: project.id,
        name: project.name,
        description: project.workspaceRoot || project.realPath,
        group: "project",
        searchTerms: buildProjectSearchTerms(project),
        behavior: "inline-mention",
        ...resolveProjectIconFields(project),
      });
    }
    for (const project of rankProjects(otherProjects, now)) {
      recipients.push({
        id: `botvis-project:${project.id}`,
        targetId: project.id,
        name: project.name,
        description: project.workspaceRoot || project.realPath,
        group: "project",
        searchTerms: buildProjectSearchTerms(project),
        behavior: "inline-mention",
        disabled: true,
        disabledReason: unmanagedProjectReason,
        ...resolveProjectIconFields(project),
      });
    }

    const uniqueSchedules: Schedule[] = [];
    const seenScheduleIds = new Set<string>();
    for (const schedule of input.schedules ?? []) {
      if (!schedule.id || !schedule.name.trim() || seenScheduleIds.has(schedule.id)) continue;
      seenScheduleIds.add(schedule.id);
      uniqueSchedules.push(schedule);
    }
    const sortSchedules = (list: Schedule[]) =>
      list.sort(
        (left, right) =>
          Number(right.enabled) - Number(left.enabled) ||
          right.updatedAt.localeCompare(left.updatedAt),
      );
    const ownedSchedules = sortSchedules(
      uniqueSchedules.filter(
        (schedule) => !input.currentBotId || schedule.botId === input.currentBotId,
      ),
    );
    const unmanagedSchedules = sortSchedules(
      uniqueSchedules.filter(
        (schedule) => Boolean(input.currentBotId) && schedule.botId !== input.currentBotId,
      ),
    );
    const unmanagedScheduleReason =
      input.locale === "zh"
        ? "当前定时任务不属于当前 Bot 管辖"
        : "This schedule is not managed by the current Bot";
    const pushScheduleRecipient = (schedule: Schedule, disabled: boolean) => {
      const statusLabel =
        input.locale === "zh"
          ? schedule.enabled
            ? "定时任务 · 已启用"
            : "定时任务 · 已暂停"
          : schedule.enabled
            ? "Schedule · Enabled"
            : "Schedule · Paused";
      const description = schedule.cron ? `${statusLabel} (${schedule.cron})` : statusLabel;
      recipients.push({
        id: `botvis-schedule:${schedule.id}`,
        targetId: schedule.id,
        name: schedule.name,
        description,
        group: "schedule",
        searchTerms: [
          schedule.id,
          schedule.cron,
          ...(schedule.timezone ? [schedule.timezone] : []),
          "schedule",
          "cron",
          "定时任务",
        ],
        behavior: "inline-mention",
        ...(disabled ? { disabled: true, disabledReason: unmanagedScheduleReason } : {}),
      });
    };
    for (const schedule of ownedSchedules) {
      pushScheduleRecipient(schedule, false);
    }
    for (const schedule of unmanagedSchedules) {
      pushScheduleRecipient(schedule, true);
    }

    return recipients;
  }

  const otherProjects = rankProjects(
    uniqueActiveProjects.filter(
      (project) =>
        !isSameProject(
          project,
          input.currentProjectId ?? null,
          input.currentProjectWorkspaceRoot ?? null,
        ),
    ),
    now,
  );
  for (const project of otherProjects) {
    recipients.push({
      id: `botvis-project:${project.id}`,
      targetId: project.id,
      name: project.name,
      description: project.workspaceRoot || project.realPath,
      group: "project",
      searchTerms: buildProjectSearchTerms(project),
      behavior: "inline-mention",
      ...resolveProjectIconFields(project),
    });
  }

  return recipients;
}

const fold = (text: string) => text.normalize("NFC").toLowerCase();
const sameName = (left: string, right: string) => fold(left) === fold(right);

function scoreRecipientMatch(recipient: MobileComposerRecipient, needle: string): number | null {
  if (needle.length === 0) return 0;
  const lower = fold(recipient.name);
  if (lower.startsWith(needle)) return 0;
  if (lower.split(/[\s_-]+/u).some((word) => word.startsWith(needle))) return 1;
  if (lower.includes(needle)) return 2;

  for (const term of recipient.searchTerms ?? []) {
    const lowerTerm = fold(term.trim());
    if (!lowerTerm) continue;
    if (lowerTerm.startsWith(needle)) return 3;
    if (lowerTerm.includes(needle)) return 4;
  }
  return null;
}

export interface MatchMobileComposerRecipientsOptions {
  /**
   * Optional per-group quota override. Pass `null` when browsing inside a full scrollable picker
   * sheet so projects and Bots are never silently truncated.
   */
  readonly maxPerGroup?: number | null | undefined;
}

/**
 * Matches desktop `matchComposerRecipients` (`apps/web/src/composerRecipients/composerRecipients.logic.ts`):
 * prefix > word boundary > substring > searchTerm prefix > searchTerm substring.
 * Defaults to a balanced per-group quota (6 per group); pass `maxPerGroup: null` for full sheets.
 */
export function matchMobileComposerRecipients(
  recipients: ReadonlyArray<MobileComposerRecipient>,
  query: string,
  options?: MatchMobileComposerRecipientsOptions,
): MobileComposerRecipient[] {
  const needle = fold(query.trim());
  const seenIds = new Set<string>();
  const scored: Array<{
    readonly recipient: MobileComposerRecipient;
    readonly score: number;
    readonly index: number;
  }> = [];

  for (let index = 0; index < recipients.length; index += 1) {
    const recipient = recipients[index]!;
    if (seenIds.has(recipient.id)) continue;
    seenIds.add(recipient.id);
    const score = scoreRecipientMatch(recipient, needle);
    if (score !== null) {
      scored.push({ recipient, score, index });
    }
  }

  const sorted = [...scored].sort(
    (left, right) => left.score - right.score || left.index - right.index,
  );
  if (options?.maxPerGroup === null) {
    return sorted.map(({ recipient }) => recipient);
  }
  const hasGroups = sorted.some((entry) => Boolean(entry.recipient.group));
  if (!hasGroups) {
    return sorted.slice(0, MAX_MENU_RECIPIENTS).map(({ recipient }) => recipient);
  }

  const limitPerGroup = options?.maxPerGroup ?? MAX_MENU_RECIPIENTS_PER_GROUP;
  const groupCounts = new Map<string, number>();
  const balanced: MobileComposerRecipient[] = [];
  for (const { recipient } of sorted) {
    const groupKey = recipient.group ?? "__default__";
    const count = groupCounts.get(groupKey) ?? 0;
    if (count >= limitPerGroup) continue;
    groupCounts.set(groupKey, count + 1);
    balanced.push(recipient);
  }
  return balanced;
}

/**
 * Filters out Botvis internal `botvis:*` threads (bot conversations, task threads) from `@`
 * thread suggestions in Project Mode, matching desktop `withoutComposerRecipientChats`.
 */
export function withoutBotvisInternalThreads<
  S extends { readonly environmentId: string; readonly id: string },
>(shells: ReadonlyArray<S>, environmentId: string): ReadonlyArray<S> {
  return shells.filter(
    (shell) =>
      shell.environmentId !== environmentId || !shell.id.startsWith(BOTVIS_INTERNAL_THREAD_PREFIX),
  );
}

/**
 * Formats a chosen recipient token for insertion into the composer, matching desktop
 * `composerRecipientMention`.
 */
export function formatComposerRecipientMention(value: string): string {
  return /^[^\s@"/]+$/u.test(value) ? `@${value} ` : `@"${value.replace(/["\\]/gu, "\\$&")}" `;
}

export function rerouteMobileComposerRecipients(
  recipients: ReadonlyArray<MobileComposerRecipient>,
): MobileComposerRecipient[] {
  return recipients.filter((recipient) => !recipient.disabled && recipient.behavior === "reroute");
}

const QUOTED_NAME = /^"((?:\\.|[^"\\])*)"/u;
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}_]/u;
const JOINING_PUNCTUATION = /[./\\]/u;
const LEADING_SEPARATOR = /^[\s,;:.!?]*/u;

const startsMention = (text: string, at: number) =>
  text.charAt(at) === "@" && (at === 0 || !WORD_CHARACTER.test(text.charAt(at - 1)));

const endsMention = (text: string, at: number) => {
  const next = text.charAt(at);
  if (next === "") return true;
  if (WORD_CHARACTER.test(next) || next === "-") return false;
  return !(JOINING_PUNCTUATION.test(next) && WORD_CHARACTER.test(text.charAt(at + 1)));
};

function findRecipientByKey(
  recipients: ReadonlyArray<MobileComposerRecipient>,
  key: string,
): MobileComposerRecipient | undefined {
  const normalized = key.normalize("NFC");
  return (
    recipients.find((recipient) => recipient.id.normalize("NFC") === normalized) ??
    recipients.find((recipient) => sameName(recipient.name, normalized))
  );
}

interface ParsedMention {
  readonly recipient: MobileComposerRecipient;
  readonly start: number;
  readonly end: number;
}

function mentionAt(
  text: string,
  at: number,
  recipients: ReadonlyArray<MobileComposerRecipient>,
): ParsedMention | null {
  const quoted = QUOTED_NAME.exec(text.slice(at + 1));
  if (quoted) {
    const end = at + 1 + quoted[0].length;
    const key = quoted[1]!.replace(/\\(.)/gu, "$1");
    const recipient = findRecipientByKey(recipients, key);
    return recipient === undefined || !endsMention(text, end)
      ? null
      : { recipient, start: at, end };
  }

  let best: { readonly recipient: MobileComposerRecipient; readonly length: number } | undefined;
  for (const candidate of recipients) {
    const normalizedName = candidate.name.normalize("NFC");
    const nameEnd = at + 1 + normalizedName.length;
    if (sameName(text.slice(at + 1, nameEnd), normalizedName) && endsMention(text, nameEnd)) {
      if (!best || normalizedName.length > best.length) {
        best = { recipient: candidate, length: normalizedName.length };
      }
    }
  }
  return best === undefined
    ? null
    : { recipient: best.recipient, start: at, end: at + 1 + best.length };
}

export type MobileRecipientRerouteMessage =
  | { readonly recipient: MobileComposerRecipient; readonly text: string }
  | { readonly recipients: ReadonlyArray<MobileComposerRecipient> };

/**
 * Parses an opening `@ProjectName ...` reroute mention in Project Mode, matching desktop
 * `parseComposerRecipientMessage` for cross-project task dispatch.
 */
export function parseMobileRecipientRerouteMessage(
  prompt: string,
  recipients: ReadonlyArray<MobileComposerRecipient>,
): MobileRecipientRerouteMessage | null {
  const rerouteRecipients = rerouteMobileComposerRecipients(recipients);
  if (rerouteRecipients.length === 0) return null;
  const text = prompt.normalize("NFC");
  const mentions: ParsedMention[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (!startsMention(text, at)) continue;
    const mention = mentionAt(text, at, rerouteRecipients);
    if (mention === null) continue;
    mentions.push(mention);
    at = mention.end - 1;
  }
  const opening =
    mentions[0] !== undefined && text.slice(0, mentions[0].start).trim() === ""
      ? mentions[0]
      : null;
  if (opening === null) return null;

  const afterOpening = opening.end + LEADING_SEPARATOR.exec(text.slice(opening.end))![0].length;
  return {
    recipient: opening.recipient,
    text: text.slice(afterOpening).trim(),
  };
}
