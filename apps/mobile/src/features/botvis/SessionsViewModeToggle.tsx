import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useBotvisMobileText } from "./i18n";
import type { SessionsViewMode } from "./use-sessions-view-mode";

export function SessionsViewModeToggle(props: {
  readonly value: SessionsViewMode;
  readonly onChange: (mode: SessionsViewMode) => void;
}) {
  const t = useBotvisMobileText();

  const handleSelect = (mode: SessionsViewMode) => {
    if (mode === props.value) return;
    void Haptics.selectionAsync().catch(() => {});
    props.onChange(mode);
  };

  return (
    <View
      accessibilityRole="tablist"
      className="flex-row items-center rounded-full border border-border-subtle bg-subtle p-0.5"
    >
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: props.value === "sessions" }}
        accessibilityLabel={t("Sessions view", "按会话视图")}
        onPress={() => handleSelect("sessions")}
        className={cn(
          "rounded-full px-2.5 py-1 active:opacity-75",
          props.value === "sessions" ? "bg-card" : "bg-transparent",
        )}
      >
        <Text
          textRole="caption"
          className={cn(
            props.value === "sessions"
              ? "font-t3-semibold text-foreground"
              : "font-t3-medium text-foreground-muted",
          )}
        >
          {t("Sessions", "按会话")}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: props.value === "projects" }}
        accessibilityLabel={t("Projects view", "按项目视图")}
        onPress={() => handleSelect("projects")}
        className={cn(
          "rounded-full px-2.5 py-1 active:opacity-75",
          props.value === "projects" ? "bg-card" : "bg-transparent",
        )}
      >
        <Text
          textRole="caption"
          className={cn(
            props.value === "projects"
              ? "font-t3-semibold text-foreground"
              : "font-t3-medium text-foreground-muted",
          )}
        >
          {t("Projects", "按项目")}
        </Text>
      </Pressable>
    </View>
  );
}
