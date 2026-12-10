import type { IconButtonProps } from "./IconButton.types";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import { Pressable } from "react-native";
import Animated from "react-native-reanimated";

import { SymbolView } from "./AppSymbol";
import { useSpringPressScale } from "./MotionPrimitives";

const VARIANT_CLASS_NAMES = {
  standard: ["", "accent-foreground"],
  primary: ["rounded-full bg-primary", "accent-primary-foreground"],
  danger: ["rounded-full bg-danger", "accent-danger-foreground"],
  tonal: ["rounded-full bg-secondary", "accent-secondary-foreground"],
} as const;

export function IconButton(props: IconButtonProps) {
  const variant = props.variant ?? "standard";
  const [containerClassName, iconTintClassName] = VARIANT_CLASS_NAMES[variant];
  const { animatedStyle, onPressIn, onPressOut } = useSpringPressScale(
    MOBILE_PRESS_SCALE.icon,
    Boolean(props.disabled),
  );
  return (
    <Animated.View style={animatedStyle}>
      <Pressable
        onPress={props.onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
        className={cn(
          "size-12 items-center justify-center",
          props.disabled && variant !== "standard"
            ? "rounded-full bg-subtle-strong"
            : containerClassName,
        )}
      >
        <SymbolView
          name={props.icon}
          size={24}
          tintColorClassName={
            props.disabled
              ? "accent-icon-subtle"
              : variant === "standard"
                ? (props.tintColorClassName ?? iconTintClassName)
                : iconTintClassName
          }
        />
      </Pressable>
    </Animated.View>
  );
}
