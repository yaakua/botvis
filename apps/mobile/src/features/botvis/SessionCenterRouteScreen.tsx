import type { StaticScreenProps } from "@react-navigation/native";

import { SessionCenterScreen, type SessionCenterRouteParams } from "./SessionCenterScreen";

export function SessionCenterRouteScreen({
  route,
}: StaticScreenProps<SessionCenterRouteParams | undefined>) {
  return (
    <SessionCenterScreen
      initialStatusFilter={route.params?.initialStatusFilter}
      initialGroupingMode={route.params?.initialGroupingMode}
      initialHistoryMode={route.params?.initialHistoryMode}
    />
  );
}
