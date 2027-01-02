import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftRightIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  FolderGit2Icon,
  InboxIcon,
  NetworkIcon,
  PlusIcon,
  RotateCcwIcon,
  SendIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import type {
  BotMemoryEntry,
  BotMemoryRecallMode,
  BotSidebarAppearancePreferences,
  MemoryProposal,
  OntologyContextHighlight,
} from "@botvis/contracts";
import { createReadLaterSync } from "@t3tools/client-runtime/state/read-later";
import { webReadLaterStore } from "~/state/readLaterStore";
import { ThreadId } from "@t3tools/contracts";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  getClientSettings,
  isClientSettingsHydrated,
  persistClientSettingsPatch,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import type { ExperimentalWebRightPanelSurfaceProps } from "~/product/WebFeature";
import { setSidebarAssetHubEnabled } from "~/sidebarViewMode/sidebarViewMode";

import {
  bumpBotvisEventVersion,
  consumeBotvisAllSessionsNavigationRequest,
  openBotvisHandoffModal,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisWorkspaceMode,
  useBotvisApi,
  useBotvisLiveSync,
  useBotvisEnvironmentId,
  useBotvisStore,
  useBotvisRefreshEffect,
} from "../context/BotvisContext.tsx";
import { BOTVIS_V02_LABELS, useBotvisText } from "../i18n.ts";
import { parseBotStoreInstallDeepLink } from "../botStoreDeepLink.ts";
import { buildAllSessionsRouteSearch } from "../views/allSessionsRoute.ts";
import { AppDiagnosticReportDialog } from "./AppDiagnosticReportDialog.tsx";
import { ChatGptDotForwardSection } from "./ChatGptDotSettings.tsx";
import { BotvisBrandMark } from "./BotvisBrandMark.tsx";
import { BotvisTrayUnreadCoordinator } from "./BotvisTrayUnreadCoordinator.tsx";
import { ConnectorsManagerModal } from "./ConnectorsManagerModal.tsx";
import { CreditTopupModal } from "./CreditTopupModal.tsx";
import { InterruptedTasksCoordinator } from "./InterruptedTasksCoordinator.tsx";
import { WelcomeOnboardingModal } from "./WelcomeOnboardingModal.tsx";
import {
  ensureBotvisSnapshotSynced,
  useBotvisSharedSnapshot,
  useBotvisThreadContext,
} from "./BotvisThreadIntegration.tsx";
import { HandoffModal } from "./HandoffModal.tsx";
import {
  MemoryOrganizationFields,
  MemoryTopicLabels,
  useMemoryOrganization,
} from "./MemoryTopics.tsx";
import { MemoryRecallBadge, MemoryRecallField } from "./MemoryRecall.tsx";
import { QuickCommandLogDrawer } from "./QuickCommandLogDrawer.tsx";
import { ScheduleDetailDrawer } from "./ScheduleDetailDrawer.tsx";
import { TaskStatusBadge } from "./StatusBadges.tsx";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { UiBundleUpdateBanner } from "./UiBundleUpdateBanner.tsx";
import {
  resolveTaskNavigationTarget,
  resolveTaskTargetDisplay,
} from "./BotvisThreadIntegration.logic.ts";
import {
  areSidebarAppearancesEqual,
  extractSidebarAppearanceFromClientSettings,
  hasCustomSidebarAppearance,
  normalizeSidebarAppearance,
  sidebarAppearanceToClientSettingsPatch,
} from "./sidebarAppearanceSync.logic.ts";
import { canRetryTask, retryTask } from "../taskActions.ts";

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

function useBotvisSidebarAppearanceSync() {
  const api = useBotvisApi();
  const hydrated = useClientSettingsHydrated();
  const sidebarBotLayout = useClientSettings((settings) => settings.sidebarBotLayout);
  const sidebarSessionCenterMode = useClientSettings(
    (settings) => settings.sidebarSessionCenterMode,
  );
  const sidebarRecentSessionsEnabled = useClientSettings(
    (settings) => settings.sidebarRecentSessionsEnabled,
  );
  const sidebarHostSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarHostSwitcherEnabled,
  );
  const sidebarViewSwitcherEnabled = useClientSettings(
    (settings) => settings.sidebarViewSwitcherEnabled,
  );
  const sidebarHiddenViewModes = useClientSettings((settings) => settings.sidebarHiddenViewModes);

  const localAppearance = useMemo(
    () =>
      extractSidebarAppearanceFromClientSettings({
        sidebarBotLayout,
        sidebarSessionCenterMode,
        sidebarRecentSessionsEnabled,
        sidebarHostSwitcherEnabled,
        sidebarViewSwitcherEnabled,
        sidebarHiddenViewModes,
      }),
    [
      sidebarBotLayout,
      sidebarSessionCenterMode,
      sidebarRecentSessionsEnabled,
      sidebarHostSwitcherEnabled,
      sidebarViewSwitcherEnabled,
      sidebarHiddenViewModes,
    ],
  );

  const lastSyncedRef = useRef<BotSidebarAppearancePreferences | null>(null);
  const pulledEnvKeyRef = useRef<string | null>(null);
  const activeEnvKeyRef = useRef<string | null>(null);
  const seededServerRef = useRef(false);
  const envKey = api.baseUrl;

  const pullAppearance = useCallback(async () => {
    try {
      const prefs = await api.getBotSidebarPreferences();
      pulledEnvKeyRef.current = envKey;
      if (prefs.appearance) {
        const remote = normalizeSidebarAppearance(prefs.appearance);
        lastSyncedRef.current = remote;
        const currentLocal = extractSidebarAppearanceFromClientSettings(getClientSettings());
        if (!areSidebarAppearancesEqual(currentLocal, remote)) {
          await persistClientSettingsPatch(sidebarAppearanceToClientSettingsPatch(remote));
        }
        return;
      }
      if (!isClientSettingsHydrated() || seededServerRef.current) return;
      const currentLocal = extractSidebarAppearanceFromClientSettings(getClientSettings());
      lastSyncedRef.current = currentLocal;
      if (hasCustomSidebarAppearance(currentLocal)) {
        seededServerRef.current = true;
        await api.updateBotSidebarPreferences({ appearance: currentLocal }).catch(() => {
          seededServerRef.current = false;
        });
      }
    } catch {
      // Leave local appearance untouched if backend is temporarily unreachable.
    }
  }, [api, envKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reset sync cursor when switching active environment
  useEffect(() => {
    if (activeEnvKeyRef.current === envKey) return;
    activeEnvKeyRef.current = envKey;
    pulledEnvKeyRef.current = null;
    lastSyncedRef.current = null;
    seededServerRef.current = false;
  }, [envKey]);

  useBotvisRefreshEffect(pullAppearance, undefined, {
    eventTypes: ["bot.sidebar_preferences_updated"],
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- push local PC appearance changes to server so mobile stays in sync
  useEffect(() => {
    if (!hydrated || pulledEnvKeyRef.current !== envKey) return;
    if (areSidebarAppearancesEqual(lastSyncedRef.current, localAppearance)) return;
    if (lastSyncedRef.current === null && !hasCustomSidebarAppearance(localAppearance)) {
      lastSyncedRef.current = localAppearance;
      return;
    }
    lastSyncedRef.current = localAppearance;
    void api.updateBotSidebarPreferences({ appearance: localAppearance }).catch(() => {
      // Allow retry on next edit if the server was unreachable.
      if (areSidebarAppearancesEqual(lastSyncedRef.current, localAppearance)) {
        lastSyncedRef.current = null;
      }
    });
  }, [api, envKey, hydrated, localAppearance]);
}

export function BotvisCoordinator() {
  useBotvisLiveSync();
  useBotvisSidebarAppearanceSync();
  const environmentId = useBotvisEnvironmentId();
  const api = useBotvisApi(environmentId);
  const reading = useMemo(
    () =>
      environmentId
        ? createReadLaterSync(webReadLaterStore, environmentId, api.syncReadLater)
        : null,
    [api, environmentId],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind reading updates to this environment's connection
  useEffect(() => reading?.start(), [reading]);
  const refreshReading = useCallback(
    async (reason: "mount" | "event") => {
      if (reason === "event") await reading?.refresh();
    },
    [reading],
  );
  useBotvisRefreshEffect(refreshReading, environmentId, { eventTypes: ["bot.reading_updated"] });
  const navigate = useNavigate();
  const handledDeepLinkRef = useRef<string | null>(null);
  const syncAssetHubStatus = useCallback(async () => {
    try {
      const status = await api.getAssetHubStatus();
      setSidebarAssetHubEnabled(status.enabled);
    } catch {
      // Leave current state untouched if backend is temporarily unreachable.
    }
  }, [api]);
  useBotvisRefreshEffect(syncAssetHubStatus, undefined, {
    aggregateTypes: ["asset", "asset_hub", "settings"],
  });

  const { allSessionsNavigationRequest } = useBotvisStore();

  // Route All Sessions requests to the real `/sessions` workspace tab (never a modal dialog).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles imperative navigation requests from non-router triggers into the real /sessions route
  useEffect(() => {
    if (!allSessionsNavigationRequest) return;
    const req = consumeBotvisAllSessionsNavigationRequest();
    if (!req) return;
    const search = buildAllSessionsRouteSearch(req.preset);
    void navigate({
      to: "/$",
      params: { _splat: "sessions" },
      search: search as never,
    });
  }, [allSessionsNavigationRequest, navigate]);

  // B7: Handle Web query fallback (?botvisInstall=<slug> / ?install=<slug>) from any route
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs external URL deep-link query params with TanStack Router on mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const parsed = parseBotStoreInstallDeepLink({
      href: window.location.href,
      search: window.location.search,
      hash: window.location.hash,
    });
    if (!parsed) return;
    const key = `${parsed.slug}:${parsed.version ?? ""}`;
    if (handledDeepLinkRef.current === key) return;
    handledDeepLinkRef.current = key;
    if (
      !window.location.pathname.includes("/bot-store") &&
      !window.location.hash.includes("/bot-store")
    ) {
      void navigate({
        to: "/$",
        params: { _splat: "bot-store" },
        search: {
          install: parsed.slug,
          ...(parsed.autoInstall ? { autoInstall: "1" } : {}),
          ...(parsed.source ? { source: parsed.source } : {}),
          ...(parsed.version ? { version: parsed.version } : {}),
        } as never,
      });
    }
  }, [navigate]);
  return (
    <>
      <BotvisTrayUnreadCoordinator />
      <InterruptedTasksCoordinator />
      <TaskDetailDrawer />
      <HandoffModal />
      <ScheduleDetailDrawer />
      <QuickCommandLogDrawer />
      <WelcomeOnboardingModal />
      <CreditTopupModal />
      <AppDiagnosticReportDialog />
      <ConnectorsManagerModal />
      <UiBundleUpdateBanner />
    </>
  );
}

export function BotvisRightPanelSurface(props: ExperimentalWebRightPanelSurfaceProps) {
  const navigate = useNavigate();
  const api = useBotvisApi();
  useBotvisLiveSync();
  const { badges, sseStatus } = useBotvisStore();
  const snapshot = useBotvisSharedSnapshot();
  const t = useBotvisText();
  const rawThreadId = String(props.threadId);
  const rawProjectId = props.projectId ? String(props.projectId) : null;
  const { context, refresh: refreshThreadContext } = useBotvisThreadContext(
    rawThreadId,
    rawProjectId,
  );

  const [globalMemories, setGlobalMemories] = useState<ReadonlyArray<BotMemoryEntry>>([]);
  const [scopedMemories, setScopedMemories] = useState<ReadonlyArray<BotMemoryEntry>>([]);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [memoryRecallMode, setMemoryRecallMode] = useState<BotMemoryRecallMode>("auto");
  const organization = useMemoryOrganization();
  const [organizing, setOrganizing] = useState(false);
  const [savingMemory, setSavingMemory] = useState(false);
  const [memoryScopeChoice, setMemoryScopeChoice] = useState<"scoped" | "global">(
    rawProjectId ? "scoped" : "global",
  );
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);

  const [dispatchKind, setDispatchKind] = useState<"bot" | "project">("bot");
  const [selectedTargetId, setSelectedTargetId] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [dispatchFeedback, setDispatchFeedback] = useState<string | null>(null);

  const resolvedProjectId = context?.project?.id ?? rawProjectId;
  const resolvedBotId = context?.bot?.id ?? null;

  const loadVersion = useRef(0);
  const loadMemories = useCallback(
    async (reason: "mount" | "event" = "event") => {
      const version = ++loadVersion.current;
      await ensureBotvisSnapshotSynced(api, { force: reason === "event" });
      const [globalRes, localRes] = await Promise.all([
        api.listGlobalMemories("active").catch(() => null),
        resolvedProjectId
          ? api.listMemories({ projectId: resolvedProjectId }).catch(() => null)
          : resolvedBotId
            ? api.listBotMemories(resolvedBotId, { status: "active" }).catch(() => null)
            : Promise.resolve([] as BotMemoryEntry[]),
      ]);
      if (version !== loadVersion.current) return;
      if (globalRes !== null) {
        setGlobalMemories(globalRes.memories);
      }
      if (localRes !== null) {
        setScopedMemories(localRes.filter((entry) => entry.status === "active"));
      }
    },
    [api, resolvedBotId, resolvedProjectId],
  );

  useBotvisRefreshEffect(loadMemories, undefined, {
    aggregateTypes: ["memory", "memory_proposal", "ontology", "bot", "project"],
  });

  const botsById = useMemo(
    () => new Map(snapshot.bots.map((bot) => [bot.id, bot] as const)),
    [snapshot.bots],
  );
  const projectsById = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project] as const)),
    [snapshot.projects],
  );

  const activeBots = useMemo(() => snapshot.bots.filter((bot) => bot.enabled), [snapshot.bots]);
  const dispatchableProjects = useMemo(
    () =>
      snapshot.projects.filter(
        (project) => project.status === "active" && project.id !== resolvedProjectId,
      ),
    [resolvedProjectId, snapshot.projects],
  );

  const effectiveTargetId = useMemo(() => {
    if (dispatchKind === "bot") {
      if (selectedTargetId && activeBots.some((b) => b.id === selectedTargetId)) {
        return selectedTargetId;
      }
      return activeBots[0]?.id ?? "";
    }
    if (selectedTargetId && dispatchableProjects.some((p) => p.id === selectedTargetId)) {
      return selectedTargetId;
    }
    return dispatchableProjects[0]?.id ?? "";
  }, [activeBots, dispatchKind, dispatchableProjects, selectedTargetId]);

  const ontologyHighlights = useMemo<ReadonlyArray<OntologyContextHighlight>>(() => {
    const map = new Map<string, OntologyContextHighlight>();
    for (const enrichment of context?.turnEnrichments ?? []) {
      for (const item of enrichment.ontologyHighlights ?? []) {
        map.set(item.entityId, item);
      }
    }
    return Array.from(map.values());
  }, [context?.turnEnrichments]);

  const pendingProposals = useMemo(
    () => (context?.memoryProposals ?? []).filter((p) => p.status === "pending"),
    [context?.memoryProposals],
  );

  const handleSaveMemory = async () => {
    const trimmed = memoryDraft.trim();
    if (!trimmed || savingMemory || organization.invalid) return;
    setSavingMemory(true);
    try {
      const canSaveScoped =
        memoryScopeChoice === "scoped" &&
        (resolvedBotId !== null || activeBots[0]?.id !== undefined);
      if (canSaveScoped) {
        const botId = resolvedBotId ?? activeBots[0]!.id;
        await api.saveMemory({
          botId,
          scope: resolvedProjectId ? "project" : "bot",
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          contentRef: "inline:mem",
          content: trimmed,
          recallMode: memoryRecallMode,
          ...organization.patch,
        });
      } else {
        await api.createGlobalMemory({
          content: trimmed,
          recallMode: memoryRecallMode,
          ...organization.patch,
          ...(resolvedBotId ? { sourceBotId: resolvedBotId } : {}),
        });
      }
      setMemoryDraft("");
      setMemoryRecallMode("auto");
      organization.reset();
      setOrganizing(false);
      bumpBotvisEventVersion();
    } finally {
      setSavingMemory(false);
    }
  };

  const handleResolveProposal = async (proposal: MemoryProposal, decision: "accept" | "reject") => {
    setBusyProposalId(proposal.id);
    try {
      if (proposal.botId && proposal.botId !== "global") {
        await api.resolveBotMemoryProposal(proposal.botId, proposal.id, { decision });
      } else {
        await api.resolveGlobalMemoryProposal(proposal.id, { decision });
      }
      bumpBotvisEventVersion();
      await refreshThreadContext();
    } finally {
      setBusyProposalId(null);
    }
  };

  const handleDispatch = async () => {
    const prompt = dispatchPrompt.trim();
    if (!prompt || !effectiveTargetId || dispatching) return;
    setDispatching(true);
    setDispatchFeedback(null);
    try {
      if (dispatchKind === "bot") {
        await api.dispatchThreadMention(rawThreadId, {
          targetType: "bot",
          botId: effectiveTargetId,
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          prompt,
        });
      } else {
        await api.dispatchThreadMention(rawThreadId, {
          targetType: "project",
          projectId: effectiveTargetId,
          prompt,
        });
      }
      setDispatchPrompt("");
      setDispatchFeedback(t("Dispatched task", "已派发任务"));
      bumpBotvisEventVersion();
      await refreshThreadContext();
    } catch (err) {
      setDispatchFeedback(err instanceof Error ? err.message : t("Dispatch failed", "派发失败"));
    } finally {
      setDispatching(false);
    }
  };

  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

  const handleRetryTask = async (taskId: string) => {
    setRetryingTaskId(taskId);
    try {
      await retryTask(api, taskId);
      bumpBotvisEventVersion();
      await refreshThreadContext();
    } finally {
      setRetryingTaskId((current) => (current === taskId ? null : current));
    }
  };

  const isRunning = badges.runningTasks > 0;
  const tasks = context?.tasks ?? [];

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3 text-xs text-foreground">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <BotvisBrandMark running={isRunning} size="xs" />
          <span className="truncate font-semibold tracking-tight">
            {t("Botvis Control Plane", "Botvis 控制面板")}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            className={
              sseStatus === "connected"
                ? "size-1.5 rounded-full bg-emerald-500"
                : sseStatus === "connecting"
                  ? "size-1.5 rounded-full bg-amber-500"
                  : "size-1.5 rounded-full bg-muted-foreground/45"
            }
            aria-hidden="true"
          />
          {sseStatus === "connected"
            ? t("Live", "实时")
            : sseStatus === "connecting"
              ? t("Syncing", "同步中")
              : t("Standby", "待机")}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="text-[11px] text-muted-foreground">{t("Needs Action", "待处理")}</div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {badges.needsActionTasks}
          </div>
        </div>
        <div className="rounded-md border border-border bg-card p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {badges.pendingApprovals > 0 ? (
              <span className="size-1.5 rounded-full bg-amber-500" aria-hidden="true" />
            ) : null}
            {t("Approvals", "待审批")}
          </div>
          <div className="mt-1 font-mono text-base font-semibold tabular-nums">
            {badges.pendingApprovals}
          </div>
        </div>
      </div>

      <section className="space-y-2 rounded-lg border border-border/70 bg-card/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <BrainIcon className="size-3.5 text-primary" />
            <span>{t("Memory & Ontology", "记忆与知识本体")}</span>
          </div>
          <button
            type="button"
            onClick={() => void navigate({ to: "/$", params: { _splat: "ontology" } })}
            className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
          >
            <NetworkIcon className="size-3" />
            {t("Graph", "图谱")}
          </button>
        </div>

        {pendingProposals.length > 0 ? (
          <div className="space-y-1.5">
            {pendingProposals.map((proposal) => {
              const busy = busyProposalId === proposal.id;
              return (
                <div
                  key={proposal.id}
                  className="space-y-1.5 rounded-md border border-primary/25 bg-primary/5 p-2"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <Badge variant="outline" size="sm">
                      {getProposalScopeLabel(proposal.targetScope, t)}
                    </Badge>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="default"
                        disabled={busy}
                        onClick={() => void handleResolveProposal(proposal, "accept")}
                      >
                        <CheckIcon className="size-3" />
                        {t("Approve", "同意")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleResolveProposal(proposal, "reject")}
                      >
                        <XIcon className="size-3" />
                        {t("Reject", "拒绝")}
                      </Button>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-muted-foreground">
                    {proposal.proposedSummary ?? proposal.proposedContent}
                  </p>
                </div>
              );
            })}
          </div>
        ) : null}

        {scopedMemories.length > 0 || globalMemories.length > 0 ? (
          <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
            {scopedMemories.slice(0, 4).map((mem) => (
              <div
                key={mem.id}
                className="flex items-start gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1"
              >
                <Badge variant="secondary" size="sm">
                  {resolvedProjectId ? t("Project", "项目") : t("Bot", "Bot")}
                </Badge>
                <MemoryRecallBadge entry={mem} />
                <div className="min-w-0 flex-1 text-[11px] text-foreground">
                  <span className="line-clamp-2">
                    {mem.summary || mem.content || mem.contentRef}
                  </span>
                  <MemoryTopicLabels entry={mem} />
                </div>
              </div>
            ))}
            {globalMemories.slice(0, 4).map((mem) => (
              <div
                key={mem.id}
                className="flex items-start gap-1.5 rounded border border-border/60 bg-background/70 px-2 py-1"
              >
                <Badge variant="outline" size="sm">
                  {t("Global", "全局")}
                </Badge>
                <MemoryRecallBadge entry={mem} />
                <div className="min-w-0 flex-1 text-[11px] text-foreground">
                  <span className="line-clamp-2">
                    {mem.summary || mem.content || mem.contentRef}
                  </span>
                  <MemoryTopicLabels entry={mem} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            {t("No active memories recorded yet.", "当前暂无生效记忆。")}
          </p>
        )}

        {ontologyHighlights.length > 0 ? (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {ontologyHighlights.slice(0, 6).map((entity) => (
              <Badge key={entity.entityId} variant="outline" size="sm">
                {entity.entityName}
              </Badge>
            ))}
          </div>
        ) : null}

        <div className="space-y-1.5 pt-1">
          <div className="flex items-center gap-1">
            {resolvedProjectId || resolvedBotId ? (
              <button
                type="button"
                onClick={() => setMemoryScopeChoice("scoped")}
                className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                  memoryScopeChoice === "scoped"
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {resolvedProjectId ? t("Project", "项目记忆") : t("Bot", "Bot 记忆")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setMemoryScopeChoice("global")}
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                memoryScopeChoice === "global"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("Global", "全局共享")}
            </button>
            <button
              type="button"
              aria-expanded={organizing}
              disabled={organization.invalid}
              onClick={() => setOrganizing(!organizing)}
              className="ml-auto text-[11px] text-primary hover:underline"
            >
              {t("Topics & entities", "主题与实体")}
            </button>
          </div>
          {organizing ? <MemoryOrganizationFields draft={organization} /> : null}
          <MemoryRecallField value={memoryRecallMode} onChange={setMemoryRecallMode} />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={memoryDraft}
              onChange={(event) => setMemoryDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void handleSaveMemory();
                }
              }}
              placeholder={t("Quick add memory...", "快速记录一条记忆...")}
              aria-label={t("Quick add memory", "快速记录记忆")}
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!memoryDraft.trim() || savingMemory || organization.invalid}
              aria-label={t("Save memory", "保存记忆")}
              onClick={() => void handleSaveMemory()}
            >
              <PlusIcon className="size-3" />
              {t("Save", "保存")}
            </Button>
          </div>
        </div>
      </section>

      <section className="space-y-2 rounded-lg border border-border/70 bg-card/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <InboxIcon className="size-3.5 text-primary" />
            <span>{t("Linked & Dispatched Tasks", "关联与派发任务")}</span>
          </div>
          <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
            {tasks.length}
          </span>
        </div>

        {tasks.length > 0 ? (
          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
            {tasks.map((task) => {
              const targetDisplay = resolveTaskTargetDisplay({
                task,
                botsById,
                projectsById,
              });
              const openTaskConversation = () => {
                const navTarget = resolveTaskNavigationTarget(task, {
                  isBotMode: context?.mode === "bot",
                  botId: resolvedBotId,
                  conversationId: context?.conversationId ?? null,
                  threadId: rawThreadId,
                });
                if (navTarget.kind === "bot") {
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
              return (
                <div
                  key={task.id}
                  className="space-y-1.5 rounded-md border border-border/70 bg-background/80 p-2"
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={openTaskConversation}
                      className="line-clamp-2 min-w-0 flex-1 text-left font-medium text-foreground hover:text-primary hover:underline"
                    >
                      {task.title}
                    </button>
                    <TaskStatusBadge status={task.status} task={task} />
                  </div>
                  {targetDisplay.targetLabel ? (
                    <div className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
                      {targetDisplay.targetKind === "bot" ? (
                        <BotIcon className="size-3 shrink-0" />
                      ) : (
                        <FolderGit2Icon className="size-3 shrink-0" />
                      )}
                      <span className="truncate">{targetDisplay.targetLabel}</span>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={openTaskConversation}
                    >
                      <SendIcon className="size-3" />
                      {t("View Details", "查看详情")}
                    </Button>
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
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            {t("No tasks linked to this thread yet.", "当前会话暂无关联任务。")}
          </p>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-border/70 bg-card/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-foreground">
            {t("Cross-Project & Bot Dispatch", "跨项目 / Bot 派发")}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setDispatchKind("bot");
                setSelectedTargetId("");
              }}
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                dispatchKind === "bot"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("Bot", "Bot")}
            </button>
            <button
              type="button"
              onClick={() => {
                setDispatchKind("project");
                setSelectedTargetId("");
              }}
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                dispatchKind === "project"
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t("Project", "项目")}
            </button>
          </div>
        </div>

        <select
          value={effectiveTargetId}
          onChange={(event) => setSelectedTargetId(event.target.value)}
          aria-label={
            dispatchKind === "bot" ? t("Target Bot", "目标 Bot") : t("Target Project", "目标项目")
          }
          className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          {dispatchKind === "bot" ? (
            activeBots.length > 0 ? (
              activeBots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))
            ) : (
              <option value="">{t("No active Bots", "暂无可用 Bot")}</option>
            )
          ) : dispatchableProjects.length > 0 ? (
            dispatchableProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))
          ) : (
            <option value="">{t("No target projects", "暂无可选项目")}</option>
          )}
        </select>

        <textarea
          rows={2}
          value={dispatchPrompt}
          onChange={(event) => setDispatchPrompt(event.target.value)}
          placeholder={
            dispatchKind === "bot"
              ? t("Instruction for selected Bot...", "输入派发给该 Bot 的任务指令...")
              : t("Cross-project task instruction...", "输入派发给目标项目的任务指令...")
          }
          className="w-full resize-none rounded-md border border-border bg-background p-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />

        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] text-muted-foreground">
            {dispatchFeedback ?? ""}
          </span>
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={!effectiveTargetId || !dispatchPrompt.trim() || dispatching}
            onClick={() => void handleDispatch()}
          >
            <SendIcon className="size-3" />
            {dispatching ? t("Dispatching...", "派发中...") : t("Dispatch", "派发")}
          </Button>
        </div>
      </section>

      <ChatGptDotForwardSection
        sourceTitle={rawThreadId}
        sourceSessionId={rawThreadId}
        sourceWorkspaceRoot={context?.project?.workspaceRoot ?? null}
      />

      <div className="space-y-1.5 border-t border-border/70 pt-2">
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            openBotvisHandoffModal({
              taskId: rawThreadId,
              conversationId: rawThreadId,
              defaultGoal: t(`Continue thread ${rawThreadId}`, `继续会话 ${rawThreadId}`),
            })
          }
        >
          <ArrowLeftRightIcon className="size-3.5" />
          {t("Hand off thread to another Agent", "将当前会话交接给其他 Agent")}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => void navigate({ to: "/settings/$section", params: { section: "botvis" } })}
        >
          <ShieldCheckIcon className="size-3.5" />
          {t("Open Approvals & Audit", "打开审批与审计")}
        </Button>
      </div>
    </div>
  );
}
