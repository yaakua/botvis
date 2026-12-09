/* oxlint-disable shadcn/no-unknown-classes, shadcn/no-raw-colors -- SVG artwork uses colocated CSS and fixed illustration colors independent of UI tokens. */
import { useMessages } from "gt-react";
import { useId } from "react";
import {
  BotStatusProps,
  botStatusDetail,
  resolveBotLiveMotion,
  resolveBotMotionStyle,
  usePausedWhenHidden,
  useStateChanged,
  type BotHandColors,
} from "./BotStatusProps";
import { botStates, type BotCharacterState } from "./catalog";
import "./ConfigurableBotCharacter.css";

const BRAND_BODY_CENTER_Y = 74;
const BRAND_HAND: BotHandColors = { fill: "#F7F5EE", shade: "#DFDCD1" };

export interface BotvisBrandCharacterProps {
  readonly state: BotCharacterState;
  readonly size: number;
  readonly active?: boolean | undefined;
  readonly phaseSeed?: string | undefined;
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
  active,
  phaseSeed,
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
  const liveMode = resolveBotLiveMotion(state, active);
  const motionStyle = resolveBotMotionStyle(phaseSeed, liveMode);

  return (
    <svg
      ref={root}
      className={`cbc cbc-brand${className ? ` ${className}` : ""}`}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={framesBody ? `0 ${BRAND_BODY_CENTER_Y - 64} 128 128` : "0 0 128 128"}
      width={pixels}
      height={pixels}
      style={motionStyle}
      data-state={state}
      data-live={liveMode}
      data-changed={changed ? "" : undefined}
      data-detail={botStatusDetail(pixels)}
      data-brand="botvis"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-labelledby={decorative ? undefined : `${id}-title`}
      focusable="false"
    >
      {!decorative && <BotvisBrandCharacterTitle id={`${id}-title`} label={label} state={state} />}
      <defs>
        <linearGradient
          id={`${id}-body`}
          x1="28"
          y1="20"
          x2="104"
          y2="116"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="65%" stopColor="#F5F3EC" />
          <stop offset="100%" stopColor="#E4E0D4" />
        </linearGradient>
        <linearGradient
          id={`${id}-visor`}
          x1="64"
          y1="54"
          x2="64"
          y2="88"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#262830" />
          <stop offset="100%" stopColor="#14151A" />
        </linearGradient>
        <linearGradient
          id={`${id}-signal`}
          x1="76"
          y1="61"
          x2="76"
          y2="83"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FF643D" />
          <stop offset="100%" stopColor="#F04318" />
        </linearGradient>
        <linearGradient
          id={`${id}-badge`}
          x1="92"
          y1="88"
          x2="114"
          y2="114"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFB830" />
          <stop offset="100%" stopColor="#F5820D" />
        </linearGradient>
        <clipPath id={`${id}-lid`}>
          <rect className="cbc-lid" x="30" y="72" width="68" height="80" />
        </clipPath>
      </defs>
      <g aria-hidden="true">
        <ellipse className="cbc-shadow" cx="64" cy="119" rx="39" ry="3" />
        <g className="cbc-pose">
          <rect
            className="cbc-brand-body"
            x="16"
            y="24"
            width="96"
            height="94"
            rx="38"
            fill={`url(#${id}-body)`}
            stroke="#D6D2C7"
            strokeWidth="1.5"
          />
          <g className="cbc-eyes">
            <g transform="rotate(-4 64 71)">
              <rect
                className="cbc-brand-visor"
                x="32"
                y="54"
                width="64"
                height="34"
                rx="17"
                fill={`url(#${id}-visor)`}
                stroke="#111216"
                strokeWidth="1.2"
              />
              <g className="cbc-gaze">
                <g className="cbc-blink" clipPath={`url(#${id}-lid)`}>
                  <circle
                    className="cbc-eye cbc-eye-left cbc-brand-dot"
                    cx="52"
                    cy="71"
                    r="6.2"
                    fill="#FAF9F5"
                  />
                  <rect
                    className="cbc-eye cbc-eye-right cbc-brand-pill"
                    x="70.5"
                    y="60.5"
                    width="11"
                    height="21"
                    rx="5.5"
                    fill={`url(#${id}-signal)`}
                  />
                </g>
              </g>
            </g>
          </g>
          <g className="cbc-brand-badge">
            <circle
              cx="102"
              cy="101"
              r="14.5"
              fill={`url(#${id}-badge)`}
              stroke="#1A1B20"
              strokeWidth="2.6"
            />
            <path
              d="M102 93.4L104.2 98.1L109.4 98.7L105.5 102.2L106.6 107.3L102 104.7L97.4 107.3L98.5 102.2L94.6 98.7L99.8 98.1Z"
              fill="#FFFFFF"
            />
          </g>
        </g>
        <BotStatusProps hand={BRAND_HAND} />
      </g>
    </svg>
  );
}
