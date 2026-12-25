import { describe, expect, it, vi } from "vite-plus/test";

import { syncWebsiteChangelog } from "./sync-website-changelog.mjs";

describe("syncWebsiteChangelog", () => {
  it("posts bilingual changelog entries to botvis.dev with Bearer auth", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, synced: 2, latestVersion: "2.0.5" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const result = await syncWebsiteChangelog({
      payload: {
        schemaVersion: 1,
        entries: [
          {
            version: "2.0.5",
            channel: "latest",
            releaseType: "ota",
            releasedAt: "2026-12-24T14:30:00.000Z",
            zh: { summary: "中文摘要", items: ["修复更新"] },
            en: { summary: "English summary", items: ["Fix update"] },
          },
        ],
      },
      apiUrl: "https://botvis.dev/",
      token: "test-secret",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      ok: true,
      endpoint: "https://botvis.dev/api/v1/changelog/sync",
      synced: 2,
      latestVersion: "2.0.5",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://botvis.dev/api/v1/changelog/sync");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-secret");
  });
});
