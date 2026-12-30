import type { BotCharacterState } from "~/components/bot-character-configurable/catalog";

import type { BotRosterItem } from "../api.ts";
import type { BotLocalReadOverride } from "../context/BotvisContext.tsx";
import {
  localizeBuiltInBotDescription,
  localizeBuiltInBotRoleLabel,
  type BotvisLocale,
} from "../i18n.ts";

export type BotSidebarStatusKind = "running" | "waiting" | "attention" | "unread" | "idle";

export interface BotSidebarStatusSummary {
  readonly kind: BotSidebarStatusKind;
  readonly count: number;
  readonly compactLabel: string | null;
  readonly fullLabel: string | null;
}

export type BotvisTextTranslator = (en: string, zh: string) => string;

export function resolveMarkReadTimestamp(lastCompletedAt?: string | null): string {
  const nowIso = new Date().toISOString();
  if (!lastCompletedAt) return nowIso;
  const completedMs = Date.parse(lastCompletedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isNaN(completedMs) && completedMs > nowMs) {
    return lastCompletedAt;
  }
  return nowIso;
}

export function isBotCompletionUnread(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "pendingConfirmations"
    | "lastCompletedAt"
    | "lastReadAt"
    | "hasUnreadCompletion"
  >,
  localOverride?: BotLocalReadOverride | null,
): boolean {
  if (
    bot.running > 0 ||
    bot.waiting > 0 ||
    (bot.pendingConfirmations ?? 0) > 0 ||
    !bot.lastCompletedAt
  ) {
    return false;
  }
  const completedMs = Date.parse(bot.lastCompletedAt);
  if (Number.isNaN(completedMs)) {
    return false;
  }
  if (localOverride) {
    if (localOverride.mode === "unread") {
      if (localOverride.targetCompletedAt === bot.lastCompletedAt) {
        return true;
      }
    } else {
      const overrideMs = Date.parse(localOverride.readAt);
      const serverReadMs = bot.lastReadAt ? Date.parse(bot.lastReadAt) : Number.NaN;
      const effectiveMs = Math.max(
        Number.isNaN(overrideMs) ? -Infinity : overrideMs,
        Number.isNaN(serverReadMs) ? -Infinity : serverReadMs,
      );
      if (effectiveMs === -Infinity) return true;
      return completedMs > effectiveMs;
    }
  }
  if (typeof bot.hasUnreadCompletion === "boolean") {
    return bot.hasUnreadCompletion;
  }
  if (!bot.lastReadAt) {
    return true;
  }
  const readMs = Date.parse(bot.lastReadAt);
  return Number.isNaN(readMs) ? true : completedMs > readMs;
}

export function resolveBotCharacterState(
  bot: Pick<
    BotRosterItem,
    "running" | "waiting" | "approvals" | "needsAction" | "pendingConfirmations"
  >,
): BotCharacterState {
  if (bot.running > 0) return "working";
  if (bot.waiting > 0) return "waiting";
  if (bot.approvals + bot.needsAction + (bot.pendingConfirmations ?? 0) > 0) return "attention";
  return "idle";
}

export function resolveBotSidebarStatus(
  bot: Pick<
    BotRosterItem,
    | "running"
    | "waiting"
    | "approvals"
    | "needsAction"
    | "pendingConfirmations"
    | "hasUnreadCompletion"
  >,
  t: BotvisTextTranslator,
  options?: { readonly isUnread?: boolean; readonly unreadCount?: number },
): BotSidebarStatusSummary {
  const pendingConfirmations = bot.pendingConfirmations ?? 0;
  const attention = bot.approvals + bot.needsAction + pendingConfirmations;
  if (attention > 0) {
    if (pendingConfirmations > 0 && bot.approvals === 0 && bot.needsAction === 0) {
      return {
        kind: "attention",
        count: pendingConfirmations,
        compactLabel:
          pendingConfirmations > 1
            ? t(`${pendingConfirmations} to confirm`, `${pendingConfirmations} 待确认`)
            : t("To confirm", "待确认"),
        fullLabel:
          pendingConfirmations > 1
            ? t(
                `${pendingConfirmations} items awaiting your confirmation`,
                `${pendingConfirmations} 项等待你确认`,
              )
            : t("Awaiting your confirmation", "有内容等待你确认"),
      };
    }
    if (bot.approvals > 0 && bot.needsAction === 0 && pendingConfirmations === 0) {
      return {
        kind: "attention",
        count: attention,
        compactLabel:
          bot.approvals > 1
            ? t(`${bot.approvals} approvals`, `${bot.approvals} 待我批准`)
            : t("Needs approval", "等待我批准"),
        fullLabel: t(
          `${bot.approvals} pending approval or confirmation`,
          `${bot.approvals} 项等待我批准或确认`,
        ),
      };
    }
    if (bot.needsAction > 0 && bot.approvals === 0 && pendingConfirmations === 0) {
      return {
        kind: "attention",
        count: attention,
        compactLabel: t(`${bot.needsAction} action`, `${bot.needsAction} 待处理`),
        fullLabel: t(`${bot.needsAction} task needs action`, `${bot.needsAction} 项待处理任务`),
      };
    }
    if (bot.needsAction === 0) {
      return {
        kind: "attention",
        count: attention,
        compactLabel: t(`${attention} to confirm`, `${attention} 待确认`),
        fullLabel: t(
          `${pendingConfirmations} awaiting confirmation, ${bot.approvals} awaiting approval`,
          `${pendingConfirmations} 项待确认，${bot.approvals} 项等待我批准`,
        ),
      };
    }
    const detailParts: string[] = [];
    if (pendingConfirmations > 0) {
      detailParts.push(
        t(`${pendingConfirmations} awaiting confirmation`, `${pendingConfirmations} 项待确认`),
      );
    }
    if (bot.approvals > 0) {
      detailParts.push(t(`${bot.approvals} approval`, `${bot.approvals} 项等待我批准`));
    }
    if (bot.needsAction > 0) {
      detailParts.push(
        t(`${bot.needsAction} task needs action`, `${bot.needsAction} 项待处理任务`),
      );
    }
    return {
      kind: "attention",
      count: attention,
      compactLabel: t(`${attention} pending`, `${attention} 待处理`),
      fullLabel: detailParts.join(t(", ", "，")),
    };
  }

  if (bot.running > 0) {
    const compactLabel =
      bot.running > 1
        ? t(`${bot.running} running`, `${bot.running} 处理中`)
        : t("Running", "处理中");
    const fullLabel =
      bot.waiting > 0
        ? t(
            `${bot.running} running · ${bot.waiting} waiting`,
            `${bot.running} 处理中 · ${bot.waiting} 等待中`,
          )
        : bot.running > 1
          ? t(`${bot.running} sessions running`, `${bot.running} 个会话处理中`)
          : t("Session running", "会话处理中");
    return {
      kind: "running",
      count: bot.running,
      compactLabel,
      fullLabel,
    };
  }

  if (bot.waiting > 0) {
    const compactLabel =
      bot.waiting > 1
        ? t(`${bot.waiting} waiting`, `${bot.waiting} 等待中`)
        : t("Waiting", "等待中");
    const fullLabel =
      bot.waiting > 1
        ? t(`${bot.waiting} sessions waiting`, `${bot.waiting} 个会话等待中`)
        : t("Session waiting", "会话等待中");
    return {
      kind: "waiting",
      count: bot.waiting,
      compactLabel,
      fullLabel,
    };
  }

  const explicitUnreadCount =
    options?.unreadCount !== undefined ? Math.max(0, Math.floor(options.unreadCount)) : null;
  const isUnread =
    options?.isUnread ??
    (explicitUnreadCount !== null ? explicitUnreadCount > 0 : bot.hasUnreadCompletion === true);
  if (isUnread) {
    const count = Math.max(1, explicitUnreadCount ?? 1);
    return {
      kind: "unread",
      count,
      compactLabel: count > 1 ? t(`${count} unread`, `${count} 未读`) : t("Unread", "未读"),
      fullLabel:
        count > 1
          ? t(`${count} conversations with new replies`, `${count} 个会话有新的已完成结果`)
          : t("New completed reply", "有新的已完成结果"),
    };
  }

  return {
    kind: "idle",
    count: 0,
    compactLabel: null,
    fullLabel: null,
  };
}

export function formatSidebarPreviewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*•]\s+|\d+\.\s+)/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveBotSidebarPreview(
  bot: Pick<BotRosterItem, "lastMessagePreview" | "description" | "customRoleLabel">,
  fallbackReadyText: string,
  locale: BotvisLocale = "en",
): string {
  return (
    formatSidebarPreviewText(bot.lastMessagePreview) ??
    formatSidebarPreviewText(localizeBuiltInBotDescription(bot.description, locale)) ??
    formatSidebarPreviewText(localizeBuiltInBotRoleLabel(bot.customRoleLabel, locale)) ??
    fallbackReadyText
  );
}

export type BotContextMenuAction =
  | "new-chat"
  | "pin"
  | "unpin"
  | "mark-read"
  | "mark-unread"
  | "move-to-group"
  | "remove-from-group"
  | "settings"
  | "schedules"
  | "tasks"
  | "projects"
  | "memories"
  | "skills"
  | "delete";

export interface BotContextMenuItem<T extends string = BotContextMenuAction> {
  id: T;
  label: string;
  icon?: string;
  destructive?: boolean;
  separatorBefore?: boolean;
}

export type BotSidebarPanelContextMenuAction = "new-group" | "new-bot";

export type BotGroupContextMenuAction =
  | "new-subgroup"
  | "rename-group"
  | "toggle-collapse"
  | "delete-group";

export interface BotSidebarGroup {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly collapsed: boolean;
}

export interface BotSidebarLayout {
  readonly groups: ReadonlyArray<BotSidebarGroup>;
  readonly botGroupById: Readonly<Record<string, string>>;
  readonly botOrder: ReadonlyArray<string>;
}

export const BOT_SIDEBAR_LAYOUT_STORAGE_KEY = "botvis:sidebar-layout.v1";

export const EMPTY_BOT_SIDEBAR_LAYOUT: BotSidebarLayout = {
  groups: [],
  botGroupById: {},
  botOrder: [],
};

export function createBotGroupId(): string {
  return `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function readStoredBotSidebarLayout(): BotSidebarLayout {
  if (typeof window === "undefined") return EMPTY_BOT_SIDEBAR_LAYOUT;
  try {
    const raw = window.localStorage.getItem(BOT_SIDEBAR_LAYOUT_STORAGE_KEY);
    if (!raw) return EMPTY_BOT_SIDEBAR_LAYOUT;
    return normalizeBotSidebarLayout(JSON.parse(raw));
  } catch {
    return EMPTY_BOT_SIDEBAR_LAYOUT;
  }
}

export function writeStoredBotSidebarLayout(layout: BotSidebarLayout): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BOT_SIDEBAR_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage write failures.
  }
}

export interface BotGroupPickerOption {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly parentName: string | null;
  readonly depth: 1 | 2;
  readonly displayLabel: string;
}

export function buildBotGroupOptions(
  groups: ReadonlyArray<BotSidebarGroup>,
): BotGroupPickerOption[] {
  const level1Groups = groups.filter((group) => group.parentId === null);
  const childrenByParent = new Map<string, BotSidebarGroup[]>();
  for (const group of groups) {
    if (group.parentId === null) continue;
    const list = childrenByParent.get(group.parentId);
    if (list) {
      list.push(group);
    } else {
      childrenByParent.set(group.parentId, [group]);
    }
  }

  const options: BotGroupPickerOption[] = [];
  for (const parent of level1Groups) {
    options.push({
      id: parent.id,
      name: parent.name,
      parentId: null,
      parentName: null,
      depth: 1,
      displayLabel: parent.name,
    });
    const children = childrenByParent.get(parent.id) ?? [];
    for (const child of children) {
      options.push({
        id: child.id,
        name: child.name,
        parentId: parent.id,
        parentName: parent.name,
        depth: 2,
        displayLabel: `${parent.name} / ${child.name}`,
      });
    }
  }
  return options;
}

export function applyCreatedBotGroupSelection(
  layout: BotSidebarLayout,
  input: {
    readonly botId: string;
    readonly selectedGroupId: string | null;
    readonly pendingGroups?: ReadonlyArray<BotSidebarGroup>;
    readonly draftGroupName?: string;
    readonly createGroupId?: () => string;
  },
): {
  readonly layout: BotSidebarLayout;
  readonly changed: boolean;
  readonly assignedGroupId: string | null;
} {
  const pendingGroups = input.pendingGroups ?? [];
  const trimmedDraft = input.draftGroupName?.trim() ?? "";

  let nextLayout = layout;
  let targetGroupId = input.selectedGroupId;

  if (trimmedDraft.length > 0) {
    const existingByName =
      nextLayout.groups.find((group) => group.parentId === null && group.name === trimmedDraft) ??
      pendingGroups.find((group) => group.parentId === null && group.name === trimmedDraft);
    if (existingByName) {
      targetGroupId = existingByName.id;
    } else {
      const newGroupId = (input.createGroupId ?? createBotGroupId)();
      nextLayout = createBotGroup(nextLayout, {
        id: newGroupId,
        name: trimmedDraft,
        parentId: null,
      });
      targetGroupId = newGroupId;
    }
  }

  if (targetGroupId === null) {
    return {
      layout,
      changed: false,
      assignedGroupId: null,
    };
  }

  if (!nextLayout.groups.some((group) => group.id === targetGroupId)) {
    const pendingTarget = pendingGroups.find((group) => group.id === targetGroupId);
    if (!pendingTarget) {
      return {
        layout,
        changed: false,
        assignedGroupId: null,
      };
    }
    if (
      pendingTarget.parentId !== null &&
      !nextLayout.groups.some((group) => group.id === pendingTarget.parentId)
    ) {
      const pendingParent = pendingGroups.find((group) => group.id === pendingTarget.parentId);
      if (pendingParent) {
        nextLayout = createBotGroup(nextLayout, {
          id: pendingParent.id,
          name: pendingParent.name,
          parentId: null,
        });
      }
    }
    nextLayout = createBotGroup(nextLayout, {
      id: pendingTarget.id,
      name: pendingTarget.name,
      parentId: pendingTarget.parentId,
    });
  }

  nextLayout = moveBotToGroup(nextLayout, input.botId, targetGroupId);
  return {
    layout: nextLayout,
    changed: nextLayout !== layout,
    assignedGroupId: nextLayout.botGroupById[input.botId] ?? null,
  };
}

export function getBotGroupDepth(
  groups: ReadonlyArray<BotSidebarGroup>,
  groupId: string,
): 1 | 2 | null {
  const group = groups.find((entry) => entry.id === groupId);
  if (!group) return null;
  if (group.parentId === null) return 1;
  const parent = groups.find((entry) => entry.id === group.parentId);
  if (!parent || parent.parentId !== null) return null;
  return 2;
}

export function normalizeBotSidebarLayout(raw: unknown): BotSidebarLayout {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return EMPTY_BOT_SIDEBAR_LAYOUT;
  }
  const obj = raw as Record<string, unknown>;
  const rawGroups = Array.isArray(obj.groups) ? obj.groups : [];
  const candidateGroups: BotSidebarGroup[] = [];
  const seenGroupIds = new Set<string>();
  for (const entry of rawGroups) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!id || !name || seenGroupIds.has(id)) continue;
    seenGroupIds.add(id);
    const parentId =
      typeof rec.parentId === "string" && rec.parentId.trim().length > 0
        ? rec.parentId.trim()
        : null;
    candidateGroups.push({
      id,
      name,
      parentId,
      collapsed: rec.collapsed === true,
    });
  }

  // Enforce max 2 levels: level-1 groups have parentId === null;
  // level-2 groups must reference an existing level-1 group.
  const level1Ids = new Set(
    candidateGroups.filter((group) => group.parentId === null).map((group) => group.id),
  );
  const validGroups: BotSidebarGroup[] = [];
  const validGroupIds = new Set<string>();
  for (const group of candidateGroups) {
    if (group.parentId === null) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    } else if (group.parentId !== group.id && level1Ids.has(group.parentId)) {
      validGroups.push(group);
      validGroupIds.add(group.id);
    }
  }

  const botGroupById: Record<string, string> = {};
  if (
    obj.botGroupById &&
    typeof obj.botGroupById === "object" &&
    !Array.isArray(obj.botGroupById)
  ) {
    for (const [botId, groupId] of Object.entries(obj.botGroupById as Record<string, unknown>)) {
      if (botId.length > 0 && typeof groupId === "string" && validGroupIds.has(groupId)) {
        botGroupById[botId] = groupId;
      }
    }
  }

  const botOrder: string[] = [];
  const seenBotIds = new Set<string>();
  if (Array.isArray(obj.botOrder)) {
    for (const id of obj.botOrder) {
      if (typeof id === "string" && id.length > 0 && !seenBotIds.has(id)) {
        seenBotIds.add(id);
        botOrder.push(id);
      }
    }
  }

  return {
    groups: validGroups,
    botGroupById,
    botOrder,
  };
}

export function orderBotsStably<T extends Pick<BotRosterItem, "id" | "name" | "createdAt">>(
  bots: ReadonlyArray<T>,
  botOrder: ReadonlyArray<string>,
): T[] {
  const indexById = new Map<string, number>();
  for (let i = 0; i < botOrder.length; i += 1) {
    const id = botOrder[i];
    if (id !== undefined && !indexById.has(id)) {
      indexById.set(id, i);
    }
  }
  return bots
    .map((bot, fallbackIndex) => ({
      bot,
      orderIndex: indexById.get(bot.id),
      createdAtMs: bot.createdAt ? Date.parse(bot.createdAt) : Number.NaN,
      fallbackIndex,
    }))
    .sort((a, b) => {
      // Newly added / unordered bots appear at the front, sorted by createdAt DESC,
      // while bots with a saved manual order preserve that manual order underneath.
      if (a.orderIndex === undefined && b.orderIndex !== undefined) return -1;
      if (a.orderIndex !== undefined && b.orderIndex === undefined) return 1;
      if (a.orderIndex !== undefined && b.orderIndex !== undefined) {
        return a.orderIndex - b.orderIndex;
      }
      const aValid = !Number.isNaN(a.createdAtMs);
      const bValid = !Number.isNaN(b.createdAtMs);
      if (aValid && bValid && a.createdAtMs !== b.createdAtMs) {
        return b.createdAtMs - a.createdAtMs;
      }
      if (aValid !== bValid) {
        return aValid ? -1 : 1;
      }
      const aRaw = a.bot.createdAt ?? "";
      const bRaw = b.bot.createdAt ?? "";
      if (aRaw !== bRaw) {
        return bRaw.localeCompare(aRaw);
      }
      return a.fallbackIndex - b.fallbackIndex;
    })
    .map((entry) => entry.bot);
}

export function createBotGroup(
  layout: BotSidebarLayout,
  input: { readonly id: string; readonly name: string; readonly parentId?: string | null },
): BotSidebarLayout {
  const trimmedName = input.name.trim();
  const trimmedId = input.id.trim();
  if (!trimmedName || !trimmedId) return layout;
  if (layout.groups.some((group) => group.id === trimmedId)) return layout;

  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parentDepth = getBotGroupDepth(layout.groups, parentId);
    // Max 2 levels: only level-1 groups can have children.
    if (parentDepth !== 1) return layout;
  }

  const nextGroups = layout.groups.map((group) =>
    parentId !== null && group.id === parentId && group.collapsed
      ? { ...group, collapsed: false }
      : group,
  );

  return {
    ...layout,
    groups: [
      ...nextGroups,
      {
        id: trimmedId,
        name: trimmedName,
        parentId,
        collapsed: false,
      },
    ],
  };
}

export function renameBotGroup(
  layout: BotSidebarLayout,
  groupId: string,
  name: string,
): BotSidebarLayout {
  const trimmed = name.trim();
  if (!trimmed) return layout;
  let changed = false;
  const nextGroups = layout.groups.map((group) => {
    if (group.id !== groupId || group.name === trimmed) return group;
    changed = true;
    return { ...group, name: trimmed };
  });
  return changed ? { ...layout, groups: nextGroups } : layout;
}

export function toggleBotGroupCollapsed(
  layout: BotSidebarLayout,
  groupId: string,
): BotSidebarLayout {
  let changed = false;
  const nextGroups = layout.groups.map((group) => {
    if (group.id !== groupId) return group;
    changed = true;
    return { ...group, collapsed: !group.collapsed };
  });
  return changed ? { ...layout, groups: nextGroups } : layout;
}

export function deleteBotGroup(layout: BotSidebarLayout, groupId: string): BotSidebarLayout {
  const target = layout.groups.find((group) => group.id === groupId);
  if (!target) return layout;

  const removedIds = new Set<string>([groupId]);
  for (const group of layout.groups) {
    if (group.parentId === groupId) {
      removedIds.add(group.id);
    }
  }

  const nextGroups = layout.groups.filter((group) => !removedIds.has(group.id));
  const fallbackParentId = target.parentId;
  const nextBotGroupById: Record<string, string> = {};
  for (const [botId, assignedGroupId] of Object.entries(layout.botGroupById)) {
    if (removedIds.has(assignedGroupId)) {
      if (fallbackParentId !== null && !removedIds.has(fallbackParentId)) {
        nextBotGroupById[botId] = fallbackParentId;
      }
      continue;
    }
    nextBotGroupById[botId] = assignedGroupId;
  }

  return {
    ...layout,
    groups: nextGroups,
    botGroupById: nextBotGroupById,
  };
}

export function moveBotToGroup(
  layout: BotSidebarLayout,
  botId: string,
  targetGroupId: string | null,
): BotSidebarLayout {
  if (targetGroupId !== null && !layout.groups.some((group) => group.id === targetGroupId)) {
    return layout;
  }
  const currentGroupId = layout.botGroupById[botId] ?? null;
  const nextBotGroupById = { ...layout.botGroupById };
  if (targetGroupId === null) {
    delete nextBotGroupById[botId];
  } else {
    nextBotGroupById[botId] = targetGroupId;
  }
  const targetGroup =
    targetGroupId !== null
      ? (layout.groups.find((group) => group.id === targetGroupId) ?? null)
      : null;
  const expandGroupIds = new Set<string>();
  if (targetGroup) {
    expandGroupIds.add(targetGroup.id);
    if (targetGroup.parentId !== null) {
      expandGroupIds.add(targetGroup.parentId);
    }
  }
  const hasCollapsedTarget =
    expandGroupIds.size > 0 &&
    layout.groups.some((group) => expandGroupIds.has(group.id) && group.collapsed);
  const nextGroups = hasCollapsedTarget
    ? layout.groups.map((group) =>
        expandGroupIds.has(group.id) && group.collapsed ? { ...group, collapsed: false } : group,
      )
    : layout.groups;

  if (currentGroupId === targetGroupId && nextGroups === layout.groups) {
    return layout;
  }

  return {
    ...layout,
    groups: nextGroups,
    botGroupById: nextBotGroupById,
  };
}

export function reorderBotInLayout(
  layout: BotSidebarLayout,
  input: {
    readonly allBotIds: ReadonlyArray<string>;
    readonly draggedBotId: string;
    readonly targetBotId: string;
    readonly position: "before" | "after";
    readonly targetGroupId: string | null;
  },
): BotSidebarLayout {
  const { allBotIds, draggedBotId, targetBotId, position, targetGroupId } = input;
  if (draggedBotId === targetBotId) return layout;

  const inSavedOrder = new Set(layout.botOrder);
  const baseOrder: string[] = [];
  const seen = new Set<string>();
  for (const id of allBotIds) {
    if (!inSavedOrder.has(id) && !seen.has(id)) {
      seen.add(id);
      baseOrder.push(id);
    }
  }
  for (const id of layout.botOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      baseOrder.push(id);
    }
  }

  const withoutDragged = baseOrder.filter((id) => id !== draggedBotId);
  const targetIndex = withoutDragged.indexOf(targetBotId);
  if (targetIndex === -1) return layout;

  const insertIndex = position === "before" ? targetIndex : targetIndex + 1;
  const nextOrder = [
    ...withoutDragged.slice(0, insertIndex),
    draggedBotId,
    ...withoutDragged.slice(insertIndex),
  ];

  const withGroup = moveBotToGroup(layout, draggedBotId, targetGroupId);
  return {
    ...withGroup,
    botOrder: nextOrder,
  };
}

export function reorderBotGroup(
  layout: BotSidebarLayout,
  input: {
    readonly draggedGroupId: string;
    readonly targetGroupId: string;
    readonly position: "before" | "after";
  },
): BotSidebarLayout {
  const { draggedGroupId, targetGroupId, position } = input;
  if (draggedGroupId === targetGroupId) return layout;
  const dragged = layout.groups.find((group) => group.id === draggedGroupId);
  const target = layout.groups.find((group) => group.id === targetGroupId);
  if (!dragged || !target || dragged.parentId !== target.parentId) {
    return layout;
  }

  const withoutDragged = layout.groups.filter((group) => group.id !== draggedGroupId);
  const targetIndex = withoutDragged.findIndex((group) => group.id === targetGroupId);
  if (targetIndex === -1) return layout;
  const insertIndex = position === "before" ? targetIndex : targetIndex + 1;

  return {
    ...layout,
    groups: [
      ...withoutDragged.slice(0, insertIndex),
      dragged,
      ...withoutDragged.slice(insertIndex),
    ],
  };
}

export function reorderPinnedBotIds(
  pinnedIds: ReadonlyArray<string>,
  input: {
    readonly defaultBotId: string;
    readonly draggedBotId: string;
    readonly targetBotId: string;
    readonly position: "before" | "after";
  },
): string[] {
  const { defaultBotId, draggedBotId, targetBotId, position } = input;
  if (draggedBotId === defaultBotId || draggedBotId === targetBotId) {
    return [...pinnedIds];
  }
  const rest = pinnedIds.filter((id) => id !== defaultBotId && id !== draggedBotId);
  if (targetBotId === defaultBotId) {
    return [defaultBotId, draggedBotId, ...rest];
  }
  const targetIndex = rest.indexOf(targetBotId);
  if (targetIndex === -1) return [...pinnedIds];
  const insertIndex = position === "before" ? targetIndex : targetIndex + 1;
  return [defaultBotId, ...rest.slice(0, insertIndex), draggedBotId, ...rest.slice(insertIndex)];
}

export function buildSidebarPanelContextMenuItems(
  t: BotvisTextTranslator,
): BotContextMenuItem<BotSidebarPanelContextMenuAction>[] {
  return [
    {
      id: "new-group",
      label: t("New Group", "新建分组"),
      icon: "folder-plus",
    },
    {
      id: "new-bot",
      label: t("New Bot", "新建 Bot"),
      icon: "bot",
    },
  ];
}

export function buildBotGroupContextMenuItems(input: {
  readonly depth: 1 | 2;
  readonly collapsed: boolean;
  readonly t: BotvisTextTranslator;
}): BotContextMenuItem<BotGroupContextMenuAction>[] {
  const { depth, collapsed, t } = input;
  const items: BotContextMenuItem<BotGroupContextMenuAction>[] = [];
  if (depth === 1) {
    items.push({
      id: "new-subgroup",
      label: t("New Subgroup", "新建子分组"),
      icon: "folder-plus",
    });
  }
  items.push(
    {
      id: "rename-group",
      label: t("Rename Group", "重命名分组"),
      icon: "pencil",
    },
    {
      id: "toggle-collapse",
      label: collapsed ? t("Expand Group", "展开分组") : t("Collapse Group", "收起分组"),
      icon: "folder",
    },
    {
      id: "delete-group",
      label: t("Delete Group", "删除分组"),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  );
  return items;
}

export function buildBotContextMenuItems(input: {
  readonly isDefaultBot: boolean;
  readonly isPinned: boolean;
  readonly isUnread: boolean;
  readonly canMarkUnread: boolean;
  readonly hasGroups?: boolean;
  readonly inGroup?: boolean;
  readonly t: BotvisTextTranslator;
}): BotContextMenuItem[] {
  const { isDefaultBot, isPinned, isUnread, canMarkUnread, hasGroups, inGroup, t } = input;
  const items: BotContextMenuItem[] = [
    {
      id: "new-chat",
      label: t("New Chat", "新建对话"),
      icon: "message-square-plus",
    },
  ];

  if (!isDefaultBot) {
    items.push(
      isPinned
        ? {
            id: "unpin",
            label: t("Unpin Bot", "取消置顶"),
            icon: "pin-off",
          }
        : {
            id: "pin",
            label: t("Pin Bot", "置顶 Bot"),
            icon: "pin",
          },
    );
  }

  if (isUnread) {
    items.push({
      id: "mark-read",
      label: t("Mark as read", "标为已读"),
      icon: "circle-check",
    });
  } else if (canMarkUnread) {
    items.push({
      id: "mark-unread",
      label: t("Mark as unread", "标为未读"),
      icon: "mail-open",
    });
  }

  if (!isPinned && (hasGroups || inGroup)) {
    if (hasGroups) {
      items.push({
        id: "move-to-group",
        label: t("Move to Group...", "移至分组..."),
        icon: "folder-tree",
        separatorBefore: true,
      });
    }
    if (inGroup) {
      items.push({
        id: "remove-from-group",
        label: t("Remove from Group", "移出分组"),
        icon: "folder",
        ...(!hasGroups ? { separatorBefore: true } : {}),
      });
    }
  }

  items.push(
    {
      id: "settings",
      label: t("Bot Settings", "Bot 设置"),
      icon: "settings",
      separatorBefore: true,
    },
    {
      id: "schedules",
      label: t("Schedules", "定时任务"),
      icon: "clock",
    },
    {
      id: "tasks",
      label: t("Tasks", "任务列表"),
      icon: "list-todo",
    },
    {
      id: "projects",
      label: t("Projects", "关联项目"),
      icon: "folder",
    },
    {
      id: "memories",
      label: t("Memories", "记忆管理"),
      icon: "brain",
    },
    {
      id: "skills",
      label: t("Skills", "技能管理"),
      icon: "wrench",
    },
  );

  if (!isDefaultBot) {
    items.push({
      id: "delete",
      label: t("Delete Bot", "删除 Bot"),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    });
  }

  return items;
}

export function sortBotsByRecentActivity(
  bots: ReadonlyArray<BotRosterItem>,
  isUnreadFn?: (bot: BotRosterItem) => boolean,
): BotRosterItem[] {
  const rankOf = (bot: BotRosterItem) => {
    if (bot.running > 0) return 4;
    if ((bot.pendingConfirmations ?? 0) > 0 || bot.approvals > 0 || bot.needsAction > 0) return 3;
    if (bot.waiting > 0) return 2;
    const unread = isUnreadFn ? isUnreadFn(bot) : isBotCompletionUnread(bot);
    return unread ? 1 : 0;
  };
  return [...bots].sort((a, b) => {
    const aActiveRank = rankOf(a);
    const bActiveRank = rankOf(b);
    if (aActiveRank !== bActiveRank) return bActiveRank - aActiveRank;
    const aTime = a.lastMessageAt ?? a.updatedAt ?? a.createdAt ?? "";
    const bTime = b.lastMessageAt ?? b.updatedAt ?? b.createdAt ?? "";
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return a.name.localeCompare(b.name);
  });
}
