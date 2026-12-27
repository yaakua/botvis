import { extractMessageFormCard } from "@t3tools/client-runtime/bot-form-card";
import { resolveMessageAutoMemories } from "@t3tools/shared/botvisAutoMemory";
import type {
  BotAutoMemoryEntry,
  BotChoiceCard,
  BotChoiceOption,
  BotChoiceSelectionMode,
  BotFormCard,
  BotMemoryProposal,
  BotProjectActionProposal,
  BotQuickCommandProposal,
  BotQuickCommandProposalItem,
  BotQuickCommandProposalStatus,
  BotThreadContextResponse,
  BotThreadTurnEnrichment,
  ProjectInstance,
} from "./types";

const BOTVIS_MESSAGE_ID_PREFIX = "botvis:msg:";
const BOTVIS_ATTEMPT_SUFFIX_RE = /:a\d+$/;

export function normalizeBotvisMessageIdCandidates(id: string | null | undefined): string[] {
  const trimmed = typeof id === "string" ? id.trim() : "";
  if (!trimmed) return [];

  const candidates = new Set<string>([trimmed]);
  const withoutPrefix = trimmed.startsWith(BOTVIS_MESSAGE_ID_PREFIX)
    ? trimmed.slice(BOTVIS_MESSAGE_ID_PREFIX.length)
    : trimmed;
  if (withoutPrefix) {
    candidates.add(withoutPrefix);
    candidates.add(`${BOTVIS_MESSAGE_ID_PREFIX}${withoutPrefix}`);
  }

  const withoutAttempt = withoutPrefix.replace(BOTVIS_ATTEMPT_SUFFIX_RE, "");
  if (withoutAttempt && withoutAttempt !== withoutPrefix) {
    candidates.add(withoutAttempt);
    candidates.add(`${BOTVIS_MESSAGE_ID_PREFIX}${withoutAttempt}`);
  }

  return Array.from(candidates);
}

export function normalizeProjectActionProposal(raw: unknown): BotProjectActionProposal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const taskPrompt =
    typeof record.taskPrompt === "string" && record.taskPrompt.trim()
      ? record.taskPrompt.trim()
      : title;
  if (!title || !taskPrompt) return null;

  const suggestedProjectIds = Array.isArray(record.suggestedProjectIds)
    ? record.suggestedProjectIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
    : [];
  const confirmedProjectIds = Array.isArray(record.confirmedProjectIds)
    ? record.confirmedProjectIds.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      )
    : undefined;

  const status =
    record.status === "confirmed" || record.status === "cancelled" ? record.status : "pending";

  return {
    title,
    ...(typeof record.reason === "string" && record.reason.trim()
      ? { reason: record.reason.trim() }
      : {}),
    taskPrompt,
    selectionMode: record.selectionMode === "single" ? "single" : "multiple",
    executionMode: record.executionMode === "single_session" ? "single_session" : "per_project",
    suggestedProjectIds,
    status,
    ...(confirmedProjectIds ? { confirmedProjectIds } : {}),
    ...(typeof record.createdTaskId === "string" && record.createdTaskId.trim()
      ? { createdTaskId: record.createdTaskId.trim() }
      : {}),
  };
}

export function extractMessageProjectAction(
  meta: Readonly<Record<string, unknown>> | null | undefined,
): BotProjectActionProposal | null {
  if (!meta) return null;
  return normalizeProjectActionProposal(meta.projectAction);
}

export function normalizeChoiceCard(raw: unknown): BotChoiceCard | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const question = typeof record.question === "string" ? record.question.trim() : "";
  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const options: BotChoiceOption[] = [];
  for (let i = 0; i < rawOptions.length; i += 1) {
    const item = rawOptions[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const opt = item as Record<string, unknown>;
    const label = typeof opt.label === "string" ? opt.label.trim() : "";
    if (!label) continue;
    const id = typeof opt.id === "string" && opt.id.trim() ? opt.id.trim() : `opt-${i + 1}`;
    const description =
      typeof opt.description === "string" && opt.description.trim()
        ? opt.description.trim()
        : undefined;
    options.push(description ? { id, label, description } : { id, label });
  }
  if (!question || options.length < 2) return null;

  const selectionMode: BotChoiceSelectionMode =
    record.selectionMode === "single" ? "single" : "multiple";
  return {
    question,
    selectionMode,
    options,
    allowCustomInput: typeof record.allowCustomInput === "boolean" ? record.allowCustomInput : true,
    ...(typeof record.customInputPlaceholder === "string" && record.customInputPlaceholder.trim()
      ? { customInputPlaceholder: record.customInputPlaceholder.trim() }
      : {}),
    ...(typeof record.submitLabel === "string" && record.submitLabel.trim()
      ? { submitLabel: record.submitLabel.trim() }
      : {}),
  };
}

export function extractMessageChoiceCard(
  meta: Readonly<Record<string, unknown>> | null | undefined,
): BotChoiceCard | null {
  if (!meta) return null;
  const direct = normalizeChoiceCard(meta.choiceCard);
  if (direct) return direct;

  if (meta.kind === "bot_onboarding" && Array.isArray(meta.suggestedDirections)) {
    const directions = meta.suggestedDirections.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    if (directions.length >= 2) {
      const isEn = meta.locale === "en";
      return {
        question: isEn
          ? "Which directions would you like me to focus on?"
          : "你希望我重点负责哪些方向？",
        selectionMode: "multiple",
        options: directions.map((dir, index) => ({
          id: `legacy-${index + 1}`,
          label: dir.trim(),
        })),
        allowCustomInput: true,
      };
    }
  }
  return null;
}

export function formatChoiceCardSubmission(
  card: BotChoiceCard,
  selectedIds: ReadonlyArray<string>,
  customText: string,
  isZh: boolean,
): string {
  const selectedOptions = card.options.filter((opt) => selectedIds.includes(opt.id));
  const trimmedCustom = customText.trim();
  const sep = isZh ? "：" : ": ";

  if (selectedOptions.length === 0) {
    return trimmedCustom;
  }
  if (selectedOptions.length === 1 && !trimmedCustom) {
    const only = selectedOptions[0]!;
    return only.description ? `${only.label}${sep}${only.description}` : only.label;
  }

  const lines = selectedOptions.map((opt) =>
    opt.description ? `- ${opt.label}${sep}${opt.description}` : `- ${opt.label}`,
  );
  if (trimmedCustom) {
    lines.push(isZh ? `补充：${trimmedCustom}` : `Note: ${trimmedCustom}`);
  }
  return lines.join("\n");
}

function normalizeQuickCommandProposalItem(raw: unknown): BotQuickCommandProposalItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const command = typeof record.command === "string" ? record.command.trim() : "";
  if (!name || !command) return null;
  return {
    name,
    command,
    cwd: typeof record.cwd === "string" && record.cwd.trim() ? record.cwd.trim() : null,
    description:
      typeof record.description === "string" && record.description.trim()
        ? record.description.trim()
        : null,
    projectId:
      typeof record.projectId === "string" && record.projectId.trim()
        ? record.projectId.trim()
        : null,
    category: typeof record.category === "string" ? record.category : undefined,
    confirmBeforeRun: Boolean(record.confirmBeforeRun),
  };
}

export function normalizeQuickCommandProposal(raw: unknown): BotQuickCommandProposal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const items = rawItems
    .map((item) => normalizeQuickCommandProposalItem(item))
    .filter((item): item is BotQuickCommandProposalItem => item !== null);
  if (!id || !title || items.length === 0) return null;

  const status: BotQuickCommandProposalStatus =
    record.status === "accepted" || record.status === "rejected" ? record.status : "pending";

  return {
    id,
    scope: record.scope === "bot" ? "bot" : "project",
    botId: typeof record.botId === "string" && record.botId.trim() ? record.botId.trim() : null,
    projectId:
      typeof record.projectId === "string" && record.projectId.trim()
        ? record.projectId.trim()
        : null,
    title,
    reason: typeof record.reason === "string" && record.reason.trim() ? record.reason.trim() : null,
    items,
    status,
    createdCommandIds: Array.isArray(record.createdCommandIds)
      ? record.createdCommandIds.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0,
        )
      : undefined,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : undefined,
  };
}

export function extractMessageQuickCommandProposal(
  meta: Readonly<Record<string, unknown>> | null | undefined,
): BotQuickCommandProposal | null {
  if (!meta) return null;
  return normalizeQuickCommandProposal(meta.quickCommandProposal);
}

function dedupeStrings(values: ReadonlyArray<string>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const val of values) {
    if (!val || seen.has(val)) continue;
    seen.add(val);
    result.push(val);
  }
  return result;
}

function mergeTurnEnrichments(
  enrichments: ReadonlyArray<BotThreadTurnEnrichment>,
): BotThreadTurnEnrichment | null {
  if (enrichments.length === 0) return null;
  if (enrichments.length === 1) return enrichments[0] ?? null;

  const base = enrichments[enrichments.length - 1]!;
  const memoryProposalIds = dedupeStrings(
    enrichments.flatMap((entry) => entry.memoryProposalIds ?? []),
  );
  const autoRecordedMemoryIds = dedupeStrings(
    enrichments.flatMap((entry) => entry.autoRecordedMemoryIds ?? []),
  );
  const dispatchedTaskIds = dedupeStrings(
    enrichments.flatMap((entry) => entry.dispatchedTaskIds ?? []),
  );
  const quickCommandProposalIds = dedupeStrings(
    enrichments.flatMap((entry) => entry.quickCommandProposalIds ?? []),
  );

  let choiceCard: BotChoiceCard | null = null;
  let formCard: BotFormCard | null = null;
  let formEntryMessageId: string | null = null;
  const actionEntry =
    enrichments.findLast(
      ({ projectAction }) =>
        projectAction?.status === "confirmed" || projectAction?.status === "cancelled",
    ) ?? enrichments.findLast((entry) => entry.projectAction);
  let quickCommandProposal: BotQuickCommandProposal | null = null;

  for (const entry of enrichments) {
    if (entry.choiceCard) choiceCard = entry.choiceCard;
    if (entry.formCard) {
      if (
        !formCard ||
        entry.formCard.submitted ||
        !formCard.submitted ||
        entry.formCard.id !== formCard.id
      ) {
        formCard = entry.formCard;
        formEntryMessageId = entry.messageId;
      }
    }
    if (entry.quickCommandProposal) quickCommandProposal = entry.quickCommandProposal;
  }

  return {
    threadId: base.threadId,
    messageId: actionEntry?.messageId ?? formEntryMessageId ?? base.messageId,
    botId: base.botId,
    projectId: base.projectId,
    createdAt: enrichments[0]!.createdAt,
    updatedAt: base.updatedAt,
    ...(choiceCard ? { choiceCard } : {}),
    ...(formCard ? { formCard } : {}),
    ...(actionEntry?.projectAction ? { projectAction: actionEntry.projectAction } : {}),
    ...(quickCommandProposal ? { quickCommandProposal } : {}),
    ...(memoryProposalIds.length > 0 ? { memoryProposalIds } : {}),
    ...(autoRecordedMemoryIds.length > 0 ? { autoRecordedMemoryIds } : {}),
    ...(dispatchedTaskIds.length > 0 ? { dispatchedTaskIds } : {}),
    ...(quickCommandProposalIds.length > 0 ? { quickCommandProposalIds } : {}),
  };
}

export interface FindMobileTurnEnrichmentInput {
  readonly legacyMessageId?: string | undefined;
  readonly enrichments: ReadonlyArray<BotThreadTurnEnrichment>;
  readonly messageId: string;
  readonly runId?: string | null | undefined;
  readonly runs?:
    | ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>
    | undefined;
}

export function findTurnEnrichmentForMessage(
  input: FindMobileTurnEnrichmentInput,
): BotThreadTurnEnrichment | null {
  if (input.enrichments.length === 0) return null;

  const directCandidates = new Set(normalizeBotvisMessageIdCandidates(input.messageId));
  if (input.legacyMessageId) {
    directCandidates.add(input.legacyMessageId);
  }
  const runUserCandidates = new Set<string>();
  if (input.runId && input.runs && input.runs.length > 0) {
    const matchedRun = input.runs.find((run) => run.id === input.runId);
    if (matchedRun) {
      for (const candidate of normalizeBotvisMessageIdCandidates(matchedRun.userMessageId)) {
        runUserCandidates.add(candidate);
      }
    }
  }

  const runMatched: BotThreadTurnEnrichment[] = [];
  const directMatched: BotThreadTurnEnrichment[] = [];

  for (const enrichment of input.enrichments) {
    const enrichmentCandidates = normalizeBotvisMessageIdCandidates(enrichment.messageId);
    if (enrichmentCandidates.some((c) => directCandidates.has(c))) {
      directMatched.push(enrichment);
      continue;
    }
    if (enrichmentCandidates.some((c) => runUserCandidates.has(c))) {
      runMatched.push(enrichment);
    }
  }

  return mergeTurnEnrichments([...runMatched, ...directMatched]);
}

export interface ResolvedMessageInteractiveCards {
  readonly targetActionMessageId: string;
  readonly targetFormMessageId: string;
  readonly projectAction: BotProjectActionProposal | null;
  readonly choiceCard: BotChoiceCard | null;
  readonly formCard: BotFormCard | null;
  readonly quickCommandProposal: BotQuickCommandProposal | null;
  readonly autoRecordedMemories: ReadonlyArray<BotAutoMemoryEntry>;
}

/**
 * Fast O(n) check for whether a thread context carries any inline message cards.
 * Keeps `LegendList` `extraData` stable on normal conversations without cards so
 * context hydration does not invalidate and re-render every mounted message row.
 */
export function hasThreadContextInteractiveCards(
  context: BotThreadContextResponse | null,
): boolean {
  if (!context) return false;
  for (const enrichment of context.turnEnrichments) {
    if (
      enrichment.choiceCard ||
      enrichment.formCard ||
      enrichment.projectAction ||
      enrichment.quickCommandProposal ||
      (enrichment.quickCommandProposalIds !== undefined &&
        enrichment.quickCommandProposalIds.length > 0) ||
      (enrichment.autoRecordedMemoryIds !== undefined &&
        enrichment.autoRecordedMemoryIds.length > 0 &&
        (context.autoRecordedMemories?.length ?? 0) > 0)
    ) {
      return true;
    }
  }
  for (const legacy of context.legacyMessages) {
    if (
      extractMessageChoiceCard(legacy.metadata) ||
      extractMessageFormCard(legacy.metadata) ||
      extractMessageProjectAction(legacy.metadata) ||
      extractMessageQuickCommandProposal(legacy.metadata)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveMessageInteractiveCards(input: {
  readonly context: BotThreadContextResponse | null;
  readonly messageId: string;
  readonly runId?: string | null | undefined;
  readonly runs?:
    | ReadonlyArray<{ readonly id: string; readonly userMessageId: string }>
    | undefined;
  readonly allowRunCorrelation?: boolean | undefined;
}): ResolvedMessageInteractiveCards | null {
  const { context, messageId, runId, runs, allowRunCorrelation = true } = input;
  if (!context) return null;

  const legacy = context.legacyMessages.find(
    (msg) =>
      msg.id === messageId ||
      msg.metadata?.hostMessageId === messageId ||
      (allowRunCorrelation &&
        runId &&
        msg.runId === runId &&
        !msg.metadata?.hostMessageId &&
        msg.metadata?.projectAction &&
        context.turnEnrichments.some(
          (entry) => entry.messageId === messageId && entry.projectAction,
        )),
  );
  const legacyFallback = legacy?.metadata
    ? {
        messageId: legacy.id,
        choiceCard: extractMessageChoiceCard(legacy.metadata),
        formCard: extractMessageFormCard(legacy.metadata),
        projectAction: extractMessageProjectAction(legacy.metadata),
        quickCommandProposal: extractMessageQuickCommandProposal(legacy.metadata),
      }
    : null;

  const enrichment = findTurnEnrichmentForMessage({
    enrichments: context.turnEnrichments,
    legacyMessageId: legacyFallback?.messageId,
    messageId,
    runId: allowRunCorrelation ? runId : null,
    runs: allowRunCorrelation ? runs : undefined,
  });

  const choiceCard = enrichment?.choiceCard ?? legacyFallback?.choiceCard ?? null;
  const formCard = enrichment?.formCard ?? legacyFallback?.formCard ?? null;
  const useLegacyAction =
    Boolean(legacyFallback?.projectAction) &&
    (!enrichment?.projectAction || enrichment.projectAction.status === "pending");
  const projectAction = useLegacyAction
    ? (legacyFallback?.projectAction ?? null)
    : (enrichment?.projectAction ?? null);

  const directProposal =
    enrichment?.quickCommandProposal ?? legacyFallback?.quickCommandProposal ?? null;
  const targetQuickCommandProposalId =
    directProposal?.id ?? enrichment?.quickCommandProposalIds?.[0] ?? null;
  const liveProposal =
    targetQuickCommandProposalId !== null
      ? (context.quickCommandProposals.find((p) => p.id === targetQuickCommandProposalId) ?? null)
      : null;
  const quickCommandProposal = liveProposal ?? directProposal;
  const autoRecordedMemories = resolveMessageAutoMemories(
    enrichment?.autoRecordedMemoryIds,
    context.autoRecordedMemories,
  );

  if (
    !projectAction &&
    !choiceCard &&
    !formCard &&
    !quickCommandProposal &&
    autoRecordedMemories.length === 0
  ) {
    return null;
  }

  return {
    targetActionMessageId: useLegacyAction
      ? legacyFallback!.messageId
      : (enrichment?.messageId ?? messageId),
    targetFormMessageId: enrichment?.formCard
      ? enrichment.messageId
      : (legacyFallback?.messageId ?? enrichment?.messageId ?? messageId),
    projectAction,
    choiceCard,
    formCard,
    quickCommandProposal,
    autoRecordedMemories,
  };
}

export interface PendingThreadProjectAction {
  readonly messageId: string;
  readonly scrollTargetMessageId?: string | undefined;
  readonly proposal: BotProjectActionProposal;
}

export interface ThreadPendingActionsSummary {
  readonly pendingProjectActions: ReadonlyArray<PendingThreadProjectAction>;
  readonly pendingMemoryProposals: ReadonlyArray<BotMemoryProposal>;
  readonly pendingQuickCommandProposals: ReadonlyArray<BotQuickCommandProposal>;
}

export function summarizeThreadPendingActions(
  context: BotThreadContextResponse | null,
  messages?: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly runId?: string | null | undefined;
  }>,
): ThreadPendingActionsSummary {
  if (!context) {
    return {
      pendingProjectActions: [],
      pendingMemoryProposals: [],
      pendingQuickCommandProposals: [],
    };
  }

  const pendingMemoryProposals = context.memoryProposals.filter((p) => p.status === "pending");
  const pendingQuickCommandProposals = context.quickCommandProposals.filter(
    (p) => p.status === "pending",
  );

  const actions = new Map<string, PendingThreadProjectAction>();
  const replyByRun = new Map<string, string>();
  const replyByHostId = new Map<string, string>();
  for (const legacy of context.legacyMessages) {
    const proposal = extractMessageProjectAction(legacy.metadata);
    if (!proposal) continue;
    const hostId =
      typeof legacy.metadata?.hostMessageId === "string" &&
      legacy.metadata.hostMessageId.trim().length > 0
        ? legacy.metadata.hostMessageId.trim()
        : undefined;
    actions.set(legacy.id, {
      messageId: legacy.id,
      scrollTargetMessageId: hostId ?? legacy.id,
      proposal,
    });
    if (hostId) replyByHostId.set(hostId, legacy.id);
    else if (legacy.runId) replyByRun.set(legacy.runId, legacy.id);
  }
  if (replyByRun.size > 0 && messages) {
    for (const message of messages) {
      if (message.role !== "assistant" || !message.runId) continue;
      const id = replyByRun.get(message.runId);
      if (id) {
        replyByHostId.set(message.id, id);
        const existing = actions.get(id);
        if (existing) {
          actions.set(id, { ...existing, scrollTargetMessageId: message.id });
        }
      }
    }
  }

  for (const enrichment of context.turnEnrichments) {
    if (!enrichment.projectAction) continue;
    const { messageId, projectAction: proposal } = enrichment;
    const key = replyByHostId.get(messageId) ?? messageId.replace(/^botvis:msg:/, "");
    const prior = actions.get(key);
    if (!prior || prior.proposal.status === "pending") {
      actions.set(key, {
        messageId,
        scrollTargetMessageId: prior?.scrollTargetMessageId ?? messageId,
        proposal,
      });
    }
  }

  return {
    pendingProjectActions: Array.from(actions.values()).filter(
      ({ proposal }) => proposal.status === "pending",
    ),
    pendingMemoryProposals,
    pendingQuickCommandProposals,
  };
}

export function filterAndSortProjectActionProjects(input: {
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly suggestedProjectIds: ReadonlyArray<string>;
  readonly filterText: string;
}): ProjectInstance[] {
  const active = input.projects.filter((project) => project.status === "active");
  const suggested = new Set(input.suggestedProjectIds);
  const query = input.filterText.trim().toLowerCase();
  const filtered = query
    ? active.filter(
        (project) =>
          project.name.toLowerCase().includes(query) ||
          project.realPath.toLowerCase().includes(query) ||
          (project.userTags ?? []).some((tag) => tag.toLowerCase().includes(query)),
      )
    : active;
  return [...filtered].sort((a, b) => {
    const aSuggested = suggested.has(a.id) ? 0 : 1;
    const bSuggested = suggested.has(b.id) ? 0 : 1;
    if (aSuggested !== bSuggested) return aSuggested - bSuggested;
    return a.name.localeCompare(b.name);
  });
}

export function resolveInitialProjectActionSelection(input: {
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly suggestedProjectIds: ReadonlyArray<string>;
  readonly selectionMode: "single" | "multiple";
}): string[] {
  const activeIds = new Set(
    input.projects.filter((project) => project.status === "active").map((project) => project.id),
  );
  const validSuggested = input.suggestedProjectIds.filter((id) => activeIds.has(id));
  if (input.selectionMode === "single") {
    return validSuggested.slice(0, 1);
  }
  return validSuggested;
}
