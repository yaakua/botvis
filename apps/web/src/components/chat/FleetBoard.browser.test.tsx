import { EnvironmentId, ThreadId, type OrchestrationV2Subagent } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { FleetBoard } from "./FleetBoard";
import { swarmBatches } from "./fleet";

it("keeps expanded assignments open through a live update in a narrow board", async () => {
  const board = (complete: boolean) => {
    const tasks = ["Web", "API"].map(
      (title, index) =>
        ({
          id: title,
          title,
          prompt: "Inspect " + title,
          result: complete ? "Checked " + title + "\nSWARM_OK" : null,
          status: complete ? "completed" : "running",
          childThreadId: null,
          swarm: {
            id: "wave",
            index,
            count: 2,
            goal: "Review changes",
            role: "research",
            projectName: "demo",
            branch: "",
          },
        }) as OrchestrationV2Subagent,
    );
    return (
      <div style={{ width: 280 }}>
        <FleetBoard environmentId={EnvironmentId.make("local")} batches={swarmBatches(tasks)} />
      </div>
    );
  };
  await using screen = await render(board(false));
  await expect.element(screen.getByText("Inspect Web")).toBeVisible();
  await screen.rerender(board(true));
  await expect.element(screen.getByText("Checked Web")).toBeVisible();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Done");
  const panel = screen.container.querySelector("section")!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});

it("shows queued slots, nested L2 sub-batches, and triggers retry on failed tasks", async () => {
  const onRetryTasks = vi.fn();
  const l1ThreadId = ThreadId.make("thread-l1-0");
  const parentTasks: OrchestrationV2Subagent[] = [
    {
      id: "l1-0",
      title: "Shard A",
      prompt: "Audit shard A",
      result: "ok\nSWARM_OK",
      status: "completed",
      childThreadId: l1ThreadId,
      swarm: {
        id: "wave-big",
        index: 0,
        count: 4,
        goal: "Batch audit",
        role: "research",
        projectName: "pah",
        branch: "",
        maxConcurrency: 2,
        depth: 1,
      },
    } as OrchestrationV2Subagent,
    {
      id: "l1-1",
      title: "Shard B",
      prompt: "Audit shard B",
      result: "429 rate limit",
      status: "failed",
      childThreadId: null,
      swarm: {
        id: "wave-big",
        index: 1,
        count: 4,
        goal: "Batch audit",
        role: "research",
        projectName: "pah",
        branch: "",
        maxConcurrency: 2,
        depth: 1,
        attempt: 1,
      },
    } as OrchestrationV2Subagent,
  ];
  const l2Tasks: OrchestrationV2Subagent[] = [
    {
      id: "l2-0",
      title: "Sub-batch A1",
      prompt: "Check A1",
      result: "SWARM_OK",
      status: "completed",
      childThreadId: null,
      swarm: {
        id: "wave-l2",
        index: 0,
        count: 2,
        goal: "Fan out A",
        role: "research",
        projectName: "pah",
        branch: "",
        depth: 2,
        parentSwarmId: "wave-big",
      },
    } as OrchestrationV2Subagent,
    {
      id: "l2-1",
      title: "Sub-batch A2",
      prompt: "Check A2",
      result: "SWARM_OK",
      status: "completed",
      childThreadId: null,
      swarm: {
        id: "wave-l2",
        index: 1,
        count: 2,
        goal: "Fan out A",
        role: "research",
        projectName: "pah",
        branch: "",
        depth: 2,
        parentSwarmId: "wave-big",
      },
    } as OrchestrationV2Subagent,
  ];

  const onLocateBatch = vi.fn();
  const childMap = new Map([[l1ThreadId, swarmBatches(l2Tasks)]]);
  await using screen = await render(
    <div style={{ width: 280 }}>
      <FleetBoard
        environmentId={EnvironmentId.make("local")}
        batches={swarmBatches(parentTasks)}
        childBatchesByThreadId={childMap}
        onRetryTasks={onRetryTasks}
        onLocateBatch={onLocateBatch}
      />
    </div>,
  );

  await expect.element(screen.getByText("2 more tasks queued")).toBeVisible();
  await expect.element(screen.getByText("L2 · 2")).toBeVisible();
  await screen.getByRole("button", { name: "Locate in chat" }).click();
  expect(onLocateBatch).toHaveBeenCalledWith("wave-big");
  await screen.getByText("Shard A", { exact: true }).click();
  await expect.element(screen.getByText("Sub-batch A1")).toBeVisible();
  await screen.getByRole("button", { name: "Retry failed" }).click();
  expect(onRetryTasks).toHaveBeenCalledWith("wave-big", [1]);
  const panel = screen.container.querySelector("section")!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});
