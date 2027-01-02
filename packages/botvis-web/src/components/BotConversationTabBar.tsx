import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  CalendarClockIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  HistoryIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import type { Conversation } from "@botvis/contracts";

import { Button } from "~/components/ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { observeResize } from "~/lib/observeResize";
import { readLocalApi } from "~/localApi";

import {
  isScheduleChildConversationId,
  resolveConversationActivityMs,
  sortConversationsByLatestActivity,
} from "../hubSelection.ts";
import { useBotvisText } from "../i18n.ts";
import type { BotSidebarStatusKind } from "./BotvisSidebarSection.logic.ts";
import { isActiveConversationStatus } from "./botLiveStatus.logic.ts";
import { BotvisBotAvatar } from "./BotvisBotAvatar.tsx";
import { BreathingStatusDot } from "./StatusBadges.tsx";
import {
  buildConversationTabContextMenuItems,
  closeConversationShortcutLabel,
  computeConversationMenuBadgeCount,
  computeTabStripOverflow,
  countViewportOverflowTabs,
  isConversationTabBatchCloseActionable,
  MAX_MEASURED_IDLE_TABS,
  partitionHiddenConversationsForMenu,
  resolveConversationTabBatchClose,
  resolveHorizontalWheelDelta,
  selectAutoHiddenTabIds,
  sortTabsForConversationMenu,
  type ConversationTabCloseCandidate,
  type MeasuredTabCandidate,
  type TabStripOverflowState,
} from "./BotConversationTabBar.logic.ts";

function ConversationTabStatusDot({
  status,
  label,
}: {
  readonly status: Exclude<BotSidebarStatusKind, "idle">;
  readonly label: string;
}) {
  if (status === "running") {
    return (
      <span
        aria-label={label}
        className="relative inline-flex size-3 shrink-0 items-center justify-center"
      >
        <BreathingStatusDot
          className="size-2"
          dotClassName="bg-sky-500"
          haloClassName="bg-sky-500/45"
        />
      </span>
    );
  }
  if (status === "waiting") {
    return (
      <span
        aria-label={label}
        className="relative inline-flex size-3 shrink-0 items-center justify-center"
      >
        <span className="relative inline-flex size-2 rounded-full bg-muted-foreground" />
      </span>
    );
  }
  const dotClass = status === "attention" ? "bg-amber-500" : "bg-emerald-500";
  return (
    <span aria-label={label} className="inline-flex size-3 shrink-0 items-center justify-center">
      <span className={`inline-flex size-2 rounded-full ${dotClass}`} />
    </span>
  );
}

interface TabStripLayoutOverflow extends TabStripOverflowState {
  readonly scrolledOutTabCount: number;
}

const INITIAL_OVERFLOW: TabStripLayoutOverflow = {
  canScrollLeft: false,
  canScrollRight: false,
  isOverflowing: false,
  scrolledOutTabCount: 0,
};

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function areStringSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function parseCreatedMs(createdAt: string): number {
  const parsed = Date.parse(createdAt);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

interface BotConversationTabBarProps {
  readonly bot?: { readonly id: string; readonly avatar?: string | null | undefined };
  readonly onOpenWindow?: (conversationId: string | null) => void;
  readonly sessionStrip?: ReactNode;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly hiddenConversations?: ReadonlyArray<Conversation> | undefined;
  readonly latestActivityAtByConversationId?: ReadonlyMap<string, string> | undefined;
  readonly archivedConversationCount?: number | undefined;
  readonly selectedConversationId: string | null;
  readonly isDraftConversation: boolean;
  readonly conversationStatusById: ReadonlyMap<string, BotSidebarStatusKind>;
  readonly onSelectConversation: (conversationId: string) => void;
  readonly onCloseConversation: (conversationId: string) => void;
  readonly onCloseConversations?:
    | ((input: {
        readonly conversationIds: ReadonlyArray<string>;
        readonly closeDraft?: boolean | undefined;
        readonly preferredFallbackId?: string | null | undefined;
      }) => void)
    | undefined;
  readonly onArchiveConversation?: ((conversationId: string) => void) | undefined;
  readonly onClearReadConversations?:
    | ((conversationIds: ReadonlyArray<string>) => void)
    | undefined;
  readonly onOpenHistory?: (() => void) | undefined;
  readonly onOpenNewChat: () => void;
  readonly onCloseNewChat: () => void;
}

export function BotConversationTabBar({
  bot,
  onOpenWindow,
  sessionStrip,
  conversations,
  hiddenConversations = [],
  latestActivityAtByConversationId,
  archivedConversationCount = 0,
  selectedConversationId,
  isDraftConversation,
  conversationStatusById,
  onSelectConversation,
  onCloseConversation,
  onCloseConversations,
  onArchiveConversation,
  onClearReadConversations,
  onOpenHistory,
  onOpenNewChat,
  onCloseNewChat,
}: BotConversationTabBarProps) {
  const gt = useGT();
  const t = useBotvisText();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const measureMenuRef = useRef<HTMLSpanElement | null>(null);
  const measureCompactMenuRef = useRef<HTMLSpanElement | null>(null);
  const newChatRef = useRef<HTMLButtonElement | null>(null);
  const availableRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const tablistRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState<TabStripLayoutOverflow>(INITIAL_OVERFLOW);
  const [autoHiddenIds, setAutoHiddenIds] = useState<ReadonlySet<string>>(EMPTY_STRING_SET);

  const resolveStatusLabel = (convStatus: BotSidebarStatusKind): string | null =>
    convStatus === "running"
      ? t("Session running", "会话处理中")
      : convStatus === "waiting"
        ? t("Session waiting", "会话等待中")
        : convStatus === "attention"
          ? t("Needs attention", "待处理")
          : convStatus === "unread"
            ? t("New completed reply", "有新的已完成结果")
            : null;

  const renderIcon = (botId: string | null, child: boolean, status: BotSidebarStatusKind) => {
    const label = resolveStatusLabel(status);
    return (
      <span className="relative inline-flex size-4 shrink-0">
        <BotvisBotAvatar
          botId={bot?.id ?? botId ?? ""}
          avatar={bot?.avatar}
          size={16}
          state="idle"
          decorative
        />
        {status !== "idle" && label ? (
          <span className="absolute -right-1 -bottom-1 flex">
            <ConversationTabStatusDot status={status} label={label} />
          </span>
        ) : child ? (
          <CalendarClockIcon className="absolute -right-1 -bottom-1 size-3 rounded-sm bg-background text-foreground" />
        ) : null}
      </span>
    );
  };

  const allTabs = conversations.map((conv) => {
    const child = isScheduleChildConversationId(conv.id);
    const status = conversationStatusById.get(conv.id) ?? "idle";
    const active = !isDraftConversation && conv.id === selectedConversationId;
    const canClose = !isActiveConversationStatus(status);
    return {
      id: conv.id,
      title: conv.title,
      active,
      status,
      isDraft: false,
      priority: active || status !== "idle",
      activityMs: resolveConversationActivityMs(conv, latestActivityAtByConversationId),
      createdMs: parseCreatedMs(conv.createdAt),
      icon: renderIcon(conv.botId, child, status),
      select: () => onSelectConversation(conv.id),
      close: canClose ? () => onCloseConversation(conv.id) : undefined,
      closeLabel: gt("Close tab {title}", { title: conv.title }),
    };
  });
  if (isDraftConversation) {
    allTabs.push({
      id: "__draft__",
      title: gt("New Chat"),
      active: true,
      status: "idle" as const,
      isDraft: true,
      priority: true,
      activityMs: Number.POSITIVE_INFINITY,
      createdMs: Number.POSITIVE_INFINITY,
      icon: renderIcon(bot?.id ?? conversations[0]?.botId ?? "", false, "idle"),
      select: onOpenNewChat,
      close: selectedConversationId ? onCloseNewChat : undefined,
      closeLabel: gt("Close new chat tab"),
    });
  }

  // Bound the offscreen measurement mirror for Bots with huge unclosed histories.
  const nonPriorityTabs = allTabs
    .map((tab, index) => ({ tab, index }))
    .filter(({ tab }) => !tab.priority);
  const cappedIdleIds: ReadonlySet<string> =
    nonPriorityTabs.length <= MAX_MEASURED_IDLE_TABS
      ? EMPTY_STRING_SET
      : (() => {
          const ranked = [...nonPriorityTabs].sort((a, b) => {
            if (a.tab.activityMs !== b.tab.activityMs) return b.tab.activityMs - a.tab.activityMs;
            if (a.tab.createdMs !== b.tab.createdMs) return b.tab.createdMs - a.tab.createdMs;
            return b.index - a.index;
          });
          const capped = new Set<string>();
          for (let index = MAX_MEASURED_IDLE_TABS; index < ranked.length; index += 1) {
            capped.add(ranked[index]!.tab.id);
          }
          return capped;
        })();
  const measuredTabs =
    cappedIdleIds.size === 0 ? allTabs : allTabs.filter((tab) => !cappedIdleIds.has(tab.id));

  const hasBaseHistoryEntries =
    hiddenConversations.length > 0 || archivedConversationCount > 0 || cappedIdleIds.size > 0;

  const basePriorityHiddenCount = hiddenConversations.filter(
    (conv) => (conversationStatusById.get(conv.id) ?? "idle") !== "idle",
  ).length;

  const syncTabFit = useCallback(() => {
    const root = rootRef.current;
    const measure = measureRef.current;
    const newChat = newChatRef.current;
    if (!root || !measure || !newChat) return;

    const containerWidth = Math.floor(root.getBoundingClientRect().width);
    const newChatButtonWidth = Math.ceil(newChat.getBoundingClientRect().width);
    const menuTriggerWidth = measureMenuRef.current
      ? Math.ceil(measureMenuRef.current.getBoundingClientRect().width)
      : 0;
    const compactMenuTriggerWidth = measureCompactMenuRef.current
      ? Math.ceil(measureCompactMenuRef.current.getBoundingClientRect().width)
      : menuTriggerWidth;
    const baseHistoryMenuTriggerWidth =
      basePriorityHiddenCount > 0 ? menuTriggerWidth : compactMenuTriggerWidth;

    const widthById = new Map<string, number>();
    for (const node of measure.querySelectorAll<HTMLElement>("[data-measure-tab-id]")) {
      const id = node.dataset.measureTabId;
      if (!id) continue;
      widthById.set(id, Math.ceil(node.getBoundingClientRect().width));
    }

    const candidates: MeasuredTabCandidate[] = measuredTabs.map((tab) => ({
      id: tab.id,
      priority: tab.priority,
      width: widthById.get(tab.id) ?? 0,
      activityMs: tab.activityMs,
      createdMs: tab.createdMs,
    }));

    const nextHidden = selectAutoHiddenTabIds({
      candidates,
      containerWidth,
      newChatButtonWidth,
      menuTriggerWidth,
      baseHistoryMenuTriggerWidth,
      hasBaseHistoryEntries,
    });
    for (const id of cappedIdleIds) {
      nextHidden.add(id);
    }

    setAutoHiddenIds((prev) => (areStringSetsEqual(prev, nextHidden) ? prev : nextHidden));
  }, [basePriorityHiddenCount, cappedIdleIds, hasBaseHistoryEntries, measuredTabs]);

  const effectiveAutoHiddenIds: ReadonlySet<string> =
    autoHiddenIds.size === 0 && cappedIdleIds.size === 0
      ? EMPTY_STRING_SET
      : (() => {
          const next = new Set<string>();
          for (const tab of allTabs) {
            if (tab.priority) continue;
            if (cappedIdleIds.has(tab.id) || autoHiddenIds.has(tab.id)) {
              next.add(tab.id);
            }
          }
          return next;
        })();

  const tabs =
    effectiveAutoHiddenIds.size === 0
      ? allTabs
      : allTabs.filter((tab) => !effectiveAutoHiddenIds.has(tab.id));
  const menuTabs = sortTabsForConversationMenu(tabs);

  const effectiveHiddenConversations =
    effectiveAutoHiddenIds.size === 0
      ? hiddenConversations
      : (() => {
          const autoHiddenConversations = conversations.filter((conv) =>
            effectiveAutoHiddenIds.has(conv.id),
          );
          if (autoHiddenConversations.length === 0) {
            return hiddenConversations;
          }
          return sortConversationsByLatestActivity(
            [...autoHiddenConversations, ...hiddenConversations],
            latestActivityAtByConversationId,
          );
        })();

  const partitionedHidden = partitionHiddenConversationsForMenu({
    hiddenConversations: effectiveHiddenConversations,
    conversationStatusById,
    latestActivityAtByConversationId,
  });

  const hiddenEntries = partitionedHidden.visibleHidden.map((conv) => {
    const child = isScheduleChildConversationId(conv.id);
    const status = conversationStatusById.get(conv.id) ?? "idle";
    const canArchive = Boolean(onArchiveConversation) && !isActiveConversationStatus(status);
    return {
      id: conv.id,
      title: conv.title,
      status,
      icon: renderIcon(conv.botId, child, status),
      select: () => onSelectConversation(conv.id),
      archive: canArchive ? () => onArchiveConversation?.(conv.id) : undefined,
    };
  });

  const hasHistoryEntries =
    effectiveHiddenConversations.length > 0 || archivedConversationCount > 0;

  const syncOverflow = useCallback(() => {
    const el = viewportRef.current;
    const available = availableRef.current;
    const list = tablistRef.current;
    if (!el || !available || !list) return;
    const next = computeTabStripOverflow({
      scrollLeft: el.scrollLeft,
      scrollWidth: list.offsetWidth,
      availableWidth: hasHistoryEntries ? el.clientWidth : available.clientWidth,
      clientWidth: el.clientWidth,
    });
    const scrolledOutTabCount = next.isOverflowing
      ? countViewportOverflowTabs({
          tabBounds: Array.from(
            list.querySelectorAll<HTMLElement>("[data-conv-tab-item]"),
            (node) => ({
              left: node.offsetLeft,
              right: node.offsetLeft + node.offsetWidth,
            }),
          ),
          scrollLeft: el.scrollLeft,
          clientWidth: el.clientWidth,
        })
      : 0;
    setOverflow((prev) =>
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight &&
      prev.isOverflowing === next.isOverflowing &&
      prev.scrolledOutTabCount === scrolledOutTabCount
        ? prev
        : { ...next, scrolledOutTabCount },
    );
  }, [hasHistoryEntries]);

  const revealActiveTab = useCallback(() => {
    const viewport = viewportRef.current;
    const active = tablistRef.current?.querySelector<HTMLElement>('[data-conv-tab="active"]');
    if (!viewport || !active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < viewport.scrollLeft || active.offsetWidth > viewport.clientWidth) {
      viewport.scrollLeft = left;
    } else if (right > viewport.scrollLeft + viewport.clientWidth) {
      viewport.scrollLeft = right - viewport.clientWidth;
    }
  }, []);

  const menuMeasureBadgeCount = computeConversationMenuBadgeCount({
    autoHiddenTabCount: Math.max(1, allTabs.length),
    priorityHiddenCount: basePriorityHiddenCount,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure candidate tab widths before paint to auto-hide read tabs only on overflow
  useLayoutEffect(() => {
    syncTabFit();
  }, [syncTabFit]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the selected tab visible when navigation or visible tabs change
  useLayoutEffect(() => {
    if (isDraftConversation || selectedConversationId) revealActiveTab();
    syncOverflow();
  }, [selectedConversationId, isDraftConversation, revealActiveTab, syncOverflow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe container and tab widths and handle non-passive wheel input
  useLayoutEffect(() => {
    const root = rootRef.current;
    const measure = measureRef.current;
    const newChat = newChatRef.current;
    const el = viewportRef.current;
    const available = availableRef.current;
    const list = tablistRef.current;
    if (!root || !measure || !newChat || !el || !available || !list) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      const delta = resolveHorizontalWheelDelta(event);
      if (delta === null) return;
      event.preventDefault();
      el.scrollLeft += delta;
    };

    // The menu changes the viewport width. Defer layout writes past ResizeObserver delivery.
    let frame = 0;
    const stopResize = observeResize([root, measure, newChat, available, el, list], () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        syncTabFit();
        revealActiveTab();
        syncOverflow();
      });
    });
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      stopResize();
      el.removeEventListener("wheel", handleWheel);
    };
  }, [revealActiveTab, syncOverflow, syncTabFit]);

  const showConversationMenu = Boolean(sessionStrip) || overflow.isOverflowing || hasHistoryEntries;
  const menuBadgeCount = computeConversationMenuBadgeCount({
    autoHiddenTabCount: effectiveAutoHiddenIds.size,
    overflowTabCount: overflow.scrolledOutTabCount,
    priorityHiddenCount: partitionedHidden.priorityHiddenCount,
  });
  const historyTotalOverflow = partitionedHidden.overflowHiddenCount + archivedConversationCount;
  const hasHiddenUnread = partitionedHidden.priorityHiddenCount > 0;
  const closeShortcutHint = closeConversationShortcutLabel(
    typeof navigator === "undefined" ? "" : navigator.platform,
  );

  const toCloseCandidate = (tab: (typeof allTabs)[number]): ConversationTabCloseCandidate => ({
    id: tab.id,
    isDraft: tab.isDraft,
    canClose: Boolean(tab.close),
  });

  const handleTabContextMenu = async (
    event: ReactMouseEvent<HTMLElement>,
    tab: (typeof tabs)[number],
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const localApi = readLocalApi();
    if (!localApi) return;

    const allCloseCandidates = allTabs.map(toCloseCandidate);
    const visibleCloseCandidates = tabs.map(toCloseCandidate);
    const items = buildConversationTabContextMenuItems({
      targetTabId: tab.id,
      targetActive: tab.active,
      allTabs: allCloseCandidates,
      visibleTabs: visibleCloseCandidates,
      closeShortcutHint,
      t,
    });

    const action = await localApi.contextMenu.show(
      onOpenWindow
        ? [{ id: "open-window" as const, label: gt("Open in new window") }, ...items]
        : items,
      { x: event.clientX, y: event.clientY },
      "mouse",
    );
    if (!action) return;
    if (action === "open-window") {
      onOpenWindow?.(tab.isDraft ? null : tab.id);
      return;
    }

    const plan = resolveConversationTabBatchClose({
      action,
      targetTabId: tab.id,
      allTabs: allCloseCandidates,
      visibleTabs: visibleCloseCandidates,
    });
    if (!isConversationTabBatchCloseActionable(plan)) return;

    if (onCloseConversations) {
      onCloseConversations(plan);
      return;
    }

    for (const convId of plan.conversationIds) {
      onCloseConversation(convId);
    }
    if (plan.closeDraft) {
      onCloseNewChat();
    }
  };

  const handleTabAuxClick = (event: ReactMouseEvent<HTMLElement>, tab: (typeof tabs)[number]) => {
    if (event.button !== 1 || !tab.close) return;
    event.preventDefault();
    event.stopPropagation();
    tab.close();
  };

  return (
    <div ref={rootRef} className="relative flex min-w-0 flex-1 items-center gap-1">
      <div
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute inset-0 -z-10 overflow-hidden"
      >
        <div ref={measureRef} className="flex h-0 w-max items-center gap-1">
          {measuredTabs.map((tab) => (
            <div
              key={tab.id}
              data-measure-tab-id={tab.id}
              className={`inline-flex h-7 max-w-[12.5rem] shrink-0 items-center rounded-md border border-transparent text-xs pointer-coarse:min-h-9 ${
                tab.active || tab.status === "unread" ? "font-medium" : ""
              }`}
            >
              <span
                className={`inline-flex min-w-0 items-center gap-1.5 py-1 pl-2.5 ${
                  tab.close ? "pr-1" : "pr-2.5"
                }`}
              >
                <span className="size-4 shrink-0" />
                <span className="truncate">{tab.title}</span>
              </span>
              {tab.close ? (
                <span className="mr-1 inline-flex size-4 shrink-0 pointer-coarse:size-7" />
              ) : null}
            </div>
          ))}
          <span
            ref={measureMenuRef}
            className="inline-flex h-7 shrink-0 items-center gap-1 border border-transparent px-1.5 text-xs font-medium"
          >
            <span className="size-3.5 shrink-0" />
            <span className="tabular-nums">{menuMeasureBadgeCount}</span>
            {basePriorityHiddenCount > 0 ? (
              <span className="inline-flex size-1.5 shrink-0 rounded-full" />
            ) : null}
          </span>
          <span
            ref={measureCompactMenuRef}
            className="inline-flex h-7 shrink-0 items-center gap-1 border border-transparent px-1.5 text-xs font-medium"
          >
            <span className="size-3.5 shrink-0" />
          </span>
        </div>
      </div>

      {sessionStrip}
      <div ref={availableRef} className="flex min-w-0 items-center gap-1">
        <div hidden={Boolean(sessionStrip)} className="relative min-w-0">
          <div
            ref={viewportRef}
            onScroll={syncOverflow}
            className={`${overflow.isOverflowing ? "overflow-x-auto" : "overflow-x-hidden"} overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [-webkit-app-region:no-drag]`}
          >
            <div
              ref={tablistRef}
              role="tablist"
              aria-label={gt("Bot conversations")}
              className="relative flex w-max items-center gap-1"
            >
              {tabs.map((tab) => (
                <div
                  key={tab.id}
                  data-conv-tab-item=""
                  data-conversation-status={tab.status}
                  data-conv-tab={tab.active ? "active" : undefined}
                  onContextMenu={(event) => void handleTabContextMenu(event, tab)}
                  onAuxClick={(event) => handleTabAuxClick(event, tab)}
                  className={`relative inline-flex h-7 max-w-[12.5rem] shrink-0 items-center rounded-md border text-xs transition-colors pointer-coarse:min-h-9 ${
                    tab.active
                      ? "border-border/80 bg-accent font-medium text-foreground after:pointer-events-none after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                      : tab.status === "unread"
                        ? "border-transparent bg-muted/45 font-medium text-foreground/90 hover:border-border/60 hover:bg-accent/70 hover:text-foreground"
                        : "border-transparent bg-muted/35 text-muted-foreground hover:border-border/60 hover:bg-accent/60 hover:text-foreground"
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab.active}
                    onClick={tab.select}
                    className={`inline-flex h-full min-w-0 items-center gap-1.5 py-1 pl-2.5 ${tab.close ? "pr-1" : "pr-2.5"}`}
                  >
                    {tab.icon}
                    <span className="truncate">{tab.title}</span>
                  </button>
                  {tab.close ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={tab.closeLabel}
                            onClick={tab.close}
                            className="mr-1 inline-flex size-4 shrink-0 pointer-coarse:size-7 items-center justify-center rounded-sm text-muted-foreground opacity-70 transition-opacity hover:bg-background/70 hover:text-foreground hover:opacity-100"
                          >
                            <XIcon className="size-2.5" />
                          </button>
                        }
                      />
                      <TooltipPopup side="bottom">
                        {tab.active ? `${tab.closeLabel} (${closeShortcutHint})` : tab.closeLabel}
                      </TooltipPopup>
                    </Tooltip>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
          {overflow.canScrollLeft ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-linear-to-r from-background to-transparent"
            />
          ) : null}
          {overflow.canScrollRight ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-10 w-4 bg-linear-to-l from-background to-transparent"
            />
          ) : null}
        </div>

        {showConversationMenu ? (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="h-7 px-1.5 sm:h-7 [-webkit-app-region:no-drag]"
                  aria-label={t("All conversation tabs", "全部会话标签")}
                >
                  <ChevronDownIcon className="size-3.5" />
                  {menuBadgeCount > 0 ? (
                    <span className="tabular-nums">{menuBadgeCount}</span>
                  ) : null}
                  {hasHiddenUnread ? (
                    <span
                      aria-hidden="true"
                      className="inline-flex size-1.5 shrink-0 rounded-full bg-emerald-500"
                    />
                  ) : null}
                </Button>
              }
            />
            <PopoverPopup align="end" padding="none" width="sm">
              <div className="max-h-72 overflow-y-auto p-1">
                {menuTabs.map((tab) => (
                  <div
                    key={tab.id}
                    className={`flex items-center gap-1 rounded-md text-xs transition-colors ${
                      tab.active
                        ? "bg-accent font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                    }`}
                  >
                    <PopoverClose
                      onClick={() => {
                        tab.select();
                        if (tab.active) revealActiveTab();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 pr-1 text-left"
                    >
                      {tab.icon}
                      <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                      {tab.active ? <CheckIcon className="size-3 shrink-0" /> : null}
                    </PopoverClose>
                    {tab.close ? (
                      <button
                        type="button"
                        aria-label={tab.closeLabel}
                        onClick={tab.close}
                        className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-60 transition-opacity hover:bg-background/70 hover:text-foreground hover:opacity-100"
                      >
                        <XIcon className="size-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
                {hiddenEntries.length > 0 ? (
                  <div className="mt-1 border-t border-border/60 pt-1">
                    <div className="flex items-center justify-between gap-2 px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
                      <span>{t("Recent hidden & scheduled", "最近定时与隐藏会话")}</span>
                      <div className="flex items-center gap-1.5">
                        {onClearReadConversations &&
                        partitionedHidden.clearableIdleIds.length > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              onClearReadConversations(partitionedHidden.clearableIdleIds)
                            }
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                            aria-label={t(
                              "Archive all read idle conversations",
                              "一键归档所有已读空闲会话",
                            )}
                          >
                            <CheckCheckIcon className="size-3" />
                            <span>{t("Clear read", "清理已读")}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {hiddenEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className={`group flex items-center gap-1 rounded-md text-xs transition-colors ${
                          entry.status === "unread"
                            ? "font-medium text-foreground/90 hover:bg-accent/60 hover:text-foreground"
                            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                        }`}
                      >
                        <PopoverClose
                          onClick={entry.select}
                          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 pr-1 text-left"
                        >
                          {entry.icon}
                          <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                        </PopoverClose>
                        {entry.archive ? (
                          <button
                            type="button"
                            aria-label={t("Archive conversation", "归档会话")}
                            onClick={entry.archive}
                            className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-background/70 hover:text-foreground group-hover:opacity-80 hover:opacity-100 focus-visible:opacity-100"
                          >
                            <ArchiveIcon className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                {onOpenHistory && hasHistoryEntries ? (
                  <div className="mt-1 border-t border-border/60 pt-1">
                    <PopoverClose
                      onClick={onOpenHistory}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <HistoryIcon className="size-3 shrink-0 opacity-80" />
                        <span>{t("View all history", "查看全部历史会话")}</span>
                      </span>
                      {historyTotalOverflow > 0 ? (
                        <span className="font-mono text-[10.5px] tabular-nums opacity-75">
                          +{historyTotalOverflow}
                        </span>
                      ) : null}
                    </PopoverClose>
                  </div>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
      </div>

      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={newChatRef}
              size="icon-sm"
              variant="outline"
              className="h-7 w-8 shrink-0 rounded-md border-primary/30 bg-primary/10 text-primary shadow-xs [--control-icon-color:currentColor] [-webkit-app-region:no-drag] sm:h-7 sm:w-8 [:hover,[data-pressed]]:border-primary/50 [:hover,[data-pressed]]:bg-primary/18 [:hover,[data-pressed]]:text-primary dark:border-primary/35 dark:bg-primary/15 dark:[:hover,[data-pressed]]:border-primary/55 dark:[:hover,[data-pressed]]:bg-primary/25"
              aria-label={gt("New Chat")}
              onClick={onOpenNewChat}
            >
              <PlusIcon className="size-4" strokeWidth={2.25} />
            </Button>
          }
        />
        <TooltipPopup side="bottom">{gt("New Chat")}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
