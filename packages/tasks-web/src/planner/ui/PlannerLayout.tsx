import { useGT } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useSidebar } from "../../../../../apps/web/src/components/ui/sidebar.tsx";
import { lockResizeCursor } from "../../../../../apps/web/src/lib/resizeCursor.ts";
import { cn } from "../../../../../apps/web/src/lib/utils.ts";
import { LIST_HEADER_WIDTH, MIN_LIST_WIDTH, MIN_WEEK_WIDTH } from "../logic/plannerWidth.ts";
import { snapStackedWeek, type StackedWeek } from "../logic/stackedWeek.ts";

/**
 * The height of the week with its header, which fold away together; the list
 * header keeps its row (about the title bar's height).
 */
const STACKED_HEIGHTS: Record<StackedWeek, string> = {
  hidden: "0px",
  split: "calc(var(--workspace-topbar-height) + (100% - var(--workspace-topbar-height)) * 0.4)",
  full: "calc(100% - var(--workspace-topbar-height))",
};

/**
 * Wande's ResizableLayout. `wide` (the planner's own width, `plannerIsWide`):
 * the list on the left at a width the person drags (kept per device) and the
 * week on the right, which the list header can hide; the two column headers
 * form one row, the page's title bar, and the week pane's `border-l` divides
 * both. Otherwise: the week header on top as the title bar, then the week,
 * a bar that snaps the week to hidden, split or full, then the list header
 * and the list.
 */
export function PlannerLayout(props: {
  /** null where a panel entry shows the list without a header. */
  readonly listHeader: ReactNode | null;
  readonly list: ReactNode;
  /** Over the list pane, such as the headerless list's floating buttons. */
  readonly listOverlay?: ReactNode;
  readonly weekHeader: ReactNode;
  readonly week: ReactNode;
  readonly listWidth: number;
  readonly onListWidthChange: (width: number) => void;
  readonly weekHidden: boolean;
  readonly wide: boolean;
  /** The headers are the page's title bar row, not a right-panel surface's plain row. */
  readonly titleBar: boolean;
}) {
  const gt = useGT();
  const { wide } = props;
  // With the sidebar collapsed the page's list header starts after the sidebar
  // toggle (and the macOS traffic lights), so the column grows to keep its controls.
  const clearsSidebar = useSidebar().state === "collapsed" && props.titleBar;
  const container = useRef<HTMLDivElement>(null);
  const listHeaderRow = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [stacked, setStacked] = useState<StackedWeek>("split");
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases active splitter drag listeners and global cursor lock on unmount
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  if (wide)
    return (
      <div ref={container} className="absolute inset-0 flex min-h-0">
        <div
          className={cn("relative flex min-h-0 flex-col", props.weekHidden ? "flex-1" : "shrink-0")}
          style={
            props.weekHidden
              ? undefined
              : {
                  width: dragWidth ?? props.listWidth,
                  minWidth: clearsSidebar
                    ? `max(${MIN_LIST_WIDTH}px, calc(var(--workspace-titlebar-content-left) + var(--workspace-gutter-end) + ${LIST_HEADER_WIDTH}px))`
                    : MIN_LIST_WIDTH,
                  maxWidth: `calc(100% - ${MIN_WEEK_WIDTH}px)`,
                }
          }
        >
          {props.listHeader}
          <div className="relative min-h-0 flex-1">{props.list}</div>
          {props.listOverlay}
          {props.weekHidden ? null : (
            <div
              className="group/planner-split absolute top-0 -right-1.5 z-20 h-full w-3 cursor-col-resize touch-none select-none [-webkit-app-region:no-drag]"
              role="separator"
              aria-orientation="vertical"
              aria-label={gt("Resize the task list")}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                activeDragCleanupRef.current?.();
                const target = event.currentTarget;
                const pointerId = event.pointerId;
                try {
                  target.setPointerCapture(pointerId);
                } catch {}
                const startX = event.clientX;
                const total = container.current?.clientWidth ?? 1200;
                const clamp = (value: number) =>
                  Math.max(MIN_LIST_WIDTH, Math.min(total - MIN_WEEK_WIDTH, value));
                const startWidth = clamp(target.parentElement?.clientWidth ?? props.listWidth);
                let width = startWidth;
                const releaseCursor = lockResizeCursor("col-resize");
                target.setAttribute("data-resizing", "true");
                let ended = false;
                const move = (moveEvent: PointerEvent) => {
                  if (moveEvent.pointerId !== pointerId) return;
                  width = clamp(startWidth + moveEvent.clientX - startX);
                  setDragWidth(width);
                };
                const cleanup = (commit: boolean) => {
                  if (ended) return;
                  ended = true;
                  activeDragCleanupRef.current = null;
                  target.removeEventListener("pointermove", move);
                  target.removeEventListener("pointerup", up);
                  target.removeEventListener("pointercancel", cancel);
                  target.removeEventListener("lostpointercapture", cancel);
                  window.removeEventListener("blur", onBlur);
                  target.removeAttribute("data-resizing");
                  releaseCursor();
                  try {
                    if (target.hasPointerCapture(pointerId)) {
                      target.releasePointerCapture(pointerId);
                    }
                  } catch {}
                  setDragWidth(null);
                  if (commit) props.onListWidthChange(width);
                };
                const up = (endEvent: PointerEvent) => {
                  if (endEvent.pointerId !== pointerId) return;
                  cleanup(true);
                };
                const cancel = () => cleanup(true);
                const onBlur = () => cleanup(true);
                activeDragCleanupRef.current = () => cleanup(false);
                target.addEventListener("pointermove", move);
                target.addEventListener("pointerup", up);
                target.addEventListener("pointercancel", cancel);
                target.addEventListener("lostpointercapture", cancel);
                window.addEventListener("blur", onBlur);
              }}
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover/planner-split:bg-primary/40 group-active/planner-split:bg-primary/65 group-data-[resizing=true]/planner-split:bg-primary/65"
              />
            </div>
          )}
        </div>
        {props.weekHidden ? null : (
          // `min-w-0`: day columns scroll inside the week instead of widening the planner.
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l">
            {props.weekHeader}
            <div className="relative min-h-0 flex-1">{props.week}</div>
          </div>
        )}
      </div>
    );

  const weekGone = stacked === "hidden" && dragHeight === null;
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col overflow-hidden">
      <div ref={container} className="relative flex min-h-0 flex-1 flex-col">
        <div
          className="relative flex min-h-0 shrink-0 flex-col overflow-hidden"
          style={{ height: dragHeight ?? STACKED_HEIGHTS[stacked] }}
        >
          <div className="shrink-0">{props.weekHeader}</div>
          <div className="relative min-h-0 flex-1">{props.week}</div>
        </div>
        <div className="relative z-10 flex h-0 justify-center">
          <div
            className={cn(
              "h-5 w-12 cursor-row-resize touch-none select-none rounded-full border bg-background shadow-sm transition-colors hover:border-primary/45",
              weekGone ? "mt-1" : "-mt-2.5",
            )}
            role="separator"
            aria-orientation="horizontal"
            aria-label={gt("Resize the week")}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              activeDragCleanupRef.current?.();
              const target = event.currentTarget;
              const pointerId = event.pointerId;
              try {
                target.setPointerCapture(pointerId);
              } catch {}
              const top = container.current?.getBoundingClientRect().top ?? 0;
              const listHeader = listHeaderRow.current?.clientHeight ?? 0;
              const room = (container.current?.clientHeight ?? 1) - listHeader;
              let height = 0;
              const releaseCursor = lockResizeCursor("row-resize");
              let ended = false;
              const move = (moveEvent: PointerEvent) => {
                if (moveEvent.pointerId !== pointerId) return;
                height = Math.max(0, Math.min(room, moveEvent.clientY - top));
                setDragHeight(height);
              };
              const cleanup = (commit: boolean) => {
                if (ended) return;
                ended = true;
                activeDragCleanupRef.current = null;
                target.removeEventListener("pointermove", move);
                target.removeEventListener("pointerup", up);
                target.removeEventListener("pointercancel", cancel);
                target.removeEventListener("lostpointercapture", cancel);
                window.removeEventListener("blur", onBlur);
                releaseCursor();
                try {
                  if (target.hasPointerCapture(pointerId)) {
                    target.releasePointerCapture(pointerId);
                  }
                } catch {}
                setDragHeight(null);
                if (commit) setStacked(snapStackedWeek(height, room));
              };
              const up = (endEvent: PointerEvent) => {
                if (endEvent.pointerId !== pointerId) return;
                cleanup(true);
              };
              const cancel = () => cleanup(true);
              const onBlur = () => cleanup(true);
              activeDragCleanupRef.current = () => cleanup(false);
              target.addEventListener("pointermove", move);
              target.addEventListener("pointerup", up);
              target.addEventListener("pointercancel", cancel);
              target.addEventListener("lostpointercapture", cancel);
              window.addEventListener("blur", onBlur);
            }}
          />
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col border-t">
          <div ref={listHeaderRow} className="shrink-0">
            {props.listHeader}
          </div>
          <div
            className={cn(
              "relative min-h-0 flex-1",
              stacked === "full" && dragHeight === null && "hidden",
            )}
          >
            {props.list}
          </div>
          {props.listOverlay}
        </div>
      </div>
    </div>
  );
}
