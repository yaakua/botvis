import {
  DEFAULT_SESSION_PAGE_SIZE,
  appendSessionQueryPage,
  combineEnvironmentSessionPages,
  overlayLiveSessionShells,
  presentQueriedThreadSessions,
  type EnvironmentSessionPageEntry,
  type SessionTimeRange,
} from "@t3tools/client-runtime/state/session-query";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  OrchestrationV2SessionStatusFilter,
  OrchestrationV2ThreadSessionCounts,
  OrchestrationV2ThreadSessionsCursor,
  ProjectId,
} from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { applyLocalThreadVisits, type SessionStatusFilter } from "../botvis/projectSessions.logic";

const MAX_BULK_PAGES = 20;
const BULK_PAGE_SIZE = 100;

export interface DynamicSessionQueryState {
  readonly serverBacked: boolean;
  readonly hasLoaded: boolean;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly counts: OrchestrationV2ThreadSessionCounts;
  readonly totalCount: number;
  readonly hiddenOlderCount: number;
  readonly hasMore: boolean;
  readonly loadMore: () => void;
  readonly refresh: () => void;
  readonly fetchAllByStatus: (
    status: Extract<OrchestrationV2SessionStatusFilter, "unread" | "abnormal">,
  ) => Promise<ReadonlyArray<EnvironmentThreadShell> | null>;
}

interface QuerySnapshot {
  readonly queryKey: string;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly counts: OrchestrationV2ThreadSessionCounts;
  readonly totalCount: number;
  readonly hiddenOlderCount: number;
  readonly hasMore: boolean;
  readonly nextCursorByEnv: Readonly<Record<string, OrchestrationV2ThreadSessionsCursor | null>>;
}

const EMPTY_COUNTS: OrchestrationV2ThreadSessionCounts = {
  activeCount: 0,
  abnormalCount: 0,
  unreadCount: 0,
};

function toServerStatus(status: SessionStatusFilter): OrchestrationV2SessionStatusFilter {
  return status ?? "all";
}

function serializeScopeKey(input: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly projectIdsByEnv: ReadonlyMap<EnvironmentId, ReadonlyArray<ProjectId> | undefined>;
  readonly timeRange: SessionTimeRange;
  readonly status: OrchestrationV2SessionStatusFilter;
}): string {
  const envParts = input.environmentIds.map((envId) => {
    const projectIds = input.projectIdsByEnv.get(envId);
    return `${envId}:${projectIds === undefined ? "*" : projectIds.join(",")}`;
  });
  return `${input.timeRange}|${input.status}|${envParts.join(";")}`;
}

export function useDynamicSessionQuery(input: {
  readonly enabled: boolean;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly supportedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly projectIdsByEnv: ReadonlyMap<EnvironmentId, ReadonlyArray<ProjectId> | undefined>;
  readonly timeRange: SessionTimeRange;
  readonly statusFilter: SessionStatusFilter;
  readonly liveThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly localVisitedAtByKey: Readonly<Record<string, string>>;
  readonly pageSize?: number;
}): DynamicSessionQueryState {
  const pageSize = input.pageSize ?? DEFAULT_SESSION_PAGE_SIZE;
  const queryCommand = useAtomCommand(orchestrationEnvironment.queryThreadSessions, {
    reportFailure: false,
  });

  const serverBacked =
    input.environmentIds.length > 0 &&
    input.environmentIds.every((envId) => input.supportedEnvironmentIds.has(envId));

  const serverStatus = toServerStatus(input.statusFilter);
  const scopeKey = useMemo(
    () =>
      serializeScopeKey({
        environmentIds: input.environmentIds,
        projectIdsByEnv: input.projectIdsByEnv,
        timeRange: input.timeRange,
        status: serverStatus,
      }),
    [input.environmentIds, input.projectIdsByEnv, input.timeRange, serverStatus],
  );

  const [refreshNonce, setRefreshNonce] = useState(0);
  const [snapshot, setSnapshot] = useState<QuerySnapshot | null>(null);
  const [settledRequestKey, setSettledRequestKey] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const activeRequestKey = `${scopeKey}#${refreshNonce}`;
  const requestSeqRef = useRef(0);
  const activeScopeKeyRef = useRef(scopeKey);
  const envIdsRef = useRef(input.environmentIds);
  const projectIdsByEnvRef = useRef(input.projectIdsByEnv);
  const timeRangeRef = useRef(input.timeRange);
  const serverStatusRef = useRef(serverStatus);
  const serverBackedRef = useRef(serverBacked);
  const snapshotRef = useRef(snapshot);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest query params in refs for imperative loadMore/fetchAll callbacks
  useEffect(() => {
    activeScopeKeyRef.current = scopeKey;
    envIdsRef.current = input.environmentIds;
    projectIdsByEnvRef.current = input.projectIdsByEnv;
    timeRangeRef.current = input.timeRange;
    serverStatusRef.current = serverStatus;
    serverBackedRef.current = serverBacked;
    snapshotRef.current = snapshot;
  });

  const refresh = useCallback(() => {
    setRefreshNonce((value) => value + 1);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dynamically queries page 1 from the server whenever filters or refresh change
  useEffect(() => {
    if (!input.enabled || !serverBacked) {
      return;
    }

    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    const targetEnvIds = input.environmentIds;
    const targetProjectIdsByEnv = input.projectIdsByEnv;
    const targetTimeRange = input.timeRange;
    const targetStatus = serverStatus;
    const targetScopeKey = scopeKey;
    const targetRequestKey = activeRequestKey;

    void Promise.all(
      targetEnvIds.map(async (environmentId) => {
        const projectIds = targetProjectIdsByEnv.get(environmentId);
        const result = await queryCommand({
          environmentId,
          input: {
            timeRange: targetTimeRange,
            status: targetStatus,
            ...(projectIds === undefined ? {} : { projectIds: [...projectIds] }),
            limit: pageSize,
          },
        });
        if (result._tag !== "Success") return null;
        return { environmentId, result: result.value } satisfies EnvironmentSessionPageEntry;
      }),
    ).then((entries) => {
      if (requestSeqRef.current !== requestSeq) return;
      const valid = entries.filter((entry): entry is EnvironmentSessionPageEntry => entry !== null);
      if (valid.length > 0 || targetEnvIds.length === 0) {
        const combined = combineEnvironmentSessionPages(valid);
        setSnapshot({
          queryKey: targetScopeKey,
          threads: combined.threads,
          counts: combined.counts,
          totalCount: combined.totalCount,
          hiddenOlderCount: combined.hiddenOlderCount,
          hasMore: combined.hasMore,
          nextCursorByEnv: combined.nextCursorByEnv,
        });
      }
      setSettledRequestKey(targetRequestKey);
      setLoadingMore(false);
    });
  }, [
    activeRequestKey,
    input.enabled,
    input.environmentIds,
    input.projectIdsByEnv,
    input.timeRange,
    pageSize,
    queryCommand,
    scopeKey,
    serverBacked,
    serverStatus,
  ]);

  const loadMore = useCallback(() => {
    const current = snapshotRef.current;
    if (
      !serverBackedRef.current ||
      current === null ||
      current.queryKey !== activeScopeKeyRef.current ||
      !current.hasMore
    ) {
      return;
    }

    const cursorEnvs = envIdsRef.current.filter(
      (envId) =>
        current.nextCursorByEnv[envId] !== null && current.nextCursorByEnv[envId] !== undefined,
    );
    if (cursorEnvs.length === 0) return;

    const requestSeq = requestSeqRef.current;
    const targetScopeKey = current.queryKey;
    const targetTimeRange = timeRangeRef.current;
    const targetStatus = serverStatusRef.current;
    const targetProjectIdsByEnv = projectIdsByEnvRef.current;

    setLoadingMore(true);

    void Promise.all(
      cursorEnvs.map(async (environmentId) => {
        const cursor = current.nextCursorByEnv[environmentId];
        if (!cursor) return null;
        const projectIds = targetProjectIdsByEnv.get(environmentId);
        const result = await queryCommand({
          environmentId,
          input: {
            timeRange: targetTimeRange,
            status: targetStatus,
            ...(projectIds === undefined ? {} : { projectIds: [...projectIds] }),
            cursor,
            limit: pageSize,
          },
        });
        if (result._tag !== "Success") return null;
        return { environmentId, result: result.value } satisfies EnvironmentSessionPageEntry;
      }),
    ).then((entries) => {
      if (requestSeqRef.current !== requestSeq) return;
      const valid = entries.filter((entry): entry is EnvironmentSessionPageEntry => entry !== null);
      if (valid.length === 0) {
        setLoadingMore(false);
        return;
      }
      const nextPage = combineEnvironmentSessionPages(valid);
      setSnapshot((prev) => {
        if (prev === null || prev.queryKey !== targetScopeKey) return prev;
        const nextCursorByEnv: Record<string, OrchestrationV2ThreadSessionsCursor | null> = {
          ...prev.nextCursorByEnv,
        };
        for (const entry of valid) {
          nextCursorByEnv[entry.environmentId] = entry.result.nextCursor;
        }
        const stillHasMore = Object.values(nextCursorByEnv).some((cursor) => cursor !== null);
        return {
          ...prev,
          threads: appendSessionQueryPage(prev.threads, nextPage.threads),
          hasMore: stillHasMore,
          nextCursorByEnv,
        };
      });
      setLoadingMore(false);
    });
  }, [pageSize, queryCommand]);

  const fetchAllByStatus = useCallback(
    async (
      status: Extract<OrchestrationV2SessionStatusFilter, "unread" | "abnormal">,
    ): Promise<ReadonlyArray<EnvironmentThreadShell> | null> => {
      if (!serverBackedRef.current) return null;
      const envIds = envIdsRef.current;
      const projectIdsByEnv = projectIdsByEnvRef.current;
      const timeRange = timeRangeRef.current;

      const perEnvResults = await Promise.all(
        envIds.map(async (environmentId) => {
          const projectIds = projectIdsByEnv.get(environmentId);
          const collected: EnvironmentThreadShell[] = [];
          let cursor: OrchestrationV2ThreadSessionsCursor | undefined;
          for (let page = 0; page < MAX_BULK_PAGES; page += 1) {
            const response = await queryCommand({
              environmentId,
              input: {
                timeRange,
                status,
                ...(projectIds === undefined ? {} : { projectIds: [...projectIds] }),
                ...(cursor === undefined ? {} : { cursor }),
                limit: BULK_PAGE_SIZE,
              },
            });
            if (response._tag !== "Success") break;
            const presented = presentQueriedThreadSessions(environmentId, response.value.threads);
            for (const thread of presented) {
              collected.push(thread);
            }
            if (!response.value.hasMore || response.value.nextCursor === null) {
              break;
            }
            cursor = response.value.nextCursor;
          }
          return collected;
        }),
      );

      return perEnvResults.flat();
    },
    [queryCommand],
  );

  const liveByKey = useMemo(() => {
    const map = new Map<string, EnvironmentThreadShell>();
    for (const thread of input.liveThreads) {
      map.set(`${thread.environmentId}:${thread.id}`, thread);
    }
    return map;
  }, [input.liveThreads]);

  const currentSnapshot = snapshot !== null && snapshot.queryKey === scopeKey ? snapshot : null;
  const loading = input.enabled && serverBacked && settledRequestKey !== activeRequestKey;
  const overlaidThreads = useMemo(() => {
    const base = currentSnapshot?.threads ?? [];
    const withLive = overlayLiveSessionShells(base, liveByKey);
    return applyLocalThreadVisits(withLive, input.localVisitedAtByKey);
  }, [currentSnapshot?.threads, input.localVisitedAtByKey, liveByKey]);

  return {
    serverBacked,
    hasLoaded: currentSnapshot !== null,
    loading,
    loadingMore,
    threads: overlaidThreads,
    counts: currentSnapshot?.counts ?? EMPTY_COUNTS,
    totalCount: currentSnapshot?.totalCount ?? 0,
    hiddenOlderCount: currentSnapshot?.hiddenOlderCount ?? 0,
    hasMore: currentSnapshot?.hasMore ?? false,
    loadMore,
    refresh,
    fetchAllByStatus,
  };
}
