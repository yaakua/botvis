import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ListFilterIcon,
  XIcon,
} from "lucide-react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import { observeVisibleAnimation } from "../lib/visibleAnimation";
import {
  resolveAttentionBadgeTone,
  type SidebarThreadFilterCounts,
  type SidebarThreadFilterMode,
  type SidebarThreadSortMode,
} from "./sidebarThreadFilter.logic";

interface SidebarThreadFilterBarProps {
  readonly mode: SidebarThreadFilterMode;
  readonly counts: SidebarThreadFilterCounts;
  readonly onChangeMode: (mode: SidebarThreadFilterMode) => void;
  readonly sortMode?: SidebarThreadSortMode;
  readonly onChangeSortMode?: (mode: SidebarThreadSortMode) => void;
}

export function SidebarThreadFilterBar({
  mode,
  counts,
  onChangeMode,
  sortMode = "recent",
  onChangeSortMode,
}: SidebarThreadFilterBarProps) {
  const gt = useGT();
  const attentionTone = resolveAttentionBadgeTone(counts);
  const attentionDotClass = attentionTone === "success" ? "bg-success" : "bg-warning";
  const attentionActiveClass =
    attentionTone === "success"
      ? "bg-success/15 font-medium text-success-foreground ring-1 ring-inset ring-success/30"
      : "bg-warning/15 font-medium text-warning-foreground ring-1 ring-inset ring-warning/30";
  const options: ReadonlyArray<{
    readonly mode: SidebarThreadFilterMode;
    readonly label: string;
    readonly count?: number;
    readonly dotClass?: string;
  }> = [
    { mode: "focus", label: gt("Focus") },
    {
      mode: "running",
      label: gt("Running"),
      count: counts.running,
      dotClass: "bg-info",
    },
    {
      mode: "attention",
      label: gt("Needs me"),
      count: counts.attention,
      dotClass: attentionDotClass,
    },
    { mode: "all", label: gt("All"), count: counts.total },
  ];
  const sortOptions: ReadonlyArray<{
    readonly mode: SidebarThreadSortMode;
    readonly label: string;
  }> = [
    { mode: "recent", label: gt("Recent") },
    { mode: "status", label: gt("Status") },
    { mode: "created", label: gt("Newest") },
    { mode: "title", label: gt("Name") },
  ];
  const activeOption = options.find((option) => option.mode === mode) ?? options[0]!;
  const activeSortOption =
    sortOptions.find((option) => option.mode === sortMode) ?? sortOptions[0]!;

  return (
    <div
      data-testid="sidebar-thread-filter-bar"
      className="mx-1.5 mt-1 mb-1.5 flex items-center justify-between gap-1"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                data-testid="sidebar-thread-filter-trigger"
                aria-label={gt("Filter threads")}
                className="inline-flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md border border-sidebar-border/80 bg-sidebar-row-hover/40 px-2 text-2xs font-medium text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <ListFilterIcon aria-hidden className="size-3 shrink-0 text-sidebar-muted-foreground" />
            <span className="truncate">{activeOption.label}</span>
            <ChevronDownIcon
              aria-hidden
              className="size-3 shrink-0 text-sidebar-muted-foreground"
            />
          </MenuTrigger>
          <MenuPopup align="start" side="bottom" className="min-w-40">
            {options.map((option) => {
              const selected = option.mode === mode;
              return (
                <MenuItem
                  key={option.mode}
                  data-testid={`sidebar-thread-filter-${option.mode}`}
                  onClick={() => onChangeMode(option.mode)}
                >
                  <span className="flex w-full items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {option.dotClass ? (
                        <span
                          aria-hidden
                          className={cn("size-1.5 shrink-0 rounded-full", option.dotClass)}
                        />
                      ) : (
                        <span aria-hidden className="size-1.5 shrink-0" />
                      )}
                      <span className="truncate">{option.label}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {option.count !== undefined ? (
                        <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                          {option.count}
                        </span>
                      ) : null}
                      {selected ? (
                        <CheckIcon aria-hidden className="size-3 text-foreground" />
                      ) : null}
                    </span>
                  </span>
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>

        {onChangeSortMode ? (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-testid="sidebar-thread-sort-trigger"
                  aria-label={gt("Sort threads")}
                  className="inline-flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-md border border-sidebar-border/80 bg-sidebar-row-hover/40 px-1.5 text-2xs font-medium text-sidebar-foreground transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              <ArrowUpDownIcon
                aria-hidden
                className="size-3 shrink-0 text-sidebar-muted-foreground"
              />
              <span className="truncate">{activeSortOption.label}</span>
              <ChevronDownIcon
                aria-hidden
                className="size-3 shrink-0 text-sidebar-muted-foreground"
              />
            </MenuTrigger>
            <MenuPopup align="start" side="bottom" className="min-w-36">
              {sortOptions.map((option) => {
                const selected = option.mode === sortMode;
                return (
                  <MenuItem
                    key={option.mode}
                    data-testid={`sidebar-thread-sort-${option.mode}`}
                    onClick={() => onChangeSortMode(option.mode)}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="truncate">{option.label}</span>
                      {selected ? (
                        <CheckIcon aria-hidden className="size-3 shrink-0 text-foreground" />
                      ) : null}
                    </span>
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {counts.running > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt("Running")}
                  aria-pressed={mode === "running"}
                  onClick={() => onChangeMode(mode === "running" ? "focus" : "running")}
                  className={cn(
                    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    mode === "running"
                      ? "bg-info/15 font-medium text-info-foreground ring-1 ring-inset ring-info/30"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                />
              }
            >
              <span
                ref={observeVisibleAnimation}
                data-visible-animation=""
                aria-hidden
                className="relative inline-flex size-1.5 shrink-0 items-center justify-center"
              >
                <span
                  data-visible-animation-child=""
                  className="pointer-events-none absolute inset-0 rounded-full bg-info/45 motion-safe:animate-status-breathe-halo"
                />
                <span
                  data-visible-animation-child=""
                  className="relative inline-flex size-full rounded-full bg-info motion-safe:animate-status-breathe-dot"
                />
              </span>
              <span>{counts.running}</span>
            </TooltipTrigger>
            <TooltipPopup side="top">{gt("Running")}</TooltipPopup>
          </Tooltip>
        ) : null}
        {counts.attention > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={gt("Needs me")}
                  aria-pressed={mode === "attention"}
                  onClick={() => onChangeMode(mode === "attention" ? "focus" : "attention")}
                  className={cn(
                    "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    mode === "attention"
                      ? attentionActiveClass
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                />
              }
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", attentionDotClass)}
              />
              <span>{counts.attention}</span>
            </TooltipTrigger>
            <TooltipPopup side="top">{gt("Needs me")}</TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

export function SidebarThreadFilterFooter(props: {
  readonly mode: SidebarThreadFilterMode;
  readonly hiddenCount: number;
  readonly visibleCount: number;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  if (props.mode === "all") return null;

  if (props.visibleCount === 0 && props.hiddenCount > 0) {
    const emptyLabel =
      props.mode === "running"
        ? gt("No running threads")
        : props.mode === "attention"
          ? gt("No threads need your attention")
          : gt("No recent threads");
    return (
      <li className="list-none px-2 py-4 text-center text-xs text-sidebar-muted-foreground">
        <p>{emptyLabel}</p>
        <button
          type="button"
          data-testid="sidebar-thread-filter-show-all"
          onClick={props.onShowAll}
          className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md border border-sidebar-border px-2 py-0.5 text-2xs font-medium text-sidebar-foreground/85 transition-colors hover:bg-sidebar-row-hover"
        >
          {gt("Show all ({count})", { count: props.hiddenCount })}
        </button>
      </li>
    );
  }

  if (props.hiddenCount <= 0) return null;

  return (
    <li className="list-none pt-1">
      <button
        type="button"
        data-testid="sidebar-thread-filter-show-all"
        onClick={props.onShowAll}
        className="flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
      >
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
        <span>{gt("Show all threads (+{count})", { count: props.hiddenCount })}</span>
      </button>
    </li>
  );
}

export function SidebarBatchArchiveBar(props: {
  readonly selectedCount: number;
  readonly archivableCount: number;
  readonly isArchiving: boolean;
  readonly onArchiveSelected: () => void;
  readonly onClearSelection: () => void;
}) {
  const gt = useGT();
  if (props.selectedCount <= 0) return null;

  return (
    <div
      data-testid="sidebar-batch-archive-bar"
      data-thread-selection-safe
      className="mx-1.5 mb-1.5 flex items-center justify-between gap-1 rounded-md border border-sidebar-border bg-background/90 px-1.5 py-1 text-2xs shadow-2xs"
    >
      <span className="shrink-0 font-medium text-sidebar-foreground tabular-nums">
        {gt("{count} selected", { count: props.selectedCount })}
      </span>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={props.isArchiving || props.archivableCount === 0}
          onClick={props.onArchiveSelected}
          data-testid="sidebar-batch-archive-button"
        >
          <ArchiveIcon className="size-3" />
          <T>Archive</T>
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Clear selection")}
          onClick={props.onClearSelection}
          data-testid="sidebar-batch-clear-button"
        >
          <XIcon className="size-3" />
        </Button>
      </div>
    </div>
  );
}
