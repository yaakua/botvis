import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown, FadeOutDown } from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useSpringPressScale } from "../../components/ui/MotionPrimitives";
import { cn } from "../../lib/cn";
import { MOBILE_PRESS_SCALE } from "../../lib/designTokens";
import { useBotvisMobileText } from "./i18n";
import type { MobileQuickSwitchItem } from "./useMobileSessionQuickSwitch";

export interface SessionQuickSwitchPillProps {
  readonly nextItem: MobileQuickSwitchItem;
  readonly remainingCount: number;
  readonly onJumpNext: () => void;
  readonly onOpenAllSessions: () => void;
}

export function SessionQuickSwitchPill(props: SessionQuickSwitchPillProps) {
  const t = useBotvisMobileText();
  const nextScale = useSpringPressScale(MOBILE_PRESS_SCALE.button);
  const listScale = useSpringPressScale(MOBILE_PRESS_SCALE.button);
  const isApproval = props.nextItem.entry.tone === "pending_approval";
  const countText = props.remainingCount > 99 ? "99+" : String(props.remainingCount);
  const actionLabel = isApproval
    ? t("Next action", "下一条待处理")
    : t("Next unread", "下一条未读");

  return (
    <Animated.View
      entering={FadeInDown.duration(180)}
      exiting={FadeOutDown.duration(130)}
      pointerEvents="box-none"
      className="mb-1.5 flex-row justify-end px-3"
    >
      <View
        className={cn(
          "flex-row items-center overflow-hidden rounded-full border bg-card shadow-md",
          isApproval ? "border-amber-500/40" : "border-emerald-500/40",
        )}
      >
        <Animated.View style={listScale.animatedStyle}>
          <Pressable
            testID="session-quick-switch-list-btn"
            accessibilityRole="button"
            accessibilityLabel={t(
              "View {count} unread or pending sessions",
              "查看全部 {count} 条待处理或未读会话",
            ).replace("{count}", countText)}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 2 }}
            onPressIn={listScale.onPressIn}
            onPressOut={listScale.onPressOut}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onOpenAllSessions();
            }}
            className={cn(
              "min-h-[38px] flex-row items-center gap-1.5 border-r border-border-subtle px-3 py-2 active:opacity-75",
              isApproval ? "bg-adaptive-amber-500-a12-a16" : "bg-adaptive-emerald-500-a12-a16",
            )}
          >
            <View
              className={cn(
                "size-2 shrink-0 rounded-full",
                isApproval ? "bg-adaptive-amber-700-400" : "bg-adaptive-emerald-600-400",
              )}
            />
            <Text
              allowFontScaling={false}
              className={cn(
                "font-t3-bold text-[12px] tabular-nums",
                isApproval ? "text-adaptive-amber-700-300" : "text-adaptive-emerald-700-300",
              )}
            >
              {countText}
            </Text>
          </Pressable>
        </Animated.View>

        <Animated.View style={nextScale.animatedStyle}>
          <Pressable
            testID="session-quick-switch-next-btn"
            accessibilityRole="button"
            accessibilityLabel={`${actionLabel}: ${props.nextItem.ownerName}`}
            hitSlop={{ top: 6, bottom: 6, left: 2, right: 6 }}
            onPressIn={nextScale.onPressIn}
            onPressOut={nextScale.onPressOut}
            onPress={() => {
              void Haptics.selectionAsync().catch(() => {});
              props.onJumpNext();
            }}
            className="min-h-[38px] flex-row items-center gap-1.5 pr-2.5 pl-3 py-2 active:opacity-75"
          >
            <Text
              allowFontScaling={false}
              className="font-t3-semibold text-[12.5px] text-foreground"
            >
              {actionLabel}
            </Text>
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              className="max-w-[92px] text-[11.5px] text-foreground-muted"
            >
              {props.nextItem.ownerName}
            </Text>
            <SymbolView
              name="chevron.right"
              size={11}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        </Animated.View>
      </View>
    </Animated.View>
  );
}
