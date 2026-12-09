/* oxlint-disable shadcn/no-unknown-classes, shadcn/no-raw-colors -- SVG artwork uses colocated CSS and fixed illustration colors independent of UI tokens. */
import { useMessages } from "gt-react";
import { useId, useLayoutEffect, useRef } from "react";
import { EyeAccessories, FaceAccessories, Headwear } from "./Accessories";
import {
  BotStatusProps,
  botStatusDetail,
  resolveBotLiveMotion,
  resolveBotMotionStyle,
  usePausedWhenHidden,
  useStateChanged,
} from "./BotStatusProps";
import {
  botColors,
  botShapes,
  botStates,
  type BotAccessory,
  type BotAppearance,
  type BotCharacterState,
} from "./catalog";
import "./ConfigurableBotCharacter.css";

export type { BotAppearance, BotCharacterState } from "./catalog";
export { botAppearanceCatalog } from "./catalog";

export interface ConfigurableBotCharacterProps {
  state: BotCharacterState;
  size: number;
  appearance: BotAppearance;
  active?: boolean | undefined;
  phaseSeed?: string | undefined;
  className?: string;
  decorative?: boolean;
  label?: string;
}

function ConfigurableBotCharacterTitle({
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

export function ConfigurableBotCharacter({
  state,
  size,
  appearance,
  active,
  phaseSeed,
  className,
  decorative = false,
  label,
}: ConfigurableBotCharacterProps) {
  const id = `cbc-${useId().replace(/:/g, "")}`;
  const root = usePausedWhenHidden();
  const changed = useStateChanged(state);
  const shape = botShapes.find((entry) => entry.id === appearance.shape) ?? botShapes[4];
  const color = botColors.find((entry) => entry.id === appearance.color) ?? botColors[4];
  const pixels = Number.isFinite(size) ? Math.max(24, size) : 64;
  const compact = botStatusDetail(pixels) === "compact";
  // The cage is the whole limited picture, so a small avatar frames the cage, not the body.
  const framesBody = compact && state !== "limited";
  const liveMode = resolveBotLiveMotion(state, active);
  const motionStyle = resolveBotMotionStyle(phaseSeed, liveMode);
  const eyeFill = color.darkBody ? "#FAF9F5" : "#17181D";
  const glintFill = color.darkBody ? "#17181D" : "#FFFFFF";
  const glintOpacity = color.darkBody ? 0.28 : 0.88;
  const faceDx = shape.face.x - 64;
  const faceDy = shape.face.y - 73;
  const faceTransform = `translate(${faceDx} ${faceDy}) rotate(${shape.face.tilt} 64 73)`;

  return (
    <svg
      ref={root}
      className={`cbc${className ? ` ${className}` : ""}`}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={framesBody ? `0 ${shape.centerY - 64} 128 128` : "0 0 128 128"}
      width={pixels}
      height={pixels}
      style={motionStyle}
      data-state={state}
      data-live={liveMode}
      data-changed={changed ? "" : undefined}
      data-detail={botStatusDetail(pixels)}
      data-shape={appearance.shape}
      data-color={appearance.color}
      data-accessory={appearance.accessory}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-labelledby={decorative ? undefined : `${id}-title`}
      focusable="false"
    >
      {!decorative && (
        <ConfigurableBotCharacterTitle id={`${id}-title`} label={label} state={state} />
      )}
      <defs>
        <linearGradient id={`${id}-body`} x1="0.15" y1="0" x2="0.88" y2="1">
          <stop offset="0%" stopColor={color.fill} />
          <stop offset="100%" stopColor={color.shade} />
        </linearGradient>
        <radialGradient id={`${id}-sheen`} cx="0.3" cy="0.22" r="0.62">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.26" />
          <stop offset="55%" stopColor="#FFFFFF" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        {/* Open, it clears both eyes; the limit state slides it down to tired, half-shut lids. */}
        <clipPath id={`${id}-lid`}>
          <rect className="cbc-lid" x="34" y="73" width="60" height="80" />
        </clipPath>
      </defs>
      <g aria-hidden="true">
        <ellipse className="cbc-shadow" cx="64" cy="119" rx="39" ry="3" />
        <g className="cbc-pose">
          <path className="cbc-body" d={shape.path} fill={`url(#${id}-body)`} />
          <path className="cbc-body-sheen" d={shape.path} fill={`url(#${id}-sheen)`} />
          <g className="cbc-eyes">
            <g className="cbc-face-anchor" transform={faceTransform}>
              <g className="cbc-gaze">
                <g className="cbc-blink" clipPath={`url(#${id}-lid)`}>
                  <g className="cbc-eye cbc-eye-left">
                    <rect x="47.5" y="62.5" width="10.5" height="21" rx="5.25" fill={eyeFill} />
                    <circle
                      className="cbc-eye-glint"
                      cx="51.2"
                      cy="67.8"
                      r="2.1"
                      fill={glintFill}
                      fillOpacity={glintOpacity}
                    />
                  </g>
                  <g className="cbc-eye cbc-eye-right">
                    <rect x="70" y="62" width="10.5" height="22" rx="5.25" fill={eyeFill} />
                    <circle
                      className="cbc-eye-glint"
                      cx="73.7"
                      cy="67.4"
                      r="2.1"
                      fill={glintFill}
                      fillOpacity={glintOpacity}
                    />
                  </g>
                </g>
              </g>
            </g>
            <g className="cbc-eyewear">
              <EyeAccessories accessory={appearance.accessory} />
            </g>
          </g>
          <Headwear accessory={appearance.accessory} hat={shape.hat} />
          <g className="cbc-accessory-front">
            <FaceAccessories accessory={appearance.accessory} />
          </g>
        </g>
        <BotStatusProps hand={color} />
      </g>
    </svg>
  );
}

// Picker icons have no head between a hat and what is worn below it, so these
// hats come down onto it and the icon stays one compact, legible outfit.
const iconHatY: Partial<Record<BotAccessory, number>> = { gentleman: 78, winter: 80 };

/** One accessory without a body, framed to its own bounds. */
export function BotAccessoryIcon({ accessory, size }: { accessory: BotAccessory; size: number }) {
  const root = useRef<SVGSVGElement>(null);
  const art = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    if (!root.current || !art.current?.getBBox) return;
    const box = art.current.getBBox();
    const side = Math.max(box.width, box.height) + 6;
    root.current.setAttribute(
      "viewBox",
      `${box.x + box.width / 2 - side / 2} ${box.y + box.height / 2 - side / 2} ${side} ${side}`,
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The accessory changes the drawn bounds the effect measures.
  }, [accessory]);
  return (
    <svg
      ref={root}
      className="cbc cbc-icon"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      data-detail="full"
      aria-hidden
      focusable="false"
    >
      <g ref={art}>
        <Headwear accessory={accessory} hat={{ x: 64, y: iconHatY[accessory] ?? 43, tilt: 0 }} />
        <EyeAccessories accessory={accessory} />
        <FaceAccessories accessory={accessory} />
      </g>
    </svg>
  );
}
