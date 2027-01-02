import { useCallback, useSyncExternalStore } from "react";
import type { Schedule, ScheduleOccurrence } from "@botvis/contracts";
import type { EnvironmentId } from "@t3tools/contracts";

import {
  TASKS_SIDEBAR_READ_STATE_STORAGE_KEY,
  type TaskRunLocalReadOverride,
} from "./BotvisTasksSidebarSection.logic.ts";

export interface BotvisSchedulesSnapshot {
  readonly environmentId: EnvironmentId | null;
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly loaded: boolean;
}

const EMPTY_SCHEDULES_SNAPSHOT: BotvisSchedulesSnapshot = {
  environmentId: null,
  schedules: [],
  occurrences: [],
  loaded: false,
};

const readStateListeners = new Set<() => void>();
const schedulesListeners = new Set<() => void>();

function readStoredRunReadState(): Readonly<Record<string, TaskRunLocalReadOverride>> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TASKS_SIDEBAR_READ_STATE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const next: Record<string, TaskRunLocalReadOverride> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const record = value as Record<string, unknown>;
      if (record.mode === "read" && typeof record.readAt === "string") {
        next[key] = { mode: "read", readAt: record.readAt };
      } else if (record.mode === "unread" && typeof record.targetActivityAt === "string") {
        next[key] = {
          mode: "unread",
          targetActivityAt: record.targetActivityAt,
          ...(typeof record.markedAt === "string" ? { markedAt: record.markedAt } : {}),
        };
      }
    }
    return next;
  } catch {
    return {};
  }
}

const MAX_STORED_RUN_READ_ENTRIES = 1000;

function writeStoredRunReadState(state: Readonly<Record<string, TaskRunLocalReadOverride>>): void {
  if (typeof window === "undefined") return;
  try {
    // Keep storage bounded to the most recent entries.
    const entries = Object.entries(state);
    const trimmed =
      entries.length > MAX_STORED_RUN_READ_ENTRIES
        ? Object.fromEntries(entries.slice(-MAX_STORED_RUN_READ_ENTRIES))
        : state;
    window.localStorage.setItem(TASKS_SIDEBAR_READ_STATE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage write failures.
  }
}

let currentReadState: Readonly<Record<string, TaskRunLocalReadOverride>> = readStoredRunReadState();
let currentSchedulesSnapshot: BotvisSchedulesSnapshot = EMPTY_SCHEDULES_SNAPSHOT;

function emitReadState(): void {
  for (const listener of readStateListeners) {
    listener();
  }
}

function emitSchedules(): void {
  for (const listener of schedulesListeners) {
    listener();
  }
}

export function getTaskRunReadState(): Readonly<Record<string, TaskRunLocalReadOverride>> {
  return currentReadState;
}

export function setTaskRunReadOverride(runKey: string, override: TaskRunLocalReadOverride): void {
  const next: Record<string, TaskRunLocalReadOverride> = { ...currentReadState };
  delete next[runKey];
  next[runKey] = override;
  currentReadState = next;
  writeStoredRunReadState(currentReadState);
  emitReadState();
}

export function setTaskRunReadOverrides(
  updates: Readonly<Record<string, TaskRunLocalReadOverride>>,
): void {
  const entries = Object.entries(updates);
  if (entries.length === 0) return;
  const next: Record<string, TaskRunLocalReadOverride> = { ...currentReadState };
  for (const [runKey] of entries) {
    delete next[runKey];
  }
  for (const [runKey, override] of entries) {
    next[runKey] = override;
  }
  currentReadState = next;
  writeStoredRunReadState(currentReadState);
  emitReadState();
}

export function restoreTaskRunReadOverrides(
  previous: Readonly<Record<string, TaskRunLocalReadOverride | undefined>>,
): void {
  const entries = Object.entries(previous);
  if (entries.length === 0) return;
  const next: Record<string, TaskRunLocalReadOverride> = { ...currentReadState };
  let changed = false;
  for (const [runKey, override] of entries) {
    if (override === undefined) {
      if (runKey in next) {
        delete next[runKey];
        changed = true;
      }
    } else {
      delete next[runKey];
      next[runKey] = override;
      changed = true;
    }
  }
  if (!changed) return;
  currentReadState = next;
  writeStoredRunReadState(currentReadState);
  emitReadState();
}

export function deleteTaskRunReadOverride(runKey: string): void {
  if (!(runKey in currentReadState)) return;
  const next = { ...currentReadState };
  delete next[runKey];
  currentReadState = next;
  writeStoredRunReadState(currentReadState);
  emitReadState();
}

let clearTaskRunAlertsHandler: (() => number) | null = null;

export function registerClearTaskRunAlertsHandler(handler: () => number): () => void {
  clearTaskRunAlertsHandler = handler;
  return () => {
    if (clearTaskRunAlertsHandler === handler) {
      clearTaskRunAlertsHandler = null;
    }
  };
}

export function invokeClearTaskRunAlerts(): number {
  return clearTaskRunAlertsHandler ? clearTaskRunAlertsHandler() : 0;
}

export function subscribeTaskRunReadState(listener: () => void): () => void {
  readStateListeners.add(listener);
  return () => {
    readStateListeners.delete(listener);
  };
}

export function useTaskRunReadState(): Readonly<Record<string, TaskRunLocalReadOverride>> {
  return useSyncExternalStore(subscribeTaskRunReadState, getTaskRunReadState, () => ({}));
}

export function getBotvisSchedulesSnapshot(
  environmentId?: EnvironmentId | null,
): BotvisSchedulesSnapshot {
  if (environmentId !== undefined && currentSchedulesSnapshot.environmentId !== environmentId) {
    return EMPTY_SCHEDULES_SNAPSHOT;
  }
  return currentSchedulesSnapshot;
}

export function setBotvisSchedulesSnapshot(next: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
}): void {
  currentSchedulesSnapshot = {
    environmentId: next.environmentId ?? null,
    schedules: next.schedules,
    occurrences: next.occurrences,
    loaded: true,
  };
  emitSchedules();
}

export function resetBotvisSchedulesSnapshot(nextEnvironmentId: EnvironmentId | null = null): void {
  if (
    currentSchedulesSnapshot.environmentId === nextEnvironmentId &&
    currentSchedulesSnapshot.schedules.length === 0 &&
    currentSchedulesSnapshot.occurrences.length === 0 &&
    !currentSchedulesSnapshot.loaded
  ) {
    return;
  }
  currentSchedulesSnapshot = {
    environmentId: nextEnvironmentId,
    schedules: [],
    occurrences: [],
    loaded: false,
  };
  emitSchedules();
}

export function upsertBotvisScheduleOccurrence(occurrence: ScheduleOccurrence): void {
  const idx = currentSchedulesSnapshot.occurrences.findIndex((occ) => occ.id === occurrence.id);
  if (idx >= 0) {
    const existing = currentSchedulesSnapshot.occurrences[idx];
    if (
      existing &&
      existing.status === occurrence.status &&
      existing.startedAt === occurrence.startedAt &&
      existing.completedAt === occurrence.completedAt &&
      existing.error === occurrence.error &&
      existing.rootTaskId === occurrence.rootTaskId
    ) {
      return;
    }
  }
  const nextOccurrences =
    idx >= 0
      ? currentSchedulesSnapshot.occurrences.map((occ, i) => (i === idx ? occurrence : occ))
      : [occurrence, ...currentSchedulesSnapshot.occurrences];
  currentSchedulesSnapshot = {
    ...currentSchedulesSnapshot,
    occurrences: nextOccurrences,
  };
  emitSchedules();
}

export function removeBotvisScheduleOccurrence(occurrenceId: string): void {
  const nextOccurrences = currentSchedulesSnapshot.occurrences.filter(
    (occ) => occ.id !== occurrenceId,
  );
  if (nextOccurrences.length === currentSchedulesSnapshot.occurrences.length) return;
  currentSchedulesSnapshot = {
    ...currentSchedulesSnapshot,
    occurrences: nextOccurrences,
  };
  emitSchedules();
}

function subscribeSchedules(listener: () => void): () => void {
  schedulesListeners.add(listener);
  return () => {
    schedulesListeners.delete(listener);
  };
}

export function useBotvisSchedulesSnapshot(
  environmentId?: EnvironmentId | null,
): BotvisSchedulesSnapshot {
  const getSnapshot = useCallback(() => getBotvisSchedulesSnapshot(environmentId), [environmentId]);
  return useSyncExternalStore(subscribeSchedules, getSnapshot, () => EMPTY_SCHEDULES_SNAPSHOT);
}
