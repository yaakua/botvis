import { useGT } from "gt-react";
import { BotIcon, FolderIcon } from "lucide-react";

import { useSidebarFooterTooltipSide } from "../adaptiveSidebar/adaptiveSidebar";
import { SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { SlidingTabIndicator } from "../components/ui/motion";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import { useSidebarViewMode } from "./sidebarViewMode";

/**
 * Compact Bot / Projects view switch in the sidebar footer.
 * In full sidebar width it renders as a segmented pill; in compact icon-rail
 * mode it collapses into a single toggle icon button.
 */
export function SidebarViewModeToggle() {
  const gt = useGT();
  const [mode, setMode] = useSidebarViewMode();
  const tooltipSide = useSidebarFooterTooltipSide();
  const isProjects = mode === "projects";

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
          aria-selected={!isProjects}
          data-testid="sidebar-view-mode-bots"
          data-track="sidebar.view_mode.bots"
          onClick={() => setMode("bots")}
          className={cn(
            "relative z-1 inline-flex h-full min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm px-1 text-2xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            !isProjects
              ? "bg-background font-medium text-sidebar-foreground shadow-2xs in-[[data-sliding-indicator-ready]]:bg-transparent in-[[data-sliding-indicator-ready]]:shadow-none"
              : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
          )}
        >
          <BotIcon aria-hidden className="size-3 shrink-0" />
          <span>{gt("Bot", { $context: "sidebar view mode toggle" })}</span>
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
          <span>{gt("Projects")}</span>
        </button>
      </div>

      {/* Compact icon-rail toggle */}
      <div data-sidebar-view-switcher-compact="" className="hidden">
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuButton
                aria-label={isProjects ? gt("Switch to Bots view") : gt("Switch to Projects view")}
                data-track="sidebar.view_mode.toggle"
                size="icon"
                onClick={() => setMode(isProjects ? "bots" : "projects")}
              >
                {isProjects ? <FolderIcon /> : <BotIcon />}
              </SidebarMenuButton>
            }
          />
          <TooltipPopup side={tooltipSide}>
            {isProjects ? gt("Switch to Bots view") : gt("Switch to Projects view")}
          </TooltipPopup>
        </Tooltip>
      </div>
    </SidebarMenuItem>
  );
}
