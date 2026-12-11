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
          <rect className="cbc-lid" x="28" y="51" width="72" height="80" />
        </clipPath>
      </defs>
      <g aria-hidden="true">
        <ellipse className="cbc-shadow" cx="64" cy="119" rx="34" ry="3" />
        <g className="cbc-pose">
          <g className="cbc-brand-body">
            <rect
              className="cbc-brand-tentacle cbc-brand-tentacle-1"
              x="39.77"
              y="81.7"
              width="12.36"
              height="27.08"
              rx="6.18"
              fill="#F8A52A"
            />
            <rect
              className="cbc-brand-tentacle cbc-brand-tentacle-2 cbc-brand-pill"
              x="58.52"
              y="80.87"
              width="12.36"
              height="35.13"
              rx="6.18"
              fill="#EF6548"
            />
            <rect
              className="cbc-brand-tentacle cbc-brand-tentacle-3"
              x="77.26"
              y="77.12"
              width="12.36"
              height="27.08"
              rx="6.18"
              fill="#D03B1C"
            />
            <g className="cbc-brand-visor" transform="rotate(-8.2 64 53.24)">
              <path
                d="M 24.43 59.63 C 24.43 37.13 41.78 22.00 64.00 22.00 C 86.22 22.00 103.57 37.13 103.57 59.63 C 103.57 68.79 86.63 75.46 64.00 75.46 C 41.37 75.46 24.43 68.79 24.43 59.63 Z"
                fill="#ED9821"
              />
              <path
                d="M 24.43 56.02 C 24.43 35.19 41.78 22.00 64.00 22.00 C 86.22 22.00 103.57 35.19 103.57 56.02 C 103.57 63.24 86.63 68.24 64.00 68.24 C 41.37 68.24 24.43 63.24 24.43 56.02 Z"
                fill="#CE3A1C"
              />
            </g>
          </g>
          <g className="cbc-eyes">
            <g transform="rotate(-8.2 64 53.24)">
              <g className="cbc-gaze">
                <g className="cbc-blink" clipPath={`url(#${id}-lid)`}>
                  <rect
                    className="cbc-eye cbc-eye-left cbc-brand-dot"
                    x="53.45"
                    y="44.49"
                    width="6.39"
                    height="12.5"
                    rx="3.19"
                    fill="#171719"
                  />
                  <rect
                    className="cbc-eye cbc-eye-right cbc-brand-dot"
                    x="67.89"
                    y="44.22"
                    width="6.39"
                    height="12.5"
                    rx="3.19"
                    fill="#171719"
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
