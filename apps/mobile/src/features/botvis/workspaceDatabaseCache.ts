import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as MobileDatabase from "../../persistence/mobile-database";
import type {
  BotRosterItem,
  BotSidebarPreferences,
  Conversation,
  ProjectInstance,
  Schedule,
  ScheduleOccurrence,
} from "./types";

const CACHE_KIND: MobileDatabase.ClientCacheKind = "botvis-workspace";
const CACHE_SCHEMA_VERSION = 1;
const MAX_CACHED_CONVERSATIONS = 150;
const MAX_CACHED_OCCURRENCES = 100;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 600;
const GLOBAL_CACHE_ENV_ID = "__global__" as EnvironmentId;

export interface PersistedBotvisReadLaterCache {
  readonly schemaVersion: 1;
  readonly savedAt: number;
  readonly doc: unknown;
}

function isReadLaterCacheRecord(raw: unknown): raw is PersistedBotvisReadLaterCache {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Record<string, unknown>;
  return candidate.schemaVersion === 1 && typeof candidate.savedAt === "number";
}

export interface PersistedBotvisWorkspaceCore {
  readonly schemaVersion: 1;
  readonly savedAt: number;
  readonly bots: ReadonlyArray<BotRosterItem>;
  readonly conversations: ReadonlyArray<Conversation>;
  readonly silentConversationIds?: ReadonlyArray<string> | undefined;
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly sidebarPreferences: BotSidebarPreferences | null;
}

export interface PersistedBotvisProjects {
  readonly schemaVersion: 1;
  readonly savedAt: number;
  readonly projects: ReadonlyArray<ProjectInstance>;
}

export interface PersistedBotManagedProjects {
  readonly schemaVersion: 1;
  readonly savedAt: number;
  readonly botId: string;
  readonly projects: ReadonlyArray<ProjectInstance>;
}

let database: MobileDatabase.MobileDatabase["Service"] | undefined;
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingPayloads = new Map<
  string,
  {
    readonly environmentId: EnvironmentId;
    readonly cacheKey: string;
    readonly value: unknown;
  }
>();
const clearListeners = new Set<(environmentId?: EnvironmentId) => void>();
const attachListeners = new Set<() => void>();

export function attachBotvisWorkspaceDatabase(
  service: MobileDatabase.MobileDatabase["Service"],
): void {
  database = service;
  for (const listener of attachListeners) {
    listener();
  }
}

export function registerBotvisWorkspaceDatabaseAttachListener(listener: () => void): () => void {
  attachListeners.add(listener);
  if (database) {
    listener();
  }
  return () => {
    attachListeners.delete(listener);
  };
}

export function registerBotvisWorkspaceCacheClearListener(
  listener: (environmentId?: EnvironmentId) => void,
): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

export function notifyBotvisWorkspaceCacheCleared(environmentId?: EnvironmentId): void {
  for (const [key, timer] of pendingTimers.entries()) {
    if (environmentId === undefined || key.startsWith(`${String(environmentId)}::`)) {
      clearTimeout(timer);
      pendingTimers.delete(key);
      pendingPayloads.delete(key);
    }
  }
  for (const listener of clearListeners) {
    listener(environmentId);
  }
}

async function readRecord<T>(
  environmentId: EnvironmentId,
  cacheKey: string,
  validate: (raw: unknown) => raw is T,
): Promise<T | null> {
  const db = database;
  if (!db) {
    return null;
  }
  try {
    const raw = await Effect.runPromise(db.loadCache(environmentId, CACHE_KIND, cacheKey));
    if (Option.isNone(raw)) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw.value);
    return validate(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function scheduleWrite(environmentId: EnvironmentId, cacheKey: string, value: unknown): void {
  if (!database) {
    return;
  }
  const timerKey = `${String(environmentId)}::${cacheKey}`;
  // Store the raw object and defer JSON.stringify until the debounce timer fires so
  // incoming network snapshots never block the JS thread on the arrival frame, and
  // back-to-back updates (e.g. core snapshot + occurrences) serialize only once.
  pendingPayloads.set(timerKey, { environmentId, cacheKey, value });
  const existing = pendingTimers.get(timerKey);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    pendingTimers.delete(timerKey);
    const queued = pendingPayloads.get(timerKey);
    pendingPayloads.delete(timerKey);
    const db = database;
    if (!queued || !db) {
      return;
    }
    let payload: string;
    try {
      payload = JSON.stringify(queued.value);
    } catch {
      return;
    }
    if (payload.length > MAX_RECORD_BYTES) {
      return;
    }
    void Effect.runPromise(
      db
        .saveCache(queued.environmentId, CACHE_KIND, queued.cacheKey, CACHE_SCHEMA_VERSION, payload)
        .pipe(Effect.ignore),
    );
  }, SAVE_DEBOUNCE_MS);
  pendingTimers.set(timerKey, timer);
}

function isWorkspaceCoreRecord(raw: unknown): raw is PersistedBotvisWorkspaceCore {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return (
    rec.schemaVersion === 1 &&
    typeof rec.savedAt === "number" &&
    Array.isArray(rec.bots) &&
    Array.isArray(rec.conversations) &&
    Array.isArray(rec.schedules) &&
    Array.isArray(rec.occurrences)
  );
}

function isProjectsRecord(raw: unknown): raw is PersistedBotvisProjects {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return rec.schemaVersion === 1 && typeof rec.savedAt === "number" && Array.isArray(rec.projects);
}

function isBotManagedProjectsRecord(raw: unknown): raw is PersistedBotManagedProjects {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return (
    rec.schemaVersion === 1 &&
    typeof rec.savedAt === "number" &&
    typeof rec.botId === "string" &&
    Array.isArray(rec.projects)
  );
}

export function loadPersistedBotvisWorkspaceCore(
  environmentId: EnvironmentId,
): Promise<PersistedBotvisWorkspaceCore | null> {
  return readRecord(environmentId, "workspace-v1", isWorkspaceCoreRecord);
}

export function savePersistedBotvisWorkspaceCore(
  environmentId: EnvironmentId,
  input: {
    readonly bots: ReadonlyArray<BotRosterItem>;
    readonly conversations: ReadonlyArray<Conversation>;
    readonly silentConversationIds?: ReadonlyArray<string> | undefined;
    readonly schedules: ReadonlyArray<Schedule>;
    readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
    readonly sidebarPreferences: BotSidebarPreferences | null;
  },
): void {
  const record: PersistedBotvisWorkspaceCore = {
    schemaVersion: 1,
    savedAt: Date.now(),
    bots: input.bots,
    conversations: input.conversations.slice(0, MAX_CACHED_CONVERSATIONS),
    ...(input.silentConversationIds && input.silentConversationIds.length > 0
      ? { silentConversationIds: input.silentConversationIds.slice(0, 500) }
      : {}),
    schedules: input.schedules,
    occurrences: input.occurrences.slice(0, MAX_CACHED_OCCURRENCES),
    sidebarPreferences: input.sidebarPreferences,
  };
  scheduleWrite(environmentId, "workspace-v1", record);
}

export function loadPersistedBotvisProjects(
  environmentId: EnvironmentId,
): Promise<PersistedBotvisProjects | null> {
  return readRecord(environmentId, "projects-v1", isProjectsRecord);
}

export function savePersistedBotvisProjects(
  environmentId: EnvironmentId,
  projects: ReadonlyArray<ProjectInstance>,
): void {
  const record: PersistedBotvisProjects = {
    schemaVersion: 1,
    savedAt: Date.now(),
    projects,
  };
  scheduleWrite(environmentId, "projects-v1", record);
}

export function loadPersistedBotManagedProjects(
  environmentId: EnvironmentId,
  botId: string,
): Promise<PersistedBotManagedProjects | null> {
  return readRecord(environmentId, `bot-projects:${botId}`, isBotManagedProjectsRecord);
}

export function savePersistedBotManagedProjects(
  environmentId: EnvironmentId,
  botId: string,
  projects: ReadonlyArray<ProjectInstance>,
): void {
  const record: PersistedBotManagedProjects = {
    schemaVersion: 1,
    savedAt: Date.now(),
    botId,
    projects,
  };
  scheduleWrite(environmentId, `bot-projects:${botId}`, record);
}

export function loadPersistedBotvisReadLater(): Promise<PersistedBotvisReadLaterCache | null> {
  return readRecord(GLOBAL_CACHE_ENV_ID, "read-later-v1", isReadLaterCacheRecord);
}

export function savePersistedBotvisReadLater(doc: unknown): void {
  const record: PersistedBotvisReadLaterCache = {
    schemaVersion: 1,
    savedAt: Date.now(),
    doc,
  };
  scheduleWrite(GLOBAL_CACHE_ENV_ID, "read-later-v1", record);
}
