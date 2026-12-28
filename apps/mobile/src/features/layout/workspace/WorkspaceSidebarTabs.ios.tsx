import * as Haptics from "expo-haptics";
import { selectedNavigationTab, visibleNavigationTabs } from "./navigation-tab-order";
import { requireNativeView } from "expo";
import { useGT, useMessages } from "gt-react-native";
import type { NativeSyntheticEvent, ViewProps } from "react-native";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import {
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
} from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useHomeRouteVisible } from "../../home/home-route-visibility";
import { useBotvisMobileAppearance } from "../../botvis/state";
import { useWorkspaceTabStatusBadges } from "../../botvis/useWorkspaceTabStatusBadges";
import { resolveMobileSidebarViewPlacement } from "../../botvis/sidebarAppearance.logic";
import { useBotvisMobileText } from "../../botvis/i18n";
import { formatTabBadgeAccessibilityLabel } from "../../botvis/tabStatus.logic";

const NativeSidebarTabBar = requireNativeView<
  ViewProps & {
    tabs: readonly string[];
    tabLabels?: Readonly<Record<string, string>>;
    tabBadgeTexts?: Readonly<Record<string, string>>;
    tabBadgeColors?: Readonly<Record<string, string>>;
    selectedTab: string;
    selectedColor: string;
    appearance: string;
    showsCompose: boolean;
    compact?: boolean;
    onSelectionChange: (event: NativeSyntheticEvent<{ tab: string }>) => void;
    onCompose: () => void;
  }
>("T3NativeControls", "SidebarTabBar");

export function WorkspaceSidebarTabs(props: {
  readonly onNewTask?: () => void;
  readonly compact?: boolean;
  readonly reserveComposeSpace?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const t = useBotvisMobileText();
  const workspace = useWorkspaceTabs()!;
  const homeVisible = useHomeRouteVisible();
  const syncedAppearance = useBotvisMobileAppearance();
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const tabBadges = useWorkspaceTabStatusBadges({
    enabled: viewPlacement.showBottomBar && homeVisible,
  });
  const { layout } = useAdaptiveWorkspaceLayout();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const tabs = viewPlacement.showBottomBar
    ? viewPlacement.bottomTabs
    : visibleNavigationTabs(order, hidden)
        .filter((tab) => tab !== "projects")
        .slice(0, 3);
  const tabLabels = {
    bots: formatTabBadgeAccessibilityLabel(m(WORKSPACE_TAB_LABELS.bots), tabBadges.bots, t),
    projects: formatTabBadgeAccessibilityLabel(
      m(WORKSPACE_TAB_LABELS.projects),
      tabBadges.threads,
      t,
    ),
    threads: formatTabBadgeAccessibilityLabel(
      m(WORKSPACE_TAB_LABELS.threads),
      tabBadges.threads,
      t,
    ),
    schedules: formatTabBadgeAccessibilityLabel(
      m(WORKSPACE_TAB_LABELS.schedules),
      tabBadges.schedules,
      t,
    ),
    settings: gt("Settings"),
  } as const;
  const tabBadgeTexts: Record<string, string> = {};
  const tabBadgeColors: Record<string, string> = {};
  for (const tab of tabs) {
    const badge = tabBadges[tab];
    if (badge.badgeText && badge.badgeColor) {
      tabBadgeTexts[tab] = badge.badgeText;
      tabBadgeColors[tab] = badge.badgeColor;
    }
  }
  const selectTab = useSelectWorkspaceTab();
  const { colors, colorScheme } = useControlTheme();
  if (!viewPlacement.showBottomBar) return null;
  // UIKit loses accessible names when updating nil-titled items in place.
  const tabBarKey = tabs.join(":");
  return (
    <NativeSidebarTabBar
      key={tabBarKey}
      tabs={tabs}
      tabLabels={tabLabels}
      tabBadgeTexts={tabBadgeTexts}
      tabBadgeColors={tabBadgeColors}
      selectedTab={selectedNavigationTab(
        order,
        workspace.state.selectedTab === "projects" ? "threads" : workspace.state.selectedTab,
        workspace.settingsOpen,
        hidden,
      )}
      selectedColor={colors["--color-primary"]}
      appearance={colorScheme}
      showsCompose={Boolean(props.onNewTask)}
      compact={props.compact}
      onCompose={() => props.onNewTask?.()}
      onSelectionChange={({ nativeEvent }) => {
        const tab = tabs.find((candidate) => candidate === nativeEvent.tab);
        if (tab) {
          selectTab(tab);
          if (workspace.handleTabBarPress(tab)) {
            void Haptics.selectionAsync().catch(() => {});
          }
        }
      }}
      // Keep the host stable while UIKit updates the bars' intrinsic size and safe area together.
      style={{
        position: "absolute",
        bottom: 0,
        left: props.compact ? 8 : 0,
        maxWidth: layout.variant === "medium" ? 280 : undefined,
        // Keep the tab icons in place when Compose disappears on other destinations.
        right:
          (props.compact ? 12 : 0) +
          ((props.reserveComposeSpace ?? props.compact) && !props.onNewTask
            ? props.compact
              ? 64
              : 76
            : 0),
        height: 128,
      }}
    />
  );
}
