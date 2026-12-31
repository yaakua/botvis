import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { isAppActive, subscribeAppActive } from "../../lib/appState";
import { botvisMobileApi } from "./api";
import { isJsonValueEqual } from "./snapshotEquality.logic";
import { useBotvisRefreshVersion } from "./state";
import type { BotThreadContextResponse } from "./types";

const ACTIVE_TURN_POLL_MS = 10_000;
const FOREGROUND_RESUME_FETCH_DELAY_MS = 280;
const MAX_CACHED_THREADS = 24;

interface CachedThreadContextEntry {
  readonly context: BotThreadContextResponse;
  readonly version: number;
}

const threadContextCache = new Map<string, CachedThreadContextEntry>();
const threadContextListeners = new Set<() => void>();
const inFlightByKey = new Map<string, Promise<void>>();
const pendingRefetchKeys = new Set<string>();
let nextContextVersion = 1;

function makeCacheKey(environmentId: EnvironmentId, threadId: string): string {
  return `${String(environmentId)}::${threadId}`;
}

function subscribeThreadContextCache(listener: () => void): () => void {
  threadContextListeners.add(listener);
  return () => {
    threadContextListeners.delete(listener);
  };
}

function notifyThreadContextCache(): void {
  for (const listener of threadContextListeners) {
    listener();
  }
}

function setCachedThreadContext(
  key: string,
  context: BotThreadContextResponse,
): CachedThreadContextEntry {
  const previous = threadContextCache.get(key);
  if (previous !== undefined && isJsonValueEqual(previous.context, context)) {
    return previous;
  }
  const entry: CachedThreadContextEntry = {
    context,
    version: nextContextVersion++,
  };
  threadContextCache.delete(key);
  threadContextCache.set(key, entry);
  if (threadContextCache.size > MAX_CACHED_THREADS) {
    const oldestKey = threadContextCache.keys().next().value;
    if (oldestKey !== undefined) {
      threadContextCache.delete(oldestKey);
    }
  }
  notifyThreadContextCache();
  return entry;
}

function fetchThreadContextForKey(
  environmentId: EnvironmentId,
  threadId: string,
  projectId?: string | null,
): Promise<void> {
  const cacheKey = makeCacheKey(environmentId, threadId);
  const existing = inFlightByKey.get(cacheKey);
  if (existing) {
    pendingRefetchKeys.add(cacheKey);
    return existing;
  }

  const run = (async () => {
    try {
      do {
        pendingRefetchKeys.delete(cacheKey);
        const next = await botvisMobileApi.getThreadContext(environmentId, threadId, projectId);
        setCachedThreadContext(cacheKey, next);
      } while (pendingRefetchKeys.has(cacheKey));
    } catch {
      // Keep last known thread context on transient network or offline errors.
    } finally {
      inFlightByKey.delete(cacheKey);
    }
  })();

  inFlightByKey.set(cacheKey, run);
  return run;
}

export interface UseBotvisThreadContextOptions {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: string | null;
  readonly projectId?: string | null | undefined;
  readonly isWorking?: boolean | undefined;
  readonly syncSignal?: string | undefined;
}

export interface UseBotvisThreadContextResult {
  readonly context: BotThreadContextResponse | null;
  readonly contextVersion: number;
  readonly refresh: () => Promise<void>;
}

export function useBotvisThreadContext(
  options: UseBotvisThreadContextOptions,
): UseBotvisThreadContextResult {
  const {
    enabled,
    environmentId,
    threadId,
    projectId,
    isWorking = false,
    syncSignal = "",
  } = options;
  const refreshVersion = useBotvisRefreshVersion();
  const cacheKey = environmentId && threadId ? makeCacheKey(environmentId, threadId) : null;
  const fetchTriggerKey = enabled ? `${refreshVersion}|${syncSignal}` : null;

  const cachedEntry = useSyncExternalStore(
    subscribeThreadContextCache,
    () => (cacheKey ? (threadContextCache.get(cacheKey) ?? null) : null),
    () => null,
  );

  const refresh = useCallback(async () => {
    if (!environmentId || !threadId) {
      return;
    }
    await fetchThreadContextForKey(environmentId, threadId, projectId);
  }, [environmentId, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch Botvis thread context whenever the active thread, feed activity, or global refresh changes
  useEffect(() => {
    if (fetchTriggerKey === null || !environmentId || !threadId) {
      return;
    }
    void fetchThreadContextForKey(environmentId, threadId, projectId);
  }, [environmentId, fetchTriggerKey, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to foreground resume and active-turn polling so live confirmation cards appear promptly
  useEffect(() => {
    if (!enabled || !environmentId || !threadId || !cacheKey) {
      return;
    }
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeAppActive(() => {
      if (resumeTimer !== null) {
        clearTimeout(resumeTimer);
      }
      // Yield past initial foreground resume frames + WebSocket catch-up before refreshing context.
      resumeTimer = setTimeout(() => {
        resumeTimer = null;
        if (isAppActive()) {
          void fetchThreadContextForKey(environmentId, threadId, projectId);
        }
      }, FOREGROUND_RESUME_FETCH_DELAY_MS);
    });
    const timer = isWorking
      ? setInterval(() => {
          if (isAppActive() && !inFlightByKey.has(cacheKey)) {
            void fetchThreadContextForKey(environmentId, threadId, projectId);
          }
        }, ACTIVE_TURN_POLL_MS)
      : null;
    return () => {
      unsubscribe();
      if (resumeTimer !== null) {
        clearTimeout(resumeTimer);
      }
      if (timer !== null) {
        clearInterval(timer);
      }
    };
  }, [cacheKey, enabled, environmentId, isWorking, projectId, threadId]);

  return {
    context: cachedEntry?.context ?? null,
    contextVersion: cachedEntry?.version ?? 0,
    refresh,
  };
}
