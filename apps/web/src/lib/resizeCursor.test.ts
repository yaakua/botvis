import { describe, expect, it, vi } from "vite-plus/test";

import { lockResizeCursor } from "./resizeCursor";

function createFakeDocument() {
  const dataset: Record<string, string | undefined> = {};
  const styles = new Map<string, string>();
  const style = {
    get cursor() {
      return styles.get("cursor") ?? "";
    },
    set cursor(value: string) {
      styles.set("cursor", value);
    },
    get userSelect() {
      return styles.get("user-select") ?? "";
    },
    set userSelect(value: string) {
      styles.set("user-select", value);
    },
    removeProperty(name: string) {
      styles.delete(name);
    },
  };
  return {
    documentElement: { dataset },
    body: { style },
  };
}

describe("lockResizeCursor", () => {
  it("applies and cleans up viewport cursor and user-select lock idempotently", () => {
    const fakeDoc = createFakeDocument();
    vi.stubGlobal("document", fakeDoc);
    try {
      const release = lockResizeCursor("col-resize");
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBe("col-resize");
      expect(fakeDoc.body.style.cursor).toBe("col-resize");
      expect(fakeDoc.body.style.userSelect).toBe("none");

      release();
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBeUndefined();
      expect(fakeDoc.body.style.cursor).toBe("");
      expect(fakeDoc.body.style.userSelect).toBe("");

      // Idempotent second release is a no-op.
      release();
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves outer lock when overlapping locks release out of order", () => {
    const fakeDoc = createFakeDocument();
    vi.stubGlobal("document", fakeDoc);
    try {
      const releaseOuter = lockResizeCursor("col-resize");
      const releaseInner = lockResizeCursor("row-resize");
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBe("row-resize");
      expect(fakeDoc.body.style.cursor).toBe("row-resize");

      releaseOuter();
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBe("row-resize");

      releaseInner();
      expect(fakeDoc.documentElement.dataset.resizeCursor).toBeUndefined();
      expect(fakeDoc.body.style.cursor).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
