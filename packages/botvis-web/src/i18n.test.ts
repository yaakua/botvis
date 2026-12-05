import { describe, expect, it } from "vite-plus/test";

import { BOTVIS_V02_LABELS, normalizeBotvisLocale } from "./i18n.ts";

describe("normalizeBotvisLocale", () => {
  it("maps Simplified Chinese tags to zh and everything else to en", () => {
    expect(normalizeBotvisLocale("zh")).toBe("zh");
    expect(normalizeBotvisLocale("zh-CN")).toBe("zh");
    expect(normalizeBotvisLocale("zh-Hans-CN")).toBe("zh");
    expect(normalizeBotvisLocale("zh-TW")).toBe("en");
    expect(normalizeBotvisLocale("en")).toBe("en");
    expect(normalizeBotvisLocale("en-US")).toBe("en");
    expect(normalizeBotvisLocale(undefined)).toBe("en");
  });

  it("provides clean EN/ZH v0.2 labels without em dashes", () => {
    const allStrings = JSON.stringify(BOTVIS_V02_LABELS);
    expect(allStrings).not.toContain("\u2014");
    expect(BOTVIS_V02_LABELS.hub.createBot).toEqual(["Create Bot", "创建 Bot"]);
    expect(BOTVIS_V02_LABELS.vault.navLabel).toEqual(["Vault", "密钥库"]);
  });
});
