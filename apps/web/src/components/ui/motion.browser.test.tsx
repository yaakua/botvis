import "~/index.css";

import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  AnimatedDisclosure,
  AnimatedNumber,
  MorphingIcon,
  RadialProgressRing,
  SlidingTabIndicator,
} from "./motion";
import { Toggle, ToggleGroup } from "./toggle-group";

function SegmentedHarness() {
  const [tab, setTab] = useState<"alpha" | "beta">("alpha");
  const [count, setCount] = useState(16);
  const [open, setOpen] = useState(false);

  return (
    <div style={{ padding: 16 }}>
      <div
        role="tablist"
        data-testid="custom-tablist"
        style={{ position: "relative", display: "inline-flex", gap: 4, padding: 2 }}
      >
        <SlidingTabIndicator />
        <button
          type="button"
          role="tab"
          aria-selected={tab === "alpha"}
          style={{ width: 80, height: 28 }}
          onClick={() => {
            setTab("alpha");
            setCount(16);
          }}
        >
          Alpha
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "beta"}
          style={{ width: 110, height: 28 }}
          onClick={() => {
            setTab("beta");
            setCount(15);
          }}
        >
          Beta
        </button>
      </div>

      <ToggleGroup
        data-testid="segmented-toggle"
        value={[tab]}
        onValueChange={(next) => {
          const picked = next[0];
          if (picked === "alpha" || picked === "beta") setTab(picked);
        }}
      >
        <Toggle value="alpha">One</Toggle>
        <Toggle value="beta">Two</Toggle>
      </ToggleGroup>

      <div data-testid="counter">
        <AnimatedNumber value={count} />
      </div>

      <button type="button" onClick={() => setOpen((prev) => !prev)}>
        Toggle details
      </button>
      <AnimatedDisclosure open={open}>
        <div data-testid="disclosure-body">Details content</div>
      </AnimatedDisclosure>

      <MorphingIcon active={open} idle={<span>Idle</span>} activeIcon={<span>Done</span>} />
      <RadialProgressRing progress={open ? 1 : 0.4} />
    </div>
  );
}

it("glides the sliding indicator across tabs and updates rolling counters and disclosures", async () => {
  await using screen = await render(<SegmentedHarness />, {
    // Pure component test with no router links or hooks.
    router: false,
  });

  const tablist = screen.getByTestId("custom-tablist").element() as HTMLElement;
  const indicator = tablist.querySelector<HTMLElement>('[data-slot="sliding-tab-indicator"]')!;

  await vi.waitFor(() => {
    expect(tablist.hasAttribute("data-sliding-indicator-ready")).toBe(true);
    expect(indicator.style.width).toBe("80px");
  });

  const initialTransform = indicator.style.transform;
  await userEvent.click(screen.getByRole("tab", { name: "Beta" }));

  await vi.waitFor(() => {
    expect(indicator.style.width).toBe("110px");
    expect(indicator.style.transform).not.toBe(initialTransform);
  });

  await expect.element(screen.getByTestId("counter")).toHaveTextContent("15");

  const toggleGroup = screen.getByTestId("segmented-toggle").element() as HTMLElement;
  await vi.waitFor(() => {
    expect(toggleGroup.hasAttribute("data-sliding-indicator-ready")).toBe(true);
  });

  const disclosure = screen
    .getByTestId("disclosure-body")
    .element()
    .closest('[data-slot="animated-disclosure"]') as HTMLElement;
  expect(disclosure.dataset.open).toBe("false");

  await userEvent.click(screen.getByRole("button", { name: "Toggle details" }));
  await vi.waitFor(() => {
    expect(disclosure.dataset.open).toBe("true");
  });
});
