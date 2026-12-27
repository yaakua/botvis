import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

const RUNNING_STATUS_DOT_CLASS = "bg-info";
const RUNNING_STATUS_HALO_CLASS = "bg-info/45";

export function BreathingStatusDot({
  as = "span",
  className = "size-1.5",
  dotClassName = RUNNING_STATUS_DOT_CLASS,
  haloClassName = RUNNING_STATUS_HALO_CLASS,
  observe = true,
  label,
  testId,
  dotTestId,
  indicator,
}: {
  readonly as?: "span" | "i" | undefined;
  readonly className?: string | undefined;
  readonly dotClassName?: string | undefined;
  readonly haloClassName?: string | undefined;
  /** Set false when an ancestor already registers observeVisibleAnimation + data-visible-animation. */
  readonly observe?: boolean | undefined;
  readonly label?: string | null | undefined;
  readonly testId?: string | undefined;
  readonly dotTestId?: string | undefined;
  readonly indicator?: string | undefined;
}) {
  const Tag = as;
  return (
    <Tag
      ref={observe ? observeVisibleAnimation : undefined}
      data-visible-animation={observe ? "" : undefined}
      data-testid={testId}
      data-indicator={indicator}
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
    >
      <Tag
        aria-hidden="true"
        data-visible-animation-child=""
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full motion-safe:animate-status-breathe-halo",
          haloClassName,
        )}
      />
      <Tag
        aria-hidden="true"
        data-testid={dotTestId}
        data-visible-animation-child=""
        className={cn(
          "relative inline-flex size-full rounded-full motion-safe:animate-status-breathe-dot",
          dotClassName,
        )}
      />
    </Tag>
  );
}
