import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";

type MenuAction = MenuProps["actions"][number];
import { SymbolView } from "../../components/ui/AppSymbol";
import { useBotvisMobileText } from "../botvis/i18n";

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles: boolean;
  readonly onPickMedia: () => Promise<void>;
  readonly onPickFiles: () => Promise<void>;
  readonly onOpenMentionPicker?: (() => void) | undefined;
  readonly onOpenSlashCommands?: (() => void) | undefined;
  readonly quotaSummaryLabel?: string | null | undefined;
  readonly onOpenUsageLimits?: (() => void) | undefined;
}) {
  const gt = useGT();
  const t = useBotvisMobileText();
  const { scale } = useAndroidControlSizing();
  const iconSize = Math.round((props.size === "large" ? 21 : 18) * scale);
  const circleSize = Math.round((props.size === "large" ? 36 : 32) * scale);

  const actions: MenuProps["actions"] = [
    {
      id: "photo",
      title: gt("Photo Library"),
      image: Platform.select({ ios: "photo", android: "ic_menu_gallery" }),
    },
    ...(props.supportsFiles
      ? [
          {
            id: "files",
            title: gt("Choose Files"),
            image: Platform.select({ ios: "folder", android: "ic_menu_upload" }),
          } satisfies MenuAction,
        ]
      : []),
    ...(props.onOpenMentionPicker
      ? [
          {
            id: "mention",
            title: t("Link Project / Bot (@)", "关联项目 / Bot (@)"),
            image: Platform.select({ ios: "at", android: "ic_menu_share" }),
          } satisfies MenuAction,
        ]
      : []),
    ...(props.onOpenSlashCommands
      ? [
          {
            id: "slash",
            title: t("Commands & Skills (/)", "斜杠命令与技能 (/)"),
            image: Platform.select({ ios: "terminal", android: "ic_menu_manage" }),
          } satisfies MenuAction,
        ]
      : []),
    ...(props.quotaSummaryLabel && props.onOpenUsageLimits
      ? [
          {
            id: "usage",
            title: props.quotaSummaryLabel,
            image: Platform.select({
              ios: "gauge.with.dots.needle.67percent",
              android: "ic_menu_info_details",
            }),
          } satisfies MenuAction,
        ]
      : []),
  ];

  const handleAction = (id: string) => {
    if (props.disabled) return;
    switch (id) {
      case "photo":
        void props.onPickMedia();
        break;
      case "files":
        void props.onPickFiles();
        break;
      case "mention":
        props.onOpenMentionPicker?.();
        break;
      case "slash":
        props.onOpenSlashCommands?.();
        break;
      case "usage":
        props.onOpenUsageLimits?.();
        break;
    }
  };

  return (
    <View className="shrink-0 pl-1" style={{ opacity: props.disabled ? 0.45 : 1 }}>
      <Menu
        accessibilityLabel={t("More composer actions", "更多输入操作")}
        actions={actions}
        onPressAction={({ nativeEvent }) => handleAction(nativeEvent.event)}
      >
        <View
          accessibilityLabel={t("More composer actions", "更多输入操作")}
          accessibilityRole="button"
          className="h-[44px] w-[42px] shrink-0 items-center justify-center"
        >
          <View
            style={{ width: circleSize, height: circleSize }}
            className="items-center justify-center rounded-full bg-subtle"
          >
            <SymbolView
              name="plus"
              size={iconSize}
              weight="semibold"
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          </View>
        </View>
      </Menu>
    </View>
  );
}
