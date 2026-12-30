// @effect-diagnostics globalDate:off
import type {
  AgentAccount,
  BotProfile,
  BotSidebarAppearancePatch,
  BotSidebarAppearancePreferences,
  BotSidebarBotLayoutMode,
  BotSidebarGroup,
  BotSidebarLayout,
  BotSidebarPreferences,
  BotSidebarSessionCenterMode,
  BotSidebarViewTab,
  Conversation,
  DomainEvent,
  InboxTask,
  ProjectInstance,
  ProjectKind,
  ProjectStatus,
  QuotaSnapshot,
  Run,
  SupervisorDataStore,
  Task,
  TimelineEntry,
} from "@botvis/contracts";
import type { BotvisProjectionsStore, TaskOrchestrator } from "@botvis/execution";

export interface BotRosterItem extends BotProfile {
  readonly unread: number;
  readonly needsAction: number;
  readonly approvals: number;
  readonly pendingConfirmations: number;
  readonly pendingConfirmationConversationIds?: readonly string[];
  readonly running: number;
  readonly waiting: number;
  readonly lastRunStatus: string | null;
  readonly lastMessagePreview?: string | null;
  readonly lastMessageAt?: string | null;
  readonly lastCompletedAt?: string | null;
  readonly lastReadAt?: string | null;
  readonly hasUnreadCompletion?: boolean;
}

export const BOT_READ_WATERMARKS_META_KEY = "botvis:bot-read-watermarks:v1";
export const BOT_SIDEBAR_PREFERENCES_META_KEY = "botvis:bot-sidebar-preferences:v1";
const DEFAULT_PINNED_BOT_ID = "bot-default";

const MAX_CUSTOM_BOT_AVATAR_URL_LENGTH = 2_400_000;
const MAX_CUSTOM_BOT_AVATAR_SVG_BYTES = 256 * 1024;
const MAX_BUILTIN_BOT_AVATAR_LENGTH = 256;
const CUSTOM_BOT_AVATAR_DATA_URL_RE =
  /^data:image\/(png|webp|gif|jpeg|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;
const UNSAFE_SVG_PATTERNS: ReadonlyArray<RegExp> = [
  /<script\b/i,
  /<foreignObject\b/i,
  /<iframe\b/i,
  /<object\b/i,
  /<embed\b/i,
  /\bon[a-z]+\s*=/i,
  /(?:javascript|vbscript)\s*:/i,
  /(?:xlink:href|href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i,
  /url\(\s*["']?\s*(?:https?:|\/\/)/i,
  /@import\b/i,
];

/**
 * Validates a Bot `avatar` string. Built-in tokens (`shape:color`, `brand:botvis`, legacy ids)
 * and safe inline image data URLs (`png`, `webp`, `gif`, `jpeg`, sanitized `svg+xml`) are allowed.
 * Returns an error message when invalid, or `null` when valid.
 */
export function validateBotAvatarValue(avatar: string | null | undefined): string | null {
  if (avatar === null || avatar === undefined || avatar === "") return null;
  if (!/^data:/i.test(avatar)) {
    return avatar.length > MAX_BUILTIN_BOT_AVATAR_LENGTH
      ? "Field 'avatar' exceeds maximum identifier length"
      : null;
  }
  if (avatar.length > MAX_CUSTOM_BOT_AVATAR_URL_LENGTH) {
    return "Custom avatar image exceeds maximum allowed size";
  }
  const match = CUSTOM_BOT_AVATAR_DATA_URL_RE.exec(avatar);
  if (!match) {
    return "Custom avatar must be a base64 PNG, WebP, GIF, JPEG, or SVG data URL";
  }
  const subtype = match[1];
  const base64Body = match[2] ?? "";
  if (subtype === "svg+xml") {
    const decoded = Buffer.from(base64Body, "base64");
    if (decoded.byteLength > MAX_CUSTOM_BOT_AVATAR_SVG_BYTES) {
      return "Custom SVG avatar exceeds 256 KB limit";
    }
    const markup = decoded.toString("utf8").trim();
    if (!/<svg\b[\s\S]*<\/svg>\s*$/i.test(markup)) {
      return "Custom SVG avatar must be a complete <svg> document";
    }
    for (const pattern of UNSAFE_SVG_PATTERNS) {
      if (pattern.test(markup)) {
        return "Custom SVG avatar contains disallowed script, event handler, or external URL";
      }
    }
  }
  return null;
}

export interface BotReadWatermarks {
  readonly baselineAt: string | null;
  readonly byBotId: Readonly<Record<string, string>>;
}

function normalizePinnedBotIdsForStore(raw: unknown): string[] {
  const seen = new Set<string>([DEFAULT_PINNED_BOT_ID]);
  const result = [DEFAULT_PINNED_BOT_ID];
  if (!Array.isArray(raw)) return result;
  for (const id of raw) {
    if (typeof id === "string") {
      const trimmed = id.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function normalizeBotSidebarLayoutForStore(raw: unknown): BotSidebarLayout {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { groups: [], botGroupById: {}, botOrder: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawGroups = Array.isArray(obj.groups) ? obj.groups : [];
  const candidateGroups: BotSidebarGroup[] = [];
  const seenGroupIds = new Set<string>();
  for (const entry of rawGroups) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!id || !name || seenGroupIds.has(id)) continue;
    seenGroupIds.add(id);
    const parentId =
      typeof rec.parentId === "string" && rec.parentId.trim().length > 0
        ? rec.parentId.trim()
        : null;
    candidateGroups.push({
      id,
      name,
      parentId,
      collapsed: rec.collapsed === true,
    });
  }

  const level1Ids = new Set(
    candidateGroups.filter((group) => group.parentId === null).map((group) => group.id),
  );
  const validGroups: BotSidebarGroup[] = [];
  const validGroupIds = new Set<string>();
  for (const group of candidateGroups) {
    if (group.parentId === null) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    } else if (group.parentId !== group.id && level1Ids.has(group.parentId)) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    }
  }

  const botGroupById: Record<string, string> = {};
  if (
    obj.botGroupById &&
    typeof obj.botGroupById === "object" &&
    !Array.isArray(obj.botGroupById)
  ) {
    for (const [botId, groupId] of Object.entries(obj.botGroupById as Record<string, unknown>)) {
      if (botId.length > 0 && typeof groupId === "string" && validGroupIds.has(groupId)) {
        botGroupById[botId] = groupId;
      }
    }
  }

  const botOrder: string[] = [];
  const seenBotIds = new Set<string>();
  if (Array.isArray(obj.botOrder)) {
    for (const id of obj.botOrder) {
      if (typeof id === "string" && id.length > 0 && !seenBotIds.has(id)) {
        seenBotIds.add(id);
        botOrder.push(id);
      }
    }
  }

  return {
    groups: validGroups,
    botGroupById,
    botOrder,
  };
}

const VALID_BOT_LAYOUT_MODES = new Set<BotSidebarBotLayoutMode>(["hybrid", "list", "cards"]);
const VALID_SESSION_CENTER_MODES = new Set<BotSidebarSessionCenterMode>([
  "status_bar",
  "inline",
  "hidden",
]);
const VALID_SIDEBAR_VIEW_TABS = new Set<BotSidebarViewTab>(["bots", "projects", "tasks"]);

export const DEFAULT_BOT_SIDEBAR_APPEARANCE: BotSidebarAppearancePreferences = {
  botLayout: "hybrid",
  sessionCenterMode: "status_bar",
  recentSessionsEnabled: true,
  hostSwitcherEnabled: false,
  viewSwitcherEnabled: false,
  hiddenViewModes: [],
};

function normalizeBotSidebarAppearanceForStore(
  raw: unknown,
  fallback: BotSidebarAppearancePreferences = DEFAULT_BOT_SIDEBAR_APPEARANCE,
): BotSidebarAppearancePreferences | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const botLayout =
    typeof obj.botLayout === "string" &&
    VALID_BOT_LAYOUT_MODES.has(obj.botLayout as BotSidebarBotLayoutMode)
      ? (obj.botLayout as BotSidebarBotLayoutMode)
      : fallback.botLayout;
  const hasExplicitSessionCenterMode =
    typeof obj.sessionCenterMode === "string" &&
    VALID_SESSION_CENTER_MODES.has(obj.sessionCenterMode as BotSidebarSessionCenterMode);
  const hasExplicitRecentSessions = typeof obj.recentSessionsEnabled === "boolean";
  const fallbackSessionCenterMode: BotSidebarSessionCenterMode =
    fallback.sessionCenterMode && VALID_SESSION_CENTER_MODES.has(fallback.sessionCenterMode)
      ? fallback.sessionCenterMode
      : fallback.recentSessionsEnabled === false
        ? "hidden"
        : "status_bar";
  const sessionCenterMode: BotSidebarSessionCenterMode = hasExplicitSessionCenterMode
    ? (obj.sessionCenterMode as BotSidebarSessionCenterMode)
    : hasExplicitRecentSessions
      ? obj.recentSessionsEnabled
        ? fallbackSessionCenterMode === "hidden"
          ? "status_bar"
          : fallbackSessionCenterMode
        : "hidden"
      : fallbackSessionCenterMode;
  const recentSessionsEnabled = hasExplicitSessionCenterMode
    ? sessionCenterMode !== "hidden"
    : hasExplicitRecentSessions
      ? (obj.recentSessionsEnabled as boolean)
      : fallback.recentSessionsEnabled;
  const hostSwitcherEnabled =
    typeof obj.hostSwitcherEnabled === "boolean"
      ? obj.hostSwitcherEnabled
      : fallback.hostSwitcherEnabled;
  const viewSwitcherEnabled =
    typeof obj.viewSwitcherEnabled === "boolean"
      ? obj.viewSwitcherEnabled
      : fallback.viewSwitcherEnabled;
  let hiddenViewModes: BotSidebarViewTab[];
  if (Array.isArray(obj.hiddenViewModes)) {
    const seen = new Set<BotSidebarViewTab>();
    hiddenViewModes = [];
    for (const item of obj.hiddenViewModes) {
      if (
        typeof item === "string" &&
        VALID_SIDEBAR_VIEW_TABS.has(item as BotSidebarViewTab) &&
        !seen.has(item as BotSidebarViewTab)
      ) {
        seen.add(item as BotSidebarViewTab);
        hiddenViewModes.push(item as BotSidebarViewTab);
      }
    }
  } else {
    hiddenViewModes = [...fallback.hiddenViewModes];
  }
  return {
    botLayout,
    sessionCenterMode,
    recentSessionsEnabled,
    hostSwitcherEnabled,
    viewSwitcherEnabled,
    hiddenViewModes,
  };
}

export function normalizeBotSidebarPreferences(
  raw: unknown,
  fallbackUpdatedAt: string | null = null,
): BotSidebarPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      pinnedBotIds: [DEFAULT_PINNED_BOT_ID],
      layout: { groups: [], botGroupById: {}, botOrder: [] },
      appearance: null,
      updatedAt: fallbackUpdatedAt,
    };
  }
  const obj = raw as Record<string, unknown>;
  return {
    pinnedBotIds: normalizePinnedBotIdsForStore(obj.pinnedBotIds),
    layout: normalizeBotSidebarLayoutForStore(obj.layout),
    appearance: normalizeBotSidebarAppearanceForStore(obj.appearance),
    updatedAt: isValidIsoTimestamp(obj.updatedAt) ? obj.updatedAt : fallbackUpdatedAt,
  };
}

export function readBotSidebarPreferences(store: BotvisProjectionsStore): BotSidebarPreferences {
  const raw =
    typeof store.getMeta === "function" ? store.getMeta(BOT_SIDEBAR_PREFERENCES_META_KEY) : null;
  if (!raw) {
    return {
      pinnedBotIds: [DEFAULT_PINNED_BOT_ID],
      layout: { groups: [], botGroupById: {}, botOrder: [] },
      appearance: null,
      updatedAt: null,
    };
  }
  try {
    return normalizeBotSidebarPreferences(JSON.parse(raw), null);
  } catch {
    return {
      pinnedBotIds: [DEFAULT_PINNED_BOT_ID],
      layout: { groups: [], botGroupById: {}, botOrder: [] },
      appearance: null,
      updatedAt: null,
    };
  }
}

export function writeBotSidebarPreferences(
  store: BotvisProjectionsStore,
  input: {
    readonly pinnedBotIds?: ReadonlyArray<string> | undefined;
    readonly layout?: BotSidebarLayout | undefined;
    readonly appearance?: BotSidebarAppearancePatch | undefined;
  },
  now: () => Date = () => new Date(),
): BotSidebarPreferences {
  const current = readBotSidebarPreferences(store);
  const nextAppearance =
    input.appearance !== undefined
      ? normalizeBotSidebarAppearanceForStore(
          input.appearance,
          current.appearance ?? DEFAULT_BOT_SIDEBAR_APPEARANCE,
        )
      : (current.appearance ?? null);
  const next: BotSidebarPreferences = {
    pinnedBotIds:
      input.pinnedBotIds !== undefined
        ? normalizePinnedBotIdsForStore(input.pinnedBotIds)
        : current.pinnedBotIds,
    layout:
      input.layout !== undefined ? normalizeBotSidebarLayoutForStore(input.layout) : current.layout,
    appearance: nextAppearance,
    updatedAt: now().toISOString(),
  };
  if (typeof store.setMeta === "function") {
    store.setMeta(BOT_SIDEBAR_PREFERENCES_META_KEY, JSON.stringify(next));
  }
  return next;
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
}

function pickLaterTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs > aMs ? b : a;
}

export function isTimestampAfter(candidate: string | null, baseline: string | null): boolean {
  if (!isValidIsoTimestamp(candidate)) return false;
  if (!isValidIsoTimestamp(baseline)) return true;
  return Date.parse(candidate) > Date.parse(baseline);
}

export function readBotReadWatermarks(store: BotvisProjectionsStore): BotReadWatermarks {
  const raw =
    typeof store.getMeta === "function" ? store.getMeta(BOT_READ_WATERMARKS_META_KEY) : null;
  if (!raw) {
    return { baselineAt: null, byBotId: {} };
  }
  try {
    const parsed = JSON.parse(raw) as {
      baselineAt?: unknown;
      byBotId?: unknown;
    };
    const baselineAt = isValidIsoTimestamp(parsed?.baselineAt) ? parsed.baselineAt : null;
    const byBotId: Record<string, string> = {};
    if (parsed?.byBotId && typeof parsed.byBotId === "object" && !Array.isArray(parsed.byBotId)) {
      for (const [botId, ts] of Object.entries(parsed.byBotId)) {
        if (botId.length > 0 && isValidIsoTimestamp(ts)) {
          byBotId[botId] = ts;
        }
      }
    }
    return { baselineAt, byBotId };
  } catch {
    return { baselineAt: null, byBotId: {} };
  }
}

export function seedBotReadWatermarkBaselineIfNeeded(
  store: BotvisProjectionsStore,
  now: () => Date = () => new Date(),
): BotReadWatermarks {
  if (typeof store.getMeta !== "function" || typeof store.setMeta !== "function") {
    return { baselineAt: null, byBotId: {} };
  }
  if (store.getMeta(BOT_READ_WATERMARKS_META_KEY) !== null) {
    return readBotReadWatermarks(store);
  }
  const hasExistingConversations = store.inbox.listConversations().length > 0;
  const initial: BotReadWatermarks = {
    baselineAt: hasExistingConversations ? now().toISOString() : null,
    byBotId: {},
  };
  store.setMeta(BOT_READ_WATERMARKS_META_KEY, JSON.stringify(initial));
  return initial;
}

export function updateBotReadWatermark(
  store: BotvisProjectionsStore,
  botId: string,
  options: {
    readonly readAt?: string | undefined;
    readonly unread?: boolean | undefined;
    readonly lastCompletedAt?: string | null | undefined;
  } = {},
  now: () => Date = () => new Date(),
): BotReadWatermarks {
  const current = readBotReadWatermarks(store);
  const nextByBotId: Record<string, string> = { ...current.byBotId };
  if (options.unread === true) {
    nextByBotId[botId] = isValidIsoTimestamp(options.lastCompletedAt)
      ? new Date(Date.parse(options.lastCompletedAt) - 1000).toISOString()
      : new Date(0).toISOString();
  } else {
    const requestedReadAt = isValidIsoTimestamp(options.readAt)
      ? options.readAt
      : now().toISOString();
    const completed = isValidIsoTimestamp(options.lastCompletedAt) ? options.lastCompletedAt : null;
    nextByBotId[botId] = pickLaterTimestamp(requestedReadAt, completed) ?? now().toISOString();
  }
  const next: BotReadWatermarks = {
    baselineAt: current.baselineAt,
    byBotId: nextByBotId,
  };
  if (typeof store.setMeta === "function") {
    store.setMeta(BOT_READ_WATERMARKS_META_KEY, JSON.stringify(next));
  }
  return next;
}

export interface ProjectSessionRecord {
  readonly id: string;
  readonly title: string;
  readonly scope: Conversation["scope"];
  readonly botId: string | null;
  readonly projectId: string | null;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly messageCount: number;
  readonly taskCount: number;
}

export interface BotvisNotificationItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly message: string;
  readonly taskId: string | null;
  readonly approvalId: string | null;
  readonly createdAt: string;
  readonly read: boolean;
}

export function filterProjects(
  projects: ProjectInstance[],
  filter: {
    q?: string | undefined;
    tag?: string | undefined;
    kind?: ProjectKind | string | undefined;
    status?: ProjectStatus | string | undefined;
    rootGroupId?: string | undefined;
  } = {},
): ProjectInstance[] {
  const q = filter.q?.trim().toLowerCase() ?? "";
  const tag = filter.tag?.trim().toLowerCase() ?? "";
  return projects.filter((project) => {
    if (filter.rootGroupId && project.rootGroupId !== filter.rootGroupId) return false;
    if (filter.kind && project.kind !== filter.kind) return false;
    if (filter.status && project.status !== filter.status) return false;
    if (tag) {
      const allTags = [...project.userTags, ...project.derivedTags, project.kind].map((t) =>
        t.toLowerCase(),
      );
      if (!allTags.includes(tag)) return false;
    }
    if (q) {
      const haystack = [
        project.id,
        project.name,
        project.realPath,
        project.remoteUrl ?? "",
        ...project.aliases,
        ...project.userTags,
        ...project.derivedTags,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

const EMPTY_PREVIEW_PLACEHOLDERS = new Set(["(empty response)", "empty response"]);

export function formatBotMessagePreview(
  raw: string | null | undefined,
  maxLength = 96,
): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/<botvis_form_submission>\s*\{[\s\S]*?<\/botvis_form_submission>\s*$/i, " ")
    .replace(
      /```(?:botvis-form|botvis-choice|botvis-project-action|botvis-quick-command)[\s\S]*?(?:```|$)/gi,
      " ",
    )
    // Remove code fence markers while preserving readable code text.
    .replace(/```[A-Za-z0-9_-]*/g, " ")
    // Replace markdown images and links with their visible labels.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Strip markdown heading, blockquote, and list markers at line starts.
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    // Strip inline markdown emphasis and code backticks.
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || EMPTY_PREVIEW_PLACEHOLDERS.has(cleaned.toLowerCase())) {
    return null;
  }
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}

function hasPendingChoiceCard(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  const card = metadata.choiceCard;
  return Boolean(card && typeof card === "object" && !Array.isArray(card));
}

function hasPendingProjectAction(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  const action = metadata.projectAction;
  if (!action || typeof action !== "object" || Array.isArray(action)) return false;
  return (action as { status?: unknown }).status === "pending";
}

function hasPendingQuickCommandProposal(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  const proposal = metadata.quickCommandProposal;
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) return false;
  return (proposal as { status?: unknown }).status === "pending";
}

function isSuitablePreviewMessage(msg: {
  readonly senderType: string;
  readonly kind?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}): boolean {
  if (msg.senderType === "system") return false;
  if (msg.kind === "status" || msg.kind === "event") return false;
  const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
  if (status === "cancelled" || status === "steered" || status === "queued") return false;
  return true;
}

export function extractProcessStepPreview(
  metadata: Record<string, unknown> | undefined,
  maxLength = 96,
): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const rawProcess = metadata.process;
  if (!rawProcess || typeof rawProcess !== "object" || Array.isArray(rawProcess)) return null;
  const rawSteps = (rawProcess as { steps?: unknown }).steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;

  const formatStep = (step: unknown): string | null => {
    if (!step || typeof step !== "object" || Array.isArray(step)) return null;
    const rec = step as { title?: unknown; detail?: unknown };
    if (typeof rec.title === "string") {
      const formatted = formatBotMessagePreview(rec.title, maxLength);
      if (formatted) return formatted;
    }
    if (typeof rec.detail === "string") {
      const formatted = formatBotMessagePreview(rec.detail, maxLength);
      if (formatted) return formatted;
    }
    return null;
  };

  for (let i = rawSteps.length - 1; i >= 0; i -= 1) {
    const step = rawSteps[i];
    if (!step || typeof step !== "object" || Array.isArray(step)) continue;
    const status = (step as { status?: unknown }).status;
    if (status !== "running" && status !== "pending") continue;
    const preview = formatStep(step);
    if (preview) return preview;
  }

  for (let i = rawSteps.length - 1; i >= 0; i -= 1) {
    const preview = formatStep(rawSteps[i]);
    if (preview) return preview;
  }

  return null;
}

function resolveMessagePreview(candidate: {
  readonly senderType: string;
  readonly kind?: string | undefined;
  readonly content?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}): string | null {
  if (!isSuitablePreviewMessage(candidate)) return null;
  const formatted = formatBotMessagePreview(candidate.content);
  if (formatted) return formatted;
  if (candidate.senderType !== "user") {
    return extractProcessStepPreview(candidate.metadata);
  }
  return null;
}

export function buildBotRoster(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
): BotRosterItem[] {
  const bots = store.listBots();
  const taskSummaries =
    typeof store.inbox.listBotRosterTaskSummaries === "function"
      ? store.inbox.listBotRosterTaskSummaries()
      : store.inbox
          .listInbox({ limit: 5000 })
          .filter((t) => Boolean(t.assignedBotId))
          .map((t) => ({
            id: t.id,
            assignedBotId: t.assignedBotId!,
            source: t.source ?? "",
            needsAction: t.needsAction,
            isRead: t.isRead,
          }));
  const pendingApprovals = store.governance.listApprovals({ status: "pending" });
  const watermarks = readBotReadWatermarks(store);
  const inFlightMessages =
    typeof store.inbox.listInFlightConversationMessages === "function"
      ? store.inbox.listInFlightConversationMessages(500)
      : [];
  const silentScheduleConvIds =
    typeof store.schedules?.listSilentOccurrenceConversationIds === "function"
      ? store.schedules.listSilentOccurrenceConversationIds()
      : new Set<string>();

  const inFlightByConv = new Map<
    string,
    Array<{ readonly status: "streaming" | "pending" | "queued"; readonly sequence: number }>
  >();
  for (const msg of inFlightMessages) {
    const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
    if (status !== "streaming" && status !== "pending" && status !== "queued") continue;
    let list = inFlightByConv.get(msg.conversationId);
    if (!list) {
      list = [];
      inFlightByConv.set(msg.conversationId, list);
    }
    list.push({ status, sequence: msg.sequence ?? -1 });
  }

  const isExcludedScheduleTask = (task: { readonly id: string; readonly source?: string }) =>
    task.source === "schedule" || silentScheduleConvIds.has(`conv_sched_${task.id}`);

  const tasksByBotId = new Map<string, typeof taskSummaries>();
  const nonScheduleTaskIds: string[] = [];
  const excludedScheduleTaskIds = new Set<string>();
  for (const task of taskSummaries) {
    if (!task.assignedBotId) continue;
    let list = tasksByBotId.get(task.assignedBotId);
    if (!list) {
      list = [];
      tasksByBotId.set(task.assignedBotId, list);
    }
    list.push(task);
    if (isExcludedScheduleTask(task)) {
      excludedScheduleTaskIds.add(task.id);
    } else {
      nonScheduleTaskIds.push(task.id);
    }
  }

  const runs =
    typeof orchestrator.listRunsForTasks === "function"
      ? orchestrator.listRunsForTasks(nonScheduleTaskIds)
      : orchestrator.listRuns();

  const runsByTaskId = new Map<string, typeof runs>();
  for (const run of runs) {
    if (
      excludedScheduleTaskIds.has(run.taskId) ||
      silentScheduleConvIds.has(`conv_sched_${run.taskId}`)
    )
      continue;
    let list = runsByTaskId.get(run.taskId);
    if (!list) {
      list = [];
      runsByTaskId.set(run.taskId, list);
    }
    list.push(run);
  }

  const inFlightConvIdSet = new Set(
    Array.from(inFlightByConv.keys()).filter((convId) => !convId.startsWith("conv_sched_")),
  );
  const convsByBotId =
    typeof store.inbox.listTopActiveConversationsByBot === "function"
      ? store.inbox.listTopActiveConversationsByBot({
          perBotLimit: 20,
          excludeIds: silentScheduleConvIds,
          excludeScheduled: true,
          alwaysIncludeIds: inFlightConvIdSet,
        })
      : (() => {
          const grouped = new Map<string, ReturnType<typeof store.inbox.listConversations>>();
          for (const conv of store.inbox.listConversations({ includeArchived: false })) {
            if (
              !conv.botId ||
              conv.archivedAt ||
              conv.id.startsWith("conv_sched_") ||
              silentScheduleConvIds.has(conv.id)
            )
              continue;
            let list = grouped.get(conv.botId);
            if (!list) {
              list = [];
              grouped.set(conv.botId, list);
            }
            list.push(conv);
          }
          for (const [botId, list] of grouped.entries()) {
            list.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
            grouped.set(botId, list);
          }
          return grouped;
        })();

  const prefetchConvIds = new Set<string>();
  for (const list of convsByBotId.values()) {
    for (let i = 0; i < list.length; i += 1) {
      const conv = list[i]!;
      if (i < 20 || inFlightByConv.has(conv.id)) {
        prefetchConvIds.add(conv.id);
      }
    }
  }

  const recentMsgsByConv: Map<
    string,
    ReturnType<typeof store.inbox.listConversationMessages>
  > = typeof store.inbox.listRecentMessagesByConversationIds === "function"
    ? store.inbox.listRecentMessagesByConversationIds(Array.from(prefetchConvIds), 20, {
        previewOnly: true,
      })
    : new Map();

  return bots.map((bot) => {
    const botTasks = tasksByBotId.get(bot.id) ?? [];
    const botTaskIds = new Set(botTasks.map((t) => t.id));
    const botRuns: typeof runs = [];
    for (const taskId of botTaskIds) {
      const taskRuns = runsByTaskId.get(taskId);
      if (taskRuns) {
        for (const run of taskRuns) botRuns.push(run);
      }
    }
    botRuns.sort((a, b) =>
      (b.updatedAt ?? b.startedAt ?? "").localeCompare(a.updatedAt ?? a.startedAt ?? ""),
    );
    const botConvs = convsByBotId.get(bot.id) ?? [];

    const streamingConvIds = new Set<string>();
    const pendingConvIds = new Set<string>();
    const awaitingInputConvIds = new Set<string>();

    const loadRecentMsgs = (convId: string) => {
      const cached = recentMsgsByConv.get(convId);
      if (cached) return cached;
      if (
        prefetchConvIds.has(convId) &&
        typeof store.inbox.listRecentMessagesByConversationIds === "function"
      ) {
        recentMsgsByConv.set(convId, []);
        return [];
      }
      const loaded =
        typeof store.inbox.listRecentConversationMessages === "function"
          ? store.inbox.listRecentConversationMessages(convId, 20)
          : store.inbox.listConversationMessages(convId, 50);
      recentMsgsByConv.set(convId, loaded);
      return loaded;
    };

    for (const conv of botConvs) {
      const entries = inFlightByConv.get(conv.id);
      if (!entries || entries.length === 0) continue;

      // Find the latest terminal bot reply sequence in this conversation so an
      // orphaned earlier streaming/pending row cannot pin the Bot as running
      // after newer turns have already completed.
      const msgs = loadRecentMsgs(conv.id);
      let latestTerminalSeq = -1;
      for (const msg of msgs) {
        if (msg.senderType === "user" || msg.senderType === "system") continue;
        if (msg.kind === "status" || msg.kind === "handoff_event" || msg.kind === "task_card") {
          continue;
        }
        const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
        if (status === "completed" || status === "failed" || status === "cancelled") {
          const seq = msg.sequence ?? -1;
          if (seq > latestTerminalSeq) {
            latestTerminalSeq = seq;
          }
        }
      }

      let hasStreaming = false;
      let hasPending = false;
      for (const entry of entries) {
        if (latestTerminalSeq >= 0 && entry.sequence >= 0 && entry.sequence < latestTerminalSeq) {
          continue;
        }
        if (entry.status === "streaming") hasStreaming = true;
        else hasPending = true;
      }
      if (hasStreaming) {
        streamingConvIds.add(conv.id);
      } else if (hasPending) {
        pendingConvIds.add(conv.id);
      }
    }

    let lastMessagePreview: string | null = null;
    let lastMessageAt: string | null = null;
    let lastCompletedAt: string | null = null;

    const recentConvs = botConvs.slice(0, 20);
    const orderedRecentConvs =
      streamingConvIds.size > 0
        ? [
            ...recentConvs.filter((conv) => streamingConvIds.has(conv.id)),
            ...recentConvs.filter((conv) => !streamingConvIds.has(conv.id)),
          ]
        : recentConvs;

    for (const conv of orderedRecentConvs) {
      const msgs = loadRecentMsgs(conv.id);

      if (msgs.length === 0) continue;

      if (!streamingConvIds.has(conv.id) && !pendingConvIds.has(conv.id)) {
        const latestMsg = msgs[msgs.length - 1];
        const latestStatus =
          typeof latestMsg?.metadata?.status === "string" ? latestMsg.metadata.status : null;
        const hasChoice =
          latestMsg !== undefined &&
          latestMsg.senderType !== "user" &&
          latestStatus !== "pending" &&
          latestStatus !== "queued" &&
          latestStatus !== "streaming" &&
          hasPendingChoiceCard(latestMsg.metadata);
        const hasProjectAction = msgs.some(
          (msg) =>
            msg.senderType !== "user" &&
            (hasPendingProjectAction(msg.metadata) || hasPendingQuickCommandProposal(msg.metadata)),
        );
        if (hasChoice || hasProjectAction) {
          awaitingInputConvIds.add(conv.id);
        }
      }

      if (lastMessagePreview === null) {
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
          const candidate = msgs[i];
          if (!candidate) continue;
          const formatted = resolveMessagePreview(candidate);
          if (formatted) {
            lastMessagePreview = formatted;
            lastMessageAt = candidate.createdAt;
            break;
          }
        }
      }

      for (const msg of msgs) {
        if (msg.senderType === "user" || msg.senderType === "system") continue;
        if (msg.kind === "status") continue;
        const status = typeof msg.metadata?.status === "string" ? msg.metadata.status : null;
        if (
          status === "pending" ||
          status === "queued" ||
          status === "streaming" ||
          status === "cancelled" ||
          status === "steered"
        ) {
          continue;
        }
        const qualifies =
          formatBotMessagePreview(msg.content) !== null ||
          status === "failed" ||
          hasPendingChoiceCard(msg.metadata) ||
          hasPendingProjectAction(msg.metadata) ||
          hasPendingQuickCommandProposal(msg.metadata);
        if (!qualifies) continue;

        const rawProcess = msg.metadata?.process;
        const procCompletedAt =
          rawProcess && typeof rawProcess === "object" && !Array.isArray(rawProcess)
            ? (rawProcess as { completedAt?: unknown }).completedAt
            : undefined;
        const completedTs = isValidIsoTimestamp(procCompletedAt)
          ? procCompletedAt
          : isValidIsoTimestamp(msg.createdAt)
            ? msg.createdAt
            : null;
        lastCompletedAt = pickLaterTimestamp(lastCompletedAt, completedTs);
      }
    }

    for (const run of botRuns) {
      if (run.status !== "completed" && run.status !== "failed") continue;
      const runCompletedTs = isValidIsoTimestamp(run.completedAt)
        ? run.completedAt
        : isValidIsoTimestamp(run.updatedAt)
          ? run.updatedAt
          : null;
      lastCompletedAt = pickLaterTimestamp(lastCompletedAt, runCompletedTs);
    }

    const effectiveReadAt = watermarks.byBotId[bot.id] ?? watermarks.baselineAt ?? null;
    const hasUnreadCompletion =
      streamingConvIds.size === 0 &&
      pendingConvIds.size === 0 &&
      awaitingInputConvIds.size === 0 &&
      lastCompletedAt !== null &&
      isTimestampAfter(lastCompletedAt, effectiveReadAt);
    const pendingConfirmationConversationIds = Array.from(awaitingInputConvIds);

    return {
      ...bot,
      unread: botTasks.filter((t) => !t.isRead && !isExcludedScheduleTask(t)).length,
      needsAction: botTasks.filter((t) => t.needsAction).length,
      approvals: pendingApprovals.filter((a) => a.botId === bot.id || botTaskIds.has(a.taskId))
        .length,
      pendingConfirmations: pendingConfirmationConversationIds.length,
      ...(pendingConfirmationConversationIds.length > 0
        ? { pendingConfirmationConversationIds }
        : {}),
      // Sidebar status reflects active replying/waiting conversations rather than stacking task/run counts on top.
      running: streamingConvIds.size,
      waiting: pendingConvIds.size,
      lastRunStatus: botRuns[0]?.status ?? null,
      lastMessagePreview,
      lastMessageAt,
      lastCompletedAt,
      lastReadAt: effectiveReadAt,
      hasUnreadCompletion,
    };
  });
}

export function buildProjectSessions(
  store: BotvisProjectionsStore,
  projectId: string,
  filter: { q?: string | undefined; botId?: string | undefined } = {},
): { sessions: ProjectSessionRecord[]; tasks: InboxTask[] } {
  const tasks = store.inbox.listInbox({ projectId, botId: filter.botId, q: filter.q, limit: 500 });
  const linkedConvIds = new Set(
    tasks.map((t) => t.sourceConversationId).filter((v): v is string => Boolean(v)),
  );
  const q = filter.q?.trim().toLowerCase() ?? "";
  const byId = new Map<string, ReturnType<typeof store.inbox.listConversations>[number]>();
  for (const conv of store.inbox.listConversations({
    projectId,
    botId: filter.botId,
    ...(q ? { q } : {}),
  })) {
    byId.set(conv.id, conv);
  }
  for (const linkedId of linkedConvIds) {
    if (byId.has(linkedId)) continue;
    const conv = store.inbox.getConversation(linkedId);
    if (!conv) continue;
    if (filter.botId && conv.botId !== filter.botId) continue;
    if (q && !conv.title.toLowerCase().includes(q)) continue;
    byId.set(conv.id, conv);
  }
  const conversations = Array.from(byId.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const messageCounts =
    typeof store.inbox.countMessagesByConversationIds === "function"
      ? store.inbox.countMessagesByConversationIds(conversations.map((c) => c.id))
      : null;
  const taskCounts = new Map<string, number>();
  for (const task of tasks) {
    if (!task.sourceConversationId) continue;
    taskCounts.set(task.sourceConversationId, (taskCounts.get(task.sourceConversationId) ?? 0) + 1);
  }

  const sessions: ProjectSessionRecord[] = conversations.map((conv) => ({
    id: conv.id,
    title: conv.title,
    scope: conv.scope,
    botId: conv.botId,
    projectId: conv.projectId,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    messageCount:
      messageCounts !== null
        ? (messageCounts.get(conv.id) ?? 0)
        : store.inbox.listConversationMessages(conv.id, 1000).length,
    taskCount: taskCounts.get(conv.id) ?? 0,
  }));
  return { sessions, tasks };
}

export function buildTaskTimeline(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  task: Task,
): TimelineEntry[] {
  const raw: Array<Omit<TimelineEntry, "sequence">> = [];
  for (const runEvent of orchestrator.listTaskTimeline(task.id)) {
    raw.push({
      id: runEvent.id,
      kind: "run",
      occurredAt: runEvent.occurredAt,
      conversationId: runEvent.conversationId,
      taskId: runEvent.taskId,
      runId: runEvent.runId,
      handoffId: runEvent.handoffId ?? null,
      summary: runEvent.message ?? runEvent.type,
      payload: { type: runEvent.type, provider: runEvent.provider, ...runEvent.payload },
    });
  }
  for (const handoff of orchestrator.listTaskHandoffs(task.id)) {
    raw.push({
      id: `tl-${handoff.id}`,
      kind: "handoff",
      occurredAt: handoff.createdAt,
      conversationId: handoff.conversationId,
      taskId: handoff.taskId,
      runId: handoff.targetRunId ?? handoff.sourceRunId,
      handoffId: handoff.id,
      summary: `Handoff ${handoff.sourceRunId} -> ${handoff.targetProvider ?? "target"} (${handoff.status})`,
      payload: { status: handoff.status, targetRunId: handoff.targetRunId, reason: handoff.reason },
    });
  }
  for (const approval of store.governance.listApprovals({ taskId: task.id })) {
    raw.push({
      id: `tl-${approval.id}`,
      kind: "approval",
      occurredAt: approval.createdAt,
      conversationId: approval.conversationId,
      taskId: approval.taskId,
      runId: approval.runId,
      approvalId: approval.id,
      summary: `Approval [${approval.action}] ${approval.status}: ${approval.summary}`,
      payload: { action: approval.action, riskLevel: approval.riskLevel, status: approval.status },
    });
  }
  for (const ev of store.events.list({ aggregateId: task.id })) {
    raw.push({
      id: ev.id,
      kind: "event",
      occurredAt: ev.occurredAt,
      conversationId: task.sourceConversationId,
      taskId: task.id,
      runId: null,
      summary: ev.type,
      payload: ev.payload,
    });
  }
  raw.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  return raw.map((item, idx) => ({ ...item, sequence: idx + 1 }));
}

export function buildUsageResponse(orchestrator: TaskOrchestrator) {
  const summary = orchestrator.accountBroker.getUsageSummary();
  const accounts: AgentAccount[] = orchestrator.accountBroker.listAccounts();
  const leases = orchestrator.accountBroker.listActiveLeases();
  const quotaSnapshots: QuotaSnapshot[] = orchestrator.accountBroker.listQuotaSnapshots();
  const runs = orchestrator.listRuns();
  const byProvider = Object.values(summary.byProvider).map((bucket) => ({
    provider: bucket.provider,
    accountCount: bucket.accountCount,
    healthyAccounts: bucket.healthyAccounts,
    activeLeases: bucket.activeLeases,
    runCount: runs.filter((r) => r.provider === bucket.provider).length,
    totalTokens: bucket.totalTokens,
    estimatedCostUsd: bucket.estimatedCostUsd,
  }));
  return {
    totalRuns: Math.max(summary.totalRuns, runs.length),
    activeLeasesCount: leases.length,
    estimatedCostTotal: summary.totalEstimatedCostUsd,
    totalTokens: summary.totalTokens,
    accounts,
    leases,
    quotaSnapshots,
    byProvider,
    budgets: summary.budgets,
  };
}

export function buildNotifications(store: BotvisProjectionsStore): BotvisNotificationItem[] {
  const items: BotvisNotificationItem[] = [];
  for (const apr of store.governance.listApprovals({ status: "pending" })) {
    items.push({
      id: `notif-apr-${apr.id}`,
      kind: "approval",
      title: `Approval required: ${apr.action}`,
      message: apr.summary,
      taskId: apr.taskId,
      approvalId: apr.id,
      createdAt: apr.createdAt,
      read: false,
    });
  }
  for (const task of store.inbox.listInbox({ needsAction: true, limit: 50 })) {
    if (task.status === "approval") continue;
    items.push({
      id: `notif-task-${task.id}`,
      kind: task.status,
      title: task.title,
      message: task.description || `Task is ${task.status}`,
      taskId: task.id,
      approvalId: null,
      createdAt: task.updatedAt,
      read: task.isRead,
    });
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items.slice(0, 100);
}

export function createSupervisorDataStoreAdapter(
  store: BotvisProjectionsStore,
  orchestrator: TaskOrchestrator,
  emitEvent: (ev: DomainEvent) => void,
): SupervisorDataStore {
  return {
    listProjects: async (filter) => filterProjects(store.listProjects(), filter),
    getProject: async (projectId) => store.getProject(projectId),
    getLatestProjectHealth: async (projectId) => store.listProjectHealth(projectId, 1)[0] ?? null,
    listProjectHealth: async (projectId, limit) => store.listProjectHealth(projectId, limit),
    listTasks: async (filter) => store.inbox.listTasks(filter),
    getTask: async (taskId) => store.inbox.getTask(taskId),
    createChildTask: async (parentTaskId, input) =>
      store.inbox.createChildTask(parentTaskId, input),
    listConversations: async (filter) =>
      store.inbox.listConversations().filter((c) => {
        if (filter?.projectId && c.projectId !== filter.projectId) return false;
        if (filter?.botId && c.botId !== filter.botId) return false;
        return true;
      }),
    getConversation: async (conversationId) => store.inbox.getConversation(conversationId),
    addConversationMessage: async (input) => store.inbox.addConversationMessage(input),
    listBots: async () => store.listBots(),
    getBot: async (botId) => store.listBots().find((b) => b.id === botId) ?? null,
    listRuns: async (taskId) => orchestrator.listRuns(taskId ? { taskId } : undefined) as Run[],
    getRun: async (runId) => (orchestrator.getRun(runId) as Run | null) ?? null,
    listAccounts: async (provider) =>
      orchestrator.accountBroker.listAccounts(provider ? { provider } : undefined),
    listQuotaSnapshots: async (accountId, limit) => {
      const snaps = orchestrator.accountBroker.listQuotaSnapshots(accountId);
      return limit !== undefined ? snaps.slice(0, limit) : snaps;
    },
    listAccountLeases: async (accountId, activeOnly) =>
      activeOnly
        ? orchestrator.accountBroker.listActiveLeases(accountId)
        : store.execution.listAccountLeases(accountId ? { accountId } : undefined),
    appendEvent: async (aggregateType, aggregateId, type, payload) => {
      const ev = store.events.append(aggregateType, aggregateId, type, payload);
      emitEvent(ev);
      return ev;
    },
  };
}
