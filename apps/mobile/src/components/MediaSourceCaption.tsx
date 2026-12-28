import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";

export function MediaSourceCaption(props: {
  readonly source: string | undefined;
  readonly collapsible?: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  if (!props.source) return null;
  if (!props.collapsible) {
    return (
      <ScrollView
        style={{ maxHeight: 72, flexGrow: 0 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 8 }}
        nestedScrollEnabled
      >
        <AppText selectable className="text-xs text-white/70">
          {props.source}
        </AppText>
      </ScrollView>
    );
  }
  return (
    <View className="border-t border-white/10 bg-black">
      {expanded ? (
        <View className="px-4 py-2">
          <ScrollView
            style={{ maxHeight: 96, flexGrow: 0 }}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            <AppText selectable className="text-xs leading-relaxed text-white/80">
              {props.source}
            </AppText>
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Collapse")}
            onPress={() => setExpanded(false)}
            hitSlop={8}
            className="mt-1 flex-row items-center justify-end gap-1 py-0.5 active:opacity-70"
          >
            <AppText className="text-xs text-white/60">{gt("Collapse")}</AppText>
            <SymbolView name="chevron.down" size={11} tintColor="#ffffff99" type="monochrome" />
          </Pressable>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Expand")}
          onPress={() => setExpanded(true)}
          className="min-h-9 flex-row items-center gap-2 px-4 py-1.5 active:opacity-75"
        >
          <AppText className="min-w-0 flex-1 text-xs text-white/70" numberOfLines={1}>
            {props.source}
          </AppText>
          <SymbolView name="chevron.up" size={11} tintColor="#ffffff99" type="monochrome" />
        </Pressable>
      )}
    </View>
  );
}
