import { describe, expect, it } from "vite-plus/test";

import { resolveLocale, SYSTEM_LANGUAGE } from "./locales.ts";

const SUPPORTED = ["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ru", "sv", "zh"] as const;

describe("resolveLocale", () => {
  it("auto-switches to Simplified Chinese for zh-Hans / zh-CN system languages", () => {
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-Hans-CN", "en-US"], SUPPORTED, "en")).toBe("zh");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-CN"], SUPPORTED, "en")).toBe("zh");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-SG"], SUPPORTED, "en")).toBe("zh");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh"], SUPPORTED, "en")).toBe("zh");
  });

  it("falls back to English when system language is unsupported or Traditional Chinese", () => {
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-TW"], SUPPORTED, "en")).toBe("en");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-Hant-HK"], SUPPORTED, "en")).toBe("en");
    expect(resolveLocale(SYSTEM_LANGUAGE, ["xx-YY"], SUPPORTED, "en")).toBe("en");
    expect(resolveLocale(SYSTEM_LANGUAGE, [], SUPPORTED, "en")).toBe("en");
  });

  it("respects an explicit language override over the OS language", () => {
    expect(resolveLocale("en", ["zh-Hans-CN"], SUPPORTED, "en")).toBe("en");
    expect(resolveLocale("zh", ["en-US"], SUPPORTED, "en")).toBe("zh");
  });
});
