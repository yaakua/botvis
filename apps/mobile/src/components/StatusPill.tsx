import { Animated, Pressable, View } from "react-native";

import { BreathingStatusDot, useBreathingStatusMotion } from "./BreathingStatusDot";
import { AppText as Text } from "./ui/AppText";
import { cn } from "../lib/cn";

export interface StatusTone {
  readonly label: string;
  readonly pillClassName: string;
  readonly textClassName: string;
  readonly dotClassName?: string;
  readonly muted?: boolean;
  readonly breathing?: boolean;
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
  const breathing = props.breathing === true;
  const { animated, pillOpacity } = useBreathingStatusMotion(breathing);
  const pillBody = (
    <View
      className={cn(
        "flex-row items-center gap-1 rounded-full",
        size === "compact" ? "px-2 py-0.5" : "px-3 py-1.5",
        props.pillClassName,
        props.selected && (props.selectedClassName ?? "border border-current"),
      )}
    >
      {props.dotClassName ? (
        breathing ? (
          <BreathingStatusDot size={6} dotClassName={props.dotClassName} />
        ) : (
          <View className={cn("size-1.5 shrink-0 rounded-full", props.dotClassName)} />
        )
      ) : null}
      <Text
        className={cn(
          !props.muted && "font-t3-bold",
          size === "compact" ? "text-2xs" : "text-xs",
          props.textClassName,
        )}
      >
        {props.label}
      </Text>
    </View>
  );

  const content =
    breathing && animated && !props.selected ? (
      <Animated.View style={{ opacity: pillOpacity }}>{pillBody}</Animated.View>
    ) : (
      pillBody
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
