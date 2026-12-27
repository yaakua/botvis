import { ProjectFavicon } from "~/components/ProjectFavicon";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { isStoreInstalledAiApp } from "@t3tools/client-runtime/bot-source";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  applyStickyReadRetention,
  buildRecentSessionCenterSections,
  capSessionCenterBucketItems,
  compressBreadcrumbPath,
  filterSessionCenterItems,
  groupActiveTasksWithParents,
  groupSessionCenterByBot,
  groupSessionCenterByProject,
  SESSION_CENTER_GROUP_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_MAX_LIMIT,
  SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
  type SessionCenterBotBucket,
  type SessionCenterBotGroupNode,
  sessionCenterGroups,
  sessionCenterLabels,
  type SessionCenterItem,
  type SessionCenterSourceFilter,
} from "@t3tools/client-runtime/state/session-center";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderCogIcon,
  FolderIcon,
  FolderPlusIcon,
  HistoryIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";

import { ProjectListTargetContext } from "~/components/sidebar/projectListTarget";
import { useSidebarViewMode } from "~/sidebarViewMode/sidebarViewMode";
import { BotvisTasksSidebarSection } from "./BotvisTasksSidebarSection.tsx";
import { useSidebar } from "~/components/ui/sidebar";
import { toastManager } from "~/components/ui/toast";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { lockResizeCursor } from "~/lib/resizeCursor";
import { cn } from "~/lib/utils";
import { registerSessionCenterProjectLocateHandler } from "~/sidebarViewMode/sidebarViewMode";
import { useClientSettings } from "~/hooks/useSettings";
import { resolveSidebarViewModePlacement } from "~/sidebarViewMode/sidebarViewVisibility";

import { openBotvisAllSessionsPage } from "../context/BotvisContext.tsx";
import type { BotvisAllSessionsPreset } from "../views/allSessionsRoute.ts";
import { useBotvisLocale, useBotvisText } from "../i18n.ts";
import { formatLocalizedRelativeTime } from "../sorting.ts";
import {
  clearFocusedSessionCenterProject,
  closeSessionCenter,
  DEFAULT_SESSION_CENTER_WIDTH,
  locateProjectInSessionCenter,
  MAX_SESSION_CENTER_WIDTH,
  MIN_SESSION_CENTER_WIDTH,
  setSessionCenterExpandedRead,
  setSessionCenterGroupingMode,
  setSessionCenterOnlyCurrentBot,
  setSessionCenterScrollTop,
  setSessionCenterSearchQuery,
  setSessionCenterShowEmptyProjects,
  setSessionCenterSourceFilter,
  setSessionCenterStatusFilter,
  setSessionCenterWidth,
  togglePinSessionCenter,
  toggleSessionCenterBotExpanded,
  toggleSessionCenterProjectExpanded,
  useSessionCenterState,
} from "./sessionCenterStore.ts";
import { SidebarStatusPill } from "./StatusBadges.tsx";
import { useSessionCenterModel, type SessionCenterProjectEntry } from "./useSessionCenterModel.ts";

function subscribeViewport(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  if (typeof window === "undefined") return 1440;
  return window.innerWidth;
}

function formatStartClock(iso: string | null | undefined, locale: "en" | "zh"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function SessionRowItem({
  item,
  identityFor,
  locale,
  t,
  onSelect,
  compact = false,
}: {
  readonly item: SessionCenterItem;
  readonly identityFor: ReturnType<typeof useSessionCenterModel>["identityFor"];
  readonly locale: "en" | "zh";
  readonly t: (en: string, zh: string) => string;
  readonly onSelect: (item: SessionCenterItem) => void;
  readonly compact?: boolean | undefined;
}) {
  const startClock = item.sourceKind === "schedule" ? formatStartClock(item.startedAt, locale) : "";
  const timeText = formatLocalizedRelativeTime(item.lastActivityAt, locale);

  const badge = (() => {
    if (item.stickySettledLabel === "completed") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Done", "已完成")}
        </span>
      );
    }
    if (item.stickySettledLabel === "read") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Read", "已读")}
        </span>
      );
    }
    if (item.status === "attention") {
      const label =
        item.pendingActionCount > 1
          ? t(`${item.pendingActionCount} actions`, `${item.pendingActionCount} 项确认`)
          : t("Needs action", "待处理");
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/14 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
          <span className="tabular-nums">{label}</span>
        </span>
      );
    }
    if (item.status === "running") {
      return <SidebarStatusPill kind="running" label={t("Running", "处理中")} />;
    }
    if (item.status === "unread") {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/14 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:text-emerald-200">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
          <span>{t("Unread", "未读")}</span>
        </span>
      );
    }
    if (item.status === "waiting") {
      return (
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {t("Queued", "排队中")}
        </span>
      );
    }
    return timeText ? (
      <span className="shrink-0 text-[10px] text-muted-foreground/80 tabular-nums">{timeText}</span>
    ) : null;
  })();

  const identity = compact ? null : identityFor(item);
  const metaParts: string[] = [];
  if (item.sourceKind === "task") {
    metaParts.push(t("Task", "任务"));
  } else if (item.sourceKind === "schedule") {
    metaParts.push(
      startClock ? t(`Schedule ${startClock}`, `定时 ${startClock}`) : t("Schedule", "定时"),
    );
  }
  if (!compact) {
    if (item.isCrossProject) {
      metaParts.push(t("Cross-project", "跨项目"));
    } else if (item.projectName) {
      metaParts.push(item.projectName);
    }
    if (item.botName) {
      metaParts.push(item.botName);
    } else if (item.sourceKind === "chat" && item.projectName) {
      metaParts.push(t("Direct", "直接创建"));
    }
  } else {
    if (item.botName) {
      metaParts.push(item.botName);
    } else if (item.sourceKind === "chat") {
      metaParts.push(t("Direct", "直接创建"));
    }
  }
  if (!item.hasChatSession && item.sourceKind !== "chat") {
    metaParts.push(t("Run record", "执行记录"));
  }

  return (
    <button
      type="button"
      data-session-center-item={item.id}
      data-session-source={item.sourceKind}
      data-session-status={item.status}
      aria-current={item.isCurrent ? "page" : undefined}
      onClick={() => onSelect(item)}
      className={cn(
        "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        item.isCurrent
          ? "bg-sidebar-row-selected text-sidebar-foreground ring-1 ring-inset ring-primary/15"
          : "hover:bg-sidebar-row-hover",
      )}
    >
      {!compact ? (
        <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground">
          {identity?.bot ? (
            <BotvisBotAvatar
              botId={identity.bot.id}
              avatar={identity.bot.avatar}
              state="idle"
              size={20}
              decorative
              storeApp={isStoreInstalledAiApp(identity.bot)}
            />
          ) : identity?.project?.rawEnvironmentProject ? (
            <ProjectFavicon project={identity.project.rawEnvironmentProject} className="size-4" />
          ) : item.sourceKind === "schedule" ? (
            <CalendarClockIcon className="size-3" />
          ) : item.sourceKind === "task" ? (
            <ListTodoIcon className="size-3" />
          ) : item.projectName && !item.botId ? (
            <FolderIcon className="size-3" />
          ) : (
            <MessagesSquareIcon className="size-3" />
          )}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-1.5">
          <span
            className={cn(
              "truncate text-[12.5px] leading-snug",
              item.status === "unread" || item.status === "attention" || item.isCurrent
                ? "font-semibold text-sidebar-foreground"
                : "font-medium text-sidebar-foreground/90",
            )}
          >
            {item.title}
          </span>
          {badge}
        </span>
        {!compact && metaParts.length > 0 ? (
          <span className="mt-0.5 block truncate text-[10.5px] text-sidebar-muted-foreground">
            {metaParts.join(" · ")}
          </span>
        ) : null}
      </span>
    </button>
  );
}

interface ResizeDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
  readonly target: HTMLDivElement;
  readonly releaseCursor: () => void;
  readonly onBlur: () => void;
}

export function SessionCenterSidebar() {
  const t = useBotvisText();
  const locale = useBotvisLocale();
  const { isMobile } = useSidebar();
  const state = useSessionCenterState();
  const [primaryView] = useSidebarViewMode();
  const setProjectListTarget = useContext(ProjectListTargetContext);
  const labels = sessionCenterLabels(t);
  const showProjectList =
    state.groupingMode === "project" &&
    !isMobile &&
    primaryView === "bots" &&
    !state.focusedProjectKey;
  const showTasks = state.groupingMode === "tasks";
  const showFilters = !showProjectList && !showTasks;
  const model = useSessionCenterModel();
  const viewportWidth = useSyncExternalStore(
    subscribeViewport,
    readViewportWidth,
    readViewportWidth,
  );
  const sidebarViewSwitcherEnabled = useClientSettings((s) => s.sidebarViewSwitcherEnabled);
  const sidebarHiddenViewModes = useClientSettings((s) => s.sidebarHiddenViewModes);
  const sidebarSessionCenterMode = useClientSettings((s) => s.sidebarSessionCenterMode);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ResizeDrag | null>(null);
  const [resizing, setResizing] = useState(false);
  const [expandedBucketKeys, setExpandedBucketKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const toggleBucketExpanded = useCallback((bucketKey: string) => {
    setExpandedBucketKeys((prev) => {
      const next = new Set(prev);
      if (next.has(bucketKey)) next.delete(bucketKey);
      else next.add(bucketKey);
      return next;
    });
  }, []);

  // Register smart project locate so locating a project opens Session Center when Projects tab is hidden.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a global project-locate interceptor while the secondary sidebar is mounted
  useEffect(() => {
    return registerSessionCenterProjectLocateHandler((target) => {
      const placement = resolveSidebarViewModePlacement({
        viewSwitcherEnabled: sidebarViewSwitcherEnabled,
        hiddenViewModes: sidebarHiddenViewModes,
      });
      const projectsTabHidden = !placement.bottomModes.includes("projects");
      if (!projectsTabHidden && sidebarSessionCenterMode === "inline") {
        return false;
      }
      if (!projectsTabHidden && !state.open) {
        return false;
      }
      locateProjectInSessionCenter(`${target.environmentId}:${target.projectId}`);
      return true;
    });
  }, [sidebarHiddenViewModes, sidebarSessionCenterMode, sidebarViewSwitcherEnabled, state.open]);

  // Escape clears search first; otherwise closes a temporary (unpinned) panel.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Escape dismissal for the Session Center panel
  useEffect(() => {
    if (!state.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]')) {
        return;
      }
      if (showFilters && state.searchQuery.trim().length > 0) {
        event.preventDefault();
        setSessionCenterSearchQuery("");
        return;
      }
      if (!state.pinned) {
        event.preventDefault();
        closeSessionCenter();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showFilters, state.open, state.pinned, state.searchQuery]);

  // Restore scroll position & scroll focused project into view.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved scroll offset and scrolls focused project into view
  useEffect(() => {
    if (!state.open) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (state.focusedProjectKey) {
      const targetEl = container.querySelector<HTMLElement>(
        `[data-session-center-project="${CSS.escape(state.focusedProjectKey)}"]`,
      );
      if (targetEl) {
        targetEl.scrollIntoView({ block: "nearest" });
        clearFocusedSessionCenterProject();
        return;
      }
    }
    if (state.scrollTop > 0 && container.scrollTop !== state.scrollTop) {
      container.scrollTop = state.scrollTop;
    }
  }, [state.focusedProjectKey, state.open, state.scrollTop]);

  const handleCopyPath = useCallback(
    async (path: string | null | undefined) => {
      if (!path) return;
      try {
        await navigator.clipboard.writeText(path);
        toastManager.add({
          type: "success",
          title: t("Path copied", "路径已复制"),
          description: path,
        });
      } catch {
        toastManager.add({
          type: "error",
          title: t("Could not copy path", "复制路径失败"),
        });
      }
    },
    [t],
  );

  const retainedSet = useMemo(() => new Set(state.retainedIds), [state.retainedIds]);
  const hasActiveFilter =
    state.statusFilter !== "all" ||
    state.sourceFilter !== "all" ||
    state.onlyCurrentBot ||
    state.searchQuery.trim().length > 0;

  const filteredItems = useMemo(() => {
    const base = filterSessionCenterItems(model.items, {
      statusFilter: state.statusFilter,
      sourceFilter: state.sourceFilter,
      query: state.searchQuery,
      onlyBotId: state.onlyCurrentBot ? model.selectedBotId : null,
      includeArchived: false,
    });
    return applyStickyReadRetention({
      filteredItems: base,
      allItemsById: model.itemsById,
      retainedIds: retainedSet,
      statusFilter: state.statusFilter,
    });
  }, [
    model.items,
    model.itemsById,
    model.selectedBotId,
    retainedSet,
    state.onlyCurrentBot,
    state.searchQuery,
    state.sourceFilter,
    state.statusFilter,
  ]);

  const recentSections = useMemo(
    () =>
      buildRecentSessionCenterSections(filteredItems, {
        readLimit: SESSION_CENTER_RECENT_READ_PREVIEW_LIMIT,
        maxReadLimit: SESSION_CENTER_RECENT_READ_MAX_LIMIT,
        expandedRead: state.expandedRead,
      }),
    [filteredItems, state.expandedRead],
  );

  const projectGrouping = useMemo(
    () =>
      groupSessionCenterByProject({
        items: filteredItems,
        projects: model.projects,
        hasActiveFilter: state.statusFilter !== "all" || state.sourceFilter !== "all",
        query: state.searchQuery,
      }),
    [filteredItems, model.projects, state.searchQuery, state.sourceFilter, state.statusFilter],
  );

  const botGrouping = useMemo(
    () =>
      groupSessionCenterByBot({
        items: filteredItems,
        bots: model.bots,
        botLayout: model.botLayout,
        pinnedBotIds: model.pinnedBotIds,
        projects: model.projects,
        hasActiveFilter: state.statusFilter !== "all" || state.sourceFilter !== "all",
        query: state.searchQuery,
      }),
    [
      filteredItems,
      model.botLayout,
      model.bots,
      model.pinnedBotIds,
      model.projects,
      state.searchQuery,
      state.sourceFilter,
      state.statusFilter,
    ],
  );

  const stopResize = useCallback((pointerId?: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (pointerId !== undefined && drag.pointerId !== pointerId) return;
    dragRef.current = null;
    window.removeEventListener("blur", drag.onBlur);
    drag.releaseCursor();
    setResizing(false);
    try {
      if (drag.target.hasPointerCapture(drag.pointerId)) {
        drag.target.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
  }, []);

  // Release any active resize drag if the panel closes or unmounts mid-drag.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up window blur listener and global cursor lock when closing or unmounting
  useEffect(() => {
    if (!state.open) {
      stopResize();
    }
    return () => {
      stopResize();
    };
  }, [state.open, stopResize]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stopResize();
      const target = event.currentTarget;
      const pointerId = event.pointerId;
      const onBlur = () => stopResize(pointerId);
      window.addEventListener("blur", onBlur);
      const releaseCursor = lockResizeCursor("col-resize");
      dragRef.current = {
        pointerId,
        startX: event.clientX,
        startWidth: state.width,
        target,
        releaseCursor,
        onBlur,
      };
      setResizing(true);
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // Synthetic events may lack pointer capture support.
      }
    },
    [state.width, stopResize],
  );

  const handleResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setSessionCenterWidth(drag.startWidth + (event.clientX - drag.startX));
  }, []);

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      stopResize(event.pointerId);
    },
    [stopResize],
  );

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Home") {
        event.preventDefault();
        setSessionCenterWidth(DEFAULT_SESSION_CENTER_WIDTH);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSessionCenterWidth(state.width + 16);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSessionCenterWidth(state.width - 16);
      }
    },
    [state.width],
  );

  if (!state.open) {
    return null;
  }

  const isOverlayMode = isMobile || viewportWidth < 260 + state.width + 460;
  const openAllSessions = useCallback(
    (preset?: BotvisAllSessionsPreset) => {
      if (isOverlayMode || !state.pinned) {
        closeSessionCenter();
      }
      openBotvisAllSessionsPage(preset);
    },
    [isOverlayMode, state.pinned],
  );
  const activeBotName = model.selectedBotId
    ? (model.bots.find((b) => b.id === model.selectedBotId)?.name ?? null)
    : null;
  const expandedProjectSet = new Set(state.expandedProjectKeys);
  const expandedBotSet = new Set(state.expandedBotIds);

  const renderProjectRow = (
    project: SessionCenterProjectEntry,
    projectItems: ReadonlyArray<SessionCenterItem>,
    options?: {
      readonly isDuplicateTitle?: boolean;
      readonly ownerBotId?: string | null;
      readonly totalProjectSessionCount?: number;
      readonly compactPath?: boolean;
    },
  ) => {
    const bucketKey = `${options?.ownerBotId ?? "all"}:${project.projectKey}`;
    const expanded =
      hasActiveFilter ||
      expandedProjectSet.has(project.projectKey) ||
      projectItems.some((item) => item.isCurrent);
    const capped = capSessionCenterBucketItems(projectItems, {
      expanded: expandedBucketKeys.has(bucketKey),
    });
    const showAllLink =
      capped.hiddenCount > 0 ||
      (options?.ownerBotId != null &&
        (options.totalProjectSessionCount ?? 0) > projectItems.length);
    const allCountForLink =
      options?.ownerBotId != null
        ? Math.max(projectItems.length, options.totalProjectSessionCount ?? 0)
        : projectItems.length;
    const sublabelParts: string[] = [];
    if (options?.isDuplicateTitle) {
      if (project.environmentLabel) sublabelParts.push(project.environmentLabel);
      if (project.path) sublabelParts.push(compressBreadcrumbPath(project.path, 3));
    } else if (options?.compactPath && project.path) {
      sublabelParts.push(compressBreadcrumbPath(project.path, 2));
    }
    const sublabel = sublabelParts.join(" · ");

    return (
      <div key={bucketKey} data-session-center-project={project.projectKey} className="rounded-lg">
        <div className="group/sc-proj flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-sidebar-row-hover">
          <button
            type="button"
            onClick={() => toggleSessionCenterProjectExpanded(project.projectKey)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            )}
            {project.rawEnvironmentProject ? (
              <ProjectFavicon project={project.rawEnvironmentProject} className="size-4 shrink-0" />
            ) : (
              <FolderIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            )}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1">
                <span className="truncate text-[12.5px] font-medium text-sidebar-foreground">
                  {project.name}
                </span>
                {project.offline ? (
                  <WifiOffIcon
                    aria-label={t("Environment offline", "环境离线")}
                    className="size-3 shrink-0 text-amber-500"
                  />
                ) : null}
              </span>
              {sublabel ? (
                <span className="block truncate text-[10px] text-sidebar-muted-foreground">
                  {sublabel}
                </span>
              ) : null}
            </span>
            {projectItems.length > 0 ? (
              <span className="shrink-0 font-mono text-[10px] text-sidebar-muted-foreground tabular-nums">
                {projectItems.length}
              </span>
            ) : null}
          </button>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t(
                    `New project session in ${project.name}`,
                    `在 ${project.name} 新建项目会话`,
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    void model.newProjectSession(project);
                  }}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="top">
              {t(`New project session in ${project.name}`, `在 ${project.name} 新建项目会话`)}
            </TooltipPopup>
          </Tooltip>

          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={t(`More actions for ${project.name}`, `${project.name} 更多操作`)}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </button>
              }
            />
            <MenuPopup side="bottom" align="end">
              {options?.ownerBotId ? (
                <MenuItem onClick={() => model.letBotHandleProject(options.ownerBotId!, project)}>
                  <MessagesSquareIcon className="size-3.5" />
                  <span>{t("Let this Bot handle project", "让这个 Bot 处理该项目")}</span>
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => void model.newProjectSession(project)}>
                <PlusIcon className="size-3.5" />
                <span>{t("New project session", "新建项目会话")}</span>
              </MenuItem>
              <MenuItem onClick={() => model.openProjectSettings(project)}>
                <SettingsIcon className="size-3.5" />
                <span>{t("Project settings", "项目设置")}</span>
              </MenuItem>
              <MenuItem onClick={() => void handleCopyPath(project.path)}>
                <CopyIcon className="size-3.5" />
                <span>{t("Copy path", "复制路径")}</span>
              </MenuItem>
              <MenuItem onClick={model.manageProjects}>
                <FolderCogIcon className="size-3.5" />
                <span>{t("Manage projects", "管理项目")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>

        {expanded ? (
          <div className="ml-3.5 space-y-0.5 border-l border-sidebar-border/60 pl-2">
            {projectItems.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-sidebar-muted-foreground">
                {t("No matching sessions yet", "暂无匹配会话")}
              </div>
            ) : (
              capped.visibleItems.map((item) => (
                <SessionRowItem
                  identityFor={model.identityFor}
                  key={item.id}
                  item={item}
                  locale={locale}
                  t={t}
                  compact
                  onSelect={(target) => void model.selectItem(target)}
                />
              ))
            )}
            {capped.canExpandMoreInPlace ? (
              <button
                type="button"
                onClick={() => toggleBucketExpanded(bucketKey)}
                className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                <span>
                  {t(
                    `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                    `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                  )}
                </span>
              </button>
            ) : null}
            {showAllLink ? (
              <button
                type="button"
                onClick={() =>
                  openAllSessions({
                    projectKey: project.projectKey,
                    ...(options?.ownerBotId &&
                    (options.totalProjectSessionCount ?? 0) <= projectItems.length
                      ? { botId: options.ownerBotId }
                      : {}),
                  })
                }
                className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
              >
                <span>
                  {t(
                    `View all ${allCountForLink} sessions in this project`,
                    `查看该项目全部 ${allCountForLink} 条会话`,
                  )}
                </span>
                <ArrowUpRightIcon className="size-3 shrink-0" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderBotBucket = (
    bucket: SessionCenterBotBucket<(typeof model.bots)[number], SessionCenterProjectEntry>,
  ) => {
    const expanded =
      hasActiveFilter ||
      expandedBotSet.has(bucket.botId) ||
      bucket.directItems.some((item) => item.isCurrent) ||
      bucket.crossProjectItems.some((item) => item.isCurrent) ||
      bucket.scopedProjects.some((p) => p.items.some((item) => item.isCurrent));

    return (
      <div key={bucket.botId} className="rounded-lg">
        <div className="flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-sidebar-row-hover">
          <button
            type="button"
            onClick={() => toggleSessionCenterBotExpanded(bucket.botId)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            )}
            <BotvisBotAvatar
              botId={bucket.botId}
              avatar={bucket.bot.avatar}
              state="idle"
              size={20}
              decorative
              storeApp={isStoreInstalledAiApp(bucket.bot)}
            />
            <span className="truncate text-[12.5px] font-semibold text-sidebar-foreground">
              {bucket.bot.name}
            </span>
            {bucket.totalMatchedCount > 0 ? (
              <span className="ml-auto shrink-0 font-mono text-[10px] text-sidebar-muted-foreground tabular-nums">
                {bucket.totalMatchedCount}
              </span>
            ) : null}
          </button>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={t(
                    `New Bot session with ${bucket.bot.name}`,
                    `在 ${bucket.bot.name} 新建 Bot 会话`,
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    model.newBotSession(bucket.botId);
                  }}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <PlusIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="top">
              {t(`New Bot session with ${bucket.bot.name}`, `在 ${bucket.bot.name} 新建 Bot 会话`)}
            </TooltipPopup>
          </Tooltip>
        </div>

        {expanded ? (
          <div className="ml-3.5 space-y-1 border-l border-sidebar-border/60 pl-2">
            {bucket.directItems.length > 0
              ? (() => {
                  const directKey = `bot-direct:${bucket.botId}`;
                  const cappedDirect = capSessionCenterBucketItems(bucket.directItems, {
                    expanded: expandedBucketKeys.has(directKey),
                  });
                  return (
                    <div className="space-y-0.5">
                      <div className="px-2 pt-0.5 text-[10px] font-medium text-sidebar-muted-foreground">
                        {t("Direct sessions", "直接会话")}
                      </div>
                      {cappedDirect.visibleItems.map((item) => (
                        <SessionRowItem
                          identityFor={model.identityFor}
                          key={item.id}
                          item={item}
                          locale={locale}
                          t={t}
                          compact
                          onSelect={(target) => void model.selectItem(target)}
                        />
                      ))}
                      {cappedDirect.canExpandMoreInPlace ? (
                        <button
                          type="button"
                          onClick={() => toggleBucketExpanded(directKey)}
                          className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                        >
                          <span>
                            {t(
                              `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                              `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                            )}
                          </span>
                        </button>
                      ) : null}
                      {cappedDirect.hiddenCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => openAllSessions({ botId: bucket.botId })}
                          className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                        >
                          <span>
                            {t(
                              `View all ${cappedDirect.totalCount} sessions`,
                              `查看全部 ${cappedDirect.totalCount} 条会话`,
                            )}
                          </span>
                          <ArrowUpRightIcon className="size-3 shrink-0" />
                        </button>
                      ) : null}
                    </div>
                  );
                })()
              : null}

            {bucket.crossProjectItems.length > 0
              ? (() => {
                  const crossKey = `bot-cross:${bucket.botId}`;
                  const cappedCross = capSessionCenterBucketItems(bucket.crossProjectItems, {
                    expanded: expandedBucketKeys.has(crossKey),
                  });
                  return (
                    <div className="space-y-0.5">
                      <div className="px-2 pt-0.5 text-[10px] font-medium text-sidebar-muted-foreground">
                        {t("Cross-project", "跨项目")}
                      </div>
                      {cappedCross.visibleItems.map((item) => (
                        <SessionRowItem
                          identityFor={model.identityFor}
                          key={item.id}
                          item={item}
                          locale={locale}
                          t={t}
                          compact
                          onSelect={(target) => void model.selectItem(target)}
                        />
                      ))}
                      {cappedCross.canExpandMoreInPlace ? (
                        <button
                          type="button"
                          onClick={() => toggleBucketExpanded(crossKey)}
                          className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                        >
                          <span>
                            {t(
                              `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                              `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                            )}
                          </span>
                        </button>
                      ) : null}
                      {cappedCross.hiddenCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => openAllSessions({ botId: bucket.botId })}
                          className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                        >
                          <span>
                            {t(
                              `View all ${cappedCross.totalCount} sessions`,
                              `查看全部 ${cappedCross.totalCount} 条会话`,
                            )}
                          </span>
                          <ArrowUpRightIcon className="size-3 shrink-0" />
                        </button>
                      ) : null}
                    </div>
                  );
                })()
              : null}

            {bucket.scopedProjects.map((scoped) =>
              renderProjectRow(scoped.project, scoped.items, {
                isDuplicateTitle: scoped.isDuplicateTitle,
                ownerBotId: bucket.botId,
                totalProjectSessionCount: scoped.totalProjectSessionCount,
                compactPath: true,
              }),
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const renderBotGroupNode = (
    node: SessionCenterBotGroupNode<(typeof model.bots)[number], SessionCenterProjectEntry>,
  ) => (
    <div key={node.group.id} className="space-y-1">
      <div className="flex items-center justify-between px-2 pt-1.5 text-[11px] font-semibold text-sidebar-muted-foreground">
        <span className="truncate">{node.group.name}</span>
        {node.totalMatchedCount > 0 ? (
          <span className="font-mono text-[10px] tabular-nums">{node.totalMatchedCount}</span>
        ) : null}
      </div>
      <div className={cn("space-y-1", node.depth === 1 && "pl-1")}>
        {node.bots.map(renderBotBucket)}
        {node.children.map(renderBotGroupNode)}
      </div>
    </div>
  );

  const renderRecentGroup = (
    key: string,
    title: string,
    dotClassName: string,
    groupItems: ReadonlyArray<SessionCenterItem>,
    extraFooter?: React.ReactNode,
    countLabel?: string,
  ) => {
    if (groupItems.length === 0) return null;
    const grouped = groupActiveTasksWithParents(groupItems, model.parentTaskMetaById);
    return (
      <section key={key} className="space-y-1">
        <div className="flex items-center gap-1.5 px-2 pt-1 text-[11px] font-semibold text-sidebar-muted-foreground">
          <span aria-hidden="true" className={cn("size-1.5 rounded-full", dotClassName)} />
          <span>{title}</span>
          <span className="font-mono text-[10px] tabular-nums opacity-75">
            {countLabel ?? groupItems.length}
          </span>
        </div>
        <div className="space-y-0.5">
          {grouped.map((entry) => {
            if (entry.kind === "item") {
              return (
                <SessionRowItem
                  identityFor={model.identityFor}
                  key={entry.item.id}
                  item={entry.item}
                  locale={locale}
                  t={t}
                  onSelect={(target) => void model.selectItem(target)}
                />
              );
            }
            const summaryParts: string[] = [];
            if (entry.runningCount > 0) {
              summaryParts.push(t(`Running ${entry.runningCount}`, `运行 ${entry.runningCount}`));
            }
            if (entry.attentionCount > 0) {
              summaryParts.push(
                t(`Pending ${entry.attentionCount}`, `待处理 ${entry.attentionCount}`),
              );
            }
            if (entry.waitingCount > 0) {
              summaryParts.push(t(`Queued ${entry.waitingCount}`, `排队 ${entry.waitingCount}`));
            }
            return (
              <div
                key={`parent:${entry.parentTaskId}`}
                className="space-y-0.5 rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/30 p-1.5"
              >
                <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
                  <span className="truncate font-semibold text-sidebar-foreground">
                    {entry.title}
                  </span>
                  <span className="shrink-0 text-[10px] text-sidebar-muted-foreground tabular-nums">
                    {summaryParts.join(" · ")}
                  </span>
                </div>
                {entry.independentParentItem ? (
                  <SessionRowItem
                    identityFor={model.identityFor}
                    item={entry.independentParentItem}
                    locale={locale}
                    t={t}
                    onSelect={(target) => void model.selectItem(target)}
                  />
                ) : null}
                {entry.children.map((child) => (
                  <SessionRowItem
                    identityFor={model.identityFor}
                    key={child.id}
                    item={child}
                    locale={locale}
                    t={t}
                    onSelect={(target) => void model.selectItem(target)}
                  />
                ))}
              </div>
            );
          })}
        </div>
        {extraFooter}
      </section>
    );
  };

  const panelBody = (
    <aside
      data-botvis-session-center-sidebar=""
      data-pinned={state.pinned ? "true" : "false"}
      data-grouping={state.groupingMode}
      data-status-filter={state.statusFilter}
      data-overlay={isOverlayMode ? "true" : "false"}
      aria-label={t("Session Center", "会话中心")}
      style={isOverlayMode ? undefined : { width: `${state.width}px` }}
      className={cn(
        "relative flex h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
        !resizing && "motion-safe:transition-[width,transform] motion-safe:duration-150",
        isOverlayMode && "fixed inset-y-0 left-0 z-40 w-[min(100vw,340px)] shadow-2xl",
      )}
    >
      {/* Header */}
      <div className="flex h-[var(--workspace-topbar-height,48px)] shrink-0 items-center justify-between gap-2 border-b border-sidebar-border/70 px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {isOverlayMode ? (
            <button
              type="button"
              aria-label={t("Back", "返回")}
              onClick={closeSessionCenter}
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <ArrowLeftIcon className="size-4" />
            </button>
          ) : (
            <MessagesSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
          )}
          <span className="truncate text-[13.5px] font-semibold">
            {t("Session Center", "会话中心")}
          </span>
          {model.isOffline ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200">
                    <WifiOffIcon className="size-2.5" />
                    <span>{t("Offline", "离线")}</span>
                  </span>
                }
              />
              <TooltipPopup>
                {model.lastUpdatedAt
                  ? t(
                      `Offline · Updated ${formatLocalizedRelativeTime(model.lastUpdatedAt, locale)}`,
                      `已离线 · 更新于 ${formatLocalizedRelativeTime(model.lastUpdatedAt, locale)}`,
                    )
                  : t("Offline", "已离线")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {model.counts.unreadCount > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-testid="session-center-mark-all-read"
                    aria-label={t(
                      `Mark ${model.counts.unreadCount} unread as read`,
                      `一键已读（${model.counts.unreadCount} 条未读）`,
                    )}
                    onClick={() => void model.markAllUnreadRead()}
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <CheckCheckIcon className="size-3.5" />
                  </button>
                }
              />
              <TooltipPopup side="bottom">
                {t("Mark unread as read", "一键已读（保留待确认项）")}
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-pin"
                  aria-label={
                    state.pinned ? t("Unpin panel", "取消固定") : t("Pin panel", "固定面板")
                  }
                  aria-pressed={state.pinned}
                  onClick={togglePinSessionCenter}
                  className={cn(
                    "inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors",
                    state.pinned
                      ? "bg-primary/12 text-primary"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <PinIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {state.pinned ? t("Unpin panel", "取消固定") : t("Pin panel", "固定面板")}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-testid="session-center-close"
                  aria-label={t("Close Session Center", "关闭会话中心")}
                  onClick={closeSessionCenter}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              }
            />
            <TooltipPopup side="bottom">{t("Close", "关闭")}</TooltipPopup>
          </Tooltip>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="shrink-0 space-y-2 border-b border-sidebar-border/60 px-2.5 py-2">
        <div
          role="tablist"
          aria-label={t("Group sessions by", "会话分组方式")}
          className="grid grid-cols-4 gap-0.5 rounded-lg bg-sidebar-control-surface/80 p-0.5"
        >
          {sessionCenterGroups.map((id) => {
            const active = state.groupingMode === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`session-center-grouping-${id}`}
                onClick={() => setSessionCenterGroupingMode(id)}
                className={cn(
                  "h-7 cursor-pointer rounded-md text-[11.5px] transition-colors",
                  active
                    ? "bg-background font-semibold text-sidebar-foreground shadow-2xs"
                    : "font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground",
                )}
              >
                {labels[id]}
              </button>
            );
          })}
        </div>

        {showFilters ? (
          <>
            {" "}
            {/* Status Filter Pills */}
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  {
                    id: "attention",
                    label: t(
                      `Action ${model.counts.attentionCount}`,
                      `待我处理 ${model.counts.attentionCount}`,
                    ),
                    count: model.counts.attentionCount,
                  },
                  {
                    id: "running",
                    label: t(
                      `Running ${model.counts.runningCount}`,
                      `运行中 ${model.counts.runningCount}`,
                    ),
                    count: model.counts.runningCount,
                  },
                  {
                    id: "unread",
                    label: t(
                      `Unread ${model.counts.unreadCount}`,
                      `未读 ${model.counts.unreadCount}`,
                    ),
                    count: model.counts.unreadCount,
                  },
                ] as const
              ).map((pill) => {
                const active = state.statusFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`session-center-filter-${pill.id}`}
                    onClick={() => setSessionCenterStatusFilter(active ? "all" : pill.id)}
                    className={cn(
                      "cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors",
                      active
                        ? "bg-foreground text-background"
                        : "bg-sidebar-row-hover/70 text-sidebar-muted-foreground hover:text-sidebar-foreground",
                    )}
                  >
                    {pill.label}
                  </button>
                );
              })}
              {state.statusFilter !== "all" ? (
                <button
                  type="button"
                  onClick={() => setSessionCenterStatusFilter("all")}
                  className="cursor-pointer rounded-full px-2 py-0.5 text-[11px] text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                >
                  {t("Clear", "取消筛选")}
                </button>
              ) : null}
              {state.pinned && activeBotName ? (
                <button
                  type="button"
                  aria-pressed={state.onlyCurrentBot}
                  onClick={() => setSessionCenterOnlyCurrentBot(!state.onlyCurrentBot)}
                  className={cn(
                    "cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                    state.onlyCurrentBot
                      ? "bg-primary text-primary-foreground"
                      : "bg-primary/10 text-primary hover:bg-primary/18",
                  )}
                >
                  {t(`Only ${activeBotName}`, `只看 ${activeBotName}`)}
                </button>
              ) : null}
            </div>
            {/* Search Input */}
            <div className="relative">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-sidebar-muted-foreground"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={state.searchQuery}
                onChange={(event) => setSessionCenterSearchQuery(event.target.value)}
                placeholder={t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot")}
                aria-label={t("Search sessions, projects, or Bots", "搜索会话、项目或 Bot")}
                className="h-8 w-full rounded-lg border border-sidebar-border/80 bg-background/70 pr-7 pl-8 text-xs text-foreground placeholder:text-sidebar-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              />
              {state.searchQuery.length > 0 ? (
                <button
                  type="button"
                  aria-label={t("Clear search", "清空搜索")}
                  onClick={() => setSessionCenterSearchQuery("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-sidebar-muted-foreground hover:text-sidebar-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              ) : null}
            </div>
            {/* Source Filter Chips */}
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "all", label: t("All", "全部") },
                  { id: "chat", label: t("Chats", "对话") },
                  { id: "task", label: t("Tasks", "任务") },
                  { id: "schedule", label: t("Schedules", "定时") },
                ] as const
              ).map((source) => {
                const active = state.sourceFilter === source.id;
                return (
                  <button
                    key={source.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`session-center-source-${source.id}`}
                    onClick={() =>
                      setSessionCenterSourceFilter(source.id as SessionCenterSourceFilter)
                    }
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                      active
                        ? "bg-primary/14 text-primary"
                        : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                    )}
                  >
                    {source.label}
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      {showTasks ? (
        <BotvisTasksSidebarSection embedded />
      ) : showProjectList ? (
        <div
          ref={setProjectListTarget}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-session-center-project-list=""
        />
      ) : (
        <>
          <div
            ref={scrollContainerRef}
            onScroll={(event) => setSessionCenterScrollTop(event.currentTarget.scrollTop)}
            className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-2 py-2"
          >
            {state.groupingMode === "recent" ? (
              <>
                {renderRecentGroup(
                  "attention",
                  t("Needs action", "待我处理"),
                  "bg-amber-500",
                  recentSections.attention,
                )}
                {renderRecentGroup(
                  "running",
                  t("Running", "运行中"),
                  "bg-sky-500",
                  recentSections.running,
                )}
                {renderRecentGroup(
                  "unread",
                  t("Unread", "未读"),
                  "bg-emerald-500",
                  recentSections.unread,
                )}
                {renderRecentGroup(
                  "waiting",
                  t("Queued", "排队中"),
                  "bg-muted-foreground",
                  recentSections.waiting,
                )}
                {renderRecentGroup(
                  "read",
                  t("Recently viewed", "最近看过"),
                  "bg-muted-foreground/50",
                  recentSections.recentRead,
                  recentSections.hiddenReadCount > 0 ? (
                    <div className="space-y-0.5 pt-0.5">
                      {recentSections.canExpandMoreInPlace ? (
                        <button
                          type="button"
                          onClick={() => setSessionCenterExpandedRead(true)}
                          className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                        >
                          {t(
                            `Show more (up to ${SESSION_CENTER_RECENT_READ_MAX_LIMIT})`,
                            `展开更多（最多 ${SESSION_CENTER_RECENT_READ_MAX_LIMIT} 条）`,
                          )}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid="session-center-recent-view-all"
                        onClick={() => openAllSessions()}
                        className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                      >
                        <span>
                          {t(
                            `View all ${recentSections.totalReadCount} historical sessions`,
                            `查看全部 ${recentSections.totalReadCount} 条历史会话`,
                          )}
                        </span>
                        <ArrowUpRightIcon className="size-3 shrink-0" />
                      </button>
                    </div>
                  ) : null,
                  recentSections.totalReadCount > recentSections.recentRead.length
                    ? `${recentSections.recentRead.length} / ${recentSections.totalReadCount}`
                    : String(recentSections.recentRead.length),
                )}
                {filteredItems.length === 0 ? (
                  <div className="space-y-2 px-3 py-8 text-center text-xs text-sidebar-muted-foreground">
                    <p>
                      {hasActiveFilter
                        ? t(
                            "No sessions match the current filters.",
                            "没有符合当前筛选条件的会话。",
                          )
                        : t("No active sessions right now.", "当前暂无活跃会话。")}
                    </p>
                    {hasActiveFilter ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSessionCenterStatusFilter("all");
                          setSessionCenterSourceFilter("all");
                          setSessionCenterOnlyCurrentBot(false);
                          setSessionCenterSearchQuery("");
                        }}
                        className="cursor-pointer rounded-md border border-sidebar-border px-2.5 py-1 text-[11px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                      >
                        {t("Clear filters", "清除筛选")}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : state.groupingMode === "project" ? (
              <div className="space-y-1.5">
                {projectGrouping.projectBuckets.map((bucket) =>
                  renderProjectRow(bucket.project, bucket.items, {
                    isDuplicateTitle: bucket.isDuplicateTitle,
                  }),
                )}

                {projectGrouping.crossProjectItems.length > 0
                  ? (() => {
                      const cappedCross = capSessionCenterBucketItems(
                        projectGrouping.crossProjectItems,
                        { expanded: expandedBucketKeys.has("proj-cross") },
                      );
                      return (
                        <div className="space-y-0.5 pt-1">
                          <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                            {t("Cross-project", "跨项目")} ·{" "}
                            {projectGrouping.crossProjectItems.length}
                          </div>
                          {cappedCross.visibleItems.map((item) => (
                            <SessionRowItem
                              identityFor={model.identityFor}
                              key={item.id}
                              item={item}
                              locale={locale}
                              t={t}
                              onSelect={(target) => void model.selectItem(target)}
                            />
                          ))}
                          {cappedCross.canExpandMoreInPlace ? (
                            <button
                              type="button"
                              onClick={() => toggleBucketExpanded("proj-cross")}
                              className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                            >
                              {t(
                                `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                                `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                              )}
                            </button>
                          ) : null}
                          {cappedCross.hiddenCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => openAllSessions()}
                              className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                            >
                              <span>
                                {t(
                                  `View all ${cappedCross.totalCount} sessions`,
                                  `查看全部 ${cappedCross.totalCount} 条会话`,
                                )}
                              </span>
                              <ArrowUpRightIcon className="size-3 shrink-0" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })()
                  : null}

                {projectGrouping.noProjectItems.length > 0
                  ? (() => {
                      const cappedNoProj = capSessionCenterBucketItems(
                        projectGrouping.noProjectItems,
                        { expanded: expandedBucketKeys.has("proj-none") },
                      );
                      return (
                        <div className="space-y-0.5 pt-1">
                          <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                            {t("No project", "无项目")} · {projectGrouping.noProjectItems.length}
                          </div>
                          {cappedNoProj.visibleItems.map((item) => (
                            <SessionRowItem
                              identityFor={model.identityFor}
                              key={item.id}
                              item={item}
                              locale={locale}
                              t={t}
                              onSelect={(target) => void model.selectItem(target)}
                            />
                          ))}
                          {cappedNoProj.canExpandMoreInPlace ? (
                            <button
                              type="button"
                              onClick={() => toggleBucketExpanded("proj-none")}
                              className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                            >
                              {t(
                                `Show more (up to ${SESSION_CENTER_GROUP_MAX_LIMIT})`,
                                `展开更多（最多 ${SESSION_CENTER_GROUP_MAX_LIMIT} 条）`,
                              )}
                            </button>
                          ) : null}
                          {cappedNoProj.hiddenCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => openAllSessions()}
                              className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                            >
                              <span>
                                {t(
                                  `View all ${cappedNoProj.totalCount} sessions`,
                                  `查看全部 ${cappedNoProj.totalCount} 条会话`,
                                )}
                              </span>
                              <ArrowUpRightIcon className="size-3 shrink-0" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })()
                  : null}

                {projectGrouping.emptyProjects.length > 0 ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      data-testid="session-center-toggle-empty-projects"
                      onClick={() => setSessionCenterShowEmptyProjects(!state.showEmptyProjects)}
                      className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      {state.showEmptyProjects ? (
                        <ChevronDownIcon className="size-3.5" />
                      ) : (
                        <ChevronRightIcon className="size-3.5" />
                      )}
                      <span>
                        {t(
                          `Projects without sessions (${projectGrouping.emptyProjects.length})`,
                          `暂无会话的项目（${projectGrouping.emptyProjects.length}）`,
                        )}
                      </span>
                    </button>
                    {state.showEmptyProjects ? (
                      <div className="mt-1 space-y-1">
                        {projectGrouping.emptyProjects.map((project) =>
                          renderProjectRow(project, [], {
                            isDuplicateTitle: projectGrouping.duplicateTitleKeys.has(
                              project.projectKey,
                            ),
                          }),
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-1.5 border-t border-sidebar-border/60 pt-2">
                  <button
                    type="button"
                    onClick={model.addProject}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2 py-1 text-[11px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
                  >
                    <FolderPlusIcon className="size-3" />
                    <span>{t("Add project", "添加项目")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void model.newScratchSession()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2 py-1 text-[11px] font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="size-3" />
                    <span>{t("New without project", "不关联项目新建")}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {botGrouping.pinnedBots.map(renderBotBucket)}
                {botGrouping.groupNodes.map(renderBotGroupNode)}
                {botGrouping.ungroupedBots.map(renderBotBucket)}

                {botGrouping.directProjectGroups.length > 0 ? (
                  <div className="space-y-1 border-t border-sidebar-border/60 pt-2">
                    <div className="px-2 text-[11px] font-semibold text-sidebar-muted-foreground">
                      {t("Direct project sessions", "直接项目会话")}
                    </div>
                    {botGrouping.directProjectGroups.map((group) =>
                      group.project
                        ? renderProjectRow(group.project, group.items, {
                            isDuplicateTitle: group.isDuplicateTitle,
                          })
                        : (() => {
                            const cappedDirectNoProj = capSessionCenterBucketItems(group.items, {
                              expanded: expandedBucketKeys.has("bot-direct-no-proj"),
                            });
                            return (
                              <div key="direct:no-project" className="space-y-0.5">
                                {cappedDirectNoProj.visibleItems.map((item) => (
                                  <SessionRowItem
                                    identityFor={model.identityFor}
                                    key={item.id}
                                    item={item}
                                    locale={locale}
                                    t={t}
                                    onSelect={(target) => void model.selectItem(target)}
                                  />
                                ))}
                                {cappedDirectNoProj.hiddenCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => openAllSessions({ owner: "project" })}
                                    className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium text-primary hover:bg-sidebar-row-hover"
                                  >
                                    <span>
                                      {t(
                                        `View all ${cappedDirectNoProj.totalCount} sessions`,
                                        `查看全部 ${cappedDirectNoProj.totalCount} 条会话`,
                                      )}
                                    </span>
                                    <ArrowUpRightIcon className="size-3 shrink-0" />
                                  </button>
                                ) : null}
                              </div>
                            );
                          })(),
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </>
      )}
      {!showTasks ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-sidebar-border/70 px-2.5 py-2">
          <button
            type="button"
            data-testid="session-center-all-sessions"
            onClick={() => openAllSessions()}
            className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-background/60 px-2.5 py-1.5 text-[11.5px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
          >
            <HistoryIcon className="size-3.5" />
            <span>{t("All Sessions", "所有会话")}</span>
          </button>
          <button
            type="button"
            data-testid="session-center-manage-projects"
            onClick={model.manageProjects}
            className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-background/60 px-2.5 py-1.5 text-[11.5px] font-medium text-sidebar-foreground hover:bg-sidebar-row-hover"
          >
            <FolderCogIcon className="size-3.5" />
            <span>{t("Manage Projects", "管理项目")}</span>
          </button>
        </div>
      ) : null}
      {/* Resize Handle (side-by-side mode only) */}
      {!isOverlayMode ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Resize Session Center width", "拖动调整会话中心宽度")}
          aria-valuemin={MIN_SESSION_CENTER_WIDTH}
          aria-valuemax={MAX_SESSION_CENTER_WIDTH}
          aria-valuenow={state.width}
          tabIndex={0}
          data-session-center-resize=""
          data-resizing={resizing ? "true" : undefined}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
          onLostPointerCapture={handleResizePointerEnd}
          onDoubleClick={() => setSessionCenterWidth(DEFAULT_SESSION_CENTER_WIDTH)}
          onKeyDown={handleResizeKeyDown}
          className="group/sc-resize absolute inset-y-0 -right-1.5 z-30 w-3 cursor-col-resize touch-none select-none outline-none [-webkit-app-region:no-drag]"
        >
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors duration-150",
              resizing
                ? "bg-primary/65"
                : "bg-transparent group-hover/sc-resize:bg-primary/40 group-focus-visible/sc-resize:bg-primary/65",
            )}
          />
        </div>
      ) : null}
    </aside>
  );

  if (isOverlayMode) {
    return (
      <>
        <div
          aria-hidden="true"
          onClick={closeSessionCenter}
          className="fixed inset-0 z-30 bg-black/25"
        />
        {panelBody}
      </>
    );
  }

  return panelBody;
}
