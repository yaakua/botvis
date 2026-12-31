import type { MobileSessionCenterGroupingMode } from "./sessionCenter.logic";

export const PHONE_SIDEBAR_TABS = ["recent", "bots", "project"] as const;
export type PhoneSidebarTabId = (typeof PHONE_SIDEBAR_TABS)[number];

export function resolvePhoneSidebarActiveTab(input: {
  readonly bots: boolean;
  readonly groupingMode: MobileSessionCenterGroupingMode;
}): PhoneSidebarTabId {
  if (input.bots) {
    return "bots";
  }
  if (input.groupingMode === "project") {
    return "project";
  }
  return "recent";
}

export function getPhoneSidebarTabIndex(tab: PhoneSidebarTabId): number {
  const idx = PHONE_SIDEBAR_TABS.indexOf(tab);
  return idx >= 0 ? idx : 0;
}

export function resolvePhoneSidebarTabDirection(
  from: PhoneSidebarTabId,
  to: PhoneSidebarTabId,
): -1 | 0 | 1 {
  const diff = getPhoneSidebarTabIndex(to) - getPhoneSidebarTabIndex(from);
  if (diff > 0) return 1;
  if (diff < 0) return -1;
  return 0;
}

export function markPhoneSidebarTabVisited(
  visited: ReadonlySet<PhoneSidebarTabId>,
  tab: PhoneSidebarTabId,
): ReadonlySet<PhoneSidebarTabId> {
  if (visited.has(tab)) {
    return visited;
  }
  const next = new Set(visited);
  next.add(tab);
  return next;
}

export function resolvePhoneSidebarIndicatorGeometry(input: {
  readonly progress: number;
  readonly tabBarWidth: number;
  readonly tabCount?: number | undefined;
  readonly insetX?: number | undefined;
  readonly isRTL?: boolean | undefined;
}): { readonly translateX: number; readonly width: number } {
  "worklet";
  const count = input.tabCount ?? PHONE_SIDEBAR_TABS.length;
  if (count <= 0 || !Number.isFinite(input.tabBarWidth) || input.tabBarWidth <= 0) {
    return { translateX: 0, width: 0 };
  }
  const slotWidth = input.tabBarWidth / count;
  const inset = Math.max(0, Math.min(input.insetX ?? 14, slotWidth / 3));
  const width = Math.max(0, slotWidth - inset * 2);
  const clamped = Math.max(0, Math.min(count - 1, input.progress));
  const direction = input.isRTL ? -1 : 1;
  return {
    translateX: clamped * slotWidth * direction + inset * direction,
    width,
  };
}
