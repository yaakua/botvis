import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

type FleetLocateListener = (batchId: string) => void;

const listenersByThreadKey = new Map<string, Set<FleetLocateListener>>();

export function requestLocateFleetBatch(threadRef: ScopedThreadRef, batchId: string): void {
  const listeners = listenersByThreadKey.get(scopedThreadKey(threadRef));
  if (!listeners) return;
  for (const listener of listeners) {
    listener(batchId);
  }
}

export function subscribeLocateFleetBatch(
  threadRef: ScopedThreadRef | null | undefined,
  listener: FleetLocateListener,
): () => void {
  if (!threadRef) return () => {};
  const key = scopedThreadKey(threadRef);
  let listeners = listenersByThreadKey.get(key);
  if (!listeners) {
    listeners = new Set();
    listenersByThreadKey.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = listenersByThreadKey.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByThreadKey.delete(key);
    }
  };
}

interface FleetLocateItemLike {
  readonly type: string;
  readonly subagentId?: string | undefined;
}

interface FleetLocateProjectedItemLike {
  readonly item: FleetLocateItemLike;
}

export type FleetLocateTimelineRowLike =
  | {
      readonly kind: "event";
      readonly projectedItem: FleetLocateProjectedItemLike;
      readonly subagents?: ReadonlyArray<FleetLocateProjectedItemLike> | undefined;
    }
  | {
      readonly kind: string;
    };

export interface FleetLocateSubagentLike {
  readonly id: string;
  readonly swarm?: { readonly id: string } | undefined;
}

export function findFleetBatchTimelineRowIndex(
  rows: ReadonlyArray<FleetLocateTimelineRowLike>,
  subagents: ReadonlyArray<FleetLocateSubagentLike>,
  batchId: string,
): number {
  const matchingSubagentIds = new Set(
    subagents.filter((agent) => agent.swarm?.id === batchId).map((agent) => agent.id),
  );
  if (matchingSubagentIds.size === 0) return -1;

  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!row || row.kind !== "event" || !("projectedItem" in row)) continue;
    const primary = row.projectedItem.item;
    if (
      primary.type === "subagent" &&
      primary.subagentId !== undefined &&
      matchingSubagentIds.has(primary.subagentId)
    ) {
      return index;
    }
    if (
      row.subagents?.some(
        (entry) =>
          entry.item.type === "subagent" &&
          entry.item.subagentId !== undefined &&
          matchingSubagentIds.has(entry.item.subagentId),
      )
    ) {
      return index;
    }
  }
  return -1;
}
