import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  findFleetBatchTimelineRowIndex,
  requestLocateFleetBatch,
  subscribeLocateFleetBatch,
  type FleetLocateSubagentLike,
  type FleetLocateTimelineRowLike,
} from "./fleetLocate";

describe("fleetLocate", () => {
  it("notifies only subscribers for the targeted thread", () => {
    const threadA = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t-a") };
    const threadB = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t-b") };
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = subscribeLocateFleetBatch(threadA, listenerA);
    const unsubB = subscribeLocateFleetBatch(threadB, listenerB);

    requestLocateFleetBatch(threadA, "batch-1");
    expect(listenerA).toHaveBeenCalledWith("batch-1");
    expect(listenerB).not.toHaveBeenCalled();

    unsubA();
    unsubB();
    requestLocateFleetBatch(threadA, "batch-2");
    expect(listenerA).toHaveBeenCalledTimes(1);
  });

  it("finds the latest timeline row matching a Fleet batch", () => {
    const subagents: ReadonlyArray<FleetLocateSubagentLike> = [
      { id: NodeId.make("sub-1"), swarm: { id: "batch-a" } },
      { id: NodeId.make("sub-2"), swarm: { id: "batch-a" } },
    ];

    const rows: ReadonlyArray<FleetLocateTimelineRowLike> = [
      {
        kind: "event",
        projectedItem: { item: { type: "subagent", subagentId: NodeId.make("sub-other") } },
      },
      {
        kind: "event",
        projectedItem: { item: { type: "subagent", subagentId: NodeId.make("sub-1") } },
      },
      {
        kind: "event",
        projectedItem: { item: { type: "subagent", subagentId: NodeId.make("sub-other") } },
        subagents: [{ item: { type: "subagent", subagentId: NodeId.make("sub-2") } }],
      },
    ];

    expect(findFleetBatchTimelineRowIndex(rows, subagents, "batch-a")).toBe(2);
    expect(findFleetBatchTimelineRowIndex(rows, subagents, "missing")).toBe(-1);
  });
});
