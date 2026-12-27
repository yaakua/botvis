import {
  CHAT_MARKDOWN_REHYPE_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS,
  remarkAssistantInsights,
} from "@t3tools/shared/markdownPipeline";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import { describe, expect, it } from "vite-plus/test";

import { splitMarkdownBlocks, type MarkdownStreamBlock } from "./markdownStreamBlocks";
import { rehypeHeadingIds } from "./markdownFragments";

const MATH_PLUGINS: PluggableList = [[remarkMath, { singleDollarTextMath: true }]];

// Whitespace between top-level blocks collapses in the rendered message.
const renderMarkdown = (source: string, math = false, headingIds?: string) =>
  renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[
        remarkAssistantInsights,
        ...(math ? MATH_PLUGINS : []),
        ...CHAT_MARKDOWN_REMARK_PLUGINS,
      ]}
      rehypePlugins={[
        ...CHAT_MARKDOWN_REHYPE_PLUGINS,
        headingIds === undefined
          ? rehypeHeadingIds
          : [rehypeHeadingIds, { headingIds: headingIds.split("\u0000") }],
      ]}
    >
      {source}
    </ReactMarkdown>,
  )
    .replace(/>\s+</g, "><")
    .trim();

const html = (block: MarkdownStreamBlock) => renderMarkdown(block.text, false, block.headingIds);

const punctuatedHeadings = ["Step 1: Install", "Done:", "apps/web", "Fix (web)", "What's next?"];

describe("splitMarkdownBlocks", () => {
  it.each([
    "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
    "## Step 1: Install\n\n## Step 1: Install\n\n[second](#step-1-install-1)",
    "## /home/a/b.ts\n\n## home/a/b.ts",
    "## see https://x.com/a\n\n## see httpsxcoma",
    "## Done:\n\n## Done",
    "## `Setup`\n\n## Setup",
    "## a ` x ` b\n\n## a x b",
    "# Setup\n\n# $$ Setup $$\n\n[second](#setup-1)",
    "# Setup\n\n# Setup\n\n[Second setup](#setup-1)",
    "## Setup\n\n## Setup\n\n## Setup-1\n\n## Setup-1",
    "## Setup-1\n\n## Setup\n\n## Setup\n\n## Setup",
    "## 结论-1\n\n第一段。\n\n## 结论\n\n第二段。\n\n## 结论\n\n[跳转](#结论-2)\n\n## 结论-2",
    "## 结论\n\n## 结论\n## ---\n## 结论\n## 结论-1",
    "## 结论\n\n```bash\n# 结论\n## 结论\n```\n\n## 结论\n\n结束。",
    "引文。\n\n    # 结论\n\n## 结论\n\n## 结论",
    "- ```\n  # Setup\n  ```\n\n## Setup\n\n## Setup",
    "- item\n\n     ```\n  # Setup\n     ```\n\n## Setup\n\n## Setup",
    "> ```\n> ## Setup\n> ```\n\n## Setup\n\n## Setup",
    '## Setup\n\nAfter <span title=">" id="setup">pin</span>.',
    '## Setup\n\nAfter <span id="setup">pin</span>.',
    '## Setup\n\nSee <span\n  id="setup-1">pin</span>.\n\n## Setup',
    "\ufeff# Setup\n\n# Setup\n\n[second](#setup-1)",
    "> Setup\n> ===\n\n> Setup\n> ===",
    "# onetwo\n\none\ntwo\n===",
    "# Setup\n\n# &#83;etup\n\n[second](#setup-1)",
    "# Setup\n\npara\n\n- a\n\n  ```\n  b\nx\n\nSetup\n===\n",
    "Setup\n===\n\n> ## **Setup**\n\n- # [Setup](https://example.com)\n\n```sh\n# Setup\n```",
    "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
    "> quote\n\n> another quote\n\n> [!NOTE]\n> alert",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
    "para\n\n    indented code\n\nnext",
    "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "- a\n\n  ```\n  x\n\n```\n\nb",
    "- a\n\n  ```\n  x\n\ny\n\n  ```\n\nb",
    "```a``` is inline.\n\nprose\n\n```\none\n\ntwo\n```\n\nafter",
    "intro\n\n★ Insight ─────\nfirst\n\n```\n─────\n```\n\n- point\n─────\n\nafter\n\n`★ Insight ─────`\nsecond\n`─────`\n\nend",
  ])("renders each block as the whole text renders it, at every streamed prefix: %j", (text) => {
    for (let end = 0; end <= text.length; end++) {
      const source = text.slice(0, end);
      const blocks = splitMarkdownBlocks(source) ?? [{ text: source }];
      expect(blocks.map((block) => block.text).join("")).toBe(source);
      expect(blocks.map(html).join("")).toBe(renderMarkdown(source));
      expect(
        blocks.map((block) => renderMarkdown(block.text, true, block.headingIds)).join(""),
      ).toBe(renderMarkdown(source, true));
    }
  });

  it.each(punctuatedHeadings)("keeps splitting headings with prose punctuation: %s", (heading) => {
    expect(splitMarkdownBlocks(`## ${heading}\n\nNext paragraph.`)).toEqual([
      { text: `## ${heading}\n\n` },
      { text: "Next paragraph." },
    ]);
  });

  it("keeps splitting repeated plain headings and attaches document-order heading ids", () => {
    expect(
      splitMarkdownBlocks("## 结论\n\n第一段。\n\n## 结论\n\n第二段。\n\n## 结论-1\n\n第三段。"),
    ).toEqual([
      { text: "## 结论\n\n" },
      { text: "第一段。\n\n" },
      { text: "## 结论\n\n", headingIds: "user-content-结论-1" },
      { text: "第二段。\n\n" },
      { text: "## 结论-1\n\n", headingIds: "user-content-结论-1-1" },
      { text: "第三段。" },
    ]);

    expect(splitMarkdownBlocks("## Setup-1\n\n## Setup\n\n## Setup")).toEqual([
      { text: "## Setup-1\n\n" },
      { text: "## Setup\n\n" },
      { text: "## Setup", headingIds: "user-content-setup-2" },
    ]);
  });

  it("splits only between closed blocks", () => {
    expect(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf")).toEqual([
      { text: "a\n\n" },
      { text: "```\nb\n\nc\n```\n\n- d\n\n- e\n\n" },
      { text: "f" },
    ]);
    expect(splitMarkdownBlocks("a\n\n---\n\nb")).toEqual([
      { text: "a\n\n" },
      { text: "---\n\n" },
      { text: "b" },
    ]);
  });

  it.each([
    "[ref]\n\n[ref]: /later",
    "a[^x]\n\n[^x]: note",
    "<details>\n\nbody\n\n</details>",
    '## Setup\n\nInline <span id="setup">pin</span>.',
    ":::note\n\ncontent\n\n:::",
    "$$\na\n\nb\n$$",
    "a\r\n\r\nb",
    "## `Setup`\n\n## Setup",
    "Setup\n===\n\n## Setup",
  ])("keeps text with document-wide or ambiguous heading syntax whole: %j", (text) => {
    expect(splitMarkdownBlocks(text)).toBeNull();
  });
});
