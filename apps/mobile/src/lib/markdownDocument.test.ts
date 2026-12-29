import { describe, expect, it } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import {
  extractInitialEnrichedLinkUrls,
  markdownForNativeRendering,
  markdownHtmlTags,
  markdownWithInlineFileLinks,
  prepareNativeMarkdownCached,
  prepareNativeMarkdownWithEmbedsCached,
  splitMarkdownHorizontalScrollBlocks,
  splitOversizedMarkdownForMobile,
  splitStandaloneMarkdownMediaEmbeds,
} from "./markdownDocument";
import { markdownImageSources } from "./markdownImageSources";

describe("markdownDocument", () => {
  it("skips linking URLs inside unclosed HTML tags while linking normal prose URLs", () => {
    const insideTag = markdownWithInlineFileLinks(
      '<div data-url="https://inside.example.com/path" title="a < 1"',
      ENRICHED_INLINE_FILE_LINK_REGEX,
    );
    expect(insideTag).not.toContain("[https://inside.example.com/path]");

    const afterClosedTag = markdownWithInlineFileLinks(
      '<span data-x="1">ok</span> see https://outside.example.com/a and 1 < 2 https://second.example.com/b',
      ENRICHED_INLINE_FILE_LINK_REGEX,
    );
    expect(afterClosedTag).toContain(
      "[https://outside.example.com/a](<https://outside.example.com/a>)",
    );
    expect(afterClosedTag).toContain(
      "[https://second.example.com/b](<https://second.example.com/b>)",
    );
  });

  it("handles HTML tags surrounded by code spans and unmatched backticks cleanly", () => {
    const content = [
      "`<ignored-inline>`",
      "<div>visible-1</div>",
      "```html\n<ignored-fence>\n```",
      "`unclosed backtick <span>visible-2</span>",
    ].join("\n");
    const tags = markdownHtmlTags(content).map((match) => match[0]);
    expect(tags).toEqual(["<div>", "</div>", "<span>", "</span>"]);
  });

  it("renders URL-heavy messages with many prose links accurately", () => {
    const lines = Array.from(
      { length: 200 },
      (_, index) => `- Item ${index}: https://example.com/reports/${index}`,
    );
    const rendered = markdownForNativeRendering(lines.join("\n"), ENRICHED_INLINE_FILE_LINK_REGEX);
    expect(rendered).toContain("[https://example.com/reports/0](<https://example.com/reports/0>)");
    expect(rendered).toContain(
      "[https://example.com/reports/199](<https://example.com/reports/199>)",
    );
  });

  it("extracts initial enriched link URLs with CommonMark unescaping and deduplication", () => {
    const raw =
      "Check `/Users/yangkui/.botvis/mcp_config.json`, `/Users/yangkui/.botvis/mcp_config.json`, `C:\\work\\a.ts`, and https://example.com/report?a=1&b=2";
    const prepared = prepareNativeMarkdownCached(raw, ENRICHED_INLINE_FILE_LINK_REGEX);
    const urls = extractInitialEnrichedLinkUrls(prepared);
    expect(urls).toEqual([
      "/Users/yangkui/.botvis/mcp_config.json",
      "C:\\work\\a.ts",
      "https://example.com/report?a=1&b=2",
    ]);
    // Second call returns the cached output identically.
    expect(prepareNativeMarkdownCached(raw, ENRICHED_INLINE_FILE_LINK_REGEX)).toBe(prepared);
  });

  it("caches parsed markdown image sources and returns a shared empty array when absent", () => {
    const plain = "No images in this message.";
    expect(markdownImageSources(plain)).toEqual([]);
    expect(markdownImageSources(plain)).toBe(markdownImageSources("Another plain message"));

    const withImages =
      "![a](https://example.com/a.png)\n![b](https://example.com/a.png)\n![c](./b.png)";
    const first = markdownImageSources(withImages);
    expect(first).toEqual(["https://example.com/a.png", "./b.png"]);
    expect(markdownImageSources(withImages)).toBe(first);
  });

  it("splits standalone top-level audio, image, and video embeds while keeping inline and nested embeds intact", () => {
    expect(splitStandaloneMarkdownMediaEmbeds("Plain paragraph without embeds")).toBeNull();
    expect(splitStandaloneMarkdownMediaEmbeds("Inline ![track](./clip.mp3) in prose")).toBeNull();
    expect(splitStandaloneMarkdownMediaEmbeds("- ![nested](./clip.mp3)")).toBeNull();
    expect(splitStandaloneMarkdownMediaEmbeds("Inline ![icon](./icon.png) in prose")).toBeNull();
    expect(splitStandaloneMarkdownMediaEmbeds("- ![nested](./photo.png)")).toBeNull();

    const audioMarkdown = [
      "- 产物规格：`Focused_Code.wav`",
      "",
      "![Focused_Code.mp3](/tmp/Focused_Code.mp3)",
      "",
      "直接调用 [docs][ref] 即可。",
      "",
      "[ref]: https://example.com/docs",
    ].join("\n");
    expect(splitStandaloneMarkdownMediaEmbeds(audioMarkdown)).toEqual([
      {
        kind: "markdown",
        markdown: "- 产物规格：`Focused_Code.wav`",
        sourceOffset: 0,
      },
      {
        kind: "media",
        mediaKind: "audio",
        href: "/tmp/Focused_Code.mp3",
        alt: "Focused_Code.mp3",
        title: null,
        sourceOffset: expect.any(Number),
      },
      {
        kind: "markdown",
        markdown:
          "[ref]: https://example.com/docs\n\n直接调用 [docs][ref] 即可。\n\n[ref]: https://example.com/docs",
        sourceOffset: expect.any(Number),
      },
    ]);

    const refOnly = splitStandaloneMarkdownMediaEmbeds(
      '![Track][song]\n\n[song]: https://example.com/song.wav "Demo"',
    );
    expect(refOnly).toEqual([
      {
        kind: "media",
        mediaKind: "audio",
        href: "https://example.com/song.wav",
        alt: "Track",
        title: "Demo",
        sourceOffset: 0,
      },
    ]);

    const imageMarkdown = [
      "验证结果如下：",
      "",
      "![MCSkinGen_API36 实机验证](/tmp/media_0.png)",
      "",
      "> 触达面说明：已同步覆盖 Android 与 iOS。",
    ].join("\n");
    expect(splitStandaloneMarkdownMediaEmbeds(imageMarkdown)).toEqual([
      {
        kind: "markdown",
        markdown: "验证结果如下：",
        sourceOffset: 0,
      },
      {
        kind: "media",
        mediaKind: "image",
        href: "/tmp/media_0.png",
        alt: "MCSkinGen_API36 实机验证",
        title: null,
        sourceOffset: expect.any(Number),
      },
      {
        kind: "markdown",
        markdown: "> 触达面说明：已同步覆盖 Android 与 iOS。",
        sourceOffset: expect.any(Number),
      },
    ]);
  });

  it("caches single-pass preprocessing for image/file embeds and invalidates when labels change", () => {
    const raw = [
      "See https://example.com/demo and ![cover](./cover.png)",
      "",
      "![spec](./brief.pdf)",
      "",
      "[![nested](./notes.pdf)](https://example.com)",
    ].join("\n");
    let calls = 0;
    const labelPdf = (href: string, standalone: boolean) => {
      calls += 1;
      return href.endsWith(".pdf") ? (standalone ? "brief.pdf" : "notes.pdf") : null;
    };

    const first = prepareNativeMarkdownWithEmbedsCached(
      raw,
      ENRICHED_INLINE_FILE_LINK_REGEX,
      labelPdf,
    );
    expect(first.markdown).toContain("[https://example.com/demo](<https://example.com/demo>)");
    expect(first.markdown).toContain("![cover](./cover.png)");
    expect(first.markdown).toContain("[brief.pdf](<./brief.pdf>)");
    expect(first.markdown).toContain("[notes.pdf](https://example.com)");
    expect([...first.fileHrefs]).toEqual(["./brief.pdf", "./notes.pdf"]);

    const callsAfterFirst = calls;
    const second = prepareNativeMarkdownWithEmbedsCached(
      raw,
      ENRICHED_INLINE_FILE_LINK_REGEX,
      labelPdf,
    );
    expect(second.markdown).toBe(first.markdown);
    expect(second.fileHrefs).toBe(first.fileHrefs);
    expect(calls).toBe(callsAfterFirst + 3);

    const third = prepareNativeMarkdownWithEmbedsCached(
      raw,
      ENRICHED_INLINE_FILE_LINK_REGEX,
      () => null,
    );
    expect(third.markdown).toContain("![spec](./brief.pdf)");
    expect(third.fileHrefs.size).toBe(0);
  });

  it("splits oversized markdown at safe top-level boundaries without breaking code fences or tables", () => {
    expect(splitOversizedMarkdownForMobile("short message")).toBeNull();

    const sectionA = `## Section A\n\n${"Paragraph A text. ".repeat(140)}`;
    const codeFence = `\`\`\`ts\n${"const x = 1;\n\nconst y = 2;\n".repeat(120)}\`\`\``;
    const table = [
      "| Col A | Col B |",
      "| --- | --- |",
      ...Array.from({ length: 60 }, (_, idx) => `| Row ${idx} | Value ${idx} |`),
    ].join("\n");
    const sectionB = `## Section B\n\nSee [guide][ref].\n\n${"Paragraph B text. ".repeat(140)}\n\n[ref]: https://example.com/guide`;
    const big = [sectionA, codeFence, table, sectionB].join("\n\n");

    const chunks = splitOversizedMarkdownForMobile(big, {
      thresholdChars: 2_000,
      targetChars: 2_500,
    });
    expect(chunks).not.toBeNull();
    expect(chunks!.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks!) {
      const fenceLines = chunk.markdown.match(/^```/gm) ?? [];
      expect(fenceLines.length % 2).toBe(0);
    }
    expect(chunks!.at(-1)!.markdown).toContain("[ref]: https://example.com/guide");
  });

  it("splits tables, code blocks, and display math for phone drawer horizontal-scroll guarding", () => {
    expect(splitMarkdownHorizontalScrollBlocks("Plain paragraph\n\nSecond paragraph.")).toBeNull();

    const doc = [
      "Intro paragraph with [link][doc].",
      "",
      "| Col A | Col B | Col C |",
      "| --- | --- | --- |",
      "| 1 | 2 | 3 |",
      "",
      "Middle prose.",
      "",
      "```ts",
      "const value = 42;",
      "```",
      "",
      "Outro prose.",
      "",
      "[doc]: https://example.com/docs",
    ].join("\n");

    const segments = splitMarkdownHorizontalScrollBlocks(doc);
    expect(segments).not.toBeNull();
    expect(segments!.map((segment) => segment.kind)).toEqual([
      "prose",
      "horizontal_scroll",
      "prose",
      "horizontal_scroll",
      "prose",
    ]);
    expect(segments![0]!.markdown).toContain("Intro paragraph");
    expect(segments![0]!.markdown).toContain("[doc]: https://example.com/docs");
    expect(segments![1]!.markdown).toContain("| Col A | Col B | Col C |");
    expect(segments![3]!.markdown).toContain("const value = 42;");

    const onlyTable = splitMarkdownHorizontalScrollBlocks("| A | B |\n| --- | --- |\n| 1 | 2 |");
    expect(onlyTable).toHaveLength(1);
    expect(onlyTable![0]!.kind).toBe("horizontal_scroll");

    const nestedInQuote = splitMarkdownHorizontalScrollBlocks(
      "Before.\n\n> ```js\n> console.log(1)\n> ```\n\nAfter.",
    );
    expect(nestedInQuote!.map((segment) => segment.kind)).toEqual([
      "prose",
      "horizontal_scroll",
      "prose",
    ]);

    const withMath = splitMarkdownHorizontalScrollBlocks("Before.\n\n$$\nE = mc^2\n$$\n\nAfter.");
    expect(withMath!.map((segment) => segment.kind)).toEqual([
      "prose",
      "horizontal_scroll",
      "prose",
    ]);
  });
});
