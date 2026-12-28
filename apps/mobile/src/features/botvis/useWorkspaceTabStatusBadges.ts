import { computeSessionCenterCounts } from "@t3tools/client-runtime/state/session-center";
import { useMemo } from "react";

import {
  EMPTY_WORKSPACE_TAB_STATUS_BADGE,
  resolveWorkspaceTabStatusBadgeFromSessionCenterCounts,
  type WorkspaceTabStatusBadge,
} from "./tabStatus.logic";
import { useMobileSessionCenter } from "./useMobileSessionCenter";

export interface WorkspaceTabStatusBadges {
  readonly bots: WorkspaceTabStatusBadge;
  readonly threads: WorkspaceTabStatusBadge;
  readonly schedules: WorkspaceTabStatusBadge;
}

const EMPTY_WORKSPACE_TAB_STATUS_BADGES: WorkspaceTabStatusBadges = {
  bots: EMPTY_WORKSPACE_TAB_STATUS_BADGE,
  threads: EMPTY_WORKSPACE_TAB_STATUS_BADGE,
  schedules: EMPTY_WORKSPACE_TAB_STATUS_BADGE,
};

/**
 * Provides status badges for the mobile workspace tab bar.
 *
 * - The Bot tab intentionally never shows a badge on mobile.
 * - The Sessions ("threads") tab badge is derived from the exact same Session Center
 *   counts as the "Recent" sub-tab in `SessionCenterScreen` so both stay strictly in sync.
 */
export function useWorkspaceTabStatusBadges(options?: {
  readonly enabled?: boolean | undefined;
}): WorkspaceTabStatusBadges {
  const enabled = options?.enabled !== false;
  const sessionCenter = useMobileSessionCenter({
    enabled,
    active: enabled,
  });

  return useMemo(() => {
    if (!enabled) {
      return EMPTY_WORKSPACE_TAB_STATUS_BADGES;
    }
    const scheduleCounts = computeSessionCenterCounts(
      sessionCenter.items.filter((item) => item.sourceKind === "schedule"),
    );
    return {
      bots: EMPTY_WORKSPACE_TAB_STATUS_BADGE,
      threads: resolveWorkspaceTabStatusBadgeFromSessionCenterCounts(sessionCenter.counts),
      schedules: resolveWorkspaceTabStatusBadgeFromSessionCenterCounts(scheduleCounts),
    };
  }, [enabled, sessionCenter.counts, sessionCenter.items]);
}
