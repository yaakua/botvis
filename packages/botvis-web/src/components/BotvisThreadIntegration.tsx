import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";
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
  BotProjectActionProposal,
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
import { AuthOrchestrationOperateScope, type EnvironmentId, ThreadId } from "@t3tools/contracts";

import { deriveThreadPendingBackgroundTasks } from "~/components/ChatView.logic";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type {
  ExperimentalWebChatComposerAccessoryProps,
  ExperimentalWebChatMessageFooterProps,
  ExperimentalWebComposerRecipient,
  ExperimentalWebComposerRecipientContext,
} from "~/product/WebFeature";
import { useProjects, useQuietThreadProjection } from "~/state/entities";
import { createEnvironmentFetch } from "~/state/environmentFetch";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import {
  makeBotSessionNavKey,
  makeThreadSessionNavKey,
  pushSessionNavOrigin,
  type SessionNavEntry,
} from "~/state/sessionNavStack";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import {
  createBotvisApiClient,
  type BotRosterItem,
  type BotvisApiClient,
  type ResolveQuickCommandProposalInput,
} from "../api.ts";
import {
  bumpBotvisEventVersion,
  getBotvisStoreSnapshot,
  openBotvisHostScheduleDrawer,
  openBotvisQuickCommandLogDrawer,
  openBotvisScheduleDrawer,
  openBotvisSessionBackgroundLogDrawer,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisWorkspaceMode,
  subscribeBotvisRefresh,
  syncBotvisBots,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import {
  BOTVIS_V02_LABELS,
  normalizeBotvisLocale,
  useBotvisLocale,
  useBotvisText,
  type BotvisLocale,
} from "../i18n.ts";
import { filterHostScheduledTasksForBot } from "../scheduledTasksAdapter.ts";
import { abandonTask, dismissTasksAttention } from "../taskActions.ts";
import { BotChoiceCardView, extractMessageChoiceCard } from "./BotChoiceCard.tsx";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { BotvisProjectIcon, type BotvisProjectIconTarget } from "./BotvisProjectIdentity.tsx";
import {
  BotProjectActionDialog,
  BotProjectActionInlineCard,
  extractMessageProjectAction,
} from "./BotProjectActionDialog.tsx";
import { BotTaskStatusBar, extractTaskSessionTarget } from "./BotTaskStatusBar.tsx";
import {
  clearBotRightPanelBridgeState,
  makeBotRightPanelThreadKey,
  setBotRightPanelBridgeState,
  type BotRightPanelBridgeState,
} from "./botRightPanelBridge.ts";
import { QuickCommandProposalCard } from "./QuickCommandProposalCard.tsx";
import { extractMessageQuickCommandProposal } from "./quickCommands.logic.ts";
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
  findTurnEnrichmentForMessage,
  hasProjectThreadOverlayContent,
  resolveLinkedTasksForEnrichment,
  summarizeThreadOverlayContext,
  toInboxTask,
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
}

const EMPTY_SNAPSHOT: BotvisSharedSnapshot = {
  bots: [],
  projects: [],
  schedules: [],
  managedProjectIdsByBot: {},
  schedulesByBot: {},
  loaded: false,
};

const sharedSnapshotByEnvKey = new Map<string, BotvisSharedSnapshot>();
const snapshotListeners = new Set<() => void>();
const inFlightSnapshotSyncByEnvKey = new Map<string, Promise<void>>();
const inFlightManagedBotProjects = new Map<string, Promise<void>>();
const inFlightBotSchedules = new Map<string, Promise<void>>();
const baseUrlByEnvironmentId = new Map<string, string>();
let cachedRecipientLocale: BotvisLocale = normalizeBotvisLocale(
  typeof navigator !== "undefined" ? navigator.language : undefined,
);

function normalizeSnapshotEnvKey(environmentId?: EnvironmentId | null): string {
  if (environmentId !== undefined) {
    return environmentId ? String(environmentId) : "";
  }
  const activeId = getBotvisStoreSnapshot().activeEnvironmentId;
  return activeId ? String(activeId) : "";
}

function getSharedSnapshotForEnvKey(envKey: string): BotvisSharedSnapshot {
  return sharedSnapshotByEnvKey.get(envKey) ?? EMPTY_SNAPSHOT;
}

function notifySnapshotListeners(): void {
  for (const listener of snapshotListeners) {
    listener();
  }
}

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
  const envKey = normalizeSnapshotEnvKey(options?.environmentId);
  const current = getSharedSnapshotForEnvKey(envKey);
  if (current.loaded && !options?.force) return;
  const existingInFlight = inFlightSnapshotSyncByEnvKey.get(envKey);
  if (existingInFlight && !options?.force) {
    await existingInFlight;
    return;
  }
  const run = (async () => {
    try {
      const [bots, projects, schedules] = await Promise.all([
        api.listBots().catch(() => null),
        api.searchProjects().catch(() => null),
        api.listSchedules().catch(() => null),
      ]);
      if (bots === null && projects === null && schedules === null) return;
      const latest = getSharedSnapshotForEnvKey(envKey);
      sharedSnapshotByEnvKey.set(envKey, {
        ...latest,
        bots: bots ?? latest.bots,
        projects: projects ?? latest.projects,
        schedules: schedules ?? latest.schedules,
        loaded: true,
      });
      const activeEnvKey = normalizeSnapshotEnvKey();
      if (bots !== null && envKey === activeEnvKey) {
        syncBotvisBots(bots);
      }
      notifySnapshotListeners();
    } catch {
      // Leave snapshot intact on transient errors.
    }
  })().finally(() => {
    if (inFlightSnapshotSyncByEnvKey.get(envKey) === run) {
      inFlightSnapshotSyncByEnvKey.delete(envKey);
    }
  });
  inFlightSnapshotSyncByEnvKey.set(envKey, run);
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
  const envKey = normalizeSnapshotEnvKey(options?.environmentId);
  const current = getSharedSnapshotForEnvKey(envKey);
  if (!options?.force && current.managedProjectIdsByBot[botId]) return;
  const inFlightKey = `${envKey}::${botId}`;
  if (inFlightManagedBotProjects.has(inFlightKey)) return;
  const run = api
    .getBotProjects(botId)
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
  const envKey = normalizeSnapshotEnvKey(options?.environmentId);
  const current = getSharedSnapshotForEnvKey(envKey);
  if (!options?.force && current.schedulesByBot[botId]) return;
  const inFlightKey = `${envKey}::${botId}`;
  if (inFlightBotSchedules.has(inFlightKey)) return;
  const run = api
    .listBotSchedules(botId)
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

interface ThreadContextCacheState {
  readonly byExactKey: Readonly<Record<string, ThreadBotvisContextResponse | null>>;
  readonly latestByThreadId: Readonly<Record<string, ThreadBotvisContextResponse | null>>;
  readonly projectHintByThreadId: Readonly<Record<string, string | null>>;
}

let threadContextCache: ThreadContextCacheState = {
  byExactKey: {},
  latestByThreadId: {},
  projectHintByThreadId: {},
};

const threadContextListeners = new Set<() => void>();
const inFlightThreadContext = new Map<string, Promise<ThreadBotvisContextResponse | null>>();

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

function notifyThreadContextListeners(): void {
  for (const listener of threadContextListeners) {
    listener();
  }
}

function subscribeThreadContextStore(listener: () => void): () => void {
  threadContextListeners.add(listener);
  return () => {
    threadContextListeners.delete(listener);
  };
}

function getThreadContextSnapshot(): ThreadContextCacheState {
  return threadContextCache;
}

export async function refreshBotvisThreadContext(
  api: BotvisApiClient,
  threadId: string,
  projectId?: string | null,
  environmentId?: EnvironmentId | null,
): Promise<ThreadBotvisContextResponse | null> {
  const trimmedThreadId = threadId.trim();
  if (!trimmedThreadId || trimmedThreadId.startsWith("botvis:draft:")) {
    return null;
  }

  const latestKey = makeThreadLatestKey(trimmedThreadId, environmentId);
  const effectiveProjectId =
    projectId?.trim() ||
    threadContextCache.projectHintByThreadId[latestKey] ||
    threadContextCache.projectHintByThreadId[trimmedThreadId] ||
    null;
  const key = makeThreadContextKey(trimmedThreadId, effectiveProjectId, environmentId);
  const existingInFlight = inFlightThreadContext.get(key);
  if (existingInFlight) {
    return existingInFlight;
  }

  const request = api
    .getThreadContext(trimmedThreadId, effectiveProjectId)
    .then((response) => {
      threadContextCache = {
        byExactKey: {
          ...threadContextCache.byExactKey,
          [key]: response,
        },
        latestByThreadId: {
          ...threadContextCache.latestByThreadId,
          [latestKey]: response,
        },
        projectHintByThreadId: {
          ...threadContextCache.projectHintByThreadId,
          ...(effectiveProjectId !== null ? { [latestKey]: effectiveProjectId } : {}),
        },
      };
      notifyThreadContextListeners();
      return response;
    })
    .catch(() => null)
    .finally(() => {
      if (inFlightThreadContext.get(key) === request) {
        inFlightThreadContext.delete(key);
      }
    });

  inFlightThreadContext.set(key, request);
  return request;
}

export function useBotvisThreadContext(
  threadId: string | null | undefined,
  projectId?: string | null | undefined,
  environmentId?: EnvironmentId | null | undefined,
): {
  readonly context: ThreadBotvisContextResponse | null;
  readonly refresh: () => Promise<void>;
} {
  const api = useBotvisApi(environmentId);
  const state = useSyncExternalStore(
    subscribeThreadContextStore,
    getThreadContextSnapshot,
    getThreadContextSnapshot,
  );
  const normalizedThreadId = threadId?.trim() ?? "";
  const normalizedProjectId = projectId?.trim() ?? null;

  const refresh = useCallback(async () => {
    if (!normalizedThreadId || normalizedThreadId.startsWith("botvis:draft:")) return;
    await refreshBotvisThreadContext(api, normalizedThreadId, normalizedProjectId, environmentId);
  }, [api, environmentId, normalizedProjectId, normalizedThreadId]);

  useBotvisRefreshEffect(refresh, environmentId);

  const context = useMemo(() => {
    if (!normalizedThreadId || normalizedThreadId.startsWith("botvis:draft:")) {
      return null;
    }
    const exactKey = makeThreadContextKey(normalizedThreadId, normalizedProjectId, environmentId);
    const latestKey = makeThreadLatestKey(normalizedThreadId, environmentId);
    return state.byExactKey[exactKey] ?? state.latestByThreadId[latestKey] ?? null;
  }, [
    environmentId,
    normalizedProjectId,
    normalizedThreadId,
    state.byExactKey,
    state.latestByThreadId,
  ]);

  return { context, refresh };
}

interface DispatchedTargetRecord {
  readonly botId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly taskId?: string | undefined;
}

const lastDispatchedTargetByRecipientId = new Map<string, DispatchedTargetRecord>();

function getBotvisApiForEnvironment(environmentId: EnvironmentId): BotvisApiClient {
  const baseUrl = baseUrlByEnvironmentId.get(String(environmentId)) ?? "";
  return createBotvisApiClient({ baseUrl, fetchImpl: createEnvironmentFetch(environmentId) });
}

export function subscribeBotvisComposerRecipients(
  environmentId: EnvironmentId,
  onChange: () => void,
): () => void {
  const envKey = String(environmentId);
  const api = getBotvisApiForEnvironment(environmentId);
  void ensureBotvisSnapshotSynced(api, { environmentId });

  const stopSnapshot = subscribeSharedSnapshot(onChange);
  const stopContext = subscribeThreadContextStore(onChange);
  const stopRefresh = subscribeBotvisRefresh(() => {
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
  };
}

type RecipientIconComponent = ComponentType<{ readonly className?: string }>;

const botRecipientIconCache = new Map<string, RecipientIconComponent>();
const projectRecipientIconCache = new Map<string, RecipientIconComponent>();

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
  botRecipientIconCache.set(cacheKey, BotRecipientIcon);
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
  projectRecipientIconCache.set(cacheKey, ProjectRecipientIcon);
  return ProjectRecipientIcon;
}

export function botvisComposerRecipients(
  context: ExperimentalWebComposerRecipientContext,
): ReadonlyArray<ExperimentalWebComposerRecipient> {
  const envKey = String(context.environmentId);
  const api = getBotvisApiForEnvironment(context.environmentId);
  const snapshot = getSharedSnapshotForEnvKey(envKey);
  if (!snapshot.loaded) {
    void ensureBotvisSnapshotSynced(api, { environmentId: context.environmentId });
  }

  const rawThreadId = context.threadId ? String(context.threadId) : null;
  const latestKey = rawThreadId ? makeThreadLatestKey(rawThreadId, context.environmentId) : null;
  const threadCtx = latestKey ? (threadContextCache.latestByThreadId[latestKey] ?? null) : null;
  const currentBotId =
    threadCtx?.bot?.id ??
    (rawThreadId?.startsWith("botvis:draft:") ? rawThreadId.slice("botvis:draft:".length) : null);
  const currentProjectId =
    threadCtx?.project?.id ??
    (latestKey ? (threadContextCache.projectHintByThreadId[latestKey] ?? null) : null);
  const currentWorkspaceRoot = threadCtx?.project?.workspaceRoot ?? null;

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
    sendToBot: async (bot, text) => {
      const targetThreadId =
        rawThreadId && !rawThreadId.startsWith("botvis:draft:") ? rawThreadId : "botvis:global";
      // Do NOT pass the current Bot's conversationId as the target Bot's conversationId;
      // targetThreadId already identifies the calling thread for sourceThreadId tracking,
      // and the server will reuse or create a conversation owned by `bot.id`.
      const result = await api.dispatchThreadMention(targetThreadId, {
        targetType: "bot",
        botId: bot.id,
        ...(currentProjectId ? { projectId: currentProjectId } : {}),
        prompt: text,
      });
      if (result.kind === "bot") {
        lastDispatchedTargetByRecipientId.set(`botvis-bot:${bot.id}`, {
          botId: result.botId,
          conversationId: result.conversationId,
          taskId: result.taskId,
        });
      }
      bumpBotvisEventVersion(context.environmentId);
      if (rawThreadId && !rawThreadId.startsWith("botvis:draft:")) {
        await refreshBotvisThreadContext(api, rawThreadId, currentProjectId, context.environmentId);
      }
      return { repliesHere: false };
    },
    openBot: (bot, actionCtx) => {
      const target = lastDispatchedTargetByRecipientId.get(`botvis-bot:${bot.id}`);
      selectBotvisBot(bot.id);
      if (target?.conversationId) {
        selectBotvisConversation(bot.id, target.conversationId);
      }
      setBotvisWorkspaceMode("bot");
      void actionCtx.navigate({ to: "/$", params: { _splat: "botvis" } });
    },
    sendToProject: async (project, text) => {
      const targetThreadId =
        rawThreadId && !rawThreadId.startsWith("botvis:draft:")
          ? rawThreadId
          : `botvis:project:${project.id}`;
      const result = await api.dispatchThreadMention(targetThreadId, {
        targetType: "project",
        projectId: project.id,
        prompt: text,
      });
      if (result.kind === "project" && !result.awaitingConfirmation) {
        lastDispatchedTargetByRecipientId.set(`botvis-project:${project.id}`, {
          taskId: result.taskId,
        });
      }
      bumpBotvisEventVersion();
      if (rawThreadId && !rawThreadId.startsWith("botvis:draft:")) {
        await refreshBotvisThreadContext(api, rawThreadId, currentProjectId);
      }
      return {
        repliesHere: result.kind === "project" && result.awaitingConfirmation,
      };
    },
    openProject: (project, actionCtx) => {
      const target = lastDispatchedTargetByRecipientId.get(`botvis-project:${project.id}`);
      if (target?.taskId) {
        openBotvisTaskDrawer(target.taskId);
      } else {
        setBotvisWorkspaceMode("projects");
      }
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
): void {
  const api = useBotvisApi(environmentId);
  const locale = useBotvisLocale();
  const baseUrl = useEnvironmentHttpBaseUrl(environmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps non-hook recipient provider synced with mounted environment HTTP base URL, locale, and project hint
  useEffect(() => {
    const localeChanged = cachedRecipientLocale !== locale;
    cachedRecipientLocale = locale;
    baseUrlByEnvironmentId.set(String(environmentId), baseUrl ?? "");
    if (threadId && projectId) {
      const latestKey = makeThreadLatestKey(threadId, environmentId);
      threadContextCache = {
        ...threadContextCache,
        projectHintByThreadId: {
          ...threadContextCache.projectHintByThreadId,
          [latestKey]: projectId,
        },
      };
    }
    if (localeChanged) {
      notifySnapshotListeners();
    }
    void ensureBotvisSnapshotSynced(api, { environmentId });
  }, [api, baseUrl, environmentId, locale, projectId, threadId]);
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
  readonly botId: string;
  readonly conversationId: string | null;
  readonly conversations?: ReadonlyArray<Conversation> | undefined;
  readonly context: ThreadBotvisContextResponse | null;
  readonly projects: ReadonlyArray<ProjectInstance>;
  readonly projectsById: ReadonlyMap<string, ProjectInstance>;
  readonly pendingProposalCount: number;
  readonly pendingApprovalCount: number;
  readonly onInsertPrompt: (text: string) => void;
  readonly onOpenChangedFiles?: (() => void) | undefined;
  readonly onRefreshContext: () => Promise<void>;
}) {
  const t = useBotvisText();
  const navigate = useNavigate();
  const api = useBotvisApi(props.environmentId);
  const botStore = useBotvisStore();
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

  const threadProjection =
    useQuietThreadProjection({
      environmentId: props.environmentId,
      threadId: props.threadId,
    })?.projection ?? null;
  const hostProjects = useProjects();
  const hostScheduledTasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({
      environmentId: props.environmentId,
      input: {},
    }),
  );
  const { onInsertPrompt, onRefreshContext } = props;
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const loadBotPanelData = useCallback(async () => {
    const targetBotId = props.botId;
    const [tasksRes, schedulesRes, qcRes, qcProposalsRes, botProjectsRes, bgRunsRes] =
      await Promise.all([
        api.listInboxTasks({ botId: targetBotId }).catch(() => null),
        api.listBotSchedules(targetBotId).catch(() => null),
        api.listQuickCommands({ botId: targetBotId }).catch(() => null),
        api.listQuickCommandProposals({ botId: targetBotId, status: "pending" }).catch(() => null),
        api.getBotProjects(targetBotId).catch(() => null),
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
      const entries = await Promise.all(
        schedulesRes.map(async (schedule) => {
          const list = await api
            .listScheduleOccurrences(schedule.id)
            .catch(() => [] as ScheduleOccurrence[]);
          return [schedule.id, list] as const;
        }),
      );
      const nextOccurrences = new Map(entries);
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
  }, [api, props.botId]);

  useBotvisRefreshEffect(loadBotPanelData, props.environmentId);

  const mergedBotTasks = useMemo(() => {
    const map = new Map<string, ReturnType<typeof convertTasksToInboxTasks>[number]>();
    for (const item of botTasks) {
      map.set(item.id, item);
    }
    if (props.context) {
      for (const task of convertTasksToInboxTasks(props.context.tasks)) {
        map.set(task.id, task);
      }
    }
    return Array.from(map.values());
  }, [botTasks, props.context]);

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
        pushSessionNavOrigin(origin, makeBotSessionNavKey(props.botId, target.conversationId));
        selectBotvisConversation(props.botId, target.conversationId);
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
      botTasks: mergedBotTasks,
      botSchedules,
      hostScheduledTasks: botHostScheduledTasks,
      scheduleOccurrencesById,
      projectsById: props.projectsById,
      pendingProposalCount: props.pendingProposalCount,
      pendingApprovalCount: props.pendingApprovalCount,
      currentConversationId: props.conversationId,
      onOpenSession,
      onOpenTaskDetail,
      onOpenScheduleDetail,
      onEditSchedule,
      onOpenHostScheduleDetail,
      onEditHostSchedule,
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
    }),
    [
      abandoningTaskId,
      dismissingAttention,
      activeQuickCommandRuns,
      botHostScheduledTasks,
      botSchedules,
      busyBackgroundTaskId,
      effectiveManagedProjects,
      effectiveQuickCommandProposals,
      handleAbandonCb,
      handleDismissAttentionCb,
      handleOpenQuickCommandLogsCb,
      handleRestartBackgroundTaskCb,
      handleStopBackgroundTaskCb,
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
      props.botId,
      props.conversationId,
      props.pendingApprovalCount,
      props.pendingProposalCount,
      props.projects,
      props.projectsById,
      quickCommands,
      scheduleOccurrencesById,
      sessionBackgroundTasks,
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

  return (
    <BotTaskStatusBar
      environmentId={props.environmentId}
      threadId={props.threadId}
      layout="sidebar"
      botTasks={mergedBotTasks}
      botSchedules={botSchedules}
      hostScheduledTasks={botHostScheduledTasks}
      scheduleOccurrencesById={scheduleOccurrencesById}
      projectsById={props.projectsById}
      pendingProposalCount={props.pendingProposalCount}
      pendingApprovalCount={props.pendingApprovalCount}
      currentConversationId={props.conversationId}
      onOpenSession={onOpenSession}
      onOpenTaskDetail={onOpenTaskDetail}
      onOpenScheduleDetail={onOpenScheduleDetail}
      onEditSchedule={onEditSchedule}
      onOpenHostScheduleDetail={onOpenHostScheduleDetail}
      onEditHostSchedule={onEditHostSchedule}
      onOpenAllSchedules={onOpenAllSchedules}
      onOpenBotSchedules={onOpenBotSchedules}
      onAbandonTask={handleAbandonCb}
      abandoningTaskId={abandoningTaskId}
      onDismissAttention={handleDismissAttentionCb}
      dismissingAttention={dismissingAttention}
      onOpenAllTasks={onOpenAllTasks}
      botId={props.botId}
      quickCommands={quickCommands}
      activeQuickCommandRuns={activeQuickCommandRuns}
      pendingQuickCommandProposals={effectiveQuickCommandProposals}
      managedProjects={effectiveManagedProjects}
      allProjects={props.projects}
      onOpenQuickCommandLogs={handleOpenQuickCommandLogsCb}
      onQuickCommandsChanged={loadBotPanelData}
      sessionBackgroundTasks={sessionBackgroundTasks}
      busyBackgroundTaskId={busyBackgroundTaskId}
      onStopSessionBackgroundTask={handleStopBackgroundTaskCb}
      onRestartSessionBackgroundTask={handleRestartBackgroundTaskCb}
      onOpenSessionBackgroundLogs={onOpenSessionBackgroundLogs}
      onOpenChangedFiles={props.onOpenChangedFiles}
    />
  );
}

function MemoryProposalsInlineBar(props: {
  readonly proposals: ReadonlyArray<MemoryProposal>;
  readonly busyId: string | null;
  readonly onResolve: (proposal: MemoryProposal, decision: "accept" | "reject") => void;
}) {
  const t = useBotvisText();
  if (props.proposals.length === 0) return null;

  return (
    <div className="space-y-1.5" data-botvis-memory-proposals="">
      {props.proposals.map((proposal) => {
        const busy = props.busyId === proposal.id;
        return (
          <div
            key={proposal.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2 text-xs"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                <span>{t("Memory proposal", "待确认记忆提议")}</span>
                <Badge variant="outline" size="sm">
                  {getProposalScopeLabel(proposal.targetScope, t)}
                </Badge>
              </div>
              <p className="line-clamp-2 text-[11px] text-muted-foreground">
                {proposal.proposedSummary ?? proposal.proposedContent}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => props.onResolve(proposal, "accept")}
              >
                <CheckIcon className="size-3" />
                {t("Approve", "同意")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => props.onResolve(proposal, "reject")}
              >
                <XIcon className="size-3" />
                {t("Reject", "拒绝")}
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

  useSyncBotvisComposerMetadata(props.environmentId, rawThreadId, rawProjectId);

  const { context, refresh } = useBotvisThreadContext(
    rawThreadId,
    rawProjectId,
    props.environmentId,
  );
  const [busyMemoryId, setBusyMemoryId] = useState<string | null>(null);
  const [busyQuickCommandId, setBusyQuickCommandId] = useState<string | null>(null);
  const [activeProjectAction, setActiveProjectAction] = useState<{
    readonly messageId: string;
    readonly proposal: BotProjectActionProposal;
  } | null>(null);
  const [submittingProjectAction, setSubmittingProjectAction] = useState(false);

  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project] as const)),
    [snapshot.projects],
  );
  const botsById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );

  const summary = useMemo(() => summarizeThreadOverlayContext(context), [context]);

  const handleResolveMemory = async (proposal: MemoryProposal, decision: "accept" | "reject") => {
    setBusyMemoryId(proposal.id);
    try {
      if (proposal.botId) {
        await api.resolveBotMemoryProposal(proposal.botId, proposal.id, { decision });
      } else {
        await api.resolveGlobalMemoryProposal(proposal.id, { decision });
      }
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setBusyMemoryId(null);
    }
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

  const handleResolveProjectAction = async (
    messageId: string,
    decision: "confirm" | "cancel",
    projectIds?: string[],
    executionMode?: BotProjectExecutionMode,
  ) => {
    setSubmittingProjectAction(true);
    try {
      await api.resolveThreadProjectAction(rawThreadId, {
        messageId,
        decision,
        ...(projectIds ? { projectIds } : {}),
        ...(executionMode ? { executionMode } : {}),
      });
      setActiveProjectAction(null);
      bumpBotvisEventVersion();
      await refresh();
    } finally {
      setSubmittingProjectAction(false);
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
    const sessionTarget = extractTaskSessionTarget(toInboxTask(task));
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
    if (task.assignedBotId) {
      const targetConvId =
        sessionTarget?.kind === "conversation"
          ? sessionTarget.conversationId
          : (task.sourceConversationId ?? null);
      pushSessionNavOrigin(currentOrigin, makeBotSessionNavKey(task.assignedBotId, targetConvId));
      selectBotvisBot(task.assignedBotId);
      if (targetConvId) {
        selectBotvisConversation(task.assignedBotId, targetConvId);
      }
      setBotvisWorkspaceMode("bot");
      void navigate({ to: "/$", params: { _splat: "botvis" } });
      return;
    }
    if (sessionTarget?.kind === "thread") {
      pushSessionNavOrigin(
        currentOrigin,
        makeThreadSessionNavKey(props.environmentId, sessionTarget.threadId),
      );
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: props.environmentId,
          threadId: ThreadId.make(sessionTarget.threadId),
        },
      });
      return;
    }
    openBotvisTaskDrawer(task.id);
  };

  const effectiveBotId = props.botId ?? context?.bot?.id ?? null;
  const effectiveBotName =
    context?.bot?.name ??
    (effectiveBotId ? botsById.get(effectiveBotId)?.name : undefined) ??
    t("Bot", "Bot");

  if (
    props.isBotMode
      ? summary.pendingProjectActions.length === 0 &&
        summary.pendingMemoryProposals.length === 0 &&
        !activeProjectAction
      : !hasProjectThreadOverlayContent(context)
  ) {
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
            {summary.tasks.map((task) => {
              const targetBot = task.assignedBotId ? botsById.get(task.assignedBotId) : undefined;
              const targetProject = task.primaryProjectId
                ? projectsById.get(task.primaryProjectId)
                : undefined;
              return (
                <div
                  key={task.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-background/80 px-2 py-0.5"
                >
                  <TaskStatusBadge status={task.status} />
                  <button
                    type="button"
                    onClick={() => openTaskConversation(task)}
                    className="max-w-44 truncate text-left font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {task.title}
                  </button>
                  {targetBot || targetProject ? (
                    <span className="text-[11px] text-muted-foreground">
                      {targetBot ? `@${targetBot.name}` : targetProject?.name}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => openTaskConversation(task)}
                    className="text-[11px] text-primary hover:underline"
                  >
                    {t("Details", "详情")}
                  </button>
                  {canRetryTask(task) ? (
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

          {summary.pendingProjectActions.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setActiveProjectAction(summary.pendingProjectActions[0] ?? null)}
            >
              <FolderGit2Icon className="size-3 text-primary" />
              {t(
                `Confirm project action (${summary.pendingProjectActions.length})`,
                `待确认跨项目操作（${summary.pendingProjectActions.length}）`,
              )}
            </Button>
          ) : null}
        </div>
      ) : null}

      {props.isBotMode && summary.pendingProjectActions.length > 0 ? (
        <div className="space-y-1.5">
          {summary.pendingProjectActions.map((item) => (
            <div
              key={item.messageId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <FolderGit2Icon className="size-3.5 shrink-0 text-warning-foreground" />
                <span className="truncate font-medium text-foreground">
                  {t(
                    `Confirm project dispatch: ${item.proposal.title}`,
                    `待确认项目派发：${item.proposal.title}`,
                  )}
                </span>
              </div>
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => setActiveProjectAction(item)}
              >
                {t("Select Projects", "选择项目并确认")}
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <MemoryProposalsInlineBar
        proposals={summary.pendingMemoryProposals}
        busyId={busyMemoryId}
        onResolve={(proposal, decision) => void handleResolveMemory(proposal, decision)}
      />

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

      {activeProjectAction ? (
        <BotProjectActionDialog
          key={activeProjectAction.messageId}
          open
          botName={effectiveBotName}
          proposal={activeProjectAction.proposal}
          projects={snapshot.projects}
          submitting={submittingProjectAction}
          onOpenChange={(open) => {
            if (!open) setActiveProjectAction(null);
          }}
          onConfirm={(projectIds, executionMode) =>
            void handleResolveProjectAction(
              activeProjectAction.messageId,
              "confirm",
              projectIds,
              executionMode,
            )
          }
          onCancelAction={() =>
            void handleResolveProjectAction(activeProjectAction.messageId, "cancel")
          }
        />
      ) : null}
    </div>
  );
}

export function BotvisThreadMessageFooter(props: ExperimentalWebChatMessageFooterProps) {
  const t = useBotvisText();
  const navigate = useNavigate();
  const api = useBotvisApi(props.environmentId);
  const snapshot = useBotvisSharedSnapshot(props.environmentId);
  const rawThreadId = String(props.threadId);
  const rawMessageId = String(props.messageId);
  const rawRunId = props.runId ? String(props.runId) : null;

  const { context, refresh } = useBotvisThreadContext(rawThreadId, null, props.environmentId);
  const projection =
    useQuietThreadProjection({
      environmentId: props.environmentId,
      threadId: props.threadId,
    })?.projection ?? null;

  const [citationsExpanded, setCitationsExpanded] = useState(false);
  const [projectActionDialogOpen, setProjectActionDialogOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project] as const)),
    [snapshot.projects],
  );
  const botsById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );

  const enrichment = useMemo(
    () =>
      findTurnEnrichmentForMessage({
        enrichments: context?.turnEnrichments ?? [],
        messageId: rawMessageId,
        runId: rawRunId,
        runs: projection?.runs,
      }),
    [context?.turnEnrichments, projection?.runs, rawMessageId, rawRunId],
  );

  const legacyFallback = useMemo(() => {
    const legacy = context?.legacyMessages.find((msg) => msg.id === rawMessageId);
    if (!legacy?.metadata) return null;
    const meta = legacy.metadata;
    return {
      choiceCard: extractMessageChoiceCard(meta),
      projectAction: extractMessageProjectAction(meta),
      quickCommandProposal: extractMessageQuickCommandProposal(meta),
    };
  }, [context?.legacyMessages, rawMessageId]);

  const citations = enrichment?.citations ?? [];
  const ontologyHighlights = enrichment?.ontologyHighlights ?? [];
  const choiceCard = enrichment?.choiceCard ?? legacyFallback?.choiceCard ?? null;
  const projectAction = enrichment?.projectAction ?? legacyFallback?.projectAction ?? null;

  const directProposal =
    enrichment?.quickCommandProposal ?? legacyFallback?.quickCommandProposal ?? null;
  const targetQuickCommandProposalId =
    directProposal?.id ?? enrichment?.quickCommandProposalIds?.[0] ?? null;
  const quickCommandProposalsList = context?.quickCommandProposals;
  const quickCommandProposal = useMemo(() => {
    if (targetQuickCommandProposalId && quickCommandProposalsList) {
      const liveMatch = quickCommandProposalsList.find(
        (p) => p.id === targetQuickCommandProposalId,
      );
      if (liveMatch) return liveMatch;
    }
    return directProposal;
  }, [directProposal, quickCommandProposalsList, targetQuickCommandProposalId]);

  const linkedTasks = useMemo(
    () =>
      resolveLinkedTasksForEnrichment({
        enrichment,
        tasks: context?.tasks ?? [],
        botsById,
        projectsById,
      }),
    [botsById, context?.tasks, enrichment, projectsById],
  );

  const hasContent =
    citations.length > 0 ||
    ontologyHighlights.length > 0 ||
    linkedTasks.length > 0 ||
    choiceCard !== null ||
    quickCommandProposal !== null ||
    projectAction !== null;

  if (!hasContent) {
    return null;
  }

  const targetActionMessageId = enrichment?.messageId ?? rawMessageId;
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

      {linkedTasks.length > 0 ? (
        <div className="space-y-1.5" data-botvis-linked-tasks="">
          {linkedTasks.map(({ task, childTasks, targetKind, targetLabel }) => {
            const sessionTarget = extractTaskSessionTarget(toInboxTask(task));
            const openTaskConversation = () => {
              const currentOrigin: SessionNavEntry =
                props.isBotMode && context?.bot?.id
                  ? {
                      kind: "bot",
                      botId: context.bot.id,
                      conversationId: context.conversationId ?? null,
                      title: projection?.thread.title?.trim() || effectiveBotName,
                      ownerKind: "bot",
                      ownerLabel: effectiveBotName,
                    }
                  : {
                      kind: "thread",
                      environmentId: props.environmentId,
                      threadId: rawThreadId,
                      title:
                        projection?.thread.title?.trim() || context?.project?.name || rawThreadId,
                      ownerKind: rawThreadId.startsWith("botvis:conv:") ? "bot" : "project",
                      ownerLabel: rawThreadId.startsWith("botvis:conv:")
                        ? effectiveBotName
                        : context?.project?.name || t("Project", "项目"),
                    };
              if (task.assignedBotId) {
                const targetConvId =
                  sessionTarget?.kind === "conversation"
                    ? sessionTarget.conversationId
                    : (task.sourceConversationId ?? null);
                pushSessionNavOrigin(
                  currentOrigin,
                  makeBotSessionNavKey(task.assignedBotId, targetConvId),
                );
                selectBotvisBot(task.assignedBotId);
                if (targetConvId) {
                  selectBotvisConversation(task.assignedBotId, targetConvId);
                }
                setBotvisWorkspaceMode("bot");
                void navigate({ to: "/$", params: { _splat: "botvis" } });
                return;
              }
              if (sessionTarget?.kind === "thread") {
                pushSessionNavOrigin(
                  currentOrigin,
                  makeThreadSessionNavKey(props.environmentId, sessionTarget.threadId),
                );
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: {
                    environmentId: props.environmentId,
                    threadId: ThreadId.make(sessionTarget.threadId),
                  },
                });
                return;
              }
              openBotvisTaskDrawer(task.id);
            };
            return (
              <div
                key={task.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/80 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <TaskStatusBadge status={task.status} />
                    <button
                      type="button"
                      onClick={openTaskConversation}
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
                      {retryingTaskId === task.id
                        ? t("Retrying...", "重试中...")
                        : t("Retry", "重试")}
                    </Button>
                  ) : null}
                  <Button type="button" size="xs" variant="outline" onClick={openTaskConversation}>
                    <SendIcon className="size-3" />
                    {t("View Details", "查看详情")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {choiceCard ? (
        <BotChoiceCardView card={choiceCard} onSubmit={(reply) => props.onSendPrompt(reply)} />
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
          {projectActionDialogOpen ? (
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
