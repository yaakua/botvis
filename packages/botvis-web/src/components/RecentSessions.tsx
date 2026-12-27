import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUpRightIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  HistoryIcon,
  MessagesSquareIcon,
} from "lucide-react";

import { expandCompactSidebar, SidebarCompactTooltip } from "~/adaptiveSidebar/adaptiveSidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { lockResizeCursor } from "~/lib/resizeCursor";
import { cn } from "~/lib/utils";

import { openBotvisAllSessionsPage } from "../context/BotvisContext.tsx";
import { useBotvisText } from "../i18n.ts";
import {
  resolveAllSessionsPinnedStatus,
  resolveRecentSessionRows,
  type AllBotSessionItem,
  type AllBotSessionsModel,
} from "./BotAllSessionsDialog.logic.ts";
import { SessionOwnerAvatar, SessionStatusLabel } from "./BotAllSessionsDialog.tsx";
import {
  BreathingStatusDot,
  SIDEBAR_STATUS_DOT_CLASS,
  SidebarStatusPill,
} from "./StatusBadges.tsx";
import type { BotSidebarStatusSummary } from "./BotvisSidebarSection.logic.ts";
import {
  clampRecentSessionsHeight,
  computeRecentSessionsMaxHeight,
  DEFAULT_RECENT_SESSIONS_FALLBACK_MAX_HEIGHT,
  MIN_RECENT_SESSIONS_HEIGHT,
  readStoredRecentSessionsHeight,
  writeStoredRecentSessionsHeight,
} from "./RecentSessions.logic.ts";

const EXPANDED_KEY = "botvis:recent-sessions-expanded";
const KEYBOARD_RESIZE_STEP_PX = 24;

interface RecentSessionsProps {
  readonly compact: boolean;
  readonly model: AllBotSessionsModel;
  readonly pinnedStatus: BotSidebarStatusSummary;
  readonly onSelect: (item: AllBotSessionItem) => void;
  readonly onMarkAllRead?: (() => void) | undefined;
}

export function RecentSessions({
  compact,
  model,
  pinnedStatus,
  onSelect,
  onMarkAllRead,
}: RecentSessionsProps) {
  const t = useBotvisText();
  const panelId = useId();
  const [expanded, setExpanded] = useState(() => {
    try {
      return window.localStorage.getItem(EXPANDED_KEY) === "true";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    const next = compact || !expanded;
    setExpanded(next);
    try {
      window.localStorage.setItem(EXPANDED_KEY, String(next));
    } catch {
      // The disclosure still works when storage is disabled.
    }
    if (compact) expandCompactSidebar();
  };
  const label = t("Recent Sessions", "最近会话");
  const description = pinnedStatus.fullLabel ? `${label} · ${pinnedStatus.fullLabel}` : label;
  const showMarkAllRead = !compact && model.unreadOnlyCount > 0 && Boolean(onMarkAllRead);
  const unreadBadgeText = model.unreadOnlyCount > 99 ? "99+" : String(model.unreadOnlyCount);
  const rightStatus =
    showMarkAllRead && pinnedStatus.kind === "unread"
      ? resolveAllSessionsPinnedStatus({ ...model, unreadOnlyCount: 0 }, t)
      : pinnedStatus;

  if (compact) {
    return (
      <SidebarCompactTooltip label={description}>
        <button
          type="button"
          aria-label={description}
          aria-expanded={false}
          data-botvis-all-sessions-trigger=""
          data-track="sidebar.botvis.all_sessions"
          data-bot-interactive=""
          data-bot-status={pinnedStatus.kind}
          onClick={toggle}
          className="relative flex h-8 w-full cursor-pointer items-center justify-center rounded-lg border border-sidebar-border/60 bg-sidebar-row-hover/40 text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MessagesSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
          {pinnedStatus.compactLabel && (
            <span aria-hidden="true" className="absolute top-1 right-1 flex items-center">
              {pinnedStatus.kind === "running" ? (
                <BreathingStatusDot
                  className="size-1.5"
                  dotClassName="bg-sky-500"
                  haloClassName="bg-sky-500/45"
                />
              ) : (
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    SIDEBAR_STATUS_DOT_CLASS[pinnedStatus.kind],
                  )}
                />
              )}
            </span>
          )}
        </button>
      </SidebarCompactTooltip>
    );
  }

  return (
    <div className="group/recent-sessions px-2.5 pt-0.5 pb-1">
      <div className="relative flex w-full items-center gap-1.5 rounded-xl border border-sidebar-border/60 bg-sidebar-row-hover/40 px-2.5 py-1.5 text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover has-[[data-botvis-all-sessions-trigger]:focus-visible]:ring-2 has-[[data-botvis-all-sessions-trigger]:focus-visible]:ring-ring">
        <Tooltip disabled={!pinnedStatus.fullLabel}>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={description}
                aria-expanded={expanded}
                aria-controls={expanded ? panelId : undefined}
                data-botvis-all-sessions-trigger=""
                data-track="sidebar.botvis.all_sessions"
                data-bot-interactive=""
                data-bot-status={pinnedStatus.kind}
                onClick={toggle}
                className="flex min-w-0 cursor-pointer items-center gap-2 text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
              >
                <MessagesSquareIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
                <span className="truncate text-[13px] leading-snug font-semibold">{label}</span>
              </button>
            }
          />
          <TooltipPopup side="right">{pinnedStatus.fullLabel}</TooltipPopup>
        </Tooltip>

        {showMarkAllRead && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-bot-interactive=""
                  data-botvis-recent-sessions-mark-all-read=""
                  aria-label={t(
                    `Mark ${model.unreadOnlyCount} unread session${model.unreadOnlyCount === 1 ? "" : "s"} as read`,
                    `一键已读（${model.unreadOnlyCount} 条未读）`,
                  )}
                  onClick={onMarkAllRead}
                  className="relative z-10 mr-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-foreground/10 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/15"
                >
                  <CheckCheckIcon className="size-3.5" aria-hidden="true" />
                  <span
                    aria-hidden="true"
                    data-botvis-recent-sessions-unread-count=""
                    className="pointer-events-none absolute -top-1 -right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] leading-none font-semibold text-white tabular-nums dark:bg-emerald-500"
                  >
                    {unreadBadgeText}
                  </span>
                </button>
              }
            />
            <TooltipPopup side="top">
              {t(
                `Mark ${model.unreadOnlyCount} unread session${model.unreadOnlyCount === 1 ? "" : "s"} as read`,
                `一键已读（清空 ${model.unreadOnlyCount} 条未读）`,
              )}
            </TooltipPopup>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-bot-interactive=""
                data-botvis-recent-sessions-view-history=""
                aria-label={t("View session history", "查看会话历史")}
                onClick={() => openBotvisAllSessionsPage()}
                className={cn(
                  "pointer-events-none relative z-10 -ml-1.5 inline-flex h-5 w-0 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md text-sidebar-muted-foreground opacity-0 transition-[width,margin,opacity,background-color,color] duration-150",
                  "group-hover/recent-sessions:pointer-events-auto group-hover/recent-sessions:ml-0 group-hover/recent-sessions:w-5 group-hover/recent-sessions:overflow-visible group-hover/recent-sessions:opacity-100",
                  "focus-visible:pointer-events-auto focus-visible:ml-0 focus-visible:w-5 focus-visible:overflow-visible focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
                  "[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:ml-0 [@media(hover:none)]:w-5 [@media(hover:none)]:overflow-visible [@media(hover:none)]:opacity-100",
                  "hover:bg-foreground/10 hover:text-sidebar-foreground dark:hover:bg-white/15",
                )}
              >
                <HistoryIcon className="size-3.5 shrink-0" aria-hidden="true" />
              </button>
            }
          />
          <TooltipPopup side="top">{t("View session history", "查看会话历史")}</TooltipPopup>
        </Tooltip>

        <div className="pointer-events-none ml-auto flex min-w-0 shrink-0 items-center gap-2">
          {rightStatus.compactLabel && (
            <SidebarStatusPill
              kind={rightStatus.kind}
              label={rightStatus.compactLabel}
              ariaHidden
              statusAttribute={rightStatus.kind}
            />
          )}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-sidebar-muted-foreground",
              expanded && "rotate-180",
            )}
          />
        </div>
      </div>
      {expanded && <RecentSessionsPanel panelId={panelId} model={model} onSelect={onSelect} />}
    </div>
  );
}

interface ResizeDragState {
  readonly pointerId: number;
  readonly startY: number;
  readonly startHeight: number;
  readonly maxHeight: number;
  readonly releaseCursor: () => void;
  readonly onBlur: () => void;
  currentHeight: number;
  moved: boolean;
}

function RecentSessionsPanel({
  panelId,
  model,
  onSelect,
}: Pick<RecentSessionsProps, "model" | "onSelect"> & {
  readonly panelId: string;
}) {
  const t = useBotvisText();
  const [order, setOrder] = useState<readonly string[]>([]);
  const [pointerInside, setPointerInside] = useState(false);
  const [customHeight, setCustomHeight] = useState<number | null>(() =>
    readStoredRecentSessionsHeight(),
  );
  const [maxListHeight, setMaxListHeight] = useState<number>(
    DEFAULT_RECENT_SESSIONS_FALLBACK_MAX_HEIGHT,
  );
  const [resizing, setResizing] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const listSlotRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<ResizeDragState | null>(null);

  const rows = resolveRecentSessionRows(model, order, { holdNonCurrentRead: pointerInside });
  if (rows.length !== order.length || rows.some((row, index) => row.id !== order[index])) {
    setOrder(rows.map((row) => row.id));
  }
  if (!rows.length && pointerInside) {
    setPointerInside(false);
  }

  const measureMaxHeight = useCallback((): number => {
    const panelEl = panelRef.current;
    const sidebarRoot = panelEl?.closest<HTMLElement>("[data-botvis-sidebar-bots]");
    const sidebarFixed = panelEl?.closest<HTMLElement>("[data-botvis-sidebar-fixed]");
    if (!sidebarRoot || !sidebarFixed) {
      return DEFAULT_RECENT_SESSIONS_FALLBACK_MAX_HEIGHT;
    }
    const listHeight = listSlotRef.current?.getBoundingClientRect().height ?? 0;
    const nonListFixedHeight = Math.max(
      0,
      sidebarFixed.getBoundingClientRect().height - listHeight,
    );
    return computeRecentSessionsMaxHeight({
      sidebarHeight: sidebarRoot.clientHeight,
      nonListFixedHeight,
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes sidebar height budget so resizing Recent Sessions always leaves the Bot list scrollable
  useLayoutEffect(() => {
    const syncMaxHeight = () => {
      const next = measureMaxHeight();
      setMaxListHeight((prev) => (prev === next ? prev : next));
    };
    syncMaxHeight();

    const panelEl = panelRef.current;
    const sidebarRoot = panelEl?.closest<HTMLElement>("[data-botvis-sidebar-bots]");
    const sidebarFixed = panelEl?.closest<HTMLElement>("[data-botvis-sidebar-fixed]");

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && sidebarRoot) {
      observer = new ResizeObserver(syncMaxHeight);
      observer.observe(sidebarRoot);
      if (sidebarFixed) observer.observe(sidebarFixed);
    }
    window.addEventListener("resize", syncMaxHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncMaxHeight);
    };
  }, [measureMaxHeight]);

  const effectiveCustomHeight =
    customHeight !== null ? clampRecentSessionsHeight(customHeight, maxListHeight) : null;

  const finishResize = useCallback((pointerId?: number) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    if (pointerId !== undefined && drag.pointerId !== pointerId) return;
    dragStateRef.current = null;
    window.removeEventListener("blur", drag.onBlur);
    drag.releaseCursor();
    setResizing(false);
    if (drag.moved) {
      writeStoredRecentSessionsHeight(drag.currentHeight);
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases active resize cursor lock and blur listener on unmount
  useEffect(() => {
    return () => {
      finishResize();
    };
  }, [finishResize]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || rows.length === 0) return;
      event.preventDefault();
      finishResize();
      const freshMax = measureMaxHeight();
      setMaxListHeight(freshMax);
      const renderedHeight =
        listSlotRef.current?.getBoundingClientRect().height ??
        effectiveCustomHeight ??
        MIN_RECENT_SESSIONS_HEIGHT;
      const startHeight = clampRecentSessionsHeight(renderedHeight, freshMax);
      const pointerId = event.pointerId;
      const onBlur = () => finishResize(pointerId);
      window.addEventListener("blur", onBlur);
      const releaseCursor = lockResizeCursor("row-resize");
      dragStateRef.current = {
        pointerId,
        startY: event.clientY,
        startHeight,
        maxHeight: freshMax,
        releaseCursor,
        onBlur,
        currentHeight: startHeight,
        moved: false,
      };
      setResizing(true);
      try {
        event.currentTarget.setPointerCapture(pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
    },
    [effectiveCustomHeight, finishResize, measureMaxHeight, rows.length],
  );

  const handleResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(deltaY) < 2) return;
    drag.moved = true;
    const nextHeight = clampRecentSessionsHeight(drag.startHeight + deltaY, drag.maxHeight);
    if (nextHeight !== drag.currentHeight) {
      drag.currentHeight = nextHeight;
      setCustomHeight(nextHeight);
    }
  }, []);

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore release failures when capture was already lost.
        }
      }
      finishResize(event.pointerId);
    },
    [finishResize],
  );

  const resetHeight = useCallback(() => {
    const drag = dragStateRef.current;
    if (drag) {
      dragStateRef.current = null;
      window.removeEventListener("blur", drag.onBlur);
      drag.releaseCursor();
    }
    setResizing(false);
    setCustomHeight(null);
    writeStoredRecentSessionsHeight(null);
  }, []);

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (rows.length === 0) return;
      if (event.key === "Home") {
        event.preventDefault();
        resetHeight();
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const freshMax = measureMaxHeight();
      setMaxListHeight(freshMax);
      const renderedHeight =
        listSlotRef.current?.getBoundingClientRect().height ??
        effectiveCustomHeight ??
        MIN_RECENT_SESSIONS_HEIGHT;
      const delta = event.key === "ArrowDown" ? KEYBOARD_RESIZE_STEP_PX : -KEYBOARD_RESIZE_STEP_PX;
      const base =
        effectiveCustomHeight === null
          ? renderedHeight
          : delta < 0
            ? Math.min(effectiveCustomHeight, renderedHeight)
            : Math.max(effectiveCustomHeight, renderedHeight);
      const next = clampRecentSessionsHeight(base + delta, freshMax);
      setCustomHeight(next);
      writeStoredRecentSessionsHeight(next);
    },
    [effectiveCustomHeight, measureMaxHeight, resetHeight, rows.length],
  );

  return (
    <div id={panelId} ref={panelRef} className="mt-1">
      <div ref={listSlotRef}>
        {!rows.length ? (
          <div className="py-3 text-center">
            <p className="text-xs text-sidebar-muted-foreground">
              {t("No active sessions", "暂无活跃会话")}
            </p>
            <button
              type="button"
              data-bot-interactive=""
              data-botvis-recent-sessions-empty-history=""
              onClick={() => openBotvisAllSessionsPage()}
              className="mt-1 inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <span className="truncate">{t("View session history", "查看会话历史")}</span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div
            data-botvis-recent-sessions-list=""
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") setPointerInside(true);
            }}
            onPointerLeave={() => {
              setPointerInside(false);
            }}
            style={
              effectiveCustomHeight !== null
                ? { maxHeight: `${effectiveCustomHeight}px` }
                : { maxHeight: `min(32dvh, 18rem, ${maxListHeight}px)` }
            }
            className="overflow-y-auto overscroll-contain"
          >
            {rows.map((item) => {
              const title = item.title.trim() || item.ownerName;
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-bot-interactive=""
                        data-session-source={item.sourceKind}
                        aria-current={item.isCurrent ? "page" : undefined}
                        onClick={() => onSelect(item)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          item.isCurrent
                            ? "bg-foreground/[0.09] dark:bg-white/[0.12]"
                            : "hover:bg-sidebar-row-hover",
                        )}
                      >
                        <SessionOwnerAvatar item={item} showStatusDot />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[13px] font-medium text-sidebar-foreground">
                              {title}
                            </span>
                            <SessionStatusLabel item={item} />
                          </span>
                          {title !== item.ownerName && (
                            <span className="block truncate text-[11px] text-sidebar-muted-foreground">
                              {item.ownerName}
                            </span>
                          )}
                        </span>
                      </button>
                    }
                  />
                  <TooltipPopup side="right">{title}</TooltipPopup>
                </Tooltip>
              );
            })}
          </div>
        )}
      </div>

      {rows.length > 0 ? (
        <Tooltip disabled={resizing}>
          <TooltipTrigger
            render={
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label={t("Resize recent sessions height", "拖动调整最近会话高度")}
                aria-valuemin={MIN_RECENT_SESSIONS_HEIGHT}
                aria-valuemax={maxListHeight}
                aria-valuenow={effectiveCustomHeight ?? undefined}
                tabIndex={0}
                data-botvis-recent-sessions-resize=""
                data-resizing={resizing ? "true" : undefined}
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerEnd}
                onPointerCancel={handleResizePointerEnd}
                onLostPointerCapture={handleResizePointerEnd}
                onDoubleClick={resetHeight}
                onKeyDown={handleResizeKeyDown}
                className="group/resize relative -mb-1 flex h-2.5 w-full cursor-row-resize touch-none select-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-px w-full transition-colors",
                    resizing
                      ? "bg-primary/65"
                      : "bg-sidebar-border/60 group-hover/resize:bg-sidebar-foreground/30",
                  )}
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute h-[3px] w-7 rounded-full transition-opacity",
                    resizing
                      ? "bg-primary/80 opacity-100"
                      : "bg-sidebar-foreground/30 opacity-0 group-hover/resize:opacity-100 group-focus-visible/resize:opacity-100",
                  )}
                />
              </div>
            }
          />
          <TooltipPopup side="right">
            {t("Drag to resize · Double-click to reset", "拖动调整高度 · 双击恢复默认")}
          </TooltipPopup>
        </Tooltip>
      ) : (
        <div aria-hidden="true" className="mt-1 border-b border-sidebar-border/60" />
      )}
    </div>
  );
}
