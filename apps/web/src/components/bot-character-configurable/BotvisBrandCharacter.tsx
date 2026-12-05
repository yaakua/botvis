/* oxlint-disable shadcn/no-unknown-classes, shadcn/no-raw-colors -- SVG artwork uses colocated CSS and fixed illustration colors independent of UI tokens. */
import { useMessages } from "gt-react";
import { useId } from "react";
import {
  BotStatusProps,
  botStatusDetail,
  usePausedWhenHidden,
  useStateChanged,
  type BotHandColors,
} from "./BotStatusProps";
import { botStates, type BotCharacterState } from "./catalog";
import "./ConfigurableBotCharacter.css";

const BRAND_BODY_CENTER_Y = 74;
const BRAND_HAND: BotHandColors = { fill: "#2A2A2E", shade: "#161618" };

export interface BotvisBrandCharacterProps {
  readonly state: BotCharacterState;
  readonly size: number;
  readonly className?: string | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
}

function BotvisBrandCharacterTitle({
  id,
  label,
  state,
}: {
  readonly id: string;
  readonly label?: string | undefined;
  readonly state: BotCharacterState;
}) {
  const m = useMessages();
  const stateLabel = m(botStates.find((entry) => entry.id === state)?.label ?? botStates[0].label);
  return <title id={id}>{label ? `${label}: ${stateLabel}` : stateLabel}</title>;
}

export function BotvisBrandCharacter({
  state,
  size,
  className,
  decorative = false,
  label,
}: BotvisBrandCharacterProps) {
  const id = `cbc-brand-${useId().replace(/:/g, "")}`;
  const root = usePausedWhenHidden();
  const changed = useStateChanged(state);
  const pixels = Number.isFinite(size) ? Math.max(24, size) : 64;
  const compact = botStatusDetail(pixels) === "compact";
  const framesBody = compact && state !== "limited";

  return (
    <svg
      ref={root}
      className={`cbc cbc-brand${className ? ` ${className}` : ""}`}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={framesBody ? `0 ${BRAND_BODY_CENTER_Y - 64} 128 128` : "0 0 128 128"}
      width={pixels}
      height={pixels}
      data-state={state}
      data-changed={changed ? "" : undefined}
      data-detail={botStatusDetail(pixels)}
      data-brand="botvis"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-labelledby={decorative ? undefined : `${id}-title`}
      focusable="false"
    >
      {!decorative && (
        <BotvisBrandCharacterTitle id={`${id}-title`} label={label} state={state} />
      )}
      <defs>
        <linearGradient
          id={`${id}-body`}
          x1="64"
          y1="34"
          x2="64"
          y2="114"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2A2A2E" />
          <stop offset="100%" stopColor="#161618" />
        </linearGradient>
        <linearGradient
          id={`${id}-visor`}
          x1="64"
          y1="60"
          x2="64"
          y2="88"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F7F6F1" />
          <stop offset="100%" stopColor="#ECEAE2" />
        </linearGradient>
        <linearGradient
          id={`${id}-signal`}
          x1="74.3"
          y1="64.4"
          x2="74.3"
          y2="83.6"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FF5A36" />
          <stop offset="100%" stopColor="#F3451B" />
        </linearGradient>
        <clipPath id={`${id}-lid`}>
          <rect className="cbc-lid" x="36" y="73" width="56" height="80" />
        </clipPath>
      </defs>
      <g aria-hidden="true">
        <ellipse className="cbc-shadow" cx="64" cy="119" rx="39" ry="3" />
        <g className="cbc-pose">
          <rect
            className="cbc-brand-body"
            x="24"
            y="34"
            width="80"
            height="80"
            rx="20"
            fill={`url(#${id}-body)`}
            stroke="#3A3A40"
            strokeWidth="2.4"
          />
          <g className="cbc-eyes">
            <rect
              className="cbc-brand-visor"
              x="36"
              y="60"
              width="56"
              height="28"
              rx="14"
              fill={`url(#${id}-visor)`}
              stroke="#E4E2DA"
              strokeWidth="1.2"
            />
            <g className="cbc-blink" clipPath={`url(#${id}-lid)`}>
              <circle className="cbc-brand-dot" cx="53.6" cy="74" r="5.8" fill="#171719" />
              <rect
                className="cbc-brand-pill"
                x="69.4"
                y="64.4"
                width="9.8"
                height="19.2"
                rx="4.9"
                fill={`url(#${id}-signal)`}
              />
            </g>
          </g>
        </g>
        <BotStatusProps hand={BRAND_HAND} />
      </g>
    </svg>
  );
}
