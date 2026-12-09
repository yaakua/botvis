import Svg, { Circle, Rect } from "react-native-svg";

/** Crisp Botvis brand mark matching the official capsule-and-vermilion identity. */
export function BotvisLogoMark(props: { readonly size?: number; readonly accessibilityLabel?: string }) {
  const size = props.size ?? 23;
  return (
    <Svg
      accessibilityLabel={props.accessibilityLabel ?? "Botvis"}
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
    >
      <Rect x="44" y="44" width="936" height="936" rx="224" fill="#17171A" />
      <Rect x="164" y="292" width="696" height="440" rx="220" fill="#F6F5F0" />
      <Circle cx="392" cy="512" r="96" fill="#171719" />
      <Rect x="570" y="382" width="124" height="260" rx="62" fill="#FF4F24" />
    </Svg>
  );
}
