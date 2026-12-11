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
          <stop offset="0%" stopColor="#F8F5EE" />
          <stop offset="100%" stopColor="#F1ECE2" />
        </linearGradient>
      </defs>
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="7.5"
        fill={`url(#${gradientId})`}
        stroke="#E2DACB"
        strokeWidth="1"
      />
      <rect
        className="botvis-companion-tentacle botvis-companion-tentacle-1"
        x="10.58"
        y="18.63"
        width="2.78"
        height="6.09"
        rx="1.39"
        fill="#F8A52A"
      />
      <rect
        className="botvis-companion-tentacle botvis-companion-pill"
        x="14.8"
        y="18.44"
        width="2.78"
        height="7.91"
        rx="1.39"
        fill="#EF6548"
      />
      <rect
        className="botvis-companion-tentacle botvis-companion-tentacle-3"
        x="19.02"
        y="17.6"
        width="2.78"
        height="6.09"
        rx="1.39"
        fill="#D03B1C"
      />
      <g transform="rotate(-8.2 16.03 12.23)">
        <path
          d="M 7.13 13.66 C 7.13 8.60 11.03 5.19 16.03 5.19 C 21.03 5.19 24.94 8.60 24.94 13.66 C 24.94 15.73 21.13 17.23 16.03 17.23 C 10.94 17.23 7.13 15.73 7.13 13.66 Z"
          fill="#ED9821"
        />
        <path
          d="M 7.13 12.85 C 7.13 8.16 11.03 5.19 16.03 5.19 C 21.03 5.19 24.94 8.16 24.94 12.85 C 24.94 14.48 21.13 15.60 16.03 15.60 C 10.94 15.60 7.13 14.48 7.13 12.85 Z"
          fill="#CE3A1C"
        />
        <rect
          className="botvis-companion-dot"
          x="13.66"
          y="10.26"
          width="1.44"
          height="2.81"
          rx="0.72"
          fill="#171719"
        />
        <rect
          className="botvis-companion-dot"
          x="16.91"
          y="10.19"
          width="1.44"
          height="2.81"
          rx="0.72"
          fill="#171719"
        />
      </g>
    </svg>
  );
}
