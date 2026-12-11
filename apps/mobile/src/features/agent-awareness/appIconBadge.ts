import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { createAppIconBadgeSynchronizer, type AppIconBadgeDriver } from "./appIconBadge.logic";

function hasBadgePermission(permissions: Notifications.NotificationPermissionsStatus): boolean {
  if (permissions.granted) return true;
  return Platform.OS === "ios" && permissions.ios?.allowsBadge === true;
}

const defaultDriver: AppIconBadgeDriver = {
  isSupportedPlatform: () => Platform.OS === "ios" || Platform.OS === "android",
  getBadgePermissionGranted: async () => {
    const permissions = await Notifications.getPermissionsAsync();
    return {
      granted: hasBadgePermission(permissions),
      canAskAgain: permissions.canAskAgain,
    };
  },
  requestBadgePermission: async () => {
    const requested = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: true,
        allowSound: true,
      },
    });
    return hasBadgePermission(requested);
  },
  setBadgeCount: async (count) => {
    await Notifications.setBadgeCountAsync(count);
  },
  subscribeAppState: (listener) => {
    const sub = AppState.addEventListener("change", listener);
    return () => sub.remove();
  },
};

/**
 * Keeps the native app icon badge aligned with the unified cross-client
 * attention + unread thread count across all connected environments.
 */
export function installAppIconBadgeSync(driver: AppIconBadgeDriver = defaultDriver): () => void {
  if (!driver.isSupportedPlatform()) {
    return () => {};
  }

  const sync = createAppIconBadgeSynchronizer(driver);

  const unsubscribeThreads = appAtomRegistry.subscribe(
    environmentThreadShells.navigationThreadShellsAtom,
    (threads) => {
      void sync.syncThreads(threads);
    },
    { immediate: true },
  );

  const unsubscribeAppState = driver.subscribeAppState((nextState) => {
    if (nextState === "active" || nextState === "background") {
      const threads = appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom);
      void sync.recheckPermissionAndSync(threads);
    }
  });

  return () => {
    sync.dispose();
    unsubscribeThreads();
    unsubscribeAppState();
  };
}
