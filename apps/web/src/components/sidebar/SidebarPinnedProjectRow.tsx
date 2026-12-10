import type { ContextMenuSource } from "@t3tools/contracts";
import { PinIcon, PinOffIcon, SquarePenIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { SIDEBAR_LIST_ROW_SPACING } from "../../sidebarMetrics/sidebarMetrics";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { SIDEBAR_LIST_ROW, SIDEBAR_LIST_ROW_REST } from "../../sidebarThreadRow/sidebarListRow";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const SidebarPinnedProjectRow = memo(function SidebarPinnedProjectRow(props: {
  readonly project: SidebarProjectSnapshot;
  readonly active?: boolean;
  readonly highlighted?: boolean;
  readonly canUnpin?: boolean;
  readonly onSelect: (project: SidebarProjectSnapshot) => void;
  readonly onNewThread: (project: SidebarProjectSnapshot) => void;
  readonly onUnpin: (project: SidebarProjectSnapshot) => void;
  readonly onContextMenu: (
    project: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { project, active = false, highlighted = false } = props;
  const isEmphasized = active || highlighted;
  return (
    <li
      data-testid="sidebar-pinned-project"
      className={cn("group/pinned-project relative list-none", SIDEBAR_LIST_ROW_SPACING)}
    >
      <button
        type="button"
        data-active={active ? "true" : undefined}
        onClick={() => props.onSelect(project)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            project,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          SIDEBAR_LIST_ROW,
          highlighted
            ? "bg-primary/8 text-sidebar-foreground hover:bg-primary/12 dark:bg-primary/14 dark:hover:bg-primary/18"
            : active
              ? "bg-primary/[0.05] text-sidebar-foreground hover:bg-primary/10 dark:bg-primary/10 dark:hover:bg-primary/15"
              : SIDEBAR_LIST_ROW_REST,
        )}
      >
        <ProjectFavicon project={project} className="size-(--sidebar-icon-size) shrink-0" />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            isEmphasized
              ? "font-semibold text-foreground"
              : "font-normal text-sidebar-foreground/85 group-hover/pinned-project:text-sidebar-foreground",
            isEmphasized && (props.canUnpin ? "pr-10" : "pr-4"),
          )}
        >
          {project.displayName}
        </span>
        <PinIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground/60 transition-opacity group-hover/pinned-project:opacity-0 group-focus-within/pinned-project:opacity-0 pointer-coarse:opacity-0",
            isEmphasized && "opacity-0",
          )}
        />
      </button>
      <span
        className={cn(
          "absolute inset-y-0 right-1.5 flex items-center gap-0.5 focus-within:opacity-100 group-hover/pinned-project:opacity-100 pointer-coarse:opacity-100",
          isEmphasized ? "opacity-100" : "opacity-0",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("New thread in {project}", { project: project.displayName })}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onNewThread(project);
                }}
              />
            }
          >
            <SquarePenIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>
            <T>
              New thread in <Var>{project.displayName}</Var>
            </T>
          </TooltipPopup>
        </Tooltip>
        {props.canUnpin ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Unpin project")}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onUnpin(project);
                  }}
                />
              }
            >
              <PinOffIcon aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>{gt("Unpin project")}</TooltipPopup>
          </Tooltip>
        ) : null}
      </span>
    </li>
  );
});
