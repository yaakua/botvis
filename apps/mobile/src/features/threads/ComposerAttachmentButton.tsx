import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles: boolean;
  readonly onPickMedia: () => Promise<void>;
  readonly onPickFiles: () => Promise<void>;
}) {
  const gt = useGT();
  const { scale } = useAndroidControlSizing();
  const iconSize = Math.round((props.size === "large" ? 23 : 19) * scale);
  const buttonWidthClass = props.size === "large" ? "w-[42px]" : "w-[36px]";

  return (
    <View className="shrink-0 flex-row items-center pl-1">
      <Pressable
        accessibilityLabel={gt("Photo Library")}
        accessibilityRole="button"
        accessibilityState={{ disabled: props.disabled }}
        className={`h-[44px] ${buttonWidthClass} shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50`}
        disabled={props.disabled}
        hitSlop={4}
        onPress={() => void props.onPickMedia()}
      >
        <SymbolView
          name="photo"
          size={iconSize}
          weight="regular"
          tintColorClassName="accent-icon"
          type="monochrome"
        />
      </Pressable>
      {props.supportsFiles ? (
        <Pressable
          accessibilityLabel={gt("Choose Files")}
          accessibilityRole="button"
          accessibilityState={{ disabled: props.disabled }}
          className={`h-[44px] ${buttonWidthClass} shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50`}
          disabled={props.disabled}
          hitSlop={4}
          onPress={() => void props.onPickFiles()}
        >
          <SymbolView
            name="folder"
            size={iconSize}
            weight="regular"
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </View>
  );
}
