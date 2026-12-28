import type { SessionCenterGroupingMode } from "@t3tools/client-runtime/state/session-center";

import {
  MOBILE_SESSION_CENTER_GROUPS,
  normalizeMobileSessionCenterGroupingMode,
  type MobileSessionCenterGroupingMode,
} from "./sessionCenter.logic";

export const SESSION_CENTER_PAGER_GROUPS = MOBILE_SESSION_CENTER_GROUPS;

export function getSessionCenterGroupIndex(
  mode: SessionCenterGroupingMode | null | undefined,
): number {
  const normalized = normalizeMobileSessionCenterGroupingMode(mode);
  const index = SESSION_CENTER_PAGER_GROUPS.indexOf(normalized);
  return index >= 0 ? index : 0;
}

export function getSessionCenterGroupAtIndex(index: number): MobileSessionCenterGroupingMode {
  const clamped = Math.min(SESSION_CENTER_PAGER_GROUPS.length - 1, Math.max(0, Math.round(index)));
  return SESSION_CENTER_PAGER_GROUPS[clamped] ?? "recent";
}

export function resolveSessionCenterPagerProgress(input: {
  readonly offsetX: number;
  readonly pageWidth: number;
  readonly pageCount?: number | undefined;
}): number {
  const count = input.pageCount ?? SESSION_CENTER_PAGER_GROUPS.length;
  if (count <= 1 || !Number.isFinite(input.pageWidth) || input.pageWidth <= 0) {
    return 0;
  }
  const raw = input.offsetX / input.pageWidth;
  if (!Number.isFinite(raw)) return 0;
  return Math.min(count - 1, Math.max(0, raw));
}

export function resolveSessionCenterPagerPageIndex(input: {
  readonly offsetX: number;
  readonly pageWidth: number;
  readonly pageCount?: number | undefined;
}): number {
  return Math.round(resolveSessionCenterPagerProgress(input));
}

export function shouldMountSessionCenterPagerPage(input: {
  readonly pageIndex: number;
  readonly activeIndex: number;
  readonly visitedIndices: ReadonlySet<number>;
}): boolean {
  return (
    input.pageIndex === input.activeIndex ||
    Math.abs(input.pageIndex - input.activeIndex) <= 1 ||
    input.visitedIndices.has(input.pageIndex)
  );
}

export function isSessionCenterPagerSettledAtBoundary(input: {
  readonly offsetX: number;
  readonly pageWidth: number;
  readonly velocityX?: number | undefined;
}): boolean {
  if (!Number.isFinite(input.pageWidth) || input.pageWidth <= 0) return false;
  if (input.velocityX !== undefined && Math.abs(input.velocityX) > 0.05) {
    return false;
  }
  const progress = resolveSessionCenterPagerProgress({
    offsetX: input.offsetX,
    pageWidth: input.pageWidth,
  });
  return Math.abs(progress - Math.round(progress)) < 0.01;
}

export function resolveSettledSessionCenterPagerGroup(input: {
  readonly offsetX: number;
  readonly pageWidth: number;
  readonly currentGroup: SessionCenterGroupingMode;
  readonly programmaticTargetIndex: number | null;
}): {
  readonly settledIndex: number;
  readonly nextGroup: MobileSessionCenterGroupingMode | null;
  readonly clearProgrammaticTarget: boolean;
} {
  const currentNormalized = normalizeMobileSessionCenterGroupingMode(input.currentGroup);
  if (!Number.isFinite(input.pageWidth) || input.pageWidth <= 0) {
    return {
      settledIndex: getSessionCenterGroupIndex(currentNormalized),
      nextGroup: null,
      clearProgrammaticTarget: false,
    };
  }
  const settledIndex = resolveSessionCenterPagerPageIndex({
    offsetX: input.offsetX,
    pageWidth: input.pageWidth,
  });
  if (input.programmaticTargetIndex !== null) {
    return {
      settledIndex,
      nextGroup: null,
      clearProgrammaticTarget: settledIndex === input.programmaticTargetIndex,
    };
  }
  const targetGroup = getSessionCenterGroupAtIndex(settledIndex);
  return {
    settledIndex,
    nextGroup: targetGroup !== currentNormalized ? targetGroup : null,
    clearProgrammaticTarget: false,
  };
}
