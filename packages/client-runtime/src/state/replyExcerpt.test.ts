import { expect, it } from "vite-plus/test";
import { clipSearchMatchSnippet, normalizeReplyExcerptText } from "./replyExcerpt.ts";

it("keeps code content in reply excerpts", () => {
  expect(normalizeReplyExcerptText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
});

it("shifts search match snippets around mid-reply matches in Chinese and English", () => {
  const zh = clipSearchMatchSnippet(
    "其余一百二十五条素材都已经按照地区和日期全部归档完毕。失败的只有三条，可以单独重试，不用重新下载全部文件。",
    "重试",
    60,
  );
  expect(zh).not.toBeNull();
  expect(zh?.match).toBe("重试");
  expect(zh?.prefixEllipsis).toBe(false);
  expect(zh?.before).toContain("失败的只有三条");

  const en = clipSearchMatchSnippet(
    "Everything in the primary archive finished syncing cleanly earlier today before the final pass decided to retry the remaining files.",
    "retry",
    50,
  );
  expect(en).not.toBeNull();
  expect(en?.match).toBe("retry");
  expect(en?.prefixEllipsis).toBe(true);
});
