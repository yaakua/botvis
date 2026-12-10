import { View } from "react-native";

import { AppText as Text } from "./ui/AppText";
import { cn } from "../lib/cn";

export interface StatusTone {
  readonly label: string;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly dotClassName?: string;
}

export function StatusPill(
  props: StatusTone & {
    readonly size?: "default" | "compact";
  },
) {
  const size = props.size ?? "default";
  return (
    <View
      className={cn(
        "flex-row items-center gap-1 rounded-full",
        size === "compact" ? "px-2 py-0.5" : "px-3 py-1.5",
        props.pillClassName,
      )}
    >
      {props.dotClassName ? (
        <View className={cn("size-1.5 shrink-0 rounded-full", props.dotClassName)} />
      ) : null}
      <Text
        className={cn(
          "font-t3-bold",
          size === "compact" ? "text-2xs" : "text-xs",
          props.textClassName,
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}
