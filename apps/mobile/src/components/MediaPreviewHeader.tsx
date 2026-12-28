import { Pressable, View } from "react-native";

import type { useMediaActions } from "../state/mediaActions";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { MediaActionsMenu } from "./MediaActionsMenu";
import { MediaSourceCaption } from "./MediaSourceCaption";

/** The bar over a full-screen image or video: always dark, whatever the app theme. */
export function MediaPreviewHeader(props: {
  readonly title: string;
  readonly counterText?: string | undefined;
  readonly media?: ReturnType<typeof useMediaActions> | undefined;
  readonly showSourceCaption?: boolean | undefined;
  readonly closeAccessibilityLabel: string;
  readonly onClose: () => void;
}) {
  return (
    <>
      <View className="min-h-14 flex-row items-center gap-2 border-b border-white/10 pl-4 pr-1.5">
        <AppText className="min-w-0 flex-1 font-t3-medium text-base text-white" numberOfLines={1}>
          {props.title}
        </AppText>
        {props.counterText ? (
          <View className="rounded-full bg-white/15 px-2 py-0.5">
            <AppText
              className="font-t3-medium text-xs text-white/90"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {props.counterText}
            </AppText>
          </View>
        ) : null}
        {props.media && props.media.actions.length > 0 ? (
          <MediaActionsMenu media={props.media} inModal />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.closeAccessibilityLabel}
          onPress={props.onClose}
          className="size-12 items-center justify-center active:opacity-70"
        >
          <SymbolView name="xmark" size={20} tintColor="#ffffff" type="monochrome" />
        </Pressable>
      </View>
      {props.showSourceCaption ? <MediaSourceCaption source={props.media?.title} /> : null}
    </>
  );
}
