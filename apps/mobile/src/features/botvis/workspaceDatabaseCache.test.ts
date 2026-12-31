import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type * as MobileDatabase from "../../persistence/mobile-database";
import type {
  BotRosterItem,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";
import {
  attachBotvisWorkspaceDatabase,
  loadPersistedBotManagedProjects,
  loadPersistedBotvisProjects,
  loadPersistedBotvisWorkspaceCore,
  notifyBotvisWorkspaceCacheCleared,
  registerBotvisWorkspaceCacheClearListener,
  savePersistedBotManagedProjects,
  savePersistedBotvisProjects,
  savePersistedBotvisWorkspaceCore,
} from "./workspaceDatabaseCache";

function makeMemoryDb() {
  const store = new Map<string, string>();
  const keyOf = (env: EnvironmentId, kind: string, key: string) =>
    `${String(env)}::${kind}::${key}`;
  const service = {
    loadCache: (env: EnvironmentId, kind: MobileDatabase.ClientCacheKind, key: string) =>
      Effect.succeed(Option.fromNullishOr(store.get(keyOf(env, kind, key)))),
    saveCache: (
      env: EnvironmentId,
      kind: MobileDatabase.ClientCacheKind,
      key: string,
      _schemaVersion: number,
      payload: string,
    ) =>
      Effect.sync(() => {
        store.set(keyOf(env, kind, key), payload);
      }),
  } as unknown as MobileDatabase.MobileDatabase["Service"];
  return { service, store };
}

describe("workspaceDatabaseCache", () => {
  afterEach(() => {
    vi.useRealTimers();
    notifyBotvisWorkspaceCacheCleared();
  });

  it("persists and reloads core workspace lists, projects, and bot managed projects with caps", async () => {
    vi.useFakeTimers();
    const { service } = makeMemoryDb();
    attachBotvisWorkspaceDatabase(service);
    const envId = "env-1" as EnvironmentId;

    const bots = [{ id: "site-ops", name: "统一站点运维" }] as unknown as BotRosterItem[];
    const conversations = Array.from({ length: 180 }, (_, idx) => ({
      id: `conv-${idx}`,
      botId: "site-ops",
      title: `Conv ${idx}`,
    })) as unknown as Conversation[];
    const schedules = [{ id: "sched-1", name: "巡检" }] as unknown as Schedule[];
    const occurrences = Array.from({ length: 120 }, (_, idx) => ({
      id: `occ-${idx}`,
      scheduleId: "sched-1",
    })) as unknown as ScheduleOccurrence[];
    const projects = [{ id: "proj-1", name: "botvis" }] as unknown as ProjectInstance[];

    savePersistedBotvisWorkspaceCore(envId, {
      bots,
      conversations,
      schedules,
      occurrences,
      sidebarPreferences: null,
    });
    savePersistedBotvisProjects(envId, projects);
    savePersistedBotManagedProjects(envId, "site-ops", projects);

    await vi.advanceTimersByTimeAsync(700);

    const loadedCore = await loadPersistedBotvisWorkspaceCore(envId);
    expect(loadedCore?.bots).toHaveLength(1);
    expect(loadedCore?.conversations).toHaveLength(150);
    expect(loadedCore?.schedules).toHaveLength(1);
    expect(loadedCore?.occurrences).toHaveLength(100);

    const loadedProjects = await loadPersistedBotvisProjects(envId);
    expect(loadedProjects?.projects).toHaveLength(1);

    const loadedManaged = await loadPersistedBotManagedProjects(envId, "site-ops");
    expect(loadedManaged?.botId).toBe("site-ops");
    expect(loadedManaged?.projects).toHaveLength(1);
  });

  it("cancels pending debounced writes and notifies listeners when cache is cleared", async () => {
    vi.useFakeTimers();
    const { service, store } = makeMemoryDb();
    attachBotvisWorkspaceDatabase(service);
    const envId = "env-clear" as EnvironmentId;
    const onClear = vi.fn();
    const unsubscribe = registerBotvisWorkspaceCacheClearListener(onClear);

    savePersistedBotvisProjects(envId, [
      { id: "p1", name: "demo" },
    ] as unknown as ProjectInstance[]);
    notifyBotvisWorkspaceCacheCleared(envId);
    await vi.advanceTimersByTimeAsync(300);

    expect(onClear).toHaveBeenCalledWith(envId);
    expect(store.size).toBe(0);
    unsubscribe();
  });

  it("defers JSON serialization until the debounce window elapses and coalesces rapid writes", async () => {
    vi.useFakeTimers();
    const { service, store } = makeMemoryDb();
    attachBotvisWorkspaceDatabase(service);
    const envId = "env-defer" as EnvironmentId;
    const stringifySpy = vi.spyOn(JSON, "stringify");

    savePersistedBotvisProjects(envId, [
      { id: "p1", name: "first" },
    ] as unknown as ProjectInstance[]);
    savePersistedBotvisProjects(envId, [
      { id: "p1", name: "second" },
    ] as unknown as ProjectInstance[]);

    // Neither call should synchronously serialize on the hot arrival frame.
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(store.size).toBe(0);

    await vi.advanceTimersByTimeAsync(700);
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    const loaded = await loadPersistedBotvisProjects(envId);
    expect(loaded?.projects[0]?.name).toBe("second");
    stringifySpy.mockRestore();
  });
});
