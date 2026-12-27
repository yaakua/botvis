import type { StaticScreenProps } from "@react-navigation/native";

import { BotStoreScreen, type BotStoreRouteParams } from "./BotStoreScreen";

export function BotStoreRouteScreen({ route }: StaticScreenProps<BotStoreRouteParams | undefined>) {
  return <BotStoreScreen initialSlug={route.params?.slug} />;
}
