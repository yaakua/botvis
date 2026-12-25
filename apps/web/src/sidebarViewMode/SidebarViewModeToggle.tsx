import { useGT } from "gt-react";
import { BotIcon, CalendarClockIcon, FolderIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useSidebarCompact, useSidebarFooterTooltipSide } from "../adaptiveSidebar/adaptiveSidebar";
import { useClientSettings } from "../hooks/useSettings";
import { SidebarMenuItem } from "../components/ui/sidebar";
import { SlidingTabIndicator } from "../components/ui/motion";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import {
  getSidebarViewMode,
  setSidebarViewMode,
  type SidebarViewCategoryBadgeCounts,
  type SidebarViewMode,
  useSidebarViewMode,
  useSidebarViewUnreadCounts,
} from "./sidebarViewMode";
import { SidebarViewStatusBadge } from "./SidebarViewStatusBadge";
import { resolveSidebarViewModePlacement } from "./sidebarViewVisibility";

function formatStatusSummary(
  gt: ReturnType<typeof useGT>,
  counts: SidebarViewCategoryBadgeCounts,
): string | null {
  const parts: string[] = [];
  if (counts.pendingApproval > 0) {
    parts.push(
      gt("{count} awaiting approval", {
        count: counts.pendingApproval,
        $context: "sidebar view mode tab status tooltip",
      }),
    );
  }
  if (counts.unread > 0) {
    parts.push(
      gt("{count} completed", {
        count: counts.unread,
        $context: "sidebar view mode tab status tooltip",
      }),
    );
  }
  if (counts.running > 0) {
    parts.push(
      gt("{count} running", {
        count: counts.running,
        $context: "sidebar view mode tab status tooltip",
      }),
    );
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function createSwipeBinder(visibleModes: readonly SidebarViewMode[]) {
  return function bindSwipe(node: HTMLDivElement | null) {
    if (!node) return;
    let last = -Infinity;
    let distance = 0;
    let switched = false;
    function onWheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY))
        return;
      event.preventDefault();
      // Trackpad inertia belongs to the same gesture.
      if (event.timeStamp - last > 160) {
        distance = 0;
        switched = false;
      }
      last = event.timeStamp;
      if (switched) return;
      distance += event.deltaX * (event.deltaMode === 0 ? 1 : 16);
      if (Math.abs(distance) < 32) return;
      switched = true;
      const currentIndex = visibleModes.indexOf(getSidebarViewMode());
      if (currentIndex === -1) {
        const fallback = distance > 0 ? visibleModes[0] : visibleModes[visibleModes.length - 1];
        if (fallback) setSidebarViewMode(fallback);
        return;
      }
      const next = visibleModes[currentIndex + Math.sign(distance)];
      if (next) setSidebarViewMode(next);
    }
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  };
}

function measureTabsNeedCornerBadges(tablist: HTMLDivElement): boolean {
  if (tablist.closest('[data-sidebar-compact="true"]') !== null) {
    return false;
  }
  const tabs = tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  for (const tab of tabs) {
    const badge = tab.querySelector<HTMLElement>("[data-badge-tone]");
    if (!badge) continue;
    const label = tab.querySelector<HTMLElement>("[data-tab-label]");
    const icon = tab.querySelector<SVGElement>("svg");
    if (!label || !icon) continue;
    const tabWidth = tab.clientWidth;
    if (tabWidth <= 0) continue;
    const style = getComputedStyle(tab);
    const paddingX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const gap = parseFloat(style.columnGap) || 4;
    const iconWidth = icon.getBoundingClientRect().width || 14;
    const badgeWidth = Math.max(badge.scrollWidth, badge.getBoundingClientRect().width);
    // Include a small buffer so switching between inline (10px) and corner (9px) never oscillates.
    const requiredInlineWidth = iconWidth + label.scrollWidth + badgeWidth + paddingX + gap * 2 + 4;
    if (requiredInlineWidth > tabWidth) {
      return true;
    }
  }
  return false;
}

export function SidebarViewModeToggle() {
  const gt = useGT();
  const [mode, setMode] = useSidebarViewMode();
  const counts = useSidebarViewUnreadCounts();
  const compact = useSidebarCompact();
  const tooltipSide = useSidebarFooterTooltipSide();
  const viewSwitcherEnabled = useClientSettings((settings) => settings.sidebarViewSwitcherEnabled);
  const hiddenViewModes = useClientSettings((settings) => settings.sidebarHiddenViewModes);
  const { bottomModes, showBottomBar } = resolveSidebarViewModePlacement({
    viewSwitcherEnabled,
    hiddenViewModes,
  });
  const bindSwipe = createSwipeBinder(bottomModes);
  const tablistRef = useRef<HTMLDivElement | null>(null);
  const [useCornerBadges, setUseCornerBadges] = useState(false);

  const labels = {
    bots: gt("Bot", { $context: "sidebar view mode toggle" }),
    projects: gt("Projects"),
    tasks: gt("Tasks", { $context: "sidebar view mode toggle" }),
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures tab label overflow via ResizeObserver/MutationObserver to switch inline vs corner badges
  useLayoutEffect(() => {
    const tablist = tablistRef.current;
    if (!tablist || compact || !showBottomBar) {
      setUseCornerBadges(false);
      return;
    }
    const sync = () => {
      const next = measureTabsNeedCornerBadges(tablist);
      setUseCornerBadges((prev) => (prev === next ? prev : next));
    };
    sync();
    const stopResize = observeResize(tablist, sync);
    const observer = new MutationObserver(sync);
    observer.observe(tablist, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      stopResize();
      observer.disconnect();
    };
  }, [compact, showBottomBar]);

  if (!showBottomBar) return null;

  const icons = { bots: BotIcon, projects: FolderIcon, tasks: CalendarClockIcon };
  const hasSelectedVisibleTab = bottomModes.includes(mode);
  const badgeLayout = !compact && useCornerBadges ? "corner" : "inline";
  return (
    <SidebarMenuItem data-sidebar-view-switcher="" className="min-w-0 w-full">
      <div
        ref={(node) => {
          tablistRef.current = node;
          if (!compact) return bindSwipe(node);
          return undefined;
        }}
        role="tablist"
        aria-label={gt("Sidebar view")}
        aria-orientation={compact ? "vertical" : "horizontal"}
        className="relative isolate flex h-9 w-full items-center gap-0.5 rounded-lg bg-sidebar-control-surface/80 p-0.5 pointer-coarse:h-11"
      >
        <SlidingTabIndicator variant="segmented" />
        {bottomModes.map((category, index) => {
          const Icon = icons[category];
          const selected = mode === category;
          const categoryCounts = counts[category];
          const statusSummary = formatStatusSummary(gt, categoryCounts);
          const tooltipLabel = compact
            ? statusSummary
              ? `${labels[category]} · ${statusSummary}`
              : labels[category]
            : statusSummary;
          const accessibleLabel =
            compact || statusSummary
              ? statusSummary
                ? `${labels[category]}, ${statusSummary}`
                : labels[category]
              : undefined;
          return (
            <Tooltip key={category} disabled={!tooltipLabel}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={accessibleLabel}
                    tabIndex={selected || (!hasSelectedVisibleTab && index === 0) ? 0 : -1}
                    data-testid={`sidebar-view-mode-${category}`}
                    data-track={`sidebar.view_mode.${category}`}
                    onClick={() => setMode(category)}
                    onKeyDown={(event) => {
                      if (event.altKey || event.ctrlKey || event.metaKey) return;
                      const target =
                        event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? bottomModes.length - 1
                            : event.key === (compact ? "ArrowDown" : "ArrowRight")
                              ? (index + 1) % bottomModes.length
                              : event.key === (compact ? "ArrowUp" : "ArrowLeft")
                                ? (index + bottomModes.length - 1) % bottomModes.length
                                : -1;
                      const next = bottomModes[target];
                      if (!next) return;
                      event.preventDefault();
                      const tabs =
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                          '[role="tab"]',
                        );
                      tabs?.[target]?.focus();
                      setMode(next);
                    }}
                    className={cn(
                      "relative z-1 inline-flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      "h-full flex-1 px-1",
                      selected
                        ? "bg-background font-semibold text-sidebar-foreground shadow-2xs dark:bg-input/72 in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
                        : "font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover/60 hover:text-sidebar-foreground",
                    )}
                  >
                    <Icon
                      aria-hidden
                      className={cn(
                        "size-3.5 shrink-0",
                        selected
                          ? "text-sidebar-foreground/85"
                          : "text-sidebar-muted-foreground/75",
                      )}
                    />
                    <span
                      data-tab-label=""
                      className="truncate in-[[data-sidebar-compact=true]]:sr-only"
                    >
                      {labels[category]}
                    </span>
                    <SidebarViewStatusBadge
                      category={category}
                      counts={categoryCounts}
                      layout={badgeLayout}
                    />
                  </button>
                }
              />
              {tooltipLabel ? <TooltipPopup side={tooltipSide}>{tooltipLabel}</TooltipPopup> : null}
            </Tooltip>
          );
        })}
      </div>
    </SidebarMenuItem>
  );
}
