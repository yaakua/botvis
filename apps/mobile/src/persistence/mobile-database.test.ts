import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

const openDatabaseAsync = vi.hoisted(() => vi.fn());

vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));

import * as MobileDatabase from "./mobile-database";

describe("offline pull request cache", () => {
  const environmentId = "cached-environment" as import("@t3tools/contracts").EnvironmentId;
  const otherEnvironment = "other-environment" as import("@t3tools/contracts").EnvironmentId;

  async function sqliteDatabase() {
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("PRAGMA user_version = 1");
    const database = {
      execAsync: async (sql: string) => {
        sqlite.exec(sql);
      },
      runAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).run(...args),
      getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).get(...args),
      getAllAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).all(...args),
      withExclusiveTransactionAsync: async (run: (transaction: unknown) => Promise<void>) => {
        await run(database);
      },
      closeAsync: async () => {
        sqlite.close();
      },
    };
    openDatabaseAsync.mockResolvedValueOnce(database);
    return sqlite;
  }

  it.effect("restores saved records and clears them with the environment", () =>
    Effect.gen(function* () {
      yield* Effect.promise(sqliteDatabase);
      const database = yield* MobileDatabase.make;
      yield* database.saveCache(environmentId, "pull-request", "v1:list", 1, '{"entries":[]}');
      yield* database.saveCache(otherEnvironment, "pull-request", "v1:list", 1, "other");
      expect(yield* database.loadCache(environmentId, "pull-request", "v1:list")).toEqual(
        Option.some('{"entries":[]}'),
      );
      yield* database.clearEnvironmentCache(environmentId);
      expect((yield* database.loadCache(environmentId, "pull-request", "v1:list"))._tag).toBe(
        "None",
      );
      expect((yield* database.loadCache(otherEnvironment, "pull-request", "v1:list"))._tag).toBe(
        "Some",
      );
    }),
  );

  it.effect("bounds thread, vcs-refs, and project-favicon caches by LRU count and clears all", () =>
    Effect.gen(function* () {
      const sqlite = yield* Effect.promise(sqliteDatabase);
      const database = yield* MobileDatabase.make;
      const baseTime = 1_000;
      yield* TestClock.setTime(baseTime + 10_000);
      const insert = sqlite.prepare(
        `INSERT INTO client_cache (environment_id, kind, cache_key, schema_version, payload, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
      );

      for (let i = 0; i < 65; i += 1) {
        insert.run(environmentId, "thread", `t-${i}`, "{}", baseTime + i);
      }
      yield* database.saveCache(environmentId, "thread", "t-newest", 1, "{}");
      const threadCount = sqlite
        .prepare("SELECT COUNT(*) AS c FROM client_cache WHERE environment_id = ? AND kind = ?")
        .get(environmentId, "thread") as { c: number };
      expect(threadCount.c).toBe(64);
      expect((yield* database.loadCache(environmentId, "thread", "t-0"))._tag).toBe("None");
      expect((yield* database.loadCache(environmentId, "thread", "t-newest"))._tag).toBe("Some");

      for (let i = 0; i < 65; i += 1) {
        insert.run(environmentId, "vcs-refs", `v-${i}`, "{}", baseTime + i);
      }
      yield* database.saveCache(environmentId, "vcs-refs", "v-newest", 1, "{}");
      const vcsCount = sqlite
        .prepare("SELECT COUNT(*) AS c FROM client_cache WHERE environment_id = ? AND kind = ?")
        .get(environmentId, "vcs-refs") as { c: number };
      expect(vcsCount.c).toBe(64);

      for (let i = 0; i < 129; i += 1) {
        insert.run(environmentId, "project-favicon", `f-${i}`, "{}", baseTime + i);
      }
      yield* database.saveCache(environmentId, "project-favicon", "f-newest", 1, "{}");
      const faviconCount = sqlite
        .prepare("SELECT COUNT(*) AS c FROM client_cache WHERE environment_id = ? AND kind = ?")
        .get(environmentId, "project-favicon") as { c: number };
      expect(faviconCount.c).toBe(128);

      yield* database.clearAllCaches;
      const total = sqlite.prepare("SELECT COUNT(*) AS c FROM client_cache").get() as { c: number };
      expect(total.c).toBe(0);
    }),
  );
});
