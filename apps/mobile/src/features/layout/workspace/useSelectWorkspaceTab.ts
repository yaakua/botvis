import { useEffect, useRef } from "react";
import { Keyboard, Linking } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";

const DEEP_LINK_TABS: ReadonlySet<string> = new Set([
  "bots",
  "projects",
  "threads",
  "schedules",
  "settings",
]);

let handledInitialTabDeepLink: string | null = null;

export function parseWorkspaceTabFromUrl(
  url: string | null | undefined,
): WorkspaceTab | "settings" | null {
  if (!url) return null;
  const queryIndex = url.indexOf("?");
  if (queryIndex < 0) return null;
  const query = url.slice(queryIndex + 1).split("#")[0] ?? "";
  const rawTab = new URLSearchParams(query).get("tab")?.trim();
  if (!rawTab || !DEEP_LINK_TABS.has(rawTab)) return null;
  return rawTab as WorkspaceTab | "settings";
}

/** Opens a workspace tab, Settings included, from a tab bar, rail, toolbar or command. */
export function useSelectWorkspaceTab() {
  const dispatch = useWorkspaceTabs()?.dispatch;
  const { openWorkspaceTab, layout } = useAdaptiveWorkspaceLayout();
  return (tab: WorkspaceTab | "settings") => {
    Keyboard.dismiss();
    const phone = layout.variant === "compact";
    const targetTab = !phone && tab === "projects" ? "threads" : tab;
    openWorkspaceTab(targetTab);
    if (targetTab !== "settings") dispatch?.({ type: "select", tab: targetTab, reopen: phone });
  };
}

/** Applies `?tab=bots|projects|threads|schedules|settings` from deep links to the active workspace tabs. */
export function useWorkspaceTabDeepLink(enabled = true) {
  const selectTab = useSelectWorkspaceTab();
  const selectTabRef = useRef(selectTab);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest tab selector accessible to async Linking events
  useEffect(() => {
    selectTabRef.current = selectTab;
  }, [selectTab]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handle incoming deep-link workspace tab selection
  useEffect(() => {
    if (
      !enabled ||
      typeof Linking?.getInitialURL !== "function" ||
      typeof Linking?.addEventListener !== "function"
    ) {
      return;
    }
    let active = true;
    void Linking.getInitialURL()
      .then((url) => {
        if (!active || !url || handledInitialTabDeepLink === url) return;
        const tab = parseWorkspaceTabFromUrl(url);
        if (!tab) return;
        handledInitialTabDeepLink = url;
        selectTabRef.current(tab);
      })
      .catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => {
      const tab = parseWorkspaceTabFromUrl(url);
      if (tab) {
        selectTabRef.current(tab);
      }
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [enabled]);
}
