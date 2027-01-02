import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_PROFILE_ID,
  buildBotDeleteConfirmationCopy,
  formatBotDeleteConfirmationMessage,
  isDevLocalAiApp,
  isStoreInstalledAiApp,
  resolveBotOriginKind,
} from "./botSource.ts";

describe("botSource", () => {
  it("classifies the built-in default Botvis Bot as builtin even if extra fields are present", () => {
    expect(
      resolveBotOriginKind({
        id: DEFAULT_BOT_PROFILE_ID,
        packInstanceId: "pack_should_ignore",
      }),
    ).toBe("builtin");
    expect(isStoreInstalledAiApp({ id: DEFAULT_BOT_PROFILE_ID })).toBe(false);
  });

  it("classifies user-created local Bots as local_bot", () => {
    expect(resolveBotOriginKind(null)).toBe("local_bot");
    expect(
      resolveBotOriginKind({
        id: "bot-ops",
        packInstanceId: null,
        protectionMode: "local_share",
        publisherType: null,
        tags: ["ops", "daily"],
      }),
    ).toBe("local_bot");
    expect(isStoreInstalledAiApp({ id: "bot-ops", tags: ["store:"] })).toBe(false);
  });

  it("classifies Store-installed AI Apps by packInstanceId, protectionMode, publisherType, or store/pack tags", () => {
    expect(isStoreInstalledAiApp({ storeApp: { role: "installed" } })).toBe(true);
    expect(isStoreInstalledAiApp({ storeApp: { role: "published" }, tags: ["store:mine"] })).toBe(
      false,
    );
    expect(
      isStoreInstalledAiApp({
        id: "bot-store-1",
        packInstanceId: "pack_clipcraft_a1b2c3d4",
      }),
    ).toBe(true);

    expect(
      isStoreInstalledAiApp({
        id: "bot-store-2",
        protectionMode: "store_protected",
      }),
    ).toBe(true);

    expect(
      isStoreInstalledAiApp({
        id: "bot-store-3",
        publisherType: "official",
      }),
    ).toBe(true);

    expect(
      isStoreInstalledAiApp({
        id: "bot-store-4",
        tags: ["ecommerce", "store:ecom-visual"],
      }),
    ).toBe(true);

    expect(
      isStoreInstalledAiApp({
        id: "bot-store-5",
        tags: ["pack:video-studio"],
      }),
    ).toBe(true);
  });

  it("classifies locally sideloaded dev builds and excludes them from store badges", () => {
    expect(isDevLocalAiApp(null)).toBe(false);
    expect(isDevLocalAiApp({ id: "bot-ops", appInstallChannel: "store_prod" })).toBe(false);
    expect(isDevLocalAiApp({ id: "bot-ops", packInstanceId: "store:my-app" })).toBe(false);
    expect(isDevLocalAiApp({ id: "bot-ops", tags: ["channel:store_prod"] })).toBe(false);

    // Built-in default Botvis Bot is never classified as a dev-local AI app.
    expect(
      isDevLocalAiApp({
        id: DEFAULT_BOT_PROFILE_ID,
        appInstallChannel: "dev_local",
        packInstanceId: "dev:my-app",
        tags: ["channel:dev_local"],
      }),
    ).toBe(false);
    expect(
      isDevLocalAiApp({
        id: `  ${DEFAULT_BOT_PROFILE_ID}  `,
        appInstallChannel: "dev_local",
      }),
    ).toBe(false);
    expect(
      isStoreInstalledAiApp({
        id: DEFAULT_BOT_PROFILE_ID,
        appInstallChannel: "dev_local",
      }),
    ).toBe(false);

    // appInstallChannel === "dev_local" takes precedence over store markers.
    const byChannel = {
      id: "dev_my-app_main",
      appInstallChannel: "dev_local",
      protectionMode: "store_protected",
      publisherType: "developer",
      tags: ["store:my-app"],
    };
    expect(isDevLocalAiApp(byChannel)).toBe(true);
    expect(isStoreInstalledAiApp(byChannel)).toBe(false);

    // packInstanceId prefix "dev:" (trimmed) marks dev-local and suppresses store badge.
    const byPackInstance = {
      id: "dev_my-app_worker",
      packInstanceId: "  dev:my-app  ",
    };
    expect(isDevLocalAiApp(byPackInstance)).toBe(true);
    expect(isStoreInstalledAiApp(byPackInstance)).toBe(false);

    // Tag "channel:dev_local" (trimmed, case-insensitive) marks dev-local and suppresses store badge.
    const byTag = {
      id: "dev_my-app_reviewer",
      tags: ["pack:my-app", "  Channel:Dev_Local  "],
      publisherType: "official",
    };
    expect(isDevLocalAiApp(byTag)).toBe(true);
    expect(isStoreInstalledAiApp(byTag)).toBe(false);
  });

  it("builds structured delete confirmation copy with removed vs kept items for Store-installed AI Apps", () => {
    const storeBot = {
      id: "bot-duoduopu",
      name: "多多铺",
      storeApp: { role: "installed" },
    };

    const copy = buildBotDeleteConfirmationCopy(storeBot);
    expect(copy.isStoreApp).toBe(true);
    expect(copy.title).toBe('Remove Store App "多多铺"?');
    expect(copy.confirmLabel).toBe("Remove");
    expect(copy.willRemoveItems.length).toBeGreaterThanOrEqual(3);
    expect(copy.willKeepItems.length).toBeGreaterThanOrEqual(3);

    const message = formatBotDeleteConfirmationMessage(copy);
    expect(message).toContain("Will be removed\n• ");
    expect(message).toContain("Will be kept\n• ");
    expect(message).toContain("Data Hub");
  });

  it("keeps standard delete confirmation copy for regular local Bots and dev-local builds", () => {
    const localBot = {
      id: "bot-ops",
      name: "Ops Helper",
      protectionMode: "local_share",
    };
    const devBot = {
      id: "dev_demo_main",
      name: "Demo App",
      appInstallChannel: "dev_local",
      protectionMode: "store_protected",
    };

    for (const bot of [localBot, devBot]) {
      const copy = buildBotDeleteConfirmationCopy(bot);
      expect(copy.isStoreApp).toBe(false);
      expect(copy.willRemoveItems).toEqual([]);
      expect(copy.willKeepItems).toEqual([]);
      expect(copy.confirmLabel).toBe("Delete");
      expect(formatBotDeleteConfirmationMessage(copy)).toBe(copy.description);
    }
  });
});
