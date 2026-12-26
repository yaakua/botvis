// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import type * as NodeSqlite from "node:sqlite";
import {
  PROACTIVE_CATEGORIES,
  type InboxTaskPriority,
  type ProactiveAnalysisMeta,
  type ProactiveAnalysisPassKind,
  type ProactiveAnalysisRunSummary,
  type ProactiveAssistantConfig,
  type ProactiveAssistantConfigPatch,
  type ProactiveAssistantSnapshot,
  type ProactiveCategory,
  type ProactiveCategoryFeedbackStat,
  type ProactiveDeliveryChannel,
  type ProactiveFeedbackAction,
  type ProactiveLevel,
  type ProactiveOpenLoop,
  type ProactiveOpenLoopCreateInput,
  type ProactiveOpenLoopKind,
  type ProactiveOpenLoopStatus,
  type ProactiveOpenLoopUpdatePatch,
  type ProactiveQuietHoursConfig,
  type ProactiveSourceRef,
  type ProactiveSuggestion,
  type ProactiveSuggestionStatus,
  type ProactiveTriggerCondition,
  type ProactiveTriggerType,
} from "@botvis/contracts";
import { id } from "./id.ts";
import { redactSecrets } from "./keychain.ts";
import { parseJson, type BotvisDatabase, type EventLogStore } from "./projection-db.ts";

export const DEFAULT_PROACTIVE_BOT_ID = "bot-default" as const;

const CONFIG_KEY_PREFIX = "proactive.config.v1:";
const FEEDBACK_KEY_PREFIX = "proactive.feedback.v1:";
const CURSOR_KEY_PREFIX = "proactive.cursor.v1:";
const MAX_ANALYSIS_RUNS_PER_BOT = 200;

export interface ProactiveCursorPosition {
  readonly createdAt: string;
  readonly messageId: string;
}

export interface ProactiveCursorState {
  readonly threadCursor: ProactiveCursorPosition | null;
  readonly inboxCursor: ProactiveCursorPosition | null;
  readonly lastDailyDeepDate: string | null;
  readonly lastPeriodicAt: string | null;
}

export interface ProactiveUpsertOpenLoopInput extends ProactiveOpenLoopCreateInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly dedupeKey: string;
  readonly status?: ProactiveOpenLoopStatus | undefined;
  readonly lastEvaluatedAt?: string | null | undefined;
}

export interface ProactiveListOpenLoopsFilter {
  readonly botId?: string | undefined;
  readonly kind?: ProactiveOpenLoopKind | undefined;
  readonly status?: ProactiveOpenLoopStatus | ReadonlyArray<ProactiveOpenLoopStatus> | undefined;
  readonly category?: ProactiveCategory | undefined;
  readonly projectId?: string | undefined;
  readonly q?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ProactiveCreateSuggestionInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly openLoopId?: string | null | undefined;
  readonly category: ProactiveCategory;
  readonly priority: InboxTaskPriority;
  readonly deliveryChannel: ProactiveDeliveryChannel;
  readonly title: string;
  readonly whatFound: string;
  readonly whyNow: string;
  readonly whatCanDo: string;
  readonly primaryActionLabel: string;
  readonly actionKind: ProactiveSuggestion["actionKind"];
  readonly actionPrompt: string;
  readonly actionPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly targetProjectIds?: ReadonlyArray<string> | undefined;
  readonly evidence?: ReadonlyArray<ProactiveSourceRef> | undefined;
  readonly analysisMeta: ProactiveAnalysisMeta;
  readonly conversationId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly inboxTaskId?: string | null | undefined;
  readonly status?: ProactiveSuggestionStatus | undefined;
  readonly dedupeKey: string;
}

export interface ProactiveListSuggestionsFilter {
  readonly botId?: string | undefined;
  readonly status?:
    | ProactiveSuggestionStatus
    | ReadonlyArray<ProactiveSuggestionStatus>
    | undefined;
  readonly category?: ProactiveCategory | undefined;
  readonly deliveryChannel?:
    | ProactiveDeliveryChannel
    | ReadonlyArray<ProactiveDeliveryChannel>
    | undefined;
  readonly conversationId?: string | undefined;
  readonly openLoopId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ProactiveSuggestionUpdatePatch {
  readonly deliveryChannel?: ProactiveDeliveryChannel | undefined;
  readonly conversationId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly inboxTaskId?: string | null | undefined;
  readonly status?: ProactiveSuggestionStatus | undefined;
  readonly feedbackAction?: ProactiveFeedbackAction | null | undefined;
  readonly feedbackNote?: string | null | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly resolvedAt?: string | null | undefined;
  readonly priority?: InboxTaskPriority | undefined;
  readonly whatFound?: string | undefined;
  readonly whyNow?: string | undefined;
  readonly whatCanDo?: string | undefined;
  readonly actionPrompt?: string | undefined;
  readonly evidence?: ReadonlyArray<ProactiveSourceRef> | undefined;
  readonly analysisMeta?: ProactiveAnalysisMeta | undefined;
}

export interface ProactiveRecordAnalysisRunInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly passKind: ProactiveAnalysisPassKind;
  readonly status: "completed" | "skipped" | "failed";
  readonly modelLabel?: string | null | undefined;
  readonly dataScopes?: ReadonlyArray<string> | undefined;
  readonly scannedMessages?: number | undefined;
  readonly extractedLoops?: number | undefined;
  readonly closedLoops?: number | undefined;
  readonly generatedSuggestions?: number | undefined;
  readonly deliveredCount?: number | undefined;
  readonly estimatedTokens?: number | undefined;
  readonly skipReason?: string | null | undefined;
  readonly startedAt: string;
  readonly completedAt?: string | null | undefined;
}

function sanitizeText(value: string): string {
  if (!value) return "";
  return redactSecrets(value).redacted;
}

function sanitizeOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? sanitizeText(trimmed) : null;
}

function sanitizeSourceRefs(
  refs: ReadonlyArray<ProactiveSourceRef> | undefined,
): ProactiveSourceRef[] {
  if (!refs || refs.length === 0) return [];
  return refs.map((ref) => ({
    kind: ref.kind,
    refId: ref.refId,
    ...(ref.label !== undefined ? { label: sanitizeOptionalText(ref.label) } : {}),
    ...(ref.excerpt !== undefined
      ? { excerpt: sanitizeOptionalText(ref.excerpt)?.slice(0, 400) ?? null }
      : {}),
    ...(ref.threadId !== undefined ? { threadId: ref.threadId ?? null } : {}),
    ...(ref.conversationId !== undefined ? { conversationId: ref.conversationId ?? null } : {}),
    ...(ref.messageId !== undefined ? { messageId: ref.messageId ?? null } : {}),
    ...(ref.projectId !== undefined ? { projectId: ref.projectId ?? null } : {}),
    ...(ref.occurredAt !== undefined ? { occurredAt: ref.occurredAt ?? null } : {}),
  }));
}

function mergeSourceRefs(
  existing: ReadonlyArray<ProactiveSourceRef>,
  incoming: ReadonlyArray<ProactiveSourceRef>,
): ProactiveSourceRef[] {
  const map = new Map<string, ProactiveSourceRef>();
  for (const ref of existing) {
    map.set(`${ref.kind}:${ref.refId}:${ref.messageId ?? ""}`, ref);
  }
  for (const ref of incoming) {
    const key = `${ref.kind}:${ref.refId}:${ref.messageId ?? ""}`;
    const prev = map.get(key);
    map.set(key, prev ? { ...prev, ...ref, excerpt: ref.excerpt ?? prev.excerpt } : ref);
  }
  return Array.from(map.values()).slice(-20);
}

function uniqueStrings(values: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeConfidence(raw: number | undefined, fallback = 0.7): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(1, raw));
}

function normalizeWeight(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 1.0;
  return Math.max(0.25, Math.min(1.5, Number(raw.toFixed(3))));
}

function isValidTimeHHMM(raw: unknown): raw is string {
  return typeof raw === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function defaultProactiveCategories(): Record<ProactiveCategory, boolean> {
  return {
    forgotten_followup: true,
    progress_followup: true,
    risk_warning: true,
    behavior_efficiency: true,
    cross_project_opportunity: true,
    personal_care: false,
  };
}

export function defaultProactiveConfig(
  botId: string = DEFAULT_PROACTIVE_BOT_ID,
  nowIso = new Date().toISOString(),
): ProactiveAssistantConfig {
  return {
    botId,
    enabled: botId === DEFAULT_PROACTIVE_BOT_ID,
    onboardingCompleted: botId === DEFAULT_PROACTIVE_BOT_ID,
    onboardingDismissed: false,
    proactivityLevel: "balanced",
    dailyMessageLimit: 3,
    desktopNotifications: true,
    quietHours: {
      enabled: true,
      start: "22:00",
      end: "08:00",
      timezone: defaultTimezone(),
    },
    categories: defaultProactiveCategories(),
    routineModel: null,
    deepModel: null,
    updatedAt: nowIso,
  };
}

function normalizeConfig(
  botId: string,
  raw: unknown,
  fallbackIso: string,
): ProactiveAssistantConfig {
  const base = defaultProactiveConfig(botId, fallbackIso);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  const level: ProactiveLevel =
    obj.proactivityLevel === "quiet" ||
    obj.proactivityLevel === "balanced" ||
    obj.proactivityLevel === "proactive"
      ? obj.proactivityLevel
      : base.proactivityLevel;
  const rawLimit = Number(obj.dailyMessageLimit);
  const dailyMessageLimit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(10, Math.round(rawLimit)))
    : base.dailyMessageLimit;
  const rawQuiet =
    obj.quietHours && typeof obj.quietHours === "object" && !Array.isArray(obj.quietHours)
      ? (obj.quietHours as Record<string, unknown>)
      : {};
  const quietHours: ProactiveQuietHoursConfig = {
    enabled: typeof rawQuiet.enabled === "boolean" ? rawQuiet.enabled : base.quietHours.enabled,
    start: isValidTimeHHMM(rawQuiet.start) ? rawQuiet.start.trim() : base.quietHours.start,
    end: isValidTimeHHMM(rawQuiet.end) ? rawQuiet.end.trim() : base.quietHours.end,
    timezone:
      typeof rawQuiet.timezone === "string" && rawQuiet.timezone.trim().length > 0
        ? rawQuiet.timezone.trim()
        : base.quietHours.timezone,
  };
  const rawCats =
    obj.categories && typeof obj.categories === "object" && !Array.isArray(obj.categories)
      ? (obj.categories as Record<string, unknown>)
      : {};
  const categories = defaultProactiveCategories();
  for (const cat of PROACTIVE_CATEGORIES) {
    if (typeof rawCats[cat] === "boolean") {
      categories[cat] = rawCats[cat];
    }
  }
  const normalizeModelSpec = (val: unknown) => {
    if (!val || typeof val !== "object" || Array.isArray(val)) return null;
    const rec = val as Record<string, unknown>;
    const provider =
      typeof rec.provider === "string" && rec.provider.trim() ? rec.provider.trim() : undefined;
    const instanceId =
      typeof rec.instanceId === "string" && rec.instanceId.trim()
        ? rec.instanceId.trim()
        : undefined;
    const model = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : undefined;
    if (!provider && !instanceId && !model) return null;
    return {
      ...(provider ? { provider } : {}),
      ...(instanceId ? { instanceId } : {}),
      ...(model ? { model } : {}),
      ...(Array.isArray(rec.modelOptions) ? { modelOptions: rec.modelOptions } : {}),
    };
  };
  return {
    botId,
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : base.enabled,
    onboardingCompleted:
      typeof obj.onboardingCompleted === "boolean"
        ? obj.onboardingCompleted
        : base.onboardingCompleted,
    onboardingDismissed:
      typeof obj.onboardingDismissed === "boolean" ? obj.onboardingDismissed : false,
    proactivityLevel: level,
    dailyMessageLimit,
    desktopNotifications:
      typeof obj.desktopNotifications === "boolean"
        ? obj.desktopNotifications
        : base.desktopNotifications,
    quietHours,
    categories,
    routineModel: normalizeModelSpec(obj.routineModel),
    deepModel: normalizeModelSpec(obj.deepModel),
    updatedAt:
      typeof obj.updatedAt === "string" && obj.updatedAt.trim() ? obj.updatedAt : base.updatedAt,
  };
}

function defaultFeedbackStat(category: ProactiveCategory): ProactiveCategoryFeedbackStat {
  return {
    category,
    acceptedCount: 0,
    completedCount: 0,
    snoozedCount: 0,
    pausedCount: 0,
    dismissedCount: 0,
    muted: false,
    weight: 1.0,
    lastFeedbackAt: null,
  };
}

function rowToOpenLoop(row: Record<string, unknown>): ProactiveOpenLoop {
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    kind: (row.kind === "long_term_goal" ? "long_term_goal" : "open_loop") as ProactiveOpenLoopKind,
    category: (PROACTIVE_CATEGORIES.includes(String(row.category) as ProactiveCategory)
      ? String(row.category)
      : "forgotten_followup") as ProactiveCategory,
    title: String(row.title),
    summary: String(row.summary ?? ""),
    userIntent: String(row.user_intent ?? ""),
    triggerType: String(row.trigger_type) as ProactiveTriggerType,
    triggerCondition: parseJson<ProactiveTriggerCondition | null>(row.trigger_condition_json, null),
    dueAt: row.due_at ? String(row.due_at) : null,
    relatedProjectIds: parseJson<string[]>(row.related_project_ids_json, []),
    relatedTaskIds: parseJson<string[]>(row.related_task_ids_json, []),
    sourceRefs: parseJson<ProactiveSourceRef[]>(row.source_refs_json, []),
    confidence: Number(row.confidence ?? 0.7),
    importance: String(row.importance ?? "normal") as InboxTaskPriority,
    status: String(row.status ?? "open") as ProactiveOpenLoopStatus,
    snoozedUntil: row.snoozed_until ? String(row.snoozed_until) : null,
    remindCount: Number(row.remind_count ?? 0),
    lastRemindedAt: row.last_reminded_at ? String(row.last_reminded_at) : null,
    lastEvaluatedAt: row.last_evaluated_at ? String(row.last_evaluated_at) : null,
    resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
    dedupeKey: String(row.dedupe_key),
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    closedAt: row.closed_at ? String(row.closed_at) : null,
  };
}

function rowToSuggestion(row: Record<string, unknown>): ProactiveSuggestion {
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    openLoopId: row.open_loop_id ? String(row.open_loop_id) : null,
    category: (PROACTIVE_CATEGORIES.includes(String(row.category) as ProactiveCategory)
      ? String(row.category)
      : "forgotten_followup") as ProactiveCategory,
    priority: String(row.priority ?? "normal") as InboxTaskPriority,
    deliveryChannel: String(row.delivery_channel) as ProactiveDeliveryChannel,
    title: String(row.title),
    whatFound: String(row.what_found ?? ""),
    whyNow: String(row.why_now ?? ""),
    whatCanDo: String(row.what_can_do ?? ""),
    primaryActionLabel: String(row.primary_action_label ?? ""),
    actionKind: String(row.action_kind ?? "chat_prompt") as ProactiveSuggestion["actionKind"],
    actionPrompt: String(row.action_prompt ?? ""),
    actionPayload: parseJson<Record<string, unknown>>(row.action_payload_json, {}),
    targetProjectIds: parseJson<string[]>(row.target_project_ids_json, []),
    evidence: parseJson<ProactiveSourceRef[]>(row.evidence_json, []),
    analysisMeta: parseJson<ProactiveAnalysisMeta>(row.analysis_meta_json, {
      passKind: "periodic",
      modelLabel: null,
      dataScopes: [],
      estimatedTokens: 0,
      confidence: 0.7,
      score: 0.7,
      analyzedAt: String(row.created_at),
    }),
    conversationId: row.conversation_id ? String(row.conversation_id) : null,
    messageId: row.message_id ? String(row.message_id) : null,
    inboxTaskId: row.inbox_task_id ? String(row.inbox_task_id) : null,
    status: String(row.status ?? "pending") as ProactiveSuggestionStatus,
    feedbackAction: row.feedback_action
      ? (String(row.feedback_action) as ProactiveFeedbackAction)
      : null,
    feedbackNote: row.feedback_note ? String(row.feedback_note) : null,
    snoozedUntil: row.snoozed_until ? String(row.snoozed_until) : null,
    dedupeKey: String(row.dedupe_key),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

function rowToAnalysisRun(row: Record<string, unknown>): ProactiveAnalysisRunSummary {
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    passKind: String(row.pass_kind) as ProactiveAnalysisPassKind,
    status: String(row.status) as ProactiveAnalysisRunSummary["status"],
    modelLabel: row.model_label ? String(row.model_label) : null,
    dataScopes: parseJson<string[]>(row.data_scopes_json, []),
    scannedMessages: Number(row.scanned_messages ?? 0),
    extractedLoops: Number(row.extracted_loops ?? 0),
    closedLoops: Number(row.closed_loops ?? 0),
    generatedSuggestions: Number(row.generated_suggestions ?? 0),
    deliveredCount: Number(row.delivered_count ?? 0),
    estimatedTokens: Number(row.estimated_tokens ?? 0),
    skipReason: row.skip_reason ? String(row.skip_reason) : null,
    startedAt: String(row.started_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

const ACTIVE_LOOP_STATUSES = new Set<ProactiveOpenLoopStatus>([
  "open",
  "reminded",
  "snoozed",
  "paused",
]);

export class ProactiveStore {
  private readonly database: BotvisDatabase;
  private readonly db: NodeSqlite.DatabaseSync;
  private readonly events: EventLogStore;
  private readonly now: () => Date;

  constructor(database: BotvisDatabase, events: EventLogStore, now: () => Date = () => new Date()) {
    this.database = database;
    this.db = database.handle;
    this.events = events;
    this.now = now;
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM app_metadata WHERE key = ?").get(key) as
      | { value?: string }
      | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_metadata (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, this.now().toISOString());
  }

  private deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM app_metadata WHERE key = ?").run(key);
  }

  getConfig(botId: string = DEFAULT_PROACTIVE_BOT_ID): ProactiveAssistantConfig {
    const raw = this.getMeta(`${CONFIG_KEY_PREFIX}${botId}`);
    return normalizeConfig(
      botId,
      raw ? parseJson<unknown>(raw, null) : null,
      this.now().toISOString(),
    );
  }

  updateConfig(botId: string, patch: ProactiveAssistantConfigPatch): ProactiveAssistantConfig {
    const current = this.getConfig(botId);
    const mergedRaw = {
      ...current,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.onboardingCompleted !== undefined
        ? { onboardingCompleted: patch.onboardingCompleted }
        : {}),
      ...(patch.onboardingDismissed !== undefined
        ? { onboardingDismissed: patch.onboardingDismissed }
        : {}),
      ...(patch.proactivityLevel !== undefined ? { proactivityLevel: patch.proactivityLevel } : {}),
      ...(patch.dailyMessageLimit !== undefined
        ? { dailyMessageLimit: patch.dailyMessageLimit }
        : {}),
      ...(patch.desktopNotifications !== undefined
        ? { desktopNotifications: patch.desktopNotifications }
        : {}),
      quietHours: {
        ...current.quietHours,
        ...patch.quietHours,
      },
      categories: {
        ...current.categories,
        ...patch.categories,
      },
      ...(patch.routineModel !== undefined ? { routineModel: patch.routineModel } : {}),
      ...(patch.deepModel !== undefined ? { deepModel: patch.deepModel } : {}),
      updatedAt: this.now().toISOString(),
    };
    const next = normalizeConfig(botId, mergedRaw, this.now().toISOString());
    this.setMeta(`${CONFIG_KEY_PREFIX}${botId}`, JSON.stringify(next));
    return next;
  }

  getCursor(botId: string = DEFAULT_PROACTIVE_BOT_ID): ProactiveCursorState {
    const raw = this.getMeta(`${CURSOR_KEY_PREFIX}${botId}`);
    const parsed = raw ? parseJson<Partial<ProactiveCursorState> | null>(raw, null) : null;
    const normPos = (pos: unknown): ProactiveCursorPosition | null => {
      if (!pos || typeof pos !== "object" || Array.isArray(pos)) return null;
      const rec = pos as Record<string, unknown>;
      if (typeof rec.createdAt !== "string" || typeof rec.messageId !== "string") return null;
      return { createdAt: rec.createdAt, messageId: rec.messageId };
    };
    return {
      threadCursor: normPos(parsed?.threadCursor),
      inboxCursor: normPos(parsed?.inboxCursor),
      lastDailyDeepDate:
        typeof parsed?.lastDailyDeepDate === "string" ? parsed.lastDailyDeepDate : null,
      lastPeriodicAt: typeof parsed?.lastPeriodicAt === "string" ? parsed.lastPeriodicAt : null,
    };
  }

  setCursor(botId: string, state: ProactiveCursorState): void {
    this.setMeta(`${CURSOR_KEY_PREFIX}${botId}`, JSON.stringify(state));
  }

  getFeedbackStats(botId: string = DEFAULT_PROACTIVE_BOT_ID): ProactiveCategoryFeedbackStat[] {
    const raw = this.getMeta(`${FEEDBACK_KEY_PREFIX}${botId}`);
    const parsed = raw
      ? parseJson<Partial<
          Record<ProactiveCategory, Partial<ProactiveCategoryFeedbackStat>>
        > | null>(raw, null)
      : null;
    return PROACTIVE_CATEGORIES.map((category) => {
      const base = defaultFeedbackStat(category);
      const saved = parsed?.[category];
      if (!saved) return base;
      return {
        category,
        acceptedCount: Math.max(0, Number(saved.acceptedCount ?? 0)),
        completedCount: Math.max(0, Number(saved.completedCount ?? 0)),
        snoozedCount: Math.max(0, Number(saved.snoozedCount ?? 0)),
        pausedCount: Math.max(0, Number(saved.pausedCount ?? 0)),
        dismissedCount: Math.max(0, Number(saved.dismissedCount ?? 0)),
        muted: Boolean(saved.muted),
        weight: normalizeWeight(saved.weight),
        lastFeedbackAt: typeof saved.lastFeedbackAt === "string" ? saved.lastFeedbackAt : null,
      };
    });
  }

  private saveFeedbackStats(
    botId: string,
    stats: ReadonlyArray<ProactiveCategoryFeedbackStat>,
  ): void {
    const byCat: Record<string, ProactiveCategoryFeedbackStat> = {};
    for (const stat of stats) byCat[stat.category] = stat;
    this.setMeta(`${FEEDBACK_KEY_PREFIX}${botId}`, JSON.stringify(byCat));
  }

  recordFeedback(
    botId: string,
    category: ProactiveCategory,
    action: ProactiveFeedbackAction,
  ): ProactiveCategoryFeedbackStat {
    const stats = this.getFeedbackStats(botId);
    const nowIso = this.now().toISOString();
    let updatedStat = defaultFeedbackStat(category);
    const nextStats = stats.map((stat) => {
      if (stat.category !== category) return stat;
      let next = { ...stat };
      switch (action) {
        case "accept":
          next.acceptedCount += 1;
          next.weight = normalizeWeight(next.weight + 0.12);
          next.lastFeedbackAt = nowIso;
          break;
        case "complete":
          next.completedCount += 1;
          next.weight = normalizeWeight(next.weight + 0.12);
          next.lastFeedbackAt = nowIso;
          break;
        case "snooze":
          next.snoozedCount += 1;
          next.weight = normalizeWeight(next.weight + 0.02);
          next.lastFeedbackAt = nowIso;
          break;
        case "pause":
          next.pausedCount += 1;
          next.weight = normalizeWeight(next.weight - 0.08);
          next.lastFeedbackAt = nowIso;
          break;
        case "dismiss":
          next.dismissedCount += 1;
          next.weight = normalizeWeight(next.weight - 0.18);
          next.lastFeedbackAt = nowIso;
          break;
        case "mute_category":
          next.muted = true;
          next.dismissedCount += 1;
          next.weight = normalizeWeight(next.weight - 0.18);
          next.lastFeedbackAt = nowIso;
          break;
        case "unmute_category":
          next.muted = false;
          next.weight = normalizeWeight(Math.max(next.weight, 0.85));
          next.lastFeedbackAt = nowIso;
          break;
        case "unsnooze":
        case "reopen":
          break;
      }
      updatedStat = next;
      return next;
    });
    this.saveFeedbackStats(botId, nextStats);
    return updatedStat;
  }

  resetFeedbackStats(botId: string, category?: ProactiveCategory): ProactiveCategoryFeedbackStat[] {
    const current = this.getFeedbackStats(botId);
    const next = current.map((stat) =>
      !category || stat.category === category ? defaultFeedbackStat(stat.category) : stat,
    );
    this.saveFeedbackStats(botId, next);
    return next;
  }

  getOpenLoop(loopId: string): ProactiveOpenLoop | null {
    const row = this.db.prepare("SELECT * FROM proactive_open_loops WHERE id = ?").get(loopId) as
      | Record<string, unknown>
      | undefined;
    return row ? rowToOpenLoop(row) : null;
  }

  findActiveOpenLoopByDedupeKey(botId: string, dedupeKey: string): ProactiveOpenLoop | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM proactive_open_loops
         WHERE bot_id = ? AND dedupe_key = ?
         ORDER BY updated_at DESC`,
      )
      .all(botId, dedupeKey) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const parsed = rowToOpenLoop(row);
      if (ACTIVE_LOOP_STATUSES.has(parsed.status)) {
        return parsed;
      }
    }
    return null;
  }

  upsertOpenLoop(input: ProactiveUpsertOpenLoopInput): ProactiveOpenLoop {
    const nowIso = this.now().toISOString();
    const safeTitle = sanitizeText(input.title.trim()).slice(0, 200);
    const safeSummary = sanitizeText((input.summary ?? "").trim()).slice(0, 1200);
    const safeIntent = sanitizeText((input.userIntent ?? safeTitle).trim()).slice(0, 600);
    const safeRefs = sanitizeSourceRefs(input.sourceRefs);
    const safeProjectIds = uniqueStrings(input.relatedProjectIds ?? []);
    const safeTaskIds = uniqueStrings(input.relatedTaskIds ?? []);
    const safeTrigger = input.triggerCondition
      ? {
          description: sanitizeText(input.triggerCondition.description.trim()).slice(0, 400),
          ...(input.triggerCondition.targetProjectId !== undefined
            ? { targetProjectId: input.triggerCondition.targetProjectId }
            : {}),
          ...(input.triggerCondition.targetTaskId !== undefined
            ? { targetTaskId: input.triggerCondition.targetTaskId }
            : {}),
          ...(input.triggerCondition.keywords
            ? { keywords: uniqueStrings(input.triggerCondition.keywords).slice(0, 12) }
            : {}),
        }
      : null;

    return this.database.transaction(() => {
      const existing = this.findActiveOpenLoopByDedupeKey(input.botId, input.dedupeKey);
      if (existing) {
        const mergedRefs = mergeSourceRefs(existing.sourceRefs, safeRefs);
        const mergedProjects = uniqueStrings([...existing.relatedProjectIds, ...safeProjectIds]);
        const mergedTasks = uniqueStrings([...existing.relatedTaskIds, ...safeTaskIds]);
        const nextConfidence = Math.max(
          existing.confidence,
          normalizeConfidence(input.confidence, existing.confidence),
        );
        const nextDueAt =
          input.dueAt !== undefined ? (input.dueAt ?? existing.dueAt) : existing.dueAt;
        const nextSummary = safeSummary.length > 0 ? safeSummary : existing.summary;
        const nextTrigger = safeTrigger ?? existing.triggerCondition;
        const nextMeta = input.metadata
          ? { ...existing.metadata, ...input.metadata }
          : existing.metadata;

        this.db
          .prepare(
            `UPDATE proactive_open_loops
             SET title = ?, summary = ?, user_intent = ?, trigger_type = ?, trigger_condition_json = ?,
                 due_at = ?, related_project_ids_json = ?, related_task_ids_json = ?, source_refs_json = ?,
                 confidence = ?, importance = ?, last_evaluated_at = ?, metadata_json = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            safeTitle || existing.title,
            nextSummary,
            safeIntent || existing.userIntent,
            input.triggerType ?? existing.triggerType,
            nextTrigger ? JSON.stringify(nextTrigger) : null,
            nextDueAt,
            JSON.stringify(mergedProjects),
            JSON.stringify(mergedTasks),
            JSON.stringify(mergedRefs),
            nextConfidence,
            input.importance ?? existing.importance,
            input.lastEvaluatedAt ?? existing.lastEvaluatedAt,
            JSON.stringify(nextMeta),
            nowIso,
            existing.id,
          );
        return this.getOpenLoop(existing.id)!;
      }

      const loopId = input.id ?? id("loop");
      const status = input.status ?? "open";
      const closedAt =
        status === "completed" || status === "dismissed" || status === "expired" ? nowIso : null;
      this.db
        .prepare(
          `INSERT INTO proactive_open_loops
            (id, bot_id, kind, category, title, summary, user_intent, trigger_type, trigger_condition_json,
             due_at, related_project_ids_json, related_task_ids_json, source_refs_json, confidence, importance,
             status, snoozed_until, remind_count, last_reminded_at, last_evaluated_at, resolution_note,
             dedupe_key, metadata_json, created_at, updated_at, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          loopId,
          input.botId,
          input.kind ?? "open_loop",
          input.category ?? "forgotten_followup",
          safeTitle,
          safeSummary,
          safeIntent,
          input.triggerType ?? "time_due",
          safeTrigger ? JSON.stringify(safeTrigger) : null,
          input.dueAt ?? null,
          JSON.stringify(safeProjectIds),
          JSON.stringify(safeTaskIds),
          JSON.stringify(safeRefs),
          normalizeConfidence(input.confidence, 0.72),
          input.importance ?? "normal",
          status,
          input.lastEvaluatedAt ?? null,
          input.dedupeKey,
          JSON.stringify(input.metadata ?? {}),
          nowIso,
          nowIso,
          closedAt,
        );
      return this.getOpenLoop(loopId)!;
    });
  }

  listOpenLoops(filter: ProactiveListOpenLoopsFilter = {}): ProactiveOpenLoop[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.kind) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    if (filter.status) {
      const list = Array.isArray(filter.status) ? filter.status : [filter.status];
      if (list.length > 0) {
        clauses.push(`status IN (${list.map(() => "?").join(", ")})`);
        params.push(...list);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit =
      filter.limit && Number.isFinite(filter.limit) && filter.limit > 0
        ? Math.min(500, Math.floor(filter.limit))
        : 200;
    const rows = this.db
      .prepare(`SELECT * FROM proactive_open_loops ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    const q = filter.q?.trim().toLowerCase() ?? "";
    const projectId = filter.projectId?.trim() ?? "";
    return rows.map(rowToOpenLoop).filter((loop) => {
      if (projectId && !loop.relatedProjectIds.includes(projectId)) return false;
      if (q) {
        const hay = `${loop.title} ${loop.summary} ${loop.userIntent}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  updateOpenLoop(loopId: string, patch: ProactiveOpenLoopUpdatePatch): ProactiveOpenLoop | null {
    const existing = this.getOpenLoop(loopId);
    if (!existing) return null;
    if (patch.action) {
      return this.transitionOpenLoop(loopId, patch.action, {
        snoozedUntil: patch.snoozedUntil,
        note: patch.resolutionNote,
      });
    }
    const nowIso = this.now().toISOString();
    const safeTrigger =
      patch.triggerCondition === undefined
        ? existing.triggerCondition
        : patch.triggerCondition === null
          ? null
          : {
              description: sanitizeText(patch.triggerCondition.description.trim()).slice(0, 400),
              ...(patch.triggerCondition.targetProjectId !== undefined
                ? { targetProjectId: patch.triggerCondition.targetProjectId }
                : {}),
              ...(patch.triggerCondition.targetTaskId !== undefined
                ? { targetTaskId: patch.triggerCondition.targetTaskId }
                : {}),
              ...(patch.triggerCondition.keywords
                ? { keywords: uniqueStrings(patch.triggerCondition.keywords).slice(0, 12) }
                : {}),
            };
    this.db
      .prepare(
        `UPDATE proactive_open_loops
         SET kind = ?, category = ?, title = ?, summary = ?, user_intent = ?,
             trigger_type = ?, trigger_condition_json = ?, due_at = ?,
             related_project_ids_json = ?, related_task_ids_json = ?,
             confidence = ?, importance = ?, resolution_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.kind ?? existing.kind,
        patch.category ?? existing.category,
        patch.title !== undefined ? sanitizeText(patch.title.trim()).slice(0, 200) : existing.title,
        patch.summary !== undefined
          ? sanitizeText(patch.summary.trim()).slice(0, 1200)
          : existing.summary,
        patch.userIntent !== undefined
          ? sanitizeText(patch.userIntent.trim()).slice(0, 600)
          : existing.userIntent,
        patch.triggerType ?? existing.triggerType,
        safeTrigger ? JSON.stringify(safeTrigger) : null,
        patch.dueAt !== undefined ? patch.dueAt : existing.dueAt,
        JSON.stringify(
          patch.relatedProjectIds !== undefined
            ? uniqueStrings(patch.relatedProjectIds)
            : existing.relatedProjectIds,
        ),
        JSON.stringify(
          patch.relatedTaskIds !== undefined
            ? uniqueStrings(patch.relatedTaskIds)
            : existing.relatedTaskIds,
        ),
        patch.confidence !== undefined
          ? normalizeConfidence(patch.confidence, existing.confidence)
          : existing.confidence,
        patch.importance ?? existing.importance,
        patch.resolutionNote !== undefined
          ? sanitizeOptionalText(patch.resolutionNote)
          : existing.resolutionNote,
        nowIso,
        loopId,
      );
    return this.getOpenLoop(loopId);
  }

  transitionOpenLoop(
    loopId: string,
    action:
      | "reminded"
      | "snooze"
      | "unsnooze"
      | "pause"
      | "complete"
      | "dismiss"
      | "expire"
      | "reopen",
    options: {
      readonly snoozedUntil?: string | null | undefined;
      readonly note?: string | null | undefined;
    } = {},
  ): ProactiveOpenLoop | null {
    const existing = this.getOpenLoop(loopId);
    if (!existing) return null;
    const nowIso = this.now().toISOString();
    let status = existing.status;
    let snoozedUntil = existing.snoozedUntil;
    let remindCount = existing.remindCount;
    let lastRemindedAt = existing.lastRemindedAt;
    let closedAt = existing.closedAt;

    switch (action) {
      case "reminded":
        status = "reminded";
        snoozedUntil = null;
        remindCount += 1;
        lastRemindedAt = nowIso;
        closedAt = null;
        break;
      case "snooze":
        status = "snoozed";
        snoozedUntil =
          options.snoozedUntil ?? new Date(this.now().getTime() + 24 * 3_600_000).toISOString();
        closedAt = null;
        break;
      case "unsnooze":
        status = "open";
        snoozedUntil = null;
        closedAt = null;
        break;
      case "pause":
        status = "paused";
        snoozedUntil = null;
        closedAt = null;
        break;
      case "complete":
        status = "completed";
        snoozedUntil = null;
        closedAt = nowIso;
        break;
      case "dismiss":
        status = "dismissed";
        snoozedUntil = null;
        closedAt = nowIso;
        break;
      case "expire":
        status = "expired";
        snoozedUntil = null;
        closedAt = nowIso;
        break;
      case "reopen":
        status = "open";
        snoozedUntil = null;
        closedAt = null;
        break;
    }

    const note =
      options.note !== undefined ? sanitizeOptionalText(options.note) : existing.resolutionNote;
    this.db
      .prepare(
        `UPDATE proactive_open_loops
         SET status = ?, snoozed_until = ?, remind_count = ?, last_reminded_at = ?,
             resolution_note = ?, closed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, snoozedUntil, remindCount, lastRemindedAt, note, closedAt, nowIso, loopId);
    return this.getOpenLoop(loopId);
  }

  deleteOpenLoop(loopId: string): boolean {
    const res = this.db.prepare("DELETE FROM proactive_open_loops WHERE id = ?").run(loopId);
    return Number(res.changes) > 0;
  }

  markLoopEvaluated(loopId: string, atIso = this.now().toISOString()): void {
    this.db
      .prepare("UPDATE proactive_open_loops SET last_evaluated_at = ? WHERE id = ?")
      .run(atIso, loopId);
  }

  getSuggestion(suggestionId: string): ProactiveSuggestion | null {
    const row = this.db
      .prepare("SELECT * FROM proactive_suggestions WHERE id = ?")
      .get(suggestionId) as Record<string, unknown> | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  getSuggestionByInboxTaskId(inboxTaskId: string): ProactiveSuggestion | null {
    const row = this.db
      .prepare(
        "SELECT * FROM proactive_suggestions WHERE inbox_task_id = ? ORDER BY updated_at DESC LIMIT 1",
      )
      .get(inboxTaskId) as Record<string, unknown> | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  findPendingSuggestionByDedupeKey(botId: string, dedupeKey: string): ProactiveSuggestion | null {
    const row = this.db
      .prepare(
        `SELECT * FROM proactive_suggestions
         WHERE bot_id = ? AND dedupe_key = ? AND status = 'pending'
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(botId, dedupeKey) as Record<string, unknown> | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  createOrUpdateSuggestion(input: ProactiveCreateSuggestionInput): ProactiveSuggestion {
    const nowIso = this.now().toISOString();
    const safeTitle = sanitizeText(input.title.trim()).slice(0, 200);
    const safeWhat = sanitizeText(input.whatFound.trim()).slice(0, 800);
    const safeWhy = sanitizeText(input.whyNow.trim()).slice(0, 600);
    const safeCanDo = sanitizeText(input.whatCanDo.trim()).slice(0, 600);
    const safeActionPrompt = sanitizeText(input.actionPrompt.trim()).slice(0, 2000);
    const safeEvidence = sanitizeSourceRefs(input.evidence);
    const safeProjectIds = uniqueStrings(input.targetProjectIds ?? []);

    return this.database.transaction(() => {
      const existing = this.findPendingSuggestionByDedupeKey(input.botId, input.dedupeKey);
      if (existing) {
        this.db
          .prepare(
            `UPDATE proactive_suggestions
             SET open_loop_id = ?, priority = ?, delivery_channel = ?, title = ?,
                 what_found = ?, why_now = ?, what_can_do = ?, primary_action_label = ?,
                 action_kind = ?, action_prompt = ?, action_payload_json = ?,
                 target_project_ids_json = ?, evidence_json = ?, analysis_meta_json = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.openLoopId ?? existing.openLoopId,
            input.priority,
            input.deliveryChannel,
            safeTitle,
            safeWhat,
            safeWhy,
            safeCanDo,
            input.primaryActionLabel.trim() || existing.primaryActionLabel,
            input.actionKind,
            safeActionPrompt,
            JSON.stringify(input.actionPayload ?? existing.actionPayload),
            JSON.stringify(safeProjectIds),
            JSON.stringify(safeEvidence.length > 0 ? safeEvidence : existing.evidence),
            JSON.stringify(input.analysisMeta),
            nowIso,
            existing.id,
          );
        return this.getSuggestion(existing.id)!;
      }

      const suggestionId = input.id ?? id("psug");
      this.db
        .prepare(
          `INSERT INTO proactive_suggestions
            (id, bot_id, open_loop_id, category, priority, delivery_channel, title, what_found, why_now,
             what_can_do, primary_action_label, action_kind, action_prompt, action_payload_json,
             target_project_ids_json, evidence_json, analysis_meta_json, conversation_id, message_id,
             inbox_task_id, status, feedback_action, feedback_note, snoozed_until, dedupe_key,
             created_at, updated_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, NULL)`,
        )
        .run(
          suggestionId,
          input.botId,
          input.openLoopId ?? null,
          input.category,
          input.priority,
          input.deliveryChannel,
          safeTitle,
          safeWhat,
          safeWhy,
          safeCanDo,
          input.primaryActionLabel.trim() || "帮我处理",
          input.actionKind,
          safeActionPrompt,
          JSON.stringify(input.actionPayload ?? {}),
          JSON.stringify(safeProjectIds),
          JSON.stringify(safeEvidence),
          JSON.stringify(input.analysisMeta),
          input.conversationId ?? null,
          input.messageId ?? null,
          input.inboxTaskId ?? null,
          input.status ?? "pending",
          input.dedupeKey,
          nowIso,
          nowIso,
        );
      return this.getSuggestion(suggestionId)!;
    });
  }

  listSuggestions(filter: ProactiveListSuggestionsFilter = {}): ProactiveSuggestion[] {
    const clauses: string[] = [];
    const params: NodeSqlite.SQLInputValue[] = [];
    if (filter.botId) {
      clauses.push("bot_id = ?");
      params.push(filter.botId);
    }
    if (filter.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    if (filter.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(filter.conversationId);
    }
    if (filter.openLoopId) {
      clauses.push("open_loop_id = ?");
      params.push(filter.openLoopId);
    }
    if (filter.status) {
      const list = Array.isArray(filter.status) ? filter.status : [filter.status];
      if (list.length > 0) {
        clauses.push(`status IN (${list.map(() => "?").join(", ")})`);
        params.push(...list);
      }
    }
    if (filter.deliveryChannel) {
      const list = Array.isArray(filter.deliveryChannel)
        ? filter.deliveryChannel
        : [filter.deliveryChannel];
      if (list.length > 0) {
        clauses.push(`delivery_channel IN (${list.map(() => "?").join(", ")})`);
        params.push(...list);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit =
      filter.limit && Number.isFinite(filter.limit) && filter.limit > 0
        ? Math.min(500, Math.floor(filter.limit))
        : 100;
    const rows = this.db
      .prepare(`SELECT * FROM proactive_suggestions ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map(rowToSuggestion);
  }

  updateSuggestion(
    suggestionId: string,
    patch: ProactiveSuggestionUpdatePatch,
  ): ProactiveSuggestion | null {
    const existing = this.getSuggestion(suggestionId);
    if (!existing) return null;
    const nowIso = this.now().toISOString();
    this.db
      .prepare(
        `UPDATE proactive_suggestions
         SET delivery_channel = ?, conversation_id = ?, message_id = ?, inbox_task_id = ?,
             status = ?, feedback_action = ?, feedback_note = ?, snoozed_until = ?, resolved_at = ?,
             priority = ?, what_found = ?, why_now = ?, what_can_do = ?, action_prompt = ?,
             evidence_json = ?, analysis_meta_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.deliveryChannel ?? existing.deliveryChannel,
        patch.conversationId !== undefined ? patch.conversationId : existing.conversationId,
        patch.messageId !== undefined ? patch.messageId : existing.messageId,
        patch.inboxTaskId !== undefined ? patch.inboxTaskId : existing.inboxTaskId,
        patch.status ?? existing.status,
        patch.feedbackAction !== undefined ? patch.feedbackAction : existing.feedbackAction,
        patch.feedbackNote !== undefined
          ? sanitizeOptionalText(patch.feedbackNote)
          : existing.feedbackNote,
        patch.snoozedUntil !== undefined ? patch.snoozedUntil : existing.snoozedUntil,
        patch.resolvedAt !== undefined ? patch.resolvedAt : existing.resolvedAt,
        patch.priority ?? existing.priority,
        patch.whatFound !== undefined
          ? sanitizeText(patch.whatFound).slice(0, 800)
          : existing.whatFound,
        patch.whyNow !== undefined ? sanitizeText(patch.whyNow).slice(0, 600) : existing.whyNow,
        patch.whatCanDo !== undefined
          ? sanitizeText(patch.whatCanDo).slice(0, 600)
          : existing.whatCanDo,
        patch.actionPrompt !== undefined
          ? sanitizeText(patch.actionPrompt).slice(0, 2000)
          : existing.actionPrompt,
        patch.evidence !== undefined
          ? JSON.stringify(sanitizeSourceRefs(patch.evidence))
          : JSON.stringify(existing.evidence),
        patch.analysisMeta !== undefined
          ? JSON.stringify(patch.analysisMeta)
          : JSON.stringify(existing.analysisMeta),
        nowIso,
        suggestionId,
      );
    return this.getSuggestion(suggestionId);
  }

  countDeliveredChatSuggestionsInWindow(botId: string, startIso: string, endIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM proactive_suggestions
         WHERE bot_id = ?
           AND delivery_channel IN ('bot_chat', 'desktop_and_chat')
           AND message_id IS NOT NULL
           AND created_at >= ?
           AND created_at < ?`,
      )
      .get(botId, startIso, endIso) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  countDeliveredBriefingsInWindow(botId: string, startIso: string, endIso: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(DISTINCT message_id) AS cnt FROM proactive_suggestions
         WHERE bot_id = ?
           AND delivery_channel IN ('bot_chat', 'desktop_and_chat')
           AND message_id IS NOT NULL
           AND created_at >= ?
           AND created_at < ?`,
      )
      .get(botId, startIso, endIso) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  recordAnalysisRun(input: ProactiveRecordAnalysisRunInput): ProactiveAnalysisRunSummary {
    const runId = input.id ?? id("prun");
    this.db
      .prepare(
        `INSERT INTO proactive_analysis_runs
          (id, bot_id, pass_kind, status, model_label, data_scopes_json, scanned_messages,
           extracted_loops, closed_loops, generated_suggestions, delivered_count,
           estimated_tokens, skip_reason, started_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        input.botId,
        input.passKind,
        input.status,
        input.modelLabel ?? null,
        JSON.stringify(uniqueStrings(input.dataScopes ?? [])),
        Math.max(0, Math.floor(input.scannedMessages ?? 0)),
        Math.max(0, Math.floor(input.extractedLoops ?? 0)),
        Math.max(0, Math.floor(input.closedLoops ?? 0)),
        Math.max(0, Math.floor(input.generatedSuggestions ?? 0)),
        Math.max(0, Math.floor(input.deliveredCount ?? 0)),
        Math.max(0, Math.floor(input.estimatedTokens ?? 0)),
        input.skipReason ?? null,
        input.startedAt,
        input.completedAt ?? null,
      );
    this.db
      .prepare(
        `DELETE FROM proactive_analysis_runs
         WHERE bot_id = ? AND id NOT IN (
           SELECT id FROM proactive_analysis_runs
           WHERE bot_id = ?
           ORDER BY started_at DESC, id DESC
           LIMIT ?
         )`,
      )
      .run(input.botId, input.botId, MAX_ANALYSIS_RUNS_PER_BOT);
    const row = this.db
      .prepare("SELECT * FROM proactive_analysis_runs WHERE id = ?")
      .get(runId) as Record<string, unknown>;
    return rowToAnalysisRun(row);
  }

  listAnalysisRuns(
    botId: string = DEFAULT_PROACTIVE_BOT_ID,
    limit = 30,
  ): ProactiveAnalysisRunSummary[] {
    const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM proactive_analysis_runs
         WHERE bot_id = ?
         ORDER BY started_at DESC, id DESC
         LIMIT ?`,
      )
      .all(botId, clamped) as Array<Record<string, unknown>>;
    return rows.map(rowToAnalysisRun);
  }

  getSnapshot(
    botId: string = DEFAULT_PROACTIVE_BOT_ID,
    localDayBounds?: { readonly startIso: string; readonly endIso: string },
  ): ProactiveAssistantSnapshot {
    const config = this.getConfig(botId);
    const feedbackStats = this.getFeedbackStats(botId);
    const recentRuns = this.listAnalysisRuns(botId, 30);

    const loopStats = this.db
      .prepare(
        `SELECT
           SUM(CASE WHEN status IN ('open', 'reminded') THEN 1 ELSE 0 END) AS active_count,
           SUM(CASE WHEN kind = 'long_term_goal' AND status IN ('open', 'reminded', 'snoozed', 'paused') THEN 1 ELSE 0 END) AS goal_count,
           SUM(CASE WHEN status = 'snoozed' THEN 1 ELSE 0 END) AS snoozed_count
         FROM proactive_open_loops WHERE bot_id = ?`,
      )
      .get(botId) as
      | { active_count?: number; goal_count?: number; snoozed_count?: number }
      | undefined;

    const pendingRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM proactive_suggestions WHERE bot_id = ? AND status = 'pending'",
      )
      .get(botId) as { cnt?: number } | undefined;

    const runAgg = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_runs,
           COALESCE(SUM(estimated_tokens), 0) AS total_tokens,
           MAX(started_at) AS last_run_at,
           MAX(CASE WHEN pass_kind = 'daily_deep' AND status = 'completed' THEN started_at ELSE NULL END) AS last_deep_at
         FROM proactive_analysis_runs WHERE bot_id = ?`,
      )
      .get(botId) as
      | {
          total_runs?: number;
          total_tokens?: number;
          last_run_at?: string | null;
          last_deep_at?: string | null;
        }
      | undefined;

    const bounds = localDayBounds ?? getLocalDayBounds(this.now(), config.quietHours.timezone);
    const todayDeliveredChatCount = this.countDeliveredChatSuggestionsInWindow(
      botId,
      bounds.startIso,
      bounds.endIso,
    );

    return {
      config,
      stats: {
        activeOpenLoopsCount: Number(loopStats?.active_count ?? 0),
        longTermGoalsCount: Number(loopStats?.goal_count ?? 0),
        snoozedOpenLoopsCount: Number(loopStats?.snoozed_count ?? 0),
        pendingSuggestionsCount: Number(pendingRow?.cnt ?? 0),
        todayDeliveredChatCount,
        totalRunsCount: Number(runAgg?.total_runs ?? 0),
        totalEstimatedTokens: Number(runAgg?.total_tokens ?? 0),
        lastRunAt: runAgg?.last_run_at ?? null,
        lastDeepRunAt: runAgg?.last_deep_at ?? null,
      },
      feedbackStats,
      recentRuns,
    };
  }

  clearHistory(
    botId: string = DEFAULT_PROACTIVE_BOT_ID,
    options: {
      readonly keepConfig?: boolean | undefined;
      readonly keepLongTermGoals?: boolean | undefined;
    } = {},
  ): {
    readonly deletedOpenLoops: number;
    readonly deletedSuggestions: number;
    readonly deletedRuns: number;
  } {
    const keepConfig = options.keepConfig !== false;
    const keepLongTermGoals = options.keepLongTermGoals === true;
    return this.database.transaction(() => {
      const deletedSuggestions = Number(
        this.db.prepare("DELETE FROM proactive_suggestions WHERE bot_id = ?").run(botId).changes,
      );
      const deletedRuns = Number(
        this.db.prepare("DELETE FROM proactive_analysis_runs WHERE bot_id = ?").run(botId).changes,
      );
      const deletedOpenLoops = Number(
        (keepLongTermGoals
          ? this.db
              .prepare(
                "DELETE FROM proactive_open_loops WHERE bot_id = ? AND kind != 'long_term_goal'",
              )
              .run(botId)
          : this.db.prepare("DELETE FROM proactive_open_loops WHERE bot_id = ?").run(botId)
        ).changes,
      );
      this.deleteMeta(`${CURSOR_KEY_PREFIX}${botId}`);
      if (!keepConfig) {
        this.deleteMeta(`${CONFIG_KEY_PREFIX}${botId}`);
        this.deleteMeta(`${FEEDBACK_KEY_PREFIX}${botId}`);
      }
      this.events.append("proactive", botId, "proactive.history_cleared", {
        botId,
        deletedOpenLoops,
        deletedSuggestions,
        deletedRuns,
      });
      return { deletedOpenLoops, deletedSuggestions, deletedRuns };
    });
  }
}

export function getLocalDayBounds(
  date: Date,
  timeZone: string,
): {
  readonly startIso: string;
  readonly endIso: string;
  readonly dateKey: string;
  readonly hour: number;
  readonly minute: number;
} {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
  }
  const map = new Map(parts.map((part) => [part.type, Number(part.value)]));
  const year = map.get("year") ?? date.getUTCFullYear();
  const month = map.get("month") ?? date.getUTCMonth() + 1;
  const day = map.get("day") ?? date.getUTCDate();
  const hour = (map.get("hour") ?? date.getUTCHours()) % 24;
  const minute = map.get("minute") ?? date.getUTCMinutes();
  const second = map.get("second") ?? date.getUTCSeconds();
  const elapsedMs = (hour * 3600 + minute * 60 + second) * 1000 + date.getUTCMilliseconds();
  const startMs = date.getTime() - elapsedMs;
  const endMs = startMs + 86_400_000;
  const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    dateKey,
    hour,
    minute,
  };
}
