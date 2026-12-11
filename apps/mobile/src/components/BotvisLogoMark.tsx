import Svg, { G, Path, Rect } from "react-native-svg";

/** Crisp Botvis brand mark matching the official warm-ivory jellyfish mascot identity. */
export function BotvisLogoMark(props: {
  readonly size?: number;
  readonly accessibilityLabel?: string;
}) {
  const size = props.size ?? 23;
  return (
    <Svg
      accessibilityLabel={props.accessibilityLabel ?? "Botvis"}
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
    >
      <Rect
        x="44"
        y="44"
        width="936"
        height="936"
        rx="224"
        fill="#F5F1E9"
        stroke="#E2DACB"
        strokeWidth="16"
      />
      <G transform="translate(8, 12)">
        <Rect x="330.5" y="585" width="89" height="195" rx="44.5" fill="#F8A52A" />
        <Rect x="465.5" y="579" width="89" height="253" rx="44.5" fill="#EF6548" />
        <Rect x="600.5" y="552" width="89" height="195" rx="44.5" fill="#D03B1C" />
        <G transform="rotate(-8.2, 505, 380)">
          <Path
            d="M 220 426 C 220 264 345 155 505 155 C 665 155 790 264 790 426 C 790 492 668 540 505 540 C 342 540 220 492 220 426 Z"
            fill="#ED9821"
          />
          <Path
            d="M 220 400 C 220 250 345 155 505 155 C 665 155 790 250 790 400 C 790 452 668 488 505 488 C 342 488 220 452 220 400 Z"
            fill="#CE3A1C"
          />
          <Rect x="429" y="317" width="46" height="90" rx="23" fill="#171719" />
          <Rect x="533" y="315" width="46" height="90" rx="23" fill="#171719" />
        </G>
      </G>
    </Svg>
  );
}
