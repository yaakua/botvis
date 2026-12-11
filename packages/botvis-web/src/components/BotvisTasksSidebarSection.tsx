import { useCallback, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { Schedule, ScheduleOccurrence, ScheduleOccurrenceStatus } from "@botvis/contracts";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  HistoryIcon,
  ListFilterIcon,
  Loader2Icon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";

import { SidebarCompactTooltip, useSidebarCompact } from "~/adaptiveSidebar/adaptiveSidebar";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SlidingTabIndicator } from "~/components/ui/motion";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { SidebarVersionBadge } from "~/components/sidebar/SidebarVersionBadge";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { isElectron } from "~/env";
import { cn, isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useUiStateStore } from "~/uiStateStore";

import {
  bumpBotvisEventVersion,
  closeBotvisScheduleDrawer,
  closeBotvisTaskDrawer,
  openBotvisHostScheduleDrawer,
  openBotvisScheduleDrawer,
  openBotvisTaskDrawer,
  selectBotvisBot,
  selectBotvisConversation,
  setBotvisDraftConversation,
  setBotvisSettingsOpen,
  setBotvisWorkspaceMode,
  upsertBotvisConversation,
  useBotvisApi,
  useBotvisEnvironmentId,
  useBotvisRefreshEffect,
  useBotvisStore,
} from "../context/BotvisContext.tsx";
import { localizeBotvisError, useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatRelativeTime, formatShortTimestamp } from "../sorting.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { extractTaskSessionTarget } from "./BotTaskStatusBar.logic.ts";
import {
  buildSidebarTasksModel,
  buildTaskRunContextMenuItems,
  computeTaskRunCounts,
  DEFAULT_TASKS_SIDEBAR_LIST_MODE,
  filterScheduleGroups,
  filterTaskRuns,
  formatDateGroupLabel,
  formatRunDuration,
  formatRunTimeOnly,
  getTaskRunActivityAt,
  groupTaskRunsByDate,
  isTaskRunUnread,
  TASKS_SIDEBAR_LIST_MODE_STORAGE_KEY,
  TASKS_SIDEBAR_READ_STATE_STORAGE_KEY,
  type SidebarScheduleGroup,
  type SidebarTaskRunItem,
  type TaskRunLocalReadOverride,
  type TasksSidebarListMode,
  type TasksSidebarStatusFilter,
} from "./BotvisTasksSidebarSection.logic.ts";
import { useLiveBotRoster } from "./useLiveBotRoster.ts";

const INITIAL_CHILD_RUNS_PER_SCHEDULE = 5;

function readStoredTasksListMode(): TasksSidebarListMode {
  if (typeof window === "undefined") return DEFAULT_TASKS_SIDEBAR_LIST_MODE;
  try {
    const raw = window.localStorage.getItem(TASKS_SIDEBAR_LIST_MODE_STORAGE_KEY);
    if (raw === "runs" || raw === "schedules") return raw;
  } catch {
    // Ignore storage read failures.
  }
  return DEFAULT_TASKS_SIDEBAR_LIST_MODE;
}

function writeStoredTasksListMode(mode: TasksSidebarListMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TASKS_SIDEBAR_LIST_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage write failures.
  }
}

function readStoredRunReadState(): Record<string, TaskRunLocalReadOverride> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TASKS_SIDEBAR_READ_STATE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const next: Record<string, TaskRunLocalReadOverride> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const record = value as Record<string, unknown>;
      if (record.mode === "read" && typeof record.readAt === "string") {
        next[key] = { mode: "read", readAt: record.readAt };
      } else if (record.mode === "unread" && typeof record.targetActivityAt === "string") {
        next[key] = { mode: "unread", targetActivityAt: record.targetActivityAt };
      }
    }
    return next;
  } catch {
    return {};
  }
}

function writeStoredRunReadState(state: Readonly<Record<string, TaskRunLocalReadOverride>>): void {
  if (typeof window === "undefined") return;
  try {
    // Keep storage bounded to the most recent 500 entries.
    const entries = Object.entries(state);
    const trimmed = entries.length > 500 ? Object.fromEntries(entries.slice(-500)) : state;
    window.localStorage.setItem(TASKS_SIDEBAR_READ_STATE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage write failures.
  }
}

function RunStatusDot({
  status,
  needsApproval = false,
  needsInput = false,
  className = "",
}: {
  readonly status: ScheduleOccurrenceStatus;
  readonly needsApproval?: boolean;
  readonly needsInput?: boolean;
  readonly className?: string;
}) {
  if (needsApproval || needsInput) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex size-3 shrink-0 items-center justify-center",
          className,
        )}
      >
        <span className="absolute inline-flex size-2.5 rounded-full bg-amber-400/75 opacity-75 motion-safe:animate-ping" />
        <span className="relative inline-flex size-1.5 rounded-full bg-amber-500" />
      </span>
    );
  }
  if (status === "running") {
    return (
      <Loader2Icon
        aria-hidden="true"
        className={cn("size-3 shrink-0 motion-safe:animate-spin text-sky-500", className)}
      />
    );
  }
  const colorClass =
    status === "failed"
      ? "bg-[#E54826] dark:bg-[#FF5A36]"
      : status === "completed"
        ? "bg-emerald-500"
        : status === "pending"
          ? "bg-amber-500"
          : "bg-muted-foreground/50";
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-3 shrink-0 items-center justify-center", className)}
    >
      <span className={cn("size-1.5 rounded-full", colorClass)} />
    </span>
  );
}

function ScheduleHealthDot({ group }: { readonly group: SidebarScheduleGroup }) {
  if (group.approvalCount > 0) {
    return (
      <span
        aria-hidden="true"
        className="relative inline-flex size-2.5 shrink-0 items-center justify-center"
      >
        <span className="absolute inline-flex size-full rounded-full bg-amber-400/75 opacity-75 motion-safe:animate-ping" />
        <span className="relative inline-flex size-1.5 rounded-full bg-amber-500" />
      </span>
    );
  }
  if (group.runningCount > 0) {
    return (
      <span
        aria-hidden="true"
        className="relative inline-flex size-2.5 shrink-0 items-center justify-center"
      >
        <span className="absolute inline-flex size-full rounded-full bg-sky-400/75 opacity-75 motion-safe:animate-ping" />
        <span className="relative inline-flex size-1.5 rounded-full bg-sky-500" />
      </span>
    );
  }
  const dotClass = !group.enabled
    ? "bg-muted-foreground/45"
    : group.latestStatus === "failed"
      ? "bg-[#E54826] dark:bg-[#FF5A36]"
      : "bg-emerald-500";
  return (
    <span aria-hidden="true" className="inline-flex size-2.5 shrink-0 items-center justify-center">
      <span className={cn("size-1.5 rounded-full", dotClass)} />
    </span>
  );
}

function getRunStatusLabel(
  status: ScheduleOccurrenceStatus,
  t: (en: string, zh: string) => string,
  options?: { readonly needsApproval?: boolean; readonly needsInput?: boolean },
): string {
  if (options?.needsApproval) return t("Needs approval", "等待我批准");
  if (options?.needsInput) return t("Needs input", "等待我回复");
  switch (status) {
    case "running":
      return t("Running", "运行中");
    case "failed":
      return t("Failed", "失败");
    case "completed":
      return t("Done", "成功");
    case "pending":
      return t("Queued", "排队中");
    case "skipped":
      return t("Skipped", "已跳过");
  }
}

function getRunStatusTextClass(
  status: ScheduleOccurrenceStatus,
  options?: { readonly needsApproval?: boolean; readonly needsInput?: boolean },
): string {
  if (options?.needsApproval || options?.needsInput) {
    return "text-amber-600 dark:text-amber-400";
  }
  switch (status) {
    case "running":
      return "text-sky-600 dark:text-sky-400";
    case "failed":
      return "text-[#D9381E] dark:text-[#FF785A]";
    case "completed":
      return "text-emerald-600 dark:text-emerald-400";
    case "pending":
      return "text-amber-600 dark:text-amber-400";
    case "skipped":
      return "text-muted-foreground";
  }
}

export function BotvisTasksSidebarSection() {
  const api = useBotvisApi();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const compact = useSidebarCompact();
  const locale = useBotvisLocale();
  const t = useBotvisText();
  const activeEnvironmentId = useBotvisEnvironmentId();
  const { selectedBotId, selectedConversationByBot } = useBotvisStore();
  const { bots, conversations, threads } = useLiveBotRoster();

  const hostTasksQuery = useEnvironmentQuery(
    activeEnvironmentId
      ? serverEnvironment.scheduledTasksLive({ environmentId: activeEnvironmentId, input: {} })
      : null,
  );
  const runHostTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "tasks sidebar run host scheduled task",
  });
  const threadLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const visitThreadMutation = useAtomCommand(threadEnvironment.visit, {
    reportFailure: false,
  });
  const markThreadUnreadMutation = useAtomCommand(threadEnvironment.markUnread, {
    reportFailure: false,
  });
  const deleteHostThreadMutation = useOrchestrationCommand(threadEnvironment.delete, {
    label: "tasks sidebar delete host scheduled run thread",
  });

  const [listMode, setListMode] = useState<TasksSidebarListMode>(() => readStoredTasksListMode());
  const [localRunReadState, setLocalRunReadState] = useState<
    Readonly<Record<string, TaskRunLocalReadOverride>>
  >(() => readStoredRunReadState());
  const [statusFilter, setStatusFilter] = useState<TasksSidebarStatusFilter>("all");
  const [botIdFilter, setBotIdFilter] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [occurrences, setOccurrences] = useState<ScheduleOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [triggeringKey, setTriggeringKey] = useState<string | null>(null);
  const [openingRunKey, setOpeningRunKey] = useState<string | null>(null);
  const [scheduleExpandedOverrides, setScheduleExpandedOverrides] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [showAllRunsBySchedule, setShowAllRunsBySchedule] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const handleChangeListMode = (next: TasksSidebarListMode) => {
    setListMode(next);
    writeStoredTasksListMode(next);
  };

  const loadScheduleData = async () => {
    try {
      const scheduleList = await api.listSchedules().catch(() => [] as Schedule[]);
      const occList = await api
        .listAllScheduleOccurrences({
          limit: 400,
          fallbackSchedules: scheduleList,
        })
        .catch(() => [] as ScheduleOccurrence[]);
      setSchedules(scheduleList);
      setOccurrences(occList);
    } finally {
      setLoading(false);
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await loadScheduleData();
    } finally {
      setRefreshing(false);
    }
  };

  useBotvisRefreshEffect(loadScheduleData);

  const { allRuns, scheduleGroups } = useMemo(
    () =>
      buildSidebarTasksModel({
        schedules,
        occurrences,
        bots,
        conversations,
        threads,
        hostTasks: hostTasksQuery.data?.tasks,
        environmentId: activeEnvironmentId,
        locale,
      }),
    [
      activeEnvironmentId,
      bots,
      conversations,
      hostTasksQuery.data?.tasks,
      locale,
      occurrences,
      schedules,
      threads,
    ],
  );

  const defaultExpandedKeys = useMemo(() => {
    const initial = new Set<string>();
    for (const group of scheduleGroups) {
      if (group.runningCount > 0 || group.failedCount > 0 || initial.size < 3) {
        if (group.runs.length > 0 || initial.size < 2) {
          initial.add(group.key);
        }
      }
    }
    return initial;
  }, [scheduleGroups]);

  const counts = useMemo(() => computeTaskRunCounts(allRuns), [allRuns]);

  const filterableBots = useMemo(() => {
    const botIdsWithSchedules = new Set<string>();
    for (const group of scheduleGroups) {
      if (group.botId) botIdsWithSchedules.add(group.botId);
    }
    for (const run of allRuns) {
      if (run.botId) botIdsWithSchedules.add(run.botId);
    }
    return bots.filter((bot) => botIdsWithSchedules.has(bot.id));
  }, [allRuns, bots, scheduleGroups]);

  const activeBotFilter = useMemo(
    () => (botIdFilter ? (filterableBots.find((b) => b.id === botIdFilter) ?? null) : null),
    [botIdFilter, filterableBots],
  );

  const filteredRuns = useMemo(
    () =>
      filterTaskRuns(allRuns, {
        statusFilter,
        botIdFilter: activeBotFilter?.id ?? null,
        searchQuery,
      }),
    [activeBotFilter?.id, allRuns, searchQuery, statusFilter],
  );

  const dateGroups = useMemo(() => groupTaskRunsByDate(filteredRuns), [filteredRuns]);

  const filteredScheduleGroups = useMemo(
    () =>
      filterScheduleGroups(scheduleGroups, {
        statusFilter,
        botIdFilter: activeBotFilter?.id ?? null,
        searchQuery,
      }),
    [activeBotFilter?.id, scheduleGroups, searchQuery, statusFilter],
  );

  const activeConversationId = selectedBotId
    ? (selectedConversationByBot[selectedBotId] ?? null)
    : null;
  const isOnBotWorkspace = pathname === "/botvis" || pathname === "/";

  const isRunActive = (run: SidebarTaskRunItem): boolean => {
    if (run.source === "botvis") {
      return Boolean(
        isOnBotWorkspace &&
        run.conversationId &&
        activeConversationId &&
        run.conversationId === activeConversationId,
      );
    }
    if (run.threadId && run.environmentId) {
      return pathname === `/${run.environmentId}/${run.threadId}`;
    }
    return false;
  };

  const isRunUnread = useCallback(
    (run: SidebarTaskRunItem): boolean => {
      const localThreadLastVisitedAt =
        run.threadId && run.environmentId
          ? threadLastVisitedAtById[`${run.environmentId}:${run.threadId}`]
          : undefined;
      return isTaskRunUnread(run, {
        localOverride: localRunReadState[run.key],
        localThreadLastVisitedAt,
      });
    },
    [localRunReadState, threadLastVisitedAtById],
  );

  const markRunRead = useCallback(
    (run: SidebarTaskRunItem) => {
      const nowIso = new Date().toISOString();
      setLocalRunReadState((prev) => {
        const next: Record<string, TaskRunLocalReadOverride> = {
          ...prev,
          [run.key]: { mode: "read", readAt: nowIso },
        };
        writeStoredRunReadState(next);
        return next;
      });
      if (run.threadId && run.environmentId) {
        useUiStateStore
          .getState()
          .markThreadVisited(`${run.environmentId}:${run.threadId}`, nowIso);
        void visitThreadMutation({
          environmentId: run.environmentId as EnvironmentId,
          input: {
            threadId: ThreadId.make(run.threadId),
            visitedAt: nowIso,
          },
        });
      }
    },
    [visitThreadMutation],
  );

  const markRunUnread = useCallback(
    (run: SidebarTaskRunItem) => {
      const activityAt = getTaskRunActivityAt(run);
      setLocalRunReadState((prev) => {
        const next: Record<string, TaskRunLocalReadOverride> = {
          ...prev,
          [run.key]: { mode: "unread", targetActivityAt: activityAt },
        };
        writeStoredRunReadState(next);
        return next;
      });
      if (run.threadId && run.environmentId) {
        useUiStateStore
          .getState()
          .markThreadUnread(`${run.environmentId}:${run.threadId}`, activityAt);
        void markThreadUnreadMutation({
          environmentId: run.environmentId as EnvironmentId,
          input: { threadId: ThreadId.make(run.threadId) },
        });
      }
    },
    [markThreadUnreadMutation],
  );

  const copyTextWithToast = useCallback(
    async (value: string, labelEn: string, labelZh: string) => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
        } else if (typeof document !== "undefined") {
          const textarea = document.createElement("textarea");
          textarea.value = value;
          textarea.style.position = "fixed";
          textarea.style.opacity = "0";
          document.body.appendChild(textarea);
          textarea.select();
          document.execCommand("copy");
          textarea.remove();
        }
        toastManager.add({
          type: "success",
          title: t(`Copied ${labelEn}`, `已复制${labelZh}`),
          description: value.length > 96 ? `${value.slice(0, 96)}…` : value,
        });
      } catch {
        toastManager.add({
          type: "error",
          title: t(`Failed to copy ${labelEn}`, `复制${labelZh}失败`),
        });
      }
    },
    [t],
  );

  const deleteRunRecord = useCallback(
    async (run: SidebarTaskRunItem) => {
      const localApi = readLocalApi();
      const confirmed = localApi
        ? await localApi.dialogs.confirm(
            t(
              `Delete execution record "${run.scheduleName}"?`,
              `确定要删除执行记录「${run.scheduleName}」吗？`,
            ),
          )
        : typeof window !== "undefined"
          ? window.confirm(
              t(
                `Delete execution record "${run.scheduleName}"?`,
                `确定要删除执行记录「${run.scheduleName}」吗？`,
              ),
            )
          : true;
      if (!confirmed) return;

      try {
        if (run.source === "botvis" && run.occurrenceId) {
          await api.deleteScheduleOccurrence(run.occurrenceId);
          setOccurrences((prev) => prev.filter((occ) => occ.id !== run.occurrenceId));
          setLocalRunReadState((prev) => {
            if (!(run.key in prev)) return prev;
            const next = { ...prev };
            delete next[run.key];
            writeStoredRunReadState(next);
            return next;
          });
          bumpBotvisEventVersion();
          toastManager.add({
            type: "success",
            title: t("Execution record deleted", "已删除执行记录"),
          });
          return;
        }
        if (run.source === "host" && run.threadId && run.environmentId) {
          await deleteHostThreadMutation({
            environmentId: run.environmentId as EnvironmentId,
            input: { threadId: ThreadId.make(run.threadId) },
          });
          setLocalRunReadState((prev) => {
            if (!(run.key in prev)) return prev;
            const next = { ...prev };
            delete next[run.key];
            writeStoredRunReadState(next);
            return next;
          });
          toastManager.add({
            type: "success",
            title: t("Execution record deleted", "已删除执行记录"),
          });
        }
      } catch (err) {
        toastManager.add({
          type: "error",
          title: t("Failed to delete execution record", "删除执行记录失败"),
          description: err instanceof Error ? err.message : undefined,
        });
      }
    },
    [api, deleteHostThreadMutation, t],
  );

  const openRunSession = useCallback(
    async (run: SidebarTaskRunItem) => {
      if (openingRunKey === run.key) return;
      markRunRead(run);
      closeBotvisTaskDrawer();
      closeBotvisScheduleDrawer();

      if (run.source === "host") {
        if (run.threadId && run.environmentId) {
          void navigate({
            to: "/$environmentId/$threadId",
            params: {
              environmentId: run.environmentId as EnvironmentId,
              threadId: ThreadId.make(run.threadId),
            },
          });
          return;
        }
        if (run.environmentId) {
          openBotvisHostScheduleDrawer(run.scheduleId, run.environmentId);
        }
        return;
      }

      // Botvis schedule occurrence: always open its dedicated session in the main chat window.
      if (run.conversationId && run.botId) {
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        setBotvisDraftConversation(run.botId, false);
        selectBotvisBot(run.botId);
        selectBotvisConversation(run.botId, run.conversationId);
        void navigate({ to: "/$", params: { _splat: "botvis" } });
        return;
      }

      if (run.occurrenceId) {
        setOpeningRunKey(run.key);
        try {
          const ensured = await api.ensureScheduleOccurrenceSession(run.occurrenceId);
          upsertBotvisConversation(ensured.conversation);
          bumpBotvisEventVersion();
          setBotvisSettingsOpen(false);
          setBotvisWorkspaceMode("bot");
          setBotvisDraftConversation(ensured.botId, false);
          selectBotvisBot(ensured.botId);
          selectBotvisConversation(ensured.botId, ensured.conversation.id);
          void navigate({ to: "/$", params: { _splat: "botvis" } });
          return;
        } catch {
          // Fall through to inspect task metadata if server does not yet support occurrence session endpoint.
        } finally {
          setOpeningRunKey(null);
        }
      }

      if (run.rootTaskId) {
        try {
          const detail = await api.getTaskDetail(run.rootTaskId);
          const sessionTarget = extractTaskSessionTarget(detail.task);
          if (sessionTarget?.kind === "conversation") {
            const targetBotId = detail.task.assignedBotId ?? run.botId;
            if (targetBotId) {
              setBotvisSettingsOpen(false);
              setBotvisWorkspaceMode("bot");
              setBotvisDraftConversation(targetBotId, false);
              selectBotvisBot(targetBotId);
              selectBotvisConversation(targetBotId, sessionTarget.conversationId);
              void navigate({ to: "/$", params: { _splat: "botvis" } });
              return;
            }
          }
          if (sessionTarget?.kind === "thread" && activeEnvironmentId) {
            void navigate({
              to: "/$environmentId/$threadId",
              params: {
                environmentId: activeEnvironmentId,
                threadId: ThreadId.make(sessionTarget.threadId),
              },
            });
            return;
          }
        } catch {
          // Ignore and fall back below.
        }
      }

      // Final fallback if server is older and has no conversation record yet: open owning Bot workspace.
      if (run.botId) {
        setBotvisSettingsOpen(false);
        setBotvisWorkspaceMode("bot");
        selectBotvisBot(run.botId);
        void navigate({ to: "/$", params: { _splat: "botvis" } });
      }
    },
    [activeEnvironmentId, api, markRunRead, navigate, openingRunKey],
  );

  const openScheduleDetail = useCallback(
    (group: Pick<SidebarScheduleGroup, "source" | "scheduleId" | "environmentId">) => {
      if (group.source === "host" && group.environmentId) {
        openBotvisHostScheduleDrawer(group.scheduleId, group.environmentId);
        return;
      }
      openBotvisScheduleDrawer(group.scheduleId);
    },
    [],
  );

  const handleRunContextMenu = useCallback(
    async (event: ReactMouseEvent, run: SidebarTaskRunItem) => {
      event.preventDefault();
      event.stopPropagation();
      const localApi = readLocalApi();
      if (!localApi) return;

      const items = buildTaskRunContextMenuItems({
        run,
        isUnread: isRunUnread(run),
        t,
      });
      const selected = await localApi.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        "mouse",
      );
      if (!selected) return;

      switch (selected) {
        case "open-session":
          void openRunSession(run);
          break;
        case "mark-read":
          markRunRead(run);
          break;
        case "mark-unread":
          markRunUnread(run);
          break;
        case "task-details":
          if (run.rootTaskId) {
            openBotvisTaskDrawer(run.rootTaskId);
          }
          break;
        case "view-schedule":
          openScheduleDetail({
            source: run.source,
            scheduleId: run.scheduleId,
            environmentId: run.environmentId,
          });
          break;
        case "copy-session-id": {
          const sessionId = run.threadId ?? run.conversationId;
          if (sessionId) {
            void copyTextWithToast(sessionId, "session ID", "会话 ID");
          }
          break;
        }
        case "copy-task-id":
          if (run.rootTaskId) {
            void copyTextWithToast(run.rootTaskId, "task ID", "任务 ID");
          }
          break;
        case "copy-record-id":
          if (run.occurrenceId) {
            void copyTextWithToast(run.occurrenceId, "record ID", "记录 ID");
          }
          break;
        case "copy-error":
          if (run.error) {
            void copyTextWithToast(localizeBotvisError(run.error, locale), "error", "错误信息");
          }
          break;
        case "delete-record":
          void deleteRunRecord(run);
          break;
      }
    },
    [
      copyTextWithToast,
      deleteRunRecord,
      isRunUnread,
      locale,
      markRunRead,
      markRunUnread,
      openRunSession,
      openScheduleDetail,
      t,
    ],
  );

  const handleTriggerSchedule = useCallback(
    async (group: SidebarScheduleGroup) => {
      if (triggeringKey) return;
      setTriggeringKey(group.key);
      try {
        if (group.source === "host" && group.environmentId) {
          await runHostTaskNow({
            environmentId: group.environmentId as EnvironmentId,
            input: { id: group.scheduleId as never },
          });
        } else {
          await api.triggerSchedule(group.scheduleId);
          bumpBotvisEventVersion();
          await loadScheduleData();
        }
      } catch {
        // Ignore; error state surfaces through schedule refresh or drawer.
      } finally {
        setTriggeringKey(null);
      }
    },
    [api, loadScheduleData, runHostTaskNow, triggeringKey],
  );

  const isScheduleExpanded = (key: string): boolean => {
    if (hasActiveFilters) return true;
    const override = scheduleExpandedOverrides[key];
    if (override !== undefined) return override;
    return defaultExpandedKeys.has(key);
  };

  const toggleScheduleExpanded = (key: string) => {
    const currentlyExpanded = isScheduleExpanded(key);
    setScheduleExpandedOverrides((prev) => ({
      ...prev,
      [key]: !currentlyExpanded,
    }));
  };

  const toggleShowAllRuns = (key: string) => {
    setShowAllRunsBySchedule((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openAllSchedulesPage = () => {
    void navigate({ to: "/$", params: { _splat: "schedules" } });
  };

  const hasMacTrafficLights =
    isElectron && typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

  // Compact icon-rail mode
  if (compact) {
    return (
      <SidebarMenu className="items-center gap-1 px-1 py-1.5" data-botvis-tasks-sidebar-compact="">
        {scheduleGroups.slice(0, 12).map((group) => {
          const latestRun = group.runs[0] ?? null;
          const tooltipText = [
            group.name,
            group.botName ? `${t("Bot", "Bot")}: ${group.botName}` : null,
            group.latestStatus
              ? getRunStatusLabel(group.latestStatus, t)
              : t("No runs yet", "暂无记录"),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <SidebarMenuItem key={group.key}>
              <SidebarCompactTooltip label={tooltipText}>
                <SidebarMenuButton
                  size="icon"
                  aria-label={tooltipText}
                  onClick={() => {
                    if (latestRun) {
                      void openRunSession(latestRun);
                    } else {
                      openScheduleDetail(group);
                    }
                  }}
                >
                  <div className="relative flex size-6 items-center justify-center">
                    <CalendarClockIcon className="size-4" />
                    <span className="absolute -top-0.5 -right-0.5">
                      <ScheduleHealthDot group={group} />
                    </span>
                  </div>
                </SidebarMenuButton>
              </SidebarCompactTooltip>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    );
  }

  const statusFilterOptions: ReadonlyArray<{
    readonly mode: TasksSidebarStatusFilter;
    readonly label: string;
    readonly count: number;
    readonly dotClass?: string;
  }> = [
    { mode: "all", label: t("All", "全部"), count: counts.total },
    {
      mode: "waiting_approval",
      label: t("Needs approval", "等待我批准"),
      count: counts.needsApproval,
      dotClass: "bg-amber-500",
    },
    {
      mode: "running",
      label: t("Running", "运行中"),
      count: counts.running,
      dotClass: "bg-sky-500",
    },
    {
      mode: "failed",
      label: t("Failed", "失败"),
      count: counts.failed,
      dotClass: "bg-[#E54826] dark:bg-[#FF5A36]",
    },
    {
      mode: "completed",
      label: t("Done", "成功"),
      count: counts.completed,
      dotClass: "bg-emerald-500",
    },
  ];
  const activeStatusOption =
    statusFilterOptions.find((item) => item.mode === statusFilter) ?? statusFilterOptions[0]!;

  const hasActiveFilters =
    statusFilter !== "all" || activeBotFilter !== null || searchQuery.trim().length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-botvis-sidebar-tasks="">
      {/* Fixed header matching Bot & Projects sidebars */}
      <div className="flex shrink-0 flex-col" data-botvis-tasks-sidebar-fixed="">
        {/* Top titlebar row */}
        <div
          className={`relative z-20 flex h-11 shrink-0 items-center gap-1.5 pr-3 md:h-[var(--workspace-topbar-height)] ${
            isElectron ? "drag-region" : ""
          } ${hasMacTrafficLights ? "pl-3 md:pl-21.5" : "pl-3"}`}
          data-botvis-tasks-sidebar-header=""
        >
          <div
            className={`mr-auto flex min-w-0 items-center ${hasMacTrafficLights ? "md:translate-y-0.5" : ""}`}
          >
            <SidebarVersionBadge />
          </div>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t("Search tasks", "搜索任务记录")}
                  aria-pressed={searchOpen}
                  data-testid="tasks-sidebar-search-toggle"
                  onClick={() => {
                    setSearchOpen((prev) => {
                      const next = !prev;
                      if (!next) setSearchQuery("");
                      else {
                        queueMicrotask(() => searchInputRef.current?.focus());
                      }
                      return next;
                    });
                  }}
                  className={cn(
                    "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-[background-color,color,transform] duration-150 [-webkit-app-region:no-drag] active:scale-95",
                    searchOpen || searchQuery.trim().length > 0
                      ? "border-sidebar-border bg-background text-sidebar-foreground shadow-2xs"
                      : "border-sidebar-border/75 bg-sidebar-row-hover/55 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <SearchIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {t("Search schedules, Bots, errors...", "搜索定时任务、Bot、错误信息...")}
            </TooltipPopup>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t("Refresh", "刷新")}
                  disabled={refreshing}
                  onClick={() => void handleManualRefresh()}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-sidebar-border/75 bg-sidebar-row-hover/55 text-sidebar-muted-foreground transition-[background-color,color,transform] duration-150 [-webkit-app-region:no-drag] hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:scale-95 disabled:opacity-50"
                >
                  <RefreshCwIcon className={cn("size-3.5", refreshing && "animate-spin")} />
                </button>
              }
            />
            <TooltipPopup side="bottom">{t("Refresh runs", "刷新执行记录")}</TooltipPopup>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t("Manage all schedules", "管理全部定时任务")}
                  data-testid="tasks-sidebar-open-schedules-page"
                  onClick={openAllSchedulesPage}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border border-sidebar-border/75 bg-sidebar-row-hover/55 text-sidebar-muted-foreground transition-[background-color,color,transform] duration-150 [-webkit-app-region:no-drag] hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:scale-95"
                >
                  <ArrowUpRightIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {t("Open full Schedules manager", "打开全部定时任务管理页")}
            </TooltipPopup>
          </Tooltip>
        </div>

        {/* Inline search box when toggled */}
        {searchOpen ? (
          <div className="px-2.5 pb-1.5">
            <div className="relative flex items-center">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-2 size-3.5 text-sidebar-muted-foreground"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setSearchQuery("");
                    setSearchOpen(false);
                  }
                }}
                placeholder={t("Filter by schedule, Bot, error...", "搜定时器、Bot 或错误...")}
                data-testid="tasks-sidebar-search-input"
                className="h-7 w-full rounded-md border border-sidebar-border/80 bg-background/80 pr-7 pl-7 text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground/70 focus:border-ring"
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label={t("Clear search", "清空搜索")}
                  onClick={() => setSearchQuery("")}
                  className="absolute right-1.5 inline-flex size-4 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:text-sidebar-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Sub-view mode row (mirrors Projects view's Sessions / Projects toggle) */}
        <div className="flex items-center justify-between gap-1.5 px-2.5 py-1">
          <div
            role="tablist"
            aria-label={t("Switch tasks sidebar view", "切换任务列表视图")}
            data-testid="tasks-sidebar-list-mode-toggle"
            className="relative isolate inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full border border-sidebar-border/80 bg-sidebar-row-hover/40 p-0.5"
          >
            <SlidingTabIndicator variant="compact" />
            <button
              type="button"
              role="tab"
              aria-selected={listMode === "runs"}
              data-testid="tasks-sidebar-list-mode-runs"
              onClick={() => handleChangeListMode("runs")}
              className={cn(
                "relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                listMode === "runs"
                  ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                  : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
              )}
            >
              <HistoryIcon aria-hidden="true" className="size-3 shrink-0" />
              <span>{t("Runs", "执行记录")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={listMode === "schedules"}
              data-testid="tasks-sidebar-list-mode-schedules"
              onClick={() => handleChangeListMode("schedules")}
              className={cn(
                "relative z-1 inline-flex h-full cursor-pointer items-center gap-1 rounded-full px-2 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                listMode === "schedules"
                  ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                  : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
              )}
            >
              <CalendarClockIcon aria-hidden="true" className="size-3 shrink-0" />
              <span>{t("Schedules", "定时器")}</span>
            </button>
          </div>

          {/* Quick alert counters on the right */}
          <div className="flex shrink-0 items-center gap-1">
            {counts.needsApproval > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Filter needs approval", "筛选等待我批准")}
                      aria-pressed={statusFilter === "waiting_approval"}
                      data-testid="tasks-sidebar-quick-approval-filter"
                      onClick={() =>
                        setStatusFilter((prev) =>
                          prev === "waiting_approval" ? "all" : "waiting_approval",
                        )
                      }
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums transition-colors",
                        statusFilter === "waiting_approval"
                          ? "bg-amber-500/15 font-medium text-amber-700 ring-1 ring-inset ring-amber-500/35 dark:text-amber-300"
                          : "text-amber-700 hover:bg-amber-500/10 dark:text-amber-400",
                      )}
                    />
                  }
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-amber-500 motion-safe:animate-pulse"
                  />
                  <span>{counts.needsApproval}</span>
                </TooltipTrigger>
                <TooltipPopup side="bottom">
                  {t(
                    `${counts.needsApproval} waiting for your approval`,
                    `${counts.needsApproval} 个任务等待我批准`,
                  )}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {counts.running > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Filter running", "筛选运行中")}
                      aria-pressed={statusFilter === "running"}
                      onClick={() =>
                        setStatusFilter((prev) => (prev === "running" ? "all" : "running"))
                      }
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums transition-colors",
                        statusFilter === "running"
                          ? "bg-sky-500/15 font-medium text-sky-700 ring-1 ring-inset ring-sky-500/30 dark:text-sky-300"
                          : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                      )}
                    />
                  }
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-sky-500 motion-safe:animate-pulse"
                  />
                  <span>{counts.running}</span>
                </TooltipTrigger>
                <TooltipPopup side="bottom">
                  {t(`${counts.running} running`, `${counts.running} 个运行中`)}
                </TooltipPopup>
              </Tooltip>
            ) : null}
            {counts.failed > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Filter failed", "筛选失败记录")}
                      aria-pressed={statusFilter === "failed"}
                      data-testid="tasks-sidebar-quick-failed-filter"
                      onClick={() =>
                        setStatusFilter((prev) => (prev === "failed" ? "all" : "failed"))
                      }
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums transition-colors",
                        statusFilter === "failed"
                          ? "bg-[#E54826]/15 font-medium text-[#D9381E] ring-1 ring-inset ring-[#E54826]/30 dark:text-[#FF785A]"
                          : "text-[#D9381E]/90 hover:bg-[#E54826]/10 dark:text-[#FF785A]/90",
                      )}
                    />
                  }
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-[#E54826] dark:bg-[#FF5A36]"
                  />
                  <span>{counts.failed}</span>
                </TooltipTrigger>
                <TooltipPopup side="bottom">
                  {t(
                    `${counts.failed} failed (${counts.todayFailed} today)`,
                    `共 ${counts.failed} 次失败（今日 ${counts.todayFailed} 次）`,
                  )}
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </div>

        {/* Filter bar: status + Bot */}
        <div className="mx-2.5 mt-0.5 mb-1.5 flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    data-testid="tasks-sidebar-status-filter"
                    aria-label={t("Filter by status", "按状态筛选")}
                    className="inline-flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md border border-sidebar-border/80 bg-sidebar-row-hover/40 px-2 text-2xs font-medium text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-row-hover"
                  />
                }
              >
                <ListFilterIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-sidebar-muted-foreground"
                />
                <span className="truncate">{activeStatusOption.label}</span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className="size-3 shrink-0 text-sidebar-muted-foreground"
                />
              </MenuTrigger>
              <MenuPopup align="start" side="bottom" className="min-w-40">
                {statusFilterOptions.map((option) => {
                  const selected = option.mode === statusFilter;
                  return (
                    <MenuItem key={option.mode} onClick={() => setStatusFilter(option.mode)}>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          {option.dotClass ? (
                            <span
                              aria-hidden="true"
                              className={cn("size-1.5 shrink-0 rounded-full", option.dotClass)}
                            />
                          ) : (
                            <span aria-hidden="true" className="size-1.5 shrink-0" />
                          )}
                          <span className="truncate">{option.label}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                            {option.count}
                          </span>
                          {selected ? <CheckIcon className="size-3 text-foreground" /> : null}
                        </span>
                      </span>
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>

            {filterableBots.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="tasks-sidebar-bot-filter"
                      aria-label={t("Filter by Bot", "按 Bot 筛选")}
                      className="inline-flex h-6 max-w-[116px] min-w-0 cursor-pointer items-center gap-1 rounded-md border border-sidebar-border/80 bg-sidebar-row-hover/40 px-1.5 text-2xs font-medium text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-row-hover"
                    />
                  }
                >
                  {activeBotFilter ? (
                    <BotvisBotAvatar
                      avatar={activeBotFilter.avatar}
                      botId={activeBotFilter.id}
                      state="idle"
                      size={14}
                      decorative
                    />
                  ) : (
                    <BotIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-sidebar-muted-foreground"
                    />
                  )}
                  <span className="truncate">
                    {activeBotFilter ? activeBotFilter.name : t("All Bots", "全部 Bot")}
                  </span>
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-sidebar-muted-foreground"
                  />
                </MenuTrigger>
                <MenuPopup
                  align="start"
                  side="bottom"
                  className="max-h-64 min-w-44 overflow-y-auto"
                >
                  <MenuItem onClick={() => setBotIdFilter(null)}>
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="truncate">{t("All Bots", "全部 Bot")}</span>
                      {botIdFilter === null ? (
                        <CheckIcon className="size-3 shrink-0 text-foreground" />
                      ) : null}
                    </span>
                  </MenuItem>
                  {filterableBots.map((bot) => (
                    <MenuItem key={bot.id} onClick={() => setBotIdFilter(bot.id)}>
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <BotvisBotAvatar
                            avatar={bot.avatar}
                            botId={bot.id}
                            state="idle"
                            size={16}
                            decorative
                          />
                          <span className="truncate">{bot.name}</span>
                        </span>
                        {botIdFilter === bot.id ? (
                          <CheckIcon className="size-3 shrink-0 text-foreground" />
                        ) : null}
                      </span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setBotIdFilter(null);
                setSearchQuery("");
              }}
              className="shrink-0 cursor-pointer text-[10.5px] text-sidebar-muted-foreground transition-colors hover:text-sidebar-foreground"
            >
              {t("Reset", "重置")}
            </button>
          ) : null}
        </div>
      </div>

      {/* Main scrollable list */}
      <ScrollArea
        hideScrollbars
        scrollFade
        scrollFadePadding={false}
        viewportTabIndex={-1}
        className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
      >
        <div
          className="space-y-1 px-2 pt-0.5 pb-[calc(var(--sidebar-scroll-bottom,0px)+0.5rem)]"
          data-botvis-tasks-list-scroll-content=""
        >
          {loading && allRuns.length === 0 && scheduleGroups.length === 0 ? (
            <div className="flex items-center justify-center gap-1.5 py-8 text-xs text-sidebar-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" />
              <span>{t("Loading scheduled runs...", "正在加载定时任务记录...")}</span>
            </div>
          ) : listMode === "runs" ? (
            dateGroups.length === 0 ? (
              <div className="space-y-2 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                <p>
                  {hasActiveFilters
                    ? t("No matching execution records", "没有符合条件的执行记录")
                    : t("No scheduled execution records yet", "暂无定时任务执行记录")}
                </p>
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter("all");
                      setBotIdFilter(null);
                      setSearchQuery("");
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                  >
                    {t("Show all records", "显示全部记录")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openAllSchedulesPage}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                  >
                    <CalendarClockIcon className="size-3" />
                    <span>{t("Manage schedules", "前往配置定时任务")}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2.5" data-testid="tasks-sidebar-runs-list">
                {dateGroups.map((group) => (
                  <section key={group.dateKey} className="space-y-0.5">
                    <div className="flex items-center justify-between gap-2 px-1.5 py-1 text-[10.5px] font-medium text-sidebar-muted-foreground">
                      <span>{formatDateGroupLabel(group, locale)}</span>
                      <span className="flex items-center gap-1.5 font-mono tabular-nums">
                        <span>
                          {locale === "zh" ? `${group.totalCount} 次` : `${group.totalCount}`}
                        </span>
                        {group.failedCount > 0 ? (
                          <span className="text-[#D9381E] dark:text-[#FF785A]">
                            {locale === "zh"
                              ? `${group.failedCount} 失败`
                              : `${group.failedCount} failed`}
                          </span>
                        ) : null}
                      </span>
                    </div>

                    <div className="space-y-0.5">
                      {group.runs.map((run) => {
                        const active = isRunActive(run);
                        const unread = isRunUnread(run);
                        const duration = formatRunDuration(run.startedAt, run.completedAt);
                        return (
                          <div
                            key={run.key}
                            data-testid={`tasks-sidebar-run-${run.key}`}
                            data-unread={unread ? "true" : undefined}
                            onContextMenu={(event) => void handleRunContextMenu(event, run)}
                            className="group/run-row relative"
                          >
                            <button
                              type="button"
                              onClick={() => void openRunSession(run)}
                              className={cn(
                                "flex w-full cursor-pointer items-start gap-2 rounded-xl px-2 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                active
                                  ? "bg-foreground/[0.09] text-sidebar-foreground dark:bg-white/[0.11]"
                                  : "text-sidebar-foreground hover:bg-sidebar-row-hover/75",
                              )}
                            >
                              <RunStatusDot
                                status={run.status}
                                needsApproval={run.needsApproval}
                                needsInput={run.needsInput}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center justify-between gap-1.5">
                                  <span
                                    className={cn(
                                      "truncate text-[12.5px] leading-snug",
                                      active || unread ? "font-semibold" : "font-medium",
                                    )}
                                  >
                                    {run.scheduleName}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-1 transition-opacity group-hover/run-row:opacity-0">
                                    {unread && !active ? (
                                      <span
                                        aria-label={t("Unread", "未读")}
                                        className="size-1.5 shrink-0 rounded-full bg-sky-500"
                                      />
                                    ) : null}
                                    <span className="font-mono text-[10px] tabular-nums text-sidebar-muted-foreground">
                                      {formatRunTimeOnly(run.scheduledAt)}
                                    </span>
                                  </span>
                                </div>

                                <div className="flex items-center gap-1.5 text-[11px] leading-tight text-sidebar-muted-foreground">
                                  {run.botId ? (
                                    <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                      <BotvisBotAvatar
                                        avatar={run.botAvatar}
                                        botId={run.botId}
                                        state="idle"
                                        size={13}
                                        decorative
                                      />
                                      <span className="truncate">{run.botName ?? run.botId}</span>
                                    </span>
                                  ) : null}
                                  {run.botId ? (
                                    <span aria-hidden="true" className="opacity-45">
                                      ·
                                    </span>
                                  ) : null}
                                  <span
                                    className={cn(
                                      "shrink-0 font-medium",
                                      getRunStatusTextClass(run.status, {
                                        needsApproval: run.needsApproval,
                                        needsInput: run.needsInput,
                                      }),
                                    )}
                                  >
                                    {getRunStatusLabel(run.status, t, {
                                      needsApproval: run.needsApproval,
                                      needsInput: run.needsInput,
                                    })}
                                  </span>
                                  {duration ? (
                                    <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-75">
                                      {duration}
                                    </span>
                                  ) : null}
                                </div>

                                {run.error ? (
                                  <p className="truncate text-[11px] leading-snug text-[#D9381E] dark:text-[#FF785A]">
                                    {localizeBotvisError(run.error, locale)}
                                  </p>
                                ) : run.summary ? (
                                  <p className="truncate text-[11px] leading-snug text-sidebar-muted-foreground/85">
                                    {run.summary}
                                  </p>
                                ) : null}
                              </div>
                            </button>

                            {/* Hover quick actions */}
                            <div className="pointer-events-none absolute top-1.5 right-1.5 hidden items-center gap-0.5 rounded-md bg-sidebar/95 p-0.5 shadow-2xs group-hover/run-row:pointer-events-auto group-hover/run-row:flex">
                              {run.rootTaskId ? (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <button
                                        type="button"
                                        aria-label={t("Task details", "查看任务详情")}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          openBotvisTaskDrawer(run.rootTaskId!);
                                        }}
                                        className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                                      >
                                        <FileTextIcon className="size-3" />
                                      </button>
                                    }
                                  />
                                  <TooltipPopup side="right">
                                    {t("Task details", "查看任务详情")}
                                  </TooltipPopup>
                                </Tooltip>
                              ) : null}
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={t("Schedule settings", "查看所属定时器")}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        openScheduleDetail({
                                          source: run.source,
                                          scheduleId: run.scheduleId,
                                          environmentId: run.environmentId,
                                        });
                                      }}
                                      className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                                    >
                                      <SlidersHorizontalIcon className="size-3" />
                                    </button>
                                  }
                                />
                                <TooltipPopup side="right">
                                  {t("View schedule", "查看所属定时器")}
                                </TooltipPopup>
                              </Tooltip>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )
          ) : filteredScheduleGroups.length === 0 ? (
            <div className="space-y-2 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
              <p>
                {hasActiveFilters
                  ? t("No matching schedules", "没有符合条件的定时器")
                  : t("No scheduled tasks configured yet", "暂未配置任何定时任务")}
              </p>
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter("all");
                    setBotIdFilter(null);
                    setSearchQuery("");
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                >
                  {t("Show all schedules", "显示全部定时器")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openAllSchedulesPage}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                >
                  <CalendarClockIcon className="size-3" />
                  <span>{t("Create schedule", "新建定时任务")}</span>
                </button>
              )}
            </div>
          ) : (
            /* Schedules tree view (Schedule = Project folder, Execution Run = Child Session) */
            <div className="space-y-1" data-testid="tasks-sidebar-schedules-list">
              {filteredScheduleGroups.map((group) => {
                const isExpanded = isScheduleExpanded(group.key);
                const showingAllRuns = showAllRunsBySchedule.has(group.key);
                const visibleRuns = showingAllRuns
                  ? group.runs
                  : group.runs.slice(0, INITIAL_CHILD_RUNS_PER_SCHEDULE);
                const hiddenRunCount = Math.max(0, group.runs.length - visibleRuns.length);
                const isTriggering = triggeringKey === group.key;

                return (
                  <div
                    key={group.key}
                    data-testid={`tasks-sidebar-schedule-${group.scheduleId}`}
                    className="space-y-0.5"
                  >
                    {/* Schedule parent row */}
                    <div className="group/sched-row relative">
                      <button
                        type="button"
                        onClick={() => toggleScheduleExpanded(group.key)}
                        className="flex w-full cursor-pointer items-start gap-1.5 rounded-xl px-1.5 py-2 text-left transition-colors outline-none hover:bg-sidebar-row-hover/75 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground">
                          {isExpanded ? (
                            <ChevronDownIcon className="size-3.5" />
                          ) : (
                            <ChevronRightIcon className="size-3.5" />
                          )}
                        </span>

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <ScheduleHealthDot group={group} />
                              <span
                                className={cn(
                                  "truncate text-[12.5px] leading-snug font-medium",
                                  group.enabled
                                    ? "text-sidebar-foreground"
                                    : "text-sidebar-muted-foreground",
                                )}
                              >
                                {group.name}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-1 transition-opacity group-hover/sched-row:opacity-0">
                              {group.failedCount > 0 ? (
                                <span className="rounded-full bg-[#E54826]/12 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tabular-nums text-[#D9381E] dark:text-[#FF785A]">
                                  {locale === "zh"
                                    ? `${group.failedCount} 失败`
                                    : `${group.failedCount} err`}
                                </span>
                              ) : null}
                              <span className="font-mono text-[10px] tabular-nums text-sidebar-muted-foreground">
                                {group.runs.length}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 text-[11px] leading-tight text-sidebar-muted-foreground">
                            {group.botId ? (
                              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                <BotvisBotAvatar
                                  avatar={group.botAvatar}
                                  botId={group.botId}
                                  state="idle"
                                  size={13}
                                  decorative
                                />
                                <span className="truncate">{group.botName ?? group.botId}</span>
                              </span>
                            ) : null}
                            {group.botId ? (
                              <span aria-hidden="true" className="opacity-45">
                                ·
                              </span>
                            ) : null}
                            <span className="truncate font-mono text-[10px]">
                              {group.cronLabel}
                            </span>
                            {group.enabled && group.nextRunAt ? (
                              <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums opacity-75">
                                {formatRelativeTime(group.nextRunAt)}
                              </span>
                            ) : !group.enabled ? (
                              <span className="ml-auto shrink-0 text-[10px] opacity-75">
                                {t("Paused", "已暂停")}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </button>

                      {/* Schedule hover actions */}
                      <div className="pointer-events-none absolute top-1.5 right-1.5 hidden items-center gap-0.5 rounded-md bg-sidebar/95 p-0.5 shadow-2xs group-hover/sched-row:pointer-events-auto group-hover/sched-row:flex">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label={t("Run now", "立即执行")}
                                disabled={isTriggering}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void handleTriggerSchedule(group);
                                }}
                                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-50"
                              >
                                {isTriggering ? (
                                  <Loader2Icon className="size-3 animate-spin" />
                                ) : (
                                  <PlayIcon className="size-3" />
                                )}
                              </button>
                            }
                          />
                          <TooltipPopup side="right">{t("Run now", "立即触发一次")}</TooltipPopup>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label={t("View or edit schedule", "查看/编辑定时器")}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openScheduleDetail(group);
                                }}
                                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                              >
                                <SlidersHorizontalIcon className="size-3" />
                              </button>
                            }
                          />
                          <TooltipPopup side="right">
                            {t("View / edit schedule", "查看 / 编辑定时器")}
                          </TooltipPopup>
                        </Tooltip>
                      </div>
                    </div>

                    {/* Child execution records */}
                    {isExpanded ? (
                      <div className="ml-3.5 space-y-0.5 border-l border-sidebar-border/70 pl-2">
                        {visibleRuns.length === 0 ? (
                          <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px] text-sidebar-muted-foreground">
                            <span>{t("No runs yet", "暂无执行记录")}</span>
                            <button
                              type="button"
                              disabled={isTriggering}
                              onClick={() => void handleTriggerSchedule(group)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-sidebar-foreground/85 hover:bg-sidebar-row-hover"
                            >
                              <PlayIcon className="size-2.5" />
                              <span>{t("Run", "立即运行")}</span>
                            </button>
                          </div>
                        ) : (
                          <>
                            {visibleRuns.map((run) => {
                              const active = isRunActive(run);
                              const unread = isRunUnread(run);
                              const duration = formatRunDuration(run.startedAt, run.completedAt);
                              return (
                                <button
                                  key={run.key}
                                  type="button"
                                  data-testid={`tasks-sidebar-child-run-${run.key}`}
                                  data-unread={unread ? "true" : undefined}
                                  onClick={() => void openRunSession(run)}
                                  onContextMenu={(event) => void handleRunContextMenu(event, run)}
                                  className={cn(
                                    "flex w-full cursor-pointer items-start gap-1.5 rounded-lg px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    active
                                      ? "bg-foreground/[0.09] text-sidebar-foreground dark:bg-white/[0.11]"
                                      : "text-sidebar-foreground hover:bg-sidebar-row-hover/75",
                                  )}
                                >
                                  <RunStatusDot
                                    status={run.status}
                                    needsApproval={run.needsApproval}
                                    needsInput={run.needsInput}
                                    className="mt-0.5"
                                  />
                                  <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="flex items-center justify-between gap-1.5 text-[11.5px]">
                                      <span
                                        className={cn(
                                          unread ? "font-semibold" : "font-medium",
                                          getRunStatusTextClass(run.status, {
                                            needsApproval: run.needsApproval,
                                            needsInput: run.needsInput,
                                          }),
                                        )}
                                      >
                                        {getRunStatusLabel(run.status, t, {
                                          needsApproval: run.needsApproval,
                                          needsInput: run.needsInput,
                                        })}
                                      </span>
                                      <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums text-sidebar-muted-foreground">
                                        {unread && !active ? (
                                          <span
                                            aria-label={t("Unread", "未读")}
                                            className="size-1.5 shrink-0 rounded-full bg-sky-500"
                                          />
                                        ) : null}
                                        <span>
                                          {formatShortTimestamp(run.scheduledAt)}
                                          {duration ? ` · ${duration}` : ""}
                                        </span>
                                      </span>
                                    </div>
                                    {run.error ? (
                                      <p className="truncate text-[10.5px] leading-snug text-[#D9381E] dark:text-[#FF785A]">
                                        {localizeBotvisError(run.error, locale)}
                                      </p>
                                    ) : run.summary ? (
                                      <p className="truncate text-[10.5px] leading-snug text-sidebar-muted-foreground">
                                        {run.summary}
                                      </p>
                                    ) : null}
                                  </div>
                                </button>
                              );
                            })}
                            {hiddenRunCount > 0 || showingAllRuns ? (
                              <button
                                type="button"
                                onClick={() => toggleShowAllRuns(group.key)}
                                className="flex w-full cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                              >
                                <ChevronDownIcon
                                  className={cn(
                                    "size-3 shrink-0 transition-transform",
                                    showingAllRuns && "rotate-180",
                                  )}
                                />
                                <span>
                                  {showingAllRuns
                                    ? t("Show fewer", "收起记录")
                                    : t(
                                        `Show ${hiddenRunCount} more`,
                                        `展开其余 ${hiddenRunCount} 条`,
                                      )}
                                </span>
                              </button>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
