import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NewBotScheduleDialog } from "./NewBotScheduleDialog.tsx";
import { openCommandPalette } from "~/commandPaletteBus";
import { useNavigate } from "@tanstack/react-router";
import {
  CalendarClockIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  PlayIcon,
  StoreIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  CpuIcon,
  FileArchiveIcon,
  FileDiffIcon,
  GitBranchIcon,
  HeadphonesIcon,
  LayoutGridIcon,
  LogInIcon,
  MessageSquareIcon,
  RocketIcon,
  RotateCcwIcon,
  ServerIcon,
  SparklesIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { botConversationThreadId } from "@botvis/contracts";
import { isDevLocalAiApp, isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import { BotFormCardView } from "./BotFormCard.tsx";
import {
  buildBotWelcomeForm,
  resolveBotEmptyWelcomeState,
} from "@t3tools/client-runtime/bot-welcome";
import type {
  BotProjectExecutionMode,
  BotStarterPrompt,
  ChatGptDotBindingWithRuntime,
  ChatGptDotMessage,
  Conversation,
  ManagedSystem,
  ManagedSystemRepoDiff,
  ProjectInstance,
} from "@botvis/contracts";
import { ThreadId, type ModelSelection, type RuntimeMode } from "@t3tools/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import ChatView, { type ChatViewBotModeConfig } from "~/components/ChatView";
import { SessionErrorBoundary } from "~/components/SessionErrorBoundary";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { subscribeDocumentReturn } from "~/lib/documentActivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { welcomeAgentState } from "~/onboarding/welcomePage.logic";
import { useQuietThreadProjection } from "~/state/entities";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { webReadLaterStore } from "~/state/readLaterStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { openManagedApp } from "./managedAppLaunch.ts";
import { useRightPanelStore } from "~/rightPanelStore";
import { useUiStateStore } from "~/uiStateStore";

import type { BotRosterItem } from "../api.ts";
import {
  bumpBotvisEventVersion,
  openBotvisWelcomeOnboarding,
  setBotvisSettingsOpen,
  syncBotvisAccountSummary,
  useBotvisApi,
  useBotvisBaseUrl,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { isScheduleChildConversationId } from "../hubSelection.ts";
import { localizeBuiltInBotDescription, useBotvisLocale, useBotvisText } from "../i18n.ts";
import {
  buildDefaultBotGuidedEntries,
  isDefaultBotUsingBuiltInCopy,
  resolveDefaultBotWelcomeIntro,
  shouldShowManagedSystemQuickEntry,
  type DefaultBotGuidedEntry,
  type DefaultBotGuidedEntryId,
} from "./defaultBotEmptyState.logic.ts";
import { BotChatChangedFilesDrawer } from "./BotChatChangedFilesDrawer.tsx";
import { BotConnectorGapBanner } from "./BotConnectorGapBanner.tsx";
import { aggregateThreadChangedFiles } from "./BotChatChangedFilesDrawer.logic.ts";
import { isThreadStatusRunning } from "./botLiveStatus.logic.ts";
import { BotProjectActionDialog } from "./BotProjectActionDialog.tsx";
import {
  BotSystemOnboardingCard,
  buildManagedSystemOnboardingPrompt,
  buildOneOffScriptOnboardingPrompt,
} from "./BotSystemOnboardingCard.tsx";
import { EmbeddedAppView } from "./EmbeddedAppView.tsx";
import { BotDeclarativeWorkbench } from "./BotDeclarativeWorkbench.tsx";
import { DeveloperBotWorkbenchBar } from "./DeveloperBotWorkbenchBar.tsx";
import { ChatGptDotConversationBar } from "./ChatGptDotSettings.tsx";
import {
  convertChatGptDotMessagesToTimelineEntries,
  extractChatGptDotBindingId,
  isChatGptDotCompanionBot,
} from "./ChatGptDotSettings.logic.ts";
import {
  normalizeBotUiSurfaceMode,
  resolveBotUiSurface,
  type ActiveBotUiSurfaceMode,
} from "./botvisBridge.logic.ts";

import { RunStreamResumeStrip, useRunStreamResume } from "./useRunStreamResume.tsx";
import { BotComposerToolsMenu } from "./BotComposerToolsMenu.tsx";
import {
  BOT_CONNECTORS_SURFACE_ID,
  BOT_SYSTEMS_SURFACE_ID,
  dismissScheduleAlertKeys,
} from "./BotTaskStatusBar.logic.ts";
import { StoreAppAvatar } from "./StoreAppAvatar.tsx";
import { BotvisBotAvatar, StoreSourceLabel } from "./BotvisBotAvatar.tsx";
import { resolveBotCharacterState } from "./BotvisSidebarSection.logic.ts";
import { buildViewedConversationReadPlan } from "./BotvisTasksSidebarSection.logic.ts";
import { BotModeSidebarStatusPanel, useBotvisThreadContext } from "./BotvisThreadIntegration.tsx";
import {
  convertLegacyMessagesToTimelineEntries,
  filterUnmigratedLegacyMessages,
  summarizeThreadOverlayContext,
  type PendingThreadProjectAction,
} from "./BotvisThreadIntegration.logic.ts";
import { useScheduleExecutorContext } from "./ScheduleExecutorControls.tsx";
import { ScheduleRunContextBanner } from "./ScheduleRunContextBanner.tsx";
import {
  getTaskRunReadState,
  setTaskRunReadOverrides,
  useBotvisSchedulesSnapshot,
} from "./taskRunReadStateStore.ts";
import { resolveBotRuntimeMode } from "../permissionMode.ts";
import { useNowMinute } from "~/hooks/useNowMinute";
import { resolveBotInitialModel } from "@t3tools/shared/botModel";

export interface BotvisBotChatViewProps {
  readonly activeBot: BotRosterItem;
  readonly bots?: ReadonlyArray<BotRosterItem> | undefined;
  readonly projects?: ReadonlyArray<ProjectInstance> | undefined;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly selectedConversationId: string | null;
  readonly isDraftConversation: boolean;
  readonly onSelectConversation: (conversationId: string | null) => void;
  readonly onConversationCreated: (conversation: Conversation) => void;
  readonly composerText: string;
  readonly onComposerTextChange: (text: string) => void;
  readonly onRefreshHub: () => void | Promise<void>;
  readonly changedFilesOpen: boolean;
  readonly onChangedFilesOpenChange: (open: boolean) => void;
  readonly onConversationInteract?: (() => void) | undefined;
  readonly onUnarchiveConversation?: ((conversationId: string) => void | Promise<void>) | undefined;
}

export function BotvisBotChatView({
  activeBot,
  bots,
  projects,
  conversations,
  selectedConversationId,
  isDraftConversation,
  onConversationCreated,
  composerText,
  onComposerTextChange,
  onRefreshHub,
  changedFilesOpen,
  onChangedFilesOpenChange,
  onConversationInteract,
  onUnarchiveConversation,
}: BotvisBotChatViewProps) {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const api = useBotvisApi();
  const botvisBaseUrl = useBotvisBaseUrl();
  const navigate = useNavigate();
  const primaryEnvId = useBotvisEnvironmentId();

  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const executorCtx = useScheduleExecutorContext();
  const { accountSummary } = useBotvisStore();
  const accountProbeAttemptedRef = useRef(false);

  const [ensuredThreadByConv, setEnsuredThreadByConv] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const ensuringConvsRef = useRef<Set<string>>(new Set());
  const createdConversationsRef = useRef<Map<string, Conversation>>(new Map());

  const [generatedChatProfileByBot, setGeneratedChatProfileByBot] = useState<
    Readonly<
      Record<
        string,
        {
          readonly chatIntro: string | null;
          readonly starterPrompts: ReadonlyArray<BotStarterPrompt>;
        }
      >
    >
  >({});
  const requestedChatProfileBotsRef = useRef<Set<string>>(new Set());

  const isDraft = isDraftConversation || !selectedConversationId;
  const effectiveConversationId = isDraft ? null : selectedConversationId;
  const selectedConversation = useMemo(
    () =>
      effectiveConversationId
        ? (conversations.find((c) => c.id === effectiveConversationId) ?? null)
        : null,
    [conversations, effectiveConversationId],
  );
  const isCompactedArchive = Boolean(
    selectedConversation?.compactedAt && selectedConversation?.archivedAt,
  );
  const [restoringArchived, setRestoringArchived] = useState(false);
  const [systemsResult, setSystemsResult] = useState<{
    botId: string;
    systems: ManagedSystem[];
  } | null>(null);
  const systemsRequest = useRef(0);
  const botSystems = useMemo(
    () => (systemsResult?.botId === activeBot.id ? systemsResult.systems : []),
    [activeBot.id, systemsResult],
  );
  const [startingEmptySystemId, setStartingEmptySystemId] = useState<string | null>(null);
  const [emptySystemStartError, setEmptySystemStartError] = useState<string | null>(null);
  const openManagedSystemExternal = useCallback(
    (proxyBasePath: string) => {
      setEmptySystemStartError(null);
      void openManagedApp(botvisBaseUrl, proxyBasePath).catch((error: unknown) =>
        setEmptySystemStartError(String(error)),
      );
    },
    [botvisBaseUrl],
  );
  const [systemsBarBusy, setSystemsBarBusy] = useState<string | null>(null);
  const [systemsBarDiff, setSystemsBarDiff] = useState<ManagedSystemRepoDiff | null>(null);
  const [systemsBarNotice, setSystemsBarNotice] = useState<string | null>(null);
  const [surfaceViewOverrideByBot, setSurfaceViewOverrideByBot] = useState<
    Record<string, ActiveBotUiSurfaceMode>
  >({});
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const systemOnboardingScopeKey = `${activeBot.id}:${effectiveConversationId ?? "draft"}`;
  const [systemOnboardingOpenKey, setSystemOnboardingOpenKey] = useState<string | null>(null);
  const systemOnboardingOpen = systemOnboardingOpenKey === systemOnboardingScopeKey;

  const loadBotSystems = useCallback(async () => {
    const request = ++systemsRequest.current;
    try {
      const list = await api.listManagedSystems(activeBot.id);
      if (request !== systemsRequest.current) return;
      setSystemsResult({
        botId: activeBot.id,
        systems: list.filter((s) => s.botId === activeBot.id),
      });
    } catch {
      // Non-fatal: keep previous systems list.
    }
  }, [activeBot.id, api]);

  useBotvisRefreshEffect(loadBotSystems, undefined, {
    aggregateTypes: ["managed_system", "bot", "pack"],
  });

  const resolvedSurface = useMemo(
    () => resolveBotUiSurface(activeBot.uiSurface, botSystems),
    [activeBot.uiSurface, botSystems],
  );
  const activeSurfaceMode: ActiveBotUiSurfaceMode = resolvedSurface.hasCustomSurface
    ? normalizeBotUiSurfaceMode(
        surfaceViewOverrideByBot[activeBot.id] ?? resolvedSurface.defaultView,
        resolvedSurface.defaultView,
      )
    : "chat";
  const setActiveSurfaceMode = useCallback(
    (mode: ActiveBotUiSurfaceMode) => {
      setSurfaceViewOverrideByBot((prev) => ({ ...prev, [activeBot.id]: mode }));
      if (mode !== "workspace_app") {
        setChatDrawerOpen(false);
      }
    },
    [activeBot.id],
  );

  const dirtyBotSystems = useMemo(
    () => botSystems.filter((sys) => Boolean(sys.hasUnreleasedChanges)),
    [botSystems],
  );

  const resolvedServerThreadId = useMemo(() => {
    if (!effectiveConversationId) return null;
    const rawId =
      ensuredThreadByConv[effectiveConversationId] ??
      botConversationThreadId(effectiveConversationId);
    return ThreadId.make(rawId);
  }, [effectiveConversationId, ensuredThreadByConv]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures selected Bot conversation has a materialized host ThreadId
  useEffect(() => {
    if (!effectiveConversationId || isCompactedArchive) return;
    if (ensuredThreadByConv[effectiveConversationId]) return;
    if (ensuringConvsRef.current.has(effectiveConversationId)) return;
    ensuringConvsRef.current.add(effectiveConversationId);
    let cancelled = false;
    void api
      .ensureConversationThread(effectiveConversationId)
      .then((res) => {
        if (cancelled) return;
        setEnsuredThreadByConv((prev) =>
          prev[effectiveConversationId] === res.threadId
            ? prev
            : { ...prev, [effectiveConversationId]: res.threadId },
        );
      })
      .catch(() => {
        // ChatView stays interactive via botMode fallback and retries on first send.
      })
      .finally(() => {
        ensuringConvsRef.current.delete(effectiveConversationId);
      });
    return () => {
      cancelled = true;
    };
  }, [api, effectiveConversationId, ensuredThreadByConv, isCompactedArchive]);

  const botProfileCacheKey = useMemo(() => {
    const visibleTags = (activeBot.tags ?? [])
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0 && !tag.startsWith("host-thread:"));
    return JSON.stringify([
      activeBot.id,
      activeBot.name.trim(),
      (activeBot.description ?? "").trim(),
      (activeBot.instructions ?? "").trim(),
      (activeBot.customRoleLabel ?? "").trim(),
      (activeBot.role ?? "").trim(),
      activeBot.capabilities ?? [],
      visibleTags,
      activeBot.skillIds ?? [],
      activeBot.projectScope ?? null,
    ]);
  }, [
    activeBot.capabilities,
    activeBot.customRoleLabel,
    activeBot.description,
    activeBot.id,
    activeBot.instructions,
    activeBot.name,
    activeBot.projectScope,
    activeBot.role,
    activeBot.skillIds,
    activeBot.tags,
  ]);

  const isBuiltInDefaultBot = useMemo(() => isDefaultBotUsingBuiltInCopy(activeBot), [activeBot]);
  const showManagedSystemQuickEntry = useMemo(
    () => shouldShowManagedSystemQuickEntry(activeBot, bots),
    [activeBot, bots],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures platform sign-in state is known when rendering default Bot guided entries
  useEffect(() => {
    if (!isBuiltInDefaultBot || accountSummary !== null || accountProbeAttemptedRef.current) {
      return;
    }
    if (typeof api.getAccountState !== "function") return;
    let cancelled = false;
    void api
      .getAccountState()
      .then((acct) => {
        if (!cancelled) {
          accountProbeAttemptedRef.current = true;
          syncBotvisAccountSummary(acct, primaryEnvId);
        }
      })
      .catch(() => {
        if (!cancelled) {
          accountProbeAttemptedRef.current = true;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accountSummary, api, isBuiltInDefaultBot, primaryEnvId]);

  const defaultBotProviderStatus = useMemo(() => {
    const providers = executorCtx.serverProviders;
    if (providers.length === 0) {
      return { hasReadyAgent: false, checking: true };
    }
    const realProviders = providers.filter((provider) => provider.driver !== "replay");
    if (realProviders.length === 0) {
      return { hasReadyAgent: true, checking: false };
    }
    let hasReadyAgent = false;
    let checking = false;
    for (const provider of realProviders) {
      const state = welcomeAgentState(provider, executorCtx.primarySettings);
      if (state === "ready") hasReadyAgent = true;
      if (state === "checking") checking = true;
    }
    return { hasReadyAgent, checking };
  }, [executorCtx.primarySettings, executorCtx.serverProviders]);

  const defaultBotGuidedEntries = useMemo(
    () =>
      isBuiltInDefaultBot
        ? buildDefaultBotGuidedEntries({
            locale,
            accountConnected: accountSummary === null ? null : Boolean(accountSummary.connected),
            hasReadyAgent: defaultBotProviderStatus.hasReadyAgent,
            providersChecking: defaultBotProviderStatus.checking,
          })
        : [],
    [
      accountSummary,
      defaultBotProviderStatus.checking,
      defaultBotProviderStatus.hasReadyAgent,
      isBuiltInDefaultBot,
      locale,
    ],
  );

  const localChatProfile = generatedChatProfileByBot[botProfileCacheKey];
  const localizedFallbackDescription = useMemo(
    () => localizeBuiltInBotDescription(activeBot.description, locale) ?? null,
    [activeBot.description, locale],
  );
  const emptyWelcomeState = useMemo(
    () =>
      resolveBotEmptyWelcomeState({
        bot: activeBot,
        isBuiltInDefaultBot,
        botSystems,
        overrideChatIntro: localChatProfile?.chatIntro ?? null,
        overrideStarterPrompts: localChatProfile?.starterPrompts ?? null,
        localizedFallbackDescription,
      }),
    [activeBot, botSystems, isBuiltInDefaultBot, localChatProfile, localizedFallbackDescription],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily fetches intro and starter prompts for Bots without a clean chat profile
  useEffect(() => {
    if (!emptyWelcomeState.shouldAutoEnsureChatProfile) return;
    if (requestedChatProfileBotsRef.current.has(botProfileCacheKey)) return;
    requestedChatProfileBotsRef.current.add(botProfileCacheKey);
    let cancelled = false;
    void api
      .ensureBotChatProfile(activeBot.id, {
        locale,
        ...(emptyWelcomeState.hasLegacyBoilerplate ? { force: true } : {}),
      })
      .then((res) => {
        if (cancelled) return;
        setGeneratedChatProfileByBot((prev) => ({
          ...prev,
          [botProfileCacheKey]: {
            chatIntro: res.bot.chatIntro ?? null,
            starterPrompts: res.bot.starterPrompts ?? [],
          },
        }));
        if (res.generated) {
          void onRefreshHub();
        }
      })
      .catch(() => {
        // Fallback welcome copy renders if profile generation is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeBot.id,
    api,
    botProfileCacheKey,
    emptyWelcomeState.hasLegacyBoilerplate,
    emptyWelcomeState.shouldAutoEnsureChatProfile,
    locale,
    onRefreshHub,
  ]);

  const draftId = useMemo(() => DraftId.make(`botvis:draft:${activeBot.id}`), [activeBot.id]);
  const draftThreadId = useMemo(
    () => ThreadId.make(`botvis:draft:${activeBot.id}`),
    [activeBot.id],
  );

  const activeThreadId = isDraft ? draftThreadId : resolvedServerThreadId!;
  const openManagedSystemsPanel = useCallback(() => {
    const targetThreadId = isDraft ? draftThreadId : activeThreadId;
    if (!primaryEnvId || !targetThreadId) return;
    useRightPanelStore
      .getState()
      .openFeature(scopeThreadRef(primaryEnvId, targetThreadId), BOT_SYSTEMS_SURFACE_ID);
  }, [activeThreadId, draftThreadId, isDraft, primaryEnvId]);
  const { occurrences: scheduleOccurrences, loaded: schedulesLoaded } =
    useBotvisSchedulesSnapshot(primaryEnvId);
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const lastEnteredConversationRef = useRef<string | null>(null);
  const markedTaskReceiptKeysRef = useRef<Set<string>>(new Set());

  const syncViewedScheduleRunsRead = useCallback(
    (options: { readonly clearManualUnread: boolean }) => {
      if (isDraft || !effectiveConversationId || !primaryEnvId) return;
      const scopedKey = `${primaryEnvId}:${activeThreadId}`;
      // Hold visit watermarks while the user is inspecting an older saved reply so newer replies stay unread.
      if (webReadLaterStore.isVisitWatermarkSuppressed(scopedKey)) return;
      const liveShell = appAtomRegistry.get(
        environmentThreadShells.threadShellAtom({
          environmentId: primaryEnvId,
          threadId: activeThreadId,
        }),
      );
      const localVisitedAt = useUiStateStore.getState().threadLastVisitedAtById[scopedKey];
      const serverVisitedAt = liveShell?.lastVisitedAt ?? null;
      const serverVisitedMs = serverVisitedAt ? Date.parse(serverVisitedAt) : Number.NaN;
      const localVisitedMs = localVisitedAt ? Date.parse(localVisitedAt) : Number.NaN;
      const effectiveThreadLastVisitedAt =
        !Number.isNaN(localVisitedMs) &&
        (Number.isNaN(serverVisitedMs) || localVisitedMs > serverVisitedMs)
          ? localVisitedAt
          : serverVisitedAt;

      const plan = buildViewedConversationReadPlan({
        conversationId: effectiveConversationId,
        threadId: String(activeThreadId),
        threadLastVisitedAt: effectiveThreadLastVisitedAt,
        threadUpdatedAt: liveShell?.updatedAt ?? null,
        threadLatestRunCompletedAt: liveShell?.latestRun?.completedAt ?? null,
        threadIsRunning: isThreadStatusRunning(liveShell?.runtime?.status),
        occurrences: scheduleOccurrences,
        localRunReadState: getTaskRunReadState(),
        clearManualUnread: options.clearManualUnread,
      });

      if (Object.keys(plan.readOverrides).length > 0) {
        setTaskRunReadOverrides(plan.readOverrides);
      }
      if (plan.visitAtIso) {
        useUiStateStore.getState().markThreadVisited(scopedKey, plan.visitAtIso);
        if (liveShell !== null) {
          void visitThreadMutation({
            environmentId: primaryEnvId,
            input: {
              threadId: activeThreadId,
              visitedAt: plan.visitAtIso,
            },
          });
        }
      }
      if (plan.botvisScheduleAlertKeys.length > 0) {
        dismissScheduleAlertKeys(plan.botvisScheduleAlertKeys);
      }
      if (plan.rootTaskIds.length > 0) {
        const pendingTaskIds = plan.rootTaskIds.filter((taskId) => {
          const receiptKey = `${taskId}:${plan.visitAtIso ?? "read"}`;
          if (markedTaskReceiptKeysRef.current.has(receiptKey)) return false;
          markedTaskReceiptKeysRef.current.add(receiptKey);
          return true;
        });
        if (pendingTaskIds.length > 0) {
          void api.markTasksRead(pendingTaskIds).catch(() => undefined);
        }
      }
    },
    [
      activeThreadId,
      api,
      effectiveConversationId,
      isDraft,
      primaryEnvId,
      scheduleOccurrences,
      visitThreadMutation,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs scheduled task run read state when the user views its dedicated conversation inside Bot View
  useEffect(() => {
    if (isDraft || !effectiveConversationId || !primaryEnvId) {
      lastEnteredConversationRef.current = null;
      return;
    }
    const markVisible = () => {
      if (
        typeof document !== "undefined" &&
        (document.visibilityState !== "visible" || !document.hasFocus())
      ) {
        return;
      }
      const isFreshEntry = lastEnteredConversationRef.current !== effectiveConversationId;
      if (isFreshEntry && (schedulesLoaded || scheduleOccurrences.length > 0)) {
        lastEnteredConversationRef.current = effectiveConversationId;
      }
      syncViewedScheduleRunsRead({ clearManualUnread: isFreshEntry });
    };

    markVisible();
    return subscribeDocumentReturn(markVisible);
  }, [
    effectiveConversationId,
    isDraft,
    primaryEnvId,
    scheduleOccurrences.length,
    schedulesLoaded,
    syncViewedScheduleRunsRead,
  ]);

  const handleConversationInteract = useCallback(() => {
    onConversationInteract?.();
    syncViewedScheduleRunsRead({ clearManualUnread: true });
  }, [onConversationInteract, syncViewedScheduleRunsRead]);

  const composerDraftTarget = useMemo(
    () =>
      isDraft || !primaryEnvId
        ? draftId
        : {
            environmentId: primaryEnvId,
            threadId: activeThreadId,
          },
    [activeThreadId, draftId, isDraft, primaryEnvId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards external prompt prefills (e.g. from drawers or quick triggers) into ChatView's composer draft store
  useEffect(() => {
    if (!composerText) return;
    useComposerDraftStore.getState().setPrompt(composerDraftTarget, composerText);
    queueMicrotask(() => {
      onComposerTextChange("");
    });
  }, [composerDraftTarget, composerText, onComposerTextChange]);

  const applyStarterPrompt = useCallback(
    (prompt: string) => {
      useComposerDraftStore.getState().setPrompt(composerDraftTarget, prompt);
    },
    [composerDraftTarget],
  );

  const { context: threadContext, refresh: refreshThreadContext } = useBotvisThreadContext(
    isDraft ? null : String(activeThreadId),
    null,
    primaryEnvId,
  );

  const projectsById = useMemo(
    () => new Map((projects ?? []).map((project) => [project.id, project] as const)),
    [projects],
  );
  const serverProjection =
    useQuietThreadProjection(
      isDraft || !primaryEnvId ? null : { environmentId: primaryEnvId, threadId: activeThreadId },
    )?.projection ?? null;

  const activeServerRunId = useMemo(() => {
    const runs = serverProjection?.runs ?? [];
    const active = runs.find(
      (run) =>
        run.status === "preparing" ||
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    );
    return active ? String(active.id) : null;
  }, [serverProjection?.runs]);

  const resumedRunProgress = useRunStreamResume({
    threadId: isDraft ? null : String(activeThreadId),
    botId: activeBot.id,
    activeRunId: activeServerRunId,
  });

  const threadOverlaySummary = useMemo(
    () => summarizeThreadOverlayContext(threadContext, serverProjection?.messages),
    [threadContext, serverProjection?.messages],
  );

  const isDotCompanion = isChatGptDotCompanionBot(activeBot);
  const dotBindingId = isDotCompanion ? extractChatGptDotBindingId(activeBot) : null;
  const [dotBinding, setDotBinding] = useState<ChatGptDotBindingWithRuntime | null>(null);
  const [dotMessages, setDotMessages] = useState<ChatGptDotMessage[]>([]);

  const loadDotMessages = useCallback(async () => {
    if (!dotBindingId) {
      setDotBinding(null);
      setDotMessages([]);
      return;
    }
    try {
      const res = await api.listChatGptDotMessages(dotBindingId);
      setDotBinding(res.binding);
      setDotMessages(res.messages);
    } catch {
      // Keep previous view if temporarily unreachable.
    }
  }, [api, dotBindingId]);

  useBotvisRefreshEffect(loadDotMessages, undefined, {
    aggregateTypes: ["chatgpt_dot"],
  });

  const handleDotCustomSend = useCallback(
    async (input: {
      readonly text: string;
      readonly images: ReadonlyArray<{
        readonly file?: File;
        readonly previewUrl: string;
        readonly mimeType: string;
        readonly name: string;
      }>;
    }) => {
      if (!dotBindingId) {
        throw new Error(t("ChatGPT Dot binding is unavailable.", "ChatGPT Dot 绑定不可用。"));
      }
      const encodedImages = await Promise.all(
        input.images.map(async (img) => {
          const blob: Blob = img.file
            ? img.file
            : await fetch(img.previewUrl).then((r) => r.blob());
          const dataBase64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ""));
            reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
            reader.readAsDataURL(blob);
          });
          return {
            dataBase64,
            mimeType: img.mimeType || blob.type || "image/png",
            name: img.name,
          };
        }),
      );
      await api.sendChatGptDotMessage(dotBindingId, {
        text: input.text,
        ...(encodedImages.length > 0 ? { images: encodedImages } : {}),
      });
      await loadDotMessages();
    },
    [api, dotBindingId, loadDotMessages, t],
  );

  const leadingEntries = useMemo(() => {
    if (isDotCompanion && dotBindingId) {
      return convertChatGptDotMessagesToTimelineEntries(dotMessages, {
        bindingId: dotBindingId,
        getImageUrl: (bindingId, imageName) => api.getChatGptDotImageUrl(bindingId, imageName),
        locale,
      });
    }
    if (isDraft) return null;
    const unmigrated = filterUnmigratedLegacyMessages({
      legacyMessages: threadContext?.legacyMessages ?? [],
      serverMessages: serverProjection?.messages ?? [],
      serverRuns: serverProjection?.runs,
    });
    if (unmigrated.length === 0) return null;
    return convertLegacyMessagesToTimelineEntries(unmigrated);
  }, [
    api,
    dotBindingId,
    dotMessages,
    isDotCompanion,
    isDraft,
    locale,
    serverProjection?.messages,
    serverProjection?.runs,
    threadContext?.legacyMessages,
  ]);

  const changedFiles = useMemo(
    () =>
      aggregateThreadChangedFiles({
        turnItems: serverProjection?.turnItems ?? [],
        legacyMessages: threadContext?.legacyMessages ?? [],
      }),
    [serverProjection?.turnItems, threadContext?.legacyMessages],
  );

  const handleEnsureBotThreadForFirstSend = useCallback(
    async (firstMessageText: string) => {
      if (effectiveConversationId) {
        const ensured = await api.ensureConversationThread(effectiveConversationId);
        setEnsuredThreadByConv((prev) => ({
          ...prev,
          [effectiveConversationId]: ensured.threadId,
        }));
        return {
          conversationId: effectiveConversationId,
          threadId: ThreadId.make(ensured.threadId),
        };
      }
      const trimmedTitle = firstMessageText.trim().slice(0, 60);
      const conv = await api.createConversation({
        botId: activeBot.id,
        title: trimmedTitle || activeBot.name,
        scope: "bot",
      });
      createdConversationsRef.current.set(conv.id, conv);
      const ensured = await api.ensureConversationThread(conv.id);
      setEnsuredThreadByConv((prev) => ({
        ...prev,
        [conv.id]: ensured.threadId,
      }));
      return {
        conversationId: conv.id,
        threadId: ThreadId.make(ensured.threadId),
      };
    },
    [activeBot.id, activeBot.name, api, effectiveConversationId],
  );

  const handleFirstSendCompleted = useCallback(
    (conversationId: string) => {
      const created =
        createdConversationsRef.current.get(conversationId) ??
        conversations.find((item) => item.id === conversationId);
      if (created) {
        onConversationCreated(created);
      }
      void onRefreshHub();
    },
    [conversations, onConversationCreated, onRefreshHub],
  );

  const activeBotCharacterState = resolveBotCharacterState(activeBot);

  const handleDefaultBotGuidedEntryClick = useCallback(
    (entry: DefaultBotGuidedEntry) => {
      if (entry.action.kind === "open-login") {
        openBotvisWelcomeOnboarding();
        return;
      }
      if (entry.action.kind === "open-provider-settings") {
        void navigate({ to: "/settings/providers" });
        return;
      }
      applyStarterPrompt(entry.action.prompt);
    },
    [applyStarterPrompt, navigate],
  );

  const isActiveBotDevApp = isDevLocalAiApp(activeBot);
  const isActiveBotStoreApp = isStoreInstalledAiApp(activeBot);
  const activeDeclarativeSchema = activeBot.uiSurface?.declarativeSchema ?? null;

  const customEmptyState = useMemo<ChatViewBotModeConfig["customEmptyState"]>(() => {
    if (isBuiltInDefaultBot) {
      const iconForEntry = (id: DefaultBotGuidedEntryId) => {
        switch (id) {
          case "sign-in-platform":
            return LogInIcon;
          case "connect-ai-model":
            return CpuIcon;
          case "configure-bot":
            return BotIcon;
          case "build-system":
            return ServerIcon;
          case "build-support-bot":
            return HeadphonesIcon;
          case "automate-work":
            return WorkflowIcon;
        }
      };

      return (
        <div
          className="@container mx-auto flex min-h-full w-full max-w-[640px] flex-none flex-col justify-center gap-6 px-4 py-4 text-center sm:gap-8 sm:px-6 sm:py-8 [@media(max-height:740px)]:gap-4 [@media(max-height:740px)]:py-2"
          data-botvis-default-bot-empty-state=""
        >
          <div className="flex flex-col items-center gap-2">
            <BotvisBotAvatar
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state={activeBotCharacterState}
              active
              size={64}
              devApp={isActiveBotDevApp}
              devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
              storeApp={isActiveBotStoreApp}
            />
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">
              {activeBot.name}
            </h2>
            <p className="max-w-md text-balance text-sm leading-relaxed text-muted-foreground [@media(max-height:740px)]:hidden">
              {resolveDefaultBotWelcomeIntro(locale)}
            </p>
            <div className="mt-2 grid w-full grid-cols-3 gap-2">
              {[
                {
                  label: t("Open local project", "打开本地项目"),
                  Icon: FolderOpenIcon,
                  run: () => openCommandPalette({ open: "add-project" }),
                },
                {
                  label: t("Create schedule", "创建定时任务"),
                  Icon: CalendarClockIcon,
                  run: () => setCreatingSchedule(true),
                },
                {
                  label: t("Bot Store", "Bot 商店"),
                  Icon: StoreIcon,
                  run: () => void navigate({ to: "/$", params: { _splat: "bot-store" } }),
                },
              ].map(({ label, Icon, run }) => (
                <button
                  key={label}
                  type="button"
                  onClick={run}
                  className="flex min-h-12 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg bg-muted/60 px-1 py-2 text-xs font-medium transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring @min-[480px]:flex-row @min-[480px]:gap-2 @min-[480px]:text-sm"
                >
                  <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col text-left">
            {defaultBotGuidedEntries.map((entry) => {
              const Icon = iconForEntry(entry.id);
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-botvis-default-entry={entry.id}
                  onClick={() => handleDefaultBotGuidedEntryClick(entry)}
                  className={`group flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring @min-[480px]:px-4 [@media(max-height:740px)]:py-2 ${
                    entry.highlight ? "mb-2 bg-primary/6 hover:bg-primary/10" : "hover:bg-accent/60"
                  }`}
                >
                  <Icon
                    aria-hidden
                    className={`size-[18px] shrink-0 ${entry.highlight ? "text-primary" : "text-muted-foreground"}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      {entry.title}
                      {entry.badge ? (
                        <Badge variant={entry.highlight ? "default" : "secondary"} size="sm">
                          {entry.badge}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground @min-[480px]:text-[13px]">
                      {entry.description}
                    </span>
                  </span>
                  <ArrowRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                  />
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (emptyWelcomeState.mode === "store_embedded_app") {
      if (emptyWelcomeState.embeddedKind === "declarative_schema" && activeDeclarativeSchema) {
        return (
          <div
            className="flex min-h-[420px] w-full flex-1 flex-col overflow-hidden"
            data-botvis-empty-embedded-app="declarative_schema"
          >
            <BotDeclarativeWorkbench
              botId={activeBot.id}
              botName={activeBot.name}
              conversationId={effectiveConversationId}
              schema={activeDeclarativeSchema}
              onSendToAi={(prompt) => applyStarterPrompt(prompt)}
            />
          </div>
        );
      }
    }

    const renderManagedSystemLauncher = () =>
      emptyWelcomeState.mode === "store_app_launcher" && emptyWelcomeState.systems.length > 0 ? (
        <div className="w-full max-w-lg" data-botvis-empty-app-launcher="">
          {emptySystemStartError ? (
            <p className="w-full rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
              {emptySystemStartError}
            </p>
          ) : null}
          <div className="w-full space-y-2.5 text-left">
            {emptyWelcomeState.systems.map((sys) => {
              const isRunning = sys.status === "running";
              const isStarting = startingEmptySystemId === sys.id;
              return (
                <div
                  key={sys.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5 shadow-2xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <LayoutGridIcon className="size-4 shrink-0 text-primary" />
                      <span className="truncate text-sm font-medium text-foreground">
                        {sys.name}
                      </span>
                      <Badge variant={isRunning ? "secondary" : "outline"} size="sm">
                        {isRunning ? t("Running", "运行中") : t("Stopped", "未启动")}
                      </Badge>
                    </div>
                    {sys.description ? (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {sys.description}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!isRunning ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="default"
                        disabled={isStarting}
                        onClick={() => {
                          setStartingEmptySystemId(sys.id);
                          setEmptySystemStartError(null);
                          void api
                            .startManagedSystem(sys.id)
                            .then(() => loadBotSystems())
                            .catch((err) => {
                              setEmptySystemStartError(
                                err instanceof Error ? err.message : String(err),
                              );
                            })
                            .finally(() => {
                              setStartingEmptySystemId((curr) => (curr === sys.id ? null : curr));
                            });
                        }}
                      >
                        <PlayIcon className="size-3.5" />
                        {isStarting ? t("Starting...", "启动中...") : t("Launch App", "启动应用")}
                      </Button>
                    ) : sys.proxyBasePath ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={openManagedSystemsPanel}
                        >
                          <LayoutGridIcon className="size-3.5" />
                          {t("Side Panel", "应用内打开")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          onClick={() => openManagedSystemExternal(sys.proxyBasePath!)}
                        >
                          <ExternalLinkIcon className="size-3.5" />
                          {t("Open App", "打开应用")}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null;

    const welcome = buildBotWelcomeForm(activeBot.tags, emptyWelcomeState, t, activeBot.name);
    if (welcome) {
      return (send, busy) => (
        <div className="mx-auto my-auto w-full max-w-lg space-y-3 px-4 py-4">
          <div className="mb-2 flex items-center gap-2">
            <StoreAppAvatar
              app={activeBot.storeApp}
              name={activeBot.name}
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state={activeBotCharacterState}
              active
              size={32}
              storeApp={isActiveBotStoreApp}
            />
            <strong className="text-sm font-semibold">{activeBot.name}</strong>
            {isActiveBotStoreApp ? <StoreSourceLabel /> : null}
          </div>
          <div className="space-y-2">
            {welcome.messages.map((message) => (
              <p
                key={message}
                className="w-fit rounded-xl rounded-tl-sm bg-muted px-3 py-2 text-sm text-foreground"
              >
                {message}
              </p>
            ))}
          </div>
          <BotFormCardView
            key={effectiveConversationId ?? activeBot.id}
            card={welcome.card}
            disabled={busy}
            onSubmitChat={async (_, values) => {
              await send(String(values.intent));
            }}
            transient
          />
          {renderManagedSystemLauncher()}
        </div>
      );
    }
    const visibleStarterPrompts = emptyWelcomeState.starterPrompts;
    const guided =
      emptyWelcomeState.mode === "store_quick_entries" && emptyWelcomeState.showIntroText;
    return (
      <div
        className={`flex min-h-full flex-1 flex-col items-center px-4 text-center ${guided ? "justify-center" : ""}`}
      >
        <div
          className={`flex flex-col items-center justify-center gap-3.5 ${guided ? "pt-4 pb-2" : "flex-1 py-8"}`}
        >
          <div className="botvis-workspace-emblem">
            <StoreAppAvatar
              app={activeBot.storeApp}
              name={activeBot.name}
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state={activeBotCharacterState}
              active
              size={80}
              devApp={isActiveBotDevApp}
              devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
              storeApp={isActiveBotStoreApp}
            />
          </div>
          <div className="max-w-md space-y-2 break-words">
            <div className="flex flex-wrap items-center justify-center gap-2">
              <h2 className="text-xl font-semibold tracking-tight text-foreground">
                {activeBot.name}
              </h2>
              {isActiveBotStoreApp ? <StoreSourceLabel /> : null}
              {isActiveBotDevApp ? (
                <span
                  data-botvis-dev-app-pill=""
                  className="inline-flex shrink-0 items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] leading-none font-bold tracking-tight text-amber-800 dark:text-amber-200"
                >
                  {activeBot.devBuildVersion
                    ? `${t("DEV", "开发版")} · v${activeBot.devBuildVersion}`
                    : t("DEV", "开发版")}
                </span>
              ) : null}
            </div>
            {emptyWelcomeState.showIntroText && emptyWelcomeState.introText ? (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {emptyWelcomeState.introText}
              </p>
            ) : null}
          </div>
          {renderManagedSystemLauncher()}
        </div>
        {showManagedSystemQuickEntry || visibleStarterPrompts.length > 0 ? (
          <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col items-center gap-2.5 pt-2 pb-3">
            {showManagedSystemQuickEntry && systemOnboardingOpen ? (
              <BotSystemOnboardingCard
                submitMode="prefill"
                onClose={() => setSystemOnboardingOpenKey(null)}
                onSelectManagedSystem={() => {
                  setSystemOnboardingOpenKey(null);
                  applyStarterPrompt(buildManagedSystemOnboardingPrompt(t));
                }}
                onSelectOneOffScript={() => {
                  setSystemOnboardingOpenKey(null);
                  applyStarterPrompt(buildOneOffScriptOnboardingPrompt(t));
                }}
              />
            ) : null}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {visibleStarterPrompts.map((item) => (
                <button
                  key={`${item.label}:${item.prompt}`}
                  type="button"
                  onClick={() => applyStarterPrompt(item.prompt)}
                  className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-left text-[13px] font-medium text-foreground shadow-2xs transition-colors hover:border-primary/40 hover:bg-primary/5 pointer-coarse:min-h-11"
                >
                  <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 break-words">{item.label}</span>
                </button>
              ))}
              {showManagedSystemQuickEntry ? (
                <button
                  type="button"
                  aria-expanded={systemOnboardingOpen}
                  data-botvis-quick-entry="build-managed-system"
                  onClick={() =>
                    setSystemOnboardingOpenKey((current) =>
                      current === systemOnboardingScopeKey ? null : systemOnboardingScopeKey,
                    )
                  }
                  className={`inline-flex max-w-full cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-left text-[13px] font-medium shadow-2xs transition-colors pointer-coarse:min-h-11 ${
                    systemOnboardingOpen
                      ? "border-primary/50 bg-primary/8 text-foreground"
                      : "border-border bg-card text-foreground hover:border-primary/40 hover:bg-primary/5"
                  }`}
                >
                  <ServerIcon className="size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 break-words">
                    {t("Build Managed System", "搭建托管业务系统")}
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  }, [
    activeBot.avatar,
    activeBot.storeApp,
    activeBot.devBuildVersion,
    activeBot.id,
    activeBot.name,
    activeBot.tags,
    activeDeclarativeSchema,
    activeBotCharacterState,
    api,
    applyStarterPrompt,
    navigate,
    defaultBotGuidedEntries,
    effectiveConversationId,
    emptySystemStartError,
    emptyWelcomeState,
    handleDefaultBotGuidedEntryClick,
    isActiveBotDevApp,
    isActiveBotStoreApp,
    isBuiltInDefaultBot,
    openManagedSystemExternal,
    openManagedSystemsPanel,
    loadBotSystems,
    locale,
    showManagedSystemQuickEntry,
    startingEmptySystemId,
    systemOnboardingOpen,
    systemOnboardingScopeKey,
    t,
  ]);

  const nowMinute = useNowMinute();
  const botDefaultModelSelection = useMemo<ModelSelection | null>(
    () =>
      isDraft
        ? resolveBotInitialModel(
            executorCtx.serverProviders,
            activeBot,
            executorCtx.systemDefaultSelection,
            Date.parse(`${nowMinute}:00Z`),
          )
        : null,
    [
      isDraft,
      activeBot,
      executorCtx.serverProviders,
      executorCtx.systemDefaultSelection,
      nowMinute,
    ],
  );

  const botDefaultRuntimeMode: RuntimeMode = resolveBotRuntimeMode(
    activeBot.permissionMode,
    executorCtx.primarySettings.defaultRuntimeMode,
  );

  const handleOpenChangedFiles = useCallback(
    () => onChangedFilesOpenChange(true),
    [onChangedFilesOpenChange],
  );
  const handleOpenBotSettings = useCallback(() => {
    setBotvisSettingsOpen(true);
  }, []);
  const handleOpenOntology = useCallback(() => {
    void navigate({ to: "/$", params: { _splat: "ontology" } });
  }, [navigate]);

  const composerToolsAction = useMemo(
    () =>
      primaryEnvId ? (
        <BotComposerToolsMenu
          environmentId={primaryEnvId}
          threadId={activeThreadId}
          botId={activeBot.id}
          onOpenChangedFiles={handleOpenChangedFiles}
          onOpenBotSettings={handleOpenBotSettings}
          onOpenOntology={handleOpenOntology}
        />
      ) : null,
    [
      activeBot.id,
      activeThreadId,
      handleOpenBotSettings,
      handleOpenChangedFiles,
      handleOpenOntology,
      primaryEnvId,
    ],
  );

  const botModeConfig = useMemo<ChatViewBotModeConfig>(
    () => ({
      botId: activeBot.id,
      conversationId: effectiveConversationId,
      botName: activeBot.name,
      defaultModelSelection: botDefaultModelSelection,
      defaultRuntimeMode: botDefaultRuntimeMode,
      hideHeader: true,
      hideSingleRepoControls: true,
      customEmptyState,
      leadingEntries,
      composerToolsAction,
      onEnsureBotThreadForFirstSend: handleEnsureBotThreadForFirstSend,
      onFirstSendCompleted: handleFirstSendCompleted,
      onForkCreated: async (conversationId) => {
        const { conversation, threadId } = await api.ensureConversationThread(conversationId);
        if (!conversation || conversation.botId !== activeBot.id) return false;
        setEnsuredThreadByConv((prev) => ({ ...prev, [conversationId]: threadId }));
        onConversationCreated(conversation);
        return true;
      },
      onOpenChangedFiles: handleOpenChangedFiles,
      ...(isDotCompanion && dotBindingId
        ? {
            hideModelPicker: true,
            onCustomSend: handleDotCustomSend,
          }
        : {}),
    }),
    [
      activeBot.id,
      activeBot.name,
      botDefaultModelSelection,
      botDefaultRuntimeMode,
      composerToolsAction,
      customEmptyState,
      dotBindingId,
      effectiveConversationId,
      handleDotCustomSend,
      handleEnsureBotThreadForFirstSend,
      handleFirstSendCompleted,
      handleOpenChangedFiles,
      isDotCompanion,
      api,
      onConversationCreated,
      leadingEntries,
    ],
  );

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      onChangedFilesOpenChange(false);
      if (typeof document === "undefined") return;
      queueMicrotask(() => {
        const escaped =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(messageId)
            : messageId.replace(/"/g, '\\"');
        const target = document.querySelector(`[data-message-id="${escaped}"]`);
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    },
    [onChangedFilesOpenChange],
  );

  const [reviewingProjectAction, setReviewingProjectAction] =
    useState<PendingThreadProjectAction | null>(null);
  const [busyProjectActionId, setBusyProjectActionId] = useState<string | null>(null);

  const handleResolvePendingProjectAction = useCallback(
    (
      messageId: string,
      decision: "confirm" | "cancel",
      projectIds?: string[],
      executionMode?: BotProjectExecutionMode,
    ): Promise<void> => {
      if (isDraft) return Promise.resolve();
      setBusyProjectActionId(messageId);
      return api
        .resolveThreadProjectAction(String(activeThreadId), {
          messageId,
          decision,
          ...(projectIds ? { projectIds } : {}),
          ...(executionMode ? { executionMode } : {}),
        })
        .then(async () => {
          setReviewingProjectAction((current) =>
            current?.messageId === messageId ? null : current,
          );
          bumpBotvisEventVersion();
          await Promise.all([refreshThreadContext(), onRefreshHub()]);
        })
        .finally(() => {
          setBusyProjectActionId((current) => (current === messageId ? null : current));
        });
    },
    [activeThreadId, api, isDraft, onRefreshHub, refreshThreadContext],
  );

  const handleCancelPendingProjectAction = useCallback(
    (messageId: string) => {
      void handleResolvePendingProjectAction(messageId, "cancel");
    },
    [handleResolvePendingProjectAction],
  );

  if (!primaryEnvId) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
        {t("Connecting to Botvis environment...", "正在连接 Botvis 运行环境...")}
      </div>
    );
  }

  const chatEngineElement = (
    <SessionErrorBoundary
      resetKeys={[
        activeBot.id,
        effectiveConversationId,
        isDraft ? `draft:${draftId}` : `server:${activeThreadId}`,
      ]}
    >
      {isDraft ? (
        <ChatView
          environmentId={primaryEnvId}
          threadId={draftThreadId}
          draftId={draftId}
          routeKind="draft"
          botMode={botModeConfig}
        />
      ) : (
        <ChatView
          environmentId={primaryEnvId}
          threadId={activeThreadId}
          routeKind="server"
          botMode={botModeConfig}
        />
      )}
    </SessionErrorBoundary>
  );

  const sendWorkspacePrompt = (prompt: string) => {
    applyStarterPrompt(prompt);
    setChatDrawerOpen(true);
  };
  const customSurfaceElement = resolvedSurface.embeddedSystem ? (
    <EmbeddedAppView
      key={resolvedSurface.embeddedSystem.id}
      system={resolvedSurface.embeddedSystem}
      onSystemChanged={loadBotSystems}
      onSendToAi={sendWorkspacePrompt}
    />
  ) : resolvedSurface.hasCustomSurface &&
    resolvedSurface.kind === "declarative_schema" &&
    activeBot.uiSurface?.declarativeSchema ? (
    <BotDeclarativeWorkbench
      botId={activeBot.id}
      botName={activeBot.name}
      conversationId={effectiveConversationId}
      schema={activeBot.uiSurface.declarativeSchema}
      onSendToAi={sendWorkspacePrompt}
      onOpenChatDrawer={
        activeSurfaceMode === "workspace_app" ? () => setChatDrawerOpen(true) : undefined
      }
    />
  ) : null;

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      onPointerDownCapture={handleConversationInteract}
      onKeyDownCapture={handleConversationInteract}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {creatingSchedule ? (
          <NewBotScheduleDialog
            environmentId={primaryEnvId}
            botId={activeBot.id}
            onClose={() => setCreatingSchedule(false)}
          />
        ) : null}
        <RunStreamResumeStrip progress={resumedRunProgress} />
        {isDotCompanion && dotBinding ? (
          <>
            <ChatGptDotConversationBar
              binding={dotBinding}
              onBindingChange={(next) => {
                setDotBinding(next);
                void loadDotMessages();
              }}
              onSynced={loadDotMessages}
            />
            {!dotBinding.enabled ? (
              <div className="border-b border-amber-500/30 bg-amber-500/8 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
                {t(
                  "This ChatGPT Dot is paused. Drafts remain editable; click Resume above to reconnect.",
                  "此 ChatGPT Dot 已暂停。草稿仍可编辑，点击上方“恢复”重新连接后发送。",
                )}
              </div>
            ) : null}
          </>
        ) : null}
        {isActiveBotDevApp ? (
          <div
            data-botvis-dev-app-banner=""
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500 px-2 py-0.5 text-[10px] leading-none font-bold tracking-tight text-white">
                {t("DEV", "开发版")}
              </span>
              <span className="font-medium">
                {activeBot.devBuildVersion
                  ? t(
                      `Local dev build · v${activeBot.devBuildVersion}`,
                      `本地开发版 · v${activeBot.devBuildVersion}`,
                    )
                  : t("Local dev build (from source workspace)", "本地开发版（来自本机源码）")}
              </span>
              {activeBot.devSourceSlug ? (
                <span className="font-mono text-[11px] opacity-80">{activeBot.devSourceSlug}</span>
              ) : null}
            </div>
          </div>
        ) : (
          <DeveloperBotWorkbenchBar
            activeBot={activeBot}
            allBots={bots ?? [activeBot]}
            onTriggerPublishPrompt={applyStarterPrompt}
          />
        )}
        <BotConnectorGapBanner
          bot={activeBot}
          onOpenConnectorsPanel={() => {
            const targetThreadId = isDraft ? draftThreadId : activeThreadId;
            if (!primaryEnvId || !targetThreadId) return;
            useRightPanelStore
              .getState()
              .openFeature(scopeThreadRef(primaryEnvId, targetThreadId), BOT_CONNECTORS_SURFACE_ID);
          }}
        />
        {systemsResult?.botId === activeBot.id &&
        activeBot.uiSurface?.kind === "embedded_app" &&
        !resolvedSurface.hasCustomSurface &&
        !isCompactedArchive ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-1.5 text-xs">
            <Button type="button" size="xs" variant="outline" onClick={openManagedSystemsPanel}>
              <LayoutGridIcon className="size-3" />
              {t("Managed Systems", "关联系统")}
            </Button>
            <span className="text-muted-foreground">
              {t("No matching workspace for this Bot", "当前 Bot 没有匹配的内嵌工作台")}
              {activeBot.uiSurface.embeddedAppSlug
                ? ` (${activeBot.uiSurface.embeddedAppSlug})`
                : null}
            </span>
          </div>
        ) : null}
        {!isCompactedArchive &&
        resolvedSurface.hasCustomSurface &&
        resolvedSurface.allowViewSwitch ? (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-3 py-1.5 text-xs"
            data-botvis-ui-surface-switcher={activeSurfaceMode}
          >
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={activeSurfaceMode === "workspace_app" ? "default" : "ghost"}
                aria-pressed={activeSurfaceMode === "workspace_app"}
                onClick={() => setActiveSurfaceMode("workspace_app")}
              >
                <LayoutGridIcon className="size-3" />
                {t("System Workspace", "系统工作台")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={activeSurfaceMode === "chat" ? "default" : "ghost"}
                aria-pressed={activeSurfaceMode === "chat"}
                onClick={() => setActiveSurfaceMode("chat")}
              >
                <MessageSquareIcon className="size-3" />
                {t("Chat", "传统对话")}
              </Button>
            </div>
            {activeSurfaceMode === "workspace_app" ? (
              <Button
                type="button"
                size="xs"
                variant={chatDrawerOpen ? "secondary" : "outline"}
                onClick={() => setChatDrawerOpen((open) => !open)}
              >
                <MessageSquareIcon className="size-3" />
                {chatDrawerOpen
                  ? t("Hide AI Chat", "收起 AI 对话")
                  : t("Open AI Chat", "呼出 AI 对话")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {dirtyBotSystems.length > 0 ? (
          <div
            className="space-y-1.5 border-b border-amber-500/35 bg-amber-500/8 px-3 py-1.5 text-xs"
            data-botvis-bot-systems-status-bar=""
          >
            {dirtyBotSystems.map((sys) => (
              <div key={sys.id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <GitBranchIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="truncate font-medium text-foreground">{sys.name}</span>
                  <Badge
                    variant="outline"
                    size="sm"
                    className="border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                  >
                    {t(
                      `Unreleased changes (${sys.unreleasedFileCount ?? 1})`,
                      `有未发布改动 (${sys.unreleasedFileCount ?? 1})`,
                    )}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={systemsBarBusy !== null}
                    onClick={() => {
                      setSystemsBarBusy(`release:${sys.id}`);
                      setSystemsBarNotice(null);
                      void api
                        .releaseManagedSystem(sys.id)
                        .then((res) => {
                          setSystemsBarDiff(null);
                          setSystemsBarNotice(
                            t(
                              `Published ${sys.name} (${res.release.releaseId})`,
                              `已发布「${sys.name}」新版 ${res.release.releaseId}`,
                            ),
                          );
                          bumpBotvisEventVersion();
                          return loadBotSystems();
                        })
                        .catch((err) => {
                          setSystemsBarNotice(err instanceof Error ? err.message : String(err));
                        })
                        .finally(() => setSystemsBarBusy(null));
                    }}
                  >
                    <RocketIcon className="size-3" />
                    {systemsBarBusy === `release:${sys.id}`
                      ? t("Publishing...", "发布中...")
                      : t("Test & Release", "测试并发布新版")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={systemsBarBusy !== null}
                    onClick={() => {
                      if (systemsBarDiff?.systemId === sys.id) {
                        setSystemsBarDiff(null);
                        return;
                      }
                      setSystemsBarBusy(`diff:${sys.id}`);
                      void api
                        .getManagedSystemDiff(sys.id)
                        .then((diff) => setSystemsBarDiff(diff))
                        .finally(() => setSystemsBarBusy(null));
                    }}
                  >
                    <FileDiffIcon className="size-3" />
                    {t("View Diff", "查看改动")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={systemsBarBusy !== null}
                    onClick={() => {
                      setSystemsBarBusy(`revert:${sys.id}`);
                      setSystemsBarNotice(null);
                      void api
                        .revertManagedSystemRepo(sys.id)
                        .then(() => {
                          setSystemsBarDiff(null);
                          bumpBotvisEventVersion();
                          return loadBotSystems();
                        })
                        .finally(() => setSystemsBarBusy(null));
                    }}
                  >
                    <RotateCcwIcon className="size-3" />
                    {t("Revert", "撤销修改")}
                  </Button>
                </div>
              </div>
            ))}
            {systemsBarNotice ? (
              <div className="text-[11px] text-foreground">{systemsBarNotice}</div>
            ) : null}
            {systemsBarDiff ? (
              <pre className="max-h-40 overflow-auto rounded border border-amber-500/30 bg-background/80 p-2 font-mono text-[10px] leading-relaxed text-foreground">
                {systemsBarDiff.diffText ||
                  systemsBarDiff.statText ||
                  t("No text diff available.", "暂无文本差异。")}
              </pre>
            ) : null}
          </div>
        ) : null}
        {effectiveConversationId && isScheduleChildConversationId(effectiveConversationId) ? (
          <ScheduleRunContextBanner
            conversationId={effectiveConversationId}
            botName={activeBot.name}
          />
        ) : null}
        {selectedConversation && !isCompactedArchive && selectedConversation.archivedAt ? (
          <div className="flex items-center justify-between gap-3 border-b border-border/70 bg-muted/40 px-4 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <ArchiveIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {t(
                  "This conversation is archived.",
                  "当前会话已归档，你仍可浏览历史记录或随时恢复。",
                )}
              </span>
            </div>
            {onUnarchiveConversation ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={restoringArchived}
                onClick={() => {
                  setRestoringArchived(true);
                  void Promise.resolve(onUnarchiveConversation(selectedConversation.id)).finally(
                    () => setRestoringArchived(false),
                  );
                }}
              >
                <ArchiveRestoreIcon className="size-3.5" />
                <span>{t("Restore", "恢复会话")}</span>
              </Button>
            ) : null}
          </div>
        ) : selectedConversation &&
          !selectedConversation.archivedAt &&
          selectedConversation.compactedSummary ? (
          <div className="flex items-start gap-2 border-b border-border/70 bg-amber-500/8 px-4 py-2 text-xs text-muted-foreground">
            <FileArchiveIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-medium text-foreground/90">
                {t(
                  "Compacted summary (earlier detail pruned)",
                  "已压缩历史摘要（早期过程数据已清理）",
                )}
              </div>
              <p className="whitespace-pre-line text-[11.5px] leading-relaxed">
                {selectedConversation.compactedSummary}
              </p>
            </div>
          </div>
        ) : null}
        {isCompactedArchive && selectedConversation ? (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6 scrollbar-gutter-both">
            <div className="w-full max-w-xl space-y-4 workspace-card p-6">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400">
                    <FileArchiveIcon className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {selectedConversation.title}
                    </h2>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        "Cold conversation compacted: intermediate logs and tool outputs were pruned to save space.",
                        "冷数据已自动压缩：中间工具日志与原始消息已清理，仅保留下方核心摘要。",
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border/70 bg-background/70 p-3.5">
                <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                  {t("Preserved Summary", "保留的摘要")}
                </div>
                <p className="whitespace-pre-line text-xs leading-relaxed text-foreground">
                  {selectedConversation.compactedSummary?.trim() || selectedConversation.title}
                </p>
              </div>

              {onUnarchiveConversation ? (
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={restoringArchived}
                    onClick={() => {
                      setRestoringArchived(true);
                      void Promise.resolve(
                        onUnarchiveConversation(selectedConversation.id),
                      ).finally(() => setRestoringArchived(false));
                    }}
                  >
                    <ArchiveRestoreIcon className="size-3.5" />
                    <span>{t("Restore & Continue Chat", "恢复并继续对话")}</span>
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : activeSurfaceMode === "workspace_app" && customSurfaceElement ? (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{customSurfaceElement}</div>
            {!chatDrawerOpen ? (
              <button
                type="button"
                onClick={() => setChatDrawerOpen(true)}
                aria-label={t("Open AI Chat drawer", "在右侧呼出 AI 对话框")}
                data-botvis-workspace-chat-trigger=""
                className="group absolute right-0 top-1/2 z-20 flex -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-xl border border-r-0 border-border/80 bg-background/95 px-2 py-3 text-xs font-medium text-foreground shadow-lg backdrop-blur transition-all hover:bg-accent hover:pr-2.5"
              >
                <MessageSquareIcon className="size-4 text-primary transition-transform group-hover:scale-105" />
                <span className="text-[11px] leading-tight [writing-mode:vertical-rl]">
                  {t("AI Chat", "呼出对话")}
                </span>
              </button>
            ) : (
              <div
                className="absolute inset-y-0 right-0 z-20 flex w-[460px] max-w-[min(90%,560px)] flex-col border-l border-border/80 bg-background shadow-2xl"
                data-botvis-workspace-chat-drawer=""
              >
                <button
                  type="button"
                  onClick={() => setChatDrawerOpen(false)}
                  aria-label={t("Collapse AI Chat drawer", "收起右侧 AI 对话框")}
                  className="absolute -left-6 top-1/2 z-10 flex h-12 w-6 -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 border-border/80 bg-background/95 text-muted-foreground shadow-md backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
                >
                  <ChevronRightIcon className="size-3.5" />
                </button>
                <div className="flex shrink-0 items-center justify-between border-b border-border/70 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <MessageSquareIcon className="size-3.5 shrink-0 text-primary" />
                    <span className="truncate font-medium text-foreground">
                      {activeBot.uiSurface?.declarativeSchema?.chatDrawerTitle ??
                        t("AI Assistant Chat", "AI 助手对话")}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("Close chat drawer", "关闭对话抽屉")}
                    onClick={() => setChatDrawerOpen(false)}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col">{chatEngineElement}</div>
              </div>
            )}
          </div>
        ) : (
          chatEngineElement
        )}
      </div>

      <BotModeSidebarStatusPanel
        threadProjection={serverProjection}
        environmentId={primaryEnvId}
        threadId={activeThreadId}
        botId={activeBot.id}
        conversationId={effectiveConversationId}
        conversations={conversations}
        context={threadContext}
        projects={projects ?? []}
        projectsById={projectsById}
        pendingProposalCount={threadOverlaySummary.pendingProjectActions.length}
        pendingProjectActions={threadOverlaySummary.pendingProjectActions}
        onLocatePendingProjectAction={handleJumpToMessage}
        onReviewPendingProjectAction={setReviewingProjectAction}
        onCancelPendingProjectAction={handleCancelPendingProjectAction}
        cancellingProjectActionId={busyProjectActionId}
        pendingApprovalCount={threadOverlaySummary.pendingApprovalsCount}
        onInsertPrompt={applyStarterPrompt}
        onOpenChangedFiles={() => onChangedFilesOpenChange(true)}
        onRefreshContext={refreshThreadContext}
      />

      {reviewingProjectAction ? (
        <BotProjectActionDialog
          key={`${reviewingProjectAction.messageId}:${reviewingProjectAction.proposal.status ?? "pending"}`}
          open
          botName={activeBot.name}
          proposal={reviewingProjectAction.proposal}
          projects={projects ?? []}
          submitting={busyProjectActionId === reviewingProjectAction.messageId}
          onOpenChange={(open) => {
            if (!open) setReviewingProjectAction(null);
          }}
          onConfirm={(projectIds, executionMode) =>
            void handleResolvePendingProjectAction(
              reviewingProjectAction.messageId,
              "confirm",
              projectIds,
              executionMode,
            )
          }
          onCancelAction={() =>
            void handleResolvePendingProjectAction(reviewingProjectAction.messageId, "cancel")
          }
        />
      ) : null}

      <BotChatChangedFilesDrawer
        open={changedFilesOpen}
        changes={changedFiles}
        onOpenChange={onChangedFilesOpenChange}
        onJumpToMessage={handleJumpToMessage}
        t={t}
      />
    </div>
  );
}
