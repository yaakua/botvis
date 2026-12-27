import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react-native";
import { AsyncResult } from "effect/reactivity";
import { Platform } from "react-native";
import {
  NAVIGATION_TAB_LABELS,
  navigationCustomizationAvailable,
  resolveHiddenNavigationTabs,
  enabledNavigationTabs,
  type NavigationTab,
} from "./navigation-tab-order";
import type { AppSymbolName } from "../../../components/ui/AppSymbol";
import { mobilePreferencesAtom } from "../../../state/preferences";
import { resolveWorkspaceTabOrder } from "./workspace-tabs-state";

export const WORKSPACE_TAB_LABELS = {
  ...NAVIGATION_TAB_LABELS,
  ...(Platform.OS === "ios"
    ? {
        bots: msg("Bots", { $context: "navigation tab, list of Bots" }),
        projects: msg("Projects", { $context: "navigation tab, list of projects" }),
        threads: msg("Sessions", { $context: "navigation tab, list of chat sessions" }),
        schedules: msg("Schedules", { $context: "navigation tab, list of scheduled tasks" }),
      }
    : {}),
};

export const NAVIGATION_TAB_ICONS = {
  bots: "robot",
  projects: "folder",
  threads: "text.bubble",
  schedules: "calendar.badge.clock",
} as const satisfies Readonly<Record<NavigationTab, AppSymbolName>>;

export function useNavigationTabOrder() {
  const saved = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences) ? preferences.value.navigationTabOrder : undefined,
  );
  return resolveWorkspaceTabOrder(saved);
}

export function useHiddenNavigationTabs() {
  const hiddenNavigationTabs = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences) ? preferences.value.hiddenNavigationTabs : undefined,
  );
  return navigationCustomizationAvailable()
    ? resolveHiddenNavigationTabs(hiddenNavigationTabs)
    : [];
}

export function useEnabledNavigationTabs() {
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  return enabledNavigationTabs(order, hidden);
}
