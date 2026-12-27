import { WorkspaceNoTabs } from "./WorkspaceNoTabs";
import { WORKSPACE_TAB_LABELS, useEnabledNavigationTabs } from "./navigation-tabs";
import { WorkspaceSettingsList } from "../../settings/SettingsRouteScreen";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { CompactBrandTitle } from "../../../components/CompactBrandTitle";
import { HeaderItemsWidthContext } from "../../../native/header-items-width";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../../native/v5-workspace-context";
import { isDuoDevice } from "../../../lib/device-type";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../../native/native-glass";
import {
  useDeviceType,
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../../native/native-layout-metrics";
import { HomeRouteScreen } from "../../home/HomeRouteScreen";
import { WorkspaceConnectionTitle } from "../../home/WorkspaceConnectionTitle";
import { useAdaptiveWorkspaceLayout } from "../AdaptiveWorkspaceLayout";
import { BotsHeaderControls } from "../../botvis/BotsHeaderControls";
import { QuickSettingsDrawer } from "../../botvis/QuickSettingsDrawer";
import { resolveHiddenViewsMoreMenuBadge } from "@t3tools/client-runtime/state/workspace-badges";
import {
  openQuickSettingsDrawer,
  useBotvisMobileAppearance,
  useWorkspaceTabStatusBadges,
} from "../../botvis/state";
import { resolveMobileSidebarViewPlacement } from "../../botvis/sidebarAppearance.logic";
import { TAB_STATUS_BADGE_COLORS } from "../../botvis/tabStatus.logic";
import { AppText as Text } from "../../../components/ui/AppText";
import { BotsTabScreen } from "../../botvis/BotsTabScreen";
import { SchedulesTabScreen } from "../../botvis/SchedulesTabScreen";
import {
  WorkspaceTabsContext,
  WorkspaceTabsProvider,
  useWorkspaceTabs,
} from "./WorkspaceTabsContext";
import { WorkspaceToolbar } from "./WorkspaceToolbar";
import { useWorkspaceTabDeepLink } from "./useSelectWorkspaceTab";
import { WORKSPACE_DOCK, workspaceDockBottomClearance } from "./workspace-tabs-state";
import { WorkspaceSidebarTabs } from "./WorkspaceSidebarTabs";
import {
  useCompactWorkspaceTabs,
  useSidebarWorkspaceTabs,
  useSystemWorkspaceTabBar,
} from "./useSystemWorkspaceTabBar";
import { openSettings } from "../../settings/settings-navigation";

const TAB_TITLES = WORKSPACE_TAB_LABELS;

function WorkspaceRootTitle(props: {
  readonly columnWidth: number;
  readonly onOpenEnvironments: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { state, settingsOpen } = useWorkspaceTabs()!;
  const headerItemsWidth = use(HeaderItemsWidthContext);
  const enabled = useEnabledNavigationTabs();
  const syncedAppearance = useBotvisMobileAppearance();
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const tabBadges = useWorkspaceTabStatusBadges();
  const hiddenDrawerBadge = resolveHiddenViewsMoreMenuBadge({
    hiddenViewCounts: viewPlacement.drawerTabs.map((tab) => tabBadges[tab].counts),
  });
  const isBotvisWorkspaceHeader =
    (state.selectedTab === "bots" ||
      state.selectedTab === "projects" ||
      state.selectedTab === "threads" ||
      state.selectedTab === "schedules") &&
    !settingsOpen &&
    enabled.length > 0;
  const maxWidth = Math.max(
    0,
    props.columnWidth - (headerItemsWidth ?? (isBotvisWorkspaceHeader ? 96 : 160)),
  );
  const tabTitle = settingsOpen
    ? gt("Settings")
    : enabled.length
      ? m(TAB_TITLES[state.selectedTab])
      : gt("Navigation", { $context: "screen title when every navigation tab is hidden" });
  if (isBotvisWorkspaceHeader) {
    return (
      <View style={{ width: maxWidth, minHeight: 32, justifyContent: "center" }}>
        <BotsHeaderControls
          mode={
            state.selectedTab === "projects"
              ? "projects"
              : state.selectedTab === "threads"
                ? "sessions"
                : state.selectedTab === "schedules"
                  ? "schedules"
                  : "bots"
          }
          maxWidth={maxWidth}
          onOpenEnvironments={props.onOpenEnvironments}
        />
      </View>
    );
  }
  return (
    <View style={{ width: maxWidth, minHeight: 32, justifyContent: "center" }}>
      <WorkspaceConnectionTitle
        brand={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              hiddenDrawerBadge
                ? `${gt("Open quick settings")} (${hiddenDrawerBadge.count})`
                : gt("Open quick settings")
            }
            hitSlop={6}
            onPress={openQuickSettingsDrawer}
            className="relative active:opacity-70"
          >
            <CompactBrandTitle
              accessibilityLabel={gt("{product}, {title}", { product: "Botvis", title: tabTitle })}
              fit
            />
            {hiddenDrawerBadge ? (
              <View
                pointerEvents="none"
                style={{ backgroundColor: TAB_STATUS_BADGE_COLORS[hiddenDrawerBadge.tone] }}
                className="absolute -top-1 -right-1.5 min-w-[16px] items-center justify-center rounded-full border-[1.5px] border-screen px-1 py-[1px]"
              >
                <Text
                  allowFontScaling={false}
                  className="font-t3-bold text-[9.5px] leading-[11px] tabular-nums text-white"
                >
                  {hiddenDrawerBadge.text}
                </Text>
              </View>
            ) : null}
          </Pressable>
        }
        maxWidth={maxWidth}
        onPress={props.onOpenEnvironments}
      />
    </View>
  );
}

function WorkspaceRootContent() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { width: windowWidth } = useWindowDimensions();
  const { layout, startNewTask } = useAdaptiveWorkspaceLayout();
  const primaryColumn = use(NativePrimaryColumnContext);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const nativeMetrics = useNativeLayoutMetrics();
  const deviceType = useDeviceType();
  const syncedAppearance = useBotvisMobileAppearance();
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const showBottomTabs = viewPlacement.showBottomBar;
  const rawSystemTabBar = useSystemWorkspaceTabBar();
  const rawCompactTabs = useCompactWorkspaceTabs();
  const rawSidebarTabs = useSidebarWorkspaceTabs();
  const systemTabBar = rawSystemTabBar && showBottomTabs;
  useWorkspaceTabDeepLink(!systemTabBar);
  const compactTabs = rawCompactTabs && showBottomTabs;
  const enabled = useEnabledNavigationTabs();
  const sidebarTabs = showBottomTabs ? rawSidebarTabs : null;
  const sidebarPicker = sidebarTabs === "picker" || (deviceType === "pad" && layout.usesSplitView);
  const sidebarNavigation =
    primaryColumn !== null &&
    (layout.usesSplitView ||
      deviceType === "pad" ||
      (nativeMetrics !== null && nativeMetrics.verticalBarEdge !== "none"));
  const width = columnMetrics?.width ?? windowWidth;
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const workspace = useWorkspaceTabs()!;
  const { state } = workspace;
  // Settings is a workspace tab too; its list takes the place of the selected tab's.
  const settingsOpen = workspace.settingsOpen;
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const renderHeaderTitle = () => (
    <WorkspaceRootTitle
      columnWidth={width}
      onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
    />
  );
  const tab = state.tabs[settingsOpen ? "settings" : state.selectedTab];
  const bottomClearance = isDuoDevice(deviceType)
    ? // The column's safe area holds the Duo's search toolbar, but not the sidebar's own tab bar.
      Math.max(insets.bottom + (sidebarPicker ? 64 : 0), keyboardHeight) + 16
    : compactTabs || deviceType === "pad"
      ? workspaceDockBottomClearance({ bottomInset: insets.bottom, keyboardHeight })
      : Math.max(insets.bottom, keyboardHeight) +
        (systemTabBar || sidebarTabs || tab.searchMode !== "resting"
          ? sidebarPicker
            ? 80
            : 16
          : WORKSPACE_DOCK.height + WORKSPACE_DOCK.bottomGap + 16);
  const context = { ...workspace, bottomClearance };

  return (
    <WorkspaceTabsContext value={context}>
      <View className={sidebarPicker ? "flex-1 bg-drawer" : "flex-1 bg-screen"}>
        <NativeStackScreenOptions
          optionsVersion={[
            settingsOpen,
            state.selectedTab,
            width,
            sidebarNavigation,
            enabled.length,
          ]}
          options={{
            title: settingsOpen
              ? gt("Settings")
              : enabled.length
                ? m(TAB_TITLES[state.selectedTab])
                : gt("Navigation", {
                    $context: "screen title when every navigation tab is hidden",
                  }),
            headerShown: true,
            headerTransparent: NATIVE_LIQUID_GLASS_SUPPORTED,
            headerStyle: NATIVE_LIQUID_GLASS_SUPPORTED
              ? { backgroundColor: "transparent" }
              : undefined,
            contentStyle: undefined,
            ...(enabled.length === 0
              ? { headerSearchBarOptions: undefined, unstable_headerRightItems: () => [] }
              : {}),
            unstable_headerLeftItems: () => [],
            // Beside a detail column the tab bar names the tab and the detail header the page,
            // so the sidebar keeps the brand.
            headerTitle: sidebarNavigation || !settingsOpen ? renderHeaderTitle : undefined,
          }}
        />
        <SafeAreaInsetsContext value={compactTabs ? { ...insets, bottom: 0 } : insets}>
          {headerOnly ? null : settingsOpen ? (
            <WorkspaceSettingsList />
          ) : enabled.length === 0 ? (
            <WorkspaceNoTabs />
          ) : state.selectedTab === "bots" ? (
            <BotsTabScreen />
          ) : state.selectedTab === "schedules" ? (
            <SchedulesTabScreen />
          ) : (
            <HomeRouteScreen />
          )}
        </SafeAreaInsetsContext>
        {deviceType !== "pad" && deviceType !== "phone" && sidebarPicker ? (
          <WorkspaceSidebarTabs />
        ) : null}
        {enabled.length === 0 && !settingsOpen ? null : (
          <WorkspaceToolbar sidebar={sidebarNavigation} onNewTask={startNewTask} />
        )}
        <QuickSettingsDrawer />
      </View>
    </WorkspaceTabsContext>
  );
}

export function WorkspaceRootScreen() {
  const workspace = useWorkspaceTabs();
  return workspace ? (
    <WorkspaceRootContent />
  ) : (
    <WorkspaceTabsProvider>
      <WorkspaceRootContent />
    </WorkspaceTabsProvider>
  );
}
