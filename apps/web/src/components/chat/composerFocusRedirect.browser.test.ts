import { describe, expect, it } from "vite-plus/test";

import { shouldRedirectInputToComposer } from "./composerFocusRedirect";

describe("composerFocusRedirect", () => {
  it("does not redirect keys fired inside the session center sidebar", () => {
    const sidebar = document.createElement("aside");
    sidebar.setAttribute("data-botvis-session-center-sidebar", "");
    const list = document.createElement("div");
    sidebar.appendChild(list);
    document.body.appendChild(sidebar);

    try {
      const sidebarEvent = new KeyboardEvent("keydown", { key: " ", bubbles: true });
      list.dispatchEvent(sidebarEvent);
      expect(shouldRedirectInputToComposer(sidebarEvent)).toBe(false);

      const plain = document.createElement("div");
      document.body.appendChild(plain);
      const plainEvent = new KeyboardEvent("keydown", { key: "a", bubbles: true });
      plain.dispatchEvent(plainEvent);
      expect(shouldRedirectInputToComposer(plainEvent)).toBe(true);
      plain.remove();
    } finally {
      sidebar.remove();
    }
  });
});
