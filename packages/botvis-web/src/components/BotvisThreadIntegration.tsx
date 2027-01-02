import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { createIdleThreadPool } from "@t3tools/client-runtime/state/threads";
import { useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  NetworkIcon,
  RotateCcwIcon,
  SendIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import type {
  BotProjectExecutionMode,
  Conversation,
  MemoryProposal,
  ProjectInstance,
  QuickCommand,
  QuickCommandProposal,
  QuickCommandRun,
  Schedule,
  ScheduleOccurrence,
  SessionBackgroundRun,
  ThreadBotvisContextResponse,
  ThreadMemoryCitation,
} from "@botvis/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  getSilentScheduleConversationIds,
  getSilentScheduleOccurrenceIds,
  getSilentScheduleTaskIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import {
  describeAutoMemoryNotice,
  formatAutoMemoryHeadline,
  formatAutoMemoryScopeLabel,
  formatAutoMemoryUndoLabel,
  resolveMessageAutoMemories,
} from "@t3tools/shared/botvisAutoMemory";
import { AuthOrchestrationOperateScope, type EnvironmentId, ThreadId } from "@t3tools/contracts";

import { deriveThreadPendingBackgroundTasks } from "~/components/ChatView.logic";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import type {
  ExperimentalWebChatComposerAccessoryProps,
  ExperimentalWebChatMessageFooterProps,
  ExperimentalWebComposerRecipient,
  ExperimentalWebComposerRecipientContext,
} from "~/product/WebFeature";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useQuietThreadShells,
} from "~/state/entities";
import { createEnvironmentFetch } from "~/state/environmentFetch";
import { readPreparedConnection } from "~/state/session";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  pushSessionNavOrigin,
  type SessionNavEntry,
} from "~/state/sessionNavStack";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useUiStateStore } from "~/uiStateStore";

import {
  createBotvisApiClient,
  type BotRosterItem,
  type BotvisApiClient,
  type ResolveMemoryProposalRequest,
  type ResolveQuickCommandProposalInput,
} from "../api.ts";
import {
  bumpBotvisEventVersion,
  getBotvisRefreshVersion,
  matchesBotvisRefreshFilter,
  readWorkspaceBots,
  readWorkspaceProjects,
  readWorkspaceSchedules,
  readBotProjects,
  readBotSchedules,
  getBotvisStoreSnapshot,
  openBotvisHostScheduleDrawer,
  openBotvisQuickCommandLogDrawer,
  openBotvisScheduleDrawer,
  openBotvisSessionBackgroundLogDrawer,
  openBotvisTaskDrawer,
  retainBotvisEventStream,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  startBotvisNewChatWithPromptDraft,
  subscribeBotvisRefresh,
  subscribeBotvisStore,
  syncBotvisBots,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { isPendingInboxProposal } from "../contracts.ts";
import {
  BOTVIS_V02_LABELS,
  normalizeBotvisLocale,
  useBotvisLocale,
  useBotvisText,
  type BotvisLocale,
} from "../i18n.ts";
import {
  filterHostScheduledTasksForBot,
  type HostScheduledTaskLike,
} from "../scheduledTasksAdapter.ts";
import { abandonTask, dismissTasksAttention } from "../taskActions.ts";
import { BotChoiceCardView, extractMessageChoiceCard } from "./BotChoiceCard.tsx";
import { BotFormCardView } from "./BotFormCard.tsx";
import { extractMessageFormCard, formatMcpFormSubmissionForChat } from "./BotFormCard.logic.ts";
import {
  BotSystemReleaseCardView,
  extractMessageSystemReleaseCard,
} from "./BotSystemReleaseCard.tsx";
import { resolveActiveConversationForBot } from "./botLiveStatus.logic.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { BotvisProjectIcon, type BotvisProjectIconTarget } from "./BotvisProjectIdentity.tsx";
import {
  BotProjectActionDialog,
  BotProjectActionInlineCard,
  extractMessageProjectAction,
} from "./BotProjectActionDialog.tsx";
import { filterVisibleBotTasks, resolveOpenSessionBotId } from "./BotTaskStatusBar.logic.ts";
import {
  collectBotConnectorSlots,
  EMPTY_BOT_CONNECTOR_RAIL_STATUS,
  fetchBotConnectorReadiness,
  type BotConnectorRailStatusSummary,
} from "./botConnectorReadiness.logic.ts";
import { BotvisDispatchedSessionsCard } from "./BotvisDispatchedSessionsCard.tsx";
import {
  buildCreatedThreadLinkedTasks,
  expandParallelDispatchedTasks,
} from "./BotvisDispatchedSessionsCard.logic.ts";
import {
  clearBotRightPanelBridgeState,
  makeBotRightPanelThreadKey,
  setBotRightPanelBridgeState,
  type BotRightPanelBridgeState,
} from "./botRightPanelBridge.ts";
import { MemoryProposalDialog } from "./MemoryProposalDialog.tsx";
import {
  clearRequestedMemoryProposalDialog,
  getMemoryProposalDialogSessionSnapshot,
  isAnomalyMemoryProposal,
  markMemoryProposalDismissedInSession,
  requestOpenMemoryProposalDialog,
  resolveMessageMemoryProposals,
  shouldUseGlobalProposalResolve,
  subscribeMemoryProposalDialogSession,
} from "./MemoryProposalDialog.logic.ts";
import { QuickCommandProposalCard } from "./QuickCommandProposalCard.tsx";
import { extractMessageQuickCommandProposal } from "./quickCommands.logic.ts";
import { proactiveChatDraft } from "@t3tools/shared/botvisProactive";
import { ProactiveBriefingCardView } from "./ProactiveBriefingCard.tsx";
import {
  extractProactiveBriefingCard,
  mergeProactiveBriefingCardWithLiveSuggestions,
  resolveProactiveEvidenceTarget,
} from "./ProactiveBriefingCard.logic.ts";
import { openBotvisBotSettings } from "../context/BotvisContext.tsx";
import {
  extractProviderSessionBackgroundTasks,
  mergeSessionBackgroundTasks,
  type SessionBackgroundTaskItem,
} from "./sessionBackgroundTasks.logic.ts";
import { TaskStatusBadge } from "./StatusBadges.tsx";
import { canRetryTask, retryTask } from "../taskActions.ts";
import {
  buildBotvisComposerRecipients,
  convertTasksToInboxTasks,
  findLegacyFooterMessage,
  findTurnEnrichmentForMessage,
  hasProjectThreadOverlayContent,
  resolveLinkedTasksForEnrichment,
  resolveTaskNavigationTarget,
  resolveTaskTargetDisplay,
  summarizeThreadOverlayContext,
  type PendingThreadProjectAction,
} from "./BotvisThreadIntegration.logic.ts";

const RECALL_REASONS = {
  ...BOTVIS_V02_LABELS.ontologyRelationTypes,
  always: BOTVIS_V02_LABELS.memoryRecall.always,
  text: ["Text match", "内容匹配"],
  topic: ["Topic", "主题"],
  anchor: ["Entity", "实体"],
} as const;

function MemoryCitationDetails({ citation }: { readonly citation: ThreadMemoryCitation }) {
  const t = useBotvisText();
  const reason = citation.recallReason?.trim() ?? "";
  const [key, ...rest] = reason.split(" → ");
  const target = rest.join(" → ");
  const pair =
    key && Object.hasOwn(RECALL_REASONS, key)
      ? RECALL_REASONS[key as keyof typeof RECALL_REASONS]
      : undefined;
  const details = [
    pair ? t(pair[0], pair[1]) + (target ? ` → ${target}` : "") : reason,
    ...(citation.topics ?? []).filter((topic) => key !== "topic" || target !== topic),
  ].filter(Boolean);
  return details.length ? (
    <span className="block break-words text-muted-foreground">{details.join(" · ")}</span>
  ) : null;
}

function getProposalScopeLabel(
  scope: MemoryProposal["targetScope"],
  t: (en: string, zh: string) => string,
): string {
  if (scope === "skill") {
    return t("Skill", "技能");
  }
  const entry = BOTVIS_V02_LABELS.memoryScopes[scope];
  return t(entry[0], entry[1]);
}

interface BotvisSharedSnapshot {
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly schedules: ReadonlyArray<Schedule>;
  readonly managedProjectIdsByBot: Readonly<Record<string, ReadonlySet<string>>>;
  readonly schedulesByBot: Readonly<Record<string, ReadonlyArray<Schedule>>>;
  readonly loaded: boolean;
  readonly syncedRefreshVersion: number;
}

const EMPTY_SNAPSHOT: BotvisSharedSnapshot = {
  bots: [],
  projects: [],
  schedules: [],
  managedProjectIdsByBot: {},
  schedulesByBot: {},
  loaded: false,
  syncedRefreshVersion: -1,
};

const sharedSnapshotByEnvKey = new Map<string, BotvisSharedSnapshot>();
const snapshotListeners = new Set<() => void>();
const inFlightSnapshotSyncByEnvKey = new Map<
  string,
  { readonly refreshVersion: number; readonly request: Promise<void> }
>();
const snapshotRequestSeqByEnvKey = new Map<string, number>();
const inFlightManagedBotProjects = new Map<string, Promise<void>>();
const inFlightBotSchedules = new Map<string, Promise<void>>();
let cachedRecipientLocale: BotvisLocale = normalizeBotvisLocale(
  typeof navigator !== "undefined" ? navigator.language : undefined,
);

function resolveSnapshotEnvironmentId(environmentId?: EnvironmentId | null) {
  return environmentId === undefined ? getBotvisStoreSnapshot().activeEnvironmentId : environmentId;
}

function getSharedSnapshotForEnvKey(envKey: string): BotvisSharedSnapshot {
  return sharedSnapshotByEnvKey.get(envKey) ?? EMPTY_SNAPSHOT;
}

function notifySnapshotListeners(): void {
  for (const listener of snapshotListeners) {
    listener();
  }
}

function sameBotRosterMetadata(
  left: ReadonlyArray<BotRosterItem>,
  right: ReadonlyArray<BotRosterItem>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.enabled !== b.enabled ||
      a.avatar !== b.avatar ||
      a.updatedAt !== b.updatedAt ||
      a.lastMessageAt !== b.lastMessageAt
    ) {
      return false;
    }
  }
  return true;
}

function mirrorStoreBotsIntoSharedSnapshot(): void {
  const store = getBotvisStoreSnapshot();
  if (!store.botsLoaded) return;
  const envKey = store.activeEnvironmentId ? String(store.activeEnvironmentId) : "";
  const latest = getSharedSnapshotForEnvKey(envKey);
  if (sameBotRosterMetadata(latest.bots, store.bots)) return;
  sharedSnapshotByEnvKey.set(envKey, {
    ...latest,
    bots: store.bots,
  });
  notifySnapshotListeners();
}

let lastMirroredStoreBots: ReadonlyArray<BotRosterItem> | null = null;
let lastMirroredStoreEnvId: EnvironmentId | null = null;
subscribeBotvisStore(() => {
  const store = getBotvisStoreSnapshot();
  if (
    !store.botsLoaded ||
    (store.bots === lastMirroredStoreBots && store.activeEnvironmentId === lastMirroredStoreEnvId)
  ) {
    return;
  }
  lastMirroredStoreBots = store.bots;
  lastMirroredStoreEnvId = store.activeEnvironmentId;
  mirrorStoreBotsIntoSharedSnapshot();
});

function subscribeSharedSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

export function useBotvisSharedSnapshot(
  environmentId?: EnvironmentId | null,
): BotvisSharedSnapshot {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const targetEnvironmentId = environmentId !== undefined ? environmentId : activeEnvironmentId;
  const envKey = targetEnvironmentId ? String(targetEnvironmentId) : "";
  const getSnapshot = useCallback(() => getSharedSnapshotForEnvKey(envKey), [envKey]);
  return useSyncExternalStore(subscribeSharedSnapshot, getSnapshot, getSnapshot);
}

export async function ensureBotvisSnapshotSynced(
  api: BotvisApiClient,
  options?: {
    readonly force?: boolean | undefined;
    readonly environmentId?: EnvironmentId | null | undefined;
  },
): Promise<void> {
  const environmentId = resolveSnapshotEnvironmentId(options?.environmentId);
  const envKey = environmentId ?? "";
  const targetRefreshVersion = getBotvisRefreshVersion(environmentId);
  const current = getSharedSnapshotForEnvKey(envKey);
  if (current.loaded && current.syncedRefreshVersion === targetRefreshVersion && !options?.force) {
    return;
  }
  const existingInFlight = inFlightSnapshotSyncByEnvKey.get(envKey);
  if (
    existingInFlight &&
    !options?.force &&
    existingInFlight.refreshVersion === targetRefreshVersion
  ) {
    await existingInFlight.request;
    return;
  }
  const seq = (snapshotRequestSeqByEnvKey.get(envKey) ?? 0) + 1;
  snapshotRequestSeqByEnvKey.set(envKey, seq);
  const run = (async () => {
    try {
      const [bots, projects, schedules] = await Promise.all([
        readWorkspaceBots(api, environmentId).catch(() => null),
        readWorkspaceProjects(api, environmentId).catch(() => null),
        readWorkspaceSchedules(api, environmentId).catch(() => null),
      ]);
      if (seq !== snapshotRequestSeqByEnvKey.get(envKey)) return;
      if (bots === null && projects === null && schedules === null) return;
      const latest = getSharedSnapshotForEnvKey(envKey);
      sharedSnapshotByEnvKey.set(envKey, {
        ...latest,
        bots: bots ?? latest.bots,
        projects: projects ?? latest.projects,
        schedules: schedules ?? latest.schedules,
        loaded: true,
        syncedRefreshVersion: targetRefreshVersion,
      });
      if (bots !== null && environmentId === resolveSnapshotEnvironmentId()) {
        syncBotvisBots(bots, environmentId);
      }
      notifySnapshotListeners();
    } catch {
      // Leave snapshot intact on transient errors.
    }
  })().finally(() => {
    if (inFlightSnapshotSyncByEnvKey.get(envKey)?.request === run) {
      inFlightSnapshotSyncByEnvKey.delete(envKey);
    }
  });
  inFlightSnapshotSyncByEnvKey.set(envKey, { refreshVersion: targetRefreshVersion, request: run });
  await run;
}

function ensureManagedProjectsForBot(
  api: BotvisApiClient,
  botId: string,
  options?: {
    readonly force?: boolean | undefined;
    readonly environmentId?: EnvironmentId | null | undefined;
  },
): void {
  if (!botId) return;
  const environmentId = resolveSnapshotEnvironmentId(options?.environmentId);
  const envKey = environmentId ?? "";
  const current = getSharedSnapshotForEnvKey(envKey);
  if (!options?.force && current.managedProjectIdsByBot[botId]) return;
  const inFlightKey = `${envKey}::${botId}`;
  if (inFlightManagedBotProjects.has(inFlightKey)) return;
  const run = readBotProjects(api, environmentId, botId)
    .then((res) => {
      const latest = getSharedSnapshotForEnvKey(envKey);
      sharedSnapshotByEnvKey.set(envKey, {
        ...latest,
        managedProjectIdsByBot: {
          ...latest.managedProjectIdsByBot,
          [botId]: new Set(res.projects.map((project) => project.id)),
        },
      });
      notifySnapshotListeners();
    })
    .catch(() => {
      // Fall back to all active projects if scoped list fails.
    })
    .finally(() => {
      inFlightManagedBotProjects.delete(inFlightKey);
    });
  inFlightManagedBotProjects.set(inFlightKey, run);
}

function ensureSchedulesForBot(
  api: BotvisApiClient,
  botId: string,
  options?: {
    readonly force?: boolean | undefined;
    readonly environmentId?: EnvironmentId | null | undefined;
  },
): void {
  if (!botId) return;
  const environmentId = resolveSnapshotEnvironmentId(options?.environmentId);
  const envKey = environmentId ?? "";
  const current = getSharedSnapshotForEnvKey(envKey);
  if (!options?.force && current.schedulesByBot[botId]) return;
  const inFlightKey = `${envKey}::${botId}`;
  if (inFlightBotSchedules.has(inFlightKey)) return;
  const run = readBotSchedules(api, environmentId, botId)
    .then((schedules) => {
      const latest = getSharedSnapshotForEnvKey(envKey);
      sharedSnapshotByEnvKey.set(envKey, {
        ...latest,
        schedulesByBot: {
          ...latest.schedulesByBot,
          [botId]: schedules,
        },
      });
      notifySnapshotListeners();
    })
    .catch(() => {
      // Keep existing cached schedules on transient errors.
    })
    .finally(() => {
      inFlightBotSchedules.delete(inFlightKey);
    });
  inFlightBotSchedules.set(inFlightKey, run);
}

const contextsByKey = new Map<
  string,
  {
    readonly context: ThreadBotvisContextResponse;
    readonly settledAt: number;
    readonly refreshVersion: number;
  }
>();
const latestContextByThread = new Map<string, ThreadBotvisContextResponse>();
const projectHintByThread = new Map<string, string>();
const workspaceRootHintByThread = new Map<string, string>();
// Group all project variants under one subscription lifetime. A late HTTP response
// with no subscribers enters the idle pool just like a tab that has been closed.
const contextKeysByThread = new Map<string, Set<string>>();
const idleContexts = createIdleThreadPool<string>((latestKey) => {
  for (const key of contextKeysByThread.get(latestKey) ?? []) contextsByKey.delete(key);
  contextKeysByThread.delete(latestKey);
  latestContextByThread.delete(latestKey);
  projectHintByThread.delete(latestKey);
  workspaceRootHintByThread.delete(latestKey);
});
function retainUnobservedContext(latestKey: string) {
  if (threadContextListeners.has(latestKey)) return;
  const keys = contextKeysByThread.get(latestKey);
  if (keys || projectHintByThread.has(latestKey) || workspaceRootHintByThread.has(latestKey)) {
    idleContexts.retain(
      latestKey,
      Array.from(keys ?? [], (key) => contextsByKey.get(key)),
    );
  }
}
const threadContextListeners = new Map<string, Set<() => void>>();
const inFlightThreadContext = new Map<
  string,
  { refreshVersion: number; request: Promise<ThreadBotvisContextResponse | null> }
>();
/** Consumers that mount together or right after each other share one fetch instead of one each. */
const THREAD_CONTEXT_MOUNT_REUSE_MS = 2_000;

function makeThreadContextKey(
  threadId: string,
  projectId?: string | null,
  environmentId?: EnvironmentId | null,
): string {
  return `${environmentId ? String(environmentId) : ""}::${threadId}::${projectId?.trim() ?? ""}`;
}

function makeThreadLatestKey(threadId: string, environmentId?: EnvironmentId | null): string {
  return `${environmentId ? String(environmentId) : ""}::${threadId}`;
}

function subscribeThreadContextStore(key: string, listener: () => void): () => void {
  idleContexts.remove(key);
  let listeners = threadContextListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    threadContextListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && threadContextListeners.get(key) === listeners) {
      threadContextListeners.delete(key);
      retainUnobservedContext(key);
    }
  };
}

function useCachedThreadContext(
  threadId: string,
  projectId: string | null,
  environmentId?: EnvironmentId | null,
) {
  const latestKey = makeThreadLatestKey(threadId, environmentId);
  const exactKey = projectId ? makeThreadContextKey(threadId, projectId, environmentId) : null;
  const getSnapshot = useCallback(() => {
    if (!threadId || threadId.startsWith("botvis:draft:")) return null;
    const exact = exactKey ? contextsByKey.get(exactKey) : null;
    return exact?.context ?? latestContextByThread.get(latestKey) ?? null;
  }, [exactKey, latestKey, threadId]);
  const subscribe = useCallback(
    (listener: () => void) => subscribeThreadContextStore(latestKey, listener),
    [latestKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export async function refreshBotvisThreadContext(
  api: Pick<BotvisApiClient, "getThreadContext">,
  threadId: string,
  projectId?: string | null,
  environmentId?: EnvironmentId | null,
  options?: { readonly reuseWithinMs?: number },
): Promise<ThreadBotvisContextResponse | null> {
  const trimmedThreadId = threadId.trim();
  if (!trimmedThreadId || trimmedThreadId.startsWith("botvis:draft:")) {
    return null;
  }

  const latestKey = makeThreadLatestKey(trimmedThreadId, environmentId);
  const effectiveProjectId = projectId?.trim() || projectHintByThread.get(latestKey) || null;
  const key = makeThreadContextKey(trimmedThreadId, effectiveProjectId, environmentId);
  const existingInFlight = inFlightThreadContext.get(key);
  const refreshVersion = getBotvisRefreshVersion(environmentId);
  if (existingInFlight) {
    if (existingInFlight.refreshVersion === refreshVersion) return existingInFlight.request;
    await existingInFlight.request;
    return refreshBotvisThreadContext(api, threadId, projectId, environmentId, options);
  }
  const cached = contextsByKey.get(key);
  if (cached && cached.refreshVersion === refreshVersion && options?.reuseWithinMs) {
    const age = Date.now() - cached.settledAt;
    if (age >= 0 && age < options.reuseWithinMs) return cached.context;
  }

  const request = api
    .getThreadContext(trimmedThreadId, effectiveProjectId, "timeline")
    .then((response) => {
      const keys = contextKeysByThread.get(latestKey) ?? new Set<string>();
      keys.add(key);
      contextKeysByThread.set(latestKey, keys);
      contextsByKey.set(key, { context: response, settledAt: Date.now(), refreshVersion });
      latestContextByThread.set(latestKey, response);
      if (effectiveProjectId !== null) projectHintByThread.set(latestKey, effectiveProjectId);
      retainUnobservedContext(latestKey);
      // Recipient pickers follow the whole environment. Message rows follow only their thread.
      for (const listener of threadContextListeners.get(latestKey) ?? []) listener();
      const recipientKey = makeThreadLatestKey("", environmentId);
      for (const listener of threadContextListeners.get(recipientKey) ?? []) listener();
      return response;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightThreadContext.get(key)?.request === request) {
        inFlightThreadContext.delete(key);
      }
    });

  inFlightThreadContext.set(key, { refreshVersion, request });
  return request;
}

export function useBotvisThreadContext(
  threadId: string | null | undefined,
  projectId?: string | null | undefined,
  requestedEnvironmentId?: EnvironmentId | null | undefined,
): {
  readonly context: ThreadBotvisContextResponse | null;
  readonly refresh: () => Promise<void>;
} {
  const activeEnvironmentId = useBotvisEnvironmentId();
  const environmentId =
    requestedEnvironmentId === undefined ? activeEnvironmentId : requestedEnvironmentId;
  const api = useBotvisApi(environmentId);
  const normalizedThreadId = threadId?.trim() ?? "";
  const normalizedProjectId = projectId?.trim() || null;
  const context = useCachedThreadContext(normalizedThreadId, normalizedProjectId, environmentId);
  const refresh = useCallback(
    async (reason: "mount" | "event" = "event") => {
      await refreshBotvisThreadContext(
        api,
        normalizedThreadId,
        normalizedProjectId,
        environmentId,
        {
          reuseWithinMs: reason === "mount" ? THREAD_CONTEXT_MOUNT_REUSE_MS : 0,
        },
      );
    },
    [api, environmentId, normalizedProjectId, normalizedThreadId],
  );
  useBotvisRefreshEffect(refresh, environmentId, {
    aggregateTypes: [
      "conversation",
      "task",
      "approval",
      "memory",
      "memory_proposal",
      "quick_command",
      "quick_command_proposal",
      "run",
      "handoff",
      "bot",
      "project",
    ],
  });

  return { context, refresh };
}

function getBotvisApiForEnvironment(environmentId: EnvironmentId): BotvisApiClient {
  const baseUrl = readPreparedConnection(environmentId)?.httpBaseUrl ?? "";
  return createBotvisApiClient({ baseUrl, fetchImpl: createEnvironmentFetch(environmentId) });
}

export function subscribeBotvisComposerRecipients(
  environmentId: EnvironmentId,
  onChange: () => void,
): () => void {
  const envKey = String(environmentId);
  mirrorStoreBotsIntoSharedSnapshot();
  void ensureBotvisSnapshotSynced(getBotvisApiForEnvironment(environmentId), { environmentId });

  const preparedBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl ?? null;
  const releaseStream =
    preparedBaseUrl !== null ? retainBotvisEventStream(environmentId, preparedBaseUrl) : null;
  const stopSnapshot = subscribeSharedSnapshot(onChange);
  const stopContext = subscribeThreadContextStore(makeThreadLatestKey("", environmentId), onChange);
  const stopRefresh = subscribeBotvisRefresh((batch) => {
    if (
      !matchesBotvisRefreshFilter(batch, {
        aggregateTypes: ["bot", "project", "root_group", "schedule", "pack"],
      })
    ) {
      return;
    }
    const api = getBotvisApiForEnvironment(environmentId);
    void ensureBotvisSnapshotSynced(api, { force: true, environmentId });
    const snapshot = getSharedSnapshotForEnvKey(envKey);
    for (const botId of Object.keys(snapshot.managedProjectIdsByBot)) {
      ensureManagedProjectsForBot(api, botId, { force: true, environmentId });
    }
    for (const botId of Object.keys(snapshot.schedulesByBot)) {
      ensureSchedulesForBot(api, botId, { force: true, environmentId });
    }
    onChange();
  }, environmentId);

  return () => {
    stopSnapshot();
    stopContext();
    stopRefresh();
    releaseStream?.();
  };
}

type RecipientIconComponent = ComponentType<{ readonly className?: string }>;

const MAX_RECIPIENT_ICON_CACHE = 256;
const botRecipientIconCache = new Map<string, RecipientIconComponent>();
const projectRecipientIconCache = new Map<string, RecipientIconComponent>();

function setBoundedRecipientIconCache(
  cache: Map<string, RecipientIconComponent>,
  key: string,
  component: RecipientIconComponent,
): void {
  if (cache.size >= MAX_RECIPIENT_ICON_CACHE && !cache.has(key)) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, component);
}

function getBotRecipientIcon(bot: BotRosterItem): RecipientIconComponent {
  const cacheKey = `${bot.id}\0${bot.avatar ?? ""}`;
  const cached = botRecipientIconCache.get(cacheKey);
  if (cached) return cached;

  const botId = bot.id;
  const avatar = bot.avatar;
  const BotRecipientIcon: RecipientIconComponent = function BotRecipientIcon({ className }) {
    return (
      <span className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}>
        <BotvisBotAvatar
          avatar={avatar}
          botId={botId}
          state="idle"
          size={18}
          className="size-full!"
          decorative
        />
      </span>
    );
  };
  setBoundedRecipientIconCache(botRecipientIconCache, cacheKey, BotRecipientIcon);
  return BotRecipientIcon;
}

function getProjectRecipientIcon(
  project: ProjectInstance,
  environmentId: EnvironmentId,
): RecipientIconComponent {
  const cacheKey = [
    String(environmentId),
    project.id,
    project.name,
    project.realPath ?? "",
    project.workspaceRoot ?? "",
    project.logoRef ?? "",
    project.userLogoRef ?? "",
    project.logoArtifactId ?? "",
  ].join("\0");
  const cached = projectRecipientIconCache.get(cacheKey);
  if (cached) return cached;

  const target: BotvisProjectIconTarget = {
    name: project.name,
    realPath: project.realPath,
    workspaceRoot: project.workspaceRoot,
    logoRef: project.logoRef,
    userLogoRef: project.userLogoRef,
    logoArtifactId: project.logoArtifactId,
  };
  const ProjectRecipientIcon: RecipientIconComponent = function ProjectRecipientIcon({
    className,
  }) {
    return (
      <BotvisProjectIcon
        project={target}
        environmentId={environmentId}
        className={cn("size-4 shrink-0", className)}
      />
    );
  };
  setBoundedRecipientIconCache(projectRecipientIconCache, cacheKey, ProjectRecipientIcon);
  return ProjectRecipientIcon;
}

export function botvisComposerRecipients(
  context: ExperimentalWebComposerRecipientContext,
): ReadonlyArray<ExperimentalWebComposerRecipient> {
  const envKey = String(context.environmentId);
  const api = getBotvisApiForEnvironment(context.environmentId);
  const snapshot = getSharedSnapshotForEnvKey(envKey);
  if (
    !snapshot.loaded ||
    snapshot.syncedRefreshVersion !== getBotvisRefreshVersion(context.environmentId)
  ) {
    void ensureBotvisSnapshotSynced(api, { environmentId: context.environmentId });
  }

  const rawThreadId = context.threadId ? String(context.threadId) : null;
  const latestKey = rawThreadId ? makeThreadLatestKey(rawThreadId, context.environmentId) : null;
  const threadCtx = latestKey ? (latestContextByThread.get(latestKey) ?? null) : null;
  const currentBotId =
    threadCtx?.bot?.id ??
    (rawThreadId?.startsWith("botvis:draft:") ? rawThreadId.slice("botvis:draft:".length) : null);
  const currentProjectId =
    threadCtx?.project?.id ?? (latestKey ? (projectHintByThread.get(latestKey) ?? null) : null);
  const currentWorkspaceRoot =
    threadCtx?.project?.workspaceRoot ??
    (latestKey ? (workspaceRootHintByThread.get(latestKey) ?? null) : null);

  if (currentBotId && !snapshot.managedProjectIdsByBot[currentBotId]) {
    ensureManagedProjectsForBot(api, currentBotId, { environmentId: context.environmentId });
  }
  if (currentBotId && !snapshot.schedulesByBot[currentBotId]) {
    ensureSchedulesForBot(api, currentBotId, { environmentId: context.environmentId });
  }

  const uiStoreBots = snapshot.bots;
  const managedProjectIds = currentBotId
    ? (snapshot.managedProjectIdsByBot[currentBotId] ?? null)
    : null;
  const botSchedules = currentBotId ? (snapshot.schedulesByBot[currentBotId] ?? []) : [];
  const allSchedules =
    snapshot.schedules.length > 0 ? [...botSchedules, ...snapshot.schedules] : botSchedules;

  return buildBotvisComposerRecipients({
    threadId: rawThreadId,
    currentProjectId,
    currentProjectWorkspaceRoot: currentWorkspaceRoot,
    currentBotId,
    bots: uiStoreBots,
    projects: snapshot.projects,
    managedProjectIds,
    schedules: allSchedules,
    locale: cachedRecipientLocale,
    botIcon: BotIcon,
    getBotIcon: getBotRecipientIcon,
    projectIcon: FolderGit2Icon,
    getProjectIcon: (project) => getProjectRecipientIcon(project, context.environmentId),
    scheduleIcon: CalendarClockIcon,
    openBot: (bot, actionCtx) => {
      const currentStore = getBotvisStoreSnapshot();
      const allThreads = appAtomRegistry.get(environmentThreadShells.threadShellsAtom);
      const scopedThreads = currentStore.activeEnvironmentId
        ? allThreads.filter((thread) => thread.environmentId === currentStore.activeEnvironmentId)
        : allThreads;
      const targetConversationId = resolveActiveConversationForBot({
        botId: bot.id,
        conversations: currentStore.conversations,
        threads: scopedThreads,
        currentConversationId: currentStore.selectedConversationByBot[bot.id] ?? null,
        threadLastVisitedAtById: useUiStateStore.getState().threadLastVisitedAtById,
        silentConversationIds: getSilentScheduleConversationIds(),
      });
      if (targetConversationId) {
        setBotvisDraftConversation(bot.id, false);
        selectBotvisConversation(bot.id, targetConversationId);
      }
      selectBotvisBot(bot.id);
      setBotvisWorkspaceMode("bot");
      void actionCtx.navigate({ to: "/$", params: { _splat: "botvis" } });
    },
    openProject: (_project, actionCtx) => {
      setBotvisWorkspaceMode("projects");
      void actionCtx.navigate({ to: "/$", params: { _splat: "botvis" } });
    },
    openSchedule: (schedule) => {
      openBotvisScheduleDrawer(schedule.id);
    },
  });
}

function useSyncBotvisComposerMetadata(
  environmentId: EnvironmentId,
  threadId: string,
  projectId: string | null,
  workspaceRoot: string | null,
): void {
  const api = useBotvisApi(environmentId);
  const locale = useBotvisLocale();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps non-hook recipient provider synced with the mounted locale and project hint
  useEffect(() => {
    const localeChanged = cachedRecipientLocale !== locale;
    cachedRecipientLocale = locale;
    if (threadId && (projectId || workspaceRoot)) {
      const latestKey = makeThreadLatestKey(threadId, environmentId);
      if (projectId) projectHintByThread.set(latestKey, projectId);
      if (workspaceRoot) workspaceRootHintByThread.set(latestKey, workspaceRoot);
      retainUnobservedContext(latestKey);
    }
    if (localeChanged) {
      notifySnapshotListeners();
    }
    void ensureBotvisSnapshotSynced(api, { environmentId });
  }, [api, environmentId, locale, projectId, threadId, workspaceRoot]);
}

interface BotPanelDataSnapshot {
  readonly botTasks: ReadonlyArray<ReturnType<typeof convertTasksToInboxTasks>[number]>;
  readonly botSchedules: ReadonlyArray<Schedule>;
  readonly scheduleOccurrencesById: ReadonlyMap<string, ReadonlyArray<ScheduleOccurrence>>;
  readonly quickCommands: ReadonlyArray<QuickCommand>;
  readonly activeQuickCommandRuns: ReadonlyArray<QuickCommandRun>;
  readonly pendingQuickCommandProposals: ReadonlyArray<QuickCommandProposal>;
  readonly managedProjects: ReadonlyArray<ProjectInstance>;
  readonly activeBackgroundRuns: ReadonlyArray<SessionBackgroundRun>;
}

const EMPTY_BOT_PANEL_DATA: BotPanelDataSnapshot = {
  botTasks: [],
  botSchedules: [],
  scheduleOccurrencesById: new Map(),
  quickCommands: [],
  activeQuickCommandRuns: [],
  pendingQuickCommandProposals: [],
  managedProjects: [],
  activeBackgroundRuns: [],
};

export function BotModeSidebarStatusPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadProjection: ThreadStructure | null;
  readonly botId: string;
  readonly conversationId: string | null;
  readonly conversations?: ReadonlyArray<Conversation> | undefined;
  readonly context: ThreadBotvisContextResponse | null;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly pendingProjectActions?: ReadonlyArray<PendingThreadProjectAction> | undefined;
  readonly onLocatePendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly onReviewPendingProjectAction?: ((item: PendingThreadProjectAction) => void) | undefined;
  readonly onCancelPendingProjectAction?: ((messageId: string) => void) | undefined;
  readonly cancellingProjectActionId?: string | null | undefined;
  readonly pendingApprovalCount: number;
  readonly onInsertPrompt: (text: string) => void;
  readonly onSendPrompt?: ((text: string) => void) | undefined;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly onRefreshContext: () => Promise<void>;
}) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const uiLocale: "zh" | "en" = locale === "zh" ? "zh" : "en";
  const navigate = useNavigate();
  const api = useBotvisApi(props.environmentId);
  const botStore = useBotvisStore();
  const [connectorStatusByBot, setConnectorStatusByBot] = useState<
    Readonly<Record<string, BotConnectorRailStatusSummary>>
  >({});
  const [panelDataByBot, setPanelDataByBot] = useState<
    Readonly<Record<string, BotPanelDataSnapshot>>
  >({});
  const activePanelData = panelDataByBot[props.botId] ?? EMPTY_BOT_PANEL_DATA;
  const {
    botTasks,
    botSchedules,
    scheduleOccurrencesById,
    quickCommands,
    activeQuickCommandRuns,
    pendingQuickCommandProposals,
    managedProjects,
    activeBackgroundRuns,
  } = activePanelData;
  const [busyBackgroundTaskId, setBusyBackgroundTaskId] = useState<string | null>(null);
  const [abandoningTaskId, setAbandoningTaskId] = useState<string | null>(null);
  const [dismissingAttention, setDismissingAttention] = useState(false);
  const [togglingScheduleKeys, setTogglingScheduleKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const { threadProjection } = props;
  const hostProjects = useProjects();
  const hostScheduledTasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: props.environmentId,
      input: {},
    }),
  );
  const canToggleHostSchedule = useEnvironmentScope(
    props.environmentId,
    AuthOrchestrationOperateScope,
  );
  const setHostTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const { onInsertPrompt, onRefreshContext } = props;
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const loadBotPanelData = useCallback(async () => {
    const targetBotId = props.botId;
    const [tasksRes, schedulesRes, qcRes, qcProposalsRes, botProjectsRes, bgRunsRes] =
      await Promise.all([
        api.listInboxTasks({ botId: targetBotId }).catch(() => null),
        readBotSchedules(api, props.environmentId, targetBotId).catch(() => null),
        api.listQuickCommands({ botId: targetBotId }).catch(() => null),
        api.listQuickCommandProposals({ botId: targetBotId, status: "pending" }).catch(() => null),
        readBotProjects(api, props.environmentId, targetBotId).catch(() => null),
        api.listBackgroundRuns({ botId: targetBotId }).catch(() => null),
      ]);

    setPanelDataByBot((prev) => {
      const current = prev[targetBotId] ?? EMPTY_BOT_PANEL_DATA;
      const next: BotPanelDataSnapshot = {
        botTasks: tasksRes !== null ? tasksRes : current.botTasks,
        botSchedules: schedulesRes !== null ? schedulesRes : current.botSchedules,
        scheduleOccurrencesById:
          schedulesRes !== null && schedulesRes.length === 0
            ? new Map()
            : current.scheduleOccurrencesById,
        quickCommands: qcRes !== null ? qcRes.commands : current.quickCommands,
        activeQuickCommandRuns: qcRes !== null ? qcRes.activeRuns : current.activeQuickCommandRuns,
        pendingQuickCommandProposals:
          qcProposalsRes !== null ? qcProposalsRes : current.pendingQuickCommandProposals,
        managedProjects:
          botProjectsRes !== null ? botProjectsRes.projects : current.managedProjects,
        activeBackgroundRuns: bgRunsRes !== null ? bgRunsRes : current.activeBackgroundRuns,
      };
      return {
        ...prev,
        [targetBotId]: next,
      };
    });

    if (schedulesRes !== null && schedulesRes.length > 0) {
      const allOccurrences = await api
        .listAllScheduleOccurrences({
          botId: targetBotId,
          limit: 200,
          fallbackSchedules: schedulesRes,
        })
        .catch(() => [] as ScheduleOccurrence[]);
      const nextOccurrences = new Map<string, ScheduleOccurrence[]>();
      for (const schedule of schedulesRes) {
        nextOccurrences.set(schedule.id, []);
      }
      for (const occ of allOccurrences) {
        const list = nextOccurrences.get(occ.scheduleId);
        if (list) {
          list.push(occ);
        } else {
          nextOccurrences.set(occ.scheduleId, [occ]);
        }
      }
      setPanelDataByBot((prev) => {
        const current = prev[targetBotId] ?? EMPTY_BOT_PANEL_DATA;
        return {
          ...prev,
          [targetBotId]: {
            ...current,
            scheduleOccurrencesById: nextOccurrences,
          },
        };
      });
    }
  }, [api, props.botId, props.environmentId]);

  useBotvisRefreshEffect(loadBotPanelData, props.environmentId, {
    aggregateTypes: [
      "task",
      "schedule",
      "schedule_occurrence",
      "quick_command",
      "quick_command_run",
      "quick_command_proposal",
      "background_run",
      "bot",
      "project",
      "run",
      "approval",
    ],
  });

  const silentTaskIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleTaskIds,
    getSilentScheduleTaskIds,
  );
  const silentOccurrenceIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleOccurrenceIds,
    getSilentScheduleOccurrenceIds,
  );

  const quietThreadShells = useQuietThreadShells();

  const mergedBotTasks = useMemo(() => {
    const map = new Map<string, ReturnType<typeof convertTasksToInboxTasks>[number]>();
    const existingThreadIds = new Set<string>();
    for (const item of botTasks) {
      map.set(item.id, item);
      const tid = typeof item.metadata?.threadId === "string" ? item.metadata.threadId : null;
      if (tid) existingThreadIds.add(tid);
    }
    if (props.context) {
      for (const task of convertTasksToInboxTasks(props.context.tasks)) {
        map.set(task.id, task);
        const tid = typeof task.metadata?.threadId === "string" ? task.metadata.threadId : null;
        if (tid) existingThreadIds.add(tid);
      }
    }
    const shellsByThreadId = new Map(
      quietThreadShells
        .filter((shell) => shell.environmentId === props.environmentId)
        .map((shell) => [String(shell.id), shell] as const),
    );
    const createdSessionTasks = buildCreatedThreadLinkedTasks({
      sourceThreadId: String(props.threadId),
      turnItems: threadProjection?.turnItems,
      shellsByThreadId,
      existingThreadIds,
      defaultTitle: t("Parallel session", "并行子会话"),
    });
    for (const item of createdSessionTasks) {
      map.set(item.id, item);
    }
    return filterVisibleBotTasks(Array.from(map.values()), {
      silentTaskIds,
      silentOccurrenceIds,
      scheduleOccurrencesById,
    });
  }, [
    botTasks,
    props.context,
    props.environmentId,
    props.threadId,
    quietThreadShells,
    scheduleOccurrencesById,
    silentOccurrenceIds,
    silentTaskIds,
    t,
    threadProjection?.turnItems,
  ]);

  const contextBot = props.context?.bot ?? null;
  const activeBotProfile = useMemo<BotRosterItem | null>(() => {
    const fromRoster = botStore.bots.find((bot) => bot.id === props.botId);
    if (fromRoster) return fromRoster;
    if (!contextBot) return null;
    return {
      ...contextBot,
      unread: 0,
      needsAction: 0,
      approvals: 0,
      running: 0,
      waiting: 0,
      lastRunStatus: null,
    };
  }, [botStore.bots, contextBot, props.botId]);

  const loadBotConnectorStatus = useCallback(async () => {
    if (!activeBotProfile) return;
    const collected = collectBotConnectorSlots(activeBotProfile);
    if (!collected.hasDeclaredSlots) {
      setConnectorStatusByBot((prev) => ({
        ...prev,
        [activeBotProfile.id]: {
          ...EMPTY_BOT_CONNECTOR_RAIL_STATUS,
          overrideCount: collected.overrideCount,
        },
      }));
      return;
    }
    const snapshot = await fetchBotConnectorReadiness(api, activeBotProfile, uiLocale).catch(
      () => null,
    );
    if (!snapshot) return;
    setConnectorStatusByBot((prev) => ({
      ...prev,
      [activeBotProfile.id]: snapshot.railStatus,
    }));
  }, [activeBotProfile, api, uiLocale]);

  useBotvisRefreshEffect(loadBotConnectorStatus, props.environmentId, {
    aggregateTypes: ["bot", "connector", "secret", "account", "pack"],
  });

  const handleConnectorsChanged = useCallback(async () => {
    const refreshedBots = await readWorkspaceBots(api, props.environmentId).catch(() => null);
    if (refreshedBots) {
      syncBotvisBots(refreshedBots, props.environmentId);
    }
    await Promise.all([loadBotConnectorStatus(), onRefreshContext()]);
  }, [api, loadBotConnectorStatus, onRefreshContext, props.environmentId]);

  const activeConnectorStatus =
    connectorStatusByBot[props.botId] ?? EMPTY_BOT_CONNECTOR_RAIL_STATUS;

  const botHostScheduledTasks = useMemo(() => {
    if (!activeBotProfile) return [];
    return filterHostScheduledTasksForBot(hostScheduledTasksQuery.data?.tasks ?? [], {
      bot: activeBotProfile,
      conversations: props.conversations ?? [],
      botTasks: mergedBotTasks,
      hostProjects,
      botvisProjects: props.projects,
    });
  }, [
    activeBotProfile,
    hostProjects,
    hostScheduledTasksQuery.data?.tasks,
    mergedBotTasks,
    props.conversations,
    props.projects,
  ]);

  const providerBackgroundTasks = useMemo(() => {
    if (!threadProjection) return [];
    const pendingTasks = deriveThreadPendingBackgroundTasks(threadProjection);
    return extractProviderSessionBackgroundTasks({
      environmentId: props.environmentId,
      threadId: props.threadId,
      pendingTasks,
      turnItems: threadProjection.turnItems,
    });
  }, [props.environmentId, props.threadId, threadProjection]);

  const sessionBackgroundTasks = useMemo(
    () => mergeSessionBackgroundTasks(activeBackgroundRuns, providerBackgroundTasks),
    [activeBackgroundRuns, providerBackgroundTasks],
  );

  const effectiveQuickCommandProposals = useMemo(() => {
    const byId = new Map<string, QuickCommandProposal>();
    for (const proposal of pendingQuickCommandProposals) {
      byId.set(proposal.id, proposal);
    }
    for (const proposal of props.context?.quickCommandProposals ?? []) {
      if (proposal.status === "pending") {
        byId.set(proposal.id, proposal);
      } else {
        byId.delete(proposal.id);
      }
    }
    return Array.from(byId.values());
  }, [pendingQuickCommandProposals, props.context?.quickCommandProposals]);

  const bridgeOwnerRef = useRef<symbol | null>(null);
  if (bridgeOwnerRef.current === null) {
    bridgeOwnerRef.current = Symbol("bot-right-panel-bridge");
  }
  const bridgeThreadKey = useMemo(
    () => makeBotRightPanelThreadKey(props.environmentId, props.threadId),
    [props.environmentId, props.threadId],
  );

  const onOpenSession = useCallback(
    (target: Parameters<BotRightPanelBridgeState["onOpenSession"]>[0]) => {
      const currentConversation = props.conversations?.find((c) => c.id === props.conversationId);
      const origin: SessionNavEntry = {
        kind: "bot",
        botId: props.botId,
        conversationId: props.conversationId ?? null,
        title: currentConversation?.title?.trim() || activeBotProfile?.name || "Bot",
        ownerKind: "bot",
        ownerLabel: activeBotProfile?.name || "Bot",
      };
      if (target.kind === "conversation") {
        const targetBotId = resolveOpenSessionBotId({
          target,
          currentBotId: props.botId,
          conversations: [...(props.conversations ?? []), ...botStore.conversations],
        });
        pushSessionNavOrigin(origin, makeBotSessionNavKey(targetBotId, target.conversationId));
        if (targetBotId !== props.botId) {
          selectBotvisBot(targetBotId);
        }
        setBotvisDraftConversation(targetBotId, false);
        selectBotvisConversation(targetBotId, target.conversationId);
        return;
      }
      pushSessionNavOrigin(origin, makeThreadSessionNavKey(props.environmentId, target.threadId));
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: props.environmentId, threadId: ThreadId.make(target.threadId) },
      });
    },
    [
      activeBotProfile?.name,
      botStore.conversations,
      navigate,
      props.botId,
      props.conversationId,
      props.conversations,
      props.environmentId,
    ],
  );

  const onOpenTaskDetail = useCallback((taskId: string) => openBotvisTaskDrawer(taskId), []);
  const onOpenScheduleDetail = useCallback(
    (scheduleId: string) => openBotvisScheduleDrawer(scheduleId),
    [],
  );
  const onEditSchedule = useCallback(
    (scheduleId: string) => openBotvisScheduleDrawer(scheduleId, { mode: "edit" }),
    [],
  );
  const onOpenHostScheduleDetail = useCallback(
    (taskId: string) => {
      openBotvisHostScheduleDrawer(taskId, props.environmentId);
    },
    [props.environmentId],
  );
  const onEditHostSchedule = useCallback(
    (taskId: string) => {
      void navigate({
        to: "/settings/scheduled-tasks",
        search: {
          environmentId: props.environmentId as never,
          taskId: taskId as never,
        },
      });
    },
    [navigate, props.environmentId],
  );
  const handleToggleScheduleCb = useCallback(
    async (schedule: Schedule) => {
      const key = `botvis:${schedule.id}`;
      const nextEnabled = !schedule.enabled;
      setTogglingScheduleKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      try {
        const updated = await api.updateSchedule(schedule.id, { enabled: nextEnabled });
        setPanelDataByBot((prev) => {
          const current = prev[props.botId];
          if (!current) return prev;
          return {
            ...prev,
            [props.botId]: {
              ...current,
              botSchedules: current.botSchedules.map((item) =>
                item.id === schedule.id ? { ...item, ...updated, enabled: nextEnabled } : item,
              ),
            },
          };
        });
        bumpBotvisEventVersion();
        await loadBotPanelData();
      } catch (err) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("Failed to update schedule", "更新定时任务状态失败"),
            description: err instanceof Error ? err.message : String(err),
          }),
        );
      } finally {
        setTogglingScheduleKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [api, loadBotPanelData, props.botId, t],
  );
  const handleToggleHostScheduleCb = useCallback(
    async (task: HostScheduledTaskLike) => {
      if (!readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)) return;
      const key = `host:${task.id}`;
      setTogglingScheduleKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      try {
        const result = await setHostTaskEnabled({
          environmentId: props.environmentId,
          input: { id: task.id as never, enabled: !task.enabled },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: t("Failed to update schedule", "更新定时任务状态失败"),
              description: failure instanceof Error ? failure.message : String(failure),
            }),
          );
        }
      } catch (err) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("Failed to update schedule", "更新定时任务状态失败"),
            description: err instanceof Error ? err.message : String(err),
          }),
        );
      } finally {
        setTogglingScheduleKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [props.environmentId, setHostTaskEnabled, t],
  );
  const activeBotName = activeBotProfile?.name;

  const onOpenAllSchedules = useCallback(() => {
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: props.botId,
      conversationId: props.conversationId,
      ...(activeBotName ? { botName: activeBotName } : {}),
    });
    void navigate({ to: "/$", params: { _splat: "schedules" }, search: {} as never });
  }, [activeBotName, navigate, props.botId, props.conversationId]);

  const onOpenBotSchedules = useCallback(() => {
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: props.botId,
      conversationId: props.conversationId,
      ...(activeBotName ? { botName: activeBotName } : {}),
    });
    void navigate({
      to: "/$",
      params: { _splat: "schedules" },
      search: { botId: props.botId } as never,
    });
  }, [activeBotName, navigate, props.botId, props.conversationId]);

  const onOpenAllTasks = useCallback(() => {
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: props.botId,
      conversationId: props.conversationId,
      ...(activeBotName ? { botName: activeBotName } : {}),
    });
    setBotvisWorkspaceMode("tasks");
  }, [activeBotName, props.botId, props.conversationId]);

  const handleOpenQuickCommandLogsCb = useCallback(
    (commandId: string, runId?: string | null) => {
      openBotvisQuickCommandLogDrawer({
        commandId,
        runId,
        environmentId: props.environmentId,
        onSendToAi: onInsertPrompt,
      });
    },
    [onInsertPrompt, props.environmentId],
  );

  const handleStopBackgroundTaskCb = useCallback(
    async (task: SessionBackgroundTaskItem) => {
      setBusyBackgroundTaskId(task.id);
      try {
        if (task.kind === "managed") {
          await api.stopBackgroundRun(task.runId);
        } else if (readEnvironmentScope(task.environmentId, AuthOrchestrationOperateScope)) {
          await interruptThreadTurn({
            environmentId: task.environmentId,
            input: { threadId: task.sourceThreadId },
          });
        }
        bumpBotvisEventVersion();
        await loadBotPanelData();
      } catch {
        // Ignore transient stop failure; live SSE state preserves actual run status.
      } finally {
        setBusyBackgroundTaskId(null);
      }
    },
    [api, interruptThreadTurn, loadBotPanelData],
  );

  const handleRestartBackgroundTaskCb = useCallback(
    async (task: SessionBackgroundTaskItem) => {
      setBusyBackgroundTaskId(task.id);
      try {
        if (task.kind === "managed") {
          await api.restartBackgroundRun(task.runId, "bot_ui");
        } else {
          onInsertPrompt(t(`Re-run command: ${task.command}`, `重新执行命令：${task.command}`));
        }
        bumpBotvisEventVersion();
        await loadBotPanelData();
      } catch {
        // Ignore transient failure.
      } finally {
        setBusyBackgroundTaskId(null);
      }
    },
    [api, loadBotPanelData, onInsertPrompt, t],
  );

  const handleAbandonCb = useCallback(
    (taskId: string) => {
      setAbandoningTaskId(taskId);
      void abandonTask(api, taskId)
        .then(async () => {
          bumpBotvisEventVersion();
          await Promise.all([loadBotPanelData(), onRefreshContext()]);
        })
        .finally(() => {
          setAbandoningTaskId(null);
        });
    },
    [api, loadBotPanelData, onRefreshContext],
  );

  const handleDismissAttentionCb = useCallback(
    (taskIds: ReadonlyArray<string>) => {
      if (taskIds.length === 0) return;
      setDismissingAttention(true);
      void dismissTasksAttention(api, taskIds)
        .then(async () => {
          bumpBotvisEventVersion();
          await Promise.all([loadBotPanelData(), onRefreshContext()]);
        })
        .finally(() => {
          setDismissingAttention(false);
        });
    },
    [api, loadBotPanelData, onRefreshContext],
  );

  const onOpenSessionBackgroundLogs = useCallback(
    (task: SessionBackgroundTaskItem) => {
      openBotvisSessionBackgroundLogDrawer({
        task,
        environmentId: props.environmentId,
        onStop: handleStopBackgroundTaskCb,
        onRestart: async (bgTask) => {
          await handleRestartBackgroundTaskCb(bgTask);
          return null;
        },
        onSendToAi: onInsertPrompt,
        onBackgroundChanged: loadBotPanelData,
      });
    },
    [
      handleRestartBackgroundTaskCb,
      handleStopBackgroundTaskCb,
      loadBotPanelData,
      onInsertPrompt,
      props.environmentId,
    ],
  );

  const effectiveManagedProjects = useMemo(
    () => (managedProjects.length > 0 ? managedProjects : props.projects),
    [managedProjects, props.projects],
  );

  const bridgeState = useMemo<BotRightPanelBridgeState>(
    () => ({
      botId: props.botId,
      bot: activeBotProfile,
      connectorStatus: activeConnectorStatus,
      onOpenChangedFiles: props.onOpenChangedFiles,
      onConnectorsChanged: handleConnectorsChanged,
      botTasks: mergedBotTasks,
      botSchedules,
      hostScheduledTasks: botHostScheduledTasks,
      scheduleOccurrencesById,
      projectsById: props.projectsById,
      pendingProposalCount: props.pendingProposalCount,
      pendingProjectActions: props.pendingProjectActions,
      onLocatePendingProjectAction: props.onLocatePendingProjectAction,
      onReviewPendingProjectAction: props.onReviewPendingProjectAction,
      onCancelPendingProjectAction: props.onCancelPendingProjectAction,
      cancellingProjectActionId: props.cancellingProjectActionId,
      pendingApprovalCount: props.pendingApprovalCount,
      currentConversationId: props.conversationId,
      onOpenSession,
      onOpenTaskDetail,
      onOpenScheduleDetail,
      onEditSchedule,
      onToggleSchedule: handleToggleScheduleCb,
      onOpenHostScheduleDetail,
      onEditHostSchedule,
      onToggleHostSchedule: handleToggleHostScheduleCb,
      togglingScheduleKeys,
      canToggleHostSchedule,
      onOpenAllSchedules,
      onOpenBotSchedules,
      onAbandonTask: handleAbandonCb,
      abandoningTaskId,
      onDismissAttention: handleDismissAttentionCb,
      dismissingAttention,
      onOpenAllTasks,
      quickCommands,
      activeQuickCommandRuns,
      pendingQuickCommandProposals: effectiveQuickCommandProposals,
      managedProjects: effectiveManagedProjects,
      allProjects: props.projects,
      onOpenQuickCommandLogs: handleOpenQuickCommandLogsCb,
      onQuickCommandsChanged: loadBotPanelData,
      sessionBackgroundTasks,
      busyBackgroundTaskId,
      onStopSessionBackgroundTask: handleStopBackgroundTaskCb,
      onRestartSessionBackgroundTask: handleRestartBackgroundTaskCb,
      onOpenSessionBackgroundLogs,
      onSendPrompt: props.onSendPrompt,
      onInsertPrompt,
    }),
    [
      abandoningTaskId,
      activeBotProfile,
      activeConnectorStatus,
      dismissingAttention,
      activeQuickCommandRuns,
      botHostScheduledTasks,
      botSchedules,
      busyBackgroundTaskId,
      canToggleHostSchedule,
      effectiveManagedProjects,
      effectiveQuickCommandProposals,
      handleAbandonCb,
      handleConnectorsChanged,
      handleDismissAttentionCb,
      handleOpenQuickCommandLogsCb,
      handleRestartBackgroundTaskCb,
      handleStopBackgroundTaskCb,
      handleToggleHostScheduleCb,
      handleToggleScheduleCb,
      loadBotPanelData,
      mergedBotTasks,
      onEditHostSchedule,
      onEditSchedule,
      onOpenAllSchedules,
      onOpenAllTasks,
      onOpenBotSchedules,
      onOpenHostScheduleDetail,
      onOpenScheduleDetail,
      onOpenSession,
      onOpenSessionBackgroundLogs,
      onOpenTaskDetail,
      onInsertPrompt,
      props.botId,
      props.onSendPrompt,
      props.cancellingProjectActionId,
      props.conversationId,
      props.onCancelPendingProjectAction,
      props.onLocatePendingProjectAction,
      props.onOpenChangedFiles,
      props.onReviewPendingProjectAction,
      props.pendingApprovalCount,
      props.pendingProjectActions,
      props.pendingProposalCount,
      props.projects,
      props.projectsById,
      quickCommands,
      scheduleOccurrencesById,
      sessionBackgroundTasks,
      togglingScheduleKeys,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs live Bot panel data and callbacks into the thread-keyed right panel surface bridge
  useEffect(() => {
    const owner = bridgeOwnerRef.current!;
    setBotRightPanelBridgeState(bridgeThreadKey, owner, bridgeState);
  }, [bridgeState, bridgeThreadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the thread-keyed right panel bridge entry when switching threads or unmounting
  useEffect(() => {
    const owner = bridgeOwnerRef.current!;
    return () => {
      clearBotRightPanelBridgeState(bridgeThreadKey, owner);
    };
  }, [bridgeThreadKey]);

  return null;
}

function MemoryProposalsInlineBar(props: {
  readonly proposals: ReadonlyArray<MemoryProposal>;
  readonly busyId: string | null;
  readonly onOpenDialog: (proposal: MemoryProposal) => void;
  readonly onResolve: (proposal: MemoryProposal, input: ResolveMemoryProposalRequest) => void;
}) {
  const t = useBotvisText();
  if (props.proposals.length === 0) return null;

  return (
    <div className="space-y-1.5" data-botvis-memory-proposals="">
      {props.proposals.map((proposal) => {
        const busy = props.busyId === proposal.id;
        const isAnomaly = isAnomalyMemoryProposal(proposal);
        const diag = isAnomaly ? proposal.diagnostic : null;
        const durationText = diag
          ? (() => {
              const sec = Math.max(1, Math.round(diag.durationMs / 1000));
              if (sec < 60) return t(`${sec}s`, `${sec} 秒`);
              const min = Math.floor(sec / 60);
              return t(`${min}m`, `${min} 分钟`);
            })()
          : null;
        return (
          <div
            key={proposal.id}
            data-botvis-memory-proposal-card={proposal.id}
            data-botvis-anomaly-proposal={isAnomaly ? "true" : undefined}
            className={
              isAnomaly
                ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/[0.06] px-2.5 py-2 text-xs"
                : "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2 text-xs"
            }
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                {isAnomaly ? (
                  <BrainIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                ) : (
                  <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                )}
                <span>
                  {isAnomaly
                    ? t("Memory optimization suggestion", "记忆优化建议")
                    : t("Save to memory?", "待确认保存记忆")}
                </span>
                <Badge variant="outline" size="sm">
                  {getProposalScopeLabel(proposal.targetScope, t)}
                </Badge>
                {diag && durationText ? (
                  <Badge variant="warning" size="sm">
                    {t(
                      `${durationText} · ${diag.toolCallCount} steps`,
                      `${durationText} · ${diag.toolCallCount} 步`,
                    )}
                  </Badge>
                ) : null}
                {isAnomaly && proposal.proposedRecallMode === "on_demand" ? (
                  <Badge variant="secondary" size="sm">
                    {t("Always → On demand", "常驻 → 按需")}
                  </Badge>
                ) : null}
              </div>
              <p className="line-clamp-2 text-[11px] text-muted-foreground">
                {isAnomaly
                  ? proposal.reason
                  : (proposal.proposedSummary ?? proposal.proposedContent)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => props.onOpenDialog(proposal)}
              >
                <CheckIcon className="size-3" />
                {isAnomaly ? t("Review diff", "查看建议") : t("Review & Save", "打开保存表单")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => props.onResolve(proposal, { decision: "accept" })}
              >
                {isAnomaly ? t("Apply", "一键优化") : t("Save", "直接保存")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => props.onResolve(proposal, { decision: "reject" })}
              >
                <XIcon className="size-3" />
                {isAnomaly ? t("Keep as is", "保持原样") : t("Don't save", "不保存")}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BotvisThreadComposerOverlay(props: ExperimentalWebChatComposerAccessoryProps) {
  const t = useBotvisText();
  const navigate = useNavigate();
  const api = useBotvisApi(props.environmentId);
  const snapshot = useBotvisSharedSnapshot(props.environmentId);
  const rawThreadId = String(props.threadId);
  const rawProjectId = props.projectId ? String(props.projectId) : null;

  useSyncBotvisComposerMetadata(
    props.environmentId,
    rawThreadId,
    rawProjectId,
    props.workspaceRoot ?? null,
  );

  const { context, refresh } = useBotvisThreadContext(
    rawThreadId,
    rawProjectId,
    props.environmentId,
  );
  const [busyMemoryId, setBusyMemoryId] = useState<string | null>(null);
  const [memoryDialogError, setMemoryDialogError] = useState<string | null>(null);
  const [busyQuickCommandId, setBusyQuickCommandId] = useState<string | null>(null);
  const memoryDialogSession = useSyncExternalStore(
    subscribeMemoryProposalDialogSession,
    getMemoryProposalDialogSessionSnapshot,
    getMemoryProposalDialogSessionSnapshot,
  );
  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project] as const)),
    [snapshot.projects],
  );
  const botsById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );

  const fallbackThreadRef = useMemo(
    () => ({
      environmentId: props.environmentId,
      threadId: props.threadId,
    }),
    [props.environmentId, props.threadId],
  );
  const fallbackThreadShell = useQuietThreadShell(
    props.threadDetailRef === undefined ? fallbackThreadRef : null,
  );
  const overlayThreadDetailRef =
    props.threadDetailRef !== undefined
      ? props.threadDetailRef
      : fallbackThreadShell !== null
        ? fallbackThreadRef
        : null;
  const overlayProjection = useQuietThreadProjection(overlayThreadDetailRef)?.projection ?? null;
  const overlayThreadShells = useQuietThreadShells();

  const summary = useMemo(() => summarizeThreadOverlayContext(context), [context]);

  const activeMemoryDialogProposal = useMemo(() => {
    if (memoryDialogSession.requestedProposalId) {
      return (
        summary.pendingMemoryProposals.find(
          (proposal) => proposal.id === memoryDialogSession.requestedProposalId,
        ) ?? null
      );
    }
    return null;
  }, [memoryDialogSession.requestedProposalId, summary.pendingMemoryProposals]);

  const overlayLinkedTasks = useMemo(() => {
    const existingThreadIds = new Set<string>();
    for (const task of summary.tasks) {
      const tid = typeof task.metadata?.threadId === "string" ? task.metadata.threadId : null;
      if (tid) existingThreadIds.add(tid);
    }
    const shellsByThreadId = new Map(
      overlayThreadShells
        .filter((shell) => shell.environmentId === props.environmentId)
        .map((shell) => [String(shell.id), shell] as const),
    );
    const createdTasks = buildCreatedThreadLinkedTasks({
      sourceThreadId: rawThreadId,
      turnItems: overlayProjection?.turnItems,
      shellsByThreadId,
      existingThreadIds,
      defaultTitle: t("Parallel session", "并行子会话"),
    });
    return createdTasks.length > 0 ? [...summary.tasks, ...createdTasks] : summary.tasks;
  }, [
    overlayProjection?.turnItems,
    overlayThreadShells,
    props.environmentId,
    rawThreadId,
    summary.tasks,
    t,
  ]);

  const handleResolveMemory = async (
    proposal: MemoryProposal,
    input: ResolveMemoryProposalRequest,
  ) => {
    setBusyMemoryId(proposal.id);
    setMemoryDialogError(null);
    try {
      if (shouldUseGlobalProposalResolve(proposal)) {
        await api.resolveGlobalMemoryProposal(proposal.id, input);
      } else {
        await api.resolveBotMemoryProposal(proposal.botId, proposal.id, input);
      }
      clearRequestedMemoryProposalDialog(proposal.id);
      bumpBotvisEventVersion();
      await refresh();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title:
            input.decision === "reject"
              ? isAnomalyMemoryProposal(proposal)
                ? t("Kept original memory", "已保持原记忆")
                : t("Memory not saved", "已选择不保存记忆")
              : isAnomalyMemoryProposal(proposal)
                ? t("Memory optimization applied", "记忆优化已应用")
                : t("Memory saved", "记忆已保存"),
        }),
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t("Failed to resolve memory proposal", "保存记忆失败");
      setMemoryDialogError(message);
    } finally {
      setBusyMemoryId(null);
    }
  };

  const handleDismissMemoryDialog = (proposal: MemoryProposal) => {
    markMemoryProposalDismissedInSession(proposal.id);
    setMemoryDialogError(null);
  };

  const handleResolveQuickCommand = async (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => {
    setBusyQuickCommandId(proposal.id);
    try {
      await api.resolveQuickCommandProposal(proposal.id, input);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setBusyQuickCommandId(null);
    }
  };

  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const handleRetryTask = async (taskId: string) => {
    setRetryingTaskId(taskId);
    try {
      await retryTask(api, taskId);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setRetryingTaskId((current) => (current === taskId ? null : current));
    }
  };

  const openTaskConversation = (task: NonNullable<typeof context>["tasks"][number]) => {
    const currentOrigin: SessionNavEntry =
      props.isBotMode && (props.botId ?? context?.bot?.id)
        ? {
            kind: "bot",
            botId: props.botId ?? context?.bot?.id ?? "",
            conversationId: props.conversationId ?? context?.conversationId ?? null,
            title: context?.bot?.name || effectiveBotName,
            ownerKind: "bot",
            ownerLabel: context?.bot?.name || effectiveBotName,
          }
        : {
            kind: "thread",
            environmentId: props.environmentId,
            threadId: rawThreadId,
            title: context?.project?.name || rawThreadId,
            ownerKind: rawThreadId.startsWith("botvis:conv:") ? "bot" : "project",
            ownerLabel: rawThreadId.startsWith("botvis:conv:")
              ? context?.bot?.name || effectiveBotName
              : context?.project?.name || t("Project", "项目"),
          };
    const navTarget = resolveTaskNavigationTarget(task, {
      isBotMode: Boolean(props.isBotMode),
      botId: props.botId ?? context?.bot?.id ?? null,
      conversationId: props.conversationId ?? context?.conversationId ?? null,
      threadId: rawThreadId,
    });
    if (navTarget.kind === "bot") {
      pushSessionNavOrigin(
        currentOrigin,
        makeBotSessionNavKey(navTarget.botId, navTarget.conversationId),
      );
      selectBotvisBot(navTarget.botId);
      setBotvisDraftConversation(navTarget.botId, false);
      if (navTarget.conversationId) {
        selectBotvisConversation(navTarget.botId, navTarget.conversationId);
      }
      setBotvisWorkspaceMode("bot");
      void navigate({ to: "/$", params: { _splat: "botvis" } });
      return;
    }
    if (navTarget.kind === "thread") {
      pushSessionNavOrigin(
        currentOrigin,
        makeThreadSessionNavKey(props.environmentId, navTarget.threadId),
      );
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: props.environmentId,
          threadId: ThreadId.make(navTarget.threadId),
        },
      });
      return;
    }
    openBotvisTaskDrawer(navTarget.taskId);
  };

  const effectiveBotId = props.botId ?? context?.bot?.id ?? null;
  const effectiveBotName =
    context?.bot?.name ??
    (effectiveBotId ? botsById.get(effectiveBotId)?.name : undefined) ??
    t("Bot", "Bot");

  if (props.isBotMode) {
    if (summary.pendingMemoryProposals.length === 0) {
      return null;
    }
  } else if (!hasProjectThreadOverlayContent(context) && overlayLinkedTasks.length === 0) {
    return null;
  }

  return (
    <div className="mb-2 space-y-2" data-botvis-thread-composer-overlay="">
      {!props.isBotMode ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/70 px-2.5 py-1.5 text-xs"
          data-botvis-project-thread-strip=""
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {overlayLinkedTasks.length > 0 ? (
              <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                {overlayLinkedTasks.every((task) => isPendingInboxProposal(task))
                  ? t("Inbox proposals", "本会话提交的待决策")
                  : t("Spawned tasks", "本会话关联任务")}
              </span>
            ) : null}
            {overlayLinkedTasks.map((task) => {
              const isSyntheticSession = task.id.startsWith("session:");
              const targetDisplay = resolveTaskTargetDisplay({
                task,
                botsById,
                projectsById,
              });
              return (
                <div
                  key={task.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 py-0.5"
                >
                  <TaskStatusBadge status={task.status} task={task} />
                  <button
                    type="button"
                    onClick={() => openTaskConversation(task)}
                    className="max-w-44 truncate text-left font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {task.title}
                  </button>
                  {targetDisplay.targetLabel ? (
                    <span className="text-[11px] text-muted-foreground">
                      {targetDisplay.targetKind === "bot"
                        ? `@${targetDisplay.targetLabel}`
                        : targetDisplay.targetLabel}
                    </span>
                  ) : null}
                  {!isSyntheticSession ? (
                    <button
                      type="button"
                      onClick={() => openBotvisTaskDrawer(task.id)}
                      className="text-[11px] text-primary hover:underline"
                    >
                      {t("Details", "详情")}
                    </button>
                  ) : null}
                  {!isSyntheticSession && canRetryTask(task) ? (
                    <button
                      type="button"
                      disabled={retryingTaskId === task.id}
                      onClick={() => void handleRetryTask(task.id)}
                      className="text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      {retryingTaskId === task.id
                        ? t("Retrying...", "重试中...")
                        : t("Retry", "重试")}
                    </button>
                  ) : null}
                </div>
              );
            })}

            {summary.citationCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                <BrainIcon className="size-3 text-primary" />
                {t(
                  `${summary.citationCount} context citations`,
                  `${summary.citationCount} 条记忆/本体引用`,
                )}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <MemoryProposalsInlineBar
        proposals={summary.pendingMemoryProposals}
        busyId={busyMemoryId}
        onOpenDialog={(proposal) => {
          setMemoryDialogError(null);
          requestOpenMemoryProposalDialog(proposal.id);
        }}
        onResolve={(proposal, input) => void handleResolveMemory(proposal, input)}
      />

      {activeMemoryDialogProposal ? (
        <MemoryProposalDialog
          key={activeMemoryDialogProposal.id}
          open
          proposal={activeMemoryDialogProposal}
          pendingCount={summary.pendingMemoryProposals.length}
          botName={
            activeMemoryDialogProposal.botId && activeMemoryDialogProposal.botId !== "global"
              ? (botsById.get(activeMemoryDialogProposal.botId)?.name ?? effectiveBotName)
              : null
          }
          projects={snapshot.projects}
          defaultProjectId={context?.project?.id ?? rawProjectId}
          submitting={busyMemoryId === activeMemoryDialogProposal.id}
          error={memoryDialogError}
          onDismiss={() => handleDismissMemoryDialog(activeMemoryDialogProposal)}
          onSave={(input) => void handleResolveMemory(activeMemoryDialogProposal, input)}
          onReject={() =>
            void handleResolveMemory(activeMemoryDialogProposal, { decision: "reject" })
          }
        />
      ) : null}

      {!props.isBotMode && summary.pendingQuickCommandProposals.length > 0 ? (
        <div className="space-y-2">
          {summary.pendingQuickCommandProposals.map((proposal) => (
            <QuickCommandProposalCard
              key={proposal.id}
              proposal={proposal}
              projects={snapshot.projects}
              busy={busyQuickCommandId === proposal.id}
              onResolve={handleResolveQuickCommand}
              onViewCommand={(commandId) =>
                openBotvisQuickCommandLogDrawer({
                  commandId,
                  environmentId: props.environmentId,
                })
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function BotvisThreadMessageFooter(props: ExperimentalWebChatMessageFooterProps) {
  // The composer owns the thread subscription. Virtualized rows can remount on every scroll.
  const context = useCachedThreadContext(String(props.threadId).trim(), null, props.environmentId);
  if (!context || (!context.turnEnrichments.length && !context.legacyMessages.length)) return null;
  return <ThreadMessageFooterContent {...props} context={context} />;
}

type ThreadFooterProps = ExperimentalWebChatMessageFooterProps & {
  readonly context: ThreadBotvisContextResponse;
};

function useFooterDetails(props: ThreadFooterProps) {
  const { context } = props;
  const rawMessageId = String(props.messageId);
  const rawRunId = props.runId ? String(props.runId) : null;

  const projection =
    useQuietThreadProjection({
      environmentId: props.environmentId,
      threadId: props.threadId,
    })?.projection ?? null;

  const legacyFallback = useMemo(() => {
    const legacy = findLegacyFooterMessage(context, rawMessageId, rawRunId);
    if (!legacy?.metadata) return null;
    const meta = legacy.metadata;
    return {
      messageId: legacy.id,
      choiceCard: extractMessageChoiceCard(meta),
      formCard: extractMessageFormCard(meta),
      systemReleaseCard: extractMessageSystemReleaseCard(meta),
      proactiveCard: extractProactiveBriefingCard(meta),
      projectAction: extractMessageProjectAction(meta),
      quickCommandProposal: extractMessageQuickCommandProposal(meta),
    };
  }, [context, rawMessageId, rawRunId]);

  const enrichment = useMemo(
    () =>
      findTurnEnrichmentForMessage({
        enrichments: context.turnEnrichments,
        legacyMessageId: legacyFallback?.messageId,
        messageId: rawMessageId,
        runId: rawRunId,
        runs: projection?.runs,
      }),
    [context.turnEnrichments, legacyFallback?.messageId, projection?.runs, rawMessageId, rawRunId],
  );

  const citations = enrichment?.citations ?? [];
  const ontologyHighlights = enrichment?.ontologyHighlights ?? [];
  const choiceCard = enrichment?.choiceCard ?? legacyFallback?.choiceCard ?? null;
  const formCard = enrichment?.formCard ?? legacyFallback?.formCard ?? null;
  const systemReleaseCard =
    enrichment?.systemReleaseCard ?? legacyFallback?.systemReleaseCard ?? null;
  const rawProactiveCard = enrichment?.proactiveCard ?? legacyFallback?.proactiveCard ?? null;
  const proactiveCard = useMemo(
    () =>
      rawProactiveCard
        ? mergeProactiveBriefingCardWithLiveSuggestions(
            rawProactiveCard,
            context.proactiveSuggestions,
          )
        : null,
    [context.proactiveSuggestions, rawProactiveCard],
  );
  const useBotAction =
    legacyFallback?.projectAction &&
    (!enrichment?.projectAction || enrichment.projectAction.status === "pending");
  const projectAction = useBotAction
    ? legacyFallback.projectAction
    : (enrichment?.projectAction ?? null);

  const directProposal =
    enrichment?.quickCommandProposal ?? legacyFallback?.quickCommandProposal ?? null;
  const targetQuickCommandProposalId =
    directProposal?.id ?? enrichment?.quickCommandProposalIds?.[0] ?? null;
  const quickCommandProposalsList = context.quickCommandProposals;
  const quickCommandProposal = useMemo(() => {
    if (targetQuickCommandProposalId) {
      const liveMatch = quickCommandProposalsList.find(
        (p) => p.id === targetQuickCommandProposalId,
      );
      if (liveMatch) return liveMatch;
    }
    return directProposal;
  }, [directProposal, quickCommandProposalsList, targetQuickCommandProposalId]);

  const messageMemoryProposals = useMemo(
    () => resolveMessageMemoryProposals(enrichment?.memoryProposalIds, context.memoryProposals),
    [context.memoryProposals, enrichment?.memoryProposalIds],
  );
  const messageAutoMemories = useMemo(
    () =>
      resolveMessageAutoMemories(enrichment?.autoRecordedMemoryIds, context.autoRecordedMemories),
    [context.autoRecordedMemories, enrichment?.autoRecordedMemoryIds],
  );

  const targetActionMessageId = useBotAction
    ? legacyFallback.messageId
    : (enrichment?.messageId ?? rawMessageId);
  const hasDetails =
    citations.length > 0 ||
    ontologyHighlights.length > 0 ||
    choiceCard !== null ||
    formCard !== null ||
    systemReleaseCard !== null ||
    proactiveCard !== null ||
    quickCommandProposal !== null ||
    projectAction !== null ||
    messageMemoryProposals.length > 0 ||
    messageAutoMemories.length > 0;
  if (!hasDetails && !enrichment?.dispatchedTaskIds?.length) return null;
  return {
    enrichment,
    citations,
    ontologyHighlights,
    choiceCard,
    formCard,
    systemReleaseCard,
    proactiveCard,
    quickCommandProposal,
    projectAction,
    messageMemoryProposals,
    messageAutoMemories,
    targetActionMessageId,
    hasDetails,
    threadTitle: projection?.thread.title?.trim(),
  };
}

function ThreadMessageFooterContent(props: ThreadFooterProps) {
  const details = useFooterDetails(props);
  return details ? <ThreadMessageFooterView {...props} details={details} /> : null;
}

function ThreadMessageFooterView(
  props: ThreadFooterProps & { readonly details: NonNullable<ReturnType<typeof useFooterDetails>> },
) {
  const { context, details } = props;
  const {
    enrichment,
    citations,
    ontologyHighlights,
    choiceCard,
    formCard,
    systemReleaseCard,
    proactiveCard,
    quickCommandProposal,
    projectAction,
    messageMemoryProposals,
    messageAutoMemories,
    targetActionMessageId,
    hasDetails,
    threadTitle,
  } = details;
  const t = useBotvisText();
  const navigate = useNavigate();
  const api = useBotvisApi(props.environmentId);
  const snapshot = useBotvisSharedSnapshot(props.environmentId);
  const rawThreadId = String(props.threadId);
  const refresh = () => refreshBotvisThreadContext(api, rawThreadId, null, props.environmentId);
  const [citationsExpanded, setCitationsExpanded] = useState(false);
  const [projectActionDialogOpen, setProjectActionDialogOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [busyAutoMemoryId, setBusyAutoMemoryId] = useState<string | null>(null);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project] as const)),
    [snapshot.projects],
  );
  const botsById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );

  const linkedTasks = useMemo(
    () =>
      resolveLinkedTasksForEnrichment({
        enrichment,
        tasks: context.tasks,
        botsById,
        projectsById,
      }),
    [botsById, context.tasks, enrichment, projectsById],
  );

  const canOperateThread = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  const parallelDispatchedGroup = useMemo(
    () =>
      expandParallelDispatchedTasks({
        linkedTasks,
        botsById,
        projectsById,
      }),
    [botsById, linkedTasks, projectsById],
  );

  if (!hasDetails && !linkedTasks.length) return null;

  const effectiveBotName = context?.bot?.name ?? t("Bot", "Bot");

  const handleRetryTask = async (taskId: string) => {
    setRetryingTaskId(taskId);
    try {
      await retryTask(api, taskId);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setRetryingTaskId((current) => (current === taskId ? null : current));
    }
  };

  const openLinkedTaskConversation = (task: (typeof linkedTasks)[number]["task"]) => {
    const currentOrigin: SessionNavEntry =
      props.isBotMode && context?.bot?.id
        ? {
            kind: "bot",
            botId: context.bot.id,
            conversationId: context.conversationId ?? null,
            title: threadTitle || effectiveBotName,
            ownerKind: "bot",
            ownerLabel: effectiveBotName,
          }
        : {
            kind: "thread",
            environmentId: props.environmentId,
            threadId: rawThreadId,
            title: threadTitle || context?.project?.name || rawThreadId,
            ownerKind: rawThreadId.startsWith("botvis:conv:") ? "bot" : "project",
            ownerLabel: rawThreadId.startsWith("botvis:conv:")
              ? effectiveBotName
              : context?.project?.name || t("Project", "项目"),
          };
    const navTarget = resolveTaskNavigationTarget(task, {
      isBotMode: Boolean(props.isBotMode),
      botId: context?.bot?.id ?? null,
      conversationId: context?.conversationId ?? null,
      threadId: rawThreadId,
    });
    if (navTarget.kind === "bot") {
      pushSessionNavOrigin(
        currentOrigin,
        makeBotSessionNavKey(navTarget.botId, navTarget.conversationId),
      );
      selectBotvisBot(navTarget.botId);
      setBotvisDraftConversation(navTarget.botId, false);
      if (navTarget.conversationId) {
        selectBotvisConversation(navTarget.botId, navTarget.conversationId);
      }
      setBotvisWorkspaceMode("bot");
      void navigate({ to: "/$", params: { _splat: "botvis" } });
      return;
    }
    if (navTarget.kind === "thread") {
      pushSessionNavOrigin(
        currentOrigin,
        makeThreadSessionNavKey(props.environmentId, navTarget.threadId),
      );
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: props.environmentId,
          threadId: ThreadId.make(navTarget.threadId),
        },
      });
      return;
    }
    openBotvisTaskDrawer(navTarget.taskId);
  };

  const renderLinkedTasksSection = () => {
    if (linkedTasks.length === 0) return null;
    if (parallelDispatchedGroup) {
      return (
        <div data-botvis-linked-tasks="">
          <BotvisDispatchedSessionsCard
            environmentId={props.environmentId}
            parentThreadId={props.threadId}
            group={parallelDispatchedGroup}
            canOperateThread={canOperateThread}
            retryingTaskId={retryingTaskId}
            onOpenTaskConversation={openLinkedTaskConversation}
            onRetryTask={(taskId) => void handleRetryTask(taskId)}
          />
        </div>
      );
    }
    return (
      <div className="space-y-1.5" data-botvis-linked-tasks="">
        {linkedTasks.map(({ task, childTasks, targetKind, targetLabel }) => (
          <div
            key={task.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/80 px-3 py-2 text-xs"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <TaskStatusBadge status={task.status} task={task} />
                <button
                  type="button"
                  onClick={() => openLinkedTaskConversation(task)}
                  className="truncate text-left font-medium text-foreground hover:text-primary hover:underline"
                >
                  {task.title}
                </button>
                <Badge variant="secondary" size="sm">
                  {targetKind === "bot" ? (
                    <BotIcon className="size-3" />
                  ) : (
                    <FolderGit2Icon className="size-3" />
                  )}
                  <span>{targetLabel}</span>
                </Badge>
                {childTasks.length > 0 ? (
                  <Badge variant="outline" size="sm">
                    {t(`${childTasks.length} subtasks`, `${childTasks.length} 个子任务`)}
                  </Badge>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {canRetryTask(task) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={retryingTaskId === task.id}
                  onClick={() => void handleRetryTask(task.id)}
                >
                  <RotateCcwIcon className="size-3" />
                  {retryingTaskId === task.id ? t("Retrying...", "重试中...") : t("Retry", "重试")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => openLinkedTaskConversation(task)}
              >
                <SendIcon className="size-3" />
                {t("View Details", "查看详情")}
              </Button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const handleResolveProjectAction = async (
    decision: "confirm" | "cancel",
    projectIds?: string[],
    executionMode?: BotProjectExecutionMode,
  ) => {
    setBusyAction(true);
    try {
      await api.resolveThreadProjectAction(rawThreadId, {
        messageId: targetActionMessageId,
        decision,
        ...(projectIds ? { projectIds } : {}),
        ...(executionMode ? { executionMode } : {}),
      });
      setProjectActionDialogOpen(false);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setBusyAction(false);
    }
  };

  const handleRevertAutoMemory = async (memoryId: string, hasPreviousVersion: boolean) => {
    setBusyAutoMemoryId(memoryId);
    try {
      await api.revertMemory(memoryId);
      bumpBotvisEventVersion();
      await refresh();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: hasPreviousVersion
            ? t("Restored previous memory", "已恢复旧版记忆")
            : t("Auto-memory undone", "已撤销自动记忆"),
        }),
      );
    } finally {
      setBusyAutoMemoryId((current) => (current === memoryId ? null : current));
    }
  };

  const handleRestoreAutoMemory = async (memoryId: string) => {
    setBusyAutoMemoryId(memoryId);
    try {
      await api.updateMemory(memoryId, { status: "active" });
      bumpBotvisEventVersion();
      await refresh();
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: t("Memory restored", "已恢复记忆"),
        }),
      );
    } finally {
      setBusyAutoMemoryId((current) => (current === memoryId ? null : current));
    }
  };

  const handleResolveQuickCommand = async (
    proposal: QuickCommandProposal,
    input: ResolveQuickCommandProposalInput,
  ) => {
    setBusyAction(true);
    try {
      await api.resolveQuickCommandProposal(proposal.id, input);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="mt-2.5 space-y-2" data-botvis-thread-message-footer="">
      {citations.length > 0 || ontologyHighlights.length > 0 ? (
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => setCitationsExpanded((prev) => !prev)}
            aria-expanded={citationsExpanded}
            className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground"
          >
            {citationsExpanded ? (
              <ChevronDownIcon className="size-3 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3 shrink-0" />
            )}
            <BrainIcon className="size-3 shrink-0 text-primary" />
            <span>
              {t(
                `${citations.length} memory & ${ontologyHighlights.length} ontology citations`,
                `引用 ${citations.length} 条记忆 · ${ontologyHighlights.length} 个本体实体`,
              )}
            </span>
          </button>

          {citationsExpanded ? (
            <div className="space-y-2 rounded-lg border border-border/70 bg-card/70 p-2.5 text-xs">
              {citations.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-foreground">
                    {t("Memory Citations", "记忆引用")}
                  </div>
                  <div className="space-y-1">
                    {citations.map((citation) => (
                      <div
                        key={`${citation.scope}:${citation.id}`}
                        className="flex items-start gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5"
                      >
                        <Badge variant="outline" size="sm">
                          {t(
                            BOTVIS_V02_LABELS.memoryScopes[citation.scope][0],
                            BOTVIS_V02_LABELS.memoryScopes[citation.scope][1],
                          )}
                        </Badge>
                        <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-foreground">
                          {citation.summary || citation.content}
                          <MemoryCitationDetails citation={citation} />
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {ontologyHighlights.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-foreground">
                      {t("Ontology Highlights", "知识本体实体")}
                    </span>
                    <button
                      type="button"
                      onClick={() => void navigate({ to: "/$", params: { _splat: "ontology" } })}
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                    >
                      <NetworkIcon className="size-3" />
                      {t("Open graph", "查看图谱")}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ontologyHighlights.map((highlight) => (
                      <span
                        key={highlight.entityId}
                        className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 py-0.5 text-[11px]"
                      >
                        <span className="font-medium text-foreground">{highlight.entityName}</span>
                        <span className="text-muted-foreground">({highlight.entityKind})</span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {renderLinkedTasksSection()}

      {choiceCard ? (
        <BotChoiceCardView card={choiceCard} onSubmit={(reply) => props.onSendPrompt(reply)} />
      ) : null}

      {formCard ? (
        <BotFormCardView
          card={formCard}
          onSubmitChat={async (reply, submittedValues, attachments) => {
            try {
              await api.submitThreadForm(rawThreadId, {
                messageId: targetActionMessageId,
                formId: formCard.id,
                values: submittedValues,
                card: formCard,
              });
              bumpBotvisEventVersion();
              await refresh();
            } catch {
              // Still deliver reply to chat even if context persistence fails transiently.
            }
            props.onSendPrompt(reply, attachments);
          }}
          onSubmitMcpTool={async ({ card, values }) => {
            const res = await api.submitThreadForm(rawThreadId, {
              messageId: targetActionMessageId,
              formId: card.id,
              values,
              card,
            });
            bumpBotvisEventVersion();
            await refresh();
            return {
              summary: res.summary,
              notifyChatText: formatMcpFormSubmissionForChat(
                card,
                res.summary,
                res.mcpResult ?? values,
                t("en", "zh") === "zh",
                values,
              ),
            };
          }}
        />
      ) : null}

      {systemReleaseCard ? (
        <BotSystemReleaseCardView card={systemReleaseCard} onChanged={() => void refresh()} />
      ) : null}

      {proactiveCard ? (
        <ProactiveBriefingCardView
          card={proactiveCard}
          busySuggestionId={busyAction ? "busy" : null}
          onResolve={async (suggestion, action, options) => {
            setBusyAction(true);
            try {
              await api.resolveProactiveSuggestion(suggestion.id, {
                action,
                snoozedUntil: options?.snoozedUntil ?? null,
              });
              bumpBotvisEventVersion();
              await refresh();
            } finally {
              setBusyAction(false);
            }
          }}
          onNewChat={(suggestion) => {
            if (!context.bot || context.bot.id !== suggestion.botId) return;
            startBotvisNewChatWithPromptDraft(context.bot.id, proactiveChatDraft(suggestion));
            void navigate({ to: "/$", params: { _splat: "botvis" } });
          }}
          onExecuteAccepted={(suggestion) => {
            if (suggestion.actionPrompt.trim()) {
              props.onSendPrompt(suggestion.actionPrompt);
            }
          }}
          onOpenEvidence={(ref) => {
            const target = resolveProactiveEvidenceTarget(ref);
            if (target.kind === "conversation") {
              selectBotvisBot(context?.bot?.id ?? "bot-default");
              setBotvisDraftConversation(context?.bot?.id ?? "bot-default", false);
              selectBotvisConversation(context?.bot?.id ?? "bot-default", target.conversationId);
              setBotvisWorkspaceMode("bot");
              void navigate({ to: "/$", params: { _splat: "botvis" } });
              return;
            }
            if (target.kind === "thread") {
              void navigate({
                to: "/$environmentId/$threadId",
                params: {
                  environmentId: props.environmentId,
                  threadId: ThreadId.make(target.threadId),
                },
              });
              return;
            }
            if (target.kind === "task") {
              openBotvisTaskDrawer(target.taskId);
              return;
            }
            if (target.kind === "memories") {
              openBotvisBotSettings(context?.bot?.id ?? "bot-default", "memories");
              return;
            }
            if (target.kind === "vault") {
              void navigate({ to: "/$", params: { _splat: "vault" } });
              return;
            }
            if (target.kind === "schedules") {
              void navigate({ to: "/$", params: { _splat: "schedules" } });
            }
          }}
          onOpenSettings={() => openBotvisBotSettings("bot-default", "proactive")}
        />
      ) : null}

      {quickCommandProposal ? (
        <QuickCommandProposalCard
          proposal={quickCommandProposal}
          projects={snapshot.projects}
          busy={busyAction}
          onResolve={handleResolveQuickCommand}
          onViewCommand={(commandId) =>
            openBotvisQuickCommandLogDrawer({
              commandId,
              environmentId: props.environmentId,
            })
          }
        />
      ) : null}

      {messageAutoMemories.length > 0 ? (
        <div className="space-y-1.5" data-botvis-message-auto-memories="">
          {messageAutoMemories.map((memory) => {
            const isZh = t("en", "zh") === "zh";
            const notice = describeAutoMemoryNotice(memory);
            const busy = busyAutoMemoryId === memory.id;
            return (
              <div
                key={memory.id}
                data-botvis-auto-memory-notice={memory.id}
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs",
                  notice.isReverted
                    ? "border-border/60 bg-muted/25 text-muted-foreground"
                    : "border-emerald-500/25 bg-emerald-500/[0.06] text-foreground",
                )}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <BrainIcon
                    className={cn(
                      "size-3.5 shrink-0",
                      notice.isReverted
                        ? "text-muted-foreground"
                        : "text-emerald-600 dark:text-emerald-400",
                    )}
                  />
                  <span className="shrink-0 font-medium">
                    {formatAutoMemoryHeadline(notice.kind, isZh)}
                  </span>
                  <Badge variant="outline" size="sm" className="shrink-0">
                    {formatAutoMemoryScopeLabel(notice.scope, isZh)}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                    {notice.text}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {notice.canRevert ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      data-botvis-auto-memory-undo={memory.id}
                      onClick={() =>
                        void handleRevertAutoMemory(memory.id, notice.hasPreviousVersion)
                      }
                    >
                      <RotateCcwIcon className="size-3" />
                      {busy
                        ? t("Undoing...", "撤销中...")
                        : formatAutoMemoryUndoLabel(notice.hasPreviousVersion, isZh)}
                    </Button>
                  ) : notice.canRestore ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      data-botvis-auto-memory-restore={memory.id}
                      onClick={() => void handleRestoreAutoMemory(memory.id)}
                    >
                      <RotateCcwIcon className="size-3" />
                      {busy ? t("Restoring...", "恢复中...") : t("Restore", "恢复")}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {messageMemoryProposals.length > 0 ? (
        <div className="space-y-2">
          {messageMemoryProposals.map((proposal) => {
            if (proposal.status === "rejected") {
              return (
                <div
                  key={proposal.id}
                  data-botvis-message-memory-proposal={proposal.id}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground"
                >
                  <BrainIcon className="size-3.5 shrink-0" />
                  <span>{t("Memory not saved", "已选择不保存记忆")}</span>
                </div>
              );
            }
            if (proposal.status === "accepted" || proposal.status === "edited") {
              return (
                <div
                  key={proposal.id}
                  data-botvis-message-memory-proposal={proposal.id}
                  className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-2.5 py-1.5 text-xs text-emerald-700 dark:text-emerald-300"
                >
                  <CheckIcon className="size-3.5 shrink-0" />
                  <span className="font-medium">
                    {t("Saved to long-term memory", "已保存为长期记忆")}
                  </span>
                  <Badge variant="outline" size="sm">
                    {getProposalScopeLabel(proposal.targetScope, t)}
                  </Badge>
                  <span className="truncate text-[11px] opacity-85">
                    {proposal.proposedSummary ?? proposal.proposedContent}
                  </span>
                </div>
              );
            }
            return (
              <div
                key={proposal.id}
                data-botvis-message-memory-proposal={proposal.id}
                className="mt-2.5 space-y-2 workspace-card p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-foreground">
                    <BrainIcon className="size-3.5 shrink-0 text-primary" />
                    <span>{t("Save to long-term memory?", "建议保存为长期记忆")}</span>
                  </div>
                  <Badge variant="outline" size="sm">
                    {getProposalScopeLabel(proposal.targetScope, t)}
                  </Badge>
                </div>
                <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                  {proposal.proposedContent}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={busyAction}
                    onClick={() => requestOpenMemoryProposalDialog(proposal.id)}
                  >
                    <CheckIcon className="size-3" />
                    {t("Review & Save", "打开保存表单")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busyAction}
                    onClick={() => {
                      setBusyAction(true);
                      const req = shouldUseGlobalProposalResolve(proposal)
                        ? api.resolveGlobalMemoryProposal(proposal.id, { decision: "accept" })
                        : api.resolveBotMemoryProposal(proposal.botId, proposal.id, {
                            decision: "accept",
                          });
                      void req
                        .then(() => {
                          bumpBotvisEventVersion();
                          return refresh();
                        })
                        .finally(() => setBusyAction(false));
                    }}
                  >
                    {t("Save", "直接保存")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busyAction}
                    onClick={() => {
                      setBusyAction(true);
                      const req = shouldUseGlobalProposalResolve(proposal)
                        ? api.resolveGlobalMemoryProposal(proposal.id, { decision: "reject" })
                        : api.resolveBotMemoryProposal(proposal.botId, proposal.id, {
                            decision: "reject",
                          });
                      void req
                        .then(() => {
                          bumpBotvisEventVersion();
                          return refresh();
                        })
                        .finally(() => setBusyAction(false));
                    }}
                  >
                    <XIcon className="size-3" />
                    {t("Don't save", "不保存")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {projectAction ? (
        <>
          <BotProjectActionInlineCard
            proposal={projectAction}
            projectsById={projectsById}
            busy={busyAction}
            onOpenDialog={() => setProjectActionDialogOpen(true)}
            onCancel={() => void handleResolveProjectAction("cancel")}
            onOpenTask={(taskId) => openBotvisTaskDrawer(taskId)}
          />
          {projectActionDialogOpen && projectAction.status === "pending" ? (
            <BotProjectActionDialog
              key={`${targetActionMessageId}:${projectAction.status}`}
              open
              botName={effectiveBotName}
              proposal={projectAction}
              projects={snapshot.projects}
              submitting={busyAction}
              onOpenChange={setProjectActionDialogOpen}
              onConfirm={(projectIds, executionMode) =>
                void handleResolveProjectAction("confirm", projectIds, executionMode)
              }
              onCancelAction={() => void handleResolveProjectAction("cancel")}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
