import { Pressable } from "react-native";
import Animated from "react-native-reanimated";
import type { FloatingActionButtonProps } from "./FloatingActionButton.types";
import { AppText } from "./AppText";
import { SymbolView } from "./AppSymbol";
import { useSpringPressScale } from "./MotionPrimitives";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";

export function FloatingActionButton(props: FloatingActionButtonProps) {
  const { animatedStyle, onPressIn, onPressOut } = useSpringPressScale(MOBILE_PRESS_SCALE.icon);
  return (
    <Animated.View style={[animatedStyle, props.style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.label}
        onPress={props.onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        className={cn(
          "min-h-14 min-w-14 flex-row items-center justify-center gap-2 rounded-2xl px-4",
          props.tone === "primary" ? "bg-primary" : "bg-secondary",
          props.className,
        )}
      >
        <SymbolView
          name={props.icon}
          size={24}
          tintColorClassName={
            props.tone === "primary" ? "accent-primary-foreground" : "accent-secondary-foreground"
          }
        />
        {props.variant === "extended" && props.expanded !== false ? (
          <AppText
            textRole="footnote"
            className={cn(
              props.tone === "primary" ? "text-primary-foreground" : "text-secondary-foreground",
            )}
          >
            {props.label}
          </AppText>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}
