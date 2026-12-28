import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  canSnooze,
  effectiveSnoozed,
  snoozeWakeLabel,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  threadSearchMatchKey,
  threadSearchSubject,
} from "@t3tools/client-runtime/state/thread-search";
import { isListedThreadLineage, type EnvironmentId } from "@t3tools/contracts";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";

import { m, type MessageResolver } from "../../i18n/messages";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import { relativeTime } from "../../lib/time";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { isBotConversationThread } from "../botvis/projectIdentity";
import {
  classifyProjectSession,
  isProjectThreadActive,
  resolveSessionRecencyTimestampMs,
} from "../botvis/projectSessions.logic";
import {
  isThreadListV2ListItem,
  resolveThreadListV2RowStatus,
  resolveThreadListV2WokeAt,
  threadHasUnseenCompletion,
  threadListV2ListItemsAreEqual,
  type ThreadListV2Item,
  type ThreadListV2ListItem,
  type ThreadListV2PendingListItem,
  type ThreadListV2ThreadListItem,
} from "../threads/threadListV2";
import type { HomeProjectScope } from "./homeThreadList";
import { BOT_SESSIONS_FILTER_KEY } from "./projectFilterSheet.logic";

export const DEFAULT_GROUPED_IDLE_PREVIEW_LIMIT = 5;

export interface GroupedSessionGroup {
  readonly key: string;
  readonly kind: "bots" | "project";
  readonly title: string;
  readonly representative: EnvironmentProject | null;
  readonly isScratch: boolean;
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly totalCount: number;
  readonly latestActivityMs: number;
  readonly latestActivityIso: string | null;
  readonly hasPriority: boolean;
  readonly expanded: boolean;
  readonly hiddenIdleCount: number;
}

export interface GroupedSessionGroupHeaderItem {
  readonly type: "group-header";
  readonly key: string;
  readonly group: GroupedSessionGroup;
  readonly first: boolean;
}

export interface GroupedSessionShowMoreItem {
  readonly type: "group-show-more";
  readonly key: string;
  readonly groupKey: string;
  readonly hiddenCount: number;
}

export interface GroupedSessionEmptyProjectsToggleItem {
  readonly type: "empty-projects-toggle";
  readonly key: "empty-projects-toggle";
  readonly count: number;
  readonly expanded: boolean;
}

export type GroupedSessionListItem =
  | GroupedSessionGroupHeaderItem
  | ThreadListV2PendingListItem
  | ThreadListV2ThreadListItem
  | GroupedSessionShowMoreItem
  | GroupedSessionEmptyProjectsToggleItem;

export interface GroupedSessionListResult {
  readonly items: ReadonlyArray<GroupedSessionListItem>;
  readonly groups: ReadonlyArray<GroupedSessionGroup>;
  readonly emptyProjectCount: number;
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
}

export interface PreparedGroupedSessionBucket {
  readonly key: string;
  readonly kind: "bots" | "project";
  readonly title: string;
  readonly representative: EnvironmentProject | null;
  readonly isScratch: boolean;
  readonly sortedThreads: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly category: "abnormal" | "unread" | "running" | "idle";
  }>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly latestActivityMs: number;
  readonly latestActivityIso: string | null;
}

export interface GroupedSessionPreparedModel {
  readonly populatedBuckets: ReadonlyArray<PreparedGroupedSessionBucket>;
  readonly emptyBuckets: ReadonlyArray<PreparedGroupedSessionBucket>;
  readonly threadKeyToBucketKey: ReadonlyMap<string, string>;
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
  readonly hasQuery: boolean;
  readonly statusFilterActive: boolean;
  readonly now: string;
  readonly snoozeLabelNow: string;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveGroupTier(group: {
  readonly abnormalCount: number;
  readonly unreadCount: number;
  readonly runningCount: number;
  readonly pendingCount: number;
  readonly totalCount: number;
}): number {
  if (group.abnormalCount > 0) return 0;
  if (group.unreadCount > 0) return 1;
  if (group.runningCount > 0 || group.pendingCount > 0) return 2;
  if (group.totalCount > 0) return 3;
  return 4;
}

function matchesBotGroupQuery(query: string): boolean {
  if (!query) return false;
  return (
    "bot".includes(query) ||
    "bots".includes(query) ||
    "bot sessions".includes(query) ||
    "bot 会话".includes(query) ||
    "机器人".includes(query)
  );
}

function matchesProjectScopeQuery(scope: HomeProjectScope, query: string): boolean {
  if (!query) return false;
  if (foldSearchQuery(scope.title).includes(query)) return true;
  const root = scope.representative.workspaceRoot;
  if (root && foldSearchQuery(root).includes(query)) return true;
  return false;
}

function resolveThreadTimeLabel(
  item: ThreadListV2Item,
  showSnoozeWakeLabel: boolean,
  resolve: MessageResolver,
): string {
  const { thread, variant, snoozed } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant === "card" &&
    (resolveThreadListV2RowStatus(thread) !== "ready" ||
      item.wokeAt !== null ||
      threadHasUnseenCompletion(thread))
  ) {
    return "";
  }
  const settledTimestamp =
    variant === "slim" && !snoozed ? resolveSettledThreadTimestamp(thread) : null;
  return relativeTime(
    settledTimestamp ?? resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
    undefined,
    resolve,
  );
}

function categoryPriorityRank(category: "abnormal" | "unread" | "running" | "idle"): number {
  switch (category) {
    case "abnormal":
      return 0;
    case "unread":
      return 1;
    case "running":
      return 2;
    case "idle":
      return 3;
  }
}

function sortThreadsInGroup(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  now: string,
  settlementEnvironmentIds?: ReadonlySet<EnvironmentId>,
): EnvironmentThreadShell[] {
  if (threads.length <= 1) return [...threads];
  const pinned: EnvironmentThreadShell[] = [];
  const rest: EnvironmentThreadShell[] = [];
  for (const thread of threads) {
    if (thread.pinnedAt != null) pinned.push(thread);
    else rest.push(thread);
  }
  const sortedPinned = sortPinnedThreadsByOrderKey(pinned);
  const rankOf = (thread: EnvironmentThreadShell): number => {
    const supportsSettlement = settlementEnvironmentIds?.has(thread.environmentId) ?? true;
    const settled = supportsSettlement && thread.settledOverride === "settled";
    const category =
      settled && !isProjectThreadActive(thread) ? "idle" : classifyProjectSession(thread, { now });
    return categoryPriorityRank(category);
  };
  const sortedRest = [...rest].sort((left, right) => {
    const rankDiff = rankOf(left) - rankOf(right);
    if (rankDiff !== 0) return rankDiff;
    const delta =
      resolveSessionRecencyTimestampMs(right, { now }) -
      resolveSessionRecencyTimestampMs(left, { now });
    if (delta !== 0) return delta;
    return left.id.localeCompare(right.id);
  });
  return [...sortedPinned, ...sortedRest];
}

export function prepareGroupedSessionModel(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly scratchRootsByEnv?: ReadonlyMap<string, string | undefined>;
  readonly environmentId: EnvironmentId | null;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly statusFilterActive: boolean;
  readonly now: string;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly botGroupTitle?: string;
}): GroupedSessionPreparedModel {
  const now = input.now;
  const nowMs = parseMs(now);
  const query = foldSearchQuery(input.searchQuery);
  const hasQuery = query.length > 0;
  const snoozeLabelNow = `${now.slice(0, 16)}:00.000Z`;

  const scopeByProjectKey = new Map<string, HomeProjectScope>();
  for (const scope of input.projectScopes) {
    for (const ref of scope.projectRefs) {
      scopeByProjectKey.set(scopedProjectKey(ref.environmentId, ref.projectId), scope);
    }
  }

  const listedThreads = input.threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.deletedAt === null &&
      isListedThreadLineage(thread.lineage) &&
      (input.environmentId === null || thread.environmentId === input.environmentId),
  );

  const rankedMatches = hasQuery
    ? rankSearchItems(listedThreads, (thread, options) =>
        scoreThreadSearch(query, threadSearchSubject(thread, null), nowMs, {
          ...options,
          picks: false,
        }),
      ).map(({ item }) => item)
    : null;
  const matchingThreadSet = rankedMatches === null ? null : new Set(rankedMatches);
  const contentOnlyThreadKeys = new Set<string>();

  const botTitleMatchesQuery = hasQuery && matchesBotGroupQuery(query);
  const matchingScopeKeysByTitle = new Set<string>();
  if (hasQuery) {
    for (const scope of input.projectScopes) {
      if (matchesProjectScopeQuery(scope, query)) {
        matchingScopeKeysByTitle.add(scope.key);
      }
    }
  }

  interface MutableGroupBucket {
    readonly key: string;
    readonly kind: "bots" | "project";
    readonly title: string;
    readonly representative: EnvironmentProject | null;
    readonly isScratch: boolean;
    readonly threads: EnvironmentThreadShell[];
    readonly pendingTasks: PendingNewTask[];
    abnormalCount: number;
    unreadCount: number;
    runningCount: number;
    latestActivityMs: number;
    latestActivityIso: string | null;
  }

  const buckets = new Map<string, MutableGroupBucket>();
  const threadKeyToBucketKey = new Map<string, string>();
  const threadCategoryByKey = new Map<string, "abnormal" | "unread" | "running" | "idle">();

  const ensureProjectBucket = (scope: HomeProjectScope): MutableGroupBucket => {
    const existing = buckets.get(scope.key);
    if (existing) return existing;
    const scratchRoot = input.scratchRootsByEnv?.get(String(scope.representative.environmentId));
    const created: MutableGroupBucket = {
      key: scope.key,
      kind: "project",
      title: scope.title,
      representative: scope.representative,
      isScratch: isScratchProject(scope.representative, scratchRoot),
      threads: [],
      pendingTasks: [],
      abnormalCount: 0,
      unreadCount: 0,
      runningCount: 0,
      latestActivityMs: 0,
      latestActivityIso: null,
    };
    buckets.set(scope.key, created);
    return created;
  };

  const ensureBotBucket = (): MutableGroupBucket => {
    const existing = buckets.get(BOT_SESSIONS_FILTER_KEY);
    if (existing) return existing;
    const created: MutableGroupBucket = {
      key: BOT_SESSIONS_FILTER_KEY,
      kind: "bots",
      title: input.botGroupTitle ?? "",
      representative: null,
      isScratch: false,
      threads: [],
      pendingTasks: [],
      abnormalCount: 0,
      unreadCount: 0,
      runningCount: 0,
      latestActivityMs: 0,
      latestActivityIso: null,
    };
    buckets.set(BOT_SESSIONS_FILTER_KEY, created);
    return created;
  };

  for (const scope of input.projectScopes) {
    if (!scope.archived) {
      ensureProjectBucket(scope);
    }
  }

  const recordActivity = (
    bucket: MutableGroupBucket,
    iso: string | null | undefined,
    ms: number,
  ) => {
    if (ms > bucket.latestActivityMs) {
      bucket.latestActivityMs = ms;
      bucket.latestActivityIso = iso ?? (ms > 0 ? new Date(ms).toISOString() : null);
    }
  };

  for (const thread of listedThreads) {
    const projectKey = scopedProjectKey(thread.environmentId, thread.projectId);
    const project = input.projectByKey.get(projectKey) ?? null;
    const isBot = isBotConversationThread(thread, project);
    const scope = isBot ? null : (scopeByProjectKey.get(projectKey) ?? null);
    const groupTitleMatches = isBot
      ? botTitleMatchesQuery
      : scope !== null && matchingScopeKeysByTitle.has(scope.key);

    if (hasQuery && matchingThreadSet !== null && !matchingThreadSet.has(thread)) {
      const matchKey = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      if (input.matchedThreadKeys?.has(matchKey) === true) {
        contentOnlyThreadKeys.add(matchKey);
      } else if (!groupTitleMatches) {
        continue;
      }
    }

    let bucket: MutableGroupBucket;
    if (isBot) {
      bucket = ensureBotBucket();
    } else if (scope !== null) {
      bucket = ensureProjectBucket(scope);
    } else {
      const fallbackKey = projectKey;
      const existing = buckets.get(fallbackKey);
      if (existing) {
        bucket = existing;
      } else {
        const scratchRoot = project
          ? input.scratchRootsByEnv?.get(String(project.environmentId))
          : undefined;
        bucket = {
          key: fallbackKey,
          kind: "project",
          title: project?.title ?? String(thread.projectId),
          representative: project,
          isScratch: project ? isScratchProject(project, scratchRoot) : false,
          threads: [],
          pendingTasks: [],
          abnormalCount: 0,
          unreadCount: 0,
          runningCount: 0,
          latestActivityMs: 0,
          latestActivityIso: null,
        };
        buckets.set(fallbackKey, bucket);
      }
    }

    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    bucket.threads.push(thread);
    threadKeyToBucketKey.set(threadKey, bucket.key);

    const supportsSettlement = input.settlementEnvironmentIds?.has(thread.environmentId) ?? true;
    const settled = supportsSettlement && thread.settledOverride === "settled";
    const category =
      settled && !isProjectThreadActive(thread) ? "idle" : classifyProjectSession(thread, { now });
    threadCategoryByKey.set(threadKey, category);

    if (category === "abnormal") bucket.abnormalCount += 1;
    else if (category === "unread") bucket.unreadCount += 1;
    else if (category === "running") bucket.runningCount += 1;

    const activityMs = resolveSessionRecencyTimestampMs(thread, { now });
    recordActivity(
      bucket,
      resolveThreadActivityTimestamp(thread) ?? thread.updatedAt ?? thread.createdAt,
      activityMs,
    );
  }

  for (const pendingTask of input.pendingTasks) {
    if (input.environmentId !== null && pendingTask.environmentId !== input.environmentId) continue;
    const projectKey = scopedProjectKey(pendingTask.environmentId, pendingTask.projectId);
    const scope = scopeByProjectKey.get(projectKey) ?? null;
    if (hasQuery) {
      const pendingMatches = foldSearchQuery(pendingTask.title).includes(query);
      const scopeMatches = scope !== null && matchingScopeKeysByTitle.has(scope.key);
      if (!pendingMatches && !scopeMatches) continue;
    }
    if (scope !== null) {
      const bucket = ensureProjectBucket(scope);
      bucket.pendingTasks.push(pendingTask);
      recordActivity(bucket, pendingTask.createdAt, parseMs(pendingTask.createdAt));
    }
  }

  const populatedBuckets: MutableGroupBucket[] = [];
  const emptyBuckets: MutableGroupBucket[] = [];

  for (const bucket of buckets.values()) {
    const totalCount = bucket.threads.length + bucket.pendingTasks.length;
    if (totalCount > 0) {
      populatedBuckets.push(bucket);
      continue;
    }
    if (input.statusFilterActive) continue;
    if (hasQuery) {
      const titleMatch =
        bucket.kind === "bots" ? botTitleMatchesQuery : matchingScopeKeysByTitle.has(bucket.key);
      if (titleMatch) {
        populatedBuckets.push(bucket);
      }
      continue;
    }
    if (!bucket.isScratch && bucket.kind === "project") {
      emptyBuckets.push(bucket);
    }
  }

  const compareBuckets = (left: MutableGroupBucket, right: MutableGroupBucket): number => {
    const leftTotal = left.threads.length + left.pendingTasks.length;
    const rightTotal = right.threads.length + right.pendingTasks.length;
    const leftTier = resolveGroupTier({
      abnormalCount: left.abnormalCount,
      unreadCount: left.unreadCount,
      runningCount: left.runningCount,
      pendingCount: left.pendingTasks.length,
      totalCount: leftTotal,
    });
    const rightTier = resolveGroupTier({
      abnormalCount: right.abnormalCount,
      unreadCount: right.unreadCount,
      runningCount: right.runningCount,
      pendingCount: right.pendingTasks.length,
      totalCount: rightTotal,
    });
    if (leftTier !== rightTier) return leftTier - rightTier;
    if (left.latestActivityMs !== right.latestActivityMs) {
      return right.latestActivityMs - left.latestActivityMs;
    }
    const titleDiff = left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
    if (titleDiff !== 0) return titleDiff;
    return left.key.localeCompare(right.key);
  };

  populatedBuckets.sort(compareBuckets);
  emptyBuckets.sort((left, right) => {
    const leftTs = parseMs(left.representative?.updatedAt ?? left.representative?.createdAt);
    const rightTs = parseMs(right.representative?.updatedAt ?? right.representative?.createdAt);
    if (leftTs !== rightTs) return rightTs - leftTs;
    return left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  });

  const finalizeBucket = (bucket: MutableGroupBucket): PreparedGroupedSessionBucket => {
    const sorted = sortThreadsInGroup(bucket.threads, now, input.settlementEnvironmentIds);
    return {
      key: bucket.key,
      kind: bucket.kind,
      title: bucket.title,
      representative: bucket.representative,
      isScratch: bucket.isScratch,
      sortedThreads: sorted.map((thread) => ({
        thread,
        category:
          threadCategoryByKey.get(scopedThreadKey(thread.environmentId, thread.id)) ?? "idle",
      })),
      pendingTasks: bucket.pendingTasks,
      abnormalCount: bucket.abnormalCount,
      unreadCount: bucket.unreadCount,
      runningCount: bucket.runningCount,
      latestActivityMs: bucket.latestActivityMs,
      latestActivityIso: bucket.latestActivityIso,
    };
  };

  return {
    populatedBuckets: populatedBuckets.map(finalizeBucket),
    emptyBuckets: emptyBuckets.map(finalizeBucket),
    threadKeyToBucketKey,
    contentOnlyThreadKeys,
    hasQuery,
    statusFilterActive: input.statusFilterActive,
    now,
    snoozeLabelNow,
  };
}

export function materializeGroupedSessionList(
  model: GroupedSessionPreparedModel,
  input: {
    readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
    readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
    readonly queuedThreadKeys?: ReadonlySet<string>;
    readonly expandedGroupKeys: ReadonlyMap<string, boolean>;
    readonly expandedMoreGroupKeys: ReadonlySet<string>;
    readonly showEmptyProjects: boolean;
    readonly selectedThreadKey: string | null;
    readonly previewIdleLimit?: number;
    readonly resolve?: MessageResolver;
  },
): GroupedSessionListResult {
  const resolve = input.resolve ?? m;
  const previewIdleLimit = input.previewIdleLimit ?? DEFAULT_GROUPED_IDLE_PREVIEW_LIMIT;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const selectedBucketKey =
    input.selectedThreadKey !== null
      ? (model.threadKeyToBucketKey.get(input.selectedThreadKey) ?? null)
      : null;

  const items: GroupedSessionListItem[] = [];
  const groups: GroupedSessionGroup[] = [];

  const appendBucket = (bucket: PreparedGroupedSessionBucket, isFirst: boolean) => {
    const totalCount = bucket.sortedThreads.length + bucket.pendingTasks.length;
    const hasPriority =
      bucket.abnormalCount > 0 ||
      bucket.unreadCount > 0 ||
      bucket.runningCount > 0 ||
      bucket.pendingTasks.length > 0;
    const containsSelected = selectedBucketKey === bucket.key;

    const manualExpanded = input.expandedGroupKeys.get(bucket.key);
    const defaultExpanded =
      totalCount === 0
        ? false
        : model.hasQuery || model.statusFilterActive || containsSelected || hasPriority;
    const expanded = manualExpanded !== undefined ? manualExpanded : defaultExpanded;

    const showAllInGroup = model.hasQuery || input.expandedMoreGroupKeys.has(bucket.key);
    const visibleThreads: EnvironmentThreadShell[] = [];
    let hiddenIdleCount = 0;

    if (expanded) {
      let shownIdleCount = 0;
      for (const entry of bucket.sortedThreads) {
        const { thread, category } = entry;
        const isSelected =
          input.selectedThreadKey !== null &&
          scopedThreadKey(thread.environmentId, thread.id) === input.selectedThreadKey;
        const mustShow =
          showAllInGroup || category !== "idle" || thread.pinnedAt != null || isSelected;
        if (mustShow) {
          visibleThreads.push(thread);
        } else if (shownIdleCount < previewIdleLimit) {
          shownIdleCount += 1;
          visibleThreads.push(thread);
        } else {
          hiddenIdleCount += 1;
        }
      }
    }

    const group: GroupedSessionGroup = {
      key: bucket.key,
      kind: bucket.kind,
      title: bucket.title,
      representative: bucket.representative,
      isScratch: bucket.isScratch,
      abnormalCount: bucket.abnormalCount,
      unreadCount: bucket.unreadCount,
      runningCount: bucket.runningCount,
      totalCount,
      latestActivityMs: bucket.latestActivityMs,
      latestActivityIso: bucket.latestActivityIso,
      hasPriority,
      expanded,
      hiddenIdleCount,
    };
    groups.push(group);

    items.push({
      type: "group-header",
      key: `group-header:${bucket.key}`,
      group,
      first: isFirst,
    });

    if (!expanded || totalCount === 0) return;

    const rowEntries: Array<ThreadListV2PendingListItem | ThreadListV2ThreadListItem> = [];

    for (let index = 0; index < bucket.pendingTasks.length; index += 1) {
      const pendingTask = bucket.pendingTasks[index]!;
      rowEntries.push({
        type: "v2-pending",
        key: `v2-grouped-pending:${bucket.key}:${pendingTask.key}`,
        pendingTask,
        showPendingDivider: false,
        showTrailingDivider: false,
      });
    }

    for (let index = 0; index < visibleThreads.length; index += 1) {
      const thread = visibleThreads[index]!;
      const supportsSettlement = input.settlementEnvironmentIds?.has(thread.environmentId) ?? true;
      const supportsSnooze = input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true;
      const snoozed = supportsSnooze && effectiveSnoozed(thread, { now: model.now });
      const settled =
        supportsSettlement &&
        thread.settledOverride === "settled" &&
        !isProjectThreadActive(thread) &&
        queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true;
      const variant: "card" | "slim" = snoozed || settled ? "slim" : "card";
      const wokeAt =
        variant === "card" ? resolveThreadListV2WokeAt(thread, { now: model.now }) : null;
      const v2Item: ThreadListV2Item = {
        thread,
        variant,
        snoozed,
        pinned: thread.pinnedAt != null,
        wokeAt,
        isLast: index === visibleThreads.length - 1,
      };
      const snoozeWakeLabelText =
        snoozed && thread.snoozedUntil != null
          ? snoozeWakeLabel(thread.snoozedUntil, { now: model.snoozeLabelNow }, resolve)
          : undefined;
      const snoozePresetMinute =
        !snoozed && supportsSnooze && canSnooze(thread, { now: model.snoozeLabelNow })
          ? model.snoozeLabelNow
          : undefined;

      rowEntries.push({
        type: "v2-thread",
        key: `v2-grouped-thread:${bucket.key}:${thread.environmentId}:${thread.id}`,
        item: v2Item,
        snoozeWakeLabelText,
        timeLabel: resolveThreadTimeLabel(v2Item, snoozeWakeLabelText !== undefined, resolve),
        snoozePresetMinute,
        showTrailingDivider: false,
        hasQueuedMessages: queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) === true,
        canMoveUp: false,
        canMoveDown: false,
      });
    }

    for (let index = 0; index < rowEntries.length; index += 1) {
      const entry = rowEntries[index]!;
      const isLastRow = index === rowEntries.length - 1;
      const showTrailingDivider = !isLastRow;
      const groupedSurfacePosition = isLastRow && hiddenIdleCount === 0 ? "bottom" : "middle";
      items.push({
        ...entry,
        showTrailingDivider,
        groupedSurfacePosition,
      });
    }

    if (hiddenIdleCount > 0) {
      items.push({
        type: "group-show-more",
        key: `group-show-more:${bucket.key}`,
        groupKey: bucket.key,
        hiddenCount: hiddenIdleCount,
      });
    }
  };

  for (let index = 0; index < model.populatedBuckets.length; index += 1) {
    appendBucket(model.populatedBuckets[index]!, index === 0);
  }

  if (model.emptyBuckets.length > 0 && !model.hasQuery && !model.statusFilterActive) {
    items.push({
      type: "empty-projects-toggle",
      key: "empty-projects-toggle",
      count: model.emptyBuckets.length,
      expanded: input.showEmptyProjects,
    });
    if (input.showEmptyProjects) {
      for (let index = 0; index < model.emptyBuckets.length; index += 1) {
        appendBucket(
          model.emptyBuckets[index]!,
          model.populatedBuckets.length === 0 && index === 0,
        );
      }
    }
  }

  return {
    items,
    groups,
    emptyProjectCount: model.emptyBuckets.length,
    contentOnlyThreadKeys: model.contentOnlyThreadKeys,
  };
}

export function buildGroupedSessionList(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly scratchRootsByEnv?: ReadonlyMap<string, string | undefined>;
  readonly environmentId: EnvironmentId | null;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly statusFilterActive: boolean;
  readonly now: string;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly expandedGroupKeys: ReadonlyMap<string, boolean>;
  readonly expandedMoreGroupKeys: ReadonlySet<string>;
  readonly showEmptyProjects: boolean;
  readonly selectedThreadKey: string | null;
  readonly previewIdleLimit?: number;
  readonly botGroupTitle?: string;
  readonly resolve?: MessageResolver;
}): GroupedSessionListResult {
  const model = prepareGroupedSessionModel(input);
  return materializeGroupedSessionList(model, input);
}

export function groupedSessionListItemsAreEqual(
  previous: GroupedSessionListItem,
  item: GroupedSessionListItem,
): boolean {
  if (isThreadListV2ListItem(previous) && isThreadListV2ListItem(item)) {
    return threadListV2ListItemsAreEqual(
      previous as ThreadListV2ListItem,
      item as ThreadListV2ListItem,
    );
  }
  if (previous.type === "group-header" && item.type === "group-header") {
    const a = previous.group;
    const b = item.group;
    return (
      previous.key === item.key &&
      previous.first === item.first &&
      a.title === b.title &&
      a.abnormalCount === b.abnormalCount &&
      a.unreadCount === b.unreadCount &&
      a.runningCount === b.runningCount &&
      a.totalCount === b.totalCount &&
      a.latestActivityMs === b.latestActivityMs &&
      a.expanded === b.expanded &&
      a.hiddenIdleCount === b.hiddenIdleCount &&
      a.representative === b.representative
    );
  }
  if (previous.type === "group-show-more" && item.type === "group-show-more") {
    return (
      previous.key === item.key &&
      previous.groupKey === item.groupKey &&
      previous.hiddenCount === item.hiddenCount
    );
  }
  if (previous.type === "empty-projects-toggle" && item.type === "empty-projects-toggle") {
    return previous.count === item.count && previous.expanded === item.expanded;
  }
  return false;
}
