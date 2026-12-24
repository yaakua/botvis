import { describe, expect, it, vi } from "vite-plus/test";
import { BOTVIS_HTTP_ROUTES } from "@botvis/contracts";
import { createBotvisApiClient } from "./api.ts";

describe("BotvisApiClient gateway, GetToken, and Asset Hub methods", () => {
  it("calls gateway account, BYOK config, GetToken configure, and Asset Hub endpoints cleanly", async () => {
    const calls: Array<{ url: string; method: string; body?: string | undefined }> = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.endsWith(BOTVIS_HTTP_ROUTES.accountState)) {
        return new Response(
          JSON.stringify({
            account: {
              connected: true,
              authType: "desktop_oauth",
              webUrl: "https://botvis.dev",
              gatewayUrl: "https://gateway.botvis.dev",
              sessionId: "sess_1",
              expiresAt: null,
              user: { id: "u1", name: "YangKui", email: null, avatarUrl: null },
              wallet: {
                balanceCredits: 1500,
                frozenCredits: 0,
                lifetimeRecharged: 1500,
                lifetimeSpent: 0,
                dailyLimitCredits: 5000,
                sessionDailyCreditLimit: null,
                spentTodayCredits: 0,
                sessionSpentTodayCredits: 0,
                updatedAt: "2026-12-22T00:00:00Z",
              },
              lastSyncedAt: "2026-12-22T00:00:00Z",
              lastError: null,
              rechargeUrl: "https://botvis.dev/credits",
              sessionsManageUrl: "https://botvis.dev/account",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.capabilitiesConfig) && method === "PUT") {
        return new Response(
          JSON.stringify({
            config: {
              gatewayUrl: "https://gateway.botvis.dev",
              webUrl: "https://botvis.dev",
              slots: {},
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.getTokenTest)) {
        return new Response(
          JSON.stringify({
            result: {
              ok: true,
              baseUrl: "https://api.clawto.link",
              latencyMs: 42,
              codexReachable: true,
              claudeReachable: true,
              modelsCount: 5,
              sampleModels: ["gpt-5.6-sol"],
              error: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes(BOTVIS_HTTP_ROUTES.assets) && method === "GET") {
        return new Response(
          JSON.stringify({
            assets: [
              {
                id: "asset_1",
                title: "商品主图",
                kind: "image",
                status: "starred",
                mimeType: "image/png",
                botId: "bot-default",
                conversationId: "conv-default",
                messageId: "msg-1",
                runId: null,
                parentAssetId: null,
                capabilityCode: "image.generate",
                modelCode: "nano-banana-pro",
                sourceUrl: "https://cdn.botvis.dev/a.png",
                localPath: null,
                relativePath: null,
                byteSize: 0,
                sha256: null,
                previewText: null,
                contentText: null,
                tags: ["ecommerce"],
                metadata: {},
                feishuSync: { status: "idle" },
                createdAt: "2026-12-22T00:00:00Z",
                updatedAt: "2026-12-22T00:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/relay") && method === "POST") {
        return new Response(
          JSON.stringify({
            asset: { id: "asset_1" },
            targetBotId: "bot-video",
            conversation: { id: "conv-relay-1", botId: "bot-video", title: "接力资产" },
            message: { id: "msg-relay-1" },
            threadId: "botvis:conv:conv-relay-1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createBotvisApiClient({ baseUrl: "http://127.0.0.1:3773", fetchImpl: mockFetch });

    const account = await api.getAccountState();
    expect(account.connected).toBe(true);
    expect(account.wallet?.balanceCredits).toBe(1500);

    await api.updateCapabilitySlotConfig({
      capability: "image.generate",
      mode: "byok",
      byok: { baseUrl: "https://byok.example.com", model: "flux-pro", apiKey: "sk-test" },
    });

    const gtTest = await api.testGetTokenConnectivity({ apiKey: "sk-gt", routePreset: "cn" });
    expect(gtTest.ok).toBe(true);
    expect(gtTest.codexReachable).toBe(true);

    const assets = await api.listAssets({ botId: "bot-default", kind: "image", status: "starred" });
    expect(assets).toHaveLength(1);
    expect(assets[0]!.id).toBe("asset_1");
    expect(api.assetContentUrl("asset_1", true)).toBe(
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.assets}/asset_1/content?download=1`,
    );

    const authedApi = createBotvisApiClient({
      baseUrl: "http://127.0.0.1:3773",
      fetchImpl: mockFetch,
      mediaAuthToken: "desktop-tok-123",
    });
    expect(authedApi.assetContentUrl("asset_1")).toBe(
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.assets}/asset_1/content?token=desktop-tok-123`,
    );
    expect(authedApi.assetContentUrl("asset_1", true)).toBe(
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.assets}/asset_1/content?download=1&token=desktop-tok-123`,
    );
    expect(authedApi.resolveAssetHubMediaUrl("2026/12/hero cover.png")).toBe(
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.assetHubMedia.replace(/\*$/, "")}2026/12/hero%20cover.png?token=desktop-tok-123`,
    );

    const relay = await api.relayAssetToBot("asset_1", {
      targetBotId: "bot-video",
      prompt: "制作 5 秒带货视频",
    });
    expect(relay.targetBotId).toBe("bot-video");
    expect(relay.threadId).toBe("botvis:conv:conv-relay-1");

    expect(calls.length).toBeGreaterThanOrEqual(5);
  });

  it("calls onboarding, in-app billing catalog/checkout/order-status, and official Codex setup endpoints", async () => {
    const calls: Array<{ url: string; method: string; body?: string | undefined }> = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.endsWith(BOTVIS_HTTP_ROUTES.accountOnboarding)) {
        return new Response(
          JSON.stringify({
            onboarding: {
              status: method === "PUT" ? "skipped" : "unseen",
              skippedAt: method === "PUT" ? "2026-12-23T00:00:00Z" : null,
              completedAt: null,
              trialBonusClaimed: false,
              trialBonusCredits: 500,
              trialBonusValidityDays: 30,
              codexAutoSetupDone: false,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.billingCatalog)) {
        return new Response(
          JSON.stringify({
            catalog: {
              fixedCreditsPerCny: 100,
              freeTrial: { credits: 500, validityDays: 30, valueCny: 5 },
              packages: [
                {
                  productCode: "botvis_credits_100",
                  credits: 10000,
                  bonusPercent: 0,
                  priceCny: 100,
                  priceUsd: 14,
                  validityDays: 365,
                },
              ],
              fetchedAt: "2026-12-23T00:00:00Z",
              source: "remote",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.billingCheckout)) {
        return new Response(
          JSON.stringify({
            order: {
              orderId: "ord_web_1",
              checkoutUrl: "https://botvis.dev/checkout/ord_web_1",
              creditsGranted: 10000,
              amountMinor: 10000,
              currency: "CNY",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/billing/orders/ord_web_1")) {
        return new Response(
          JSON.stringify({
            order: {
              orderId: "ord_web_1",
              status: "paid",
              creditsGranted: 10000,
              balanceCredits: 10500,
            },
            account: {
              connected: true,
              authType: "desktop_oauth",
              webUrl: "https://botvis.dev",
              gatewayUrl: "https://gateway.botvis.dev",
              sessionId: "sess_1",
              expiresAt: null,
              user: { id: "u1", name: "YangKui", email: null, avatarUrl: null },
              wallet: {
                balanceCredits: 10500,
                frozenCredits: 0,
                lifetimeRecharged: 10000,
                lifetimeSpent: 0,
                dailyLimitCredits: 0,
                sessionDailyCreditLimit: null,
                spentTodayCredits: 0,
                sessionSpentTodayCredits: 0,
                updatedAt: "2026-12-23T00:00:00Z",
              },
              lastSyncedAt: "2026-12-23T00:00:00Z",
              lastError: null,
              rechargeUrl: "https://botvis.dev/credits",
              sessionsManageUrl: "https://botvis.dev/account",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.officialCodexSetup)) {
        return new Response(
          JSON.stringify({
            ok: true,
            action: "configured",
            persistedToServerSettings: true,
            message: "Configured codex_botvis_official",
            status: {
              codexCliInstalled: true,
              codexCliSource: "local",
              codexCliVersion: "0.166.0",
              codexCliPath: "/usr/local/bin/codex",
              installPhase: "idle",
              installDownloadedBytes: 0,
              installTotalBytes: null,
              installMessage: null,
              installOperationId: null,
              cliMirrorBaseUrl: "https://downloads.botvis.dev/cli",
              officialInstanceId: "codex_botvis_official",
              officialInstanceConfigured: true,
              officialInstanceIsDefault: true,
              officialGatewayUrl: "https://gateway.botvis.dev/v1/llm",
              localCodexProtected: true,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.accountWechatQrStart)) {
        return new Response(
          JSON.stringify({
            attemptId: "att_qr_1",
            qrIframeUrl: "https://open.weixin.qq.com/connect/qrconnect?appid=wx123",
            expiresAt: "2026-12-23T01:00:00Z",
            colorScheme: "light",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/account/wechat-qr/poll/att_qr_1")) {
        return new Response(
          JSON.stringify({
            status: "pending",
            account: null,
            error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith(BOTVIS_HTTP_ROUTES.accountWechatQrComplete)) {
        return new Response(
          JSON.stringify({
            status: "success",
            account: { connected: true, user: { id: "u1", name: "QR User", email: null } },
            error: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createBotvisApiClient({ baseUrl: "http://127.0.0.1:3773", fetchImpl: mockFetch });

    const ob = await api.getOnboardingState();
    expect(ob.status).toBe("unseen");
    const skipped = await api.updateOnboardingState({ status: "skipped" });
    expect(skipped.status).toBe("skipped");

    const catalog = await api.getBillingCatalog();
    expect(catalog.fixedCreditsPerCny).toBe(100);
    expect(catalog.freeTrial.credits).toBe(500);

    const checkout = await api.createBillingCheckout({
      productCode: "botvis_credits_100",
      currency: "CNY",
      locale: "zh-CN",
    });
    expect(checkout.orderId).toBe("ord_web_1");

    const polled = await api.getBillingOrderStatus("ord_web_1");
    expect(polled.order.status).toBe("paid");
    expect(polled.account.wallet?.balanceCredits).toBe(10500);

    const codexRes = await api.setupOfficialCodex({ autoInstall: true, setAsDefault: true });
    expect(codexRes.ok).toBe(true);
    expect(codexRes.status.officialInstanceId).toBe("codex_botvis_official");
    expect(codexRes.status.officialGatewayUrl).toBe("https://gateway.botvis.dev/v1/llm");

    const qrStart = await api.startWechatQrLogin({ locale: "zh-CN", colorScheme: "light" });
    expect(qrStart.attemptId).toBe("att_qr_1");
    expect(qrStart.qrIframeUrl).toContain("open.weixin.qq.com");
    const qrPoll = await api.pollWechatQrLogin("att_qr_1");
    expect(qrPoll.status).toBe("pending");
    const qrComplete = await api.completeWechatQrLogin({
      attemptId: "att_qr_1",
      loginToken: "tok_qr_1",
    });
    expect(qrComplete.status).toBe("success");
    expect(qrComplete.account?.connected).toBe(true);
  });

  it("queries /account/usage with days, page, pageSize, and category parameters", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes(BOTVIS_HTTP_ROUTES.accountUsage)) {
        return new Response(
          JSON.stringify({
            usage: {
              userId: "u_1",
              since: "2026-12-18T00:00:00Z",
              until: "2026-12-24T02:00:00Z",
              summary: {
                days: 7,
                category: "llm",
                totalCreditsSpent: 12.35,
                totalRequests: 3,
                totalInputTokens: 5000,
                totalOutputTokens: 1200,
                totalCacheTokens: 400,
                totalTokens: 6600,
                daily: [
                  { date: "2026-12-24", requests: 3, creditsSpent: 12.35, totalTokens: 6600 },
                ],
              },
              items: [],
              pagination: { page: 2, pageSize: 20, total: 25, hasMore: false },
              orders: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const api = createBotvisApiClient({ baseUrl: "http://127.0.0.1:3773", fetchImpl: mockFetch });
    const usage = await api.getCreditUsageHistory({
      days: 7,
      page: 2,
      pageSize: 20,
      category: "llm",
    });
    expect(usage.summary.totalCreditsSpent).toBe(12.35);
    expect(usage.pagination.page).toBe(2);
    expect(requestedUrls[0]).toContain("days=7");
    expect(requestedUrls[0]).toContain("page=2");
    expect(requestedUrls[0]).toContain("category=llm");
  });

  it("only appends ?refresh=true on explicit pricing catalog refreshes", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes(BOTVIS_HTTP_ROUTES.billingCatalog)) {
        return new Response(
          JSON.stringify({
            catalog: {
              fixedCreditsPerCny: 100,
              freeTrial: { credits: 500, validityDays: 30, valueCny: 5 },
              packages: [],
              fetchedAt: "2026-12-24T01:00:00.000Z",
              source: "remote",
              error: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(BOTVIS_HTTP_ROUTES.capabilitiesCatalog)) {
        return new Response(
          JSON.stringify({
            catalog: {
              gatewayUrl: "https://gateway.botvis.dev",
              baseCreditsPerCny: 100,
              capabilities: [],
              fetchedAt: "2026-12-24T01:00:00.000Z",
              error: null,
            },
            config: { slots: {} },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes(BOTVIS_HTTP_ROUTES.modelPricingCatalog)) {
        return new Response(
          JSON.stringify({
            table: {
              catalogVersion: "v1",
              generatedAt: "2026-12-24T01:00:00.000Z",
              baseCreditsPerCny: 100,
              baselineModelCode: "gpt-5.4",
              inputWeight: 0.75,
              outputWeight: 0.25,
              models: [],
              error: null,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const api = createBotvisApiClient({ baseUrl: "http://127.0.0.1:3773", fetchImpl: mockFetch });
    await api.getBillingCatalog();
    await api.getBillingCatalog({ refresh: true });
    await api.getCapabilitiesCatalog();
    await api.getCapabilitiesCatalog({ refresh: true });
    await api.getModelPricingTable();
    await api.getModelPricingTable({ refresh: true });

    expect(requestedUrls).toEqual([
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.billingCatalog}`,
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.billingCatalog}?refresh=true`,
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.capabilitiesCatalog}`,
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.capabilitiesCatalog}?refresh=true`,
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.modelPricingCatalog}`,
      `http://127.0.0.1:3773${BOTVIS_HTTP_ROUTES.modelPricingCatalog}?refresh=true`,
    ]);
  });
});
