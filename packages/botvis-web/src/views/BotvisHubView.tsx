import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  FileDiffIcon,
  FolderGit2Icon,
  ListTodoIcon,
  MessageSquareIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import type {
  BotTemplate,
  BotvisBotRole,
  Conversation,
  InboxTask,
  ProjectInstance,
  ProjectRootGroup,
} from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useProjects } from "~/state/entities";

import type { BotRosterItem } from "../api.ts";
import { BotvisBotChatView } from "../components/BotvisBotChatView.tsx";
import { BotEditorDialog, BotEditorForm } from "../components/BotEditorDialog.tsx";
import { BotMemoriesTab } from "../components/BotMemoriesTab.tsx";
import { BotProjectsTab } from "../components/BotProjectsTab.tsx";
import { BotSchedulesTab } from "../components/BotSchedulesTab.tsx";
import { BotSkillsTab } from "../components/BotSkillsTab.tsx";
import { BotTasksTab } from "../components/BotTasksTab.tsx";
import { BotvisBotAvatar } from "../components/BotvisBotAvatar.tsx";
import { BotvisBrandMark } from "../components/BotvisBrandMark.tsx";
import { BotvisShell } from "../components/BotvisShell.tsx";
import {
  normalizeProjectRootPath,
  selectWorkspaceProjectsNeedingSync,
} from "../components/projectIdentity.logic.ts";
import {
  isBotCompletionUnread,
  resolveMarkReadTimestamp,
} from "../components/BotvisSidebarSection.logic.ts";
import {
  closeBotvisCreateDialog,
  consumeBotvisChatReturnTarget,
  markBotvisBotReadOptimistic,
  openBotvisCreateDialog,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisChatReturnTarget,
  setBotvisWorkspaceMode,
  syncBotvisBots,
  useBotvisApi,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import {
  getVisibleBotConversations,
  isScheduleChildConversationId,
  pickConversationForBot,
  resolveHubSelection,
  sortBotConversations,
} from "../hubSelection.ts";
import { BOTVIS_V02_LABELS, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { BotvisInboxContent } from "./BotvisInboxView.tsx";
import { BotvisPortfolioContent } from "./BotvisPortfolioView.tsx";

type BotSettingsSection = "tasks" | "projects" | "memories" | "skills" | "schedules" | "defaults";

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
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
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
  const api = useBotvisApi();
  const navigate = useNavigate();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const {
    bots: storeBots,
    localBotReadState,
    selectedBotId,
    selectedConversationByBot,
    chatReturnTarget,
    workspaceMode,
    createBotDialogOpen,
  } = useBotvisStore();
  const workspaceProjects = useProjects();

  const workspaceSyncCandidates = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ readonly name: string; readonly path: string }> = [];
    for (const project of workspaceProjects) {
      if (project.isScratch) continue;
      const trimmedPath = project.workspaceRoot.trim();
      if (!trimmedPath || seen.has(trimmedPath)) continue;
      seen.add(trimmedPath);
      list.push({ name: project.title, path: trimmedPath });
    }
    return list;
  }, [workspaceProjects]);

  const attemptedWorkspaceSyncRef = useRef<Set<string>>(new Set());

  const [bots, setBots] = useState<BotRosterItem[]>(() => [...storeBots]);
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  const [projects, setProjects] = useState<ProjectInstance[]>([]);
  const [rootGroups, setRootGroups] = useState<ProjectRootGroup[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [tasks, setTasks] = useState<InboxTask[]>([]);

  const [draftConversationByBot, setDraftConversationByBot] = useState<Record<string, boolean>>({});
  const [closedConversationIds, setClosedConversationIds] = useState<Set<string>>(() =>
    loadClosedConversationIds(),
  );
  const [openedChildConversationIds, setOpenedChildConversationIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<BotSettingsSection>("tasks");
  const [composerText, setComposerText] = useState("");
  const [changedFilesOpen, setChangedFilesOpen] = useState(false);

  const [editingBot, setEditingBot] = useState<BotRosterItem | null>(null);
  const [starterTemplate, setStarterTemplate] = useState<BotTemplate | null>(null);

  const [loading, setLoading] = useState(true);
  const [botsLoaded, setBotsLoaded] = useState(() => storeBots.length > 0);
  const [error, setError] = useState<string | null>(null);

  const loadHub = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [botList, templateList, projectList, rootGroupList, convList, inboxList] =
        await Promise.all([
          api.listBots().catch(() => null),
          api.listBotTemplates().catch(() => null),
          api.searchProjects().catch(() => null),
          api.listRootGroups().catch(() => null),
          api.listConversations().catch(() => null),
          api.listInboxTasks().catch(() => null),
        ]);

      if (botList !== null) {
        const sortedBots = sortBots(botList);
        setBots(sortedBots);
        syncBotvisBots(sortedBots);
        setBotsLoaded(true);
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
          if (synced && synced.projects.length > 0) {
            nextProjects = synced.projects;
          }
        }
        setProjects(nextProjects);
      }
      if (rootGroupList !== null) setRootGroups(rootGroupList);
      if (convList !== null) setConversations(convList);
      if (inboxList !== null) setTasks(inboxList);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Failed to load Bot workspace", "加载工作台失败"),
      );
    } finally {
      setLoading(false);
    }
  }, [api, t, workspaceSyncCandidates]);

  useBotvisRefreshEffect(loadHub);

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

  const activeBotForReadCheck = useMemo(() => {
    if (!activeBot) return null;
    return storeBots.find((candidate) => candidate.id === activeBot.id) ?? activeBot;
  }, [activeBot, storeBots]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-clears unread completion while user actively views the Bot chat when browser tab becomes visible
  useEffect(() => {
    if (workspaceMode !== "bot" || settingsOpen || !activeBotForReadCheck) return;
    const activeBotId = activeBotForReadCheck.id;
    const override = localBotReadState[activeBotId];
    if (override?.mode === "unread") return;

    const markVisibleBotRead = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      if (!isBotCompletionUnread(activeBotForReadCheck, override)) {
        return;
      }
      const readAt = resolveMarkReadTimestamp(activeBotForReadCheck.lastCompletedAt);
      markBotvisBotReadOptimistic(activeBotId, readAt);
      void api.markBotRead(activeBotId, { readAt }).catch(() => {});
    };

    markVisibleBotRead();
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", markVisibleBotRead);
    return () => {
      document.removeEventListener("visibilitychange", markVisibleBotRead);
    };
  }, [activeBotForReadCheck, api, localBotReadState, settingsOpen, workspaceMode]);

  const sortedActiveBotConversations = useMemo(
    () => (activeBot ? sortBotConversations(conversations, activeBot.id, activeBot.name) : []),
    [activeBot, conversations],
  );

  const effectiveOpenedChildIds = useMemo(() => {
    const preferred = activeBot ? (selectedConversationByBot[activeBot.id] ?? null) : null;
    if (preferred && isScheduleChildConversationId(preferred)) {
      if (openedChildConversationIds.has(preferred)) return openedChildConversationIds;
      const next = new Set(openedChildConversationIds);
      next.add(preferred);
      return next;
    }
    return openedChildConversationIds;
  }, [activeBot, openedChildConversationIds, selectedConversationByBot]);

  const activeBotConversations = useMemo(
    () =>
      getVisibleBotConversations(
        sortedActiveBotConversations,
        closedConversationIds,
        effectiveOpenedChildIds,
      ),
    [sortedActiveBotConversations, closedConversationIds, effectiveOpenedChildIds],
  );

  const selectedConversationId = useMemo(() => {
    if (!activeBot) return null;
    const preferred = selectedConversationByBot[activeBot.id] ?? null;
    return pickConversationForBot(conversations, activeBot.id, preferred, {
      botName: activeBot.name,
      closedConversationIds,
      openedChildConversationIds: effectiveOpenedChildIds,
    });
  }, [
    activeBot,
    conversations,
    selectedConversationByBot,
    closedConversationIds,
    effectiveOpenedChildIds,
  ]);

  const reopenConversationTab = useCallback((convId: string) => {
    if (isScheduleChildConversationId(convId)) {
      setOpenedChildConversationIds((prev) => {
        if (prev.has(convId)) return prev;
        const next = new Set(prev);
        next.add(convId);
        return next;
      });
      return;
    }
    setClosedConversationIds((prev) => {
      if (!prev.has(convId)) return prev;
      const next = new Set(prev);
      next.delete(convId);
      saveClosedConversationIds(next);
      return next;
    });
  }, []);

  const closeConversationTab = useCallback(
    (botId: string, convId: string) => {
      const isChildConv = isScheduleChildConversationId(convId);
      const currentIndex = activeBotConversations.findIndex((c) => c.id === convId);
      // Never close the pinned main conversation tab (index 0) unless it is a child tab.
      if (!isChildConv && currentIndex <= 0) return;

      if (isChildConv) {
        setOpenedChildConversationIds((prev) => {
          if (!prev.has(convId)) return prev;
          const next = new Set(prev);
          next.delete(convId);
          return next;
        });
      } else {
        setClosedConversationIds((prev) => {
          const next = new Set(prev);
          next.add(convId);
          saveClosedConversationIds(next);
          return next;
        });
      }

      if (selectedConversationId === convId) {
        const fallback =
          activeBotConversations[currentIndex - 1]?.id ??
          activeBotConversations.find((c) => c.id !== convId)?.id ??
          null;
        selectBotvisConversation(botId, fallback);
      }
    },
    [activeBotConversations, selectedConversationId],
  );

  const isDraftConversation = Boolean(
    activeBot && (draftConversationByBot[activeBot.id] || activeBotConversations.length === 0),
  );

  const activeBotActiveTaskCount = useMemo(() => {
    if (!activeBot) return 0;
    const botConvIds = new Set(
      conversations.filter((conv) => conv.botId === activeBot.id).map((conv) => conv.id),
    );
    return tasks.filter(
      (task) =>
        task.status !== "done" &&
        task.status !== "cancelled" &&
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

  const handleBotSaved = (saved: BotRosterItem, keepSettingsOpen = false) => {
    setBots((prev) => {
      const exists = prev.some((b) => b.id === saved.id);
      const next = sortBots(
        exists ? prev.map((b) => (b.id === saved.id ? saved : b)) : [...prev, saved],
      );
      syncBotvisBots(next);
      return next;
    });
    selectBotvisBot(saved.id);
    setDraftConversationByBot((prev) => ({
      ...prev,
      [saved.id]: false,
    }));
    if (!keepSettingsOpen) {
      setSettingsOpen(false);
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
    setSettingsOpen(false);
    closeEditorModal();
    void loadHub();
  };

  const handleChatAboutProject = (project: ProjectInstance) => {
    setComposerText(`@${project.name.replace(/\s+/g, "-")} `);
    setSettingsOpen(false);
  };

  const activeBotRoleLabel = activeBot
    ? activeBot.customRoleLabel?.trim() ||
      (activeBot.role ? t(ROLE_LABELS[activeBot.role][0], ROLE_LABELS[activeBot.role][1]) : null)
    : null;

  const shellTitle =
    workspaceMode === "tasks"
      ? t("All Tasks", "全部任务")
      : workspaceMode === "projects"
        ? t("All Projects", "全部项目")
        : (activeBot?.name ?? t("Botvis", "Botvis"));

  const isFlushBotWorkspace = workspaceMode === "bot" && activeBot !== null;

  const botWorkspaceHeader =
    isFlushBotWorkspace && activeBot ? (
      settingsOpen ? (
        <>
          <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
            <Button size="xs" variant="ghost" onClick={() => setSettingsOpen(false)}>
              <ArrowLeftIcon className="size-3.5" />
              <span>{t("Back to Chat", "返回对话")}</span>
            </Button>
            <span className="h-3.5 w-px bg-border" aria-hidden="true" />
            <BotvisBotAvatar
              avatar={activeBot.avatar}
              botId={activeBot.id}
              state="idle"
              size={22}
              decorative
            />
            <span className="truncate text-[13px] font-semibold text-foreground">
              {activeBot.name}
            </span>
            {activeBotRoleLabel ? (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                {activeBotRoleLabel}
              </span>
            ) : null}
            <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:inline">
              {activeBot.defaultProvider ?? activeBot.provider ?? "local"} ·{" "}
              {activeBot.defaultModel ?? activeBot.model ?? "default"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "ontology" } });
              }}
            >
              <NetworkIcon className="size-3.5" />
              <span>
                {t(BOTVIS_V02_LABELS.ontology.navLabel[0], BOTVIS_V02_LABELS.ontology.navLabel[1])}
              </span>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Refresh", "刷新")}
              disabled={loading}
              onClick={() => void loadHub()}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <div
            role="tablist"
            aria-label={t("Bot conversations", "Bot 会话标签页")}
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [-webkit-app-region:no-drag]"
          >
            {activeBotConversations.map((conv, index) => {
              const isActive = !isDraftConversation && conv.id === selectedConversationId;
              const isChildConv = isScheduleChildConversationId(conv.id);
              const isClosable = index > 0 || isChildConv;
              return (
                <div
                  key={conv.id}
                  className={`group inline-flex max-w-[14rem] shrink-0 items-center rounded-md text-xs transition-colors ${
                    isActive
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      setDraftConversationByBot((prev) => ({
                        ...prev,
                        [activeBot.id]: false,
                      }));
                      selectBotvisConversation(activeBot.id, conv.id);
                    }}
                    className={`inline-flex min-w-0 items-center gap-1.5 py-1 pl-2.5 ${
                      isClosable ? "pr-1" : "pr-2.5"
                    }`}
                  >
                    {isChildConv ? (
                      <CalendarClockIcon className="size-3 shrink-0 opacity-70" />
                    ) : (
                      <MessageSquareIcon className="size-3 shrink-0 opacity-70" />
                    )}
                    <span className="truncate">{conv.title}</span>
                  </button>
                  {isClosable ? (
                    <button
                      type="button"
                      aria-label={t(`Close tab ${conv.title}`, `关闭标签页 ${conv.title}`)}
                      onClick={(event) => {
                        event.stopPropagation();
                        closeConversationTab(activeBot.id, conv.id);
                      }}
                      className="mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-70 transition-opacity hover:bg-background/70 hover:text-foreground hover:opacity-100"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  ) : null}
                </div>
              );
            })}

            {isDraftConversation ? (
              <div className="inline-flex max-w-[12rem] shrink-0 items-center rounded-md bg-accent text-xs font-medium text-foreground">
                <button
                  type="button"
                  role="tab"
                  aria-selected
                  className={`inline-flex min-w-0 items-center gap-1.5 py-1 pl-2.5 ${
                    activeBotConversations.length > 0 ? "pr-1" : "pr-2.5"
                  }`}
                >
                  <MessageSquareIcon className="size-3 shrink-0 opacity-70" />
                  <span className="truncate">{t("New Chat", "新对话")}</span>
                </button>
                {activeBotConversations.length > 0 ? (
                  <button
                    type="button"
                    aria-label={t("Close new chat tab", "关闭新对话标签页")}
                    onClick={() =>
                      setDraftConversationByBot((prev) => ({
                        ...prev,
                        [activeBot.id]: false,
                      }))
                    }
                    className="mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-70 transition-opacity hover:bg-background/70 hover:text-foreground hover:opacity-100"
                  >
                    <XIcon className="size-2.5" />
                  </button>
                ) : null}
              </div>
            ) : null}

            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("New Chat", "新建对话")}
              title={t("New Chat", "新建对话")}
              onClick={() =>
                setDraftConversationByBot((prev) => ({
                  ...prev,
                  [activeBot.id]: true,
                }))
              }
            >
              <PlusIcon className="size-3.5" />
            </Button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            <Button
              size="xs"
              variant="ghost"
              aria-label={t(
                BOTVIS_V02_LABELS.ontology.navLabel[0],
                BOTVIS_V02_LABELS.ontology.navLabel[1],
              )}
              onClick={() => {
                void navigate({ to: "/$", params: { _splat: "ontology" } });
              }}
            >
              <NetworkIcon className="size-3.5" />
              <span className="hidden sm:inline">
                {t(BOTVIS_V02_LABELS.ontology.navLabel[0], BOTVIS_V02_LABELS.ontology.navLabel[1])}
              </span>
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={t("Changed files", "改动文件")}
                    onClick={() => setChangedFilesOpen(true)}
                  >
                    <FileDiffIcon className="size-3.5" />
                    <span className="hidden sm:inline">{t("Files", "改动文件")}</span>
                  </Button>
                }
              />
              <TooltipPopup side="bottom">
                {t("Inspect changed files in this conversation", "查看当前对话改动文件")}
              </TooltipPopup>
            </Tooltip>
            <Button
              size="xs"
              variant="ghost"
              aria-label={t("Bot Settings", "Bot 设置")}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings2Icon className="size-3.5" />
              <span>{t("Settings", "设置")}</span>
              {activeBotActiveTaskCount > 0 ? (
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                  {activeBotActiveTaskCount}
                </span>
              ) : null}
            </Button>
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
              setDraftConversationByBot((prev) => ({
                ...prev,
                [targetBotId]: false,
              }));
              selectBotvisConversation(targetBotId, targetConvId);
            }
            setBotvisWorkspaceMode("bot");
          }}
        >
          <ArrowLeftIcon className="size-3.5" />
          <span>{t("Back to Chat", "返回对话")}</span>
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
          aria-label={t("Workspace view", "工作区视角")}
          className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "bot"}
            onClick={() => setBotvisWorkspaceMode("bot")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "bot"
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <BotIcon className="size-3.5" />
            <span className="max-w-[8rem] truncate">
              {activeBot ? activeBot.name : t("Bot", "Bot")}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "tasks"}
            onClick={() => {
              rememberCurrentBotChat();
              setBotvisWorkspaceMode("tasks");
            }}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "tasks"
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ListTodoIcon className="size-3.5" />
            <span>{t("All Tasks", "全部任务")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "projects"}
            onClick={() => setBotvisWorkspaceMode("projects")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors ${
              workspaceMode === "projects"
                ? "bg-background font-medium text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FolderGit2Icon className="size-3.5" />
            <span>{t("All Projects", "全部项目")}</span>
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
            <span className="hidden sm:inline">
              {t(BOTVIS_V02_LABELS.ontology.navLabel[0], BOTVIS_V02_LABELS.ontology.navLabel[1])}
            </span>
          </Button>
          {workspaceMode === "bot" ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("Refresh", "刷新")}
              disabled={loading}
              onClick={() => void loadHub()}
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
          ) : null}
        </>
      }
    >
      {workspaceMode === "tasks" ? (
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

          <section className="mx-auto my-8 flex w-full max-w-2xl flex-col items-center gap-5 rounded-xl border border-border bg-card p-8 text-center">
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
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-gutter-both">
          <div className="mx-auto w-full max-w-5xl space-y-4">
            {error ? (
              <div className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
                {error}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2.5">
              {(
                [
                  {
                    id: "tasks",
                    label: BOTVIS_V02_LABELS.tabs.tasks,
                    icon: ListTodoIcon,
                    count: activeBotActiveTaskCount,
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
                    onClick={() => setSettingsSection(tabItem.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                      isActive
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                    }`}
                  >
                    <Icon className="size-3.5" />
                    <span>{t(tabItem.label[0], tabItem.label[1])}</span>
                    {tabItem.count > 0 ? (
                      <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                        {tabItem.count}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="overflow-hidden rounded-xl border border-border bg-background">
              {settingsSection === "tasks" ? (
                <BotTasksTab
                  bot={activeBot}
                  tasks={tasks}
                  conversations={conversations}
                  projects={projects}
                  onOpenConversation={(convId) => {
                    reopenConversationTab(convId);
                    setDraftConversationByBot((prev) => ({
                      ...prev,
                      [activeBot.id]: false,
                    }));
                    selectBotvisConversation(activeBot.id, convId);
                    setSettingsOpen(false);
                  }}
                />
              ) : null}

              {settingsSection === "projects" ? (
                <BotProjectsTab
                  bot={activeBot}
                  onEditScope={() => setSettingsSection("defaults")}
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

              {settingsSection === "defaults" ? (
                <div className="p-5">
                  <BotEditorForm
                    key={activeBot.id}
                    inline
                    bot={activeBot}
                    templates={templates}
                    projects={projects}
                    rootGroups={rootGroups}
                    onSaved={(saved) => handleBotSaved(saved, true)}
                    onDeleted={handleBotDeleted}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <BotvisBotChatView
          key={activeBot.id}
          activeBot={activeBot}
          bots={bots}
          projects={projects}
          conversations={conversations}
          selectedConversationId={selectedConversationId}
          isDraftConversation={isDraftConversation}
          onSelectConversation={(convId) => {
            if (convId) {
              reopenConversationTab(convId);
              if (!conversations.some((existing) => existing.id === convId)) {
                void loadHub();
              }
            }
            setDraftConversationByBot((prev) => ({
              ...prev,
              [activeBot.id]: convId === null,
            }));
            selectBotvisConversation(activeBot.id, convId);
          }}
          onConversationCreated={(conv) => {
            reopenConversationTab(conv.id);
            selectBotvisConversation(activeBot.id, conv.id);
            setConversations((prev) =>
              prev.some((existing) => existing.id === conv.id) ? prev : [...prev, conv],
            );
          }}
          composerText={composerText}
          onComposerTextChange={setComposerText}
          onRefreshHub={loadHub}
          changedFilesOpen={changedFilesOpen}
          onChangedFilesOpenChange={setChangedFilesOpen}
        />
      )}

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
    </BotvisShell>
  );
}
