import type { ContextMenuSource } from "@t3tools/contracts";
import { SquarePenIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const SidebarProjectSearchResultRow = memo(function SidebarProjectSearchResultRow(props: {
  readonly project: SidebarProjectSnapshot;
  readonly threadCount: number;
  readonly isHighlighted: boolean;
  readonly resultId: string;
  readonly onHighlight: () => void;
  readonly onSelect: () => void;
  readonly onNewThread: (project: SidebarProjectSnapshot) => void;
  readonly onContextMenu: (
    project: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { project } = props;
  return (
    <li
      role="none"
      data-testid="sidebar-project-search-result"
      className="group/project-search-row relative list-none"
    >
      <button
        id={props.resultId}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={props.isHighlighted}
        onMouseMove={props.onHighlight}
        onPointerDown={(event) => {
          event.preventDefault();
        }}
        onClick={props.onSelect}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            project,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
          props.isHighlighted
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <ProjectFavicon project={project} className="size-4 shrink-0" />
        <span
          className={cn(
            "min-w-0 flex-1 truncate font-medium text-foreground",
            props.isHighlighted && props.threadCount === 0 && "pr-6",
          )}
        >
          {project.displayName}
        </span>
        {props.threadCount > 0 ? (
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums text-muted-foreground/60 group-hover/project-search-row:invisible group-focus-within/project-search-row:invisible pointer-coarse:invisible",
              props.isHighlighted && "invisible",
            )}
          >
            {props.threadCount}
          </span>
        ) : null}
      </button>
      <span
        className={cn(
          "absolute inset-y-0 right-1.5 flex items-center focus-within:opacity-100 group-hover/project-search-row:opacity-100 pointer-coarse:opacity-100",
          props.isHighlighted ? "opacity-100" : "opacity-0",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("New thread in {project}", { project: project.displayName })}
                onPointerDown={(event) => {
                  event.preventDefault();
                }}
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
      </span>
    </li>
  );
});
