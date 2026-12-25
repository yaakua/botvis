import type { ComponentType } from "react";

export type ChatToolsBadgeTone = "running" | "warning" | "destructive" | "muted";

export interface ChatToolsTriggerIndicator {
  readonly tone: "destructive" | "warning" | "running";
  readonly count?: number | null | undefined;
}

export interface ChatToolsMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
  readonly iconClassName?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly badgeLabel?: string | null | undefined;
  readonly badgeTone?: ChatToolsBadgeTone | undefined;
  readonly badgeDataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
  readonly onSelect: () => void;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
}

export interface ChatToolsMenuGroup {
  readonly id: string;
  readonly label?: string | undefined;
  readonly items: ReadonlyArray<ChatToolsMenuItem>;
}

export interface FleetBatchIndicatorInput {
  readonly phase: string;
  readonly blocked: number;
  readonly working: number;
}

/**
 * Matches a single-character menu shortcut case-insensitively among enabled items.
 * Multi-key chords such as "Alt+S" are intentionally skipped because global handlers own them.
 */
export function resolveChatToolsMenuShortcut(
  groups: ReadonlyArray<ChatToolsMenuGroup>,
  key: string,
): ChatToolsMenuItem | null {
  if (key.length !== 1) return null;
  const normalized = key.toUpperCase();
  for (const group of groups) {
    for (const item of group.items) {
      if (item.disabled) continue;
      if (!item.shortcut || item.shortcut.length !== 1) continue;
      if (item.shortcut.toUpperCase() === normalized) {
        return item;
      }
    }
  }
  return null;
}

/**
 * Summarizes Project View Fleet status for the quiet composer tools trigger.
 * Only urgent states (blocked, waiting) or active work (working) surface on the trigger.
 */
export function resolveProjectToolsTriggerIndicator(
  fleetBatch: FleetBatchIndicatorInput | null | undefined,
): ChatToolsTriggerIndicator | null {
  if (!fleetBatch) return null;
  if (fleetBatch.phase === "blocked") {
    return {
      tone: "destructive",
      count: fleetBatch.blocked > 0 ? fleetBatch.blocked : null,
    };
  }
  if (fleetBatch.phase === "waiting") {
    return { tone: "warning" };
  }
  if (fleetBatch.phase === "working") {
    return { tone: "running" };
  }
  return null;
}
