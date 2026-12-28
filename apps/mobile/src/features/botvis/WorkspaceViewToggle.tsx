import * as Haptics from "expo-haptics";
import { Pressable, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

export function WorkspaceViewToggle<Mode extends string>(props: {
  readonly value: Mode;
  readonly options: ReadonlyArray<{
    readonly value: Mode;
    readonly label: string;
    readonly accessibilityLabel: string;
  }>;
  readonly onChange: (mode: Mode) => void;
}) {
  return (
    <View
      accessibilityRole="tablist"
      className="min-w-0 shrink flex-row rounded-full border border-border-subtle/80 bg-screen/80 p-[3px]"
    >
      {props.options.map((option) => {
        const selected = props.value === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={option.accessibilityLabel}
            hitSlop={{ top: 7, bottom: 7 }}
            onPress={() => {
              if (selected) return;
              void Haptics.selectionAsync().catch(() => {});
              props.onChange(option.value);
            }}
            className={cn(
              "min-h-[30px] shrink items-center justify-center rounded-full border px-3.5 py-1 active:opacity-75",
              selected ? "border-border/80 bg-card-alt" : "border-transparent",
            )}
          >
            <AppText
              textRole="caption"
              className={cn(
                "text-center",
                selected
                  ? "font-t3-semibold text-foreground"
                  : "font-t3-medium text-foreground-muted",
              )}
            >
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}
