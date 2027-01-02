import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  BotvisAccountState,
  CloudBotStoreListing,
  DeveloperAppOverviewItem,
  DeveloperAppWorkspaceStatus,
  LocalBotStoreLink,
  SandboxEnvironmentInstance,
} from "@botvis/contracts";
import {
  buildDeveloperSidebarTree,
  canAccessDeveloperCenter,
  type DeveloperSidebarTree,
} from "@t3tools/client-runtime/developer-center";

import type { BotRosterItem } from "../api.ts";
import { useBotvisApi, useBotvisRefreshEffect } from "../context/BotvisContext.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    developerListingId?: string;
  }
}

interface DeveloperDirectoryRawSnapshot {
  readonly accountState: BotvisAccountState | null;
  readonly overviewApps: ReadonlyArray<DeveloperAppOverviewItem>;
  readonly ownedListings: ReadonlyArray<CloudBotStoreListing>;
  readonly localStoreLinks: ReadonlyArray<LocalBotStoreLink>;
  readonly workspaces: ReadonlyArray<DeveloperAppWorkspaceStatus>;
  readonly sandboxes: ReadonlyArray<SandboxEnvironmentInstance>;
  readonly loaded: boolean;
  readonly refreshing: boolean;
}

const EMPTY_SNAPSHOT: DeveloperDirectoryRawSnapshot = {
  accountState: null,
  overviewApps: [],
  ownedListings: [],
  localStoreLinks: [],
  workspaces: [],
  sandboxes: [],
  loaded: false,
  refreshing: false,
};

interface DirectoryStoreEntry {
  snapshot: DeveloperDirectoryRawSnapshot;
  listeners: Set<() => void>;
  inFlight: Promise<void> | null;
  lastFetchedAt: number;
}

const storeByApi = new WeakMap<object, DirectoryStoreEntry>();

function getOrCreateEntry(api: object): DirectoryStoreEntry {
  let entry = storeByApi.get(api);
  if (!entry) {
    entry = {
      snapshot: EMPTY_SNAPSHOT,
      listeners: new Set(),
      inFlight: null,
      lastFetchedAt: 0,
    };
    storeByApi.set(api, entry);
  }
  return entry;
}

function emit(entry: DirectoryStoreEntry) {
  for (const listener of entry.listeners) {
    listener();
  }
}

async function fetchDeveloperDirectory(
  api: ReturnType<typeof useBotvisApi>,
  entry: DirectoryStoreEntry,
  force = false,
): Promise<void> {
  if (entry.inFlight) {
    return entry.inFlight;
  }
  const now = Date.now();
  if (!force && entry.snapshot.loaded && now - entry.lastFetchedAt < 4_000) {
    return;
  }

  entry.snapshot = { ...entry.snapshot, refreshing: true };
  emit(entry);

  const task = (async () => {
    try {
      const accountState =
        typeof api.getAccountState === "function"
          ? await api.getAccountState().catch(() => null)
          : null;

      if (!accountState?.connected) {
        entry.snapshot = {
          accountState,
          overviewApps: [],
          ownedListings: [],
          localStoreLinks: [],
          workspaces: [],
          sandboxes: [],
          loaded: true,
          refreshing: false,
        };
        entry.lastFetchedAt = Date.now();
        emit(entry);
        return;
      }

      const roleEligible = canAccessDeveloperCenter(accountState, [], []);
      let localStoreLinks: ReadonlyArray<LocalBotStoreLink> = [];
      let ownedListings: ReadonlyArray<CloudBotStoreListing> = [];

      // Check store links / owned listings either when role is already developer/admin
      // or as a lightweight check for users who have published apps.
      const storeListingRes =
        typeof api.listCloudBotStoreListings === "function"
          ? await api.listCloudBotStoreListings({ limit: 100 }).catch(() => null)
          : null;
      if (storeListingRes) {
        localStoreLinks = storeListingRes.localLinks ?? [];
        ownedListings = (storeListingRes.items ?? []).filter((item) => item.isOwner === true);
      }

      const hasAccess =
        roleEligible || canAccessDeveloperCenter(accountState, localStoreLinks, ownedListings);

      if (!hasAccess) {
        entry.snapshot = {
          accountState,
          overviewApps: [],
          ownedListings: [],
          localStoreLinks,
          workspaces: [],
          sandboxes: [],
          loaded: true,
          refreshing: false,
        };
        entry.lastFetchedAt = Date.now();
        emit(entry);
        return;
      }

      const [overviewRes, workspacesRes, sandboxesRes] = await Promise.allSettled([
        typeof api.getDeveloperOverview === "function"
          ? api.getDeveloperOverview("30d")
          : Promise.resolve(null),
        typeof api.listDeveloperWorkspaces === "function"
          ? api.listDeveloperWorkspaces()
          : Promise.resolve([]),
        typeof api.listDeveloperSandboxes === "function"
          ? api.listDeveloperSandboxes()
          : Promise.resolve([]),
      ]);

      const overviewApps =
        overviewRes.status === "fulfilled" && overviewRes.value ? overviewRes.value.apps : [];
      const workspaces = workspacesRes.status === "fulfilled" ? workspacesRes.value : [];
      const sandboxes = sandboxesRes.status === "fulfilled" ? sandboxesRes.value : [];

      entry.snapshot = {
        accountState,
        overviewApps,
        ownedListings,
        localStoreLinks,
        workspaces,
        sandboxes,
        loaded: true,
        refreshing: false,
      };
      entry.lastFetchedAt = Date.now();
      emit(entry);
    } catch {
      entry.snapshot = {
        ...entry.snapshot,
        loaded: true,
        refreshing: false,
      };
      emit(entry);
    } finally {
      entry.inFlight = null;
    }
  })();

  entry.inFlight = task;
  return task;
}

export function useDeveloperAppsDirectory(bots: ReadonlyArray<BotRosterItem>): {
  readonly tree: DeveloperSidebarTree<BotRosterItem, SandboxEnvironmentInstance>;
  readonly accountState: BotvisAccountState | null;
  readonly workspaces: ReadonlyArray<DeveloperAppWorkspaceStatus>;
  readonly sandboxes: ReadonlyArray<SandboxEnvironmentInstance>;
  readonly loaded: boolean;
  readonly refreshing: boolean;
  readonly refresh: () => Promise<void>;
} {
  const api = useBotvisApi();
  const entry = getOrCreateEntry(api);

  const subscribe = useCallback(
    (listener: () => void) => {
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    [entry],
  );

  const snapshot = useSyncExternalStore(
    subscribe,
    () => entry.snapshot,
    () => EMPTY_SNAPSHOT,
  );

  const refresh = useCallback(() => fetchDeveloperDirectory(api, entry, true), [api, entry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates shared developer directory cache from host API on mount
  useEffect(() => {
    void fetchDeveloperDirectory(api, entry, false);
  }, [api, entry]);

  useBotvisRefreshEffect(
    useCallback(() => {
      void fetchDeveloperDirectory(api, entry, true);
    }, [api, entry]),
    undefined,
    {
      eventTypes: ["bot.updated", "bot.created", "bot.deleted"],
    },
  );

  const tree = useMemo(
    () =>
      buildDeveloperSidebarTree<BotRosterItem, SandboxEnvironmentInstance>({
        accountState: snapshot.accountState,
        overviewApps: snapshot.overviewApps,
        ownedListings: snapshot.ownedListings,
        workspaces: snapshot.workspaces,
        sandboxes: snapshot.sandboxes,
        localStoreLinks: snapshot.localStoreLinks,
        bots,
      }),
    [bots, snapshot],
  );

  return {
    tree,
    accountState: snapshot.accountState,
    workspaces: snapshot.workspaces,
    sandboxes: snapshot.sandboxes,
    loaded: snapshot.loaded,
    refreshing: snapshot.refreshing,
    refresh,
  };
}
