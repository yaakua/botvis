import { describe, expect, it } from "vite-plus/test";
import {
  extractCloudListingDetailMeta,
  filterStoreCatalogItems,
  findMatchingInstalledStorePack,
  formatStoreLocalesLabel,
  matchesStoreLocale,
  normalizeCloudListingToStoreItem,
  normalizeStoreLocale,
  resolveStorePublisherType,
  resolveStoreTemplateCategory,
  type CloudStoreListingLike,
} from "./botStore.ts";

function makeListing(overrides: Partial<CloudStoreListingLike> = {}): CloudStoreListingLike {
  return {
    id: "botlst_1",
    slug: "video-studio",
    authorName: "Botvis Official",
    name: "全平台视频制作专家",
    customRoleLabel: "视频制作与质检",
    avatar: "video",
    category: "media",
    kind: "single",
    description: "覆盖实录教程与短剧软广的视频制作 Bot。",
    overview: "内置安全区验收标准。",
    latestVersion: "1.2.0",
    status: "published",
    publisherType: "official",
    protectionMode: "store_protected",
    templatePayload: {},
    installCount: 42,
    isOwner: false,
    updatedAt: "2026-12-26T00:00:00.000Z",
    ...overrides,
  };
}

describe("botStore shared catalog logic", () => {
  it("normalizes locales and formats bilingual locale labels", () => {
    expect(normalizeStoreLocale("zh_CN")).toBe("zh");
    expect(normalizeStoreLocale("en-US")).toBe("en");
    expect(normalizeStoreLocale("pt_BR")).toBe("pt-BR");
    expect(matchesStoreLocale(["zh", "en"], "en-US")).toBe(true);
    expect(matchesStoreLocale(["zh"], "en")).toBe(false);
    expect(formatStoreLocalesLabel(["zh", "en"], "zh")).toBe("中 / 英");
    expect(formatStoreLocalesLabel(["en"], "en")).toBe("English Only");
  });

  it("filters catalog items consistently across category, publisher, locale, and search query", () => {
    const mediaOfficial = normalizeCloudListingToStoreItem(makeListing(), "zh");
    const devCluster = normalizeCloudListingToStoreItem(
      makeListing({
        id: "botlst_2",
        slug: "ecom-suite",
        authorName: "Indie Dev",
        name: "E-Commerce Ops Suite",
        customRoleLabel: "Commerce Suite",
        category: "ecommerce",
        kind: "cluster",
        description: "English-only store operations suite.",
        publisherType: "developer",
        manifest: {
          schemaVersion: 2,
          supportedLocales: ["en"],
          bots: [
            { logicalKey: "a", name: "Listing Writer", role: "Writer" },
            { logicalKey: "b", name: "Visual Designer", role: "Designer" },
          ],
          tags: ["shopify", "amazon"],
        },
      }),
      "zh",
    );

    const items = [mediaOfficial, devCluster];

    expect(
      filterStoreCatalogItems(items, {
        category: "all",
        publisherFilter: "all",
        localeScope: "current",
        activeLocale: "zh",
        query: "",
      }).map((x) => x.storeSlug),
    ).toEqual(["video-studio"]);

    expect(
      filterStoreCatalogItems(items, {
        category: "clusters",
        publisherFilter: "developer",
        localeScope: "all",
        activeLocale: "zh",
        query: "shopify",
      }).map((x) => x.storeSlug),
    ).toEqual(["ecom-suite"]);

    expect(resolveStorePublisherType(devCluster)).toBe("developer");
    expect(resolveStoreTemplateCategory(devCluster)).toBe("ecommerce");
  });

  it("matches non-detached installed packs by slug or listingId and extracts detail metadata", () => {
    const item = normalizeCloudListingToStoreItem(
      makeListing({
        manifest: {
          schemaVersion: 2,
          os: ["darwin", "linux"],
          recommendedModelTier: "coding",
          skills: [{ name: "qa-check", description: "Checks safe zones" }],
          schedules: [{ name: "Daily Digest", cron: "0 9 * * *", timezone: "Asia/Shanghai" }],
        },
      }),
      "zh",
    );

    const matched = findMatchingInstalledStorePack(item, [
      {
        packInstanceId: "p-detached",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "1.0.0",
        detached: true,
      },
      {
        packInstanceId: "p-active",
        slug: "video-studio",
        listingId: "botlst_1",
        version: "1.1.0",
        detached: false,
      },
    ]);
    expect(matched?.packInstanceId).toBe("p-active");

    const meta = extractCloudListingDetailMeta(
      makeListing({
        manifest: {
          schemaVersion: 2,
          os: ["darwin", "linux"],
          recommendedModelTier: "coding",
          skills: [{ name: "qa-check", description: "Checks safe zones" }],
        },
      }),
    );
    expect(meta?.os).toEqual(["darwin", "linux"]);
    expect(meta?.recommendedModelTier).toBe("coding");
    expect(meta?.skills).toHaveLength(1);
  });
});
