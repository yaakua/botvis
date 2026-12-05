import { useId } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

export type BotvisBrandMarkSize = "xs" | "sm" | "md" | "lg";

export interface BotvisBrandMarkProps {
  readonly running?: boolean | undefined;
  readonly size?: BotvisBrandMarkSize | undefined;
  readonly className?: string | undefined;
  readonly title?: string | undefined;
}

const SIZE_CLASSES: Readonly<Record<BotvisBrandMarkSize, string>> = {
  xs: "size-4",
  sm: "size-5",
  md: "size-6",
  lg: "size-8",
};

export function BotvisBrandMark({
  running = false,
  size = "sm",
  className,
  title,
}: BotvisBrandMarkProps) {
  const gradientId = useId();
  const label = title?.trim();
  const accessible = Boolean(label);

  return (
    <svg
      ref={running ? observeVisibleAnimation : undefined}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-running={running ? "true" : "false"}
      data-visible-animation=""
      role={accessible ? "img" : undefined}
      aria-label={accessible ? label : undefined}
      aria-hidden={accessible ? undefined : "true"}
      className={cn("botvis-companion-mark shrink-0 select-none", SIZE_CLASSES[size], className)}
    >
      {accessible ? <title>{label}</title> : null}
      <defs>
        <linearGradient
          id={gradientId}
          x1="16"
          y1="1"
          x2="16"
          y2="31"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2A2A2E" />
          <stop offset="100%" stopColor="#161618" />
        </linearGradient>
      </defs>
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="7.5"
        fill={`url(#${gradientId})`}
        stroke="#3A3A40"
        strokeWidth="1"
      />
      <rect
        x="5.5"
        y="10.75"
        width="21"
        height="10.5"
        rx="5.25"
        fill="#F7F6F1"
        stroke="#E4E2DA"
        strokeWidth="0.5"
      />
      <circle className="botvis-companion-dot" cx="12.1" cy="16" r="2.2" fill="#171719" />
      <rect
        className="botvis-companion-pill"
        x="18"
        y="12.4"
        width="3.7"
        height="7.2"
        rx="1.85"
        fill="var(--botvis-signal, #FF5A36)"
      />
    </svg>
  );
}
