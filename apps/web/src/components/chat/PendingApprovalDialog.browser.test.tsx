import { RuntimeRequestId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { PendingApprovalDialog } from "./PendingApprovalDialog";

describe("PendingApprovalDialog", () => {
  it("renders outside TimelineRowCtx without crashing on resolvedTheme", async () => {
    await using screen = await render(
      <PendingApprovalDialog
        open
        totalPendingCount={1}
        isResponding={false}
        canOperateThread
        onOpenChange={vi.fn()}
        onRespondToApproval={vi.fn(async () => undefined)}
        approval={{
          requestId: RuntimeRequestId.make("req-1"),
          requestKind: "command",
          createdAt: "2026-12-11T08:00:00.000Z",
          detail: "echo hello",
          responseCapability: "live",
        }}
      />,
    );

    await expect.element(screen.getByTestId("pending-approval-dialog")).toBeVisible();
    await expect.element(screen.getByText("echo hello")).toBeVisible();
  });
});
