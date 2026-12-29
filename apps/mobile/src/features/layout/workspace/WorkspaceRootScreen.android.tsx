import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useAndroidFloatingTabs } from "../../settings/appearance/AppearancePreferencesProvider";
import { WorkspaceNoTabs } from "./WorkspaceNoTabs";
import { useEnabledNavigationTabs } from "./navigation-tabs";
import { NAVIGATION_TAB_ORDER } from "./navigation-tab-order";
import { View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { AppBar } from "../../../components/ui/AppBar";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { BotsHeaderControls } from "../../botvis/BotsHeaderControls";
import { QuickSettingsDrawer } from "../../botvis/QuickSettingsDrawer";
import { BotsTabScreen } from "../../botvis/BotsTabScreen";
import { resolveMobileSidebarViewPlacement } from "../../botvis/sidebarAppearance.logic";
import { useBotvisMobileAppearance } from "../../botvis/state";
import { openSettings } from "../../settings/settings-navigation";
import { SchedulesTabScreen } from "../../botvis/SchedulesTabScreen";
import { SessionCenterScreen } from "../../botvis/SessionCenterScreen";
import { useAdaptiveWorkspaceLayout } from "../AdaptiveWorkspaceLayout";
import { AndroidWorkspaceNavigation, FloatingWorkspaceTabs } from "./AndroidWorkspaceNavigation";
import { FLOATING_TABS } from "./floating-workspace-tabs";
import { WorkspaceTabsContext, useWorkspaceTabs } from "./WorkspaceTabsContext";
import { WorkspaceTabPanes } from "./WorkspaceTabPanes";
import { WorkspaceAppBarScope } from "../../../components/ui/WorkspaceAppBar.android";
import { usePaneRole } from "../../../components/ui/Pane";
import { AndroidWorkspaceSidebar } from "./AndroidWorkspaceSidebar.android";
import { phoneWorkspaceGroup, type WorkspaceTab } from "./workspace-tabs-state";
import { useSelectWorkspaceTab, useWorkspaceTabDeepLink } from "./useSelectWorkspaceTab";
import { useHardwareBack } from "../../../lib/backHandler";

const TABS: readonly WorkspaceTab[] = NAVIGATION_TAB_ORDER;

export function WorkspaceRootScreen() {
  return usePaneRole() === "sidebar" ? <AndroidWorkspaceSidebar /> : <WorkspaceRoot />;
}

function WorkspaceRoot() {
  const gt = useGT();
  const navigation = useNavigation();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const syncedAppearance = useBotvisMobileAppearance();
  const showBottomTabs = resolveMobileSidebarViewPlacement(syncedAppearance).showBottomBar;
  const { layout, startNewTask } = useAdaptiveWorkspaceLayout();
  const workspace = useWorkspaceTabs()!;
  const enabled = useEnabledNavigationTabs();
  const insets = useSafeAreaInsets();
  const { fabSize } = useAndroidControlSizing();
  const context = {
    ...workspace,
    bottomClearance: layout.usesSplitView
      ? workspace.bottomClearance
      : !showBottomTabs
        ? insets.bottom + 16
        : floatingTabsEnabled
          ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize
          : 16,
  };
  const tab = workspace.state.selectedTab;
  const selectTab = useSelectWorkspaceTab();
  useWorkspaceTabDeepLink();
  const defaultTab = enabled.includes("bots") ? "bots" : enabled[0];
  // Tabs are panes of Home, not routes, so Back has nothing to pop and would leave the app.
  // An open search keeps Back for itself.
  useHardwareBack(
    layout.variant !== "compact" &&
      defaultTab !== undefined &&
      tab !== defaultTab &&
      workspace.state.tabs[tab].searchMode === "resting",
    () => {
      if (defaultTab) selectTab(defaultTab);
      return true;
    },
  );

  if (layout.variant === "compact") {
    return (
      <View className="flex-1 bg-screen" style={{ paddingTop: insets.top }}>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <SessionCenterScreen
          phone="home"
          initialGroupingMode={phoneWorkspaceGroup(workspace.state)}
          initialStatusFilter="all"
          key={workspace.state.selectionRevision}
        />
        <QuickSettingsDrawer />
      </View>
    );
  }
  return (
    <WorkspaceTabsContext value={context}>
      <View className={layout.usesSplitView ? "flex-1 bg-screen" : "flex-1 bg-header"}>
        {!layout.usesSplitView ? (
          <NativeStackScreenOptions options={{ headerShown: false }} />
        ) : null}
        <SafeAreaInsetsContext
          value={
            layout.usesSplitView || floatingTabsEnabled || !showBottomTabs
              ? insets
              : { ...insets, bottom: 0 }
          }
        >
          {enabled.length === 0 ? (
            layout.usesSplitView ? (
              <View className="flex-1 bg-screen" />
            ) : (
              <WorkspaceNoTabs />
            )
          ) : (
            <WorkspaceAppBarScope enabled={!layout.usesSplitView}>
              <WorkspaceTabPanes
                tabs={TABS}
                selected={tab}
                renderTab={(paneTab) =>
                  layout.usesSplitView ? (
                    <>
                      <NativeStackScreenOptions options={{ headerShown: false }} />
                      <AppBar
                        embedded
                        title={
                          paneTab === "bots"
                            ? gt("Bots")
                            : paneTab === "projects"
                              ? gt("Projects")
                              : paneTab === "schedules"
                                ? gt("Schedules")
                                : gt("Sessions")
                        }
                        titleContent={
                          paneTab === "bots" ||
                          paneTab === "projects" ||
                          paneTab === "threads" ||
                          paneTab === "schedules" ? (
                            <BotsHeaderControls
                              mode={paneTab === "threads" ? "sessions" : paneTab}
                              onOpenEnvironments={() =>
                                openSettings(navigation, "SettingsEnvironments")
                              }
                            />
                          ) : undefined
                        }
                      />
                      <WorkspaceEmptyDetail tab={paneTab} onStartNewTask={startNewTask} />
                    </>
                  ) : paneTab === "bots" ? (
                    <BotsTabScreen />
                  ) : paneTab === "schedules" ? (
                    <SchedulesTabScreen />
                  ) : (
                    <SessionCenterScreen embedded />
                  )
                }
              />
            </WorkspaceAppBarScope>
          )}
        </SafeAreaInsetsContext>
        {layout.usesSplitView || !showBottomTabs ? null : floatingTabsEnabled ? (
          <FloatingWorkspaceTabs fillWidth onNewThread={startNewTask} />
        ) : (
          <AndroidWorkspaceNavigation onNewThread={startNewTask} />
        )}
        <QuickSettingsDrawer />
      </View>
    </WorkspaceTabsContext>
  );
}
