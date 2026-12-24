import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { requestLocateFleetBatch } from "./fleetLocate";
import { ParallelSubagentRunCard } from "./ParallelSubagentRunCard";
import type { ParallelBranchModel } from "./ParallelSubagentRunCard.logic";

const T0 = DateTime.makeUnsafe("2026-12-23T12:00:00.000Z");
const T1 = DateTime.makeUnsafe("2026-12-23T12:00:05.000Z");

function makeBranches(): ReadonlyArray<ParallelBranchModel> {
  return [
    {
      id: "branch-1",
      subagentId: NodeId.make("sub-1"),
      threadId: ThreadId.make("parent-1"),
      childThreadId: ThreadId.make("child-1"),
      providerInstanceId: ProviderInstanceId.make("claude-default"),
      driver: ProviderDriverKind.make("claudeAgent"),
      title: "Compare motor torque on climbs",
      prompt: "Benchmark top mid-drive commuter e-bikes under $2,000 for 15 km hilly routes.",
      modelLabel: "claude-sonnet-4-6",
      status: "completed",
      startedAt: T0,
      completedAt: T1,
      result:
        "3 bikes over 80 Nm\nDetailed table: Vela Trail (85 Nm), Ridge Pro (82 Nm), Summit E (80 Nm).",
      toolCallCount: 4,
      totalTokens: 5400,
      recentSteps: [
        {
          id: "s1",
          kind: "search",
          label: "Searching mid-drive torque tests",
          status: "completed",
        },
        {
          id: "s2",
          kind: "read",
          label: "Reading 6 reviews",
          status: "completed",
        },
      ],
    },
    {
      id: "branch-2",
      subagentId: NodeId.make("sub-2"),
      threadId: ThreadId.make("parent-1"),
      childThreadId: ThreadId.make("child-2"),
      providerInstanceId: ProviderInstanceId.make("claude-default"),
      driver: ProviderDriverKind.make("claudeAgent"),
      title: "Check real-world battery range",
      status: "running",
      startedAt: T0,
      completedAt: null,
      result: null,
      toolCallCount: 3,
      totalTokens: 4200,
      recentSteps: [
        {
          id: "s3",
          kind: "search",
          label: "Searching owner range reports",
          status: "completed",
        },
        {
          id: "s4",
          kind: "retry",
          label: "Rate limited, retrying",
          status: "retrying",
        },
      ],
    },
  ];
}

describe("ParallelSubagentRunCard", () => {
  it("auto-collapses completed branch to outcome, auto-expands active branch, and toggles steps on click", async () => {
    const onStopAll = vi.fn();
    const onOpenThread = vi.fn();

    await using screen = await render(
      <ParallelSubagentRunCard
        branches={makeBranches()}
        canStop
        onStopAll={onStopAll}
        onOpenThread={onOpenThread}
      />,
      // Standalone card has no route navigation; open-thread is handled via callback.
      { router: false },
    );

    await expect.element(screen.getByText("1 working")).toBeVisible();
    await expect.element(screen.getByText("3 bikes over 80 Nm")).toBeVisible();
    await expect.element(screen.getByText("Rate limited, retrying")).toBeVisible();
    await expect
      .element(screen.getByText("Searching mid-drive torque tests"))
      .not.toBeInTheDocument();

    // Expand historical steps for the completed branch
    await userEvent.click(
      screen.getByRole("button", { name: "Show steps for Compare motor torque on climbs" }),
    );
    await expect.element(screen.getByText("Searching mid-drive torque tests")).toBeVisible();

    // Open in-place detail dialog and verify full prompt + untruncated output
    await userEvent.click(
      screen.getByRole("button", { name: "View details for Compare motor torque on climbs" }),
    );
    const dialog = page.getByRole("dialog");
    await expect
      .element(
        dialog.getByText(
          "Benchmark top mid-drive commuter e-bikes under $2,000 for 15 km hilly routes.",
        ),
      )
      .toBeVisible();
    await expect.element(dialog.getByText(/Detailed table: Vela Trail \(85 Nm\)/)).toBeVisible();

    // Open interactive child thread directly from the detail dialog
    await userEvent.click(dialog.getByRole("button", { name: "Open chat" }));
    expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("child-1"), undefined);

    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStopAll).toHaveBeenCalledTimes(1);
  });

  it("expands a collapsed Fleet card when located from the Fleet Board", async () => {
    const threadRef = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("parent-1"),
    };
    const fleetBranches: ReadonlyArray<ParallelBranchModel> = [
      {
        ...makeBranches()[0]!,
        swarm: {
          id: "batch-locate",
          index: 0,
          count: 2,
          projectId: ProjectId.make("proj-1"),
          projectName: "botvis",
          goal: "Upgrade asset hub",
          role: "worker",
          branch: "refs/heads/main",
          base: "abc123",
          checkoutKey: "k1",
        },
      },
    ];

    await using screen = await render(
      <ParallelSubagentRunCard
        branches={fleetBranches}
        environmentId={threadRef.environmentId}
        threadRef={threadRef}
        defaultCollapsed
      />,
      // Standalone card has no route navigation.
      { router: false },
    );

    await expect.element(screen.getByText("Upgrade asset hub")).not.toBeInTheDocument();
    requestLocateFleetBatch(threadRef, "batch-locate");
    await expect.element(screen.getByText("Upgrade asset hub")).toBeVisible();
  });
});
