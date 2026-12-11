import { useState } from "react";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { SessionErrorBoundary } from "./SessionErrorBoundary";

function SessionContent({
  sessionId,
  shouldThrow,
}: {
  readonly sessionId: string;
  readonly shouldThrow: boolean;
}) {
  if (shouldThrow) {
    throw new Error(`boom in ${sessionId}`);
  }
  return <div data-testid="session-body">Active: {sessionId}</div>;
}

function MultiSessionHarness() {
  const [sessionId, setSessionId] = useState("broken-session");
  const [fixed, setFixed] = useState(false);

  return (
    <div>
      <nav aria-label="Sessions">
        <button type="button" onClick={() => setSessionId("healthy-session")}>
          Switch to healthy session
        </button>
        <button type="button" onClick={() => setFixed(true)}>
          Fix broken session
        </button>
      </nav>
      <SessionErrorBoundary resetKeys={[sessionId]}>
        <SessionContent
          sessionId={sessionId}
          shouldThrow={sessionId === "broken-session" && !fixed}
        />
      </SessionErrorBoundary>
    </div>
  );
}

describe("SessionErrorBoundary", () => {
  it("isolates a session crash so sibling navigation can switch to another session", async () => {
    using _consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await using screen = await render(<MultiSessionHarness />);

    await expect.element(screen.getByTestId("session-error-fallback")).toBeVisible();
    await expect.element(screen.getByText("This session stopped working")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Switch to healthy session" }));
    await expect
      .element(screen.getByTestId("session-body"))
      .toHaveTextContent("Active: healthy-session");
  });

  it("retries the same session when Try again is clicked", async () => {
    using _consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await using screen = await render(<MultiSessionHarness />);

    await expect.element(screen.getByTestId("session-error-fallback")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Fix broken session" }));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await expect
      .element(screen.getByTestId("session-body"))
      .toHaveTextContent("Active: broken-session");
  });
});
