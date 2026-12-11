import { useSyncExternalStore } from "react";
import type { Schedule, ScheduleOccurrence } from "@botvis/contracts";

import {
  TASKS_SIDEBAR_READ_STATE_STORAGE_KEY,
  type TaskRunLocalReadOverride,
} from "./BotvisTasksSidebarSection.logic.ts";

export interface BotvisSchedulesSnapshot {
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
  readonly loaded: boolean;
}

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

function writeStoredRunReadState(state: Readonly<Record<string, TaskRunLocalReadOverride>>): void {
  if (typeof window === "undefined") return;
  try {
    // Keep storage bounded to the most recent 500 entries.
    const entries = Object.entries(state);
    const trimmed = entries.length > 500 ? Object.fromEntries(entries.slice(-500)) : state;
    window.localStorage.setItem(TASKS_SIDEBAR_READ_STATE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage write failures.
  }
}

let currentReadState: Readonly<Record<string, TaskRunLocalReadOverride>> = readStoredRunReadState();
let currentSchedulesSnapshot: BotvisSchedulesSnapshot = {
  schedules: [],
  occurrences: [],
  loaded: false,
};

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
  currentReadState = {
    ...currentReadState,
    [runKey]: override,
  };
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

function subscribeReadState(listener: () => void): () => void {
  readStateListeners.add(listener);
  return () => {
    readStateListeners.delete(listener);
  };
}

export function useTaskRunReadState(): Readonly<Record<string, TaskRunLocalReadOverride>> {
  return useSyncExternalStore(subscribeReadState, getTaskRunReadState, () => ({}));
}

export function getBotvisSchedulesSnapshot(): BotvisSchedulesSnapshot {
  return currentSchedulesSnapshot;
}

export function setBotvisSchedulesSnapshot(next: {
  readonly schedules: ReadonlyArray<Schedule>;
  readonly occurrences: ReadonlyArray<ScheduleOccurrence>;
}): void {
  currentSchedulesSnapshot = {
    schedules: next.schedules,
    occurrences: next.occurrences,
    loaded: true,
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

export function useBotvisSchedulesSnapshot(): BotvisSchedulesSnapshot {
  return useSyncExternalStore(subscribeSchedules, getBotvisSchedulesSnapshot, () => ({
    schedules: [],
    occurrences: [],
    loaded: false,
  }));
}
