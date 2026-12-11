import { describe, expect, it } from "vite-plus/test";

import {
  BOTVIS_DOCS_ORIGIN,
  resolveBotvisDocsLabel,
  resolveBotvisDocsUrl,
  type BotvisDocsTopic,
} from "./docsLinks.ts";

describe("botvis docsLinks", () => {
  it("resolves English and Simplified Chinese deep links with no trailing slash", () => {
    expect(resolveBotvisDocsUrl("hub", "en")).toBe(`${BOTVIS_DOCS_ORIGIN}/docs/bots-and-hub`);
    expect(resolveBotvisDocsUrl("hub", "zh")).toBe(`${BOTVIS_DOCS_ORIGIN}/zh-CN/docs/bots-and-hub`);
    expect(resolveBotvisDocsUrl("ontology", "zh")).toBe(
      `${BOTVIS_DOCS_ORIGIN}/zh-CN/docs/memory-and-ontology`,
    );
    expect(resolveBotvisDocsUrl("vault", "en")).toBe(
      `${BOTVIS_DOCS_ORIGIN}/docs/security-vault-and-approvals`,
    );
  });

  it("provides localized labels for every docs topic", () => {
    const topics: BotvisDocsTopic[] = [
      "overview",
      "quickstart",
      "hub",
      "inbox",
      "portfolio",
      "schedules",
      "approvals",
      "vault",
      "ontology",
      "accounts",
      "ssh",
      "mobile",
      "privacy",
      "faq",
    ];
    for (const topic of topics) {
      expect(resolveBotvisDocsUrl(topic, "en").endsWith("/")).toBe(false);
      expect(resolveBotvisDocsLabel(topic, "en").length).toBeGreaterThan(0);
      expect(resolveBotvisDocsLabel(topic, "zh").length).toBeGreaterThan(0);
    }
  });
});
