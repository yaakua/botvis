import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { WORKSPACE_TAB_LABELS, useEnabledNavigationTabs } from "./navigation-tabs";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { View, useWindowDimensions, type NativeSyntheticEvent } from "react-native";
import { Tabs, type TabSelectedEvent, type TabSelectionRejectedEvent } from "react-native-screens";

import { WorkspaceTabsContext, useWorkspaceTabs } from "./WorkspaceTabsContext";
import type { NavigationTab } from "./navigation-tab-order";
import {
  NATIVE_WORKSPACE_TAB_SLOTS,
  workspaceTabForNativeSlot,
  workspaceUsesColumns,
} from "./workspace-tabs-state";
import {
  NativeWorkspaceTabActivityContext,
  WorkspaceColumnMetricsContext,
  WorkspaceSlotOptionsContext,
} from "../../../native/v5-workspace-context";
import type { NativeLayoutMetrics } from "../../../lib/reserved-regions";
import {
  useCompactWorkspaceTabs,
  useFloatingWorkspaceTabs,
  useSystemWorkspaceTabBar,
} from "./useSystemWorkspaceTabBar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useDeviceType } from "../../../native/native-layout-metrics";
import { WorkspaceSidebarTabs } from "./WorkspaceSidebarTabs";
import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "../AdaptiveWorkspaceLayout";
import { useHomeRouteVisible } from "../../home/home-route-visibility";
import { useBotvisMobileAppearance } from "../../botvis/state";
import { useWorkspaceTabStatusBadges } from "../../botvis/useWorkspaceTabStatusBadges";
import { resolveMobileSidebarViewPlacement } from "../../botvis/sidebarAppearance.logic";
import { useBotvisMobileText } from "../../botvis/i18n";
import { formatTabBadgeAccessibilityLabel } from "../../botvis/tabStatus.logic";
import { useSelectWorkspaceTab, useWorkspaceTabDeepLink } from "./useSelectWorkspaceTab";

const TAB_ICON_SOURCES = {
  bots: {
    inactive: require("../../../../assets/tab-icons/tab-bots-inactive.png"),
    active: require("../../../../assets/tab-icons/tab-bots-active.png"),
  },
  projects: {
    inactive: require("../../../../assets/tab-icons/tab-projects-inactive.png"),
    active: require("../../../../assets/tab-icons/tab-projects-active.png"),
  },
  threads: {
    inactive: require("../../../../assets/tab-icons/tab-sessions-inactive.png"),
    active: require("../../../../assets/tab-icons/tab-sessions-active.png"),
  },
} as const;

/** Retain each native controller tree; removing its root can leave RNS's stack empty. */
function RetainedWorkspaceTab(props: {
  readonly slot: string;
  readonly tab: NavigationTab;
  readonly active: boolean;
  /** Render a slot that hasn't been shown yet: its header, and the page it opens with. */
  readonly prewarm: boolean;
  readonly setMountedSlots: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly setPrewarmRequests: Dispatch<SetStateAction<ReadonlyMap<string, number>>>;
  readonly children: (workspace: SlotWorkspace, headerOnly: boolean) => ReactNode;
}) {
  const workspace = useWorkspaceTabs()!;
  // Whether this slot is the visible one, read by cleanups after the switch has committed.
  const activeRef = useRef(props.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed active flag to a ref that header cleanups read after the tab switch commits
  useLayoutEffect(() => {
    activeRef.current = props.active;
  }, [props.active]);
  const isActive = () => activeRef.current;
  const [content, setContent] = useState(
    props.active
      ? { source: workspace, workspace, children: props.children, headerOnly: false }
      : null,
  );
  const stale = content?.source !== workspace || content?.children !== props.children;
  if (props.active && (content?.headerOnly !== false || stale))
    setContent({ source: workspace, workspace, children: props.children, headerOnly: false });
  // A slot not shown yet follows the workspace, so the page it opens with stays current.
  else if (!props.active && props.prewarm && (content === null || (content.headerOnly && stale)))
    setContent({
      source: workspace,
      workspace: {
        ...workspace,
        settingsOpen: props.slot === "settings",
        state: { ...workspace.state, selectedTab: props.tab },
      },
      children: props.children,
      headerOnly: true,
    });
  const activity = {
    active: props.active,
    isActive,
    headerOnly: content?.headerOnly === true,
  };
  const [optionsByRoute, setOptionsByRoute] = useState<ReadonlyMap<string, object>>(new Map());
  // Stable, so writers and the cleanups that depend on them don't re-run on every write.
  const setRouteOptions = (routeKey: string, options: object) =>
    setOptionsByRoute((current) =>
      new Map(current).set(routeKey, { ...current.get(routeKey), ...options }),
    );
  const slotOptions = { byRoute: optionsByRoute, set: setRouteOptions };
  const mounted = content !== null && !content.headerOnly;
  const headerOnly = content?.headerOnly === true;
  const { slot, setMountedSlots, setPrewarmRequests } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the slot's mount to the host, which uncovers the tab then
  useEffect(() => {
    if (!mounted) return;
    // Each header write commits in the render after it; the slot is ready once a frame passes
    // without one, which is when its native header and content are in place.
    const frame = requestAnimationFrame(() =>
      setMountedSlots((current) => (current.has(slot) ? current : new Set(current).add(slot))),
    );
    return () => cancelAnimationFrame(frame);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each header write re-arms the frame
  }, [mounted, optionsByRoute, slot, setMountedSlots]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a replacement slot (e.g. a re-enabled fourth tab) must report its own mount
  useEffect(
    () => () =>
      setMountedSlots((current) => {
        if (!current.has(slot)) return current;
        const next = new Set(current);
        next.delete(slot);
        return next;
      }),
    [slot, setMountedSlots],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks UIKit to prewarm a hidden header after each write, since bar items it rebuilds fade in on their own first entry
  useEffect(() => {
    if (!headerOnly || optionsByRoute.size === 0) return;
    const frame = requestAnimationFrame(() =>
      setPrewarmRequests((current) => new Map(current).set(slot, (current.get(slot) ?? 0) + 1)),
    );
    return () => cancelAnimationFrame(frame);
  }, [headerOnly, optionsByRoute, slot, setPrewarmRequests]);
  return content ? (
    <NativeWorkspaceTabActivityContext value={activity}>
      <WorkspaceSlotOptionsContext value={slotOptions}>
        <WorkspaceTabsContext value={content.workspace}>
          {content.children(content.workspace, content.headerOnly)}
        </WorkspaceTabsContext>
      </WorkspaceSlotOptionsContext>
    </NativeWorkspaceTabActivityContext>
  ) : null;
}

type SlotWorkspace = NonNullable<ReturnType<typeof useWorkspaceTabs>>;

export function WorkspaceNativeTabs(props: {
  /** Renders a slot's tree for its own tab, which can lay out differently from the shown one. */
  readonly children: (workspace: SlotWorkspace, headerOnly: boolean) => ReactNode;
  readonly hidden: boolean;
  /** The sidebar column draws the tabs itself, so they leave with it. */
  readonly tabsInSidebarColumn?: boolean;
}) {
  const m = useMessages();
  const t = useBotvisMobileText();
  const workspace = useWorkspaceTabs()!;
  const homeVisible = useHomeRouteVisible();
  const syncedAppearance = useBotvisMobileAppearance();
  const viewPlacement = resolveMobileSidebarViewPlacement(syncedAppearance);
  const tabBadges = useWorkspaceTabStatusBadges({
    enabled: viewPlacement.showBottomBar && !props.hidden && homeVisible,
  });
  const order = useEnabledNavigationTabs();
  const allMobileTabs: readonly NavigationTab[] = order
    .filter((tab) => tab !== "projects")
    .slice(0, 3);
  const primaryTabs: readonly NavigationTab[] = viewPlacement.showBottomBar
    ? viewPlacement.bottomTabs
    : allMobileTabs;
  const selectTab = useSelectWorkspaceTab();
  useWorkspaceTabDeepLink();
  const [provenance, setProvenance] = useState(0);
  const systemTabBar = useSystemWorkspaceTabBar();
  const deviceType = useDeviceType();
  const compactTabs = useCompactWorkspaceTabs();
  const { layout } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  // The tabs belong to the sidebar; over a page with the sidebar hidden they'd cover the composer.
  const hiddenWithSidebar =
    deviceType === "pad" &&
    layout.usesSplitView &&
    workspaceUsesColumns(workspace.state.selectedTab, workspace.settingsOpen) &&
    !panes.primarySidebarVisible;
  const floatingTabs = useFloatingWorkspaceTabs();
  const { width } = useWindowDimensions();
  const { colors } = useControlTheme();
  const selectedTab =
    workspace.state.selectedTab === "projects" ? "threads" : workspace.state.selectedTab;
  const selectedSlot = primaryTabs.indexOf(selectedTab);
  const effectiveSelectedSlot = selectedSlot >= 0 ? selectedSlot : 0;
  const selectedScreenKey =
    NATIVE_WORKSPACE_TAB_SLOTS[effectiveSelectedSlot] ?? NATIVE_WORKSPACE_TAB_SLOTS[0]!;
  // Hide the native tab bar when disabled in synced PC Appearance or when viewing a drawer-only tab.
  const hideTabBarByAppearance =
    layout.variant === "compact" || !viewPlacement.showBottomBar || selectedSlot < 0;
  // A slot renders its body the first time it's selected. Until it has, UIKit keeps the last
  // tab's snapshot over it, so the switch never shows a half-built tab.
  const [mountedSlots, setMountedSlots] = useState<ReadonlySet<string>>(() => new Set());
  // Once the first tab is up, the others mount their headers for UIKit to put in the window
  // once: iOS 26 fades bar items in the first time they enter it, which a first visit would show.
  const [prewarm, setPrewarm] = useState(false);
  const [columnMetrics, setColumnMetrics] = useState<ReadonlyMap<string, NativeLayoutMetrics>>(
    () => new Map(),
  );
  const sharedColumnMetrics = {
    byColumn: columnMetrics,
    publish: (column: string, metrics: NativeLayoutMetrics) =>
      setColumnMetrics((current) =>
        JSON.stringify(current.get(column)) === JSON.stringify(metrics)
          ? current
          : new Map(current).set(column, metrics),
      ),
  };
  const [prewarmRequests, setPrewarmRequests] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const prewarmReady = mountedSlots.size > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the JS thread to go idle after the first tab mounts
  useEffect(() => {
    if (!prewarmReady || prewarm) return;
    const handle = requestIdleCallback(() => setPrewarm(true), { timeout: 2_000 });
    return () => cancelIdleCallback(handle);
  }, [prewarmReady, prewarm]);
  const request = { selectedScreenKey, baseProvenance: provenance };
  return (
    <View style={{ flex: 1 }}>
      <WorkspaceColumnMetricsContext value={sharedColumnMetrics}>
        <Tabs.Host
          navStateRequest={request}
          tabBarHidden={props.hidden || !systemTabBar || hideTabBarByAppearance}
          ios={{
            tabBarControllerMode: "tabBar",
            tabBarMinimizeBehavior: "never",
            tabBarTintColor: colors["--color-primary"],
          }}
          onTabSelectionRejected={({
            nativeEvent,
          }: NativeSyntheticEvent<TabSelectionRejectedEvent>) =>
            setProvenance(nativeEvent.provenance)
          }
          onTabSelected={({ nativeEvent }: NativeSyntheticEvent<TabSelectedEvent>) => {
            setProvenance(nativeEvent.provenance);
            if (nativeEvent.actionOrigin === "programmatic-js") return;
            const tab = workspaceTabForNativeSlot(primaryTabs, nativeEvent.selectedScreenKey);
            if (tab) {
              selectTab(tab);
              if (workspace.handleTabBarPress(tab)) {
                void Haptics.selectionAsync().catch(() => {});
              }
            }
          }}
        >
          {NATIVE_WORKSPACE_TAB_SLOTS.map((slot, index) => {
            if (slot === "settings") return null;
            const tab = primaryTabs[index];
            if (!tab) return null;
            const badge = tab === "projects" ? tabBadges.threads : tabBadges[tab];
            const baseLabel = m(WORKSPACE_TAB_LABELS[tab]);
            const accessibilityLabel = formatTabBadgeAccessibilityLabel(baseLabel, badge, t);
            const badgeAppearance = badge.badgeColor
              ? {
                  stacked: {
                    normal: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                    selected: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                  },
                  inline: {
                    normal: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                    selected: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                  },
                  compactInline: {
                    normal: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                    selected: { tabBarItemBadgeBackgroundColor: badge.badgeColor },
                  },
                }
              : undefined;
            return (
              <Tabs.Screen
                // Stable slot controllers keep UIKit's stacks attached across tab switches.
                key={slot}
                screenKey={slot}
                title=""
                badgeValue={badge.badgeText ?? undefined}
                tabBarItemAccessibilityLabel={accessibilityLabel}
                specialEffects={{
                  repeatedTabSelection: {
                    popToRoot: true,
                    scrollToTop: false,
                  },
                }}
                ios={{
                  prewarmRequest: prewarmRequests.get(slot) ?? 0,
                  contentReady: mountedSlots.has(slot),
                  ...(badgeAppearance
                    ? {
                        standardAppearance: badgeAppearance,
                        scrollEdgeAppearance: badgeAppearance,
                      }
                    : {}),
                  icon:
                    tab === "bots" || tab === "projects" || tab === "threads"
                      ? {
                          type: "imageSource",
                          imageSource: TAB_ICON_SOURCES[tab].inactive,
                          renderingMode: "template",
                        }
                      : tab === "schedules"
                        ? { type: "sfSymbol", name: "calendar.badge.clock" }
                        : { type: "sfSymbol", name: "text.bubble" },
                  selectedIcon:
                    tab === "bots" || tab === "projects" || tab === "threads"
                      ? {
                          type: "imageSource",
                          imageSource: TAB_ICON_SOURCES[tab].active,
                          renderingMode: "original",
                        }
                      : tab === "schedules"
                        ? { type: "sfSymbol", name: "calendar.badge.clock" }
                        : undefined,
                  overrideScrollViewContentInsetAdjustmentBehavior: false,
                }}
              >
                <RetainedWorkspaceTab
                  slot={slot}
                  tab={tab}
                  prewarm={prewarm}
                  setMountedSlots={setMountedSlots}
                  setPrewarmRequests={setPrewarmRequests}
                  active={effectiveSelectedSlot === index}
                >
                  {props.children}
                </RetainedWorkspaceTab>
              </Tabs.Screen>
            );
          })}
        </Tabs.Host>
      </WorkspaceColumnMetricsContext>
      {(deviceType === "pad" ||
        compactTabs ||
        (layout.variant === "medium" &&
          !workspaceUsesColumns(selectedTab, workspace.settingsOpen))) &&
      !props.hidden &&
      !hideTabBarByAppearance &&
      !props.tabsInSidebarColumn &&
      !hiddenWithSidebar ? (
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 0,
            bottom: 0,
            // UIKit can shrink the sidebar to 280pt independently of its preferred width.
            width:
              deviceType === "pad" && (floatingTabs || layout.usesSplitView)
                ? Math.min(280, layout.listPaneWidth ?? width, width)
                : (layout.listPaneWidth ?? width),
            height: 128,
          }}
        >
          <WorkspaceSidebarTabsFooter />
        </View>
      ) : null}
    </View>
  );
}

/** The workspace tabs at the foot of the sidebar. */
export function WorkspaceSidebarTabsFooter() {
  const compact = useFloatingWorkspaceTabs();
  return <WorkspaceSidebarTabs compact={compact} reserveComposeSpace={false} />;
}
