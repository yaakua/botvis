import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { isDevLocalAiApp, isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  getSilentScheduleConversationIds,
  subscribeSilentScheduleTargets,
} from "@t3tools/client-runtime/state/task-run-badges";
import {
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  FolderGit2Icon,
  HistoryIcon,
  ImageIcon,
  ListTodoIcon,
  NetworkIcon,
  PanelRightIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  WrenchIcon,
} from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts";
import { botConversationThreadId } from "@botvis/contracts";
import type {
  BotTemplate,
  BotvisBotRole,
  Conversation,
  InboxTask,
  ProjectInstance,
  ProjectRootGroup,
} from "@botvis/contracts";

import { SessionErrorBoundary } from "~/components/SessionErrorBoundary";
import { Button } from "~/components/ui/button";
import { SlidingTabIndicator } from "~/components/ui/motion";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { openSessionWindow } from "~/lib/openSessionWindow";
import { subscribeDocumentReturn } from "~/lib/documentActivity";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useProjects } from "~/state/entities";
import { useUiStateStore } from "~/uiStateStore";

import { sortBotsByCreatedAt } from "../sorting.ts";
import type { BotRosterItem } from "../api.ts";
import { sessionTabs, type SessionTab } from "@t3tools/client-runtime/state/session-tabs";
import {
  BotSessionTitle,
  canCloseSessionWithShortcut,
  useSessionTabs,
} from "../components/SessionTabs.tsx";
import { BotConversationTabBar } from "../components/BotConversationTabBar.tsx";
import {
  resolveAfterClosingConversationTabs,
  resolveCloseActiveConversationTabAction,
} from "../components/BotConversationTabBar.logic.ts";
import { BotvisBotChatView } from "../components/BotvisBotChatView.tsx";

const BotConversationHistoryDialog = lazy(() =>
  import("../components/BotConversationHistoryDialog.tsx").then((module) => ({
    default: module.BotConversationHistoryDialog,
  })),
);
const BotEditorDialog = lazy(() =>
  import("../components/BotEditorDialog.tsx").then((module) => ({
    default: module.BotEditorDialog,
  })),
);
const BotEditorForm = lazy(() =>
  import("../components/BotEditorDialog.tsx").then((module) => ({
    default: module.BotEditorForm,
  })),
);
const BotMemoriesTab = lazy(() =>
  import("../components/BotMemoriesTab.tsx").then((module) => ({
    default: module.BotMemoriesTab,
  })),
);
const BotProjectsTab = lazy(() =>
  import("../components/BotProjectsTab.tsx").then((module) => ({
    default: module.BotProjectsTab,
  })),
);
const BotSchedulesTab = lazy(() =>
  import("../components/BotSchedulesTab.tsx").then((module) => ({
    default: module.BotSchedulesTab,
  })),
);
const BotProactiveTab = lazy(() =>
  import("../components/BotProactiveTab.tsx").then((module) => ({
    default: module.BotProactiveTab,
  })),
);
const BotSkillsTab = lazy(() =>
  import("../components/BotSkillsTab.tsx").then((module) => ({
    default: module.BotSkillsTab,
  })),
);
const BotTasksTab = lazy(() =>
  import("../components/BotTasksTab.tsx").then((module) => ({
    default: module.BotTasksTab,
  })),
);
import { StoreAppAvatar } from "../components/StoreAppAvatar.tsx";
import { BotvisBotAvatar, StoreSourceLabel } from "../components/BotvisBotAvatar.tsx";
import { BotvisBrandMark } from "../components/BotvisBrandMark.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import { BotvisDocsHelpLink } from "../components/BotvisDocsHelpLink.tsx";
import {
  ScheduleExecutorBadge,
  useScheduleExecutorContext,
} from "../components/ScheduleExecutorControls.tsx";
import type { ScheduleExecutorSelection } from "../components/scheduleExecutor.logic.ts";
import {
  isInternalBotvisChatProject,
  normalizeProjectRootPath,
  selectWorkspaceProjectsNeedingSync,
} from "../components/projectIdentity.logic.ts";
import {
  isBotCompletionUnread,
  resolveBotCharacterState,
  resolveBotSidebarStatus,
  resolveMarkReadTimestamp,
} from "../components/BotvisSidebarSection.logic.ts";
import { resolveConversationTabStatusMap } from "../components/botLiveStatus.logic.ts";
import { useLiveBotRoster } from "../components/useLiveBotRoster.ts";
import {
  bumpBotvisEventVersion,
  clearHighlightedAssetMessage,
  closeBotvisCreateDialog,
  consumeBotvisChatReturnTarget,
  consumePendingAssetComposerDraft,
  loadBotvisWorkspaceLists,
  readWorkspaceProjects,
  markBotvisBotReadOptimistic,
  openBotvisAttentionDrawer,
  openBotvisCreateDialog,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisSettingsSection,
  setBotvisWorkspaceMode,
  syncBotvisBots,
  syncBotvisConversations,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import {
  buildBotEditorSyncKey,
  buildConversationActivityMap,
  getHiddenBotConversations,
  getVisibleBotConversations,
  pickConversationForBot,
  resolveHubSelection,
  sortBotConversations,
} from "../hubSelection.ts";
import { BOTVIS_V02_LABELS, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { conversationIdForHostThread } from "../scheduledTasksAdapter.ts";
import { BotvisInboxContent } from "./BotvisInboxView.tsx";
import { BotvisPortfolioContent } from "./BotvisPortfolioView.tsx";
import { BotvisAssetsContent } from "./BotvisAssetsView.tsx";

const CLOSED_TABS_STORAGE_KEY = "botvis.closedConversationTabs.v1";

function loadClosedConversationIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(CLOSED_TABS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function saveClosedConversationIds(ids: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CLOSED_TABS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function sortBots(list: ReadonlyArray<BotRosterItem>): BotRosterItem[] {
  return sortBotsByCreatedAt(list);
}

const ROLE_LABELS: Readonly<Record<BotvisBotRole, readonly [string, string]>> = {
  supervisor: ["Supervisor", "总控"],
  domain: ["Domain", "领域"],
  worker: ["Worker", "执行器"],
  reviewer: ["Reviewer", "审查器"],
  observer: ["Observer", "观察器"],
};

const TEMPLATE_ZH_MAP: Readonly<
  Record<string, { readonly name: string; readonly role: string; readonly description: string }>
> = {
  "tpl-ecom-visual": {
    name: "商品视觉出图 Bot",
    role: "电商视觉",
    description:
      "国内电商商品主图、白底图转高端场景图、SKU 氛围图与详情页首屏视觉一键生成，产物自动归集到数据中心。",
  },
  "tpl-ecom-copy": {
    name: "电商卖点与详情文案 Bot",
    role: "电商文案",
    description:
      "专攻淘宝/天猫/抖音/小红书高转化卖点提炼、SEO 标题、详情页分屏文案与种草话术，自动沉淀结构化文案资产。",
  },
  "tpl-ecom-media": {
    name: "带货音视频加工 Bot",
    role: "带货音视频",
    description:
      "联动抖音/YouTube 爆款视频解析、人声/伴奏分离与带货短视频生成，承接主图一键接力制作短视频素材。",
  },
  "tpl-general-assistant": {
    name: "全能开发 Bot",
    role: "通用助手",
    description: "覆盖全部已确认项目的个人开发与项目协作 Bot，支持对话讨论、记忆管理与任务派发。",
  },
  "tpl-web-fleet": {
    name: "前端站点 Bot",
    role: "前端维护",
    description: "专注 Web 与前端项目（Next.js、Vite、Astro、React）的质量巡检、性能与 UI 检查。",
  },
  "tpl-release-infra": {
    name: "发布与运维 Bot",
    role: "发布运维",
    description: "负责 CI/CD、镜像构建、部署与基础设施巡检，涉及生产发布时强制人工审批。",
  },
  "tpl-readonly-auditor": {
    name: "代码与健康巡检 Bot",
    role: "只读审计",
    description: "只读模式进行代码审查、回归验证与定时健康检查，不直接修改业务代码。",
  },
};

export function BotvisHubView() {
  const activeEnvironmentId = useBotvisEnvironmentId();
  return <BotvisHubViewContent key={activeEnvironmentId ?? "__none__"} />;
}

function BotvisHubViewContent() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const gt = useGT();
  const t = useBotvisText();
  const {
    bots: storeBots,
    conversations: storeConversations,
    localBotReadState,
    selectedBotId,
    selectedConversationByBot,
    draftConversationByBot,
    botSettingsOpen: settingsOpen,
    botSettingsSection: settingsSection,
    chatReturnTarget,
    workspaceMode,
    createBotDialogOpen,
    highlightedAssetMessage,
    pendingAssetComposerDraft,
  } = useBotvisStore();
  const { bots: liveBots, threads: liveThreads } = useLiveBotRoster();
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const workspaceProjects = useProjects();
  const activeEnvironmentId = useBotvisEnvironmentId();

  const workspaceSyncCandidates = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ readonly name: string; readonly path: string }> = [];
    for (const project of workspaceProjects) {
      if (project.isScratch) continue;
      if (activeEnvironmentId && project.environmentId !== activeEnvironmentId) continue;
      const trimmedPath = project.workspaceRoot.trim();
      if (
        !trimmedPath ||
        seen.has(trimmedPath) ||
        isInternalBotvisChatProject({ id: project.id, name: project.title, path: trimmedPath })
      ) {
        continue;
      }
      seen.add(trimmedPath);
      list.push({ name: project.title, path: trimmedPath });
    }
    return list;
  }, [activeEnvironmentId, workspaceProjects]);

  const attemptedWorkspaceSyncRef = useRef<Set<string>>(new Set());

  const [bots, setBots] = useState<BotRosterItem[]>(() => [...storeBots]);
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [rootGroups, setRootGroups] = useState<ProjectRootGroup[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>(() => [...storeConversations]);
  const [tasks, setTasks] = useState<InboxTask[]>([]);

  const [closedConversationIds, setClosedConversationIds] = useState<Set<string>>(() =>
    loadClosedConversationIds(),
  );
  const [composerText, setComposerText] = useState("");
  const [changedFilesOpenBotId, setChangedFilesOpenBotId] = useState<string | null>(null);
  const [historyDialogBotId, setHistoryDialogBotId] = useState<string | null>(null);
  const [archivedCountByBot, setArchivedCountByBot] = useState<Record<string, number>>({});
  const [inspectedArchivedConversation, setInspectedArchivedConversation] =
    useState<Conversation | null>(null);

  const [editingBot, setEditingBot] = useState<BotRosterItem | null>(null);
  const [starterTemplate, setStarterTemplate] = useState<BotTemplate | null>(null);

  const [loading, setLoading] = useState(true);
  const [botsLoaded, setBotsLoaded] = useState(() => storeBots.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [settingsRefreshNonce, setSettingsRefreshNonce] = useState(0);
  const [lastInlineSavedKey, setLastInlineSavedKey] = useState<string | null>(null);
  const pendingManualRefreshRef = useRef(false);
  const loadHubSeqRef = useRef(0);
  const lastHubEnvRef = useRef(activeEnvironmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears previous host's local hub lists immediately when active environment changes
  useEffect(() => {
    if (lastHubEnvRef.current === activeEnvironmentId) return;
    lastHubEnvRef.current = activeEnvironmentId;
    loadHubSeqRef.current += 1;
    attemptedWorkspaceSyncRef.current.clear();
    setBots([]);
    setConversations([]);
    setProjects([]);
    setRootGroups([]);
    setTasks([]);
    setArchivedCountByBot({});
    setBotsLoaded(false);
    setLoading(true);
    setError(null);
  }, [activeEnvironmentId]);

  const loadHub = useCallback(async () => {
    const seq = ++loadHubSeqRef.current;
    const targetEnvId = activeEnvironmentId;
    setLoading(true);
    setError(null);
    try {
      const [lists, templateList, projectList] = await Promise.all([
        loadBotvisWorkspaceLists(api, targetEnvId),
        api.listBotTemplates().catch(() => null),
        readWorkspaceProjects(api, targetEnvId).catch(() => null),
      ]);
      if (seq !== loadHubSeqRef.current) return;
      const {
        bots: botList,
        rootGroups: rootGroupList,
        conversations: convRes,
        inbox: inboxList,
      } = lists;

      if (botList !== null) {
        const sortedBots = sortBots(botList);
        setBots(sortedBots);
        syncBotvisBots(sortedBots, targetEnvId);
        setBotsLoaded(true);
      }
      if (pendingManualRefreshRef.current) {
        pendingManualRefreshRef.current = false;
        setLastInlineSavedKey(null);
        setSettingsRefreshNonce((prev) => prev + 1);
      }
      if (templateList !== null) setTemplates(templateList);
      if (projectList !== null) {
        let nextProjects = projectList;
        const needingSync = selectWorkspaceProjectsNeedingSync(
          projectList,
          workspaceSyncCandidates,
        ).filter(
          (item) => !attemptedWorkspaceSyncRef.current.has(normalizeProjectRootPath(item.path)),
        );
        if (needingSync.length > 0) {
          for (const item of needingSync) {
            attemptedWorkspaceSyncRef.current.add(normalizeProjectRootPath(item.path));
          }
          const synced = await api.syncWorkspaceProjects(needingSync).catch(() => null);
          if (seq !== loadHubSeqRef.current) return;
          if (synced && synced.projects.length > 0) {
            nextProjects = synced.projects;
          }
        }
        setProjects(nextProjects);
      }
      if (rootGroupList !== null) setRootGroups(rootGroupList);
      if (convRes !== null) {
        setConversations(convRes.conversations);
        setArchivedCountByBot(convRes.archivedCountByBot);
        syncBotvisConversations(convRes.conversations, targetEnvId);
      }
      if (inboxList !== null) setTasks(inboxList);
    } catch (err) {
      if (seq !== loadHubSeqRef.current) return;
      setError(
        err instanceof Error ? err.message : t("Failed to load Bot workspace", "加载工作台失败"),
      );
    } finally {
      if (seq === loadHubSeqRef.current) {
        setLoading(false);
      }
    }
  }, [activeEnvironmentId, api, t, workspaceSyncCandidates]);

  useBotvisRefreshEffect(loadHub);

  const handleRefreshPage = useCallback(() => {
    pendingManualRefreshRef.current = true;
    bumpBotvisEventVersion();
  }, []);

  const activeBot = useMemo(() => {
    if (selectedBotId) {
      const matched = bots.find((bot) => bot.id === selectedBotId);
      if (matched) return matched;
    }
    const resolved = resolveHubSelection(bots, conversations, {
      botId: selectedBotId,
      conversationId: null,
    });
    return resolved.botId ? (bots.find((bot) => bot.id === resolved.botId) ?? null) : null;
  }, [bots, conversations, selectedBotId]);

  const changedFilesOpen = activeBot !== null && changedFilesOpenBotId === activeBot.id;
  const setChangedFilesOpen = useCallback(
    (open: boolean) => {
      setChangedFilesOpenBotId(open && activeBot ? activeBot.id : null);
    },
    [activeBot],
  );
  const historyDialogOpen = activeBot !== null && historyDialogBotId === activeBot.id;
  const setHistoryDialogOpen = useCallback(
    (open: boolean) => {
      setHistoryDialogBotId(open && activeBot ? activeBot.id : null);
    },
    [activeBot],
  );

  const activeBotForReadCheck = useMemo(() => {
    if (!activeBot) return null;
    return (
      liveBots.find((candidate) => candidate.id === activeBot.id) ??
      storeBots.find((candidate) => candidate.id === activeBot.id) ??
      activeBot
    );
  }, [activeBot, liveBots, storeBots]);

  const activeBotAttentionStatus = useMemo(() => {
    if (!activeBotForReadCheck) return null;
    const status = resolveBotSidebarStatus(activeBotForReadCheck, t);
    return status.kind === "attention" ? status : null;
  }, [activeBotForReadCheck, t]);

  const handleOpenActiveBotAttention = useCallback(() => {
    if (!activeBotForReadCheck) return;
    const pendingConfirmConvId = activeBotForReadCheck.pendingConfirmationConversationIds?.[0];
    if ((activeBotForReadCheck.pendingConfirmations ?? 0) > 0 && pendingConfirmConvId) {
      setBotvisDraftConversation(activeBotForReadCheck.id, false);
      selectBotvisConversation(activeBotForReadCheck.id, pendingConfirmConvId);
      setBotvisSettingsOpen(false);
      return;
    }
    if (activeBotForReadCheck.approvals > 0) {
      const botConvIds = new Set(
        conversations
          .filter((conv) => conv.botId === activeBotForReadCheck.id)
          .map((conv) => conv.id),
      );
      const pendingThread = liveThreads.find((thread) => {
        if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
        if (!thread.hasPendingApprovals && !thread.hasPendingUserInput) return false;
        const convId = conversationIdForHostThread(thread);
        return convId !== null && botConvIds.has(convId);
      });
      if (pendingThread) {
        const convId = conversationIdForHostThread(pendingThread);
        if (convId) {
          setBotvisDraftConversation(activeBotForReadCheck.id, false);
          selectBotvisConversation(activeBotForReadCheck.id, convId);
          setBotvisSettingsOpen(false);
          return;
        }
      }
      openBotvisAttentionDrawer();
      return;
    }
    if (activeBotForReadCheck.needsAction > 0) {
      setBotvisSettingsSection("tasks");
      setBotvisSettingsOpen(true);
    }
  }, [activeBotForReadCheck, conversations, liveThreads]);

  const effectiveConversations = useMemo(() => {
    const base =
      storeConversations.length === 0
        ? conversations
        : (() => {
            const seen = new Set(conversations.map((c) => c.id));
            const additions = storeConversations.filter((c) => !seen.has(c.id));
            return additions.length > 0 ? [...conversations, ...additions] : conversations;
          })();
    const activeOnly = base.filter((c) => !c.archivedAt);
    if (
      inspectedArchivedConversation &&
      !activeOnly.some((c) => c.id === inspectedArchivedConversation.id)
    ) {
      return [...activeOnly, inspectedArchivedConversation];
    }
    return activeOnly;
  }, [conversations, inspectedArchivedConversation, storeConversations]);

  const sortedActiveBotConversations = useMemo(
    () =>
      activeBot ? sortBotConversations(effectiveConversations, activeBot.id, activeBot.name) : [],
    [activeBot, effectiveConversations],
  );

  const silentConversationIds = useSyncExternalStore(
    subscribeSilentScheduleTargets,
    getSilentScheduleConversationIds,
    getSilentScheduleConversationIds,
  );

  const activeBotPendingConfirmConvIds = useMemo(() => {
    const ids = activeBotForReadCheck?.pendingConfirmationConversationIds;
    return ids && ids.length > 0 ? new Set(ids) : undefined;
  }, [activeBotForReadCheck?.pendingConfirmationConversationIds]);

  const baseConversationStatusById = useMemo(
    () =>
      resolveConversationTabStatusMap({
        threads: liveThreads,
        threadLastVisitedAtById,
        silentConversationIds,
        pendingConfirmationConversationIds: activeBotPendingConfirmConvIds,
      }),
    [activeBotPendingConfirmConvIds, liveThreads, silentConversationIds, threadLastVisitedAtById],
  );

  const effectiveClosedConversationIds = useMemo(() => {
    const preferred = activeBot ? (selectedConversationByBot[activeBot.id] ?? null) : null;
    if (!preferred || !closedConversationIds.has(preferred)) {
      return closedConversationIds;
    }
    const next = new Set(closedConversationIds);
    next.delete(preferred);
    return next;
  }, [activeBot, closedConversationIds, selectedConversationByBot]);

  const latestActivityAtByConversationId = useMemo(
    () => buildConversationActivityMap(liveThreads),
    [liveThreads],
  );

  const selectedConversationId = useMemo(() => {
    if (!activeBot) return null;
    const preferred = selectedConversationByBot[activeBot.id] ?? null;
    return pickConversationForBot(effectiveConversations, activeBot.id, preferred, {
      botName: activeBot.name,
      closedConversationIds: effectiveClosedConversationIds,
      conversationStatusById: baseConversationStatusById,
      latestActivityAtByConversationId,
    });
  }, [
    activeBot,
    effectiveConversations,
    selectedConversationByBot,
    effectiveClosedConversationIds,
    baseConversationStatusById,
    latestActivityAtByConversationId,
  ]);

  const isDraftConversation = Boolean(
    activeBot && (draftConversationByBot[activeBot.id] || !selectedConversationId),
  );
  const currentTabId = isDraftConversation ? null : selectedConversationId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist the initial selection before marking it read changes the landing candidates
  useEffect(() => {
    if (workspaceMode !== "bot" || settingsOpen || !activeBot || !currentTabId) return;
    if (!selectedConversationByBot[activeBot.id]) {
      selectBotvisConversation(activeBot.id, currentTabId);
    }
  }, [activeBot, currentTabId, selectedConversationByBot, settingsOpen, workspaceMode]);

  const activeBotConversations = useMemo(
    () =>
      getVisibleBotConversations(
        sortedActiveBotConversations,
        effectiveClosedConversationIds,
        currentTabId,
        baseConversationStatusById,
      ),
    [
      sortedActiveBotConversations,
      effectiveClosedConversationIds,
      currentTabId,
      baseConversationStatusById,
    ],
  );

  const hiddenBotConversations = useMemo(
    () =>
      getHiddenBotConversations(
        sortedActiveBotConversations,
        activeBotConversations,
        latestActivityAtByConversationId,
        silentConversationIds,
      ),
    [
      sortedActiveBotConversations,
      activeBotConversations,
      latestActivityAtByConversationId,
      silentConversationIds,
    ],
  );

  const reopenConversationTab = useCallback((convId: string) => {
    setClosedConversationIds((prev) => {
      if (!prev.has(convId)) return prev;
      const next = new Set(prev);
      next.delete(convId);
      saveClosedConversationIds(next);
      return next;
    });
  }, []);

  const closeConversationTabs = useCallback(
    (
      botId: string,
      input: {
        readonly conversationIds: ReadonlyArray<string>;
        readonly closeDraft?: boolean | undefined;
        readonly preferredFallbackId?: string | null | undefined;
      },
    ) => {
      const result = resolveAfterClosingConversationTabs({
        activeConversations: activeBotConversations,
        conversationStatusById: baseConversationStatusById,
        selectedConversationId,
        preferredSelectedConversationId: selectedConversationByBot[botId] ?? null,
        isDraftConversation,
        closingConversationIds: input.conversationIds,
        closeDraft: input.closeDraft,
        preferredFallbackId: input.preferredFallbackId,
      });

      sessionTabs.removeWhere(
        (tab) =>
          tab.environmentId === activeEnvironmentId &&
          tab.kind === "bot" &&
          tab.botId === botId &&
          (tab.conversationId
            ? result.closedConversationIds.includes(tab.conversationId)
            : Boolean(input.closeDraft)),
      );
      if (result.closedConversationIds.length > 0) {
        const closedSet = new Set(result.closedConversationIds);
        setClosedConversationIds((prev) => {
          const next = new Set(prev);
          for (const convId of closedSet) {
            next.add(convId);
          }
          saveClosedConversationIds(next);
          return next;
        });
        setInspectedArchivedConversation((prev) => (prev && closedSet.has(prev.id) ? null : prev));
      }

      if (result.selectionChanged) {
        setBotvisDraftConversation(botId, result.nextIsDraftConversation);
        selectBotvisConversation(botId, result.nextSelectedConversationId);
      }
    },
    [
      activeEnvironmentId,
      activeBotConversations,
      baseConversationStatusById,
      isDraftConversation,
      selectedConversationByBot,
      selectedConversationId,
    ],
  );

  const closeConversationTab = useCallback(
    (botId: string, convId: string) => {
      closeConversationTabs(botId, { conversationIds: [convId] });
    },
    [closeConversationTabs],
  );

  const handleArchiveConversation = useCallback(
    async (convId: string) => {
      if (!activeBot) return;
      try {
        await api.archiveConversation(convId);
        sessionTabs.removeWhere(
          (tab) =>
            tab.environmentId === activeEnvironmentId &&
            tab.kind === "bot" &&
            tab.conversationId === convId,
        );
        setConversations((prev) => {
          const next = prev.filter((c) => c.id !== convId);
          syncBotvisConversations(next);
          return next;
        });
        setArchivedCountByBot((prev) => ({
          ...prev,
          [activeBot.id]: (prev[activeBot.id] ?? 0) + 1,
        }));
        setInspectedArchivedConversation((prev) => (prev?.id === convId ? null : prev));
        if (selectedConversationId === convId) {
          const fallback = activeBotConversations.find((c) => c.id !== convId)?.id ?? null;
          setBotvisDraftConversation(activeBot.id, fallback === null);
          selectBotvisConversation(activeBot.id, fallback);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("Failed to archive conversation", "归档会话失败"),
        );
      }
    },
    [activeBot, activeBotConversations, activeEnvironmentId, api, selectedConversationId, t],
  );

  const handleUnarchiveConversation = useCallback(
    async (convId: string) => {
      try {
        const restored = await api.unarchiveConversation(convId);
        setConversations((prev) => {
          const exists = prev.some((c) => c.id === restored.id);
          const next = exists
            ? prev.map((c) => (c.id === restored.id ? restored : c))
            : [restored, ...prev];
          syncBotvisConversations(next);
          return next;
        });
        if (restored.botId) {
          const targetBotId = restored.botId;
          setArchivedCountByBot((prev) => ({
            ...prev,
            [targetBotId]: Math.max(0, (prev[targetBotId] ?? 0) - 1),
          }));
        }
        setInspectedArchivedConversation((prev) => (prev?.id === convId ? null : prev));
        reopenConversationTab(restored.id);
        if (restored.botId) {
          setBotvisDraftConversation(restored.botId, false);
          selectBotvisConversation(restored.botId, restored.id);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : t("Failed to restore conversation", "恢复会话失败"),
        );
      }
    },
    [api, reopenConversationTab, t],
  );

  const handleClearReadConversations = useCallback(
    async (conversationIds: ReadonlyArray<string>) => {
      if (!activeBot || conversationIds.length === 0) return;
      try {
        const res = await api.bulkArchiveConversations({
          botId: activeBot.id,
          conversationIds,
        });
        if (res.archivedIds.length === 0) return;
        const archivedSet = new Set(res.archivedIds);
        sessionTabs.removeWhere(
          (tab) =>
            tab.environmentId === activeEnvironmentId &&
            tab.kind === "bot" &&
            tab.conversationId !== null &&
            archivedSet.has(tab.conversationId),
        );
        setConversations((prev) => {
          const next = prev.filter((c) => !archivedSet.has(c.id));
          syncBotvisConversations(next);
          return next;
        });
        setArchivedCountByBot((prev) => ({
          ...prev,
          [activeBot.id]: (prev[activeBot.id] ?? 0) + res.archivedIds.length,
        }));
        if (selectedConversationId && archivedSet.has(selectedConversationId)) {
          const fallback = activeBotConversations.find((c) => !archivedSet.has(c.id))?.id ?? null;
          setBotvisDraftConversation(activeBot.id, fallback === null);
          selectBotvisConversation(activeBot.id, fallback);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t("Failed to clear read conversations", "清理已读会话失败"),
        );
      }
    },
    [activeBot, activeBotConversations, activeEnvironmentId, api, selectedConversationId, t],
  );

  const handleOpenHistoryConversation = useCallback(
    (conv: Conversation) => {
      if (!activeBot) return;
      if (conv.archivedAt) {
        setInspectedArchivedConversation(conv);
      } else {
        setInspectedArchivedConversation((prev) => (prev?.id === conv.id ? null : prev));
      }
      reopenConversationTab(conv.id);
      setBotvisDraftConversation(activeBot.id, false);
      selectBotvisConversation(activeBot.id, conv.id);
    },
    [activeBot, reopenConversationTab],
  );

  const markActiveBotReadOnInteraction = useCallback(
    (targetConversationId?: string | null) => {
      if (!activeBotForReadCheck) return;
      const activeBotId = activeBotForReadCheck.id;
      const override = localBotReadState[activeBotId];
      const isUnread = isBotCompletionUnread(activeBotForReadCheck, override);
      const hasUnreadOverride = override?.mode === "unread";
      if (!isUnread && !hasUnreadOverride) return;
      const readAt = resolveMarkReadTimestamp(activeBotForReadCheck.lastCompletedAt);
      const scopedConversationId =
        targetConversationId !== undefined
          ? targetConversationId
          : isDraftConversation
            ? null
            : selectedConversationId;
      markBotvisBotReadOptimistic(activeBotId, readAt);
      void api
        .markBotRead(
          activeBotId,
          scopedConversationId
            ? { readAt, conversationId: scopedConversationId }
            : { readAt, syncThreads: false },
        )
        .catch(() => {});
    },
    [activeBotForReadCheck, api, isDraftConversation, localBotReadState, selectedConversationId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-clears unread completion while user actively views the Bot chat when window is visible and focused
  useEffect(() => {
    if (workspaceMode !== "bot" || settingsOpen || !activeBotForReadCheck) return;
    const activeBotId = activeBotForReadCheck.id;
    const override = localBotReadState[activeBotId];
    if (override?.mode === "unread") return;

    const markVisibleBotRead = () => {
      if (
        typeof document !== "undefined" &&
        (document.visibilityState !== "visible" || !document.hasFocus())
      ) {
        return;
      }
      if (!isBotCompletionUnread(activeBotForReadCheck, override)) {
        return;
      }
      const readAt = resolveMarkReadTimestamp(activeBotForReadCheck.lastCompletedAt);
      const scopedConversationId = isDraftConversation ? null : selectedConversationId;
      markBotvisBotReadOptimistic(activeBotId, readAt);
      void api
        .markBotRead(
          activeBotId,
          scopedConversationId
            ? { readAt, conversationId: scopedConversationId }
            : { readAt, syncThreads: false },
        )
        .catch(() => {});
    };

    markVisibleBotRead();
    return subscribeDocumentReturn(markVisibleBotRead);
  }, [
    activeBotForReadCheck,
    api,
    isDraftConversation,
    localBotReadState,
    selectedConversationId,
    settingsOpen,
    workspaceMode,
  ]);

  const conversationStatusById = useMemo(() => {
    const activeConvId = isDraftConversation || settingsOpen ? null : selectedConversationId;
    if (!activeConvId || baseConversationStatusById.get(activeConvId) !== "unread") {
      return baseConversationStatusById;
    }
    const next = new Map(baseConversationStatusById);
    next.delete(activeConvId);
    return next;
  }, [baseConversationStatusById, isDraftConversation, selectedConversationId, settingsOpen]);

  const activeBotActiveTaskCount = useMemo(() => {
    if (!activeBot) return 0;
    const botConvIds = new Set(
      conversations.filter((conv) => conv.botId === activeBot.id).map((conv) => conv.id),
    );
    return tasks.filter(
      (task) =>
        task.status !== "done" &&
        task.status !== "cancelled" &&
        !(task.status === "failed" && !task.needsAction) &&
        (task.assignedBotId === activeBot.id ||
          (task.sourceConversationId !== null &&
            task.sourceConversationId !== undefined &&
            botConvIds.has(task.sourceConversationId))),
    ).length;
  }, [activeBot, conversations, tasks]);

  const openCreateModal = (template: BotTemplate | null = null) => {
    setEditingBot(null);
    setStarterTemplate(template);
    openBotvisCreateDialog();
  };

  const editorOpen = createBotDialogOpen || editingBot !== null;

  const closeEditorModal = () => {
    setEditingBot(null);
    setStarterTemplate(null);
    closeBotvisCreateDialog();
  };

  const isFlushBotWorkspace = workspaceMode === "bot" && activeBot !== null;

  const selectedBotConversation = useMemo(
    () =>
      !isDraftConversation && selectedConversationId
        ? (effectiveConversations.find((conv) => conv.id === selectedConversationId) ?? null)
        : null,
    [effectiveConversations, isDraftConversation, selectedConversationId],
  );
  const isSelectedConversationCompactedArchive = Boolean(
    selectedBotConversation?.compactedAt && selectedBotConversation?.archivedAt,
  );
  const activeBotThreadRef = useMemo(() => {
    if (!activeEnvironmentId || !activeBot) return null;
    const rawThreadId =
      isDraftConversation || !selectedConversationId
        ? `botvis:draft:${activeBot.id}`
        : botConversationThreadId(selectedConversationId);
    return scopeThreadRef(activeEnvironmentId, ThreadId.make(rawThreadId));
  }, [activeBot, activeEnvironmentId, isDraftConversation, selectedConversationId]);

  const conversationTitle = selectedBotConversation?.title?.trim() || gt("New Chat");
  const currentSessionTab = useMemo(
    (): SessionTab | null =>
      isFlushBotWorkspace &&
      activeBot &&
      activeBotThreadRef &&
      !settingsOpen &&
      !isSelectedConversationCompactedArchive &&
      (!loading || selectedBotConversation || draftConversationByBot[activeBot.id])
        ? {
            ...activeBotThreadRef,
            kind: "bot",
            botId: activeBot.id,
            conversationId: currentTabId,
            avatar: activeBot.avatar,
            title: conversationTitle,
            owner: activeBot.name,
          }
        : null,
    [
      isFlushBotWorkspace,
      activeBot,
      activeBotThreadRef,
      settingsOpen,
      isSelectedConversationCompactedArchive,
      loading,
      selectedBotConversation,
      draftConversationByBot,
      currentTabId,
      conversationTitle,
    ],
  );
  const globalTabs = useSessionTabs(currentSessionTab);

  const handleCloseConversationShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      workspaceMode !== "bot" ||
      settingsOpen ||
      !activeBot ||
      historyDialogOpen ||
      editorOpen ||
      changedFilesOpen ||
      !canCloseSessionWithShortcut(event)
    ) {
      return;
    }

    if (globalTabs) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) globalTabs.closeCurrent();
      return;
    }
    const action = resolveCloseActiveConversationTabAction({
      isDraftConversation,
      selectedConversationId,
      activeConversations: activeBotConversations,
      conversationStatusById: baseConversationStatusById,
    });
    if (action.kind === "none") return;

    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;

    if (action.kind === "close-draft") {
      closeConversationTabs(activeBot.id, { conversationIds: [], closeDraft: true });
    } else if (action.kind === "close-conversation") {
      closeConversationTab(activeBot.id, action.conversationId);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown (bubble phase) so terminal.close and rightPanel.close take precedence over closing the active Bot conversation tab
  useEffect(() => {
    if (workspaceMode !== "bot" || settingsOpen || !activeBot) return;
    const onKeyDown = (event: KeyboardEvent) => handleCloseConversationShortcut(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBot, settingsOpen, workspaceMode]);

  const handleBotSaved = (saved: BotRosterItem, keepSettingsOpen = false) => {
    setBots((prev) => {
      const exists = prev.some((b) => b.id === saved.id);
      const next = sortBots(
        exists ? prev.map((b) => (b.id === saved.id ? saved : b)) : [saved, ...prev],
      );
      syncBotvisBots(next);
      return next;
    });
    selectBotvisBot(saved.id, { keepSettingsOpen });
    setBotvisDraftConversation(saved.id, false);
    if (keepSettingsOpen) {
      setLastInlineSavedKey(buildBotEditorSyncKey(saved, settingsRefreshNonce));
    } else {
      setLastInlineSavedKey(null);
      setBotvisSettingsOpen(false);
      closeEditorModal();
    }
    void loadHub();
  };

  const handleBotDeleted = (deletedId: string) => {
    setBots((prev) => {
      const remaining = prev.filter((b) => b.id !== deletedId);
      syncBotvisBots(remaining);
      const next = resolveHubSelection(remaining, conversations, {
        botId: null,
        conversationId: null,
      });
      selectBotvisBot(next.botId);
      return remaining;
    });
    setBotvisSettingsOpen(false);
    closeEditorModal();
    void loadHub();
  };

  const handleSelectConversation = useCallback(
    (convId: string | null) => {
      if (!activeBot) return;
      markActiveBotReadOnInteraction(convId);
      if (convId) {
        reopenConversationTab(convId);
        if (!conversations.some((existing) => existing.id === convId)) {
          void loadHub();
        }
      }
      setBotvisDraftConversation(activeBot.id, convId === null);
      selectBotvisConversation(activeBot.id, convId);
    },
    [activeBot, conversations, loadHub, markActiveBotReadOnInteraction, reopenConversationTab],
  );

  const handleConversationCreated = useCallback(
    (conv: Conversation) => {
      const targetBotId = conv.botId || activeBot?.id;
      reopenConversationTab(conv.id);
      if (targetBotId) {
        if (isDraftConversation && activeEnvironmentId) {
          sessionTabs.promoteDraft({
            environmentId: activeEnvironmentId,
            threadId: ThreadId.make(botConversationThreadId(conv.id)),
            kind: "bot",
            botId: targetBotId,
            conversationId: conv.id,
            title: conv.title,
            owner: activeBot?.name ?? "",
            avatar: activeBot?.avatar,
          });
        }
        setBotvisDraftConversation(targetBotId, false);
        selectBotvisConversation(targetBotId, conv.id);
      }
      upsertBotvisConversation(conv);
      setConversations((prev) =>
        prev.some((existing) => existing.id === conv.id) ? prev : [...prev, conv],
      );
    },
    [
      activeBot?.id,
      activeBot?.name,
      activeBot?.avatar,
      activeEnvironmentId,
      isDraftConversation,
      reopenConversationTab,
    ],
  );

  const handleChatAboutProject = (project: ProjectInstance) => {
    setComposerText(`@${project.name.replace(/\s+/g, "-")} `);
    setBotvisSettingsOpen(false);
  };

  const effectiveComposerText = pendingAssetComposerDraft?.draftText ?? composerText;

  const handleComposerTextChange = (nextText: string) => {
    if (pendingAssetComposerDraft) {
      consumePendingAssetComposerDraft();
    }
    setComposerText(nextText);
  };

  const activeBotRoleLabel = activeBot
    ? activeBot.customRoleLabel?.trim() ||
      (activeBot.role ? t(ROLE_LABELS[activeBot.role][0], ROLE_LABELS[activeBot.role][1]) : null)
    : null;

  const shellTitle =
    workspaceMode === "assets"
      ? t("Data Hub", "数据中心")
      : workspaceMode === "tasks"
        ? t("Decision Inbox", "决策收件箱")
        : workspaceMode === "projects"
          ? t("All Projects", "全部项目")
          : (activeBot?.name ?? t("Botvis", "Botvis"));

  const executorCtx = useScheduleExecutorContext();
  const activeBotExecutorSelection = useMemo<ScheduleExecutorSelection | null>(() => {
    if (!activeBot) return null;
    const instanceId = activeBot.defaultInstanceId?.trim() || undefined;
    const provider = activeBot.defaultProvider?.trim() || activeBot.provider?.trim() || undefined;
    const model = activeBot.defaultModel?.trim() || activeBot.model?.trim() || "";
    if (!instanceId && !provider && !model) return null;
    return {
      ...(instanceId ? { instanceId } : {}),
      ...(provider ? { provider } : {}),
      model,
      ...(activeBot.defaultModelOptions && activeBot.defaultModelOptions.length > 0
        ? {
            modelOptions: activeBot.defaultModelOptions.map((item) => ({
              id: item.id,
              value: item.value,
            })),
          }
        : {}),
    };
  }, [activeBot]);

  const isBotRightPanelOpen = useRightPanelStore((state) =>
    activeBotThreadRef
      ? selectThreadRightPanelState(state.byThreadKey, activeBotThreadRef).isOpen
      : false,
  );
  const handleToggleBotRightPanel = useCallback(() => {
    if (!activeBotThreadRef) return;
    const store = useRightPanelStore.getState();
    const isOpen = selectThreadRightPanelState(store.byThreadKey, activeBotThreadRef).isOpen;
    if (isOpen) {
      store.close(activeBotThreadRef);
      return;
    }
    store.toggleVisibility(activeBotThreadRef);
  }, [activeBotThreadRef]);
  const botRightPanelToggleLabel = isBotRightPanelOpen
    ? gt("Collapse right panel")
    : gt("Expand right panel");

  const botWorkspaceHeader =
    isFlushBotWorkspace && activeBot ? (
      settingsOpen ? (
        <>
          <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
            <Button size="xs" variant="ghost" onClick={() => setBotvisSettingsOpen(false)}>
              <ArrowLeftIcon className="size-3.5" />
              <span>{gt("Back to Chat")}</span>
            </Button>
            <span className="h-3.5 w-px bg-border" aria-hidden="true" />
            <BotvisBotAvatar
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state={resolveBotCharacterState(activeBot)}
              active
              size={22}
              devApp={isDevLocalAiApp(activeBot)}
              devBadgeLabel={t("DEV build (local sideload)", "开发版（本机侧载）")}
              storeApp={isStoreInstalledAiApp(activeBot)}
              decorative
            />
            <span className="truncate text-[13px] font-semibold text-foreground">
              {activeBot.name}
            </span>
            {isStoreInstalledAiApp(activeBot) ? <StoreSourceLabel /> : null}
            {isDevLocalAiApp(activeBot) ? (
              <span
                data-botvis-dev-app-pill=""
                className="inline-flex shrink-0 items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-bold tracking-tight text-amber-800 dark:text-amber-200"
              >
                {activeBot.devBuildVersion
                  ? `${t("DEV", "开发版")} · v${activeBot.devBuildVersion}`
                  : t("DEV", "开发版")}
              </span>
            ) : null}
            {activeBotRoleLabel ? (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                {activeBotRoleLabel}
              </span>
            ) : null}
            <span className="hidden min-w-0 md:inline-flex">
              <ScheduleExecutorBadge
                selection={activeBotExecutorSelection}
                entries={executorCtx.entries}
                systemDefaultSelection={executorCtx.systemDefaultSelection}
                fallbackEntry={executorCtx.fallbackEntry}
                fallbackModel={executorCtx.fallbackModel}
                compact
              />
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            {activeBotAttentionStatus ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={
                        activeBotAttentionStatus.fullLabel ??
                        activeBotAttentionStatus.compactLabel ??
                        undefined
                      }
                      onClick={handleOpenActiveBotAttention}
                      className="rounded-full bg-amber-500/12 px-2 text-amber-700 hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-200"
                    >
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                      <span className="tabular-nums">{activeBotAttentionStatus.compactLabel}</span>
                    </Button>
                  }
                />
                <TooltipPopup side="bottom">
                  {activeBotAttentionStatus.fullLabel} · {t("Click to resolve", "点击处理")}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "ontology" } });
              }}
            >
              <NetworkIcon className="size-3.5" />
              <span>{gt("Ontology & Memory")}</span>
            </Button>
            <BotvisDocsHelpLink topic="hub" />
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Refresh")}
              disabled={loading}
              onClick={handleRefreshPage}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </>
      ) : (
        <>
          {activeBot.storeApp ? (
            <StoreAppAvatar
              app={activeBot.storeApp}
              name={activeBot.name}
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state={resolveBotCharacterState(activeBot)}
              size={28}
              decorative
            />
          ) : (
            <BotvisBotAvatar
              botId={activeBot.id}
              avatar={activeBot.avatar}
              state="idle"
              size={22}
              decorative
            />
          )}
          <BotSessionTitle owner={activeBot.name} title={conversationTitle} />
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            {activeBotAttentionStatus ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={
                        activeBotAttentionStatus.fullLabel ??
                        activeBotAttentionStatus.compactLabel ??
                        undefined
                      }
                      onClick={handleOpenActiveBotAttention}
                      className="rounded-full bg-amber-500/12 px-2 text-amber-700 hover:bg-amber-500/20 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-200"
                    >
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-amber-500"
                      />
                      <span className="tabular-nums">{activeBotAttentionStatus.compactLabel}</span>
                    </Button>
                  }
                />
                <TooltipPopup side="bottom">
                  {activeBotAttentionStatus.fullLabel} · {t("Click to resolve", "点击处理")}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {activeBotThreadRef && !isSelectedConversationCompactedArchive ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={handleToggleBotRightPanel}
                      aria-label={botRightPanelToggleLabel}
                      aria-expanded={isBotRightPanelOpen}
                      aria-pressed={isBotRightPanelOpen}
                      data-right-panel-toggle=""
                      data-botvis-rail-item="toggle"
                      className={`flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                        isBotRightPanelOpen
                          ? "bg-foreground/[0.08] text-foreground/85 hover:bg-foreground/[0.11] hover:text-foreground"
                          : "text-muted-foreground/60 hover:bg-foreground/[0.06] hover:text-foreground"
                      }`}
                    />
                  }
                >
                  <PanelRightIcon className="size-4" />
                </TooltipTrigger>
                <TooltipPopup side="bottom">{botRightPanelToggleLabel}</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </>
      )
    ) : undefined;

  const rememberCurrentBotChat = () => {
    if (!activeBot || workspaceMode !== "bot") return;
    const targetConvId = isDraftConversation ? null : selectedConversationId;
    const convTitle = targetConvId
      ? activeBotConversations.find((conv) => conv.id === targetConvId)?.title
      : undefined;
    setBotvisChatReturnTarget({
      kind: "bot",
      botId: activeBot.id,
      conversationId: targetConvId,
      botName: activeBot.name,
      ...(convTitle ? { conversationTitle: convTitle } : {}),
    });
  };

  const tasksLeading =
    workspaceMode === "tasks" ? (
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-botvis-back-to-chat=""
          title={
            chatReturnTarget
              ? t(
                  `Back to ${chatReturnTarget.botName ?? "Bot"}${chatReturnTarget.conversationTitle ? ` · ${chatReturnTarget.conversationTitle}` : ""}`,
                  `返回对话：${chatReturnTarget.botName ?? "Bot"}${chatReturnTarget.conversationTitle ? ` · ${chatReturnTarget.conversationTitle}` : ""}`,
                )
              : t("Back to Chat", "返回对话")
          }
          onClick={() => {
            const target = consumeBotvisChatReturnTarget();
            const targetBotId = target?.botId ?? activeBot?.id ?? null;
            const targetConvId = target ? target.conversationId : selectedConversationId;
            if (targetBotId) {
              if (targetConvId) {
                reopenConversationTab(targetConvId);
              }
              setBotvisDraftConversation(targetBotId, false);
              selectBotvisConversation(targetBotId, targetConvId);
            }
            setBotvisWorkspaceMode("bot");
          }}
        >
          <ArrowLeftIcon className="size-3.5" />
          <span>{gt("Back to Chat")}</span>
        </Button>
        <span className="h-3.5 w-px bg-border" aria-hidden="true" />
      </div>
    ) : undefined;

  return (
    <BotvisShell
      section="hub"
      title={shellTitle}
      running={bots.some((bot) => bot.running > 0) || undefined}
      leading={tasksLeading}
      customHeader={botWorkspaceHeader}
      flush={isFlushBotWorkspace}
      center={
        <div
          role="tablist"
          aria-label={gt("Workspace view")}
          className="relative isolate inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-xs"
        >
          <SlidingTabIndicator variant="default" />
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "bot"}
            onClick={() => {
              setBotvisSettingsOpen(false);
              setBotvisWorkspaceMode("bot");
            }}
            className={`relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "bot"
                ? "bg-background font-medium text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <BotIcon className="size-3.5" />
            <span className="max-w-[8rem] truncate">{activeBot ? activeBot.name : gt("Bot")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={false}
            data-testid="workspace-tab-sessions"
            onClick={() => {
              rememberCurrentBotChat();
              void navigate({ to: "/$", params: { _splat: "sessions" } });
            }}
            className="relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <HistoryIcon className="size-3.5" />
            <span>{t("All Sessions", "全部会话")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "assets"}
            onClick={() => {
              rememberCurrentBotChat();
              void navigate({ to: "/$", params: { _splat: "assets" } });
            }}
            className={`relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "assets"
                ? "bg-background font-medium text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ImageIcon className="size-3.5" />
            <span>{t("Data Hub", "数据中心")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "tasks"}
            onClick={() => {
              rememberCurrentBotChat();
              setBotvisWorkspaceMode("tasks");
            }}
            className={`relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "tasks"
                ? "bg-background font-medium text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ListTodoIcon className="size-3.5" />
            <span>{t("Inbox", "收件箱")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "projects"}
            onClick={() => setBotvisWorkspaceMode("projects")}
            className={`relative z-1 inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "projects"
                ? "bg-background font-medium text-foreground shadow-xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FolderGit2Icon className="size-3.5" />
            <span>{gt("All Projects")}</span>
          </button>
        </div>
      }
      actions={
        <>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigate({ to: "/$", params: { _splat: "ontology" } });
            }}
          >
            <NetworkIcon className="size-3.5" />
            <span className="hidden sm:inline">{gt("Ontology & Memory")}</span>
          </Button>
          {workspaceMode === "bot" ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Refresh")}
              disabled={loading}
              onClick={handleRefreshPage}
            >
              <RefreshCwIcon className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
          ) : null}
        </>
      }
    >
      {isFlushBotWorkspace && activeBot && !settingsOpen ? (
        <div className="flex min-w-0 shrink-0 items-center border-b border-border/60 px-2 py-1">
          <BotConversationTabBar
            bot={activeBot}
            sessionStrip={globalTabs?.strip}
            onOpenWindow={(conversationId) => {
              if (activeEnvironmentId)
                void openSessionWindow({
                  environmentId: activeEnvironmentId,
                  botId: activeBot.id,
                  conversationId,
                });
            }}
            conversations={activeBotConversations}
            hiddenConversations={hiddenBotConversations}
            latestActivityAtByConversationId={latestActivityAtByConversationId}
            archivedConversationCount={archivedCountByBot[activeBot.id] ?? 0}
            selectedConversationId={selectedConversationId}
            isDraftConversation={isDraftConversation}
            conversationStatusById={conversationStatusById}
            onSelectConversation={handleSelectConversation}
            onCloseConversation={(conversationId) => {
              closeConversationTab(activeBot.id, conversationId);
            }}
            onCloseConversations={(input) => {
              closeConversationTabs(activeBot.id, input);
            }}
            onArchiveConversation={(conversationId) => {
              void handleArchiveConversation(conversationId);
            }}
            onClearReadConversations={(conversationIds) => {
              void handleClearReadConversations(conversationIds);
            }}
            onOpenHistory={() => setHistoryDialogOpen(true)}
            onOpenNewChat={() => setBotvisDraftConversation(activeBot.id, true)}
            onCloseNewChat={() =>
              closeConversationTabs(activeBot.id, { conversationIds: [], closeDraft: true })
            }
          />
        </div>
      ) : null}
      {workspaceMode === "assets" ? (
        <BotvisAssetsContent embedded bots={bots} conversations={conversations} />
      ) : workspaceMode === "tasks" ? (
        <BotvisInboxContent embedded />
      ) : workspaceMode === "projects" ? (
        <BotvisPortfolioContent embedded />
      ) : (loading || !botsLoaded) && bots.length === 0 ? (
        <div className="mx-auto my-12 text-center text-xs text-muted-foreground">
          {t("Loading Bot workspace...", "正在加载 Bot 工作台...")}
        </div>
      ) : !activeBot ? (
        <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-3">
          {error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
              {error}
            </div>
          ) : null}

          <section className="mx-auto my-8 flex w-full max-w-2xl flex-col items-center gap-5 workspace-card p-8 text-center">
            <BotvisBrandMark size="lg" />

            <div className="space-y-1.5">
              <h1 className="text-base font-semibold tracking-tight text-foreground">
                {t(BOTVIS_V02_LABELS.hub.emptyTitle[0], BOTVIS_V02_LABELS.hub.emptyTitle[1])}
              </h1>
              <p className="max-w-lg text-xs leading-relaxed text-muted-foreground">
                {t(BOTVIS_V02_LABELS.hub.emptySubtitle[0], BOTVIS_V02_LABELS.hub.emptySubtitle[1])}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" onClick={() => openCreateModal(null)}>
                <PlusIcon className="size-4" />
                {t(BOTVIS_V02_LABELS.hub.createBot[0], BOTVIS_V02_LABELS.hub.createBot[1])}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setBotvisWorkspaceMode("projects")}
              >
                <FolderGit2Icon className="size-4" />
                {t(`All Projects (${projects.length})`, `全部项目（${projects.length}）`)}
              </Button>
            </div>

            {templates.length > 0 ? (
              <div className="w-full space-y-2.5 border-t border-border pt-5">
                <div className="text-xs font-medium text-muted-foreground">
                  {t(
                    BOTVIS_V02_LABELS.hub.starterTemplates[0],
                    BOTVIS_V02_LABELS.hub.starterTemplates[1],
                  )}
                </div>
                <div className="grid gap-2 text-left sm:grid-cols-2">
                  {templates.map((tpl) => {
                    const zhCopy = locale === "zh" ? TEMPLATE_ZH_MAP[tpl.id] : undefined;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => openCreateModal(tpl)}
                        className="flex flex-col gap-1 rounded-lg border border-border bg-background p-3 text-xs transition-colors hover:bg-accent/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            {zhCopy?.name ?? tpl.name}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {zhCopy?.role ?? tpl.customRoleLabel}
                          </span>
                        </div>
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                          {zhCopy?.description ?? tpl.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      ) : settingsOpen ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/20">
          <div className="@container mx-auto w-full max-w-[67rem] shrink-0 px-3 sm:px-6">
            <div className="flex flex-wrap items-center gap-x-1 border-b border-border pt-1">
              {(
                [
                  {
                    id: "tasks",
                    label: BOTVIS_V02_LABELS.tabs.tasks,
                    icon: ListTodoIcon,
                    count: activeBotActiveTaskCount,
                  },
                  {
                    id: "assets",
                    label: ["Assets", "资产"] as const,
                    icon: ImageIcon,
                    count: 0,
                  },
                  {
                    id: "projects",
                    label: BOTVIS_V02_LABELS.tabs.projects,
                    icon: FolderGit2Icon,
                    count: 0,
                  },
                  {
                    id: "memories",
                    label: BOTVIS_V02_LABELS.tabs.memories,
                    icon: BrainIcon,
                    count: 0,
                  },
                  {
                    id: "skills",
                    label: BOTVIS_V02_LABELS.tabs.skills,
                    icon: WrenchIcon,
                    count: 0,
                  },
                  {
                    id: "schedules",
                    label: BOTVIS_V02_LABELS.tabs.schedules,
                    icon: CalendarClockIcon,
                    count: 0,
                  },
                  ...(activeBot.id === "bot-default"
                    ? [
                        {
                          id: "proactive" as const,
                          label: ["Proactive", "主动助手"] as const,
                          icon: SparklesIcon,
                          count: 0,
                        },
                      ]
                    : []),
                  {
                    id: "defaults",
                    label: ["Default Settings", "默认设置"] as const,
                    icon: SlidersHorizontalIcon,
                    count: 0,
                  },
                ] as const
              ).map((tabItem) => {
                const Icon = tabItem.icon;
                const isActive = settingsSection === tabItem.id;
                return (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => setBotvisSettingsSection(tabItem.id)}
                    aria-pressed={isActive}
                    className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2 py-2 text-xs @2xl:gap-2 @2xl:px-3 @2xl:py-3 @2xl:text-[13px] transition-colors ${
                      isActive
                        ? "border-primary font-semibold text-foreground [&>svg]:text-primary"
                        : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
                    }`}
                  >
                    <Icon className="size-3.5" />
                    <span>{t(tabItem.label[0], tabItem.label[1])}</span>
                    {tabItem.count > 0 ? (
                      <span className="rounded-full bg-sky-500/10 px-1.5 text-[11px] tabular-nums text-sky-700 dark:text-sky-300">
                        {tabItem.count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
          {error ? (
            <div
              role="alert"
              className="mx-auto max-h-24 w-full max-w-5xl shrink-0 overflow-auto rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs wrap-anywhere text-destructive-foreground"
            >
              {error}
            </div>
          ) : null}
          <div
            key={settingsSection}
            data-defaults={settingsSection === "defaults" || undefined}
            className="min-h-0 flex-1 overflow-y-auto px-3 py-4 scrollbar-gutter-both sm:px-6 data-defaults:overflow-visible data-defaults:p-0"
          >
            <div
              className={
                settingsSection === "defaults"
                  ? "@container h-full"
                  : "@container mx-auto w-full max-w-5xl"
              }
            >
              <SessionErrorBoundary resetKeys={[activeBot.id, settingsSection]}>
                <Suspense fallback={null}>
                  {settingsSection === "tasks" ? (
                    <BotTasksTab
                      bot={activeBot}
                      tasks={tasks}
                      conversations={conversations}
                      projects={projects}
                      onOpenConversation={(convId, targetBotId) => {
                        const nextBotId = targetBotId ?? activeBot.id;
                        reopenConversationTab(convId);
                        if (nextBotId !== activeBot.id) {
                          selectBotvisBot(nextBotId);
                        }
                        setBotvisDraftConversation(nextBotId, false);
                        selectBotvisConversation(nextBotId, convId);
                        setBotvisSettingsOpen(false);
                      }}
                    />
                  ) : null}

                  {settingsSection === "assets" ? (
                    <BotvisAssetsContent
                      embedded
                      lockedBotId={activeBot.id}
                      bots={bots}
                      conversations={conversations}
                    />
                  ) : null}

                  {settingsSection === "projects" ? (
                    <BotProjectsTab
                      bot={activeBot}
                      onEditScope={() => setBotvisSettingsSection("defaults")}
                      onChatAboutProject={handleChatAboutProject}
                    />
                  ) : null}

                  {settingsSection === "memories" ? (
                    <BotMemoriesTab botId={activeBot.id} bots={bots} projects={projects} />
                  ) : null}

                  {settingsSection === "skills" ? <BotSkillsTab botId={activeBot.id} /> : null}

                  {settingsSection === "schedules" ? (
                    <BotSchedulesTab
                      botId={activeBot.id}
                      botName={activeBot.name}
                      projects={projects}
                      defaultConversationId={selectedConversationId}
                    />
                  ) : null}

                  {settingsSection === "proactive" && activeBot.id === "bot-default" ? (
                    <BotProactiveTab botId={activeBot.id} />
                  ) : null}

                  {settingsSection === "defaults" ? (
                    <div className="mx-auto h-full max-w-4xl">
                      {(() => {
                        const editorSyncKey = buildBotEditorSyncKey(
                          activeBot,
                          settingsRefreshNonce,
                        );
                        return (
                          <BotEditorForm
                            key={editorSyncKey}
                            inline
                            initialSavedNotice={lastInlineSavedKey === editorSyncKey}
                            bot={activeBot}
                            templates={templates}
                            projects={projects}
                            rootGroups={rootGroups}
                            onSaved={(saved) => handleBotSaved(saved, true)}
                            onDeleted={handleBotDeleted}
                          />
                        );
                      })()}
                    </div>
                  ) : null}
                </Suspense>
              </SessionErrorBoundary>
            </div>
          </div>
        </div>
      ) : (
        <SessionErrorBoundary
          resetKeys={[activeBot.id, selectedConversationId, isDraftConversation]}
        >
          {highlightedAssetMessage &&
          highlightedAssetMessage.botId === activeBot.id &&
          (!highlightedAssetMessage.conversationId ||
            highlightedAssetMessage.conversationId === selectedConversationId) ? (
            <div className="flex items-center justify-between gap-2 border-b border-primary/25 bg-primary/8 px-4 py-1.5 text-xs text-foreground">
              <span className="truncate">
                {t(
                  `Located source chat for asset "${highlightedAssetMessage.assetTitle}"`,
                  `已定位到资产「${highlightedAssetMessage.assetTitle}」的原生成对话`,
                )}
                {highlightedAssetMessage.messageId ? (
                  <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                    (#{highlightedAssetMessage.messageId.slice(-8)})
                  </span>
                ) : null}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setBotvisSettingsSection("assets");
                    setBotvisSettingsOpen(true);
                  }}
                >
                  {t("Back to App files", "返回应用文件")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => clearHighlightedAssetMessage()}>
                  {t("Dismiss", "关闭")}
                </Button>
              </div>
            </div>
          ) : null}
          <BotvisBotChatView
            activeBot={activeBot}
            bots={bots}
            projects={projects}
            conversations={effectiveConversations}
            selectedConversationId={selectedConversationId}
            isDraftConversation={isDraftConversation}
            onSelectConversation={handleSelectConversation}
            onConversationCreated={handleConversationCreated}
            composerText={effectiveComposerText}
            onComposerTextChange={handleComposerTextChange}
            onRefreshHub={loadHub}
            changedFilesOpen={changedFilesOpen}
            onChangedFilesOpenChange={setChangedFilesOpen}
            onConversationInteract={markActiveBotReadOnInteraction}
            onUnarchiveConversation={handleUnarchiveConversation}
          />
        </SessionErrorBoundary>
      )}

      {activeBot && historyDialogOpen ? (
        <Suspense fallback={null}>
          <BotConversationHistoryDialog
            open={historyDialogOpen}
            onOpenChange={setHistoryDialogOpen}
            botId={activeBot.id}
            botName={activeBot.name}
            conversationStatusById={conversationStatusById}
            onOpenConversation={handleOpenHistoryConversation}
            onArchiveConversation={handleArchiveConversation}
            onUnarchiveConversation={handleUnarchiveConversation}
            onClearReadConversations={handleClearReadConversations}
          />
        </Suspense>
      ) : null}

      {editorOpen ? (
        <Suspense fallback={null}>
          <BotEditorDialog
            open={editorOpen}
            bot={editingBot}
            initialTemplate={starterTemplate}
            templates={templates}
            projects={projects}
            rootGroups={rootGroups}
            onClose={closeEditorModal}
            onSaved={handleBotSaved}
            onDeleted={handleBotDeleted}
          />
        </Suspense>
      ) : null}
    </BotvisShell>
  );
}
