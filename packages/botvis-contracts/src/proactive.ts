import type { DynamicExecutorSpec, InboxTaskPriority } from "./domain.ts";

export const PROACTIVE_CATEGORIES = [
  "forgotten_followup",
  "progress_followup",
  "risk_warning",
  "behavior_efficiency",
  "cross_project_opportunity",
  "personal_care",
] as const;

export type ProactiveCategory = (typeof PROACTIVE_CATEGORIES)[number];

export type ProactiveLevel = "quiet" | "balanced" | "proactive";

export type ProactiveOpenLoopKind = "open_loop" | "long_term_goal";

export type ProactiveTriggerType =
  | "time_due"
  | "condition_met"
  | "stalled_progress"
  | "pattern_threshold"
  | "opportunity"
  | "risk";

export type ProactiveOpenLoopStatus =
  | "open"
  | "reminded"
  | "snoozed"
  | "paused"
  | "completed"
  | "dismissed"
  | "expired";

export interface ProactiveSourceRef {
  readonly kind:
    | "thread"
    | "conversation"
    | "task"
    | "memory"
    | "schedule"
    | "quick_command"
    | "secret"
    | "project_health";
  readonly refId: string;
  readonly label?: string | null | undefined;
  readonly excerpt?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly conversationId?: string | null | undefined;
  readonly messageId?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly occurredAt?: string | null | undefined;
}

export interface ProactiveTriggerCondition {
  readonly description: string;
  readonly targetProjectId?: string | null | undefined;
  readonly targetTaskId?: string | null | undefined;
  readonly keywords?: ReadonlyArray<string> | undefined;
}

export interface ProactiveOpenLoop {
  readonly id: string;
  readonly botId: string;
  readonly kind: ProactiveOpenLoopKind;
  readonly category: ProactiveCategory;
  readonly title: string;
  readonly summary: string;
  readonly userIntent: string;
  readonly triggerType: ProactiveTriggerType;
  readonly triggerCondition: ProactiveTriggerCondition | null;
  readonly dueAt: string | null;
  readonly relatedProjectIds: ReadonlyArray<string>;
  readonly relatedTaskIds: ReadonlyArray<string>;
  readonly sourceRefs: ReadonlyArray<ProactiveSourceRef>;
  readonly confidence: number;
  readonly importance: InboxTaskPriority;
  readonly status: ProactiveOpenLoopStatus;
  readonly snoozedUntil: string | null;
  readonly remindCount: number;
  readonly lastRemindedAt: string | null;
  readonly lastEvaluatedAt: string | null;
  readonly resolutionNote: string | null;
  readonly dedupeKey: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export type ProactiveDeliveryChannel =
  | "desktop_and_chat"
  | "bot_chat"
  | "inbox"
  | "queued_quiet_hours";

export type ProactiveSuggestionStatus =
  | "pending"
  | "accepted"
  | "snoozed"
  | "completed"
  | "paused"
  | "dismissed"
  | "muted_category";

export type ProactiveFeedbackAction =
  | "accept"
  | "snooze"
  | "unsnooze"
  | "complete"
  | "pause"
  | "dismiss"
  | "mute_category"
  | "unmute_category"
  | "reopen";

export type ProactiveActionKind =
  | "chat_prompt"
  | "dispatch_task"
  | "propose_quick_command"
  | "create_schedule"
  | "save_skill";

export type ProactiveAnalysisPassKind = "post_turn" | "periodic" | "daily_deep" | "manual";

export type ProactiveMemoryAuditActionKind = "update" | "downgrade_recall" | "forget";

export interface ProactiveMemoryAuditAction {
  readonly action: ProactiveMemoryAuditActionKind;
  readonly targetMemoryId: string;
  readonly content?: string | undefined;
  readonly summary?: string | undefined;
  readonly recallMode?: "auto" | "on_demand" | undefined;
  readonly reason: string;
  readonly confidence?: number | undefined;
}

export interface ProactiveAnalysisMeta {
  readonly passKind: ProactiveAnalysisPassKind;
  readonly modelLabel: string | null;
  readonly dataScopes: ReadonlyArray<string>;
  readonly estimatedTokens: number;
  readonly confidence: number;
  readonly score: number;
  readonly analyzedAt: string;
}

export interface ProactiveSuggestion {
  readonly id: string;
  readonly botId: string;
  readonly openLoopId: string | null;
  readonly category: ProactiveCategory;
  readonly priority: InboxTaskPriority;
  readonly deliveryChannel: ProactiveDeliveryChannel;
  readonly title: string;
  readonly whatFound: string;
  readonly whyNow: string;
  readonly whatCanDo: string;
  readonly primaryActionLabel: string;
  readonly actionKind: ProactiveActionKind;
  readonly actionPrompt: string;
  readonly actionPayload: Readonly<Record<string, unknown>>;
  readonly targetProjectIds: ReadonlyArray<string>;
  readonly evidence: ReadonlyArray<ProactiveSourceRef>;
  readonly analysisMeta: ProactiveAnalysisMeta;
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly inboxTaskId: string | null;
  readonly status: ProactiveSuggestionStatus;
  readonly feedbackAction: ProactiveFeedbackAction | null;
  readonly feedbackNote: string | null;
  readonly snoozedUntil: string | null;
  readonly dedupeKey: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
}

export interface ProactiveBriefingCard {
  readonly briefingId: string;
  readonly passKind: ProactiveAnalysisPassKind;
  readonly generatedAt: string;
  readonly suggestionIds: ReadonlyArray<string>;
  readonly items: ReadonlyArray<ProactiveSuggestion>;
}

export interface ProactiveQuietHoursConfig {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
  readonly timezone: string;
}

export interface ProactiveAssistantConfig {
  readonly botId: string;
  readonly enabled: boolean;
  readonly onboardingCompleted: boolean;
  readonly onboardingDismissed: boolean;
  readonly proactivityLevel: ProactiveLevel;
  readonly dailyMessageLimit: number;
  readonly desktopNotifications: boolean;
  readonly quietHours: ProactiveQuietHoursConfig;
  readonly categories: Readonly<Record<ProactiveCategory, boolean>>;
  readonly routineModel: DynamicExecutorSpec | null;
  readonly deepModel: DynamicExecutorSpec | null;
  readonly updatedAt: string;
}

export interface ProactiveAssistantConfigPatch {
  readonly enabled?: boolean | undefined;
  readonly onboardingCompleted?: boolean | undefined;
  readonly onboardingDismissed?: boolean | undefined;
  readonly proactivityLevel?: ProactiveLevel | undefined;
  readonly dailyMessageLimit?: number | undefined;
  readonly desktopNotifications?: boolean | undefined;
  readonly quietHours?: Partial<ProactiveQuietHoursConfig> | undefined;
  readonly categories?: Partial<Record<ProactiveCategory, boolean>> | undefined;
  readonly routineModel?: DynamicExecutorSpec | null | undefined;
  readonly deepModel?: DynamicExecutorSpec | null | undefined;
}

export interface ProactiveCategoryFeedbackStat {
  readonly category: ProactiveCategory;
  readonly acceptedCount: number;
  readonly completedCount: number;
  readonly snoozedCount: number;
  readonly pausedCount: number;
  readonly dismissedCount: number;
  readonly muted: boolean;
  readonly weight: number;
  readonly lastFeedbackAt: string | null;
}

export interface ProactiveAnalysisRunSummary {
  readonly id: string;
  readonly botId: string;
  readonly passKind: ProactiveAnalysisPassKind;
  readonly status: "completed" | "skipped" | "failed";
  readonly modelLabel: string | null;
  readonly dataScopes: ReadonlyArray<string>;
  readonly scannedMessages: number;
  readonly extractedLoops: number;
  readonly closedLoops: number;
  readonly generatedSuggestions: number;
  readonly deliveredCount: number;
  readonly estimatedTokens: number;
  readonly skipReason: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

export interface ProactiveAssistantSnapshot {
  readonly config: ProactiveAssistantConfig;
  readonly stats: {
    readonly activeOpenLoopsCount: number;
    readonly longTermGoalsCount: number;
    readonly snoozedOpenLoopsCount: number;
    readonly pendingSuggestionsCount: number;
    readonly todayDeliveredChatCount: number;
    readonly totalRunsCount: number;
    readonly totalEstimatedTokens: number;
    readonly lastRunAt: string | null;
    readonly lastDeepRunAt: string | null;
  };
  readonly feedbackStats: ReadonlyArray<ProactiveCategoryFeedbackStat>;
  readonly recentRuns: ReadonlyArray<ProactiveAnalysisRunSummary>;
}

export interface ProactiveOpenLoopCreateInput {
  readonly botId?: string | undefined;
  readonly kind?: ProactiveOpenLoopKind | undefined;
  readonly category?: ProactiveCategory | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly userIntent?: string | undefined;
  readonly triggerType?: ProactiveTriggerType | undefined;
  readonly triggerCondition?: ProactiveTriggerCondition | null | undefined;
  readonly dueAt?: string | null | undefined;
  readonly relatedProjectIds?: ReadonlyArray<string> | undefined;
  readonly relatedTaskIds?: ReadonlyArray<string> | undefined;
  readonly sourceRefs?: ReadonlyArray<ProactiveSourceRef> | undefined;
  readonly confidence?: number | undefined;
  readonly importance?: InboxTaskPriority | undefined;
  readonly dedupeKey?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ProactiveOpenLoopUpdatePatch {
  readonly kind?: ProactiveOpenLoopKind | undefined;
  readonly category?: ProactiveCategory | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly userIntent?: string | undefined;
  readonly triggerType?: ProactiveTriggerType | undefined;
  readonly triggerCondition?: ProactiveTriggerCondition | null | undefined;
  readonly dueAt?: string | null | undefined;
  readonly relatedProjectIds?: ReadonlyArray<string> | undefined;
  readonly relatedTaskIds?: ReadonlyArray<string> | undefined;
  readonly confidence?: number | undefined;
  readonly importance?: InboxTaskPriority | undefined;
  readonly action?: "complete" | "snooze" | "unsnooze" | "pause" | "dismiss" | "reopen" | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly resolutionNote?: string | null | undefined;
}

export interface ResolveProactiveSuggestionInput {
  readonly action: ProactiveFeedbackAction;
  readonly snoozedUntil?: string | null | undefined;
  readonly note?: string | null | undefined;
}

export interface RunProactiveAnalysisInput {
  readonly botId?: string | undefined;
  readonly passKind?: ProactiveAnalysisPassKind | undefined;
  readonly forceDeliver?: boolean | undefined;
  readonly deep?: boolean | undefined;
  readonly locale?: "zh" | "en" | undefined;
}

export interface RunProactiveAnalysisResult {
  readonly run: ProactiveAnalysisRunSummary;
  /** First delivery for single-briefing clients. */
  readonly briefing: ProactiveBriefingCard | null;
  readonly briefings: readonly ProactiveBriefingCard[];
  readonly deliveredChatCount: number;
  readonly deliveredInboxCount: number;
  readonly queuedQuietHoursCount: number;
  readonly snapshot: ProactiveAssistantSnapshot;
}

export function extractProactiveBriefingCard(
  meta: Record<string, unknown> | null | undefined,
): ProactiveBriefingCard | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const raw = meta.proactiveCard;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const briefingId = typeof record.briefingId === "string" ? record.briefingId.trim() : "";
  const generatedAt = typeof record.generatedAt === "string" ? record.generatedAt.trim() : "";
  const rawItems = Array.isArray(record.items) ? record.items : [];
  if (!briefingId || !generatedAt || rawItems.length === 0) return null;
  const items = rawItems.filter(
    (entry): entry is ProactiveSuggestion =>
      Boolean(entry) &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).id === "string" &&
      typeof (entry as Record<string, unknown>).title === "string",
  );
  if (items.length === 0) return null;
  const rawPassKind = record.passKind;
  const passKind: ProactiveAnalysisPassKind =
    rawPassKind === "post_turn" ||
    rawPassKind === "periodic" ||
    rawPassKind === "daily_deep" ||
    rawPassKind === "manual"
      ? rawPassKind
      : "periodic";
  const suggestionIds = Array.isArray(record.suggestionIds)
    ? record.suggestionIds.filter((id): id is string => typeof id === "string" && id.length > 0)
    : items.map((item) => item.id);
  return {
    briefingId,
    passKind,
    generatedAt,
    suggestionIds,
    items,
  };
}
