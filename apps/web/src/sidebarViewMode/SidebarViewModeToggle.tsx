import { useGT } from "gt-react";
import { BotIcon, CalendarClockIcon, FolderIcon } from "lucide-react";

import { useSidebarFooterTooltipSide } from "../adaptiveSidebar/adaptiveSidebar";
import { SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { SlidingTabIndicator } from "../components/ui/motion";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import {
  formatSidebarUnreadCount,
  type SidebarViewMode,
  useSidebarViewMode,
  useSidebarViewUnreadCounts,
} from "./sidebarViewMode";

const TAB_BADGE_TONE_CLASS: Record<SidebarViewMode, string> = {
  bots: "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
  projects: "bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  tasks: "bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
};

function TabUnreadBadge({
  category,
  count,
}: {
  readonly category: SidebarViewMode;
  readonly count: number;
}) {
  const label = formatSidebarUnreadCount(count);
  if (!label) return null;
  return (
    <span
      data-testid={`sidebar-view-mode-${category}-badge`}
      data-unread-category={category}
      className={cn(
        "inline-flex h-3.5 min-w-3.5 shrink-0 items-center justify-center rounded-full px-1 font-mono text-3xs leading-none font-semibold tabular-nums",
        TAB_BADGE_TONE_CLASS[category],
      )}
    >
      {label}
    </span>
  );
}

/**
 * Compact Bot / Projects / Tasks view switch in the sidebar footer.
 * In full sidebar width it renders as a 3-way segmented pill; in compact
 * icon-rail mode it collapses into a single cycling icon button.
 */
export function SidebarViewModeToggle() {
  const gt = useGT();
  const [mode, setMode] = useSidebarViewMode();
  const unreadCounts = useSidebarViewUnreadCounts();
  const tooltipSide = useSidebarFooterTooltipSide();
  const isBots = mode === "bots";
  const isProjects = mode === "projects";
  const isTasks = mode === "tasks";
  const compactTotalBadge = formatSidebarUnreadCount(
    unreadCounts.bots + unreadCounts.projects + unreadCounts.tasks,
  );

  const nextMode: SidebarViewMode = isBots ? "projects" : isProjects ? "tasks" : "bots";
  const compactSwitchLabel = isBots
    ? gt("Switch to Projects view")
    : isProjects
      ? gt("Switch to Tasks view")
      : gt("Switch to Bots view");

  return (
    <SidebarMenuItem data-sidebar-view-switcher="" className="min-w-0 flex-1">
      {/* Full sidebar segmented toggle */}
      <div
        data-sidebar-view-switcher-full=""
        role="tablist"
        aria-label={gt("Sidebar view")}
        className="relative isolate flex h-7 w-full items-center gap-0.5 rounded-md border border-sidebar-border/80 bg-sidebar-row-hover/40 p-0.5"
      >
        <SlidingTabIndicator variant="compact" />
        <button
          type="button"
          role="tab"
          aria-selected={isBots}
          data-testid="sidebar-view-mode-bots"
          data-track="sidebar.view_mode.bots"
          onClick={() => setMode("bots")}
          className={cn(
            "relative z-1 inline-flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm px-1 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isBots
              ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <BotIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{gt("Bot", { $context: "sidebar view mode toggle" })}</span>
          <TabUnreadBadge category="bots" count={unreadCounts.bots} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isProjects}
          data-testid="sidebar-view-mode-projects"
          data-track="sidebar.view_mode.projects"
          onClick={() => setMode("projects")}
          className={cn(
            "relative z-1 inline-flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm px-1 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isProjects
              ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <FolderIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{gt("Projects")}</span>
          <TabUnreadBadge category="projects" count={unreadCounts.projects} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isTasks}
          data-testid="sidebar-view-mode-tasks"
          data-track="sidebar.view_mode.tasks"
          onClick={() => setMode("tasks")}
          className={cn(
            "relative z-1 inline-flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm px-1 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isTasks
              ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <CalendarClockIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{gt("Tasks", { $context: "sidebar view mode toggle" })}</span>
          <TabUnreadBadge category="tasks" count={unreadCounts.tasks} />
        </button>
      </div>

      {/* Compact icon-rail toggle */}
      <div data-sidebar-view-switcher-compact="" className="hidden">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton
                aria-label={compactSwitchLabel}
                data-track="sidebar.view_mode.toggle"
                size="icon"
                className="relative"
                onClick={() => setMode(nextMode)}
              >
                {isProjects ? <FolderIcon /> : isTasks ? <CalendarClockIcon /> : <BotIcon />}
                {compactTotalBadge ? (
                  <span
                    data-testid="sidebar-view-mode-compact-badge"
                    className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 font-mono text-4xs leading-none font-semibold text-primary-foreground tabular-nums"
                  >
                    {compactTotalBadge}
                  </span>
                ) : null}
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side={tooltipSide}>{compactSwitchLabel}</TooltipPopup>
        </Tooltip>
      </div>
    </SidebarMenuItem>
  );
}
