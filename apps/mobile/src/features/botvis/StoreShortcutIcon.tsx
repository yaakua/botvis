import {
  getStoreUpdateCount,
  refreshStoreUpdates,
  subscribeStoreUpdates,
} from "@t3tools/client-runtime/bot-store";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { botvisMobileApi } from "./api";
import { isBotvisDemoEnvironmentId } from "./demoWorkspace";
import { usePrimaryBotvisEnvironment } from "./state";

export function StoreShortcutIcon({ size }: { size: number }) {
  const { environmentId: id, isConnected } = usePrimaryBotvisEnvironment();
  const count = useSyncExternalStore(subscribeStoreUpdates, () => getStoreUpdateCount(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh installed versions when the app resumes or reconnects
  useEffect(() => {
    if (!id || !isConnected || isBotvisDemoEnvironmentId(id)) return;
    const refresh = () => {
      void refreshStoreUpdates(id, () =>
        Promise.all([
          botvisMobileApi.listCloudBotStoreListings(id),
          botvisMobileApi.listInstalledBotPacks(id),
        ]),
      );
    };
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [id, isConnected]);
  return (
    <View pointerEvents="none">
      <SymbolView name="storefront" size={size} tintColorClassName="accent-primary-text" />
      <View className="absolute -bottom-1 -right-1">
        <SymbolView
          name={{ ios: "bolt.fill", android: "bolt" }}
          size={11}
          tintColorClassName="accent-amber-500"
        />
      </View>
      {count > 0 ? (
        <View className="absolute -right-2 -top-2 min-w-3.5 items-center rounded-full bg-red-500 px-0.5">
          <Text className="text-[9px] font-t3-bold leading-[14px] text-white">
            {count > 9 ? "9+" : count}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
