import { describe, expect, it } from "vitest";

import { shouldRedirectInputToComposer } from "./composerFocusRedirect";

describe("composerFocusRedirect", () => {
  it("does not redirect keys fired inside the quick preview pane or session center sidebar", () => {
    const preview = document.createElement("aside");
    preview.setAttribute("data-quick-preview-pane", "");
    const body = document.createElement("div");
    preview.appendChild(body);
    document.body.appendChild(preview);

    const sidebar = document.createElement("aside");
    sidebar.setAttribute("data-botvis-session-center-sidebar", "");
    const list = document.createElement("div");
    sidebar.appendChild(list);
    document.body.appendChild(sidebar);

    try {
      const previewEvent = new KeyboardEvent("keydown", { key: " ", bubbles: true });
      body.dispatchEvent(previewEvent);
      expect(shouldRedirectInputToComposer(previewEvent)).toBe(false);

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
      preview.remove();
      sidebar.remove();
    }
  });
});
