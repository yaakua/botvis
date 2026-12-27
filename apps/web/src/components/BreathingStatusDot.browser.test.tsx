import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import appCss from "~/index.css?inline";

import { observeVisibleAnimation } from "../lib/visibleAnimation";
import { render } from "../../test/render";
import { BreathingStatusDot } from "./BreathingStatusDot";

function mountAppStyles() {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return {
    [Symbol.dispose]() {
      style.remove();
    },
  };
}

function StaggeredBreathingHarness() {
  const [showSecond, setShowSecond] = useState(false);

  return (
    <div className="flex flex-col gap-3 p-4">
      <button type="button" onClick={() => setShowSecond(true)}>
        Mount second row
      </button>

      <div data-testid="row-a" className="flex items-center gap-2">
        <BreathingStatusDot testId="dot-a" className="size-2" />
        <span
          ref={observeVisibleAnimation}
          data-visible-animation=""
          data-testid="pill-a"
          className="inline-flex items-center gap-1.5 motion-safe:animate-status-breathe"
        >
          <BreathingStatusDot observe={false} className="size-1.5" />
          <span>Running A</span>
        </span>
      </div>

      {showSecond ? (
        <div data-testid="row-b" className="flex items-center gap-2">
          <BreathingStatusDot testId="dot-b" className="size-2" />
          <span
            ref={observeVisibleAnimation}
            data-visible-animation=""
            data-testid="pill-b"
            className="inline-flex items-center gap-1.5 motion-safe:animate-status-breathe"
          >
            <BreathingStatusDot observe={false} className="size-1.5" />
            <span>Running B</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

describe("BreathingStatusDot", () => {
  it("keeps staggered running indicators locked to the same breathing animation phase", async () => {
    using _styles = mountAppStyles();
    await using screen = await render(<StaggeredBreathingHarness />, {
      // Pure indicator harness with no route hooks.
      router: false,
    });

    const dotA = screen.getByTestId("dot-a").element();
    const pillA = screen.getByTestId("pill-a").element();

    await vi.waitFor(() => {
      const anims = [
        ...dotA.getAnimations({ subtree: true }),
        ...pillA.getAnimations({ subtree: true }),
      ];
      expect(anims.length).toBeGreaterThanOrEqual(5);
      for (const anim of anims) {
        expect(anim.playState).toBe("running");
        expect(anim.startTime).toBe(0);
      }
    });

    await userEvent.click(screen.getByRole("button", { name: "Mount second row" }));

    const dotB = screen.getByTestId("dot-b").element();
    const pillB = screen.getByTestId("pill-b").element();

    await vi.waitFor(() => {
      const allAnims = [
        ...dotA.getAnimations({ subtree: true }),
        ...pillA.getAnimations({ subtree: true }),
        ...dotB.getAnimations({ subtree: true }),
        ...pillB.getAnimations({ subtree: true }),
      ];
      expect(allAnims.length).toBeGreaterThanOrEqual(10);
      for (const anim of allAnims) {
        expect(anim.playState).toBe("running");
        expect(anim.startTime).toBe(0);
      }
    });
  });
});
