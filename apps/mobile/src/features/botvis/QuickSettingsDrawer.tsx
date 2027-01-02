import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useNavigation } from "@react-navigation/native";
import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useMemo, useState } from "react";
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

import {
  threadPerformance,
  performanceLines,
} from "@t3tools/client-runtime/state/thread-performance";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { BotvisLogoMark } from "../../components/BotvisLogoMark";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useLanguagePreference } from "../../i18n/I18nProvider";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { cn } from "../../lib/cn";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { useDefaultAgentSummaryValue } from "../settings/SettingsDefaultAgentRouteScreen";
import { useAppUpdateStatus } from "../updates/useAppUpdateStatus";
import { useNativeAppUpdate } from "../updates/useNativeAppUpdate";
import { AppDiagnosticsSheet } from "./AppDiagnosticsSheet";
import { botvisMobileApi } from "./api";
import { DeveloperCenterSheet } from "./DeveloperCenterSheet";
import { StoreShortcutIcon } from "./StoreShortcutIcon";
import { useBotvisMobileText } from "./i18n";
import {
  resolveMobileDrawerWorkspaceTabs,
  resolveMobileSidebarViewPlacement,
  type MobileWorkspacePrimaryTab,
} from "./sidebarAppearance.logic";
import {
  closeQuickSettingsDrawer,
  useBotvisMobileAppearance,
  usePrimaryBotvisEnvironment,
  useQuickSettingsDrawerOpen,
} from "./state";
import { useAfterModalDismiss } from "./useAfterModalDismiss";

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
      <View className="size-9 items-center justify-center rounded-xl bg-screen">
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

function VersionFooter({ onPress }: { readonly onPress: () => void }) {
  const { versionLabel, status, statusLabel } = useAppUpdateStatus();
  const nativeUpdate = useNativeAppUpdate();
  const t = useBotvisMobileText();
  const nativeAvailable = nativeUpdate.available;
  const footerStatusLabel = nativeAvailable
    ? t(
        `App update v${nativeAvailable.latestVersion} available`,
        `发现新版安装包 v${nativeAvailable.latestVersion}`,
      )
    : statusLabel;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t("About Botvis", "关于 Botvis")}, ${versionLabel}, ${footerStatusLabel}`}
      onPress={onPress}
      className="flex-row items-center gap-3 border-t border-border-subtle px-5 py-3 active:opacity-70"
    >
      <View className="min-w-0 flex-1 gap-1">
        <Text textRole="footnote" className="font-t3-medium text-foreground">
          Botvis {versionLabel}
        </Text>
        <View className="flex-row items-center gap-1.5">
          {nativeAvailable ? (
            <SymbolView
              name="arrow.up.circle"
              size={14}
              tintColorClassName="accent-warning-foreground"
            />
          ) : status === "current" ? (
            <SymbolView
              name="checkmark.circle.fill"
              size={14}
              tintColorClassName="accent-adaptive-emerald-600-400"
            />
          ) : null}
          <Text
            textRole="caption"
            className={cn(
              "shrink",
              nativeAvailable ? "font-t3-medium text-warning-foreground" : "text-foreground-muted",
            )}
          >
            {footerStatusLabel}
          </Text>
        </View>
      </View>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

const DRAWER_CLOSE_DURATION_MS = 180;
const DRAWER_CLOSE_FALLBACK_MS = DRAWER_CLOSE_DURATION_MS + 100;

export function QuickSettingsDrawer() {
  const visible = useQuickSettingsDrawerOpen();
  const primaryEnv = usePrimaryBotvisEnvironment();
  const drawerDismiss = useAfterModalDismiss();
  const [developerCenterOpen, setDeveloperCenterOpen] = useState(false);
  const [privacySheetOpen, setPrivacySheetOpen] = useState(false);

  const [prevVisible, setPrevVisible] = useState(visible);
  const [mounted, setMounted] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setMounted(true);
    }
  }
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives drawer slide animation and guarantees Modal unmount on close
  useEffect(() => {
    let cancelled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    if (visible && mounted) {
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start();
      return () => {
        cancelled = true;
        animation.stop();
      };
    }

    if (!mounted) {
      progress.setValue(0);
      return undefined;
    }

    const finishClose = () => {
      if (cancelled) return;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      setMounted(false);
    };

    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: DRAWER_CLOSE_DURATION_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(finishClose);
    fallbackTimer = setTimeout(finishClose, DRAWER_CLOSE_FALLBACK_MS);

    return () => {
      cancelled = true;
      animation.stop();
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
    };
  }, [mounted, progress, visible]);

  const dismissForNavigation = (action: () => void) => {
    setMounted(false);
    closeQuickSettingsDrawer();
    drawerDismiss.schedule(action);
  };

  return (
    <>
      <Modal
        visible={mounted}
        transparent
        animationType="none"
        statusBarTranslucent
        onRequestClose={closeQuickSettingsDrawer}
        onDismiss={drawerDismiss.onDismiss}
      >
        {mounted ? (
          <QuickSettingsDrawerContent
            progress={progress}
            onDismissForNavigation={dismissForNavigation}
            onOpenDeveloperCenter={() => dismissForNavigation(() => setDeveloperCenterOpen(true))}
            onOpenAppPrivacy={() => dismissForNavigation(() => setPrivacySheetOpen(true))}
          />
        ) : null}
      </Modal>
      <DeveloperCenterSheet
        visible={developerCenterOpen}
        environmentId={primaryEnv.environmentId}
        onClose={() => setDeveloperCenterOpen(false)}
      />
      <AppDiagnosticsSheet
        visible={privacySheetOpen}
        mode="privacy"
        environmentId={primaryEnv.environmentId}
        onClose={() => setPrivacySheetOpen(false)}
      />
    </>
  );
}

function QuickSettingsDrawerContent(props: {
  readonly progress: Animated.Value;
  readonly onDismissForNavigation: (action: () => void) => void;
  readonly onOpenDeveloperCenter: () => void;
  readonly onOpenAppPrivacy: () => void;
}) {
  const { progress, onDismissForNavigation, onOpenDeveloperCenter, onOpenAppPrivacy } = props;
  const navigation = useNavigation();
  const t = useBotvisMobileText();
  const gt = useGT();
  const { width: windowWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(windowWidth * 0.82), 320);

  const primaryEnv = usePrimaryBotvisEnvironment();
  const syncedAppearance = useBotvisMobileAppearance(primaryEnv.environmentId);
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const workspace = useWorkspaceTabs();
  const selectWorkspaceTab = useSelectWorkspaceTab();
  const activeTab: MobileWorkspacePrimaryTab =
    workspace?.state.selectedTab === "projects"
      ? "threads"
      : workspace?.state.selectedTab === "schedules"
        ? "schedules"
        : workspace?.state.selectedTab === "threads"
          ? "threads"
          : "bots";
  const drawerWorkspaceTabs = resolveMobileDrawerWorkspaceTabs(viewPlacement, activeTab);
  const languagePreference = useLanguagePreference();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const defaultAgentValue = useDefaultAgentSummaryValue();
  const noServerTargets = selectedTargets.length === 0;
  const envCount = Object.keys(savedConnectionsById).length;
  const [accountBalanceState, setAccountBalanceState] = useState<{
    readonly environmentId: string;
    readonly data: {
      readonly connected: boolean;
      readonly balanceCredits: number | null;
      readonly frozenCredits: number;
      readonly spentTodayCredits: number;
    } | null;
  } | null>(null);
  const [refreshingCredits, setRefreshingCredits] = useState(false);

  const accountBalance =
    primaryEnv.isConnected &&
    primaryEnv.environmentId &&
    accountBalanceState?.environmentId === primaryEnv.environmentId
      ? accountBalanceState.data
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Botvis official account credit balance when drawer mounts against a connected host
  useEffect(() => {
    const environmentId = primaryEnv.environmentId;
    if (!environmentId || !primaryEnv.isConnected) {
      return;
    }
    let cancelled = false;
    void botvisMobileApi.getAccountBalance(environmentId).then((res) => {
      if (!cancelled) {
        setAccountBalanceState({ environmentId, data: res });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [primaryEnv.environmentId, primaryEnv.isConnected]);

  const handleRefreshCredits = () => {
    const environmentId = primaryEnv.environmentId;
    if (!environmentId || !primaryEnv.isConnected || refreshingCredits) return;
    void Haptics.selectionAsync();
    setRefreshingCredits(true);
    void botvisMobileApi
      .refreshAccountWallet(environmentId)
      .then((res) => {
        if (res) {
          setAccountBalanceState({ environmentId, data: res });
        }
      })
      .finally(() => {
        setRefreshingCredits(false);
      });
  };

  const navigateDirect = (
    route:
      | "Settings"
      | "SettingsEnvironments"
      | "SettingsUsage"
      | "SettingsArchive"
      | "SettingsLanguage"
      | "SettingsAppearance"
      | "SettingsFollowUp"
      | "SettingsVoice"
      | "SettingsDefaultAgent"
      | "SettingsProviderAccounts"
      | "SettingsAbout",
  ) => {
    void Haptics.selectionAsync();
    onDismissForNavigation(() => navigation.navigate(route));
  };

  const handleSelectWorkspaceView = (tab: MobileWorkspacePrimaryTab) => {
    void Haptics.selectionAsync();
    closeQuickSettingsDrawer();
    selectWorkspaceTab(tab);
  };

  const viewTabMeta: Record<
    MobileWorkspacePrimaryTab,
    { readonly icon: AppSymbolName; readonly label: string }
  > = {
    bots: { icon: "robot", label: t("Bots", "Bot") },
    threads: { icon: "text.bubble", label: t("Sessions", "会话") },
    schedules: { icon: "calendar.badge.clock", label: t("Schedules", "定时任务") },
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
      id: "usage",
      icon: "chart.bar.xaxis",
      label: t("Usage & Limits", "用量与限额"),
      disabled: noServerTargets,
      onPress: () => navigateDirect("SettingsUsage"),
    },
    {
      id: "archived",
      icon: "archivebox",
      label: t("Archived Sessions", "已归档会话"),
      disabled: noServerTargets,
      onPress: () => navigateDirect("SettingsArchive"),
    },
    {
      id: "default-agent",
      icon: "robot",
      label: t("Default Agent", "默认智能体"),
      value: defaultAgentValue,
      disabled: noServerTargets,
      onPress: () => navigateDirect("SettingsDefaultAgent"),
    },
    {
      id: "providers",
      icon: "person.crop.circle",
      label: t("Providers", "智能体提供方"),
      disabled: noServerTargets,
      onPress: () => navigateDirect("SettingsProviderAccounts"),
    },
    {
      id: "developer-center",
      icon: "chart.bar.xaxis",
      label: t("Developer Center", "开发者中心"),
      disabled: noServerTargets,
      onPress: () => {
        void Haptics.selectionAsync();
        onOpenDeveloperCenter();
      },
    },
    {
      id: "app-diagnostics-privacy",
      icon: "exclamationmark.shield",
      label: t("App Reports & Privacy", "应用诊断与隐私"),
      disabled: noServerTargets,
      onPress: () => {
        void Haptics.selectionAsync();
        onOpenAppPrivacy();
      },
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
                  <BotvisLogoMark size={40} />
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
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("ENVIRONMENT", "运行环境")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("Manage Environments", "管理运行环境")}
                    onPress={() => navigateDirect("SettingsEnvironments")}
                    className="flex-row items-center gap-3 rounded-[18px] border border-primary/20 bg-primary/10 px-3.5 py-4 active:opacity-75"
                  >
                    <View className="size-9 items-center justify-center rounded-xl bg-screen">
                      <SymbolView
                        name="desktopcomputer"
                        size={19}
                        tintColorClassName="accent-primary-text"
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

                  {/* Botvis Official Account & Credits Card (mirrors PC More Menu) */}
                  {primaryEnv.isConnected && accountBalance ? (
                    <View className="flex-row items-center gap-3 rounded-[18px] border border-border-subtle bg-card px-3.5 py-3">
                      <View className="size-9 items-center justify-center rounded-xl bg-screen">
                        <SymbolView
                          name="person.crop.circle"
                          size={18}
                          tintColorClassName={
                            accountBalance.connected ? "accent-primary-text" : "accent-icon-muted"
                          }
                        />
                      </View>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="font-t3-semibold text-foreground"
                        >
                          {accountBalance.connected
                            ? t("Botvis Credits", "Botvis 积分账户")
                            : t("Botvis Account", "Botvis 官网账号")}
                        </Text>
                        <Text
                          textRole="micro"
                          numberOfLines={1}
                          className="tabular-nums text-foreground-muted"
                        >
                          {!accountBalance.connected
                            ? t(
                                "Sign in on host desktop to sync credits",
                                "在主机端登录可同步积分与云端能力",
                              )
                            : accountBalance.balanceCredits === null
                              ? refreshingCredits
                                ? gt("Syncing…")
                                : gt("Unavailable")
                              : t(
                                  `${Math.round(accountBalance.balanceCredits).toLocaleString()} credits · Today ${Math.round(accountBalance.spentTodayCredits).toLocaleString()}`,
                                  `可用 ${Math.round(accountBalance.balanceCredits).toLocaleString()} 积分 · 今日 ${Math.round(accountBalance.spentTodayCredits).toLocaleString()}`,
                                )}
                        </Text>
                      </View>
                      {accountBalance.connected ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("Refresh credits", "刷新积分")}
                          disabled={refreshingCredits}
                          hitSlop={8}
                          onPress={handleRefreshCredits}
                          className={cn(
                            "size-8 items-center justify-center rounded-full bg-subtle active:opacity-70",
                            refreshingCredits && "opacity-50",
                          )}
                        >
                          <SymbolView
                            name="arrow.clockwise"
                            size={13}
                            tintColorClassName="accent-icon-muted"
                          />
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>

                <SelectedThreadPerformance />
                {/* Relocated Workspace Views (when optional tabs are hidden in PC Appearance) */}
                {drawerWorkspaceTabs.length > 0 ? (
                  <View className="gap-1.5">
                    <Text
                      textRole="caption"
                      className="px-1 font-t3-semibold text-foreground-muted"
                    >
                      {t("WORKSPACE VIEWS", "工作区视图")}
                    </Text>
                    <View className="overflow-hidden rounded-[18px] border border-border-subtle bg-card">
                      {drawerWorkspaceTabs.map((tab, index) => {
                        const meta = viewTabMeta[tab];
                        const selected = !workspace?.settingsOpen && activeTab === tab;
                        const isLastRow = index === drawerWorkspaceTabs.length - 1;
                        return (
                          <Pressable
                            key={tab}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            onPress={() => handleSelectWorkspaceView(tab)}
                            className={cn(
                              "flex-row items-center gap-3 px-3.5 py-3 active:opacity-70",
                              !isLastRow && "border-b border-border-subtle",
                              selected && "bg-primary/[0.08]",
                            )}
                          >
                            <View className="size-9 items-center justify-center rounded-xl bg-screen">
                              <SymbolView
                                name={meta.icon}
                                size={17}
                                tintColorClassName={
                                  selected ? "accent-primary-text" : "accent-icon"
                                }
                              />
                            </View>
                            <Text
                              textRole="footnote"
                              numberOfLines={1}
                              className={cn(
                                "min-w-0 flex-1 text-foreground",
                                selected ? "font-t3-bold" : "font-t3-medium",
                              )}
                            >
                              {meta.label}
                            </Text>
                            {selected ? (
                              <SymbolView
                                name="checkmark"
                                size={13}
                                tintColorClassName="accent-primary-text"
                              />
                            ) : (
                              <SymbolView
                                name="chevron.right"
                                size={12}
                                tintColorClassName="accent-icon-muted"
                              />
                            )}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                {/* Featured Bot Store & Session Center Quick Entries */}
                <View className="gap-2">
                  <Pressable
                    testID="quick-settings-bot-store"
                    accessibilityRole="button"
                    accessibilityLabel={t("AI App Store", "AI 应用商店")}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onDismissForNavigation(() => (navigation as any).navigate("BotStore"));
                    }}
                    className="flex-row items-center gap-3 rounded-[18px] border border-border-subtle bg-card px-3.5 py-3.5 active:opacity-75"
                  >
                    <View className="size-9 items-center justify-center rounded-xl bg-subtle">
                      <StoreShortcutIcon size={18} />
                    </View>
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text
                        textRole="footnote"
                        numberOfLines={1}
                        className="font-t3-bold text-foreground"
                      >
                        {t("AI App Store", "AI 应用商店")}
                      </Text>
                      <Text textRole="micro" numberOfLines={1} className="text-foreground-muted">
                        {t(
                          "Discover & install ready-to-run AI Apps",
                          "发现并一键安装开箱即用的 AI 应用",
                        )}
                      </Text>
                    </View>
                    <SymbolView
                      name="chevron.right"
                      size={12}
                      tintColorClassName="accent-icon-muted"
                    />
                  </Pressable>

                  <View className="overflow-hidden rounded-[18px] border border-border-subtle bg-card">
                    <DrawerRow
                      item={{
                        id: "connectors-mcp",
                        icon: "cable.connector",
                        label: t("Connectors & MCP", "连接器与 MCP"),
                        subtitle: t(
                          "MCP servers, tools & built-in capabilities",
                          "查看与管理 MCP 服务、工具与内置能力",
                        ),
                        onPress: () => {
                          void Haptics.selectionAsync();
                          onDismissForNavigation(() => (navigation as any).navigate("Connectors"));
                        },
                      }}
                      isLast={false}
                    />
                    <DrawerRow
                      item={{
                        id: "data-hub",
                        icon: "internaldrive",
                        label: t("Data Hub", "数据中心"),
                        subtitle: t(
                          "Tables, files, assets & content packages",
                          "查看数据表、文件素材、项目与内容包",
                        ),
                        onPress: () => {
                          void Haptics.selectionAsync();
                          onDismissForNavigation(() => (navigation as any).navigate("DataHub"));
                        },
                      }}
                      isLast={false}
                    />
                    <DrawerRow
                      item={{
                        id: "session-center",
                        icon: "bubble.left.and.bubble.right",
                        label: t("Session Center", "会话中心"),
                        subtitle: t(
                          "Recent, by project, tasks & All Sessions",
                          "查看最近、按项目、任务与所有历史会话",
                        ),
                        onPress: () => {
                          void Haptics.selectionAsync();
                          onDismissForNavigation(() =>
                            (navigation as any).navigate("SessionCenter"),
                          );
                        },
                      }}
                      isLast
                    />
                  </View>
                </View>

                {/* Preferences */}
                <View className="gap-1.5">
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("PREFERENCES", "常用设置")}
                  </Text>
                  <View className="overflow-hidden rounded-[18px] border border-border-subtle bg-card">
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
                  <Text textRole="caption" className="px-1 font-t3-semibold text-foreground-muted">
                    {t("SYSTEM", "系统与账号")}
                  </Text>
                  <View className="overflow-hidden rounded-[18px] border border-border-subtle bg-card">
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
              <VersionFooter onPress={() => navigateDirect("SettingsAbout")} />
            </SafeAreaView>
          </View>
        </Animated.View>
      </View>
    </SafeAreaProvider>
  );
}

function SelectedThreadPerformance() {
  const { selectedThreadDetailRef } = useThreadSelection();
  if (!selectedThreadDetailRef) return null;
  return (
    <PerformanceCard
      key={selectedThreadDetailRef.threadId}
      selectedThreadDetailRef={selectedThreadDetailRef}
    />
  );
}

function PerformanceCard({
  selectedThreadDetailRef,
}: {
  selectedThreadDetailRef: ScopedThreadRef;
}) {
  const t = useBotvisMobileText();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(8);
  const history = useAtomValue(environmentThreadDetails.historyAtom(selectedThreadDetailRef));
  const detail = useQuietThreadStructure(open ? selectedThreadDetailRef : null);
  const zh = t("en", "zh") === "zh";
  const lines = useMemo(
    () =>
      detail
        ? performanceLines(threadPerformance(detail.projection, history.performance), zh)
        : null,
    [detail, history.performance, zh],
  );
  return (
    <View className="gap-2 rounded-[18px] border border-border-subtle bg-card p-4">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setOpen(!open);
          setLimit(8);
        }}
      >
        <Text textRole="footnote" className="font-t3-semibold text-foreground">
          {t("Conversation performance", "会话性能")} {open ? "−" : "+"}
        </Text>
      </Pressable>
      {open && lines && (
        <>
          <Text textRole="footnote" className="text-foreground">
            {lines.title}
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            {lines.summary}
            {"\n"}
            {lines.note}
          </Text>
          {lines.rows.slice(0, limit).map((row) => (
            <View key={row.id} className="gap-1 border-t border-border-subtle pt-2">
              <Text textRole="footnote" className="font-t3-semibold text-foreground">
                {row.title}
              </Text>
              <Text textRole="caption" className="text-foreground-muted">
                {[row.model, row.tokens, row.tools, row.memory].join("\n")}
              </Text>
            </View>
          ))}
          {limit >= lines.rows.length && (
            <EarlierPerformance
              threadRef={selectedThreadDetailRef}
              onLoad={() => setLimit(limit + 8)}
            />
          )}
          {limit < lines.rows.length && (
            <Pressable accessibilityRole="button" onPress={() => setLimit(limit + 8)}>
              <Text textRole="footnote" className="text-foreground">
                {t("Show earlier turns", "显示更早轮次")}
              </Text>
            </Pressable>
          )}
        </>
      )}
    </View>
  );
}

function EarlierPerformance({
  threadRef,
  onLoad,
}: {
  threadRef: ScopedThreadRef;
  onLoad: () => void;
}) {
  const t = useBotvisMobileText();
  const history = useAtomValue(environmentThreadDetails.historyAtom(threadRef));
  const earlier = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  if (!history.hasMoreHistory && !history.error) return null;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={history.loading}
      onPress={() => {
        onLoad();
        void earlier({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        });
      }}
    >
      <Text textRole="footnote" className="text-foreground">
        {history.error
          ? t("Retry loading", "加载失败，重试")
          : t("Load earlier history", "加载更早记录并统计")}
      </Text>
    </Pressable>
  );
}
