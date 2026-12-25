import { describe, expect, it } from "vite-plus/test";

import {
  buildDefaultBotGuidedEntries,
  isDefaultBotUsingBuiltInCopy,
  resolveDefaultBotWelcomeIntro,
  shouldShowManagedSystemQuickEntry,
} from "./defaultBotEmptyState.logic.ts";

describe("defaultBotEmptyState.logic", () => {
  it("detects built-in default Bot copy and respects user customizations", () => {
    expect(
      isDefaultBotUsingBuiltInCopy({
        id: "bot-default",
        description:
          "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
        instructions:
          "You are a self-growing personal Agent independent of any single repository. Chat freely without requiring a project binding.",
      }),
    ).toBe(true);

    expect(
      isDefaultBotUsingBuiltInCopy({
        id: "bot-default",
        description: "",
        instructions: "",
      }),
    ).toBe(true);

    expect(
      isDefaultBotUsingBuiltInCopy({
        id: "bot-default",
        description: "专门负责我的电商门店库存和选品复盘",
        instructions: "每天帮我核对淘宝与抖音店铺数据",
      }),
    ).toBe(false);

    expect(
      isDefaultBotUsingBuiltInCopy({
        id: "bot-custom-1",
        description:
          "Your self-growing personal Bot across managed projects. Edit its instructions, scope, or create more Bots anytime.",
        instructions: "",
      }),
    ).toBe(false);
  });

  it("returns localized Chinese and English welcome copy without mixed strings or em dashes", () => {
    const zh = resolveDefaultBotWelcomeIntro("zh");
    const en = resolveDefaultBotWelcomeIntro("en");

    expect(zh).toContain("Botvis");
    expect(zh).toContain("专属智能体");
    expect(zh).not.toContain("Your self-growing");
    expect(zh).not.toContain("—");

    expect(en).toContain("Botvis");
    expect(en).toContain("specialist Bot");
    expect(en).not.toContain("—");
  });

  it("shows platform sign-in entry only when explicitly logged out and hides it once signed in", () => {
    const loggedOut = buildDefaultBotGuidedEntries({
      locale: "zh",
      accountConnected: false,
      hasReadyAgent: true,
    });
    expect(loggedOut.map((item) => item.id)).toEqual([
      "sign-in-platform",
      "configure-bot",
      "build-system",
      "build-support-bot",
    ]);
    expect(loggedOut[0]?.action).toEqual({ kind: "open-login" });

    const loggedInReady = buildDefaultBotGuidedEntries({
      locale: "zh",
      accountConnected: true,
      hasReadyAgent: true,
    });
    expect(loggedInReady.map((item) => item.id)).toEqual([
      "configure-bot",
      "build-system",
      "build-support-bot",
      "automate-work",
    ]);
    expect(loggedInReady.some((item) => item.id === "sign-in-platform")).toBe(false);
  });

  it("shows AI model setup entry when logged in (or unknown) with no ready agent", () => {
    const noModel = buildDefaultBotGuidedEntries({
      locale: "zh",
      accountConnected: true,
      hasReadyAgent: false,
      providersChecking: false,
    });
    expect(noModel.map((item) => item.id)).toEqual([
      "connect-ai-model",
      "configure-bot",
      "build-system",
      "build-support-bot",
    ]);
    expect(noModel[0]?.action).toEqual({ kind: "open-provider-settings" });

    const checkingProviders = buildDefaultBotGuidedEntries({
      locale: "en",
      accountConnected: null,
      hasReadyAgent: false,
      providersChecking: true,
    });
    expect(checkingProviders.map((item) => item.id)).toEqual([
      "configure-bot",
      "build-system",
      "build-support-bot",
      "automate-work",
    ]);
  });

  it("shows the managed system quick entry only for the first default Bot", () => {
    const roster = [{ id: "bot-ops" }, { id: "bot-default" }, { id: "bot-support" }];

    expect(shouldShowManagedSystemQuickEntry({ id: "bot-default" }, roster)).toBe(true);
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-ops" }, roster)).toBe(false);
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-support" }, roster)).toBe(false);
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-default" })).toBe(true);
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-ops" })).toBe(false);

    const rosterWithoutDefault = [{ id: "bot-first" }, { id: "bot-second" }];
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-first" }, rosterWithoutDefault)).toBe(true);
    expect(shouldShowManagedSystemQuickEntry({ id: "bot-second" }, rosterWithoutDefault)).toBe(
      false,
    );
  });
});
