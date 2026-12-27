import { describe, expect, it } from "vite-plus/test";
import { parseBotStoreInstallDeepLink } from "./botStoreDeepLink.ts";

describe("parseBotStoreInstallDeepLink (B7)", () => {
  it("parses botvis://store/install/<slug> with version and source", () => {
    expect(
      parseBotStoreInstallDeepLink({
        href: "botvis://store/install/ecom-pack?version=2.1.0&source=website",
      }),
    ).toEqual({
      slug: "ecom-pack",
      version: "2.1.0",
      source: "website",
    });
  });

  it("parses botvis-dev://store/install/<slug>", () => {
    expect(
      parseBotStoreInstallDeepLink({
        href: "botvis-dev://store/install/ops-bot",
      }),
    ).toEqual({
      slug: "ops-bot",
      version: undefined,
      source: undefined,
    });
  });

  it("parses Web query parameter fallback (?install=... and ?botvisInstall=...)", () => {
    expect(
      parseBotStoreInstallDeepLink({
        search: "?install=growth-cluster&source=web",
      }),
    ).toEqual({
      slug: "growth-cluster",
      version: undefined,
      source: "web",
    });

    expect(
      parseBotStoreInstallDeepLink({
        search: "?botvisInstall=my-agent",
      }),
    ).toEqual({
      slug: "my-agent",
      version: undefined,
      source: undefined,
    });
  });

  it("parses Wails hash route #/bot-store?install=<slug>", () => {
    expect(
      parseBotStoreInstallDeepLink({
        hash: "#/bot-store?install=feishu-sync-bot&version=1.0.3",
      }),
    ).toEqual({
      slug: "feishu-sync-bot",
      version: "1.0.3",
      source: undefined,
    });
  });

  it("parses autoInstall flag on botvis:// and Wails hash routes", () => {
    expect(
      parseBotStoreInstallDeepLink({
        href: "botvis://store/install/video-studio?autoInstall=1&source=web",
      }),
    ).toEqual({
      slug: "video-studio",
      version: undefined,
      source: "web",
      autoInstall: true,
    });

    expect(
      parseBotStoreInstallDeepLink({
        hash: "#/bot-store?autoInstall=1&install=video-studio&source=web",
      }),
    ).toEqual({
      slug: "video-studio",
      version: undefined,
      source: "web",
      autoInstall: true,
    });
  });

  it("returns null for unrelated URLs", () => {
    expect(parseBotStoreInstallDeepLink({ href: "https://botvis.dev/about" })).toBeNull();
  });
});
