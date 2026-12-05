import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftRightIcon,
  ArrowUpIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Edit3Icon,
  ExternalLinkIcon,
  FolderGit2Icon,
  GlobeIcon,
  ListTodoIcon,
  Loader2Icon,
  NetworkIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  SquareIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import type {
  ApprovalRequest,
  BotMemoryEntry,
  BotProjectExecutionMode,
  ConflictResolutionChoice,
  ContextConflict,
  Conversation,
  ConversationMessage,
  InboxTask,
  MemoryProposal,
  ProjectInstance,
  RouteCandidate,
} from "@botvis/contracts";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { ComposerFooterModeControls } from "~/components/chat/ComposerFooterControls";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "~/components/chat/ComposerModelEffort";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
} from "~/components/chat/runtimeModeConfig";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "~/components/chat/TraitsPicker";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { ComposerFooterModelPicker } from "~/composerFooter/ComposerFooterModelPicker";
import { usePrimarySettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "~/providerInstances";
import { useEnvironmentProviders, usePrimaryEnvironment } from "~/state/environments";
import { EMPTY_SERVER_PROVIDERS } from "~/state/server";
import {
  ThreadId,
  threadEnvironment,
  useEnvironmentThread,
  type RuntimeMode,
} from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import type { BotRosterItem } from "../api.ts";
import {
  recordLastSelectedAgentModel,
  resolveBotChatModelSelection,
  useLastSelectedAgentModel,
} from "../defaultAgentModel.ts";
import { BotChatProcessPanel } from "./BotChatProcessPanel.tsx";
import {
  extractBotChatProcess,
  formatProcessDuration,
} from "./BotChatProcessPanel.logic.ts";
import { BotChoiceCardView, extractMessageChoiceCard } from "./BotChoiceCard.tsx";
import { BotHostApprovalsPanel } from "./BotHostApprovalsPanel.tsx";
import {
  BotProjectActionDialog,
  BotProjectActionInlineCard,
  extractMessageProjectAction,
} from "./BotProjectActionDialog.tsx";
import {
  BotTaskStatusBar,
  extractTaskSessionTarget,
  type TaskSessionTarget,
} from "./BotTaskStatusBar.tsx";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import {
  ApprovalStatusBadge,
  HealthStatusBadge,
  RiskLevelBadge,
  TaskStatusBadge,
} from "./StatusBadges.tsx";
import {
  bumpBotvisEventVersion,
  openBotvisHandoffModal,
  openBotvisTaskDrawer,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import { formatShortTimestamp } from "../sorting.ts";

interface MentionSuggestion {
  readonly kind: "bot" | "project";
  readonly id: string;
  readonly label: string;
  readonly token: string;
  readonly detail: string;
}

function extractMentionQuery(text: string): string | null {
  const match = /(?:^|\s)@([A-Za-z0-9._-]*)$/.exec(text);
  return match ? (match[1] ?? "") : null;
}

function extractRouteCandidates(meta: Record<string, unknown> | undefined): RouteCandidate[] {
  if (!meta) return [];
  const raw = meta.candidates ?? meta.routeCandidates;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 5) as RouteCandidate[];
}

interface MessageAssembledContextSummary {
  readonly globalCount: number;
  readonly projectCount: number;
  readonly relatedProjectCount: number;
  readonly ontologyCount: number;
  readonly highlights: ReadonlyArray<string>;
}

function readCountOrLength(
  obj: Record<string, unknown>,
  countKey: string,
  arrayKey: string,
): number {
  const numeric = obj[countKey];
  if (typeof numeric === "number" && Number.isFinite(numeric))
    return Math.max(0, Math.trunc(numeric));
  const arr = obj[arrayKey];
  if (Array.isArray(arr)) return arr.length;
  return 0;
}

function extractAssembledContextSummary(
  meta: Record<string, unknown> | undefined,
): MessageAssembledContextSummary | null {
  if (!meta || !meta.assembledContext || typeof meta.assembledContext !== "object") return null;
  const ctx = meta.assembledContext as Record<string, unknown>;
  const globalCount = readCountOrLength(ctx, "globalMemoryCount", "globalMemories");
  const projectCount = readCountOrLength(ctx, "projectMemoryCount", "projectMemories");
  const relatedProjectCount = readCountOrLength(
    ctx,
    "relatedProjectMemoryCount",
    "relatedProjectMemories",
  );
  const ontologyCount = readCountOrLength(ctx, "ontologyHighlightCount", "ontologyHighlights");
  const total = globalCount + projectCount + relatedProjectCount + ontologyCount;
  if (total === 0) return null;

  const highlights: string[] = [];
  if (Array.isArray(ctx.ontologyHighlights)) {
    for (const item of ctx.ontologyHighlights.slice(0, 6)) {
      if (typeof item === "string") {
        highlights.push(item);
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const name = typeof rec.entityName === "string" ? rec.entityName : "";
        const rel = typeof rec.relationType === "string" ? rec.relationType : "";
        const summary = typeof rec.summary === "string" ? rec.summary : "";
        const line = [name, rel && rel !== "anchor" ? `(${rel})` : "", summary]
          .filter(Boolean)
          .join(" ");
        if (line) highlights.push(line);
      }
    }
  }

  return {
    globalCount,
    projectCount,
    relatedProjectCount,
    ontologyCount,
    highlights,
  };
}

function extractInlineProposal(meta: Record<string, unknown> | undefined): MemoryProposal | null {
  if (!meta) return null;
  const candidate = (meta.proposal ?? meta.memoryProposal) as Record<string, unknown> | undefined;
  if (candidate && typeof candidate === "object" && typeof candidate.id === "string") {
    return candidate as unknown as MemoryProposal;
  }
  if (typeof meta.proposalId === "string" && typeof meta.action === "string") {
    return {
      id: meta.proposalId,
      botId: String(meta.botId ?? ""),
      conversationId: typeof meta.conversationId === "string" ? meta.conversationId : null,
      taskId: typeof meta.taskId === "string" ? meta.taskId : null,
      action: meta.action as MemoryProposal["action"],
      targetScope: (meta.targetScope as MemoryProposal["targetScope"]) ?? "bot",
      targetProjectId: typeof meta.targetProjectId === "string" ? meta.targetProjectId : null,
      targetMemoryId: typeof meta.targetMemoryId === "string" ? meta.targetMemoryId : null,
      targetSkillId: typeof meta.targetSkillId === "string" ? meta.targetSkillId : null,
      proposedContent: String(meta.proposedContent ?? ""),
      proposedSummary: typeof meta.proposedSummary === "string" ? meta.proposedSummary : null,
      proposedSkillName: typeof meta.proposedSkillName === "string" ? meta.proposedSkillName : null,
      reason: String(meta.reason ?? ""),
      status: (meta.status as MemoryProposal["status"]) ?? "pending",
      createdAt: String(meta.createdAt ?? new Date().toISOString()),
      resolvedAt: typeof meta.resolvedAt === "string" ? meta.resolvedAt : null,
    };
  }
  return null;
}

function extractInlineConflict(meta: Record<string, unknown> | undefined): ContextConflict | null {
  if (!meta) return null;
  const candidate = (meta.conflict ?? meta.contextConflict) as Record<string, unknown> | undefined;
  if (candidate && typeof candidate === "object" && typeof candidate.id === "string") {
    return candidate as unknown as ContextConflict;
  }
  if (typeof meta.conflictId === "string" || typeof meta.memoryId === "string") {
    return {
      id: String(
        meta.conflictId ?? `conflict-${String(meta.memoryId ?? "")}-${String(meta.skillId ?? "")}`,
      ),
      tier: (meta.tier as ContextConflict["tier"]) ?? "soft_conflict",
      topic: String(meta.topic ?? "Memory vs Skill Conflict"),
      summary: String(meta.summary ?? ""),
      memoryId: typeof meta.memoryId === "string" ? meta.memoryId : null,
      memoryScope: (meta.memoryScope as ContextConflict["memoryScope"]) ?? "bot",
      memoryContent: typeof meta.memoryContent === "string" ? meta.memoryContent : null,
      memoryUpdatedAt: typeof meta.memoryUpdatedAt === "string" ? meta.memoryUpdatedAt : null,
      skillId: typeof meta.skillId === "string" ? meta.skillId : null,
      skillName: typeof meta.skillName === "string" ? meta.skillName : null,
      skillExcerpt: typeof meta.skillExcerpt === "string" ? meta.skillExcerpt : null,
      skillUpdatedAt: typeof meta.skillUpdatedAt === "string" ? meta.skillUpdatedAt : null,
      requiresApproval: Boolean(meta.requiresApproval),
      blocking: Boolean(meta.blocking),
      status: (meta.status as ContextConflict["status"]) ?? "pending",
      resolution: (meta.resolution as ContextConflict["resolution"]) ?? null,
    };
  }
  return null;
}

function toBotvisProviderId(entry: ProviderInstanceEntry | null, fallback?: string): string {
  if (!entry) return fallback ?? "";
  return String(entry.driverKind) === "claudeAgent" ? "claude" : String(entry.driverKind);
}

function buildOptimisticTurnMessages(input: {
  readonly conversationId: string | null;
  readonly botId: string;
  readonly content: string;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
}): {
  readonly userId: string;
  readonly assistantId: string;
  readonly messages: ConversationMessage[];
} {
  const ts = Date.now();
  const nowIso = new Date(ts).toISOString();
  const userId = `optimistic-user-${ts}`;
  const assistantId = `optimistic-assistant-${ts}`;
  const conversationId = input.conversationId ?? "pending";
  return {
    userId,
    assistantId,
    messages: [
      {
        id: userId,
        conversationId,
        senderType: "user",
        senderId: "user",
        targetBotId: input.botId,
        sourceConversationId: null,
        linkedSubconversationId: null,
        taskId: null,
        runId: null,
        kind: "text",
        contentRef: "",
        content: input.content,
        createdAt: nowIso,
      },
      {
        id: assistantId,
        conversationId,
        senderType: "bot",
        senderId: input.botId,
        targetBotId: null,
        sourceConversationId: null,
        linkedSubconversationId: null,
        taskId: null,
        runId: null,
        kind: "text",
        contentRef: "",
        content: "",
        metadata: {
          status: "pending",
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.model ? { model: input.model } : {}),
        },
        createdAt: nowIso,
      },
    ],
  };
}

function resolveMessageModelLabel(
  meta: Record<string, unknown> | undefined,
  providerEntries: ReadonlyArray<ProviderInstanceEntry>,
  senderBot: BotRosterItem | undefined,
): string | null {
  const execSpec =
    meta?.executorSpec && typeof meta.executorSpec === "object"
      ? (meta.executorSpec as Record<string, unknown>)
      : undefined;
  const rawModel =
    (typeof meta?.model === "string" && meta.model.trim() ? meta.model.trim() : null) ??
    (typeof execSpec?.model === "string" && execSpec.model.trim() ? execSpec.model.trim() : null);
  const rawInstanceId =
    (typeof meta?.instanceId === "string" && meta.instanceId.trim()
      ? meta.instanceId.trim()
      : null) ??
    (typeof execSpec?.instanceId === "string" && execSpec.instanceId.trim()
      ? execSpec.instanceId.trim()
      : null);

  if (rawModel) {
    const matchedEntry = rawInstanceId
      ? providerEntries.find((entry) => String(entry.instanceId) === rawInstanceId)
      : providerEntries.find((entry) => entry.models.some((m) => m.slug === rawModel));
    const matchedModel = matchedEntry?.models.find((m) => m.slug === rawModel);
    return matchedModel?.name ?? rawModel;
  }

  return senderBot?.defaultModel ?? senderBot?.model ?? null;
}

export interface BotChatTabProps {
  readonly activeBot: BotRosterItem;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly selectedConversationId: string | null;
  readonly isDraftConversation: boolean;
  readonly onSelectConversation: (conversationId: string | null) => void;
  readonly onConversationCreated: (conv: Conversation) => void;
  readonly tasks: ReadonlyArray<InboxTask>;
  readonly approvals: ReadonlyArray<ApprovalRequest>;
  readonly composerText: string;
  readonly onComposerTextChange: (text: string) => void;
  readonly onRefreshHub: () => Promise<void>;
}

export function BotChatTab({
  activeBot,
  bots,
  projects,
  conversations,
  selectedConversationId,
  isDraftConversation,
  onSelectConversation,
  onConversationCreated,
  tasks,
  approvals,
  composerText,
  onComposerTextChange,
  onRefreshHub,
}: BotChatTabProps) {
  const api = useBotvisApi();
  const t = useBotvisText();
  const navigate = useNavigate();
  const resolveMessage = useMessages();
  const primaryEnvironment = usePrimaryEnvironment();
  const primarySettings = usePrimarySettings();
  const providersByEnvironment = useEnvironmentProviders();

  type PickerInstanceId = ComponentProps<typeof ComposerFooterModelPicker>["activeInstanceId"];
  type ModelOptionsValue = TraitsSelectionInput["modelOptions"];

  const [overrideInstanceId, setOverrideInstanceId] = useState<PickerInstanceId | null>(null);
  const [overrideModel, setOverrideModel] = useState<string | null>(null);
  const [modelOptions, setModelOptions] = useState<ModelOptionsValue>([]);
  const [runtimeModeByConversation, setRuntimeModeByConversation] = useState<
    Record<string, RuntimeMode>
  >({});
  const [draftRuntimeMode, setDraftRuntimeMode] = useState<RuntimeMode>("full-access");
  const [pendingSend, setPendingSend] = useState<{
    readonly content: string;
    readonly forceFanout: boolean;
  } | null>(null);
  const [dialogSelection, setDialogSelection] = useState<{
    readonly instanceId: PickerInstanceId;
    readonly model: string;
  } | null>(null);

  const [timeline, setTimeline] = useState<ConversationMessage[]>([]);
  const timelineScrollRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottomRef = useRef(true);
  const lastScrolledConversationRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const [pendingProposals, setPendingProposals] = useState<MemoryProposal[]>([]);
  const [liveConflicts, setLiveConflicts] = useState<ContextConflict[]>([]);
  const [autoRecordedMemories, setAutoRecordedMemories] = useState<BotMemoryEntry[]>([]);
  const [sending, setSending] = useState(false);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [proposalDraftContent, setProposalDraftContent] = useState("");
  const [proposalDraftSkillName, setProposalDraftSkillName] = useState("");
  const [expandedContextEntryId, setExpandedContextEntryId] = useState<string | null>(null);
  const [expandedRouteEntryId, setExpandedRouteEntryId] = useState<string | null>(null);
  const [selectedRouteCandidateByEntry, setSelectedRouteCandidateByEntry] = useState<
    Record<string, string>
  >({});
  const [mentionPickerKind, setMentionPickerKind] = useState<"bot" | "project" | null>(null);
  const [dismissedProjectActionIds, setDismissedProjectActionIds] = useState<Record<string, true>>(
    {},
  );
  const [forcedProjectActionMessageId, setForcedProjectActionMessageId] = useState<string | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  const botConversations = useMemo(
    () => conversations.filter((c) => c.botId === activeBot.id),
    [activeBot.id, conversations],
  );

  const effectiveConversationId = useMemo(() => {
    if (isDraftConversation) return null;
    return selectedConversationId && botConversations.some((c) => c.id === selectedConversationId)
      ? selectedConversationId
      : (botConversations[0]?.id ?? null);
  }, [botConversations, isDraftConversation, selectedConversationId]);

  const serverProviders =
    (primaryEnvironment?.serverConfig
      ? providersByEnvironment.get(primaryEnvironment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;

  const providerEntries = useMemo(
    () => providerInstanceEntriesFor(serverProviders, primarySettings, null),
    [primarySettings, serverProviders],
  );

  const lastSelectedModel = useLastSelectedAgentModel();

  const resolvedChatModel = useMemo(
    () =>
      resolveBotChatModelSelection({
        entries: providerEntries,
        overrideSelection:
          overrideInstanceId && overrideModel !== null
            ? { instanceId: String(overrideInstanceId), model: overrideModel }
            : null,
        lastSelected: lastSelectedModel,
        botDefault: {
          provider: activeBot.defaultProvider ?? activeBot.provider,
          model: activeBot.defaultModel ?? activeBot.model,
        },
        systemDefaultSelection: primarySettings.defaultModelSelection,
      }),
    [
      activeBot.defaultModel,
      activeBot.defaultProvider,
      activeBot.model,
      activeBot.provider,
      lastSelectedModel,
      overrideInstanceId,
      overrideModel,
      primarySettings.defaultModelSelection,
      providerEntries,
    ],
  );

  const activeEntry = resolvedChatModel.entry;
  const effectiveInstanceId = activeEntry?.instanceId ?? null;
  const effectiveModel = resolvedChatModel.model;

  const modelOptionsByInstance = useMemo(
    () =>
      getCustomModelOptionsByInstance(
        primarySettings,
        serverProviders,
        effectiveInstanceId ?? undefined,
        effectiveModel || undefined,
      ),
    [effectiveInstanceId, effectiveModel, primarySettings, serverProviders],
  );

  const traitsInput: TraitsSelectionInput | null = useMemo(() => {
    if (!activeEntry || !effectiveInstanceId) return null;
    return {
      provider: activeEntry.driverKind,
      instanceId: effectiveInstanceId,
      models: activeEntry.models,
      model: effectiveModel,
      modelOptions,
      allowPromptInjectedEffort: false,
      onModelOptionsChange: (next) => setModelOptions(next ?? []),
    };
  }, [activeEntry, effectiveInstanceId, effectiveModel, modelOptions]);

  const effort = describeComposerEffort(
    traitsInput,
    primarySettings.effortDisplay,
    "sm",
    resolveMessage,
  );

  const effectiveProvider = toBotvisProviderId(
    activeEntry,
    activeBot.defaultProvider ?? activeBot.provider,
  );

  let hostThreadId: ThreadId | null = null;
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const raw = timeline[i]?.metadata?.threadId;
    if (typeof raw === "string" && raw.trim()) {
      hostThreadId = ThreadId.make(raw.trim());
      break;
    }
  }
  if (hostThreadId === null && effectiveConversationId && (timeline.length > 0 || sending)) {
    hostThreadId = ThreadId.make(`botvis:conv:${effectiveConversationId}`);
  }

  const hostThreadState = useEnvironmentThread(
    primaryEnvironment?.environmentId ?? null,
    hostThreadId,
  );
  const hostThreadProjection =
    hostThreadState.data._tag === "Some" ? hostThreadState.data.value : null;
  const liveHostRuntimeMode = hostThreadProjection?.thread.runtimeMode ?? null;

  const selectedRuntimeMode: RuntimeMode = effectiveConversationId
    ? (runtimeModeByConversation[effectiveConversationId] ?? liveHostRuntimeMode ?? "full-access")
    : draftRuntimeMode;

  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      selectedRuntimeMode,
      activeEntry?.snapshot.supportedRuntimeModes,
    );

  const compatibleRuntimeModeOptions = useMemo(
    () =>
      resolveRuntimeModeOptions(
        compatibleRuntimeModes,
        primaryEnvironment?.serverConfig?.managedPolicy,
        resolveMessage,
      ),
    [compatibleRuntimeModes, primaryEnvironment?.serverConfig?.managedPolicy, resolveMessage],
  );

  const setThreadRuntimeMode = useAtomCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });

  const handleRuntimeModeChange = useCallback(
    (nextMode: RuntimeMode) => {
      if (effectiveConversationId) {
        setRuntimeModeByConversation((prev) => ({
          ...prev,
          [effectiveConversationId]: nextMode,
        }));
      } else {
        setDraftRuntimeMode(nextMode);
      }
      if (primaryEnvironment && hostThreadId && hostThreadProjection !== null) {
        void setThreadRuntimeMode({
          environmentId: primaryEnvironment.environmentId,
          input: { threadId: hostThreadId, runtimeMode: nextMode },
        });
      }
    },
    [
      effectiveConversationId,
      hostThreadId,
      hostThreadProjection,
      primaryEnvironment,
      setThreadRuntimeMode,
    ],
  );

  const loadChatState = useCallback(async () => {
    try {
      const [items, proposals] = await Promise.all([
        effectiveConversationId
          ? api.getConversationTimeline(effectiveConversationId).catch(() => null)
          : Promise.resolve([] as ConversationMessage[]),
        api.listBotMemoryProposals(activeBot.id, "pending").catch(() => null),
      ]);
      if (items !== null) {
        if (!sendingRef.current || items.length > 0) {
          setTimeline(items);
        }
      }
      if (proposals !== null) {
        setPendingProposals(proposals);
      }
    } catch {
      // Leave current state intact on transient error.
    }
  }, [activeBot.id, api, effectiveConversationId]);

  useBotvisRefreshEffect(loadChatState);

  const lastTimelineEntry = timeline[timeline.length - 1];
  const timelineScrollSignal = `${timeline.length}:${lastTimelineEntry?.id ?? ""}:${lastTimelineEntry?.content?.length ?? 0}:${typeof lastTimelineEntry?.metadata?.status === "string" ? lastTimelineEntry.metadata.status : ""}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps DOM scrollTop pinned to bottom when switching conversations or streaming replies
  useEffect(() => {
    if (lastScrolledConversationRef.current !== effectiveConversationId) {
      lastScrolledConversationRef.current = effectiveConversationId;
      shouldStickToBottomRef.current = true;
    }
    const el = timelineScrollRef.current;
    if (!el || !shouldStickToBottomRef.current || !timelineScrollSignal) return;
    el.scrollTop = el.scrollHeight;
  }, [effectiveConversationId, timelineScrollSignal]);

  const mentionQuery = useMemo(() => extractMentionQuery(composerText), [composerText]);

  const mentionSuggestions = useMemo<MentionSuggestion[]>(() => {
    const activeKind = mentionQuery !== null ? null : mentionPickerKind;
    if (mentionQuery === null && activeKind === null) return [];
    const needle = (mentionQuery ?? "").toLowerCase();
    const botMatches: MentionSuggestion[] =
      activeKind === "project"
        ? []
        : bots
            .filter(
              (bot) =>
                !needle ||
                bot.name.toLowerCase().includes(needle) ||
                bot.id.toLowerCase().includes(needle),
            )
            .slice(0, 6)
            .map((bot) => ({
              kind: "bot",
              id: bot.id,
              label: bot.name,
              token: `@${bot.name.replace(/\s+/g, "")}`,
              detail: `${bot.customRoleLabel || bot.role || "bot"} · ${bot.defaultProvider ?? bot.provider ?? "local"}`,
            }));
    const projectMatches: MentionSuggestion[] =
      activeKind === "bot"
        ? []
        : projects
            .filter(
              (project) =>
                !needle ||
                project.name.toLowerCase().includes(needle) ||
                project.aliases.some((alias) => alias.toLowerCase().includes(needle)),
            )
            .slice(0, 6)
            .map((project) => ({
              kind: "project",
              id: project.id,
              label: project.name,
              token: `@${project.name.replace(/\s+/g, "-")}`,
              detail: `${project.kind} · ${project.healthStatus ?? "unknown"}`,
            }));
    return [...botMatches, ...projectMatches];
  }, [bots, mentionPickerKind, mentionQuery, projects]);

  const insertMentionToken = (token: string) => {
    if (mentionQuery !== null) {
      onComposerTextChange(composerText.replace(/@[A-Za-z0-9._-]*$/, `${token} `));
    } else {
      onComposerTextChange(
        `${composerText}${composerText && !composerText.endsWith(" ") ? " " : ""}${token} `,
      );
    }
    setMentionPickerKind(null);
  };

  const sendMessage = async (
    content: string,
    forceFanout = false,
    explicitModel?: { readonly instanceId: PickerInstanceId; readonly model: string },
  ) => {
    const trimmed = content.trim();
    if (!trimmed || sending) return;

    if (
      !explicitModel &&
      !resolvedChatModel.hasValidModel &&
      resolvedChatModel.source !== "override"
    ) {
      setPendingSend({ content: trimmed, forceFanout });
      const fallback = providerEntries[0] ?? null;
      setDialogSelection(
        effectiveInstanceId && effectiveModel
          ? { instanceId: effectiveInstanceId, model: effectiveModel }
          : fallback
            ? { instanceId: fallback.instanceId, model: fallback.models[0]?.slug ?? "" }
            : null,
      );
      return;
    }

    sendingRef.current = true;
    setSending(true);
    setError(null);
    setMentionPickerKind(null);
    shouldStickToBottomRef.current = true;

    const sendEntry = explicitModel
      ? (providerEntries.find((entry) => entry.instanceId === explicitModel.instanceId) ??
        activeEntry)
      : activeEntry;
    const sendProvider = explicitModel
      ? toBotvisProviderId(sendEntry, effectiveProvider)
      : effectiveProvider;
    const sendInstanceId = explicitModel ? explicitModel.instanceId : effectiveInstanceId;
    const sendModel = explicitModel ? explicitModel.model : effectiveModel;

    const {
      userId: optimisticUserId,
      assistantId: optimisticAssistantId,
      messages: optimisticMessages,
    } = buildOptimisticTurnMessages({
      conversationId: effectiveConversationId,
      botId: activeBot.id,
      content: trimmed,
      provider: sendProvider,
      model: sendModel,
    });
    setTimeline((prev) => [...prev, ...optimisticMessages]);
    onComposerTextChange("");

    try {
      let conversationId = effectiveConversationId;
      if (!conversationId) {
        const created = await api.createConversation({
          title: trimmed.slice(0, 48),
          botId: activeBot.id,
          scope: "bot",
        });
        conversationId = created.id;
        setRuntimeModeByConversation((prev) => ({
          ...prev,
          [created.id]: compatibleRuntimeMode,
        }));
        onConversationCreated(created);
        onSelectConversation(created.id);
      }

      const normalizedModelOptions =
        modelOptions && modelOptions.length > 0
          ? modelOptions.map((opt) => ({ id: opt.id, value: opt.value }))
          : undefined;

      const executorSpec = {
        ...(sendProvider ? { provider: sendProvider } : {}),
        ...(sendInstanceId ? { instanceId: String(sendInstanceId) } : {}),
        ...(sendModel ? { model: sendModel } : {}),
        ...(normalizedModelOptions ? { modelOptions: normalizedModelOptions } : {}),
        runtimeMode: compatibleRuntimeMode,
      };

      const result = await api.sendConversationMessage(conversationId, {
        content: trimmed,
        targetBotId: activeBot.id,
        ...(forceFanout ? { forceFanout: true } : {}),
        ...(executorSpec ? { executorSpec } : {}),
      });

      if (result.timeline && result.timeline.length > 0) {
        setTimeline(result.timeline);
      } else {
        const appended = [
          result.message,
          ...(result.reply ? [result.reply] : []),
          ...(result.replies ?? []),
        ];
        setTimeline((prev) => [
          ...prev.filter(
            (item) => item.id !== optimisticUserId && item.id !== optimisticAssistantId,
          ),
          ...appended,
        ]);
      }

      if (result.autoRecordedMemories && result.autoRecordedMemories.length > 0) {
        setAutoRecordedMemories(result.autoRecordedMemories);
      }
      if (result.memoryProposals && result.memoryProposals.length > 0) {
        setPendingProposals((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          return [...result.memoryProposals!.filter((p) => !existingIds.has(p.id)), ...prev];
        });
      }
      if (result.conflicts && result.conflicts.length > 0) {
        setLiveConflicts(result.conflicts.filter((c) => c.status === "pending"));
      }
      bumpBotvisEventVersion();
    } catch (err) {
      setTimeline((prev) =>
        prev.filter((item) => item.id !== optimisticUserId && item.id !== optimisticAssistantId),
      );
      setError(err instanceof Error ? err.message : t("Failed to send message", "发送消息失败"));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleDispatchAllManaged = async () => {
    const prompt =
      composerText.trim() ||
      t(
        "Inspect all managed projects for status, build health, and open issues, then summarize findings.",
        "检查你管辖的全部项目的状态、构建健康与潜在问题，并汇总结果。",
      );
    await sendMessage(prompt, true);
  };

  const handleConfirmRoute = async (taskId: string, projectId: string) => {
    setBusyCardId(`route:${taskId}:${projectId}`);
    setError(null);
    try {
      await api.routeTask(taskId, { projectId, botId: activeBot.id, confirmed: true });
      setExpandedRouteEntryId(null);
      bumpBotvisEventVersion();
      await loadChatState();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to confirm route", "确认路由失败"));
    } finally {
      setBusyCardId(null);
    }
  };

  const handleInlineApproval = async (approvalId: string, decision: "approved" | "rejected") => {
    setBusyCardId(`approval:${approvalId}`);
    setError(null);
    try {
      await api.decideApproval(approvalId, { decision });
      bumpBotvisEventVersion();
      await onRefreshHub();
      await loadChatState();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to update approval", "审批处理失败"));
    } finally {
      setBusyCardId(null);
    }
  };

  const handleResolveProposal = async (
    proposal: MemoryProposal,
    decision: "accept" | "reject" | "edit",
  ) => {
    setBusyCardId(`proposal:${proposal.id}`);
    setError(null);
    try {
      await api.resolveBotMemoryProposal(activeBot.id, proposal.id, {
        decision,
        ...(decision === "edit"
          ? {
              editedContent: proposalDraftContent.trim() || proposal.proposedContent,
              editedSkillName: proposalDraftSkillName.trim() || undefined,
            }
          : {}),
      });
      setEditingProposalId(null);
      setPendingProposals((prev) => prev.filter((item) => item.id !== proposal.id));
      bumpBotvisEventVersion();
      await loadChatState();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t("Failed to resolve memory proposal", "记忆提案处理失败"),
      );
    } finally {
      setBusyCardId(null);
    }
  };

  const handleResolveConflict = async (
    conflict: ContextConflict,
    choice: ConflictResolutionChoice,
  ) => {
    setBusyCardId(`conflict:${conflict.id}`);
    setError(null);
    try {
      await api.resolveBotConflict(activeBot.id, {
        choice,
        memoryId: conflict.memoryId,
        skillId: conflict.skillId,
        conversationId: effectiveConversationId,
        note: conflict.topic,
      });
      setLiveConflicts((prev) => prev.filter((item) => item.id !== conflict.id));
      bumpBotvisEventVersion();
      await loadChatState();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to resolve conflict", "冲突决策失败"),
      );
    } finally {
      setBusyCardId(null);
    }
  };

  const handleUndoAutoMemory = async (memoryId: string) => {
    setBusyCardId(`undo-mem:${memoryId}`);
    setError(null);
    try {
      await api.deleteBotMemory(activeBot.id, memoryId);
      setAutoRecordedMemories((prev) => prev.filter((m) => m.id !== memoryId));
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to undo memory", "撤销记忆失败"));
    } finally {
      setBusyCardId(null);
    }
  };

  const handleCancelMessage = async (messageId: string) => {
    if (!effectiveConversationId) return;
    setBusyCardId(`cancel-msg:${messageId}`);
    setError(null);
    try {
      const res = await api.cancelConversationMessage(effectiveConversationId, messageId);
      setTimeline(res.timeline);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to stop response", "停止生成失败"));
    } finally {
      setBusyCardId(null);
    }
  };

  const handleRetryMessage = async (messageId: string) => {
    if (!effectiveConversationId) return;
    setBusyCardId(`retry-msg:${messageId}`);
    setError(null);
    try {
      const res = await api.retryConversationMessage(effectiveConversationId, messageId);
      setTimeline(res.timeline);
      bumpBotvisEventVersion();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Failed to retry response", "重试失败"));
    } finally {
      setBusyCardId(null);
    }
  };

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const tasksById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const approvalsById = useMemo(
    () => new Map(approvals.map((approval) => [approval.id, approval])),
    [approvals],
  );
  const pendingProposalIdsInTimeline = useMemo(() => {
    const ids = new Set<string>();
    for (const msg of timeline) {
      if (msg.kind === "memory_proposal") {
        const inline = extractInlineProposal(msg.metadata);
        if (inline) ids.add(inline.id);
      }
    }
    return ids;
  }, [timeline]);

  const unrenderedPendingProposals = useMemo(
    () =>
      pendingProposals.filter(
        (p) =>
          p.status === "pending" &&
          !pendingProposalIdsInTimeline.has(p.id) &&
          (!p.conversationId || p.conversationId === effectiveConversationId),
      ),
    [effectiveConversationId, pendingProposalIdsInTimeline, pendingProposals],
  );

  const activeProjectActionModal = useMemo(() => {
    if (forcedProjectActionMessageId) {
      const entry = timeline.find((item) => item.id === forcedProjectActionMessageId);
      const proposal = entry ? extractMessageProjectAction(entry.metadata) : null;
      if (entry && proposal && proposal.status === "pending") {
        return { entry, proposal };
      }
    }
    const latest = timeline[timeline.length - 1];
    if (!latest || latest.senderType === "user") return null;
    const status = typeof latest.metadata?.status === "string" ? latest.metadata.status : null;
    if (status === "pending" || status === "streaming") return null;
    const proposal = extractMessageProjectAction(latest.metadata);
    if (!proposal || proposal.status !== "pending") return null;
    if (dismissedProjectActionIds[latest.id]) return null;
    return { entry: latest, proposal };
  }, [dismissedProjectActionIds, forcedProjectActionMessageId, timeline]);

  const handleResolveProjectAction = useCallback(
    async (
      messageId: string,
      decision: "confirm" | "cancel",
      projectIds?: ReadonlyArray<string>,
      executionMode?: BotProjectExecutionMode,
    ) => {
      if (!effectiveConversationId) return;
      setBusyCardId(`project-action:${messageId}`);
      setError(null);
      try {
        const resolved = await api.resolveProjectAction(effectiveConversationId, messageId, {
          decision,
          projectIds,
          executionMode,
        });
        if (resolved.targetConversation) {
          onConversationCreated(resolved.targetConversation);
        }
        setForcedProjectActionMessageId(null);
        setDismissedProjectActionIds((prev) => ({ ...prev, [messageId]: true }));
        bumpBotvisEventVersion();
        await loadChatState();
        onRefreshHub();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyCardId(null);
      }
    },
    [api, effectiveConversationId, loadChatState, onConversationCreated, onRefreshHub],
  );

  const handleOpenTaskSession = useCallback(
    (target: TaskSessionTarget) => {
      if (target.kind === "conversation") {
        onSelectConversation(target.conversationId);
        return;
      }
      const envId = primaryEnvironment?.environmentId;
      if (!envId) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: envId, threadId: target.threadId },
      });
    },
    [navigate, onSelectConversation, primaryEnvironment?.environmentId],
  );

  const botConversationIds = useMemo(
    () => new Set(botConversations.map((c) => c.id)),
    [botConversations],
  );

  const botAssociatedTasks = useMemo(
    () =>
      tasks.filter(
        (task) =>
          task.assignedBotId === activeBot.id ||
          (task.sourceConversationId !== null &&
            task.sourceConversationId !== undefined &&
            botConversationIds.has(task.sourceConversationId)),
      ),
    [activeBot.id, botConversationIds, tasks],
  );

  const pendingProjectActionCount = useMemo(
    () =>
      timeline.reduce((count, item) => {
        if (item.senderType === "user") return count;
        const proposal = extractMessageProjectAction(item.metadata);
        return proposal && proposal.status === "pending" ? count + 1 : count;
      }, 0),
    [timeline],
  );

  const renderProposalCard = (proposal: MemoryProposal) => {
    const actionPair = BOTVIS_V02_LABELS.proposalActions[proposal.action];
    const actionLabel = actionPair ? t(actionPair[0], actionPair[1]) : proposal.action;
    const busy = busyCardId === `proposal:${proposal.id}`;
    const isEditing = editingProposalId === proposal.id;
    const resolved = proposal.status !== "pending";
    const isGlobalProposal = proposal.targetScope === "global";

    return (
      <div
        key={proposal.id}
        className={
          isGlobalProposal
            ? "mt-3 space-y-2.5 rounded-lg border border-warning/40 bg-warning/8 p-3.5 text-xs"
            : "mt-3 space-y-2.5 rounded-lg border border-border bg-card p-3.5 text-xs"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {isGlobalProposal ? (
              <GlobeIcon className="size-3.5 text-warning-foreground" />
            ) : (
              <BrainIcon className="size-3.5 text-muted-foreground" />
            )}
            <span className="font-semibold text-foreground">
              {isGlobalProposal
                ? t(
                    "Global Shared Memory Proposal: Visible to all Bots after confirmation",
                    "全局共享记忆提案: 确认后所有 Bot 均可读取",
                  )
                : actionLabel}
            </span>
            {isGlobalProposal ? (
              <Badge size="sm" variant="warning">
                {t("Global Shared", "全局共享")}
              </Badge>
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground">
                {proposal.targetScope}
                {proposal.proposedSkillName ? ` · ${proposal.proposedSkillName}` : ""}
              </span>
            )}
          </div>
          <Badge size="sm" variant={resolved ? "success" : "secondary"}>
            {proposal.status}
          </Badge>
        </div>

        {proposal.reason ? <p className="text-muted-foreground">{proposal.reason}</p> : null}

        {isEditing ? (
          <div className="space-y-2">
            {proposal.action === "promote_to_skill" ? (
              <Input
                size="sm"
                value={proposalDraftSkillName}
                onChange={(e) => setProposalDraftSkillName(e.target.value)}
                placeholder={t("Skill name", "Skill 名称")}
              />
            ) : null}
            <Textarea
              rows={3}
              value={proposalDraftContent}
              onChange={(e) => setProposalDraftContent(e.target.value)}
            />
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                disabled={busy}
                onClick={() => void handleResolveProposal(proposal, "edit")}
              >
                <CheckIcon className="size-3" />
                {t("Save & Apply", "保存并应用")}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setEditingProposalId(null)}>
                {t("Cancel", "取消")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="rounded-md border border-border bg-background px-3 py-2 whitespace-pre-wrap text-foreground">
              {proposal.proposedContent}
            </div>
            {!resolved ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleResolveProposal(proposal, "accept")}
                >
                  <CheckIcon className="size-3" />
                  {t("Accept", "确认")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setEditingProposalId(proposal.id);
                    setProposalDraftContent(proposal.proposedContent);
                    setProposalDraftSkillName(proposal.proposedSkillName ?? "");
                  }}
                >
                  <Edit3Icon className="size-3" />
                  {t("Edit", "编辑")}
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busy}
                  onClick={() => void handleResolveProposal(proposal, "reject")}
                >
                  <XIcon className="size-3" />
                  {t("Reject", "拒绝")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  };

  const renderConflictCard = (conflict: ContextConflict) => {
    const busy = busyCardId === `conflict:${conflict.id}`;
    const resolved = conflict.status === "resolved";
    return (
      <div
        key={conflict.id}
        className="mt-3 space-y-2.5 rounded-lg border border-border border-l-2 border-l-primary bg-card p-3.5 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <AlertTriangleIcon className="size-3.5 text-primary" />
            <span className="font-semibold text-foreground">
              {t("Memory vs Skill Conflict", "记忆与 Skill 冲突决策")}: {conflict.topic}
            </span>
          </div>
          <span className="font-mono text-[11px] font-medium text-primary">
            {conflict.blocking
              ? t("High Risk (Blocking)", "高风险阻塞")
              : t("Soft Conflict", "软冲突")}
          </span>
        </div>

        {conflict.summary ? <p className="text-muted-foreground">{conflict.summary}</p> : null}

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="space-y-1 rounded-md border border-border bg-background p-2.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-foreground">
              <span>{t("Bot Memory", "Bot 记忆")}</span>
              {conflict.memoryUpdatedAt ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {formatShortTimestamp(conflict.memoryUpdatedAt)}
                </span>
              ) : null}
            </div>
            <p className="whitespace-pre-wrap text-foreground">{conflict.memoryContent ?? "-"}</p>
          </div>

          <div className="space-y-1 rounded-md border border-border bg-background p-2.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-foreground">
              <span>
                {t("Skill", "Skill")}: {conflict.skillName ?? "-"}
              </span>
              {conflict.skillUpdatedAt ? (
                <span className="font-mono tabular-nums text-muted-foreground">
                  {formatShortTimestamp(conflict.skillUpdatedAt)}
                </span>
              ) : null}
            </div>
            <p className="whitespace-pre-wrap text-foreground">{conflict.skillExcerpt ?? "-"}</p>
          </div>
        </div>

        {!resolved ? (
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                "prefer_memory_update_skill",
                "prefer_skill_update_memory",
                "keep_both_once",
              ] as const
            ).map((choice) => {
              const pair = BOTVIS_V02_LABELS.conflictChoices[choice];
              return (
                <Button
                  key={choice}
                  size="xs"
                  variant={choice === "keep_both_once" ? "outline" : "default"}
                  disabled={busy}
                  onClick={() => void handleResolveConflict(conflict, choice)}
                >
                  {t(pair[0], pair[1])}
                </Button>
              );
            })}
          </div>
        ) : (
          <div className="font-mono text-[11px] text-muted-foreground">
            {t("Resolved:", "已决策:")} {conflict.resolution ?? "resolved"}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 bg-background">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {error ? (
        <div className="mx-auto mt-3 w-full max-w-3xl px-5">
          <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
            {error}
          </div>
        </div>
      ) : null}

      {/* Uncluttered Conversation Timeline */}
      <div
        ref={timelineScrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          shouldStickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 96;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-52 scrollbar-gutter-both"
      >
        <div className="mx-auto w-full max-w-3xl space-y-6">
          {timeline.length === 0 ? (
            <div className="mx-auto flex min-h-[38vh] max-w-md flex-col items-center justify-center gap-3.5 py-12 text-center">
              <div className="flex size-10 items-center justify-center rounded-lg border border-border bg-card text-sm font-semibold text-foreground">
                {activeBot.name.slice(0, 1).toUpperCase()}
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-foreground">
                  {t(`Chat directly with ${activeBot.name}`, `直接与 ${activeBot.name} 对话`)}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(BOTVIS_V02_LABELS.hub.unboundHint[0], BOTVIS_V02_LABELS.hub.unboundHint[1])}
                </p>
              </div>
            </div>
          ) : (
            timeline.map((entry, entryIndex) => {
              const meta = entry.metadata;
              const isUser = entry.senderType === "user";
              const isLastEntry = entryIndex === timeline.length - 1;
              const choiceCard = !isUser && isLastEntry ? extractMessageChoiceCard(meta) : null;
              const projectAction = !isUser ? extractMessageProjectAction(meta) : null;
              const senderBot = !isUser
                ? (botsById.get(entry.senderId) ??
                  (entry.senderId === activeBot.id || entry.senderId === activeBot.name
                    ? activeBot
                    : undefined))
                : undefined;
              const authorName = isUser ? t("You", "你") : (senderBot?.name ?? entry.senderId);
              const messageModelLabel = isUser
                ? null
                : resolveMessageModelLabel(meta, providerEntries, senderBot);
              const authorMeta = isUser
                ? null
                : [senderBot?.customRoleLabel ?? senderBot?.role ?? null, messageModelLabel]
                    .filter(Boolean)
                    .join(" · ");
              const messageStatus = typeof meta?.status === "string" ? meta.status : null;
              const isPendingOrStreaming =
                !isUser && (messageStatus === "pending" || messageStatus === "streaming");
              const isFailed = !isUser && messageStatus === "failed";
              const isCancelled = !isUser && messageStatus === "cancelled";
              const messageErrorCode = typeof meta?.error === "string" ? meta.error : null;
              const messageText = entry.content ?? entry.contentRef ?? "";
              const messageProcess = !isUser ? extractBotChatProcess(meta) : null;
              const isChinese = t("en", "zh") === "zh";
              const waitingLabel =
                meta?.kind === "bot_onboarding"
                  ? t("Tailoring role suggestions...", "正在为你生成职责建议...")
                  : t("Waiting for response...", "正在思考回复...");
              const isCancellingThis = busyCardId === `cancel-msg:${entry.id}`;
              const isRetryingThis = busyCardId === `retry-msg:${entry.id}`;
              const failureNoticeText =
                messageErrorCode === "interrupted_by_restart"
                  ? t(
                      "Generation was interrupted by a server restart. Click Retry to run again.",
                      "服务重启导致回复中断，点击重试可重新生成。",
                    )
                  : messageErrorCode === "timeout"
                    ? t(
                        "Response timed out while waiting for the model. Click Retry to try again.",
                        "等待模型响应超时，点击重试可重新生成。",
                      )
                    : messageErrorCode === "cancelled_by_user"
                      ? t("Generation stopped.", "已停止生成。")
                      : messageText || t("Failed to generate a response.", "生成回复失败。");

              const linkedTask = entry.taskId ? tasksById.get(entry.taskId) : undefined;
              const linkedApproval = entry.approvalId
                ? approvalsById.get(entry.approvalId)
                : undefined;
              const routeCandidates = extractRouteCandidates(meta);
              const inlineProposal =
                entry.kind === "memory_proposal" ? extractInlineProposal(meta) : null;
              const inlineConflict =
                entry.kind === "conflict_resolution" ? extractInlineConflict(meta) : null;
              const assembledContext = !isUser ? extractAssembledContextSummary(meta) : null;
              const isContextExpanded = expandedContextEntryId === entry.id;
              const projectIdFromMeta = typeof meta?.projectId === "string" ? meta.projectId : null;
              const linkedProject = projectIdFromMeta
                ? projectsById.get(projectIdFromMeta)
                : undefined;

              const chosenProjectId = selectedRouteCandidateByEntry[entry.id];
              const primaryCandidate =
                routeCandidates.find((c) => c.project.id === chosenProjectId) ??
                routeCandidates[0] ??
                null;
              const routeTaskId = entry.taskId ?? String(meta?.taskId ?? "");
              const routeConfidencePct = primaryCandidate
                ? Math.max(0, Math.min(100, Math.round(primaryCandidate.confidence * 100)))
                : 0;
              const isRouteExpanded = expandedRouteEntryId === entry.id;

              if (isUser) {
                return (
                  <div
                    key={entry.id}
                    className="flex flex-col items-end gap-1"
                    data-botvis-message-role="user"
                  >
                    <div className="max-w-[80%] rounded-2xl rounded-tr-md bg-message px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap break-words text-message-foreground">
                      {messageText}
                    </div>
                    <span className="px-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {formatShortTimestamp(entry.createdAt)}
                    </span>
                  </div>
                );
              }

              return (
                <div
                  key={entry.id}
                  className="flex items-start gap-3"
                  data-botvis-message-role="assistant"
                >
                  <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                    <BotvisBotAvatar
                      avatar={senderBot?.avatar ?? activeBot.avatar}
                      botId={senderBot?.id ?? activeBot.id}
                      state={isPendingOrStreaming ? "working" : isFailed ? "failed" : "idle"}
                      size={28}
                      decorative
                    />
                  </div>

                  <div className="min-w-0 max-w-[85%] flex-1">
                    <div className="mb-1 flex flex-wrap items-baseline gap-2">
                      <span className="truncate text-[13px] font-semibold text-foreground">
                        {authorName}
                      </span>
                      {authorMeta ? (
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {authorMeta}
                        </span>
                      ) : null}
                      {entry.kind !== "text" ? (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {entry.kind}
                        </span>
                      ) : null}
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {formatShortTimestamp(entry.createdAt)}
                        {!isPendingOrStreaming && messageProcess?.durationMs !== undefined
                          ? ` · ${formatProcessDuration(messageProcess.durationMs)}`
                          : ""}
                      </span>
                    </div>

                    {isPendingOrStreaming || (messageProcess && messageProcess.steps.length > 0) ? (
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <BotChatProcessPanel
                            process={messageProcess}
                            isPendingOrStreaming={isPendingOrStreaming}
                            fallbackStartedAt={entry.createdAt}
                            waitingLabel={waitingLabel}
                            isChinese={isChinese}
                          />
                        </div>
                        {isPendingOrStreaming ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={isCancellingThis}
                            onClick={() => void handleCancelMessage(entry.id)}
                          >
                            <SquareIcon className="size-3" />
                            <span>
                              {isCancellingThis
                                ? t("Stopping...", "停止中...")
                                : t("Stop", "停止")}
                            </span>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}

                    {isFailed || isCancelled ? (
                      <div className="space-y-2">
                        {messageText &&
                        messageErrorCode !== "interrupted_by_restart" &&
                        messageErrorCode !== "timeout" &&
                        !isFailed ? (
                          <ChatMarkdown
                            text={messageText}
                            cwd={linkedProject?.realPath}
                            environmentId={primaryEnvironment?.environmentId}
                            isStreaming={false}
                            className="text-[13.5px] leading-relaxed"
                          />
                        ) : null}
                        <div
                          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                            isCancelled
                              ? "border-border bg-muted/40 text-muted-foreground"
                              : "border-destructive/30 bg-destructive/8 text-destructive-foreground"
                          }`}
                        >
                          <span className="whitespace-pre-wrap">{failureNoticeText}</span>
                          {meta?.kind !== "bot_onboarding" ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={isRetryingThis}
                              onClick={() => void handleRetryMessage(entry.id)}
                            >
                              <RotateCwIcon
                                className={`size-3 ${isRetryingThis ? "animate-spin" : ""}`}
                              />
                              <span>
                                {isRetryingThis
                                  ? t("Retrying...", "重试中...")
                                  : t("Retry", "重试")}
                              </span>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : messageText ? (
                      <div className="space-y-1.5">
                        <ChatMarkdown
                          text={messageText}
                          cwd={linkedProject?.realPath}
                          environmentId={primaryEnvironment?.environmentId}
                          isStreaming={isPendingOrStreaming}
                          className="text-[13.5px] leading-relaxed"
                        />
                        {isPendingOrStreaming ? (
                          <div className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Loader2Icon className="size-3 animate-spin" />
                            <span>{t("Generating...", "正在生成...")}</span>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Collapsible Assembled Memory & Ontology Context Pill */}
                    {assembledContext && !isPendingOrStreaming ? (
                      <div className="mt-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedContextEntryId((prev) =>
                              prev === entry.id ? null : entry.id,
                            )
                          }
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                        >
                          <NetworkIcon className="size-3" />
                          <span>
                            {t(
                              `Context: ${assembledContext.globalCount} global · ${assembledContext.projectCount} project · ${assembledContext.relatedProjectCount} related · ${assembledContext.ontologyCount} ontology`,
                              `引用上下文: ${assembledContext.globalCount} 全局 · ${assembledContext.projectCount} 项目 · ${assembledContext.relatedProjectCount} 关联项目 · ${assembledContext.ontologyCount} 本体节点`,
                            )}
                          </span>
                          {isContextExpanded ? (
                            <ChevronDownIcon className="size-3" />
                          ) : (
                            <ChevronRightIcon className="size-3" />
                          )}
                        </button>
                        {isContextExpanded ? (
                          <div className="mt-1.5 space-y-1.5 rounded-lg border border-border bg-card p-2.5 text-[11px] text-muted-foreground">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span>
                                {t(
                                  `Global shared: ${assembledContext.globalCount}, Project shared: ${assembledContext.projectCount}, Related projects: ${assembledContext.relatedProjectCount}, Ontology links: ${assembledContext.ontologyCount}`,
                                  `全局共享记忆: ${assembledContext.globalCount} 条，本项目共享记忆: ${assembledContext.projectCount} 条，关联项目记忆: ${assembledContext.relatedProjectCount} 条，知识本体节点: ${assembledContext.ontologyCount} 个`,
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  void navigate({ to: "/$", params: { _splat: "ontology" } });
                                }}
                                className="cursor-pointer font-medium text-foreground hover:underline"
                              >
                                {t("Open Ontology", "查看知识图谱")}
                              </button>
                            </div>
                            {assembledContext.highlights.length > 0 ? (
                              <ul className="list-disc space-y-0.5 pl-4 text-foreground">
                                {assembledContext.highlights.map((item) => (
                                  <li key={`${entry.id}:${item}`}>{item}</li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Interactive Single/Multi-Select Choice Card */}
                    {choiceCard && !isPendingOrStreaming ? (
                      <BotChoiceCardView
                        card={choiceCard}
                        disabled={sending}
                        onSubmit={(formattedReply) => {
                          void sendMessage(formattedReply, false);
                        }}
                      />
                    ) : null}

                    {/* AI-Proposed Project Operation Confirmation Card */}
                    {projectAction && !isPendingOrStreaming ? (
                      <BotProjectActionInlineCard
                        proposal={projectAction}
                        projectsById={projectsById}
                        busy={busyCardId === `project-action:${entry.id}`}
                        onOpenDialog={() => setForcedProjectActionMessageId(entry.id)}
                        onCancel={() => void handleResolveProjectAction(entry.id, "cancel")}
                        onOpenTask={(taskId) => openBotvisTaskDrawer(taskId)}
                      />
                    ) : null}

                    {/* Inline Memory Proposal Card */}
                    {inlineProposal ? renderProposalCard(inlineProposal) : null}

                    {/* Inline Memory vs Skill Conflict Resolution Card */}
                    {inlineConflict ? renderConflictCard(inlineConflict) : null}

                    {/* Refined Inline Route Confirmation Card */}
                    {entry.kind === "route_confirmation" && primaryCandidate ? (
                      <div className="mt-3 space-y-2.5 rounded-lg border border-border bg-card p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                            <span className="inline-block size-1.5 shrink-0 rounded-full bg-primary" />
                            <span>
                              {t(
                                "Route Confirmation · Target Project",
                                "路由确认 · 目标项目与执行器",
                              )}
                            </span>
                          </div>
                          <span className="font-mono text-xs font-medium tabular-nums text-muted-foreground">
                            {t(`${routeConfidencePct}% match`, `${routeConfidencePct}% 匹配`)}
                          </span>
                        </div>

                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {t("Dispatch to ", "将任务分派至 ")}
                          <code className="font-mono text-[11.5px] text-foreground">
                            {activeBot.name}
                          </code>
                          {t(" targeting ", "，工作区锁定 ")}
                          <code className="font-mono text-[11.5px] text-foreground">
                            {primaryCandidate.project.name}
                          </code>
                          {primaryCandidate.reasons.length > 0
                            ? ` (${primaryCandidate.reasons.join(" · ")})`
                            : ""}
                        </p>

                        <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full bg-foreground transition-all"
                            style={{ width: `${routeConfidencePct}%` }}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <div className="flex items-center gap-2">
                            <Button
                              size="xs"
                              disabled={
                                busyCardId ===
                                  `route:${routeTaskId}:${primaryCandidate.project.id}` ||
                                !routeTaskId
                              }
                              onClick={() =>
                                void handleConfirmRoute(routeTaskId, primaryCandidate.project.id)
                              }
                            >
                              {busyCardId === `route:${routeTaskId}:${primaryCandidate.project.id}`
                                ? t("Routing...", "分派中...")
                                : t("Confirm Dispatch", "确认分派")}
                            </Button>
                            {routeCandidates.length > 1 ? (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  setExpandedRouteEntryId((prev) =>
                                    prev === entry.id ? null : entry.id,
                                  )
                                }
                              >
                                {isRouteExpanded
                                  ? t("Hide Candidates", "收起候选")
                                  : t("Switch Project", "切换项目")}
                              </Button>
                            ) : null}
                          </div>
                          <span className="truncate font-mono text-[11px] text-muted-foreground">
                            {primaryCandidate.project.kind} · {primaryCandidate.project.id}
                          </span>
                        </div>

                        {isRouteExpanded && routeCandidates.length > 1 ? (
                          <div className="divide-y divide-border border-t border-border pt-2">
                            {routeCandidates.map((candidate) => {
                              const pct = Math.max(
                                0,
                                Math.min(100, Math.round(candidate.confidence * 100)),
                              );
                              const isPicked = candidate.project.id === primaryCandidate.project.id;
                              return (
                                <button
                                  key={candidate.project.id}
                                  type="button"
                                  onClick={() =>
                                    setSelectedRouteCandidateByEntry((prev) => ({
                                      ...prev,
                                      [entry.id]: candidate.project.id,
                                    }))
                                  }
                                  className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/50 ${
                                    isPicked ? "bg-accent/40 font-medium text-foreground" : ""
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-mono text-foreground">
                                      {candidate.project.name}
                                    </div>
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {candidate.reasons.join(" · ") || candidate.project.realPath}
                                    </div>
                                  </div>
                                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                    {pct}%
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Inline Task Card (hidden when already inside the task's execution conversation) */}
                    {(entry.kind === "task_card" || linkedTask) && entry.taskId
                      ? (() => {
                          const entryConvId =
                            typeof entry.metadata?.targetConversationId === "string" &&
                            entry.metadata.targetConversationId.trim().length > 0
                              ? entry.metadata.targetConversationId.trim()
                              : null;
                          const directSession: TaskSessionTarget | null =
                            extractTaskSessionTarget(linkedTask) ??
                            (entryConvId
                              ? { kind: "conversation", conversationId: entryConvId }
                              : null);
                          if (
                            directSession?.kind === "conversation" &&
                            directSession.conversationId === entry.conversationId
                          ) {
                            return null;
                          }
                          const childTasksForCard = linkedTask
                            ? botAssociatedTasks.filter((t) => t.parentTaskId === linkedTask.id)
                            : [];
                          return (
                            <div className="mt-3 space-y-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <ListTodoIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="truncate font-medium text-foreground">
                                    {linkedTask?.title ??
                                      t(`Task ${entry.taskId}`, `任务 ${entry.taskId}`)}
                                  </span>
                                  {linkedTask ? (
                                    <TaskStatusBadge status={linkedTask.status} />
                                  ) : null}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {directSession ? (
                                    <Button
                                      size="xs"
                                      variant="default"
                                      onClick={() => handleOpenTaskSession(directSession)}
                                    >
                                      <ExternalLinkIcon className="size-3" />
                                      {t("Open Session", "进入会话")}
                                    </Button>
                                  ) : null}
                                  <Button
                                    size="xs"
                                    variant="outline"
                                    onClick={() => openBotvisTaskDrawer(entry.taskId!)}
                                  >
                                    {t("Details", "查看详情")}
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() =>
                                      openBotvisHandoffModal({
                                        taskId: entry.taskId!,
                                        sourceRunId: entry.runId,
                                        conversationId: entry.conversationId,
                                        defaultGoal: linkedTask?.title,
                                      })
                                    }
                                  >
                                    <ArrowLeftRightIcon className="size-3" />
                                    {t("Hand off", "交接")}
                                  </Button>
                                </div>
                              </div>
                              {childTasksForCard.length > 0 ? (
                                <div className="space-y-1 border-t border-border/60 pt-1.5">
                                  {childTasksForCard.map((child) => {
                                    const childSession = extractTaskSessionTarget(child);
                                    const childProjName = child.primaryProjectId
                                      ? projectsById.get(child.primaryProjectId)?.name
                                      : null;
                                    return (
                                      <div
                                        key={child.id}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-2 py-1"
                                      >
                                        <div className="flex min-w-0 items-center gap-2">
                                          <TaskStatusBadge status={child.status} />
                                          <span className="truncate font-mono text-[11px] text-foreground">
                                            {childProjName ?? child.title}
                                          </span>
                                        </div>
                                        {childSession ? (
                                          <Button
                                            size="xs"
                                            variant="ghost"
                                            onClick={() => handleOpenTaskSession(childSession)}
                                          >
                                            <ExternalLinkIcon className="size-3" />
                                            {t("Open Session", "进入会话")}
                                          </Button>
                                        ) : null}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                          );
                        })()
                      : null}

                    {/* Inline Project Card */}
                    {entry.kind === "project_card" && linkedProject ? (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="font-medium text-foreground">
                              {linkedProject.name}
                            </span>
                            <HealthStatusBadge status={linkedProject.healthStatus} />
                          </div>
                          <div className="truncate font-mono text-[11px] text-muted-foreground">
                            {linkedProject.realPath}
                          </div>
                        </div>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => setBotvisWorkspaceMode("projects")}
                        >
                          {t("All Projects", "全部项目")}
                        </Button>
                      </div>
                    ) : null}

                    {/* Inline Approval Card */}
                    {entry.kind === "approval_card" && (linkedApproval || entry.approvalId) ? (
                      <div className="mt-3 space-y-2 rounded-lg border border-border border-l-2 border-l-primary bg-card p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <ShieldCheckIcon className="size-3.5 text-primary" />
                            <span className="font-semibold text-foreground">
                              {linkedApproval?.action ??
                                String(meta?.action ?? t("Approval Required", "需要审批"))}
                            </span>
                            {linkedApproval ? (
                              <RiskLevelBadge level={linkedApproval.riskLevel} />
                            ) : null}
                          </div>
                          {linkedApproval ? (
                            <ApprovalStatusBadge status={linkedApproval.status} />
                          ) : null}
                        </div>
                        {linkedApproval?.summary ? (
                          <p className="text-muted-foreground">{linkedApproval.summary}</p>
                        ) : null}
                        {(!linkedApproval || linkedApproval.status === "pending") &&
                        entry.approvalId ? (
                          <div className="flex items-center gap-2">
                            <Button
                              size="xs"
                              disabled={busyCardId === `approval:${entry.approvalId}`}
                              onClick={() =>
                                void handleInlineApproval(entry.approvalId!, "approved")
                              }
                            >
                              <CheckIcon className="size-3" />
                              {t("Approve", "批准")}
                            </Button>
                            <Button
                              size="xs"
                              variant="destructive-outline"
                              disabled={busyCardId === `approval:${entry.approvalId}`}
                              onClick={() =>
                                void handleInlineApproval(entry.approvalId!, "rejected")
                              }
                            >
                              <XIcon className="size-3" />
                              {t("Reject", "拒绝")}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Handoff Event Marker */}
                    {entry.kind === "handoff_event" ? (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                        <div className="flex items-center gap-2">
                          <ArrowLeftRightIcon className="size-3.5 text-muted-foreground" />
                          <span className="font-medium text-foreground">
                            {t("Cross-Provider Handoff", "跨 Provider 交接")}
                          </span>
                          {entry.handoffId ? (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {entry.handoffId}
                            </span>
                          ) : null}
                        </div>
                        {entry.taskId ? (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => openBotvisTaskDrawer(entry.taskId!)}
                          >
                            {t("Inspect Context", "查看交接上下文")}
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}

          {/* Auto-Recorded Routine Memories */}
          {autoRecordedMemories.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <BrainIcon className="size-3.5 text-muted-foreground" />
                <span>
                  {t(
                    `Auto-remembered ${autoRecordedMemories.length} routine fact(s)`,
                    `已静默记住 ${autoRecordedMemories.length} 条常规事实`,
                  )}
                </span>
              </div>
              <div className="divide-y divide-border">
                {autoRecordedMemories.map((mem) => (
                  <div key={mem.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="truncate text-foreground">
                      {mem.summary || mem.content || mem.contentRef}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busyCardId === `undo-mem:${mem.id}`}
                      onClick={() => void handleUndoAutoMemory(mem.id)}
                    >
                      <Undo2Icon className="size-3" />
                      {t("Undo", "撤销")}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Unrendered Live Memory Proposals */}
          {unrenderedPendingProposals.map((proposal) => renderProposalCard(proposal))}

          {/* Live Unresolved Conflicts */}
          {liveConflicts.map((conflict) => renderConflictCard(conflict))}
        </div>
      </div>

      {/* Bottom Floating Composer + Floating Starter Prompts */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col items-center bg-gradient-to-t from-background via-background/95 to-transparent px-5 pt-10 pb-4">
        <div className="pointer-events-auto w-full max-w-3xl space-y-2.5">
          {timeline.length === 0 ? (
            <div className="flex flex-col items-start gap-1.5 px-1">
              <button
                type="button"
                className="cursor-pointer text-xs text-muted-foreground underline decoration-dashed underline-offset-4 transition-colors hover:text-foreground"
                onClick={() =>
                  onComposerTextChange(
                    t(
                      "Let's discuss a clean architecture convention and remember it as a Bot preference.",
                      "我们来讨论一套通用架构规范，并沉淀为你的 Bot 通用偏好记忆。",
                    ),
                  )
                }
              >
                {t("Unbound discussion", "纯独立讨论")}
              </button>
              <button
                type="button"
                disabled={sending}
                className="cursor-pointer text-xs text-muted-foreground underline decoration-dashed underline-offset-4 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                onClick={() => void handleDispatchAllManaged()}
              >
                {t("Scan all managed projects", "巡检全部管辖项目")}
              </button>
            </div>
          ) : null}

          <BotHostApprovalsPanel
            environmentId={primaryEnvironment?.environmentId ?? null}
            threadId={hostThreadId}
            t={t}
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage(composerText, false);
            }}
          >
            {mentionSuggestions.length > 0 ? (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-popover px-2.5 py-2 shadow-sm">
                <span className="px-1 font-mono text-[11px] text-muted-foreground">
                  {mentionPickerKind === "bot"
                    ? t("Bots:", "选择 Bot:")
                    : mentionPickerKind === "project"
                      ? t("Projects:", "选择项目:")
                      : t("Mentions:", "提及:")}
                </span>
                {mentionSuggestions.map((item) => (
                  <button
                    key={`${item.kind}:${item.id}`}
                    type="button"
                    onClick={() => insertMentionToken(item.token)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-xs text-foreground transition-colors hover:bg-accent"
                  >
                    <span className="font-mono text-[11px]">{item.token}</span>
                    <span className="text-[10px] text-muted-foreground">{item.detail}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="rounded-xl border border-border bg-popover px-3.5 pt-2.5 pb-2.5 shadow-lg transition-colors focus-within:border-ring">
              <Textarea
                unstyled
                rows={2}
                value={composerText}
                onChange={(e) => onComposerTextChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage(composerText, false);
                  }
                }}
                placeholder={t(
                  `Send instructions to ${activeBot.name}, type @ to mention a Bot or project...`,
                  `向 ${activeBot.name} 发送指令，输入 @ 指定 Bot 或项目...`,
                )}
              />

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMentionPickerKind((prev) => (prev === "bot" ? null : "bot"))}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      mentionPickerKind === "bot"
                        ? "border-ring bg-accent text-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    @Bot
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setMentionPickerKind((prev) => (prev === "project" ? null : "project"))
                    }
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      mentionPickerKind === "project"
                        ? "border-ring bg-accent text-foreground"
                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    @Project
                  </button>

                  {effectiveInstanceId ? (
                    <ComposerFooterModelPicker
                      environmentId={primaryEnvironment?.environmentId ?? null}
                      activeInstanceId={effectiveInstanceId}
                      model={effectiveModel}
                      lockedProvider={null}
                      instanceEntries={providerEntries}
                      modelOptionsByInstance={modelOptionsByInstance}
                      size="sm"
                      popupAlign="start"
                      disabled={sending}
                      triggerSuffix={effort.suffix}
                      triggerDetail={effort.detail}
                      effortColumn={<ComposerEffortColumn traits={traitsInput} />}
                      footer={
                        <ComposerPickerFooter
                          traits={traitsInput}
                          showPermissions
                          runtimeMode={compatibleRuntimeMode}
                          runtimeModeOptions={compatibleRuntimeModeOptions}
                          onRuntimeModeChange={handleRuntimeModeChange}
                        />
                      }
                      onInstanceModelChange={(instanceId, model) => {
                        setOverrideInstanceId(instanceId);
                        setOverrideModel(model);
                        setModelOptions([]);
                        recordLastSelectedAgentModel({ instanceId: String(instanceId), model });
                      }}
                      onOpenProviderSetup={(instanceId) => {
                        if (primaryEnvironment) {
                          void navigate({
                            to: "/settings/providers",
                            search: {
                              environmentId: primaryEnvironment.environmentId,
                              instanceId,
                            },
                          });
                        }
                      }}
                    />
                  ) : null}

                  <ComposerFooterModeControls
                    runtimeMode={compatibleRuntimeMode}
                    runtimeModeOptions={compatibleRuntimeModeOptions}
                    size="sm"
                    accessDisplay="label"
                    emphasized={compatibleRuntimeMode !== "full-access"}
                    onRuntimeModeChange={handleRuntimeModeChange}
                  />
                </div>

                <Button
                  type="submit"
                  size="icon-sm"
                  aria-label={sending ? t("Sending...", "发送中...") : t("Send", "发送")}
                  disabled={sending || !composerText.trim()}
                >
                  <ArrowUpIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          </form>
        </div>
      </div>
      </div>

      <BotTaskStatusBar
        botTasks={botAssociatedTasks}
        projectsById={projectsById}
        pendingProposalCount={pendingProjectActionCount}
        currentConversationId={effectiveConversationId}
        onOpenSession={handleOpenTaskSession}
        onOpenTaskDetail={(taskId) => openBotvisTaskDrawer(taskId)}
        onOpenAllTasks={() => setBotvisWorkspaceMode("tasks")}
      />

      {activeProjectActionModal ? (
        <BotProjectActionDialog
          key={activeProjectActionModal.entry.id}
          open
          botName={activeBot.name}
          proposal={activeProjectActionModal.proposal}
          projects={projects}
          submitting={busyCardId === `project-action:${activeProjectActionModal.entry.id}`}
          onOpenChange={(open) => {
            if (!open) {
              setForcedProjectActionMessageId(null);
              setDismissedProjectActionIds((prev) => ({
                ...prev,
                [activeProjectActionModal.entry.id]: true,
              }));
            }
          }}
          onConfirm={(projectIds, executionMode) =>
            void handleResolveProjectAction(
              activeProjectActionModal.entry.id,
              "confirm",
              projectIds,
              executionMode,
            )
          }
          onCancelAction={() =>
            void handleResolveProjectAction(activeProjectActionModal.entry.id, "cancel")
          }
        />
      ) : null}

      <Dialog
        open={pendingSend !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSend(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Select a Model", "选择对话模型")}</DialogTitle>
            <DialogDescription>
              {providerEntries.length > 0
                ? t(
                    "No valid default agent or model with remaining quota is currently available. Please choose a model before starting this conversation.",
                    "当前没有可用的默认智能体或剩余额度，请先选择一个模型后再发起对话。",
                  )
                : t(
                    "No coding agent providers are configured yet. Connect an agent in Provider Settings first.",
                    "尚未配置任何可用的智能体（Provider），请先前往设置页配置或登录智能体。",
                  )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel className="space-y-4">
            {dialogSelection && providerEntries.length > 0 ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
                <span className="shrink-0 text-xs font-medium text-muted-foreground">
                  {t("Model", "智能体与模型")}
                </span>
                <div className="min-w-0">
                  <ProviderModelPicker
                    environmentId={primaryEnvironment?.environmentId ?? null}
                    activeInstanceId={dialogSelection.instanceId}
                    model={dialogSelection.model}
                    lockedProvider={null}
                    instanceEntries={providerEntries}
                    modelOptionsByInstance={getCustomModelOptionsByInstance(
                      primarySettings,
                      serverProviders,
                      dialogSelection.instanceId,
                      dialogSelection.model,
                    )}
                    popupAlign="end"
                    triggerAriaLabel={t("Select model for conversation", "选择对话模型")}
                    onInstanceModelChange={(instanceId, model) => {
                      setDialogSelection({ instanceId, model });
                    }}
                    onOpenProviderSetup={(instanceId) => {
                      setPendingSend(null);
                      if (primaryEnvironment) {
                        void navigate({
                          to: "/settings/providers",
                          search: {
                            environmentId: primaryEnvironment.environmentId,
                            instanceId,
                          },
                        });
                      }
                    }}
                  />
                </div>
              </div>
            ) : null}

            {primaryEnvironment ? (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setPendingSend(null);
                    void navigate({
                      to: "/settings/providers",
                      search: {
                        environmentId: primaryEnvironment.environmentId,
                      },
                    });
                  }}
                >
                  {t("Open Provider Settings", "前往智能体设置")}
                </Button>
              </div>
            ) : null}
          </DialogPanel>

          <DialogFooter>
            <div className="flex w-full items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPendingSend(null)}
              >
                {t("Cancel", "取消")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!dialogSelection || !dialogSelection.model.trim()}
                onClick={() => {
                  if (!pendingSend || !dialogSelection || !dialogSelection.model.trim()) return;
                  const chosen = dialogSelection;
                  const next = pendingSend;
                  setOverrideInstanceId(chosen.instanceId);
                  setOverrideModel(chosen.model);
                  setModelOptions([]);
                  recordLastSelectedAgentModel({
                    instanceId: String(chosen.instanceId),
                    model: chosen.model,
                  });
                  setPendingSend(null);
                  void sendMessage(next.content, next.forceFanout, chosen);
                }}
              >
                {t("Confirm & Send", "确认并发送")}
              </Button>
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
