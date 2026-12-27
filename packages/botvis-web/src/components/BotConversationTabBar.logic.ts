import type { Conversation } from "@botvis/contracts";
import type { ContextMenuItem } from "@t3tools/contracts";
import {
  isMacPlatform,
  matchesKeybindingShortcut,
  parseKeybindingShortcut,
  type ShortcutEventLike,
} from "@t3tools/shared/keybindings";

import { isActiveConversationStatus } from "./botLiveStatus.logic.ts";
import type { BotSidebarStatusKind, BotvisTextTranslator } from "./BotvisSidebarSection.logic.ts";

export interface TabStripOverflowState {
  readonly canScrollLeft: boolean;
  readonly canScrollRight: boolean;
  readonly isOverflowing: boolean;
}

const DEFAULT_OVERFLOW_EPSILON = 2;
const DEFAULT_TAB_GAP_PX = 4;

export const MAX_MEASURED_IDLE_TABS = 64;
export const DEFAULT_HIDDEN_MENU_TODAY_LIMIT = 8;
export const DEFAULT_HIDDEN_MENU_NON_TODAY_LIMIT = 3;

export interface MeasuredTabCandidate {
  readonly id: string;
  /** True for selected, draft, running/waiting/attention, or unread tabs that must not be auto-hidden. */
  readonly priority: boolean;
  /** Measured tab width in px. */
  readonly width: number;
  /** Latest activity timestamp in ms used to keep recent read tabs ahead of older ones when overflowing. */
  readonly activityMs: number;
  /** Creation timestamp in ms as tie-breaker. */
  readonly createdMs: number;
}

function computeRowWidth(widths: ReadonlyArray<number>, gapPx: number): number {
  if (widths.length === 0) return 0;
  let total = 0;
  for (const width of widths) {
    total += width;
  }
  return total + (widths.length - 1) * gapPx;
}

/**
 * Auto-hides lowest-priority read/idle tabs only when all candidate tabs cannot fit.
 * Priority tabs (selected, draft, running/waiting/attention, unread) are never auto-hidden.
 */
export function selectAutoHiddenTabIds(input: {
  readonly candidates: ReadonlyArray<MeasuredTabCandidate>;
  readonly containerWidth: number;
  readonly newChatButtonWidth: number;
  readonly menuTriggerWidth: number;
  readonly baseHistoryMenuTriggerWidth?: number | undefined;
  readonly hasBaseHistoryEntries: boolean;
  readonly gapPx?: number;
  readonly epsilon?: number;
}): Set<string> {
  const hiddenIds = new Set<string>();
  const gapPx = input.gapPx ?? DEFAULT_TAB_GAP_PX;
  const epsilon = input.epsilon ?? DEFAULT_OVERFLOW_EPSILON;

  if (input.candidates.length === 0 || input.containerWidth <= 0) {
    return hiddenIds;
  }

  // Never auto-hide before DOM measurements are available.
  if (input.candidates.some((candidate) => candidate.width <= 0)) {
    return hiddenIds;
  }

  const stripAreaBudget = Math.max(0, input.containerWidth - input.newChatButtonWidth - gapPx);
  const menuReservation = input.menuTriggerWidth > 0 ? input.menuTriggerWidth + gapPx : 0;
  const baseHistoryMenuWidth = input.baseHistoryMenuTriggerWidth ?? input.menuTriggerWidth;
  const baseHistoryReservation = baseHistoryMenuWidth > 0 ? baseHistoryMenuWidth + gapPx : 0;
  const budgetWhenAllFit = input.hasBaseHistoryEntries
    ? Math.max(0, stripAreaBudget - baseHistoryReservation)
    : stripAreaBudget;

  const allTabsWidth = computeRowWidth(
    input.candidates.map((candidate) => candidate.width),
    gapPx,
  );
  if (allTabsWidth <= budgetWhenAllFit + epsilon) {
    return hiddenIds;
  }

  // Not all tabs fit: reserve space for the dropdown menu and auto-hide lowest-priority read tabs.
  const budgetWithMenu = Math.max(0, stripAreaBudget - menuReservation);
  let usedWidth = 0;
  let keptCount = 0;

  const nonPriority: Array<{ readonly candidate: MeasuredTabCandidate; readonly index: number }> =
    [];
  for (let index = 0; index < input.candidates.length; index += 1) {
    const candidate = input.candidates[index]!;
    if (candidate.priority) {
      usedWidth += (keptCount > 0 ? gapPx : 0) + candidate.width;
      keptCount += 1;
    } else {
      nonPriority.push({ candidate, index });
    }
  }

  nonPriority.sort((a, b) => {
    if (a.candidate.activityMs !== b.candidate.activityMs) {
      return b.candidate.activityMs - a.candidate.activityMs;
    }
    if (a.candidate.createdMs !== b.candidate.createdMs) {
      return b.candidate.createdMs - a.candidate.createdMs;
    }
    return b.index - a.index;
  });

  let packingStopped = false;
  for (const { candidate } of nonPriority) {
    if (packingStopped) {
      hiddenIds.add(candidate.id);
      continue;
    }
    const addedWidth = (keptCount > 0 ? gapPx : 0) + candidate.width;
    if (usedWidth + addedWidth <= budgetWithMenu + epsilon) {
      usedWidth += addedWidth;
      keptCount += 1;
    } else {
      packingStopped = true;
      hiddenIds.add(candidate.id);
    }
  }

  return hiddenIds;
}

export function computeTabStripOverflow(
  metrics: {
    readonly scrollLeft: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
    readonly availableWidth?: number;
  },
  epsilon = DEFAULT_OVERFLOW_EPSILON,
): TabStripOverflowState {
  const maxScrollLeft = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
  const isOverflowing =
    metrics.scrollWidth - (metrics.availableWidth ?? metrics.clientWidth) > epsilon;
  if (!isOverflowing) {
    return {
      canScrollLeft: false,
      canScrollRight: false,
      isOverflowing: false,
    };
  }
  const canScrollLeft = metrics.scrollLeft > epsilon;
  const canScrollRight = metrics.scrollLeft < maxScrollLeft - epsilon;
  return {
    canScrollLeft,
    canScrollRight,
    isOverflowing: true,
  };
}

/**
 * Counts rendered tabs in the strip that are clipped or scrolled outside the
 * horizontal viewport (e.g. when too many priority tabs overflow the strip).
 */
export function countViewportOverflowTabs(input: {
  readonly tabBounds: ReadonlyArray<{ readonly left: number; readonly right: number }>;
  readonly scrollLeft: number;
  readonly clientWidth: number;
  readonly epsilon?: number;
}): number {
  const epsilon = input.epsilon ?? DEFAULT_OVERFLOW_EPSILON;
  if (input.tabBounds.length <= 1 || input.clientWidth <= 0) {
    return 0;
  }
  const viewLeft = input.scrollLeft;
  const viewRight = viewLeft + input.clientWidth;
  let hiddenCount = 0;
  for (const tab of input.tabBounds) {
    if (tab.left < viewLeft - epsilon || tab.right > viewRight + epsilon) {
      hiddenCount += 1;
    }
  }
  return Math.min(hiddenCount, input.tabBounds.length - 1);
}

/**
 * Converts vertical wheel input into horizontal scroll delta when hovering a
 * single-row tab strip, while letting native horizontal trackpad gestures pass through.
 */
export function resolveHorizontalWheelDelta(input: {
  readonly deltaX: number;
  readonly deltaY: number;
}): number | null {
  if (input.deltaY === 0) return null;
  if (Math.abs(input.deltaY) <= Math.abs(input.deltaX)) return null;
  return input.deltaY;
}

function isSameLocalCalendarDay(timestampIso: string | null | undefined, now: Date): boolean {
  if (!timestampIso) return false;
  const parsed = Date.parse(timestampIso);
  if (Number.isNaN(parsed)) return false;
  const date = new Date(parsed);
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

function resolveActivityIso(
  conv: Conversation,
  latestActivityAtByConversationId?: ReadonlyMap<string, string> | undefined,
): string {
  const hostTs = latestActivityAtByConversationId?.get(conv.id);
  if (hostTs) {
    const hostMs = Date.parse(hostTs);
    const convMs = Date.parse(conv.updatedAt || conv.createdAt);
    if (!Number.isNaN(hostMs) && (Number.isNaN(convMs) || hostMs >= convMs)) {
      return hostTs;
    }
  }
  return conv.updatedAt || conv.createdAt;
}

export interface PartitionedHiddenConversations {
  /** Priority (unread/active) + capped recent read/idle hidden conversations shown inline in the dropdown. */
  readonly visibleHidden: Conversation[];
  /** Hidden conversations omitted from the dropdown and routed to the History dialog. */
  readonly overflowHiddenCount: number;
  /** Number of priority (unread / running / waiting / attention) hidden conversations. */
  readonly priorityHiddenCount: number;
  /** All read & idle hidden conversation IDs eligible for one-click "Clear read". */
  readonly clearableIdleIds: string[];
}

function resolveMenuStatusPriorityRank(status: BotSidebarStatusKind): number {
  switch (status) {
    case "attention":
      return 1;
    case "running":
      return 2;
    case "waiting":
      return 3;
    case "unread":
      return 4;
    case "idle":
      return 5;
  }
}

export interface ConversationMenuTabLike {
  readonly id: string;
  readonly active: boolean;
  readonly status: BotSidebarStatusKind;
  readonly isDraft?: boolean | undefined;
  readonly activityMs: number;
  readonly createdMs: number;
}

/**
 * Orders open tabs inside the overflow dropdown while keeping the top tab strip order untouched:
 * New Chat draft -> attention / running / waiting -> unread -> read (active first, then latest activity).
 */
export function sortTabsForConversationMenu<T extends ConversationMenuTabLike>(
  tabs: ReadonlyArray<T>,
): T[] {
  return tabs
    .map((tab, index) => ({
      tab,
      index,
      rank: tab.isDraft ? 0 : resolveMenuStatusPriorityRank(tab.status),
    }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.tab.active !== b.tab.active) return a.tab.active ? -1 : 1;
      if (a.tab.activityMs !== b.tab.activityMs) return b.tab.activityMs - a.tab.activityMs;
      if (a.tab.createdMs !== b.tab.createdMs) return b.tab.createdMs - a.tab.createdMs;
      return a.index - b.index;
    })
    .map((entry) => entry.tab);
}

/**
 * Caps read/idle hidden & scheduled conversations in the Bot conversation dropdown:
 * - Always keeps unread/active hidden conversations visible, ordered by attention/running/waiting/unread.
 * - For read/idle conversations: shows more when they happened today (default up to 8);
 *   for non-today items, caps to at most 3 total (filling up to 3 when today has fewer than 3).
 */
export function partitionHiddenConversationsForMenu(input: {
  readonly hiddenConversations: ReadonlyArray<Conversation>;
  readonly conversationStatusById: ReadonlyMap<string, BotSidebarStatusKind>;
  readonly latestActivityAtByConversationId?: ReadonlyMap<string, string> | undefined;
  readonly now?: Date | undefined;
  readonly todayLimit?: number | undefined;
  readonly nonTodayLimit?: number | undefined;
}): PartitionedHiddenConversations {
  const now = input.now ?? new Date();
  const todayLimit = input.todayLimit ?? DEFAULT_HIDDEN_MENU_TODAY_LIMIT;
  const nonTodayLimit = input.nonTodayLimit ?? DEFAULT_HIDDEN_MENU_NON_TODAY_LIMIT;

  const priorityEntries: Array<{
    readonly conv: Conversation;
    readonly rank: number;
    readonly index: number;
  }> = [];
  const idleHidden: Conversation[] = [];
  for (let index = 0; index < input.hiddenConversations.length; index += 1) {
    const conv = input.hiddenConversations[index]!;
    const status = input.conversationStatusById.get(conv.id) ?? "idle";
    if (status !== "idle") {
      priorityEntries.push({
        conv,
        rank: resolveMenuStatusPriorityRank(status),
        index,
      });
    } else {
      idleHidden.push(conv);
    }
  }
  priorityEntries.sort((a, b) => a.rank - b.rank || a.index - b.index);
  const priorityHidden = priorityEntries.map((entry) => entry.conv);

  const todayIdle: Conversation[] = [];
  const olderIdle: Conversation[] = [];
  for (const conv of idleHidden) {
    const activityIso = resolveActivityIso(conv, input.latestActivityAtByConversationId);
    if (isSameLocalCalendarDay(activityIso, now)) {
      todayIdle.push(conv);
    } else {
      olderIdle.push(conv);
    }
  }

  let visibleIdle: Conversation[];
  if (todayIdle.length >= nonTodayLimit) {
    visibleIdle = todayIdle.slice(0, todayLimit);
  } else {
    const remainingSlots = Math.max(0, nonTodayLimit - todayIdle.length);
    visibleIdle = [...todayIdle, ...olderIdle.slice(0, remainingSlots)];
  }

  const visibleHidden = [...priorityHidden, ...visibleIdle];
  return {
    visibleHidden,
    overflowHiddenCount: Math.max(0, input.hiddenConversations.length - visibleHidden.length),
    priorityHiddenCount: priorityHidden.length,
    clearableIdleIds: idleHidden.map((conv) => conv.id),
  };
}

/**
 * Computes the compact badge count on the conversation menu trigger:
 * counts remaining unshown tabs (auto-hidden tabs + tabs clipped out of the strip viewport)
 * plus any priority (unread/active) hidden sessions, excluding visible tabs and idle read history.
 */
export function computeConversationMenuBadgeCount(input: {
  readonly autoHiddenTabCount: number;
  readonly overflowTabCount?: number | undefined;
  readonly priorityHiddenCount: number;
}): number {
  return Math.max(
    0,
    input.autoHiddenTabCount + (input.overflowTabCount ?? 0) + input.priorityHiddenCount,
  );
}

const CLOSE_CONVERSATION_SHORTCUT = parseKeybindingShortcut("mod+w")!;

export function matchesCloseConversationShortcut(
  event: ShortcutEventLike,
  platform: string,
): boolean {
  return matchesKeybindingShortcut(event, CLOSE_CONVERSATION_SHORTCUT, platform);
}

export function closeConversationShortcutLabel(platform: string): string {
  return isMacPlatform(platform) ? "⌘W" : "Ctrl+W";
}

export type CloseActiveConversationTabAction =
  | { readonly kind: "close-draft" }
  | { readonly kind: "close-conversation"; readonly conversationId: string }
  | { readonly kind: "blocked-active" }
  | { readonly kind: "none" };

/**
 * Resolves what pressing Cmd+W / Ctrl+W should do in the Bot conversation tab bar
 * when neither the terminal nor the right panel consumed the shortcut.
 */
export function resolveCloseActiveConversationTabAction(input: {
  readonly isDraftConversation: boolean;
  readonly selectedConversationId: string | null;
  readonly activeConversations: ReadonlyArray<{ readonly id: string }>;
  readonly conversationStatusById: ReadonlyMap<string, BotSidebarStatusKind>;
}): CloseActiveConversationTabAction {
  if (input.isDraftConversation) {
    return input.selectedConversationId !== null ? { kind: "close-draft" } : { kind: "none" };
  }
  const convId = input.selectedConversationId;
  if (convId === null) {
    return { kind: "none" };
  }
  if (!input.activeConversations.some((conv) => conv.id === convId)) {
    return { kind: "none" };
  }
  if (isActiveConversationStatus(input.conversationStatusById.get(convId))) {
    return { kind: "blocked-active" };
  }
  return { kind: "close-conversation", conversationId: convId };
}

export type ConversationTabContextMenuAction =
  | "close"
  | "close-others"
  | "close-left"
  | "close-right"
  | "close-all";

export interface ConversationTabCloseCandidate {
  readonly id: string;
  readonly isDraft: boolean;
  readonly canClose: boolean;
}

export interface ConversationTabBatchClosePlan {
  readonly conversationIds: ReadonlyArray<string>;
  readonly closeDraft: boolean;
  readonly preferredFallbackId: string | null;
}

function collectClosableFromTabs(
  tabs: ReadonlyArray<ConversationTabCloseCandidate>,
  preferredFallbackId: string | null,
): ConversationTabBatchClosePlan {
  const conversationIds: string[] = [];
  let closeDraft = false;
  for (const tab of tabs) {
    if (!tab.canClose) continue;
    if (tab.isDraft) {
      closeDraft = true;
    } else {
      conversationIds.push(tab.id);
    }
  }
  return { conversationIds, closeDraft, preferredFallbackId };
}

export function isConversationTabBatchCloseActionable(
  plan: ConversationTabBatchClosePlan,
): boolean {
  return plan.conversationIds.length > 0 || plan.closeDraft;
}

/**
 * Resolves tabs closed by a tab context-menu action, skipping protected active tabs
 * (`canClose === false`) and matching left/right availability against visible strip tabs.
 */
export function resolveConversationTabBatchClose(input: {
  readonly action: ConversationTabContextMenuAction;
  readonly targetTabId: string;
  readonly allTabs: ReadonlyArray<ConversationTabCloseCandidate>;
  readonly visibleTabs?: ReadonlyArray<ConversationTabCloseCandidate> | undefined;
}): ConversationTabBatchClosePlan {
  const empty: ConversationTabBatchClosePlan = {
    conversationIds: [],
    closeDraft: false,
    preferredFallbackId: null,
  };
  const allIndex = input.allTabs.findIndex((tab) => tab.id === input.targetTabId);
  if (allIndex < 0) return empty;

  const targetTab = input.allTabs[allIndex]!;
  const visibleTabs = input.visibleTabs ?? input.allTabs;
  const visibleIndex = visibleTabs.findIndex((tab) => tab.id === input.targetTabId);
  const anchorFallbackId = targetTab.isDraft ? null : targetTab.id;

  switch (input.action) {
    case "close":
      return collectClosableFromTabs([targetTab], null);
    case "close-others":
      return collectClosableFromTabs(
        input.allTabs.filter((tab) => tab.id !== input.targetTabId),
        anchorFallbackId,
      );
    case "close-left": {
      if (visibleIndex >= 0 && !visibleTabs.slice(0, visibleIndex).some((tab) => tab.canClose)) {
        return empty;
      }
      return collectClosableFromTabs(input.allTabs.slice(0, allIndex), anchorFallbackId);
    }
    case "close-right": {
      if (visibleIndex >= 0 && !visibleTabs.slice(visibleIndex + 1).some((tab) => tab.canClose)) {
        return empty;
      }
      return collectClosableFromTabs(input.allTabs.slice(allIndex + 1), anchorFallbackId);
    }
    case "close-all":
      return collectClosableFromTabs(input.allTabs, null);
  }
}

export function buildConversationTabContextMenuItems(input: {
  readonly targetTabId: string;
  readonly targetActive: boolean;
  readonly allTabs: ReadonlyArray<ConversationTabCloseCandidate>;
  readonly visibleTabs?: ReadonlyArray<ConversationTabCloseCandidate> | undefined;
  readonly closeShortcutHint?: string | undefined;
  readonly t: BotvisTextTranslator;
}): ContextMenuItem<ConversationTabContextMenuAction>[] {
  const canRun = (action: ConversationTabContextMenuAction) =>
    isConversationTabBatchCloseActionable(
      resolveConversationTabBatchClose({
        action,
        targetTabId: input.targetTabId,
        allTabs: input.allTabs,
        visibleTabs: input.visibleTabs,
      }),
    );

  return [
    {
      id: "close",
      label: input.t("Close tab", "关闭标签页"),
      ...(input.targetActive && input.closeShortcutHint ? { detail: input.closeShortcutHint } : {}),
      disabled: !canRun("close"),
    },
    {
      id: "close-others",
      label: input.t("Close other tabs", "关闭其他标签页"),
      disabled: !canRun("close-others"),
    },
    {
      id: "close-left",
      label: input.t("Close tabs to the left", "关闭左侧所有标签页"),
      disabled: !canRun("close-left"),
    },
    {
      id: "close-right",
      label: input.t("Close tabs to the right", "关闭右侧所有标签页"),
      disabled: !canRun("close-right"),
    },
    {
      id: "close-all",
      label: input.t("Close all tabs", "关闭所有标签页"),
      separatorBefore: true,
      disabled: !canRun("close-all"),
    },
  ];
}

export interface ResolveAfterCloseTabsInput {
  readonly activeConversations: ReadonlyArray<{ readonly id: string }>;
  readonly conversationStatusById: ReadonlyMap<string, BotSidebarStatusKind>;
  readonly selectedConversationId: string | null;
  readonly preferredSelectedConversationId: string | null;
  readonly isDraftConversation: boolean;
  readonly closingConversationIds: ReadonlyArray<string>;
  readonly closeDraft?: boolean | undefined;
  readonly preferredFallbackId?: string | null | undefined;
}

export interface ResolveAfterCloseTabsResult {
  readonly closedConversationIds: ReadonlyArray<string>;
  readonly nextSelectedConversationId: string | null;
  readonly nextIsDraftConversation: boolean;
  readonly selectionChanged: boolean;
}

/**
 * Computes the sanitized set of closed conversation IDs and the next Bot tab selection
 * after closing one or more conversation tabs (and optionally the New Chat draft tab).
 */
export function resolveAfterClosingConversationTabs(
  input: ResolveAfterCloseTabsInput,
): ResolveAfterCloseTabsResult {
  const activeIdSet = new Set(input.activeConversations.map((conv) => conv.id));
  const closingSet = new Set<string>();
  const closedConversationIds: string[] = [];

  for (const convId of input.closingConversationIds) {
    if (!activeIdSet.has(convId) || closingSet.has(convId)) continue;
    if (isActiveConversationStatus(input.conversationStatusById.get(convId))) continue;
    closingSet.add(convId);
    closedConversationIds.push(convId);
  }

  const shouldCloseDraft = Boolean(input.closeDraft) && input.isDraftConversation;
  if (closedConversationIds.length === 0 && !shouldCloseDraft) {
    return {
      closedConversationIds: [],
      nextSelectedConversationId: input.selectedConversationId,
      nextIsDraftConversation: input.isDraftConversation,
      selectionChanged: false,
    };
  }

  const remaining = input.activeConversations.filter((conv) => !closingSet.has(conv.id));
  const remainingIdSet = new Set(remaining.map((conv) => conv.id));

  const pickFallback = (anchorId: string | null): string | null => {
    if (input.preferredFallbackId && remainingIdSet.has(input.preferredFallbackId)) {
      return input.preferredFallbackId;
    }
    if (anchorId) {
      const anchorIndex = input.activeConversations.findIndex((conv) => conv.id === anchorId);
      if (anchorIndex >= 0) {
        for (let index = anchorIndex - 1; index >= 0; index -= 1) {
          const candidateId = input.activeConversations[index]!.id;
          if (!closingSet.has(candidateId)) return candidateId;
        }
        for (let index = anchorIndex + 1; index < input.activeConversations.length; index += 1) {
          const candidateId = input.activeConversations[index]!.id;
          if (!closingSet.has(candidateId)) return candidateId;
        }
      }
    }
    return remaining[0]?.id ?? null;
  };

  if (input.isDraftConversation) {
    if (shouldCloseDraft) {
      const nextSelected =
        input.preferredFallbackId && remainingIdSet.has(input.preferredFallbackId)
          ? input.preferredFallbackId
          : input.selectedConversationId && remainingIdSet.has(input.selectedConversationId)
            ? input.selectedConversationId
            : pickFallback(input.selectedConversationId ?? input.preferredSelectedConversationId);
      const nextIsDraft = nextSelected === null;
      return {
        closedConversationIds,
        nextSelectedConversationId: nextSelected,
        nextIsDraftConversation: nextIsDraft,
        selectionChanged:
          nextIsDraft !== input.isDraftConversation ||
          nextSelected !== input.preferredSelectedConversationId,
      };
    }

    // Staying on the draft tab: still clear/reassign stored selectedConversationByBot if it was closed
    // so `effectiveClosedConversationIds` does not reopen the closed tab.
    if (
      input.preferredSelectedConversationId !== null &&
      closingSet.has(input.preferredSelectedConversationId)
    ) {
      const nextBackgroundSelected = pickFallback(input.preferredSelectedConversationId);
      return {
        closedConversationIds,
        nextSelectedConversationId: nextBackgroundSelected,
        nextIsDraftConversation: true,
        selectionChanged: true,
      };
    }

    return {
      closedConversationIds,
      nextSelectedConversationId: input.preferredSelectedConversationId,
      nextIsDraftConversation: true,
      selectionChanged: false,
    };
  }

  if (input.selectedConversationId !== null && closingSet.has(input.selectedConversationId)) {
    const nextSelected = pickFallback(input.selectedConversationId);
    return {
      closedConversationIds,
      nextSelectedConversationId: nextSelected,
      nextIsDraftConversation: nextSelected === null,
      selectionChanged: true,
    };
  }

  if (
    input.preferredSelectedConversationId !== null &&
    closingSet.has(input.preferredSelectedConversationId)
  ) {
    return {
      closedConversationIds,
      nextSelectedConversationId: input.selectedConversationId,
      nextIsDraftConversation: input.selectedConversationId === null,
      selectionChanged: true,
    };
  }

  return {
    closedConversationIds,
    nextSelectedConversationId: input.selectedConversationId,
    nextIsDraftConversation: false,
    selectionChanged: false,
  };
}
