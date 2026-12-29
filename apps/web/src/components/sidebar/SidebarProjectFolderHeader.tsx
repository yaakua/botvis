import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveSessionCenterStatusBreakdownDisplay,
  type SessionCenterStatusBadgeTone,
} from "@t3tools/client-runtime/state/session-center";
import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, SquarePenIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { computeSidebarProjectStatusCounts } from "../../sidebarThreadsFilter/sidebarThreadFilter.logic";
import { useUiStateStore } from "../../uiStateStore";
import { BreathingStatusDot } from "../BreathingStatusDot";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const STATUS_COUNT_PILL_CLASS: Readonly<Record<SessionCenterStatusBadgeTone, string>> = {
  attention: "bg-warning/15 text-warning-foreground",
  running: "bg-info/15 text-info-foreground",
  unread: "bg-success/15 text-success-foreground",
};

const STATUS_COUNT_DOT_CLASS: Readonly<Record<SessionCenterStatusBadgeTone, string>> = {
  attention: "bg-warning",
  running: "bg-info",
  unread: "bg-success",
};

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/**
 * A project folder header in the sidebar. Displays active status counts
 * (attention, running, unread) right next to the New thread button so active
 * work stays visible whether the folder is collapsed or expanded.
 */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  collapsed: boolean;
  active?: boolean;
  highlighted?: boolean;
  allThreads?: readonly EnvironmentThreadShell[];
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const {
    group,
    collapsed,
    active = false,
    highlighted = false,
    allThreads,
    hiddenThreads,
  } = props;
  const isEmphasized = active || highlighted;
  const rowId = sidebarFolderRowId(group.projectKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const statusCounts = computeSidebarProjectStatusCounts(
    allThreads ?? hiddenThreads,
    localLastVisitedAtById,
  );
  const statusBreakdown = resolveSessionCenterStatusBreakdownDisplay(statusCounts);
  const statusSummaryParts: string[] = [];
  if (statusBreakdown) {
    if (statusBreakdown.counts.attentionCount > 0) {
      statusSummaryParts.push(`${gt("Needs me")} ${statusBreakdown.counts.attentionCount}`);
    }
    if (statusBreakdown.counts.runningCount > 0) {
      statusSummaryParts.push(`${gt("Running")} ${statusBreakdown.counts.runningCount}`);
    }
    if (statusBreakdown.counts.unreadCount > 0) {
      statusSummaryParts.push(`${gt("Unread")} ${statusBreakdown.counts.unreadCount}`);
    }
  }
  const statusSummary = statusSummaryParts.length > 0 ? statusSummaryParts.join(" · ") : null;

  return (
    <li
      data-testid="sidebar-project-folder"
      className={cn(
        "group/project-folder relative mt-2.5 flex h-8 list-none items-center gap-0.5 rounded-(--control-radius) pr-1 transition-colors first:mt-0 hover:bg-sidebar-row-hover",
        highlighted &&
          "bg-primary/8 hover:bg-primary/12 dark:bg-primary/14 dark:hover:bg-primary/18",
        !highlighted &&
          active &&
          "bg-primary/[0.05] hover:bg-primary/10 dark:bg-primary/10 dark:hover:bg-primary/15",
      )}
    >
      <Tooltip disabled={!statusSummary}>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-sidebar-row={rowId}
              data-active={active ? "true" : undefined}
              aria-expanded={!collapsed}
              onClick={() => props.onToggle(group)}
              onContextMenu={(event) => {
                event.preventDefault();
                props.onContextMenu(
                  group,
                  { x: event.clientX, y: event.clientY },
                  contextMenuSourceOf(event),
                );
              }}
              className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-(--control-radius) pr-1 pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
                  collapsed && "-rotate-90",
                )}
              />
              <ProjectFavicon project={group} className="size-(--sidebar-icon-size) shrink-0" />
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-sm",
                  isEmphasized
                    ? "font-semibold text-foreground"
                    : "font-normal text-sidebar-foreground/85 group-hover/project-folder:text-sidebar-foreground",
                )}
              >
                {group.displayName}
              </span>
              {statusBreakdown ? (
                <span
                  data-testid="sidebar-project-folder-status-counts"
                  data-badge-tone={statusBreakdown.tone}
                  data-attention={statusBreakdown.counts.attentionCount}
                  data-running={statusBreakdown.counts.runningCount}
                  data-unread={statusBreakdown.counts.unreadCount}
                  className="inline-flex shrink-0 items-center gap-1"
                >
                  {statusBreakdown.segments.map((segment) => (
                    <span
                      key={segment.tone}
                      data-status-tone={segment.tone}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-3xs leading-none font-semibold tabular-nums",
                        STATUS_COUNT_PILL_CLASS[segment.tone],
                      )}
                    >
                      {segment.tone === "running" ? (
                        <BreathingStatusDot className="size-1.5" />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            STATUS_COUNT_DOT_CLASS[segment.tone],
                          )}
                        />
                      )}
                      <span>{segment.text}</span>
                    </span>
                  ))}
                  {statusSummary ? <span className="sr-only">, {statusSummary}</span> : null}
                </span>
              ) : collapsed && hiddenThreads.length > 0 ? (
                <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
                  {hiddenThreads.length}
                </span>
              ) : null}
            </button>
          }
        />
        {statusSummary ? <TooltipPopup side="top">{statusSummary}</TooltipPopup> : null}
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New thread in {project}", { project: group.displayName })}
              className="shrink-0"
              onClick={() => props.onNewThread(group)}
            />
          }
        >
          <SquarePenIcon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>
          <T>
            New thread in <Var>{group.displayName}</Var>
          </T>
        </TooltipPopup>
      </Tooltip>
    </li>
  );
});
