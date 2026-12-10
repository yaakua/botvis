import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import {
  clampProgress,
  computeNumberRollDirection,
  computeRelativeIndicatorRect,
  diffAnimatedNumberCharacters,
  type NumberRollDirection,
} from "./motion.logic";

const DEFAULT_ACTIVE_SELECTOR = '[aria-selected="true"], [data-pressed]';

const slidingTabIndicatorVariants = {
  default: "rounded-md bg-background shadow-xs",
  compact: "rounded-sm bg-background shadow-2xs",
  segmented: "rounded-md bg-background shadow-xs/10 dark:bg-input/72",
  accent: "rounded-md bg-accent shadow-none",
  hairline: "rounded-md bg-background shadow-2xs ring-1 ring-border/70",
} as const;

export type SlidingTabIndicatorVariant = keyof typeof slidingTabIndicatorVariants;

/**
 * Shared-layout spring pill indicator for segmented controls and tablists.
 * Place inside a `relative isolate` container whose active tab carries
 * `aria-selected="true"` or `data-pressed`. Measures via observeResize +
 * MutationObserver and updates DOM styles directly for zero extra re-renders.
 */
export function SlidingTabIndicator({
  variant = "default",
  activeSelector = DEFAULT_ACTIVE_SELECTOR,
}: {
  variant?: SlidingTabIndicatorVariant;
  activeSelector?: string;
}) {
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const initializedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures active tab DOM geometry and syncs compositor styles directly
  useLayoutEffect(() => {
    const pill = pillRef.current;
    const container = pill?.parentElement;
    if (!pill || !container) return;

    let observedTarget: Element | null = null;
    let disconnectTargetResize: (() => void) | null = null;
    let rafId: number | null = null;

    const applyRect = (animate: boolean) => {
      const targets = container.querySelectorAll<HTMLElement>(activeSelector);
      const target = targets.length === 1 ? (targets[0] ?? null) : null;
      if (!target) {
        pill.style.opacity = "0";
        delete container.dataset.slidingIndicatorReady;
        return null;
      }
      const rect = computeRelativeIndicatorRect(
        container.getBoundingClientRect(),
        target.getBoundingClientRect(),
        { scrollLeft: container.scrollLeft, scrollTop: container.scrollTop },
        { clientLeft: container.clientLeft, clientTop: container.clientTop },
      );
      if (!rect) {
        pill.style.opacity = "0";
        delete container.dataset.slidingIndicatorReady;
        return target;
      }

      if (!animate) {
        pill.classList.remove("motion-sliding-pill");
      } else if (!pill.classList.contains("motion-sliding-pill")) {
        pill.classList.add("motion-sliding-pill");
      }

      pill.style.width = `${rect.width}px`;
      pill.style.height = `${rect.height}px`;
      pill.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      pill.style.opacity = "1";
      container.dataset.slidingIndicatorReady = "";

      if (!animate) {
        // Enable spring transitions after initial placement paints.
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          pill.classList.add("motion-sliding-pill");
        });
      }
      return target;
    };

    const sync = (animate: boolean) => {
      const nextTarget = applyRect(animate);
      if (nextTarget !== observedTarget) {
        disconnectTargetResize?.();
        disconnectTargetResize = null;
        observedTarget = nextTarget;
        if (observedTarget) {
          disconnectTargetResize = observeResize(observedTarget, () => {
            sync(false);
          });
        }
      }
    };

    const disconnectContainerResize = observeResize(container, () => {
      sync(false);
    });

    const mutationObserver = new MutationObserver(() => {
      sync(initializedRef.current);
    });
    mutationObserver.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected", "data-pressed", "data-conv-tab", "class", "hidden"],
    });

    sync(initializedRef.current);
    initializedRef.current = true;

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      disconnectTargetResize?.();
      disconnectContainerResize();
      mutationObserver.disconnect();
      delete container.dataset.slidingIndicatorReady;
    };
  }, [activeSelector]);

  return (
    <span
      ref={pillRef}
      aria-hidden="true"
      data-slot="sliding-tab-indicator"
      className={cn(
        "pointer-events-none absolute top-0 left-0 z-0 opacity-0 will-change-transform",
        slidingTabIndicatorVariants[variant],
      )}
    />
  );
}

/**
 * Odometer-style rolling numeric counter with `tabular-nums` and directional
 * masked digit transitions. Only changed digits animate; initial mount is static.
 */
export function AnimatedNumber({
  value,
  format,
  prefix,
  suffix,
  className,
}: {
  value: number;
  format?: (value: number) => string;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const formatted = `${prefix ?? ""}${format ? format(value) : String(value)}${suffix ?? ""}`;
  const [tracker, setTracker] = useState<{
    value: number;
    text: string;
    prevText: string | null;
    direction: NumberRollDirection;
    version: number;
  }>(() => ({
    value,
    text: formatted,
    prevText: null,
    direction: null,
    version: 0,
  }));

  if (tracker.text !== formatted) {
    setTracker({
      value,
      text: formatted,
      prevText: tracker.text,
      direction: computeNumberRollDirection(tracker.value, value),
      version: tracker.version + 1,
    });
  }

  const chars = diffAnimatedNumberCharacters(tracker.prevText, tracker.text);
  const animClass =
    tracker.direction === "up"
      ? "motion-digit-up"
      : tracker.direction === "down"
        ? "motion-digit-down"
        : undefined;

  return (
    <span
      className={cn(
        "inline-flex items-baseline overflow-hidden align-baseline tabular-nums",
        className,
      )}
      aria-label={tracker.text}
    >
      {chars.map((part) => (
        <span
          key={part.changed && animClass ? `${part.slotKey}-${tracker.version}` : part.slotKey}
          aria-hidden="true"
          className={part.changed && animClass ? animClass : undefined}
        >
          {part.char}
        </span>
      ))}
    </span>
  );
}

/**
 * Stacked spring blur-scale morph between an idle icon and an active icon
 * (for example Copy <-> Check or Send <-> Stop) with zero layout shift.
 */
export function MorphingIcon({
  active,
  idle,
  activeIcon,
  className,
}: {
  active: boolean;
  idle: ReactNode;
  activeIcon: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-grid place-items-center [&>*]:col-start-1 [&>*]:row-start-1",
        className,
      )}
      aria-hidden="true"
    >
      <span
        className={cn(
          "inline-flex items-center justify-center transition-[opacity,transform,filter] duration-220 ease-(--ease-spring-snappy) motion-reduce:transition-none",
          active ? "scale-60 opacity-0 blur-[2px]" : "scale-100 opacity-100 blur-none",
        )}
      >
        {idle}
      </span>
      <span
        className={cn(
          "inline-flex items-center justify-center transition-[opacity,transform,filter] duration-240 ease-(--ease-spring-bouncy) motion-reduce:transition-none",
          active ? "scale-100 opacity-100 blur-none" : "scale-60 opacity-0 blur-[2px]",
        )}
      >
        {activeIcon}
      </span>
    </span>
  );
}

/**
 * One-shot subtle light sweep overlay rendered inside a `relative overflow-hidden`
 * container when content is copied.
 */
export function CopySweepFlash({ active }: { active: boolean }) {
  if (!active) return null;
  return <span aria-hidden="true" className="motion-copy-sweep-overlay" />;
}

/**
 * Smooth height + blur-fade disclosure container using CSS Grid `0fr -> 1fr`.
 * Keeps children mounted only while open or transitioning when `keepMounted` is true.
 */
export function AnimatedDisclosure({
  open,
  children,
  className,
  innerClassName,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  return (
    <div
      data-slot="animated-disclosure"
      data-open={open ? "true" : "false"}
      aria-hidden={!open || undefined}
      className={cn("motion-disclosure", !open && "pointer-events-none", className)}
    >
      <div className={cn("motion-disclosure-inner", innerClassName)}>{children}</div>
    </div>
  );
}

/**
 * Crisp animated SVG radial progress ring with spring stroke transition and
 * automatic completion checkmark draw at 100%.
 */
export function RadialProgressRing({
  progress,
  size = 18,
  strokeWidth = 2.25,
  className,
  showCheckWhenComplete = true,
}: {
  /** Normalized progress in [0, 1]. */
  progress: number;
  size?: number;
  strokeWidth?: number;
  className?: string;
  showCheckWhenComplete?: boolean;
}) {
  const clamped = clampProgress(progress);
  const isComplete = clamped >= 1;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped);

  return (
    <span
      className={cn("relative inline-grid shrink-0 place-items-center", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90 overflow-visible"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="opacity-18"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className="transition-[stroke-dashoffset,color] duration-420 ease-(--ease-spring-smooth) motion-reduce:transition-none"
        />
      </svg>
      {showCheckWhenComplete && isComplete ? (
        <svg
          width={Math.round(size * 0.56)}
          height={Math.round(size * 0.56)}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="motion-blur-pop absolute text-current"
        >
          <path className="motion-check-path" d="M5 12.5 10 17.5 19 6.5" />
        </svg>
      ) : null}
    </span>
  );
}
