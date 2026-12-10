/* oxlint-disable shadcn/no-unknown-classes -- Custom bot avatar uses colocated .cbc motion and status overlay CSS. */
import { useMessages } from "gt-react";
import type { CSSProperties } from "react";
import {
  BotStatusProps,
  botStatusDetail,
  resolveBotLiveMotion,
  resolveBotMotionStyle,
  usePausedWhenHidden,
  useStateChanged,
} from "./BotStatusProps";
import { botStates, type BotCharacterState } from "./catalog";
import "./ConfigurableBotCharacter.css";

export interface CustomBotCharacterProps {
  readonly src: string;
  readonly state: BotCharacterState;
  readonly size: number;
  readonly active?: boolean | undefined;
  readonly phaseSeed?: string | undefined;
  readonly className?: string | undefined;
  readonly decorative?: boolean | undefined;
  readonly label?: string | undefined;
}

function CustomBotCharacterLabel({
  label,
  state,
}: {
  readonly label?: string | undefined;
  readonly state: BotCharacterState;
}) {
  const m = useMessages();
  const stateLabel = m(botStates.find((entry) => entry.id === state)?.label ?? botStates[0].label);
  return <span className="sr-only">{label ? `${label}: ${stateLabel}` : stateLabel}</span>;
}

export function CustomBotCharacter({
  src,
  state,
  size,
  active,
  phaseSeed,
  className,
  decorative = false,
  label,
}: CustomBotCharacterProps) {
  const root = usePausedWhenHidden<HTMLSpanElement>();
  const changed = useStateChanged(state);
  const pixels = Number.isFinite(size) ? Math.max(18, size) : 64;
  const detail = botStatusDetail(pixels);
  const liveMode = resolveBotLiveMotion(state, active);
  const motionStyle = resolveBotMotionStyle(phaseSeed, liveMode);
  const rootStyle: CSSProperties = {
    ...motionStyle,
    width: pixels,
    height: pixels,
  };

  return (
    <span
      ref={root}
      className={`cbc cbc-custom${className ? ` ${className}` : ""}`}
      style={rootStyle}
      data-state={state}
      data-live={liveMode}
      data-changed={changed ? "" : undefined}
      data-detail={detail}
      data-custom="true"
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
    >
      {!decorative ? <CustomBotCharacterLabel label={label} state={state} /> : null}
      <span className="cbc-custom-shadow" aria-hidden="true" />
      <span className="cbc-pose cbc-custom-pose" aria-hidden="true">
        <img src={src} alt="" draggable={false} decoding="async" className="cbc-custom-img" />
      </span>
      {state !== "idle" ? (
        <svg
          className="cbc-custom-props"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 128 128"
          width={pixels}
          height={pixels}
          aria-hidden="true"
          focusable="false"
        >
          <BotStatusProps />
        </svg>
      ) : null}
    </span>
  );
}
