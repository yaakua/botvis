import * as Dialog from "../../components/ui/Dialog";
import { MorphingSymbol, useSpringPressScale } from "../../components/ui/MotionPrimitives";
import { useGT } from "gt-react-native";
import { memo, useState } from "react";
import { Pressable, type ColorValue } from "react-native";
import Animated from "react-native-reanimated";

import { useDeadlinePassed } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";

const COPY_FEEDBACK_DURATION_MS = 1200;

export const CopyTextButton = memo(function CopyTextButton(props: {
  readonly accessibilityLabel: string;
  readonly text: string;
  readonly onCopy?: () => Promise<void>;
  /** Lets a long-press menu wrap the button (`Menu` injects it on Android). */
  readonly onLongPress?: () => void;
  readonly tintColor?: ColorValue;
  readonly copiedTintColor?: ColorValue;
  readonly backgroundColor?: ColorValue;
  readonly borderColor?: ColorValue;
  readonly iconSize?: number;
  readonly buttonSize?: number;
}) {
  const gt = useGT();
  const [copiedAtMs, setCopiedAtMs] = useState<number | null>(null);
  const feedbackEnded = useDeadlinePassed(
    copiedAtMs === null ? null : copiedAtMs + COPY_FEEDBACK_DURATION_MS,
  );
  const copied = copiedAtMs !== null && !feedbackEnded;
  const isDisabled = props.text.length === 0;
  const { animatedStyle, onPressIn, onPressOut } = useSpringPressScale(
    MOBILE_PRESS_SCALE.icon,
    isDisabled,
  );

  return (
    <Animated.View style={animatedStyle}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copied ? gt("Copied") : props.accessibilityLabel}
        disabled={isDisabled}
        hitSlop={8}
        onLongPress={props.onLongPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        onPress={async () => {
          try {
            if (props.onCopy) await props.onCopy();
            else if (!(await tryCopyTextWithHaptic(props.text))) {
              Dialog.alert(gt("Could not copy"), gt("Try again."));
              return;
            }
          } catch {
            Dialog.alert(gt("Could not copy"), gt("Try again."));
            return;
          }
          setCopiedAtMs(Date.now());
        }}
        style={({ pressed }) => ({
          width: props.buttonSize ?? 30,
          height: props.buttonSize ?? 30,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 9,
          borderWidth: props.borderColor ? 1 : 0,
          borderColor: props.borderColor,
          backgroundColor: props.backgroundColor,
          opacity: pressed ? 0.72 : 1,
        })}
      >
        <MorphingSymbol
          active={copied}
          idleName={{ ios: "doc.on.doc", android: "content_copy" }}
          activeName={{ ios: "checkmark", android: "check" }}
          size={props.iconSize ?? 13}
          idleTintColor={props.tintColor}
          activeTintColor={props.copiedTintColor ?? props.tintColor}
          idleTintColorClassName={props.tintColor ? undefined : "accent-foreground"}
          activeTintColorClassName={props.tintColor ? undefined : "accent-foreground"}
          type="monochrome"
        />
      </Pressable>
    </Animated.View>
  );
});
