import { cn } from "../lib/utils";
import {
  resolveSidebarCategoryBadgeDisplay,
  type SidebarViewBadgeTone,
  type SidebarViewCategoryBadgeCounts,
  type SidebarViewMode,
} from "./sidebarViewMode";

const INLINE_BADGE_TONE_CLASS: Record<SidebarViewBadgeTone, string> = {
  pending_approval: "rounded-full bg-warning-surface px-1.5 font-semibold text-warning-foreground",
  running: "px-0.5 font-medium text-sidebar-muted-foreground/75",
  unread: "gap-1 px-0.5 font-medium text-sidebar-muted-foreground",
};

const CORNER_BADGE_TONE_CLASS: Record<SidebarViewBadgeTone, string> = {
  pending_approval:
    "bg-warning-surface font-semibold text-warning-foreground ring-1 ring-warning/30",
  running: "bg-sidebar font-medium text-sidebar-muted-foreground/85 ring-1 ring-sidebar-border/80",
  unread:
    "gap-0.5 bg-sidebar font-medium text-sidebar-muted-foreground ring-1 ring-sidebar-border/80",
};

const PROMINENT_INLINE_BADGE_TONE_CLASS: Record<SidebarViewBadgeTone, string> = {
  pending_approval: "rounded-full bg-warning-surface px-1.5 font-semibold text-warning-foreground",
  running: "rounded-full bg-sky-500/15 px-1.5 font-semibold text-sky-700 dark:text-sky-300",
  unread: "rounded-full bg-success/15 px-1.5 font-semibold text-success-foreground",
};

export function SidebarViewStatusBadge({
  category,
  counts,
  layout = "inline",
  prominent = false,
  testIdPrefix = "sidebar-view-mode",
}: {
  readonly category: SidebarViewMode;
  readonly counts: SidebarViewCategoryBadgeCounts;
  readonly layout?: "inline" | "corner";
  readonly prominent?: boolean;
  readonly testIdPrefix?: string;
}) {
  const display = resolveSidebarCategoryBadgeDisplay(counts);
  if (!display) return null;
  const isCorner = layout === "corner";
  return (
    <span
      data-testid={`${testIdPrefix}-${category}-badge`}
      data-unread-category={category}
      data-badge-tone={display.tone}
      data-badge-layout={layout}
      data-badge-progress={display.isProgress ? "true" : undefined}
      data-pending-approval={display.pendingApproval}
      data-running={display.running}
      data-unread={display.completed}
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-mono leading-none tabular-nums",
        isCorner
          ? "pointer-events-none absolute -top-1.5 right-0.5 z-10 h-3.5 rounded-full px-1 text-4xs"
          : prominent
            ? "h-4.5 min-w-4.5 text-3xs"
            : "h-4 text-3xs",
        isCorner
          ? CORNER_BADGE_TONE_CLASS[display.tone]
          : prominent
            ? PROMINENT_INLINE_BADGE_TONE_CLASS[display.tone]
            : INLINE_BADGE_TONE_CLASS[display.tone],
      )}
    >
      {display.tone === "unread" && !prominent ? (
        <span
          aria-hidden
          className={cn("shrink-0 rounded-full bg-success/75", isCorner ? "size-1" : "size-1.5")}
        />
      ) : null}
      {display.isProgress ? (
        <>
          <span
            data-badge-ready=""
            className={cn(
              display.tone === "running" && display.completed > 0
                ? "font-semibold text-sidebar-foreground/80"
                : display.tone === "running"
                  ? "opacity-65"
                  : undefined,
            )}
          >
            {display.readyText}
          </span>
          <span aria-hidden className="mx-px opacity-40">
            /
          </span>
          <span className={display.tone === "pending_approval" ? "opacity-75" : undefined}>
            {display.totalText}
          </span>
        </>
      ) : (
        display.text
      )}
    </span>
  );
}
