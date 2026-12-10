import { GlassView } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import { withUniwind } from "uniwind";

import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { useSpringPressScale } from "./MotionPrimitives";

const ChipGlass = withUniwind(GlassView, {
  style: { fromClassName: "className" },
  tintColor: { fromClassName: "tintColorClassName", styleProperty: "accentColor" },
});

export function Chip(props: {
  readonly label: string;
  readonly selected?: boolean;
  readonly variant?: "accent" | "neutral";
  readonly icon?: AppSymbolName;
  readonly leading?: ReactNode;
  readonly trailingIcon?: AppSymbolName;
  readonly size?: "small" | "default";
  readonly glass?: boolean;
  readonly colorScheme?: "light" | "dark";
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
}) {
  const small = props.size === "small";
  const neutral = props.variant === "neutral";
  const { animatedStyle, onPressIn, onPressOut } = useSpringPressScale(
    MOBILE_PRESS_SCALE.pill,
    Boolean(props.disabled || !props.onPress),
  );
  const layout = cn(
    "flex-row items-center gap-1.5",
    neutral
      ? small
        ? "rounded-lg px-2.5 py-1"
        : "min-h-7 rounded-lg px-2.5 py-1"
      : small
        ? "rounded-2xl px-3 py-1"
        : "min-h-8 rounded-2xl px-3 py-1.5",
  );
  const iconColor = props.selected
    ? neutral
      ? "accent-icon"
      : "accent-primary-foreground"
    : "accent-icon-muted";
  const content = (
    <>
      {props.leading ? (
        props.leading
      ) : props.icon ? (
        <SymbolView name={props.icon} size={15} tintColorClassName={iconColor} />
      ) : null}
      <AppText
        textRole={small || neutral ? "caption" : "footnote"}
        numberOfLines={small ? undefined : 1}
        className={cn(
          "shrink",
          !small && "max-w-[180px]",
          !small && "font-t3-medium",
          props.selected
            ? neutral
              ? "font-t3-semibold text-foreground"
              : "text-primary-foreground"
            : "text-foreground-muted",
        )}
      >
        {props.label}
      </AppText>
      {props.trailingIcon ? (
        <SymbolView name={props.trailingIcon} size={11} tintColorClassName={iconColor} />
      ) : null}
    </>
  );
  const body =
    props.glass && NATIVE_LIQUID_GLASS_SUPPORTED ? (
      <ChipGlass
        isInteractive
        colorScheme={props.colorScheme}
        tintColorClassName={props.selected && !neutral ? "accent-primary" : undefined}
        className={layout}
      >
        {content}
      </ChipGlass>
    ) : (
      <View
        className={cn(
          layout,
          props.selected
            ? neutral
              ? "border border-border bg-subtle-strong"
              : "bg-primary"
            : neutral
              ? "border border-transparent bg-transparent"
              : small
                ? "bg-grouped-card"
                : "bg-subtle",
        )}
      >
        {content}
      </View>
    );
  return props.onPress ? (
    <Animated.View style={animatedStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityState={{ selected: props.selected, disabled: Boolean(props.disabled) }}
        disabled={props.disabled}
        onPress={props.onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        hitSlop={6}
        className={props.disabled ? "opacity-45" : "active:opacity-85"}
      >
        {body}
      </Pressable>
    </Animated.View>
  ) : (
    body
  );
}
