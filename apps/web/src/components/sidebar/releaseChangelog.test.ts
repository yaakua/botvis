import { describe, expect, it } from "vite-plus/test";

import {
  mergeChangelogWithUpdaterNotes,
  parseChangelogPayload,
  resolveChangelogLocale,
  selectEntryLocaleBlock,
} from "./releaseChangelog";

describe("releaseChangelog", () => {
  it("resolves zh and en locales from UI locale strings", () => {
    expect(resolveChangelogLocale("zh")).toBe("zh");
    expect(resolveChangelogLocale("zh-CN")).toBe("zh");
    expect(resolveChangelogLocale("en-US")).toBe("en");
    expect(resolveChangelogLocale(undefined)).toBe("en");
  });

  it("parses and deduplicates bilingual changelog payloads", () => {
    const entries = parseChangelogPayload({
      schemaVersion: 1,
      entries: [
        {
          version: "v1.1.5",
          channel: "latest",
          releaseType: "ota",
          releasedAt: "2026-12-10T08:00:00Z",
          zh: { summary: "修复若干问题", items: ["修复 A", "优化 B"] },
          en: { summary: "Bug fixes", items: ["Fixed A", "Improved B"] },
        },
        {
          version: "1.1.5",
          zh: { summary: "重复", items: ["dup"] },
        },
        {
          version: "1.1.4",
          channel: "nightly",
          zh: null,
          en: { summary: "Nightly", items: ["Item 1"] },
        },
      ],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      version: "1.1.5",
      releaseType: "ota",
      zh: { summary: "修复若干问题", items: ["修复 A", "优化 B"] },
    });
    expect(selectEntryLocaleBlock(entries[0]!, "zh").summary).toBe("修复若干问题");
    expect(selectEntryLocaleBlock(entries[0]!, "en").summary).toBe("Bug fixes");
    // Falls back to English when Chinese block is absent.
    expect(selectEntryLocaleBlock(entries[1]!, "zh").summary).toBe("Nightly");
  });

  it("merges updater notes without overwriting richer remote bilingual entries", () => {
    const remote = parseChangelogPayload({
      entries: [
        {
          version: "1.1.4",
          zh: { summary: "中文摘要", items: ["中文条目"] },
          en: { summary: "English summary", items: ["English item"] },
        },
      ],
    });

    const merged = mergeChangelogWithUpdaterNotes(remote, [
      { version: "1.1.4", items: ["Raw note"], totalItems: 1 },
      { version: "1.1.5", items: ["New note"], totalItems: 1 },
    ]);

    expect(merged.map((entry) => entry.version)).toEqual(["1.1.5", "1.1.4"]);
    expect(merged[1]?.zh?.summary).toBe("中文摘要");
    expect(merged[0]?.en?.items).toEqual(["New note"]);
  });
});
