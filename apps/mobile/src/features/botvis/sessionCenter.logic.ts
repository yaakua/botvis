import type { SessionCenterGroupingMode } from "@t3tools/client-runtime/state/session-center";

export const MOBILE_SESSION_CENTER_GROUPS = ["recent", "project", "tasks"] as const;
export type MobileSessionCenterGroupingMode = (typeof MOBILE_SESSION_CENTER_GROUPS)[number];

export function normalizeMobileSessionCenterGroupingMode(
  mode: SessionCenterGroupingMode | null | undefined,
): MobileSessionCenterGroupingMode {
  if (mode === "project" || mode === "tasks") {
    return mode;
  }
  return "recent";
}

export function shouldShowSessionCenterHeaderMarkRead(input: {
  readonly showControls: boolean;
  readonly searching: boolean;
  readonly historyMode: boolean;
  readonly groupingMode: SessionCenterGroupingMode;
  readonly unreadCount: number;
}): boolean {
  if (!input.showControls || input.searching || input.unreadCount <= 0) {
    return false;
  }
  if (input.historyMode) {
    return true;
  }
  return normalizeMobileSessionCenterGroupingMode(input.groupingMode) !== "tasks";
}
