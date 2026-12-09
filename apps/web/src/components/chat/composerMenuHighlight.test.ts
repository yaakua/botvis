import { describe, expect, it } from "vite-plus/test";

import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";

describe("resolveComposerMenuActiveItemId", () => {
  it("clears the active result while async results are empty and resolves against restored results", () => {
    const search = {
      highlightedItemId: "second",
      currentSearchKey: "path:src",
      highlightedSearchKey: "path:src",
    };
    const cleared = resolveComposerMenuActiveItemId({ ...search, items: [] });
    expect(cleared).toBeNull();
    expect(
      resolveComposerMenuActiveItemId({
        ...search,
        highlightedItemId: cleared,
        items: [{ id: "new-result" }, { id: "second" }],
      }),
    ).toBe("new-result");
    expect(
      resolveComposerMenuActiveItemId({
        ...search,
        highlightedItemId: "disabled-first",
        items: [{ id: "disabled-first", disabled: true }, { id: "selectable" }],
      }),
    ).toBe("selectable");
    expect(
      resolveComposerMenuActiveItemId({
        ...search,
        highlightedItemId: "disabled-only",
        items: [{ id: "disabled-only", disabled: true }],
      }),
    ).toBeNull();
  });
});
