import * as Haptics from "expo-haptics";
import { Pressable, type GestureResponderEvent } from "react-native";
import Animated from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useSpringPressScale } from "../../components/ui/MotionPrimitives";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";

export interface ActionPillButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  readonly customIcon?: React.ReactNode;
  readonly tone?: "primary" | "secondary";
  readonly size?: "sm" | "md";
  readonly loading?: boolean;
  readonly disabled?: boolean;
  readonly haptics?: boolean;
  readonly onPress: (event: GestureResponderEvent) => void;
}

/** Shared compact pill CTA used consistently across Bots, Projects, Sessions, Schedules, and sheets. */
export function ActionPillButton(props: ActionPillButtonProps) {
  const tone = props.tone ?? "secondary";
  const size = props.size ?? "sm";
  const isDisabled = Boolean(props.disabled || props.loading);
  const iconSize = size === "md" ? 16 : 14;
  const { animatedStyle, onPressIn, onPressOut } = useSpringPressScale(
    MOBILE_PRESS_SCALE.pill,
    isDisabled,
  );

  const containerClass =
    tone === "primary"
      ? isDisabled
        ? "bg-subtle-strong"
        : "bg-primary"
      : isDisabled
        ? "border border-border bg-subtle opacity-50"
        : "border border-border bg-subtle";

  const textClass =
    tone === "primary"
      ? isDisabled
        ? "font-t3-bold text-foreground-muted"
        : "font-t3-bold text-primary-foreground"
      : isDisabled
        ? "font-t3-medium text-foreground-muted"
        : "font-t3-medium text-foreground";

  const iconTintClass =
    tone === "primary"
      ? isDisabled
        ? "accent-foreground-muted"
        : "accent-primary-foreground"
      : isDisabled
        ? "accent-foreground-muted"
        : "accent-icon";

  return (
    <Animated.View style={animatedStyle} className="shrink-0">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityState={{ disabled: isDisabled, busy: Boolean(props.loading) }}
        disabled={isDisabled}
        hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        onPress={(event) => {
          if (props.haptics !== false) void Haptics.selectionAsync().catch(() => {});
          props.onPress(event);
        }}
        className={cn(
          "shrink-0 flex-row items-center justify-center gap-1 active:opacity-85",
          size === "md"
            ? "min-h-[36px] rounded-full px-3.5 py-1.5"
            : "min-h-[32px] rounded-full px-3 py-1",
          containerClass,
        )}
      >
        {props.loading ? (
          <AppActivityIndicator colorClassName={iconTintClass} />
        ) : (
          (props.customIcon ??
          (props.icon ? (
            <SymbolView name={props.icon} size={iconSize} tintColorClassName={iconTintClass} />
          ) : null))
        )}
        <Text textRole="caption" numberOfLines={1} className={textClass}>
          {props.label}
        </Text>
      </Pressable>
    </Animated.View>
  );
}
