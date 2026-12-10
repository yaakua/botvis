import { useNavigation } from "@react-navigation/native";
import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { BotvisLogoMark } from "../../components/BotvisLogoMark";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLanguagePreference } from "../../i18n/I18nProvider";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { cn } from "../../lib/cn";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { useBotvisMobileText } from "./i18n";
import {
  closeQuickSettingsDrawer,
  usePrimaryBotvisEnvironment,
  useQuickSettingsDrawerOpen,
} from "./state";

interface QuickSettingItem {
  readonly id: string;
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly subtitle?: string;
  readonly value?: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

function DrawerRow(props: { readonly item: QuickSettingItem; readonly isLast: boolean }) {
  const { item } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{ disabled: item.disabled }}
      disabled={item.disabled}
      onPress={item.onPress}
      className={cn(
        "flex-row items-center gap-3 px-3.5 py-3 active:opacity-70",
        !props.isLast && "border-b border-border-subtle",
        item.disabled && "opacity-45",
      )}
    >
      <View className="size-8 items-center justify-center rounded-xl bg-subtle">
        <SymbolView name={item.icon} size={17} tintColorClassName="accent-icon" />
      </View>
      <View className="min-w-0 flex-1">
        <Text textRole="footnote" numberOfLines={1} className="font-t3-medium text-foreground">
          {item.label}
        </Text>
        {item.subtitle ? (
          <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
            {item.subtitle}
          </Text>
        ) : null}
      </View>
      {item.value ? (
        <Text textRole="caption" className="text-foreground-muted">
          {item.value}
        </Text>
      ) : null}
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

export function QuickSettingsDrawer() {
  const visible = useQuickSettingsDrawerOpen();
  const navigation = useNavigation();
  const t = useBotvisMobileText();
  const { width: windowWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(windowWidth * 0.82), 320);

  const primaryEnv = usePrimaryBotvisEnvironment();
  const languagePreference = useLanguagePreference();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const noServerTargets = selectedTargets.length === 0;
  const envCount = Object.keys(savedConnectionsById).length;

  const [prevVisible, setPrevVisible] = useState(visible);
  const [mounted, setMounted] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setMounted(true);
    }
  }
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives drawer slide animation and unmounts on completion
  useEffect(() => {
    if (visible && mounted) {
      Animated.timing(progress, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    } else if (!visible && mounted) {
      Animated.timing(progress, {
        toValue: 0,
        duration: 180,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          setMounted(false);
        }
      });
    }
  }, [mounted, progress, visible]);

  if (!mounted) {
    return null;
  }

  const navigateDirect = (
    route:
      | "Settings"
      | "SettingsEnvironments"
      | "SettingsLanguage"
      | "SettingsAppearance"
      | "SettingsFollowUp"
      | "SettingsVoice"
      | "SettingsProviderAccounts"
      | "SettingsAbout",
  ) => {
    void Haptics.selectionAsync();
    closeQuickSettingsDrawer();
    navigation.navigate(route);
  };

  const languageValue =
    languagePreference === SYSTEM_LANGUAGE || !SUPPORTED_LOCALES.includes(languagePreference)
      ? t("System", "跟随系统")
      : nativeLanguageName(languagePreference);

  const envStatusText = primaryEnv.isConnected
    ? t("Connected", "已连接")
    : primaryEnv.isConnecting
      ? t("Connecting...", "连接中...")
      : primaryEnv.hasConnections
        ? t("Offline", "离线")
        : t("No host connected", "未连接主机");
  const envDotClass = primaryEnv.isConnected
    ? "bg-emerald-500"
    : primaryEnv.isConnecting
      ? "bg-amber-500"
      : "bg-foreground-tertiary";

  const preferencesItems: ReadonlyArray<QuickSettingItem> = [
    {
      id: "language",
      icon: "globe",
      label: t("Language", "语言"),
      value: languageValue,
      onPress: () => navigateDirect("SettingsLanguage"),
    },
    {
      id: "appearance",
      icon: "paintbrush",
      label: t("Appearance", "外观"),
      onPress: () => navigateDirect("SettingsAppearance"),
    },
    {
      id: "chat",
      icon: "bubble.left.and.bubble.right",
      label: t("Chat", "对话偏好"),
      onPress: () => navigateDirect("SettingsFollowUp"),
    },
    {
      id: "voice",
      icon: "mic",
      label: t("Voice", "语音输入"),
      onPress: () => navigateDirect("SettingsVoice"),
    },
  ];

  const systemItems: ReadonlyArray<QuickSettingItem> = [
    {
      id: "providers",
      icon: "person.crop.circle",
      label: t("Providers", "智能体提供方"),
      disabled: noServerTargets,
      onPress: () => navigateDirect("SettingsProviderAccounts"),
    },
    {
      id: "all-settings",
      icon: "gearshape",
      label: t("All Settings", "全部设置"),
      onPress: () => navigateDirect("Settings"),
    },
    {
      id: "about",
      icon: "info.circle",
      label: t("About", "关于 Botvis"),
      onPress: () => navigateDirect("SettingsAbout"),
    },
  ];

  const backdropOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-drawerWidth, 0],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={closeQuickSettingsDrawer}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 flex-row">
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: "rgba(0, 0, 0, 0.38)", opacity: backdropOpacity },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("Close sidebar", "关闭侧边栏")}
              className="flex-1"
              onPress={closeQuickSettingsDrawer}
            />
          </Animated.View>

          <Animated.View
            style={{
              width: drawerWidth,
              height: "100%",
              transform: [{ translateX }],
            }}
          >
            <View className="flex-1 border-r border-border-subtle bg-screen shadow-2xl">
              <SafeAreaView edges={["top", "bottom", "left"]} style={{ flex: 1 }}>
                {/* Drawer Header */}
                <View className="flex-row items-center justify-between px-4 pt-3 pb-3">
                  <View className="flex-row items-center gap-2.5">
                    <BotvisLogoMark size={26} />
                    <View>
                      <Text textRole="headline" className="font-t3-bold text-foreground">
                        Botvis
                      </Text>
                      <Text textRole="micro" className="text-foreground-muted">
                        {t("Quick Settings", "快捷设置")}
                      </Text>
                    </View>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Close sidebar", "关闭侧边栏")}
                    hitSlop={8}
                    onPress={closeQuickSettingsDrawer}
                    className="size-8 items-center justify-center rounded-full bg-subtle active:opacity-70"
                  >
                    <SymbolView name="xmark" size={13} tintColorClassName="accent-icon-muted" />
                  </Pressable>
                </View>

                <ScrollView
                  showsVerticalScrollIndicator={false}
                  className="flex-1"
                  contentContainerClassName="gap-4 px-4 pt-1 pb-6"
                >
                  {/* Host / Environments Card */}
                  <View className="gap-1.5">
                    <Text textRole="micro" className="px-1 font-t3-medium text-foreground-muted">
                      {t("ENVIRONMENT", "运行环境")}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("Manage Environments", "管理运行环境")}
                      onPress={() => navigateDirect("SettingsEnvironments")}
                      className="flex-row items-center gap-3 rounded-2xl border border-border-subtle bg-card px-3.5 py-3 active:opacity-75"
                    >
                      <View className="size-8 items-center justify-center rounded-xl bg-subtle">
                        <SymbolView
                          name="desktopcomputer"
                          size={17}
                          tintColorClassName="accent-icon"
                        />
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="font-t3-bold text-foreground"
                        >
                          {primaryEnv.label?.trim() || t("Environments", "运行环境")}
                        </Text>
                        <View className="flex-row items-center gap-1.5">
                          <View className={cn("size-1.5 rounded-full", envDotClass)} />
                          <Text textRole="micro" className="text-foreground-muted">
                            {envStatusText}
                          </Text>
                        </View>
                      </View>
                      <Text textRole="caption" className="text-foreground-muted">
                        {envCount}
                      </Text>
                      <SymbolView
                        name="chevron.right"
                        size={12}
                        tintColorClassName="accent-icon-muted"
                      />
                    </Pressable>
                  </View>

                  {/* Preferences */}
                  <View className="gap-1.5">
                    <Text textRole="micro" className="px-1 font-t3-medium text-foreground-muted">
                      {t("PREFERENCES", "常用设置")}
                    </Text>
                    <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                      {preferencesItems.map((item, index) => (
                        <DrawerRow
                          key={item.id}
                          item={item}
                          isLast={index === preferencesItems.length - 1}
                        />
                      ))}
                    </View>
                  </View>

                  {/* System & Agents */}
                  <View className="gap-1.5">
                    <Text textRole="micro" className="px-1 font-t3-medium text-foreground-muted">
                      {t("SYSTEM", "系统与账号")}
                    </Text>
                    <View className="overflow-hidden rounded-2xl border border-border-subtle bg-card">
                      {systemItems.map((item, index) => (
                        <DrawerRow
                          key={item.id}
                          item={item}
                          isLast={index === systemItems.length - 1}
                        />
                      ))}
                    </View>
                  </View>
                </ScrollView>
              </SafeAreaView>
            </View>
          </Animated.View>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
