import { resolveHiddenViewsMoreMenuBadge } from "@t3tools/client-runtime/state/workspace-badges";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Modal, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BotvisLogoMark } from "../../components/BotvisLogoMark";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { useBotvisMobileText } from "./i18n";
import { resolveMobileSidebarViewPlacement } from "./sidebarAppearance.logic";
import {
  openQuickSettingsDrawer,
  setBotvisUnreadFilterOnly,
  setSelectedBotvisEnvironmentId,
  useBotvisHeaderSummary,
  useBotvisMobileAppearance,
  useBotvisUnreadFilterOnly,
  usePrimaryBotvisEnvironment,
  useWorkspaceTabStatusBadges,
  type BotvisEnvironmentOption,
} from "./state";
import { TAB_STATUS_BADGE_COLORS } from "./tabStatus.logic";
import { useAfterModalDismiss } from "./useAfterModalDismiss";

const BRAND_MAX_FONT_SCALE = 1.25;

function connectionDotClassName(connectionState: string): string {
  if (connectionState === "connected") {
    return "bg-emerald-500";
  }
  if (connectionState === "connecting" || connectionState === "reconnecting") {
    return "bg-amber-500";
  }
  return "bg-foreground-tertiary";
}

function connectionStatusLabel(
  connectionState: string,
  t: (en: string, zh: string) => string,
): string {
  if (connectionState === "connected") {
    return t("Connected", "已连接");
  }
  if (connectionState === "connecting" || connectionState === "reconnecting") {
    return t("Connecting...", "连接中...");
  }
  return t("Offline", "离线");
}

function EnvironmentSwitcherModal(props: {
  readonly visible: boolean;
  readonly environments: ReadonlyArray<BotvisEnvironmentOption>;
  readonly selectedEnvironmentId: string | null;
  readonly onSelect: (env: BotvisEnvironmentOption) => void;
  readonly onManageEnvironments: () => void;
  readonly onClose: () => void;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const t = useBotvisMobileText();
  const insets = useSafeAreaInsets();
  const topOffset = insets.top + (Platform.OS === "ios" ? 52 : 56);

  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="fade"
      onRequestClose={props.onClose}
      onDismiss={props.onDismiss}
    >
      {props.visible ? (
        <View className="flex-1 bg-black/25">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Close environment switcher", "关闭设备切换菜单")}
            className="absolute inset-0"
            onPress={props.onClose}
          />
          <View
            style={{ marginTop: topOffset, marginLeft: 16, maxWidth: 292 }}
            className="overflow-hidden rounded-[22px] border border-border bg-card shadow-lg"
          >
            <View className="px-4 pt-3 pb-1.5">
              <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                {t("Switch Environment", "切换运行设备")}
              </Text>
            </View>

            {props.environments.length === 0 ? (
              <View className="px-4 py-3">
                <Text textRole="footnote" className="text-foreground-muted">
                  {t("No environments configured yet.", "暂未配置运行环境。")}
                </Text>
              </View>
            ) : (
              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: 280 }}
                contentContainerClassName="gap-1 px-2 pb-2"
              >
                {props.environments.map((env) => {
                  const isSelected = env.environmentId === props.selectedEnvironmentId;
                  const statusText = connectionStatusLabel(env.connectionState, t);
                  return (
                    <Pressable
                      key={env.environmentId}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      onPress={() => props.onSelect(env)}
                      className={cn(
                        "flex-row items-center gap-2.5 rounded-2xl px-3 py-2.5 active:opacity-75",
                        isSelected ? "bg-subtle" : "bg-transparent",
                      )}
                    >
                      <View
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          connectionDotClassName(env.connectionState),
                        )}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className={cn(
                            isSelected
                              ? "font-t3-bold text-foreground"
                              : "font-t3-medium text-foreground",
                          )}
                        >
                          {env.label}
                        </Text>
                        <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                          {statusText}
                        </Text>
                      </View>
                      {isSelected ? (
                        <SymbolView
                          name="checkmark"
                          size={14}
                          tintColorClassName="accent-primary-text"
                        />
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}

            <View className="border-t border-border-subtle px-2 py-1.5">
              <Pressable
                accessibilityRole="button"
                onPress={props.onManageEnvironments}
                className="flex-row items-center gap-2 rounded-xl px-3 py-2.5 active:opacity-75"
              >
                <View className="size-4.5 items-center justify-center rounded-full border border-foreground-muted">
                  <SymbolView name="plus" size={10} tintColorClassName="accent-icon-muted" />
                </View>
                <Text textRole="footnote" className="font-t3-medium text-foreground">
                  {t("Manage Environments...", "管理运行环境...")}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      ) : null}
    </Modal>
  );
}

export function BotsHeaderControls(props: {
  readonly mode?: "bots" | "projects" | "sessions" | "schedules";
  readonly maxWidth?: number;
  readonly onOpenEnvironments: () => void;
}) {
  const mode = props.mode ?? "bots";
  const t = useBotvisMobileText();
  const { scale } = useAndroidControlSizing();
  const { width } = useWindowDimensions();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const syncedAppearance = useBotvisMobileAppearance(primaryEnv.environmentId);
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const tabBadges = useWorkspaceTabStatusBadges();
  const hiddenDrawerBadge = resolveHiddenViewsMoreMenuBadge({
    hiddenViewCounts: viewPlacement.drawerTabs.map((tab) => tabBadges[tab].counts),
  });
  const showHostSwitcherPill = syncedAppearance.hostSwitcherEnabled;
  const headerSummary = useBotvisHeaderSummary();
  const unreadFilterOnly = useBotvisUnreadFilterOnly();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherDismiss = useAfterModalDismiss();

  const deviceLabel =
    primaryEnv.label?.trim() ||
    (primaryEnv.hasConnections ? t("Host", "主机") : t("No Host", "未连接"));
  const shortHostLabel =
    mode === "bots" &&
    primaryEnv.hasConnections &&
    primaryEnv.environmentId !== null &&
    !primaryEnv.isConnected;
  const dotClass = primaryEnv.isConnected
    ? "bg-emerald-500"
    : primaryEnv.isConnecting
      ? "bg-amber-500"
      : "bg-foreground-tertiary";

  const unreadCount = headerSummary.unreadCount;
  const showUnreadPill = mode === "bots" && unreadCount > 0;
  const compactBrand =
    showUnreadPill &&
    (props.maxWidth !== undefined
      ? props.maxWidth < (shortHostLabel ? 240 : 288) * scale
      : width < (shortHostLabel ? 360 : 408) * scale);

  const handleToggleUnreadFilter = () => {
    void Haptics.selectionAsync();
    setBotvisUnreadFilterOnly(!unreadFilterOnly);
  };

  const handleSelectEnvironment = (env: BotvisEnvironmentOption) => {
    void Haptics.selectionAsync();
    setSelectedBotvisEnvironmentId(env.environmentId);
    setSwitcherOpen(false);
  };

  const handleManageEnvironments = () => {
    setSwitcherOpen(false);
    switcherDismiss.schedule(() => props.onOpenEnvironments());
  };

  return (
    <View
      className="min-w-0 flex-row items-center gap-1.5"
      style={props.maxWidth !== undefined ? { maxWidth: props.maxWidth } : undefined}
    >
      <Pressable
        testID="botvis-quick-settings-trigger"
        accessibilityRole="button"
        accessibilityLabel={
          hiddenDrawerBadge
            ? `${t("Open Botvis quick settings", "打开 Botvis 快捷设置侧边栏")} (${hiddenDrawerBadge.count})`
            : t("Open Botvis quick settings", "打开 Botvis 快捷设置侧边栏")
        }
        accessibilityHint={t("Opens the quick settings sidebar", "展开常用设置快捷侧边栏")}
        hitSlop={{ left: 3, right: 3, top: 12, bottom: 12 }}
        onPress={() => {
          void Haptics.selectionAsync();
          openQuickSettingsDrawer();
        }}
        className="shrink-0 flex-row items-center gap-1.5 active:opacity-70"
      >
        <View className="relative">
          <BotvisLogoMark size={Math.round((compactBrand ? 28 : 22) * scale)} />
          {hiddenDrawerBadge ? (
            <View
              testID="botvis-quick-settings-badge"
              pointerEvents="none"
              style={{ backgroundColor: TAB_STATUS_BADGE_COLORS[hiddenDrawerBadge.tone] }}
              className="absolute -top-1.5 -right-1.5 min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-screen px-1 py-[1px]"
            >
              <Text
                allowFontScaling={false}
                className="font-t3-bold text-[9.5px] leading-[11px] tabular-nums text-white"
              >
                {hiddenDrawerBadge.text}
              </Text>
            </View>
          ) : null}
        </View>
        {!compactBrand ? (
          <Text
            allowFontScaling={false}
            maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
            className="font-t3-bold text-foreground"
            style={{ fontSize: 18 * scale, letterSpacing: -0.4 * scale }}
          >
            Botvis
          </Text>
        ) : null}
      </Pressable>

      {showHostSwitcherPill ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("Current environment: {name}", "当前运行设备：{name}").replace(
            "{name}",
            deviceLabel,
          )}
          accessibilityHint={t("Switch or manage environments", "切换或管理运行环境")}
          hitSlop={{ left: 3, right: 3, top: 10, bottom: 10 }}
          onPress={() => {
            void Haptics.selectionAsync();
            setSwitcherOpen(true);
          }}
          className={cn(
            "min-w-0 shrink flex-row items-center gap-1 rounded-full border border-border-subtle px-2 py-1 active:opacity-75",
            switcherOpen ? "bg-card" : "bg-subtle",
          )}
        >
          <View className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
          <Text
            allowFontScaling={false}
            numberOfLines={1}
            className="min-w-0 shrink font-t3-medium text-foreground"
            style={{ fontSize: 12 * scale }}
          >
            {shortHostLabel ? t("Host", "主机") : deviceLabel}
          </Text>
          <SymbolView
            name={switcherOpen ? "chevron.up" : "chevron.down"}
            size={Math.round(10 * scale)}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
      ) : null}

      {showUnreadPill ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: unreadFilterOnly }}
          accessibilityLabel={t("{count} unread Bots", "{count} 个未读 Bot").replace(
            "{count}",
            String(unreadCount),
          )}
          accessibilityHint={t("Toggle unread filter", "切换仅看未读")}
          hitSlop={{ left: 3, right: 3, top: 10, bottom: 10 }}
          onPress={handleToggleUnreadFilter}
          className={cn(
            "shrink-0 rounded-full px-2 py-1 active:opacity-75",
            unreadFilterOnly ? "bg-sky-700" : "bg-adaptive-sky-500-a12-a16",
          )}
        >
          <Text
            allowFontScaling={false}
            numberOfLines={1}
            className={cn(
              "font-t3-bold",
              unreadFilterOnly ? "text-white" : "text-adaptive-sky-700-300",
            )}
            style={{ fontSize: 11.5 * scale }}
          >
            {t("{count} Unread", "未读 {count}").replace("{count}", String(unreadCount))}
          </Text>
        </Pressable>
      ) : null}

      <EnvironmentSwitcherModal
        visible={switcherOpen}
        environments={primaryEnv.environments}
        selectedEnvironmentId={primaryEnv.environmentId}
        onSelect={handleSelectEnvironment}
        onManageEnvironments={handleManageEnvironments}
        onClose={() => setSwitcherOpen(false)}
        onDismiss={switcherDismiss.onDismiss}
      />
    </View>
  );
}
