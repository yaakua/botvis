// @effect-diagnostics globalDate:off
import {
  botConversationThreadId,
  isLegacyBotForkId,
  type Conversation,
  type ConversationMaintenanceReport,
  type ConversationMaintenanceStatus,
} from "@botvis/contracts";
import { CommandId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  DatabaseStorage,
  ProjectionMaintenanceV2,
  ServerSettingsService,
  ThreadManagementService,
} from "../../../apps/server/src/extensionApi.ts";
import { NotFoundError } from "./errors.ts";
import type { BotvisControlPlane } from "./runtime.ts";

const DEFAULT_SCHEDULE_AUTO_ARCHIVE_AFTER_DAYS = 7;
const DEFAULT_CONVERSATION_AUTO_ARCHIVE_AFTER_DAYS: number | null = null;
const DEFAULT_COMPACT_AFTER_DAYS = 15;
const SCHEDULE_UNREAD_RETENTION_DAYS = 7;
const MAINTENANCE_INITIAL_DELAY = Duration.minutes(2);
const MAINTENANCE_INTERVAL = Duration.hours(6);

const LIVE_SHELL_STATUSES = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const BOTVIS_CONV_THREAD_PREFIX = "botvis:conv:";

function conversationIdFromHostThreadId(threadId: string): string | null {
  if (threadId.startsWith(BOTVIS_CONV_THREAD_PREFIX)) {
    const convId = threadId.slice(BOTVIS_CONV_THREAD_PREFIX.length);
    return convId.length > 0 ? convId : null;
  }
  if (isLegacyBotForkId(threadId)) {
    return threadId;
  }
  return null;
}

export function isHostThreadProtected(
  shell: OrchestrationV2ThreadShell,
  options?: {
    readonly convId?: string | null | undefined;
    readonly silentScheduleConvIds?: ReadonlySet<string> | undefined;
    readonly scheduleUnreadCutoffMs?: number | undefined;
  },
): boolean {
  if (shell.deletedAt !== null) return false;
  if (shell.activeRunId !== null || LIVE_SHELL_STATUSES.has(shell.status)) return true;
  if (
    shell.pendingRuntimeRequest !== null ||
    shell.hasActionableProposedPlan ||
    (shell.pendingGuestMessageCount ?? 0) > 0
  ) {
    return true;
  }
  if (shell.latestRunCompletedAt && shell.lastVisitedAt) {
    const convId = options?.convId ?? conversationIdFromHostThreadId(String(shell.id));
    const isSchedule = Boolean(convId && convId.startsWith("conv_sched_"));
    if (isSchedule && convId && options?.silentScheduleConvIds?.has(convId)) {
      // Silent completed schedule runs never surface unread badges and should not block archiving.
      return false;
    }
    const completedMs = DateTime.toEpochMillis(shell.latestRunCompletedAt);
    if (
      isSchedule &&
      options?.scheduleUnreadCutoffMs !== undefined &&
      completedMs <= options.scheduleUnreadCutoffMs
    ) {
      // Orchestrator stamps lastVisitedAt = turnStart - 1ms on background schedule creation;
      // once a scheduled run ages past its unread retention window, do not keep it forever.
      return false;
    }
    const visitedMs = DateTime.toEpochMillis(shell.lastVisitedAt);
    if (completedMs > visitedMs) {
      return true;
    }
  }
  return false;
}

function latestHostShellTimestampMs(shell: OrchestrationV2ThreadShell): number {
  let latest = DateTime.toEpochMillis(shell.updatedAt);
  if (shell.latestRunCompletedAt) {
    latest = Math.max(latest, DateTime.toEpochMillis(shell.latestRunCompletedAt));
  }
  if (shell.latestUserMessageAt) {
    latest = Math.max(latest, DateTime.toEpochMillis(shell.latestUserMessageAt));
  }
  return latest;
}

const collectHostThreadState = Effect.fn("BotvisConversationMaintenance.collectHostThreadState")(
  function* (options?: {
    readonly silentScheduleConvIds?: ReadonlySet<string> | undefined;
    readonly scheduleUnreadCutoffMs?: number | undefined;
  }) {
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const protectedConversationIds = new Set<string>();
    const latestActivityMsByConvId = new Map<string, number>();
    const existingThreadIds = new Map<string, OrchestrationV2ThreadShell>();

    if (Option.isNone(threadsOpt)) {
      return { protectedConversationIds, latestActivityMsByConvId, existingThreadIds };
    }

    const [activeSnap, archivedSnap] = yield* Effect.all([
      threadsOpt.value
        .getShellSnapshot({ location: "active" })
        .pipe(Effect.orElseSucceed(() => null)),
      threadsOpt.value
        .getShellSnapshot({ location: "archive" })
        .pipe(Effect.orElseSucceed(() => null)),
    ]);

    const allThreads: OrchestrationV2ThreadShell[] = [
      ...(activeSnap?.threads ?? []),
      ...(archivedSnap?.threads ?? []),
    ];

    for (const shell of allThreads) {
      const convId = conversationIdFromHostThreadId(String(shell.id));
      if (!convId) continue;
      existingThreadIds.set(convId, shell);
      if (
        isHostThreadProtected(shell, {
          convId,
          silentScheduleConvIds: options?.silentScheduleConvIds,
          scheduleUnreadCutoffMs: options?.scheduleUnreadCutoffMs,
        })
      ) {
        protectedConversationIds.add(convId);
      }
      const activityMs = latestHostShellTimestampMs(shell);
      const prev = latestActivityMsByConvId.get(convId);
      if (prev === undefined || activityMs > prev) {
        latestActivityMsByConvId.set(convId, activityMs);
      }
    }

    return { protectedConversationIds, latestActivityMsByConvId, existingThreadIds };
  },
);

const syncHostThreadArchiveState = Effect.fn(
  "BotvisConversationMaintenance.syncHostThreadArchiveState",
)(function* (conversationId: string, action: "archive" | "unarchive") {
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
  if (Option.isNone(threadsOpt)) return;
  const threadId = ThreadId.make(botConversationThreadId(conversationId));
  const shell = yield* threadsOpt.value
    .getThreadShell(threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (!shell || shell.deletedAt !== null) return;
  if (action === "archive" && shell.archivedAt !== null) return;
  if (action === "unarchive" && shell.archivedAt === null) return;
  yield* threadsOpt.value
    .dispatch({
      type: action === "archive" ? "thread.archive" : "thread.unarchive",
      commandId: CommandId.make(`botvis:conv:${action}:${conversationId}:${Date.now()}`),
      threadId,
    })
    .pipe(Effect.ignore);
});

export const archiveBotvisConversation = Effect.fn("BotvisConversationMaintenance.archive")(
  function* (cp: BotvisControlPlane, conversationId: string) {
    const existing = cp.store.inbox.getConversation(conversationId);
    if (!existing) {
      return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found`));
    }
    const archived = cp.store.inbox.archiveConversation(conversationId);
    if (!archived) {
      return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found`));
    }
    yield* syncHostThreadArchiveState(conversationId, "archive");
    cp.publishDomainEvent("conversation", archived.id, "conversation.archived", {
      conversation: archived,
    });
    return archived;
  },
);

export const unarchiveBotvisConversation = Effect.fn("BotvisConversationMaintenance.unarchive")(
  function* (cp: BotvisControlPlane, conversationId: string) {
    const existing = cp.store.inbox.getConversation(conversationId);
    if (!existing) {
      return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found`));
    }
    const restored = cp.store.inbox.unarchiveConversation(conversationId);
    if (!restored) {
      return yield* Effect.fail(new NotFoundError(`Conversation "${conversationId}" not found`));
    }
    yield* syncHostThreadArchiveState(conversationId, "unarchive");
    cp.publishDomainEvent("conversation", restored.id, "conversation.unarchived", {
      conversation: restored,
    });
    return restored;
  },
);

export interface BulkArchiveBotvisConversationsInput {
  readonly conversationIds?: ReadonlyArray<string> | undefined;
  readonly botId?: string | undefined;
  readonly scope?: "read_idle" | "schedule_read_idle" | undefined;
  readonly excludeConversationIds?: ReadonlyArray<string> | undefined;
}

export const bulkArchiveBotvisConversations = Effect.fn(
  "BotvisConversationMaintenance.bulkArchive",
)(function* (cp: BotvisControlPlane, input: BulkArchiveBotvisConversationsInput) {
  const excluded = new Set<string>(input.excludeConversationIds ?? []);
  const silentScheduleConvIds =
    typeof cp.store.schedules?.listSilentOccurrenceConversationIds === "function"
      ? cp.store.schedules.listSilentOccurrenceConversationIds()
      : new Set<string>();
  const scheduleUnreadCutoffMs =
    cp.nowDate().getTime() - SCHEDULE_UNREAD_RETENTION_DAYS * 86_400_000;
  const { protectedConversationIds } = yield* collectHostThreadState({
    silentScheduleConvIds,
    scheduleUnreadCutoffMs,
  });

  let candidateIds: string[];
  if (input.conversationIds && input.conversationIds.length > 0) {
    candidateIds = input.conversationIds.filter(
      (id) => !excluded.has(id) && !protectedConversationIds.has(id),
    );
  } else {
    const all = cp.store.inbox.listConversations({
      includeArchived: false,
      ...(input.botId ? { botId: input.botId } : {}),
    });
    const onlySchedule = input.scope === "schedule_read_idle";
    candidateIds = all
      .filter((conv) => {
        if (excluded.has(conv.id)) return false;
        if (protectedConversationIds.has(conv.id)) return false;
        if (onlySchedule && !conv.id.startsWith("conv_sched_")) return false;
        return true;
      })
      .map((conv) => conv.id);
  }

  const archived: Conversation[] = cp.store.inbox.archiveConversations(candidateIds);
  for (const conv of archived) {
    yield* syncHostThreadArchiveState(conv.id, "archive");
    cp.publishDomainEvent("conversation", conv.id, "conversation.archived", {
      conversation: conv,
    });
  }
  return {
    archivedCount: archived.length,
    archivedIds: archived.map((c) => c.id),
    conversations: archived,
  };
});

export function getBotvisConversationMaintenanceStatus(
  cp: BotvisControlPlane,
): ConversationMaintenanceStatus {
  const stats = cp.store.inbox.getConversationMaintenanceStats();
  return {
    ...stats,
    lastReport: cp.getLastConversationMaintenanceReport(),
  };
}

export const runBotvisConversationMaintenance = Effect.fn("BotvisConversationMaintenance.run")(
  function* (
    cp: BotvisControlPlane,
    trigger: "automatic" | "manual",
    overrides?: {
      readonly scheduleAutoArchiveAfterDays?: number | null | undefined;
      readonly conversationAutoArchiveAfterDays?: number | null | undefined;
      readonly compactAfterDays?: number | null | undefined;
    },
  ) {
    const settingsOpt = yield* Effect.serviceOption(ServerSettingsService);
    const serverSettings = Option.isSome(settingsOpt)
      ? yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
      : null;
    const cleanup = serverSettings?.storageCleanup;

    const scheduleAutoArchiveAfterDays =
      overrides?.scheduleAutoArchiveAfterDays !== undefined
        ? overrides.scheduleAutoArchiveAfterDays
        : (cleanup?.botScheduleAutoArchiveAfterDays ?? DEFAULT_SCHEDULE_AUTO_ARCHIVE_AFTER_DAYS);
    const conversationAutoArchiveAfterDays =
      overrides?.conversationAutoArchiveAfterDays !== undefined
        ? overrides.conversationAutoArchiveAfterDays
        : (cleanup?.botConversationAutoArchiveAfterDays ??
          DEFAULT_CONVERSATION_AUTO_ARCHIVE_AFTER_DAYS);
    const compactAfterDays =
      overrides?.compactAfterDays !== undefined
        ? overrides.compactAfterDays
        : (cleanup?.botConversationCompactAfterDays ?? DEFAULT_COMPACT_AFTER_DAYS);

    const now = cp.nowDate();
    const nowMs = now.getTime();
    const silentScheduleConvIds =
      typeof cp.store.schedules?.listSilentOccurrenceConversationIds === "function"
        ? cp.store.schedules.listSilentOccurrenceConversationIds()
        : new Set<string>();
    const unreadRetentionDays =
      typeof scheduleAutoArchiveAfterDays === "number" && scheduleAutoArchiveAfterDays > 0
        ? Math.min(SCHEDULE_UNREAD_RETENTION_DAYS, scheduleAutoArchiveAfterDays)
        : SCHEDULE_UNREAD_RETENTION_DAYS;
    const scheduleUnreadCutoffMs = nowMs - unreadRetentionDays * 86_400_000;
    const { protectedConversationIds, latestActivityMsByConvId, existingThreadIds } =
      yield* collectHostThreadState({
        silentScheduleConvIds,
        scheduleUnreadCutoffMs,
      });

    // Protect any conversation whose live host thread in state-v2 was active more recently
    // than its retention window, even if botvis-projections.conversations.updated_at lagged.
    const minRetentionDays = [
      scheduleAutoArchiveAfterDays,
      conversationAutoArchiveAfterDays,
      compactAfterDays,
    ]
      .filter((d): d is number => typeof d === "number" && d > 0)
      .reduce<number | null>((acc, d) => (acc === null ? d : Math.min(acc, d)), null);

    if (minRetentionDays !== null) {
      for (const [convId, activityMs] of latestActivityMsByConvId) {
        const isSchedule = convId.startsWith("conv_sched_");
        const archiveDays = isSchedule
          ? scheduleAutoArchiveAfterDays
          : conversationAutoArchiveAfterDays;
        if (archiveDays !== null && activityMs > nowMs - archiveDays * 86_400_000) {
          protectedConversationIds.add(convId);
        } else if (
          compactAfterDays !== null &&
          activityMs > nowMs - compactAfterDays * 86_400_000
        ) {
          // Still allow archiving if past archiveDays, only guard compaction below if needed.
          const conv = cp.store.inbox.getConversation(convId);
          if (conv?.archivedAt) {
            protectedConversationIds.add(convId);
          }
        }
      }
    }

    // Extract concise text summaries from state-v2 host threads before compacting & purging them.
    const candidateIds = cp.store.inbox.listCompactionCandidateIds({
      scheduleAutoArchiveAfterDays,
      conversationAutoArchiveAfterDays,
      compactAfterDays,
      protectedConversationIds,
      now,
    });

    const summaryByConversationId = new Map<string, string>();
    const maintenanceOpt = yield* Effect.serviceOption(ProjectionMaintenanceV2);
    if (
      candidateIds.length > 0 &&
      Option.isSome(maintenanceOpt) &&
      maintenanceOpt.value.readThreadSummaries
    ) {
      const threadIdByConvId = new Map<string, string>();
      const threadIds: string[] = [];
      for (const convId of candidateIds) {
        const threadId = botConversationThreadId(convId);
        threadIdByConvId.set(convId, threadId);
        threadIds.push(threadId);
      }
      const summariesByThread = yield* maintenanceOpt.value
        .readThreadSummaries(threadIds)
        .pipe(Effect.orElseSucceed(() => new Map<string, string>()));
      for (const [convId, threadId] of threadIdByConvId) {
        const summary = summariesByThread.get(threadId);
        if (summary) {
          summaryByConversationId.set(convId, summary);
        }
      }
    }

    const result = cp.store.inbox.runConversationMaintenance({
      trigger,
      scheduleAutoArchiveAfterDays,
      conversationAutoArchiveAfterDays,
      compactAfterDays,
      protectedConversationIds,
      summaryByConversationId,
      now,
      allowFullVacuum: trigger === "manual",
    });

    // Purge expired temporary ("staging") assets and staging assets belonging to compacted conversations.
    // Permanently saved assets (lifecycle === "saved") are never removed by maintenance.
    const expiredStagingPurge = cp.store.assets.purgeExpiredStagingAssets(now.toISOString());
    const compactedStagingPurge =
      result.compactedIds.length > 0
        ? cp.store.assets.purgeStagingAssetsForConversations(result.compactedIds)
        : { purgedCount: 0, purgedIds: [], reclaimedBytes: 0 };
    if (expiredStagingPurge.purgedCount > 0 || compactedStagingPurge.purgedCount > 0) {
      cp.publishDomainEvent("asset", "maintenance", "asset.staging_purged", {
        expiredCount: expiredStagingPurge.purgedCount,
        compactedCount: compactedStagingPurge.purgedCount,
        reclaimedBytes: expiredStagingPurge.reclaimedBytes + compactedStagingPurge.reclaimedBytes,
      });
    }

    yield* Effect.tryPromise({
      try: () => cp.artifacts.prune({ nowMs }),
      catch: () => ({ deletedCount: 0, reclaimedBytes: 0 }),
    }).pipe(Effect.orElseSucceed(() => ({ deletedCount: 0, reclaimedBytes: 0 })));

    // Sync host thread states in state-v2.sqlite: archive newly archived, delete & purge newly compacted,
    // and auto-settle remaining active silent or past-unread-window scheduled threads so they do not bloat subscribeShell.
    const threadsOpt = yield* Effect.serviceOption(ThreadManagementService);
    const archivedSet = new Set(result.archivedIds);
    const compactedSet = new Set(result.compactedIds);
    if (Option.isSome(threadsOpt)) {
      for (const convId of result.archivedIds) {
        if (compactedSet.has(convId)) continue;
        if (existingThreadIds.has(convId)) {
          yield* syncHostThreadArchiveState(convId, "archive");
        }
      }
      for (const [convId, shell] of existingThreadIds) {
        if (!convId.startsWith("conv_sched_")) continue;
        if (archivedSet.has(convId) || compactedSet.has(convId)) continue;
        if (protectedConversationIds.has(convId)) continue;
        if (
          shell.deletedAt !== null ||
          shell.archivedAt !== null ||
          shell.settledOverride !== null ||
          shell.activeRunId !== null ||
          LIVE_SHELL_STATUSES.has(shell.status)
        ) {
          continue;
        }
        const activityMs = latestActivityMsByConvId.get(convId) ?? 0;
        const shouldSettle =
          silentScheduleConvIds.has(convId) || activityMs <= scheduleUnreadCutoffMs;
        if (!shouldSettle) continue;
        yield* threadsOpt.value
          .dispatch({
            type: "thread.auto-settle",
            commandId: CommandId.make(`botvis:conv:sched-settle:${convId}:${nowMs}`),
            threadId: shell.id,
            snapshotAt: shell.updatedAt,
            settledAt: shell.latestRunCompletedAt ?? shell.updatedAt,
          })
          .pipe(Effect.ignore);
      }
    }

    let purgedHostThreadCount = 0;
    if (result.compactedIds.length > 0) {
      const hostThreadIdsToPurge: string[] = [];
      for (const convId of result.compactedIds) {
        const threadId = ThreadId.make(botConversationThreadId(convId));
        hostThreadIdsToPurge.push(String(threadId));
        if (Option.isSome(threadsOpt)) {
          const shell = yield* threadsOpt.value
            .getThreadShell(threadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (shell && shell.deletedAt === null) {
            yield* threadsOpt.value
              .dispatch({
                type: "thread.delete",
                commandId: CommandId.make(`botvis:conv:compact-delete:${convId}:${nowMs}`),
                threadId,
              })
              .pipe(Effect.ignore);
          }
        }
      }

      if (Option.isSome(maintenanceOpt) && maintenanceOpt.value.purgeThreadPayloads) {
        const purgeRes = yield* maintenanceOpt.value
          .purgeThreadPayloads(hostThreadIdsToPurge)
          .pipe(Effect.orElseSucceed(() => ({ purgedThreadCount: 0 })));
        purgedHostThreadCount = purgeRes.purgedThreadCount;
      }

      if (purgedHostThreadCount > 0) {
        const dbStorageOpt = yield* Effect.serviceOption(DatabaseStorage);
        if (Option.isSome(dbStorageOpt)) {
          yield* dbStorageOpt.value.reclaim.pipe(Effect.ignore);
        }
      }
    }

    const report: ConversationMaintenanceReport = {
      trigger,
      ranAt: now.toISOString(),
      archivedCount: result.archivedIds.length,
      compactedCount: result.compactedIds.length,
      purgedMessageCount: result.purgedMessageCount,
      purgedHostThreadCount,
      purgedOccurrenceCount: result.purgedOccurrenceCount,
      reclaimedBytes: result.reclaimedBytes,
      databaseBytes: result.databaseBytes,
      reclaimableBytes: result.reclaimableBytes,
    };
    cp.setLastConversationMaintenanceReport(report);

    if (report.archivedCount > 0 || report.compactedCount > 0 || report.purgedOccurrenceCount > 0) {
      cp.publishDomainEvent("conversation", "maintenance", "conversation.maintenance_completed", {
        report,
      });
      yield* Effect.logInfo("Botvis conversation maintenance completed", report);
    }

    return report;
  },
);

export const watchBotvisConversationMaintenance = Effect.fn("BotvisConversationMaintenance.watch")(
  function* (cp: BotvisControlPlane) {
    yield* Effect.sleep(MAINTENANCE_INITIAL_DELAY);
    while (true) {
      yield* runBotvisConversationMaintenance(cp, "automatic").pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Botvis conversation maintenance pass failed", { cause }),
        ),
      );
      yield* Effect.sleep(MAINTENANCE_INTERVAL);
    }
  },
);
