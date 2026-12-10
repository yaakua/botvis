import { Pressable, View } from "react-native";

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
    readonly selected?: boolean;
    readonly selectedClassName?: string;
    readonly onPress?: () => void;
    readonly accessibilityLabel?: string;
    readonly accessibilityHint?: string;
  },
) {
  const size = props.size ?? "default";
  const content = (
    <View
      className={cn(
        "flex-row items-center gap-1 rounded-full",
        size === "compact" ? "px-2 py-0.5" : "px-3 py-1.5",
        props.pillClassName,
        props.selected && (props.selectedClassName ?? "border border-current"),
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

  if (!props.onPress) {
    return content;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ selected: Boolean(props.selected) }}
      hitSlop={6}
      onPress={props.onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
    >
      {content}
    </Pressable>
  );
}
