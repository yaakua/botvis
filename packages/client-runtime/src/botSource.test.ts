import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BOT_PROFILE_ID,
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
});
