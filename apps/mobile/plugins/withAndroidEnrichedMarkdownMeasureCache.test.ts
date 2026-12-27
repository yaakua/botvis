import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { patchMeasurementStoreKotlin } =
  require("./withAndroidEnrichedMarkdownMeasureCache.cjs") as {
    patchMeasurementStoreKotlin: (source: string) => { content: string; changed: boolean };
  };

describe("withAndroidEnrichedMarkdownMeasureCache", () => {
  it("enables split-mode measurement cache for non-streaming non-slot markdown and stays idempotent", () => {
    const sample = [
      "    // Streaming shortcut: reuse cached size when the filtered content and",
      "    // width are unchanged.",
      "    if (isStreaming && id != null && blockSlotIds.isEmpty()) {",
      "      val cached = data[id]",
      "      if (cached != null && cached.cachedWidth == width && cached.markdownHash == propsHash) {",
      "        return cached.cachedSize",
      "      }",
      "    }",
    ].join("\n");

    const first = patchMeasurementStoreKotlin(sample);
    expect(first.changed).toBe(true);
    expect(first.content).toContain("if (id != null && blockSlotIds.isEmpty()) {");
    expect(first.content).not.toContain("if (isStreaming && id != null && blockSlotIds.isEmpty())");

    const second = patchMeasurementStoreKotlin(first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("leaves unrelated source untouched", () => {
    const unrelated = "class MeasurementStore { fun measure() {} }";
    const result = patchMeasurementStoreKotlin(unrelated);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(unrelated);
  });
});
