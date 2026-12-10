import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";

import { mobilePreferencesAtom } from "../../../state/preferences";
import {
  navigationCustomizationAvailable,
  resolveHiddenNavigationTabs,
  resolveSelectedNavigationTab,
} from "./navigation-tab-order";
import { createTabDoubleTapDetector, normalizeScrollToTopTab } from "./workspace-tab-double-tap";
import {
  initialWorkspaceTabsState,
  resolveWorkspaceTabOrder,
  workspaceTabsReducer,
  type WorkspaceSearchTab,
  type WorkspaceTab,
  type WorkspaceTabsAction,
  type WorkspaceTabsState,
} from "./workspace-tabs-state";

export const WorkspaceTabsContext = createContext<{
  readonly state: WorkspaceTabsState;
  readonly dispatch: Dispatch<WorkspaceTabsAction>;
  readonly isTabActive: (tab: WorkspaceTab) => boolean;
  readonly bottomClearance: number;
  readonly settingsOpen: boolean;
  readonly getScrollOffset: (tab: WorkspaceSearchTab) => number;
  readonly recordScrollOffset: (tab: WorkspaceSearchTab, offset: number) => void;
  /** Leaves search and returns the list to where it was when search began. */
  readonly cancelSearch: (tab: WorkspaceSearchTab) => void;
  /** Records a bottom tab bar press and requests scroll-to-top on double-tap. */
  readonly handleTabBarPress: (tab: WorkspaceSearchTab) => boolean;
  /** Requests the active list for a workspace tab to scroll smoothly to the top. */
  readonly requestScrollToTop: (tab: WorkspaceSearchTab) => void;
  /** Subscribes a tab screen's scroll view to scroll-to-top requests. */
  readonly subscribeScrollToTop: (tab: WorkspaceSearchTab, listener: () => void) => () => void;
} | null>(null);

export function useWorkspaceTabs() {
  return use(WorkspaceTabsContext);
}

/** Subscribes a workspace tab screen to bottom-tab double-tap scroll-to-top requests. */
export function useWorkspaceTabScrollToTop(tab: WorkspaceSearchTab, onScrollToTop: () => void) {
  const subscribeScrollToTop = useWorkspaceTabs()?.subscribeScrollToTop;
  const onScrollToTopRef = useRef(onScrollToTop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest scroll-to-top handler in a ref for the tab subscription listener
  useLayoutEffect(() => {
    onScrollToTopRef.current = onScrollToTop;
  }, [onScrollToTop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the tab's scroll ref to imperative scroll-to-top events from the bottom tab bar
  useEffect(() => {
    if (!subscribeScrollToTop) return;
    return subscribeScrollToTop(tab, () => {
      onScrollToTopRef.current();
    });
  }, [subscribeScrollToTop, tab]);
}

type MobilePreferencesResult = Atom.Type<typeof mobilePreferencesAtom>;

/** Moves the selection off a tab the user has hidden or that no longer exists. */
function resolveWorkspaceTabsSelection(
  state: WorkspaceTabsState,
  preferences: MobilePreferencesResult,
): WorkspaceTabsState {
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const order = resolveWorkspaceTabOrder(saved?.navigationTabOrder);
  const hidden = navigationCustomizationAvailable()
    ? resolveHiddenNavigationTabs(saved?.hiddenNavigationTabs)
    : [];
  const selected = resolveSelectedNavigationTab(order, hidden, state.selectedTab);
  return selected && selected !== state.selectedTab
    ? workspaceTabsReducer(state, { type: "select", tab: selected })
    : state;
}

// One model per provider. Handlers on frozen screens keep stale closures, so
// they read the current selection from the registry at call time.
function createWorkspaceTabsModel(selectedTab?: WorkspaceTab) {
  const stored = Atom.make(initialWorkspaceTabsState(selectedTab));
  const scrollOffsets: Record<WorkspaceSearchTab, number> = {
    bots: 0,
    projects: 0,
    threads: 0,
    schedules: 0,
    settings: 0,
  };
  const scrollToTopListeners = new Map<WorkspaceSearchTab, Set<() => void>>();
  const doubleTapDetector = createTabDoubleTapDetector();
  const requestScrollToTop = (tab: WorkspaceSearchTab) => {
    const normalized = normalizeScrollToTopTab(tab);
    const listeners = scrollToTopListeners.get(normalized);
    if (!listeners) return;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    stored,
    resolved: Atom.make((get) =>
      resolveWorkspaceTabsSelection(get(stored), get(mobilePreferencesAtom)),
    ),
    getScrollOffset: (tab: WorkspaceSearchTab) => scrollOffsets[tab],
    recordScrollOffset: (tab: WorkspaceSearchTab, offset: number) => {
      scrollOffsets[tab] = offset;
    },
    handleTabBarPress: (tab: WorkspaceSearchTab) => {
      const triggered = doubleTapDetector.recordTap(tab);
      if (triggered) {
        requestScrollToTop(tab);
      }
      return triggered;
    },
    requestScrollToTop,
    subscribeScrollToTop: (tab: WorkspaceSearchTab, listener: () => void) => {
      const normalized = normalizeScrollToTopTab(tab);
      let listeners = scrollToTopListeners.get(normalized);
      if (!listeners) {
        listeners = new Set();
        scrollToTopListeners.set(normalized, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function WorkspaceTabsProvider(props: {
  readonly children: ReactNode;
  readonly settingsOpen?: boolean;
  readonly initialTab?: WorkspaceTab;
}) {
  const registry = use(RegistryContext);
  const [model] = useState(() => createWorkspaceTabsModel(props.initialTab));
  const state = useAtomValue(model.resolved);
  const dispatch = (action: WorkspaceTabsAction) => {
    registry.set(model.stored, workspaceTabsReducer(registry.get(model.resolved), action));
  };
  const context = {
    state,
    dispatch,
    isTabActive: (tab: WorkspaceTab) => registry.get(model.resolved).selectedTab === tab,
    bottomClearance: 0,
    settingsOpen: props.settingsOpen ?? false,
    getScrollOffset: model.getScrollOffset,
    recordScrollOffset: model.recordScrollOffset,
    cancelSearch: (tab: WorkspaceSearchTab) => {
      model.recordScrollOffset(tab, registry.get(model.resolved).tabs[tab].searchEntryOffset);
      dispatch({ type: "cancel", tab });
    },
    handleTabBarPress: model.handleTabBarPress,
    requestScrollToTop: model.requestScrollToTop,
    subscribeScrollToTop: model.subscribeScrollToTop,
  };
  return <WorkspaceTabsContext value={context}>{props.children}</WorkspaceTabsContext>;
}
